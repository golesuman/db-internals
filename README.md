# DB Internals

**How databases actually work — one animated, step-through diagram at a time.**

DB Internals is a small static site that explains the ideas underneath a database: pages, the buffer pool, B+ trees, when to add an index, how a query is planned, how joins run, how one SELECT travels end to end inside the engine, MVCC, and then the non-relational family (documents, wide-column stores, LSM trees, columnar storage, cache engines) and how to choose between them.

- **Visual explanations only.** There is no SQL sandbox, no query engine and no code runner here — by design. Every lesson is a sequence of hand-built diagrams you step through; the playground lets you insert keys and watch a real B+ tree split, nothing more. Nothing runs on a server and nothing leaves the browser.
- **Engine-neutral first, engine-specific second.** Each lesson teaches the concept so it transfers (storage pages, sorted maps, snapshots), then adds an **Engine notes** strip naming where it lives in real engines — PostgreSQL, MySQL/InnoDB, SQLite, SQL Server, MongoDB, Cassandra, RocksDB, Redis and others. Examples that use PostgreSQL syntax (`EXPLAIN (ANALYZE, BUFFERS)`, `fillfactor`, `pg_stat_statements`) are labelled as such; MySQL, SQL Server and MongoDB equivalents are called out alongside.
- **Plain HTML, CSS and vanilla ES modules.** No build step, no framework, no npm runtime dependencies, no network requests. Fonts are local stacks (Lato for UI text, a monospace stack for data). Works when served by any static file server.

## Quick start

```bash
cd db-internals
./serve.sh 8080            # thin wrapper around: python3 -m http.server 8080
# then open http://localhost:8080/
```

Or use any static server (`python3 -m http.server 8080`, `npx serve`, nginx…) — the app only needs `index.html` to be served from a directory that also contains `js/`, `styles.css` and `favicon.svg`. An ES-module-capable browser is required (current Chromium, Firefox, Safari). Just opening `index.html` from `file://` will not work because ES modules need HTTP.

`package.json` exists only to mark `"type": "module"` and to hold convenience scripts; there is nothing to install.

| Script | Command | What it does |
| --- | --- | --- |
| `npm start` | `python3 -m http.server 8080` | Serves the folder on port 8080 |
| `npm run validate` | `node tests/validate-data.mjs` | Data, content and B+ tree model checks |
| `npm run contrast` | `node tests/contrast.mjs` | WCAG contrast sweep over the design tokens (both themes) |
| `npm run smoke` | `python3 tests/smoke.py` | Headless-Chrome end-to-end walk of the whole app |
| `npm run shots` | `python3 tests/smoke.py --shots` | Same, plus QA screenshots into `.qa/shots/` |

## Keyboard shortcuts

| Keys | Where | Action |
| --- | --- | --- |
| `←` / `→` | Lesson page | Previous / next step (ignored while typing in a field or while a dialog is open) |
| `Ctrl K` / `⌘ K` | Anywhere | Open the search dialog |
| `/` | Anywhere not typing | Open the search dialog |
| `↑` / `↓` | Search dialog | Move the selection through results |
| `Enter` | Search dialog | Open the selected lesson, step or practice page |
| `Esc` | Search / drawer / fullscreen | Close the dialog, the mobile drawer, or faux fullscreen |
| `Tab` / `Shift Tab` | Dialogs and drawer | Focus stays inside the open dialog or drawer |
| `Enter` | Playground key field | Insert the typed key |

The **Play** button on every lesson autoplays steps (~7 s each). Autoplay is off by default, pauses on any manual step change, stops at the last step, and (under `prefers-reduced-motion`) only runs when you explicitly click Play.

## The app

- **Course**: 6 modules, 18 lessons, 113 steps.
  - 01 Storage — *Everything Is a Page*, *The Buffer Pool*
  - 02 B+ Trees & Indexes — *Anatomy of a B+ Tree*, *Insertions & Splits*, *When to Add an Index (and When Not)*, *Seq Scan vs Index Scan vs Index-Only*
  - 03 Query Execution — *What EXPLAIN Is Telling You*, *Three Join Algorithms*
  - 04 Inside a Query — *One SELECT, End to End*, *How a Filter Actually Runs*, *How the Planner Picks a Join*
  - 05 Concurrency — *MVCC: Writers Don't Block Readers*
  - 06 Beyond Relational — *Documents: MongoDB's Trade*, *Cassandra: Model by Query*, *LSM Trees vs B-Trees*, *Columnar vs Row Storage*, *Inside a Cache Engine*, *Choosing Without the Hype*
