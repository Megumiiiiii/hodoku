import React, { useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileArchive,
  FileCode2,
  FolderTree,
  Globe,
  Hammer,
  Layers,
  Monitor,
  Network,
  Play,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Upload,
  Zap,
} from "lucide-react";
import type { HodokuAnalysis, RebuildResult } from "../core/types.js";
import { ArchitectureGraph } from "./ArchitectureGraph.js";
import { downloadRebuiltZipClient } from "./zipBuilder.js";

interface HealthInfo {
  ok: boolean;
  model: string;
  apiConfigured: boolean;
  maxContextTokens: number;
  presets: Array<{
    id: string;
    name: string;
    url: string;
    description: string;
    approxSize: string;
  }>;
}

interface PreviewInfo {
  label: string;
  totalBytes: number;
  estimatedTokens: number;
  truncated: boolean;
  artifacts: Array<{
    id: string;
    name: string;
    kind: string;
    bytes: number;
    estimatedTokens: number;
    minifiedScore: number;
  }>;
}

interface HistoryItem {
  id: string;
  label: string;
  createdAt: string;
  promptTokens: number;
  endpoints: number;
  symbols: number;
  verificationRate: number;
  hasLiveApp?: boolean;
  rebuiltFiles?: number;
  file?: string;
}

interface ActiveJob {
  jobId: string;
  label: string;
  kind: "unravel" | "rebuild";
  status: "running" | "done" | "error";
  startedAt: number;
  endedAt?: number;
  logs: Array<{ ts: string; message: string }>;
  resultAnalysisId?: string;
  error?: string;
}

