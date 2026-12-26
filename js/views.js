// js/views.js — declarative diagram renderers (pure string building, no DOM).
//
// A lesson step lists `views: [{ kind, id, ...props }]`. Each kind registered
// here turns that plain data into HTML/SVG markup. The browser layer
// (app.js / playground.js) mounts the markup and diffs views between steps;
// tests/validate-data.mjs imports validateView() so bad data is caught before
// it ever reaches a browser. An unknown kind renders nothing and logs an error.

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
  const { CW, PAD, NODE_H, GAP, VGAP, MT, MB, MX } = BT;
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

export function describeTree(tree) {
  if (!tree || !tree.rootId || !tree.nodes || !tree.nodes[tree.rootId]) return 'Empty B+ tree';
  const nodes = tree.nodes;
  const leaves = Array.isArray(tree.leaves) && tree.leaves.length ? tree.leaves : Object.values(nodes).filter((n) => n.leaf).map((n) => n.id);
  const leafText = leaves.map((id) => '[' + (nodes[id].keys || []).join(', ') + ']').join(' ');
  const depth = tree.depth || 1;
  return `B+ tree with ${tree.size ?? 0} keys in ${depth} level${depth === 1 ? '' : 's'}. Leaves from left to right: ${leafText}.`;
}

const fmtKey = (k) => {
  const s = String(k);
  return s.length > 5 ? s.slice(0, 4) + '…' : s;
};

function renderBTree(v) {
  const { CW, CH, PAD, NODE_H } = BT;
  const tree = v.tree;
  const lay = layoutBTree(tree, { ghost: !!v.ghost });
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
      cells += `<g class="bt-cell${t ? ' tone-' + t : ''}" data-key="${esc(k)}"><rect x="${x}" y="${y}" width="${CW}" height="${CH}" rx="4"/><text x="${x + CW / 2}" y="${y + CH / 2 + 0.5}" text-anchor="middle" dominant-baseline="central">${esc(fmtKey(k))}</text></g>`;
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
      <svg class="bt-svg" viewBox="0 0 ${W} ${H}" style="width:100%;max-width:${W}px;height:auto" role="img" aria-label="${esc(describeTree(tree))}">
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
  return `<div class="v-table" style="--tcols:${Math.max(1, cols.length)}"><div class="tb-row tb-headrow">${head}</div>${body}${ptr}</div>`;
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
  if (!Array.isArray(v.rows) || v.rows.length < 1 || v.rows.length > 8) { err.push(`${id}: rows must hold 1..8 entries`); return err; }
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
  // Geometry: every node must sit inside the SVG viewBox, leaves on one row.
  const lay = layoutBTree(tree, { ghost: !!v.ghost });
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
