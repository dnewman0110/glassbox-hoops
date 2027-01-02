// Connects an X account to one of the bots from a phone: open /api/x/connect?k=<key>&for=reply|index
// while signed in to X as the bot account, press Authorize, and X sends the browser back to
// /api/x/callback, which swaps the code for tokens at once (X's code only lasts about 30 seconds)
// and stores them where that bot reads them. The key is a one-day value in KV ("xconnect:key"),
// so the link is useless to anyone else; the personal account is refused outright.
const AUTHORIZE = 'https://x.com/i/oauth2/authorize';
const TOKEN = 'https://api.x.com/2/oauth2/token';
// The address X returns to must be on the X app's callback list. This one already is (the Caroline
// game page on GitHub Pages); that page forwards the return trip to /api/x/callback here at once.
export const CALLBACK = 'https://dnewman0110.github.io/caroline_game/';
const SCOPES = 'tweet.read tweet.write users.read offline.access';
const BOTS = { reply: { kv: 'REPLY_KV', label: 'reply bot' }, index: { kv: 'INDEX_KV', label: 'index bot' } };

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), ch => ch.charCodeAt(0));
// What the callback needs (the PKCE verifier, which bot, the link key) travels inside X's "state"
// value, encrypted with a key only this Worker has. Nothing is looked up between the two steps, so
// it does not matter which Cloudflare location, browser or app handles the return trip.
const sealKey = async env => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`xconnect:${env.X_CLIENT_SECRET}`)), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function seal(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(env), new TextEncoder().encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return b64url(out);
}
async function unseal(env, s, now) {
  try {
    const raw = unb64(String(s || ''));
    const obj = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, await sealKey(env), raw.slice(12))));
    return obj.exp > now ? obj : null;
  } catch { return null; }
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body, status = 200) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<body style="font:17px/1.5 system-ui;max-width:34rem;margin:12vh auto;padding:0 20px"><h1 style="font-size:1.4rem">${esc(title)}</h1>${body}</body>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });

export async function connect(env, url, now = Date.now()) {
  const key = await env.DATA.get('xconnect:key');
  const bot = url.searchParams.get('for') || 'reply';
  if (!key || url.searchParams.get('k') !== key || !BOTS[bot]) return page('This link is not valid', '<p>It may have expired. Ask for a new one.</p>', 403);
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = await seal(env, { verifier, bot, key, exp: now + 15 * 60 * 1000 });
  const q = new URLSearchParams({ response_type: 'code', client_id: env.X_CLIENT_ID, redirect_uri: CALLBACK, scope: SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256' });
  return new Response(null, { status: 302, headers: { location: `${AUTHORIZE}?${q}`, 'cache-control': 'no-store' } });
}

export async function callback(env, url, fetchImpl = fetch, now = Date.now()) {
  const state = url.searchParams.get('state'), code = url.searchParams.get('code');
  const saved = await unseal(env, state, now);
  if (!saved || !code) {
    // Say exactly what was missing, and keep a note of it, so a failure can be diagnosed.
    const why = url.searchParams.get('error') ? `X said: ${url.searchParams.get('error')} ${url.searchParams.get('error_description') || ''}`
      : !state && !code ? 'X sent the browser back with no sign-in details at all'
      : !code ? 'X sent the browser back without a sign-in code'
      : !state ? 'X sent the browser back without the value that identifies this sign-in'
      : 'the sign-in took longer than fifteen minutes, or its details were altered on the way back';
    await env.DATA.put('xconnect:last', JSON.stringify({ at: new Date(now).toISOString(), why, params: [...url.searchParams.keys()], stateLength: (state || '').length }), { expirationTtl: 86400 }).catch(() => {});
    return page('Sign-in was not completed', `<p>${esc(why)}.</p><p>Open the connect link again.</p>`, 400);
  }
  const again = `/api/x/connect?k=${encodeURIComponent(saved.key)}&for=`;
  const res = await fetchImpl(TOKEN, { method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${btoa(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`)}` },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: CALLBACK, code_verifier: saved.verifier, client_id: env.X_CLIENT_ID }) });
  if (!res.ok) return page('X refused the sign-in', `<p>X answered ${res.status}. <a href="${again}${saved.bot}">Try again</a>.</p>`, 502);
  const body = await res.json();
  const me = (await (await fetchImpl('https://api.x.com/2/users/me', { headers: { authorization: `Bearer ${body.access_token}` } })).json()).data;
  if (!me || !me.username) return page('X did not say which account this is', `<p><a href="${again}${saved.bot}">Try again</a>.</p>`, 502);
  if (env.X_MAIN_ACCOUNT && me.username.toLowerCase() === String(env.X_MAIN_ACCOUNT).toLowerCase()) {
    return page('That is your personal account', `<p>Nothing was saved. This browser is signed in to X as @${esc(me.username)}. Sign in to x.com here as the bot account, then <a href="${again}${saved.bot}">open the link again</a>.</p>`, 409);
  }
  if (!body.refresh_token || !String(body.scope || '').includes('tweet.write')) return page('X did not grant everything the bot needs', `<p>Nothing was saved. <a href="${again}${saved.bot}">Try again</a> and approve all of it.</p>`, 409);
  const kv = env[BOTS[saved.bot].kv];
  await kv.put('tokens', JSON.stringify({ access_token: body.access_token, refresh_token: body.refresh_token, expires_at: now / 1000 + Number(body.expires_in || 7200), scope: body.scope }));
  await kv.put('account', me.username);   // tells the bot which handle it now is
  const other = saved.bot === 'reply' ? 'index' : 'reply';
  return page(`Connected @${me.username}`, `<p>The ${BOTS[saved.bot].label} now signs in to X as <b>@${esc(me.username)}</b>.</p>
<p><a href="${again}${other}" style="display:inline-block;padding:12px 18px;background:#111;color:#fff;border-radius:6px;text-decoration:none">Now connect the ${BOTS[other].label}</a></p>
<p style="color:#666">Each bot needs its own sign-in. Skip this if the ${BOTS[other].label} is already connected.</p>`);
}
