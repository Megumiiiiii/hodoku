import fs from "node:fs";
import path from "node:path";
import type { BundlePackage, HodokuAnalysis, RebuildResult, RebuiltFile, SavantUsage } from "./types.js";
import { packBundleForSavant } from "./ingest.js";
import { computeDynamicMaxTokens } from "./savant.js";

const REBUILD_SYSTEM_PROMPT = `You are HODOKU REBUILDER (再構築), an ultra-long-context software reconstruction engine running on SubQ Savant 1.4 (4M-token window).

You are given an ENTIRE minified production web bundle / extracted APK dump PLUS its Pass-1 reverse-engineering map in ONE request.

Your job is TWO-FOLD:
1. **REBUILD CLEAN-ROOM MULTI-FILE SOURCE REPO**: Reconstruct a clean, modular, strongly-typed TypeScript project (12-18 files: package.json, tsconfig.json, src/types.ts, src/config/flags.ts, src/auth/session.ts, src/api/client.ts, src/store/state.ts, src/router.ts, core domain logic modules, individual UI screen/component files mirroring the real app's screens, src/styles.css using the exact color tokens discovered, and README.md) where all cryptic minified symbols (e.g. a, e, n.r) are deobfuscated into clean semantic names matching the real architecture, endpoints, and state flow of the bundle.
2. **REBUILD HIGH-FIDELITY LIVE INTERACTIVE WEB APP**: Synthesize a COMPLETE, SELF-CONTAINED, RUNNABLE single-file HTML5/CSS/JS interactive web app (\`liveAppHtml\`) that faithfully mirrors the target app's ACTUAL CSS color palette, typography, layout structure, verbatim UI labels/copy, all primary screens/tabs found in the HTML/CSS/APK resources, and a toggleable "API Trace" drawer showing the real discovered endpoints firing live as the user interacts (using realistic interactive sandbox state so it works immediately offline inside an iframe with ZERO external build step!).

OUTPUT FORMAT — return EXACTLY these delimited sections (no prose outside):

<<<HODOKU_REBUILD_META>>>
{
  "projectTitle": "Clean Rebuilt App Name",
  "architectureNotes": "2-3 sentence summary of how the minified/compiled modules were reconstructed into clean source files and the live interactive app"
}
<<<END_HODOKU_REBUILD_META>>>

<<<HODOKU_FILE path="package.json" lang="json" desc="Project manifest and scripts">>>
{ ... }
<<<END_HODOKU_FILE>>>

<<<HODOKU_FILE path="src/types.ts" lang="typescript" desc="Reconstructed domain types and API payloads">>>
...
<<<END_HODOKU_FILE>>>

(Repeat <<<HODOKU_FILE ...>>> blocks for 8-12 clean source files covering config, auth, api client, state store, core business logic, UI components, and README.md)

<<<HODOKU_LIVE_APP>>>
<!DOCTYPE html>
<html lang="en">
... complete self-contained interactive HTML/CSS/JS live clone of the app ...
</html>
<<<END_HODOKU_LIVE_APP>>>

RULES:
- CRITICAL: Pass-1 analysis is already complete. Keep internal reasoning VERY brief and immediately emit <<<HODOKU_REBUILD_META>>>, the <<<HODOKU_FILE>>> blocks, and <<<HODOKU_LIVE_APP>>> so you never exhaust your token budget on thinking.
- Every reconstructed file must be clean, idiomatic, readable code — NO placeholders like "// TODO implement".
- The \`<<<HODOKU_LIVE_APP>>>\` MUST be a polished, genuinely interactive, visually faithful web app (working buttons, tabs, interactive canvas/forms/state, and a built-in toggleable "API Trace" drawer showing the real reconstructed endpoints firing as the user interacts!).
- Do NOT use external CDN scripts that might fail offline — write pure modern HTML/CSS/vanilla JS inside \`<<<HODOKU_LIVE_APP>>>\` so it renders instantaneously inside a sandboxed iframe.`;