- **Lesson page**: a player with a stage (left) and the step panel (right), a step strip under the stage, then Engine notes, Key takeaways, a Check-yourself question and completion/navigation. Below 1280px the panel stacks under the stage.
- **B+ tree playground** (`#/playground/btree`): insert/search keys against the same pure model the lessons use, with order 3 or 4, sequential and random bulk inserts, an event log and live stats.
- **Index decision drill** (`#/drill/index`): eight scenario cards; pick an option, see best/acceptable/weak verdicts plus the reasoning, finish with a score.
- **Search**: Ctrl/⌘+K or `/` searches lesson titles, every step's title/body/takeaway, and the two practice pages, grouped with type badges.

### Routes

| Hash | View |
| --- | --- |
| `#/` | Redirects to the last visited lesson/step, or the first lesson |
| `#/lesson/<id>` or `#/lesson/<id>/<step>` | Lesson at step (1-based; clamped into range; step omitted = 1) |
| `#/playground/btree` | B+ tree playground |
| `#/drill/index` | Index decision drill |
| anything else | In-shell not-found view with links back |

Step changes inside a lesson use `history.replaceState`, so the hash always points at the visible step without growing the back history. Unknown lesson ids and routes render a friendly not-found view; hash content is only ever shown as text.

### What is stored in the browser

Everything is local; nothing is sent anywhere.

| Key | Shape | Notes |
| --- | --- | --- |
| `dbi:progress:v1` | `{ "completed": ["lesson-id", …], "last": { "lesson": "id", "step": 3 }, "drillBest": 6 }` | Completed lesson ids, last visited position, drill best score (0–8) |
| `dbi:theme` | `"light"` or `"dark"` | Written only when you press the theme button. Without it, the OS `prefers-color-scheme` decides, and changes are followed live. |

All storage access is wrapped in `try/catch` with safe defaults, and stored data is validated on load (unknown lesson ids, out-of-range steps and malformed JSON are discarded). The sidebar's **Reset progress** button asks for confirmation, then clears both progress fields (the theme is left alone). The drill's best score is kept in the same `dbi:progress:v1` object as `drillBest` so a single reset clears everything.

### Accessibility

- Skip link, banner/navigation/main landmarks, one `h1` per page, visible `:focus-visible` rings in both themes.
- The lesson stage is `role="img"` with an `aria-label` combining the lesson's diagram label and the current step. SVG trees also carry a text summary of their leaves.
- A polite live region announces each step ("Step 3 of 6: …").
- Search is a modal dialog (`role="dialog"`, `aria-modal`, combobox/listbox wiring with `aria-activedescendant`), traps Tab, returns focus to the trigger on close and closes on Esc or backdrop click.
- The mobile drawer traps Tab, closes on Esc/backdrop/selection and returns focus to the menu button.
- `prefers-reduced-motion` disables transitions/animations, autoplay timing never starts on its own, and tree/step changes are instant.

## Project structure

```
db-internals/
├── index.html            shell: top bar, sidebar, main, search overlay, inline theme bootstrap
├── styles.css            the whole design system: tokens, components, all 28 view kinds
├── favicon.svg           geometric app mark
├── package.json          "type": "module" + convenience scripts (nothing to install)
├── serve.sh              ./serve.sh [port] → python3 -m http.server
├── README.md
├── js/
│   ├── btree.js          pure B+ tree model (no DOM; safe in Node): insert, search, state()
│   ├── icons.js          original 24×24 stroke icon set (28 icons), string-rendered (no DOM)
│   ├── lessons.js        all course data, view specs, engineNotes, search index + matcher
│   ├── views.js          declarative view registry (28 kinds): render to HTML/SVG strings + validators
│   ├── app.js            shell: router, sidebar, lesson player, stage diff engine, search, theme, drawer
│   ├── playground.js     interactive B+ tree playground (queued operations, event log, stats)
│   └── drill.js          8 index-decision scenarios + scoring
├── tests/
│   ├── validate-data.mjs data/content/validator + B+ tree model test suite (Node)
│   ├── contrast.mjs      WCAG contrast sweep over tokens for both themes (Node)
│   └── smoke.py          CDP-driven headless Chrome end-to-end + screenshots (Python 3 + websockets)
└── .qa/shots/            QA screenshots (generated by `python3 tests/smoke.py --shots`)
```

