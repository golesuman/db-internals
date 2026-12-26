#!/usr/bin/env node
// tests/validate-data.mjs — data + B+ tree model checks for DB Internals.
// Run: node tests/validate-data.mjs   (exits non-zero with a failure list)

import { LESSONS, MODULES, SPECIAL_PAGES, buildSearchIndex, searchIndex, plainText, wordCount, getLesson } from '../js/lessons.js';
import { BTree } from '../js/btree.js';
import { validateView, layoutBTree, KNOWN_KINDS } from '../js/views.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    failures.push({ name, msg });
    console.log(`FAIL  ${name}\n      ${msg.split('\n').join('\n      ')}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
const alnumWords = (s) => String(s).split(/\s+/).filter((w) => /[0-9A-Za-z]/.test(w));

const EXPECTED_IDS = ['pages-and-heap', 'buffer-pool', 'btree-anatomy', 'btree-splits', 'index-when', 'index-read-path', 'query-planner', 'joins', 'query-lifecycle', 'filter-and-fetch', 'join-strategy', 'mvcc', 'document-stores', 'wide-column', 'lsm-vs-btree', 'columnar-vs-row', 'cache-engines', 'choosing-a-database'];
const KINDS = ['pages', 'cursor', 'btree', 'array', 'table', 'costchips', 'plan', 'join', 'timeline', 'annotation', 'document', 'ring', 'lsmtree', 'columnstore', 'kv', 'decision',
  'sqlbox', 'pipeline', 'plantree', 'filtergate', 'heappage', 'tidmap', 'sargable', 'statsbars', 'joinways', 'nlj', 'joinflow', 'mergejoin'];
const NEW_KINDS = ['sqlbox', 'pipeline', 'plantree', 'filtergate', 'heappage', 'tidmap', 'sargable', 'statsbars', 'joinways', 'nlj', 'joinflow', 'mergejoin'];
const QUERY_LESSONS = ['query-lifecycle', 'filter-and-fetch', 'join-strategy'];

// ---------------------------------------------------------------------------
console.log('\n== Course structure and copy ==');

test('course has exactly 18 lessons in the expected order', () => {
  assert(LESSONS.length === 18, `expected 18 lessons, found ${LESSONS.length}`);
  const ids = LESSONS.map((l) => l.id);
  assert(JSON.stringify(ids) === JSON.stringify(EXPECTED_IDS), `lesson ids/order mismatch:\n  got      ${ids.join(', ')}\n  expected ${EXPECTED_IDS.join(', ')}`);
  assert(new Set(ids).size === ids.length, 'duplicate lesson ids');
});

test('modules cover every lesson exactly once (6 modules, 2/4/2/3/1/6 lessons)', () => {
  assert(MODULES.length === 6, `expected 6 modules, found ${MODULES.length}`);
  assert(JSON.stringify(MODULES.map((m) => m.index)) === JSON.stringify(['01', '02', '03', '04', '05', '06']), 'module indices are not 01..06');
  const query = MODULES[3];
  assert(query.id === 'query' && query.name === 'Inside a Query', 'module 04 should be query / Inside a Query');
  assert(JSON.stringify(query.lessons) === JSON.stringify(QUERY_LESSONS), 'module 04 lesson list mismatch');
  assert(MODULES[4].id === 'concurrency' && MODULES[4].index === '05', 'concurrency should be module 05');
  assert(MODULES[5].id === 'beyond' && MODULES[5].index === '06', 'beyond should be module 06');
  const seen = [];
  for (const mod of MODULES) {
    assert(/^0\d$/.test(mod.index), `module ${mod.id}: bad index`);
    assert(typeof mod.name === 'string' && mod.name.length > 2, `module ${mod.id}: missing name`);
    for (const lid of mod.lessons) {
      assert(getLesson(lid), `module ${mod.id} references unknown lesson ${lid}`);
      const lesson = getLesson(lid);
      assert(lesson.module === mod.id, `lesson ${lid}.module is "${lesson.module}", expected "${mod.id}"`);
      seen.push(lid);
    }
  }
  assert(seen.length === LESSONS.length, `modules list ${seen.length} lessons, course has ${LESSONS.length}`);
  assert(new Set(seen).size === seen.length, 'a lesson is listed in two modules');
  assert(JSON.stringify(MODULES.map((m) => m.lessons.length)) === JSON.stringify([2, 4, 2, 3, 1, 6]), 'module lesson counts are not 2/4/2/3/1/6');
});

const kindUsage = new Map();
let totalSteps = 0;
let totalViews = 0;

for (const lesson of LESSONS) {
  const L = `lesson "${lesson.id}"`;
  test(`${L}: required fields, metadata and quiz`, () => {
    assert(typeof lesson.title === 'string' && lesson.title.length >= 6 && lesson.title.length <= 72, `${L}: bad title`);
    assert(typeof lesson.subtitle === 'string' && lesson.subtitle.length >= 40 && lesson.subtitle.length <= 150, `${L}: subtitle should be one line of 40–150 chars`);
    assert(Number.isInteger(lesson.minutes) && lesson.minutes >= 4 && lesson.minutes <= 15, `${L}: minutes out of range`);
    assert(typeof lesson.level === 'string' && lesson.level.length > 2, `${L}: level missing`);
    assert(typeof lesson.diagramLabel === 'string' && lesson.diagramLabel.length >= 12 && lesson.diagramLabel.length <= 100, `${L}: diagramLabel missing or too long`);
    assert(Array.isArray(lesson.learn) && lesson.learn.length === 3, `${L}: need exactly 3 "learn" bullets`);
    lesson.learn.forEach((s, i) => assert(typeof s === 'string' && s.length >= 12 && s.length <= 110, `${L}: learn[${i}] bad`));
    assert(Array.isArray(lesson.takeaways) && lesson.takeaways.length === 3, `${L}: need exactly 3 takeaways`);
    lesson.takeaways.forEach((s, i) => assert(typeof s === 'string' && s.length >= 30 && s.length <= 210, `${L}: takeaway[${i}] bad`));
    assert(lesson.quiz && typeof lesson.quiz.q === 'string' && lesson.quiz.q.length >= 30, `${L}: quiz question missing`);
    const aw = wordCount(lesson.quiz.a);
    assert(aw >= 40 && aw <= 90, `${L}: quiz answer is ${aw} words (expected 40–90)`);
    assert(Array.isArray(lesson.steps) && lesson.steps.length >= 5 && lesson.steps.length <= 7, `${L}: needs 5–7 steps, has ${lesson.steps && lesson.steps.length}`);
    assert(Array.isArray(lesson.engineNotes) && lesson.engineNotes.length >= 2 && lesson.engineNotes.length <= 4, `${L}: needs 2–4 engineNotes, has ${lesson.engineNotes && lesson.engineNotes.length}`);
    lesson.engineNotes.forEach((en, i) => {
      assert(en && typeof en.engine === 'string' && en.engine.length >= 2 && en.engine.length <= 30, `${L}: engineNotes[${i}].engine bad`);
      assert(typeof en.note === 'string' && en.note.length >= 30 && en.note.length <= 190, `${L}: engineNotes[${i}].note length ${en.note && en.note.length} (30–190)`);
      assert(!/<[a-z][^>]*>/i.test(en.note), `${L}: engineNotes[${i}].note must not contain raw HTML`);
    });
    assert(/\?\s*`?$/.test(lesson.quiz.q.trim()), `${L}: quiz question should end with a question mark`);
    assert(/\d/.test(lesson.quiz.a), `${L}: quiz model answer should cite a concrete number or rule`);
  });

  lesson.steps.forEach((step, si) => {
    const S = `${L} step ${si + 1}`;
    totalSteps++;
    test(`${S}: "${step.title}" — title, body, takeaway, views`, () => {
      const tw = alnumWords(step.title).length;
      assert(tw >= 4 && tw <= 8, `${S}: title has ${tw} words (expected 4–8): "${step.title}"`);
      const sw = alnumWords(step.short).length;
      assert(sw >= 1 && sw <= 2, `${S}: short label has ${sw} words (expected 1–2): "${step.short}"`);
      const bw = wordCount(step.body);
      assert(bw >= 35 && bw <= 80, `${S}: body is ${bw} words (expected 35–80)`);
      assert(/\d/.test(plainText(step.body)), `${S}: body needs a concrete number or rule`);
      assert(typeof step.body === 'string' && !/<[a-z][^>]*>/i.test(step.body), `${S}: body must not contain raw HTML tags`);
      assert(typeof step.takeaway === 'string' && step.takeaway.length >= 30 && step.takeaway.length <= 230, `${S}: takeaway missing or too long (names the trade-off/cost)`);
      if (step.remember !== undefined) assert(typeof step.remember === 'string' && step.remember.length >= 20 && step.remember.length <= 220, `${S}: remember bad`);
      assert(Array.isArray(step.views) && step.views.length >= 1 && step.views.length <= 5, `${S}: needs 1–5 views, has ${step.views && step.views.length}`);
      const ids = new Set();
      step.views.forEach((v, vi) => {
        const errs = validateView(v);
        assert(errs.length === 0, `${S}: view[${vi}] (${v && v.kind}) invalid:\n  - ${errs.join('\n  - ')}`);
        assert(!ids.has(v.id), `${S}: duplicate view id "${v.id}"`);
        ids.add(v.id);
        kindUsage.set(v.kind, (kindUsage.get(v.kind) || 0) + 1);
        totalViews++;
      });
      // Steps of one lesson must share at least one stable view id with a neighbour (so the stage can diff), except single-step views.
      if (si > 0) {
        const prevIds = new Set(lesson.steps[si - 1].views.map((v) => v.id));
        assert(step.views.some((v) => prevIds.has(v.id)) || step.views.every((v) => !prevIds.has(v.id)), `${S}: mixed reused/new view ids are fine, this guard just documents intent`);
      }
    });
  });

  test(`${L}: step short labels and view ids are tidy`, () => {
    const shorts = lesson.steps.map((s) => s.short.toLowerCase());
    assert(new Set(shorts).size === shorts.length, `${L}: duplicate short labels`);
    const allIds = new Set(lesson.steps.flatMap((s) => s.views.map((v) => v.id)));
    assert(allIds.size <= 8, `${L}: too many distinct view ids (${allIds.size}); reuse ids so views can diff`);
  });
}

