// js/btree.js — a small, pure B+ tree model. No DOM, no browser globals.
//
// `order` is the maximum number of keys a node may hold (3..8; 3 or 4 are
// used in the course because trees stay legible). Rules:
//   - every node holds at most `order` keys, sorted ascending
//   - non-root internal nodes hold at least floor(order / 2) keys
//   - an internal node with k keys has k + 1 children
//   - leaves hold 1..order keys, all sit on the same level, and are chained
//     left to right
//
// Splitting: the middle key of an overflowing internal node is promoted. A
// leaf splits in half, with one exception that mirrors Postgres nbtree: when
// a key is appended at the right end of a leaf, the old page keeps all its
// keys and the new right page gets just the new key. Appends therefore leave
// pages dense, while middle-of-the-leaf splits leave both halves half empty.
//
// insert() and search() never touch the DOM. insert() returns an event log
// (visit, compare, insert, split, promote, newRoot, done) plus the resulting
// root id; state() returns a plain-object snapshot that is safe to hand to
// the view renderers and to JSON.stringify.

const isKey = (key) =>
  (typeof key === 'number' && Number.isFinite(key)) || (typeof key === 'string' && key.length > 0);

function lowerBound(keys, key) {
  let lo = 0;
  let hi = keys.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] < key) lo = mid + 1;
    else hi = mid;
  }
  return { idx: lo, found: lo < keys.length && keys[lo] === key };
}

export class BTree {
  constructor(order = 4) {
    const o = Number(order);
    if (!Number.isInteger(o) || o < 3 || o > 8) {
      throw new RangeError('BTree order must be an integer between 3 and 8 (max keys per node)');
    }
    this.order = o;
    this.minKeys = Math.floor(o / 2);
    this.nextId = 1;
    this.nodes = new Map();
    this.rootId = null;
    this.size = 0;
  }

  _newNode(leaf) {
    const id = 'n' + this.nextId++;
    const node = { id, leaf: !!leaf, keys: [], children: leaf ? null : [], next: null };
    this.nodes.set(id, node);
    return node;
  }

  // Insert a key. Duplicates are ignored (no-op, logged as a 'duplicate' event).
  insert(key) {
    if (!isKey(key)) throw new TypeError('BTree key must be a finite number or a non-empty string');
    const events = [];
    const ctx = { inserted: false, splits: 0 };

    if (this.rootId === null) {
      const root = this._newNode(true);
      root.keys.push(key);
      this.rootId = root.id;
      this.size = 1;
      events.push({ type: 'insert', node: root.id, key, index: 0 });
      events.push({ type: 'newRoot', node: root.id, key, first: true, children: [] });
      events.push({ type: 'done', key, inserted: true, splits: 0 });
      return { key, inserted: true, events, splits: 0, rootId: root.id };
    }

    const result = this._insert(this.nodes.get(this.rootId), key, events, ctx);
    if (result) {
      const newRoot = this._newNode(false);
      newRoot.keys = [result.promoted];
      newRoot.children = [this.rootId, result.right];
      const oldRoot = this.rootId;
      this.rootId = newRoot.id;
      ctx.splits += 1;
      events.push({ type: 'newRoot', node: newRoot.id, key: result.promoted, first: false, children: [oldRoot, result.right] });
    }
    events.push({ type: 'done', key, inserted: ctx.inserted, splits: ctx.splits });
    return { key, inserted: ctx.inserted, events, splits: ctx.splits, rootId: this.rootId };
  }

  _insert(node, key, events, ctx) {
    events.push({ type: 'visit', node: node.id, leaf: node.leaf });

    if (node.leaf) {
      const { idx, found } = lowerBound(node.keys, key);
      events.push({ type: 'compare', node: node.id, key, index: idx, leaf: true, against: idx < node.keys.length ? node.keys[idx] : node.keys[idx - 1] ?? null });
      if (found) {
        events.push({ type: 'duplicate', node: node.id, key });
        return null;
      }
      const appended = idx === node.keys.length;
      node.keys.splice(idx, 0, key);
      ctx.inserted = true;
      this.size += 1;
      events.push({ type: 'insert', node: node.id, key, index: idx });
      if (node.keys.length <= this.order) return null;

      // Overflow: split the leaf. `n` is order + 1 here.
      // Appends (the new key is the largest in this leaf) keep the old page
      // full and put only the new key on the right page. Otherwise split 50/50.
      const n = node.keys.length;
      const mid = appended ? n - 1 : Math.floor(n / 2);
      const rightKeys = node.keys.slice(mid);
      const right = this._newNode(true);
      right.keys = rightKeys;
      right.next = node.next;
      node.keys = node.keys.slice(0, mid);
      node.next = right.id;
      ctx.splits += 1;
      events.push({ type: 'split', node: node.id, kind: 'leaf', newNode: right.id, promoted: rightKeys[0], leftKeys: mid, rightKeys: rightKeys.length });
      return { promoted: rightKeys[0], right: right.id };
    }

    // Internal node: child index = number of separators <= key.
    let lo = 0;
    let hi = node.keys.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (key < node.keys[m]) hi = m;
      else lo = m + 1;
    }
    const idx = lo;
    events.push({ type: 'compare', node: node.id, key, index: idx, leaf: false, against: node.keys[Math.min(idx, node.keys.length - 1)] });

