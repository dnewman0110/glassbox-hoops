// Run by .github/workflows/push-relay.yml. Collects phone pushes that ntfy refused from Cloudflare
// and sends them from here. Prints counts only: this log is public.
const { ACTIONS_ID_TOKEN_REQUEST_URL: url, ACTIONS_ID_TOKEN_REQUEST_TOKEN: tok } = process.env;
const SITE = 'https://glassboxhoops.com';
const id = (await (await fetch(`${url}&audience=glassboxhoops-outbox`, { headers: { authorization: `bearer ${tok}` } })).json()).value;
const auth = { authorization: `Bearer ${id}`, 'content-type': 'application/json' };
const res = await fetch(`${SITE}/api/outbox/take`, { method: 'POST', headers: auth });
if (!res.ok) { console.error(`could not read the queue: HTTP ${res.status}`); process.exit(1); }
const { topic, items } = await res.json();
const done = [];
for (const it of items) {
  const headers = { Title: it.title.replace(/[^\x20-\x7e]/g, ''), Priority: 'high', Tags: 'basketball' };
  if (it.click) { headers.Click = it.click; headers.Actions = `view, Open, ${it.click}, clear=true`; }
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`https://ntfy.sh/${topic}`, { method: 'POST', headers, body: it.message }).catch(() => null);
    if (r && r.ok) { done.push(it.id); break; }
    await new Promise(r2 => setTimeout(r2, 2000));
  }
}
if (done.length) await fetch(`${SITE}/api/outbox/done`, { method: 'POST', headers: auth, body: JSON.stringify({ ids: done }) });
console.log(`${items.length} queued, ${done.length} sent`);
if (done.length < items.length) process.exit(1);
// (2027-01-02: touched to trigger a run while the schedule was not yet firing.)
