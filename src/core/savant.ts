import fs from "node:fs";
import path from "node:path";
import type {
  ArchitectureEdge,
  ArchitectureNode,
  BundlePackage,
  EndpointFinding,
  HiddenSurfaceFinding,
  RebuiltFile,
  SavantUsage,
  SymbolFinding,
} from "./types.js";
import { packBundleForSavant } from "./ingest.js";

export interface SavantRawOutput {
  summary: {
    appName: string;
    overview: string;
    detectedStack: string[];
    authMechanism: string;
    stateManagement: string;
    minifiedDensityNote: string;
  };
  architecture: {
    nodes: ArchitectureNode[];
    edges: ArchitectureEdge[];
  };
  endpoints: EndpointFinding[];
  symbols: SymbolFinding[];
  hiddenSurfaces: HiddenSurfaceFinding[];
  openapiYaml: string;
  typescriptSdk: string;
  rebuildMeta?: {
    projectTitle: string;
    architectureNotes: string;
  };
  rebuiltFiles?: RebuiltFile[];
  liveAppHtml?: string;
}

const SYSTEM_PROMPT = `You are HODOKU (解く), an elite reverse-engineering and API synthesis engine running on SubQ Savant 1.4's 4M-token context window.

You are given an ENTIRE production web bundle (minified JS chunks, HTML, HAR traces, or decompiled APK artifacts) in a SINGLE request — with NO chunking and NO RAG.

Your mission: exploit full-bundle visibility to connect minified 1-letter symbols, split modules, auth interceptors, routers, and payload schemas that are separated by tens of thousands of lines across different files.

CRITICAL GROUNDING RULES:
1. NEVER invent or hallucinate endpoints, headers, symbols, or feature flags.
2. For EVERY endpoint, symbol, and hidden surface, you MUST include an EXACT verbatim \`evidenceQuote\` (or \`minifiedSnippet\`) copied character-for-character from the provided \`<bundle_file>\` content so our deterministic verifier can prove it exists in the raw bundle bytes.
3. For \`symbols\` (the Minified Symbol Rosetta Stone), focus on cryptic minified/bundled identifiers (e.g. \`e.a\`, \`t.Z\`, \`n(4821)\`, \`function r(e,t)\`) whose true semantic meaning requires tracing across multiple distant locations or files in the bundle.

4. Be concise in your internal reasoning and output — prioritize exact verbatim quotes and high-signal discoveries over verbose prose.

OUTPUT FORMAT — return EXACTLY these three delimited sections in order (no extra text outside them):

<<<HODOKU_JSON>>>
{
  "summary": {
    "appName": "string",
    "overview": "2-3 sentence architectural summary of what this app actually does",
    "detectedStack": ["React", "Vite", "..."],
    "authMechanism": "exact description of how auth/tokens/cookies/headers work across the bundle",
    "stateManagement": "how client state, stores, and caching work",
    "minifiedDensityNote": "brief note on why chunked RAG fails on this specific bundle"
  },
  "architecture": {
    "nodes": [
      { "id": "n1", "label": "Short Name", "kind": "entry|module|auth|state|api|storage|external", "description": "1-sentence role", "sourceFile": "filename" }
    ],
    "edges": [
      { "from": "n1", "to": "n2", "label": "data/call relationship" }
    ]
  },
  "endpoints": [
    {
      "method": "GET|POST|PUT|PATCH|DELETE|WS|GRAPHQL",
      "path": "/exact/path/or/url",
      "baseUrl": "optional base url if found",
      "summary": "what this endpoint does",
      "auth": "Bearer / Cookie / API Key / None / Unknown",
      "requestShape": "compact TS-like request payload or query params",
      "responseShape": "compact TS-like response shape",
      "sourceFile": "exact bundle_file name",
      "evidenceQuote": "EXACT verbatim substring (15-90 chars) from that bundle_file proving this endpoint"
    }
  ],
  "symbols": [
    {
      "minifiedSymbol": "e.g. function a(t,e) or n.r(o)",
      "semanticName": "humanReadableName",
      "role": "1-sentence explanation of what it does",
      "sourceFile": "exact bundle_file name",
      "connectedFiles": ["fileA.js", "fileB.js"],
      "minifiedSnippet": "EXACT verbatim minified snippet (30-160 chars) from sourceFile",
      "reconstructedCode": "clean, readable TypeScript/JS reconstruction (5-12 lines)",
      "whyLongContextNeeded": "1-sentence explanation of the distant call-sites/schemas that revealed its meaning"
    }
  ],
  "hiddenSurfaces": [
    {
      "category": "feature-flag|internal-route|auth-guard|rpc-graphql|config-key|secret-pattern",
      "name": "short name",
      "severity": "info|medium|high",
      "description": "what was found and why it matters",
      "sourceFile": "exact bundle_file name",
      "evidenceQuote": "EXACT verbatim substring (15-90 chars) from sourceFile"
    }
  ]
}
<<<END_HODOKU_JSON>>>

<<<HODOKU_OPENAPI>>>
# Complete valid OpenAPI 3.1.0 YAML document covering all discovered endpoints
<<<END_HODOKU_OPENAPI>>>

<<<HODOKU_SDK>>>
// Complete, clean, strongly-typed TypeScript API client (client.ts)
<<<END_HODOKU_SDK>>>`;