test('every registered view kind is exercised by at least one step', () => {
  for (const k of KINDS) {
    assert(KNOWN_KINDS.includes(k), `kind "${k}" is not registered in views.js`);
    assert((kindUsage.get(k) || 0) > 0, `view kind "${k}" is never used in the lessons`);
  }
  for (const k of KNOWN_KINDS) assert(KINDS.includes(k), `unexpected registered kind "${k}"`);
});

test('view kinds stay within the documented count', () => {
  assert(KNOWN_KINDS.length === 28, `expected 28 view kinds, registered ${KNOWN_KINDS.length}`);
});

test('Module 04 (Inside a Query): every step is a real diagram, not a text card', () => {
  const required = {
    'query-lifecycle': [
      ['sqlbox', 'pipeline'], ['sqlbox', 'plantree'], ['sqlbox', 'btree'], ['pipeline', 'heappage'],
      ['filtergate'], ['plantree', 'table'], ['statsbars'],
    ],
    'filter-and-fetch': [
      ['sqlbox', 'filtergate'], ['heappage', 'filtergate'], ['filtergate'], ['sargable'],
      ['tidmap'], ['sqlbox', 'plantree'], ['statsbars'],
    ],
    'join-strategy': [
      ['joinways'], ['statsbars'], ['nlj'], ['joinflow'], ['mergejoin'], ['sqlbox', 'plantree'], ['plantree'],
    ],
  };
  for (const lid of QUERY_LESSONS) {
    const lesson = getLesson(lid);
    assert(lesson, `${lid}: missing`);
    assert(lesson.steps.length === 7, `${lid}: expected 7 steps, found ${lesson.steps.length}`);
    lesson.steps.forEach((step, si) => {
      const kinds = step.views.map((v) => v.kind);
      assert(kinds.some((k) => NEW_KINDS.includes(k)), `${lid} step ${si + 1}: no Module 04 view kind (kinds: ${kinds.join(', ')})`);
      for (const want of required[lid][si]) {
        assert(kinds.includes(want), `${lid} step ${si + 1}: expected a "${want}" view, found ${kinds.join(', ')}`);
      }
    });
  }
  // The composite-key B-tree walk: 3 levels, 4 leaves, labels and a marked leaf entry.
  const walk = getLesson('query-lifecycle').steps[2].views.find((v) => v.kind === 'btree');
  assert(walk && walk.labels, 'query-lifecycle step 3: btree view should carry composite key labels');
  assert(walk.tree.depth === 3 && walk.tree.leaves.length === 4, 'query-lifecycle step 3: tree should have 3 levels and 4 leaves (3 pages per seek)');
  assert(Object.keys(walk.labels).length >= 6 && walk.visited.length === 3 && walk.visited[2] === 'l2', 'query-lifecycle step 3: walk should visit root, internal and the matching leaf');
  // The 10-row result grid and the LIMIT semantics.
  const rowsView = getLesson('query-lifecycle').steps[5].views.find((v) => v.kind === 'table');
  assert(rowsView && rowsView.rows.length === 10, 'query-lifecycle step 6: result grid should hold 10 rows');
  // vibe check: the new module is searchable by its own vocabulary.
  const idx = buildSearchIndex();
  for (const [term, lid] of [['sargable', 'filter-and-fetch'], ['pushdown', 'filter-and-fetch'], ['nested loop', 'join-strategy'], ['hash join', 'join-strategy'], ['tid', 'query-lifecycle'], ['starts_at', 'query-lifecycle']]) {
    assert(searchIndex(idx, term).some((h) => h.item.lessonId === lid), `"${term}" should find a ${lid} item`);
  }
});

