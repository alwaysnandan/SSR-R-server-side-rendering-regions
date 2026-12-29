# Server-Rendered Sensitive Regions

Reference prototype for a prevention architecture against client-side DOM manipulation in real-time financial sessions. Companion to the DOM Integrity Engine (detection) work.

**Core idea.** Sensitive display regions of a banking page (the account header and each transaction row) are rendered on the server as PNG images and delivered over HMAC-signed, session-bound, nonce-and-timestamp URLs. The client displays pixels; the DOM contains no editable text node for amounts, descriptions, payees, or balances. The surrounding HTML table structure (column headers, sort controls, per-row Edit links, pagination) remains normal interactive DOM.

A parallel, independently signed and content-verified accessibility text channel is delivered per region and consumed only by assistive technology, preserving WCAG 2.1 AA screen-reader support without re-introducing the editable surface.

## Status

Research prototype supporting an IEEE Access submission. Not production software.

## Dependencies

Zero third-party runtime dependencies. The server, PNG encoder, bitmap font, and all tooling use only Node.js standard-library modules (`http`, `url`, `fs`, `path`, `crypto`, `zlib`). No `npm install` is required.

## Quickstart

```bash
node server/index.js
# Open http://localhost:3000/login and sign in as demo / demo.
```

To run the evaluation on a different port:

```bash
PORT=3030 node server/index.js
```

## Repository layout

- `server/`: HTTP server, per-row and per-header renderers, pure-JS PNG encoder, bitmap font, HMAC signing, session state.
- `public/`: client dashboard assets, per-region integrity verifier (`js/client.js`).
- `views/`: dashboard HTML template.
- `eval/`: latency benchmark (`bench_latency.js`), bandwidth comparison (`bench_bandwidth.sh`, uses `cwebp` and `avifenc`), server-side red-team (`redteam_signature.js`), smoke test (`smoke.js`), and manual DevTools walkthrough (`REDTEAM_MANUAL.md`).

## Running the evaluation

```bash
# Per-page latency sweep (writes sample PNGs to eval/results/).
node eval/bench_latency.js

# Cross-format bandwidth comparison (needs: brew install webp libavif).
bash eval/bench_bandwidth.sh

# Server-side red-team (server in one terminal, script in another).
node server/index.js
node eval/redteam_signature.js

# Smoke test (no server required).
node eval/smoke.js
```

## License

MIT.