const SINGLE_PASS_REBUILD_ADDENDUM = `

ADDITIONAL SINGLE-PASS REBUILD SECTIONS (emit right after <<<END_HODOKU_SDK>>> in this SAME response):

<<<HODOKU_REBUILD_META>>>
{
  "projectTitle": "Clean Rebuilt App Name",
  "architectureNotes": "2-3 sentence summary of how the minified/compiled bundle was reconstructed into a clean-room modular repo and high-fidelity interactive UI clone"
}
<<<END_HODOKU_REBUILD_META>>>

<<<HODOKU_LIVE_APP>>>
<!DOCTYPE html>
<html lang="en">
... high-fidelity, self-contained interactive HTML5/CSS/JS functional clone of the target app:
- Mirror the target's ACTUAL visual palette, CSS custom properties, typography, layout structure, navigation tabs/screens, and verbatim UI labels/copy discovered in the bundle's HTML/CSS/APK resources.
- Make every primary screen, tab, button, form, and interactive state genuinely functional with realistic sandbox data.
- Include a sleek toggleable "API Trace" drawer showing the real discovered endpoints & payload shapes firing live as the user interacts.
- Zero external CDN scripts so it runs offline inside a sandboxed iframe. ...
</html>
<<<END_HODOKU_LIVE_APP>>>

<<<HODOKU_FILE path="package.json" lang="json" desc="Project manifest and scripts">>>
{ ... }
<<<END_HODOKU_FILE>>>

(Emit 10-16 clean, idiomatic, deobfuscated <<<HODOKU_FILE path="..." lang="..." desc="...">>> blocks covering: package.json, tsconfig.json, src/types.ts, src/config/flags.ts, src/auth/session.ts, src/api/client.ts, src/store/state.ts, src/router.ts, core domain logic modules, individual UI screen/component files mirroring the real app screens, src/styles.css using the exact color tokens found in the bundle, and README.md — NO TODO placeholders.)`;