    const child = this.nodes.get(node.children[idx]);
    const result = this._insert(child, key, events, ctx);
    if (!result) return null;

    node.keys.splice(idx, 0, result.promoted);
    node.children.splice(idx + 1, 0, result.right);
    events.push({ type: 'promote', node: node.id, key: result.promoted, index: idx, child: result.right });
    if (node.keys.length <= this.order) return null;

    // Overflow: split the internal node around its middle key.
    const n = node.keys.length;
    const mid = Math.floor(n / 2);
    const promoted = node.keys[mid];
    const right = this._newNode(false);
    right.keys = node.keys.slice(mid + 1);
    right.children = node.children.slice(mid + 1);
    node.keys = node.keys.slice(0, mid);
    node.children = node.children.slice(0, mid + 1);
    ctx.splits += 1;
    events.push({ type: 'split', node: node.id, kind: 'internal', newNode: right.id, promoted, leftKeys: mid, rightKeys: right.keys.length });
    return { promoted, right: right.id };
  }

  // Pure lookup: no mutation. Returns the visited path and where the key sits.
  search(key) {
    if (!isKey(key)) throw new TypeError('BTree key must be a finite number or a non-empty string');
    const events = [];
    const path = [];
    if (this.rootId === null) {
      events.push({ type: 'empty' });
      return { found: false, key, node: null, index: 0, path, events };
    }
    let node = this.nodes.get(this.rootId);
    for (;;) {
      path.push(node.id);
      events.push({ type: 'visit', node: node.id, leaf: node.leaf });
      if (node.leaf) {
        const { idx, found } = lowerBound(node.keys, key);
        events.push({ type: 'compare', node: node.id, key, index: idx, leaf: true, found, against: idx < node.keys.length ? node.keys[idx] : node.keys[idx - 1] ?? null });
        return { found, key, node: node.id, index: idx, path, events };
      }
      let lo = 0;
      let hi = node.keys.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (key < node.keys[m]) hi = m;
        else lo = m + 1;
      }
      events.push({ type: 'compare', node: node.id, key, index: lo, leaf: false, against: node.keys[Math.min(lo, node.keys.length - 1)] });
      node = this.nodes.get(node.children[lo]);
    }
  }

  // Plain-object snapshot: { order, minKeys, rootId, nodes, leaves, depth, size, stats }.
  // `nodes[id] = { id, keys, leaf, level, children?, next? }`.
  state() {
    const nodes = {};
    let depth = 0;
    if (this.rootId !== null) {
      const root = this.nodes.get(this.rootId);
      const queue = [{ id: root.id, level: 0 }];
      for (let q = 0; q < queue.length; q++) {
        const { id, level } = queue[q];
        const n = this.nodes.get(id);
        const copy = { id, keys: n.keys.slice(), leaf: n.leaf, level };
        if (n.leaf) copy.next = n.next;
        else copy.children = n.children.slice();
        nodes[id] = copy;
        if (n.leaf) {
          depth = Math.max(depth, level + 1);
        } else {
          for (const c of n.children) queue.push({ id: c, level: level + 1 });
        }
      }
    }
    const leaves = [];
    const walk = (id) => {
      const n = nodes[id];
      if (!n) return;
      if (n.leaf) leaves.push(id);
      else n.children.forEach(walk);
    };
    if (this.rootId !== null) walk(this.rootId);
    const leafKeys = leaves.reduce((sum, id) => sum + nodes[id].keys.length, 0);
    const size = leafKeys;
    const stats = {
      depth,
      nodes: Object.keys(nodes).length,
      leaves: leaves.length,
      keys: size,
      order: this.order,
      leafFill: leaves.length ? Math.round((leafKeys / (leaves.length * this.order)) * 100) : 0,
    };
    return { order: this.order, minKeys: this.minKeys, rootId: this.rootId, nodes, leaves, depth, size, stats };
  }
}

export default BTree;