## How to add a lesson

1. Add a lesson object to the `LESSONS` array in `js/lessons.js` and list its id in the right module in `MODULES` (module numbers are display strings `'01'`…`'06'`). Lessons appear in array order; sidebar and search pick them up automatically.
2. Run `node tests/validate-data.mjs` and fix anything it reports. Constraints are enforced, not just documented (see below).
3. If you need a new diagram type, add a renderer + validator in `js/views.js`, register it with `register(kind, …)`, and add a matching CSS block in `styles.css`.

### Lesson shape

```js
{
  id: 'columnar-vs-row',            // unique, URL-safe; used in #/lesson/<id>/<step>
  module: 'beyond',                // must match the module that lists this id
  title: 'Columnar vs Row Storage',
  subtitle: 'One sentence, 40–150 characters.',
  minutes: 7,                      // integer 4–15, shown as a chip
  level: 'Working knowledge',      // 'Core' | 'Working knowledge' | 'Deep dive' (chip colour via data-level)
  diagramLabel: 'Row-packed records versus column-packed strips, …', // prefixes the stage aria-label
  engineNotes: [                   // 2–4 cards rendered under the stage, above takeaways
    { engine: 'ClickHouse / DuckDB', note: 'Columnar, vectorised engines; DuckDB runs in-process.' },
  ],
  learn: ['…', '…', '…'],          // exactly 3 "You'll learn" bullets
  takeaways: ['…', '…', '…'],      // exactly 3 cards
  quiz: { q: 'Question …?', a: 'Model answer, 40–90 words, cites a number or rule.' },
  steps: [ /* 5–7 steps */ ],
}
```

### Step shape

```js
{
  title: 'Columnar stores pack each column',   // 4–8 words
  short: 'Column layout',                      // 1–2 word label for the step strip
  body: 'A columnar store writes every value of a column together … 2 of 5 columns …', // 35–80 words, must contain a digit
  takeaway: '…names the trade-off or cost…',   // shown in the "Trade-off" callout
  remember: '…optional extra rule…',           // optional, shown in a "Remember" callout
  views: [ /* 1–5 view specs, see below */ ],
}
```

`body`, `takeaway`, `remember` and `quiz` accept two inline forms: `` `code` `` and `**bold**`. Text is HTML-escaped first, then those two patterns are converted, so raw HTML in lesson data is never interpreted — and the validator rejects `<tag>`-looking text in bodies.

### Views (the declarative diagram layer)

A step lists `views: [{ kind, id, caption?, span?, …props }]`. Each view is plain data; `js/views.js` turns it into an HTML/SVG string; `app.js` mounts it and **diffs views between steps by `view.id`**: keep the same `id` across steps and the element stays on the page while its content animates (fade/rise ~180 ms, instant under reduced motion); change or drop the `id` and the view enters/leaves. Reuse `id` names like `tree`, `pages`, `chips`, `doc`, `note` across a lesson's steps. Unknown kinds render nothing and log a `console.error`, which the validator and smoke tests treat as failures.

All 28 kinds (the twelve ❖ kinds were added for Module 04 · Inside a Query):

