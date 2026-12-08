'use client';

import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MasteryEstimate } from '@study-agent/contracts';
import './knowledge-node-graph.css';

const labels = {
  unknown: '尚未测量',
  insufficient: '证据待补充',
  learning: '继续巩固',
  fragile: '还需验证',
  secure: '证据较稳定',
  missing: '定义待核对',
};

export type KnowledgeGraphNode = {
  id: string;
  name: string;
  status: MasteryEstimate['status'] | 'missing';
  prerequisiteIds: readonly string[];
};

type Edge = { from: string; to: string };
type Connector = Edge & { path: string };

function arrange(nodes: KnowledgeGraphNode[]) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const edges = nodes.flatMap(node => [...new Set(node.prerequisiteIds)]
    .filter(id => id !== node.id && byId.has(id))
    .map(id => ({ from: node.id, to: id })));
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const outgoing = new Map<string, Edge[]>();
  for (const edge of edges) {
    incoming.set(edge.to, incoming.get(edge.to)! + 1);
    const targets = outgoing.get(edge.from) ?? [];
    targets.push(edge);
    outgoing.set(edge.from, targets);
  }

  const rows: KnowledgeGraphNode[][] = [];
  const placed = new Set<string>();
  let row = nodes.filter(node => incoming.get(node.id) === 0);
  while (row.length) {
    rows.push(row);
    const next: KnowledgeGraphNode[] = [];
    for (const node of row) {
      placed.add(node.id);
      for (const edge of outgoing.get(node.id) ?? []) {
        const count = incoming.get(edge.to)! - 1;
        incoming.set(edge.to, count);
        if (count === 0) next.push(byId.get(edge.to)!);
      }
    }
    row = next;
  }

  const unresolved = nodes.filter(node => !placed.has(node.id));
  if (unresolved.length) rows.push(unresolved);
  return { rows, edges: edges.filter(edge => placed.has(edge.from) && placed.has(edge.to)) };
}

export function KnowledgeNodeGraph({ nodes, selected, label, onSelect }: {
  nodes: KnowledgeGraphNode[]; selected: string; label: string; onSelect: (id: string) => void;
}) {
  const { rows, edges } = useMemo(() => arrange(nodes), [nodes]);
  const widestRow = Math.max(1, ...rows.map(row => row.length));
  const area = useRef<HTMLDivElement>(null);
  const marker = useId();
  const [connectors, setConnectors] = useState<Connector[]>([]);

  useLayoutEffect(() => {
    const container = area.current;
    if (!container || !edges.length) {
      setConnectors([]);
      return;
    }
    const buttons = [...container.querySelectorAll<HTMLElement>('[data-graph-node]')];
    function redraw() {
      const bounds = container!.getBoundingClientRect();
      const positions = new Map(buttons.map(button => [button.dataset.graphNode, button.getBoundingClientRect()]));
      setConnectors(edges.flatMap(edge => {
        const first = positions.get(edge.from), next = positions.get(edge.to);
        if (!first || !next) return [];
        const x1 = first.left + first.width / 2 - bounds.left, y1 = first.bottom - bounds.top;
        const x2 = next.left + next.width / 2 - bounds.left, y2 = next.top - bounds.top - 4;
        const middle = (y1 + y2) / 2;
        return [{ ...edge, path: `M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}` }];
      }));
    }
    redraw();
    const observer = new ResizeObserver(redraw);
    observer.observe(container);
    for (const button of buttons) observer.observe(button);
    return () => observer.disconnect();
  }, [edges]);

  return <div className="knowledge-graph" role="group" aria-label={label}>
    <div className="knowledge-graph-area" ref={area} style={{ minWidth: 20 + widestRow * 64 }}>
      {connectors.length > 0 && <svg className="knowledge-graph-lines" aria-hidden="true">
        <defs><marker id={marker} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 1 1 L 7 4 L 1 7" fill="none" stroke="#7a93b7" strokeWidth="1.4" />
        </marker></defs>
        {connectors.map(edge => <path key={JSON.stringify([edge.from, edge.to])} d={edge.path} markerEnd={`url(#${marker})`}
          data-graph-edge="" data-active={edge.from === selected || edge.to === selected} />)}
      </svg>}
      {rows.map((row, index) => <div key={index} className="knowledge-graph-row">
        {row.map(node => <button key={node.id} type="button" data-graph-node={node.id} data-state={node.status}
          aria-pressed={node.id === selected} disabled={node.status === 'missing'} onClick={() => onSelect(node.id)}>
          <strong>{node.name}</strong>
          <span className="knowledge-graph-state"><i aria-hidden="true" />{labels[node.status]}</span>
        </button>)}
      </div>)}
    </div>
    {edges.length > 0 && <p className="knowledge-graph-caption">箭头指向前置知识</p>}
  </div>;
}
