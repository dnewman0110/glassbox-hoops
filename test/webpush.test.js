import test from 'node:test';
import assert from 'node:assert/strict';
import { ackPush, encrypt, saveSubscription, sendPush, vapidHeader } from '../src/webpush.js';

const b64u = b => Buffer.from(b).toString('base64url');
const un = s => new Uint8Array(Buffer.from(s, 'base64url'));
const enc = new TextEncoder();
const cat = (...p) => new Uint8Array(Buffer.concat(p.map(x => Buffer.from(x))));
const hkdf = async (salt, ikm, info, len) => new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), len * 8));
// What a browser does with an incoming message (RFC 8291 section 3.4), written out independently.
async function browserDecrypt(body, uaPair, auth) {
  const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  assert.equal(new DataView(body.buffer, body.byteOffset).getUint32(16), 4096);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', uaPair.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, uaPair.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
  assert.equal(plain.at(-1), 2);   // last-record marker
  return new TextDecoder().decode(plain.slice(0, -1));
}
async function device() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { pair, auth, sub: { endpoint: 'https://push.example/send/abc', keys: { p256dh: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)), auth: b64u(auth) } } };
}
async function vapidEnv() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const store = new Map();
  return { pair, store, env: { VAPID_PRIVATE: JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)), VAPID_PUBLIC: b64u(await crypto.subtle.exportKey('raw', pair.publicKey)),
    DATA: { put: async (k, v) => { store.set(k, v); }, get: async (k, t) => (store.has(k) ? (t === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null), delete: async k => { store.delete(k); },
      list: async ({ prefix }) => ({ keys: [...store.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }) } } };
}

test('a message encrypted for a device can be read by that device and no other', async () => {
  const d = await device(), other = await device();
  const body = await encrypt(d.sub, enc.encode('{"title":"hello"}'));
  assert.equal(await browserDecrypt(body, d.pair, d.auth), '{"title":"hello"}');
  await assert.rejects(browserDecrypt(body, other.pair, other.auth));
});

test('the sender note is a valid signature for the push service it is sent to', async () => {
  const { env, pair } = await vapidEnv();
  const h = await vapidHeader(env, 'https://fcm.googleapis.com/fcm/send/xyz', 1.8e12);
  const [, jwt, k] = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.equal(k, env.VAPID_PUBLIC);
  const [a, b, sig] = jwt.split('.');
  assert.equal(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, un(sig), enc.encode(a + '.' + b)), true);
  const claims = JSON.parse(Buffer.from(b, 'base64url').toString());
  assert.equal(claims.aud, 'https://fcm.googleapis.com');
  assert.equal(claims.exp, 1.8e9 + 12 * 3600);
});

test('a push goes to every subscribed device, drops dead ones, and can be acknowledged once sent', async () => {
  const { env, store } = await vapidEnv();
  const a = await device(), dead = await device();
  dead.sub.endpoint = 'https://push.example/send/gone';
  assert.equal(await saveSubscription(env, a.sub), true);
  assert.equal(await saveSubscription(env, dead.sub), true);
  assert.equal(await saveSubscription(env, { endpoint: 'http://nope' }), false);
  const got = [];
  const f = async (url, init) => { got.push([url, init]); return new Response('', { status: url.endsWith('gone') ? 410 : 201 }); };
  const r = await sendPush(env, { title: 'Reply draft', message: 'body', click: 'https://x.com/intent/post?text=hi' }, f);
  assert.equal(r.accepted, 1);
  assert.equal([...store.keys()].filter(k => k.startsWith('pushsub:')).length, 1);
  const sent = got.find(([u]) => u.endsWith('abc'));
  assert.equal(sent[1].headers['Content-Encoding'], 'aes128gcm');
  const msg = JSON.parse(await browserDecrypt(new Uint8Array(sent[1].body), a.pair, a.auth));
  assert.deepEqual([msg.title, msg.message, msg.click, msg.id], ['Reply draft', 'body', 'https://x.com/intent/post?text=hi', r.id]);
  assert.equal(await ackPush(env, 'pnotsent123'), false);
  assert.equal(await ackPush(env, r.id), true);
});
