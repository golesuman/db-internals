// js/drill.js — "when to index" decision drill: 8 scenarios, one at a time.
// Pure data + DOM; progress (best score) is persisted by app.js via api.setBest.
import { esc } from './views.js';

const fmt = (t) => esc(t)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

const VERDICT = {
  best: { label: 'Best fit', tone: 'tone-good' },
  ok: { label: 'Acceptable', tone: 'tone-warn' },
  weak: { label: 'Weak fit', tone: 'tone-bad' },
};

export const DRILL_SCENARIOS = [
  {
    id: 'selective-equality',
    title: 'One customer by email',
    facts: [
      ['Table', '`customers` — 8,000,000 rows'],
      ['Columns', '`id`, `email`, `country`, `created_at`'],
      ['Query', '`SELECT * FROM customers WHERE email = $1` — 400 calls/sec'],
      ['Write rate', '~200 new customers per minute, few updates'],
      ['Existing indexes', 'primary key on `id` only'],
    ],
    prompt: 'Which index would you add first?',
    options: [
      {
        label: 'Add a plain B-tree index on `(email)`',
        verdict: 'best',
        note: 'Email is close to unique, so one leaf entry leads straight to the row: about 3–4 tree pages plus one heap fetch instead of a scan of roughly 100,000 pages. At 200 inserts a minute the extra write cost is small.',
      },
      {
        label: 'Add a unique index on `(email)`',
        verdict: 'ok',
        note: 'A unique index is the same structure plus a rule that duplicates are impossible — an even better fit if dirty data does not block the migration. It is still one index on email.',
      },
      {
        label: 'Add a composite index on `(country, email)`',
        verdict: 'weak',
        note: 'Email is the second column, so the leftmost prefix rule makes it unusable on its own. This index only helps queries that also filter on country, which this one does not.',
      },
      {
        label: 'No index — the primary key on `id` is enough',
        verdict: 'weak',
        note: 'The primary key answers lookups by id, not by email. Without an index on email, each of the 400 calls per second scans millions of rows.',
      },
    ],
    why: 'Equality on a near-unique column is the clearest case for a single-column index. Check `n_distinct` for `email` first: if it is close to the row count, selectivity is excellent. The read rate dwarfs the write rate, so one more index entry per insert is cheap.',
  },
  {
    id: 'composite-order',
    title: 'The clinic’s day list',
    facts: [
      ['Table', '`appointments` — 12,000,000 rows'],
      ['Columns', '`id`, `hospital_id`, `doctor_id`, `scheduled_at`, `status`, `notes`'],
      ['Existing index', '`(hospital_id)`'],
      ['Query', '`SELECT * FROM appointments WHERE hospital_id = 12 AND scheduled_at >= $1 AND scheduled_at < $2 ORDER BY scheduled_at LIMIT 50` — on every dashboard refresh'],
      ['Write rate', '~1,500 new appointments per day'],
    ],
    prompt: 'The planner uses the existing index, then sorts thousands of rows for every request. What is the best change?',
    options: [
      {
        label: 'Replace `(hospital_id)` with a composite index on `(hospital_id, scheduled_at)`',
        verdict: 'best',
        note: 'Equality column first, range and sort column second. One seek reaches hospital 12’s date window already in `scheduled_at` order, so the sort disappears and LIMIT 50 stops after 50 rows. It still serves queries that filter on `hospital_id` alone.',
      },
      {
        label: 'Replace it with `(scheduled_at, hospital_id)`',
        verdict: 'weak',
        note: 'The range column leads, so the tree cannot seek to hospital 12, and once a range is applied later columns no longer narrow the search. You would scan the whole date window and filter.',
      },
      {
        label: 'Keep `(hospital_id)` and add `scheduled_at` as an INCLUDE column',
        verdict: 'weak',
        note: 'INCLUDE adds payload for index-only scans, but those columns cannot be used for seeking or ordering. You would still read every row for the hospital and sort them.',
      },
      {
        label: 'Add a partial index on `(scheduled_at) WHERE hospital_id = 12`',
        verdict: 'ok',
        note: 'It works for hospital 12 only, and there are 24 hospitals to cover. One composite index on `(hospital_id, scheduled_at)` serves every hospital with the same shape.',
      },
    ],
    why: 'Column order is behaviour. Put equality columns first, then the range or sort column. An index on `(hospital_id, scheduled_at)` can be used for `hospital_id` alone or for both columns, never for `scheduled_at` alone — the leftmost prefix rule.',
  },
  {
    id: 'tiny-table',
    title: 'A 2,000-row lookup table',
    facts: [
      ['Table', '`zip_codes` — 2,000 rows, about 25 pages at ~80 rows per page'],
      ['Columns', '`zip`, `city`, `state`, `timezone`'],
      ['Query', '`SELECT * FROM zip_codes WHERE zip = $1` — 50,000 calls per hour'],
      ['Write rate', 'reloaded nightly from CSV; read-only during the day'],
      ['Existing indexes', 'none'],
    ],
    prompt: 'A teammate proposes `CREATE INDEX ON zip_codes (zip)`. What is the best call?',
    options: [
      {
        label: 'Don’t add it — 2,000 rows is about 25 pages; scans are cheap and stay cached',
        verdict: 'best',
        note: 'The whole table fits in a tiny corner of the buffer pool. A sequential scan reads those ~25 pages in order, and the planner would often ignore an index at this size anyway.',
      },
      {
        label: 'Add it only if EXPLAIN shows the scan costing real time at 50,000 calls per hour',
        verdict: 'ok',
        note: 'Defensible if you measure it. But an index lookup still reads 3–4 pages, so expect a small win at best. Measure before and after rather than assuming.',
      },
      {
        label: 'Add a hash index on `zip` so lookups are O(1)',
        verdict: 'weak',
        note: 'Postgres has no persistent hash index type, and O(1) versus O(log n) is noise when each query touches only a handful of pages anyway.',
      },
      {
        label: 'Add the index with `fillfactor = 100`, since the table is read-only',
        verdict: 'weak',
        note: 'Fillfactor is not the issue on a read-only table. The issue is that ~25 pages are already cheap to read; an index adds a structure with almost nothing to save.',
      },
    ],
    why: 'Do the arithmetic first. 2,000 rows ÷ ~80 rows per page ≈ 25 pages, roughly 200 KB. A scan reads 25 pages sequentially; an index lookup reads ~3–4 pages plus a heap visit. That is a real but tiny difference, and on a table this small the planner may choose a scan regardless.',
  },
  {
    id: 'low-cardinality',
    title: 'The unread notifications count',
    facts: [
      ['Table', '`notifications` — 60,000,000 rows'],
      ['Column in question', '`read boolean` — 99% true, 1% false'],
      ['Existing index', '`(user_id, created_at)` for the inbox'],
      ['Workload', 'nightly analytics: `SELECT count(*) FROM notifications WHERE read = false`; the app never filters on `read` alone'],
      ['Write rate', '~5,000 inserts per second; rows flip to `read = true` constantly'],
    ],
    prompt: 'A teammate proposes `CREATE INDEX ON notifications (read)` for the nightly count. What fits best?',
    options: [
      {
        label: 'Don’t add it — a 60M-row index on a 2-value column serves one nightly count and slows 5,000 inserts per second',
        verdict: 'best',
        note: 'With 99% true, a query for true matches almost everything (a scan wins); a query for false matches 600,000 scattered rows and the planner may still scan. You would pay an index write on every insert for one off-peak job.',
      },
      {
        label: 'If the count must be fast, add a partial index on `(created_at) WHERE read = false`',
        verdict: 'ok',
        note: 'The defensible small index: about 600,000 entries instead of 60 million, and an entry leaves the index as soon as the row is marked read. It helps the count, but prove the count needs it first.',
      },
      {
        label: 'Add `(read)` and let the planner decide when to use it',
        verdict: 'weak',
        note: 'The planner will mostly avoid it, because 99% of rows share one value. Meanwhile every insert and every read-flag update maintains the index.',
      },
      {
        label: 'Add `(read, user_id)` so the inbox can use it too',
        verdict: 'weak',
        note: 'The inbox already has the better index on `(user_id, created_at)`. A second one adds write cost at 5,000 inserts per second and still leads with a low-cardinality column.',
      },
    ],
    why: 'Low-cardinality columns make weak index keys when used alone: 99% of rows share one value, so the index filters almost nothing for one value and points at 600,000 scattered rows for the other. Yet every row is indexed, so every insert and every flag flip pays write work.',
  },
  {
    id: 'partial-queue',
    title: 'The support queue dashboard',
    facts: [
      ['Table', '`tickets` — 5,000,000 rows'],
      ['Status mix', '99.7% closed, ~15,000 open or pending'],
      ['Existing index', '`(status)`'],
      ['Query', '`SELECT id, title FROM tickets WHERE status IN (\'open\', \'pending\') ORDER BY updated_at DESC LIMIT 25` — every agent dashboard refresh, ~20 per second'],
      ['Write rate', '~800 updates per minute (status changes, edits)'],
    ],
    prompt: 'The dashboard query still sorts on every refresh. What is the best index?',
    options: [
      {
        label: 'A partial index on `(updated_at DESC) WHERE status IN (\'open\', \'pending\')`',
        verdict: 'best',
        note: 'It holds only the ~15,000 live tickets, so it stays tiny and hot in cache. `updated_at DESC` matches the ORDER BY, so LIMIT 25 stops after 25 entries, and closed tickets are never in it.',
      },
      {
        label: 'A composite index on `(status, updated_at DESC)`',
        verdict: 'ok',
        note: 'It removes the sort and works, but it carries all 5 million rows, including the 99.7% closed ones. The partial index does the same job with roughly 15,000 entries.',
      },
      {
        label: 'An index on `(updated_at DESC)` alone',
        verdict: 'weak',
        note: 'It is ordered correctly but not filtered: the scan walks recent updates and skips closed tickets until it finds 25 open ones. If many tickets were closed recently, that walk is long.',
      },
      {
        label: 'Keep the existing `(status)` index; it already narrows the rows',
        verdict: 'weak',
        note: 'It narrows to ~15,000 rows, which is not nothing — but every refresh then sorts those rows by `updated_at`. A partial composite index, or a composite `(status, updated_at)`, removes the sort.',
      },
    ],
    why: 'When every query targets a small, well-defined slice of a big table, index only that slice. 15,000 entries fit in a few dozen pages, the index stays hot, and it is cheap to maintain. Match the ORDER BY with `updated_at` in the index so LIMIT can stop early.',
  },
  {
    id: 'expression',
    title: 'Case-insensitive login',
    facts: [
      ['Table', '`users` — 6,000,000 rows'],
      ['Data', 'emails stored as typed: `Ada@Example.com` and `ada@example.com` both exist in the format'],
      ['Query', '`SELECT * FROM users WHERE lower(email) = lower($1)` — ~150 per second'],
      ['Existing indexes', 'unique index on `(email)`; primary key on `id`'],
      ['Write rate', '~300 sign-ups per hour'],
    ],
    prompt: 'Logins do not use the unique index on `email`. Which change fits best?',
    options: [
      {
        label: 'Add a unique expression index on `(lower(email))`, and drop the plain `email` index if nothing else needs it',
        verdict: 'best',
        note: 'The index stores lowercased emails, so `lower(email) = …` becomes a direct seek. Uniqueness also stops the same address appearing in two casings. Dropping the old index avoids paying for two.',
      },
      {
        label: 'Add an `email_normalized` column, backfill it lowercased in batches, and index that',
        verdict: 'ok',
        note: 'Clean and explicit, and queries must switch to the new column. It needs a migration, a batched backfill, and dual writes for a while — where an expression index gets the same effect in one statement.',
      },
      {
        label: 'Keep the index on `email` and write `WHERE email = lower($1)`',
        verdict: 'weak',
        note: 'An index on raw email cannot serve a `lower()` comparison, and rows stored in mixed case would not match. The function on the right-hand side does not rescue the index either.',
      },
      {
        label: 'Add a function index on `lower(email)` but keep the query as `WHERE email = $1`',
        verdict: 'weak',
        note: 'The planner matches an expression index only when the query repeats the same expression. Without `lower(email)` in the WHERE clause, the new index is never used.',
      },
    ],
    why: 'A plain index on `email` stores emails exactly as typed. Comparing `lower(email)` produces a different value, so the index cannot be matched. An expression index stores `lower(email)` as its key, and the query must use the identical expression to use it.',
  },
  {
    id: 'write-heavy',
    title: 'The append-only event firehose',
    facts: [
      ['Table', '`events` — 300,000,000 rows, append-only'],
      ['Columns', '`id`, `type` (~40 values), `payload jsonb`, `created_at`'],
      ['Write rate', '~4,000 inserts per second, never updated'],
      ['Existing indexes', 'primary key on `id`, one index on `(created_at)`'],
      ['Reads', 'nightly export for the last day; occasional ad-hoc analytics by `type`'],
    ],
    prompt: 'The analytics team asks for indexes on `type` and `(created_at, type)`. What fits best?',
    options: [
      {
        label: 'Don’t add them — at 4,000 inserts per second every index is a permanent tax; keep `(created_at)` and scan one day’s slice',
        verdict: 'best',
        note: 'Two more indexes mean two more page writes and WAL records on every insert, all day. Ad-hoc type analytics can scan a day’s `created_at` range sequentially, and partitioning by day would prune even better.',
      },
      {
        label: 'Add only `(created_at, type)`, if type analytics is a daily must-be-fast report',
        verdict: 'ok',
        note: 'The one defensible addition: it serves date-range-plus-type queries from a single index. But you pay one extra index write on every insert forever, so require a real, recurring report.',
      },
      {
        label: 'Add both `type` and `(created_at, type)`',
        verdict: 'weak',
        note: 'Two extra entries per insert at 4,000 inserts per second. `type` alone has ~40 values, a poor single-column key, and the composite already covers type-filtered date ranges.',
      },
      {
        label: 'Index `payload` with GIN so analytics can query inside the JSON',
        verdict: 'weak',
        note: 'A GIN index on `jsonb` is large and expensive to maintain under 4,000 inserts per second. It is the last thing an append-only firehose wants without a measured need.',
      },
    ],
    why: 'Write amplification ≈ 1 + number of indexes. At 4,000 inserts per second, every extra index is another page write and WAL record on the hot path; two indexes roughly triple the index work. For append-only tables, keep indexes minimal and let sequential scans over a time slice handle ad-hoc analytics.',
  },
  {
    id: 'covering',
    title: 'The doctor’s day list',
    facts: [
      ['Table', '`appointments` — 12,000,000 rows'],
      ['Existing index', '`(doctor_id, scheduled_at)`'],
      ['Query', '`SELECT scheduled_at, patient_id FROM appointments WHERE doctor_id = $1 AND scheduled_at >= $2 AND scheduled_at < $3 ORDER BY scheduled_at` — ~25 rows per doctor per day, ~2,000 calls per minute'],
      ['Write rate', '~1,500 new appointments per day'],
    ],
    prompt: 'The query already uses the index, but every call still visits the heap for 25 rows. What is the smallest change that removes that work?',
    options: [
      {
        label: 'Rebuild the index as `(doctor_id, scheduled_at) INCLUDE (patient_id)`',
        verdict: 'best',
        note: 'The key columns still handle the seek, the range, and the order. `patient_id` rides along as a leaf-level payload, so the scan can be index-only with no heap fetches once pages are all-visible. Included columns are not stored in internal nodes, so they stay narrow.',
      },
      {
        label: 'Extend the key: `(doctor_id, scheduled_at, patient_id)`',
        verdict: 'ok',
        note: 'Also covering, and it works. But `patient_id` adds nothing to seeking or ordering, and now it sits in the key at every level. INCLUDE keeps the payload out of internal nodes and makes the intent clear.',
      },
      {
        label: 'Add a second index on `(doctor_id, patient_id)`',
        verdict: 'weak',
        note: 'It does not carry `scheduled_at`, so it cannot serve the range or the ORDER BY. You would still read heap pages for the dates.',
      },
      {
        label: 'Do nothing — 25 heap fetches per call is negligible',
        verdict: 'weak',
        note: 'That is about 50,000 extra heap fetches a minute, visible as “Heap Fetches” in `EXPLAIN (ANALYZE, BUFFERS)`. If the list is already fast enough, fine; but the question is what removes the work, and a covering index does.',
      },
    ],
    why: 'An index-only scan needs every column the query uses to be in the index. Here `doctor_id` and `scheduled_at` are already the key; adding `patient_id` as an INCLUDE column makes the index covering without changing its search structure. Caveat: Postgres still checks the visibility map, so recent writes can cause heap fetches until `VACUUM` catches up.',
  },
];

