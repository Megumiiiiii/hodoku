import fs from "node:fs";
import path from "node:path";
import type { BundlePackage, HodokuAnalysis, RebuildResult } from "./types.js";
import { analyzeBundleWithSavant } from "./savant.js";
import { verifyAndRunRagAblation } from "./verify.js";
import { rebuildFromBundle } from "./rebuild.js";

const CACHE_DIR = path.resolve(process.cwd(), ".hodoku-cache");

export interface PresetTarget {
  id: string;
  name: string;
  url: string;
  description: string;
  approxSize: string;
}

export const SHOWCASE_PRESETS: PresetTarget[] = [
  {
    id: "excalidraw",
    name: "Excalidraw (Production SPA)",
    url: "https://excalidraw.com",
    description: "Massive Vite/React collaborative whiteboard bundle with WebSocket/collab & storage APIs",
    approxSize: "~800K–1.8M tokens",
  },
  {
    id: "mermaid-live",
    name: "Mermaid Live Editor",
    url: "https://mermaid.live",
    description: "Multi-chunk SvelteKit production bundle with parser/renderer modules & state serialization",
    approxSize: "~600K–1.5M tokens",
  },
  {
    id: "swagger-petstore",
    name: "Swagger Editor / Petstore",
    url: "https://editor.swagger.io",
    description: "Large webpack production bundle with OpenAPI tooling & remote API clients",
    approxSize: "~700K–1.6M tokens",
  },
];

export async function runFullAnalysis(
  pkg: BundlePackage,
  options: {
    reasoningEffort?: "low" | "medium" | "high" | "max";
    maxTokens?: number;
    includeRebuild?: boolean;
    signal?: AbortSignal;
    onLog?: (msg: string) => void;
  } = {}
): Promise<HodokuAnalysis> {
  if (pkg.artifacts.length === 0) {
    throw new Error("No analyzable JS/HAR/APK/code artifacts were extracted from this input.");
  }

  const log = (msg: string) => options.onLog?.(msg);
  log(
    `Packaged ${pkg.artifacts.length} artifact(s) (${(pkg.totalBytes / 1024).toFixed(1)} KB, ~${pkg.estimatedTokens.toLocaleString()} tokens)`
  );

  const { output, usage } = await analyzeBundleWithSavant(pkg, {
    reasoningEffort: options.reasoningEffort,
    maxTokens: options.maxTokens,
    includeRebuild: options.includeRebuild,
    signal: options.signal,
    onLog: options.onLog,
  });

  log(`Running deterministic byte-level citation verification & 64K RAG ablation...`);
  const verified = verifyAndRunRagAblation(pkg, output);
  log(
    `Verified ${verified.verification.verifiedClaims}/${verified.verification.totalClaims} claims (${verified.verification.verificationRate}%) · 64K RAG missed ${verified.ragAblation.ragMissedEndpoints} endpoints & ${verified.ragAblation.ragMissedSymbols} symbols`
  );

  const rebuild: RebuildResult | undefined =
    output.rebuiltFiles?.length || output.liveAppHtml
      ? {
          analysisId: pkg.id,
          createdAt: new Date().toISOString(),
          projectTitle:
            output.rebuildMeta?.projectTitle || output.summary?.appName || pkg.label,
          architectureNotes:
            output.rebuildMeta?.architectureNotes ||
            "Reconstructed in ONE single SubQ Savant 4M-context request.",
          files: output.rebuiltFiles || [],
          liveAppHtml: output.liveAppHtml || "",
          usage,
        }
      : undefined;

  if (rebuild) {
    log(
      `Single-request rebuild synthesized ${rebuild.files.length} clean source files + ${rebuild.liveAppHtml ? "live interactive HTML app" : "no live app"}!`
    );
  }

  const analysis: HodokuAnalysis = {
    id: pkg.id,
    bundle: {
      id: pkg.id,
      label: pkg.label,
      inputType: pkg.inputType,
      createdAt: pkg.createdAt,
      totalBytes: pkg.totalBytes,
      estimatedTokens: pkg.estimatedTokens,
      truncated: pkg.truncated,
      artifacts: pkg.artifacts.map((a) => ({
        id: a.id,
        name: a.name,
        source: a.source,
        kind: a.kind,
        bytes: a.bytes,
        estimatedTokens: a.estimatedTokens,
        minifiedScore: a.minifiedScore,
        preview: a.content.slice(0, 320),
      })),
    },
    summary: output.summary || {
      appName: pkg.label,
      overview: "Analysis completed.",
      detectedStack: [],
      authMechanism: "Unknown",
      stateManagement: "Unknown",
      minifiedDensityNote: "",
    },
    architecture: output.architecture || { nodes: [], edges: [] },
    endpoints: verified.endpoints,
    symbols: verified.symbols,
    hiddenSurfaces: verified.hiddenSurfaces,
    openapiYaml: output.openapiYaml || "",
    typescriptSdk: output.typescriptSdk || "",
    verification: verified.verification,
    ragAblation: verified.ragAblation,
    usage,
    rebuild,
  };

  saveBundleToCache(pkg);
  saveAnalysisToCache(analysis);
  return analysis;
}