| Kind | What it draws | Key props |
| --- | --- | --- |
| `pages` | Row/grid of page cards with row slots, per-page state and a pointer | `cols`, `pages[{label,state,slots,fill,at,tag}]`, `pointer{at,label,tone}` |
| `cursor` | Pointer rail: named arrows over numbered ticks aligned with a page/array/timeline position | `columns`, `pointers[{at,label,tone}]`, `ticks?` |
| `btree` | Full B+ tree laid out from structure: leaves left→right, parents centred, leaf chain, per-node/per-cell states, ghost slots; optional display `labels` widen cells for composite keys (e.g. `42,28`) | `tree` (from `BTree.state()`), `order`, `visited`, `fresh`, `split`, `dim`, `marks[{node,key?,tone}]`, `ghost`, `labels{key: label}` |
| `array` | Row of value cells with index labels and states | `cells[{v,state}]`, `showIndex?`, `pointer` |
| `table` | Stylised table with column tones, row states, optional pointer; `dense` packs rows tighter (used for the 10-row result grid) | `columns[{name,tone}]` (1–4), `rows` (1–12), `rowStates`, `dimCols`, `rowPointer`, `dense?` |
| `costchips` | Hairline chips: mono label + value, coloured dot per tone | `chips[{label,value,tone}]` (1–6) |
| `plan` | EXPLAIN-style operator rows with indentation, estimate/actual/cost/buffer metrics and highlight | `nodes[{depth,op,on,using,est,act,cost,buffers,highlight,tone}]` |
| `join` | Two sides (build/probe or outer/inner) + optional hash-bucket or merge-output panel | `mode`, `left/right{title,cells,active,note}`, `panel{kind:'buckets'|'merge',…}`, `note` |
| `timeline` | Transaction bars, snapshot/vacuum markers, row-version stack with `xmin`/`xmax` chips | `units`, `txns`, `markers`, `versions`, `vacuum`, `pointer`, `note` |
| `annotation` | Note pills: hairline + coloured left border, mono 11px | `notes[{text,tone}]` |
| `document` ✦ | **Nested BSON-style tree** (objects and arrays) with per-path highlight tones, optional notes and a document title | `doc` (object ≤ 4 levels, ≤ 28 nodes), `title`, `marks[{path,tone,note}]` |
| `ring` ✦ | **Token ring**: nodes around a ring, highlighted primary/copy arcs, a centre hub with three lines of text, and a chip row | `nodes[{id,sub}]` (3–6), `active`, `copies`, `center{top,main,bottom}`, `note` |
| `lsmtree` ✦ | **LSM write path**: memtable, flush arrow, L0/L1/… SSTable runs (with key-range and mini bars), compaction band | `mem{keys,note,state}`, `flush`, `levels[{name,note,runs[{range,state,note}]}]`, `compaction{after,label}`, `note` |
| `columnstore` ✦ | **Row store vs column store, side by side**: row-packed records versus per-column strips; highlights which columns a scan reads | `columns[{name,values}]` (2–5), `highlight` (subset), `rowNote`, `colNote` |
| `kv` ✦ | **In-memory hash slots**: 4 or 8 slots with key, value and TTL chips, optional operation line (GET/SET/MISS) | `slots` (entries or `null`), `op{verb,key,route,result}`, `note` |
| `decision` ✦ | Choice cards/table: "If the need is → reach for → why", with a coloured left edge per row | `rows[{need,pick,why,tone}]` (2–6) |
| `sqlbox` ❖ | Syntax-highlighted SQL card: line numbers, keyword/string/number/function colouring, active-clause highlight per step | `lines[{code, clause?}]` (1–12), `active[]`, `head?`, `note?` |
| `pipeline` ❖ | Stage track: icon cards joined by connectors, a token pill on the active stage, states `idle / active / done / skip / miss / hit`; wraps 4-up on phones | `stages[{icon,label,sub?,state}]` (2–8), `token{at,label}`, `note?` |
| `plantree` ❖ | Plan-operator tree with real elbow connectors: op, table, condition, rows/actual/loops/cost/batches chips, tone and highlight | `nodes[{p?,op,on?,cond?,est?,act?,loops?,cost?,batches?,icon?,tone?,highlight?,note?}]` (1–8, depth ≤ 3, pre-order) |
| `filtergate` ❖ | Predicate gate: each row shows its predicate tests and a PASS/DROP badge, dropped rows grey out, counters underneath | `title?`, `preds[]` (1–3), `rows[{k, tests[{ok,text}]?, verdict:'pass'|'drop', out?}]` (1–8), `counters[]` (≤ 4) |
| `heappage` ❖ | One heap page card: header, numbered slots with TID + row values + tag, per-slot states (`active/pass/drop/dim/hit/miss`), optional pointer | `page`, `state?`, `slots[{tid?, fields, state?, tag?}]` (1–12), `pointer{at,label,tone}`, `note?` |
| `tidmap` ❖ | TID chips → heap page cards with animated arrows, fetch badges, a slot strip, an optional buffer-pool lookup strip (hit/miss → disk → frame) and counters | `lookup{tid,page,frame,disk,state}`, `pages[{n, slots?, slot?, tids[{label,state}], fetch?, note?}]` (1–3), `counters[]`, `note?` |
| `sargable` ❖ | Two-panel seek vs no-seek compare: verdict, mini flow (index seek vs read-all-then-test), example predicates with ✓/✗, plan-node chips | `panels[{tone:'good'|'bad', verdict, icon, title, examples[{code,ok}], plan[{op,cond?,tone?}], note?}]` (exactly 2), `note?` |
| `statsbars` ❖ | Estimate / page-count bars on a log (default) or linear scale, with value, optional note and tone | `bars[{label, value, display?, tone?, note?}]` (1–6), `scale?: 'log'|'linear'`, `note?` |
| `joinways` ❖ | Three join-method cards (nested loop, hash, merge) with mini diagrams, tagline and big-O chip | `ways[{icon, name, tagline, cost, state?}]` (exactly 3), `note?` |
| `nlj` ❖ | Nested loop with indexed inner: outer rows (one active) → probe label + moving token → inner matches → output rows | `outer{title,rows,active}`, `probe{label,icon?}`, `inner{title,rows,note?}`, `out{title,items}`, `counters[]`, `note?` |
| `joinflow` ❖ | Hash join flow: build stream → hash buckets, probe stream (one active row) → matches, plus a `work_mem` meter | `build{title,count?,rows}`, `bucketsTitle?`, `buckets[{k,items,state}]` (1–6), `probe{...}`, `out{title,items}`, `mem{label,fill,state,note?}`, `counters[]`, `note?` |
| `mergejoin` ❖ | Merge join over two sorted lanes: cells with done/active states, one pointer per lane, a compare strip and matched output | `left/right{title, cells, active}` (2–8 cells), `inputs[{label,tone}]` (0–2), `compare?`, `out{title,items}`, `counters[]`, `note?` |

