export type ArtifactKind =
  | "js"
  | "html"
  | "har"
  | "apk-js"
  | "apk-manifest"
  | "apk-dex-strings"
  | "electron-asar"
  | "pe-binary"
  | "ipa"
  | "extension"
  | "wasm"
  | "decompiled"
  | "json"
  | "other";

export interface BundleArtifact {
  id: string;
  name: string;
  source: string;
  kind: ArtifactKind;
  bytes: number;
  estimatedTokens: number;
  minifiedScore: number; // 0..1 indicator of how minified/obfuscated the artifact is
  content: string;
}

export interface BundlePackage {
  id: string;
  label: string;
  inputType: "url" | "upload" | "local" | "preset";
  createdAt: string;
  totalBytes: number;
  estimatedTokens: number;
  truncated: boolean;
  artifacts: BundleArtifact[];
}

export interface ArchitectureNode {
  id: string;
  label: string;
  kind: "entry" | "module" | "auth" | "state" | "api" | "storage" | "external";
  description: string;
  sourceFile?: string;
}

export interface ArchitectureEdge {
  from: string;
  to: string;
  label: string;
}

export interface EndpointFinding {
  method: string;
  path: string;
  baseUrl?: string;
  summary: string;
  auth: string;
  requestShape?: string;
  responseShape?: string;
  sourceFile: string;
  evidenceQuote: string;
  // Deterministic verification fields
  verified?: boolean;
  matchedFile?: string;
  matchedOffset?: number;
  foundInRag64k?: boolean;
}

export interface SymbolFinding {
  minifiedSymbol: string;
  semanticName: string;
  role: string;
  sourceFile: string;
  connectedFiles: string[];
  minifiedSnippet: string;
  reconstructedCode: string;
  whyLongContextNeeded: string;
  // Deterministic verification fields
  verified?: boolean;
  matchedFile?: string;
  matchedOffset?: number;
  foundInRag64k?: boolean;
}

export interface HiddenSurfaceFinding {
  category:
    | "feature-flag"
    | "internal-route"
    | "auth-guard"
    | "rpc-graphql"
    | "config-key"
    | "secret-pattern";
  name: string;
  severity: "info" | "medium" | "high";
  description: string;
  sourceFile: string;
  evidenceQuote: string;
  verified?: boolean;
  matchedFile?: string;
  matchedOffset?: number;
  foundInRag64k?: boolean;
}

export interface RagAblationReport {
  chunkSizeTokens: number;
  totalChunks: number;
  ragBudgetTokens: number;
  ragSelectedChunks: number;
  savantVerifiedEndpoints: number;
  ragRecoveredEndpoints: number;
  ragMissedEndpoints: number;
  savantVerifiedSymbols: number;
  ragRecoveredSymbols: number;
  ragMissedSymbols: number;
  savantVerifiedHidden: number;
  ragRecoveredHidden: number;
  ragMissedHidden: number;
  explanation: string;
}

export interface SavantUsage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  totalTokens: number;
  latencyMs: number;
  model: string;
}

export interface RebuiltFile {
  path: string;
  language: string;
  description: string;
  content: string;
}

export interface RebuildResult {
  analysisId: string;
  createdAt: string;
  projectTitle: string;
  architectureNotes: string;
  files: RebuiltFile[];
  liveAppHtml: string;
  usage: SavantUsage;
}

export interface HodokuAnalysis {
  id: string;
  bundle: Omit<BundlePackage, "artifacts"> & {
    artifacts: Array<Omit<BundleArtifact, "content"> & { preview: string }>;
  };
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
  verification: {
    totalClaims: number;
    verifiedClaims: number;
    verificationRate: number;
  };
  ragAblation: RagAblationReport;
  usage: SavantUsage;
  rebuild?: RebuildResult;
}
