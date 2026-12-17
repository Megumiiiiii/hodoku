import type {
  BundleArtifact,
  BundlePackage,
  EndpointFinding,
  HiddenSurfaceFinding,
  RagAblationReport,
  SymbolFinding,
} from "./types.js";
import type { SavantRawOutput } from "./savant.js";

interface MatchLocation {
  file: string;
  offset: number;
}

/**
 * Deterministically search the raw bundle artifacts for an exact quote or fallback needle.
 */
function findExactInBundle(
  artifacts: BundleArtifact[],
  preferredFile: string | undefined,
  needles: string[]
): MatchLocation | null {
  const ordered = [...artifacts].sort((a, b) => {
    const aPref = preferredFile && a.name.includes(preferredFile) ? 0 : 1;
    const bPref = preferredFile && b.name.includes(preferredFile) ? 0 : 1;
    return aPref - bPref;
  });

  for (const rawNeedle of needles) {
    const needle = (rawNeedle || "").trim();
    if (needle.length < 4) continue;

    for (const art of ordered) {
      const idx = art.content.indexOf(needle);
      if (idx !== -1) {
        return { file: art.name, offset: idx };
      }
    }

    // Normalized whitespace fallback (in case Savant pretty-spaced a snippet)
    const compactNeedle = needle.replace(/\s+/g, "");
    if (compactNeedle.length >= 8) {
      for (const art of ordered) {
        const idx = art.content.indexOf(compactNeedle);
        if (idx !== -1) {
          return { file: art.name, offset: idx };
        }
      }
    }
  }
  return null;
}

interface TextChunk {
  id: number;
  file: string;
  startOffset: number;
  endOffset: number;
  text: string;
  tokens: Set<string>;
}

function tokenizeForBm25(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_\/\-]{2,}/g) || []);
}

/**
 * Simulate a standard 64K-token Chunked RAG pipeline (4K-token chunks, top-16 BM25 retrieval)
 * on the exact same raw bundle, then measure how many of Savant's deterministically verified
 * findings RAG actually retrieves vs misses.
 */