✦ = the six Module 05 kinds; ❖ = the twelve Module 04 kinds. Tones everywhere are `accent | good | warn | gold | bad | info | neutral` and map to border/dot/text colour, never to large pastel fills. Icons come from `js/icons.js` (`iconSvg(name, {size})`, 28 original stroke icons: `client, code, plan, gear, tree, frame, page, disk, table, filter, gate, check, cross, bolt, clock, sort, stop, loop, hash, bucket, merge, rows, warn, key, mem, stats, push, arrow`); views validate icon names. `js/views.js` also exports `validateView(view)` (used by the validator), `layoutBTree(tree, {cw})` (used by the playground and for composite-key trees) and `describeTree(tree, labels)`. Preview a new view quickly by opening `#/lesson/<id>/<step>` and stepping next/previous; `smoke.py` will catch any `console.error` from an unknown kind and asserts the DOM of the Module 04 views (rows, states, tokens, counters, connectors).

## Design system in brief

- **Tokens** live at the top of `styles.css`: `:root` (light) and `html[data-theme="dark"]` define the same 53 colour tokens — page `--bg`, `--surface`, `--surface-2`, `--ink`, `--ink-2`, `--line`, `--line-strong`, one accent (`--accent`, `--accent-tint`, `--accent-text`, `--on-accent`), and semantics `--ok`, `--warn`, `--bad`, `--gold` with `-ink`, `-tint`, `-line`, `-solid` variants. Typography and layout tokens (`--font-*`, `--top-h`) are shared from `:root`.
- **Hairline world**: 1px borders, 8–10px radii, minimal shadows; the stage is a flat neutral (`--stage-bg`), diagrams are hairline cards whose state is carried by **border + dot/icon + a 6–12% tint** — accent for active/visited/new, teal for good/found, amber for split/promote, red dashed for bad.
- **All sans for prose, mono for data.** Lato 700 headings (no serif anywhere), Lato body 15.5–16px, mono for labels, eyebrows, chips, numbers, code and SVG keys.
- **`--ink-3` is decorative-only.** It is for separator glyphs, dots, arrows and hover borders — never for readable text. That is why eyebrows and muted labels use `--ink-2` (≈6.5:1 on light surfaces, ≈7:1 in dark) instead of the lighter ink-3. `node tests/contrast.mjs` enforces the readable pairs at ≥ 4.5:1 (≥ 3:1 for focus rings); the two ink-3 pairs are printed as "decorative, exempt" (≈3.1–3.9:1).
- **Focus** outlines sit 2px outside the control on the surrounding surface/page, so `--focus` is chosen for ≥3:1 against surfaces, not against the control fill.
- **Wide diagrams scale down, and pan only on phones.** B+ tree SVGs shrink to fit their frame at every width; below 560px a wide tree (more than ~470 viewBox units, i.e. 5+ leaves) switches to a horizontal pan inside its own frame (`.v-btree.is-wide`, with a "swipe to pan" hint) instead of shrinking keys below legibility. Class charts, tables and timelines reflow or wrap instead. The smoke test asserts no page-level horizontal overflow at 390px for all 113 steps. On phones the Module 04 pipeline wraps 4-up, plan trees keep their indented connectors, and `sargable`, `joinways`, `nlj`, `joinflow` and the TID map stack vertically instead of scrolling.
- **Motion**: view enter/update fades ~180 ms, plan rows stagger ~24 ms, node "fresh" pops ~220 ms. Module 04 adds row-by-row motion: SQL lines rise ~22 ms apart with the active clause pulsing, pipeline tokens hop onto the active stage, plan cards and their connectors grow in ~55 ms apart, filter-gate rows slide in and their PASS/DROP badges pop at ~85 ms steps, heap slots and bar fills stagger, TID/merge/nested-loop connectors carry a moving token dot, and the hash-join build/probe rails flow continuously. Everything is disabled by `prefers-reduced-motion` (tokens and connectors render as static marks).

