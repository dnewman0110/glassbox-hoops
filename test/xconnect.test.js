import test from 'node:test';
import assert from 'node:assert/strict';
import { CALLBACK, callback, connect } from '../src/xconnect.js';

const kv = () => { const m = new Map(); return { m, get: async (k, t) => (m.has(k) ? (t === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, v); }, delete: async k => { m.delete(k); } }; };
const setup = () => { const env = { DATA: kv(), REPLY_KV: kv(), INDEX_KV: kv(), X_CLIENT_ID: 'cid', X_CLIENT_SECRET: 'sec', X_MAIN_ACCOUNT: 'MainGuy' }; env.DATA.m.set('xconnect:key', 'K'); return env; };
const x = username => async url => (String(url).includes('oauth2/token')
  ? new Response(JSON.stringify({ access_token: 'at', refresh_token: 'rt', expires_in: 7200, scope: 'tweet.read tweet.write users.read offline.access' }))
  : new Response(JSON.stringify({ data: { username, name: 'x' } })));
async function start(env, bot) {
  const res = await connect(env, new URL('https://glassboxhoops.com/api/x/connect?k=K&for=' + bot), 1e12);
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get('location'));
  assert.equal(to.searchParams.get('redirect_uri'), CALLBACK);
  return to.searchParams.get('state');
}

test('the connect link needs the key', async () => {
  const env = setup();
  assert.equal((await connect(env, new URL('https://glassboxhoops.com/api/x/connect?k=wrong'))).status, 403);
  assert.equal((await connect(env, new URL('https://glassboxhoops.com/api/x/connect'))).status, 403);
});

test('signing in stores the tokens and handle for the chosen bot only', async () => {
  const env = setup();
  const state = await start(env, 'index');
  const res = await callback(env, new URL('https://glassboxhoops.com/api/x/callback?code=c&state=' + state), x('GlassboxBot'), 1e12);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(env.INDEX_KV.m.get('tokens')).refresh_token, 'rt');
  assert.equal(env.INDEX_KV.m.get('account'), 'GlassboxBot');
  assert.equal(env.REPLY_KV.m.size, 0);
  assert.equal([...env.DATA.m.keys()].some(k => k.startsWith('xconnect:state')), false);   // nothing is stored between the two steps
  // an altered or expired return trip is refused
  assert.equal((await callback(env, new URL('https://glassboxhoops.com/api/x/callback?code=c&state=' + state.slice(0, -2) + 'AA'), x('GlassboxBot'), 1e12)).status, 400);
  assert.equal((await callback(env, new URL('https://glassboxhoops.com/api/x/callback?code=c&state=' + state), x('GlassboxBot'), 1e12 + 16 * 60 * 1000)).status, 400);
  assert.equal((await callback(env, new URL('https://glassboxhoops.com/api/x/callback?state=' + state), x('GlassboxBot'), 1e12)).status, 400);
});

test('the personal account is refused and nothing is saved', async () => {
  const env = setup();
  const state = await start(env, 'reply');
  const res = await callback(env, new URL('https://glassboxhoops.com/api/x/callback?code=c&state=' + state), x('mainguy'), 1e12);
  assert.equal(res.status, 409);
  assert.equal(env.REPLY_KV.m.size, 0);
});
