import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import AdmZip from "adm-zip";
import type { ArtifactKind, BundleArtifact, BundlePackage } from "./types.js";

// Keep headroom for Savant's reasoning + structured output within 4,194,304 tokens
export const MAX_BUNDLE_TOKENS = 3_600_000;

export function estimateTokens(text: string): number {
  // Minified JS averages ~3.1 chars/token due to dense punctuation and 1-letter identifiers
  return Math.ceil(text.length / 3.2);
}

export function computeMinifiedScore(text: string): number {
  if (!text) return 0;
  const sample = text.slice(0, 20_000);
  const lines = sample.split("\n");
  const avgLineLen = sample.length / Math.max(lines.length, 1);
  const longLineFactor = Math.min(avgLineLen / 300, 1);
  const shortIdMatches = (sample.match(/\b[a-zA-Z_$]\b/g) || []).length;
  const shortIdFactor = Math.min(shortIdMatches / (sample.length / 45), 1);
  return Number((0.65 * longLineFactor + 0.35 * shortIdFactor).toFixed(2));
}

function classifyFile(name: string): ArtifactKind {
  const lower = name.toLowerCase();
  if (lower.endsWith(".har")) return "har";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs") ||
    lower.endsWith(".bundle")
  )
    return "js";
  if (
    lower.endsWith(".java") ||
    lower.endsWith(".kt") ||
    lower.endsWith(".smali") ||
    lower.endsWith(".ts") ||
    lower.endsWith(".tsx") ||
    lower.endsWith(".jsx")
  )
    return "decompiled";
  if (lower.endsWith(".json")) return "json";
  return "other";
}

function makeArtifact(
  index: number,
  name: string,
  source: string,
  kind: ArtifactKind,
  content: string
): BundleArtifact {
  const bytes = Buffer.byteLength(content, "utf-8");
  return {
    id: `chunk-${index + 1}`,
    name,
    source,
    kind,
    bytes,
    estimatedTokens: estimateTokens(content),
    minifiedScore: kind === "js" || kind === "apk-js" ? computeMinifiedScore(content) : 0.2,
    content,
  };
}

/**
 * Extract compact, high-signal network entries + any JS responses from a HAR file.
 */
function parseHarContent(raw: string, filename: string): BundleArtifact[] {
  const artifacts: BundleArtifact[] = [];
  try {
    const har = JSON.parse(raw);
    const entries = har?.log?.entries || [];
    const apiLines: string[] = [];
    let jsIdx = 0;

    for (const entry of entries) {
      const req = entry?.request;
      const res = entry?.response;
      if (!req?.url) continue;
      const mime = (res?.content?.mimeType || "").toLowerCase();
      const bodyText = res?.content?.text || "";

      if (
        (mime.includes("javascript") || req.url.match(/\.m?js(\?|$)/i)) &&
        bodyText.length > 200
      ) {
        const cleanName = req.url.split("/").pop()?.split("?")[0] || `har-script-${++jsIdx}.js`;
        artifacts.push(makeArtifact(artifacts.length, cleanName, req.url, "js", bodyText));
      } else if (
        mime.includes("json") ||
        mime.includes("graphql") ||
        req.method !== "GET" ||
        req.url.includes("/api/") ||
        req.url.includes("/v1/") ||
        req.url.includes("/v2/") ||
        req.url.includes("/graphql")
      ) {
        const reqHeaders = (req.headers || [])
          .filter((h: { name: string }) =>
            /auth|token|key|csrf|x-|content-type/i.test(h.name)
          )
          .map((h: { name: string; value: string }) => `${h.name}: ${h.value.slice(0, 60)}`);
        const postBody = (req.postData?.text || "").slice(0, 800);
        const resSample = bodyText.slice(0, 1200);
        apiLines.push(
          `${req.method} ${req.url} -> ${res?.status || "?"}\n` +
            (reqHeaders.length ? `  Headers: ${reqHeaders.join(" | ")}\n` : "") +
            (postBody ? `  ReqBody: ${postBody}\n` : "") +
            (resSample ? `  ResBody: ${resSample}\n` : "")
        );
      }
    }

    if (apiLines.length > 0) {
      artifacts.unshift(
        makeArtifact(
          0,
          `${filename} (API Traffic Summary)`,
          filename,
          "har",
          apiLines.join("\n")
        )
      );
    }
  } catch {
    artifacts.push(makeArtifact(0, filename, filename, "har", raw.slice(0, 500_000)));
  }
  return artifacts;
}