## B+ tree model and playground

`js/btree.js` is a dependency-free B+ tree with string or numeric keys.

- `order` = maximum keys per node (3–8; playground exposes 3 and 4 so trees stay readable). Non-root internal nodes hold at least `floor(order / 2)` keys; leaves hold 1…order keys.
- **Split policy**: an overflowing leaf splits around the middle (`floor((order+1)/2)` keys left, rest right); internal nodes promote their middle key. Special case that mirrors real B-tree implementations: when the new key is appended at the right end of a leaf, the old page keeps its keys and the new key goes alone into the fresh right page, so sequential inserts leave pages dense. A new root is created only when the root splits.
- `insert(key)` returns `{ inserted, splits, rootId, events }` — events are `visit`, `compare`, `insert`, `split` (leaf/internal), `promote`, `newRoot`, `duplicate`, `done`; duplicates are a logged no-op. `search(key)` is pure and returns `{ found, key, node, index, path, events }`. `state()` returns a plain snapshot `{ order, minKeys, rootId, nodes, leaves, depth, size, stats }` that is safe to hand to renderers and `JSON.stringify`.
- **Not implemented:** `remove()`. Deletion (merge/borrow/underflow) is deliberately out of scope for this visual course; the lessons describe delete cleanup (vacuum/purge, tombstones) at the concept level only.
- **Playground limits:** keys are integers 0–999; the tree is capped at **24 keys** (the message tells you to reset when full); "Insert 1–12 sequentially" inserts the next 12 integers after the current maximum (or 1–12 on an empty tree); "Insert 12 random" picks 12 unused values from 1–99; order 3/4 buttons reset the tree; speed 0.5×/1×/2×; operations are queued so rapid clicks never lose an insert; Reset cancels in-flight animation. Animations are instant under reduced motion.

## Tests

All three test entry points need only Node 20+ / Python 3.9+ and, for the smoke run, a local Chrome binary. Nothing is installed from the network.

```bash
node tests/validate-data.mjs      # content + B+ tree model   (exit 0 only if everything passes)
node tests/contrast.mjs           # WCAG contrast sweep of tokens, both themes
python3 tests/smoke.py            # headless Chrome walk, checks only
python3 tests/smoke.py --shots    # same + screenshots written to .qa/shots/
```

### `tests/validate-data.mjs`

Imports `js/lessons.js`, `js/views.js` and `js/btree.js` directly in Node (all three are DOM-free). 177 checks covering:

- **Course shape**: 18 lessons in expected order, unique ids, 6 modules with the right lesson lists (2/4/2/3/1/6) and indices `01`–`06`, Module 04 = `query` / Inside a Query with `query-lifecycle`, `filter-and-fetch`, `join-strategy`, Concurrency at 05 and Beyond Relational at 06.
- **Lesson copy**: title, subtitle, minutes, level, diagram label, exactly 3 learn bullets, 3 takeaways, quiz with a question mark and a 40–90-word model answer citing a number, 2–4 `engineNotes` cards.
- **Step copy**: title 4–8 words, `short` 1–2 words, body 35–80 words containing a digit and no raw HTML, takeaway length, optional remember, 1–5 views with unique ids and at most 8 distinct view ids per lesson (so views can diff).
- **Views**: every view validated by the same code the renderer's registry exports (bounds, enum values, cross-references such as btree mark nodes/keys and `labels` naming real keys, mark paths existing in a `document`, `ring` primary/copies, `kv` slot counts, `plantree` pre-order parents, `filtergate` verdicts, icon names in `js/icons.js`, `sargable` panel count, `joinways` three ways, etc.), all 28 kinds registered and exercised, btree layout boxes inside the viewBox with leaves on one row in order.
- **Module 04 visuals**: each of the three lessons has 7 steps and every step uses at least one Module 04 view kind, with per-step requirements (`query-lifecycle`: sqlbox+pipeline, sqlbox+plantree, sqlbox+btree, pipeline+heappage, filtergate, plantree+table, statsbars; `filter-and-fetch`: sqlbox+filtergate, heappage+filtergate, filtergate, sargable, tidmap, sqlbox+plantree, statsbars; `join-strategy`: joinways, statsbars, nlj, joinflow, mergejoin, sqlbox+plantree, plantree); the composite-key walk is a 3-level, 4-leaf tree with labels visiting root → internal → leaf; the result grid holds 10 rows; search hits `sargable`, `pushdown`, `nested loop`, `hash join`, `tid` and `starts_at` in the right lesson.
- **Search**: index built from data (18 lessons + 113 steps + 2 practice pages = 133 entries), every href resolves, unique hrefs, term matching ranked sensibly (`fillfactor`, `vacuum`, `mongodb`, `cassandra`, `lsm`, `columnar`, `redis`, `cap`), every lesson title finds its Lesson entry, markup-like queries match nothing and never appear in hrefs.
- **B+ tree model**: for orders 3 and 4 — empty tree, ascending 1..20 checked **after every insert**, seeded random 20 checked after every insert, seeded random 50 (with intermediate checks), ascending 50, descending 20, duplicate no-ops, snapshot immutability, string keys, bad order/key rejection. Invariants asserted each time: strictly sorted keys; key counts within `[minKeys, order]` for internal nodes and `[1, order]` for leaves; `children = keys + 1`; single parent per node and no cycles; all leaves on one level; leaf chain via `next` matches left-to-right order; separator bounds for every child; global key order; every inserted key found by `search` with a valid root-to-leaf path; missing keys rejected; and that splits, promotions and new roots actually occur in the event logs.

### `tests/contrast.mjs`

Parses the light and dark token blocks from `styles.css`, checks that both themes define the same colour tokens, composites translucent tint backgrounds over the surface they are used on, and computes the WCAG 2.x contrast ratio for 104 foreground/background pairs the UI actually renders (body and muted text, accent-as-text, solid buttons, current step pill, semantic tags, verdict pills, level chips, diagram states, focus rings). 100 pairs are required (≥ 4.5:1 for text, ≥ 3:1 for focus rings); the two `--ink-3` decorative pairs are printed as exempt. Exit code is non-zero on any failure, and the tightest pairs are listed in the summary.

### `tests/smoke.py`

Starts its own `python3 -m http.server` and headless Chrome on free ports, drives the page over the Chrome DevTools Protocol using the `websockets` package, and cleans both up in a `finally`. Chrome binary: `CHROME_BIN` env var, defaulting to the Playwright headless shell path used on this machine (`/home/suman/.cache/ms-playwright/chromium_headless_shell-1260/…/chrome-headless-shell`). 431 checks with `--shots` (429 checks-only):

