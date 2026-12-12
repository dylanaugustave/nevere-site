# Cloudflare production setup

The permanent Direct Upload project is `nevere-site-production`, with `release/cloudflare` as its production branch. The staging address is `https://nevere-site-production.pages.dev`. The migration branch still feeds the separate `nevere-audio-check-10ab549` preview. The production release workflow publishes only to the permanent Pages project. Domain association and DNS cutover require separate approval. [Cutover and rollback plan](production-readiness.md)

## Cloudflare bindings

Under **Workers & Pages → nevere-site-production → Settings**, select **Production**. The following settings are provisioned.

| Setting | Value |
| --- | --- |
| R2 binding | `BEAT_AUDIO` → private Standard bucket `nevere-audio` |
| D1 binding | `SITE_DB` → `nevere-production` (`e2f87e45-4740-4ac0-8086-a97f25d09fe6`) |
| Encrypted variable | `REQUEST_RATE_SECRET` dedicated to production |
| Compatibility date | `2026-12-01` |

The production database has the contact inbox and download-event tables. The preview database and its rate secret are separate. The shared bucket holds immutable revisions. Preview publishes any new audio to R2, and the production workflow checks each required key and checksum using read-only access before deploying.

## GitHub release environment

Use **Settings → Environments → New environment** to create `cloudflare-production`. Under **Deployment branches and tags**, select **Selected branches and tags** and add the branch rule `release/cloudflare`. Configure required reviewers and prevention of self-review where available. Keep the preview environment and its credentials in place. [GitHub deployment environments](https://docs.github.com/en/actions/deployment/targeting-different-environments/managing-environments-for-deployment)

Add these values to `cloudflare-production`.

| Type | Name | Value |
| --- | --- | --- |
| Environment variable | `CLOUDFLARE_ACCOUNT_ID` | `0c14fa73ba32e9587e4aed0f0a9bf722` |
| Environment variable | `CLOUDFLARE_PRODUCTION_D1_ID` | `e2f87e45-4740-4ac0-8086-a97f25d09fe6` |
| Environment secret | `CLOUDFLARE_PAGES_TOKEN` | A dedicated API token with **Account → Cloudflare Pages → Edit**, limited to this Cloudflare account. The API permission is account-scoped. The release script independently checks the exact project and branch. |
| Environment secret | `CLOUDFLARE_R2_ACCESS_KEY_ID` | **Access Key ID** from the production R2 credential below. |
| Environment secret | `CLOUDFLARE_R2_SECRET_ACCESS_KEY` | **Secret Access Key** from that same credential. |

In Cloudflare, create the Pages credential under **Manage Account → Account API Tokens**. For R2, open **R2 Object Storage → Overview → API Tokens → Manage → Create Account API token**, choose **Object Read only**, and select only `nevere-audio`. Copy token values directly into GitHub’s environment secret fields. The production runner does not need D1 API credentials. [Cloudflare API tokens](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/) · [R2 credentials](https://developers.cloudflare.com/r2/api/tokens/)

### Release gates

- A push to `release/cloudflare` builds and tests the catalog. The release job additionally requires the repository Actions variable `ENABLE_CLOUDFLARE_PRODUCTION` to be `true` and `[cloudflare production release]` in the tip commit message.
- Keep the variable unset or `false` during setup. To validate unattended releases once credentials and reviewers are ready, enable it under **Settings → Secrets and variables → Actions → Variables**. Push an approved release-branch tip with the marker and review the deployment. The job confirms the selected SHA is still the release tip, verifies the production target and bindings, checks R2 without writing, deploys, and runs smoke checks on the immutable deployment URL. The marker and review apply to Pages deployment. Domain cutover remains a separate change.
- For an audio update, let the migration preview upload and verify the revision before promoting that candidate. Production will stop if a file is missing or has a different checksum. Keep prior R2 keys available for rollback.

## Contact notifications

The production form stores submissions in D1 with email disabled until the three Resend values are configured. You can configure email before cutover if you already control a verified Resend sending domain. A new sender domain needs the exact provider-supplied DNS records and separate DNS approval.

In **nevere-site-production → Settings → Variables and Secrets → Production**, set `RESEND_API_KEY` as an encrypted sending-only key restricted to the verified domain. Set `CONTACT_NOTIFY_FROM` to the verified sender and `CONTACT_NOTIFY_TO` to the approved operator inbox. Deploy again, submit an authorized test from the production validation host, then confirm the D1 row, the Resend delivery event, and actual inbox arrival. The email points to the D1 receipt. D1 remains the durable inbox. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)

## Indexing and cutover checks

The production `pages.dev` hostname and its deployment URLs return `X-Robots-Tag: noindex` on the site and audio. The rule is scoped to Pages hostnames. The homepage, beat and terms canonicals, Open Graph URLs, robots sitemap reference, and sitemap continue to use `https://neverebeats.com`. Existing beat paths, audio paths, and the legacy terms alias are preserved. The live Search Console verification stays in DNS. Include the apex verification TXT in the authoritative zone transfer and recheck Search Console after an approved cutover. [Cloudflare Pages indexing controls](https://developers.cloudflare.com/pages/configuration/headers/#prevent-your-pagesdev-urls-showing-in-search-results)