export function saveBundleToCache(pkg: BundlePackage): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(CACHE_DIR, `${pkg.id}.bundle.json`),
      JSON.stringify(pkg),
      "utf-8"
    );
  } catch {
    // non-fatal
  }
}

export function loadCachedBundle(id: string): BundlePackage | null {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
  const file = path.join(CACHE_DIR, `${safeId}.bundle.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf-8")) as BundlePackage;
}

export async function runRebuildForAnalysis(
  analysisId: string,
  options: {
    reasoningEffort?: "low" | "medium" | "high" | "max";
    maxTokens?: number;
    signal?: AbortSignal;
    onLog?: (msg: string) => void;
  } = {}
): Promise<RebuildResult> {
  const analysis = loadCachedAnalysis(analysisId);
  if (!analysis) {
    throw new Error(`Cached analysis ${analysisId} not found.`);
  }
  const pkg = loadCachedBundle(analysisId);
  if (!pkg) {
    throw new Error(
      `Raw bundle for ${analysisId} is not cached (this run was created before raw bundle caching). Please re-run Unravel once to enable Rebuild.`
    );
  }
  const rebuild = await rebuildFromBundle(pkg, analysis, options);
  analysis.rebuild = rebuild;
  saveAnalysisToCache(analysis);
  return rebuild;
}

export function saveAnalysisToCache(analysis: HodokuAnalysis): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(
      path.join(CACHE_DIR, `${analysis.id}.json`),
      JSON.stringify(analysis, null, 2),
      "utf-8"
    );
  } catch {
    // non-fatal cache write error
  }
}

export function listCachedAnalyses(): Array<{
  id: string;
  label: string;
  createdAt: string;
  promptTokens: number;
  endpoints: number;
  symbols: number;
  verificationRate: number;
}> {
  if (!fs.existsSync(CACHE_DIR)) return [];
  const files = fs
    .readdirSync(CACHE_DIR)
    .filter((f) => f.endsWith(".json") && !f.endsWith(".bundle.json"));
  const items = [];
  for (const f of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), "utf-8")) as HodokuAnalysis;
      items.push({
        id: data.id,
        label: data.bundle.label,
        createdAt: data.bundle.createdAt,
        promptTokens: data.usage.promptTokens,
        endpoints: data.endpoints.length,
        symbols: data.symbols.length,
        verificationRate: data.verification.verificationRate,
      });
    } catch {
      // skip corrupt cache
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function loadCachedAnalysis(id: string): HodokuAnalysis | null {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
  const file = path.join(CACHE_DIR, `${safeId}.json`);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, "utf-8")) as HodokuAnalysis;
}
