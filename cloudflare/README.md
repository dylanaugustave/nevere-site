# Cloudflare Pages audio migration

See [Phase 2 contact and tracking](phase2.md) for the D1 schema, contact form, download events and dashboard setup.

See [Production setup](production-setup.md) for the permanent project, release branch, scoped credentials and email settings.

See [Phase 3 catalog and deployment](phase3.md) for the current Pages project, Preview bindings, GitHub Actions setup and catalog editing workflow. The build generates the homepage, beat pages and sitemap from `catalog.json` and copies the static files in the public allowlist. The original 26 MP3 filenames remain available. Changed and new tracks also have immutable URLs keyed by their SHA-256.

## Local verification

Run from the repository root with Node.js 22 or later and an installed Wrangler 4 CLI. The following example uses Wrangler's local R2 storage.

```sh
node cloudflare/build.mjs
state_dir=$(mktemp -d)
node --input-type=module -e 'import m from "./.cloudflare-runtime/audio.json" with {type:"json"}; for (const [file, {key}] of Object.entries(m)) console.log(file, key)' |
  while read -r file key; do
    wrangler r2 object put "nevere-audio-local/$key" \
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

Original MP3s and SHA-256 versioned URLs keep a one-year immutable browser cache policy and a strong ETag. The bare URL of a changed MP3 serves the current version and revalidates after five minutes. The Function sets `no-transform` to protect byte offsets. Each origin read goes directly to R2. A missing object returns `404`. Binding or storage errors before streaming begins return a retryable `503`.

Estimated ongoing cost is **$0/month within the account's free limits**. This build uses about 0.105 GB of Standard R2 storage and 26 Class A writes to seed a bucket. Standard R2 includes 10 GB-month, 1 million Class A operations and 10 million Class B operations per month, with free internet egress. An ordinary full GET or HEAD uses one Class B operation. A served range normally uses two (HEAD and GET). A client can make multiple range requests per play and each Function request counts toward the shared Workers Free quota of 100,000 per day. Static pages and artwork do not invoke the Function. R2 Class B overage is $0.36 per million, while Workers Paid starts at $5/month plus applicable usage. Actual costs depend on traffic and other usage on the account.

[RFC 9110 range requests](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests) · [R2 pricing](https://developers.cloudflare.com/r2/pricing/) · [Pages Functions pricing](https://developers.cloudflare.com/pages/functions/pricing/) · [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
