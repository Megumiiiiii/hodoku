import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import cors from "cors";
import multer from "multer";
import AdmZip from "adm-zip";
import { ingestUploadedFiles, ingestUrl, mergeBundlePackages } from "../core/ingest.js";
import {
  listCachedAnalyses,
  loadCachedAnalysis,
  runFullAnalysis,
  runRebuildForAnalysis,
  SHOWCASE_PRESETS,
} from "../core/engine.js";
import type { BundlePackage } from "../core/types.js";

const app = express();
const PORT = Number(process.env.PORT || 4321);

app.use(cors());
app.use(express.json({ limit: "25mb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024, files: 100 },
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    name: "hodoku",
    model: process.env.SUBQ_MODEL || "subq-savant-1.4",
    apiConfigured: Boolean(process.env.SUBQ_API_KEY),
    maxContextTokens: 4_194_304,
    presets: SHOWCASE_PRESETS,
  });
});

app.get("/api/history", (_req, res) => {
  res.json({ items: listCachedAnalyses() });
});

app.get("/api/history/:id", (req, res) => {
  const found = loadCachedAnalysis(req.params.id);
  if (!found) {
    res.status(404).json({ error: "Analysis not found" });
    return;
  }
  res.json(found);
});

app.post("/api/preview/url", async (req, res) => {
  try {
    const { url, maxChunks } = req.body as { url?: string; maxChunks?: number };
    if (!url) {
      res.status(400).json({ error: "Missing url" });
      return;
    }
    const pkg = await ingestUrl(url, { maxChunks: maxChunks || 35 });
    res.json({
      id: pkg.id,
      label: pkg.label,
      totalBytes: pkg.totalBytes,
      estimatedTokens: pkg.estimatedTokens,
      truncated: pkg.truncated,
      artifacts: pkg.artifacts.map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.kind,
        bytes: a.bytes,
        estimatedTokens: a.estimatedTokens,
        minifiedScore: a.minifiedScore,
      })),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/analyze/url", async (req, res) => {
  try {
    const { url, reasoningEffort, maxChunks } = req.body as {
      url?: string;
      reasoningEffort?: "low" | "medium" | "high" | "max";
      maxChunks?: number;
    };
    if (!url) {
      res.status(400).json({ error: "Missing url" });
      return;
    }
    const pkg = await ingestUrl(url, { maxChunks: maxChunks || 35 });
    const analysis = await runFullAnalysis(pkg, { reasoningEffort });
    res.json(analysis);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/analyze/upload", upload.array("files", 100), async (req, res) => {
  try {
    const uploaded = (req.files as Express.Multer.File[]) || [];
    if (uploaded.length === 0) {
      res.status(400).json({ error: "No files uploaded" });
      return;
    }
    const reasoningEffort = (req.body?.reasoningEffort as "low" | "medium" | "high" | "max") || "high";
    const label = (req.body?.label as string) || undefined;
    const pkg = ingestUploadedFiles(
      uploaded.map((f) => ({ name: f.originalname, buffer: f.buffer })),
      label
    );
    const analysis = await runFullAnalysis(pkg, { reasoningEffort });
    res.json(analysis);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

function setupSse(req: express.Request, res: express.Response) {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  const ac = new AbortController();
  req.on("close", () => {
    if (!res.writableEnded) {
      ac.abort();
    }
  });

  const send = (event: string, data: unknown) => {
    if (!res.writableEnded) {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    }
  };
  const log = (message: string) => {
    const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
    send("log", { ts, message });
  };
  return { send, log, signal: ac.signal };
}

app.post("/api/analyze/url/stream", async (req, res) => {
  const { send, log, signal } = setupSse(req, res);
  try {
    const { url, reasoningEffort, maxChunks, maxTokens, autoRebuild } = req.body as {
      url?: string;
      reasoningEffort?: "low" | "medium" | "high" | "max";
      maxChunks?: number;
      maxTokens?: number;
      autoRebuild?: boolean;
    };
    if (!url) {
      send("error", { error: "Missing url" });
      res.end();
      return;
    }
    log(`Crawling production bundles from ${url} ...`);
    const pkg = await ingestUrl(url, { maxChunks: maxChunks || 80 });
    const analysis = await runFullAnalysis(pkg, {
      reasoningEffort,
      maxTokens,
      includeRebuild: Boolean(autoRebuild),
      signal,
      onLog: log,
    });
    log(`Done in 1 single Savant request! Saved to cache (${analysis.id}).`);
    send("result", analysis);
  } catch (err) {
    send("error", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

app.post("/api/analyze/upload/stream", upload.array("files", 100), async (req, res) => {
  const { send, log, signal } = setupSse(req, res);
  try {
    const uploaded = (req.files as Express.Multer.File[]) || [];
    if (uploaded.length === 0) {
      send("error", { error: "No files uploaded" });
      res.end();
      return;
    }
    const reasoningEffort = (req.body?.reasoningEffort as "low" | "medium" | "high" | "max") || undefined;
    const autoRebuild = req.body?.autoRebuild === "true" || req.body?.autoRebuild === true;
    const label = (req.body?.label as string) || undefined;
    log(
      `Extracting ${uploaded.length} uploaded file(s): ${uploaded.map((f) => `${f.originalname} (${(f.size / 1024).toFixed(0)} KB)`).join(", ")}`
    );
    const pkg = ingestUploadedFiles(
      uploaded.map((f) => ({ name: f.originalname, buffer: f.buffer })),
      label
    );
    const analysis = await runFullAnalysis(pkg, {
      reasoningEffort,
      includeRebuild: Boolean(autoRebuild),
      signal,
      onLog: log,
    });
    log(`Done in 1 single Savant request! Saved to cache (${analysis.id}).`);
    send("result", analysis);
  } catch (err) {
    send("error", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

app.post("/api/analyze/stack/stream", upload.array("files", 100), async (req, res) => {
  const { send, log, signal } = setupSse(req, res);
  try {
    const rawUrls = String(req.body?.urls || "")
      .split(/[\n,]+/)
      .map((u) => u.trim())
      .filter(Boolean);
    const uploaded = (req.files as Express.Multer.File[]) || [];
    const reasoningEffort = (req.body?.reasoningEffort as "low" | "medium" | "high" | "max") || undefined;
    const autoRebuild = req.body?.autoRebuild === "true" || req.body?.autoRebuild === true;

    if (rawUrls.length === 0 && uploaded.length === 0) {
      send("error", { error: "Provide at least one URL or file to stack." });
      res.end();
      return;
    }

    const packages: BundlePackage[] = [];
    for (const url of rawUrls) {
      log(`Crawling web surface: ${url} ...`);
      const p = await ingestUrl(url, { maxChunks: 80 });
      log(`  → ${p.label}: ${p.artifacts.length} artifacts (~${p.estimatedTokens.toLocaleString()} tok)`);
      packages.push(p);
    }

    if (uploaded.length > 0) {
      log(
        `Deep-extracting ${uploaded.length} uploaded file(s): ${uploaded.map((f) => `${f.originalname} (${(f.size / 1024).toFixed(0)} KB)`).join(", ")}`
      );
      const p = ingestUploadedFiles(
        uploaded.map((f) => ({ name: f.originalname, buffer: f.buffer }))
      );
      log(`  → uploads: ${p.artifacts.length} artifacts (~${p.estimatedTokens.toLocaleString()} tok)`);
      packages.push(p);
    }

    const merged = mergeBundlePackages(packages);
    log(
      `Stacked ${packages.length} surface(s) into ONE ContextMax bundle: ${merged.artifacts.length} artifacts · ~${merged.estimatedTokens.toLocaleString()} tokens!`
    );

    const analysis = await runFullAnalysis(merged, {
      reasoningEffort,
      includeRebuild: Boolean(autoRebuild),
      signal,
      onLog: log,
    });
    log(`Done in 1 single Savant request! Saved to cache (${analysis.id}).`);
    send("result", analysis);
  } catch (err) {
    send("error", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

app.post("/api/rebuild/:id/stream", async (req, res) => {
  const { send, log, signal } = setupSse(req, res);
  try {
    const { reasoningEffort, maxTokens } = (req.body || {}) as {
      reasoningEffort?: "low" | "medium" | "high" | "max";
      maxTokens?: number;
    };
    const rebuild = await runRebuildForAnalysis(req.params.id, {
      reasoningEffort,
      maxTokens,
      signal,
      onLog: log,
    });
    send("result", rebuild);
  } catch (err) {
    send("error", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

app.get("/api/rebuild/:id/zip", (req, res) => {
  const analysis = loadCachedAnalysis(req.params.id);
  if (!analysis || !analysis.rebuild) {
    res.status(404).json({ error: "Rebuilt project not found. Run Rebuild first." });
    return;
  }
  const zip = new AdmZip();
  for (const f of analysis.rebuild.files) {
    zip.addFile(f.path.replace(/^\/+/, ""), Buffer.from(f.content, "utf-8"));
  }
  if (analysis.rebuild.liveAppHtml) {
    zip.addFile("live-preview.html", Buffer.from(analysis.rebuild.liveAppHtml, "utf-8"));
  }
  if (analysis.openapiYaml) {
    zip.addFile("openapi.yaml", Buffer.from(analysis.openapiYaml, "utf-8"));
  }
  if (analysis.typescriptSdk) {
    zip.addFile("sdk/client.ts", Buffer.from(analysis.typescriptSdk, "utf-8"));
  }
  const buf = zip.toBuffer();
  res.setHeader("Content-Type", "application/zip");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="hodoku-rebuilt-${analysis.id}.zip"`
  );
  res.send(buf);
});

// Serve built UI in production mode
const uiDist = path.resolve(process.cwd(), "dist/ui");
if (fs.existsSync(uiDist)) {
  app.use(express.static(uiDist));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(uiDist, "index.html"));
  });
}

app.listen(PORT, () => {
  console.log(`\n  解く HODOKU server running at http://localhost:${PORT}`);
  console.log(`  Model: ${process.env.SUBQ_MODEL || "subq-savant-1.4"} (4M context)`);
  console.log(`  API Key: ${process.env.SUBQ_API_KEY ? "configured" : "MISSING (.env)"}\n`);
});