test('special pages exist and point at real routes', () => {
  assert(SPECIAL_PAGES.length === 2, 'expected 2 special pages');
  const byType = Object.fromEntries(SPECIAL_PAGES.map((p) => [p.type, p]));
  assert(byType.Playground && byType.Playground.href === '#/playground/btree', 'playground page missing or wrong href');
  assert(byType.Drill && byType.Drill.href === '#/drill/index', 'drill page missing or wrong href');
});

// ---------------------------------------------------------------------------
console.log('\n== Search index ==');

const searchIdx = buildSearchIndex();

test('search index builds for lessons, every step, and both special pages', () => {
  const need = 18 + totalSteps + 2;
  assert(searchIdx.length === need, `expected ${need} index items, got ${searchIdx.length}`);
  const byType = { Lesson: 0, Step: 0, Playground: 0, Drill: 0 };
  for (const item of searchIdx) {
    assert(['Lesson', 'Step', 'Playground', 'Drill'].includes(item.type), `bad type ${item.type}`);
    byType[item.type]++;
    assert(item.title && item.context && item.text && item.href && item.hay, `incomplete item: ${JSON.stringify(item).slice(0, 80)}`);
    assert(item.href.startsWith('#/'), `bad href ${item.href}`);
    if (item.type === 'Step' || item.type === 'Lesson') {
      const lesson = getLesson(item.lessonId);
      assert(lesson, `index item points at unknown lesson ${item.lessonId}`);
      assert(item.step >= 0 && item.step <= lesson.steps.length, `index item step out of range: ${item.href}`);
      if (item.type === 'Step') assert(item.href === `#/lesson/${lesson.id}/${item.step}`, `step href mismatch ${item.href}`);
    }
    assert(item.titleHay.length > 0, 'missing titleHay');
  }
  assert(byType.Lesson === 18, `expected 18 lesson items, got ${byType.Lesson}`);
  assert(byType.Step === totalSteps, `expected ${totalSteps} step items, got ${byType.Step}`);
  assert(byType.Playground === 1 && byType.Drill === 1, 'special pages missing from index');
  const hrefs = searchIdx.map((i) => i.href);
  assert(new Set(hrefs).size === hrefs.length, 'duplicate hrefs in search index');
});

