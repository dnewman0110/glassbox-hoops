# Deploy: domain, DNS, hosting

One vendor for domain, DNS, CDN, compute, storage and the nightly job: Cloudflare.

## Cost (per year)

| Item | Cost |
|---|---|
| `.com` domain, Cloudflare Registrar (at cost, same price on renewal) | about $10.50 |
| Workers Paid plan ($5/month) — needed because the nightly job exceeds the free plan's 10 ms CPU limit | $60 |
| DNS, TLS certificate, CDN, KV storage, static asset requests | included |
| CollegeBasketballData.com API — free tier is 1,000 calls/month; a normal night uses 5 | $0 |
| Optional: API Tier 1 ($1/month, 5,000 calls) if the per-conference fallback kicks in (about 35 calls/night) | $12 |
| **Total** | **about $70–83 a year** |

Prices checked 2026-12-31; confirm at checkout.

## Steps

1. **Cloudflare account + domain.** Create an account at cloudflare.com, then Domain Registration → Register Domains.
   Buying it there sets up DNS automatically. (Name ideas: glassboxhoops.com, openovr.com — availability not checked.)
2. **Workers Paid.** Workers & Pages → Plans → Workers Paid.
3. **Create the storage namespace** and paste the id it prints into `wrangler.jsonc` (`REPLACE_WITH_KV_NAMESPACE_ID`):

       npm install
       npx wrangler login
       npx wrangler kv namespace create DATA

4. **Secrets.** Get a free API key at https://collegebasketballdata.com/key, then:

       npx wrangler secret put CBBD_API_KEY
       npx wrangler secret put ADMIN_TOKEN      # any long random string; protects the manual refresh

5. **Attach the domain.** In `wrangler.jsonc`, uncomment `routes` and put your domain in. Then:

       npx wrangler deploy

6. **First data load — do this by hand and look at the output.**

       curl -X POST https://YOURDOMAIN/api/admin/refresh -H "Authorization: Bearer YOUR_ADMIN_TOKEN"

   Expect JSON with `season`, `updatedAt` and `apiCalls` (5 normally; ~35 means the fallback ran — consider Tier 1).
   Then open the site: the orange DEMO banner should be gone and real names should appear.
   If it errors, `npx wrangler tail` shows why. The job refuses to publish a thin or empty pull, so a bad
   night leaves yesterday's data in place.

After that it refreshes itself every night at 10:17 UTC (`triggers.crons` in `wrangler.jsonc`).

## Renaming

The name appears in `public/index.html` (title, wordmark) and `wrangler.jsonc` (`name`). Nothing else depends on it.

## Data terms

CollegeBasketballData.com permits use in public websites under its Terms of Use; the site footer credits the
source. Read the current terms before launch: https://collegefootballdata.com/terms
