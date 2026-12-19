<p align="center">
  <img src="docs/logo.png" alt="hodoku logo" width="128" style="border-radius: 24px;" />
</p>

<h1 align="center">hodoku (解く)</h1>

<p align="center">
  <strong>Whole-Bundle &amp; Binary Reverse-Engineering, Verified API Synthesizer &amp; Live App Rebuilder</strong><br />
  Powered by <strong>SubQ Savant 1.4</strong> (4,194,304-token context window &middot; zero RAG)
</p>

<p align="center">
  <a href="https://hodoku.megumii.xyz"><strong>Live Interactive Showcase (hodoku.megumii.xyz)</strong></a>
  &nbsp;&middot;&nbsp;
  <a href="#recorded-benchmarks">Benchmarks</a>
  &nbsp;&middot;&nbsp;
  <a href="#how-it-works">Pipeline</a>
  &nbsp;&middot;&nbsp;
  <a href="#supported-input-formats">Formats</a>
  &nbsp;&middot;&nbsp;
  <a href="#quick-start">Quick Start</a>
</p>

---

## Why 4M Context Is Required (Zero RAG)

> *Minified JavaScript, compiled DEX pools, and desktop `.asar` bundles are mathematically immune to chunked vector RAG. Vector search cannot retrieve `function a(t,e)` when its real meaning only exists 180,000 lines away in an auth interceptor, router table, IPC handler, or payload schema.*

Small-context models and RAG pipelines fail here because slicing a production bundle destroys cross-file symbol resolution and hides endpoints behind single-letter identifiers. **hodoku** feeds the **entire** extracted bundle into SubQ Savant 1.4 in **one single request** with zero chunking and zero vector retrieval — then deterministically verifies every finding verbatim against the raw bundle bytes (`matchedFile:matchedOffset`).

---

## Recorded Benchmarks