/**
 * Deep DEX string & symbol extractor (pure Node, no external tools needed).
 * Extracts full DEX string pool (classes, methods, fields, URLs, JSON keys, SQL, routes, UI strings).
 */
function parseDexDeep(buf: Buffer, dexName: string): string {
  // Check DEX magic "dex\n035\0" .. "dex\n041\0"
  const magic = buf.subarray(0, 4).toString("ascii");
  if (magic === "dex\n" && buf.length >= 112) {
    try {
      const stringIdsSize = buf.readUInt32LE(56);
      const stringIdsOff = buf.readUInt32LE(60);
      const typeIdsSize = buf.readUInt32LE(64);
      const methodIdsSize = buf.readUInt32LE(88);

      const strings: string[] = [];
      const limit = Math.min(stringIdsSize, 120_000);
      for (let i = 0; i < limit; i++) {
        const strDataOff = buf.readUInt32LE(stringIdsOff + i * 4);
        if (strDataOff >= buf.length) continue;
        // Skip ULEB128 utf16_size
        let pos = strDataOff;
        while (pos < buf.length && (buf[pos] & 0x80) !== 0) pos++;
        pos++;
        let end = pos;
        while (end < buf.length && buf[end] !== 0 && end - pos < 400) end++;
        if (end > pos) {
          const s = buf.subarray(pos, end).toString("utf-8").trim();
          if (s.length >= 3 && /^[\x20-\x7e]+$/.test(s)) {
            strings.push(s);
          }
        }
      }

      // Separate app classes, API/URL/config strings, and method/symbol names
      const classes: string[] = [];
      const highSignal: string[] = [];
      const identifiers: string[] = [];

      for (const s of strings) {
        if (s.startsWith("L") && s.endsWith(";") && s.includes("/")) {
          // Skip noisy AndroidX/Kotlin stdlib boilerplate so app packages dominate
          if (!/^L(?:android\/|androidx\/|java\/|javax\/|kotlin\/|kotlinx\/|dalvik\/|sun\/)/.test(s)) {
            classes.push(s);
          }
        } else if (
          /https?:\/\/|wss?:\/\/|\/api\/|\/v[0-9]+\/|graphql|bearer|authorization|x-api|token|secret|key|oauth|firebase|supabase|stripe|endpoint|retrofit|okhttp|SELECT |INSERT |UPDATE |CREATE TABLE|SharedPreferences|intent\.action|deeplink|\{\s*"/i.test(
            s
          )
        ) {
          highSignal.push(s);
        } else if (s.length >= 4 && s.length <= 120 && /[a-zA-Z]/.test(s)) {
          identifiers.push(s);
        }
      }

      return [
        `=== ${dexName} (stringIds=${stringIdsSize}, typeIds=${typeIdsSize}, methodIds=${methodIdsSize}) ===`,
        `--- APP CLASSES & PACKAGES (${classes.length}) ---`,
        classes.slice(0, 18_000).join("\n"),
        `--- ENDPOINTS, AUTH, CONFIG & PROTOCOL STRINGS (${highSignal.length}) ---`,
        highSignal.slice(0, 18_000).join("\n"),
        `--- METHODS, FIELDS & UI STRINGS (${identifiers.length}) ---`,
        identifiers.slice(0, 28_000).join("\n"),
      ].join("\n\n");
    } catch {
      // fall through to printable scan
    }
  }

  const fallback = extractPrintableStrings(buf, 5);
  return `=== ${dexName} (printable strings: ${fallback.length}) ===\n${fallback.slice(0, 25_000).join("\n")}`;
}

/**
 * Optional jadx auto-decompilation if jadx is installed on PATH.
 */
