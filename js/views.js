// js/views.js — declarative diagram renderers (pure string building, no DOM).
//
// A lesson step lists `views: [{ kind, id, ...props }]`. Each kind registered
// here turns that plain data into HTML/SVG markup. The browser layer
// (app.js / playground.js) mounts the markup and diffs views between steps;
// tests/validate-data.mjs imports validateView() so bad data is caught before
// it ever reaches a browser. An unknown kind renders nothing and logs an error.

import { iconSvg, hasIcon } from './icons.js';

// ---------------------------------------------------------------------------
// helpers

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const isInt = (n) => isNum(n) && Number.isInteger(n);
const str = (s, max = 80) => typeof s === 'string' && s.trim().length > 0 && s.length <= max;

export const TONES = ['accent', 'good', 'warn', 'bad', 'info', 'gold', 'neutral'];
const tone = (t) => (TONES.includes(t) ? t : 'neutral');

// ---------------------------------------------------------------------------
// B+ tree layout + rendering (shared with the playground)

export const BT = { CW: 28, CH: 22, PAD: 6, NODE_H: 34, GAP: 26, VGAP: 46, MT: 10, MB: 24, MX: 14 };

/** Compute node boxes + edges for a tree state snapshot. Pure geometry. */
export function layoutBTree(tree, opts = {}) {
  const { PAD, NODE_H, GAP, VGAP, MT, MB, MX } = BT;
  // Optional wider cells for composite keys (labels such as "(42,28)").
  const CW = clamp(Number(opts.cw) || BT.CW, BT.CW, 72);
  const nodes = (tree && tree.nodes) || {};
  const rootId = tree && tree.rootId;
  const order = Math.max(1, Number(tree && tree.order) || 4);
  if (!rootId || !nodes[rootId]) {
    return { empty: true, order, width: 300, height: 96, positions: {}, edges: [], leaves: [], chain: [] };
  }
  // Levels and parents by walking down from the root.
  const level = new Map([[rootId, 0]]);
  const queue = [rootId];
  for (let q = 0; q < queue.length; q++) {
    const n = nodes[queue[q]];
    if (!n || n.leaf) continue;
    for (const c of n.children || []) {
      if (nodes[c] && !level.has(c)) {
        level.set(c, level.get(queue[q]) + 1);
        queue.push(c);
      }
    }
  }
  // Leaves, left to right.
  const leaves = [];
  (function walk(id) {
    const n = nodes[id];
    if (!n) return;
    if (n.leaf) leaves.push(id);
    else (n.children || []).forEach(walk);
  })(rootId);
  if (!leaves.length) return { empty: true, order, width: 300, height: 96, positions: {}, edges: [], leaves: [], chain: [] };

  const maxLevel = Math.max(...leaves.map((id) => level.get(id) ?? 0));
  const leafSlot = order * CW + PAD * 2;
  const unit = leafSlot + GAP;
  const width = MX * 2 + leaves.length * unit - GAP;
  const height = MT + (maxLevel + 1) * NODE_H + maxLevel * VGAP + MB;
  const widthOf = (n) => {
    const slots = n.leaf && opts.ghost ? order : Math.max(1, (n.keys || []).length);
    return slots * CW + PAD * 2;
  };
  const positions = {};
  const yOf = (lv) => MT + lv * (NODE_H + VGAP);

  leaves.forEach((id, i) => {
    const n = nodes[id];
    const w = widthOf(n);
    const lv = level.get(id) ?? maxLevel;
    const cx = MX + i * unit + leafSlot / 2;
    const y = yOf(lv);
    positions[id] = { x: cx - w / 2, y, w, h: NODE_H, cx, cy: y + NODE_H / 2, level: lv };
  });

  // Internal nodes bottom-up: centred over the span of their children.
  const internals = Object.keys(nodes)
    .filter((id) => nodes[id] && !nodes[id].leaf && !positions[id])
    .sort((a, b) => (level.get(b) ?? 0) - (level.get(a) ?? 0));
  for (const id of internals) {
    const n = nodes[id];
    const lv = level.get(id) ?? 0;
    const w = widthOf(n);
    const kids = (n.children || []).filter((c) => positions[c]);
    let cx = MX + leafSlot / 2;
    if (kids.length) cx = (positions[kids[0]].cx + positions[kids[kids.length - 1]].cx) / 2;
    cx = clamp(cx, MX + w / 2, width - MX - w / 2);
    const y = yOf(lv);
    positions[id] = { x: cx - w / 2, y, w, h: NODE_H, cx, cy: y + NODE_H / 2, level: lv };
  }

  const edges = [];
  for (const id of Object.keys(nodes)) {
    const n = nodes[id];
    if (!n || n.leaf || !positions[id]) continue;
    for (const c of n.children || []) {
      const p = positions[id];
      const cp = positions[c];
      if (!cp) continue;
      edges.push({
        from: id,
        to: c,
        x1: clamp(cp.cx, p.x + 12, p.x + p.w - 12),
        y1: p.y + NODE_H,
        x2: cp.cx,
        y2: cp.y,
      });
    }
  }
  const chain = [];
  for (let i = 0; i + 1 < leaves.length; i++) {
    const a = positions[leaves[i]];
    const b = positions[leaves[i + 1]];
    chain.push({ from: leaves[i], to: leaves[i + 1], x1: a.x + a.w, y1: a.cy, x2: b.x, y2: b.cy });
  }
  return { empty: false, order, width, height, positions, edges, leaves, chain, levels: maxLevel + 1 };
}

export function describeTree(tree, labels) {
  if (!tree || !tree.rootId || !tree.nodes || !tree.nodes[tree.rootId]) return 'Empty B+ tree';
  const nodes = tree.nodes;
  const show = (k) => (labels && typeof labels[k] === 'string' ? labels[k] : String(k));
  const leaves = Array.isArray(tree.leaves) && tree.leaves.length ? tree.leaves : Object.values(nodes).filter((n) => n.leaf).map((n) => n.id);
  const leafText = leaves.map((id) => '[' + (nodes[id].keys || []).map(show).join(', ') + ']').join(' ');
  const depth = tree.depth || 1;
  return `B+ tree with ${tree.size ?? 0} keys in ${depth} level${depth === 1 ? '' : 's'}. Leaves from left to right: ${leafText}.`;
}

const fmtKey = (k) => {
  const s = String(k);
  return s.length > 5 ? s.slice(0, 4) + '…' : s;
};

// Wider cells when a btree view supplies composite-key labels.
function treeCw(labels) {
  if (!labels || typeof labels !== 'object') return BT.CW;
  const maxLen = Math.max(1, ...Object.values(labels).map((s) => String(s).length));
  return clamp(Math.ceil(maxLen * 7.4 + 12), BT.CW, 72);
}

