# QR from coffee packaging — isolated prototype (#255)

Not part of BrewMate's production UI, not a roaster-page scraper. File picker
or browser-provided camera capture → local QR decode → choose result →
preview public CoffeeJSON data or display a user-clickable HTTPS link. No
automatic navigation, requests to roasters, photo upload, journal writes or
guesses about the coffee. Unknown data are shown verbatim on demand.
HTTPS does not establish a site's identity or trustworthiness. Malformed
CoffeeJSON links, credentials, control characters, non-HTTPS and ambiguous
schemes have no active link. Rendering uses textContent.

## Run
From repository root after locked root dependencies:
```sh
npx vitest run experiments/qr-label-scan
npx vite --config experiments/qr-label-scan/vite.config.ts
npx playwright test --config experiments/qr-label-scan/playwright.config.ts
```
Playwright builds and serves the isolated experiment, not the root application.
The real local jsQR decoder is exercised at 320 and 390 CSS px in Chromium
and WebKit. Network is blocked for external origins; a test takes the loaded
page offline, reads two different photos, then handles an invalid image.
Synthetic fixtures cover multiple codes, rotation, simulated glare, preflight
rejection and stale header reads; real encoded flat-colour JPEG/WebP fixtures
exercise native decode. The path-scoped QR label scan workflow runs both
browser projects on a compiled prototype.
There is no cold-offline PWA installation in this prototype; not tested on
physical phones or the actual coffee package. Limits: 20 MiB input, 50 MP
of declared and decoded dimensions, max side 1600 px, 8 distinct payloads
and bounded attempts. The prototype accepts static 8-bit JPEG (SOF0/1/2),
PNG and WebP; other formats (including HEIC/HEIF, AVIF, GIF, BMP) and known
animation markers are refused before pixel decoding. JPEG SOF/SOS lengths
and component references through the first scan, PNG IHDR/CRC and chunk
bounds, WebP RIFF/chunk bounds and canvas/frame dimensions are validated; malformed headers or
MIME mismatches fail closed. PNG/WebP scan at most 10,000 chunks. This is
declared-dimension preflight, not a full compressed-data validator or
general decompression bomb guarantee. The browser may still allocate
memory while decoding compressed data; check the resulting bitmap too,
including EXIF orientation (a width/height swap is allowed).
When the full image decoder misses adjacent codes, overlapping tiles are tried
and their positions translated before masking. Dense, occluded or tiny codes
can still fail; no claim of general multi-QR completeness.

## Third-party artifact
jsQR 1.4.0, Apache-2.0, https://www.npmjs.com/package/jsqr and
https://github.com/cozmo/jsQR. The uploaded minified script was verified
byte-for-byte against the official npm tarball's dist/jsQR.js after:
```sh
npm pack --ignore-scripts jsqr@1.4.0
tar -xOzf jsqr-1.4.0.tgz package/dist/jsQR.js > jsQR.js
terser jsQR.js --compress --mangle -o jsQR.min.js
```
Terser 5.51.4, already available in root dependency tree; no new dependencies.
SHA256 official unminified: bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859
SHA256 local minified: 41fdad3e08b3a5d181aec269ed222b09df000266bec31125e1a918824c091e1e
License SHA256: c6596eb7be8581c18be736c846fb9173b69eccf6ef94c5135893ec56bd92ba08
npm tarball integrity: sha512-dxLob7q65Xg2DvstYkRpkYtmKm2sPJ9oFhrhmudT1dZvNFFTlroai3AWSpLey/w5vMcLBXRgOJsbXpdN9HzU/A==
Vendored asset in experiment's own public directory (copied into compiled
output). Root lint may report warnings in untouched generated vendor code,
which is not application-authored source.

## Handoff
Source archive supplied by owner, SHA256
8f23e5f80d08adbc7c7603ac980e2177572bd198f1fd64026905787a95bef1c5.
From 8d884a6 main. Archive: 11 unit pass, 16/20 dev-browser pass;
four failures on adjacent similarly sized QR; standalone build omitted decoder;
strict TypeScript errors. Fixes: bounded tile fallback, verified asset placement,
strict preview typing, conservative link handling, compact raw disclosure,
compiled-browser/airplane-after-load scenarios. No app routes, schema or
OCR engine changed.

Modern Web Guidance: validate-origins (URL parsing fallback, not substring
trust), security ("Prefer textContent or innerText over innerHTML"),
content-first-noise-reduction ("Put long or rarely needed content ... in a
details element"). Raw compressed payloads remain accessible without dominating
the main selection screen.

CodeQL #6 follow-up: decode with createImageBitmap, render canvas pixels only,
reject non-raster types (SVG test), never attach untrusted blob URL to DOM.
WebKit/Chromium compiled test still 24/24 before refreshed main merge.
