// js/lessons.js — all course data for DB Internals. Pure data + tiny pure
// builders; no DOM access, so Node can import this file directly (the
// validator and the search index both do).

import { BTree } from './btree.js';

// ---------------------------------------------------------------------------
// small builders

const seq = (from, to, step = 10) => {
  const out = [];
  for (let v = from; v <= to; v += step) out.push(v);
  return out;
};

function buildTree(keys, order = 3) {
  const bt = new BTree(order);
  let splits = 0;
  for (const k of keys) splits += bt.insert(k).splits;
  return { bt, tree: bt.state(), splits };
}

const view = (id, kind, props = {}) => ({ kind, id, ...props });

// Find a node id by its exact key list (node ids are deterministic, but
// looking them up by content keeps the data readable).
function nodeWith(tree, keys) {
  const want = keys.join('\u0000');
  return Object.keys(tree.nodes).find((id) => tree.nodes[id].keys.join('\u0000') === want) || null;
}

// Trees reused across lessons (built once at module load).
const T_10_60 = buildTree(seq(10, 60), 3); // root [40]; [10,20,30] [40,50,60]
const T_10_130 = buildTree(seq(10, 130), 3); // depth 3, root [100]
const T_10_150 = buildTree(seq(10, 150), 3); // depth 3, 5 full leaves
const T_SHUFFLED = buildTree([30, 70, 130, 110, 140, 20, 100, 60, 120, 90, 80, 10, 50, 150, 40], 3); // same 15 keys, 8 leaves
const T_SMALL = buildTree([10, 20, 30, 40, 50], 3); // root [40]; [10,20,30] [40,50]
const T_ROUTE = buildTree([10, 20, 30, 40, 60, 70, 80], 3); // root [40,70]; 3 leaves
// 10..60 in order, then 55 is inserted into the full leaf [40, 50, 60] -> middle split
const T_55 = buildTree([...seq(10, 60), 55], 3);
const T_DOC_INDEX = buildTree(['A01', 'A17', 'B04', 'B22', 'C11', 'C40'], 3); // string keys, document index
const T_AFTER_130 = (() => {
  // Tree after appending 10..120 in order, then inserting 130: cascading split.
  const before = buildTree(seq(10, 120), 3);
  const bt = new BTree(3);
  for (const k of seq(10, 120)) bt.insert(k);
  const res = bt.insert(130);
  return { tree: bt.state(), events: res.events, before: before.tree };
})();

const t150 = T_10_150.tree;

// ---------------------------------------------------------------------------
// modules

export const MODULES = [
  { id: 'storage', index: '01', name: 'Storage', blurb: 'Pages, heaps and the memory in front of the disk.', lessons: ['pages-and-heap', 'buffer-pool'] },
  { id: 'btree', index: '02', name: 'B+ Trees & Indexes', blurb: 'The sorted structure that turns a scan into a seek.', lessons: ['btree-anatomy', 'btree-splits', 'index-when', 'index-read-path'] },
  { id: 'execution', index: '03', name: 'Query Execution', blurb: 'How the planner chooses, and how joins actually run.', lessons: ['query-planner', 'joins'] },
  { id: 'concurrency', index: '04', name: 'Concurrency', blurb: 'Snapshots, row versions and the cleanup that keeps up.', lessons: ['mvcc'] },
  { id: 'beyond', index: '05', name: 'Beyond Relational', blurb: 'Documents, wide-column, LSM, columnar and cache engines — what each one optimises.', lessons: ['document-stores', 'wide-column', 'lsm-vs-btree', 'columnar-vs-row', 'cache-engines', 'choosing-a-database'] },
];

// ---------------------------------------------------------------------------
// lessons