function tryJadxDecompile(buffer: Buffer, filename: string): BundleArtifact[] {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hodoku-apk-"));
  const apkPath = path.join(tmpDir, "input.apk");
  const outDir = path.join(tmpDir, "out");
  try {
    fs.writeFileSync(apkPath, buffer);
    execFileSync("jadx", ["-d", outDir, "--no-res", "--threads-count", "4", apkPath], {
      timeout: 120_000,
      stdio: "ignore",
    });
    const artifacts: BundleArtifact[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          // Skip android/androidx/kotlin stdlib directories to maximize app code signal
          if (/^(android|androidx|kotlin|kotlinx|java|javax|com\\google\\android)$/.test(entry.name)) {
            continue;
          }
          walk(full);
        } else if (entry.name.endsWith(".java") || entry.name.endsWith(".kt")) {
          const rel = path.relative(outDir, full).replace(/\\/g, "/");
          const content = fs.readFileSync(full, "utf-8");
          if (content.length > 60) {
            artifacts.push(makeArtifact(artifacts.length, rel, `${filename}!/${rel}`, "decompiled", content));
          }
        }
      }
    };
    if (fs.existsSync(outDir)) walk(outDir);
    return artifacts;
  } catch {
    return [];
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Deeply extract an APK/ZIP: optional jadx Java decompilation, React Native / Capacitor / Flutter / WebView bundles,
 * AndroidManifest, resources.arsc strings, assets (JS/JSON/HTML/CSS/SQL/Proto), and full DEX string/class/method tables.
 */
function parseApkOrZip(buffer: Buffer, filename: string): BundleArtifact[] {
  const artifacts: BundleArtifact[] = [];

  // 1. If jadx is available for .apk, pull full decompiled Java/Kotlin app sources!
  if (filename.toLowerCase().endsWith(".apk")) {
    const jadxArtifacts = tryJadxDecompile(buffer, filename);
    if (jadxArtifacts.length > 0) {
      artifacts.push(...jadxArtifacts);
    }
  }

  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();

  for (const entry of entries) {
    if (entry.isDirectory) continue;
    const name = entry.entryName;
    const lower = name.toLowerCase();

    if (
      lower.endsWith(".js") ||
      lower.endsWith(".mjs") ||
      lower.endsWith(".cjs") ||
      lower.endsWith(".bundle") ||
      lower.includes("index.android.bundle")
    ) {
      const content = entry.getData().toString("utf-8");
      if (content.length > 50) {
        artifacts.push(makeArtifact(artifacts.length, name, `${filename}!/${name}`, "apk-js", content));
      }
    } else if (
      lower.endsWith(".java") ||
      lower.endsWith(".kt") ||
      lower.endsWith(".smali") ||
      lower.endsWith(".ts") ||
      lower.endsWith(".tsx") ||
      lower.endsWith(".dart") ||
      lower.endsWith(".graphql") ||
      lower.endsWith(".proto") ||
      lower.endsWith(".sql")
    ) {
      const content = entry.getData().toString("utf-8");
      if (content.length > 40) {
        artifacts.push(
          makeArtifact(artifacts.length, name, `${filename}!/${name}`, "decompiled", content)
        );
      }
    } else if (
      lower === "androidmanifest.xml" ||
      lower.endsWith(".json") ||
      lower.endsWith(".html") ||
      lower.endsWith(".css") ||
      lower.endsWith(".yaml") ||
      lower.endsWith(".yml") ||
      lower.endsWith(".properties")
    ) {
      const data = entry.getData();
      const text = data.toString("utf-8");
      const printable =
        text.includes("\u0000") ? extractPrintableStrings(data, 4).join("\n") : text;
      if (printable.length > 20 && printable.length < 4_000_000) {
        artifacts.push(
          makeArtifact(
            artifacts.length,
            name,
            `${filename}!/${name}`,
            lower === "androidmanifest.xml" ? "apk-manifest" : "json",
            printable
          )
        );
      }
    } else if (lower === "resources.arsc") {
      const strings = extractPrintableStrings(entry.getData(), 5);
      if (strings.length > 0) {
        artifacts.push(
          makeArtifact(
            artifacts.length,
            `${filename} (resources.arsc strings)`,
            `${filename}!/resources.arsc`,
            "apk-manifest",
            strings.slice(0, 20_000).join("\n")
          )
        );
      }
    } else if (lower.endsWith(".dex")) {
      const dexDump = parseDexDeep(entry.getData(), name);
      if (dexDump.length > 100) {
        artifacts.push(
          makeArtifact(artifacts.length, `${name} (Deep DEX Dump)`, `${filename}!/${name}`, "apk-dex-strings", dexDump)
        );
      }
    } else if (lower.endsWith("libapp.so") || lower.endsWith("libflutter.so")) {
      // Flutter AOT snapshot strings (endpoints, routes, Dart package names)
      const flutterStrings = extractPrintableStrings(entry.getData(), 6).filter((s) =>
        /package:|https?:\/\/|wss?:\/\/|\/api\/|\/v[0-9]+\/|graphql|bearer|token|\.dart$/i.test(s)
      );
      if (flutterStrings.length > 0) {
        artifacts.push(
          makeArtifact(
            artifacts.length,
            `${name} (Flutter AOT Snapshot Strings)`,
            `${filename}!/${name}`,
            "apk-dex-strings",
            flutterStrings.slice(0, 25_000).join("\n")
          )
        );
      }
    }
  }

  return artifacts;
}

function extractPrintableStrings(buf: Buffer, minLen = 6): string[] {
  const results = new Set<string>();
  let cur = "";
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b >= 32 && b <= 126) {
      cur += String.fromCharCode(b);
    } else {
      if (cur.length >= minLen) results.add(cur);
      cur = "";
    }
  }
  if (cur.length >= minLen) results.add(cur);
  return Array.from(results);
}

