import React, { useMemo, useRef, useState } from "react";
import type { ArchitectureEdge, ArchitectureNode } from "../core/types.js";

interface Props {
  nodes: ArchitectureNode[];
  edges: ArchitectureEdge[];
}

const NODE_W = 188;
const NODE_H = 66;
const HALF_W = NODE_W / 2;
const HALF_H = NODE_H / 2;

const CANVAS_W = 1080;
const TOP_PAD = 56;
const BOTTOM_PAD = 32;
const ROW_H = 124;

const MIN_ZOOM = 0.55;
const MAX_ZOOM = 2.2;

const KIND_COLOR: Record<ArchitectureNode["kind"], string> = {
  entry: "#e84855",
  module: "#60a5fa",
  auth: "#f59e0b",
  state: "#a78bfa",
  api: "#2dd4bf",
  storage: "#34d399",
  external: "#f472b6",
};

const KIND_LANE: Record<ArchitectureNode["kind"], number> = {
  entry: 0,
  module: 1,
  state: 1,
  auth: 2,
  api: 2,
  storage: 3,
  external: 3,
};

const LANE_HEADERS = ["ENTRY", "MODULES / STATE", "AUTH & API", "STORAGE / EXT"];

interface NodePos {
  x: number;
  y: number;
  lane: number;
  row: number;
}

interface RoutedEdge {
  edge: ArchitectureEdge;
  idx: number;
  d: string;
  labelX: number;
  labelY: number;
  isHighlighted: boolean;
}