const reduceMotion = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

export function mountDrill(root, api = {}) {
  const total = DRILL_SCENARIOS.length;
  const answers = new Array(total).fill(null);
  let idx = 0;
  let best = Math.max(0, Math.min(total, Number(api.getBest && api.getBest()) || 0));

  root.innerHTML = `
    <header class="page-top">
      <p class="eyebrow">Practice · Decision drill</p>
      <h1 class="page-title" tabindex="-1">Index decision drill</h1>
      <p class="page-sub">Eight realistic scenarios. Pick what you would actually ship, then compare it with the model reasoning. One point for each best fit; an acceptable answer costs nothing but earns no point.</p>
      <ul class="meta-chips" aria-label="Drill facts">
        <li class="meta-chip"><span>${total} scenarios</span></li>
        <li class="meta-chip"><span>~6 min</span></li>
        <li class="meta-chip" id="drillBestChip"></li>
      </ul>
    </header>
    <div id="drillBody" class="drill-wrap"></div>`;

  const body = root.querySelector('#drillBody');
  const bestChip = root.querySelector('#drillBestChip');

  function paintBest() {
    bestChip.textContent = `Best score in this browser: ${best} / ${total}`;
  }

  function score() {
    return answers.reduce((sum, a) => sum + (a && a.verdict === 'best' ? 1 : 0), 0);
  }

  function renderScenario() {
    const s = DRILL_SCENARIOS[idx];
    const ans = answers[idx];
    const answered = !!ans;
    const doneCount = answers.filter(Boolean).length;
    const pct = Math.round(((doneCount + (answered ? 0 : 0)) / total) * 100);
    const chosen = answered ? s.options[ans.choice] : null;
    const bestIndex = s.options.findIndex((o) => o.verdict === 'best');
    const bestOpt = s.options[bestIndex];

    body.innerHTML = `
      <section class="drill-card" aria-labelledby="drillTitle">
        <div class="drill-top">
          <p class="eyebrow">Index decision drill</p>
          <span class="drill-count" id="drillCount">Scenario ${idx + 1} of ${total}</span>
        </div>
        <div class="drill-progress" role="progressbar" aria-label="Drill progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${doneCount}"><span style="width:${Math.max(4, pct)}%"></span></div>
        <h2 class="drill-title" id="drillTitle">${esc(s.title)}</h2>
        <dl class="facts">
          ${s.facts.map(([k, v]) => `<div class="fact"><dt>${esc(k)}</dt><dd>${fmt(v)}</dd></div>`).join('')}
        </dl>
        <p class="drill-q" id="drillQ">${fmt(s.prompt)}</p>
        <div class="options" role="group" aria-labelledby="drillQ">
          ${s.options.map((o, i) => {
            const letter = String.fromCharCode(65 + i);
            const v = VERDICT[o.verdict];
            if (!answered) {
              return `<button type="button" class="opt" data-opt="${i}"><span class="opt-letter" aria-hidden="true">${letter}</span><span class="opt-label">${fmt(o.label)}</span><span class="opt-verdict"></span></button>`;
            }
            const cls = ['opt', 'is-answered', 'is-locked', i === ans.choice ? 'is-chosen' : 'is-not-chosen', 'v-' + o.verdict].join(' ');
            return `<button type="button" class="${cls}" data-opt="${i}" aria-disabled="true" aria-label="${letter}: ${esc(String(o.label).replace(/\*\*/g, '').replace(/\u0060/g, ''))} — ${esc(v.label)}${i === ans.choice ? ' (your pick)' : ''}"><span class="opt-letter" aria-hidden="true">${letter}</span><span class="opt-label">${fmt(o.label)}</span><span class="opt-verdict ${v.tone}">${esc(v.label)}</span></button>`;
          }).join('')}
        </div>
        <div id="drillFeedback" aria-live="polite">
          ${answered ? `
          <div class="feedback">
            <p class="verdict-line"><span class="verdict-pill ${VERDICT[chosen.verdict].tone}">Your pick: ${esc(VERDICT[chosen.verdict].label)}</span><span>${chosen.verdict === 'best' ? 'That is the best fit.' : chosen.verdict === 'ok' ? 'Workable — there is a sharper option.' : 'That choice costs more than it returns.'}</span></p>
            <p class="verdict-note">${fmt(chosen.note)}</p>
            ${chosen.verdict !== 'best' ? `<p class="verdict-note"><strong>Best fit — ${esc(String(bestOpt.label).replace(/\*\*/g, '').replace(/\u0060/g, ''))}:</strong> ${fmt(bestOpt.note)}</p>` : ''}
            <p class="why"><b>Why</b>${fmt(s.why)}</p>
          </div>` : ''}
        </div>
        <div class="drill-actions">
          <button type="button" class="btn btn-ghost" id="drillPrev" ${idx === 0 ? 'disabled' : ''}><span aria-hidden="true">←</span> Previous</button>
          <span class="spacer"></span>
          <button type="button" class="btn btn-primary" id="drillNext" ${answered ? '' : 'disabled'}>${idx === total - 1 ? 'See result <span aria-hidden="true">→</span>' : 'Next scenario <span aria-hidden="true">→</span>'}</button>
        </div>
      </section>`;

    // wiring
    body.querySelectorAll('.opt[data-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (answers[idx]) return;
        const choice = Number(btn.dataset.opt);
        const opt = s.options[choice];
        answers[idx] = { choice, verdict: opt.verdict };
        renderScenario();
        const next = body.querySelector('#drillNext');
        const fb = body.querySelector('.feedback');
        if (fb && fb.scrollIntoView) { try { fb.scrollIntoView({ block: 'nearest', behavior: reduceMotion() ? 'auto' : 'smooth' }); } catch { /* ignore */ } }
        if (next) { try { next.focus({ preventScroll: true }); } catch { /* ignore */ } }
      });
    });
    const prev = body.querySelector('#drillPrev');
    if (prev) prev.addEventListener('click', () => { if (idx > 0) { idx--; renderScenario(); } });
    const next = body.querySelector('#drillNext');
    if (next) next.addEventListener('click', () => {
      if (!answers[idx]) return;
      if (idx === total - 1) { finish(); return; }
      idx++;
      renderScenario();
      window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
    });
    paintBest();
  }

  function headline(s) {
    if (s >= 7) return 'You think in pages and write costs.';
    if (s >= 5) return 'Solid instincts, a couple of close calls.';
    if (s >= 3) return 'The arithmetic is starting to click.';
    return 'Worth another pass through Lesson 5.';
  }

  function finish() {
    const s = score();
    best = Math.max(best, s);
    if (api.setBest) { try { best = Math.max(best, Number(api.setBest(s)) || 0); } catch (err) { console.error(err); } }
    renderEnd(s);
    paintBest();
  }

  function renderEnd(s) {
    const scoreNow = typeof s === 'number' ? s : score();
    body.innerHTML = `
      <section class="drill-card drill-end" aria-labelledby="drillEndTitle">
        <p class="eyebrow">Drill complete</p>
        <p class="drill-score" aria-label="Score: ${scoreNow} out of ${total}">${scoreNow}<small> / ${total}</small></p>
        <h2 id="drillEndTitle" tabindex="-1">${esc(headline(scoreNow))}</h2>
        <p>You picked the best fit in ${scoreNow} of ${total} scenarios.${scoreNow < total ? ' The review below shows where a sharper option existed.' : ' Every call matched the model reasoning.'}</p>
        <p class="drill-best-line">Best score in this browser: <strong>${best} / ${total}</strong></p>
        <ul class="drill-review" aria-label="Scenario review">
          ${DRILL_SCENARIOS.map((sc, i) => {
            const a = answers[i];
            const v = a ? VERDICT[a.verdict] : { label: 'No answer', tone: 'tone-neutral' };
            const mark = a && a.verdict === 'best' ? '✓' : a && a.verdict === 'ok' ? '~' : '✗';
            return `<li><span class="rv-mark ${v.tone}" aria-hidden="true">${mark}</span><span><strong>${esc(sc.title)}</strong> — ${esc(v.label)}</span></li>`;
          }).join('')}
        </ul>
        <div class="drill-end-actions">
          <button type="button" class="btn btn-primary" id="drillAgain">Try again</button>
          <button type="button" class="btn btn-soft" id="drillReview">Review answers</button>
          <a class="btn btn-soft" href="#/lesson/index-when">Review Lesson 5: When to Add an Index</a>
        </div>
      </section>`;

    const again = body.querySelector('#drillAgain');
    if (again) again.addEventListener('click', () => {
      answers.fill(null);
      idx = 0;
      renderScenario();
      window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' });
      const first = body.querySelector('.opt');
      if (first) { try { first.focus({ preventScroll: true }); } catch { /* ignore */ } }
    });
    const review = body.querySelector('#drillReview');
    if (review) review.addEventListener('click', () => { idx = 0; renderScenario(); window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); });
    const title = body.querySelector('#drillEndTitle');
    if (title) { try { title.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }

  renderScenario();

  return function cleanup() { /* nothing to tear down: no timers or global listeners */ };
}