function renderBTree(v) {
  const { CH, PAD, NODE_H } = BT;
  const tree = v.tree;
  const labels = v.labels && typeof v.labels === 'object' ? v.labels : null;
  const CW = treeCw(labels);
  const keyLabel = (k) => (labels && typeof labels[k] === 'string' ? labels[k] : fmtKey(k));
  const lay = layoutBTree(tree, { ghost: !!v.ghost, cw: CW });
  if (lay.empty) {
    return `<div class="v-btree v-btree-empty" data-tree="empty"><svg viewBox="0 0 300 96" style="width:100%;max-width:300px;height:auto" role="img" aria-label="Empty B+ tree">
      <rect class="bt-ghost-card" x="46" y="20" width="208" height="56" rx="12"/>
      <text class="bt-empty-text" x="150" y="48" text-anchor="middle" dominant-baseline="central">Empty tree</text>
    </svg></div>`;
  }
  const nodes = tree.nodes;
  const set = (arr) => new Set(Array.isArray(arr) ? arr : []);
  const visited = set(v.visited);
  const fresh = set(v.fresh);
  const split = set(v.split);
  const dim = set(v.dim);
  const cellTone = new Map();
  const nodeTone = new Map();
  for (const m of v.marks || []) {
    if (!m) continue;
    if (m.key !== undefined && m.key !== null) cellTone.set(m.node + '\u0000' + m.key, tone(m.tone || 'accent'));
    else nodeTone.set(m.node, tone(m.tone || 'accent'));
  }

  // Bottom layer: leaf chain links.
  const chain = lay.chain.map((c) => {
    const active = visited.has(c.from) || visited.has(c.to);
    const d = `M ${c.x1} ${c.y1} C ${c.x1 + 9} ${c.y1 + 13}, ${c.x2 - 9} ${c.y2 + 13}, ${c.x2 - 6} ${c.y2}`;
    return `<g class="bt-chain${active ? ' is-active' : ''}"><path d="${d}" fill="none"/><path d="M ${c.x2 - 8} ${c.y2 - 3.4} L ${c.x2 - 0.5} ${c.y2} L ${c.x2 - 8} ${c.y2 + 3.4} Z" class="bt-chain-head"/></g>`;
  }).join('');

  // Edges.
  const edges = lay.edges.map((e) => {
    const active = visited.has(e.from) && visited.has(e.to);
    const d = `M ${e.x1} ${e.y1} C ${e.x1} ${e.y1 + 18}, ${e.x2} ${e.y2 - 18}, ${e.x2} ${e.y2}`;
    return `<path class="bt-edge${active ? ' is-active' : ''}" d="${d}" fill="none"/>`;
  }).join('');

  // Nodes.
  const order = tree.order || lay.order;
  const parts = [];
  for (const id of Object.keys(nodes)) {
    const n = nodes[id];
    const p = lay.positions[id];
    if (!p) continue;
    const cls = ['bt-node', n.leaf ? 'is-leaf' : 'is-internal'];
    if (visited.has(id)) cls.push('is-visited');
    if (fresh.has(id)) cls.push('is-fresh');
    if (split.has(id)) cls.push('is-split');
    if (dim.has(id)) cls.push('is-dim');
    if (nodeTone.has(id)) cls.push('tone-' + nodeTone.get(id));
    let cells = '';
    const keys = n.keys || [];
    keys.forEach((k, i) => {
      const x = p.x + PAD + i * CW;
      const y = p.y + PAD;
      const t = cellTone.get(id + '\u0000' + k);
      cells += `<g class="bt-cell${t ? ' tone-' + t : ''}" data-key="${esc(k)}"><rect x="${x}" y="${y}" width="${CW}" height="${CH}" rx="4"/><text x="${x + CW / 2}" y="${y + CH / 2 + 0.5}" text-anchor="middle" dominant-baseline="central">${esc(keyLabel(k))}</text></g>`;
    });
    if (v.ghost && n.leaf) {
      for (let i = keys.length; i < order; i++) {
        cells += `<rect class="bt-ghost" x="${p.x + PAD + i * CW}" y="${p.y + PAD}" width="${CW}" height="${CH}" rx="4"/>`;
      }
    }
    parts.push(`<g class="${cls.join(' ')}" data-node="${id}"><rect class="bt-halo" x="${p.x - 4}" y="${p.y - 4}" width="${p.w + 8}" height="${NODE_H + 8}" rx="11"/><rect class="bt-card" x="${p.x}" y="${p.y}" width="${p.w}" height="${NODE_H}" rx="8"/>${cells}</g>`);
  }

  // Ghost leaf cells widen the leaf cards to their capacity box.
  const W = lay.width;
  const H = lay.height;
  const wide = W > 470 ? ' is-wide' : '';
  return `<div class="v-btree${wide}" data-tree="tree" data-nodes="${Object.keys(nodes).length}" style="--bt-w:${W}px">
    <div class="v-btree-scroll">
      <svg class="bt-svg" viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto" role="img" aria-label="${esc(describeTree(tree, labels))}">
        <g class="bt-chains">${chain}</g>
        <g class="bt-edges">${edges}</g>
        <g class="bt-nodes">${parts.join('')}</g>
      </svg>
    </div>
    <div class="bt-wide-hint" aria-hidden="true">swipe to pan the whole tree →</div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Other view kinds

const PAGE_STATES = ['idle', 'active', 'done', 'hot', 'fresh', 'bad', 'dim', 'hit', 'miss'];
const CELL_STATES = ['idle', 'active', 'good', 'bad', 'warn', 'ok', 'window', 'dim', 'new', 'done', 'build', 'probe', 'skip', 'found'];
const ROW_STATES = ['idle', 'active', 'good', 'bad', 'warn', 'info', 'dim', 'done'];
const VERSION_STATES = ['live', 'old', 'dead', 'new', 'reclaimed'];

function renderPages(v) {
  const pages = v.pages || [];
  const n = Math.max(1, pages.length);
  const cols = clamp(isInt(v.cols) ? v.cols : Math.min(n, 6), 1, 8);
  const colsSm = cols <= 2 ? cols : cols <= 4 ? 2 : cols <= 6 ? 3 : 4;
  const inner = pages.map((p, i) => {
    const slots = clamp(isInt(p.slots) ? p.slots : 16, 4, 24);
    const fill = clamp(isInt(p.fill) ? p.fill : 0, 0, slots);
    const at = isInt(p.at) ? p.at : -1;
    let slotHtml = '';
    for (let k = 0; k < slots; k++) {
      slotHtml += `<i class="slot${k < fill ? ' is-filled' : ''}${k === at ? ' is-mark' : ''}"></i>`;
    }
    const ptr = v.pointer && v.pointer.at === i
      ? `<span class="page-pointer tone-${tone(v.pointer.tone || 'accent')}"><span class="ptr-arrow" aria-hidden="true">▲</span><span>${esc(v.pointer.label || '')}</span></span>`
      : '';
    return `<div class="page-cell${ptr ? ' has-ptr' : ''}"><div class="page s-${esc(p.state || 'idle')}" data-page="${i}"><span class="page-head"><span class="page-label">${esc(p.label || `Page ${i + 1}`)}</span>${p.tag ? `<span class="page-tag">${esc(p.tag)}</span>` : ''}</span><span class="page-slots">${slotHtml}</span></div>${ptr}</div>`;
  }).join('');
  return `<div class="v-pages" style="--cols:${cols};--cols-sm:${colsSm};--slot-cols:4">${inner}</div>`;
}

function renderCursor(v) {
  const cols = clamp(isInt(v.columns) ? v.columns : 6, 1, 12);
  const ticks = Array.isArray(v.ticks) && v.ticks.length === cols ? v.ticks : Array.from({ length: cols }, (_, i) => String(i + 1));
  const byAt = new Map();
  for (const p of v.pointers || []) {
    if (!byAt.has(p.at)) byAt.set(p.at, []);
    byAt.get(p.at).push(p);
  }
  const inner = ticks.map((t, i) => {
    const ptrs = byAt.get(i) || [];
    const pills = ptrs.map((p) => `<span class="cursor-pill tone-${tone(p.tone || 'accent')}">${esc(p.label || '')}</span>`).join('');
    const arrows = ptrs.map((p) => `<span class="cursor-arrow tone-${tone(p.tone || 'accent')}" aria-hidden="true">▼</span>`).join('');
    return `<div class="cursor-col${ptrs.length ? ' has-ptr' : ''}"><span class="cursor-pills">${pills}</span><span class="cursor-arrows">${arrows}</span><span class="cursor-tick">${esc(t)}</span></div>`;
  }).join('');
  return `<div class="v-cursor" style="--cols:${cols}">${inner}</div>`;
}

function renderArray(v) {
  const list = Array.isArray(v.cells) ? v.cells : [];
  const showIndex = v.showIndex !== false;
  const ptr = v.pointer && isInt(v.pointer.at) ? v.pointer : null;
  const inner = list.map((raw, i) => {
    const c = raw && typeof raw === 'object' ? raw : { v: raw };
    const pointer = ptr && ptr.at === i
      ? `<span class="arr-pointer tone-${tone(ptr.tone || 'accent')}"><span aria-hidden="true">▼</span> ${esc(ptr.label || '')}</span>`
      : '';
    return `<div class="arr-cell-wrap"><div class="arr-cell s-${esc(c.state || 'idle')}">${esc(c.v)}</div>${showIndex ? `<span class="arr-index">${esc(c.index ?? i)}</span>` : ''}${pointer}</div>`;
  }).join('');
  return `<div class="v-array">${inner}</div>`;
}

function renderTable(v) {
  const cols = v.columns || [];
  const rows = v.rows || [];
  const head = cols.map((c) => `<div class="tb-cell tb-head${c.tone ? ' tone-' + tone(c.tone) : ''}">${esc(c.name)}</div>`).join('');
  const body = rows.map((row, r) => {
    const st = Array.isArray(v.rowStates) && v.rowStates[r] ? v.rowStates[r] : '';
    const cells = cols.map((c, ci) => {
      const isDim = Array.isArray(v.dimCols) && v.dimCols.includes(c.name);
      return `<div class="tb-cell${isDim ? ' is-dim' : ''}">${esc(row[ci])}</div>`;
    }).join('');
    return `<div class="tb-row${st ? ' s-' + esc(st) : ''}" data-row="${r}">${cells}</div>`;
  }).join('');
  const ptr = v.rowPointer && isInt(v.rowPointer.at)
    ? `<div class="tb-pointer tone-${tone(v.rowPointer.tone || 'accent')}"><span aria-hidden="true">▲</span> row ${esc(v.rowPointer.at + 1)}: ${esc(v.rowPointer.label || '')}</div>`
    : '';
  return `<div class="v-table${v.dense ? ' is-dense' : ''}" style="--tcols:${Math.max(1, cols.length)}"><div class="tb-row tb-headrow">${head}</div>${body}${ptr}</div>`;
}

function renderChips(v) {
  const inner = (v.chips || []).map((c) => `<span class="cost-chip tone-${tone(c.tone || 'neutral')}"><span class="chip-k">${esc(c.label)}</span><span class="chip-v">${esc(c.value)}</span></span>`).join('');
  return `<div class="v-chips">${inner}</div>`;
}

function renderPlan(v) {
  const rows = (v.nodes || []).map((n, i) => {
    const depth = clamp(isInt(n.depth) ? n.depth : 0, 0, 4);
    const main = [`<span class="plan-op">${esc(n.op)}</span>`];
    if (n.on) main.push(`<span class="plan-on">on ${esc(n.on)}</span>`);
    if (n.using) main.push(`<span class="plan-on">using ${esc(n.using)}</span>`);
    const metrics = [];
    if (n.est !== undefined && n.est !== null && n.est !== '') metrics.push(`<span class="plan-est">rows≈${esc(n.est)}</span>`);
    if (n.act !== undefined && n.act !== null && n.act !== '') metrics.push(`<span class="plan-act">actual ${esc(n.act)}</span>`);
    if (n.cost !== undefined && n.cost !== null && n.cost !== '') metrics.push(`<span class="plan-cost">cost ${esc(n.cost)}</span>`);
    if (n.buffers !== undefined && n.buffers !== null && n.buffers !== '') metrics.push(`<span class="plan-cost">buffers ${esc(n.buffers)}</span>`);
    return `<div class="plan-row${n.highlight ? ' is-hi' : ''} tone-${tone(n.tone || 'accent')}" style="--depth:${depth};--i:${i}"><span class="plan-indent" aria-hidden="true">${depth > 0 ? '↳' : ''}</span><span class="plan-main">${main.join(' ')}</span><span class="plan-metrics">${metrics.join('')}</span></div>`;
  }).join('');
  return `<div class="v-plan">${rows}</div>`;
}

function renderAnnotation(v) {
  const inner = (v.notes || []).map((n) => `<span class="note-pill tone-${tone(n.tone || 'info')}"><span class="note-dot" aria-hidden="true"></span><span>${esc(n.text)}</span></span>`).join('');
  return `<div class="v-annotation">${inner}</div>`;
}

function renderJoin(v) {
  const side = (s, fallbackTitle) => {
    const cells = (s.cells || []).map((raw, i) => {
      const c = raw && typeof raw === 'object' ? raw : { v: raw };
      return `<div class="join-cell s-${esc(c.state || 'idle')}${s.active === i ? ' is-active' : ''}">${esc(c.v)}</div>`;
    }).join('');
    return `<div class="join-side"><span class="join-title">${esc(s.title || fallbackTitle)}</span><div class="join-cells">${cells}</div>${s.note ? `<span class="join-note">${esc(s.note)}</span>` : ''}</div>`;
  };
  let panel = '';
  if (v.panel && v.panel.kind === 'buckets') {
    const buckets = (v.panel.buckets || []).map((b) => `<div class="join-bucket s-${esc(b.state || 'idle')}"><span class="bucket-k">${esc(b.k)}</span><span class="bucket-v">${(b.items || []).map((x) => `<i>${esc(x)}</i>`).join('') || '<em>—</em>'}</span></div>`).join('');
    panel = `<div class="join-panel"><span class="join-panel-title">${esc(v.panel.title || 'Hash table')}</span><div class="join-buckets">${buckets}</div></div>`;
  } else if (v.panel && v.panel.kind === 'merge') {
    const items = (v.panel.items || []).map((x, i) => `<span class="join-out-item${v.panel.active === i ? ' is-active' : ''}">${esc(x)}</span>`).join('');
    panel = `<div class="join-panel"><span class="join-panel-title">${esc(v.panel.title || 'Output so far')}</span><div class="join-out">${items || '<span class="join-empty">no matches yet</span>'}</div></div>`;
  }
  const glyph = v.mode === 'hash' ? '⇄' : v.mode === 'merge' ? '⇉' : '⟲';
  return `<div class="v-join mode-${esc(v.mode || 'nested')}"><div class="join-top">${side(v.left || {}, 'Left')}<div class="join-link" aria-hidden="true">${glyph}</div>${side(v.right || {}, 'Right')}</div>${panel}${v.note ? `<p class="join-footnote">${esc(v.note)}</p>` : ''}</div>`;
}

function renderTimeline(v) {
  const span = clamp(isInt(v.units) ? v.units : 10, 1, 16);
  const pct = (at) => clamp((at / (span || 1)) * 100, 0, 100);
  const ticks = Array.from({ length: span + 1 }, (_, i) => `<span class="tl-tick${i === 0 || i === span ? ' is-edge' : ''}" style="left:${pct(i)}%"></span>`).join('');
  const lanes = (v.txns || []).map((t) => {
    const l = pct(t.start);
    const w = Math.max(2.5, pct(t.end) - l);
    return `<div class="tl-lane"><span class="tl-name">${esc(t.label)}</span><div class="tl-track"><span class="tl-bar tone-${tone(t.tone || 'accent')}${t.state ? ' is-' + esc(t.state) : ''}" style="left:${l}%;width:${w}%">${t.note ? `<span class="tl-bar-note">${esc(t.note)}</span>` : ''}</span></div></div>`;
  }).join('');
  const marks = [];
  for (const m of v.markers || []) marks.push({ kind: 'marker', tone: m.tone || 'info', label: m.label, at: m.at });
  if (v.vacuum) marks.push({ kind: 'vacuum', tone: v.vacuum.tone || 'accent', label: v.vacuum.label || 'VACUUM', at: v.vacuum.at });
  if (v.pointer) marks.push({ kind: 'pointer', tone: v.pointer.tone || 'accent', label: v.pointer.label, at: v.pointer.at });
  const overlays = marks.map((m) => `<div class="tl-over tl-${m.kind} tone-${tone(m.tone)}" style="left:${pct(m.at)}%"><span class="tl-tag">${esc(m.label || '')}</span><i></i></div>`).join('');
  const versions = (v.versions || []).map((ver) => `<div class="tl-ver s-${esc(ver.state || 'live')}"><span class="tv-label">${esc(ver.label || 'row')}</span><span class="tv-chips"><span class="tv-chip">xmin ${esc(ver.xmin ?? '—')}</span><span class="tv-chip">xmax ${esc(ver.xmax ?? '—')}</span></span></div>`).join('');
  return `<div class="v-timeline"><div class="tl-axis-wrap"><div class="tl-axis"><span class="tl-axis-name"></span><div class="tl-axis-track">${ticks}</div></div></div><div class="tl-rows"><div class="tl-lanes">${lanes || '<span class="tl-empty">No transactions</span>'}</div><div class="tl-overlays">${overlays}</div></div>${versions ? `<div class="tl-versions">${versions}</div>` : ''}</div>`;
}


// ---------------------------------------------------------------------------
// Module 05 view kinds: document, ring, lsmtree, columnstore, kv, decision

const DOC_TONES = ['accent', 'good', 'warn', 'bad', 'dim'];
const plainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function docLookup(doc, path) {
  // Resolve a dotted path inside a document. Returns { found, value }.
  const parts = String(path).split('.');
  let cur = doc;
  for (const part of parts) {
    if (Array.isArray(cur)) {
      const i = /^\d+$/.test(part) ? Number(part) : -1;
      if (i < 0 || i >= cur.length) return { found: false, value: undefined };
      cur = cur[i];
    } else if (plainObj(cur)) {
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return { found: false, value: undefined };
      cur = cur[part];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cur };
}

function docScalar(value) {
  if (value === null) return { text: 'null', cls: 'is-null' };
  if (typeof value === 'string') return { text: JSON.stringify(value), cls: 'is-string' };
  if (typeof value === 'number') return { text: String(value), cls: 'is-number' };
  if (typeof value === 'boolean') return { text: String(value), cls: 'is-bool' };
  return { text: String(value), cls: '' };
}

function renderDocument(v) {
  const marks = new Map();
  for (const m of v.marks || []) marks.set(m.path, m);
  let count = 0;
  const MAX_NODES = 40;

  const node = (key, value, path) => {
    if (count++ > MAX_NODES) return '';
    const mark = marks.get(path);
    const tone = mark ? ` s-${DOC_TONES.includes(mark.tone) ? mark.tone : 'accent'}` : '';
    const note = mark && mark.note ? `<span class="doc-note">${esc(mark.note)}</span>` : '';
    if (Array.isArray(value)) {
      const kids = value.map((item, i) => node(String(i), item, path ? `${path}.${i}` : String(i))).join('');
      return `<li class="doc-node"><div class="doc-row${tone}"><span class="doc-key">${esc(key)}</span><span class="doc-brace">[ ${value.length} item${value.length === 1 ? '' : 's'} ]</span>${note}</div><ul>${kids}</ul></li>`;
    }
    if (plainObj(value)) {
      const keys = Object.keys(value);
      const kids = keys.map((k) => node(k, value[k], path ? `${path}.${k}` : k)).join('');
      return `<li class="doc-node"><div class="doc-row${tone}"><span class="doc-key">${esc(key)}</span><span class="doc-brace">{ ${keys.length} field${keys.length === 1 ? '' : 's'} }</span>${note}</div><ul>${kids}</ul></li>`;
    }
    const s = docScalar(value);
    return `<li class="doc-node"><div class="doc-row${tone}"><span class="doc-key">${esc(key)}</span><span class="doc-val ${s.cls}">${esc(s.text)}</span>${note}</div></li>`;
  };

  const doc = v.doc || {};
  const body = Object.keys(doc).map((k) => node(k, doc[k], k)).join('');
  return `<div class="v-document"><div class="doc-card"><div class="doc-title"><span>${esc(v.title || 'document')}</span><span>BSON · nested</span></div><ul class="doc-tree">${body}</ul></div></div>`;
}

function renderRing(v) {
  const nodes = v.nodes || [];
  const n = Math.max(1, nodes.length);
  const cx = 190, cy = 116, R = 88, NODE_R = 14, HUB_R = 57;
  const rad = (deg) => (deg * Math.PI) / 180;
  const pt = (angle, radius) => [cx + radius * Math.cos(rad(angle)), cy + radius * Math.sin(rad(angle))];
  const step = 360 / n;
  const arcs = [];
  const dots = [];
  nodes.forEach((nd, i) => {
    const a = -90 + i * step;
    const half = step / 2 - (n > 5 ? 5 : 7);
    const [x0, y0] = pt(a - half, R);
    const [x1, y1] = pt(a + half, R);
    const isActive = nd.id === v.active;
    const isCopy = Array.isArray(v.copies) && v.copies.includes(nd.id);
    const cls = isActive ? ' is-active' : isCopy ? ' is-copy' : '';
    arcs.push(`<path class="ring-arc${cls}" d="M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${R} ${R} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}"/>`);
    const [dx, dy] = pt(a, R);
    dots.push(`<g class="ring-node${cls}" data-node="${esc(nd.id)}"><circle cx="${dx.toFixed(2)}" cy="${dy.toFixed(2)}" r="${NODE_R}" class="ring-node-box"/><text x="${dx.toFixed(2)}" y="${(dy + 0.5).toFixed(2)}" text-anchor="middle" dominant-baseline="central" class="ring-node-label">${esc(nd.id)}</text></g>`);
  });
  const center = v.center || {};
  const label = `Token ring with ${n} nodes.${v.active ? ` Active range on ${v.active}.` : ''}${center.main ? ' ' + String(center.main) + '.' : ''}`;
  const chips = nodes.map((nd) => {
    const isActive = nd.id === v.active;
    const isCopy = Array.isArray(v.copies) && v.copies.includes(nd.id);
    const tag = isActive ? '<em>primary</em>' : isCopy ? '<em>copy</em>' : '';
    return `<span class="ring-chip${isActive ? ' is-active' : isCopy ? ' is-copy' : ''}"><b>${esc(nd.id)}</b><span class="ring-chip-sub">${esc(nd.sub || '')}</span>${tag}</span>`;
  }).join('');
  return `<div class="v-ring"><svg class="ring-svg" viewBox="0 0 380 232" style="width:100%;max-width:380px;height:auto" role="img" aria-label="${esc(label)}">
      <g class="ring-arcs">${arcs.join('')}</g>
      <circle class="ring-hub" cx="${cx}" cy="${cy}" r="${HUB_R}"/>
      <g class="ring-nodes">${dots.join('')}</g>
      ${center.top ? `<text class="ring-center-top" x="${cx}" y="${cy - 20}" text-anchor="middle">${esc(center.top)}</text>` : ''}
      ${center.main ? `<text class="ring-center-main" x="${cx}" y="${cy + 3}" text-anchor="middle">${esc(center.main)}</text>` : ''}
      ${center.bottom ? `<text class="ring-center-bot" x="${cx}" y="${cy + 22}" text-anchor="middle">${esc(center.bottom)}</text>` : ''}
    </svg>
    <div class="ring-chips">${chips}</div>
    ${v.note ? `<p class="lsm-note" style="text-align:center">${esc(v.note)}</p>` : ''}
  </div>`;
}

function lsmRun(run) {
  const st = run.state || 'idle';
  const bars = `<span class="lsm-run-bars" aria-hidden="true">${Array.from({ length: 7 }, () => '<i></i>').join('')}</span>`;
  return `<span class="lsm-run s-${esc(st)}"><span>${esc(run.range)}</span>${bars}${run.note ? `<small>${esc(run.note)}</small>` : ''}</span>`;
}

function lsmFlow(label, cls) {
  return `<div class="lsm-flow${cls ? ' ' + cls : ''}"><span></span><div class="lsm-flow-rail"><span class="lsm-arrow">${esc(label)}</span></div></div>`;
}

function renderLsm(v) {
  const parts = [];
  const mem = v.mem || { keys: [] };
  const memState = mem.state === 'active' ? ' is-active' : (mem.state === 'dim' ? ' is-dim' : '');
  parts.push(`<div class="lsm-tier"><span class="lsm-tier-name">Memtable<span class="lsm-tier-note">${esc(mem.note || 'RAM · newest writes')}</span></span><div class="lsm-box is-mem${memState}"><span class="lsm-box-label">sorted keys</span>${(mem.keys || []).map((k) => `<span class="lsm-key">${esc(k)}</span>`).join('')}</div></div>`);
  if (v.flush) parts.push(lsmFlow(v.flush.label || 'flush', v.flush.active ? 'is-active' : ''));
  const levels = v.levels || [];
  levels.forEach((lv, i) => {
    parts.push(`<div class="lsm-tier"><span class="lsm-tier-name">${esc(lv.name)}<span class="lsm-tier-note">${esc(lv.note || '')}</span></span><div class="lsm-box"><span class="lsm-box-label">SSTables</span>${(lv.runs || []).map(lsmRun).join('')}</div></div>`);
    if (i < levels.length - 1) {
      const comp = v.compaction && v.compaction.after === i ? v.compaction : null;
      if (comp) parts.push(`<div class="lsm-flow is-merge"><div class="lsm-flow-rail"><span class="lsm-arrow">merge</span></div><span class="lsm-compact">${esc(comp.label || 'compaction')}</span></div>`);
      else parts.push(lsmFlow(lv.flow || (lv.flowActive ? 'read newest → oldest' : ''), lv.flowActive ? 'is-active' : ''));
    }
  });
  // drop empty plain flows that carry no label
  const html = parts.filter((p) => !(p.includes('<span class="lsm-arrow"></span>'))).join('');
  return `<div class="v-lsm">${html}${v.note ? `<p class="lsm-note">${esc(v.note)}</p>` : ''}</div>`;
}

function renderColumnstore(v) {
  const cols = v.columns || [];
  const hi = new Set(v.highlight || []);
  const rowCount = cols.length ? Math.max(...cols.map((c) => (c.values || []).length)) : 0;
  let recs = '';
  for (let r = 0; r < rowCount; r++) {
    recs += `<div class="cs-rec">${cols.map((c) => {
      const on = hi.has(c.name);
      return `<span class="cs-rec-cell ${on ? 'is-hi' : 'is-dim'}">${esc((c.values || [])[r] ?? '')}</span>`;
    }).join('')}</div>`;
  }
  const strips = cols.map((c) => {
    const on = hi.has(c.name);
    return `<div class="cs-col-strip ${on ? 'is-hi' : 'is-dim'}"><span class="cs-col-name">${esc(c.name)}</span>${(c.values || []).map((x) => `<i>${esc(x)}</i>`).join('')}</div>`;
  }).join('');
  const hiNames = cols.filter((c) => hi.has(c.name)).map((c) => c.name).join(', ');
  const rowNote = v.rowNote || `Row store: reading ${hiNames} still pulls every column for each row.`;
  const colNote = v.colNote || `Column store: the scan reads only ${hiNames} — ${hi.size} of ${cols.length} columns.`;
  const label = `Row store: ${rowCount} rows with ${cols.length} columns packed together. Column store: the same values packed by column; highlighted columns are ${hiNames}.`;
  return `<div class="v-columnstore" role="img" aria-label="${esc(label)}">
    <div class="cs-panel"><span class="cs-title">Row store · rows packed together</span><div class="cs-rows">${recs}</div><span class="cs-note">${esc(rowNote)}</span></div>
    <div class="cs-panel"><span class="cs-title">Column store · each column packed alone</span><div class="cs-cols">${strips}</div><span class="cs-note">${esc(colNote)}</span></div>
  </div>`;
}

function renderKv(v) {
  const slots = v.slots || [];
  const op = v.op;
  const opHtml = op ? `<div class="kv-op"><span class="kv-op-pill"><b>${esc(op.verb || 'GET')}</b> ${esc(op.key || '')}</span>${op.route ? `<span class="kv-op-arrow" aria-hidden="true">→</span><span class="kv-op-pill">${esc(op.route)}</span>` : ''}${op.result ? `<span class="kv-op-arrow" aria-hidden="true">→</span><span class="kv-op-pill">${esc(op.result)}</span>` : ''}</div>` : '';
  const slotHtml = slots.map((sl, i) => {
    const idx = String(i).padStart(2, '0');
    if (!sl) return `<div class="kv-slot is-empty"><span class="kv-slot-idx">slot ${idx}</span><span>empty</span></div>`;
    const st = sl.state && sl.state !== 'idle' ? ` is-${sl.state}` : '';
    return `<div class="kv-slot${st}"><span class="kv-slot-idx">slot ${idx}</span><span class="kv-key">${esc(sl.k)}</span><span class="kv-val">${esc(sl.v)}</span>${sl.ttl ? `<span class="kv-ttl">${esc(sl.ttl)}</span>` : ''}</div>`;
  }).join('');
  const cols = slots.length > 4 ? 4 : Math.max(2, slots.length);
  return `<div class="v-kv">${opHtml}<div class="kv-slots" style="--kv-cols:${cols}">${slotHtml}</div>${v.note ? `<p class="lsm-note" style="text-align:center">${esc(v.note)}</p>` : ''}</div>`;
}

function renderDecision(v) {
  const rows = (v.rows || []).map((r, i) => `<div class="dec-row${r.tone ? ' tone-' + tone(r.tone) : ''}" style="--i:${i}"><span class="dec-need">${esc(r.need)}</span><span class="dec-arrow" aria-hidden="true">→</span><span class="dec-pick">${esc(r.pick)}</span><span class="dec-why">${esc(r.why)}</span></div>`).join('');
  return `<div class="v-decision"><div class="dec-head" aria-hidden="true"><span>If the need is</span><span></span><span>Reach for</span><span>Why</span></div>${rows}</div>`;
}

// ---------------------------------------------------------------------------
// Module 04 ("Inside a Query") view kinds: sqlbox, pipeline, plantree,
// filtergate, heappage, tidmap, sargable, statsbars, joinways, nlj, joinflow,
// mergejoin. All string-rendered, icon-based diagrams with staggered state
// animation (CSS drives the motion; reduced motion turns it off).

const ico = (name, size = 14) => iconSvg(hasIcon(name) ? name : 'gear', { size });
const chipRow = (chips) => (chips && chips.length
  ? `<div class="v-chips">${chips.map((c) => `<span class="cost-chip tone-${tone(c.tone || 'neutral')}"><span class="chip-k">${esc(c.label)}</span><span class="chip-v">${esc(c.value)}</span></span>`).join('')}</div>`
  : '');

const SQL_KEYWORDS = new Set(['SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'ORDER', 'BY', 'LIMIT', 'JOIN', 'ON', 'GROUP', 'AS', 'COUNT', 'INNER', 'LEFT', 'RIGHT', 'OUTER', 'ASC', 'DESC', 'IS', 'NULL', 'LIKE', 'IN', 'BETWEEN']);

function sqlTokens(code) {
  const re = /('(?:[^']|'')*')|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)|(\s+)|([(),;.*=<>!+\-/]+)|([\s\S])/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    if (m.index > last) out += esc(code.slice(last, m.index));
    last = m.index + m[0].length;
    if (m[1]) out += `<span class="sql-s">${esc(m[1])}</span>`;
    else if (m[2]) out += `<span class="sql-n">${esc(m[2])}</span>`;
    else if (m[3]) {
      const word = m[3];
      if (SQL_KEYWORDS.has(word.toUpperCase())) out += `<span class="sql-k">${esc(word)}</span>`;
      else if (code[re.lastIndex] === '(') out += `<span class="sql-fn">${esc(word)}</span>`;
      else out += esc(word);
    } else if (m[4]) out += esc(m[4]);
    else if (m[5]) out += `<span class="sql-p">${esc(m[5])}</span>`;
    else out += esc(m[6] || '');
  }
  if (last < code.length) out += esc(code.slice(last));
  return out;
}

function renderSqlbox(v) {
  const active = new Set(Array.isArray(v.active) ? v.active : []);
  const lines = (v.lines || []).map((ln, i) => {
    const on = !!(ln.clause && active.has(ln.clause));
    return `<div class="sql-line${on ? ' is-active' : ''}" style="--i:${i}"><span class="sql-ln" aria-hidden="true">${i + 1}</span><span class="sql-code">${sqlTokens(ln.code)}</span></div>`;
  }).join('');
  return `<div class="v-sqlbox"><div class="sql-card"><div class="sql-head"><span class="sql-head-ic">${ico('code', 13)}</span><span class="sql-head-t">SQL</span><span class="sql-head-sub">${esc(v.head || 'one statement')}</span></div><div class="sql-lines">${lines}</div></div>${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

const PIPELINE_STATES = ['idle', 'active', 'done', 'skip', 'miss', 'hit'];

function renderPipeline(v) {
  const stages = v.stages || [];
  const token = v.token && isInt(v.token.at) ? v.token : null;
  const inner = stages.map((s, i) => {
    const state = PIPELINE_STATES.includes(s.state) ? s.state : 'idle';
    const tokTone = state === 'miss' ? 'bad' : state === 'hit' ? 'good' : state === 'skip' ? 'neutral' : 'accent';
    const tok = token && token.at === i ? `<span class="pipe-token tone-${tokTone}">${ico('bolt', 10)} ${esc(token.label || 'token')}</span>` : '';
    return `${i > 0 ? '<span class="pipe-link" aria-hidden="true"><i></i></span>' : ''}<div class="pipe-stage s-${state}" style="--i:${i}"><span class="pipe-ico">${ico(s.icon, 17)}</span><span class="pipe-label">${esc(s.label)}</span>${s.sub ? `<span class="pipe-sub">${esc(s.sub)}</span>` : ''}${tok}</div>`;
  }).join('');
  return `<div class="v-pipeline"><div class="pipe-track">${inner}</div>${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

const PT_ICONS = [
  [/limit/i, 'stop'], [/index only|index scan|index seek|index/i, 'tree'], [/seq scan|scan/i, 'table'],
  [/hash join|hash/i, 'hash'], [/nested loop|loop/i, 'loop'], [/merge/i, 'merge'], [/sort/i, 'sort'], [/aggregate|group/i, 'gear'],
];

function ptIcon(n) {
  if (n.icon && hasIcon(n.icon)) return n.icon;
  for (const [re, name] of PT_ICONS) if (re.test(n.op || '')) return name;
  return 'plan';
}

function renderPlantree(v) {
  const nodes = v.nodes || [];
  const depths = [];
  nodes.forEach((n, i) => { depths[i] = i === 0 ? 0 : (isInt(n.p) && n.p >= 0 && n.p < i ? depths[n.p] + 1 : 0); });
  const lastChild = new Map();
  nodes.forEach((n, i) => { if (i > 0 && isInt(n.p) && n.p < i) lastChild.set(n.p, i); });
  const cardLeft = (d) => 8 + d * 26;
  const rows = nodes.map((n, i) => {
    const d = depths[i];
    const t = tone(n.tone || (n.highlight ? 'accent' : 'neutral'));
    const rails = [];
    lastChild.forEach((last, j) => {
      if (i > j && i <= last) {
        const x = cardLeft(depths[j]);
        rails.push(`<i class="pt-rail" style="left:${x}px;top:0;height:${i === last ? '50%' : '100%'};animation-delay:calc(var(--i) * 55ms)"></i>`);
      }
    });
    if (lastChild.has(i)) {
      rails.push(`<i class="pt-rail" style="left:${cardLeft(d)}px;top:50%;height:50%;animation-delay:calc(var(--i) * 55ms + 120ms)"></i>`);
    }
    const elbow = i > 0 ? `<i class="pt-elbow" style="left:${cardLeft(Math.max(0, d - 1))}px;top:50%;width:${d > 0 ? 26 : 0}px;animation-delay:calc(var(--i) * 55ms)"></i>` : '';
    const metrics = [];
    if (n.est !== undefined && n.est !== null && n.est !== '') metrics.push(`<span class="pt-m"><em>rows≈</em>${esc(n.est)}</span>`);
    if (n.act !== undefined && n.act !== null && n.act !== '') metrics.push(`<span class="pt-m${t === 'bad' ? ' is-bad' : t === 'good' ? ' is-good' : ''}"><em>actual</em>${esc(n.act)}</span>`);
    if (n.loops !== undefined && n.loops !== null && n.loops !== '') metrics.push(`<span class="pt-m"><em>loops</em>${esc(n.loops)}</span>`);
    if (n.cost !== undefined && n.cost !== null && n.cost !== '') metrics.push(`<span class="pt-m"><em>cost</em>${esc(n.cost)}</span>`);
    if (n.batches !== undefined && n.batches !== null && n.batches !== '') metrics.push(`<span class="pt-m is-warn"><em>batches</em>${esc(n.batches)}</span>`);
    return `<div class="pt-row" style="--i:${i}">${rails.join('')}${elbow}<div class="pt-card tone-${t}${n.highlight ? ' is-hi' : ''}" style="margin-left:${cardLeft(d)}px"><div class="pt-head"><span class="pt-ico">${ico(ptIcon(n), 15)}</span><span class="pt-op">${esc(n.op)}</span>${n.on ? `<span class="pt-on">on ${esc(n.on)}</span>` : ''}${n.note ? `<span class="pt-badge">${esc(n.note)}</span>` : ''}</div>${n.cond ? `<div class="pt-cond">${esc(n.cond)}</div>` : ''}${metrics.length ? `<div class="pt-metrics">${metrics.join('')}</div>` : ''}</div></div>`;
  }).join('');
  return `<div class="v-plantree">${rows}${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

const FG_VERDICTS = ['pass', 'drop'];

function renderFiltergate(v) {
  const rows = (v.rows || []).map((r, i) => {
    const verdict = r.verdict === 'drop' ? 'drop' : 'pass';
    const tests = (r.tests || []).map((t) => `<span class="fg-test ${t.ok ? 'ok' : 'no'}">${ico(t.ok ? 'check' : 'cross', 11)}<span>${esc(t.text)}</span></span>`).join('');
    return `<div class="fg-row s-${verdict}" style="--i:${i}"><span class="fg-in">${ico('rows', 12)}<span>${esc(r.k)}</span></span><span class="fg-arr" aria-hidden="true">→</span><span class="fg-tests">${tests}</span><span class="fg-arr" aria-hidden="true">→</span><span class="fg-res"><span class="fg-verdict">${ico(verdict === 'pass' ? 'check' : 'cross', 12)}${verdict === 'pass' ? 'PASS' : 'DROP'}</span>${r.out ? `<span class="fg-out">${esc(r.out)}</span>` : ''}</span></div>`;
  }).join('');
  const preds = (v.preds || []).map((p) => `<span class="fg-pred">${ico('filter', 11)}<span>${esc(p)}</span></span>`).join('');
  return `<div class="v-filtergate"><div class="fg-head"><span class="fg-head-ic">${ico('gate', 15)}</span><span class="fg-title">${esc(v.title || 'Predicate gate')}</span>${preds ? `<span class="fg-preds">${preds}</span>` : ''}</div><div class="fg-rows">${rows}</div>${chipRow(v.counters)}${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

const HP_STATES = ['idle', 'active', 'pass', 'drop', 'dim', 'hit', 'miss'];

function renderHeappage(v) {
  const slots = v.slots || [];
  const ptr = v.pointer && isInt(v.pointer.at) ? v.pointer : null;
  const st = HP_STATES.includes(v.state) ? v.state : 'idle';
  const rows = slots.map((s, i) => {
    const state = HP_STATES.includes(s.state) ? s.state : 'idle';
    const pointer = ptr && ptr.at === i ? `<div class="hp-ptr tone-${tone(ptr.tone || 'accent')}"><span aria-hidden="true">▲</span> ${esc(ptr.label || '')}</div>` : '';
    return `<div class="hp-slot s-${state}" style="--i:${i}"><span class="hp-num" aria-hidden="true">${i + 1}</span>${s.tid ? `<span class="hp-tid">${esc(s.tid)}</span>` : ''}<span class="hp-fields">${esc(s.fields)}</span>${s.tag ? `<span class="hp-tag">${esc(s.tag)}</span>` : ''}</div>${pointer}`;
  }).join('');
  return `<div class="v-heappage"><div class="hp-card s-${st}"><div class="hp-head"><span class="hp-ico">${ico('page', 15)}</span><span class="hp-title">heap page ${esc(v.page)}</span><span class="hp-meta">8 KB · ${slots.length} slots</span></div><div class="hp-slots">${rows}</div></div>${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

const TID_STATES = ['active', 'good', 'idle', 'dim'];

function renderTidmap(v) {
  const lookup = v.lookup && typeof v.lookup === 'object' ? v.lookup : null;
  let lookupHtml = '';
  if (lookup) {
    const miss = lookup.state === 'miss';
    const t = miss ? 'bad' : 'good';
    lookupHtml = `<div class="tm-lookup"><span class="tm-step tm-tid">${ico('key', 12)} TID ${esc(lookup.tid)}</span><span class="tm-alink" aria-hidden="true">→</span><span class="tm-step tone-${t}">${ico('frame', 12)} page ${esc(lookup.page)} · ${miss ? 'MISS' : 'HIT'}</span><span class="tm-alink" aria-hidden="true">→</span><span class="tm-step">${ico('disk', 12)} ${esc(lookup.disk)}</span><span class="tm-alink" aria-hidden="true">→</span><span class="tm-step tone-good">${ico('frame', 12)} ${esc(lookup.frame)} holds page ${esc(lookup.page)}</span></div>`;
  }
  const pages = (v.pages || []).map((p, pi) => {
    const slots = clamp(isInt(p.slots) ? p.slots : 8, 4, 16);
    const slot = isInt(p.slot) ? clamp(p.slot, 1, slots) : -1;
    const tids = (p.tids || []).map((t) => `<span class="tm-tid-chip s-${TID_STATES.includes(t.state) ? t.state : 'idle'}">${ico('key', 11)} ${esc(t.label)}</span>`).join('');
    const arrows = (p.tids || []).map(() => '<span class="tm-arrow" aria-hidden="true"><i></i></span>').join('');
    const cells = Array.from({ length: slots }, (_, k) => `<i${k + 1 === slot ? ' class="is-on"' : ''}></i>`).join('');
    return `<div class="tm-group" style="--i:${pi}"><div class="tm-tids">${tids}</div><div class="tm-arrows">${arrows}</div><div class="tm-page"><div class="tm-page-head"><span>${ico('page', 13)} page ${esc(p.n)}</span>${p.fetch ? `<span class="tm-fetch">${esc(p.fetch)}</span>` : ''}</div><div class="tm-slots">${cells}</div>${p.note ? `<div class="tm-pnote">${esc(p.note)}</div>` : ''}</div></div>`;
  }).join('');
  return `<div class="v-tidmap">${lookupHtml}<div class="tm-pages">${pages}</div>${chipRow(v.counters)}${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

function renderSargable(v) {
  const panels = (v.panels || []).map((p, i) => {
    const t = p.tone === 'bad' ? 'bad' : 'good';
    const flow = t === 'good'
      ? `<span class="sg-step">${ico('tree', 13)} index</span><span class="sg-arr" aria-hidden="true">→</span><span class="sg-step is-dark">${ico('bolt', 13)} seek</span><span class="sg-arr" aria-hidden="true">→</span><span class="sg-step">${ico('rows', 13)} a few rows</span>`
      : `<span class="sg-step">${ico('table', 13)} read all rows</span><span class="sg-arr" aria-hidden="true">→</span><span class="sg-step is-dark">${ico('filter', 13)} test each</span><span class="sg-arr" aria-hidden="true">→</span><span class="sg-step">${ico('rows', 13)} a few rows</span>`;
    const examples = (p.examples || []).map((e) => `<div class="sg-ex ${e.ok ? 'is-ok' : 'is-no'}"><span class="sg-ex-ic">${ico(e.ok ? 'check' : 'cross', 12)}</span><code>${esc(e.code)}</code></div>`).join('');
    const plan = (p.plan || []).map((n) => `<span class="sg-node tone-${tone(n.tone || t)}"><b>${esc(n.op)}</b>${n.cond ? `<em>${esc(n.cond)}</em>` : ''}</span>`).join('');
    return `<div class="sg-panel tone-${t}" style="--i:${i}"><div class="sg-head"><span class="sg-ico">${ico(p.icon, 16)}</span><span class="sg-verdict">${ico(t === 'good' ? 'check' : 'cross', 12)} ${esc(p.verdict)}</span></div><div class="sg-title">${esc(p.title)}</div><div class="sg-flow">${flow}</div><div class="sg-examples">${examples}</div><div class="sg-plan">${plan}</div>${p.note ? `<div class="sg-note">${esc(p.note)}</div>` : ''}</div>`;
  }).join('');
  return `<div class="v-sargable"><div class="sg-panels">${panels}</div>${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

function renderStatsbars(v) {
  const bars = v.bars || [];
  const max = Math.max(1, ...bars.map((b) => Number(b.value) || 0));
  const log = v.scale !== 'linear';
  const widthOf = (val) => {
    if (!(val > 0)) return 2;
    const w = log ? (Math.log10(val + 1) / Math.log10(max + 1)) * 100 : (val / max) * 100;
    return clamp(w, 3, 100);
  };
  const rows = bars.map((b, i) => `<div class="sb-row tone-${tone(b.tone || 'neutral')}" style="--i:${i};--w:${widthOf(Number(b.value) || 0).toFixed(1)}%"><span class="sb-label">${esc(b.label)}</span><span class="sb-track"><i class="sb-fill"></i></span><span class="sb-side"><b class="sb-val">${esc(b.display ?? b.value)}</b>${b.note ? `<em class="sb-note">${esc(b.note)}</em>` : ''}</span></div>`).join('');
  return `<div class="v-statsbars" data-scale="${log ? 'log' : 'linear'}">${rows}${v.note ? `<p class="sb-foot">${ico('stats', 12)} ${esc(v.note)}</p>` : ''}</div>`;
}

const JOINWAY_STATES = ['idle', 'active'];

function renderJoinways(v) {
  const mini = (icon) => {
    if (icon === 'hash') return `<span class="jw-buckets">${[3, 2, 4, 1].map((h) => `<i style="--h:${h}"></i>`).join('')}</span>`;
    if (icon === 'merge') return `<span class="jw-lanes"><span class="jw-lane">${[0, 1, 2, 3].map((k) => `<i class="${k === 1 ? 'is-on' : ''}"></i>`).join('')}</span><span class="jw-lane">${[0, 1, 2, 3].map((k) => `<i class="${k === 1 ? 'is-on' : ''}"></i>`).join('')}</span></span>`;
    return `<span class="jw-dots">${Array.from({ length: 16 }, (_, k) => `<i class="${k === 5 ? 'is-on' : ''}"></i>`).join('')}</span>`;
  };
  const ways = (v.ways || []).map((w) => {
    const ic = hasIcon(w.icon) ? w.icon : 'loop';
    const active = w.state === 'active';
    return `<div class="jw-card tone-${tone(w.tone || (active ? 'accent' : 'neutral'))}${active ? ' is-active' : ''}"><div class="jw-head"><span class="jw-ico">${ico(ic, 17)}</span><span class="jw-name">${esc(w.name)}</span></div><div class="jw-mini" aria-hidden="true">${mini(ic)}</div><div class="jw-tag">${esc(w.tagline)}</div><span class="jw-cost">${esc(w.cost)}</span></div>`;
  }).join('');
  return `<div class="v-joinways"><div class="jw-grid">${ways}</div>${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

function renderNlj(v) {
  const outer = v.outer || {};
  const inner = v.inner || {};
  const out = v.out || {};
  const probe = v.probe || {};
  const outerRows = (outer.rows || []).map((r, i) => `<div class="nlj-row${i === outer.active ? ' is-active' : ''}">${ico('key', 11)}<span>${esc(r)}</span></div>`).join('');
  const innerRows = (inner.rows || []).map((r) => `<div class="nlj-row is-match">${ico('check', 11)}<span>${esc(r)}</span></div>`).join('');
  const outItems = (out.items || []).map((x) => `<div class="nlj-out">${esc(x)}</div>`).join('');
  return `<div class="v-nlj"><div class="nlj-track"><div class="nlj-side is-outer"><div class="nlj-title">${ico('loop', 13)} ${esc(outer.title || 'outer')}</div>${outerRows}</div><div class="nlj-link"><span class="nlj-line" aria-hidden="true"><i></i></span><span class="nlj-probe">${ico(probe.icon && hasIcon(probe.icon) ? probe.icon : 'tree', 12)} ${esc(probe.label || 'probe')}</span></div><div class="nlj-side is-inner"><div class="nlj-title">${ico('table', 13)} ${esc(inner.title || 'inner')}</div>${innerRows}${inner.note ? `<div class="nlj-snote">${esc(inner.note)}</div>` : ''}</div><div class="nlj-link is-plain" aria-hidden="true"><span class="nlj-line"><i></i></span></div><div class="nlj-side is-out"><div class="nlj-title">${ico('rows', 13)} ${esc(out.title || 'matches')}</div>${outItems}</div></div>${chipRow(v.counters)}${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

const BUCKET_STATES = ['idle', 'probe', 'done', 'active', 'dim'];

function renderJoinflow(v) {
  const build = v.build || {};
  const probe = v.probe || {};
  const out = v.out || {};
  const mem = v.mem && typeof v.mem === 'object' ? v.mem : null;
  const rows = (list, active) => (list || []).map((r, i) => `<div class="jf-row${i === active ? ' is-active' : ''}">${esc(r)}</div>`).join('');
  const buckets = (v.buckets || []).map((b) => `<div class="jf-bucket s-${BUCKET_STATES.includes(b.state) ? b.state : 'idle'}"><span class="jf-bk">${esc(b.k)}</span><span class="jf-bk-items">${(b.items || []).length ? b.items.map((x) => `<i>${esc(x)}</i>`).join('') : '<em>—</em>'}</span></div>`).join('');
  const fill = clamp(Number(mem && mem.fill) || 0, 0, 100);
  const memHtml = mem ? `<div class="jf-mem is-${mem.state === 'spill' ? 'spill' : 'ok'}"><span class="jf-mem-k">${ico('mem', 12)} ${esc(mem.label || 'work_mem')}</span><span class="jf-mem-track"><i style="width:${fill}%"></i></span><span class="jf-mem-v">${fill}%</span>${mem.note ? `<em class="jf-mem-note">${esc(mem.note)}</em>` : ''}</div>` : '';
  return `<div class="v-joinflow"><div class="jf-grid"><div class="jf-card"><div class="jf-title">${ico('table', 13)} ${esc(build.title || 'build')}${build.count ? ` <span class="jf-count">${esc(build.count)}</span>` : ''}</div>${rows(build.rows)}<div class="jf-tag">${ico('hash', 12)} hash the join key → buckets</div></div><div class="jf-link" aria-hidden="true"><span class="jf-rail"><i></i></span><span class="jf-link-lb">build</span></div><div class="jf-buckets-card"><div class="jf-title">${ico('bucket', 13)} ${esc(v.bucketsTitle || 'Hash table on doctor_id')}</div><div class="jf-bucket-grid">${buckets}</div></div></div><div class="jf-grid"><div class="jf-card"><div class="jf-title">${ico('rows', 13)} ${esc(probe.title || 'probe')}${probe.count ? ` <span class="jf-count">${esc(probe.count)}</span>` : ''}</div>${rows(probe.rows, probe.active)}<div class="jf-tag">${ico('bolt', 12)} probe once per row</div></div><div class="jf-link" aria-hidden="true"><span class="jf-rail"><i></i></span><span class="jf-link-lb">probe</span></div><div class="jf-out-card"><div class="jf-title">${ico('check', 13)} ${esc(out.title || 'matches')}</div><div class="jf-out-items">${(out.items || []).map((x) => `<span class="jf-out-item">${esc(x)}</span>`).join('') || '<span class="jf-out-item is-empty">—</span>'}</div>${memHtml}</div></div>${chipRow(v.counters)}${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

function renderMergejoin(v) {
  const lane = (side, idx) => {
    const s = side || {};
    const cells = s.cells || [];
    const n = Math.max(1, cells.length);
    const at = isInt(s.active) ? clamp(s.active, 0, n - 1) : 0;
    const cellHtml = cells.map((c, i) => `<span class="mj-cell${i === at ? ' is-active' : ''}${i < at ? ' is-done' : ''}">${esc(c)}</span>`).join('');
    const inp = v.inputs && v.inputs[idx] ? `<span class="mj-inp tone-${tone(v.inputs[idx].tone || 'neutral')}">${esc(v.inputs[idx].label)}</span>` : '';
    return `<div class="mj-lane" style="--n:${n}"><div class="mj-head"><span class="mj-title">${ico(idx === 0 ? 'table' : 'rows', 13)} ${esc(s.title || 'stream')}</span>${inp}</div><div class="mj-cells">${cellHtml}</div><div class="mj-ptrs"><span class="mj-ptr" style="grid-column:${at + 1}"><span aria-hidden="true">▼</span> pointer</span></div></div>`;
  };
  const out = v.out || {};
  return `<div class="v-mergejoin">${lane(v.left, 0)}${lane(v.right, 1)}${v.compare ? `<div class="mj-compare">${ico('bolt', 12)} ${esc(v.compare)}</div>` : ''}<div class="mj-out"><span class="mj-title">${ico('check', 13)} ${esc(out.title || 'matches')}</span><span class="mj-out-items">${(out.items || []).map((x) => `<span class="jf-out-item">${esc(x)}</span>`).join('') || '<span class="jf-out-item is-empty">—</span>'}</span></div>${chipRow(v.counters)}${v.note ? `<p class="vw-foot">${esc(v.note)}</p>` : ''}</div>`;
}

// ---------------------------------------------------------------------------
// registry

const registry = new Map();

function register(kind, def) {
  registry.set(kind, { framed: true, ...def });
}

register('btree', { render: renderBTree, framed: true, validate: validateBTree });
register('pages', { render: renderPages, validate: validatePages });
register('cursor', { render: renderCursor, framed: false, validate: validateCursor });
register('array', { render: renderArray, framed: false, validate: validateArray });
register('table', { render: renderTable, validate: validateTable });
register('costchips', { render: renderChips, framed: false, validate: validateChips });
register('plan', { render: renderPlan, validate: validatePlan });
register('join', { render: renderJoin, validate: validateJoin });
register('timeline', { render: renderTimeline, validate: validateTimeline });
register('annotation', { render: renderAnnotation, framed: false, validate: validateAnnotation });
register('document', { render: renderDocument, validate: validateDocument });
register('ring', { render: renderRing, validate: validateRing });
register('lsmtree', { render: renderLsm, validate: validateLsm });
register('columnstore', { render: renderColumnstore, validate: validateColumnstore });
register('kv', { render: renderKv, validate: validateKv });
register('decision', { render: renderDecision, framed: false, validate: validateDecision });
// Module 04: Inside a Query
register('sqlbox', { render: renderSqlbox, validate: validateSqlbox });
register('pipeline', { render: renderPipeline, validate: validatePipeline });
register('plantree', { render: renderPlantree, validate: validatePlantree });
register('filtergate', { render: renderFiltergate, validate: validateFiltergate });
register('heappage', { render: renderHeappage, validate: validateHeappage });
register('tidmap', { render: renderTidmap, validate: validateTidmap });
register('sargable', { render: renderSargable, validate: validateSargable });
register('statsbars', { render: renderStatsbars, validate: validateStatsbars });
register('joinways', { render: renderJoinways, validate: validateJoinways });
register('nlj', { render: renderNlj, validate: validateNlj });
register('joinflow', { render: renderJoinflow, validate: validateJoinflow });
register('mergejoin', { render: renderMergejoin, validate: validateMergejoin });

export const KNOWN_KINDS = Object.freeze([...registry.keys()]);

export function isFramed(kind) {
  const def = registry.get(kind);
  return def ? def.framed : false;
}

/** Inner HTML for a `.view` wrapper: optional caption + rendered body. */
export function renderView(view) {
  if (!view || typeof view !== 'object') return '';
  const def = registry.get(view.kind);
  if (!def) {
    // Unknown kind: render nothing, but leave a trail for the validator + smoke test.
    console.error(`[db-internals] Unknown view kind: ${String(view.kind)}`);
    return '';
  }
  const caption = view.caption ? `<div class="view-caption">${esc(view.caption)}</div>` : '';
  return `${caption}<div class="view-body view-body-${esc(view.kind)}">${def.render(view)}</div>`;
}

// ---------------------------------------------------------------------------
// validation (pure; used by tests/validate-data.mjs)

function checkTone(err, where, t) {
  if (t !== undefined && !TONES.includes(t)) err.push(`${where}: unknown tone "${t}"`);
}
function inRange(err, where, n, lo, hi) {
  if (!isInt(n) || n < lo || n > hi) err.push(`${where}: expected integer ${lo}..${hi}, got ${JSON.stringify(n)}`);
}
function checkLabel(err, where, s, max = 44) {
  if (!str(s, max)) err.push(`${where}: expected non-empty string up to ${max} chars`);
}

export function validateView(view) {
  const err = [];
  if (!view || typeof view !== 'object') return ['view must be an object'];
  if (typeof view.kind !== 'string') return ['view.kind missing'];
  const def = registry.get(view.kind);
  if (!def) return [`unknown view kind "${String(view.kind)}"`];
  if (!str(view.id, 32)) err.push('view.id must be a non-empty string (≤32 chars)');
  if (view.caption !== undefined && !str(view.caption, 110)) err.push('view.caption must be a non-empty string (≤110 chars)');
  if (view.span !== undefined && view.span !== 'half' && view.span !== 'full') err.push('view.span must be "half" or "full"');
  if (def.validate) err.push(...def.validate(view, view.id || view.kind));
  return err;
}

function validatePages(v, id) {
  const err = [];
  if (!Array.isArray(v.pages) || v.pages.length < 1 || v.pages.length > 12) { err.push(`${id}: pages must hold 1..12 entries`); return err; }
  if (v.cols !== undefined) inRange(err, `${id}.cols`, v.cols, 1, 8);
  v.pages.forEach((p, i) => {
    const w = `${id}.pages[${i}]`;
    if (!p || typeof p !== 'object') { err.push(`${w}: not an object`); return; }
    if (p.state !== undefined && !PAGE_STATES.includes(p.state)) err.push(`${w}: bad state "${p.state}"`);
    if (p.slots !== undefined) inRange(err, `${w}.slots`, p.slots, 4, 24);
    if (p.fill !== undefined) inRange(err, `${w}.fill`, p.fill, 0, p.slots ?? 16);
    if (p.at !== undefined) inRange(err, `${w}.at`, p.at, 0, (p.slots ?? 16) - 1);
    if (p.label !== undefined) checkLabel(err, `${w}.label`, p.label, 16);
    if (p.tag !== undefined) checkLabel(err, `${w}.tag`, p.tag, 10);
  });
  if (v.pointer !== undefined) {
    if (!v.pointer || typeof v.pointer !== 'object') err.push(`${id}.pointer: not an object`);
    else {
      inRange(err, `${id}.pointer.at`, v.pointer.at, 0, v.pages.length - 1);
      checkLabel(err, `${id}.pointer.label`, v.pointer.label, 40);
      checkTone(err, `${id}.pointer`, v.pointer.tone);
    }
  }
  return err;
}

function validateCursor(v, id) {
  const err = [];
  inRange(err, `${id}.columns`, v.columns, 1, 12);
  if (!Array.isArray(v.pointers) || v.pointers.length < 1 || v.pointers.length > 4) { err.push(`${id}: pointers must hold 1..4 entries`); return err; }
  if (v.ticks !== undefined) {
    if (!Array.isArray(v.ticks) || v.ticks.length !== v.columns) err.push(`${id}.ticks: must have one tick per column`);
  }
  v.pointers.forEach((p, i) => {
    const w = `${id}.pointers[${i}]`;
    if (!p || typeof p !== 'object') { err.push(`${w}: not an object`); return; }
    inRange(err, `${w}.at`, p.at, 0, v.columns - 1);
    checkLabel(err, `${w}.label`, p.label, 40);
    checkTone(err, w, p.tone);
  });
  return err;
}

function validateArray(v, id) {
  const err = [];
  if (!Array.isArray(v.cells) || v.cells.length < 1 || v.cells.length > 16) { err.push(`${id}: cells must hold 1..16 entries`); return err; }
  v.cells.forEach((raw, i) => {
    const c = raw && typeof raw === 'object' ? raw : { v: raw };
    if (typeof c.v !== 'string' && typeof c.v !== 'number') err.push(`${id}.cells[${i}]: value must be a string or number`);
    if (c.state !== undefined && !CELL_STATES.includes(c.state)) err.push(`${id}.cells[${i}]: bad state "${c.state}"`);
  });
  if (v.pointer !== undefined) {
    inRange(err, `${id}.pointer.at`, v.pointer && v.pointer.at, 0, v.cells.length - 1);
    checkLabel(err, `${id}.pointer.label`, v.pointer && v.pointer.label, 40);
    checkTone(err, `${id}.pointer`, v.pointer && v.pointer.tone);
  }
  return err;
}

function validateTable(v, id) {
  const err = [];
  if (!Array.isArray(v.columns) || v.columns.length < 1 || v.columns.length > 4) { err.push(`${id}: columns must hold 1..4 entries`); return err; }
  const names = v.columns.map((c) => (c && c.name) || '');
  v.columns.forEach((c, i) => {
    checkLabel(err, `${id}.columns[${i}].name`, c && c.name, 24);
    checkTone(err, `${id}.columns[${i}]`, c && c.tone);
  });
  if (!Array.isArray(v.rows) || v.rows.length < 1 || v.rows.length > 12) { err.push(`${id}: rows must hold 1..12 entries`); return err; }
  v.rows.forEach((row, r) => {
    if (!Array.isArray(row) || row.length !== names.length) err.push(`${id}.rows[${r}]: must have ${names.length} cells`);
    else row.forEach((cell, ci) => {
      if (typeof cell !== 'string' && typeof cell !== 'number') err.push(`${id}.rows[${r}][${ci}]: must be a string or number`);
    });
  });
  if (v.rowStates !== undefined) {
    if (!Array.isArray(v.rowStates) || v.rowStates.length > v.rows.length) err.push(`${id}.rowStates: bad length`);
    else v.rowStates.forEach((s, i) => { if (s && !ROW_STATES.includes(s)) err.push(`${id}.rowStates[${i}]: bad state "${s}"`); });
  }
  if (v.rowPointer !== undefined) {
    inRange(err, `${id}.rowPointer.at`, v.rowPointer && v.rowPointer.at, 0, v.rows.length - 1);
    checkLabel(err, `${id}.rowPointer.label`, v.rowPointer && v.rowPointer.label, 44);
  }
  if (v.dimCols !== undefined) {
    if (!Array.isArray(v.dimCols) || v.dimCols.some((n) => !names.includes(n))) err.push(`${id}.dimCols: must name existing columns`);
  }
  if (v.dense !== undefined && typeof v.dense !== 'boolean') err.push(`${id}.dense: boolean expected`);
  return err;
}

function validateChips(v, id) {
  const err = [];
  if (!Array.isArray(v.chips) || v.chips.length < 1 || v.chips.length > 6) { err.push(`${id}: chips must hold 1..6 entries`); return err; }
  v.chips.forEach((c, i) => {
    const w = `${id}.chips[${i}]`;
    checkLabel(err, `${w}.label`, c && c.label, 26);
    if (!c || (typeof c.value !== 'string' && typeof c.value !== 'number') || String(c.value).length === 0 || String(c.value).length > 40) err.push(`${w}.value: expected a short string or number`);
    checkTone(err, w, c && c.tone);
  });
  return err;
}

function validatePlan(v, id) {
  const err = [];
  if (!Array.isArray(v.nodes) || v.nodes.length < 1 || v.nodes.length > 8) { err.push(`${id}: nodes must hold 1..8 entries`); return err; }
  v.nodes.forEach((n, i) => {
    const w = `${id}.nodes[${i}]`;
    if (!n || typeof n !== 'object') { err.push(`${w}: not an object`); return; }
    inRange(err, `${w}.depth`, n.depth, 0, 4);
    checkLabel(err, `${w}.op`, n.op, 36);
    for (const f of ['on', 'using', 'est', 'act', 'cost', 'buffers']) {
      if (n[f] !== undefined && (typeof n[f] !== 'string' && typeof n[f] !== 'number')) err.push(`${w}.${f}: must be a string or number`);
    }
    checkTone(err, w, n.tone);
  });
  return err;
}

function validateJoin(v, id) {
  const err = [];
  if (!['nested', 'hash', 'merge'].includes(v.mode)) err.push(`${id}: mode must be nested, hash or merge`);
  for (const key of ['left', 'right']) {
    const s = v[key];
    const w = `${id}.${key}`;
    if (!s || typeof s !== 'object') { err.push(`${w}: missing`); continue; }
    if (!Array.isArray(s.cells) || s.cells.length < 1 || s.cells.length > 8) { err.push(`${w}.cells: 1..8 entries`); continue; }
    checkLabel(err, `${w}.title`, s.title, 40);
    s.cells.forEach((raw, i) => {
      const c = raw && typeof raw === 'object' ? raw : { v: raw };
      if (typeof c.v !== 'string' && typeof c.v !== 'number') err.push(`${w}.cells[${i}]: value must be a string or number`);
      if (String(c.v).length > 6) err.push(`${w}.cells[${i}]: value too long (max 6 chars)`);
      if (c.state !== undefined && !CELL_STATES.includes(c.state)) err.push(`${w}.cells[${i}]: bad state "${c.state}"`);
    });
    if (s.active !== undefined && s.active !== null) inRange(err, `${w}.active`, s.active, 0, s.cells.length - 1);
    if (s.note !== undefined) checkLabel(err, `${w}.note`, s.note, 44);
  }
  if (v.panel) {
    const p = v.panel;
    if (p.kind === 'buckets') {
      if (!Array.isArray(p.buckets) || p.buckets.length < 1 || p.buckets.length > 6) err.push(`${id}.panel.buckets: 1..6 entries`);
      else p.buckets.forEach((b, i) => {
        checkLabel(err, `${id}.panel.buckets[${i}].k`, b && String(b.k), 4);
        if (!Array.isArray(b.items) || b.items.length > 3) err.push(`${id}.panel.buckets[${i}].items: 0..3 entries`);
        if (!['idle', 'active', 'probe', 'done', 'dim', 'build'].includes(b.state || 'idle')) err.push(`${id}.panel.buckets[${i}]: bad state "${b.state}"`);
      });
    } else if (p.kind === 'merge') {
      if (!Array.isArray(p.items) || p.items.length > 6) err.push(`${id}.panel.items: 0..6 entries`);
      else p.items.forEach((x, i) => { if (typeof x !== 'string' || x.length > 22) err.push(`${id}.panel.items[${i}]: short string expected`); });
    } else err.push(`${id}.panel.kind: must be "buckets" or "merge"`);
    if (p.title !== undefined) checkLabel(err, `${id}.panel.title`, p.title, 32);
  }
  if (v.note !== undefined && !str(v.note, 100)) err.push(`${id}.note: must be a short string`);
  return err;
}

function validateBTree(v, id) {
  const err = [];
  const tree = v.tree;
  if (!tree || typeof tree !== 'object' || !Array.isArray(tree.leaves) || !tree.nodes || typeof tree.nodes !== 'object') { err.push(`${id}: tree state missing`); return err; }
  if (!isInt(tree.order) || tree.order < 3 || tree.order > 6) err.push(`${id}: tree.order must be 3..6`);
  const ids = Object.keys(tree.nodes);
  if (tree.rootId !== null && !tree.nodes[tree.rootId]) err.push(`${id}: tree.rootId not in nodes`);
  for (const nid of ids) {
    const n = tree.nodes[nid];
    const keys = n.keys || [];
    if (!Array.isArray(keys)) { err.push(`${id}: ${nid}.keys not an array`); continue; }
    for (let i = 1; i < keys.length; i++) if (!(keys[i - 1] < keys[i])) err.push(`${id}: ${nid}.keys not strictly ascending`);
    if (n.leaf) {
      if (keys.length < 1 || keys.length > tree.order) err.push(`${id}: leaf ${nid} has ${keys.length} keys`);
    } else {
      if (!Array.isArray(n.children) || n.children.length !== keys.length + 1) err.push(`${id}: internal ${nid} must have keys+1 children`);
      else n.children.forEach((c) => { if (!tree.nodes[c]) err.push(`${id}: internal ${nid} child ${c} missing`); });
      if (keys.length < 1 || keys.length > tree.order) err.push(`${id}: internal ${nid} has ${keys.length} keys`);
    }
  }
  for (const [field, list] of [['visited', v.visited], ['fresh', v.fresh], ['split', v.split], ['dim', v.dim]]) {
    if (list === undefined) continue;
    if (!Array.isArray(list)) { err.push(`${id}.${field}: must be an array`); continue; }
    list.forEach((nid) => { if (!tree.nodes[nid]) err.push(`${id}.${field}: unknown node "${nid}"`); });
  }
  if (v.marks !== undefined) {
    if (!Array.isArray(v.marks)) err.push(`${id}.marks: must be an array`);
    else v.marks.forEach((m, i) => {
      if (!m || !tree.nodes[m.node]) { err.push(`${id}.marks[${i}]: unknown node`); return; }
      if (m.key !== undefined && m.key !== null && !tree.nodes[m.node].keys.includes(m.key)) err.push(`${id}.marks[${i}]: key ${m.key} not in node ${m.node}`);
      if (!TONES.includes(m.tone)) err.push(`${id}.marks[${i}]: bad tone "${m.tone}"`);
    });
  }
  // Optional display labels for long / composite keys; every label must name a key in the tree.
  let labels = null;
  if (v.labels !== undefined) {
    if (!plainObj(v.labels)) err.push(`${id}.labels: must be an object mapping keys to short labels`);
    else {
      labels = v.labels;
      for (const [k, label] of Object.entries(labels)) {
        if (!ids.some((nid) => (tree.nodes[nid].keys || []).includes(k))) err.push(`${id}.labels: key ${JSON.stringify(k)} is not in the tree`);
        if (!str(label, 12)) err.push(`${id}.labels[${JSON.stringify(k)}]: expected a label of 1..12 chars`);
      }
    }
  }
  // Geometry: every node must sit inside the SVG viewBox, leaves on one row.
  const lay = layoutBTree(tree, { ghost: !!v.ghost, cw: treeCw(labels) });
  if (!lay.empty) {
    for (const [nid, p] of Object.entries(lay.positions)) {
      if (p.x < -0.01 || p.y < -0.01 || p.x + p.w > lay.width + 0.01 || p.y + p.h > lay.height + 0.01) err.push(`${id}: node ${nid} out of bounds (${p.x},${p.y},${p.w}) in ${lay.width}x${lay.height}`);
    }
    const levels = new Set(lay.leaves.map((nid) => lay.positions[nid].level));
    if (levels.size !== 1) err.push(`${id}: leaves are not all on the same level`);
    for (let i = 1; i < lay.leaves.length; i++) {
      const a = lay.positions[lay.leaves[i - 1]];
      const b = lay.positions[lay.leaves[i]];
      if (!(a.cx < b.cx)) err.push(`${id}: leaves not ordered left to right`);
    }
  }
  return err;
}

function validateTimeline(v, id) {
  const err = [];
  inRange(err, `${id}.units`, v.units, 1, 16);
  const span = v.units;
  const txns = v.txns || [];
  if (!Array.isArray(txns) || txns.length > 5) { err.push(`${id}.txns: 0..5 entries`); return err; }
  txns.forEach((t, i) => {
    const w = `${id}.txns[${i}]`;
    checkLabel(err, `${w}.label`, t && t.label, 12);
    inRange(err, `${w}.start`, t && t.start, 0, span);
    inRange(err, `${w}.end`, t && t.end, 0, span);
    if (t && t.start >= t.end) err.push(`${w}: start must be < end`);
    checkTone(err, w, t && t.tone);
    if (t && t.note !== undefined) checkLabel(err, `${w}.note`, t.note, 30);
  });
  const markers = v.markers || [];
  if (!Array.isArray(markers) || markers.length > 3) { err.push(`${id}.markers: 0..3 entries`); return err; }
  markers.forEach((m, i) => {
    inRange(err, `${id}.markers[${i}].at`, m && m.at, 0, span);
    checkLabel(err, `${id}.markers[${i}].label`, m && m.label, 34);
    checkTone(err, `${id}.markers[${i}]`, m && m.tone);
  });
  if (v.vacuum !== undefined) {
    inRange(err, `${id}.vacuum.at`, v.vacuum && v.vacuum.at, 0, span);
    checkLabel(err, `${id}.vacuum.label`, v.vacuum && v.vacuum.label, 34);
  }
  if (v.pointer !== undefined) {
    inRange(err, `${id}.pointer.at`, v.pointer && v.pointer.at, 0, span);
    checkLabel(err, `${id}.pointer.label`, v.pointer && v.pointer.label, 34);
  }
  const versions = v.versions || [];
  if (!Array.isArray(versions) || versions.length > 6) { err.push(`${id}.versions: 0..6 entries`); return err; }
  versions.forEach((ver, i) => {
    const w = `${id}.versions[${i}]`;
    checkLabel(err, `${w}.label`, ver && ver.label, 30);
    if (!ver || typeof ver.xmin !== 'string' || ver.xmin.length > 10 || typeof ver.xmax !== 'string' || ver.xmax.length > 10) err.push(`${w}: xmin/xmax must be short strings`);
    if (!VERSION_STATES.includes(ver && ver.state)) err.push(`${w}: bad state "${ver && ver.state}"`);
  });
  return err;
}

// ---- validators for the module 05 kinds ------------------------------------

function validateDocument(v, id) {
  const err = [];
  if (!plainObj(v.doc)) { err.push(`${id}: doc must be a plain object`); return err; }
  if (v.title !== undefined) checkLabel(err, `${id}.title`, v.title, 40);
  let count = 0;
  let maxDepth = 0;
  const walk = (value, path, depth) => {
    count++;
    maxDepth = Math.max(maxDepth, depth);
    if (depth > 4) { err.push(`${id}: doc nested deeper than 4 levels at ${path}`); return; }
    if (Array.isArray(value)) {
      if (value.length < 1 || value.length > 5) err.push(`${id}: array ${path} must hold 1..5 items`);
      value.forEach((x, i) => walk(x, `${path}.${i}`, depth + 1));
    } else if (plainObj(value)) {
      const keys = Object.keys(value);
      if (keys.length < 1 || keys.length > 8) err.push(`${id}: object ${path} must hold 1..8 fields`);
      keys.forEach((k) => {
        if (k.length > 18) err.push(`${id}: key "${k}" too long`);
        walk(value[k], `${path}.${k}`, depth + 1);
      });
    } else if (typeof value === 'string') {
      if (value.length > 48) err.push(`${id}: string value at ${path} too long (max 48)`);
    } else if (typeof value !== 'number' && typeof value !== 'boolean' && value !== null) {
      err.push(`${id}: unsupported value at ${path}`);
    }
  };
  for (const k of Object.keys(v.doc)) {
    if (k.length > 18) err.push(`${id}: key "${k}" too long`);
    walk(v.doc[k], k, 1);
  }
  if (count > 28) err.push(`${id}: document has ${count} nodes (max 28)`);
  if (maxDepth + 1 > 4) err.push(`${id}: document nested too deep`);
  if (v.marks !== undefined) {
    if (!Array.isArray(v.marks) || v.marks.length > 5) err.push(`${id}.marks: 0..5 entries`);
    else v.marks.forEach((m, i) => {
      const w = `${id}.marks[${i}]`;
      if (!m || typeof m.path !== 'string' || !m.path) { err.push(`${w}: path missing`); return; }
      if (!docLookup(v.doc, m.path).found) err.push(`${w}: path "${m.path}" does not exist in the document`);
      if (!DOC_TONES.includes(m.tone)) err.push(`${w}: bad tone "${m.tone}"`);
      if (m.note !== undefined) checkLabel(err, `${w}.note`, m.note, 26);
    });
  }
  return err;
}

function validateRing(v, id) {
  const err = [];
  if (!Array.isArray(v.nodes) || v.nodes.length < 3 || v.nodes.length > 6) { err.push(`${id}: nodes must hold 3..6 entries`); return err; }
  const ids = v.nodes.map((n) => (n && n.id) || '');
  v.nodes.forEach((n, i) => {
    if (!n || !str(n.id, 6)) err.push(`${id}.nodes[${i}].id: short id expected`);
    if (n && n.sub !== undefined) checkLabel(err, `${id}.nodes[${i}].sub`, n.sub, 14);
  });
  if (new Set(ids).size !== ids.length) err.push(`${id}: duplicate node ids`);
  if (!ids.includes(v.active)) err.push(`${id}.active: must name one of the ring nodes`);
  if (v.copies !== undefined) {
    if (!Array.isArray(v.copies) || v.copies.length > 3) err.push(`${id}.copies: 0..3 node ids`);
    else v.copies.forEach((c) => { if (!ids.includes(c)) err.push(`${id}.copies: unknown node "${c}"`); if (c === v.active) err.push(`${id}.copies: must not repeat the primary`); });
  }
  if (!plainObj(v.center)) err.push(`${id}.center: missing`);
  else {
    if (v.center.top !== undefined) checkLabel(err, `${id}.center.top`, v.center.top, 26);
    checkLabel(err, `${id}.center.main`, v.center.main, 20);
    if (v.center.bottom !== undefined) checkLabel(err, `${id}.center.bottom`, v.center.bottom, 24);
  }
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateLsm(v, id) {
  const err = [];
  const mem = v.mem;
  if (!plainObj(mem)) err.push(`${id}.mem: missing`);
  else {
    if (!Array.isArray(mem.keys) || mem.keys.length < 1 || mem.keys.length > 8) err.push(`${id}.mem.keys: 1..8 short keys`);
    else mem.keys.forEach((k, i) => { if (String(k).length < 1 || String(k).length > 4) err.push(`${id}.mem.keys[${i}]: max 4 chars`); });
    if (mem.state !== undefined && !['active', 'dim', 'idle'].includes(mem.state)) err.push(`${id}.mem.state: bad state`);
    if (mem.note !== undefined) checkLabel(err, `${id}.mem.note`, mem.note, 28);
  }
  if (!Array.isArray(v.levels) || v.levels.length < 1 || v.levels.length > 4) { err.push(`${id}.levels: 1..4 levels`); return err; }
  v.levels.forEach((lv, i) => {
    const w = `${id}.levels[${i}]`;
    if (!lv || !str(lv.name, 6)) err.push(`${w}.name: short name expected`);
    if (lv && lv.note !== undefined) checkLabel(err, `${w}.note`, lv.note, 26);
    if (!lv || !Array.isArray(lv.runs) || lv.runs.length < 1 || lv.runs.length > 4) { err.push(`${w}.runs: 1..4 runs`); return; }
    lv.runs.forEach((r, j) => {
      const rw = `${w}.runs[${j}]`;
      checkLabel(err, `${rw}.range`, r && r.range, 10);
      if (r && r.state !== undefined && !['idle', 'active', 'merge', 'dim'].includes(r.state)) err.push(`${rw}: bad state "${r.state}"`);
      if (r && r.note !== undefined) checkLabel(err, `${rw}.note`, r.note, 16);
    });
    if (i > 0 && lv.flow !== undefined && lv.flow !== '' && typeof lv.flow !== 'string') err.push(`${w}.flow: string expected`);
  });
  if (v.flush !== undefined) { if (!plainObj(v.flush)) err.push(`${id}.flush: object expected`); else if (v.flush.label !== undefined) checkLabel(err, `${id}.flush.label`, v.flush.label, 30); }
  if (v.compaction !== undefined) {
    if (!inRangeSoft(v.compaction.after, 0, Math.max(0, v.levels.length - 2))) err.push(`${id}.compaction.after: must index a level that has a next level`);
    if (v.compaction.label !== undefined) checkLabel(err, `${id}.compaction.label`, v.compaction.label, 56);
  }
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateColumnstore(v, id) {
  const err = [];
  if (!Array.isArray(v.columns) || v.columns.length < 2 || v.columns.length > 5) { err.push(`${id}.columns: 2..5 columns`); return err; }
  let len = null;
  const names = [];
  v.columns.forEach((c, i) => {
    const w = `${id}.columns[${i}]`;
    if (!c || !str(c.name, 10)) { err.push(`${w}.name: short name expected`); return; }
    names.push(c.name);
    if (!Array.isArray(c.values) || c.values.length < 2 || c.values.length > 5) { err.push(`${w}.values: 2..5 values`); return; }
    if (len === null) len = c.values.length; else if (c.values.length !== len) err.push(`${w}.values: every column must hold the same number of values`);
    c.values.forEach((x, j) => {
      if (typeof x !== 'string' && typeof x !== 'number') err.push(`${w}.values[${j}]: string or number expected`);
      else if (String(x).length > 10) err.push(`${w}.values[${j}]: max 10 chars`);
    });
  });
  if (new Set(names).size !== names.length) err.push(`${id}: duplicate column names`);
  if (!Array.isArray(v.highlight) || v.highlight.length < 1 || v.highlight.length >= names.length) err.push(`${id}.highlight: 1..${Math.max(1, names.length - 1)} column names`);
  else v.highlight.forEach((h) => { if (!names.includes(h)) err.push(`${id}.highlight: unknown column "${h}"`); });
  if (v.rowNote !== undefined) checkLabel(err, `${id}.rowNote`, v.rowNote, 90);
  if (v.colNote !== undefined) checkLabel(err, `${id}.colNote`, v.colNote, 90);
  return err;
}

function validateKv(v, id) {
  const err = [];
  if (!Array.isArray(v.slots) || (v.slots.length !== 4 && v.slots.length !== 8)) { err.push(`${id}.slots: exactly 4 or 8 slots`); return err; }
  let filled = 0;
  v.slots.forEach((sl, i) => {
    if (sl === null) return;
    const w = `${id}.slots[${i}]`;
    if (!plainObj(sl)) { err.push(`${w}: entry or null expected`); return; }
    filled++;
    checkLabel(err, `${w}.k`, sl.k, 18);
    checkLabel(err, `${w}.v`, sl.v, 22);
    if (sl.ttl !== undefined) checkLabel(err, `${w}.ttl`, sl.ttl, 16);
    if (sl.state !== undefined && !['idle', 'active', 'warn', 'dim'].includes(sl.state)) err.push(`${w}: bad state "${sl.state}"`);
  });
  if (filled < 1) err.push(`${id}: at least one slot must hold an entry`);
  if (v.op !== undefined) {
    if (!plainObj(v.op)) err.push(`${id}.op: object expected`);
    else {
      checkLabel(err, `${id}.op.verb`, v.op.verb, 8);
      checkLabel(err, `${id}.op.key`, v.op.key, 22);
      if (v.op.route !== undefined) checkLabel(err, `${id}.op.route`, v.op.route, 30);
      if (v.op.result !== undefined) checkLabel(err, `${id}.op.result`, v.op.result, 30);
      checkTone(err, `${id}.op`, v.op.tone);
    }
  }
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateDecision(v, id) {
  const err = [];
  if (!Array.isArray(v.rows) || v.rows.length < 2 || v.rows.length > 6) { err.push(`${id}.rows: 2..6 rows`); return err; }
  v.rows.forEach((r, i) => {
    const w = `${id}.rows[${i}]`;
    if (!plainObj(r)) { err.push(`${w}: object expected`); return; }
    checkLabel(err, `${w}.need`, r.need, 80);
    checkLabel(err, `${w}.pick`, r.pick, 34);
    checkLabel(err, `${w}.why`, r.why, 96);
    checkTone(err, w, r.tone);
  });
  return err;
}

// ---- validators for the module 04 kinds ------------------------------------

function checkChipsSoft(err, id, counters, max = 4) {
  if (counters === undefined) return;
  if (!Array.isArray(counters) || counters.length > max) { err.push(`${id}.counters: 0..${max} entries`); return; }
  counters.forEach((c, i) => {
    const w = `${id}.counters[${i}]`;
    checkLabel(err, `${w}.label`, c && c.label, 24);
    if (!c || (typeof c.value !== 'string' && typeof c.value !== 'number') || String(c.value).length === 0 || String(c.value).length > 40) err.push(`${w}.value: short string or number expected`);
    checkTone(err, w, c && c.tone);
  });
}

function validateSqlbox(v, id) {
  const err = [];
  if (!Array.isArray(v.lines) || v.lines.length < 1 || v.lines.length > 12) { err.push(`${id}: lines must hold 1..12 entries`); return err; }
  const clauses = new Set();
  v.lines.forEach((ln, i) => {
    const w = `${id}.lines[${i}]`;
    if (!plainObj(ln) || !str(ln.code, 80)) { err.push(`${w}.code: expected 1..80 chars`); return; }
    if (/[\r\n]/.test(ln.code)) err.push(`${w}.code: must be a single line`);
    if (ln.clause !== undefined) {
      if (!str(ln.clause, 16)) err.push(`${w}.clause: short label expected`);
      else clauses.add(ln.clause);
    }
  });
  if (v.active !== undefined) {
    if (!Array.isArray(v.active) || v.active.length > 5) err.push(`${id}.active: 0..5 clause names`);
    else v.active.forEach((c) => { if (!clauses.has(c)) err.push(`${id}.active: no line has clause "${c}"`); });
  }
  if (v.head !== undefined) checkLabel(err, `${id}.head`, v.head, 30);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validatePipeline(v, id) {
  const err = [];
  if (!Array.isArray(v.stages) || v.stages.length < 2 || v.stages.length > 8) { err.push(`${id}: stages must hold 2..8 entries`); return err; }
  v.stages.forEach((s, i) => {
    const w = `${id}.stages[${i}]`;
    if (!plainObj(s)) { err.push(`${w}: object expected`); return; }
    if (!hasIcon(s.icon)) err.push(`${w}.icon: unknown icon "${s.icon}"`);
    checkLabel(err, `${w}.label`, s.label, 18);
    if (s.sub !== undefined) checkLabel(err, `${w}.sub`, s.sub, 22);
    if (s.state !== undefined && !PIPELINE_STATES.includes(s.state)) err.push(`${w}: bad state "${s.state}"`);
  });
  if (v.token !== undefined) {
    if (!plainObj(v.token)) err.push(`${id}.token: object expected`);
    else {
      inRange(err, `${id}.token.at`, v.token.at, 0, v.stages.length - 1);
      checkLabel(err, `${id}.token.label`, v.token.label, 18);
    }
  }
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validatePlantree(v, id) {
  const err = [];
  if (!Array.isArray(v.nodes) || v.nodes.length < 1 || v.nodes.length > 8) { err.push(`${id}: nodes must hold 1..8 entries`); return err; }
  const depths = [];
  const chain = [];
  v.nodes.forEach((n, i) => {
    const w = `${id}.nodes[${i}]`;
    if (!plainObj(n)) { err.push(`${w}: object expected`); depths[i] = 0; return; }
    checkLabel(err, `${w}.op`, n.op, 30);
    for (const f of ['on', 'cond', 'est', 'act', 'loops', 'cost', 'batches', 'note']) {
      if (n[f] !== undefined && (typeof n[f] !== 'string' && typeof n[f] !== 'number')) err.push(`${w}.${f}: must be a string or number`);
    }
    if (typeof n.cond === 'string' && n.cond.length > 72) err.push(`${w}.cond: max 72 chars`);
    if (typeof n.note === 'string' && n.note.length > 34) err.push(`${w}.note: max 34 chars`);
    checkTone(err, w, n.tone);
    if (n.icon !== undefined && !hasIcon(n.icon)) err.push(`${w}.icon: unknown icon "${n.icon}"`);
    if (n.highlight !== undefined && typeof n.highlight !== 'boolean') err.push(`${w}.highlight: boolean expected`);
    if (i === 0) {
      if (n.p !== undefined && n.p !== null) err.push(`${w}.p: the root must not have a parent`);
      depths[0] = 0;
      chain.length = 0;
      chain.push(0);
      return;
    }
    if (!isInt(n.p) || n.p < 0 || n.p >= i) {
      err.push(`${w}.p: expected a parent index before this node`);
      depths[i] = 0;
      chain.length = 0;
      chain.push(i);
      return;
    }
    depths[i] = depths[n.p] + 1;
    if (depths[i] > 3) err.push(`${w}: tree deeper than 3 levels`);
    while (chain.length && depths[chain[chain.length - 1]] >= depths[i]) chain.pop();
    if (chain[chain.length - 1] !== n.p) err.push(`${w}.p: nodes must be listed parent-first (pre-order)`);
    chain.push(i);
  });
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateFiltergate(v, id) {
  const err = [];
  if (!Array.isArray(v.rows) || v.rows.length < 1 || v.rows.length > 8) { err.push(`${id}: rows must hold 1..8 entries`); return err; }
  v.rows.forEach((r, i) => {
    const w = `${id}.rows[${i}]`;
    if (!plainObj(r)) { err.push(`${w}: object expected`); return; }
    checkLabel(err, `${w}.k`, r.k, 44);
    if (!FG_VERDICTS.includes(r.verdict)) err.push(`${w}.verdict: must be "pass" or "drop"`);
    if (r.tests !== undefined) {
      if (!Array.isArray(r.tests) || r.tests.length > 3) err.push(`${w}.tests: 0..3 entries`);
      else r.tests.forEach((t, j) => {
        if (!plainObj(t) || typeof t.ok !== 'boolean') err.push(`${w}.tests[${j}]: {ok, text} expected`);
        else checkLabel(err, `${w}.tests[${j}].text`, t.text, 28);
      });
    }
    if (r.out !== undefined) checkLabel(err, `${w}.out`, r.out, 20);
  });
  if (v.preds !== undefined) {
    if (!Array.isArray(v.preds) || v.preds.length < 1 || v.preds.length > 3) err.push(`${id}.preds: 1..3 predicate strings`);
    else v.preds.forEach((p, i) => checkLabel(err, `${id}.preds[${i}]`, p, 44));
  }
  checkChipsSoft(err, id, v.counters, 4);
  if (v.title !== undefined) checkLabel(err, `${id}.title`, v.title, 40);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateHeappage(v, id) {
  const err = [];
  checkLabel(err, `${id}.page`, String(v.page ?? ''), 6);
  if (v.state !== undefined && !HP_STATES.includes(v.state)) err.push(`${id}.state: bad state "${v.state}"`);
  if (!Array.isArray(v.slots) || v.slots.length < 1 || v.slots.length > 12) { err.push(`${id}: slots must hold 1..12 entries`); return err; }
  v.slots.forEach((s, i) => {
    const w = `${id}.slots[${i}]`;
    if (!plainObj(s)) { err.push(`${w}: object expected`); return; }
    checkLabel(err, `${w}.fields`, s.fields, 70);
    if (s.tid !== undefined) checkLabel(err, `${w}.tid`, String(s.tid), 10);
    if (s.state !== undefined && !HP_STATES.includes(s.state)) err.push(`${w}: bad state "${s.state}"`);
    if (s.tag !== undefined) checkLabel(err, `${w}.tag`, s.tag, 12);
  });
  if (v.pointer !== undefined) {
    if (!plainObj(v.pointer)) err.push(`${id}.pointer: object expected`);
    else {
      inRange(err, `${id}.pointer.at`, v.pointer.at, 0, v.slots.length - 1);
      checkLabel(err, `${id}.pointer.label`, v.pointer.label, 40);
      checkTone(err, `${id}.pointer`, v.pointer.tone);
    }
  }
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateTidmap(v, id) {
  const err = [];
  if (v.lookup !== undefined) {
    const l = v.lookup;
    if (!plainObj(l)) err.push(`${id}.lookup: object expected`);
    else {
      checkLabel(err, `${id}.lookup.tid`, String(l.tid ?? ''), 10);
      checkLabel(err, `${id}.lookup.page`, String(l.page ?? ''), 6);
      checkLabel(err, `${id}.lookup.frame`, String(l.frame ?? ''), 12);
      checkLabel(err, `${id}.lookup.disk`, String(l.disk ?? ''), 24);
      if (!['miss', 'hit'].includes(l.state)) err.push(`${id}.lookup.state: must be "miss" or "hit"`);
    }
  }
  if (!Array.isArray(v.pages) || v.pages.length < 1 || v.pages.length > 3) { err.push(`${id}: pages must hold 1..3 entries`); return err; }
  v.pages.forEach((p, i) => {
    const w = `${id}.pages[${i}]`;
    if (!plainObj(p)) { err.push(`${w}: object expected`); return; }
    checkLabel(err, `${w}.n`, String(p.n ?? ''), 6);
    const slots = isInt(p.slots) ? p.slots : 8;
    if (p.slots !== undefined) inRange(err, `${w}.slots`, p.slots, 4, 16);
    if (p.slot !== undefined) inRange(err, `${w}.slot`, p.slot, 1, slots);
    if (!Array.isArray(p.tids) || p.tids.length < 1 || p.tids.length > 3) err.push(`${w}.tids: 1..3 entries`);
    else p.tids.forEach((t, j) => {
      if (!plainObj(t)) { err.push(`${w}.tids[${j}]: {label, state} expected`); return; }
      checkLabel(err, `${w}.tids[${j}].label`, String(t.label ?? ''), 10);
      if (t.state !== undefined && !TID_STATES.includes(t.state)) err.push(`${w}.tids[${j}]: bad state "${t.state}"`);
    });
    if (p.fetch !== undefined) checkLabel(err, `${w}.fetch`, p.fetch, 16);
    if (p.note !== undefined) checkLabel(err, `${w}.note`, p.note, 44);
  });
  checkChipsSoft(err, id, v.counters, 4);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateSargable(v, id) {
  const err = [];
  if (!Array.isArray(v.panels) || v.panels.length !== 2) { err.push(`${id}: panels must hold exactly 2 entries`); return err; }
  v.panels.forEach((p, i) => {
    const w = `${id}.panels[${i}]`;
    if (!plainObj(p)) { err.push(`${w}: object expected`); return; }
    if (!['good', 'bad'].includes(p.tone)) err.push(`${w}.tone: must be "good" or "bad"`);
    if (!hasIcon(p.icon)) err.push(`${w}.icon: unknown icon "${p.icon}"`);
    checkLabel(err, `${w}.verdict`, p.verdict, 12);
    checkLabel(err, `${w}.title`, p.title, 48);
    if (!Array.isArray(p.examples) || p.examples.length < 1 || p.examples.length > 3) err.push(`${w}.examples: 1..3 entries`);
    else p.examples.forEach((e, j) => {
      if (!plainObj(e) || typeof e.ok !== 'boolean') err.push(`${w}.examples[${j}]: {code, ok} expected`);
      else checkLabel(err, `${w}.examples[${j}].code`, e.code, 36);
    });
    if (!Array.isArray(p.plan) || p.plan.length < 1 || p.plan.length > 2) err.push(`${w}.plan: 1..2 entries`);
    else p.plan.forEach((n, j) => {
      if (!plainObj(n)) { err.push(`${w}.plan[${j}]: object expected`); return; }
      checkLabel(err, `${w}.plan[${j}].op`, n.op, 22);
      if (n.cond !== undefined) checkLabel(err, `${w}.plan[${j}].cond`, n.cond, 48);
      checkTone(err, `${w}.plan[${j}]`, n.tone);
    });
    if (p.note !== undefined) checkLabel(err, `${w}.note`, p.note, 60);
  });
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateStatsbars(v, id) {
  const err = [];
  if (!Array.isArray(v.bars) || v.bars.length < 1 || v.bars.length > 6) { err.push(`${id}: bars must hold 1..6 entries`); return err; }
  v.bars.forEach((b, i) => {
    const w = `${id}.bars[${i}]`;
    if (!plainObj(b)) { err.push(`${w}: object expected`); return; }
    checkLabel(err, `${w}.label`, b.label, 26);
    if (!isNum(b.value) || b.value <= 0) err.push(`${w}.value: positive number expected`);
    if (b.display !== undefined && !str(String(b.display), 24)) err.push(`${w}.display: short string expected`);
    if (b.note !== undefined) checkLabel(err, `${w}.note`, b.note, 30);
    checkTone(err, w, b.tone);
  });
  if (v.scale !== undefined && !['log', 'linear'].includes(v.scale)) err.push(`${id}.scale: "log" or "linear"`);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateJoinways(v, id) {
  const err = [];
  if (!Array.isArray(v.ways) || v.ways.length !== 3) { err.push(`${id}: ways must hold exactly 3 entries`); return err; }
  v.ways.forEach((w, i) => {
    const p = `${id}.ways[${i}]`;
    if (!plainObj(w)) { err.push(`${p}: object expected`); return; }
    if (!hasIcon(w.icon)) err.push(`${p}.icon: unknown icon "${w.icon}"`);
    checkLabel(err, `${p}.name`, w.name, 18);
    checkLabel(err, `${p}.tagline`, w.tagline, 40);
    checkLabel(err, `${p}.cost`, w.cost, 20);
    if (w.state !== undefined && !JOINWAY_STATES.includes(w.state)) err.push(`${p}: bad state "${w.state}"`);
    checkTone(err, p, w.tone);
  });
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateNlj(v, id) {
  const err = [];
  const side = (s, key, maxRows, rowMax) => {
    const w = `${id}.${key}`;
    if (!plainObj(s)) { err.push(`${w}: missing`); return; }
    checkLabel(err, `${w}.title`, s.title, 40);
    if (!Array.isArray(s.rows) || s.rows.length < 1 || s.rows.length > maxRows) { err.push(`${w}.rows: 1..${maxRows} entries`); return; }
    s.rows.forEach((r, i) => checkLabel(err, `${w}.rows[${i}]`, r, rowMax));
    if (s.active !== undefined && s.active !== null) inRange(err, `${w}.active`, s.active, 0, s.rows.length - 1);
    if (s.note !== undefined) checkLabel(err, `${w}.note`, s.note, 44);
  };
  side(v.outer, 'outer', 5, 34);
  side(v.inner, 'inner', 5, 30);
  if (!plainObj(v.probe)) err.push(`${id}.probe: missing`);
  else {
    checkLabel(err, `${id}.probe.label`, v.probe.label, 48);
    if (v.probe.icon !== undefined && !hasIcon(v.probe.icon)) err.push(`${id}.probe.icon: unknown icon "${v.probe.icon}"`);
  }
  if (!plainObj(v.out)) err.push(`${id}.out: missing`);
  else {
    checkLabel(err, `${id}.out.title`, v.out.title, 24);
    if (!Array.isArray(v.out.items) || v.out.items.length < 1 || v.out.items.length > 5) err.push(`${id}.out.items: 1..5 entries`);
    else v.out.items.forEach((x, i) => checkLabel(err, `${id}.out.items[${i}]`, x, 18));
  }
  checkChipsSoft(err, id, v.counters, 4);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateJoinflow(v, id) {
  const err = [];
  const stream = (s, key) => {
    const w = `${id}.${key}`;
    if (!plainObj(s)) { err.push(`${w}: missing`); return; }
    checkLabel(err, `${w}.title`, s.title, 34);
    if (s.count !== undefined) checkLabel(err, `${w}.count`, String(s.count), 16);
    if (!Array.isArray(s.rows) || s.rows.length < 1 || s.rows.length > 5) { err.push(`${w}.rows: 1..5 entries`); return; }
    s.rows.forEach((r, i) => checkLabel(err, `${w}.rows[${i}]`, r, 24));
    if (s.active !== undefined && s.active !== null) inRange(err, `${w}.active`, s.active, 0, s.rows.length - 1);
  };
  stream(v.build, 'build');
  stream(v.probe, 'probe');
  if (!Array.isArray(v.buckets) || v.buckets.length < 1 || v.buckets.length > 6) err.push(`${id}.buckets: 1..6 entries`);
  else v.buckets.forEach((b, i) => {
    const w = `${id}.buckets[${i}]`;
    if (!plainObj(b)) { err.push(`${w}: object expected`); return; }
    checkLabel(err, `${w}.k`, String(b.k), 5);
    if (!Array.isArray(b.items) || b.items.length > 3) err.push(`${w}.items: 0..3 entries`);
    else b.items.forEach((x, j) => checkLabel(err, `${w}.items[${j}]`, x, 16));
    if (b.state !== undefined && !BUCKET_STATES.includes(b.state)) err.push(`${w}: bad state "${b.state}"`);
  });
  if (v.bucketsTitle !== undefined) checkLabel(err, `${id}.bucketsTitle`, v.bucketsTitle, 34);
  if (!plainObj(v.out)) err.push(`${id}.out: missing`);
  else {
    checkLabel(err, `${id}.out.title`, v.out.title, 24);
    if (!Array.isArray(v.out.items) || v.out.items.length > 6) err.push(`${id}.out.items: 0..6 entries`);
    else v.out.items.forEach((x, i) => checkLabel(err, `${id}.out.items[${i}]`, x, 18));
  }
  if (v.mem !== undefined) {
    const m = v.mem;
    if (!plainObj(m)) err.push(`${id}.mem: object expected`);
    else {
      if (m.label !== undefined) checkLabel(err, `${id}.mem.label`, m.label, 24);
      if (m.note !== undefined) checkLabel(err, `${id}.mem.note`, m.note, 44);
      inRange(err, `${id}.mem.fill`, m.fill, 0, 100);
      if (!['ok', 'spill'].includes(m.state)) err.push(`${id}.mem.state: "ok" or "spill"`);
    }
  }
  checkChipsSoft(err, id, v.counters, 4);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function validateMergejoin(v, id) {
  const err = [];
  const lane = (s, key) => {
    const w = `${id}.${key}`;
    if (!plainObj(s)) { err.push(`${w}: missing`); return; }
    checkLabel(err, `${w}.title`, s.title, 40);
    if (!Array.isArray(s.cells) || s.cells.length < 2 || s.cells.length > 8) { err.push(`${w}.cells: 2..8 entries`); return; }
    s.cells.forEach((c, i) => checkLabel(err, `${w}.cells[${i}]`, String(c), 6));
    inRange(err, `${w}.active`, s.active, 0, s.cells.length - 1);
  };
  lane(v.left, 'left');
  lane(v.right, 'right');
  if (v.inputs !== undefined) {
    if (!Array.isArray(v.inputs) || v.inputs.length > 2) err.push(`${id}.inputs: 0..2 entries`);
    else v.inputs.forEach((c, i) => {
      if (!plainObj(c)) { err.push(`${id}.inputs[${i}]: object expected`); return; }
      checkLabel(err, `${id}.inputs[${i}].label`, c.label, 44);
      checkTone(err, `${id}.inputs[${i}]`, c.tone);
    });
  }
  if (v.compare !== undefined) checkLabel(err, `${id}.compare`, v.compare, 52);
  if (!plainObj(v.out)) err.push(`${id}.out: missing`);
  else {
    checkLabel(err, `${id}.out.title`, v.out.title, 24);
    if (!Array.isArray(v.out.items) || v.out.items.length > 6) err.push(`${id}.out.items: 0..6 entries`);
    else v.out.items.forEach((x, i) => checkLabel(err, `${id}.out.items[${i}]`, x, 18));
  }
  checkChipsSoft(err, id, v.counters, 4);
  if (v.note !== undefined) checkLabel(err, `${id}.note`, v.note, 120);
  return err;
}

function inRangeSoft(n, lo, hi) { return isInt(n) && n >= lo && n <= hi; }

function validateAnnotation(v, id) {
  const err = [];
  if (!Array.isArray(v.notes) || v.notes.length < 1 || v.notes.length > 4) { err.push(`${id}: notes must hold 1..4 entries`); return err; }
  v.notes.forEach((n, i) => {
    checkLabel(err, `${id}.notes[${i}].text`, n && n.text, 84);
    checkTone(err, `${id}.notes[${i}]`, n && n.tone);
  });
  return err;
}
