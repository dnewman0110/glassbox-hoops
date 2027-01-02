// Phone pushes that ntfy refused from Cloudflare wait here until GitHub Actions sends them.
//
// ntfy's free quota is counted per sending address. Cloudflare's addresses are shared with everyone
// else's Workers and are usually over quota, so a push from a Worker often gets HTTP 429. GitHub's
// machines are not (10 of 10 accepted when probed, 2027-01-02). So a refused push is queued in KV,
// and .github/workflows/push-relay.yml collects the queue every five minutes and sends it.
//
// The workflow holds no secret. It proves who it is with the signed identity token GitHub issues to
// every Actions run, which verifyGithub() checks against GitHub's public keys.
import { sendPush } from './webpush.js';

const PREFIX = 'out:';
export const AUDIENCE = 'glassboxhoops-outbox';
export const REPO = 'dnewman0110/glassbox-hoops';
const ISSUER = 'https://token.actions.githubusercontent.com';

export async function queuePush(env, { title, message, click }) {
  const key = `${PREFIX}${Date.now()}:${crypto.randomUUID().slice(0, 8)}`;
  await env.DATA.put(key, JSON.stringify({ title: String(title || '').slice(0, 200), message: String(message || '').slice(0, 3500), click: click ? String(click).slice(0, 1500) : '' }), { expirationTtl: 6 * 3600 });
  return key;
}
export async function pendingPushes(env) {
  const out = [];
  for (const k of (await env.DATA.list({ prefix: PREFIX })).keys) {
    const v = await env.DATA.get(k.name, 'json');
    if (v) out.push({ id: k.name, ...v });
  }
  return out;
}
export async function donePushes(env, ids) {
  for (const id of ids) if (typeof id === 'string' && id.startsWith(PREFIX)) await env.DATA.delete(id);
}

// Every minute the site also tries the queue itself, once per item. About half of pushes from
// Cloudflare get through, so most queued ones go within a few minutes even if the GitHub schedule
// is late. If GitHub sends one at the same moment the phone gets it twice, which is harmless.
export async function flushPushes(env, fetchImpl = fetch) {
  const topic = String(env.NTFY_TOPIC || '').trim();
  const sent = [];
  for (const it of await pendingPushes(env)) {
    // Straight to the phone if it has subscribed since this was queued; otherwise ntfy.
    if ((await sendPush(env, it, fetchImpl).catch(() => ({ accepted: 0 }))).accepted) { sent.push(it.id); continue; }
    if (!topic) continue;
    const headers = { Title: it.title.replace(/[^\x20-\x7e]/g, ''), Priority: 'high', Tags: 'basketball' };
    if (it.click) { headers.Click = it.click; headers.Actions = `view, Open, ${it.click}, clear=true`; }
    const res = await fetchImpl(`https://ntfy.sh/${topic}`, { method: 'POST', headers, body: it.message }).catch(() => null);
    if (res && res.ok) sent.push(it.id);
  }
  await donePushes(env, sent);
  return sent.length;
}

const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), c => c.charCodeAt(0));
// True only for a token GitHub signed for a run of this repository's main branch, asking for us.
export async function verifyGithub(token, { fetchImpl = fetch, now = Date.now(), repo = REPO, audience = AUDIENCE } = {}) {
  try {
    const [h, p, s] = String(token || '').split('.');
    if (!h || !p || !s) return false;
    const header = JSON.parse(new TextDecoder().decode(b64(h)));
    const claims = JSON.parse(new TextDecoder().decode(b64(p)));
    if (header.alg !== 'RS256' || claims.iss !== ISSUER || claims.aud !== audience) return false;
    if (claims.repository !== repo || claims.ref !== 'refs/heads/main') return false;
    if (!(claims.exp * 1000 > now)) return false;
    const jwks = await (await fetchImpl(`${ISSUER}/.well-known/jwks`)).json();
    const jwk = (jwks.keys || []).find(k => k.kid === header.kid);
    if (!jwk) return false;
    const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(s), new TextEncoder().encode(`${h}.${p}`));
  } catch { return false; }
}