function finalizePackage(
  label: string,
  inputType: BundlePackage["inputType"],
  rawArtifacts: BundleArtifact[],
  maxTokens = MAX_BUNDLE_TOKENS
): BundlePackage {
  // Sort so JS/decompiled/HAR come first, largest meaningful chunks prioritized
  const artifacts: BundleArtifact[] = [];
  let totalTokens = 0;
  let totalBytes = 0;
  let truncated = false;

  for (let i = 0; i < rawArtifacts.length; i++) {
    const a = rawArtifacts[i];
    if (totalTokens + a.estimatedTokens > maxTokens) {
      const remainingChars = Math.max(0, (maxTokens - totalTokens) * 3);
      if (remainingChars > 10_000) {
        const sliced = a.content.slice(0, remainingChars);
        const partial = makeArtifact(artifacts.length, `${a.name} (truncated)`, a.source, a.kind, sliced);
        artifacts.push(partial);
        totalTokens += partial.estimatedTokens;
        totalBytes += partial.bytes;
      }
      truncated = true;
      break;
    }
    artifacts.push({ ...a, id: `chunk-${artifacts.length + 1}` });
    totalTokens += a.estimatedTokens;
    totalBytes += a.bytes;
  }

  return {
    id: crypto.randomBytes(6).toString("hex"),
    label,
    inputType,
    createdAt: new Date().toISOString(),
    totalBytes,
    estimatedTokens: totalTokens,
    truncated,
    artifacts,
  };
}

/**
 * Crawl a live web app URL: fetch HTML, all <script src>, modulepreload chunks,
 * inline scripts, and 1-hop lazy chunk references discovered inside entry JS bundles.
 */
