import test from 'node:test';
import assert from 'node:assert/strict';
import { AUDIENCE, REPO, donePushes, flushPushes, pendingPushes, queuePush, verifyGithub } from '../src/outbox.js';

const b64u = b => Buffer.from(b).toString('base64url');
async function signer() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const fetchImpl = async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'k1' }] }));
  const token = async claims => {
    const body = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' })) + '.' + b64u(JSON.stringify(claims));
    return body + '.' + b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(body)));
  };
  return { fetchImpl, token };
}
const good = { iss: 'https://token.actions.githubusercontent.com', aud: AUDIENCE, repository: REPO, ref: 'refs/heads/main', exp: 2e9 };

test('only a GitHub token for this repository, main branch and audience opens the queue', async () => {
  const { fetchImpl, token } = await signer();
  const now = 1.8e12;
  assert.equal(await verifyGithub(await token(good), { fetchImpl, now }), true);
  assert.equal(await verifyGithub(await token({ ...good, repository: 'someone/else' }), { fetchImpl, now }), false);
  assert.equal(await verifyGithub(await token({ ...good, ref: 'refs/pull/1/merge' }), { fetchImpl, now }), false);
  assert.equal(await verifyGithub(await token({ ...good, aud: 'other' }), { fetchImpl, now }), false);
  assert.equal(await verifyGithub(await token({ ...good, exp: 1 }), { fetchImpl, now }), false);
  const other = await signer();   // right claims, signed by someone who is not GitHub
  assert.equal(await verifyGithub(await other.token(good), { fetchImpl, now }), false);
  assert.equal(await verifyGithub('not.a.token', { fetchImpl, now }), false);
});

test('a queued push stays until the relay says it was sent', async () => {
  const store = new Map();
  const env = { DATA: { put: async (k, v) => { store.set(k, v); }, get: async k => JSON.parse(store.get(k) || 'null'), delete: async k => { store.delete(k); },
    list: async ({ prefix }) => ({ keys: [...store.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }) } };
  store.set('day:2027-01-01', '{}');
  await queuePush(env, { title: 'Reply draft', message: 'hello', click: 'https://x.com/intent/post' });
  const items = await pendingPushes(env);
  assert.equal(items.length, 1);
  assert.equal(items[0].message, 'hello');
  await donePushes(env, ['day:2027-01-01']);            // never deletes anything that is not a queued push
  assert.equal(store.has('day:2027-01-01'), true);
  await donePushes(env, [items[0].id]);
  assert.equal((await pendingPushes(env)).length, 0);
});

test('the every-minute retry sends what it can and leaves the rest queued', async () => {
  const store = new Map();
  const env = { NTFY_TOPIC: 't', DATA: { put: async (k, v) => { store.set(k, v); }, get: async k => JSON.parse(store.get(k) || 'null'), delete: async k => { store.delete(k); },
    list: async ({ prefix }) => ({ keys: [...store.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }) } };
  await queuePush(env, { title: 'one', message: 'a', click: 'https://x.com/intent/post' });
  await queuePush(env, { title: 'two', message: 'b' });
  const f = async (url, init) => new Response('', { status: init.headers.Title === 'one' ? 200 : 429 });
  assert.equal(await flushPushes(env, f), 1);
  const left = await pendingPushes(env);
  assert.deepEqual(left.map(i => i.title), ['two']);
});
