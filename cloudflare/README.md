# Cloudflare Pages audio migration

See [Phase 2 contact and tracking](phase2.md) for the D1 schema, contact form, download events and dashboard setup.

The Pages build copies the checked-in site files listed in `cloudflare/assets.mjs`. The build writes `cloudflare-dist`, with the 24 beat pages, the homepage, terms, the 404 page, public images, the license PDF, robots.txt and the sitemap. Pages consumes `_headers` and `_routes.json` as deployment metadata. The output is rebuilt from the allowlist on each run.

The browser still loads audio from each original `/<filename>.mp3` URL. The 26 routes include the 24 catalog tracks and the previously public `askew.mp3` and `no-collision.mp3`. Each object key in R2 must be the exact filename at the bucket root. The 26 objects total 104,648,404 bytes.

## Dashboard configuration after push and deployment approval

1. In **R2 Object Storage**, create a private **Standard** bucket such as `nevere-audio-preview`. Keep **Public Development URL** disabled, and leave **Custom Domains** empty. Upload only the files in `audioFiles` in `cloudflare/assets.mjs`. Keep their names, bytes and `audio/mpeg` content type. Use the repository files from the same revision as the Pages build. Review the account's R2 signup and billing requirements before enabling R2.
2. In **Workers & Pages**, create a separate Git-connected **Pages** project for validation. Select `dylanaugustave/nevere-site` and use `migration/cloudflare` as the production branch of that separate test project. This puts the validation build on its own `pages.dev` hostname. Under **Settings → Build → Branch control**, turn off preview builds for other branches.
3. Configure the build with these settings.

   | Setting | Value |
   | --- | --- |
   | Framework preset | None |
   | Root directory | Repository root, leave blank |
   | Build command | `node cloudflare/build.mjs` |
   | Build output directory | `cloudflare-dist` |
   | Build variable | `SKIP_DEPENDENCY_INSTALL=1` |
   | Build variable | `NODE_VERSION=22.23.4` |
   | Functions compatibility date | `2026-12-01` |

4. Under **Settings → Bindings → Add → R2 bucket**, set **Variable name** to `BEAT_AUDIO`, and select `nevere-audio-preview`. For the isolated project above, configure the **Production** environment because the test branch is that project's production branch. If using a branch preview on an existing project instead, configure the **Preview** environment binding. When production is approved separately, bind `BEAT_AUDIO` in the production project's **Production** environment to its intended private bucket with the same set of object keys. Redeploy the selected build once the binding is in place.
5. Use the isolated `pages.dev` URL for the HTTP and Chromium checks below. Compare every remote object's bytes with this checkout before promoting the deployment. Keep that deployment on `pages.dev` during this phase. A Pages Functions deployment needs Git integration or the Wrangler CLI with Functions support. The Pages dashboard's drag-and-drop uploader handles static assets only.

[Pages build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/) · [Build variables](https://developers.cloudflare.com/pages/configuration/build-image/) · [R2 bindings](https://developers.cloudflare.com/pages/functions/bindings/#r2-buckets) · [Branch controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/) · [Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)

## Local verification

Run from the repository root with Node.js 22 or later and an installed Wrangler 4 CLI. The following example uses Wrangler's local R2 storage.

```sh
node cloudflare/build.mjs
state_dir=$(mktemp -d)
node --input-type=module -e 'import { audioFiles } from "./cloudflare/assets.mjs"; console.log(audioFiles.join("\n"))' |
  while IFS= read -r file; do
    wrangler r2 object put "nevere-audio-local/$file" \
      --file "$file" --content-type audio/mpeg --local --persist-to "$state_dir" || exit 1
  done

wrangler pages dev cloudflare-dist --ip 127.0.0.1 --port 8794 \
  --r2 BEAT_AUDIO=nevere-audio-local --persist-to "$state_dir" \
  --compatibility-date 2026-12-01
```

In a second terminal, run the HTTP suite and the Chromium suite. The Chromium suite uses the Python `playwright` package and its bundled Chromium. Set `CHROMIUM_PATH` to use an installed Chromium instead. Both scripts accept the deployed test project's origin as an optional argument.

```sh
node cloudflare/test-http.mjs
python cloudflare/test-browser.py
```

The HTTP suite checks the build allowlist, excluded file paths, exact full and partial bytes, response headers, range syntax, and cache validators. Check `/_headers` and `/_routes.json` with the deployed Pages origin. Wrangler's local static server handles these two files differently from Pages asset upload. The Chromium suite checks repeated seeks in both players, two section loop wraps, full-track looping, playing and paused transfers, the resume button, and the filename and bytes of a browser download on each of the 24 beat pages. It also checks that Chromium reuses a cached MP3. Its autoplay setting makes the playing-transfer test deterministic. Browser-specific autoplay behavior and Cloudflare edge behavior are part of hosted validation.

## HTTP behavior and costs

| Request | Response |
| --- | --- |
| `GET` without a range | `200` with the full MP3 |
| `HEAD`, including a `Range` header | `200` with the full representation's metadata and no body |
| Satisfiable bounded, open-ended or suffix range | `206` with the exact byte count and `Content-Range` |
| Unsatisfiable single range | `416` with `Content-Range: bytes */<size>` |
| Malformed range, unknown unit or multiple ranges | The Range header is ignored, returning `200` |
| `If-Range` with the current strong ETag | The requested range is served |
| `If-Range` with any other value, including an upload date | `200` with the full MP3 |
| Matching `If-None-Match` | `304`, including when accompanied by `Range` |

Audio keeps a one-year immutable browser cache policy with a strong ETag. Upload changed audio to a versioned URL in a future release because existing browser caches can keep serving the old bytes at an immutable URL. The Function sets `no-transform` to protect byte offsets. Each origin read goes directly to R2. A missing object returns `404`. Binding or storage errors before streaming begins return a retryable `503`.

Estimated ongoing cost is **$0/month within the account's free limits**. This build uses about 0.105 GB of Standard R2 storage and 26 Class A writes to seed a bucket. Standard R2 includes 10 GB-month, 1 million Class A operations and 10 million Class B operations per month, with free internet egress. An ordinary full GET or HEAD uses one Class B operation. A served range normally uses two (HEAD and GET). A client can make multiple range requests per play and each Function request counts toward the shared Workers Free quota of 100,000 per day. Static pages and artwork do not invoke the Function. R2 Class B overage is $0.36 per million, while Workers Paid starts at $5/month plus applicable usage. Actual costs depend on traffic and other usage on the account.

[RFC 9110 range requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