function extractSection(raw: string, startTag: string, endTag: string): string {
  const s = raw.indexOf(startTag);
  if (s === -1) return "";
  const contentStart = s + startTag.length;
  const e = raw.indexOf(endTag, contentStart);
  const body = e === -1 ? raw.slice(contentStart) : raw.slice(contentStart, e);
  return body
    .trim()
    .replace(/^```[a-zA-Z]*\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
}

function parseSavantResponse(raw: string): SavantRawOutput {
  const jsonBlock = extractSection(raw, "<<<HODOKU_JSON>>>", "<<<END_HODOKU_JSON>>>") || raw;
  const openapiYaml = extractSection(raw, "<<<HODOKU_OPENAPI>>>", "<<<END_HODOKU_OPENAPI>>>");
  const typescriptSdk = extractSection(raw, "<<<HODOKU_SDK>>>", "<<<END_HODOKU_SDK>>>");

  let parsed: Partial<SavantRawOutput>;
  const trimmed = jsonBlock.trim();
  try {
    parsed = JSON.parse(trimmed) as Partial<SavantRawOutput>;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      parsed = JSON.parse(fenced[1].trim()) as Partial<SavantRawOutput>;
    } else {
      const firstBrace = trimmed.indexOf("{");
      const lastBrace = trimmed.lastIndexOf("}");
      if (firstBrace === -1 || lastBrace <= firstBrace) {
        throw new Error("Savant response did not contain a valid JSON object.");
      }
      parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1)) as Partial<SavantRawOutput>;
    }
  }

  // Also extract optional single-pass rebuild sections if present
  let rebuildMeta: { projectTitle: string; architectureNotes: string } | undefined;
  const metaMatch = raw.match(/<<<HODOKU_REBUILD_META>>>([\s\S]*?)<<<END_HODOKU_REBUILD_META>>>/);
  if (metaMatch) {
    try {
      const m = JSON.parse(metaMatch[1].trim());
      rebuildMeta = {
        projectTitle: String(m.projectTitle || parsed.summary?.appName || "Rebuilt Application"),
        architectureNotes: String(
          m.architectureNotes || "Reconstructed in ONE single SubQ Savant 4M-context request."
        ),
      };
    } catch {
      // ignore malformed meta
    }
  }

  const rebuiltFiles: RebuiltFile[] = [];
  const fileRegex =
    /<<<HODOKU_FILE\s+path="([^"]+)"(?:\s+lang="([^"]*)")?(?:\s+desc="([^"]*)")?>>>([\s\S]*?)<<<END_HODOKU_FILE>>>/g;
  let fm: RegExpExecArray | null;
  while ((fm = fileRegex.exec(raw)) !== null) {
    const filePath = fm[1].trim();
    const language = (fm[2] || "typescript").trim();
    const description = (fm[3] || "").trim();
    const content = fm[4]
      .trim()
      .replace(/^```[a-zA-Z]*\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    if (filePath && content) {
      rebuiltFiles.push({ path: filePath, language, description, content });
    }
  }

  const liveMatch = raw.match(/<<<HODOKU_LIVE_APP>>>([\s\S]*?)(?:<<<END_HODOKU_LIVE_APP>>>|$)/);
  const liveAppHtml = liveMatch
    ? liveMatch[1]
        .trim()
        .replace(/^```html\s*/i, "")
        .replace(/\s*```$/, "")
        .trim()
    : "";

  return {
    summary: parsed.summary || {
      appName: "Unknown App",
      overview: "",
      detectedStack: [],
      authMechanism: "Unknown",
      stateManagement: "Unknown",
      minifiedDensityNote: "",
    },
    architecture: parsed.architecture || { nodes: [], edges: [] },
    endpoints: parsed.endpoints || [],
    symbols: parsed.symbols || [],
    hiddenSurfaces: parsed.hiddenSurfaces || [],
    openapiYaml: openapiYaml || parsed.openapiYaml || "",
    typescriptSdk: typescriptSdk || parsed.typescriptSdk || "",
    rebuildMeta,
    rebuiltFiles: rebuiltFiles.length > 0 ? rebuiltFiles : undefined,
    liveAppHtml: liveAppHtml || undefined,
  };
}

export const SAVANT_WINDOW_TOKENS = 4_194_304;

/**
 * Dynamically size max_tokens based on remaining 4M-token Savant context window.
 * Empirically on 3.83M-token APK bundles, actual BPE tokens are ~1.07x of estimatedTokens,
 * so 1.09x leaves safe headroom without artificially clamping max_tokens to 32K.
 */
export function computeDynamicMaxTokens(
  estimatedPromptTokens: number,
  desiredCap = 256_000
): number {
  const safePromptTokens = Math.ceil(estimatedPromptTokens * 1.09) + 24_000;
  const remaining = Math.max(48_000, SAVANT_WINDOW_TOKENS - safePromptTokens);
  return Math.min(desiredCap, remaining);
}