export const LESSONS = [
  // =========================================================================
  // 1. pages-and-heap
  // =========================================================================
  {
    id: 'pages-and-heap',
    module: 'storage',
    title: 'Everything Is a Page',
    subtitle: 'Tables are files of fixed-size blocks. Once you see the page, every performance question gets clearer.',
    minutes: 6,
    level: 'Core',
    diagramLabel: 'Heap pages, row TIDs and a sequential scan',
    engineNotes: [
      { engine: 'PostgreSQL', note: '8 KB heap pages; every row is addressed by a TID (page, slot), and replaced versions wait for VACUUM.' },
      { engine: 'MySQL · InnoDB', note: '16 KB pages by default; rows live inside a clustered primary-key index rather than a plain heap.' },
      { engine: 'SQLite', note: 'The whole database is one file divided into pages (4 KB by default); a table is a B-tree of those pages.' },
      { engine: 'SQL Server', note: '8 KB pages grouped into extents inside data files; a heap table has no ordering, a clustered table does.' },
    ],
    learn: [
      'Why scan cost tracks page count, not row count',
      'What a row address (a TID) is and why an UPDATE creates a new one',
      'When sequential page reads beat random ones',
    ],
    takeaways: [
      'A table is a heap of fixed-size pages (8 KB in PostgreSQL, 16 KB in InnoDB); reading costs the pages you touch.',
      'A row\u2019s physical address is its TID (page, slot). An UPDATE writes a new version at a new address.',
      'Sequential page reads are cheap and random ones are dear, so aim to touch fewer pages, in order.',
    ],
    quiz: {
      q: 'A table has 20 million rows at about 80 rows per 8 KB page. Roughly how many pages does a sequential scan read, and how much data is that?',
      a: 'About 250,000 pages: 20,000,000 ÷ 80 = 250,000 pages. At 8 KB per page that is roughly 2 GB (250,000 × 8 KB). The scan reads every one of those pages even if only one row matches, which is why a filter that matches very few rows is usually better served by an index.',
    },
    steps: [
      {
        title: 'A table is a heap of pages',
        short: 'Heap pages',
        body: 'Under the hood, a relational engine stores an ordinary table as a **heap**: an unordered collection of fixed-size pages — 8 KB in PostgreSQL, 16 KB in InnoDB by default. Each page is a self-contained block with a header and as many row slots as fit, commonly on the order of 80 rows for a few-hundred-byte row. Rows have no guaranteed order.',
        takeaway: 'A table is a pile of pages, and reading one page brings a whole block of rows with it, not just the row you asked for.',
        remember: 'Page size is fixed per engine (8 KB in PostgreSQL, 16 KB in InnoDB). Row width decides how many rows fit: wider rows mean fewer rows per page.',
        views: [
          view('pages', 'pages', {
            caption: 'One heap table: six 8 KB pages, each holding a block of rows',
            cols: 6,
            pages: [
              { state: 'idle', fill: 13 },
              { state: 'idle', fill: 14 },
              { state: 'active', fill: 14 },
              { state: 'idle', fill: 12 },
              { state: 'idle', fill: 13 },
              { state: 'idle', fill: 11 },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'page size', value: '8 KB · 16 KB (InnoDB)' },
              { label: 'rows per page', value: '≈ 80', tone: 'accent' },
              { label: 'typical row', value: 'a few hundred bytes' },
              { label: 'row order', value: 'none promised' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Every small bar is one row slot inside the page.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Every row has a TID address',
        short: 'TIDs',
        body: 'Each row\u2019s physical address is a **TID**: a page number plus a slot number, such as `(3, 7)` for the seventh slot on page 3. Nothing about the row\u2019s values is part of that address. Indexes and other pointers store TIDs, so a row can be found by going straight to its page instead of scanning the table.',
        takeaway: 'A TID is a direct pointer to one slot; if a row changes address, everything that pointed at the old TID has to change too.',
        views: [
          view('pages', 'pages', {
            caption: 'TID (3, 7) means page 3, slot 7',
            cols: 5,
            pages: [
              { state: 'idle', fill: 13 },
              { state: 'idle', fill: 14 },
              { state: 'active', fill: 14, at: 6 },
              { state: 'idle', fill: 12 },
              { state: 'idle', fill: 13 },
            ],
            pointer: { at: 2, label: 'row lives here: page 3, slot 7', tone: 'accent' },
          }),
          view('cursor', 'cursor', {
            caption: 'The page number points straight at one page of the heap',
            columns: 5,
            pointers: [{ at: 2, label: 'page 3 → TID (3, 7)', tone: 'accent' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'page number', value: '3', tone: 'accent' },
              { label: 'slot number', value: '7', tone: 'accent' },
              { label: 'address', value: 'TID (3, 7)' },
              { label: 'what indexes store', value: 'a TID, not a row' },
            ],
          }),
        ],
      },
      {
        title: 'Scans read pages, not rows',
        short: 'Scan cost',
        body: 'A sequential scan streams every page from first to last. Do the arithmetic: 10 million rows at roughly 80 rows per page is about 125,000 pages, and at 8 KB each that is roughly 1 GB read. Cost tracks pages, not rows, so the only way to make a scan cheaper is to have fewer pages to read.',
        takeaway: 'Scan cost grows with the number of allocated pages, so deleted or half-empty pages still cost you on every full scan.',
        views: [
          view('pages', 'pages', {
            caption: 'A sequential scan crossing 10M rows: 125,000 pages, in order',
            cols: 8,
            pages: [
              { state: 'done', fill: 14 },
              { state: 'done', fill: 14 },
              { state: 'done', fill: 13 },
              { state: 'done', fill: 14 },
              { state: 'done', fill: 13 },
              { state: 'done', fill: 14 },
              { state: 'active', fill: 14 },
              { state: 'idle', fill: 13 },
            ],
            pointer: { at: 6, label: 'scan is here', tone: 'accent' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'rows', value: '10,000,000' },
              { label: 'rows per page', value: '≈ 80' },
              { label: 'pages', value: '≈ 125,000', tone: 'accent' },
              { label: 'data read', value: '≈ 1.0 GB', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: '10,000,000 ÷ 80 = 125,000 pages', tone: 'info' },
              { text: '125,000 × 8 KB ≈ 1 GB', tone: 'info' },
            ],
          }),
        ],
      },
      {
        title: 'An UPDATE adds a new version',
        short: 'New version',
        body: 'An `UPDATE` does not edit a row where it sits. It writes a new version of the row wherever there is free space — often on another page — and marks the old version as replaced. After 3 updates of the same row you can have 3 old versions plus the current one, each with its own address, and the old ones keep occupying space until a cleanup process (vacuum, purge) reclaims them.',
        takeaway: 'In-place edits are not free even when the SQL looks tiny: every update appends bytes, and heavy churn inflates the table.',
        remember: 'This is the hook for MVCC later: the new version is what concurrent readers will switch to once it commits.',
        views: [
          view('pages', 'pages', {
            caption: 'UPDATE: old version stays on page 3, new version lands on page 5',
            cols: 6,
            pages: [
              { state: 'idle', fill: 13 },
              { state: 'idle', fill: 14 },
              { state: 'bad', fill: 14, at: 6 },
              { state: 'idle', fill: 12 },
              { state: 'fresh', fill: 13, at: 4 },
              { state: 'idle', fill: 11 },
            ],
            pointer: { at: 4, label: 'new version: TID (5, 5)', tone: 'accent' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'old version', value: 'page 3, slot 7', tone: 'bad' },
              { label: 'new version', value: 'page 5, slot 5', tone: 'accent' },
              { label: 'old space', value: 'kept until cleanup' },
              { label: 'row copies now', value: '2' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The old version is dead to new queries, but it still takes up room.', tone: 'warn' }],
          }),
        ],
      },
      {
        title: 'Sequential is cheap, random is costly',
        short: 'I/O cost',
        body: 'A spinning disk streams sequential pages at around 100–200 MB/s, while each random page costs a seek of roughly 5–10 ms. An NVMe SSD cuts a random 8 KB read to about 0.1 ms, yet touching 100 scattered pages still means 100 separate fetches. Fewer pages wins on every device; random access just punishes waste harder.',
        takeaway: 'Random page reads cost far more than sequential bytes, and even fast SSDs still charge you per page fetched.',
        views: [
          view('pages', 'pages', {
            caption: 'Six scattered page fetches: each one is its own trip',
            cols: 6,
            pages: [
              { state: 'active', fill: 13 },
              { state: 'dim', fill: 13 },
              { state: 'active', fill: 12 },
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 13 },
              { state: 'active', fill: 11 },
            ],
            pointer: { at: 2, label: 'one fetch per page touched', tone: 'accent' },
          }),
          view('fetches', 'array', {
            caption: 'Fetch order of 6 random pages: no locality, no read-ahead',
            cells: [
              { v: 'p12', state: 'active' },
              { v: 'p08', state: 'active' },
              { v: 'p44', state: 'active' },
              { v: 'p19', state: 'active' },
              { v: 'p88', state: 'active' },
              { v: 'p31', state: 'active' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'spinning disk', value: 'random page ≈ 5–10 ms', tone: 'bad' },
              { label: 'NVMe SSD', value: 'random 8 KB ≈ 0.1 ms', tone: 'good' },
              { label: 'sequential', value: '125,000 pages ≈ 1 GB streamed' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'SSDs narrow the gap; they do not remove the per-page cost.', tone: 'info' },
              { text: '100 random pages on NVMe ≈ 10 ms of fetch time.', tone: 'info' },
            ],
          }),
        ],
      },
      {
        title: 'Reason in pages, not rows',
        short: 'Pages first',
        body: 'Keep one question in front of you: how many pages must this operation touch? An index exists to skip pages, the buffer pool is a bet on which pages stay in memory, and vacuum or purge processes exist because old row versions keep pages full. Saving even 1 page per row across 10 million rows is 10 million fewer page touches. When a query gets faster or slower, count pages first.',
        takeaway: 'The whole course is one idea: every database feature is a trade-off about how many pages get touched, and when.',
        views: [
          view('pages', 'pages', {
            caption: 'The same query, fewer pages touched',
            cols: 6,
            pages: [
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 13 },
              { state: 'done', fill: 14 },
              { state: 'done', fill: 13 },
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 12 },
            ],
            pointer: { at: 2, label: 'only these pages matter now', tone: 'good' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'goal', value: 'touch fewer pages', tone: 'good' },
              { label: 'page size', value: '8 KB · 16 KB (InnoDB)' },
              { label: 'question to ask', value: 'how many pages?' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Indexes skip pages, the buffer pool skips disk, cleanup gives pages back.', tone: 'info' }],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 2. buffer-pool
  // =========================================================================
  {
    id: 'buffer-pool',
    module: 'storage',
    title: 'The Buffer Pool',
    subtitle: 'RAM is the real speed limit. The buffer pool decides which 8 KB pages you never have to fetch again.',
    minutes: 6,
    level: 'Core',
    diagramLabel: 'Buffer pool frames, cache hits and misses, and eviction',
    engineNotes: [
      { engine: 'PostgreSQL', note: '`shared_buffers` is the pool (often ~25% of RAM); a clock sweep evicts; `EXPLAIN (ANALYZE, BUFFERS)` reports hits and reads.' },
      { engine: 'MySQL · InnoDB', note: 'The buffer pool is the main cache, often 60–80% of RAM; it caches index pages too and evicts with a midpoint-insertion LRU.' },
      { engine: 'SQL Server', note: 'Reads pass through a buffer pool too; DMVs expose cache contents and page lifetime.' },
      { engine: 'SQLite', note: 'A per-connection page cache in process memory; WAL mode adds a shared-memory index so readers and a writer can coexist.' },
    ],
    learn: [
      'Why every read passes through shared_buffers',
      'What hit ratio means and how to read it in EXPLAIN',
      'Why the top of an index stays warm and why benchmarks mislead',
    ],
    takeaways: [
      'Every page read goes through a fixed pool of page frames; a hit is CPU-only and a miss pays for disk.',
      'Hit ratio is the first number to check when a query is \u201Crandomly\u201D slow.',
      'Hot pages stay and cold pages cycle out, so timings always depend on what was cached before.',
    ],
    quiz: {
      q: 'What does `EXPLAIN (ANALYZE, BUFFERS)` show, and how would you use it to tell a cold cache from a slow query?',
      a: 'It runs the query and reports, for each plan node, the shared buffer hits and reads. `Buffers: shared hit=9940 read=60` means most pages came from the pool and 60 had to be fetched from disk. If the first run shows many reads and a repeat run shows hits instead, the difference was a cold cache, not a bad plan. Time both runs before changing anything.',
    },
    steps: [
      {
        title: 'Reads go through shared memory',
        short: 'The pool',
        body: 'An engine never reads table pages straight into a query\u2019s private memory. Every page is copied into a frame in a shared pool — the **buffer pool**. PostgreSQL\u2019s `shared_buffers` is often sized at roughly 25% of RAM (say 4 GB on a 16 GB machine: about 500,000 frames of 8 KB); InnoDB\u2019s buffer pool is usually larger, often 60–80% of RAM. Every connection shares these frames.',
        takeaway: 'A fixed shared pool lets every backend reuse one copy of a page, but its size is a hard ceiling on how much of the database stays in RAM.',
        views: [
          view('frames', 'pages', {
            caption: 'Shared buffers: a fixed array of 8 KB frames (8 of ~500,000 shown)',
            cols: 8,
            pages: [
              { label: 'Frame 1', state: 'done', fill: 14 },
              { label: 'Frame 2', state: 'idle', slots: 16, fill: 0 },
              { label: 'Frame 3', state: 'done', fill: 13 },
              { label: 'Frame 4', state: 'idle', slots: 16, fill: 0 },
              { label: 'Frame 5', state: 'done', fill: 12 },
              { label: 'Frame 6', state: 'idle', slots: 16, fill: 0 },
              { label: 'Frame 7', state: 'done', fill: 14 },
              { label: 'Frame 8', state: 'idle', slots: 16, fill: 0 },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'example pool', value: '4 GB · 25% of 16 GB', tone: 'accent' },
              { label: 'frame size', value: '8 KB' },
              { label: 'frames', value: '≈ 500,000' },
              { label: 'shared by', value: 'every connection' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Filled frames hold a copy of a page; empty frames are free.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Hits are cheap, misses are disk',
        short: 'Hits & misses',
        body: 'If the page is already in a frame it is a **hit**: the backend reads from RAM in microseconds. Otherwise it is a **miss**: a frame is chosen, the page is read from disk, and only then served. Reading 10,000 pages at a 99% hit ratio still means 100 disk reads. Profiling output reports both counts — `EXPLAIN (ANALYZE, BUFFERS)` prints shared hits and reads in PostgreSQL.',
        takeaway: 'A high hit ratio shrinks the problem but never removes it: every percent of misses is still a real disk read.',
        views: [
          view('frames', 'pages', {
            caption: 'One lookup: frames 1–4 are warm, frame 5 hits, frame 6 misses',
            cols: 6,
            pages: [
              { label: 'Frame 1', state: 'done', fill: 13 },
              { label: 'Frame 2', state: 'done', fill: 14 },
              { label: 'Frame 3', state: 'done', fill: 12 },
              { label: 'Frame 4', state: 'done', fill: 13 },
              { label: 'Frame 5', state: 'hit', fill: 14, tag: 'hit' },
              { label: 'Frame 6', state: 'miss', fill: 13, tag: 'miss' },
            ],
            pointer: { at: 5, label: 'not in the pool → read from disk', tone: 'bad' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'pages read', value: '10,000' },
              { label: 'shared hit', value: '9,900', tone: 'good' },
              { label: 'read from disk', value: '100', tone: 'bad' },
              { label: 'hit ratio', value: '99%', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Hit = RAM only. Miss = disk read + copy into a frame.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Eviction: hot stays, cold cycles',
        short: 'Eviction',
        body: 'When a needed page has no free frame, the pool must evict one. Most engines approximate least-recently-used: recently touched pages stay, cold pages are recycled. PostgreSQL uses a clock sweep — each frame has a usage count up to 5, raised on access, and a moving hand clears counts until it finds a 0. InnoDB uses an LRU list with midpoint insertion. One large scan can push useful pages out.',
        takeaway: 'Eviction approximates \u201Ckeep what gets used\u201D, so a single big scan can evict good pages and make the next query slow.',
        views: [
          view('frames', 'pages', {
            caption: 'The clock hand moves along; frames with usage 0 are evicted first',
            cols: 6,
            pages: [
              { label: 'Frame 1', state: 'hot', fill: 14, tag: 'use 3' },
              { label: 'Frame 2', state: 'hot', fill: 13, tag: 'use 2' },
              { label: 'Frame 3', state: 'active', fill: 12, tag: 'use 0' },
              { label: 'Frame 4', state: 'dim', fill: 11, tag: 'use 0' },
              { label: 'Frame 5', state: 'hot', fill: 14, tag: 'use 1' },
              { label: 'Frame 6', state: 'dim', fill: 10, tag: 'use 0' },
            ],
            pointer: { at: 2, label: 'next victim: usage count reached 0', tone: 'accent' },
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Recently used frames keep a positive count and are skipped.', tone: 'good' },
              { text: 'A big sequential scan raises every count once, then they fall to 0.', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'Tree tops stay permanently hot',
        short: 'Warm index',
        body: 'A B+ tree with a fanout of about 500 needs very few upper pages. The root plus one internal level — enough to route to roughly 250,000 leaf pages — is only about 500 pages, around 4 MB. That fits in any buffer pool. Once warm, a lookup reads its 3–4 tree pages from memory and pays disk only if the leaf itself has been pushed out.',
        takeaway: 'Warm index lookups are cheap because the top of a B+ tree is tiny enough to hold in memory; the cost is keeping that memory free.',
        views: [
          view('tree', 'btree', {
            caption: 'A warm tree: the root and leaf are already in the pool',
            tree: T_10_60.tree,
            order: 3,
            visited: T_10_60.bt.search(50).path,
            marks: [{ node: T_10_60.bt.search(50).node, key: 50, tone: 'accent' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'root + level 1', value: '≈ 501 pages ≈ 4 MB', tone: 'good' },
              { label: 'leaf pages it routes to', value: '≈ 250,000' },
              { label: 'tree pages per lookup', value: '3–4' },
              { label: 'disk reads, warm', value: '0–1', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Real fanout is 500; this tree is drawn small so you can read it.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Slow yesterday, fast today',
        short: 'Cache warming',
        body: 'The same query can take 400 ms on its first run after a restart and 8 ms on its second. Nothing about the plan changed: the second run found its pages in the pool, while the first fetched them from disk. That is **cache warming**. Benchmark with this in mind — run a warm-up pass, or report cold and warm numbers separately, or you will \u201Ctune\u201D a plan that was never the problem.',
        takeaway: 'First-run timings measure your disk, not your query; compare cold and warm runs before drawing any conclusion.',
        views: [
          view('chips', 'costchips', {
            chips: [
              { label: 'first run (cold)', value: '400 ms · 2,400 reads', tone: 'bad' },
              { label: 'second run (warm)', value: '8 ms · 2,400 hits', tone: 'good' },
              { label: 'same plan?', value: 'yes' },
              { label: 'what changed', value: 'cache state', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Cold: pages come from disk, one by one.', tone: 'warn' },
              { text: 'Warm: the same pages are already in frames.', tone: 'good' },
            ],
          }),
        ],
      },
      {
        title: 'Why \u201Cit depends\u201D is the honest answer',
        short: 'It depends',
        body: 'Ask whether a query is fast and the only honest answer starts with cache state: which pages are resident, how large the pool is, and what else ran recently. A 4 GB pool on a 16 GB machine holds about 500,000 pages; a database larger than that will always keep some pages on disk. Tuning means changing which pages you ask for, not wishing the pool were bigger.',
        takeaway: 'Cache state is part of every query\u2019s runtime, so measure the pool alongside the plan instead of trusting one timing.',
        views: [
          view('frames', 'pages', {
            caption: 'A 4 GB pool in front of a much larger database: some pages are always on disk',
            cols: 6,
            pages: [
              { label: 'Frame 1', state: 'hot', fill: 14 },
              { label: 'Frame 2', state: 'dim', fill: 13 },
              { label: 'Frame 3', state: 'hot', fill: 12 },
              { label: 'Frame 4', state: 'dim', fill: 14 },
              { label: 'Frame 5', state: 'active', fill: 13 },
              { label: 'Frame 6', state: 'dim', fill: 11 },
            ],
            pointer: { at: 4, label: 'the page this query needs, right now', tone: 'accent' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'pool', value: '4 GB ≈ 500,000 pages' },
              { label: 'database', value: '64 GB' },
              { label: 'always resident at most', value: '≈ 6%', tone: 'warn' },
              { label: 'what decides speed', value: 'which pages you touch' },
            ],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 3. btree-anatomy
  // =========================================================================
  {
    id: 'btree-anatomy',
    module: 'btree',
    title: 'Anatomy of a B+ Tree',
    subtitle: 'One sorted structure, two kinds of page. A B+ tree turns \u201Cfind this row\u201D into a handful of page reads.',
    minutes: 6,
    level: 'Core',
    diagramLabel: 'A B+ tree with root, internal and leaf nodes',
    engineNotes: [
      { engine: 'PostgreSQL', note: 'Secondary indexes store (key → TID) and the table rows stay in a separate heap, so a lookup ends with a heap fetch.' },
      { engine: 'MySQL · InnoDB', note: 'The primary key index IS the table: leaves hold whole rows (clustered). Secondary indexes store (key → primary key), so their lookups make a second descent.' },
      { engine: 'SQL Server', note: 'A clustered index stores rows in key order at the leaf; nonclustered indexes store a row locator: the clustering key or a row ID.' },
      { engine: 'SQLite', note: 'Tables and indexes are B-trees in the same file; a rowid table keeps rows in the table B-tree and its indexes store the rowid.' },
    ],
    learn: [
      'What internal pages and leaf pages each store',
      'How fanout keeps the tree shallow',
      'Why a point lookup reads only 3–4 pages',
    ],
    takeaways: [
      'A B+ tree is a sorted map from key to TID, stored in pages with large fanout.',
      'Internal pages only route; leaf pages store the entries and are chained left to right.',
      'High fanout makes depth small: roughly three levels cover over 100 million entries.',
    ],
    quiz: {
      q: 'A B+ tree node is an 8 KB page holding about 500 entries. How many index entries can a tree with three levels (root, one internal level, leaves) address, and how many page reads does a point lookup need?',
      a: 'Roughly 500 × 500 × 500, or about 125 million entries: the root has about 500 children, each internal node about 500 children, and each leaf about 500 entries. A point lookup reads one page per level — the root, one internal page, and one leaf — so three index page reads, plus at most one heap page for the row itself.',
    },
    steps: [
      {
        title: 'An index is a sorted map',
        short: 'Sorted map',
        body: 'A B+ tree index is a separate structure holding one entry per indexed row, sorted by the column\u2019s value: key → row locator. The locator says which page and slot holds the row (PostgreSQL calls it a TID). A leaf entry for a bigint key takes roughly 16 bytes. The table itself stays in whatever order its storage gives it; the index is the well-ordered catalogue.',
        takeaway: 'An index trades extra storage and write maintenance for a shortcut to the exact TID instead of a full table scan.',
        views: [
          view('tree', 'btree', {
            caption: 'A small B+ tree over keys 10 to 50: root [40], leaves [10, 20, 30] and [40, 50]',
            tree: T_SMALL.tree,
            order: 3,
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'entry', value: 'key + row locator ≈ 16 bytes' },
              { label: '5 keys', value: '1 root + 2 leaves' },
              { label: 'leaf order', value: 'sorted left → right', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The index is its own set of pages, updated alongside the table.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Internals route, leaves store',
        short: 'Node types',
        body: 'Internal pages hold only separator keys and child page pointers: 1 internal page here routes to 3 leaves and holds no row addresses; its job is to send you left or right. Leaf pages hold the real entries — key plus TID — and are chained left to right in key order. That chain makes a range scan cheap: find the first leaf, then walk sideways through its neighbours.',
        takeaway: 'Routing-only internal pages stay compact, while leaves carry the entries and the sort order that range queries depend on.',
        views: [
          view('tree', 'btree', {
            caption: 'One internal root [40, 80] routes to seven entries spread across three leaves',
            tree: T_ROUTE.tree,
            order: 3,
            marks: [
              { node: T_ROUTE.tree.rootId, tone: 'info' },
              ...[...new Set(Object.keys(T_ROUTE.tree.nodes).filter((id) => T_ROUTE.tree.nodes[id].leaf))].map((id) => ({ node: id, tone: 'good' })),
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Internal page: separator keys + child page pointers only.', tone: 'info' },
              { text: 'Leaf pages: (key → TID) entries, chained left to right with arrows.', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'internal node', value: 'keys + child pointers', tone: 'info' },
              { label: 'leaf node', value: 'key → TID entries', tone: 'good' },
              { label: 'leaf chain', value: 'makes range scans cheap' },
            ],
          }),
        ],
      },
      {
        title: 'Fanout: 500 keys per page',
        short: 'Fanout',
        body: 'The number that matters is **fanout**: how many entries one node holds. An 8 KB page with roughly 16-byte entries fits about 500 keys. A three-level tree multiplies that out — 500 × 500 × 500 ≈ 125 million entries — and a fourth level reaches into the tens of billions. That is how a database indexes a billion rows and still answers in milliseconds.',
        takeaway: 'Demos draw fanout 3 so the tree fits on screen; production trees get the same shallow shape from fanout in the hundreds.',
        views: [
          view('tree', 'btree', {
            caption: 'Drawn with room for 3 keys per node. Real nodes hold hundreds.',
            tree: t150,
            order: 3,
            ghost: true,
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'fanout (real)', value: '≈ 500 keys per 8 KB page', tone: 'accent' },
              { label: 'depth 3', value: '500³ ≈ 125,000,000 entries', tone: 'good' },
              { label: 'depth 4', value: 'tens of billions' },
              { label: 'drawn here', value: 'fanout 3, depth 3' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: '125 million entries fit behind one root page and about 500 pages below it.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'A lookup walks three pages',
        short: 'Point lookup',
        body: 'To find key 50, the search reads the root, compares its separators, follows the chosen child pointer to an internal page, compares again, and lands on a leaf. There it finds the entry for 50 and reads its row locator: 3 index page reads in all, plus one table page to fetch the row itself. Each level narrows the candidates by a factor of about 500.',
        takeaway: 'A lookup costs one page per level, so depth — not table size — is what you pay for when an index grows.',
        views: [
          view('tree', 'btree', {
            caption: 'Finding key 50: root → internal page → leaf, then one heap fetch',
            tree: t150,
            order: 3,
            visited: T_10_150.bt.search(50).path,
            marks: [{ node: T_10_150.bt.search(50).node, key: 50, tone: 'accent' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'index pages read', value: '3', tone: 'accent' },
              { label: 'table pages read', value: '1' },
              { label: 'total page reads', value: '4', tone: 'good' },
              { label: 'comparisons', value: 'a handful per page' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Root [100] → go left; internal [40, 70] → go to child [40, 50, 60]; leaf → found 50.', tone: 'info' },
            ],
          }),
        ],
      },
      {
        title: 'Tree tops fit in memory',
        short: 'Tree tops',
        body: 'Flip the arithmetic around. In a full three-level tree, the root plus its ~500 children is only 501 pages, about 4 MB. That sits comfortably in any buffer pool. Once those upper pages are resident, a lookup fetches at most one index page from disk — usually the leaf — and often nothing at all if the leaf is still cached.',
        takeaway: 'The shallow top of a B+ tree is almost free to cache, which is why warm index lookups rarely touch disk.',
        views: [
          view('tree', 'btree', {
            caption: 'The upper levels are highlighted: in a real tree they are a few MB and stay cached',
            tree: t150,
            order: 3,
            visited: [
              t150.rootId,
              ...Object.keys(t150.nodes).filter((id) => !t150.nodes[id].leaf && id !== t150.rootId),
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'root + level 1', value: '≈ 501 pages (fanout 500)', tone: 'good' },
              { label: 'size', value: '≈ 8 × 501 KB ≈ 4 MB', tone: 'good' },
              { label: 'leaf pages they route to', value: '≈ 250,000' },
              { label: 'disk reads, warm', value: '0–1', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The drawn tree has 2 internal pages, the real one ~500. Both are tiny.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Depth 3, not 30',
        short: 'The payoff',
        body: 'A balanced binary search tree over 125 million keys would be about 27 levels deep — 27 dependent page reads per lookup. A B+ tree with fanout 500 reaches the same data in 3. That is the whole design: pack many keys into each page so the tree stays wide and short, and keep the expensive part of the walk down to a few hops.',
        takeaway: 'O(log n) with a huge base: fanout turns a deep tree into a shallow one, at the cost of wide pages and occasional splits.',
        views: [
          view('chips', 'costchips', {
            chips: [
              { label: 'binary search tree', value: '27 levels for 125M keys', tone: 'bad' },
              { label: 'B+ tree, fanout 500', value: '3 levels', tone: 'good' },
              { label: 'page reads per lookup', value: '≈ 3 vs 27', tone: 'accent' },
              { label: 'tree height', value: 'grows logarithmically' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Every level is one page read. 3 hops beats 27 hops by 9×.', tone: 'good' },
              { text: 'The price is wider pages and the work of splitting them when they fill.', tone: 'warn' },
            ],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 4. btree-splits
  // =========================================================================
  {
    id: 'btree-splits',
    module: 'btree',
    title: 'Insertions & Splits',
    subtitle: 'Trees grow upward. Watch a leaf overflow ripple to the root, and see why insert order leaves a fingerprint on your index.',
    minutes: 7,
    level: 'Core',
    diagramLabel: 'B+ tree splits: a leaf overflows, a key is promoted, and the tree gains a new root',
    engineNotes: [
      { engine: 'PostgreSQL', note: 'nbtree treats the rightmost page specially, so ascending keys leave pages close to full. Default B-tree `fillfactor` is 90; a middle split leaves both halves partly empty.' },
      { engine: 'MySQL · InnoDB', note: 'Sequential inserts at the right edge append and keep pages nearly full; a split in the middle of a page divides it roughly in half.' },
      { engine: 'SQL Server', note: '`FILLFACTOR` reserves free space on new index pages; the default (0) leaves leaf pages 100% full.' },
    ],
    learn: [
      'How a leaf split promotes a separator key',
      'How a cascading split adds a new root and one level',
      'Why ascending and random inserts leave different page fill',
    ],
    takeaways: [
      'Inserts land in a leaf; an overflowing leaf splits and promotes the first key of its new right half.',
      'Splits can cascade to the root, and only a root split makes the tree taller.',
      'Insert order decides fill: appends keep pages full, random keys leave leaves about two-thirds full.',
    ],
    quiz: {
      q: 'Why does a B+ tree get taller only occasionally, and what makes it taller?',
      a: 'Most inserts find room in an existing leaf. When a leaf is full, it splits into two pages and sends 1 separator key up to its parent, which usually has room to absorb it. Height grows only when that parent is full as well, the split cascades to the root, and the root itself splits: a new root is created with the old root and the new right-hand node as its children.',
    },
    steps: [
      {
        title: 'An insert walks, then writes',
        short: 'The walk',
        body: 'To insert 55, the tree does what a search does: compare at the root, follow the chosen child pointer, and arrive at the leaf that should own 55. Keys inside a leaf stay sorted, so the new entry goes into its ordered slot. Only that leaf page and the pages above it need to change — but this leaf, `[40, 50, 60]`, is already full.',
        takeaway: 'Every insert costs one root-to-leaf walk, which is cheap; what gets expensive is what happens when the target leaf has no room.',
        views: [
          view('tree', 'btree', {
            caption: 'Insert 55: the walk ends at leaf [40, 50, 60], which has 3 of 3 slots used',
            tree: T_10_60.tree,
            order: 3,
            ghost: true,
            visited: T_10_60.bt.search(55).path,
            dim: Object.keys(T_10_60.tree.nodes).filter((id) => id !== T_10_60.tree.rootId && !T_10_60.bt.search(55).path.includes(id)),
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'walk', value: 'root → leaf: 2 pages', tone: 'accent' },
              { label: 'target leaf', value: '[40, 50, 60] — full', tone: 'warn' },
              { label: 'keys in leaf', value: '3 of 3' },
              { label: 'next state', value: 'overflow → split' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: '55 belongs between 50 and 60. There is no free slot to put it in.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Full leaf? Split and promote',
        short: 'Leaf split',
        body: 'Leaf `[40, 50, 60]` has no room for 55, so it overflows to four keys and splits: `[40, 50]` stays in the old page, `[55, 60]` moves to a new page, and the separator 55 is copied up into the root. The old leaf is linked to the new one, so the left-to-right chain still reads in key order. Cost: one extra page and one parent update.',
        takeaway: 'A split keeps both pages usable by moving half the keys out, paying one page write, one parent update, and a new link in the chain.',
        views: [
          view('tree', 'btree', {
            caption: 'After inserting 55: [40, 50] stays (dashed), [55, 60] is new, and 55 is promoted to the root',
            tree: T_55.tree,
            order: 3,
            ghost: true,
            split: [nodeWith(T_55.tree, [40, 50])].filter(Boolean),
            fresh: [T_55.tree.rootId, nodeWith(T_55.tree, [55, 60])].filter(Boolean),
            marks: [
              { node: T_55.tree.rootId, key: 55, tone: 'gold' },
              { node: nodeWith(T_55.tree, [55, 60]), key: 55, tone: 'accent' },
              { node: nodeWith(T_55.tree, [55, 60]), key: 60, tone: 'accent' },
            ],
            visited: [T_55.tree.rootId, nodeWith(T_55.tree, [55, 60])].filter(Boolean),
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'splits', value: '1 leaf split', tone: 'accent' },
              { label: 'separator promoted', value: '55', tone: 'gold' },
              { label: 'leaf pages', value: '2 → 3' },
              { label: 'extra work', value: '1 new page + parent update' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Left half [40, 50] stays put (dashed outline = the page that split).', tone: 'warn' },
              { text: 'Right half [55, 60] is a fresh page; 55 is copied up, not moved.', tone: 'accent' },
            ],
          }),
        ],
      },
      {
        title: 'Overflow cascades into a new root',
        short: 'Cascade',
        body: 'Keep appending keys. By 100 the root is full: `[40, 70, 100]` routes to four leaves. Insert 130: the rightmost leaf splits and 130 is promoted into the root, which now overflows at four separators. It splits around 100, promoting 100 once more, and a new root `[100]` is built above it. Depth goes from 2 to 3 in a single insert.',
        takeaway: 'A root split is the only way a B+ tree gets taller, and it happens at the top, so every leaf stays at the same level.',
        views: [
          view('tree', 'btree', {
            caption: 'After inserting 130: root [100] → internal pages [40, 70] and [130] → five leaves',
            tree: T_AFTER_130.tree,
            order: 3,
            ghost: true,
            fresh: ['root', 'r130', 'leaf130'].map((tag) => ({
              root: T_AFTER_130.tree.rootId,
              r130: nodeWith(T_AFTER_130.tree, [130]) && Object.keys(T_AFTER_130.tree.nodes).find((id) => !T_AFTER_130.tree.nodes[id].leaf && T_AFTER_130.tree.nodes[id].keys.join() === '130'),
              leaf130: T_AFTER_130.tree.leaves.find((id) => T_AFTER_130.tree.nodes[id].keys.join() === '130'),
            }[tag])).filter(Boolean),
            split: [nodeWith(T_AFTER_130.tree, [40, 70]), nodeWith(T_AFTER_130.tree, [100, 110, 120])].filter(Boolean),
            marks: [{ node: T_AFTER_130.tree.rootId, key: 100, tone: 'gold' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'this insert', value: '3 splits: leaf → internal → root', tone: 'accent' },
              { label: 'promoted twice', value: '130, then 100', tone: 'gold' },
              { label: 'tree depth', value: '2 → 3', tone: 'good' },
              { label: 'new root', value: '[100]' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Old root [40, 70] and old leaf [100, 110, 120] split (dashed).', tone: 'warn' },
              { text: 'New: root [100], internal [130], leaf [130].', tone: 'accent' },
            ],
          }),
        ],
      },
      {
        title: 'Sequential inserts keep leaves full',
        short: 'Sequential',
        body: 'Keep appending: 10, 20, 30 … up to 150. Because each new key belongs at the right edge of the rightmost leaf, a split can leave the old page completely full and put only the new key on a fresh page. After 15 keys the tree has five leaves, all full, plus two internal pages and a root: 15 keys in 8 pages, depth 3, 100% leaf fill.',
        takeaway: 'Append-only key patterns keep pages dense, so the index stays small and cache-friendly; that is the best case for space.',
        remember: 'Many engines bias the split at the right edge so appends keep pages dense; how aggressively they do it varies.',
        views: [
          view('tree', 'btree', {
            caption: 'Keys 10…150 inserted in order: 5 leaves, every slot used',
            tree: t150,
            order: 3,
            ghost: true,
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'keys', value: '15' },
              { label: 'leaf pages', value: '5', tone: 'good' },
              { label: 'average leaf fill', value: '100%', tone: 'good' },
              { label: 'tree shape', value: 'depth 3 · 8 pages' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Every split happened at the right edge: the old leaf kept all 3 keys.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Random inserts leave pages sparse',
        short: 'Random',
        body: 'Now insert the same 15 keys in shuffled order. A split in the middle of a leaf has to move roughly half the keys to the new page, so both halves start partly empty. Here the same 15 keys need 8 leaf pages instead of 5, filled 63% on average — the classic random-insert figure is about two-thirds. Many engines let you reserve free space per page: PostgreSQL `fillfactor` defaults to 90, SQL Server has `FILLFACTOR`.',
        takeaway: 'Random keys spread splits across the tree, trading a larger index for headroom; fillfactor lets you choose how much headroom to reserve.',
        views: [
          view('tree', 'btree', {
            caption: 'The same 15 keys inserted in shuffled order: 8 leaf pages, 63% full',
            tree: T_SHUFFLED.tree,
            order: 3,
            ghost: true,
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'keys', value: '15 (identical)' },
              { label: 'leaf pages', value: '8 vs 5', tone: 'warn' },
              { label: 'average leaf fill', value: '63% vs 100%', tone: 'bad' },
              { label: 'split-and-move', value: '≈ half the keys', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Dashed cells are empty slots reserved by the node\u2019s capacity of 3.', tone: 'info' },
              { text: 'fillfactor 90: leave 10% of each new page free for incoming keys.', tone: 'info' },
            ],
          }),
        ],
      },
      {
        title: 'Deletes leave holes until vacuum',
        short: 'Deletes & bloat',
        body: 'Deleting rows does not merge half-empty leaves or hand pages back. Engines clean up deleted index entries lazily — PostgreSQL `VACUUM`, InnoDB\u2019s purge — and until then they sit in place, so a page is only reused once enough of it is free. Delete 5 of these 15 keys and the index still has 5 leaf pages. Its shape still reflects how the keys arrived: insert order leaves a fingerprint.',
        takeaway: 'Splits are cheap to trigger and slow to undo: deleted entries linger until vacuum, so the split pattern survives the deletes.',
        views: [
          view('tree', 'btree', {
            caption: 'After deleting one key per leaf (20, 50, 80, 110, 140): still 5 leaf pages',
            tree: t150,
            order: 3,
            ghost: true,
            marks: [20, 50, 80, 110, 140].map((k) => ({
              node: t150.leaves.find((id) => t150.nodes[id].keys.includes(k)),
              key: k,
              tone: 'bad',
            })),
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'rows deleted', value: '5 of 15', tone: 'bad' },
              { label: 'leaf pages before → after', value: '5 → 5', tone: 'warn' },
              { label: 'index cleanup', value: 'lazy: vacuum or purge' },
              { label: 'shape', value: 'set by insert order' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Marked keys are dead entries: still present and costing space until vacuum.', tone: 'warn' }],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 5. index-when
  // =========================================================================
  {
    id: 'index-when',
    module: 'btree',
    title: 'When to Add an Index (and When Not)',
    subtitle: 'An index is a bet that reads matter more than writes. Here is how to place that bet deliberately.',
    minutes: 8,
    level: 'Working knowledge',
    diagramLabel: 'Index trade-offs: read speed against write cost and space',
    engineNotes: [
      { engine: 'PostgreSQL', note: 'B-tree `fillfactor` defaults to 90; partial, expression and covering (`INCLUDE`) indexes are all supported; `pg_stats.n_distinct` reports selectivity.' },
      { engine: 'MySQL · InnoDB', note: 'Composite indexes follow the same leftmost-prefix rule; there are no partial indexes (use a generated column or a composite), and functional indexes arrived in 8.0.13.' },
      { engine: 'SQL Server', note: 'Filtered indexes and `INCLUDE` columns cover the partial and covering cases.' },
      { engine: 'SQLite', note: 'Supports partial indexes (`WHERE` on the index definition) and expression indexes.' },
    ],
    learn: [
      'How to do the write-amplification arithmetic for a new index',
      'Leftmost-prefix rules for composite indexes',
      'When a partial, covering, or expression index fits — and when no index does',
    ],
    takeaways: [
      'Every index speeds some reads and slows every write: one more index is one more page write per INSERT.',
      'Composite order is equality columns first, then range or sort; a query can use only a leftmost prefix.',
      'Small tables, low-cardinality columns, and append-only write-heavy tables are where an index often loses.',
    ],
    quiz: {
      q: 'A 20-million-row events table is append-only: 3,000 inserts per second, and reports scan one day of data by `created_at`. Would you index the boolean `processed` column, add a composite `(created_at, processed)` index, or add neither?',
      a: 'Neither index on `processed` alone, and think hard before the composite. A boolean has two values, so it rarely filters enough to beat a scan, and every extra index adds a page write to each of 3,000 inserts per second. If daily report scans are genuinely slow, an index led by `created_at` can help those reads — but only if the read win outweighs the permanent write cost.',
    },
    steps: [
      {
        title: 'An index trades writes for reads',
        short: 'The trade',
        body: 'Each index is one more structure to maintain on every write. Insert one row into a table with four indexes and the engine writes one table row plus one entry in each of the four B+ trees — roughly five page writes, before counting splits. Write amplification is therefore about 1 + the number of indexes: four indexes mean about 5× the page writes per INSERT.',
        takeaway: 'Every index buys read speed with extra page writes on every insert, update, and delete, so it has to earn its keep.',
        views: [
          view('table', 'table', {
            caption: 'INSERT INTO appointments (id, status, scheduled_at, doctor_id, …)',
            columns: [{ name: 'id' }, { name: 'status' }, { name: 'scheduled_at' }, { name: 'doctor_id' }],
            rows: [
              [10481, 'active', '2026-01-05 09:30', 212],
              [10482, 'active', '2026-01-05 09:45', 218],
              [10483, 'done', '2026-01-05 10:00', 212],
              [10484, 'active', '2026-01-06 11:15', 204],
              [10485, 'cancelled', '2026-01-06 12:00', 218],
            ],
            rowStates: ['active', 'idle', 'idle', 'idle', 'idle'],
            rowPointer: { at: 0, label: 'one new row being inserted' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'indexes on table', value: '4' },
              { label: 'heap writes', value: '1 page', tone: 'good' },
              { label: 'index writes', value: '4 pages', tone: 'warn' },
              { label: 'write amp', value: '≈ 5× per INSERT', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Write amplification ≈ 1 + number of indexes (ignoring splits and HOT updates).', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Pick columns queries actually filter',
        short: 'Selectivity',
        body: 'Add indexes for queries you run, not columns that look important. Start from the slow query\u2019s `WHERE` clause, then check selectivity: how many rows share each value? Most planners keep per-column statistics: a distinct-value count (`n_distinct` in PostgreSQL), a most-common-values list and a histogram. A column where one value covers 70–80% of rows is a poor single-column index; the planner will still end up reading most of the table.',
        takeaway: 'A useful index sits on a column your real queries filter on, with values selective enough to skip most pages.',
        views: [
          view('table', 'table', {
            caption: 'Column statistics, simplified: selectivity is in the numbers',
            columns: [{ name: 'column' }, { name: 'n_distinct' }, { name: 'most common value', tone: 'warn' }, { name: 'rows it matches' }],
            rows: [
              ['status', '3', '\u201Cdone\u201D 71%', '14.2M'],
              ['doctor_id', '480', '\u201C212\u201D 0.7%', '140k'],
              ['hospital_id', '24', '\u201C7\u201D 9%', '1.8M'],
              ['email', '≈ 20M', '(none repeated)', '1'],
            ],
            rowStates: ['bad', 'good', 'idle', 'good'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'status', value: '3 distinct values', tone: 'bad' },
              { label: 'doctor_id', value: '480 distinct values', tone: 'good' },
              { label: 'email', value: '≈ 20M distinct values', tone: 'good' },
              { label: 'rule', value: 'low selectivity → scan' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Selectivity = how few rows share a value. High selectivity is what an index is for.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Composite order follows the query',
        short: 'Column order',
        body: 'For a filter with an equality plus a sort — `WHERE hospital_id = 12 AND scheduled_at > \u2026 ORDER BY scheduled_at` — put the equality column first, then the range or sort column: `(hospital_id, scheduled_at)`. The **leftmost prefix rule** decides what is usable: this index serves `hospital_id` alone or both columns, but not `scheduled_at` alone. One index rarely serves every query shape.',
        takeaway: 'Column order is behaviour: equality columns first, range or sort last, and only leftmost prefixes can be used.',
        views: [
          view('table', 'table', {
            caption: 'appointments — composite index (hospital_id, scheduled_at)',
            columns: [{ name: 'hospital_id', tone: 'good' }, { name: 'scheduled_at', tone: 'good' }, { name: 'doctor_id' }, { name: 'status' }],
            rows: [
              [7, '2026-01-05 09:00', 212, 'active'],
              [7, '2026-01-05 10:30', 204, 'active'],
              [12, '2026-01-05 09:15', 218, 'active'],
              [12, '2026-01-05 11:00', 221, 'active'],
              [12, '2026-01-06 08:45', 212, 'cancelled'],
              [18, '2026-01-06 09:30', 209, 'active'],
            ],
            rowStates: ['idle', 'idle', 'active', 'active', 'active', 'idle'],
            rowPointer: { at: 2, label: 'hospital_id = 12, sorted by scheduled_at', tone: 'good' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'equality column', value: 'hospital_id  (first)', tone: 'good' },
              { label: 'range / sort column', value: 'scheduled_at  (second)', tone: 'good' },
              { label: 'ORDER BY', value: 'no sort needed', tone: 'accent' },
              { label: 'scheduled_at alone', value: 'cannot use this index', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Usable: (hospital_id) ✓ · (hospital_id, scheduled_at) ✓ · (scheduled_at) ✗', tone: 'info' },
            ],
          }),
        ],
      },
      {
        title: 'Covering indexes skip the heap',
        short: 'Covering index',
        body: 'Sometimes you pay extra at write time to save row fetches. If an index holds every column a query needs, the engine can answer from the index alone: an **index-only scan**. `(status, scheduled_at, doctor_id)` covers `SELECT doctor_id … WHERE status = \u2018active\u2019 ORDER BY scheduled_at`, for 0 table fetches when pages are all-visible. One caveat: the index does not record row visibility, so the engine checks a visibility map first; recently written pages still cause a fetch.',
        takeaway: 'A covering index removes heap reads at the cost of wider entries and more write work; recent changes can still force heap visits.',
        views: [
          view('table', 'table', {
            caption: 'SELECT doctor_id FROM appointments WHERE status = \u2018active\u2019 ORDER BY scheduled_at',
            columns: [{ name: 'id' }, { name: 'status', tone: 'good' }, { name: 'scheduled_at', tone: 'good' }, { name: 'doctor_id', tone: 'good' }],
            rows: [
              [10481, 'active', '2026-01-05 09:30', 212],
              [10482, 'active', '2026-01-05 09:45', 218],
              [10483, 'done', '2026-01-05 10:00', 212],
              [10484, 'active', '2026-01-06 11:15', 204],
            ],
            rowStates: ['good', 'good', 'idle', 'good'],
            dimCols: ['id'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'index columns', value: 'status · scheduled_at · doctor_id', tone: 'good' },
              { label: 'columns needed', value: 'status · scheduled_at · doctor_id' },
              { label: 'row fetches', value: '0 (when all-visible)', tone: 'accent' },
              { label: 'visibility map', value: 'checked first', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'id is not in the index; the query must not select it.', tone: 'info' },
              { text: 'A recent write leaves a page not all-visible → heap fetch to check it.', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'Partial indexes for skewed data',
        short: 'Partial index',
        body: 'When almost every query cares about a small slice of the table, index only that slice. A jobs queue with 2 million rows and 5,000 pending is the classic case: `CREATE INDEX ON jobs (run_after) WHERE status = \u2018pending\u2019` covers the worker query with an index of 5,000 entries instead of 2 million. It stays small, stays hot in cache, and barely touches writes to finished jobs.',
        takeaway: 'Partial indexes shrink size and write overhead when one status dominates the table and your queries only care about the rest.',
        views: [
          view('table', 'table', {
            caption: 'jobs: 2,000,000 rows, of which only 5,000 are pending',
            columns: [{ name: 'id' }, { name: 'status' }, { name: 'run_after' }],
            rows: [
              [90211, 'done', '09:00'],
              [90212, 'done', '09:01'],
              [90213, 'pending', '09:02'],
              [90214, 'done', '09:02'],
              [90215, 'pending', '09:03'],
              [90216, 'failed', '09:04'],
            ],
            rowStates: ['dim', 'dim', 'active', 'dim', 'active', 'dim'],
            rowPointer: { at: 2, label: 'only pending jobs are in the index', tone: 'accent' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'table rows', value: '2,000,000' },
              { label: 'pending rows', value: '5,000', tone: 'accent' },
              { label: 'index entries', value: '5,000 vs 2,000,000', tone: 'good' },
              { label: 'index predicate', value: "WHERE status = 'pending'" },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Small index → fits in cache, fewer writes, faster worker lookups.', tone: 'good' }],
          }),
        ],
      },
      {
        title: 'Expression indexes match the form',
        short: 'Expression',
        body: 'A plain index on `email` cannot help `WHERE lower(email) = \u2018ada@example.com\u2019`, because the thing compared is the expression, not the raw column. An **expression index** stores the computed value: `CREATE INDEX ON users (lower(email))` keeps 1 lowercase entry per row. The query must repeat the expression exactly — `WHERE lower(email) = …` matches; `WHERE email = \u2018ada@example.com\u2019` cannot, because the indexed values are lowercase.',
        takeaway: 'Expression indexes work only when the query uses the identical expression; otherwise the planner has nothing to match against.',
        views: [
          view('table', 'table', {
            caption: 'users — index on lower(email), queried with lower(email) = \u2018ada@example.com\u2019',
            columns: [{ name: 'id' }, { name: 'email' }, { name: 'index: lower(email)', tone: 'good' }],
            rows: [
              [1, 'Grace@Example.com', 'grace@example.com'],
              [2, 'Ada@Example.com', 'ada@example.com'],
              [3, 'Linus@Example.org', 'linus@example.org'],
              [4, 'ADA@Example.com', 'ada@example.com'],
            ],
            rowStates: ['idle', 'active', 'idle', 'active'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'stored key', value: 'lower(email)', tone: 'good' },
              { label: 'query', value: "lower(email) = 'ada@…'", tone: 'good' },
              { label: 'plain index on email', value: 'not used for lower(email)', tone: 'bad' },
              { label: 'matches', value: 'rows 2 and 4', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The index stores lowercase strings, so a raw mixed-case email never equals its key.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'When not to index',
        short: 'When not',
        body: 'Skip the index when the table is small: 2,000 rows at roughly 80 rows per page is about 25 pages, and a sequential scan of 25 pages is cheaper than a tree walk plus heap fetches. Skip it for a low-cardinality column used alone, for append-only tables where writes dominate and reads are bulk reports, and for any \u201Cjust in case\u201D column. An unused index still charges you on every write. Test the decision in the 8-scenario drill.',
        takeaway: 'Every index is a permanent write tax; if no query needs it, the best index is the one you never create.',
        views: [
          view('chips', 'costchips', {
            chips: [
              { label: 'small table', value: '2,000 rows ≈ 25 pages', tone: 'good' },
              { label: 'seq scan', value: '≈ 25 pages, sequential', tone: 'good' },
              { label: 'index lookup', value: '3–4 pages + heap, random', tone: 'warn' },
              { label: 'write tax', value: 'paid on every INSERT', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Do not index just because a column appears in some WHERE clause somewhere.', tone: 'warn' },
              { text: 'Practice: the Index decision drill has eight scenarios like these.', tone: 'info' },
            ],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 6. index-read-path
  // =========================================================================
  {
    id: 'index-read-path',
    module: 'btree',
    title: 'Seq Scan vs Index Scan vs Index-Only',
    subtitle: 'The same index can be the whole difference — or useless. It depends on what the query asks for.',
    minutes: 7,
    level: 'Working knowledge',
    diagramLabel: 'Three ways to read a filtered table: seq scan, index scan, index-only scan',
    engineNotes: [
      { engine: 'PostgreSQL', note: 'Seq Scan, Index Scan and Index Only Scan; `EXPLAIN (ANALYZE, BUFFERS)` shows hits and reads; index-only scans still consult the visibility map.' },
      { engine: 'MySQL · InnoDB', note: '`EXPLAIN` reports access type ALL, index, range or ref; `Using index` in Extra means a covering index answered without reading the row.' },
      { engine: 'SQL Server', note: 'Plans show Scan versus Seek; a missing covering index appears as a Key Lookup against the clustered index.' },
      { engine: 'MongoDB', note: '`explain("executionStats")` reports the winning plan and how many keys and documents were examined.' },
    ],
    learn: [
      'How the planner chooses between seq scan, index scan, and index-only scan',
      'What fraction of a table an index can profitably match',
      'Which query shapes stop an index from being used at all',
    ],
    takeaways: [
      'A seq scan reads every table page; an index scan reads a few tree pages plus one row fetch per match.',
      'Index-only scans skip the table when the index covers the query and the visibility map allows it.',
      'Wrapping the indexed column in a function or cast, or using a leading-wildcard LIKE, usually disables the index.',
    ],
    quiz: {
      q: 'An index exists on `scheduled_at`. Which of these can most likely use it: `WHERE scheduled_at >= \u20182026-01-01\u2019`, `WHERE scheduled_at::date = \u20182026-01-01\u2019`, or `WHERE status = \u2018active\u2019 AND scheduled_at > now()`?',
      a: 'The first and third. A plain B+ tree on scheduled_at can seek to the first key at or after the boundary and scan leaves from there; the third query uses that range too, then rechecks status on each heap row, and a composite `(status, scheduled_at)` index would fit it even better. The second wraps the column in a cast, so the condition is computed per row and the planner falls back to a scan of all ~125,000 pages.',
    },
    steps: [
      {
        title: 'The query asks for a few',
        short: 'The question',
        body: 'Suppose `orders` has 10 million rows and you run `WHERE email = \u2018ada@example.com\u2019`. The planner estimates how many rows will match using statistics: this address appears once. It then compares ways to find that row — read every page in order, or walk an index — priced in pages. Everything that follows is that comparison.',
        takeaway: 'Planning a lookup starts with estimating the match count; the best access path depends entirely on how selective the filter is.',
        views: [
          view('table', 'table', {
            caption: 'orders — 10 million rows, one match for this email',
            columns: [{ name: 'id' }, { name: 'email' }, { name: 'status' }, { name: 'total' }],
            rows: [
              [5500210, 'grace@example.com', 'shipped', '42.00'],
              [5500211, 'linus@example.org', 'shipped', '19.50'],
              [5500212, 'ada@example.com', 'shipped', '88.10'],
              [5500213, 'alan@example.net', 'pending', '12.00'],
              [5500214, 'edsger@example.org', 'shipped', '64.75'],
            ],
            rowStates: ['dim', 'dim', 'active', 'dim', 'dim'],
            rowPointer: { at: 2, label: 'the estimated match: 1 row' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'table rows', value: '10,000,000' },
              { label: 'estimated matches', value: '1', tone: 'accent' },
              { label: 'heap pages', value: '≈ 125,000' },
              { label: 'email index?', value: 'yes → choices exist' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The planner asks: how many rows match, and which pages must I read?', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Seq scan reads every page',
        short: 'Seq scan',
        body: 'A sequential scan does not care about your `WHERE` clause until rows are in memory. It reads the table\u2019s pages from first to last — 125,000 of them — checks each row, and keeps the few that match. For one matching row that is roughly 1 GB of page traffic: cheap per page, but far too many pages. At 10 million rows, a seq scan is a last resort for selective filters.',
        takeaway: 'Seq scan cost is the whole table in pages; a filter has to match a sizable share before that is the cheapest way to find rows.',
        views: [
          view('plan', 'plan', {
            caption: 'The seq-scan plan the planner wants to avoid',
            nodes: [
              { depth: 0, op: 'Seq Scan', on: 'orders', est: '10,000,000', cost: '0.00..221,000', highlight: true, tone: 'bad' },
              { depth: 1, op: 'Filter', on: "email = 'ada@example.com'", est: '1', act: '1' },
            ],
          }),
          view('pages', 'pages', {
            caption: 'A seq scan reads every heap page; the filter runs after the read',
            cols: 8,
            pages: [
              { state: 'done', fill: 14 },
              { state: 'done', fill: 14 },
              { state: 'done', fill: 13 },
              { state: 'done', fill: 14 },
              { state: 'done', fill: 13 },
              { state: 'done', fill: 14 },
              { state: 'done', fill: 14 },
              { state: 'active', fill: 13 },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'pages read', value: '≈ 125,000', tone: 'bad' },
              { label: 'rows returned', value: '1' },
              { label: 'data read', value: '≈ 1.0 GB' },
              { label: 'access pattern', value: 'sequential', tone: 'good' },
            ],
          }),
        ],
      },
      {
        title: 'Index scan fetches matches one by one',
        short: 'Index scan',
        body: 'With an `email` index, the search costs 3–4 tree pages to reach the leaf entry, then one heap page fetch to read and check the row. About 4–5 page reads instead of 125,000. The catch: heap fetches are random. If 10% of the table matched, that would be 125,000 scattered fetches — which is why the planner switches back to a seq scan once matches pass a few percent of the table.',
        takeaway: 'An index scan wins when matches are rare; when matches are common, its random heap fetches cost more than streaming the table.',
        views: [
          view('plan', 'plan', {
            caption: 'The same query with an index on email',
            nodes: [
              { depth: 0, op: 'Index Scan', using: 'orders_email_idx', on: 'orders', est: '1', cost: '0.43..16.07', highlight: true, tone: 'good' },
              { depth: 1, op: 'Index Cond', on: '(email = \'ada@example.com\')', est: '1' },
            ],
          }),
          view('pages', 'pages', {
            caption: 'The index points at one heap page; the others stay untouched',
            cols: 8,
            pages: [
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 13 },
              { state: 'active', fill: 14, at: 5 },
              { state: 'dim', fill: 13 },
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 14 },
              { state: 'dim', fill: 13 },
            ],
            pointer: { at: 3, label: 'one row fetch for the matching locator', tone: 'accent' },
          }),
          view('cursor', 'cursor', {
            caption: 'Pages 1–8 of table storage: the cursor marks the single page fetched for this row',
            columns: 8,
            pointers: [{ at: 3, label: '1 random heap fetch', tone: 'accent' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'index pages read', value: '3–4' },
              { label: 'row fetches', value: '1 per match', tone: 'accent' },
              { label: 'total pages', value: '≈ 4–5 vs 125,000', tone: 'good' },
              { label: 'wins when', value: 'matches ≲ a few % of rows', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'Index-only scan skips the heap',
        short: 'Index-only scan',
        body: 'If an index contains every column a query needs, the engine can answer without visiting the table: an **index-only scan**. `SELECT email FROM orders WHERE email = …` is covered by an index on `(email)`: 4 index page reads and 0 table fetches, not 125,000 pages. The catch is row visibility: an index entry does not say whether its row is visible to your transaction, so the engine checks a page-level visibility map. Recent writes mean fetches until cleanup runs.',
        takeaway: 'Skipping the heap needs a covering index and all-visible pages; otherwise it quietly degrades into an index scan with extra steps.',
        views: [
          view('plan', 'plan', {
            caption: 'Index Only Scan — the heap is never consulted for covered, all-visible pages',
            nodes: [
              { depth: 0, op: 'Index Only Scan', using: 'orders_email_idx', on: 'orders', est: '1', act: '1', cost: '0.43..16.07', buffers: 'shared hit=5', highlight: true, tone: 'good' },
              { depth: 1, op: 'Index Cond', on: '(email = \'ada@example.com\')', est: '1', act: '1' },
              { depth: 1, op: 'Heap Fetches', est: '0', act: '0', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'index pages read', value: '3–4' },
              { label: 'heap fetches', value: '0', tone: 'good' },
              { label: 'visibility map', value: 'page all-visible ✓', tone: 'good' },
              { label: 'if not all-visible', value: 'heap fetch per candidate', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Covering: (email) holds everything the query selects and filters on.', tone: 'info' },
              { text: 'An entry\'s row may be newer than your snapshot — the visibility map answers that.', tone: 'info' },
            ],
          }),
        ],
      },
      {
        title: 'Matching order removes the sort',
        short: 'Order by',
        body: 'B+ tree leaves are sorted, so a query that asks for index order gets it for free. `WHERE customer_id = 42 ORDER BY created_at DESC LIMIT 20` can walk an index on `(customer_id, created_at)` backwards and stop after 20 rows — about one leaf page, not sorting 10,000 rows. With a mismatched order, the plan grows a `Sort` node that reads every matching row first.',
        takeaway: 'An index that matches ORDER BY turns sorting into a scan direction; a mismatched order forces a Sort over all matches before LIMIT can help.',
        views: [
          view('plan', 'plan', {
            caption: 'LIMIT 20 with a matching index: rows arrive already ordered',
            nodes: [
              { depth: 0, op: 'Limit', est: '20', act: '20', cost: '0.43..82.10' },
              { depth: 1, op: 'Index Scan Backward', using: 'orders_customer_created_idx', on: 'orders', est: '20', act: '20', cost: '0.43..82.10', highlight: true, tone: 'good' },
              { depth: 2, op: 'Index Cond', on: '(customer_id = 42)', est: '10,000', act: '20 rows read' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'index', value: '(customer_id, created_at)', tone: 'good' },
              { label: 'rows sorted', value: '0', tone: 'good' },
              { label: 'rows read', value: '20 (then LIMIT stops)' },
              { label: 'leaf pages', value: '≈ 1', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Backward index scan = ORDER BY DESC for free.', tone: 'info' },
              { text: 'Wrong order → a Sort node waits for all matching rows before LIMIT applies.', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'Shapes that quietly disable the index',
        short: 'Index killers',
        body: 'Wrap the indexed column in a function or cast — `WHERE created_at::date = \u20182026-03-01\u2019` — and the planner sees an expression per row, so the index on `created_at` is out. A leading wildcard, `LIKE \u2018%gmail.com\u2019`, cannot seek in a sorted tree either. So can arithmetic like `WHERE total + 0 = 10`. Rewrite as a bare range, keep the column alone, or create an expression index with exactly that form.',
        takeaway: 'Indexes seek on the bare indexed value; wrapping the column, leading wildcards, or arithmetic turn a seek back into a row-by-row filter.',
        views: [
          view('table', 'table', {
            caption: 'Same intent, different shape: which conditions can use a plain B-tree?',
            columns: [{ name: 'WHERE clause' }, { name: 'uses the index?' }, { name: 'why', tone: 'info' }],
            rows: [
              ["created_at >= '2026-03-01'", 'yes', 'bare column, seekable range'],
              ["created_at::date = '2026-03-01'", 'no', 'expression on every row'],
              ["email LIKE '%gmail.com'", 'no', 'leading wildcard'],
              ["total + 0 = 10", 'no', 'arithmetic on the column'],
              ["lower(email) = 'ada@…'", 'only with an expression index', 'must match the index form'],
            ],
            rowStates: ['good', 'bad', 'bad', 'bad', 'warn'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'intended half-open range', value: "created_at >= '2026-03-01'", tone: 'good' },
              { label: 'wrapped column', value: 'expression per row', tone: 'bad' },
              { label: 'leading wildcard', value: 'no seek possible', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Rule of thumb: the indexed column must appear alone on one side of the comparison.', tone: 'info' }],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 7. query-planner
  // =========================================================================
  {
    id: 'query-planner',
    module: 'execution',
    title: 'What EXPLAIN Is Telling You',
    subtitle: 'The planner is a cost estimator, not an oracle. EXPLAIN shows its guess; ANALYZE shows what actually happened.',
    minutes: 7,
    level: 'Working knowledge',
    diagramLabel: 'Reading an EXPLAIN plan: estimates versus actual rows',
    engineNotes: [
      { engine: 'PostgreSQL', note: '`EXPLAIN (ANALYZE, BUFFERS)` runs the query and adds actual rows, time and buffers; `ANALYZE` fills `pg_stats`; `seq_page_cost` 1.0 and `random_page_cost` 4.0 are the defaults.' },
      { engine: 'MySQL', note: '`EXPLAIN ANALYZE` (8.0.18+) runs the plan; `EXPLAIN FORMAT=JSON` exposes cost estimates; InnoDB keeps index statistics and histograms.' },
      { engine: 'SQL Server', note: 'The actual execution plan compares estimated and actual rows per operator; statistics are sampled histograms refreshed by `UPDATE STATISTICS`.' },
      { engine: 'MongoDB', note: '`explain("executionStats")` reports the winning plan, docs examined and execution time; the profiler finds hot query shapes.' },
    ],
    learn: [
      'Where the planner\u2019s row estimates come from',
      'How estimates and reality diverge, and what to do about it',
      'How to read EXPLAIN (ANALYZE, BUFFERS) without guessing',
    ],
    takeaways: [
      'The planner picks the cheapest estimated plan from statistics; cost numbers are relative, row estimates are the claim.',
      'The `rows=` estimate is the first thing to sanity-check; a big gap means stale or misleading statistics.',
      'EXPLAIN (ANALYZE, BUFFERS) runs the query and reports actual rows, loops, time, and buffer counts per node.',
    ],
    quiz: {
      q: 'You run EXPLAIN and see `Seq Scan on orders (cost=0.00..22100.00 rows=1 width=64)`, but with ANALYZE the node shows `actual rows=18000 loops=1`. What likely went wrong, and what would you check or do first?',
      a: 'The planner expected 1 row and got 18,000, so its estimate was off by four orders of magnitude, and it chose that scan for a one-row result. First check whether statistics are fresh: has a large load happened since the last ANALYZE? Then ask why the estimate is wrong — correlated columns, a skewed value missing from the most-common-values list, or an expression. Run ANALYZE, and if the gap stays, consider extended statistics or a rewrite.',
    },
    steps: [
      {
        title: 'Parse, plan, then execute',
        short: 'The pipeline',
        body: 'Every query takes the same road: parse the SQL, rewrite it, **plan** it, then execute the chosen plan. Planning is a search: a 6-table join has 720 possible orderings before you even pick join methods, so the planner samples candidates and prices each from statistics and cost constants. It keeps the cheapest estimated plan. The cost numbers are abstract units, not milliseconds; `EXPLAIN` in PostgreSQL shows the plan it picked.',
        takeaway: 'Planning is cheap search over estimated plans, so a bad plan usually means bad inputs to the estimate, not a lazy planner.',
        views: [
          view('plan', 'plan', {
            caption: 'A plan is a tree of operators, each with an estimated row count and cost',
            nodes: [
              { depth: 0, op: 'Hash Join', est: '120', cost: '1.05..42.10', highlight: true, tone: 'accent' },
              { depth: 1, op: 'Seq Scan', on: 'customers', est: '1,000', cost: '0.00..18.00' },
              { depth: 1, op: 'Hash', est: '10,000', cost: '25.00..25.00' },
              { depth: 2, op: 'Seq Scan', on: 'orders', est: '10,000', cost: '0.00..25.00' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'step 1', value: 'parse + rewrite' },
              { label: 'step 2', value: 'plan: search for cheapest', tone: 'accent' },
              { label: 'step 3', value: 'execute the chosen plan' },
              { label: 'plans compared', value: 'often thousands' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'EXPLAIN prints the plan; it does not run the query.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Cost is relative, rows are the claim',
        short: 'Cost & rows',
        body: 'A plan line like `(cost=0.00..22100.00 rows=1 width=64)` packs three things. The two cost numbers are start-up cost and total cost, in arbitrary units built from constants such as the cost of a sequential page read (1.0 by default in PostgreSQL) and a random one (4.0). The `rows` value is the expected output count per loop. Treat cost as a ranking only within one query on one server; `rows=` is the number worth checking against reality.',
        takeaway: 'Cost numbers explain which plan won, but only row estimates can be checked; never compare costs across queries or servers.',
        views: [
          view('plan', 'plan', {
            caption: 'Two candidate plans for the same query: costs rank them, rows are the claim',
            nodes: [
              { depth: 0, op: 'Seq Scan', on: 'orders', est: '1', cost: '0.00..22,100.00', tone: 'bad' },
              { depth: 0, op: 'Index Scan', using: 'orders_email_idx', on: 'orders', est: '1', cost: '0.43..16.07', highlight: true, tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'seq_page_cost', value: '1.0' },
              { label: 'random_page_cost', value: '4.0' },
              { label: 'cost', value: 'relative units only', tone: 'warn' },
              { label: 'rows=', value: 'check this one', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Lower cost wins — but only inside one planning decision.', tone: 'info' },
              { text: 'The index scan wins here: 16.07 &lt; 22,100.', tone: 'good' },
            ],
          }),
        ],
      },
      {
        title: 'Where the estimates come from',
        short: 'Statistics',
        body: 'The planner keeps statistics in system catalogs, filled by sampling up to 30,000 rows per table: `ANALYZE` in PostgreSQL, `ANALYZE TABLE` in MySQL, `UPDATE STATISTICS` in SQL Server. For each column it stores a distinct-value count, a most-common-values list, a histogram of the rest, and the null fraction. Estimates multiply out: row count times a column\u2019s selectivity gives predicted matches, and those counts flow up the plan tree. Nothing is measured per query.',
        takeaway: 'Row estimates are only as good as ANALYZE\u2019s sample: skewed, correlated, or freshly loaded columns break the independence assumption.',
        views: [
          view('table', 'table', {
            caption: 'Column statistics for orders, simplified',
            columns: [{ name: 'column' }, { name: 'n_distinct' }, { name: 'most common values', tone: 'info' }, { name: 'null_frac' }],
            rows: [
              ['status', '4', 'shipped 0.62 · pending 0.21', '0.00'],
              ['customer_id', '≈ 480,000', '(none — all unique)', '0.00'],
              ['created_at', '≈ 9,900,000', '(histogram)', '0.00'],
              ['email', '≈ 10,000,000', '(histogram)', '0.00'],
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'ANALYZE sample', value: 'up to 30,000 rows', tone: 'accent' },
              { label: 'statistics target', value: '100 (default)' },
              { label: 'per column', value: 'n_distinct · MCV · histogram' },
              { label: 'estimates', value: 'extrapolated, not measured' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'ANALYZE reads a sample, not the whole table. Skew hides in the rows it did not see.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'When estimates drift from reality',
        short: 'Wrong guesses',
        body: 'Two things break estimates. **Correlation**: a city and a postal code look independent in separate histograms, so the planner multiplies two selectivities and predicts far too few rows. **Staleness**: load a million rows and statistics still describe yesterday\u2019s table until `ANALYZE` runs. The symptom is the same: `rows=1000` where actual is 3, or the reverse, and a join order chosen for the wrong shape. Fix statistics first; extended statistics help with correlation.',
        takeaway: 'Bad estimates come from stale or misleading statistics; the repair is usually ANALYZE or extended statistics, not a manual hint.',
        views: [
          view('plan', 'plan', {
            caption: 'Estimate 1,000 rows, get 3: a typical stale-statistics surprise',
            nodes: [
              { depth: 0, op: 'Nested Loop', est: '1,000', act: '3', cost: '8.30..412.10', highlight: true, tone: 'bad' },
              { depth: 1, op: 'Seq Scan', on: 'customers', est: '1,000', act: '1,000', cost: '0.00..18.00' },
              { depth: 1, op: 'Index Scan', using: 'orders_customer_id_idx', on: 'orders', est: '1,000', act: '1 per loop', cost: '0.43..0.39' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'estimated rows', value: '1,000' },
              { label: 'actual rows', value: '3', tone: 'bad' },
              { label: 'off by', value: '≈ 333×', tone: 'bad' },
              { label: 'usual fix', value: 'ANALYZE, then extended stats', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Stale: bulk load finished, ANALYZE has not run yet.', tone: 'warn' },
              { text: 'Correlated: city and postcode are treated as independent columns.', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'EXPLAIN ANALYZE is the ground truth',
        short: 'Measure it',
        body: '`EXPLAIN` only guesses. `EXPLAIN ANALYZE` runs the query and annotates every node with real time, actual rows, and loops. With `BUFFERS` you also see pages hit and read: `EXPLAIN (ANALYZE, BUFFERS)`. Compare `rows=` with `actual rows=` node by node; the first big mismatch — say 1,000 estimated against 3 actual — is the one to investigate. Remember that ANALYZE executes the statement, so wrap writes in a transaction you roll back.',
        takeaway: 'Measure before you tune: EXPLAIN (ANALYZE, BUFFERS) shows both the guess and the bill — which nodes spent the time and pages.',
        views: [
          view('plan', 'plan', {
            caption: 'EXPLAIN (ANALYZE, BUFFERS): the second index scan expected 1,000 rows per loop and got 1',
            nodes: [
              { depth: 0, op: 'Nested Loop', est: '1,000', act: '3', cost: '8.30..412.10', highlight: true, tone: 'warn' },
              { depth: 1, op: 'Index Scan', using: 'customers_pkey', on: 'customers', est: '1', act: '1', buffers: 'hit=1 read=3' },
              { depth: 1, op: 'Index Scan', using: 'orders_customer_id_idx', on: 'orders', est: '1,000', act: '1 (loops=3)', buffers: 'hit=3 read=9', tone: 'bad' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'rows= vs actual rows', value: '1,000 vs 1 per loop', tone: 'bad' },
              { label: 'buffers', value: 'hit=4 read=12', tone: 'accent' },
              { label: 'time', value: 'actual time per node' },
              { label: 'careful', value: 'ANALYZE runs the query' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Compare estimates and actuals top-down; stop at the first node that is badly off.', tone: 'info' },
              { text: 'For writes: BEGIN; EXPLAIN (ANALYZE) …; ROLLBACK;', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'Find the query, then measure it',
        short: 'Find it',
        body: 'Do not tune from memory. Most engines keep statement-level totals — calls, total time, rows — in a query store: `pg_stat_statements` in PostgreSQL, the slow log or `performance_schema` in MySQL, Query Store in SQL Server. Sort by total time: a 5 ms query run a million times matters more than a 4-second query run hourly. Take the top offender, run `EXPLAIN (ANALYZE, BUFFERS)` with real parameters, and only then decide whether the plan, the indexes, or the query shape is wrong.',
        takeaway: 'Spend tuning effort where the time goes: find the top query by total time, then measure its plan instead of guessing.',
        views: [
          view('table', 'table', {
            caption: 'Statement totals by total time (pg_stat_statements style)',
            columns: [{ name: 'query' }, { name: 'calls' }, { name: 'mean time' }, { name: 'total time' }],
            rows: [
              ["SELECT … FROM orders WHERE customer_id = $1", '1,000,000', '5 ms', '5,000 s'],
              ["UPDATE jobs SET status = 'done' WHERE id = $1", '2,400', '800 ms', '1,920 s'],
              ["SELECT … FROM orders WHERE created_at >= $1", '60', '4 s', '240 s'],
              ["INSERT INTO events …", '18,000', '2 ms', '36 s'],
            ],
            rowStates: ['active', 'idle', 'idle', 'dim'],
            rowPointer: { at: 0, label: 'biggest total: 1M calls × 5 ms', tone: 'accent' },
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'hot query', value: '1M calls × 5 ms = 5,000 s', tone: 'accent' },
              { label: 'rare slow report', value: '60 calls × 4 s = 240 s' },
              { label: 'sort by', value: 'total time, not mean', tone: 'good' },
              { label: 'next step', value: 'EXPLAIN (ANALYZE, BUFFERS)' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'A 5 ms query called a million times is 20× the work of an hourly report.', tone: 'info' }],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 8. joins
  // =========================================================================
  {
    id: 'joins',
    module: 'execution',
    title: 'Three Join Algorithms',
    subtitle: 'Nested loop, hash join, and merge join. None is best; the sizes and the indexes decide.',
    minutes: 7,
    level: 'Working knowledge',
    diagramLabel: 'Nested loop, hash and merge join compared on the same two tables',
    engineNotes: [
      { engine: 'PostgreSQL', note: 'Nested Loop, Hash Join and Merge Join appear in `EXPLAIN`; `work_mem` sizes hash tables and sorts before they spill to disk.' },
      { engine: 'MySQL · InnoDB', note: 'Historically nested-loop only; MySQL 8.0.18+ adds hash joins for equi-joins; `join_buffer_size` sizes batched probes.' },
      { engine: 'SQL Server', note: 'Nested Loops, Hash Match and Merge Join; the optimizer compares estimated costs the same way.' },
      { engine: 'SQLite', note: 'Nested-loop joins only, with automatic indexes built on the inner side when that helps.' },
    ],
    learn: [
      'How nested loop, hash join, and merge join each do their work',
      'Which sizes and properties each algorithm needs',
      'Why planner statistics decide the join method',
    ],
    takeaways: [
      'Nested loop is O(n·m) but excellent when the outer side is tiny or the inner side is indexed.',
      'Hash join builds a hash table on the smaller side and probes it once with the larger: O(n + m) plus memory.',
      'Merge join needs both inputs sorted and walks them with two pointers: O(n + m), almost no memory.',
    ],
    quiz: {
      q: 'You join a 50-row `countries` table to a 10-million-row `orders` table on `country_code`, with an index on `orders(country_code)`. Which join would you expect, and why? What changes if the join has no usable index?',
      a: 'With 50 countries and an index on orders.country_code, a nested loop is attractive: 50 outer rows, each probe an index lookup that returns a moderate number of orders. Without an index on the inner side, each of the 50 probes would scan 10 million rows, so the planner would much rather hash the small countries table and scan orders once, or sort both sides and merge.',
    },
    steps: [
      {
        title: 'Nested loop: simple, multiplied',
        short: 'Nested loop',
        body: 'A nested loop join takes each row from the outer input and checks it against every row of the inner input. With 500 outer rows and 5,000 inner rows that is 2.5 million comparisons — O(n·m). It shines when the outer side is tiny, when the inner side has an index on the join key, or when the inner side fits in cache. Without an index on the inner side, large inputs make it hopeless.',
        takeaway: 'Nested loop is the cheapest join for small outer sets or indexed inner lookups, and the worst choice when both sides are large and unindexed.',
        views: [
          view('join', 'join', {
            caption: 'Nested loop: outer row 2 is being checked against inner row 3 — 9 checks so far',
            mode: 'nested',
            left: { title: 'outer · customers (4 rows)', cells: ['AR', 'AR', 'BR', 'CL'], active: 1 },
            right: { title: 'inner · orders (6 rows)', cells: ['AR', 'BR', 'AR', 'CL', 'AR', 'BR'], active: 2 },
            note: 'Checks so far: 1 × 6 + 3 = 9 of 24. Emit a pair whenever the join keys match.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'outer rows', value: '4' },
              { label: 'inner rows', value: '6' },
              { label: 'comparisons', value: '4 × 6 = 24', tone: 'accent' },
              { label: 'cost shape', value: 'O(n · m)', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'With an index on the inner key, each probe becomes an index lookup: O(n log m).', tone: 'good' },
            ],
          }),
        ],
      },
      {
        title: 'Hash join: build once, probe once',
        short: 'Hash join',
        body: 'A hash join reads the smaller input first and hashes each join key into memory — the **build** phase. Then it streams the larger input, hashes each key, and looks up the matching bucket — the **probe** phase. Each side is read once: 4 build rows and 6 probe rows means 10 touched, not 24. Work is O(n + m), plus spills when the hash table outgrows the memory budget (`work_mem` in PostgreSQL). It needs an equality condition; ranges are out.',
        takeaway: 'Hash join reads both sides once at the cost of memory: if the build side does not fit in work_mem, it spills to disk in batches.',
        views: [
          view('join', 'join', {
            caption: 'Hash join: build a bucket per key from the 4-row side, then probe with the 6-row side',
            mode: 'hash',
            left: { title: 'build · customers (4 rows)', cells: [{ v: 'AR', state: 'build' }, { v: 'AR', state: 'build' }, { v: 'BR', state: 'build' }, { v: 'CL', state: 'build' }] },
            right: { title: 'probe · orders (6 rows)', cells: [{ v: 'AR', state: 'probe' }, 'BR', 'AR', 'CL', 'AR', 'BR'], active: 0 },
            panel: {
              kind: 'buckets',
              title: 'Hash table on country_code',
              buckets: [
                { k: 'AR', items: ['c1', 'c2'], state: 'active' },
                { k: 'BR', items: ['c3'], state: 'idle' },
                { k: 'CL', items: ['c4'], state: 'idle' },
                { k: 'PE', items: [], state: 'dim' },
              ],
            },
            note: 'Probe row 1 hashes to bucket AR → matches customers c1 and c2. Eight rows are read in total.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'build rows', value: '4' },
              { label: 'probe rows', value: '6' },
              { label: 'rows read', value: '4 + 6 = 10', tone: 'accent' },
              { label: 'memory', value: 'hash table ≤ work_mem', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'work_mem (commonly a few MB per node) sets when the build side spills to disk.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Merge join: two sorted pointers',
        short: 'Merge join',
        body: 'A merge join needs both inputs sorted on the join key. It puts a pointer at the start of each and walks them like merging two sorted lists: matching keys are emitted, the smaller key advances that side, and duplicates may need a short rewind. Each input is read once — 4 + 6 = 10 rows for our two tables — so O(n + m) with constant memory. But any unsorted input needs a `Sort` first, at O(n log n).',
        takeaway: 'Merge join is linear once inputs are sorted and needs almost no memory, but you pay to sort any input that is not already in index order.',
        views: [
          view('join', 'join', {
            caption: 'Merge join: both sides sorted by country_code, two pointers walking forward',
            mode: 'merge',
            left: { title: 'sorted · customers (4 rows)', cells: ['AR', 'AR', 'BR', 'CL'], active: 1 },
            right: { title: 'sorted · orders (6 rows)', cells: ['AR', 'BR', 'BR', 'CL', 'PE', 'PE'], active: 1 },
            panel: { kind: 'merge', title: 'Output emitted so far', items: ['c1 × o1', 'c2 × o1'], active: 1 },
            note: 'Both pointers are on AR: emit pairs, then advance. Next, left BR meets right BR.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'inputs sorted?', value: 'required', tone: 'warn' },
              { label: 'pointer steps', value: '4 + 6 = 10', tone: 'accent' },
              { label: 'memory per row', value: 'constant', tone: 'good' },
              { label: 'if unsorted', value: '+ Sort (O(n log n))', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'An index on the join key can hand merge join its sort order for free.', tone: 'good' }],
          }),
        ],
      },
      {
        title: 'The planner joins on estimates',
        short: 'Cost decides',
        body: 'The planner does not know your data; it has row-count estimates. It prices 3 options: nested loop as outer rows × cost per inner probe (an index lookup is cheap, a full scan is not), hash join as one read of each side plus memory, and merge join as one pass plus sorts for order. Wrong cardinality estimates usually explain a bad join choice. The memory budget (`work_mem` in PostgreSQL, `join_buffer_size` in MySQL) caps a hash or sort before it spills.',
        takeaway: 'Join choice is a cost comparison driven by estimates; accurate row counts matter more than any single tuning knob.',
        views: [
          view('plan', 'plan', {
            caption: 'Same query, three candidate methods — estimated costs decide',
            nodes: [
              { depth: 0, op: 'Hash Join', est: '1,000', cost: '12,400', highlight: true, tone: 'good' },
              { depth: 0, op: 'Nested Loop', est: '1,000', cost: '88,000', tone: 'bad' },
              { depth: 0, op: 'Merge Join', est: '1,000', cost: '19,300', tone: 'neutral' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'estimated rows', value: 'the key input', tone: 'accent' },
              { label: 'hash join', value: 'reads each side once' },
              { label: 'merge join', value: 'needs sorted inputs' },
              { label: 'work_mem', value: 'spill threshold' },
            ],
          }),
          view('note', 'annotation', {
            notes: [
              { text: 'Hash join wins here on estimated cost (12,400 < 19,300 < 88,000).', tone: 'good' },
              { text: 'If the 1,000-row estimate is really 3 rows, all three prices change.', tone: 'warn' },
            ],
          }),
        ],
      },
      {
        title: 'The same tables, three algorithms',
        short: 'Compared',
        body: 'Here is the same work done three ways on two small tables: 4 customers, 6 orders. Nested loop checks 4 × 6 = 24 pairs. Hash join hashes four build rows into three non-empty buckets, then probes six rows once. Merge join walks two sorted lists, at most 10 pointer steps. With big tables the gaps widen fast: the difference is linear versus quadratic, not a constant-factor polish.',
        takeaway: 'On identical inputs, nested loop work grows with the product while hash and merge grow with the sum; sizes decide which matters.',
        views: [
          view('chips', 'costchips', {
            chips: [
              { label: 'nested loop', value: '4 × 6 = 24 pair checks', tone: 'bad' },
              { label: 'hash join', value: '4 builds + 6 probes = 10', tone: 'good' },
              { label: 'merge join', value: '≤ 10 pointer steps', tone: 'good' },
              { label: 'same data', value: '4 customers · 6 orders' },
            ],
          }),
          view('plan', 'plan', {
            caption: 'Rows touched by each method on the same two inputs',
            nodes: [
              { depth: 0, op: 'Nested Loop', on: 'customers × orders', est: '24 row checks', cost: 'product', tone: 'bad' },
              { depth: 0, op: 'Hash Join', on: 'customers ⋈ orders', est: '10 rows read', cost: 'sum', highlight: true, tone: 'good' },
              { depth: 0, op: 'Merge Join', on: 'customers ⋈ orders', est: '10 steps', cost: 'sum', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'At 4 × 6 nobody cares. At 500,000 × 5,000,000, the 24× gap is the whole query.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'No best join, only fit',
        short: 'Which fits',
        body: 'Choose by size and shape. Tiny outer side, or a useful index on the inner side: nested loop. Two large unindexed inputs with an equality condition: hash join, if the build side fits in memory. Inputs already sorted by an index, or huge inputs with little memory: merge join. The common mistake is memorising \u201Chash join is fast\u201D; it is fast for specific sizes. When a join is slow, compare estimated and actual rows on its 2 inputs first.',
        takeaway: 'There is no best join algorithm, only the one whose costs fit your sizes, indexes, and memory; fix the estimates before touching the method.',
        views: [
          view('table', 'table', {
            caption: 'A cheat sheet to reason from — not rules to memorise blindly',
            columns: [{ name: 'method' }, { name: 'sweet spot' }, { name: 'watch out for' }],
            rows: [
              ['Nested loop', 'tiny outer, or indexed inner', 'both sides large'],
              ['Hash join', 'large · equality · fits work_mem', 'spills to disk'],
              ['Merge join', 'inputs already sorted', 'sort needed otherwise'],
            ],
            rowStates: ['good', 'good', 'good'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'tiny outer / indexed inner', value: 'nested loop', tone: 'accent' },
              { label: 'big + equality', value: 'hash join' },
              { label: 'already sorted', value: 'merge join' },
              { label: 'first thing to check', value: 'estimated vs actual rows', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'An index on the inner side turns nested loop into a top choice.', tone: 'info' }],
          }),
        ],
      },
    ],
  },

  // =========================================================================
  // 9. mvcc
  // =========================================================================
  {
    id: 'mvcc',
    module: 'concurrency',
    title: 'MVCC: Writers Don\u2019t Block Readers',
    subtitle: 'Writers never make readers wait. The price is old row versions and a cleanup process that has to keep up.',
    minutes: 8,
    level: 'Deep dive',
    diagramLabel: 'MVCC timeline: snapshots, row versions, and a vacuum sweep',
    engineNotes: [
      { engine: 'PostgreSQL', note: 'Old versions stay in the heap; `VACUUM` removes them and the visibility map tracks all-visible pages. Default isolation is Read Committed.' },
      { engine: 'MySQL · InnoDB', note: 'Old versions go to undo logs and purge threads remove them; the default isolation level is REPEATABLE READ.' },
      { engine: 'SQL Server', note: 'Default READ COMMITTED takes locks; RCSI or READ_COMMITTED_SNAPSHOT switches to row versioning kept in tempdb.' },
      { engine: 'SQLite', note: 'WAL mode gives readers a consistent snapshot while a single writer appends; there are no per-row versions and only one writer at a time.' },
    ],
    learn: [
      'How snapshots let readers and writers ignore each other',
      'What xmin and xmax mean on a row version',
      'Why long transactions cause bloat and how vacuum or purge reclaims space',
    ],
    takeaways: [
      'Readers use a snapshot and never wait for writers; writers add new row versions instead of overwriting old ones.',
      'Dead versions pile up until vacuum or purge removes them, and a long-lived snapshot can stop that cleanup.',
      'MVCC trades disk space and cleanup work for non-blocking reads: a trade to monitor, not forget.',
    ],
    quiz: {
      q: 'A report transaction stays open for six hours on a busy orders table with heavy updates. What happens to the table and its indexes, and how would you confirm it?',
      a: 'The report has run for 6 hours, so it pins an old snapshot. Postgres cannot vacuum away any row version that snapshot might still need to see, so updates keep adding new versions while old ones pile up. The table and its indexes grow, scans touch more pages, and performance drifts. To confirm, look for the long-running transaction in `pg_stat_activity` (or `information_schema.innodb_trx`) and check dead-tuple counters such as `n_dead_tup`. Ending the transaction lets vacuum reclaim the space.',
    },
    steps: [
      {
        title: 'Every transaction reads a snapshot',
        short: 'Snapshots',
        body: 'Under MVCC, every statement (and in stricter isolation levels, every transaction) works from a **snapshot**: a record of which transactions had committed when it started — say, everything up to 105 is visible. Every row is judged against that same snapshot, so a reader sees one consistent point in time. It never takes a row lock and never waits for a writer to finish. Only 2 writers changing the same row ever wait on each other.',
        takeaway: 'Snapshots give every read a consistent view without locks, so readers and writers stop blocking each other; only write-write conflicts still wait.',
        views: [
          view('timeline', 'timeline', {
            caption: 'Two readers, one writer: each reader pins the state of the database at its snapshot',
            units: 10,
            txns: [
              { label: 'T1 read', start: 0, end: 9, tone: 'info', note: 'snapshot at 1' },
              { label: 'T2 write', start: 3, end: 7, tone: 'accent', note: 'UPDATE row' },
              { label: 'T3 read', start: 5, end: 9, tone: 'good', note: 'snapshot at 5' },
            ],
            markers: [
              { at: 1, label: 'T1 snapshot', tone: 'info' },
              { at: 5, label: 'T3 snapshot', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'snapshot is', value: 'a commit-log position' },
              { label: 'locks taken by readers', value: 'none', tone: 'good' },
              { label: 'what blocks', value: 'only write-write', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'T1 sees the database as of its snapshot, even if T2 is writing right now.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Updates write a new version',
        short: 'New version',
        body: 'An `UPDATE` copies the row into a new tuple, stamps it with its creating transaction ID (`xmin`, say 105), and leaves the old version in place marked as replaced by transaction 105 (`xmax`), its deleter or updater. The engine decides which versions a snapshot may see from those two IDs: a version is visible if its `xmin` committed before your snapshot and its `xmax` had not. Nothing is overwritten in place.',
        takeaway: 'Updating a row appends a new version and marks the old one, which is how readers keep seeing the old value while a writer works.',
        views: [
          view('timeline', 'timeline', {
            caption: 'UPDATE at T2: version 1 gets xmax = 105; version 2 is created with xmin = 105',
            units: 10,
            txns: [
              { label: 'T1 read', start: 0, end: 10, tone: 'info', note: 'snapshot before 105' },
              { label: 'T2 update', start: 4, end: 8, tone: 'accent', note: 'txid 105' },
            ],
            markers: [{ at: 1, label: 'T1 snapshot', tone: 'info' }],
            versions: [
              { label: 'v1 · old version', xmin: '100', xmax: '105', state: 'old' },
              { label: 'v2 · new version', xmin: '105', xmax: '\u2014', state: 'new' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'xmin', value: 'transaction that created the row', tone: 'good' },
              { label: 'xmax', value: 'transaction that replaced or deleted it', tone: 'bad' },
              { label: 'in-place overwrite', value: 'never', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'T1 still sees v1 (xmax 105 had not committed yet); new queries see v2.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Readers keep the old version',
        short: 'No blocking',
        body: 'While the writer holds an uncommitted new version, a concurrent reader ignores it and keeps using the old one — and the writer never waits for the reader either. After the writer commits at time 5, snapshots taken after that see the new version; a snapshot taken at time 1 keeps seeing the old one. Two transactions can read different values for the same row at the same moment, and both are right for their own snapshot.',
        takeaway: 'Concurrency without blocking means different transactions may see different versions of one row; consistency is defined per snapshot, not globally.',
        views: [
          view('timeline', 'timeline', {
            caption: 'T1 (old snapshot) reads v1 while T3 (new snapshot) reads v2. Neither waited.',
            units: 10,
            txns: [
              { label: 'T1 read', start: 0, end: 10, tone: 'info', note: 'sees v1' },
              { label: 'T2 write', start: 2, end: 5, tone: 'accent', note: 'commits at 5' },
              { label: 'T3 read', start: 6, end: 10, tone: 'good', note: 'sees v2' },
            ],
            markers: [
              { at: 1, label: 'T1 snapshot', tone: 'info' },
              { at: 6, label: 'T3 snapshot', tone: 'good' },
            ],
            versions: [
              { label: 'v1 · visible to T1', xmin: '100', xmax: '105', state: 'old' },
              { label: 'v2 · visible to T3', xmin: '105', xmax: '\u2014', state: 'live' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'T1 sees', value: 'v1 (old value)', tone: 'info' },
              { label: 'T3 sees', value: 'v2 (new value)', tone: 'good' },
              { label: 'reader wait time', value: '0 ms', tone: 'accent' },
              { label: 'writer wait time', value: '0 ms', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Different answers to the same SELECT are fine: each matches its snapshot.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Dead versions pile up',
        short: 'Dead tuples',
        body: 'Once no snapshot can see an old version, it is dead — but it still occupies its slot in the table page, and index entries still point at it. Repeated updates of a hot row leave a chain of versions. The table\u2019s physical size grows even though the live row count does not: 1 million rows updated ten times each is up to 10 million tuples\u2019 worth of space until something cleans up. That something is the vacuum or purge process.',
        takeaway: 'MVCC moves the cost of updates into dead tuples and index entries, which take disk space and make every scan read more pages until vacuum runs.',
        views: [
          view('timeline', 'timeline', {
            caption: 'Ten updates to the same row leave ten dead versions queued for a vacuum sweep',
            units: 10,
            txns: [{ label: 'T4', start: 0, end: 9, tone: 'accent', note: '10 updates on one row' }],
            vacuum: { at: 9, label: 'VACUUM sweep', tone: 'accent' },
            versions: [
              { label: 'v1', xmin: '101', xmax: '102', state: 'dead' },
              { label: 'v2', xmin: '102', xmax: '103', state: 'dead' },
              { label: 'v3', xmin: '103', xmax: '104', state: 'dead' },
              { label: 'v4', xmin: '104', xmax: '\u2014', state: 'live' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'live rows', value: '1,000,000' },
              { label: 'tuple versions', value: 'up to 10,000,000', tone: 'bad' },
              { label: 'space freed yet', value: 'none', tone: 'warn' },
              { label: 'who cleans up', value: 'VACUUM / autovacuum', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Dead versions still sit in page slots and index entries until vacuum clears them.', tone: 'warn' }],
          }),
        ],
      },
      {
        title: 'VACUUM reclaims the space',
        short: 'Vacuum',
        body: '`VACUUM` walks pages, marks space used by dead versions as reusable for later writes on the same page, returns fully empty pages for reuse, and removes index entries pointing at dead rows. It normally does not shrink the file on disk — that takes a rewriting `VACUUM FULL`, which holds a heavy lock. Background workers do this on their own: PostgreSQL autovacuum triggers around 50 + 20% dead rows (about 200,050 on a 1-million-row table); InnoDB\u2019s purge threads run continuously.',
        takeaway: 'VACUUM makes dead space reusable without blocking reads, and only VACUUM FULL returns space to the OS — at the price of an exclusive lock.',
        views: [
          view('timeline', 'timeline', {
            caption: 'The vacuum sweep passes: dead versions are reclaimed, the live one stays',
            units: 10,
            txns: [{ label: 'T4', start: 0, end: 6, tone: 'accent', note: 'updates row, commits' }],
            vacuum: { at: 7, label: 'VACUUM sweep', tone: 'accent' },
            versions: [
              { label: 'v1', xmin: '101', xmax: '102', state: 'reclaimed' },
              { label: 'v2', xmin: '102', xmax: '103', state: 'reclaimed' },
              { label: 'v3', xmin: '103', xmax: '\u2014', state: 'live' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'VACUUM', value: 'reuses space inside pages', tone: 'good' },
              { label: 'blocks reads?', value: 'no', tone: 'good' },
              { label: 'file size on disk', value: 'usually unchanged', tone: 'warn' },
              { label: 'VACUUM FULL', value: 'rewrites · exclusive lock', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Autovacuum does this in the background; it is maintenance, not a manual chore.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'A long snapshot blocks cleanup',
        short: 'Long transactions',
        body: 'Here is the production incident. A report or a forgotten `BEGIN` holds a snapshot from 9 a.m. Cleanup can only remove versions older than the oldest snapshot still in use, so every update since leaves a dead tuple that must stay. The table and its indexes swell, scans read more pages, and queries slow for everyone. The fix is not a knob: find the long transaction in `pg_stat_activity` (PostgreSQL) or `information_schema.innodb_trx` (MySQL) and end it, or keep reports short.',
        takeaway: 'One long-running transaction can pin every dead row created after its snapshot, turning MVCC\u2019s space trade-off into open-ended bloat.',
        views: [
          view('timeline', 'timeline', {
            caption: 'The report\u2019s snapshot at 1 blocks vacuum at 6: nothing newer can be reclaimed',
            units: 12,
            txns: [{ label: 'report', start: 0, end: 12, tone: 'bad', note: 'snapshot held since 1' }],
            markers: [{ at: 1, label: 'oldest snapshot', tone: 'bad' }],
            vacuum: { at: 6, label: 'VACUUM stops here', tone: 'warn' },
            versions: [
              { label: 'v1', xmin: '100', xmax: '105', state: 'dead' },
              { label: 'v2', xmin: '105', xmax: '108', state: 'dead' },
              { label: 'v3', xmin: '108', xmax: '\u2014', state: 'live' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'dead tuples reclaimable', value: '0 while the snapshot lives', tone: 'bad' },
              { label: 'table + indexes', value: 'keep growing', tone: 'bad' },
              { label: 'find it with', value: 'pg_stat_activity', tone: 'accent' },
              { label: 'fix', value: 'end the long transaction', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'idle in transaction is the classic culprit: a session ran BEGIN and went to lunch.', tone: 'warn' }],
          }),
        ],
      },
      {
        title: 'Read committed vs repeatable read',
        short: 'Isolation levels',
        body: 'MVCC also defines your isolation level by *when* the snapshot is taken. **Read committed**, the common default, takes a new snapshot at the start of each statement, so 2 identical `SELECT`s can see different data if something committed in between. **Repeatable read** keeps 1 snapshot for the whole transaction, so reads are stable; a conflicting write aborts with a serialization error. **Serializable** adds conflict tracking on top. Choose the weakest level your logic tolerates.',
        takeaway: 'Isolation levels are snapshot rules: statement-level snapshots trade stability for freshness, while transaction-level snapshots trade write conflicts for consistency.',
        views: [
          view('timeline', 'timeline', {
            caption: 'Read committed re-snapshots every statement; repeatable read keeps the snapshot from the first one',
            units: 10,
            txns: [
              { label: 'T1 RR', start: 0, end: 9, tone: 'info', note: 'one snapshot at 1' },
              { label: 'T2 write', start: 2, end: 5, tone: 'accent', note: 'commits at 5' },
            ],
            markers: [
              { at: 1, label: 'T1 snapshot', tone: 'info' },
              { at: 6, label: 'RC: fresh snapshot here', tone: 'gold' },
            ],
            versions: [
              { label: 'v1 · read committed #1', xmin: '100', xmax: '105', state: 'old' },
              { label: 'v2 · read committed #2', xmin: '105', xmax: '\u2014', state: 'live' },
            ],
          }),
          view('table', 'table', {
            caption: 'When the snapshot is taken decides what you see',
            columns: [{ name: 'level' }, { name: 'snapshot taken' }, { name: 'you may observe' }],
            rows: [
              ['Read committed', 'each statement', 'non-repeatable reads'],
              ['Repeatable read', 'first read of the txn', 'stable reads, more aborts'],
              ['Serializable', 'first read + conflict checks', 'as if transactions ran in sequence'],
            ],
            rowStates: ['active', 'idle', 'idle'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'read committed', value: 'snapshot per statement', tone: 'accent' },
              { label: 'repeatable read', value: 'snapshot per transaction' },
              { label: 'serializable', value: '+ conflict tracking', tone: 'good' },
            ],
          }),
        ],
      },
    ],
  },
  // =========================================================================
  // MODULE 05 · BEYOND RELATIONAL
  // =========================================================================

  // 10. document-stores
  {
    id: 'document-stores',
    module: 'beyond',
    title: 'Documents: MongoDB\u2019s Trade',
    subtitle: 'A document store turns a multi-table read into one lookup and flexible fields into your problem. Know which side of that trade you are on.',
    minutes: 7,
    level: 'Working knowledge',
    diagramLabel: 'A nested document, an embedding decision, and a B-tree index on a field path',
    engineNotes: [
      { engine: 'MongoDB', note: 'Collections hold BSON documents up to 16 MB; `_id` is indexed by default; `$lookup` is a left outer join since 3.2; multi-document transactions since 4.0.' },
      { engine: 'PostgreSQL · jsonb', note: 'Stores JSON documents in a column, with GIN indexes for containment queries. Rows stay relational, so you keep joins and constraints.' },
      { engine: 'Amazon DynamoDB', note: 'Key-value plus nested documents: items are addressed by partition key and optional sort key, with no server-side joins.' },
      { engine: 'Couchbase', note: 'JSON documents with SQL-like N1QL queries and indexes; joins are supported but not the default way to model.' },
    ],
    learn: [
      'Why nesting turns a multi-table read into one lookup',
      'That document indexes are still B-trees on field paths',
      'Which workloads documents win — and where relational constraints win',
    ],
    takeaways: [
      'A document store keeps self-describing nested records together, so a read that fits the nesting is one lookup.',
      'Indexes are still B-trees keyed by field paths; the B-tree lesson applies unchanged, only the key changes.',
      'The trade: no joins by default, and uniqueness, types and references move into application code.',
    ],
    quiz: {
      q: 'An ordering service stores one document per order, with line items embedded as an array, and now needs a report joining orders to the current price list. What does the document model make easy, and what does this report cost?',
      a: 'Embedded line items make the common read — fetch an order with everything on it — a single-document lookup: 1 index seek and 1 document read. The report is the hard part. Prices live in another collection, so the database cannot join by default: `$lookup` does it per document, or the application fetches prices and stitches results together. For heavy cross-entity reporting you would copy data into a warehouse or a relational store.',
    },
    steps: [
      {
        title: 'A collection holds documents',
        short: 'Documents',
        body: 'A document database stores **documents**: self-describing records such as BSON, JSON-like maps that can hold scalars, nested objects and arrays. Documents live in collections, roughly 1 per entity type. No fixed row width is required, and nothing forces every document in a collection to share the same fields. Each document gets a unique `_id`, indexed by default.',
        takeaway: 'Flexible fields make changing the shape cheap per document, but nothing stops two documents from disagreeing about what a field means.',
        views: [
          view('doc', 'document', {
            caption: 'One order as a BSON document: scalars, a nested object and an array of items',
            title: 'orders collection · one document',
            doc: {
              _id: 'ObjectId("65f1c2a9")',
              customer: { name: 'Ada Lovelace', email: 'ada@example.com' },
              items: [
                { sku: 'A-104', qty: 2, price: 24.5 },
                { sku: 'B-220', qty: 1, price: 99.5 },
              ],
              status: 'paid',
              total: 148.5,
            },
            marks: [
              { path: 'customer.email', tone: 'accent', note: 'indexed field' },
              { path: 'items', tone: 'good', note: 'embedded array' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'unit', value: 'one document (BSON)' },
              { label: 'grouping', value: 'collection' },
              { label: 'schema', value: 'per document' },
              { label: '_id', value: 'unique index by default', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Each card is one document; fields can differ from the next one in the collection.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Embed what you read together',
        short: 'Embedding',
        body: 'The model\u2019s main lever is **embedding**: put child data inside the parent document instead of a separate collection. An order with 3 line items stored inline is read in one lookup — no join, no second round trip. The cost is duplication and size: the same product name is repeated in a million orders, and a document must stay under the engine\u2019s size limit — 16 MB in MongoDB.',
        takeaway: 'Embedding trades duplicated bytes and a document size cap for a single-read answer to the query you actually run.',
        views: [
          view('doc', 'document', {
            caption: 'Embedded line items: the order and its 2 items are one document, one lookup',
            title: 'orders collection · items embedded',
            doc: {
              _id: 'ObjectId("65f1c2a9")',
              customer: { name: 'Ada Lovelace', email: 'ada@example.com' },
              items: [
                { sku: 'A-104', qty: 2, price: 24.5 },
                { sku: 'B-220', qty: 1, price: 99.5 },
              ],
              status: 'paid',
              total: 148.5,
            },
            marks: [{ path: 'items', tone: 'accent', note: 'embedded · 1 lookup' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'reads for order + items', value: '1 document lookup', tone: 'good' },
              { label: 'document limit', value: '16 MB (MongoDB)' },
              { label: 'duplication', value: 'product name × every order' },
              { label: 'joins needed', value: 'none', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Embed what is owned by the parent and read with it; keep the array bounded.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Reference data that is shared',
        short: 'Referencing',
        body: 'When a child is shared, large or updated independently, use a **reference**: store its ID and look it up separately. An order can embed its 3 line items yet reference `customer_id` and `sku`, because addresses and prices change and many orders point at one customer or product. Each reference is one more read in the application, or one more `$lookup` on the server; keep references few and indexed.',
        takeaway: 'References keep shared data normalised and consistent, at the price of extra round trips the application — or a costly server-side join — must pay.',
        views: [
          view('doc', 'document', {
            caption: 'Same order, different choices: items stay embedded, shared data becomes a reference',
            title: 'orders · references for shared data',
            doc: {
              _id: 'ObjectId("65f1c2a9")',
              customer_id: 'cust_8821',
              items: [
                { sku: 'A-104', qty: 2, price: 24.5 },
                { sku: 'B-220', qty: 1, price: 99.5 },
              ],
              status: 'paid',
              total: 148.5,
            },
            marks: [
              { path: 'customer_id', tone: 'accent', note: 'reference → 1 extra read' },
              { path: 'items', tone: 'good', note: 'owned here · embedded' },
              { path: 'items.0.sku', tone: 'accent', note: 'reference to product' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'embedded', value: 'items (owned by this order)', tone: 'good' },
              { label: 'referenced', value: 'customer_id · sku', tone: 'accent' },
              { label: 'extra reads', value: '1 per reference resolved' },
              { label: 'rule', value: 'embed together, reference apart' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Who owns it and how it changes? Read together → embed; shared → reference.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Indexes are still B-trees on paths',
        short: 'Indexes',
        body: 'Indexes in a document store are the same B-trees you met earlier, with a field path as the key: `{ "customer.email": 1 }` indexes a value nested two levels deep. A compound index on `{ status: 1, created_at: -1 }` obeys the same leftmost-prefix rule and the same `EXPLAIN` reasoning. An index over an array is **multi-key**: one index entry per array element, so an array of 50 tags costs 50 entries.',
        takeaway: 'Nothing about B-trees changes in a document store; keys are paths, and arrays multiply the number of index entries.',
        views: [
          view('tree', 'btree', {
            caption: 'The same B+ tree, keyed by order_code: [A01, A17, B04, B22, C11, C40] — a document index inside',
            tree: T_DOC_INDEX.tree,
            order: 3,
            visited: T_DOC_INDEX.bt.search('C11').path,
            marks: [{ node: T_DOC_INDEX.bt.search('C11').node, key: 'C11', tone: 'accent' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'index key', value: '{ "order_code": 1 }' },
              { label: 'path index', value: '{ "customer.email": 1 }' },
              { label: 'compound', value: '{ status: 1, created_at: -1 }' },
              { label: 'array index', value: 'multi-key: 1 entry per element', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Compound indexes follow the leftmost-prefix rule; a field path is just a key.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Invariants move into your code',
        short: 'The trade',
        body: 'A relational database enforces a foreign key; a document store asks the application to. Nothing stops an order from pointing at a deleted customer unless you add schema validation, unique indexes and careful writes. Joins exist — MongoDB\u2019s `$lookup` — but they run per document and are meant for occasional use. Multi-document transactions exist too, at more coordination cost than a single-document write, so the model nudges you to keep 1 write to 1 document.',
        takeaway: 'Giving up join-first design moves referential integrity and type checks out of the database and into your code and review process.',
        views: [
          view('table', 'table', {
            caption: 'Where each guarantee lives in a relational store versus a document store',
            columns: [{ name: 'guarantee', tone: 'info' }, { name: 'relational engine', tone: 'good' }, { name: 'document store', tone: 'warn' }],
            rows: [
              ['unique email', 'UNIQUE constraint', 'unique index + app check'],
              ['field type', 'column type', 'schema validator'],
              ['valid reference', 'FOREIGN KEY', 'application code'],
              ['multi-row atomicity', 'transaction', 'multi-document transaction (costs more)'],
            ],
            rowStates: ['good', 'good', 'warn', 'warn'],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Nothing is impossible here — your application code has to enforce it instead.', tone: 'warn' }],
          }),
        ],
      },
      {
        title: 'When documents win, when they lose',
        short: 'Decide',
        body: 'Documents win when the query pattern matches the nesting and shapes evolve: product catalogs with variable attributes, content management, user profiles, event payloads written once and read whole — read-mostly access with single-document lookups. They lose when 3+ entities must stay consistent together (ledgers, inventory counts, bookings), when reporting joins across entities, and when updates touch a small field of a large, often-updated document. Default to relational; add documents for the access pattern.',
        takeaway: 'Pick documents when one aggregate is the unit of read and write; pick relational when several entities must stay consistent in one transaction.',
        views: [
          view('rows', 'decision', {
            caption: 'Which access pattern points at documents — and which points back at relational',
            rows: [
              { need: 'Variable attributes: catalogs, content, user profiles', pick: 'document store', why: 'each item carries the fields it needs; one read fetches it whole', tone: 'accent' },
              { need: 'An order and its line items, read and written together', pick: 'document store (embed)', why: 'one document read, one atomic single-document write', tone: 'accent' },
              { need: 'Ledger, inventory or booking with cross-entity rules', pick: 'relational store', why: 'joins, foreign keys and one transaction across rows', tone: 'good' },
              { need: 'Heavy reporting that joins several entities', pick: 'relational or a warehouse', why: 'the questions cross documents; joins are the native tool', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'documents fit', value: 'nested · read-mostly · shape changes' },
              { label: 'relational fits', value: 'multi-entity rules · reports' },
              { label: 'deciding question', value: 'what is one unit of read and write?' },
            ],
          }),
        ],
      },
    ],
  },

  // 11. wide-column
  {
    id: 'wide-column',
    module: 'beyond',
    title: 'Cassandra: Model by Query',
    subtitle: 'Wide-column stores make the query the schema: partition by what you filter, cluster by what you sort, and pay for it on writes and flexibility.',
    minutes: 8,
    level: 'Deep dive',
    diagramLabel: 'A token ring, partitions sorted by clustering key, and an append-only write path',
    engineNotes: [
      { engine: 'Apache Cassandra', note: 'Partition key hashed to a token on the ring; clustering keys sort rows inside the partition. Writes go to commit log + memtable, flush to SSTables; default `gc_grace_seconds` is 10 days.' },
      { engine: 'ScyllaDB', note: 'Same data model and CQL, with a shard-per-core architecture; claims lower tail latency and less compaction overhead.' },
      { engine: 'HBase / Google Bigtable', note: 'Row-key-ordered wide-column tables: one row key, column families, timestamped cells. No token ring — the row key range is split across servers.' },
      { engine: 'Amazon DynamoDB', note: 'Managed wide-column key-value: partition key + optional sort key, items up to 400 KB, consistency chosen per read (eventually consistent or strongly consistent).' },
    ],
    learn: [
      'How partition keys route rows and clustering keys sort them',
      'Why writes are append-only and deletes leave tombstones',
      'How tunable consistency trades latency for strength per operation',
    ],
    takeaways: [
      'A wide-column table is designed around one query: partition key for routing, clustering key for order inside the partition.',
      'Writes go to an in-memory table and immutable files, so they never seek; deletes write tombstones that linger.',
      'Consistency is a per-query dial (ONE, QUORUM, ALL): choosing it is an application decision, not a database default.',
    ],
    quiz: {
      q: 'A team is moving a chat app\u2019s message history to Cassandra and needs `latest 50 messages in a room, newest first`. Which primary key fits, and what breaks if they also need `all messages by a user`?',
      a: 'Use partition key `room_id` and clustering key `sent_at DESC` (with a time-based UUID as tie-breaker). A room\u2019s messages live in one partition, already sorted, so the query is one partition read with `LIMIT 50`. Fetching by user is a different partition key, so it needs a second table keyed by `user_id, sent_at DESC`, written in the same request. In Cassandra you denormalise per query rather than joining.',
    },
    steps: [
      {
        title: 'Partition key routes, clustering key sorts',
        short: 'Keys',
        body: 'A wide-column table is declared with a **partition key** and optional **clustering keys**: `PRIMARY KEY ((room_id), sent_at)`. A hash of the partition key maps to a token range that one node owns, so the cluster knows where a room lives without asking anyone. Inside the partition, rows are stored sorted by the clustering key, `sent_at` — so `ORDER BY sent_at DESC LIMIT 50` reads the end of one contiguous run. Keep a partition under roughly 100 MB.',
        takeaway: 'The partition key decides where data lives, the clustering key decides the order inside it; together they are the query plan.',
        views: [
          view('ring', 'ring', {
            caption: 'Four nodes on a token ring: hash the partition key, and the node owning that range holds the whole partition',
            nodes: [
              { id: 'N1', sub: 'tokens 0–24k' },
              { id: 'N2', sub: '25k–49k' },
              { id: 'N3', sub: '50k–74k' },
              { id: 'N4', sub: '75k–99k' },
            ],
            active: 'N3',
            copies: ['N4', 'N1'],
            center: { top: 'room_id = 42', main: 'token 61,204', bottom: '→ node N3' },
            note: 'With replication factor 3, N4 and N1 hold copies of every partition N3 owns.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'partition key', value: 'room_id', tone: 'accent' },
              { label: 'clustering key', value: 'sent_at' },
              { label: 'partition guide', value: 'under ~100 MB, ~100k rows' },
              { label: 'routing', value: 'hash → token → node' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Hashing the partition key picks the node; every row of that partition lives there.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'One table per query',
        short: 'By query',
        body: 'Relational design starts with entities and normalises; wide-column design starts with the query. List the queries first: messages by room newest first, messages by user newest first, unread counts by user. Then create one table per query, each with the partition and clustering keys that make it a single-partition read. Data is written to every table that needs it. No joins, no ad-hoc `GROUP BY` over the cluster; 1 new question means 1 new table and a backfill.',
        takeaway: 'Denormalising into one table per query makes reads cheap and predictable, but every new question costs a new table and a migration.',
        views: [
          view('rows', 'decision', {
            caption: 'Start from the query list, then give each query its own table',
            rows: [
              { need: 'Latest 50 messages in a room, newest first', pick: 'PRIMARY KEY ((room_id), sent_at)', why: 'one partition, already sorted; LIMIT reads 50 rows', tone: 'accent' },
              { need: 'A user\u2019s latest messages', pick: 'a second table by user_id', why: 'written in the same request; queries never join', tone: 'good' },
              { need: 'Messages containing a word', pick: 'search index or another store', why: 'a scan would hit every node; not a partition read', tone: 'bad' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'tables', value: '1 per query' },
              { label: 'joins', value: 'none', tone: 'accent' },
              { label: 'new question', value: 'new table + backfill', tone: 'warn' },
              { label: 'write', value: 'to every table that needs it' },
            ],
          }),
        ],
      },
      {
        title: 'Writes append, never seek',
        short: 'Write path',
        body: 'A write goes to an append-only commit log for durability and to an in-memory **memtable**; it is acknowledged once both succeed. When the memtable fills, it is flushed as an immutable **SSTable** on disk, sorted by key. No page is read or modified in place, so write cost is sequential I/O plus replication. That is why wide-column stores absorb write bursts: 10,000 writes per second per node is ordinary, and throughput grows with nodes.',
        takeaway: 'Append-only writes avoid read-modify-write, making ingestion cheap and predictable; the cost moves to reads and background compaction.',
        views: [
          view('lsm', 'lsmtree', {
            caption: 'A Cassandra-style write path: log and memtable in RAM, then a sequential flush to immutable sorted runs',
            mem: { keys: ['r42', 'r07', 'r99'], note: 'RAM · sorted by key', state: 'active' },
            flush: { label: 'flush when full (sequential)', active: true },
            levels: [
              { name: 'L0', note: 'fresh flushes, overlap ok', runs: [{ range: 'r07…r42', state: 'active', note: 'newest run' }, { range: 'r42…r99', state: 'idle', note: 'earlier flush' }] },
              { name: 'L1', note: 'compacted runs', runs: [{ range: 'tok 0–2k', state: 'idle', note: 'merged' }] },
            ],
            compaction: { after: 0, label: 'background compaction: L0 runs → one sorted L1 run' },
            note: 'No page is read or rewritten on the write path: every disk write is a sequential append.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'write', value: 'commit log + memtable' },
              { label: 'disk flush', value: 'sequential, sorted', tone: 'good' },
              { label: 'in-place updates', value: 'none' },
              { label: 'ack', value: 'after log + memtable' },
            ],
          }),
        ],
      },
      {
        title: 'A delete writes a tombstone',
        short: 'Tombstones',
        body: 'Because SSTables are immutable, a delete cannot erase a value; it writes a **tombstone**, a timestamped marker that hides older values. A read merges the memtable and every SSTable that might hold the key; newest timestamp wins, and a winning tombstone means “not found”. Tombstones are dropped only after a grace period longer than any replica could be out of sync — 10 days by default. So delete-heavy tables read slower, and a short grace period can resurrect rows.',
        takeaway: 'Tombstones make deletes append-only and cheap to write, at the cost of lingering disk space and extra work on every read until compaction clears them.',
        views: [
          view('table', 'table', {
            caption: 'Three writes to one key: the newest timestamp wins, and a winning tombstone hides older values',
            columns: [{ name: 'key' }, { name: 'what is stored' }, { name: 'timestamp' }, { name: 'outcome' }],
            rows: [
              ['room42 | 09:15', 'message text', 't = 100', 'older write'],
              ['room42 | 09:15', 'tombstone', 't = 112', 'hides t = 100'],
              ['room42 | 09:15', 'tombstone', 't = 140', 'dropped after grace period'],
            ],
            rowStates: ['dim', 'bad', 'idle'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'grace period', value: '10 days default', tone: 'warn' },
              { label: 'read merges', value: 'memtable + SSTables' },
              { label: 'winner', value: 'newest timestamp' },
              { label: 'delete-heavy tables', value: 'slower reads' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'A delete writes a marker; the old value lingers until compaction clears it.', tone: 'warn' }],
          }),
        ],
      },
      {
        title: 'Consistency is a dial, not a promise',
        short: 'Tunable consistency',
        body: 'Each partition is replicated: a replication factor of 3 is typical. Every read or write names how many replicas must answer: `ONE` (1), `QUORUM` (2 of 3), `ALL` (3). With `QUORUM` reads and writes, 2 + 2 > 3, so the sets overlap and a read sees the latest write. Pick `ONE` for a feed where stale by a second is fine; `QUORUM` for a balance; `ALL` rarely, since one down node fails the request. Latency and availability trade per call.',
        takeaway: 'Consistency in a wide-column store is chosen per operation: weaker quorums are faster and more available, stronger ones are slower and fail more when nodes drop.',
        views: [
          view('ring', 'ring', {
            caption: 'Replication factor 3: the primary N3 and two copies. A QUORUM write waits for 2 acknowledgements',
            nodes: [
              { id: 'N1', sub: 'tokens 0–24k' },
              { id: 'N2', sub: '25k–49k' },
              { id: 'N3', sub: '50k–74k' },
              { id: 'N4', sub: '75k–99k' },
            ],
            active: 'N3',
            copies: ['N4', 'N1'],
            center: { top: 'write CL = QUORUM', main: '2 of 3 acks', bottom: 'overlap 2+2>3' },
            note: 'QUORUM read (2) + QUORUM write (2) > replication factor (3), so the two sets always overlap.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'replication factor', value: '3' },
              { label: 'ONE', value: '1 replica acks', tone: 'good' },
              { label: 'QUORUM', value: '2 of 3 acks', tone: 'accent' },
              { label: 'ALL', value: '3 of 3 acks', tone: 'warn' },
              { label: 'overlap', value: '2 + 2 > 3' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Per query: ONE is fastest, QUORUM reads your writes, ALL fails if a node is down.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'When it wins, when it loses',
        short: 'Fit',
        body: 'Wide-column stores win on write-heavy, always-on workloads at large scale: message and activity stores, sensor and click streams, session state across regions — predictable single-partition reads often under 10 ms, no single primary to fail, writes spread across the ring. They lose when you need multi-row transactions, joins, ad-hoc aggregation, or strong consistency without thinking: every question needs a table designed in advance, and a query you did not model becomes a scan across nodes.',
        takeaway: 'Choose wide-column for known queries at write-heavy scale; choose relational when the questions are open-ended and consistency must be enforced in one place.',
        views: [
          view('rows', 'decision', {
            caption: 'Wide-column versus relational, by what actually hurts',
            rows: [
              { need: 'Write-heavy feed or event store, always on', pick: 'wide-column store', why: 'append-only writes; partitions spread across nodes', tone: 'accent' },
              { need: 'Known queries at huge scale with a tight latency budget', pick: 'wide-column store', why: 'one partition read per query, no joins to plan', tone: 'accent' },
              { need: 'Ad-hoc questions you did not model up front', pick: 'relational or warehouse', why: 'no table was designed for it; scans hit every node', tone: 'good' },
              { need: 'Multi-row transactions and foreign-key rules', pick: 'relational store', why: 'ACID across rows and constraints are native there', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'wins', value: 'write-heavy · always on · known queries', tone: 'good' },
              { label: 'loses', value: 'joins · ad-hoc reports · unplanned', tone: 'bad' },
              { label: 'cost', value: 'one table per query' },
            ],
          }),
        ],
      },
    ],
  },

  // 12. lsm-vs-btree
  {
    id: 'lsm-vs-btree',
    module: 'beyond',
    title: 'LSM Trees vs B-Trees',
    subtitle: 'Two ways to keep a sorted map on disk: update pages in place, or append and merge later. Read cost versus write cost.',
    minutes: 7,
    level: 'Working knowledge',
    diagramLabel: 'A B-tree page updated in place versus an LSM memtable flushing to sorted runs',
    engineNotes: [
      { engine: 'RocksDB / LevelDB', note: 'Embedded LSM libraries; RocksDB adds column families, pluggable compaction and bloom filters. It sits under MyRocks and many stream processors.' },
      { engine: 'Apache Cassandra / ScyllaDB', note: 'LSM on disk: memtables flush to SSTables and compaction merges them in the background.' },
      { engine: 'HBase', note: 'MemStore flushes to HFiles on HDFS; bloom filters and a block cache shorten the read path.' },
      { engine: 'PostgreSQL / InnoDB / SQLite', note: 'B-tree engines: pages are updated in place, with a write-ahead log so a crash can be replayed.' },
    ],
    learn: [
      'How B-tree writes update pages in place',
      'How LSM trees turn writes into sequential appends',
      'The read, write and space amplification trade-off between them',
    ],
    takeaways: [
      'B-trees update pages in place: one lookup per read, but writes cost random page updates and splits.',
      'LSM trees buffer writes in memory and flush sorted immutable runs: sequential writes, but reads may check several runs.',
      'The dial is amplification: compaction trades write and space amplification for fewer, larger runs and cheaper reads.',
    ],
    quiz: {
      q: 'An ingest pipeline writes 200,000 small events per second and reads only for a nightly export plus occasional point lookups by ID. Would an LSM engine or a B-tree engine fit better, and what read cost are you accepting?',
      a: 'LSM fits the ingest. Writes land in a memtable and flush as sorted runs sequentially, so 200,000 writes per second do not become 200,000 random page updates. The price is read amplification: a point lookup checks the memtable, then the newest level, then older levels, with bloom filters skipping runs that cannot hold the key. The nightly export reads the runs in order, which is what they were built for.',
    },
    steps: [
      {
        title: 'B-trees update pages in place',
        short: 'B-tree write',
        body: 'A B-tree engine keeps one sorted tree of fixed-size pages, each holding hundreds of keys — about 500 in an 8 KB page with 16-byte entries. To insert or update a key, it walks from the root to the leaf, changes that leaf page, and writes it back, logging the change first for crash recovery. One lookup is one descent. Writes are random page writes, and a full page splits into two, rewriting more than one page. Write-heavy workloads feel it.',
        takeaway: 'B-trees make reads predictable — one page per level — and pay for it on writes with random page updates and splits.',
        views: [
          view('tree', 'btree', {
            caption: 'B-tree write: one descent to the leaf [40, 50, 60], which is then modified and written back in place',
            tree: T_10_60.tree,
            order: 3,
            ghost: true,
            visited: T_10_60.bt.search(60).path,
            marks: [{ node: T_10_60.bt.search(60).node, key: 60, tone: 'warn' }],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'read', value: '1 descent · 3–4 pages', tone: 'good' },
              { label: 'write', value: '1 leaf page, in place', tone: 'warn' },
              { label: 'first', value: 'write-ahead log entry' },
              { label: 'when full', value: 'split the page' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'One descent to the leaf, then that page is rewritten in place.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'LSM buffers writes in memory',
        short: 'Write path',
        body: 'An LSM tree refuses to touch disk pages on write. The write goes to an append-only log for durability and to a sorted in-memory table, the **memtable**. When the memtable fills — typically 64 MB or so — it is written to disk in one sequential pass as an immutable sorted run, an **SSTable**, and a fresh memtable starts. No read, no seek, no page rewrite: a write costs one log append plus memory. That is how LSM engines absorb write bursts.',
        takeaway: 'Buffering writes and flushing sorted runs turns random writes into sequential ones, which is the whole reason LSM engines exist.',
        views: [
          view('lsm', 'lsmtree', {
            caption: 'LSM write: append to the log, insert into the sorted memtable, flush it in one sequential pass when full',
            mem: { keys: ['e', 'h', 'm', 'p', 't', 'x'], note: 'RAM · sorted by key', state: 'active' },
            flush: { label: 'flush: one sequential pass', active: true },
            levels: [
              { name: 'L0', note: 'fresh flushes', runs: [{ range: 'a–f', state: 'idle', note: 'run 1' }, { range: 'g–m', state: 'active', note: 'being written' }] },
              { name: 'L1', note: 'compacted runs', runs: [{ range: 'a–z', state: 'idle', note: 'one big run' }] },
            ],
            note: 'A write touches memory and one append-only log; the sorted run on disk is written once, later.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'write', value: 'log append + memory', tone: 'good' },
              { label: 'flush', value: 'sequential, sorted' },
              { label: 'in-place page update', value: 'never', tone: 'accent' },
              { label: 'memtable', value: 'e.g. 64 MB' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Writes never wait for a page read: the memtable absorbs them and flushes later.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Reads check the newest data first',
        short: 'Read path',
        body: 'A read looks in the memtable first, then the newest on-disk run, then older runs — newest timestamp wins. With many runs that is several probes per read: **read amplification**. A **bloom filter** per run answers “definitely not in this run” in one tiny hash probe, typically with about a 1% false-positive rate, so almost every run is skipped. Background compaction keeps the number of runs small. A typical point read touches the memtable, 2 bloom filters, and 1 disk run.',
        takeaway: 'LSM reads pay an amplification tax for the cheap writes; bloom filters and compaction are what keep that tax from growing with every flush.',
        views: [
          view('lsm', 'lsmtree', {
            caption: 'A point read for key h: memtable first, then L0 runs newest first (bloom filters skip most), then an older run',
            mem: { keys: ['e', 'h', 'm'], note: 'check 1 · in RAM', state: 'active' },
            flush: { label: 'not in RAM → check L0', active: false },
            levels: [
              { name: 'L0', note: 'newest disk runs first', runs: [{ range: 'a–f', state: 'dim', note: 'bloom: skip' }, { range: 'g–m', state: 'active', note: 'bloom: maybe' }], flow: 'bloom filters skip most runs' },
              { name: 'L1', note: 'older, larger runs', runs: [{ range: 'a–z', state: 'active', note: 'read → found h' }] },
            ],
            note: 'Key h is found in an L1 run. A newer value for h in L0 would have won; that is why the newest run is checked first.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'read order', value: 'memtable → L0 → L1 → L2' },
              { label: 'bloom filter', value: '“definitely not here”', tone: 'good' },
              { label: 'false positives', value: '≈ 1% typical' },
              { label: 'read amp', value: 'runs probed per read', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Newest version wins; bloom filters keep most runs from ever being touched.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Compaction is the dial',
        short: 'Compaction',
        body: 'Compaction reads several sorted runs and writes them back as one, dropping overwritten values and tombstones. It runs in the background and keeps reads fast, but rewriting data costs disk bandwidth. 3 amplifications pull against each other: **write** (bytes written per logical write, including compaction), **read** (runs consulted per lookup) and **space** (bytes on disk versus live data). Leveled compaction keeps space and read amplification low at a higher write cost; size-tiered writes less but leaves more runs.',
        takeaway: 'Compaction is a tuning dial between write, read and space amplification — no setting minimises all three at once.',
        views: [
          view('lsm', 'lsmtree', {
            caption: 'Compaction in the background: several overlapping L0 runs are merged into one sorted L1 run',
            mem: { keys: ['k'], note: 'keeps filling', state: 'dim' },
            levels: [
              { name: 'L0', note: 'small overlapping runs', runs: [{ range: 'a–f', state: 'merge', note: 'merge' }, { range: 'c–m', state: 'merge', note: 'merge' }, { range: 'g–z', state: 'merge', note: 'merge' }] },
              { name: 'L1', note: 'one sorted compacted run', runs: [{ range: 'a–z', state: 'active', note: 'fresh 4 MB run' }] },
            ],
            compaction: { after: 0, label: 'compaction: read L0 + L1, drop old versions, write 1 run' },
            note: 'Compaction is background maintenance: it costs disk bandwidth, and it is what keeps reads cheap.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'write amp', value: 'bytes written ÷ bytes in · ≈ 10–30×', tone: 'warn' },
              { label: 'read amp', value: 'runs probed per read' },
              { label: 'space amp', value: 'on-disk bytes ÷ live bytes' },
              { label: 'the dial', value: 'write ↔ read ↔ space', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'No setting minimises all three amplifications; the compaction policy is the dial.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Who uses which family?',
        short: 'Families',
        body: 'Most transactional engines are B-tree: PostgreSQL, MySQL\u2019s InnoDB, SQL Server, SQLite, and MongoDB\u2019s WiredTiger by default. LSM engines appear where write volume or data size dominates: Cassandra, ScyllaDB, HBase, RocksDB and its relatives — and RocksDB sits under many systems as an embedded layer, including MyRocks in MySQL 8.0+. The boundary is not a war: some databases let you choose the storage engine, and MyRocks exists to offer an LSM option inside MySQL.',
        takeaway: 'The engine family follows the workload: in-place pages for balanced OLTP, LSM runs for write-heavy ingest and very large data.',
        views: [
          view('table', 'table', {
            caption: 'Common engines, by storage-engine family',
            columns: [{ name: 'engine' }, { name: 'family', tone: 'accent' }, { name: 'note' }],
            rows: [
              ['PostgreSQL', 'B-tree', 'heap tables, page updates, WAL'],
              ['MySQL · InnoDB', 'B-tree', 'clustered primary key'],
              ['SQLite', 'B-tree', 'one file, page cache'],
              ['MongoDB · WiredTiger', 'B-tree', 'default storage engine'],
              ['Cassandra / ScyllaDB', 'LSM', 'memtable → SSTables → compaction'],
              ['RocksDB / LevelDB', 'LSM', 'embedded library, used inside other stores'],
            ],
            rowStates: ['idle', 'idle', 'idle', 'idle', 'active', 'active'],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'MongoDB defaults to WiredTiger (B-tree); MyRocks swaps InnoDB for an LSM.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Pick by the amplifications',
        short: 'Pick one',
        body: 'If writes are mostly small random updates and reads are point lookups, B-trees give predictable one-descent reads and steady write cost. If writes are a firehose of appends, or the data outgrows one machine, LSM\u2019s sequential writes and compacted runs fit better — accepting read amplification, compaction bandwidth and space overhead. Many real systems use both: an LSM store for ingest, a B-tree store for serving. Measure the 3 amplifications on your own workload instead of choosing by slogan.',
        takeaway: 'Write-heavy ingest leans LSM, point-read OLTP leans B-tree; the honest answer is to measure write, read and space amplification on your own traffic.',
        views: [
          view('rows', 'decision', {
            caption: 'Choosing between the two families by workload shape',
            rows: [
              { need: 'Random small updates and point reads at a steady rate', pick: 'B-tree engine', why: 'one descent per lookup; writes are local page updates', tone: 'good' },
              { need: 'A firehose of appends, 100k+ writes per second', pick: 'LSM engine', why: 'sequential flushes; no read-modify-write on pages', tone: 'accent' },
              { need: 'Range scans over recent data, tuned', pick: 'either family', why: 'B-tree: clustered leaves; LSM: newest runs read in order', tone: 'warn' },
              { need: 'Tight read tail latency with little tuning time', pick: 'B-tree engine', why: 'fewer places a key can hide than in many uncompacted runs', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'write-heavy ingest', value: 'LSM', tone: 'accent' },
              { label: 'point-read OLTP', value: 'B-tree', tone: 'good' },
              { label: 'measure', value: 'write ÷ read ÷ space amp' },
              { label: 'mixed systems', value: 'both, for different jobs' },
            ],
          }),
        ],
      },
    ],
  },

  // 13. columnar-vs-row
  {
    id: 'columnar-vs-row',
    module: 'beyond',
    title: 'Columnar vs Row Storage',
    subtitle: 'Same rows, different layout. Row stores are built for one row at a time; columnar stores for scanning a few columns across millions.',
    minutes: 7,
    level: 'Working knowledge',
    diagramLabel: 'Row-packed records versus column-packed strips, with one column scan highlighted',
    engineNotes: [
      { engine: 'Apache Parquet / ORC', note: 'Columnar file formats with row groups, dictionary and run-length encoding, and min/max statistics per block; the default on Spark, Hive and many lakehouses.' },
      { engine: 'ClickHouse / DuckDB', note: 'Columnar, vectorised execution engines. DuckDB runs in-process (embedded); ClickHouse runs as a server for real-time analytics.' },
      { engine: 'Redshift, BigQuery, Snowflake', note: 'Columnar warehouses with storage and compute separated; you load data in, queries scan the columns they need.' },
      { engine: 'PostgreSQL / InnoDB / SQLite', note: 'Row-oriented OLTP engines. PostgreSQL can add columnar access methods (extensions), but rows remain the default layout.' },
    ],
    learn: [
      'Why row layout suits point reads and updates',
      'Why column layout suits wide analytical scans',
      'How compression and vectorised execution follow from column layout',
    ],
    takeaways: [
      'Row stores keep a row\u2019s fields on one page: one read returns the whole row, which is what OLTP asks for.',
      'Columnar stores pack each column separately: scanning 3 of 40 columns touches roughly a twelfth of the data.',
      'Compression compresses similar values, and similar values sit together in a column — then scans run in vectorised batches.',
    ],
    quiz: {
      q: 'A 40-column events table has 500 million rows. A dashboard runs `SELECT city, count(*), avg(ms) FROM events WHERE day = $1 GROUP BY city` every minute; the app also does `SELECT * FROM events WHERE id = $1`. Which layout suits each query, and why?',
      a: 'The dashboard reads 3 of 40 columns across one day\u2019s rows. Columnar layout reads roughly 3/40 of the bytes, values in each column compress well, and the scan runs in vectorised batches — far cheaper. The point lookup needs one whole row: a row store reads one page and returns every field, while a column store assembles the row from 40 separate places. That is why systems often keep a row store for the app and a columnar store for analytics.',
    },
    steps: [
      {
        title: 'Row stores keep a row together',
        short: 'Row layout',
        body: 'A row-oriented engine stores a row\u2019s fields next to each other: one page holds whole tuples — `(id, name, city, status, total, …)`, roughly 80 at a time. Reading one row by key touches one page and returns every field; updating one row rewrites one page. That is what transactional work needs: fetch a record, change it, write it back. PostgreSQL, InnoDB, SQL Server and SQLite all work this way. Scanning many rows for 2 of 5 columns still reads all 5.',
        takeaway: 'Row layout is row-first by design: great for whole-row reads and updates, wasteful when a query wants only a few columns of millions of rows.',
        views: [
          view('layout', 'columnstore', {
            caption: '4 rows × 5 columns, laid out twice; the query reads only city and total',
            columns: [
              { name: 'id', values: [101, 102, 103, 104] },
              { name: 'name', values: ['Ada', 'Linus', 'Grace', 'Alan'] },
              { name: 'city', values: ['Lagos', 'Oslo', 'Lima', 'Lyon'] },
              { name: 'status', values: ['paid', 'paid', 'paid', 'open'] },
              { name: 'total', values: [42.5, 18, 99.9, 7.25] },
            ],
            highlight: ['city', 'total'],
            rowNote: 'Row store: every row brings all 5 columns, even the unused ones',
            colNote: 'Column store: 2 of 5 columns read — 40% of bytes here; 3 of 40 would be 7.5%',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'row read', value: '1 page, whole row', tone: 'good' },
              { label: 'update 1 row', value: '1 page rewrite', tone: 'good' },
              { label: 'scan 2 of 5 cols', value: '40% of the bytes' },
              { label: 'typical engines', value: 'PostgreSQL, InnoDB, SQLite' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Row layout keeps a tuple together, which is what point reads and row updates need.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Columnar stores pack each column',
        short: 'Column layout',
        body: 'A columnar store writes every value of a column together: all the `city` values in one long run, all the `total` values in another. A scan of `city` and `total` therefore reads 2 of 5 columns\u2019 bytes instead of all 5 — and on a 40-column table, 3 columns would be about 7.5% of the bytes. Bytes read are a scan\u2019s cost, so wide tables with many unused columns are where columnar layout wins biggest.',
        takeaway: 'Column layout turns a wide-table scan into a read of only the columns used, which is why analytics stores can scan billions of rows.',
        views: [
          view('layout', 'columnstore', {
            caption: 'A scan for city and total over a wide table: only the columnar layout can skip columns',
            columns: [
              { name: 'id', values: [101, 102, 103, 104] },
              { name: 'name', values: ['Ada', 'Linus', 'Grace', 'Alan'] },
              { name: 'city', values: ['Lagos', 'Oslo', 'Lima', 'Lyon'] },
              { name: 'status', values: ['paid', 'paid', 'paid', 'open'] },
              { name: 'total', values: [42.5, 18, 99.9, 7.25] },
            ],
            highlight: ['city', 'total'],
            rowNote: 'Row store: a scan of city and total reads all 5 columns — status included',
            colNote: 'Column store: only city and total are read; the other 3 columns are never touched',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'query reads', value: 'city, total' },
              { label: 'row store reads', value: '5 of 5 columns', tone: 'bad' },
              { label: 'column store reads', value: '2 of 5 columns', tone: 'good' },
              { label: 'at 40 columns', value: '3 of 40 = 7.5% of bytes', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Skipping columns is the main event: bytes not read are bytes not paid for.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Similar values compress well',
        short: 'Compression',
        body: 'Columns are repetitive in a way rows are not. Sorted IDs differ by 1, so **delta encoding** stores tiny increments; a `city` column repeats the same 200 strings, so a **dictionary** stores each once and swaps values for small codes; runs of equal values in `status` collapse with **run-length encoding**. Columnar stores also keep block summaries — min and max per few thousand rows — and skip blocks that cannot match a filter. Together these often cut bytes by 5–10× or more.',
        takeaway: 'Column layout makes compression practical — values of one type sit side by side — and every compressed block skipped is I/O not paid for.',
        views: [
          view('layout', 'columnstore', {
            caption: 'Same 4 rows: values of one type sit side by side, which is what each encoding exploits',
            columns: [
              { name: 'id', values: [101, 102, 103, 104] },
              { name: 'name', values: ['Ada', 'Linus', 'Grace', 'Alan'] },
              { name: 'city', values: ['Lagos', 'Oslo', 'Lima', 'Lyon'] },
              { name: 'status', values: ['paid', 'paid', 'paid', 'open'] },
              { name: 'total', values: [42.5, 18, 99.9, 7.25] },
            ],
            highlight: ['status', 'city'],
            rowNote: 'Row store: ids, names, cities, flags and totals interleaved, so patterns are hard to see',
            colNote: 'Column store: delta for id, dictionary for city, run-length for status, min/max per block',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'delta encoding', value: '101, 102, 103 → +1 each', tone: 'good' },
              { label: 'dictionary', value: '200 cities → small codes', tone: 'good' },
              { label: 'run-length', value: 'paid × 50,000 → 1 run', tone: 'good' },
              { label: 'compression', value: 'often 5–10× fewer bytes' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Compression follows layout: similar values sit together only inside a column.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Vectorised execution follows layout',
        short: 'Vectorised',
        body: 'Once data arrives as a column, the CPU can process it as a batch. Instead of evaluating `price > 100` one row at a time, a columnar engine runs the comparison over 1,000–4,000 values in a tight loop that uses SIMD instructions and returns a bitmask. Aggregations like `sum` and `count` are loops over that mask. Fewer instructions per value, better cache behaviour, and a column block that fits in L1: vectorised execution is several times faster per row.',
        takeaway: 'Column layout enables vectorised, cache-friendly loops over thousands of values, multiplying the gain that started with reading fewer bytes.',
        views: [
          view('batch', 'array', {
            caption: 'One batch of prices with the filter price > 100: compare every lane, keep a bitmask of matches',
            cells: [
              { v: '89', state: 'dim' },
              { v: '124', state: 'good' },
              { v: '140', state: 'good' },
              { v: '52', state: 'dim' },
              { v: '310', state: 'good' },
              { v: '99', state: 'dim' },
              { v: '205', state: 'good' },
              { v: '178', state: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'batch', value: '1,000–4,000 column values' },
              { label: 'filter', value: 'SIMD compare → bitmask', tone: 'accent' },
              { label: 'aggregate', value: 'sum / count over the mask' },
              { label: 'cache', value: 'a column block fits in L1', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Vectorised means the loop runs once per batch of values, not once per row.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Where it breaks: one row, one update',
        short: 'Not OLTP',
        body: 'Columnar layout is wrong for transactional work. To fetch one row you must assemble its fields from 40 different places; to update one row you rewrite parts of many column blocks. Point lookups, single-row updates, unique constraints and short transactions are row-store jobs. Columnar stores are built for scans, filters and aggregations over many rows, usually loaded in batches, often immutable once written. Running single-row OLTP on a column store is a layout mismatch, not a tuning problem.',
        takeaway: 'Columnar layout is a bet on batch reads: point lookups, row updates and unique checks are exactly the operations it handles worst.',
        views: [
          view('rows', 'decision', {
            caption: 'Match the operation to the layout',
            rows: [
              { need: 'Point read: one row by key', pick: 'row store', why: 'one page already holds the whole row', tone: 'good' },
              { need: 'Single-row update or insert', pick: 'row store', why: 'rewrites one page; constraints checked in place', tone: 'good' },
              { need: 'Scan 3 of 40 columns over 100M+ rows', pick: 'columnar store', why: 'reads ~7.5% of the bytes, compresses, vectorises', tone: 'accent' },
              { need: 'GROUP BY with filters over raw events', pick: 'columnar store', why: 'mask filters and aggregates in batches', tone: 'accent' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'OLTP', value: 'row store', tone: 'good' },
              { label: 'OLAP', value: 'columnar store', tone: 'accent' },
              { label: 'column store point read', value: 'assemble from 40 places' },
              { label: 'rule', value: 'no OLTP on a columnar store' },
            ],
          }),
        ],
      },
      {
        title: 'Who uses which, and the practical rule',
        short: 'In practice',
        body: 'Columnar formats and engines: Parquet and ORC files, ClickHouse, DuckDB, Amazon Redshift, BigQuery, Snowflake and most analytical warehouses. Row stores: PostgreSQL, MySQL/InnoDB, SQL Server, SQLite, MongoDB\u2019s WiredTiger — and almost every application primary. The practical rule: run the product on a row store, put analytics on a columnar store or a columnar replica, and keep 0 dashboard scans on the OLTP primary. PostgreSQL can add columnar access methods, but a separate analytical store is the usual shape.',
        takeaway: 'OLTP row store for the product, columnar store for analytics — copying data into the right layout is cheaper than asking one engine to be both.',
        views: [
          view('table', 'table', {
            caption: 'Where each layout shows up',
            columns: [{ name: 'engine or format' }, { name: 'layout', tone: 'accent' }, { name: 'typical job' }],
            rows: [
              ['Parquet / ORC files', 'columnar', 'lakehouse and Spark tables'],
              ['ClickHouse / DuckDB', 'columnar', 'real-time and in-process analytics'],
              ['Redshift / BigQuery / Snowflake', 'columnar', 'warehouse'],
              ['PostgreSQL / InnoDB / SQLite', 'row', 'OLTP primary'],
            ],
            rowStates: ['active', 'active', 'active', 'idle'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'rule', value: 'OLTP on row, analytics on columnar', tone: 'accent' },
              { label: 'copy', value: 'batch or streaming (CDC)' },
              { label: 'PostgreSQL', value: 'columnar access methods exist' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The usual shape: row store for the product, columnar store fed by CDC or batches.', tone: 'info' }],
          }),
        ],
      },
    ],
  },

  // 14. cache-engines
  {
    id: 'cache-engines',
    module: 'beyond',
    title: 'Inside a Cache Engine',
    subtitle: 'A cache engine is a hash table in RAM with sharp edges: TTLs, eviction, and the line between a cache and a record.',
    minutes: 6,
    level: 'Working knowledge',
    diagramLabel: 'A key-value cache: hashed slots, TTLs, eviction and the cache-aside round trip',
    engineNotes: [
      { engine: 'Redis', note: 'In-memory data structures (strings, hashes, lists, sets, sorted sets, streams); optional RDB snapshots and an AOF log; TTL per key; replication and Cluster sharding.' },
      { engine: 'Valkey', note: 'Open-source BSD fork of Redis 7.2 with the same data model, protocol and commands; a drop-in in most deployments.' },
      { engine: 'Memcached', note: 'Multi-threaded key → blob cache with LRU eviction; no persistence, no replication, no data structures.' },
      { engine: 'Amazon ElastiCache / MemoryDB', note: 'Managed Redis, Valkey or Memcached; MemoryDB adds a durable, multi-AZ transactional variant for the “store” use case.' },
    ],
    learn: [
      'Why an in-memory hash table is the whole trick',
      'How TTLs and eviction policies differ',
      'The failure modes: stampedes, stale reads, hot keys, data loss',
    ],
    takeaways: [
      'An in-memory hash table gives O(1) lookups with no disk on the hot path; that is the product.',
      'TTLs, eviction policies and optional persistence decide what survives — none of them makes a cache a system of record.',
      'Caches fail in patterns: stampedes, stale reads, hot keys, loss on restart. Design the fallback, not just the hit rate.',
    ],
    quiz: {
      q: 'A product page stores its rendered HTML in Redis with a 10-minute TTL. Traffic is 20,000 requests per second and the cache hit rate is 99.5%. When a popular product\u2019s entry expires, what can happen and how do you prevent it?',
      a: 'About 100 requests per second miss anyway, but when one hot key expires, thousands of requests can miss in the same instant and all hit the database — a cache stampede. Fixes: take a short lock or single-flight recompute so one request rebuilds the entry while the rest wait or serve slightly stale content; refresh hot entries in the background before the TTL ends; add jitter to TTLs so keys do not expire together. The steady 0.5% miss rate is fine; the synchronized spike is the danger.',
    },
    steps: [
      {
        title: 'A hash table in RAM is the trick',
        short: 'In-memory map',
        body: 'A cache engine keeps a hash table in memory. A `GET` hashes the key, indexes a bucket, and returns the value; a `SET` writes it. Both take roughly constant time and never touch disk, so one node often serves tens of thousands to 100,000 operations per second with sub-millisecond latency. Values are blobs or simple structures — strings, lists, hashes, sets, sorted sets. That is the whole trick: the hot path is memory, not storage.',
        takeaway: 'Caches win by removing disk from the hot path; the price is that memory is small, expensive, and gone on restart.',
        views: [
          view('slots', 'kv', {
            caption: 'A key-value cache is a hash table in RAM: GET hashes the key to a slot and returns the value',
            op: { verb: 'GET', key: 'session:9f2a', route: 'hash → slot 3', result: 'value: user 42' },
            slots: [
              { k: 'rate:api:17', v: '413', ttl: '48s left' },
              { k: 'board:daily', v: 'zset · 9,812', ttl: 'TTL 6h' },
              { k: 'product:817', v: 'json · 2.1 KB', ttl: 'TTL 40s' },
              { k: 'session:9f2a', v: 'user 42', ttl: 'TTL 12m', state: 'active' },
              { k: 'lock:order:5521', v: 'worker-2', ttl: 'TTL 8s' },
              { k: 'cart:31f8', v: '3 items', ttl: 'TTL 20m' },
              null,
              null,
            ],
            note: 'A GET is one hash lookup: no query planner, no disk seek, no transaction log on the hot path.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'get / set', value: 'O(1) expected' },
              { label: 'latency', value: 'sub-millisecond', tone: 'good' },
              { label: 'per node', value: '~50k–100k ops/s' },
              { label: 'hot path', value: 'RAM only', tone: 'accent' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'The whole product is simplicity: hash a key, find a slot, return a value.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'TTLs decide how fresh data is',
        short: 'TTLs',
        body: 'Every cached value should have a reason to stop being cached. A **TTL** (time to live) does that: the entry is valid for 60 seconds or 10 minutes and is then treated as missing. TTLs bound staleness — a 60-second TTL means the page can be up to 60 seconds behind the database. Add a little random jitter to TTLs; otherwise entries created together expire together and the database gets periodic spikes of misses.',
        takeaway: 'A TTL turns freshness into a number you choose: shorter means staler data is less likely, but more misses reach the database.',
        views: [
          view('slots', 'kv', {
            caption: 'Every entry carries its own expiry; once the TTL runs out the key behaves as missing',
            slots: [
              { k: 'page:home', v: 'html · 18 KB', ttl: 'TTL 25s left' },
              { k: 'product:817', v: 'json · 2.1 KB', ttl: 'TTL 40s left', state: 'active' },
              { k: 'product:402', v: 'json · 1.7 KB', ttl: 'expires in 3s', state: 'warn' },
              { k: 'product:911', v: 'json · 2.4 KB', ttl: 'TTL 51s left' },
              { k: 'session:31f8', v: 'user 77', ttl: 'TTL 22m left' },
              null,
              null,
              null,
            ],
            note: 'TTLs bound staleness. Add jitter so keys created together do not all expire in the same second.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'TTL', value: 'staleness bound', tone: 'accent' },
              { label: 'expired key', value: 'treated as a miss' },
              { label: 'jitter', value: 'avoids expiry waves' },
              { label: 'example', value: '60s TTL → 60s stale at most' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'A TTL turns “how stale may this be?” into a number the cache enforces.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Eviction chooses who dies',
        short: 'Eviction',
        body: 'Memory is full; something must go. The eviction policy decides: **LRU** drops the least recently used entry, **LFU** drops the least frequently used, **random** drops anything. You can also evict by TTL, dropping the keys nearest expiry first. Pick per instance or per key class: LRU for sessions, LFU for a catalog where the top 5% of items take most reads. Evicting a hot entry causes misses, so watch evictions alongside the hit rate.',
        takeaway: 'Eviction policy is a guess about what you will need next; choose it per data class and treat eviction bursts as a capacity signal.',
        views: [
          view('slots', 'kv', {
            caption: 'Memory is full: the policy picks a victim before a new key can be stored',
            op: { verb: 'SET', key: 'session:aa10', route: 'needs a free slot', result: 'evict next victim' },
            slots: [
              { k: 'product:817', v: 'json · 2.1 KB', ttl: 'hot · hits 40/s', state: 'active' },
              { k: 'page:about', v: 'html · 6 KB', ttl: 'TTL 9m left' },
              { k: 'session:31f8', v: 'user 77', ttl: 'last read 2h ago', state: 'dim' },
              { k: 'board:daily', v: 'zset · 9,812', ttl: 'TTL 6h' },
              { k: 'cart:9d1c', v: '1 item', ttl: 'last read 3h ago', state: 'dim' },
              { k: 'page:old', v: 'html · 4 KB', ttl: 'next victim', state: 'warn' },
              { k: 'rate:api:17', v: '413', ttl: 'TTL 12s' },
              { k: 'lock:job:88', v: 'worker-1', ttl: 'TTL 4s' },
            ],
            note: 'Eviction picks by policy: LRU (least recently used), LFU (least frequently used), random, or nearest TTL.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'LRU', value: 'least recently used' },
              { label: 'LFU', value: 'least frequently used' },
              { label: 'random', value: 'no bookkeeping' },
              { label: 'volatile-ttl', value: 'nearest expiry first' },
              { label: 'cost', value: 'an evicted key misses next time', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Choose the policy per data class; watch evictions alongside the hit rate.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Persistence is optional and secondary',
        short: 'Persistence',
        body: 'Caches can persist, but it is a side feature. Redis offers point-in-time snapshots and an append-only log (AOF) with configurable fsync; Memcached has neither. Persistence shortens warm-up after a restart and makes a cache usable for semi-durable state such as sessions. It does not make the cache a system of record: 1 snapshot loses writes since the last save, and fsync on every write costs latency. If losing a key is unacceptable, that key belongs in a durable database.',
        takeaway: 'Persistence on a cache is for warm-up speed and tolerable state — if losing the data is unacceptable, it belongs in a durable store.',
        views: [
          view('table', 'table', {
            caption: 'Persistence options for an in-memory cache and what each survives',
            columns: [{ name: 'option' }, { name: 'what survives a crash' }, { name: 'cost' }, { name: 'verdict' }],
            rows: [
              ['RDB snapshot', 'state at the last snapshot', 'fork + rewrite dataset', 'warm-up only'],
              ['AOF, fsync every second', 'at most ≈ 1 second of writes', 'one fsync per second', 'good middle ground'],
              ['AOF, fsync every write', 'every acknowledged write', 'latency on every write', 'rarely worth it'],
              ['no persistence', 'nothing', 'cold start from the database', 'fine for pure cache'],
            ],
            rowStates: ['idle', 'good', 'idle', 'bad'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'persistence', value: 'optional, secondary' },
              { label: 'replication', value: 'optional too' },
              { label: 'durable source', value: 'the database', tone: 'accent' },
              { label: 'warm-up after restart', value: 'seconds to minutes' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Persistence on a cache speeds warm-up; it does not make the cache the record.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Cache-aside and its three failure modes',
        short: 'Failure modes',
        body: 'The usual pattern is **cache-aside**: read through the cache; on a miss, load from the database and fill it; on write, update the database, then delete. **Stampede**: one hot key expires and 1,000 requests hit the database at once — fix with a lock, single-flight rebuild, or early refresh. **Stale read**: a delete races an in-flight value — short TTLs, delete after commit. **Hot key**: one key sits on one shard — fix with key splitting or a local cache.',
        takeaway: 'The cache-aside pattern is easy; its failure modes all happen at the moment of a miss or an invalidation, exactly when traffic is highest.',
        views: [
          view('slots', 'kv', {
            caption: 'Cache-aside on a miss: load from the database, fill the cache with a TTL, then serve',
            op: { verb: 'MISS', key: 'product:817', route: 'load from database', result: 'SET, TTL 60s + jitter' },
            slots: [
              { k: 'product:817', v: 'loading…', ttl: 'hot key · 900/s', state: 'active' },
              { k: 'product:402', v: 'json · 1.7 KB', ttl: 'TTL 3s left', state: 'warn' },
              { k: 'product:911', v: 'json · 2.4 KB', ttl: 'TTL 51s left' },
              { k: 'page:home', v: 'html · 18 KB', ttl: 'TTL 25s left' },
              null,
              null,
              null,
              null,
            ],
            note: 'The dangerous moments are a miss on a hot key and an invalidation racing an in-flight read.',
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'stampede', value: '1 hot key → many misses', tone: 'bad' },
              { label: 'fix', value: 'lock or single-flight rebuild', tone: 'good' },
              { label: 'stale read', value: 'delete after commit, short TTLs' },
              { label: 'hot key', value: 'one shard takes all traffic', tone: 'warn' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Jitter TTLs, refresh hot keys early, and delete after the commit — not before.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'When a cache engine is the right store',
        short: 'Store duty',
        body: 'Sometimes the in-memory engine is not a cache in front of something else; it is the store. Leaderboards (a sorted set of player scores), rate-limit counters and token buckets, presence and matchmaking state, distributed locks, short-lived session tokens, queues and stream buffers — data that is small, hot, short-lived, and rebuildable. Never make it the only copy of orders, payments or inventory. Ask 1 question: if this key vanishes now, what breaks?',
        takeaway: 'A cache engine is the right system of record only for small, hot, ephemeral state you can afford to lose — everything else is a cache in front of a database.',
        views: [
          view('rows', 'decision', {
            caption: 'Jobs where the in-memory engine is the store — and the line it should not cross',
            rows: [
              { need: 'Leaderboard: top 100 players, live', pick: 'sorted set in cache', why: 'O(log n) score updates and instant range reads', tone: 'accent' },
              { need: 'Rate limit: 100 requests per minute per key', pick: 'atomic counter + TTL', why: 'one round trip; the key expires on its own', tone: 'accent' },
              { need: 'Who is online right now', pick: 'cache keys with short TTLs', why: 'presence is short-lived and rebuildable', tone: 'accent' },
              { need: 'Orders, payments, inventory', pick: 'durable database', why: 'must survive restarts, audits and joins', tone: 'good' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'right store for', value: 'small · hot · ephemeral', tone: 'good' },
              { label: 'never the only copy of', value: 'orders, payments, stock', tone: 'bad' },
              { label: 'test', value: 'if it vanishes, does anything break?' },
              { label: 'data structures', value: 'strings, hashes, lists, sets, zsets' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'If losing a key breaks something permanently, that key belongs in a durable store.', tone: 'info' }],
          }),
        ],
      },
    ],
  },

  // 15. choosing-a-database
  {
    id: 'choosing-a-database',
    module: 'beyond',
    title: 'Choosing Without the Hype',
    subtitle: 'Default to one relational store. Add another engine only when a measured problem points at it — and count the cost of running it.',
    minutes: 8,
    level: 'Deep dive',
    diagramLabel: 'The honesty ladder: measure, tune, replicate, offload, then add an engine',
    engineNotes: [
      { engine: 'PostgreSQL / MySQL', note: 'The usual default OLTP stores. Try a read replica, better indexes or a managed warehouse before adding a new primary.' },
      { engine: 'ClickHouse / BigQuery', note: 'Columnar analytics that scans columns — offload reporting here when those scans start hurting the primary.' },
      { engine: 'Redis / Valkey', note: 'Sub-millisecond shared state with TTLs — a cache or an ephemeral store, not a ledger.' },
      { engine: 'Cassandra / ScyllaDB', note: 'Write-heavy, always-on, sparse scale — worth a second operational stack only when writes truly outgrow a primary.' },
    ],
    learn: [
      'Why a relational OLTP store is the right default',
      'The signals that justify each kind of second engine',
      'The hidden costs of running more than one database',
    ],
    takeaways: [
      'One relational OLTP store with constraints, joins and transactions covers most products; start there and stay while you can.',
      'Add an engine only for a measured need: columnar for scans, wide-column for write-heavy scale, document for nested reads, cache for ephemeral state.',
      'Every extra engine is a second set of operational costs and a data-sync problem; the ladder is measure, tune, replicate, offload, then add.',
    ],
    quiz: {
      q: 'A startup runs PostgreSQL. The dashboard is slow because it aggregates months of orders on the primary, writes have doubled, and someone proposes moving everything to Cassandra. What would you do first, and in what order?',
      a: 'Do not move the primary: the problem is 1 analytical query load, not the write model. First measure — find the slow statements and their plans. Then offload the dashboard to a read replica or export orders into a columnar store or warehouse; tune indexes and connection pooling on the primary. Only if writes outgrow a single primary and access is known-key at massive scale would a wide-column store repay its second operational stack.',
    },
    steps: [
      {
        title: 'Default to one relational store',
        short: 'The default',
        body: 'The boring answer is right most of the time: one relational database as the product\u2019s primary store. It gives you ACID transactions, foreign keys and unique constraints enforced by the database, joins over normalised data, secondary indexes, and a mature ecosystem of backups, migrations, monitoring and people who know it. PostgreSQL and MySQL are the usual picks; managed services remove most operations. Most products never outgrow 1 primary and a read replica.',
        takeaway: 'A relational primary gives you constraints, joins, transactions and tooling by default; the burden of proof sits with every second engine, not the first.',
        views: [
          view('rows', 'decision', {
            caption: 'What the default relational store already covers',
            rows: [
              { need: 'Default OLTP store for a product', pick: 'PostgreSQL or MySQL', why: 'constraints, joins, transactions, tooling and people', tone: 'accent' },
              { need: 'A few JSON-shaped fields inside the product', pick: 'relational + JSON column', why: 'keeps joins and constraints; index inside the JSON', tone: 'good' },
              { need: 'Full-text search over product text', pick: 'built-in search, or search engine', why: 'built-in search covers small scale; add an engine when it does not', tone: 'warn' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'default', value: 'one relational primary', tone: 'accent' },
              { label: 'why', value: 'constraints, joins, transactions' },
              { label: 'managed options', value: 'RDS, Aurora, Cloud SQL' },
              { label: 'most products', value: 'never outgrow it' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Start here; the burden of proof is on every second engine, not on the first.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Add an engine only for a measured need',
        short: 'Adding one',
        body: 'Each kind of second engine answers a specific measured pain. Heavy analytics scanning millions of rows on the primary: a columnar warehouse or read replica. Write-heavy, always-on, sparse data at huge scale (100k+ writes/s): a wide-column store. Nested, flexible, read-mostly documents: a document store. Sub-millisecond shared ephemeral state: a cache. The pattern is the same every time: name the number that hurts, check the relational engine cannot meet it with indexes, replicas or partitioning, and only then add.',
        takeaway: 'A second engine is justified by a measured limit the relational store cannot meet — not by novelty, résumé or a conference talk.',
        views: [
          view('rows', 'decision', {
            caption: 'The measured need decides which engine — if any',
            rows: [
              { need: 'Analytics scanning months of rows on the primary', pick: 'columnar warehouse or replica', why: 'reads only needed columns; the primary stops sweating', tone: 'accent' },
              { need: '100k+ writes/s, always on, sparse data', pick: 'wide-column store', why: 'partitioned, append-only, no single primary', tone: 'accent' },
              { need: 'Nested, flexible, read-mostly documents', pick: 'document store', why: 'one lookup returns the whole aggregate', tone: 'accent' },
              { need: 'Sub-millisecond shared ephemeral state', pick: 'cache engine', why: 'in-memory hash table with TTLs', tone: 'accent' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'name the number', value: 'scan bytes · writes/s · p99' },
              { label: 'first test', value: 'indexes, replicas, partitioning' },
              { label: 'second engine', value: 'only after that fails' },
              { label: 'evidence', value: 'beats enthusiasm', tone: 'good' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'A second engine is justified by a measured limit, not by novelty.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Consistency is set per operation',
        short: 'Consistency',
        body: 'Consistency in distributed engines is chosen per operation. Cassandra\u2019s quorum dial waits for a majority of replicas (`QUORUM` = 2 of 3) on reads and writes, or `ONE` for speed. MongoDB has read and write concerns (`majority`, `w:1`). A relational primary is strongly consistent; asynchronous replicas allow bounded staleness. CAP is often misquoted as “pick two”: it applies only during a partition, when you choose between refusing requests and serving stale data. PACELC adds the everyday trade: latency versus consistency.',
        takeaway: 'Consistency is a per-operation choice between freshness, latency and availability; CAP describes behaviour during a partition, not a permanent triangle.',
        views: [
          view('rows', 'decision', {
            caption: 'Same question, three consistency budgets',
            rows: [
              { need: 'Bank balance read right after a transfer', pick: 'QUORUM / majority read + write', why: 'read and write sets overlap; pays one round trip', tone: 'good' },
              { need: 'Feed that may be a second stale', pick: 'ONE / local reads', why: 'fastest and most available; accepts staleness', tone: 'accent' },
              { need: 'Network partition splits two data centres', pick: 'refuse requests or serve stale', why: 'the C versus A choice only bites during a partition', tone: 'warn' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'QUORUM', value: 'majority of replicas', tone: 'accent' },
              { label: 'overlap', value: '2 + 2 > 3' },
              { label: 'MongoDB', value: 'read/write concern per call' },
              { label: 'CAP', value: 'only during a partition' },
              { label: 'PACELC', value: 'latency vs consistency, always' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Consistency is chosen per operation; strong with no latency cost is a slogan.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Count the real cost of a second engine',
        short: 'Hidden costs',
        body: 'A second engine is a second system to run: backups, restore drills, monitoring, upgrades, security patches, on-call runbooks and people who understand it. Then there is data movement. Copying is easy; keeping 2 stores in sync is not. Dual writes fail exactly when it hurts: one write succeeds, the other times out. The fix: a change stream or outbox with idempotent consumers. Before adding one, write down who runs it, how it is backed up, and how data reaches it.',
        takeaway: 'The licence is free; the second engine is not — count operations, backup and restore, monitoring and data sync before counting benchmarks.',
        views: [
          view('table', 'table', {
            caption: 'What a second engine adds to the bill — none of it shows up in a benchmark',
            columns: [{ name: 'cost' }, { name: 'first engine' }, { name: 'each extra engine' }, { name: 'who pays' }],
            rows: [
              ['operations and upgrades', 'already covered', 'new runbooks, version policy', 'the team'],
              ['backup and restore drills', 'already covered', 'new procedure to test', 'the team'],
              ['monitoring and alerts', 'dashboards exist', 'new metrics and on-call', 'the team'],
              ['keeping data in sync', 'nothing to do', 'dual writes, outbox or CDC', 'the write path'],
              ['people who know it', 'the whole team', 'someone must own it', 'hiring and docs'],
            ],
            rowStates: ['idle', 'idle', 'idle', 'bad', 'warn'],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'dual writes', value: 'one succeeds, one fails', tone: 'bad' },
              { label: 'repair', value: 'outbox + idempotent consumer', tone: 'good' },
              { label: 'CDC', value: 'change data capture stream' },
              { label: 'cost', value: 'operational, not licence' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Dual writes fail exactly when it hurts: one store commits, the other times out.', tone: 'warn' }],
          }),
        ],
      },
      {
        title: 'The honest ladder, rung by rung',
        short: 'The ladder',
        body: 'When something is slow, climb in this order. **Measure**: find the slow statements and plans. **Tune**: add the right index, remove the wrong one, fix the connection pool, stop N+1 queries. **Scale reads**: add a replica or a cache. **Offload**: copy analytics to a columnar warehouse, stream events to an ingest store, move ephemeral state to a cache. **Add an engine** only when a real requirement still fails. Most “we need a new database” problems are solved on rungs 1–3.',
        takeaway: 'Climb the ladder in order — measure, tune, replicate, offload, then add an engine; each rung is cheaper than the one above it.',
        views: [
          view('rows', 'decision', {
            caption: 'The honesty ladder: climb one rung at a time',
            rows: [
              { need: '1 · Measure', pick: 'slow statements + their plans', why: 'pg_stat_statements, EXPLAIN (ANALYZE, BUFFERS)', tone: 'accent' },
              { need: '2 · Tune', pick: 'indexes, queries, connection pool', why: 'cheapest fix; no new system to run', tone: 'good' },
              { need: '3 · Scale reads', pick: 'read replica, cache', why: 'same engine, more copies', tone: 'good' },
              { need: '4 · Offload', pick: 'warehouse, ingest store', why: 'right layout for the job; the primary gets relief', tone: 'warn' },
              { need: '5 · Add an engine', pick: 'new primary or specialised store', why: 'only after 1–4 fail; highest permanent cost', tone: 'bad' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: '1', value: 'measure' },
              { label: '2', value: 'tune' },
              { label: '3', value: 'replicate' },
              { label: '4', value: 'offload' },
              { label: '5', value: 'add an engine', tone: 'bad' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Most “we need a new database” problems are solved on rungs 1–3.', tone: 'info' }],
          }),
        ],
      },
      {
        title: 'Decide with a scorecard, then revisit',
        short: 'Decide',
        body: 'Write the requirement as a number before comparing engines: p99 under 20 ms at 50,000 writes per second, 99.99% availability across two regions, a budget. Then test candidates on your own data, not a benchmark press release. Most systems end up with 2–3 engines doing 1 job each: an OLTP primary, a columnar warehouse, a cache, maybe an ingest store. That is fine when each was added for a measured need and has an owner. Revisit yearly.',
        takeaway: 'Turn the worry into a number, test candidates on your own data, and keep each engine only while it earns its place; boring, reversible choices win.',
        views: [
          view('rows', 'decision', {
            caption: 'How to decide without the hype',
            rows: [
              { need: '“It feels slow”', pick: 'write the target as a number', why: 'p99 under 20 ms at 50k writes/s is testable; “slow” is not', tone: 'accent' },
              { need: 'Comparing engines', pick: 'test on your own data', why: 'a benchmark on someone else’s workload proves little', tone: 'accent' },
              { need: 'A new engine gets adopted', pick: 'assign an owner + review date', why: 'unowned engines become outages and surprise bills', tone: 'warn' },
            ],
          }),
          view('chips', 'costchips', {
            chips: [
              { label: 'target', value: 'a number, not a feeling', tone: 'accent' },
              { label: 'test', value: 'your data, your queries' },
              { label: 'end state', value: '2–3 engines, each with a job' },
              { label: 'revisit', value: 'yearly' },
            ],
          }),
          view('note', 'annotation', {
            notes: [{ text: 'Boring choices that fit, each with an owner, beat impressive ones nobody runs.', tone: 'info' }],
          }),
        ],
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// special pages (used for navigation and the search index)

export const SPECIAL_PAGES = [
  {
    id: 'playground',
    type: 'Playground',
    title: 'B+ tree playground',
    subtitle: 'Insert keys, watch splits, search the tree',
    href: '#/playground/btree',
    text: 'Interactive B+ tree: insert one key at a time, insert 1 to 12 sequentially, insert random keys, search for a key, watch leaf splits, promoted separators, new roots, depth, node count and average leaf fill. Choose 3 or 4 keys per node.',
    keywords: 'playground interactive b+ tree insert split promote search practice order fanout',
  },
  {
    id: 'drill',
    type: 'Drill',
    title: 'Index decision drill',
    subtitle: 'Eight scenarios: index it or not?',
    href: '#/drill/index',
    text: 'Practice choosing an index: selective equality, composite column order, tiny lookup tables where a scan wins, low cardinality booleans, partial indexes for active queues, expression indexes on lower(email), write-heavy append-only logs, and covering indexes for a hot report query.',
    keywords: 'drill quiz practice index decision when to index composite partial expression covering write amplification',
  },
];

// ---------------------------------------------------------------------------
// indexes and search (pure)

export function getLesson(id) {
  return LESSONS.find((l) => l.id === id) || null;
}

export function lessonPosition(lesson) {
  for (const mod of MODULES) {
    const i = mod.lessons.indexOf(lesson.id);
    if (i !== -1) return { module: mod, indexInModule: i + 1, countInModule: mod.lessons.length, number: LESSONS.indexOf(lesson) + 1 };
  }
  return { module: null, indexInModule: 1, countInModule: 1, number: LESSONS.indexOf(lesson) + 1 };
}

export function plainText(text) {
  return String(text ?? '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

export function wordCount(text) {
  return plainText(text)
    .split(/\s+/)
    .filter((w) => /[0-9A-Za-z]/.test(w)).length;
}

export function buildSearchIndex() {
  const items = [];
  let order = 0;
  for (const lesson of LESSONS) {
    const pos = lessonPosition(lesson);
    const lessonText = `${lesson.subtitle} ${lesson.learn.join(' ')} ${lesson.takeaways.join(' ')}`;
    items.push({
      type: 'Lesson',
      title: lesson.title,
      context: `Module ${pos.module.index} · ${pos.module.name}`,
      text: lesson.subtitle,
      href: `#/lesson/${lesson.id}`,
      lessonId: lesson.id,
      step: 0,
      order: order++,
      titleHay: `${lesson.title} ${lesson.subtitle}`.toLowerCase(),
      hay: `${lesson.title} ${lessonText} ${lesson.id}`.toLowerCase(),
    });
    lesson.steps.forEach((step, i) => {
      const text = `${plainText(step.body)} ${plainText(step.takeaway)}${step.remember ? ' ' + plainText(step.remember) : ''}`;
      items.push({
        type: 'Step',
        title: step.title,
        context: `${lesson.title} · Step ${i + 1} of ${lesson.steps.length}`,
        text,
        href: `#/lesson/${lesson.id}/${i + 1}`,
        lessonId: lesson.id,
        step: i + 1,
        order: order++,
        titleHay: `${step.title} ${lesson.title}`.toLowerCase(),
        hay: `${step.title} ${lesson.title} ${text}`.toLowerCase(),
      });
    });
  }
  for (const page of SPECIAL_PAGES) {
    items.push({
      type: page.type,
      title: page.title,
      context: page.subtitle,
      text: page.text,
      href: page.href,
      order: order++,
      titleHay: `${page.title} ${page.subtitle}`.toLowerCase(),
      hay: `${page.title} ${page.subtitle} ${page.text} ${page.keywords}`.toLowerCase(),
    });
  }
  return items;
}

// Pure query matcher: every whitespace-separated term must appear; title hits
// score higher. Returns [{ item, score }], best first.
export function searchIndex(index, query, limit = 24) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 6);
  const typeRank = { Lesson: 0, Step: 1, Playground: 2, Drill: 3 };
  const hits = [];
  for (const item of index) {
    let score = 0;
    let ok = true;
    for (const t of terms) {
      if (!item.hay.includes(t)) { ok = false; break; }
      score += item.titleHay.includes(t) ? 10 : 2;
    }
    if (!ok) continue;
    if (item.titleHay.includes(q)) score += 15;
    hits.push({ item, score });
  }
  hits.sort((a, b) => b.score - a.score || typeRank[a.item.type] - typeRank[b.item.type] || a.item.order - b.item.order);
  return hits.slice(0, limit);
}
