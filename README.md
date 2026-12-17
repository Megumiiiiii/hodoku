<p align="center">
  <img src="docs/logo.png" alt="hodoku logo" width="128" style="border-radius: 24px;" />
</p>

# hodoku (解く)

**Whole-Bundle Reverse-Engineering & API Synthesizer powered by SubQ Savant 1.4 (4M-token context, zero RAG).**

> *Minified JavaScript and decompiled app bundles are mathematically immune to RAG. Vector search cannot retrieve `function a(t,e)` when its real meaning only exists 180,000 lines away in an auth interceptor, router table, or payload schema. **hodoku** feeds the entire production bundle into SubQ Savant in ONE request, then deterministically verifies every finding against the raw bundle bytes.*

---

## How We Used SubQ Savant 1.4

`hodoku` relies on **SubQ Savant 1.4 (`subq-savant-1.4`, 4,194,304-token window)** as a single-pass whole-bundle reasoning engine (`src/core/savant.ts`):

1. **Whole-Bundle & Multi-Surface Packaging (`src/core/ingest.ts`)**:
   - **Live URL Crawl**: Fetches a web app's HTML, `<script src>`, `modulepreload` chunks, CSS design tokens, inline scripts, and lazy chunks into one unified `<bundle_file>` envelope (up to 3.6M tokens).
   - **Deep APK Extraction**: Auto-runs `jadx` (if installed) + parses full DEX string/class/method/type pools (`classes*.dex`), Flutter AOT snapshot strings (`libapp.so`), React Native/WebView JS bundles, `AndroidManifest.xml`, and `resources.arsc`.
   - **ContextMax Multi-Surface Stack (>1M–3.6M tokens)**: Combine multiple live web app URLs + Android `.apk` + DevTools `.har` into ONE single request that surpasses standard 1M-context frontier models.
2. **Pass 1 — Whole-Bundle Dissection (`src/core/savant.ts`)**:
   - Streams the entire bundle in **1 API call** (`POST https://api.subq.ai/v1/chat/completions`, `max_tokens: 64000`, SSE streaming) with zero chunking and zero RAG.
   - Reconstructs **Architecture Graph**, **Verified API/WS/GraphQL Endpoints**, **Minified Symbol Rosetta Stone**, **Hidden Surfaces**, **OpenAPI 3.1 (`openapi.yaml`)**, and **TypeScript SDK (`client.ts`)**.
3. **Pass 2 — Rebuild Clean Source Repo (`.zip`) + Live Interactive App (`src/core/rebuild.ts`)**:
   - Reconstructs a clean, deobfuscated multi-file TypeScript repository (downloadable as `.zip` with file-tree explorer in the Web UI).
   - Synthesizes a **self-contained interactive HTML5/CSS/JS Live App** that runs directly inside a sandboxed Desktop/Mobile preview iframe in Hodoku's Web UI.
4. **Deterministic Verification & 64K RAG Ablation (`src/core/verify.ts`)**:
   - Every endpoint, minified symbol, and hidden surface returned by Savant is verified verbatim against the raw bundle bytes (`matchedFile:matchedOffset`).
   - Runs a real 64K-token chunked BM25/RAG baseline (top-16 × 4K chunks) on the exact same bundle to quantify how many verified findings chunked RAG misses.

---

## Quick Start

```bash
npm install
cp .env.example .env
# Add your SUBQ_API_KEY in .env
```

### Run the Interactive Web UI + Server

```bash
npm run build
npm start
# Open http://localhost:4321
```

Or in dev mode (hot-reload UI on `:5173`, API on `:4321`):

```bash
npm run dev      # Terminal 1
npm run dev:ui   # Terminal 2
```

### Run the CLI

```bash
# Crawl and unravel a live web app's production JS bundles
npx tsx src/cli.ts scan https://excalidraw.com --out ./hodoku-out

# Analyze a local minified JS folder, .har capture, or Android .apk
npx tsx src/cli.ts analyze ./path/to/app.apk --out ./hodoku-out
```

Outputs generated in `./hodoku-out`:
- `openapi.yaml` — OpenAPI 3.1 specification
- `client.ts` — Strongly-typed TypeScript API client
- `SUMMARY.md` — Verification & 64K RAG ablation report
- `analysis.json` — Full structured output (loadable in the Web UI)

---

Built for **The Contextmaxxing Competition** (`#BuiltWithSavant` `#contest`).
