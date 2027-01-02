// Phone notifications sent straight from this Worker to the browser on the phone (standard Web Push:
// RFC 8291 encryption, RFC 8292 "VAPID" sender identity). Nothing in between rations messages by
// sender address, which is what made ntfy unreliable from Cloudflare. The phone subscribes once at
// /api/push/setup; after that every alert and reply draft goes here first, and ntfy is the backup.
const enc = new TextEncoder();
const b64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')), c => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, len * 8));
}

// RFC 8291: the message body only this subscription's browser can read.
export async function encrypt(sub, plain, deps = {}) {
  const ua = unb64(sub.keys.p256dh), auth = unb64(sub.keys.auth);
  const eph = deps.keyPair || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const salt = deps.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plain, new Uint8Array([2]))));
  return concat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, body);
}

// RFC 8292: a short-lived signed note saying who is sending.
export async function vapidHeader(env, endpoint, now = Date.now()) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const unsigned = `${b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))}.${b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'https://glassboxhoops.com' })))}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
}

const SUB = 'pushsub:';
const subKey = async endpoint => SUB + b64u(await crypto.subtle.digest('SHA-256', enc.encode(endpoint))).slice(0, 22);
export async function saveSubscription(env, sub) {
  if (!sub || !/^https:\/\//.test(sub.endpoint || '') || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return false;
  await env.DATA.put(await subKey(sub.endpoint), JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth }, at: new Date().toISOString() }));
  return true;
}
export async function subscriptionCount(env) { return (await env.DATA.list({ prefix: SUB })).keys.length; }

// Sends one notification to every subscribed device. Returns how many push services accepted it.
export async function sendPush(env, { title, message, click }, fetchImpl = fetch) {
  if (!env.VAPID_PRIVATE || !env.VAPID_PUBLIC) return { accepted: 0, id: null };
  const keys = (await env.DATA.list({ prefix: SUB })).keys;
  if (!keys.length) return { accepted: 0, id: null };
  const id = `p${Date.now().toString(36)}${b64u(crypto.getRandomValues(new Uint8Array(4))).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const plain = enc.encode(JSON.stringify({ id, title: String(title || 'Glassbox').slice(0, 120), message: String(message || '').slice(0, 1400), click: String(click || 'https://glassboxhoops.com/').slice(0, 1500) }));
  let accepted = 0;
  for (const k of keys) {
    const sub = await env.DATA.get(k.name, 'json');
    if (!sub) continue;
    try {
      const res = await fetchImpl(sub.endpoint, { method: 'POST', body: await encrypt(sub, plain),
        headers: { Authorization: await vapidHeader(env, sub.endpoint), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' } });
      if (res.ok) accepted++;
      else if (res.status === 404 || res.status === 410) await env.DATA.delete(k.name);   // the phone unsubscribed
      else console.error(`web push refused: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    } catch (err) { console.error(`web push failed: ${err.message}`); }
  }
  // Remember it was sent, so the phone's "shown" report (/api/push/ack) can be matched to it.
  if (accepted) await env.DATA.put(`pushsent:${id}`, JSON.stringify({ at: new Date().toISOString(), title: String(title || '').slice(0, 120) }), { expirationTtl: 3 * 86400 });
  return { accepted, id };
}
export async function ackPush(env, id) {
  if (!/^p[a-z0-9]{6,30}$/.test(id || '') || !(await env.DATA.get(`pushsent:${id}`))) return false;
  await env.DATA.put(`pushack:${id}`, new Date().toISOString(), { expirationTtl: 3 * 86400 });
  return true;
}

export function setupPage(key, vapidPublic) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Glassbox alerts</title>
<body style="font:17px/1.5 system-ui;max-width:34rem;margin:10vh auto;padding:0 20px"><h1 style="font-size:1.4rem">Glassbox alerts on this phone</h1>
<p>Reply drafts and site alerts will arrive as notifications from this browser. Tapping a draft opens X with the reply filled in.</p>
<p><button id="go" style="font:inherit;padding:14px 20px;background:#111;color:#fff;border:0;border-radius:6px">Enable notifications</button></p>
<p id="say" style="font-weight:600"></p>
<script>
const say = t => { document.getElementById('say').textContent = t; };
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
document.getElementById('go').onclick = async () => {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return say('This browser cannot receive notifications. Open this page in Chrome.');
    if (await Notification.requestPermission() !== 'granted') return say('Notifications are blocked for this site. Allow them in the site settings, then tap again.');
    const reg = await navigator.serviceWorker.register('/push-sw.js');
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(${JSON.stringify(vapidPublic)}) });
    const res = await fetch('/api/push/subscribe?k=' + encodeURIComponent(${JSON.stringify(key)}), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) });
    say(res.ok ? 'Done. A test notification should appear within a few seconds.' : 'Could not save (' + res.status + '). The link may have expired.');
  } catch (e) { say('Failed: ' + e.message); }
};
</script></body>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