function cubicPoint(
  p0: number,
  p1: number,
  p2: number,
  p3: number,
  t: number
): number {
  const mt = 1 - t;
  return (
    mt * mt * mt * p0 +
    3 * mt * mt * t * p1 +
    3 * mt * t * t * p2 +
    t * t * t * p3
  );
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(96, 165, 250, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const ArchitectureGraph: React.FC<Props> = ({ nodes, edges }) => {
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id ?? null);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    origPanX: 0,
    origPanY: 0,
  });

  const layout = useMemo(() => {
    const lanes: ArchitectureNode[][] = [[], [], [], []];
    nodes.forEach((n) => {
      const laneIdx = KIND_LANE[n.kind] ?? 1;
      lanes[laneIdx].push(n);
    });

    const colWidth = CANVAS_W / 4;
    const positions = new Map<string, NodePos>();
    let maxRows = 1;
    lanes.forEach((lane) => {
      if (lane.length > maxRows) maxRows = lane.length;
    });

    const innerHeight = Math.max(320, maxRows * ROW_H);
    const height = TOP_PAD + innerHeight + BOTTOM_PAD;

    lanes.forEach((lane, colIdx) => {
      const x = colIdx * colWidth + colWidth / 2;
      const spacing = innerHeight / (lane.length + 1);
      lane.forEach((node, rowIdx) => {
        positions.set(node.id, {
          x,
          y: TOP_PAD + spacing * (rowIdx + 1),
          lane: colIdx,
          row: rowIdx,
        });
      });
    });

    const laneCenters = [0, 1, 2, 3].map((colIdx) => colIdx * colWidth + colWidth / 2);

    return { width: CANVAS_W, height, positions, laneCenters };
  }, [nodes]);

  const selected = nodes.find((n) => n.id === selectedId) || nodes[0] || null;

  const connectedNodeIds = useMemo(() => {
    const set = new Set<string>();
    if (!selected) return set;
    set.add(selected.id);
    edges.forEach((e) => {
      if (e.from === selected.id) set.add(e.to);
      if (e.to === selected.id) set.add(e.from);
    });
    return set;
  }, [edges, selected]);

  const connectedEdges = selected
    ? edges.filter((e) => e.from === selected.id || e.to === selected.id)
    : [];

  const routedEdges = useMemo<RoutedEdge[]>(() => {
    const result: RoutedEdge[] = [];

    edges.forEach((e, idx) => {
      const p1 = layout.positions.get(e.from);
      const p2 = layout.positions.get(e.to);
      if (!p1 || !p2) return;

      const isHighlighted = Boolean(
        selected && (e.from === selected.id || e.to === selected.id)
      );

      let d = "";
      let labelX = 0;
      let labelY = 0;

      if (p1.lane === p2.lane && e.from === e.to) {
        // Self-loop on the right edge
        const sx = p1.x + HALF_W;
        const sy = p1.y - 12;
        const ex = p1.x + HALF_W;
        const ey = p1.y + 12;
        const cx1 = sx + 48;
        const cy1 = sy - 26;
        const cx2 = ex + 48;
        const cy2 = ey + 26;
        d = `M ${sx} ${sy} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${ex} ${ey}`;
        labelX = cubicPoint(sx, cx1, cx2, ex, 0.5);
        labelY = cubicPoint(sy, cy1, cy2, ey, 0.5);
      } else if (p1.lane === p2.lane) {
        const goingDown = p2.y > p1.y;
        const rowDiff = Math.abs(p2.row - p1.row);

        if (rowDiff === 1) {
          // Adjacent rows: straight-ish vertical connector from border to border
          const sx = p1.x;
          const sy = goingDown ? p1.y + HALF_H : p1.y - HALF_H;
          const ex = p2.x;
          const ey = goingDown ? p2.y - HALF_H - 3 : p2.y + HALF_H + 3;
          const midY = (sy + ey) / 2;
          d = `M ${sx} ${sy} C ${sx} ${midY}, ${ex} ${midY}, ${ex} ${ey}`;
          labelX = sx + 8;
          labelY = midY;
        } else {
          // Skip-row same-column edge: curve smoothly around the right side
          const sx = p1.x + HALF_W;
          const sy = p1.y;
          const ex = p2.x + HALF_W + 3;
          const ey = p2.y;
          const curveOut = 48 + Math.min(rowDiff, 4) * 14;
          const cx1 = sx + curveOut;
          const cy1 = sy;
          const cx2 = ex + curveOut;
          const cy2 = ey;
          d = `M ${sx} ${sy} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${ex} ${ey}`;
          labelX = cubicPoint(sx, cx1, cx2, ex, 0.5);
          labelY = cubicPoint(sy, cy1, cy2, ey, 0.5);
        }
      } else {
        // Cross-column smooth horizontal cubic Bezier from border to border
        const goingRight = p2.x > p1.x;
        const sx = goingRight ? p1.x + HALF_W : p1.x - HALF_W;
        const sy = p1.y;
        const ex = goingRight ? p2.x - HALF_W - 3 : p2.x + HALF_W + 3;
        const ey = p2.y;
        const dx = Math.abs(ex - sx);
        const tension = Math.max(54, Math.min(dx * 0.5, 160));
        const cx1 = goingRight ? sx + tension : sx - tension;
        const cy1 = sy;
        const cx2 = goingRight ? ex - tension : ex + tension;
        const cy2 = ey;
        d = `M ${sx} ${sy} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${ex} ${ey}`;
        labelX = cubicPoint(sx, cx1, cx2, ex, 0.5);
        labelY = cubicPoint(sy, cy1, cy2, ey, 0.5);
      }

      result.push({ edge: e, idx, d, labelX, labelY, isHighlighted });
    });

    return result;
  }, [edges, layout.positions, selected]);

  // Stagger highlighted edge labels vertically when midpoints are close
  const placedLabels = useMemo(() => {
    const highlighted = routedEdges.filter((r) => r.isHighlighted && r.edge.label);
    const placed: Array<{
      x: number;
      y: number;
      text: string;
      width: number;
      key: string;
    }> = [];

    highlighted.forEach((r) => {
      const raw = r.edge.label.trim();
      const text = raw.length > 30 ? `${raw.slice(0, 29)}…` : raw;
      const width = Math.max(66, Math.round(text.length * 6.3 + 18));
      let x = r.labelX;
      let y = r.labelY;

      // Clamp label inside canvas bounds
      x = Math.max(width / 2 + 12, Math.min(layout.width - width / 2 - 12, x));

      // Simple vertical stagger if overlapping another label pill
      for (let attempt = 0; attempt < 6; attempt++) {
        const collides = placed.some(
          (p) => Math.abs(p.x - x) < (p.width + width) * 0.45 && Math.abs(p.y - y) < 24
        );
        if (!collides) break;
        y += attempt % 2 === 0 ? -24 : 24;
      }

      y = Math.max(22, Math.min(layout.height - 20, y));
      placed.push({
        x,
        y,
        text,
        width,
        key: `${r.edge.from}-${r.edge.to}-${r.idx}`,
      });
    });

    return placed;
  }, [routedEdges, layout.width, layout.height]);

  const clampZoom = (next: number) =>
    Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(next.toFixed(2))));

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.14 : -0.14;
    setZoom((z) => clampZoom(z + delta));
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    // Only pan when clicking canvas background (not node buttons)
    const target = e.target as Element | null;
    if (target?.closest("[data-graph-node='true']")) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origPanX: pan.x,
      origPanY: pan.y,
    };
    setIsDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setPan({
      x: dragRef.current.origPanX + dx,
      y: dragRef.current.origPanY + dy,
    });
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    setIsDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if capture already released
    }
  };

  const handleReset = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  if (nodes.length === 0) {
    return (
      <p style={{ color: "var(--text-muted)", fontSize: 13 }}>
        No architecture nodes returned.
      </p>
    );
  }

  const normalEdges = routedEdges.filter((r) => !r.isHighlighted);
  const activeEdges = routedEdges.filter((r) => r.isHighlighted);

  const toolbarBtnStyle: React.CSSProperties = {
    background: "rgba(255, 255, 255, 0.06)",
    border: "1px solid rgba(255, 255, 255, 0.12)",
    color: "#eef0f6",
    borderRadius: 7,
    height: 26,
    minWidth: 26,
    padding: "0 8px",
    fontSize: 12,
    fontFamily: "var(--mono)",
    cursor: "pointer",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div
        onWheel={handleWheel}
        style={{
          position: "relative",
          background:
            "radial-gradient(ellipse at top, rgba(96, 165, 250, 0.06), transparent 60%), #05070c",
          border: "1px solid rgba(255, 255, 255, 0.1)",
          borderRadius: 16,
          overflow: "hidden",
          boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.06)",
        }}
      >
        {/* Floating Liquid Glass Zoom / Pan Toolbar */}
        <div
          style={{
            position: "absolute",
            top: 12,
            right: 12,
            zIndex: 4,
            display: "flex",
            alignItems: "center",
            gap: 5,
            padding: "5px 6px",
            borderRadius: 11,
            background: "rgba(12, 16, 26, 0.72)",
            backdropFilter: "blur(14px)",
            WebkitBackdropFilter: "blur(14px)",
            border: "1px solid rgba(255, 255, 255, 0.12)",
            boxShadow: "0 8px 24px rgba(0, 0, 0, 0.35)",
          }}
        >
          <button
            type="button"
            onClick={() => setZoom((z) => clampZoom(z - 0.18))}
            title="Zoom out"
            style={toolbarBtnStyle}
          >
            −
          </button>
          <span
            style={{
              minWidth: 44,
              textAlign: "center",
              fontSize: 11.5,
              fontFamily: "var(--mono)",
              color: "#cfd5e6",
              userSelect: "none",
            }}
          >
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => setZoom((z) => clampZoom(z + 0.18))}
            title="Zoom in"
            style={toolbarBtnStyle}
          >
            +
          </button>
          <button
            type="button"
            onClick={handleReset}
            title="Reset zoom and pan"
            style={{ ...toolbarBtnStyle, marginLeft: 2, fontSize: 11 }}
          >
            Reset
          </button>
        </div>

        {/* Subtle interaction hint */}
        <div
          style={{
            position: "absolute",
            bottom: 10,
            right: 14,
            zIndex: 3,
            fontSize: 10.5,
            fontFamily: "var(--mono)",
            color: "rgba(207, 213, 230, 0.45)",
            pointerEvents: "none",
            userSelect: "none",
          }}
        >
          Drag to pan · Ctrl+Scroll to zoom
        </div>

        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{
            width: "100%",
            minWidth: 680,
            height: "auto",
            display: "block",
            cursor: isDragging ? "grabbing" : "grab",
            touchAction: "none",
            userSelect: "none",
          }}
        >
          <defs>
            {/* Dot-grid background */}
            <pattern
              id="hodoku-dot-grid"
              width="24"
              height="24"
              patternUnits="userSpaceOnUse"
            >
              <circle cx="1.5" cy="1.5" r="1" fill="rgba(148, 163, 184, 0.14)" />
            </pattern>

            {/* Glass card gradients */}
            <linearGradient id="hodoku-card-idle" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(26, 32, 48, 0.92)" />
              <stop offset="100%" stopColor="rgba(13, 16, 25, 0.95)" />
            </linearGradient>
            <linearGradient id="hodoku-card-selected" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="rgba(36, 44, 68, 0.96)" />
              <stop offset="100%" stopColor="rgba(18, 22, 36, 0.98)" />
            </linearGradient>

            {/* Soft glow filter for selected node and active edges */}
            <filter id="hodoku-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {/* Arrowheads */}
            <marker
              id="hodoku-arrow"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.2 L 9.5 5 L 0 8.8 z" fill="#4f5b7d" />
            </marker>
            <marker
              id="hodoku-arrow-active"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 9.5 5 L 0 9 z" fill="#e84855" />
            </marker>
          </defs>

          {/* Background dot grid */}
          <rect width={layout.width} height={layout.height} fill="url(#hodoku-dot-grid)" />

          {/* Pan & Zoom viewport group */}
          <g
            transform={`translate(${layout.width / 2 + pan.x}, ${
              layout.height / 2 + pan.y
            }) scale(${zoom}) translate(${-layout.width / 2}, ${-layout.height / 2})`}
          >
            {/* Subtle Column Lane Headers */}
            {layout.laneCenters.map((cx, idx) => (
              <g key={LANE_HEADERS[idx]}>
                <text
                  x={cx}
                  y={28}
                  textAnchor="middle"
                  fill="rgba(182, 194, 224, 0.48)"
                  fontSize="10"
                  fontWeight="600"
                  letterSpacing="0.14em"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {LANE_HEADERS[idx]}
                </text>
                <line
                  x1={cx - 64}
                  y1={36}
                  x2={cx + 64}
                  y2={36}
                  stroke="rgba(148, 163, 184, 0.14)"
                  strokeWidth="1"
                />
              </g>
            ))}

            {/* Layer 1: Inactive edges */}
            <g>
              {normalEdges.map((r) => (
                <path
                  key={`${r.edge.from}-${r.edge.to}-${r.idx}`}
                  d={r.d}
                  fill="none"
                  stroke="#313a56"
                  strokeWidth={1.4}
                  strokeOpacity={selected ? 0.38 : 0.72}
                  markerEnd="url(#hodoku-arrow)"
                />
              ))}
            </g>

            {/* Layer 2: Active highlighted edges */}
            <g>
              {activeEdges.map((r) => (
                <path
                  key={`${r.edge.from}-${r.edge.to}-${r.idx}`}
                  d={r.d}
                  fill="none"
                  stroke="#e84855"
                  strokeWidth={2.3}
                  markerEnd="url(#hodoku-arrow-active)"
                  filter="url(#hodoku-glow)"
                />
              ))}
            </g>

            {/* Layer 3: Nodes */}
            <g>
              {nodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const color = KIND_COLOR[node.kind] || "#60a5fa";
                const isSel = selected?.id === node.id;
                const isConnected = connectedNodeIds.has(node.id);
                const dimmed = Boolean(selected && !isConnected);
                const labelText =
                  node.label.length > 21 ? `${node.label.slice(0, 20)}…` : node.label;
                const badgeText = node.kind.toUpperCase();
                const badgeW = Math.max(44, badgeText.length * 6.4 + 14);

                return (
                  <g
                    key={node.id}
                    data-graph-node="true"
                    transform={`translate(${pos.x - HALF_W}, ${pos.y - HALF_H})`}
                    onClick={() => setSelectedId(node.id)}
                    style={{
                      cursor: "pointer",
                      opacity: dimmed ? 0.5 : 1,
                      transition: "opacity 160ms ease",
                    }}
                  >
                    {/* Subtle outer glow on selected node */}
                    {isSel && (
                      <rect
                        x="-2"
                        y="-2"
                        width={NODE_W + 4}
                        height={NODE_H + 4}
                        rx="16"
                        fill="none"
                        stroke={hexToRgba(color, 0.35)}
                        strokeWidth="3"
                        filter="url(#hodoku-glow)"
                      />
                    )}

                    {/* Glass Card Body */}
                    <rect
                      width={NODE_W}
                      height={NODE_H}
                      rx="14"
                      fill={isSel ? "url(#hodoku-card-selected)" : "url(#hodoku-card-idle)"}
                      stroke={isSel ? color : "rgba(255, 255, 255, 0.11)"}
                      strokeWidth={isSel ? 1.8 : 1.1}
                    />

                    {/* Top inner specular highlight */}
                    <line
                      x1="14"
                      y1="1.2"
                      x2={NODE_W - 14}
                      y2="1.2"
                      stroke="rgba(255, 255, 255, 0.16)"
                      strokeWidth="0.9"
                    />

                    {/* Left colored accent pill */}
                    <rect x="0" y="10" width="4.5" height={NODE_H - 20} rx="2.5" fill={color} />

                    {/* Node title */}
                    <text
                      x="16"
                      y="27"
                      fill="#f1f5f9"
                      fontSize="12.5"
                      fontWeight="600"
                      fontFamily="Inter, system-ui, sans-serif"
                    >
                      {labelText}
                    </text>

                    {/* Kind pill badge */}
                    <rect
                      x="16"
                      y="37"
                      width={badgeW}
                      height="18"
                      rx="9"
                      fill={hexToRgba(color, 0.15)}
                      stroke={hexToRgba(color, 0.42)}
                      strokeWidth="0.9"
                    />
                    <text
                      x={16 + badgeW / 2}
                      y="49.5"
                      textAnchor="middle"
                      fill={color}
                      fontSize="9.3"
                      fontWeight="600"
                      letterSpacing="0.06em"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      {badgeText}
                    </text>
                  </g>
                );
              })}
            </g>

            {/* Layer 4 (Top): Highlighted edge label pills */}
            <g style={{ pointerEvents: "none" }}>
              {placedLabels.map((lbl) => (
                <g key={lbl.key} transform={`translate(${lbl.x}, ${lbl.y})`}>
                  <rect
                    x={-lbl.width / 2}
                    y={-11}
                    width={lbl.width}
                    height={22}
                    rx={7}
                    fill="rgba(11, 14, 22, 0.94)"
                    stroke="rgba(232, 72, 85, 0.55)"
                    strokeWidth={1}
                  />
                  <text
                    x={0}
                    y={3.5}
                    textAnchor="middle"
                    fill="#f8fafc"
                    fontSize="9.8"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {lbl.text}
                  </text>
                </g>
              ))}
            </g>
          </g>
        </svg>
      </div>

      {/* Selected Node Inspector */}
      {selected && (
        <div
          style={{
            background: "rgba(12, 16, 26, 0.65)",
            backdropFilter: "blur(12px)",
            WebkitBackdropFilter: "blur(12px)",
            border: "1px solid rgba(255, 255, 255, 0.1)",
            borderRadius: 14,
            padding: "14px 16px",
            display: "flex",
            justifyContent: "space-between",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ color: "#f1f5f9" }}>{selected.label}</strong>
              <span
                className="badge badge-blue"
                style={{
                  color: KIND_COLOR[selected.kind] || "#60a5fa",
                  borderColor: hexToRgba(KIND_COLOR[selected.kind] || "#60a5fa", 0.35),
                  background: hexToRgba(KIND_COLOR[selected.kind] || "#60a5fa", 0.12),
                }}
              >
                {selected.kind}
              </span>
              {selected.sourceFile && (
                <span
                  style={{
                    fontFamily: "var(--mono)",
                    fontSize: 11.5,
                    color: "var(--text-dim)",
                  }}
                >
                  {selected.sourceFile}
                </span>
              )}
            </div>
            <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
              {selected.description}
            </p>
          </div>
          {connectedEdges.length > 0 && (
            <div
              style={{
                fontSize: 12,
                fontFamily: "var(--mono)",
                color: "var(--text-muted)",
                display: "flex",
                flexDirection: "column",
                gap: 4,
              }}
            >
              {connectedEdges.slice(0, 5).map((e, i) => (
                <div key={i}>
                  {e.from} → {e.to}: <span style={{ color: "var(--text)" }}>{e.label}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