export async function ingestUrl(
  targetUrl: string,
  options: { maxChunks?: number; maxTokens?: number } = {}
): Promise<BundlePackage> {
  const maxChunks = options.maxChunks ?? 80;
  const maxTokens = options.maxTokens ?? MAX_BUNDLE_TOKENS;

  const parsed = new URL(targetUrl.startsWith("http") ? targetUrl : `https://${targetUrl}`);
  const origin = parsed.origin;
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "text/html,application/javascript,text/css,*/*;q=0.8",
  };

  const htmlRes = await fetch(parsed.toString(), { headers, signal: AbortSignal.timeout(20_000) });
  if (!htmlRes.ok) {
    throw new Error(`Failed to fetch ${parsed.toString()}: HTTP ${htmlRes.status}`);
  }
  const html = await htmlRes.text();

  const artifacts: BundleArtifact[] = [];
  artifacts.push(makeArtifact(0, "index.html", parsed.toString(), "html", html));

  // Discover script URLs, modulepreload chunks, and primary CSS stylesheets (for UI/design-token rebuild)
  const scriptUrls = new Set<string>();
  const assetRegex =
    /<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+\.(?:m?js|cjs|css)(?:\?[^"']*)?)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = assetRegex.exec(html)) !== null) {
    try {
      const resolved = new URL(m[1], parsed.toString()).toString();
      if (!/google-analytics|googletagmanager|doubleclick|hotjar|clarity\.ms|facebook\.net|fonts\.googleapis/i.test(resolved)) {
        scriptUrls.add(resolved);
      }
    } catch {
      // ignore invalid URL
    }
  }

  // Also grab substantial inline scripts (e.g. __NEXT_DATA__, window.__CONFIG__)
  const inlineRegex = /<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let inlineCount = 0;
  while ((m = inlineRegex.exec(html)) !== null) {
    const body = m[1].trim();
    if (body.length > 200) {
      artifacts.push(
        makeArtifact(
          artifacts.length,
          `inline-script-${++inlineCount}.js`,
          parsed.toString(),
          "js",
          body
        )
      );
    }
  }

  // Fetch discovered JS chunks in parallel batches, plus 1-hop lazy chunk discovery
  const visited = new Set<string>();
  const queue = Array.from(scriptUrls);
  let totalEst = artifacts.reduce((s, a) => s + a.estimatedTokens, 0);

  while (queue.length > 0 && visited.size < maxChunks && totalEst < maxTokens) {
    const batch = queue.splice(0, 6).filter((u) => !visited.has(u));
    if (batch.length === 0) break;
    batch.forEach((u) => visited.add(u));

    const results = await Promise.allSettled(
      batch.map(async (u) => {
        const res = await fetch(u, { headers, signal: AbortSignal.timeout(15_000) });
        if (!res.ok) return null;
        const text = await res.text();
        return { url: u, text };
      })
    );

    for (const r of results) {
      if (r.status !== "fulfilled" || !r.value) continue;
      const { url, text } = r.value;
      if (text.length < 100 || text.trimStart().startsWith("<!DOCTYPE")) continue;

      const urlObj = new URL(url);
      const shortName = urlObj.pathname.split("/").filter(Boolean).slice(-2).join("/") || "bundle.js";
      const art = makeArtifact(artifacts.length, shortName, url, "js", text);
      artifacts.push(art);
      totalEst += art.estimatedTokens;

      // 1-hop discovery for Vite/Next/Webpack lazy chunks referenced inside this bundle
      if (visited.size + queue.length < maxChunks) {
        const lazyRegex = /["']((?:\/|\.\.?\/)?(?:assets|_next\/static\/chunks|static\/js|chunks|dist)\/[a-zA-Z0-9._\-\/]+\.m?js)["']/g;
        let lm: RegExpExecArray | null;
        while ((lm = lazyRegex.exec(text)) !== null) {
          try {
            const candidate = new URL(lm[1], lm[1].startsWith("/") ? origin : url).toString();
            if (!visited.has(candidate) && !queue.includes(candidate)) {
              queue.push(candidate);
            }
          } catch {
            // ignore
          }
          if (visited.size + queue.length >= maxChunks) break;
        }
      }
    }
  }

  return finalizePackage(parsed.host, "url", artifacts, maxTokens);
}

/**
 * Extract UTF-16LE wide strings (common in Windows .exe / .dll PE binaries & Mach-O/plist).
 */
function extractUtf16LeStrings(buf: Buffer, minLen = 6): string[] {
  const results = new Set<string>();
  let cur = "";
  for (let i = 0; i + 1 < buf.length; i += 2) {
    const lo = buf[i];
    const hi = buf[i + 1];
    if (hi === 0 && lo >= 32 && lo <= 126) {
      cur += String.fromCharCode(lo);
    } else {
      if (cur.length >= minLen) results.add(cur);
      cur = "";
    }
  }
  if (cur.length >= minLen) results.add(cur);
  return Array.from(results);
}

/**
 * Parse an Electron .asar archive (pure Node — extracts JS/HTML/CSS/JSON source bundles!).
 */
function parseElectronAsar(buf: Buffer, filename: string): BundleArtifact[] {
  const artifacts: BundleArtifact[] = [];
  try {
    if (buf.length < 16) return artifacts;
    const headerSize = buf.readUInt32LE(4);
    const jsonSize = buf.readUInt32LE(12);
    const jsonStr = buf.subarray(16, 16 + jsonSize).toString("utf-8");
    const header = JSON.parse(jsonStr) as { files?: Record<string, unknown> };
    const baseOffset = 8 + headerSize;

    const walk = (node: Record<string, unknown>, prefix: string) => {
      for (const [name, entry] of Object.entries(node)) {
        if (!entry || typeof entry !== "object") continue;
        const e = entry as { files?: Record<string, unknown>; offset?: string; size?: number };
        const full = prefix ? `${prefix}/${name}` : name;
        if (e.files) {
          if (name === "node_modules" && prefix === "") continue; // prioritize app code over raw deps
          walk(e.files, full);
        } else if (e.offset !== undefined && e.size && e.size > 40 && e.size < 4_000_000) {
          const lower = full.toLowerCase();
          if (/\.(?:m?js|cjs|ts|tsx|jsx|json|html|css|graphql|proto|sql)$/i.test(lower)) {
            const start = baseOffset + Number(e.offset);
            const content = buf.subarray(start, start + e.size).toString("utf-8");
            if (content.trim().length > 30) {
              artifacts.push(
                makeArtifact(artifacts.length, full, `${filename}!/${full}`, "electron-asar", content)
              );
            }
          }
        }
      }
    };
    if (header.files) walk(header.files, "");
  } catch {
    // fall through to printable strings if corrupted
  }
  return artifacts;
}

/**
 * Deeply inspect a Windows PE binary (.exe / .dll) or Mach-O / .wasm binary:
 * - Detects embedded ZIP/CRX/Electron payloads if present
 * - Extracts ASCII + UTF-16LE wide strings (URLs, endpoints, APIs, registry/config keys, XML manifests, JSON, SQL, DLL imports)
 */
function parseBinaryExecutable(buf: Buffer, filename: string): BundleArtifact[] {
  const artifacts: BundleArtifact[] = [];
  const lower = filename.toLowerCase();

  // Check for embedded ZIP payload (e.g. PyInstaller / self-extracting / CRX)
  if (lower.endsWith(".crx")) {
    const pkOffset = buf.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    if (pkOffset !== -1) {
      return parseApkOrZip(buf.subarray(pkOffset), filename);
    }
  }

  // Extract embedded XML application manifest (common in Windows .exe)
  const manifestStart = buf.indexOf("<assembly");
  if (manifestStart !== -1) {
    const manifestEnd = buf.indexOf("</assembly>", manifestStart);
    if (manifestEnd !== -1 && manifestEnd - manifestStart < 100_000) {
      artifacts.push(
        makeArtifact(
          artifacts.length,
          `${filename} (Embedded Manifest)`,
          filename,
          "pe-binary",
          buf.subarray(manifestStart, manifestEnd + 11).toString("utf-8")
        )
      );
    }
  }

  // Cap scan at first 64MB to stay snappy on huge binaries
  const scanBuf = buf.length > 64 * 1024 * 1024 ? buf.subarray(0, 64 * 1024 * 1024) : buf;
  const ascii = extractPrintableStrings(scanBuf, 6);
  const wide = lower.endsWith(".wasm") ? [] : extractUtf16LeStrings(scanBuf, 6);
  const all = Array.from(new Set([...ascii, ...wide]));

  const endpointsAndSecrets: string[] = [];
  const symbolsAndPaths: string[] = [];

  for (const s of all) {
    if (
      /https?:\/\/|wss?:\/\/|\/api\/|\/v[0-9]+\/|graphql|bearer|authorization|x-api|token|oauth|firebase|supabase|stripe|SELECT |INSERT |UPDATE |CREATE TABLE|HKEY_|SOFTWARE\\|\.dll$|\.exe$|\{\s*"/i.test(
        s
      )
    ) {
      endpointsAndSecrets.push(s);
    } else if (s.length >= 6 && s.length <= 140 && /[a-zA-Z]{3,}/.test(s)) {
      symbolsAndPaths.push(s);
    }
  }

  const kind: ArtifactKind = lower.endsWith(".wasm") ? "wasm" : "pe-binary";
  const dump = [
    `=== ${filename} (${(buf.length / 1024).toFixed(1)} KB, ${all.length} extracted ASCII+UTF16 strings) ===`,
    `--- ENDPOINTS, PROTOCOLS, DLL IMPORTS, SQL & CONFIG (${endpointsAndSecrets.length}) ---`,
    endpointsAndSecrets.slice(0, 25_000).join("\n"),
    `--- SYMBOLS, ROUTES, UI STRINGS & IDENTIFIERS (${symbolsAndPaths.length}) ---`,
    symbolsAndPaths.slice(0, 35_000).join("\n"),
  ].join("\n\n");

  artifacts.push(makeArtifact(artifacts.length, `${filename} (Binary Deep Dump)`, filename, kind, dump));
  return artifacts;
}

/**
 * Ingest uploaded files (.js, .har, .apk, .ipa, .exe, .dll, .asar, .crx, .xpi, .jar, .wasm, .zip, .java, .kt, .smali, .json)
 */
export function ingestUploadedFiles(
  files: Array<{ name: string; buffer: Buffer }>,
  label?: string
): BundlePackage {
  const artifacts: BundleArtifact[] = [];

  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (
      lower.endsWith(".apk") ||
      lower.endsWith(".ipa") ||
      lower.endsWith(".zip") ||
      lower.endsWith(".xpi") ||
      lower.endsWith(".jar") ||
      lower.endsWith(".war") ||
      lower.endsWith(".whl")
    ) {
      artifacts.push(...parseApkOrZip(f.buffer, f.name));
    } else if (lower.endsWith(".asar")) {
      artifacts.push(...parseElectronAsar(f.buffer, f.name));
    } else if (
      lower.endsWith(".exe") ||
      lower.endsWith(".dll") ||
      lower.endsWith(".crx") ||
      lower.endsWith(".wasm") ||
      lower.endsWith(".so") ||
      lower.endsWith(".bin")
    ) {
      artifacts.push(...parseBinaryExecutable(f.buffer, f.name));
    } else if (lower.endsWith(".har")) {
      artifacts.push(...parseHarContent(f.buffer.toString("utf-8"), f.name));
    } else {
      const text = f.buffer.toString("utf-8");
      if (text.trim().length > 0) {
        artifacts.push(makeArtifact(artifacts.length, f.name, f.name, classifyFile(f.name), text));
      }
    }
  }

  const pkgLabel =
    label ||
    (files.length === 1
      ? files[0].name
      : files.length === 2
        ? `${files[0].name} + ${files[1].name}`
        : `${files[0].name} + ${files[1].name} (+${files.length - 2})`);
  return finalizePackage(pkgLabel, "upload", artifacts);
}