- loads with zero console errors/exceptions; shell (skip link, landmarks, 18 lessons, 6 module groups, 2 practice links); sidebar lists modules 01–06 including Module 04 Inside a Query; sidebar hierarchy computed-style check (module headings 700 mono uppercase 12px with a 1px divider vs 500-weight 13.5px items); progress text; theme default.
- visits **every lesson and steps through every step** with `→`/Next, asserting panel title/eyebrow, step pill state, view count (no unknown/empty views), stage `aria-label`, live-region narration, Back/Next state, hash sync, finish-at-last-step; engine-notes cards present (2–4) under the stage; zero console errors per lesson; all 28 view kinds rendered and 113 steps in total.
- autoplay (off by default, Play/Pause, pauses on manual navigation), `prefers-reduced-motion` emulation, skip link.
- deep link `#/lesson/btree-splits/3`, step clamping, unknown lesson, unknown route with markup in the hash (rendered as inert text), not-found back-link.
- mark complete persists across reload (button, sidebar, counter, localStorage), last visited step resumes from a bare URL, toggle off, theme toggle persists across reload and dark tokens apply.
- search: Ctrl+K, grouping/badges/highlighted snippets, `↓` selection without changing the step, `Enter` opens the result and focuses the heading, `/` opens search, markup query is inert, Esc/backdrop close and focus return, index counts (18 lessons + 113 steps + 2 practice pages = 133), Playground page result.
- playground: via the UI — six single inserts, sequential bulk, search found/missing, invalid input, reset, order 4, random bulk, stats/log/SVG assertions.
- drill: all 8 scenarios answered end-to-end, locking after answering, feedback labels, end screen score/review link, best score persisted across reload, Previous keeps answered state, Try again.
- **Module 04 visuals**: walks all 21 new steps and asserts the diagrams are real components, not text cards — SQL box lines and highlighted clauses, 8-stage icon pipeline with 7 connectors and a token on the active stage, plan trees with rails/elbows and highlighted operator + metric chips, the composite B-tree walk (7 nodes, 3 visited, leaf mark `42,28`) and its labels, the buffer-pool MISS pipeline and heap page slots with slot 3 active, the filter gate's predicate tests, PASS/DROP counts and counters, the dense 10-row result grid, the 5 log-scale bill bars, heap page 12 (2 PASS / 4 DROP) + gate, pushdown leaf rejects ("no heap fetch"), the sargable two-panel compare, the TID map (2 page groups, 3 arrows, 2 fetch badges), Index Only Scan `Heap Fetches: 0`, the estimate/funnel bars, the three join-way cards, nested-loop lanes, hash-join buckets + work_mem meter, merge-join lanes + pointers, the 4-node pushdown Hash Join plan with connectors, and the bad-estimate Nested Loop metrics + notes.
- mobile 390×844: no horizontal overflow on any of the 113 steps, stage size and type sizes, strip scrolls inside its row, drawer opens/closes with focus + Esc + selection navigation, wide tree pans inside its frame; Module 04 views (`query-lifecycle` step 5, `filter-and-fetch` step 5, `join-strategy` step 4) fit the stage at 390px with no inner scroll overflow.
- with `--shots`: 23 required screenshots (plus `11-mobile-drawer.png`, 24 files) into `.qa/shots/`, and a check that the dark shot differs from the light one.

Screenshots written by `--shots`: `01-desktop-pages.png`, `02-desktop-btree-anatomy.png`, `03-desktop-btree-split.png`, `04-desktop-index-when.png`, `05-desktop-joins.png`, `06-desktop-mvcc.png`, `07-desktop-playground.png`, `08-desktop-drill.png`, `09-desktop-dark.png`, `10-mobile.png`, `11-mobile-drawer.png`, `13-desktop-sidebar.png` (full-height sidebar with all six modules), `lesson-buffer-pool.png`, `lesson-index-read-path.png`, `lesson-query-planner.png`, `lesson-query-lifecycle.png` (step 4: TID → buffer pool → heap page), `lesson-filter-and-fetch.png` (step 2: heap page 12 + filter gate), `lesson-join-strategy.png` (step 4: hash join flow), `lesson-document-stores.png`, `lesson-wide-column.png`, `lesson-lsm-vs-btree.png`, `lesson-columnar-vs-row.png`, `lesson-cache-engines.png`, `lesson-choosing-a-database.png`.

## Originality and sources

Every lesson's wording, every quiz, the drill scenarios, all diagrams, the icon set (`js/icons.js`), the Module 04 views (SQL box, pipeline, plan tree, filter gate, heap page, TID map, sargable compare, stats bars, join visuals), the B+ tree implementation, the view engine, the design system and the test suites were written from scratch for this project. Engine behaviours (page sizes, buffer-pool behaviour, nbtree split/fillfactor notes, isolation defaults, `gc_grace_seconds`, BSON document limits, compaction amplification and so on) are stated from public documentation and general knowledge, kept deliberately approximate with "roughly / on the order of / by default" where exact constants differ by version, and collected in each lesson's Engine notes so the core lesson stays engine-neutral. No third-party code, fonts, images or runtime dependencies are included.