export function verifyAndRunRagAblation(
  pkg: BundlePackage,
  raw: SavantRawOutput
): {
  endpoints: EndpointFinding[];
  symbols: SymbolFinding[];
  hiddenSurfaces: HiddenSurfaceFinding[];
  verification: {
    totalClaims: number;
    verifiedClaims: number;
    verificationRate: number;
  };
  ragAblation: RagAblationReport;
} {
  // 1. Build 4K-token (~12,800 char) chunks across the entire raw bundle
  const CHUNK_CHARS = 12_800; // ~4,000 tokens
  const RAG_TOP_K = 16; // 16 * 4K = 64K token RAG budget
  const chunks: TextChunk[] = [];

  for (const art of pkg.artifacts) {
    for (let pos = 0; pos < art.content.length; pos += CHUNK_CHARS) {
      const slice = art.content.slice(pos, pos + CHUNK_CHARS);
      chunks.push({
        id: chunks.length,
        file: art.name,
        startOffset: pos,
        endOffset: pos + slice.length,
        text: slice,
        tokens: new Set(tokenizeForBm25(slice)),
      });
    }
  }

  // Standard semantic/keyword RAG queries a developer would run
  const ragQueries = [
    "api endpoint fetch axios graphql websocket post get put delete",
    "authorization bearer token cookie csrf header auth login refresh",
    "feature flag internal admin route secret config env key",
  ];
  const queryTerms = new Set(ragQueries.flatMap((q) => tokenizeForBm25(q)));

  // Compute IDF across chunks
  const docFreq = new Map<string, number>();
  for (const term of queryTerms) {
    let df = 0;
    for (const ch of chunks) {
      if (ch.tokens.has(term)) df++;
    }
    docFreq.set(term, df);
  }

  // Score each chunk and select top-16 (64K token RAG window)
  const scoredChunks = chunks
    .map((ch) => {
      let score = 0;
      for (const term of queryTerms) {
        if (ch.tokens.has(term)) {
          const df = docFreq.get(term) || 1;
          score += Math.log(1 + (chunks.length - df + 0.5) / (df + 0.5));
        }
      }
      return { ch, score };
    })
    .sort((a, b) => b.score - a.score);

  const ragWindow = scoredChunks.slice(0, Math.min(RAG_TOP_K, chunks.length)).map((s) => s.ch);

  const isOffsetInRag = (loc: MatchLocation | null): boolean => {
    if (!loc) return false;
    return ragWindow.some(
      (ch) => ch.file === loc.file && loc.offset >= ch.startOffset && loc.offset < ch.endOffset
    );
  };

  // 2. Deterministically verify every endpoint, symbol, and hidden surface
  const endpoints: EndpointFinding[] = (raw.endpoints || []).map((ep) => {
    const loc = findExactInBundle(pkg.artifacts, ep.sourceFile, [
      ep.evidenceQuote,
      ep.path,
      ep.baseUrl ? `${ep.baseUrl}${ep.path}` : "",
    ]);
    return {
      ...ep,
      verified: Boolean(loc),
      matchedFile: loc?.file,
      matchedOffset: loc?.offset,
      foundInRag64k: isOffsetInRag(loc),
    };
  });

  const symbols: SymbolFinding[] = (raw.symbols || []).map((sym) => {
    const loc = findExactInBundle(pkg.artifacts, sym.sourceFile, [
      sym.minifiedSnippet,
      sym.minifiedSymbol,
    ]);
    return {
      ...sym,
      verified: Boolean(loc),
      matchedFile: loc?.file,
      matchedOffset: loc?.offset,
      foundInRag64k: isOffsetInRag(loc),
    };
  });

  const hiddenSurfaces: HiddenSurfaceFinding[] = (raw.hiddenSurfaces || []).map((hs) => {
    const loc = findExactInBundle(pkg.artifacts, hs.sourceFile, [
      hs.evidenceQuote,
      hs.name,
    ]);
    return {
      ...hs,
      verified: Boolean(loc),
      matchedFile: loc?.file,
      matchedOffset: loc?.offset,
      foundInRag64k: isOffsetInRag(loc),
    };
  });

  const totalClaims = endpoints.length + symbols.length + hiddenSurfaces.length;
  const verifiedClaims =
    endpoints.filter((e) => e.verified).length +
    symbols.filter((s) => s.verified).length +
    hiddenSurfaces.filter((h) => h.verified).length;
  const verificationRate =
    totalClaims > 0 ? Number(((verifiedClaims / totalClaims) * 100).toFixed(1)) : 100;

  const vEp = endpoints.filter((e) => e.verified);
  const ragEp = vEp.filter((e) => e.foundInRag64k).length;
  const vSym = symbols.filter((s) => s.verified);
  const ragSym = vSym.filter((s) => s.foundInRag64k).length;
  const vHid = hiddenSurfaces.filter((h) => h.verified);
  const ragHid = vHid.filter((h) => h.foundInRag64k).length;

  const missedTotal = vEp.length - ragEp + (vSym.length - ragSym) + (vHid.length - ragHid);
  const explanation =
    chunks.length <= RAG_TOP_K
      ? `This small sample fit inside ${chunks.length} chunks (${(chunks.length * 4).toLocaleString()}K tokens). Try a 250K–3M token production bundle to see 64K RAG lose cross-chunk call-sites and minified symbol links.`
      : `Across ${chunks.length} chunks (~${pkg.estimatedTokens.toLocaleString()} tokens), a 64K-token RAG window (top-${RAG_TOP_K} BM25 chunks) missed ${missedTotal} of ${verifiedClaims} deterministically verified findings because minified symbols (e.g. a, e, n.r) lack semantic keywords and cross-chunk call chains span distant files.`;

  return {
    endpoints,
    symbols,
    hiddenSurfaces,
    verification: {
      totalClaims,
      verifiedClaims,
      verificationRate,
    },
    ragAblation: {
      chunkSizeTokens: 4000,
      totalChunks: chunks.length,
      ragBudgetTokens: RAG_TOP_K * 4000,
      ragSelectedChunks: ragWindow.length,
      savantVerifiedEndpoints: vEp.length,
      ragRecoveredEndpoints: ragEp,
      ragMissedEndpoints: vEp.length - ragEp,
      savantVerifiedSymbols: vSym.length,
      ragRecoveredSymbols: ragSym,
      ragMissedSymbols: vSym.length - ragSym,
      savantVerifiedHidden: vHid.length,
      ragRecoveredHidden: ragHid,
      ragMissedHidden: vHid.length - ragHid,
      explanation,
    },
  };
}
