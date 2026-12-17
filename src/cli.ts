#!/usr/bin/env node
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { Command } from "commander";
import { ingestLocalPath, ingestUrl } from "./core/ingest.js";
import { runFullAnalysis } from "./core/engine.js";
import type { HodokuAnalysis } from "./core/types.js";

const program = new Command();

function writeOutputs(analysis: HodokuAnalysis, outDir: string) {
  const absOut = path.resolve(outDir);
  fs.mkdirSync(absOut, { recursive: true });

  fs.writeFileSync(path.join(absOut, "openapi.yaml"), analysis.openapiYaml || "", "utf-8");
  fs.writeFileSync(path.join(absOut, "client.ts"), analysis.typescriptSdk || "", "utf-8");
  fs.writeFileSync(
    path.join(absOut, "analysis.json"),
    JSON.stringify(analysis, null, 2),
    "utf-8"
  );

  const summaryMd = [
    `# Hodoku (解く) Report — ${analysis.summary.appName}`,
    ``,
    `- **Target:** ${analysis.bundle.label}`,
    `- **Model:** ${analysis.usage.model}`,
    `- **Prompt Tokens (1 Request, 0 RAG):** ${analysis.usage.promptTokens.toLocaleString()}`,
    `- **Latency:** ${(analysis.usage.latencyMs / 1000).toFixed(1)}s`,
    `- **Deterministic Verification:** ${analysis.verification.verifiedClaims}/${analysis.verification.totalClaims} (${analysis.verification.verificationRate}%)`,
    `- **64K RAG Ablation:** Missed ${analysis.ragAblation.ragMissedEndpoints} endpoints, ${analysis.ragAblation.ragMissedSymbols} minified symbols, ${analysis.ragAblation.ragMissedHidden} hidden surfaces`,
    ``,
    `## Overview`,
    analysis.summary.overview,
    ``,
    `## Endpoints (${analysis.endpoints.length})`,
    ...analysis.endpoints.map(
      (e) =>
        `- \`${e.method} ${e.path}\` — ${e.summary} (${e.verified ? "✓ verified" : "unverified"}, ${e.foundInRag64k ? "in 64K RAG" : "MISSED by 64K RAG"})`
    ),
    ``,
    `## Minified Symbol Rosetta Stone (${analysis.symbols.length})`,
    ...analysis.symbols.map(
      (s) =>
        `- \`${s.minifiedSymbol}\` → **\`${s.semanticName}\`** (${s.sourceFile}): ${s.role}`
    ),
  ].join("\n");

  fs.writeFileSync(path.join(absOut, "SUMMARY.md"), summaryMd, "utf-8");
  return absOut;
}

function printBanner(analysis: HodokuAnalysis, outDir: string) {
  console.log(`\n  解く HODOKU — Unraveled "${analysis.summary.appName}"`);
  console.log(`  ─────────────────────────────────────────────────────`);
  console.log(
    `  Tokens:       ${analysis.usage.promptTokens.toLocaleString()} prompt / ${analysis.usage.completionTokens.toLocaleString()} completion (1 request, 0 RAG)`
  );
  console.log(
    `  Verification: ${analysis.verification.verifiedClaims}/${analysis.verification.totalClaims} claims verified verbatim in raw bundle (${analysis.verification.verificationRate}%)`
  );
  console.log(
    `  64K RAG Loss: Missed ${analysis.ragAblation.ragMissedEndpoints}/${analysis.ragAblation.savantVerifiedEndpoints} endpoints & ${analysis.ragAblation.ragMissedSymbols}/${analysis.ragAblation.savantVerifiedSymbols} minified symbols`
  );
  console.log(`  Outputs:      ${outDir}`);
  console.log(`                ├── openapi.yaml`);
  console.log(`                ├── client.ts`);
  console.log(`                ├── SUMMARY.md`);
  console.log(`                └── analysis.json\n`);
}

program
  .name("hodoku")
  .description("Hodoku (解く) — Whole-Bundle Reverse-Engineering & API Synthesizer (SubQ Savant 4M)")
  .version("0.1.0");

program
  .command("scan <url>")
  .description("Crawl a live web app's production JS bundles and unravel them in 1 Savant request")
  .option("-o, --out <dir>", "Output directory", "./hodoku-out")
  .option("--budget-tokens <n>", "Max input token budget", "3600000")
  .option("--max-tokens <n>", "Max output+reasoning tokens", "64000")
  .option("-e, --effort <level>", "Optional reasoning effort (low|high|max)")
  .option("-c, --max-chunks <n>", "Maximum JS chunks to crawl", "35")
  .action(
    async (
      url: string,
      opts: {
        out: string;
        budgetTokens: string;
        maxTokens: string;
        effort?: "low" | "high" | "max";
        maxChunks: string;
      }
    ) => {
      const budget = Number(opts.budgetTokens) || 3_600_000;
      const maxTokens = Number(opts.maxTokens) || 64_000;
      const model = process.env.SUBQ_MODEL || "subq-savant-1.4";
      console.log(`\n  解く Crawling production bundles from ${url} ...`);
      const pkg = await ingestUrl(url, {
        maxChunks: Number(opts.maxChunks) || 35,
        maxTokens: budget,
      });
      console.log(
        `  Packing ${pkg.artifacts.length} artifacts (${(pkg.totalBytes / 1024).toFixed(1)} KB, ~${pkg.estimatedTokens.toLocaleString()} tok) and calling ${model} via subq (budget ${budget} tokens, max_tokens ${maxTokens})...`
      );
      const analysis = await runFullAnalysis(pkg, {
        reasoningEffort: opts.effort,
        maxTokens,
      });
      const outDir = writeOutputs(analysis, opts.out);
      printBanner(analysis, outDir);
    }
  );

program
  .command("analyze <targetPath>")
  .description("Analyze a local minified JS file, dist/ folder, .har trace, or .apk/.zip archive")
  .option("-o, --out <dir>", "Output directory", "./hodoku-out")
  .option("--budget-tokens <n>", "Max input token budget", "3600000")
  .option("--max-tokens <n>", "Max output+reasoning tokens", "64000")
  .option("-e, --effort <level>", "Optional reasoning effort (low|high|max)")
  .action(
    async (
      targetPath: string,
      opts: {
        out: string;
        budgetTokens: string;
        maxTokens: string;
        effort?: "low" | "high" | "max";
      }
    ) => {
      const budget = Number(opts.budgetTokens) || 3_600_000;
      const maxTokens = Number(opts.maxTokens) || 64_000;
      const model = process.env.SUBQ_MODEL || "subq-savant-1.4";
      console.log(`\n  解く Packaging local artifacts from ${targetPath} ...`);
      const pkg = ingestLocalPath(targetPath);
      console.log(
        `  Packing ${pkg.artifacts.length} artifacts (${(pkg.totalBytes / 1024).toFixed(1)} KB, ~${pkg.estimatedTokens.toLocaleString()} tok) and calling ${model} via subq (budget ${budget} tokens, max_tokens ${maxTokens})...`
      );
      const analysis = await runFullAnalysis(pkg, {
        reasoningEffort: opts.effort,
        maxTokens,
      });
      const outDir = writeOutputs(analysis, opts.out);
      printBanner(analysis, outDir);
    }
  );

program.parseAsync(process.argv).catch((err) => {
  console.error("\n  [hodoku error]", err instanceof Error ? err.message : err);
  process.exit(1);
});