type ResultTab = "architecture" | "endpoints" | "rosetta" | "rag" | "sdk" | "rebuild" | "liveapp";

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const App: React.FC = () => {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [showcaseMode, setShowcaseMode] = useState(false);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [inputMode, setInputMode] = useState<"url" | "upload" | "stack">("url");
  const [urlInput, setUrlInput] = useState("https://excalidraw.com");
  const [stackUrls, setStackUrls] = useState("https://excalidraw.com\nhttps://subq.ai");
  const [effort, setEffort] = useState<"low" | "medium" | "high" | "max">("low");
  const [autoRebuild, setAutoRebuild] = useState(true);
  const [files, setFiles] = useState<File[]>([]);
  const [preview, setPreview] = useState<PreviewInfo | null>(null);
  const [analysis, setAnalysis] = useState<HodokuAnalysis | null>(null);
  const [activeTab, setActiveTab] = useState<ResultTab>("architecture");
  const [selectedSymbolIdx, setSelectedSymbolIdx] = useState(0);
  const [selectedRebuiltFileIdx, setSelectedRebuiltFileIdx] = useState(0);
  const [previewViewport, setPreviewViewport] = useState<"desktop" | "mobile">("desktop");
  const [jobs, setJobs] = useState<ActiveJob[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [showRawLogs, setShowRawLogs] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const logBodyRef = useRef<HTMLDivElement>(null);
  const abortMapRef = useRef<Map<string, AbortController>>(new Map());

  const activeJob =
    jobs.find((j) => j.jobId === selectedJobId) || jobs[0] || null;
  const hasRunningJob = jobs.some((j) => j.status === "running");

  useEffect(() => {
    if (showRawLogs && logBodyRef.current) {
      logBodyRef.current.scrollTop = logBodyRef.current.scrollHeight;
    }
  }, [activeJob?.logs.length, showRawLogs]);

  useEffect(() => {
    if (!hasRunningJob) return;
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [hasRunningJob]);

  const refreshHistory = () => {
    fetch("/api/history")
      .then((r) => {
        if (!r.ok) throw new Error("no backend");
        return r.json();
      })
      .then((d) => setHistory(d.items || []))
      .catch(() => {});
  };

  useEffect(() => {
    fetch("/api/health")
      .then((r) => {
        if (!r.ok) throw new Error("static");
        const ct = r.headers.get("content-type") || "";
        if (!ct.includes("application/json")) throw new Error("static");
        return r.json();
      })
      .then((d) => {
        if (!d?.ok) throw new Error("static");
        setHealth(d);
        setShowcaseMode(false);
        refreshHistory();
      })
      .catch(() => {
        // Static Vercel Showcase Mode — load pre-computed real SubQ Savant runs!
        setShowcaseMode(true);
        fetch("/showcase/index.json")
          .then((r) => r.json())
          .then((d) => {
            const items: HistoryItem[] = d.items || [];
            setHistory(items);
            if (items[0]?.file) {
              fetch(items[0].file)
                .then((r) => r.json())
                .then((firstAnalysis: HodokuAnalysis) => {
                  setAnalysis(firstAnalysis);
                  setSelectedSymbolIdx(0);
                  setSelectedRebuiltFileIdx(0);
                })
                .catch(() => {});
            }
          })
          .catch(() => {});
      });
  }, []);

  const addSelectedFiles = (incoming: File[]) => {
    setFiles((prev) => {
      const seen = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const next = [...prev];
      for (const f of incoming) {
        const k = `${f.name}:${f.size}`;
        if (!seen.has(k)) {
          seen.add(k);
          next.push(f);
        }
      }
      return next;
    });
  };

  const handlePreviewUrl = async () => {
    setError(null);
    setPreviewBusy(true);
    try {
      const res = await fetch("/api/preview/url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: urlInput }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Preview failed");
      setPreview(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewBusy(false);
    }
  };

  const appendJobLog = (jobId: string, entry: { ts: string; message: string }) => {
    setJobs((prev) =>
      prev.map((j) => (j.jobId === jobId ? { ...j, logs: [...j.logs, entry] } : j))
    );
  };

  const updateJob = (jobId: string, patch: Partial<ActiveJob>) => {
    setJobs((prev) => prev.map((j) => (j.jobId === jobId ? { ...j, ...patch } : j)));
  };

  const consumeSseStream = async <T = HodokuAnalysis,>(
    res: Response,
    jobId: string
  ): Promise<T> => {
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => "");
      throw new Error(text || `Request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalResult: T | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";

      for (const frame of frames) {
        let eventName = "message";
        let dataLine = "";
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        const parsed = JSON.parse(dataLine);
        if (eventName === "log") {
          appendJobLog(jobId, parsed);
        } else if (eventName === "result") {
          finalResult = parsed as T;
        } else if (eventName === "error") {
          throw new Error(parsed.error || "Analysis error");
        }
      }
    }

    if (!finalResult) {
      throw new Error("Stream ended without a final result.");
    }
    return finalResult;
  };

  const startJob = (label: string, kind: "unravel" | "rebuild"): { jobId: string; signal: AbortSignal } => {
    const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const ac = new AbortController();
    abortMapRef.current.set(jobId, ac);
    const newJob: ActiveJob = {
      jobId,
      label,
      kind,
      status: "running",
      startedAt: Date.now(),
      logs: [],
    };
    setJobs((prev) => [newJob, ...prev]);
    setSelectedJobId(jobId);
    setNowTick(Date.now());
    return { jobId, signal: ac.signal };
  };

  const handleCancelJob = (jobId: string) => {
    const ac = abortMapRef.current.get(jobId);
    if (ac) {
      ac.abort();
      abortMapRef.current.delete(jobId);
    }
    const ts = new Date().toLocaleTimeString("en-GB", { hour12: false });
    appendJobLog(jobId, { ts, message: "Cancelled by user (upstream Savant stream aborted)." });
    updateJob(jobId, { status: "error", endedAt: Date.now(), error: "Cancelled by user" });
  };

  const handleAnalyzeUrl = async (overrideUrl?: string) => {
    const target = overrideUrl || urlInput;
    if (overrideUrl) setUrlInput(overrideUrl);
    setError(null);
    const shortLabel = target.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    const { jobId, signal } = startJob(shortLabel, "unravel");
    try {
      const res = await fetch("/api/analyze/url/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: target,
          reasoningEffort: effort || undefined,
          autoRebuild,
        }),
        signal,
      });
      const data = await consumeSseStream<HodokuAnalysis>(res, jobId);
      abortMapRef.current.delete(jobId);
      updateJob(jobId, { status: "done", endedAt: Date.now(), resultAnalysisId: data.id });
      setAnalysis((cur) => cur ?? data);
      refreshHistory();
    } catch (e) {
      abortMapRef.current.delete(jobId);
      if (signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      updateJob(jobId, { status: "error", endedAt: Date.now(), error: msg });
      setError(`${shortLabel}: ${msg}`);
    }
  };

  const handleAnalyzeFiles = async () => {
    if (files.length === 0) return;
    setError(null);
    const label =
      files.length === 1
        ? files[0].name
        : files.length === 2
          ? `${files[0].name} + ${files[1].name}`
          : `${files[0].name} + ${files[1].name} (+${files.length - 2})`;
    const { jobId, signal } = startJob(label, "unravel");
    const filesCopy = [...files];
    try {
      const form = new FormData();
      filesCopy.forEach((f) => form.append("files", f));
      if (effort) form.append("reasoningEffort", effort);
      form.append("autoRebuild", String(autoRebuild));
      const res = await fetch("/api/analyze/upload/stream", {
        method: "POST",
        body: form,
        signal,
      });
      const data = await consumeSseStream<HodokuAnalysis>(res, jobId);
      abortMapRef.current.delete(jobId);
      updateJob(jobId, { status: "done", endedAt: Date.now(), resultAnalysisId: data.id });
      setAnalysis((cur) => cur ?? data);
      refreshHistory();
    } catch (e) {
      abortMapRef.current.delete(jobId);
      if (signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      updateJob(jobId, { status: "error", endedAt: Date.now(), error: msg });
      setError(`${label}: ${msg}`);
    }
  };

  const handleAnalyzeStack = async () => {
    if (!stackUrls.trim() && files.length === 0) return;
    setError(null);
    const { jobId, signal } = startJob("ContextMax Stack", "unravel");
    const filesCopy = [...files];
    const urlsCopy = stackUrls;
    try {
      const form = new FormData();
      form.append("urls", urlsCopy);
      filesCopy.forEach((f) => form.append("files", f));
      if (effort) form.append("reasoningEffort", effort);
      form.append("autoRebuild", String(autoRebuild));
      const res = await fetch("/api/analyze/stack/stream", {
        method: "POST",
        body: form,
        signal,
      });
      const data = await consumeSseStream<HodokuAnalysis>(res, jobId);
      abortMapRef.current.delete(jobId);
      updateJob(jobId, { status: "done", endedAt: Date.now(), resultAnalysisId: data.id });
      setAnalysis((cur) => cur ?? data);
      refreshHistory();
    } catch (e) {
      abortMapRef.current.delete(jobId);
      if (signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      updateJob(jobId, { status: "error", endedAt: Date.now(), error: msg });
      setError(`Stack: ${msg}`);
    }
  };

  const handleTriggerRebuild = async () => {
    if (!analysis) return;
    const targetId = analysis.id;
    const targetName = analysis.summary.appName;
    setError(null);
    const { jobId, signal } = startJob(`Rebuild: ${targetName}`, "rebuild");
    try {
      const res = await fetch(`/api/rebuild/${targetId}/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reasoningEffort: effort || undefined }),
        signal,
      });
      const rebuild = await consumeSseStream<RebuildResult>(res, jobId);
      abortMapRef.current.delete(jobId);
      updateJob(jobId, { status: "done", endedAt: Date.now(), resultAnalysisId: targetId });
      setAnalysis((prev) => (prev && prev.id === targetId ? { ...prev, rebuild } : prev));
      setSelectedRebuiltFileIdx(0);
    } catch (e) {
      abortMapRef.current.delete(jobId);
      if (signal.aborted) return;
      const msg = e instanceof Error ? e.message : String(e);
      updateJob(jobId, { status: "error", endedAt: Date.now(), error: msg });
      setError(`Rebuild ${targetName}: ${msg}`);
    }
  };

  const handleLoadHistory = async (id: string) => {
    setError(null);
    try {
      const item = history.find((h) => h.id === id);
      const url = showcaseMode && item?.file ? item.file : `/api/history/${id}`;
      const res = await fetch(url);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to load cached analysis");
      setAnalysis(data);
      setSelectedSymbolIdx(0);
      setSelectedRebuiltFileIdx(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const copyText = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const activeTokens = analysis?.usage.promptTokens ?? preview?.estimatedTokens ?? 0;
  const tokenPct = Math.min(100, (activeTokens / 4_194_304) * 100);

  const selectedSymbol = analysis?.symbols[selectedSymbolIdx] || null;

  const fmtSec = (s: number) =>
    s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;

  const getJobElapsedSec = (job: ActiveJob) =>
    Math.max(1, Math.floor(((job.endedAt ?? nowTick) - job.startedAt) / 1000));

  // Derive clean structured pipeline progress for the currently inspected background job
  const progressInfo = (() => {
    const job = activeJob;
    if (!job) return { steps: [], elapsed: 0 };
    const elapsed = getJobElapsedSec(job);
    const isRunning = job.status === "running";
    const isDone = job.status === "done";
    const msgs = job.logs.map((l) => l.message);
    const packageLine =
      [...msgs].reverse().find((m) => /Packaged |Stacked |Extracting /i.test(m)) || "";
    const callingLine =
      [...msgs].reverse().find((m) => /Calling |Rebuilding clean /i.test(m)) || "";
    const streamCharsMatch = [...msgs]
      .reverse()
      .map((m) => m.match(/([\d,.]+)\s+chars\s+(?:streamed|synthesized|received)/i))
      .find(Boolean);
    const streamedChars = streamCharsMatch ? streamCharsMatch[1] : null;
    const verifyLine =
      [...msgs].reverse().find((m) => /Verified |Synthesized \d+ clean|Single-request rebuild/i.test(m)) || "";

    const isVerifying = msgs.some((m) =>
      /Running deterministic|Verified |Synthesized \d+ clean|Single-request rebuild/i.test(m)
    );
    const isStreaming = Boolean(streamedChars) || msgs.some((m) => /stream\] complete/i.test(m));
    const isReasoning = Boolean(callingLine) || msgs.some((m) => /reasoning\.\.\./i.test(m));

    const steps: Array<{
      id: string;
      title: string;
      detail: string;
      state: "pending" | "active" | "done";
    }> = [
      {
        id: "ingest",
        title: "Extract & Package",
        detail: packageLine || (isRunning ? "Reading target artifacts..." : "Ready"),
        state:
          isReasoning || isStreaming || isVerifying || isDone
            ? "done"
            : isRunning
              ? "active"
              : "pending",
      },
      {
        id: "reason",
        title: "Savant 4M Reasoning",
        detail:
          isStreaming || isVerifying || isDone
            ? "Whole-bundle reasoning complete"
            : isReasoning
              ? `Reasoning… ${fmtSec(elapsed)}`
              : "Waiting for bundle payload",
        state:
          isStreaming || isVerifying || isDone
            ? "done"
            : isReasoning && isRunning
              ? "active"
              : "pending",
      },
      {
        id: "stream",
        title: "Synthesize Output",
        detail:
          isVerifying || isDone
            ? streamedChars
              ? `Received ${streamedChars} chars`
              : "Synthesis complete"
            : isStreaming
              ? `Streaming… ${streamedChars || "0"} chars · ${fmtSec(elapsed)}`
              : "Waiting for reasoning",
        state: isVerifying || isDone ? "done" : isStreaming && isRunning ? "active" : "pending",
      },
      {
        id: "verify",
        title: "Verify & RAG Proof",
        detail: verifyLine || (isVerifying ? "Checking verbatim raw bytes..." : "Pending"),
        state: isDone ? "done" : isVerifying && isRunning ? "active" : "pending",
      },
    ];

    return { steps, elapsed };
  })();

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img
            src="/logo.png"
            alt="hodoku"
            className="brand-seal"
            style={{ padding: 0, objectFit: "cover" }}
          />
          <div>
            <div className="brand-title">hodoku</div>
          </div>
        </div>
        <div className="topbar-right">
          {history.length > 0 && (
            <select
              className="select-input"
              style={{ padding: "6px 10px", fontSize: 12 }}
              value={analysis?.id || ""}
              onChange={(e) => e.target.value && handleLoadHistory(e.target.value)}
            >
              <option value="">
                {showcaseMode ? `Showcase Runs (${history.length})` : `Cached Runs (${history.length})`}
              </option>
              {history.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.label} · {(h.promptTokens / 1000).toFixed(0)}K tok · {h.endpoints} ep
                </option>
              ))}
            </select>
          )}
          <div className="pill">
            <span
              className={`pill-dot ${showcaseMode || health?.apiConfigured ? "" : "warn"}`}
            />
            {showcaseMode ? "Showcase · subq-savant-1.4" : `${health?.model || "subq-savant-1.4"} · 4M ctx`}
          </div>
        </div>
      </header>

      <main className="main-wrap">
        {/* Input Deck */}
        <section className="hero-card">
          <div className="hero-top">
            <div>
              <h1 className="hero-headline">
                Unravel entire minified bundles in 1 request. No chunking. No RAG.
              </h1>
              <p className="hero-desc">
                Vector search fails on minified code because 1-letter symbols like{" "}
                <code>function a(t,e)</code> have zero semantic embedding. Hodoku feeds every JS
                chunk, HAR trace, or extracted APK bundle into SubQ Savant&apos;s 4M-token window at
                once — then deterministically verifies every finding against the raw bundle.
              </p>
            </div>
            {!showcaseMode && (
              <div className="mode-tabs">
                <button
                  className={`mode-tab ${inputMode === "url" ? "active" : ""}`}
                  onClick={() => setInputMode("url")}
                >
                  <Globe size={14} /> Live URL
                </button>
                <button
                  className={`mode-tab ${inputMode === "upload" ? "active" : ""}`}
                  onClick={() => setInputMode("upload")}
                >
                  <FileArchive size={14} /> Upload App / Binary
                </button>
                <button
                  className={`mode-tab ${inputMode === "stack" ? "active" : ""}`}
                  onClick={() => setInputMode("stack")}
                >
                  <Layers size={14} /> ContextMax Stack (&gt;1M)
                </button>
              </div>
            )}
          </div>

          {showcaseMode ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="presets-row">
                <span>Real SubQ Savant 1.4 runs (click to inspect live):</span>
                {history.map((h) => (
                  <button
                    key={h.id}
                    className="preset-chip"
                    style={
                      analysis?.id === h.id
                        ? {
                            borderColor: "rgba(232, 72, 85, 0.7)",
                            background: "rgba(232, 72, 85, 0.14)",
                            color: "#fff",
                          }
                        : undefined
                    }
                    onClick={() => handleLoadHistory(h.id)}
                  >
                    {h.label} ·{" "}
                    {h.promptTokens >= 1_000_000
                      ? `${(h.promptTokens / 1_000_000).toFixed(2)}M`
                      : `${(h.promptTokens / 1000).toFixed(0)}K`}{" "}
                    tok {h.hasLiveApp ? "· Live App" : ""}
                  </button>
                ))}
              </div>
              <div
                className="endpoint-card"
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                  <strong style={{ color: "var(--text)" }}>Run locally</strong> to unravel your own
                  256 MB APKs, <code>.exe</code>, <code>.asar</code>, <code>.har</code>, or live
                  URLs with your SubQ API key:
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <code
                    style={{
                      fontFamily: "var(--mono)",
                      fontSize: 12,
                      color: "var(--teal)",
                    }}
                  >
                    git clone https://github.com/Megumiiiiii/hodoku && npm i && npm start
                  </code>
                  <button
                    className="btn btn-sm"
                    onClick={() =>
                      copyText(
                        "clone-cmd",
                        "git clone https://github.com/Megumiiiiii/hodoku && cd hodoku && npm install && npm run build && npm start"
                      )
                    }
                  >
                    <Copy size={12} /> {copiedKey === "clone-cmd" ? "Copied!" : "Copy"}
                  </button>
                </div>
              </div>
            </div>
          ) : inputMode === "url" ? (
            <>
              <div className="input-row">
                <input
                  className="text-input"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://excalidraw.com"
                />
                <select
                  className="select-input"
                  value={effort}
                  onChange={(e) => setEffort(e.target.value as "low" | "medium" | "high" | "max")}
                  title="Savant reasoning effort"
                >
                  <option value="low">effort: low</option>
                  <option value="medium">effort: medium</option>
                  <option value="high">effort: high</option>
                  <option value="max">effort: max</option>
                </select>
                <button className="btn" disabled={previewBusy} onClick={handlePreviewUrl}>
                  <Layers size={14} /> Preview Chunks
                </button>
                <button className="btn btn-primary" onClick={() => handleAnalyzeUrl()}>
                  <Play size={14} /> Unravel (解く)
                </button>
              </div>
              {health?.presets && (
                <div className="presets-row">
                  <span>Real production targets:</span>
                  {health.presets.map((p) => (
                    <button
                      key={p.id}
                      className="preset-chip"
                      style={
                        urlInput.trim() === p.url
                          ? {
                              borderColor: "rgba(232, 72, 85, 0.7)",
                              background: "rgba(232, 72, 85, 0.14)",
                              color: "#fff",
                            }
                          : undefined
                      }
                      onClick={() => setUrlInput(p.url)}
                      title={p.description}
                    >
                      {p.name} ({p.approxSize})
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : inputMode === "upload" ? (
            <>
              <div
                className="dropzone"
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  addSelectedFiles(Array.from(e.dataTransfer.files));
                }}
              >
                <Upload size={22} style={{ color: "var(--accent)", marginBottom: 8 }} />
                <div style={{ fontSize: 14, fontWeight: 600 }}>
                  Drop <code>.apk</code>, <code>.ipa</code>, <code>.exe</code>, <code>.asar</code>,{" "}
                  <code>.crx</code>, <code>.jar</code>, <code>.wasm</code>, <code>.js</code>, or{" "}
                  <code>.har</code>
                </div>
                <div style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 4 }}>
                  Universal deep extraction: Android APK (DEX + jadx + Flutter/RN), iOS IPA,
                  Windows PE (.exe/.dll ASCII+UTF16 + manifest), Electron .asar, Chrome .crx, Java
                  .jar, WASM &amp; minified JS bundles
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    addSelectedFiles(Array.from(e.target.files || []));
                    e.target.value = "";
                  }}
                />
              </div>
              {files.length > 0 && (
                <div className="input-row" style={{ justifyContent: "space-between" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontFamily: "var(--mono)",
                        color: "var(--text-muted)",
                      }}
                    >
                      Selected:{" "}
                      {files.map((f) => `${f.name} (${(f.size / 1024).toFixed(0)} KB)`).join(", ")}
                    </div>
                    <button className="btn btn-sm" onClick={() => setFiles([])}>
                      Clear
                    </button>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <select
                      className="select-input"
                      value={effort}
                      onChange={(e) => setEffort(e.target.value as "low" | "medium" | "high" | "max")}
                    >
                      <option value="low">effort: low</option>
                      <option value="medium">effort: medium</option>
                      <option value="high">effort: high</option>
                      <option value="max">effort: max</option>
                    </select>
                    <button className="btn btn-primary" onClick={handleAnalyzeFiles}>
                      <Play size={14} /> Unravel {files.length} File(s)
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                Combine <strong>Web App URLs + Android APK + DevTools HAR</strong> into ONE{" "}
                <strong>1.5M–3.6M token</strong> request — surpassing standard 1M-context models to
                cross-map web vs mobile APIs and rebuild a unified app.
              </div>
              <textarea
                className="text-input"
                rows={2}
                value={stackUrls}
                onChange={(e) => setStackUrls(e.target.value)}
                placeholder="One or more URLs (one per line), e.g. https://excalidraw.com"
              />
              <div className="input-row" style={{ justifyContent: "space-between" }}>
                <button className="btn btn-sm" onClick={() => fileInputRef.current?.click()}>
                  <Upload size={13} />{" "}
                  {files.length > 0
                    ? `${files.length} file(s) attached (${files.map((f) => f.name).join(", ")})`
                    : "Attach .apk / .har / .js (optional)"}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  style={{ display: "none" }}
                  onChange={(e) => {
                    addSelectedFiles(Array.from(e.target.files || []));
                    e.target.value = "";
                  }}
                />
                <div style={{ display: "flex", gap: 8 }}>
                  <select
                    className="select-input"
                    value={effort}
                    onChange={(e) => setEffort(e.target.value as "low" | "medium" | "high" | "max")}
                  >
                    <option value="low">effort: low</option>
                    <option value="medium">effort: medium</option>
                    <option value="high">effort: high</option>
                    <option value="max">effort: max</option>
                  </select>
                  <button className="btn btn-primary" onClick={handleAnalyzeStack}>
                    <Play size={14} /> Unravel ContextMax Stack
                  </button>
                </div>
              </div>
            </div>
          )}

          {!showcaseMode && (
            <div className="presets-row" style={{ justifyContent: "space-between" }}>
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 7,
                  cursor: "pointer",
                  color: "var(--text-muted)",
                  fontSize: 12.5,
                }}
              >
                <input
                  type="checkbox"
                  checked={autoRebuild}
                  onChange={(e) => setAutoRebuild(e.target.checked)}
                  style={{ accentColor: "var(--accent)" }}
                />
                <span>
                  <strong>Auto-Rebuild (1-request)</strong> — clean-room TypeScript repo (12–18 core
                  modules as <code>.zip</code>) + interactive functional UI clone{" "}
                  <span style={{ color: "var(--text-dim)" }}>
                    (functional reconstruction, not a 1:1 binary/asset decompilation)
                  </span>
                </span>
              </label>
            </div>
          )}

          {/* 4M Context Meter */}
          {(preview || analysis) && (
            <div className="token-meter">
              <div className="meter-header">
                <span>
                  CONTEXT PAYLOAD: <strong>{activeTokens.toLocaleString()}</strong> / 4,194,304
                  tokens ({tokenPct.toFixed(1)}% of Savant 4M window)
                </span>
                <span style={{ display: "flex", gap: 12 }}>
                  <span style={{ color: "var(--amber)" }}>│ 64K RAG</span>
                  <span style={{ color: "var(--purple)" }}>│ 1M Standard LLM (24%)</span>
                </span>
              </div>
              <div className="meter-track">
                <div className="meter-fill" style={{ width: `${Math.max(tokenPct, 1.5)}%` }} />
                <div className="rag-limit-marker" title="64K Chunked RAG budget" />
                <div className="one-m-marker" title="1M Standard Frontier LLM Ceiling" />
              </div>
              {preview && !analysis && (
                <div style={{ fontSize: 12, fontFamily: "var(--mono)", color: "var(--text-dim)" }}>
                  Captured {preview.artifacts.length} chunks (
                  {(preview.totalBytes / 1024).toFixed(0)} KB):{" "}
                  {preview.artifacts
                    .slice(0, 6)
                    .map((a) => `${a.name} (${(a.estimatedTokens / 1000).toFixed(0)}K)`)
                    .join(" · ")}
                  {preview.artifacts.length > 6 ? ` +${preview.artifacts.length - 6} more` : ""}
                </div>
              )}
            </div>
          )}

          {activeJob && (
            <div className="pipeline-card">
              <div className="pipeline-head">
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  {activeJob.status === "running" ? (
                    <div className="hodoku-loader" aria-label="Loading">
                      <span className="hodoku-loader-ring" />
                      <img src="/logo.png" alt="hodoku" className="hodoku-loader-img" />
                    </div>
                  ) : activeJob.status === "done" ? (
                    <CheckCircle2 size={16} style={{ color: "var(--teal)" }} />
                  ) : (
                    <ShieldAlert size={16} style={{ color: "var(--accent)" }} />
                  )}
                  <span style={{ fontWeight: 600, fontSize: 13.5 }}>Activity Logs</span>
                  <span className="badge badge-blue">{activeJob.label}</span>
                  <span className="badge badge-red" style={{ fontVariantNumeric: "tabular-nums" }}>
                    {fmtSec(progressInfo.elapsed)}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {activeJob.status === "running" && (
                    <button
                      className="btn btn-sm"
                      style={{
                        borderColor: "rgba(232, 72, 85, 0.55)",
                        color: "#ff8590",
                      }}
                      onClick={() => handleCancelJob(activeJob.jobId)}
                    >
                      Cancel
                    </button>
                  )}
                  {activeJob.status === "done" && activeJob.resultAnalysisId && (
                    <button
                      className="btn btn-primary btn-sm"
                      onClick={() => handleLoadHistory(activeJob.resultAnalysisId!)}
                    >
                      Open Result
                    </button>
                  )}
                  <button className="btn btn-sm" onClick={() => setShowRawLogs((v) => !v)}>
                    {showRawLogs ? "Hide Details" : `Details (${activeJob.logs.length})`}
                  </button>
                  {activeJob.status !== "running" && (
                    <button
                      className="btn btn-sm"
                      onClick={() =>
                        setJobs((prev) => prev.filter((j) => j.jobId !== activeJob.jobId))
                      }
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              </div>

              {jobs.length > 1 && (
                <div
                  style={{
                    display: "flex",
                    gap: 6,
                    padding: "8px 16px",
                    borderBottom: "1px solid rgba(255,255,255,0.08)",
                    flexWrap: "wrap",
                  }}
                >
                  {jobs.map((j) => (
                    <button
                      key={j.jobId}
                      className={`preset-chip ${j.jobId === activeJob.jobId ? "active" : ""}`}
                      style={
                        j.jobId === activeJob.jobId
                          ? { borderColor: "var(--accent)", color: "#fff" }
                          : undefined
                      }
                      onClick={() => {
                        setSelectedJobId(j.jobId);
                        if (j.status === "done" && j.resultAnalysisId) {
                          handleLoadHistory(j.resultAnalysisId);
                        }
                      }}
                    >
                      {j.status === "running" ? "● " : j.status === "done" ? "✓ " : "✕ "}
                      {j.label} ({fmtSec(getJobElapsedSec(j))})
                    </button>
                  ))}
                </div>
              )}

              <div className="pipeline-steps">
                {progressInfo.steps.map((st) => (
                  <div key={st.id} className={`pipeline-step ${st.state}`}>
                    <div className="pipeline-step-top">
                      <span className={`step-indicator ${st.state}`}>
                        {st.state === "done" ? (
                          <CheckCircle2 size={13} />
                        ) : st.state === "active" ? (
                          <span className="step-pulse" />
                        ) : (
                          <span className="step-idle" />
                        )}
                      </span>
                      <span className="step-title">{st.title}</span>
                    </div>
                    <div className="step-detail">{st.detail}</div>
                  </div>
                ))}
              </div>

              {showRawLogs && (
                <div
                  ref={logBodyRef}
                  className="live-log-body"
                  style={{ borderTop: "1px solid var(--border)" }}
                >
                  {activeJob.logs.map((l, idx) => (
                    <div key={idx} className="live-log-line">
                      <span className="live-log-ts">[{l.ts}]</span> {l.message}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {error && <div className="error-banner">{error}</div>}
        </section>

        {/* Results Dashboard */}
        {analysis && (
          <>
            <section className="stats-grid">
              <div className="stat-card">
                <div className="stat-label">Single-Request Context</div>
                <div className="stat-val" style={{ color: "var(--teal)" }}>
                  {analysis.usage.promptTokens >= 1_000_000
                    ? `${(analysis.usage.promptTokens / 1_000_000).toFixed(2)}M`
                    : `${(analysis.usage.promptTokens / 1000).toFixed(1)}K`}
                </div>
                <div className="stat-sub">
                  {analysis.bundle.artifacts.length} artifacts · 0 RAG ·{" "}
                  {(analysis.usage.latencyMs / 1000).toFixed(1)}s
                </div>
              </div>

              <div className="stat-card">
                <div className="stat-label">Deterministic Proof</div>
                <div className="stat-val">{analysis.verification.verificationRate}%</div>
                <div className="stat-sub">
                  {analysis.verification.verifiedClaims}/{analysis.verification.totalClaims} claims
                  matched verbatim in raw bytes
                </div>
              </div>

              <div className="stat-card">
                <div className="stat-label">Missed by 64K RAG</div>
                <div className="stat-val" style={{ color: "var(--accent)" }}>
                  {analysis.ragAblation.ragMissedEndpoints +
                    analysis.ragAblation.ragMissedSymbols +
                    analysis.ragAblation.ragMissedHidden}
                </div>
                <div className="stat-sub">
                  {analysis.ragAblation.ragMissedEndpoints} endpoints ·{" "}
                  {analysis.ragAblation.ragMissedSymbols} symbols ·{" "}
                  {analysis.ragAblation.ragMissedHidden} hidden
                </div>
              </div>

              <div className="stat-card">
                <div className="stat-label">Synthesized Outputs</div>
                <div className="stat-val">{analysis.endpoints.length} APIs</div>
                <div className="stat-sub">
                  {analysis.symbols.length} Rosetta symbols · OpenAPI + TS SDK ready
                </div>
              </div>
            </section>

            <nav className="nav-tabs">
              <button
                className={`nav-tab ${activeTab === "architecture" ? "active" : ""}`}
                onClick={() => setActiveTab("architecture")}
              >
                <Network size={14} /> Architecture Map
              </button>
              <button
                className={`nav-tab ${activeTab === "endpoints" ? "active" : ""}`}
                onClick={() => setActiveTab("endpoints")}
              >
                <Zap size={14} /> Verified Endpoints ({analysis.endpoints.length})
              </button>
              <button
                className={`nav-tab ${activeTab === "rosetta" ? "active" : ""}`}
                onClick={() => setActiveTab("rosetta")}
              >
                <Sparkles size={14} /> Symbol Rosetta Stone ({analysis.symbols.length})
              </button>
              <button
                className={`nav-tab ${activeTab === "rag" ? "active" : ""}`}
                onClick={() => setActiveTab("rag")}
              >
                <ShieldAlert size={14} /> Why RAG Fails
              </button>
              <button
                className={`nav-tab ${activeTab === "sdk" ? "active" : ""}`}
                onClick={() => setActiveTab("sdk")}
              >
                <Code2 size={14} /> OpenAPI &amp; SDK ({analysis.hiddenSurfaces.length})
              </button>
              <button
                className={`nav-tab ${activeTab === "rebuild" ? "active" : ""}`}
                onClick={() => setActiveTab("rebuild")}
              >
                <FolderTree size={14} /> Rebuild Clean Source{" "}
                {analysis.rebuild ? `(${analysis.rebuild.files.length})` : ""}
              </button>
              <button
                className={`nav-tab ${activeTab === "liveapp" ? "active" : ""}`}
                onClick={() => setActiveTab("liveapp")}
                style={
                  analysis.rebuild?.liveAppHtml
                    ? { borderColor: "rgba(45, 212, 191, 0.45)", color: "var(--teal)" }
                    : undefined
                }
              >
                <Monitor size={14} /> Live Rebuilt App
              </button>
            </nav>

            {activeTab === "architecture" && (
              <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <h2 style={{ margin: 0, fontSize: 18 }}>{analysis.summary.appName}</h2>
                    {analysis.summary.detectedStack.map((s) => (
                      <span key={s} className="badge badge-purple">
                        {s}
                      </span>
                    ))}
                  </div>
                  <p style={{ color: "var(--text-muted)", fontSize: 13.5, lineHeight: 1.6 }}>
                    {analysis.summary.overview}
                  </p>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                      gap: 12,
                      marginTop: 10,
                    }}
                  >
                    <div className="endpoint-card">
                      <div className="stat-label">Auth Mechanism</div>
                      <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                        {analysis.summary.authMechanism}
                      </div>
                    </div>
                    <div className="endpoint-card">
                      <div className="stat-label">State &amp; Data Flow</div>
                      <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                        {analysis.summary.stateManagement}
                      </div>
                    </div>
                  </div>
                </div>

                <ArchitectureGraph
                  nodes={analysis.architecture.nodes}
                  edges={analysis.architecture.edges}
                />
              </section>
            )}

            {activeTab === "endpoints" && (
              <section className="panel">
                <div className="endpoint-list">
                  {analysis.endpoints.map((ep, idx) => (
                    <div key={idx} className="endpoint-card">
                      <div className="endpoint-head">
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <span className="badge badge-blue">{ep.method}</span>
                          <code style={{ fontFamily: "var(--mono)", fontSize: 13.5, fontWeight: 600 }}>
                            {ep.baseUrl ? `${ep.baseUrl}${ep.path}` : ep.path}
                          </code>
                          <span className="badge badge-purple">auth: {ep.auth}</span>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          {ep.verified ? (
                            <span className="badge badge-teal">
                              <CheckCircle2 size={11} /> Verified @ {ep.matchedFile}:
                              {ep.matchedOffset}
                            </span>
                          ) : (
                            <span className="badge badge-amber">Unverified quote</span>
                          )}
                          {ep.verified && !ep.foundInRag64k && (
                            <span className="badge badge-red">Missed by 64K RAG</span>
                          )}
                        </div>
                      </div>
                      <div style={{ fontSize: 13, color: "var(--text-muted)" }}>{ep.summary}</div>
                      {(ep.requestShape || ep.responseShape) && (
                        <div className="split-code">
                          {ep.requestShape && (
                            <pre className="code-block">REQ: {ep.requestShape}</pre>
                          )}
                          {ep.responseShape && (
                            <pre className="code-block">RES: {ep.responseShape}</pre>
                          )}
                        </div>
                      )}
                      <pre className="code-block" style={{ color: "var(--text-dim)" }}>
                        evidence ({ep.sourceFile}): {ep.evidenceQuote}
                      </pre>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {activeTab === "rosetta" && (
              <section className="panel">
                <div className="rosetta-layout">
                  <div className="rosetta-list">
                    {analysis.symbols.map((sym, idx) => (
                      <button
                        key={idx}
                        className={`rosetta-item ${idx === selectedSymbolIdx ? "active" : ""}`}
                        onClick={() => setSelectedSymbolIdx(idx)}
                      >
                        <div
                          style={{
                            fontFamily: "var(--mono)",
                            fontSize: 12,
                            color: "var(--accent)",
                          }}
                        >
                          {sym.minifiedSymbol}
                        </div>
                        <div style={{ fontWeight: 600, fontSize: 13.5, marginTop: 3 }}>
                          → {sym.semanticName}
                        </div>
                        <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                          {sym.verified && <span className="badge badge-teal">✓ Verified</span>}
                          {sym.verified && !sym.foundInRag64k && (
                            <span className="badge badge-red">RAG Blind</span>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>

                  {selectedSymbol && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                        <code style={{ color: "var(--accent)", fontFamily: "var(--mono)" }}>
                          {selectedSymbol.minifiedSymbol}
                        </code>
                        <span>→</span>
                        <strong style={{ fontSize: 16 }}>{selectedSymbol.semanticName}</strong>
                        <span className="badge badge-blue">{selectedSymbol.sourceFile}</span>
                      </div>
                      <p style={{ margin: 0, fontSize: 13.5, color: "var(--text-muted)" }}>
                        {selectedSymbol.role}
                      </p>
                      <div
                        className="endpoint-card"
                        style={{ borderColor: "rgba(232, 72, 85, 0.35)" }}
                      >
                        <div className="stat-label" style={{ color: "#ff7b86" }}>
                          Why 4M Context Was Required
                        </div>
                        <div style={{ fontSize: 13, color: "var(--text)" }}>
                          {selectedSymbol.whyLongContextNeeded}
                        </div>
                        {selectedSymbol.connectedFiles?.length > 0 && (
                          <div
                            style={{
                              fontSize: 11.5,
                              fontFamily: "var(--mono)",
                              color: "var(--text-dim)",
                            }}
                          >
                            Cross-file trace: {selectedSymbol.connectedFiles.join(" ↔ ")}
                          </div>
                        )}
                      </div>
                      <div className="split-code">
                        <div>
                          <div className="stat-label" style={{ marginBottom: 6 }}>
                            Raw Minified Chaos (Verbatim)
                          </div>
                          <pre className="code-block" style={{ color: "#ff9aa3" }}>
                            {selectedSymbol.minifiedSnippet}
                          </pre>
                        </div>
                        <div>
                          <div className="stat-label" style={{ marginBottom: 6 }}>
                            Unraveled Clean Reconstruction
                          </div>
                          <pre className="code-block" style={{ color: "#9bf6e4" }}>
                            {selectedSymbol.reconstructedCode}
                          </pre>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}

            {activeTab === "rag" && (
              <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                <div>
                  <h2 style={{ margin: "0 0 6px", fontSize: 17 }}>
                    Quantitative Proof: Hodoku (4M Single Pass) vs 64K Chunked RAG
                  </h2>
                  <p style={{ margin: 0, fontSize: 13.5, color: "var(--text-muted)", lineHeight: 1.6 }}>
                    {analysis.ragAblation.explanation}
                  </p>
                </div>

                {[
                  {
                    label: "Verified API Endpoints Recovered",
                    savant: analysis.ragAblation.savantVerifiedEndpoints,
                    rag: analysis.ragAblation.ragRecoveredEndpoints,
                  },
                  {
                    label: "Verified Minified Symbols Resolved",
                    savant: analysis.ragAblation.savantVerifiedSymbols,
                    rag: analysis.ragAblation.ragRecoveredSymbols,
                  },
                  {
                    label: "Verified Hidden Surfaces / Flags Found",
                    savant: analysis.ragAblation.savantVerifiedHidden,
                    rag: analysis.ragAblation.ragRecoveredHidden,
                  },
                ].map((row) => {
                  const ragPct = row.savant > 0 ? Math.round((row.rag / row.savant) * 100) : 100;
                  return (
                    <div key={row.label} className="bar-row">
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          fontSize: 13,
                          fontFamily: "var(--mono)",
                        }}
                      >
                        <span>{row.label}</span>
                        <span>
                          Savant: <strong style={{ color: "var(--teal)" }}>{row.savant}</strong> ·
                          64K RAG: <strong style={{ color: "var(--accent)" }}>{row.rag}</strong> (
                          {ragPct}%)
                        </span>
                      </div>
                      <div className="bar-track">
                        <div
                          style={{
                            width: "100%",
                            height: "100%",
                            background: "var(--teal)",
                            opacity: 0.85,
                          }}
                        />
                      </div>
                      <div className="bar-track">
                        <div
                          style={{
                            width: `${ragPct}%`,
                            height: "100%",
                            background: "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {activeTab === "sdk" && (
              <section style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                {analysis.hiddenSurfaces.length > 0 && (
                  <div className="panel">
                    <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>
                      Hidden Surfaces, Feature Flags &amp; Config Keys ({analysis.hiddenSurfaces.length})
                    </h3>
                    <div className="endpoint-list">
                      {analysis.hiddenSurfaces.map((hs, idx) => (
                        <div key={idx} className="endpoint-card">
                          <div className="endpoint-head">
                            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <span
                                className={`badge ${
                                  hs.severity === "high"
                                    ? "badge-red"
                                    : hs.severity === "medium"
                                      ? "badge-amber"
                                      : "badge-blue"
                                }`}
                              >
                                {hs.category}
                              </span>
                              <strong>{hs.name}</strong>
                            </div>
                            {hs.verified && (
                              <span className="badge badge-teal">
                                ✓ Verified @ {hs.matchedFile}:{hs.matchedOffset}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                            {hs.description}
                          </div>
                          <pre className="code-block" style={{ color: "var(--text-dim)" }}>
                            {hs.evidenceQuote}
                          </pre>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="split-code">
                  <div className="panel">
                    <div className="endpoint-head" style={{ marginBottom: 10 }}>
                      <strong>openapi.yaml (OpenAPI 3.1)</strong>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          className="btn btn-sm"
                          onClick={() => copyText("openapi", analysis.openapiYaml)}
                        >
                          <Copy size={12} /> {copiedKey === "openapi" ? "Copied!" : "Copy"}
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() => downloadText("openapi.yaml", analysis.openapiYaml)}
                        >
                          <Download size={12} /> Download
                        </button>
                      </div>
                    </div>
                    <pre className="code-block" style={{ maxHeight: 460 }}>
                      {analysis.openapiYaml}
                    </pre>
                  </div>

                  <div className="panel">
                    <div className="endpoint-head" style={{ marginBottom: 10 }}>
                      <strong>client.ts (Synthesized TypeScript SDK)</strong>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          className="btn btn-sm"
                          onClick={() => copyText("sdk", analysis.typescriptSdk)}
                        >
                          <Copy size={12} /> {copiedKey === "sdk" ? "Copied!" : "Copy"}
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() => downloadText("client.ts", analysis.typescriptSdk)}
                        >
                          <Download size={12} /> Download
                        </button>
                      </div>
                    </div>
                    <pre className="code-block" style={{ maxHeight: 460 }}>
                      {analysis.typescriptSdk}
                    </pre>
                  </div>
                </div>
              </section>
            )}

            {activeTab === "rebuild" && (
              <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="endpoint-head">
                  <div>
                    <h2 style={{ margin: 0, fontSize: 17 }}>
                      Rebuild Clean Source Repository
                    </h2>
                    <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
                      Clean-room functional reconstruction (12–18 deobfuscated core TypeScript
                      modules + interactive UI clone) synthesized from the bundle&apos;s real
                      architecture &amp; endpoints — not a 1:1 binary/asset decompilation.
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    {analysis.rebuild && (
                      <button
                        className="btn"
                        onClick={() => downloadRebuiltZipClient(analysis)}
                      >
                        <Download size={14} /> Download Rebuilt .zip
                      </button>
                    )}
                    {!showcaseMode && (
                      <button className="btn btn-primary" onClick={handleTriggerRebuild}>
                        <Hammer size={14} />{" "}
                        {analysis.rebuild ? "Re-run Rebuild" : "Rebuild Clean Source + Live App"}
                      </button>
                    )}
                  </div>
                </div>

                {analysis.rebuild ? (
                  <>
                    <div className="endpoint-card">
                      <div className="endpoint-head">
                        <strong>{analysis.rebuild.projectTitle}</strong>
                        <span className="badge badge-teal">
                          {analysis.rebuild.files.length} files ·{" "}
                          {analysis.rebuild.usage.promptTokens.toLocaleString()} prompt tok ·{" "}
                          {(analysis.rebuild.usage.latencyMs / 1000).toFixed(1)}s
                        </span>
                      </div>
                      <div style={{ fontSize: 13, color: "var(--text-muted)" }}>
                        {analysis.rebuild.architectureNotes}
                      </div>
                    </div>

                    <div className="rosetta-layout">
                      <div className="rosetta-list">
                        {analysis.rebuild.files.map((f, idx) => (
                          <button
                            key={f.path}
                            className={`rosetta-item ${idx === selectedRebuiltFileIdx ? "active" : ""}`}
                            onClick={() => setSelectedRebuiltFileIdx(idx)}
                          >
                            <div
                              style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 6,
                                fontFamily: "var(--mono)",
                                fontSize: 12.5,
                              }}
                            >
                              <FileCode2 size={13} style={{ color: "var(--teal)" }} />
                              {f.path}
                            </div>
                            {f.description && (
                              <div style={{ fontSize: 11.5, color: "var(--text-dim)", marginTop: 4 }}>
                                {f.description}
                              </div>
                            )}
                          </button>
                        ))}
                      </div>

                      {analysis.rebuild.files[selectedRebuiltFileIdx] && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <div className="endpoint-head">
                            <code style={{ fontFamily: "var(--mono)", fontSize: 13 }}>
                              {analysis.rebuild.files[selectedRebuiltFileIdx].path}
                            </code>
                            <button
                              className="btn btn-sm"
                              onClick={() =>
                                copyText(
                                  "rebuilt-file",
                                  analysis.rebuild!.files[selectedRebuiltFileIdx].content
                                )
                              }
                            >
                              <Copy size={12} />{" "}
                              {copiedKey === "rebuilt-file" ? "Copied!" : "Copy File"}
                            </button>
                          </div>
                          <pre className="code-block" style={{ maxHeight: 540 }}>
                            {analysis.rebuild.files[selectedRebuiltFileIdx].content}
                          </pre>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="endpoint-card" style={{ textAlign: "center", padding: 32 }}>
                    <Hammer size={26} style={{ color: "var(--accent)", margin: "0 auto 10px" }} />
                    <div style={{ fontWeight: 600, fontSize: 15 }}>
                      Ready to reconstruct clean source code &amp; live app
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 4 }}>
                      Click <strong>Rebuild Clean Source + Live App</strong> above to synthesize a
                      downloadable multi-file TypeScript repo and a runnable interactive web clone
                      directly from this bundle.
                    </div>
                  </div>
                )}
              </section>
            )}

            {activeTab === "liveapp" && (
              <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <div className="endpoint-head">
                  <div>
                    <h2 style={{ margin: 0, fontSize: 17 }}>
                      Live Rebuilt App Sandbox (Running Directly in Browser)
                    </h2>
                    <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
                      Interactive HTML/CSS/JS clone synthesized directly from the unraveled bundle —
                      wired with its discovered UI workflows and simulated API trace drawer.
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <div className="mode-tabs">
                      <button
                        className={`mode-tab ${previewViewport === "desktop" ? "active" : ""}`}
                        onClick={() => setPreviewViewport("desktop")}
                      >
                        <Monitor size={13} /> Desktop
                      </button>
                      <button
                        className={`mode-tab ${previewViewport === "mobile" ? "active" : ""}`}
                        onClick={() => setPreviewViewport("mobile")}
                      >
                        <Smartphone size={13} /> Mobile
                      </button>
                    </div>
                    {analysis.rebuild?.liveAppHtml && (
                      <>
                        <button
                          className="btn btn-sm"
                          onClick={() => {
                            const blob = new Blob([analysis.rebuild!.liveAppHtml], {
                              type: "text/html",
                            });
                            window.open(URL.createObjectURL(blob), "_blank");
                          }}
                        >
                          <ExternalLink size={12} /> Open Full Tab
                        </button>
                        <button
                          className="btn btn-sm"
                          onClick={() =>
                            downloadText("live-rebuilt-app.html", analysis.rebuild!.liveAppHtml)
                          }
                        >
                          <Download size={12} /> Download HTML
                        </button>
                      </>
                    )}
                    {!showcaseMode && (
                      <button className="btn btn-primary btn-sm" onClick={handleTriggerRebuild}>
                        <Hammer size={13} />{" "}
                        {analysis.rebuild?.liveAppHtml
                          ? "Regenerate Live App"
                          : "Build Live App Now"}
                      </button>
                    )}
                  </div>
                </div>

                {analysis.rebuild?.liveAppHtml ? (
                  <div className="live-iframe-stage">
                    <iframe
                      title="Hodoku Live Rebuilt App"
                      sandbox="allow-scripts allow-forms allow-modals"
                      srcDoc={analysis.rebuild.liveAppHtml}
                      className={`live-iframe ${previewViewport === "mobile" ? "mobile" : ""}`}
                    />
                  </div>
                ) : (
                  <div className="endpoint-card" style={{ textAlign: "center", padding: 36 }}>
                    <Monitor size={28} style={{ color: "var(--teal)", margin: "0 auto 10px" }} />
                    <div style={{ fontWeight: 600, fontSize: 15 }}>No Live App Built Yet</div>
                    <div style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 4 }}>
                      Click <strong>Build Live App Now</strong> above — SubQ Savant will synthesize
                      both the clean multi-file repo and a live interactive app running right here!
                    </div>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </main>

      <footer className="footer">
        <img className="mark" src="/logo.png" alt="" width="16" height="16" />
        <span>© 2026 Hodoku · AGPL-3.0 licensed</span>
      </footer>
    </div>
  );
};
