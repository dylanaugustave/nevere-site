# Phase 2 contact and download events

The homepage sends its native form submission to `POST /api/contact`. The visible fields and beat inquiry label use the existing markup and styling. A successful D1 write returns a `303` to `/contact-sent`, so refreshing the confirmation does not resend the form. The homepage download link still downloads the MP3 directly and sends a separate background `POST /api/track`. Counts represent homepage download clicks. The event records the catalog slug and the server timestamp.

Both handlers check the request origin, media type, body size and field shape. Contact submissions also check the honeypot, field limits, email syntax and catalog membership. D1 checks quotas and inserts records in one atomic statement. The contact limit is five accepted inquiries per IP or email per rolling hour, with 30 per hour across the site. Tracking allows 24 events per IP per rolling minute and 90 across the site. The database stores a keyed IP digest for rate limiting. Keep the key secret. These controls handle common spam and bursts. Direct automated clients can spoof browser headers, and clients on shared networks use the same quota. A free Turnstile widget with server-side verification is an option if spam warrants a browser challenge.

## Pages dashboard setup

For isolated validation, use the Preview environment of the standalone Pages project. Set up separate production resources only when the production migration is approved.

| Setting | Value |
| --- | --- |
| Build and output | `node cloudflare/build.mjs` and `cloudflare-dist` |
| R2 binding | `BEAT_AUDIO` to `nevere-audio` |
| D1 binding | `SITE_DB` to the intended database. Validation uses `nevere-phase2-validation`. |
| Pages secret | `REQUEST_RATE_SECRET`, generated randomly with `openssl rand -hex 32` |
| Optional notification secret | `RESEND_API_KEY`, scoped to email sending |
| Optional notification variables | `CONTACT_NOTIFY_FROM` for an already verified sender and `CONTACT_NOTIFY_TO` for the intended inbox |

In **Workers & Pages → project → Settings → Bindings**, add the D1 and R2 bindings to the environment serving the deployment. In **Settings → Variables and Secrets**, set the rate limit secret and any notification settings for that environment. Apply the checked-in schema to the intended database before deploying. Replace the name below when applying it to another environment.

```sh
wrangler d1 execute nevere-phase2-validation --remote --file cloudflare/site-schema.sql
```

Set all three notification values to enable email. The acknowledgment still depends on D1 storage, and a notification records `accepted` when the email API accepts it. The email carries the receipt ID and the catalog slug if present. The inquiry text, sender details and IP digest stay in D1. `pending` or `failed` records require operator review. Email delivery is best effort, while the D1 inbox is durable.

## Inbox, analytics and free-tier options

- **D1** is the inbox and the download event store. The Free plan includes 5 million rows read and 100,000 rows written per day, and 5 GB total storage. Indexes also count toward usage. Access to the database dashboard should be limited to authorized operators because the inbox holds names, email addresses and messages. Set an inbox and event retention policy before production cutover.
- **Email** can remain disabled with D1 as the inbox. Cloudflare Email Sending on Workers Free supports verified recipients, and its sender-domain onboarding needs Cloudflare DNS. Optional Resend notifications fit its free limit of 100 emails per day and 3,000 per month when using an already verified sender. Sender onboarding may require DNS changes. Verify provider acceptance and inbox arrival separately when email is configured.
- **Analytics** read directly from D1 retains the exact accepted clicks and supports counts by beat and time. Cloudflare Web Analytics can provide site-wide traffic metrics. Workers Analytics Engine is an alternative for higher-volume events and has a Workers Free allowance, with sampling possible. This phase uses one D1 database and no analytics beacon. Pages Functions requests share the Workers Free daily quota with the existing R2 routes.

```sql
SELECT id, datetime(created_at, 'unixepoch'), beat, notification_status
FROM contact_submissions ORDER BY created_at DESC LIMIT 20;

SELECT date(created_at, 'unixepoch') AS day, beat, count(*) AS clicks
FROM download_events GROUP BY day, beat ORDER BY day DESC, clicks DESC;
```

## Verification

Use a fresh local D1 fixture for quota tests. Apply `site-schema.sql` locally with Wrangler and start the built Pages app with `SITE_DB`, a local-only `REQUEST_RATE_SECRET`, and the existing `BEAT_AUDIO` binding. `node cloudflare/test-phase2.mjs` exercises both APIs, including concurrent quota checks. For an isolated deployment, run the following Chromium check. It records one synthetic inquiry and one download event.

```sh
python cloudflare/test-phase2-browser.py https://YOUR-ISOLATED-PREVIEW.pages.dev phase2-your-test-id
```

Check D1 for the matching test email, expected beat and message, and a `po-mans-dreams` download event. The browser check also verifies the native success page, MP3 filename and file hash. Run `cloudflare/test-http.mjs` and `cloudflare/test-browser.py` against the same origin to verify the Phase 1 audio contract.

[Pages bindings](https://developers.cloudflare.com/pages/functions/bindings/) · [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) · [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) · [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) · [Resend pricing](https://resend.com/pricing) · [Analytics Engine pricing](https://developers.cloudflare.com/analytics/analytics-engine/pricing/) · [Turnstile](https://developers.cloudflare.com/turnstile/)