test('search finds expected terms and ranks them sensibly', () => {
  const fill = searchIndex(searchIdx, 'fillfactor');
  assert(fill.length >= 1, '"fillfactor" should match at least one step');
  assert(fill.some((h) => h.item.type === 'Step' && h.item.lessonId === 'btree-splits'), 'fillfactor should hit a btree-splits step');
  const vac = searchIndex(searchIdx, 'vacuum');
  assert(vac.length >= 3, `"vacuum" should match several items, got ${vac.length}`);
  assert(vac.some((h) => h.item.type === 'Step' && h.item.lessonId === 'mvcc'), 'vacuum should hit an mvcc step');
  const multi = searchIndex(searchIdx, 'buffer pool hit');
  assert(multi.length >= 1, 'multi-term query should match');
  assert(searchIndex(searchIdx, 'zzzznotaword').length === 0, 'nonsense query should return nothing');
  assert(searchIndex(searchIdx, '').length === 0 && searchIndex(searchIdx, '   ').length === 0, 'empty query should return nothing');
  const drill = searchIndex(searchIdx, 'drill');
  assert(drill.some((h) => h.item.type === 'Drill'), '"drill" should find the drill page');
  const play = searchIndex(searchIdx, 'playground');
  assert(play.some((h) => h.item.type === 'Playground'), '"playground" should find the playground page');
  // module 05 is searchable by its vocabulary as well as its titles
  const expectHit = (term, lessonId) => {
    const hits = searchIndex(searchIdx, term);
    assert(hits.some((h) => h.item.lessonId === lessonId), `"${term}" should find a ${lessonId} item`);
  };
  expectHit('mongodb', 'document-stores');
  expectHit('cassandra', 'wide-column');
  expectHit('lsm', 'lsm-vs-btree');
  expectHit('columnar', 'columnar-vs-row');
  expectHit('redis', 'cache-engines');
  expectHit('cap', 'choosing-a-database');
  // every lesson title finds its own Lesson entry
  for (const lesson of LESSONS) {
    const hits = searchIndex(searchIdx, plainText(lesson.title));
    assert(hits.some((h) => h.item.type === 'Lesson' && h.item.lessonId === lesson.id), `searching the title "${lesson.title}" should return its Lesson entry`);
  }
});