Four real production runs executed against **SubQ Savant 1.4 (`subq-savant-1.4`)** are bundled and browsable live at **[hodoku.megumii.xyz](https://hodoku.megumii.xyz)**:

| Target | Surface | Context Used | Verbatim Verified | Highlight | Rebuilt Output |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Phantom v26.5.0** (256 MB) | Android `.apk` | **3,832,752 tok** (`91.4%` of 4M) | **26 / 26 (100%)** | 64K BM25 RAG missed **23 / 26** findings | 16 clean files + 86 KB Live App (real MWA / Seed Vault traces) |
| **mermaid.live** | Live Web SPA | **1,879,185 tok** | **91.7%** | 15 endpoints reconstructed | 10 clean files + 48.7 KB Live Editor (offline SVG renderer) |
| **Discord Desktop** (`app.asar` + `core.asar`) | Electron `.asar` | **1,818,994 tok** | **33 / 33 (100%)** | 14 endpoints reconstructed | 11 clean files + 23.7 KB Live Updater (`DISCORD_SPLASH_UPDATE_STATE` IPC trace) |
| **Hermes Mobile** (25 MB) | Android `.apk` | **971,852 tok** | **94.3%** | 15 endpoints reconstructed | 12 clean files + 63.3 KB Live App |

---

## How It Works

```mermaid
flowchart LR
    A["Input<br/>URL / APK / ASAR / EXE / HAR"] --> B["ingest.ts<br/>Extract &amp; Package"]
    B --> C["savant.ts<br/>1-Request 4M SSE Stream"]
    C --> D["verify.ts<br/>Byte-Level Verifier &amp; 64K RAG Ablation"]
    C --> E["rebuild.ts<br/>Clean TS Repo (.zip) &amp; Live App"]
    D --> F["Web UI / CLI Output<br/>OpenAPI 3.1 &middot; SDK &middot; Graph"]
    E --> F
```

1. **Whole-Bundle & Multi-Surface Packaging (`src/core/ingest.ts`)**:
   - **Live URL Crawl**: Fetches a web app's HTML, `<script src>`, `modulepreload` chunks, CSS design tokens, inline scripts, and lazy chunks into one unified `<bundle_file>` envelope (up to 80 chunks).
   - **Deep APK Extraction**: Auto-runs `jadx` (if installed) and parses full DEX string/class/method/type pools (`classes*.dex`), Flutter AOT snapshot strings (`libapp.so`), React Native/WebView JS bundles, `AndroidManifest.xml`, and `resources.arsc`.
   - **Universal Binary & Archive Unpacking**: Pure-Node Electron `.asar` unpacking, PE `.exe`/`.dll` ASCII + UTF-16LE extraction, `.ipa`, `.crx`/`.xpi`, `.jar`/`.war`/`.whl`, `.wasm`, and DevTools `.har`.
   - **ContextMax Multi-Surface Stack**: Combine multiple live web URLs, APKs, binaries, and `.har` captures into one single request (up to ~3.6M estimated tokens).

2. **Single-Pass Dissection & Auto-Rebuild (`src/core/savant.ts`)**:
   - Streams the entire bundle in **1 API request** (`POST https://api.subq.ai/v1/chat/completions`, `stream: true`, `AbortSignal.timeout(3_600_000)`) with zero chunking and zero RAG.
   - Uses **dynamic 4M-aware `computeDynamicMaxTokens`** (calibrated with a `1.09x` BPE density multiplier, scaling up to `256,000` `max_tokens`) so output capacity adapts to bundle size instead of clamping early.
   - Uses **delimited output sections** (`<<<HODOKU_JSON>>>`, `<<<HODOKU_OPENAPI>>>`, `<<<HODOKU_SDK>>>`, `<<<HODOKU_REBUILD_META>>>`, `<<<HODOKU_LIVE_APP>>>`, `<<<HODOKU_FILE>>>`) instead of fragile monolithic JSON strings, placing the live app before multi-file outputs.
   - Includes a **partial-stream salvage guard**: if a connection drops after `<<<END_HODOKU_JSON>>>` arrives, completed analysis data is still recovered instead of discarding the run.
   - Reconstructs **Architecture Graph**, **Verified API/WS/GraphQL Endpoints**, **Minified Symbol Rosetta Stone**, **Hidden Surfaces**, **OpenAPI 3.1 (`openapi.yaml`)**, **TypeScript SDK (`client.ts`)**, and optionally runs **Auto-Rebuild** in the same request.

3. **Pass-2 On-Demand Rebuilder (`src/core/rebuild.ts`)**:
   - Reconstructs a clean, deobfuscated multi-file TypeScript repository (downloadable as `.zip` with an interactive file-tree explorer) using `effort: "low"` by default with dynamic `max_tokens`.
   - Synthesizes a **self-contained HTML5/CSS/JS Live App** that boots inside a sandboxed Desktop/Mobile preview iframe.
   - Rebuild outputs are clean functional reconstructions informed by the extracted bundle, not byte-for-byte original source recovery.

4. **Deterministic Verification & 64K RAG Ablation (`src/core/verify.ts`)**:
   - Verifies every endpoint, minified symbol, and hidden surface returned by Savant verbatim against the raw bundle bytes (`matchedFile:matchedOffset`).
   - Runs a real **64K-token chunked BM25/RAG baseline** (top-16 &times; 4K chunks) on the exact same bundle to measure how many verified findings chunked RAG misses.

---

## Supported Input Formats

| Format / Source | What Hodoku Extracts |
| :--- | :--- |
| **Live Web URLs** | HTML, `<script src>`, `modulepreload`, inline JS, CSS design tokens, and lazy chunks (up to 80 chunks) |
| **Android `.apk`** | `classes*.dex` string/class/method/type pools, Flutter AOT `libapp.so`, RN/WebView JS, `AndroidManifest.xml`, `resources.arsc`, optional `jadx` |
| **Electron `.asar`** | Pure-Node archive unpacking (stack multiple archives such as `app.asar` + `core.asar`) |
| **Windows `.exe` / `.dll`** | Embedded ASCII and UTF-16LE strings, URLs, IPC names, and manifest metadata |
| **iOS `.ipa`** | Extracted bundle plists, Mach-O strings, and embedded web/JS assets |
| **Browser Extensions `.crx` / `.xpi`** | Manifests, background/content scripts, and extension assets |
| **JVM / Python `.jar` / `.war` / `.whl`** | Archive inspection of source/bytecode metadata and string pools |
| **WebAssembly `.wasm`** | Binary module inspection and extracted string/import/export tables |
| **DevTools `.har`** | Full recorded HTTP/GraphQL/WebSocket request and response captures |
| **ContextMax Stack** | Combine multiple surfaces (URLs + APKs + `.asar` + `.har`) in a single request |

*(Server upload limit is 500 MB via `multer`.)*

---

## Web UI Features

- **iOS Liquid Glass Interface** with custom dark scrollbars, animated orbital logo loader, and responsive layout.
- **Concurrent Multi-Job Runner** with isolated per-job activity logs, **Cancel** button (`AbortController` wired to `res.on("close")`), and cached run switching.
- **Interactive SVG Architecture Graph**, **Symbol Rosetta Stone**, and **Why RAG Fails** side-by-side ablation view.
- **OpenAPI 3.1 & TypeScript SDK** viewer and exporter.
- **Rebuild Clean Source** file-tree explorer with client-side `.zip` generation (`zipBuilder.ts`).
- **Sandboxed Live Rebuilt App** preview iframe with Desktop/Mobile viewport toggle.
- **Automatic Static Showcase Mode** when deployed to Vercel (`hodoku.megumii.xyz`) so anyone can inspect all four real runs without an API key.

---

## Quick Start

### 1. Install & Configure

```bash
npm install
cp .env.example .env
```

Edit `.env` with your credentials:

| Variable | Description |
| :--- | :--- |
| `SUBQ_API_KEY` | Your SubQ API key (required for live runs) |
| `SUBQ_BASE_URL` | SubQ OpenAI-compatible base URL (`https://api.subq.ai/v1`) |
| `SUBQ_MODEL` | Target model ID (`subq-savant-1.4`) |
| `PORT` | Local API server port (default `4321`) |

### 2. Run the Web UI + Server

```bash
npm run build
npm start
# Open http://localhost:4321
```

Or run in development mode (hot-reload UI on `:5173`, API on `:4321`):

```bash
npm run dev      # Terminal 1 (API server)
npm run dev:ui   # Terminal 2 (Vite UI)
```

### 3. Run the CLI

```bash
# Crawl and unravel a live web app's production JS bundles
npx tsx src/cli.ts scan https://mermaid.live --out ./hodoku-out

# Analyze a local APK, ASAR, EXE, JS bundle, or HAR capture
npx tsx src/cli.ts analyze ./path/to/app.apk --out ./hodoku-out
```

Outputs generated in `./hodoku-out`:
- `openapi.yaml` — OpenAPI 3.1 specification
- `client.ts` — Strongly-typed TypeScript API client
- `SUMMARY.md` — Verification & 64K RAG ablation report
- `analysis.json` — Full structured output (loadable in the Web UI)

---

## License

Licensed under [AGPL-3.0](LICENSE).