export async function analyzeBundleWithSavant(
  pkg: BundlePackage,
  options: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    reasoningEffort?: "low" | "medium" | "high" | "max";
    maxTokens?: number;
    includeRebuild?: boolean;
    signal?: AbortSignal;
    onLog?: (msg: string) => void;
  } = {}
): Promise<{ output: SavantRawOutput; usage: SavantUsage }> {
  const log = (msg: string) => {
    console.log(`  [${pkg.label}] ${msg}`);
    options.onLog?.(msg);
  };
  const apiKey = options.apiKey || process.env.SUBQ_API_KEY;
  const baseUrl = (options.baseUrl || process.env.SUBQ_BASE_URL || "https://api.subq.ai/v1").replace(
    /\/+$/,
    ""
  );
  const model = options.model || process.env.SUBQ_MODEL || "subq-savant-1.4";
  const includeRebuild = Boolean(options.includeRebuild);
  const maxTokens =
    options.maxTokens ??
    computeDynamicMaxTokens(pkg.estimatedTokens, includeRebuild ? 256_000 : 128_000);
  const reasoningEffort = options.reasoningEffort || (includeRebuild ? "low" : undefined);

  if (!apiKey) {
    throw new Error("SUBQ_API_KEY is missing. Set it in .env before running analysis.");
  }

  const bundlePayload = packBundleForSavant(pkg);
  const systemPrompt = includeRebuild
    ? SYSTEM_PROMPT + SINGLE_PASS_REBUILD_ADDENDUM
    : SYSTEM_PROMPT;
  const userPrompt =
    (includeRebuild
      ? `Analyze AND rebuild the entire production bundle below in ONE SINGLE REQUEST (0 RAG):\n` +
        `Emit <<<HODOKU_JSON>>> (6-10 architecture nodes, up to 15 verbatim-proven endpoints, 5-8 minified Rosetta symbols, hidden surfaces), <<<HODOKU_OPENAPI>>>, <<<HODOKU_SDK>>>, <<<HODOKU_REBUILD_META>>>, 6-10 clean <<<HODOKU_FILE>>> source files, AND <<<HODOKU_LIVE_APP>>> (complete self-contained interactive HTML clone).\n` +
        `Keep internal reasoning concise so all sections complete cleanly in one pass.\n\n`
      : `Analyze the entire production bundle below in ONE pass and return the complete HODOKU JSON.\n` +
        `Be thorough yet concise: include 6-10 architecture nodes, up to 15 real API/WS/RPC endpoints you can prove verbatim, 5-8 high-value minified symbol reconstructions (Rosetta Stone), notable hidden surfaces/feature flags/configs, a clean OpenAPI 3.1 YAML, and a clean TypeScript SDK.\n\n`) +
    bundlePayload;

  const reqBody: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };
  if (reasoningEffort && reasoningEffort !== "medium") {
    reqBody.reasoning_effort = reasoningEffort;
  }

  const startedAt = Date.now();
  log(
    `Calling ${model} in 1 SINGLE REQUEST (${pkg.artifacts.length} artifacts, ~${pkg.estimatedTokens.toLocaleString()} est. tokens, mode=${includeRebuild ? "dissect+rebuild+liveapp" : "dissect"}, max_tokens=${maxTokens})...`
  );
  const combinedSignal = options.signal
    ? AbortSignal.any([AbortSignal.timeout(3_600_000), options.signal])
    : AbortSignal.timeout(3_600_000);

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "hodoku/0.1.0",
    },
    body: JSON.stringify(reqBody),
    signal: combinedSignal,
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`SubQ Savant API error (${res.status}): ${errText.slice(0, 500)}`);
  }

  type RawUsage = {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };

  let content = "";
  let returnedModel = model;
  let finishReason = "unknown";
  let rawUsage: RawUsage | undefined;

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("text/event-stream") && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let lastLogAt = Date.now();

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const evt = JSON.parse(payload) as {
              model?: string;
              choices?: Array<{
                delta?: { content?: string | null };
                finish_reason?: string | null;
              }>;
              usage?: typeof rawUsage;
            };
            if (evt.model) returnedModel = evt.model;
            const delta = evt.choices?.[0]?.delta?.content;
            if (delta) content += delta;
            if (evt.choices?.[0]?.finish_reason) finishReason = evt.choices[0].finish_reason;
            if (evt.usage) rawUsage = evt.usage;
          } catch {
            // ignore malformed keepalive chunk
          }
        }

        if (Date.now() - lastLogAt > 10_000) {
          const secs = ((Date.now() - startedAt) / 1000).toFixed(0);
          const phase =
            content.length === 0 ? "reasoning..." : `${content.length.toLocaleString()} chars streamed`;
          log(`[savant stream] ${secs}s elapsed · ${phase}`);
          lastLogAt = Date.now();
        }
      }
      log(
        `[savant stream] complete in ${((Date.now() - startedAt) / 1000).toFixed(1)}s · ${content.length.toLocaleString()} chars received`
      );
    } catch (streamErr) {
      if (!options.signal?.aborted && content.includes("<<<END_HODOKU_JSON>>>")) {
        log(
          `[savant stream] network drop after ${content.length.toLocaleString()} chars — salvaging completed sections!`
        );
      } else {
        throw streamErr;
      }
    }
  } else {
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
      usage?: typeof rawUsage;
    };
    returnedModel = data.model || model;
    content = data.choices?.[0]?.message?.content || "";
    finishReason = data.choices?.[0]?.finish_reason || "unknown";
    rawUsage = data.usage || undefined;
  }

  const latencyMs = Date.now() - startedAt;
  if (!content.trim()) {
    throw new Error(`Savant returned empty content (finish_reason=${finishReason}).`);
  }

  try {
    const cacheDir = path.resolve(process.cwd(), ".hodoku-cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, "last-raw.txt"), content, "utf-8");
  } catch {
    // ignore debug write failure
  }

  const output = parseSavantResponse(content);
  const usage: SavantUsage = {
    promptTokens: rawUsage?.prompt_tokens ?? pkg.estimatedTokens,
    completionTokens: rawUsage?.completion_tokens ?? 0,
    reasoningTokens: rawUsage?.completion_tokens_details?.reasoning_tokens ?? 0,
    cachedTokens: rawUsage?.prompt_tokens_details?.cached_tokens ?? 0,
    totalTokens: rawUsage?.total_tokens ?? 0,
    latencyMs,
    model: returnedModel,
  };

  return { output, usage };
}