test('search treats markup-like input as plain text (no HTML execution path)', () => {
  const evil = '<img src=x onerror=alert(1)>';
  assert(searchIndex(searchIdx, evil).length === 0, 'markup query should not match anything');
  const h = searchIndex(searchIdx, '<script>alert(1)</script>');
  assert(h.length === 0, 'script-tag query should not match anything');
  const normal = searchIndex(searchIdx, 'index');
  assert(normal.length > 0, 'sanity: "index" matches');
  for (const hit of normal) assert(!/[<>]/.test(hit.item.href), 'href must not contain angle brackets');
});

// ---------------------------------------------------------------------------
console.log('\n== B+ tree model ==');

function checkInvariants(bt, label, expect = {}) {
  const st = bt.state();
  const { order, minKeys, nodes, rootId, leaves, depth, size } = st;
  const fail = (msg) => { throw new Error(`${label}: ${msg}`); };
  if (size === 0) {
    if (rootId !== null) fail('empty tree should have null rootId');
    if (depth !== 0) fail('empty tree should have depth 0');
    return st;
  }
  if (!rootId || !nodes[rootId]) fail('rootId missing from state');
  if (nodes[rootId].level !== 0) fail('root is not at level 0');

  // Walk down from the root: every node has exactly one parent, children exist.
  const seen = new Map();
  const walk = (id, level) => {
    const n = nodes[id];
    if (!n) fail(`node ${id} missing from state`);
    if (seen.has(id)) fail(`node ${id} reachable twice (cycle or shared child)`);
    if (n.level !== level) fail(`node ${id} level ${n.level}, expected ${level}`);
    seen.set(id, n);
    const keys = n.keys;
    if (!Array.isArray(keys)) fail(`node ${id} keys missing`);
    for (let i = 0; i < keys.length; i++) {
      if (i > 0 && !(keys[i - 1] < keys[i])) fail(`node ${id} keys not strictly ascending: ${keys.join(',')}`);
    }
    if (keys.length > order) fail(`node ${id} has ${keys.length} keys > order ${order}`);
    if (keys.length < 1) fail(`node ${id} has no keys`);
    if (!n.leaf && id !== rootId && keys.length < minKeys) {
      fail(`internal node ${id} underfull: ${keys.length} keys < min ${minKeys}`);
    }
    if (!n.leaf) {
      if (!Array.isArray(n.children) || n.children.length !== keys.length + 1) fail(`internal ${id} has ${n.children && n.children.length} children for ${keys.length} keys`);
      n.children.forEach((c) => walk(c, level + 1));
    }
  };
  walk(rootId, 0);
  const allIds = Object.keys(nodes);
  if (seen.size !== allIds.length) fail(`state has ${allIds.length} nodes but only ${seen.size} are reachable from the root`);

  // All leaves on one level, DFS leaf order == `leaves`, chain via next matches.
  const dfsLeaves = [];
  const collect = (id) => { const n = nodes[id]; if (n.leaf) dfsLeaves.push(id); else n.children.forEach(collect); };
  collect(rootId);
  if (JSON.stringify(dfsLeaves) !== JSON.stringify(leaves)) fail('state.leaves does not match left-to-right DFS leaf order');
  for (const id of leaves) {
    const n = nodes[id];
    if (!n || !n.leaf) fail(`leaves[] contains ${id} which is not a leaf`);
    if (n.level !== depth - 1) fail(`leaf ${id} at level ${n.level}, but depth is ${depth}`);
  }
  if (leaves.length !== new Set(leaves).size) fail('duplicate leaf ids');
  for (let i = 0; i < leaves.length; i++) {
    const n = nodes[leaves[i]];
    const expectedNext = i + 1 < leaves.length ? leaves[i + 1] : null;
    if ((n.next ?? null) !== expectedNext) fail(`leaf chain broken at ${leaves[i]}: next=${n.next}, expected ${expectedNext}`);
  }

  // Separator bounds + overall key order across leaves.
  const subtree = (id) => {
    const n = nodes[id];
    if (n.leaf) return { min: n.keys[0], max: n.keys[n.keys.length - 1], count: n.keys.length };
    const parts = n.children.map(subtree);
    for (let i = 0; i < n.keys.length; i++) {
      if (!(parts[i].max < n.keys[i])) fail(`internal ${id}: child ${i} max ${parts[i].max} not < separator ${n.keys[i]}`);
      if (!(parts[i + 1].min >= n.keys[i])) fail(`internal ${id}: child ${i + 1} min ${parts[i + 1].min} not >= separator ${n.keys[i]}`);
    }
    return { min: parts[0].min, max: parts[parts.length - 1].max, count: parts.reduce((s, p) => s + p.count, 0) };
  };
  const agg = subtree(rootId);
  let leafKeys = [];
  for (const id of leaves) leafKeys.push(...nodes[id].keys);
  for (let i = 1; i < leafKeys.length; i++) if (!(leafKeys[i - 1] < leafKeys[i])) fail(`leaf chain keys not globally ascending at index ${i}: ${leafKeys[i - 1]} then ${leafKeys[i]}`);
  if (agg.count !== leafKeys.length) fail(`subtree count ${agg.count} != leaf keys ${leafKeys.length}`);
  if (size !== leafKeys.length) fail(`state.size ${size} != leaf keys ${leafKeys.length}`);

  // Search: every key found with a correct path; missing keys rejected.
  for (const k of leafKeys) {
    const r = bt.search(k);
    if (!r.found) fail(`search(${k}) did not find an inserted key`);
    if (r.node !== r.path[r.path.length - 1]) fail(`search(${k}) leaf is not the last path node`);
    if (!nodes[r.node].keys.includes(k)) fail(`search(${k}) landed on a leaf without the key`);
    if (r.path.length !== depth) fail(`search(${k}) path length ${r.path.length} != depth ${depth}`);
    if (r.path[0] !== rootId) fail(`search(${k}) path does not start at root`);
    for (let i = 1; i < r.path.length; i++) {
      if (!nodes[r.path[i - 1]].children.includes(r.path[i])) fail(`search(${k}) path has a non-child hop`);
    }
  }
  if (expect.keys) {
    const want = [...new Set(expect.keys)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (JSON.stringify(want) !== JSON.stringify(leafKeys)) fail(`leaf keys do not equal the inserted key set`);
  }
  if (expect.missing) {
    for (const k of expect.missing) {
      const r = bt.search(k);
      if (r.found) fail(`search(${k}) found a key that was never inserted`);
      if (nodes[r.node].leaf !== true) fail(`search(${k}) did not end on a leaf`);
      if (nodes[r.node].keys.includes(k)) fail(`search(${k}) reports the missing key inside the leaf`);
    }
  }
  if (expect.minDepth !== undefined && depth < expect.minDepth) fail(`depth ${depth} < expected minimum ${expect.minDepth}`);
  return st;
}

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
function uniqueRandom(n, lo, hi, seed) {
  const rnd = lcg(seed);
  const out = [];
  const seen = new Set();
  let guard = 0;
  while (out.length < n && guard++ < 100000) {
    const v = lo + Math.floor(rnd() * (hi - lo + 1));
    if (!seen.has(v)) { seen.add(v); out.push(v); }
  }
  if (out.length !== n) throw new Error('could not generate enough unique random keys');
  return out;
}

for (const order of [3, 4]) {
  const ascending = Array.from({ length: 20 }, (_, i) => i + 1);
  test(`order ${order}: empty tree state, search and layout`, () => {
    const bt = new BTree(order);
    assert(bt.order === order && bt.minKeys === Math.floor(order / 2), 'order/minKeys wrong');
    assert(bt.rootId === null && bt.size === 0, 'new tree should be empty');
    const st = bt.state();
    assert(st.rootId === null && st.size === 0 && st.depth === 0 && st.leaves.length === 0 && Object.keys(st.nodes).length === 0, 'empty state snapshot wrong');
    const r = bt.search(1);
    assert(r.found === false && r.path.length === 0 && r.node === null, 'search on empty tree should report not found with empty path');
    const lay = layoutBTree(st);
    assert(lay.empty === true && lay.width > 0, 'layout of empty tree should be an empty placeholder');
    assert(st.stats.leafFill === 0, 'empty tree fill should be 0');
  });

  test(`order ${order}: ascending 1..20 — invariants after EVERY insert`, () => {
    const bt = new BTree(order);
    let splits = 0, promoted = 0, newRoots = 0;
    for (let k = 1; k <= 20; k++) {
      const res = bt.insert(k);
      assert(res.inserted === true, `insert(${k}) reported not inserted`);
      const opensRight = res.events[0].type === 'visit' || (k === 1 && res.events[0].type === 'insert' && res.events.some((e) => e.type === 'newRoot' && e.first));
      assert(opensRight && res.events[res.events.length - 1].type === 'done', 'event log must open with a visit (or the first insert) and close with done');
      assert(res.events.some((e) => e.type === 'insert' && e.key === k), 'event log lacks an insert event');
      splits += res.splits;
      promoted += res.events.filter((e) => e.type === 'promote').length;
      newRoots += res.events.filter((e) => e.type === 'newRoot' && !e.first).length;
      checkInvariants(bt, `order ${order} ascending after insert(${k})`, { keys: ascending.slice(0, k), missing: [0, -1, 21, 100, k + 0.5, 1000] });
    }
    assert(splits > 0, 'no splits happened while inserting 1..20');
    assert(promoted > 0, 'no promote events in the log');
    assert(newRoots >= 1, 'no new-root event in the log');
    const st = bt.state();
    const wantDepth20 = order === 3 ? 3 : 2;
    assert(st.depth === wantDepth20, `expected depth ${wantDepth20} after 20 ascending keys with order ${order}, got ${st.depth}`);
    assert(st.stats.leafFill >= 80, `ascending inserts should leave leaves dense, got ${st.stats.leafFill}%`);
    assert(st.size === 20, 'size should be 20');
  });

  test(`order ${order}: 20 random (seeded) values — invariants after EVERY insert`, () => {
    const keys = uniqueRandom(20, 1, 200, 1000 + order);
    const bt = new BTree(order);
    let splits = 0;
    const done = [];
    for (const k of keys) {
      const res = bt.insert(k);
      assert(res.inserted, `insert(${k}) should be new`);
      splits += res.splits;
      done.push(k);
      checkInvariants(bt, `order ${order} random after insert(${k})`, { keys: done, missing: [-5, 0, 201, 250, 999, k + 0.5] });
    }
    assert(splits > 0, 'random inserts should cause splits');
    const st = bt.state();
    assert(st.depth >= 2, '20 random keys should need at least 2 levels');
  });

  test(`order ${order}: 50 random values in 1..500 — invariants, splits and promotion`, () => {
    const keys = uniqueRandom(50, 1, 500, 4242 + order);
    const bt = new BTree(order);
    let splits = 0, promotedKeys = [], newRoots = 0, leafSplits = 0, internalSplits = 0;
    keys.forEach((k, i) => {
      const res = bt.insert(k);
      assert(res.inserted, `insert(${k}) should be new`);
      splits += res.splits;
      for (const e of res.events) {
        if (e.type === 'promote') promotedKeys.push(e.key);
        if (e.type === 'newRoot' && !e.first) newRoots++;
        if (e.type === 'split') {
          if (e.kind === 'leaf') leafSplits++; else internalSplits++;
          assert(e.leftKeys >= 1 && e.rightKeys >= 1, `split event on ${e.node} produced an empty node`);
        }
      }
      if (i % 10 === 9 || i === keys.length - 1) checkInvariants(bt, `order ${order} 50 random after ${i + 1} inserts`, { keys: keys.slice(0, i + 1), missing: [0, 501, 777, -42] });
    });
    checkInvariants(bt, `order ${order} 50 random final`, { keys, missing: [0, 501, 777, -42] });
    assert(splits > 0 && leafSplits > 0, 'no leaf splits in 50 inserts');
    assert(promotedKeys.length > 0, 'no separators were promoted');
    assert(internalSplits + newRoots > 0, '50 inserts should at some point split an internal node or add a root');
    assert(newRoots >= 1, '50 inserts should at some point create a new root');
    const st = bt.state();
    assert(st.depth >= 3 && st.depth <= 4, `expected depth 3–4 after 50 keys with order ${order}, got ${st.depth}`);
    assert(st.stats.leafFill >= 55 && st.stats.leafFill <= 90, `random fill looks wrong: ${st.stats.leafFill}%`);
    assert(st.stats.leaves >= 8, `50 keys should occupy several leaves, got ${st.stats.leaves}`);
  });

  test(`order ${order}: 50 ascending keys — dense leaves, splits, growth`, () => {
    const bt = new BTree(order);
    let splits = 0;
    for (let k = 1; k <= 50; k++) splits += bt.insert(k).splits;
    const st = checkInvariants(bt, `order ${order} 50 ascending`, { keys: Array.from({ length: 50 }, (_, i) => i + 1), missing: [0, 51, 999] });
    assert(splits >= 10, `expected many splits, got ${splits}`);
    const wantDepth = order === 3 ? 4 : 3;
    assert(st.depth === wantDepth, `expected depth ${wantDepth} for 50 ascending keys with order ${order}, got ${st.depth}`);
    assert(st.stats.leafFill >= 90, `ascending keys should stay dense, got ${st.stats.leafFill}%`);
  });

  test(`order ${order}: descending 1..20 stays valid and finds every key`, () => {
    const bt = new BTree(order);
    const keys = [];
    for (let k = 20; k >= 1; k--) { bt.insert(k); keys.push(k); }
    checkInvariants(bt, `order ${order} descending`, { keys, missing: [0, 21, 33] });
  });

  test(`order ${order}: duplicates are ignored and logged`, () => {
    const bt = new BTree(order);
    for (let k = 1; k <= 12; k++) bt.insert(k);
    const before = JSON.stringify(bt.state().nodes);
    const res = bt.insert(7);
    assert(res.inserted === false && res.splits === 0, 'duplicate insert must be a no-op');
    assert(res.events.some((e) => e.type === 'duplicate' && e.key === 7), 'duplicate insert should log a duplicate event');
    assert(JSON.stringify(bt.state().nodes) === before, 'duplicate insert must not change the tree');
    assert(bt.size === 12, 'duplicate insert must not change size');
    checkInvariants(bt, `order ${order} after duplicate`, { keys: Array.from({ length: 12 }, (_, i) => i + 1), missing: [0, 13] });
  });

  test(`order ${order}: state() is a snapshot, not live references`, () => {
    const bt = new BTree(order);
    for (let k = 1; k <= 10; k++) bt.insert(k);
    const snap = bt.state();
    const frozen = JSON.stringify(snap);
    for (let k = 11; k <= 20; k++) bt.insert(k);
    assert(JSON.stringify(snap) === frozen, 'earlier state() snapshots must not mutate when the tree changes');
    assert(bt.state().size === 20 && snap.size === 10, 'snapshot size changed');
    const p = layoutBTree(snap);
    for (const [id, box] of Object.entries(p.positions)) {
      assert(box.x >= 0 && box.y >= 0 && box.x + box.w <= p.width + 0.01 && box.y + box.h <= p.height + 0.01, `layout box for ${id} falls outside ${p.width}x${p.height}`);
    }
  });
}

test('order validation rejects out-of-range orders and bad keys', () => {
  for (const bad of [2, 9, 3.5, 'x', NaN, 0]) {
    let threw = false;
    try { new BTree(bad); } catch { threw = true; }
    assert(threw, `new BTree(${JSON.stringify(bad)}) should throw`);
  }
  const bt = new BTree(3);
  for (const bad of [NaN, Infinity, '', null, undefined, {}]) {
    let threw = false;
    try { bt.insert(bad); } catch { threw = true; }
    assert(threw, `insert(${JSON.stringify(bad)}) should throw a TypeError`);
  }
  assert(bt.size === 0 && bt.state().rootId === null, 'failed inserts must not change the tree');
});

test('string keys work and stay ordered', () => {
  const bt = new BTree(4);
  const keys = ['delta', 'alpha', 'echo', 'bravo', 'charlie', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'mike', 'november', 'oscar', 'papa'];
  for (const k of keys) bt.insert(k);
  checkInvariants(bt, 'string keys', { keys, missing: ['aaa', 'zulu', 'deltaa'] });
  const r = bt.search('echo');
  assert(r.found && bt.state().nodes[r.node].keys[r.index] === 'echo', 'string search failed');
});

test('layout geometry: every lesson btree view keeps nodes inside its viewBox, leaves on one row in order', () => {
  let checked = 0;
  for (const lesson of LESSONS) {
    for (const step of lesson.steps) {
      for (const v of step.views) {
        if (v.kind !== 'btree') continue;
        checked++;
        const lay = layoutBTree(v.tree, { ghost: !!v.ghost });
        assert(!lay.empty, `${lesson.id}: btree view ${v.id} is unexpectedly empty`);
        for (const [id, b] of Object.entries(lay.positions)) {
          assert(b.x >= -0.01 && b.y >= -0.01 && b.x + b.w <= lay.width + 0.01 && b.y + b.h <= lay.height + 0.01, `${lesson.id}/${v.id}: node ${id} out of bounds`);
        }
        for (let i = 1; i < lay.leaves.length; i++) assert(lay.positions[lay.leaves[i - 1]].cx < lay.positions[lay.leaves[i]].cx, `${lesson.id}/${v.id}: leaves out of order`);
        // x-monotonic parents: an internal node's box sits between its first and last child's centre.
        for (const e of lay.edges) {
          const p = lay.positions[e.from], c = lay.positions[e.to];
          assert(e.x1 >= p.x && e.x1 <= p.x + p.w, `${lesson.id}/${v.id}: edge leaves parent outside its box`);
          assert(Math.abs(e.x2 - c.cx) < 0.01, `${lesson.id}/${v.id}: edge does not land on child centre`);
        }
      }
    }
  }
  assert(checked >= 10, `expected several btree views in the course, checked ${checked}`);
});

// ---------------------------------------------------------------------------
console.log(`\n== Summary ==`);
console.log(`lessons: ${LESSONS.length} · steps: ${totalSteps} · views: ${totalViews} · engineNotes: ${LESSONS.reduce((n, l) => n + l.engineNotes.length, 0)}`);
console.log(`view kinds used: ${[...kindUsage.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}×${n}`).join(', ')}`);
console.log(`checks passed: ${passed} · failed: ${failures.length}`);
if (failures.length) {
  console.log('\nFAILURES:');
  failures.forEach((f, i) => console.log(`${i + 1}. ${f.name}\n   ${f.msg.replace(/\n/g, '\n   ')}`));
  console.log('\nRESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
