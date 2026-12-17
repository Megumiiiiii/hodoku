import React, { useMemo, useState } from "react";
import type { ArchitectureEdge, ArchitectureNode } from "../core/types.js";

interface Props {
  nodes: ArchitectureNode[];
  edges: ArchitectureEdge[];
}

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

export const ArchitectureGraph: React.FC<Props> = ({ nodes, edges }) => {
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id ?? null);

  const layout = useMemo(() => {
    const lanes: ArchitectureNode[][] = [[], [], [], []];
    nodes.forEach((n) => {
      const laneIdx = KIND_LANE[n.kind] ?? 1;
      lanes[laneIdx].push(n);
    });

    const width = 960;
    const colWidth = width / 4;
    const positions = new Map<string, { x: number; y: number }>();
    let maxRows = 1;
    lanes.forEach((lane) => {
      if (lane.length > maxRows) maxRows = lane.length;
    });

    const rowHeight = 104;
    const height = Math.max(360, maxRows * rowHeight + 60);

    lanes.forEach((lane, colIdx) => {
      const x = colIdx * colWidth + colWidth / 2;
      const spacing = height / (lane.length + 1);
      lane.forEach((node, rowIdx) => {
        positions.set(node.id, { x, y: spacing * (rowIdx + 1) });
      });
    });

    return { width, height, positions };
  }, [nodes]);

  const selected = nodes.find((n) => n.id === selectedId) || nodes[0] || null;
  const connectedEdges = selected
    ? edges.filter((e) => e.from === selected.id || e.to === selected.id)
    : [];

  if (nodes.length === 0) {
    return <p style={{ color: "var(--text-muted)", fontSize: 13 }}>No architecture nodes returned.</p>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div
        style={{
          background: "#06070a",
          border: "1px solid var(--border)",
          borderRadius: 12,
          overflowX: "auto",
        }}
      >
        <svg
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          style={{ width: "100%", minWidth: 720, height: "auto", display: "block" }}
        >
          <defs>
            <marker
              id="arrow"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#47506d" />
            </marker>
            <marker
              id="arrow-active"
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#e84855" />
            </marker>
          </defs>

          {/* Edges */}
          {edges.map((e, idx) => {
            const p1 = layout.positions.get(e.from);
            const p2 = layout.positions.get(e.to);
            if (!p1 || !p2) return null;
            const isHighlighted = selected && (e.from === selected.id || e.to === selected.id);
            const midX = (p1.x + p2.x) / 2;
            const midY = (p1.y + p2.y) / 2 - 14;
            return (
              <g key={`${e.from}-${e.to}-${idx}`}>
                <path
                  d={`M ${p1.x} ${p1.y} Q ${midX} ${midY} ${p2.x} ${p2.y}`}
                  fill="none"
                  stroke={isHighlighted ? "#e84855" : "#2c334a"}
                  strokeWidth={isHighlighted ? 2.2 : 1.3}
                  markerEnd={isHighlighted ? "url(#arrow-active)" : "url(#arrow)"}
                />
                {isHighlighted && e.label && (
                  <text
                    x={midX}
                    y={midY}
                    textAnchor="middle"
                    fill="#cfd5e6"
                    fontSize="10"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {e.label.slice(0, 28)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {nodes.map((node) => {
            const pos = layout.positions.get(node.id);
            if (!pos) return null;
            const color = KIND_COLOR[node.kind] || "#60a5fa";
            const isSel = selected?.id === node.id;
            return (
              <g
                key={node.id}
                transform={`translate(${pos.x - 86}, ${pos.y - 28})`}
                onClick={() => setSelectedId(node.id)}
                style={{ cursor: "pointer" }}
              >
                <rect
                  width="172"
                  height="56"
                  rx="10"
                  fill={isSel ? "#191d2c" : "#101219"}
                  stroke={isSel ? color : "#262c40"}
                  strokeWidth={isSel ? 2 : 1.2}
                />
                <rect x="0" y="0" width="5" height="56" rx="3" fill={color} />
                <text
                  x="15"
                  y="22"
                  fill="#eef0f6"
                  fontSize="12"
                  fontWeight="600"
                  fontFamily="Inter, sans-serif"
                >
                  {node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label}
                </text>
                <text
                  x="15"
                  y="40"
                  fill={color}
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {node.kind.toUpperCase()}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {selected && (
        <div
          style={{
            background: "var(--bg)",
            border: "1px solid var(--border)",
            borderRadius: 10,
            padding: "14px 16px",
            display: "flex",
            justifyContent: "space-between",
            gap: 16,
            flexWrap: "wrap",
          }}
        >
          <div style={{ flex: 1, minWidth: 260 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <strong>{selected.label}</strong>
              <span className="badge badge-blue">{selected.kind}</span>
              {selected.sourceFile && (
                <span style={{ fontFamily: "var(--mono)", fontSize: 11.5, color: "var(--text-dim)" }}>
                  {selected.sourceFile}
                </span>
              )}
            </div>
            <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--text-muted)" }}>
              {selected.description}
            </p>
          </div>
          {connectedEdges.length > 0 && (
            <div style={{ fontSize: 12, fontFamily: "var(--mono)", color: "var(--text-muted)" }}>
              {connectedEdges.slice(0, 4).map((e, i) => (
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
