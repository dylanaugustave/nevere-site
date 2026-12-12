# Catalog and isolated deployment

## Add or update a beat

1. Work on `migration/cloudflare`. Add the original MP3 at the repository root as `<slug>.mp3`. Keep audio bytes unchanged when moving an existing MP3. GitHub accepts an individual file up to 100 MiB using Git and up to 25 MiB using the web uploader.
2. Add a record to the `beats` array in [catalog.json](../catalog.json). Array order controls the homepage order. Choose a unique numeric string ID of two to six digits, a unique lowercase hyphenated slug, a title, an integer BPM, a key and lists of display `tags` and `filterTags`. Existing entries have stable IDs and slugs. The slug determines public links, filenames, form prefilling and tracking.
3. Optionally supply 28 normalized `peaks` between 0 and 1, `root` (waveform seed), `loudness`, `lufs`, or custom `homeDownload` and `download` filenames. Without peaks the existing player draws its fallback waveform. Existing `legacyAudioSha256` values are the original R2 fingerprints. Leave them intact when replacing an MP3 and omit them on new tracks.
4. Run `npm run build` and `node --test cloudflare/catalog.test.mjs` on Node.js 24. Keep the catalog edit and MP3 in the same commit. To replace audio, commit the new bytes under the same filename. To edit metadata alone, commit only `catalog.json`.
5. Push to `migration/cloudflare` and review the **Cloudflare migration preview** run. Once the deployment job is enabled, it posts the immutable preview URL in the deploy step. The stable branch alias is `https://migration-cloudflare.nevere-audio-check-10ab549.pages.dev`.

The `unlistedAudio` array keeps `askew.mp3` and `no-collision.mp3` addressable at their original URLs. Unlisted files are absent from homepage, beat pages, sitemap and Phase 2 validation. The build writes the Pages output to the ignored `cloudflare-dist` directory and the private R2 manifest to the ignored `.cloudflare-runtime` directory.

With ChatGPT's GitHub integration, specify the repository, migration branch, intended metadata or design changes, and whether to push. Ask ChatGPT to update `catalog.json` and report the workflow result and preview URL. For binary audio, use the GitHub web uploader or commit via Git if the integration cannot ingest the supplied MP3 as an exact binary. Supply the branch, path and SHA-256 when possible so ChatGPT can verify it and pair it with the catalog change. For site-wide design edits, use [the templates](templates/) and keep shared artwork, terms and license in the public allowlist. The obsolete `site-source.mjs` has no build or deployment role. PR #2 is independent.

## Enable isolated deployments from GitHub Actions

Keep the **Direct Upload** Pages project `nevere-audio-check-10ab549` and its placeholder production branch `phase1-unpublished`. Use its **Preview** environment and its existing encrypted `REQUEST_RATE_SECRET`. Set `BEAT_AUDIO` to the private Standard bucket `nevere-audio` and `SITE_DB` to the initialized `nevere-phase2-validation` D1 database. The deploy script supplies those binding definitions for each preview. Keep the R2 public development URL disabled and the bucket without custom domains. Cloudflare's [Pages bindings](https://developers.cloudflare.com/pages/functions/bindings/#r2-buckets) and [Phase 2 setup](phase2.md) describe the database migrations and secret.

In GitHub **Settings → Environments**, create `cloudflare-preview` and restrict deployment branches to `migration/cloudflare`. Set these environment values.

| Type | Name | Value |
| --- | --- | --- |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | ID of the account hosting the isolated project |
| Variable | `CLOUDFLARE_PREVIEW_D1_ID` | ID of the initialized validation D1 database |
| Secret | `CLOUDFLARE_PAGES_TOKEN` | Account API token with **Cloudflare Pages Edit**, limited to the hosting account |
| Secret | `CLOUDFLARE_R2_TOKEN` | R2 REST API token with object read/write, limited to `nevere-audio` where available |

Use the R2 [REST API token value](https://developers.cloudflare.com/r2/api/tokens/#get-api-token-value), not the S3 access key pair. If bucket-level scoping is unavailable for the credential type, leave the automated deploy gate off until the scope is acceptable. Keep the two credentials separate and rotate each independently. The script checks the exact project and placeholder production branch before it writes. Set repository **Settings → Secrets and variables → Actions → Variables → `ENABLE_CLOUDFLARE_PREVIEW`** to `true` only after configuration. That gate affects deployment only. Catalog checks run on every migration branch push.

The workflow deploys the current branch tip, then checks generated pages, the sitemap, an exact byte range and both API routes. Run it manually on `migration/cloudflare` with `full_regression` selected to run the full HTTP and Chromium suites. Run `python cloudflare/test-phase2-browser.py <preview-url> <phase2-test-marker>` separately for an actual synthetic contact submission and download event. Confirm delivery with a filtered query against the validation D1 database. This writes test records, so run it against the isolated preview.

## Audio synchronization and rollback

The deploy command lists existing R2 keys once per page and checks object length and MD5 against the checkout. It uploads only missing keys and checks the upload response. Original bytes keep their existing root keys. Each new or updated file gets a key under `catalog-audio/<sha256>/<filename>`. Generated pages request the original audio path with a digest query for that revision. The bare path still resolves the deployed revision. Old digest URLs continue to resolve for allowlisted filenames. Clients that cached the bare URL as immutable before an update can retain the earlier bytes there until that cache expires. The generated links switch revisions immediately.

Rollback by reverting the catalog commit on the migration branch and deploying again. The prior audio keys stay available, so a normal rollback needs no reupload. The workflow never deletes R2 objects. Review inactive revision keys before any retention cleanup because earlier deployment URLs can still use them. A missing or mismatched object at an expected immutable key stops deployment.

Metadata-only deploys generally use one R2 list call for this catalog and zero uploads. The current catalog uses roughly 105 MB before revisions. [R2’s free monthly tier](https://developers.cloudflare.com/r2/pricing/) includes 10 GB-month of Standard storage, 1 million Class A operations and 10 million Class B operations. Preview requests also use the existing Pages Functions and D1 allowances. GitHub-hosted standard runners for this public repository are [free](https://docs.github.com/en/billing/concepts/product-billing/github-actions). Expected incremental hosting cost is $0 within those limits. Track retained audio versions and combined account traffic as the site grows.

Pages allows [100 Functions route rules](https://developers.cloudflare.com/pages/functions/routing/#limits). The two API routes leave 98 exact MP3 routes, including the two unlisted files. The build checks this limit before deploying. Moving to a grouped route requires a separate compatibility review for the original root-level URLs.