function parseRebuildResponse(raw: string): {
  projectTitle: string;
  architectureNotes: string;
  files: RebuiltFile[];
  liveAppHtml: string;
} {
  let projectTitle = "Rebuilt Clean Application";
  let architectureNotes = "Reconstructed from whole-bundle analysis in a single Savant pass.";

  const metaMatch = raw.match(/<<<HODOKU_REBUILD_META>>>([\s\S]*?)<<<END_HODOKU_REBUILD_META>>>/);
  if (metaMatch) {
    try {
      const m = JSON.parse(metaMatch[1].trim());
      if (m.projectTitle) projectTitle = String(m.projectTitle);
      if (m.architectureNotes) architectureNotes = String(m.architectureNotes);
    } catch {
      // keep defaults
    }
  }

  const files: RebuiltFile[] = [];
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
      files.push({ path: filePath, language, description, content });
    }
  }

  let liveAppHtml = "";
  const liveMatch = raw.match(/<<<HODOKU_LIVE_APP>>>([\s\S]*?)(?:<<<END_HODOKU_LIVE_APP>>>|$)/);
  if (liveMatch) {
    liveAppHtml = liveMatch[1]
      .trim()
      .replace(/^```html\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
  }

  return { projectTitle, architectureNotes, files, liveAppHtml };
}

export async function rebuildFromBundle(
  pkg: BundlePackage,
  analysis: HodokuAnalysis,
  options: {
    apiKey?: string;
    baseUrl?: string;
    model?: string;
    reasoningEffort?: "low" | "medium" | "high" | "max";
    maxTokens?: number;
    signal?: AbortSignal;
    onLog?: (msg: string) => void;
  } = {}
): Promise<RebuildResult> {
  const apiKey = options.apiKey || process.env.SUBQ_API_KEY;
  const baseUrl = (options.baseUrl || process.env.SUBQ_BASE_URL || "https://api.subq.ai/v1").replace(
    /\/+$/,
    ""
  );
  const model = options.model || process.env.SUBQ_MODEL || "subq-savant-1.4";
  // Default to effort="low" & max_tokens=96000 for Pass-2 code synthesis so Savant
  // spends its budget emitting clean source files + live HTML rather than over-thinking.
  const maxTokens = options.maxTokens ?? computeDynamicMaxTokens(pkg.estimatedTokens, 256_000);
  const reasoningEffort = options.reasoningEffort || "low";
  const log = (msg: string) => {
    console.log(`  [${pkg.label} · rebuild] ${msg}`);
    options.onLog?.(msg);
  };

  if (!apiKey) {
    throw new Error("SUBQ_API_KEY is missing.");
  }

  const bundlePayload = packBundleForSavant(pkg);
  const pass1Context = JSON.stringify(
    {
      summary: analysis.summary,
      endpoints: analysis.endpoints.map((e) => ({
        method: e.method,
        path: e.path,
        auth: e.auth,
        summary: e.summary,
      })),
      symbols: analysis.symbols.map((s) => ({
        minified: s.minifiedSymbol,
        clean: s.semanticName,
        role: s.role,
      })),
      hiddenSurfaces: analysis.hiddenSurfaces.map((h) => ({
        category: h.category,
        name: h.name,
      })),
    },
    null,
    2
  );

  const userPrompt =
    `Using the ENTIRE raw production bundle AND the verified Pass-1 dissection below, rebuild:\n` +
    `1) A clean, deobfuscated multi-file TypeScript source repository (8-12 files)\n` +
    `2) A complete, visually faithful, interactive live HTML5/CSS/JS web app clone (\`<<<HODOKU_LIVE_APP>>>\`) that runs immediately in a sandboxed browser iframe.\n\n` +
    `## PASS-1 VERIFIED DISSECTION\n${pass1Context}\n\n` +
    bundlePayload;

  const reqBody: Record<string, unknown> = {
    model,
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    messages: [
      { role: "system", content: REBUILD_SYSTEM_PROMPT },
      { role: "user", content: userPrompt },
    ],
  };
  if (reasoningEffort !== "medium") {
    reqBody.reasoning_effort = reasoningEffort;
  }

  const startedAt = Date.now();
  log(
    `Rebuilding clean source repo + live interactive app via ${model} (~${pkg.estimatedTokens.toLocaleString()} tokens, effort=${reasoningEffort}, max_tokens=${maxTokens})...`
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
    throw new Error(`SubQ Savant rebuild error (${res.status}): ${errText.slice(0, 500)}`);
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
  let rawUsage: RawUsage | undefined;

  if ((res.headers.get("content-type") || "").includes("text/event-stream") && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let lastLogAt = Date.now();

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
            choices?: Array<{ delta?: { content?: string | null } }>;
            usage?: RawUsage;
          };
          if (evt.model) returnedModel = evt.model;
          const delta = evt.choices?.[0]?.delta?.content;
          if (delta) content += delta;
          if (evt.usage) rawUsage = evt.usage;
        } catch {
          // ignore keepalive
        }
      }

      if (Date.now() - lastLogAt > 10_000) {
        const secs = ((Date.now() - startedAt) / 1000).toFixed(0);
        const phase =
          content.length === 0 ? "reasoning..." : `${content.length.toLocaleString()} chars synthesized`;
        log(`[rebuild stream] ${secs}s elapsed · ${phase}`);
        lastLogAt = Date.now();
      }
    }
  } else {
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: RawUsage;
    };
    returnedModel = data.model || model;
    content = data.choices?.[0]?.message?.content || "";
    rawUsage = data.usage;
  }

  const latencyMs = Date.now() - startedAt;
  try {
    const cacheDir = path.resolve(process.cwd(), ".hodoku-cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, `${analysis.id}.rebuild-raw.txt`), content, "utf-8");
  } catch {
    // non-fatal
  }

  const parsed = parseRebuildResponse(content);
  if (!content.trim() || (parsed.files.length === 0 && !parsed.liveAppHtml)) {
    const rt = rawUsage?.completion_tokens_details?.reasoning_tokens ?? 0;
    const ct = rawUsage?.completion_tokens ?? 0;
    throw new Error(
      `Rebuild produced empty output (completion_tokens=${ct}, reasoning_tokens=${rt}). Try effort=low or raising max_tokens.`
    );
  }
  log(
    `Synthesized ${parsed.files.length} clean source files + ${parsed.liveAppHtml ? "live interactive HTML app" : "no live app"} in ${(latencyMs / 1000).toFixed(1)}s!`
  );

  const usage: SavantUsage = {
    promptTokens: rawUsage?.prompt_tokens ?? pkg.estimatedTokens,
    completionTokens: rawUsage?.completion_tokens ?? 0,
    reasoningTokens: rawUsage?.completion_tokens_details?.reasoning_tokens ?? 0,
    cachedTokens: rawUsage?.prompt_tokens_details?.cached_tokens ?? 0,
    totalTokens: rawUsage?.total_tokens ?? 0,
    latencyMs,
    model: returnedModel,
  };

  return {
    analysisId: analysis.id,
    createdAt: new Date().toISOString(),
    projectTitle: parsed.projectTitle,
    architectureNotes: parsed.architectureNotes,
    files: parsed.files,
    liveAppHtml: parsed.liveAppHtml,
    usage,
  };
}