/**
 * Ingest a local file or directory path (for CLI or local UI testing)
 */
export function ingestLocalPath(targetPath: string): BundlePackage {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Path not found: ${abs}`);
  }
  const stat = fs.statSync(abs);
  if (stat.isFile()) {
    const buf = fs.readFileSync(abs);
    const pkg = ingestUploadedFiles([{ name: path.basename(abs), buffer: buf }], path.basename(abs));
    return { ...pkg, inputType: "local" };
  }

  const files: Array<{ name: string; buffer: Buffer }> = [];
  const allowedExt = new Set([
    ".js",
    ".mjs",
    ".cjs",
    ".har",
    ".html",
    ".json",
    ".java",
    ".kt",
    ".smali",
    ".ts",
    ".tsx",
    ".apk",
    ".bundle",
  ]);

  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name.endsWith(".map")
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (allowedExt.has(path.extname(entry.name).toLowerCase())) {
        const rel = path.relative(abs, full).replace(/\\/g, "/");
        files.push({ name: rel, buffer: fs.readFileSync(full) });
      }
    }
  }
  walk(abs);

  const pkg = ingestUploadedFiles(files, path.basename(abs));
  return { ...pkg, inputType: "local" };
}

/**
 * Combine multiple BundlePackages (e.g. Live Web App + Android APK + DevTools HAR)
 * into ONE massive 1.5M–3.6M token ContextMax bundle for cross-surface analysis.
 */
export function mergeBundlePackages(
  packages: BundlePackage[],
  label?: string,
  maxTokens = MAX_BUNDLE_TOKENS
): BundlePackage {
  const allArtifacts = packages.flatMap((p) =>
    p.artifacts.map((a) => ({
      ...a,
      name: packages.length > 1 ? `[${p.label}] ${a.name}` : a.name,
    }))
  );
  const combinedLabel = label || packages.map((p) => p.label).join(" + ");
  return finalizePackage(combinedLabel, "upload", allArtifacts, maxTokens);
}

/**
 * Format the entire bundle into a single prompt context envelope for SubQ Savant.
 */
export function packBundleForSavant(pkg: BundlePackage): string {
  const header =
    `# HODOKU WHOLE-BUNDLE PAYLOAD\n` +
    `Target: ${pkg.label}\n` +
    `Artifacts: ${pkg.artifacts.length}\n` +
    `Total Bytes: ${pkg.totalBytes.toLocaleString()}\n` +
    `Estimated Tokens: ${pkg.estimatedTokens.toLocaleString()}\n\n`;

  const body = pkg.artifacts
    .map(
      (a) =>
        `<bundle_file id="${a.id}" name="${a.name}" kind="${a.kind}" bytes="${a.bytes}" minified_score="${a.minifiedScore}">\n` +
        a.content +
        `\n</bundle_file>`
    )
    .join("\n\n");

  return header + body;
}
