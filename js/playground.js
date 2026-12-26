// js/playground.js — interactive B+ tree playground. Renders the same btree view
// used by the lessons, driven by the pure model in btree.js.
import { BTree } from './btree.js';
import { renderView, describeTree } from './views.js';

const MAX_KEYS = 24; // demo cap: keeps the tree legible and the page fast
const KEY_MIN = 0;
const KEY_MAX = 999;

const wait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

export function mountPlayground(root) {
  let order = 3;
  let speed = 1;
  let tree = new BTree(order);
  let generation = 0;
  let chain = Promise.resolve();

  root.innerHTML = `
    <header class="page-top">
      <p class="eyebrow">Practice · Interactive</p>
      <h1 class="page-title" id="pgTitle" tabindex="-1">B+ tree playground</h1>
      <p class="page-sub">Insert keys one at a time, watch leaves split and the tree grow upward, then search for a key and count the pages the walk touches. It is the same B+ tree model the lessons use, with a small capacity (3 or 4 keys per node) so the shape stays visible.</p>
    </header>
    <div class="pg-grid">
      <section class="pg-card" aria-label="B+ tree visualization">
        <div class="stage-toolbar">
          <span class="stage-tag"><span class="stage-dot" aria-hidden="true"></span>Live tree</span>
          <div class="stage-tools">
            <label class="sr-only" for="pgSpeed">Animation speed</label>
            <select id="pgSpeed" class="pg-select" style="height:30px;font-size:12px;padding:0 6px;flex:none;width:auto">
              <option value="0.5">0.5× speed</option>
              <option value="1" selected>1× speed</option>
              <option value="2">2× speed</option>
            </select>
          </div>
        </div>
        <div class="stage pg-stage">
          <div class="stage-views" id="pgViews"></div>
        </div>
        <div class="pg-stats" id="pgStats" aria-label="Tree statistics"></div>
        <div class="pg-log-wrap">
          <div class="pg-log-title" id="pgLogTitle">Event log</div>
          <div class="pg-log" id="pgLog" role="log" aria-live="polite" aria-labelledby="pgLogTitle"></div>
        </div>
      </section>

      <aside class="pg-panel" aria-label="Tree controls">
        <div class="pg-group">
          <span class="pg-label" id="pgOrderLabel">Keys per node</span>
          <div class="pg-btn-row" role="group" aria-labelledby="pgOrderLabel">
            <button type="button" class="btn btn-soft pg-order" data-order="3" aria-pressed="true">Order 3</button>
            <button type="button" class="btn btn-soft pg-order" data-order="4" aria-pressed="false">Order 4</button>
          </div>
        </div>
        <div class="pg-group">
          <label class="pg-label" for="pgKey">Insert or search a key (0–999)</label>
          <div class="pg-field">
            <input id="pgKey" class="pg-input" type="number" inputmode="numeric" min="0" max="999" step="1" placeholder="42" value="42" autocomplete="off">
            <button type="button" class="btn btn-primary" id="pgInsert">Insert</button>
            <button type="button" class="btn btn-soft" id="pgSearch">Search</button>
          </div>
        </div>
        <div class="pg-group">
          <span class="pg-label" id="pgBulkLabel">Bulk actions</span>
          <div class="pg-btn-row" role="group" aria-labelledby="pgBulkLabel">
            <button type="button" class="btn btn-soft" id="pgSeq">Insert 1–12 sequentially</button>
            <button type="button" class="btn btn-soft" id="pgRandom">Insert 12 random</button>
          </div>
          <div class="pg-btn-row">
            <button type="button" class="btn btn-soft" id="pgReset">Reset tree</button>
          </div>
        </div>
        <p class="pg-msg" id="pgMsg" role="status" aria-live="polite"></p>
        <div class="pg-hint">
          <h2>What to watch for</h2>
          <ul>
            <li>Insert 1–12 sequentially, then reset and insert 12 random keys: compare leaf pages, depth, and average fill.</li>
            <li>An amber cell is a promoted separator climbing into its parent; a dashed outline is a page that split.</li>
            <li>Switch to order 4: a wider node holds more keys before splitting, so the tree stays shorter.</li>
            <li>Search for a key you know is missing and read which leaf the walk ends on.</li>
          </ul>
        </div>
      </aside>
    </div>`;

  const $ = (sel) => root.querySelector(sel);
  const viewsEl = $('#pgViews');
  const stageEl = $('.pg-stage');
  const statsEl = $('#pgStats');
  const logEl = $('#pgLog');
  const msgEl = $('#pgMsg');
  const keyInput = $('#pgKey');
  let logCount = 0;

  const reducedMotion = () => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
  };
  // millisecond delay for an animation beat (0 when motion is reduced)
  const beat = (ms) => (reducedMotion() ? 0 : Math.round(ms / speed));
  const alive = (gen) => gen === generation;

  function setMsg(text) { msgEl.textContent = text; }

  function pushLog(text) {
    logCount++;
    const line = document.createElement('span');
    line.className = 'log-line is-latest';
    line.textContent = `${String(logCount).padStart(2, '0')} · ${text}`;
    const prevLatest = logEl.querySelector('.is-latest');
    if (prevLatest) prevLatest.classList.remove('is-latest');
    logEl.insertBefore(line, logEl.firstChild);
    while (logEl.children.length > 14) logEl.removeChild(logEl.lastChild);
  }

  function paintStats(st) {
    const s = st.stats;
    const items = [
      ['depth', st.depth || 0],
      ['nodes', s.nodes],
      ['keys', st.size],
      ['leaf fill', (s.leafFill || 0) + '%'],
    ];
    statsEl.innerHTML = items.map(([k, v]) => `<span class="pg-stat"><span class="pg-stat-k">${k}</span><span class="pg-stat-v">${v}</span></span>`).join('');
  }

  function paint(marks = {}) {
    const st = tree.state();
    const view = { kind: 'btree', id: 'tree', tree: st, order: st.order, ghost: false, ...marks };
    viewsEl.innerHTML = `<div class="view view-btree span-full">${renderView(view)}</div>`;
    stageEl.setAttribute('aria-label', st.size ? describeTree(st) : 'Empty B+ tree');
    paintStats(st);
  }

  function allExcept(keep) {
    const st = tree.state();
    return Object.keys(st.nodes).filter((id) => !keep.includes(id));
  }

  function readKey() {
    const raw = String(keyInput.value).trim();
    if (!/^\d{1,3}$/.test(raw)) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= KEY_MIN && n <= KEY_MAX ? n : null;
  }

  function badKey() {
    setMsg('Enter a whole number from 0 to 999, then press Insert or Search.');
    try { keyInput.focus(); keyInput.select(); } catch { /* ignore */ }
  }

  // Marks to draw right after an insert: fresh pages, pages that split, promoted separators.
  function marksAfterInsert(key, res) {
    const fresh = [];
    const split = [];
    const marks = [];
    for (const e of res.events) {
      if (e.type === 'split') { split.push(e.node); fresh.push(e.newNode); }
      else if (e.type === 'newRoot' && !e.first) fresh.push(e.node);
      else if (e.type === 'promote') marks.push({ node: e.node, key: e.key, tone: 'gold' });
    }
    if (res.inserted) {
      const at = tree.search(key);
      if (at.found) marks.push({ node: at.node, key, tone: res.splits ? 'accent' : 'good' });
    }
    const out = {};
    if (fresh.length) out.fresh = [...new Set(fresh)];
    if (split.length) out.split = [...new Set(split)];
    if (marks.length) out.marks = marks;
    return out;
  }

  function describeInsert(key, res) {
    if (!res.inserted) return `insert ${key} → duplicate ignored`;
    const visits = res.events.filter((e) => e.type === 'visit').length || 1;
    const splits = res.events.filter((e) => e.type === 'split');
    const bits = [`walk ${visits} page${visits === 1 ? '' : 's'}`];
    if (!splits.length) bits.push('fits in leaf');
    for (const s of splits) bits.push(`${s.kind} split → promote ${s.promoted}`);
    if (res.events.some((e) => e.type === 'newRoot' && !e.first)) bits.push('new root');
    return `insert ${key} → ${bits.join(' → ')} · depth ${tree.state().depth}`;
  }

  function enqueue(task) {
    const gen = generation;
    chain = chain.then(async () => {
      if (gen !== generation) return;
      try { await task(gen); } catch (err) { console.error(err); }
    });
    return chain;
  }

  // ---- operations (one queued task each) ----------------------------------

  async function insertFlow(gen, key) {
    if (tree.search(key).found) {
      const res = tree.insert(key);
      pushLog(describeInsert(key, res));
      setMsg(`${key} is already in the tree — nothing changed.`);
      return;
    }
    if (tree.size >= MAX_KEYS) {
      setMsg(`This demo holds ${MAX_KEYS} keys. Reset the tree to try another sequence.`);
      return;
    }
    // First walk the existing tree (read-only) so the path is visible, then insert.
    const walk = tree.search(key);
    const pace = beat(250);
    if (pace > 0 && walk.path.length) {
      for (let i = 1; i <= walk.path.length; i++) {
        const part = walk.path.slice(0, i);
        paint({ visited: part, dim: allExcept(part) });
        await wait(pace);
        if (!alive(gen)) return;
      }
      await wait(beat(170));
      if (!alive(gen)) return;
    }
    const res = tree.insert(key);
    paint(marksAfterInsert(key, res));
    pushLog(describeInsert(key, res));
    if (res.splits > 0) {
      setMsg(`${key} inserted with ${res.splits} split${res.splits === 1 ? '' : 's'}. Depth is now ${tree.state().depth}. Dashed pages split; amber keys were promoted.`);
    } else {
      setMsg(`${key} inserted. The leaf had room, so nothing split.`);
    }
  }

  async function searchFlow(gen, key) {
    const st = tree.state();
    if (!st.size) {
      setMsg('The tree is empty. Insert a key first, then search for it.');
      return;
    }
    const res = tree.search(key);
    const pace = beat(360);
    for (let i = 1; i <= res.path.length; i++) {
      const part = res.path.slice(0, i);
      const last = part[part.length - 1];
      const marks = [];
      if (i === res.path.length) {
        if (res.found) marks.push({ node: last, key, tone: 'good' });
        else marks.push({ node: last, tone: 'bad' });
      }
      paint({ visited: part, dim: allExcept(part), marks });
      if (pace > 0) {
        await wait(pace);
        if (!alive(gen)) return;
      }
    }
    const leaf = tree.state().nodes[res.path[res.path.length - 1]];
    const leafText = '[' + leaf.keys.join(', ') + ']';
    const reads = res.path.length;
    if (res.found) {
      setMsg(`Found ${key} in leaf ${leafText} after ${reads} page read${reads === 1 ? '' : 's'}: root to leaf down the highlighted path.`);
      pushLog(`search ${key} → found in leaf ${leafText} · ${reads} page read${reads === 1 ? '' : 's'}`);
    } else {
      setMsg(`${key} is not in the tree. The walk ends at leaf ${leafText} after ${reads} page read${reads === 1 ? '' : 's'}.`);
      pushLog(`search ${key} → not found; walk ends at leaf ${leafText} · ${reads} page read${reads === 1 ? '' : 's'}`);
    }
  }

  async function bulkFlow(gen, keys, label) {
    if (!keys.length) return;
    const before = tree.state();
    let splits = 0;
    for (let i = 0; i < keys.length; i++) {
      const res = tree.insert(keys[i]);
      splits += res.splits;
      paint(marksAfterInsert(keys[i], res));
      const pace = beat(70);
      if (pace > 0 && i < keys.length - 1) {
        await wait(pace);
        if (!alive(gen)) return;
      }
    }
    const after = tree.state();
    pushLog(`${label} → ${keys.length} keys · ${splits} split${splits === 1 ? '' : 's'} · leaf pages ${before.leaves.length} → ${after.leaves.length} · depth ${after.depth} · leaf fill ${after.stats.leafFill}%`);
    setMsg(`${label}: ${keys.length} keys inserted with ${splits} split${splits === 1 ? '' : 's'}. ${after.leaves.length} leaf pages, depth ${after.depth}, average leaf fill ${after.stats.leafFill}%.`);
  }

  function sequentialKeys() {
    const st = tree.state();
    let start = 1;
    if (st.size) {
      let max = -Infinity;
      for (const id of st.leaves) for (const k of st.nodes[id].keys) max = Math.max(max, k);
      start = Math.max(start, Math.floor(max) + 1);
    }
    const keys = [];
    for (let k = start; keys.length < 12 && k <= KEY_MAX && tree.size + keys.length < MAX_KEYS; k++) {
      if (!tree.search(k).found) keys.push(k);
    }
    return keys;
  }

  function randomKeys() {
    const keys = [];
    const used = new Set();
    let guard = 0;
    while (keys.length < 12 && tree.size + keys.length < MAX_KEYS && guard++ < 500) {
      const k = 1 + Math.floor(Math.random() * 99);
      if (used.has(k) || tree.search(k).found) continue;
      used.add(k);
      keys.push(k);
    }
    return keys;
  }

  function resetTree(message) {
    generation++;
    chain = Promise.resolve();
    tree = new BTree(order);
    paint();
    pushLog(message || `reset → empty tree (order ${order}: up to ${order} keys per node)`);
    setMsg('Tree reset. Insert a key, or run the sequential and random bulk inserts to compare shapes.');
  }

  function setOrder(next) {
    if (next === order) return;
    order = next;
    root.querySelectorAll('.pg-order').forEach((b) => b.setAttribute('aria-pressed', b.dataset.order === String(order) ? 'true' : 'false'));
    resetTree(`order set to ${order} keys per node → tree reset`);
  }

  // ---- wiring ---------------------------------------------------------------

  $('#pgInsert').addEventListener('click', () => {
    const key = readKey();
    if (key === null) { badKey(); return; }
    enqueue((gen) => insertFlow(gen, key));
  });
  $('#pgSearch').addEventListener('click', () => {
    const key = readKey();
    if (key === null) { badKey(); return; }
    enqueue((gen) => searchFlow(gen, key));
  });
  $('#pgSeq').addEventListener('click', () => {
    const keys = sequentialKeys();
    if (!keys.length) { setMsg(`No room for more sequential keys (the demo holds ${MAX_KEYS}). Reset the tree to start over.`); return; }
    enqueue((gen) => bulkFlow(gen, keys, `insert ${keys[0]}…${keys[keys.length - 1]} in order`));
  });
  $('#pgRandom').addEventListener('click', () => {
    const keys = randomKeys();
    if (!keys.length) { setMsg(`No room for more random keys (the demo holds ${MAX_KEYS}). Reset the tree to start over.`); return; }
    enqueue((gen) => bulkFlow(gen, keys, 'insert 12 random keys'));
  });
  $('#pgReset').addEventListener('click', () => resetTree());
  $('#pgSpeed').addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    speed = [0.5, 1, 2].includes(v) ? v : 1;
    setMsg(`Animation speed set to ${speed}×.`);
  });
  root.querySelectorAll('.pg-order').forEach((b) => {
    b.addEventListener('click', () => setOrder(Number(b.dataset.order) === 4 ? 4 : 3));
  });
  keyInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#pgInsert').click(); }
  });

  paint();
  pushLog('ready → empty tree · order 3 · up to 3 keys per node');
  setMsg('Start by pressing “Insert 1–12 sequentially”, or type a key and press Insert.');

  return function cleanup() {
    generation++;
    chain = Promise.resolve();
  };
}
