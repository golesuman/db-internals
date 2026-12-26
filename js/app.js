// js/app.js — shell, router, lesson player, stage diff engine, search, theme, drawer.
import { LESSONS, MODULES, getLesson, lessonPosition, buildSearchIndex, searchIndex } from './lessons.js';
import { renderView, isFramed, esc } from './views.js';
import { mountPlayground } from './playground.js';
import { mountDrill } from './drill.js';

const PROGRESS_KEY = 'dbi:progress:v1';
const THEME_KEY = 'dbi:theme';
const AUTOPLAY_MS = 7000;
const SEARCH_INDEX = buildSearchIndex();
const SEARCH_MAX = 40;

const ICON_PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6L19 12z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="5" width="3.6" height="14" rx="1"/><rect x="13.4" y="5" width="3.6" height="14" rx="1"/></svg>';
const ICON_FS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const ICON_CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

const els = {};
const state = {
  progress: loadProgress(),
  route: { type: 'home' },
  lesson: null,
  stepIndex: 0,
  playing: false,
  playTimer: null,
  viewMap: new Map(),
  cleanup: null,
  drawerOpen: false,
  searchOpen: false,
  searchHits: [],
  searchSelection: 0,
  searchReturnFocus: null,
  pendingFocus: null,
  fauxFs: null,
};

function prefersReducedMotion() {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
}

// ---------------------------------------------------------------------------
// persistence (every access guarded; safe defaults on any failure)

function loadProgress() {
  const base = { completed: [], last: null, drillBest: 0 };
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    if (!raw) return base;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return base;
    const completed = Array.isArray(data.completed)
      ? [...new Set(data.completed.filter((id) => typeof id === 'string' && getLesson(id)))]
      : [];
    let last = null;
    if (data.last && typeof data.last === 'object' && typeof data.last.lesson === 'string' && getLesson(data.last.lesson)) {
      const lesson = getLesson(data.last.lesson);
      last = { lesson: lesson.id, step: clamp(parseInt(data.last.step, 10) || 1, 1, lesson.steps.length) };
    }
    const drillBest = Number.isFinite(Number(data.drillBest)) ? clamp(Math.round(Number(data.drillBest)), 0, 8) : 0;
    return { completed, last, drillBest };
  } catch {
    return base;
  }
}

function saveProgress() {
  try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(state.progress)); } catch { /* storage may be unavailable or full */ }
}

function getStoredTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'light' || t === 'dark' ? t : null;
  } catch { return null; }
}

function currentTheme() {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme, opts = {}) {
  const t = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t);
  if (opts.persist) {
    try { localStorage.setItem(THEME_KEY, t); } catch { /* ignore */ }
  }
  const btn = els.themeBtn;
  if (btn) {
    const label = t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#0e1013' : '#fbfbfc');
  if (opts.announce) live(t === 'dark' ? 'Dark theme on' : 'Light theme on');
}

function toggleTheme() {
  applyTheme(currentTheme() === 'dark' ? 'light' : 'dark', { persist: true, announce: true });
}

function live(msg) {
  if (!els.live) return;
  els.live.textContent = '';
  window.setTimeout(() => { if (els.live) els.live.textContent = msg; }, 30);
}

// ---------------------------------------------------------------------------
// inline formatter: escape first, then backticks and **bold**

function formatInline(text) {
  return esc(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

// ---------------------------------------------------------------------------
// sidebar

const sideIcons = {
  playground: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="3" width="7" height="4.5" rx="1.2"/><rect x="2.5" y="16.5" width="7" height="4.5" rx="1.2"/><rect x="14.5" y="16.5" width="7" height="4.5" rx="1.2"/><path d="M12 7.5V12M6 16.5V12h12v4.5"/></svg>',
  drill: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5l1.8 1.8L8.8 5M4 12.5l1.8 1.8 3-3.3M4 18.5l1.8 1.8 3-3.3M12.5 6.5H20M12.5 12.5H20M12.5 18.5H20"/></svg>',
};

function buildSidebar() {
  const total = LESSONS.length;
  const groups = MODULES.map((mod) => {
    const items = mod.lessons.map((lid) => {
      const lesson = getLesson(lid);
      const num = String(LESSONS.indexOf(lesson) + 1).padStart(2, '0');
      return `<li><a class="side-link" href="#/lesson/${lesson.id}" data-lesson="${lesson.id}"><span class="side-num" aria-hidden="true">${num}</span><span class="side-name">${esc(lesson.title)}</span><span class="side-check" aria-hidden="true">✓</span></a></li>`;
    }).join('');
    return `<section class="side-group" aria-labelledby="side-mod-${mod.id}"><h2 class="side-group-title" id="side-mod-${mod.id}"><span class="side-mod-index">Module ${mod.index}</span><span class="side-mod-name">${esc(mod.name)}</span></h2><ol class="side-list">${items}</ol></section>`;
  }).join('');

  els.sidebar.innerHTML = `
    <div class="side-mobile-head">
      <span class="side-mobile-title">Course</span>
      <button type="button" class="icon-btn" id="drawerClose" aria-label="Close course menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button>
    </div>
    <div class="side-head">
      <div class="side-title-row"><span class="side-head-title" id="sideHeadTitle">Course</span><span class="side-count" id="sideCount">0 of ${total} complete</span></div>
      <div class="progress" role="progressbar" id="sideProgress" aria-label="Course progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="0"><span class="progress-fill" id="sideProgressFill"></span></div>
    </div>
    <nav class="side-nav" aria-label="Lessons">${groups}</nav>
    <div class="side-practice">
      <h2 class="side-group-title"><span class="side-mod-name">Practice</span></h2>
      <a class="practice-link practice-playground" href="#/playground/btree" data-page="playground">
        <span class="practice-ico">${sideIcons.playground}</span>
        <span class="practice-txt"><span class="practice-name">B+ tree playground</span><span class="practice-sub">Insert keys, trigger splits, search</span></span>
        <span class="practice-arrow" aria-hidden="true">→</span>
      </a>
      <a class="practice-link practice-drill" href="#/drill/index" data-page="drill">
        <span class="practice-ico">${sideIcons.drill}</span>
        <span class="practice-txt"><span class="practice-name">Index decision drill</span><span class="practice-sub">8 scenarios: index it or not?</span></span>
        <span class="practice-arrow" aria-hidden="true">→</span>
      </a>
    </div>
    <div class="side-foot">
      <button type="button" class="link-btn" id="resetBtn">Reset progress</button>
      <p class="side-foot-note">Visual explanations only — nothing runs SQL. Progress lives in this browser.</p>
    </div>`;

  const close = $('#drawerClose', els.sidebar);
  if (close) close.addEventListener('click', () => closeDrawer());
  const reset = $('#resetBtn', els.sidebar);
  if (reset) reset.addEventListener('click', resetProgress);
  els.sidebar.addEventListener('click', (e) => {
    const a = e.target.closest ? e.target.closest('a[href^="#/"]') : null;
    if (!a) return;
    const href = a.getAttribute('href');
    if (state.drawerOpen) closeDrawer({ restoreFocus: false });
    if (href === location.hash || (href === '#/lesson/' + (state.lesson && state.lesson.id) && state.route.type === 'lesson' && state.stepIndex === 0)) {
      e.preventDefault();
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  });
}

function refreshSidebar() {
  const done = state.progress.completed.length;
  const total = LESSONS.length;
  const count = $('#sideCount', els.sidebar);
  if (count) count.textContent = `${done} of ${total} complete`;
  const bar = $('#sideProgress', els.sidebar);
  if (bar) bar.setAttribute('aria-valuenow', String(done));
  const fill = $('#sideProgressFill', els.sidebar);
  if (fill) fill.style.width = `${Math.round((done / total) * 100)}%`;
  const activeLesson = state.route.type === 'lesson' ? state.route.lessonId : null;
  $$('.side-link', els.sidebar).forEach((a) => {
    const id = a.dataset.lesson;
    a.classList.toggle('is-done', state.progress.completed.includes(id));
    if (id === activeLesson) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    const lesson = getLesson(id);
    if (lesson) a.setAttribute('aria-label', `${lesson.title}${state.progress.completed.includes(id) ? ' — completed' : ''}`);
  });
  $$('.practice-link', els.sidebar).forEach((a) => {
    if (a.dataset.page === state.route.type) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

function resetProgress() {
  const ok = window.confirm('Reset progress? This clears completed lessons, your last position, and the drill best score in this browser.');
  if (!ok) return;
  state.progress = { completed: [], last: null, drillBest: 0 };
  saveProgress();
  refreshSidebar();
  refreshCompleteButton();
  live('Progress reset');
}

// ---------------------------------------------------------------------------
// drawer (mobile sidebar)

function openDrawer() {
  if (window.innerWidth >= 1024) return;
  state.drawerOpen = true;
  els.sidebar.classList.add('is-open');
  els.backdrop.hidden = false;
  els.menuBtn.setAttribute('aria-expanded', 'true');
  els.menuBtn.setAttribute('aria-label', 'Close course menu');
  document.body.classList.add('drawer-open');
  // Focus once the drawer is actually visible (visibility transitions with the transform).
  window.setTimeout(() => {
    if (!state.drawerOpen) return;
    try { els.sidebar.focus({ preventScroll: true }); } catch { /* ignore */ }
  }, 40);
}

function closeDrawer(opts = {}) {
  const wasOpen = state.drawerOpen;
  state.drawerOpen = false;
  els.sidebar.classList.remove('is-open');
  els.backdrop.hidden = true;
  els.menuBtn.setAttribute('aria-expanded', 'false');
  els.menuBtn.setAttribute('aria-label', 'Open course menu');
  document.body.classList.remove('drawer-open');
  if (wasOpen && opts.restoreFocus !== false) els.menuBtn.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// routing

function decodePart(p) {
  try { return decodeURIComponent(p); } catch { return p; }
}

function parseHash(hash) {
  let raw = String(hash || '');
  if (raw.startsWith('#')) raw = raw.slice(1);
  raw = raw.replace(/^\/+/, '').replace(/\/+$/, '');
  if (raw === '') return { type: 'home' };
  const parts = raw.split('/').map(decodePart);
  if (parts[0] === 'lesson' && parts.length >= 2 && parts.length <= 3) {
    const lesson = getLesson(parts[1]);
    if (!lesson) return { type: 'notfound', what: parts[1], message: 'That lesson does not exist.' };
    let step = parts.length === 3 ? parseInt(parts[2], 10) : 1;
    if (!Number.isFinite(step)) step = 1;
    step = clamp(step, 1, lesson.steps.length);
    return { type: 'lesson', lessonId: lesson.id, step };
  }
  if (parts.length === 2 && parts[0] === 'playground' && parts[1] === 'btree') return { type: 'playground' };
  if (parts.length === 2 && parts[0] === 'drill' && parts[1] === 'index') return { type: 'drill' };
  return { type: 'notfound', what: parts.join('/'), message: 'There is no page at that address.' };
}

function canonicalHash(route) {
  if (route.type === 'lesson') return `#/lesson/${route.lessonId}/${route.step}`;
  if (route.type === 'playground') return '#/playground/btree';
  if (route.type === 'drill') return '#/drill/index';
  return null;
}

function defaultLessonRoute() {
  const last = state.progress.last;
  if (last) {
    const lesson = getLesson(last.lesson);
    if (lesson) return { type: 'lesson', lessonId: lesson.id, step: clamp(last.step || 1, 1, lesson.steps.length) };
  }
  return { type: 'lesson', lessonId: LESSONS[0].id, step: 1 };
}

function onHashChange() {
  applyRoute(parseHash(location.hash), { scroll: true });
}

function navigate(href, opts = {}) {
  if (opts.focus) state.pendingFocus = opts.focus;
  if (location.hash === href) onHashChange();
  else location.hash = href;
}

function applyRoute(route, opts = {}) {
  stopAutoplay();
  closeDrawer({ restoreFocus: false });
  if (state.cleanup) {
    try { state.cleanup(); } catch (err) { console.error(err); }
    state.cleanup = null;
  }
  state.route = route;
  const root = els.view;

  if (route.type === 'lesson') {
    const lesson = getLesson(route.lessonId);
    const sameLesson = state.lesson && state.lesson.id === lesson.id && $('#stepTitle');
    if (!sameLesson) {
      renderLessonPage(lesson, route.step);
      if (opts.scroll !== false) window.scrollTo(0, 0);
    } else {
      setStep(route.step - 1, { skipHistory: true });
      if (opts.scroll) window.scrollTo(0, 0);
    }
    const canon = canonicalHash(route);
    if (canon && location.hash !== canon) { try { history.replaceState(null, '', canon); } catch { /* ignore */ } }
    document.title = `${lesson.title} · DB Internals`;
  } else if (route.type === 'playground') {
    state.lesson = null;
    state.viewMap = new Map();
    const holder = document.createElement('div');
    holder.className = 'page';
    root.innerHTML = '';
    root.appendChild(holder);
    state.cleanup = mountPlayground(holder);
    document.title = 'B+ tree playground · DB Internals';
    if (opts.scroll !== false) window.scrollTo(0, 0);
  } else if (route.type === 'drill') {
    state.lesson = null;
    state.viewMap = new Map();
    const holder = document.createElement('div');
    holder.className = 'page';
    root.innerHTML = '';
    root.appendChild(holder);
    state.cleanup = mountDrill(holder, {
      getBest: () => state.progress.drillBest,
      setBest: (score) => {
        const best = Math.max(state.progress.drillBest || 0, score || 0);
        if (best !== state.progress.drillBest) { state.progress.drillBest = best; saveProgress(); }
        return state.progress.drillBest;
      },
      onNavigate: (href) => navigate(href, { focus: '#lessonTitle' }),
    });
    document.title = 'Index decision drill · DB Internals';
    if (opts.scroll !== false) window.scrollTo(0, 0);
  } else {
    state.lesson = null;
    state.viewMap = new Map();
    renderNotFound(route);
    document.title = 'Page not found · DB Internals';
  }

  refreshSidebar();
  if (state.pendingFocus) {
    const sel = state.pendingFocus;
    state.pendingFocus = null;
    const target = $(sel) || els.main;
    if (target) { try { target.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
}

function renderNotFound(route) {
  els.view.innerHTML = `
    <section class="notfound" aria-labelledby="nfTitle">
      <div class="notfound-badge" aria-hidden="true">?</div>
      <p class="eyebrow">Off the shelf</p>
      <h1 id="nfTitle" tabindex="-1">That page is not in the course</h1>
      <p>${esc(route.message || 'There is no page at that address.')} The link may be old, or the address has a typo. The address was <code id="nfWhat"></code>.</p>
      <div class="notfound-actions">
        <a class="btn btn-primary" href="#/lesson/${LESSONS[0].id}/1">Start with lesson 1</a>
        <a class="btn btn-soft" href="#/playground/btree">B+ tree playground</a>
        <a class="btn btn-soft" href="#/drill/index">Index decision drill</a>
      </div>
    </section>`;
  const what = $('#nfWhat');
  if (what) what.textContent = '#' + String(route.what || '').slice(0, 80);
}

// ---------------------------------------------------------------------------
// stage diff engine

function mountStage(views, opts = {}) {
  const container = $('#stageViews');
  if (!container) return;
  const prev = state.viewMap || new Map();
  const next = new Map();
  const animate = !opts.initial && !prefersReducedMotion();
  const keys = views.map((v, i) => v.id || `${v.kind}-${i}`);

  views.forEach((view, i) => {
    const key = keys[i];
    const framed = isFramed(view.kind);
    const cls = `view view-${view.kind} span-${view.span || 'full'}${framed ? ' is-framed' : ''}`;
    let entry = prev.get(key);
    if (entry && entry.kind !== view.kind) { entry.el.remove(); entry = null; }
    if (!entry) {
      const node = document.createElement('div');
      node.className = cls;
      node.dataset.viewKey = key;
      node.dataset.kind = view.kind;
      node.innerHTML = renderView(view);
      if (animate) node.classList.add('is-entering');
      container.appendChild(node);
      entry = { el: node, kind: view.kind };
    } else {
      const node = entry.el;
      node.className = cls;
      node.innerHTML = renderView(view);
      if (animate) {
        node.classList.remove('is-updating');
        void node.offsetWidth;
        node.classList.add('is-updating');
      }
    }
    next.set(key, entry);
  });

  for (const [key, entry] of prev) {
    if (!next.has(key)) entry.el.remove();
  }
  // keep DOM order aligned with the data order
  views.forEach((view, i) => {
    const node = next.get(keys[i]).el;
    if (container.children[i] !== node) container.insertBefore(node, container.children[i] || null);
  });
  state.viewMap = next;
  if (animate) {
    window.setTimeout(() => {
      next.forEach((entry) => entry.el.classList.remove('is-entering', 'is-updating'));
    }, 260);
  }
}

// ---------------------------------------------------------------------------
// lesson page

function renderLessonPage(lesson, step) {
  stopAutoplay();
  state.lesson = lesson;
  state.stepIndex = step - 1;
  state.viewMap = new Map();
  const pos = lessonPosition(lesson);
  const n = lesson.steps.length;
  const idx = LESSONS.indexOf(lesson);
  const prevLesson = LESSONS[idx - 1] || null;
  const nextLesson = LESSONS[idx + 1] || null;
  const isLast = idx === LESSONS.length - 1;
  const engineNotes = Array.isArray(lesson.engineNotes) ? lesson.engineNotes : [];
  const engineNotesHtml = engineNotes.length ? `
      <section class="engine-notes" aria-labelledby="engineNotesTitle">
        <div class="engine-notes-head">
          <h2 id="engineNotesTitle">Engine notes</h2>
          <span class="engine-notes-sub">Where this idea lives in real engines — the concept above is the part that transfers.</span>
        </div>
        <ul class="engine-notes-grid">
          ${engineNotes.map((note) => `<li class="engine-note"><span class="engine-name">${esc(note.engine)}</span><p>${formatInline(note.note)}</p></li>`).join('')}
        </ul>
      </section>` : '';

  els.view.innerHTML = `
    <article class="lesson" data-lesson="${esc(lesson.id)}" aria-labelledby="lessonTitle">
      <header class="lesson-head">
        <p class="eyebrow lesson-eyebrow">Module ${pos.module.index} · ${esc(pos.module.name)} <span class="eyebrow-sep" aria-hidden="true">—</span> Lesson ${pos.indexInModule} of ${pos.countInModule}</p>
        <h1 class="lesson-title" id="lessonTitle" tabindex="-1">${esc(lesson.title)}</h1>
        <p class="lesson-sub">${esc(lesson.subtitle)}</p>
        <ul class="meta-chips" aria-label="Lesson facts">
          <li class="meta-chip">${ICON_CLOCK}<span>${lesson.minutes} min</span></li>
          <li class="meta-chip"><span>${n} steps</span></li>
          <li class="meta-chip meta-level" data-level="${esc(lesson.level)}"><span>${esc(lesson.level)}</span></li>
        </ul>
      </header>

      <div class="player">
        <section class="stage-card" id="stageCard" aria-label="Lesson visualization">
          <div class="stage-toolbar">
            <span class="stage-tag"><span class="stage-dot" aria-hidden="true"></span>Visualization</span>
            <div class="stage-tools">
              <button type="button" class="tool-btn" id="playBtn" aria-pressed="false" aria-label="Play steps automatically"><span class="tool-ico" aria-hidden="true">${ICON_PLAY}</span><span class="tool-txt">Play</span></button>
              <button type="button" class="tool-btn" id="fsBtn" aria-pressed="false" aria-label="Enter fullscreen"><span class="tool-ico" aria-hidden="true">${ICON_FS}</span><span class="tool-txt">Fullscreen</span></button>
            </div>
          </div>
          <div class="play-bar" aria-hidden="true"><i></i></div>
          <div class="stage" id="stage" role="img" aria-label="">
            <div class="stage-views" id="stageViews"></div>
          </div>
          <div class="step-strip">
            <span class="strip-label">In this lesson</span>
            <ol class="step-strip-list" id="stepStrip">
              ${lesson.steps.map((s, k) => `<li><button type="button" class="step-pill" data-step="${k}" aria-label="Step ${k + 1} of ${n}: ${esc(s.title)}"><span class="pill-num" aria-hidden="true">${k + 1}</span><span class="pill-lbl">${esc(s.short)}</span></button></li>`).join('')}
            </ol>
          </div>
        </section>

        <aside class="step-panel" aria-label="Step explanation">
          <p class="eyebrow step-eyebrow" id="stepEyebrow">Step 1 of ${n}</p>
          <h2 class="step-title" id="stepTitle"></h2>
          <div class="step-body" id="stepBody"></div>
          <div class="callout callout-tradeoff" id="stepCallout"></div>
          <div class="callout callout-remember" id="stepRemember" hidden></div>
          <div class="step-nav">
            <button type="button" class="btn btn-ghost" id="prevBtn"><span aria-hidden="true">←</span> Back</button>
            <button type="button" class="btn btn-primary" id="nextBtn">Next <span aria-hidden="true">→</span></button>
          </div>
          <p class="kbd-hint"><kbd>←</kbd> <kbd>→</kbd> <span>move between steps</span></p>
          <div class="learn">
            <h3>You’ll learn</h3>
            <ul>${lesson.learn.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
          </div>
        </aside>
      </div>
      ${engineNotesHtml}

      <section class="takeaways" id="takeaways" tabindex="-1" aria-labelledby="takeawaysTitle">
        <h2 class="sec-title" id="takeawaysTitle">Key takeaways</h2>
        <ul class="takeaway-list">
          ${lesson.takeaways.map((t, k) => `<li><span class="tk-num" aria-hidden="true">${k + 1}</span><p>${esc(t)}</p></li>`).join('')}
        </ul>
      </section>

      <section class="selfcheck" aria-labelledby="quizTitle">
        <h2 class="sec-title" id="quizTitle">Check yourself</h2>
        <div class="quiz-card">
          <p class="quiz-q">${formatInline(lesson.quiz.q)}</p>
          <details class="quiz-answer">
            <summary>Show model answer</summary>
            <p>${formatInline(lesson.quiz.a)}</p>
          </details>
        </div>
      </section>

      <section class="completion" aria-label="Lesson progress and navigation">
        <div class="complete-row">
          <button type="button" class="btn btn-complete" id="completeBtn" aria-pressed="false"><span class="complete-box" aria-hidden="true"></span><span class="complete-txt">Mark lesson complete</span></button>
          <span class="complete-hint">Saved in this browser only.</span>
        </div>
        <nav class="lesson-pager" aria-label="Lesson navigation">
          ${prevLesson
            ? `<a class="pager-link pager-prev" href="#/lesson/${prevLesson.id}"><span class="pager-dir">← Previous lesson</span><span class="pager-title">${esc(prevLesson.title)}</span></a>`
            : '<span class="pager-spacer"></span>'}
          ${nextLesson
            ? `<a class="pager-link pager-next" href="#/lesson/${nextLesson.id}"><span class="pager-dir">Next lesson →</span><span class="pager-title">${esc(nextLesson.title)}</span></a>`
            : `<div class="pager-link pager-next pager-practice"><span class="pager-dir">Keep practising</span><span class="pager-practice-links"><a href="#/drill/index">Index decision drill</a> <span aria-hidden="true">·</span> <a href="#/playground/btree">B+ tree playground</a></span></div>`}
        </nav>
      </section>
    </article>`;

  // events
  const strip = $('#stepStrip');
  if (strip) strip.addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('.step-pill') : null;
    if (!btn) return;
    setStep(parseInt(btn.dataset.step, 10) || 0);
  });
  const prev = $('#prevBtn');
  if (prev) prev.addEventListener('click', goPrev);
  const next = $('#nextBtn');
  if (next) next.addEventListener('click', () => {
    if (next.dataset.action === 'finish') finishLesson(); else goNext();
  });
  const play = $('#playBtn');
  if (play) play.addEventListener('click', togglePlay);
  const fs = $('#fsBtn');
  if (fs) fs.addEventListener('click', () => toggleFullscreen($('#stageCard')));
  const complete = $('#completeBtn');
  if (complete) complete.addEventListener('click', () => toggleComplete());

  refreshCompleteButton();
  setStep(state.stepIndex, { initial: true, skipHistory: true });
}

function setStep(index, opts = {}) {
  const lesson = state.lesson;
  if (!lesson) return;
  const n = lesson.steps.length;
  const i = clamp(index, 0, n - 1);
  state.stepIndex = i;
  const step = lesson.steps[i];
  const title = $('#stepTitle');
  if (!title) return;

  const eyebrow = $('#stepEyebrow');
  if (eyebrow) eyebrow.textContent = `Step ${i + 1} of ${n}`;
  title.textContent = step.title;
  const body = $('#stepBody');
  if (body) body.innerHTML = formatInline(step.body);
  const callout = $('#stepCallout');
  if (callout) callout.innerHTML = `<span class="callout-label">Trade-off</span><p>${formatInline(step.takeaway)}</p>`;
  const remember = $('#stepRemember');
  if (remember) {
    if (step.remember) {
      remember.hidden = false;
      remember.innerHTML = `<span class="callout-label">Remember</span><p>${formatInline(step.remember)}</p>`;
    } else {
      remember.hidden = true;
      remember.innerHTML = '';
    }
  }

  const stage = $('#stage');
  if (stage) stage.setAttribute('aria-label', `${lesson.diagramLabel}. Step ${i + 1} of ${n}: ${step.title}`);
  live(`Step ${i + 1} of ${n}: ${step.title}`);

  const prevBtn = $('#prevBtn');
  if (prevBtn) prevBtn.disabled = i === 0;
  const nextBtn = $('#nextBtn');
  const last = i === n - 1;
  if (nextBtn) {
    nextBtn.dataset.action = last ? 'finish' : 'next';
    nextBtn.innerHTML = last ? 'Finish lesson <span aria-hidden="true">↓</span>' : 'Next <span aria-hidden="true">→</span>';
    nextBtn.setAttribute('aria-label', last ? 'Finish lesson and jump to key takeaways' : 'Next step');
  }

  const pills = $$('.step-pill', els.view);
  pills.forEach((b, k) => {
    b.classList.toggle('is-current', k === i);
    b.classList.toggle('is-done', k < i);
    if (k === i) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  });
  const cur = pills[i];
  const list = $('#stepStrip');
  if (cur && list) {
    // Scroll the strip only when the current pill is clipped (keep earlier pills in view when they fit).
    const listBox = list.getBoundingClientRect();
    const curBox = cur.getBoundingClientRect();
    const pad = 6;
    let target = null;
    if (curBox.left < listBox.left + pad) target = list.scrollLeft + (curBox.left - listBox.left) - pad;
    else if (curBox.right > listBox.right - pad) target = list.scrollLeft + (curBox.right - listBox.right) + pad;
    if (target !== null) {
      target = Math.max(0, target);
      try { if (typeof list.scrollTo === 'function') list.scrollTo({ left: target, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); else list.scrollLeft = target; } catch { list.scrollLeft = target; }
    }
  }

  mountStage(step.views, { initial: !!opts.initial });

  state.progress.last = { lesson: lesson.id, step: i + 1 };
  saveProgress();
  if (!opts.skipHistory) {
    try { history.replaceState(null, '', `#/lesson/${lesson.id}/${i + 1}`); } catch { /* ignore */ }
  }

  if (opts.fromAutoplay) {
    if (i >= n - 1) { setPlaying(false); }
    else {
      const card = $('#stageCard');
      if (card) { card.classList.remove('is-playing'); void card.offsetWidth; card.classList.add('is-playing'); }
      scheduleAutoplay();
    }
  } else if (state.playing) {
    setPlaying(false); // manual navigation pauses autoplay
  }
}

function goPrev() {
  if (state.stepIndex > 0) setStep(state.stepIndex - 1);
}

function goNext() {
  if (!state.lesson) return;
  if (state.stepIndex < state.lesson.steps.length - 1) setStep(state.stepIndex + 1);
  else finishLesson();
}

function finishLesson() {
  const t = $('#takeaways');
  if (!t) return;
  try { t.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' }); } catch { t.scrollIntoView(); }
  try { t.focus({ preventScroll: true }); } catch { /* ignore */ }
}

// autoplay ------------------------------------------------------------------

function togglePlay() {
  if (!state.lesson) return;
  if (state.playing) { setPlaying(false); return; }
  if (state.stepIndex >= state.lesson.steps.length - 1) setStep(0);
  setPlaying(true);
  live('Autoplay on. Press the button again to pause.');
}

function setPlaying(on) {
  state.playing = !!(on && state.lesson);
  window.clearTimeout(state.playTimer);
  state.playTimer = null;
  const card = $('#stageCard');
  const btn = $('#playBtn');
  if (card) card.classList.toggle('is-playing', state.playing);
  if (btn) {
    btn.classList.toggle('is-playing', state.playing);
    btn.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
    btn.setAttribute('aria-label', state.playing ? 'Pause autoplay' : 'Play steps automatically');
    const ico = btn.querySelector('.tool-ico');
    const txt = btn.querySelector('.tool-txt');
    if (ico) ico.innerHTML = state.playing ? ICON_PAUSE : ICON_PLAY;
    if (txt) txt.textContent = state.playing ? 'Pause' : 'Play';
  }
  if (state.playing) {
    if (card) { card.classList.remove('is-playing'); void card.offsetWidth; card.classList.add('is-playing'); }
    scheduleAutoplay();
  }
}

function scheduleAutoplay() {
  window.clearTimeout(state.playTimer);
  if (!state.playing) return;
  state.playTimer = window.setTimeout(() => {
    state.playTimer = null;
    if (!state.playing || !state.lesson) return;
    if (state.stepIndex >= state.lesson.steps.length - 1) { setPlaying(false); return; }
    setStep(state.stepIndex + 1, { fromAutoplay: true });
  }, AUTOPLAY_MS);
}

function stopAutoplay() {
  state.playing = false;
  window.clearTimeout(state.playTimer);
  state.playTimer = null;
}

// fullscreen ----------------------------------------------------------------

function syncFsButton() {
  const card = $('#stageCard');
  const btn = $('#fsBtn');
  if (!card || !btn) return;
  const real = document.fullscreenElement === card;
  const faux = card.classList.contains('is-faux-fs');
  const on = real || faux;
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  btn.setAttribute('aria-label', on ? 'Exit fullscreen' : 'Enter fullscreen');
  const txt = btn.querySelector('.tool-txt');
  if (txt) txt.textContent = on ? 'Exit' : 'Fullscreen';
}

function setFauxFs(card, on) {
  if (!card) return;
  if (on) {
    card.classList.add('is-faux-fs');
    state.fauxFs = card;
    // move focus into the enlarged card so Esc and Tab behave
    const btn = $('#fsBtn');
    if (btn) btn.focus({ preventScroll: true });
  } else {
    card.classList.remove('is-faux-fs');
    state.fauxFs = null;
    const btn = $('#fsBtn');
    if (btn) btn.focus({ preventScroll: true });
  }
  syncFsButton();
}

function toggleFullscreen(card) {
  if (!card) return;
  if (card.classList.contains('is-faux-fs')) { setFauxFs(card, false); return; }
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
  if (fsEl) {
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (exit) { try { Promise.resolve(exit.call(document)).catch(() => {}); } catch { /* ignore */ } }
    return;
  }
  const req = card.requestFullscreen || card.webkitRequestFullscreen;
  if (req) {
    try {
      Promise.resolve(req.call(card)).catch(() => setFauxFs(card, true));
    } catch { setFauxFs(card, true); }
  } else {
    setFauxFs(card, true);
  }
}

function onFullscreenChange() {
  const card = $('#stageCard');
  if (!card) return;
  const real = document.fullscreenElement === card;
  card.classList.toggle('is-fs', real);
  if (real && card.classList.contains('is-faux-fs')) { card.classList.remove('is-faux-fs'); state.fauxFs = null; }
  syncFsButton();
}

// completion ----------------------------------------------------------------

function refreshCompleteButton() {
  const btn = $('#completeBtn');
  if (!btn || !state.lesson) return;
  const done = state.progress.completed.includes(state.lesson.id);
  btn.classList.toggle('is-done', done);
  btn.setAttribute('aria-pressed', done ? 'true' : 'false');
  btn.setAttribute('aria-label', done ? 'Lesson complete. Activate to mark it not complete.' : 'Mark lesson complete');
  const txt = btn.querySelector('.complete-txt');
  if (txt) txt.textContent = done ? 'Lesson complete' : 'Mark lesson complete';
}

function toggleComplete() {
  if (!state.lesson) return;
  const id = state.lesson.id;
  const i = state.progress.completed.indexOf(id);
  const done = i === -1;
  if (done) state.progress.completed.push(id); else state.progress.completed.splice(i, 1);
  saveProgress();
  refreshCompleteButton();
  refreshSidebar();
  live(done ? `Lesson marked complete: ${state.lesson.title}` : `Lesson marked not complete: ${state.lesson.title}`);
}

// ---------------------------------------------------------------------------
// search overlay

function openSearch() {
  if (state.searchOpen) return;
  if (state.drawerOpen) closeDrawer({ restoreFocus: false });
  state.searchOpen = true;
  state.searchReturnFocus = document.activeElement && document.activeElement.focus ? document.activeElement : els.searchBtn;
  els.searchOverlay.hidden = false;
  document.body.classList.add('search-open');
  els.searchBtn.setAttribute('aria-expanded', 'true');
  els.searchInput.value = '';
  state.searchHits = [];
  state.searchSelection = 0;
  renderSearchIdle();
  els.searchInput.setAttribute('aria-expanded', 'false');
  els.searchInput.setAttribute('aria-activedescendant', '');
  try { els.searchInput.focus({ preventScroll: true }); } catch { els.searchInput.focus(); }
}

function closeSearch(opts = {}) {
  if (!state.searchOpen) return;
  state.searchOpen = false;
  els.searchOverlay.hidden = true;
  document.body.classList.remove('search-open');
  els.searchBtn.setAttribute('aria-expanded', 'false');
  els.searchInput.setAttribute('aria-expanded', 'false');
  els.searchInput.setAttribute('aria-activedescendant', '');
  const target = state.searchReturnFocus;
  state.searchReturnFocus = null;
  if (opts.restoreFocus !== false && target && typeof target.focus === 'function' && document.contains(target)) {
    try { target.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
}

function renderSearchIdle() {
  const box = els.searchResults;
  box.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'search-hint';
  const p = document.createElement('p');
  p.textContent = 'Search 9 lessons, every step, and the two practice pages. Try a term like fillfactor, vacuum, covering index, or B+ tree.';
  wrap.appendChild(p);
  const sugs = document.createElement('div');
  sugs.className = 'search-sugs';
  ['fillfactor', 'vacuum', 'covering index', 'hash join', 'buffer pool', 'leftmost prefix'].forEach((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sug-btn';
    b.tabIndex = -1;
    b.textContent = s;
    b.addEventListener('click', () => { els.searchInput.value = s; runSearch(); els.searchInput.focus(); });
    sugs.appendChild(b);
  });
  wrap.appendChild(sugs);
  box.appendChild(wrap);
  state.searchHits = [];
  state.searchSelection = 0;
}

function appendHighlighted(container, text, terms) {
  const raw = String(text || '');
  if (!terms || !terms.length) { container.textContent = raw; return; }
  const lower = raw.toLowerCase();
  const ranges = [];
  for (const t of terms) {
    if (!t) continue;
    let from = 0;
    while (from <= lower.length) {
      const at = lower.indexOf(t, from);
      if (at === -1) break;
      ranges.push([at, at + t.length]);
      from = at + t.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const lastR = merged[merged.length - 1];
    if (lastR && r[0] <= lastR[1]) lastR[1] = Math.max(lastR[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  let pos = 0;
  for (const [s, e] of merged) {
    if (s > pos) container.appendChild(document.createTextNode(raw.slice(pos, s)));
    const mark = document.createElement('mark');
    mark.textContent = raw.slice(s, e);
    container.appendChild(mark);
    pos = e;
  }
  if (pos < raw.length) container.appendChild(document.createTextNode(raw.slice(pos)));
}

function makeSnippet(text, terms) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  let at = -1;
  for (const t of terms) {
    if (!t) continue;
    const p = lower.indexOf(t);
    if (p !== -1 && (at === -1 || p < at)) at = p;
  }
  let start = 0, end = Math.min(raw.length, 110);
  if (at !== -1) {
    start = Math.max(0, at - 34);
    end = Math.min(raw.length, at + 96);
  }
  if (start > 0) {
    const space = raw.indexOf(' ', start);
    if (space !== -1 && space < at) start = space + 1;
  }
  const snippet = (start > 0 ? '… ' : '') + raw.slice(start, end).trim() + (end < raw.length ? ' …' : '');
  return { snippet, terms };
}

function runSearch() {
  const query = els.searchInput.value;
  const q = query.trim().toLowerCase();
  if (!q) { renderSearchIdle(); els.searchInput.setAttribute('aria-expanded', 'false'); els.searchInput.setAttribute('aria-activedescendant', ''); return; }
  const terms = q.split(/\s+/).filter(Boolean).slice(0, 6);
  const raw = searchIndex(SEARCH_INDEX, q, 40);
  const order = ['Lesson', 'Step', 'Playground', 'Drill'];
  const grouped = new Map(order.map((t) => [t, []]));
  for (const hit of raw) { if (grouped.has(hit.item.type)) grouped.get(hit.item.type).push(hit); }

  const box = els.searchResults;
  box.innerHTML = '';
  state.searchHits = [];
  state.searchSelection = 0;

  const flat = [];
  for (const type of order) {
    for (const hit of grouped.get(type)) flat.push(hit.item);
    if (flat.length >= SEARCH_MAX) break;
  }
  state.searchHits = flat;

  if (!flat.length) {
    const empty = document.createElement('div');
    empty.className = 'search-empty';
    const p = document.createElement('p');
    p.appendChild(document.createTextNode('No matches for “'));
    const strong = document.createElement('strong');
    strong.textContent = query.trim().slice(0, 60);
    p.appendChild(strong);
    p.appendChild(document.createTextNode('”. Try a shorter or more general term.'));
    empty.appendChild(p);
    const note = document.createElement('p');
    note.textContent = 'Suggestions: vacuum, fillfactor, covering index, B+ tree, join.';
    empty.appendChild(note);
    box.appendChild(empty);
    els.searchInput.setAttribute('aria-expanded', 'false');
    els.searchInput.setAttribute('aria-activedescendant', '');
    return;
  }

  const labels = { Lesson: 'Lessons', Step: 'Steps', Playground: 'Playground', Drill: 'Drill' };
  const badgeTone = { Lesson: 'tone-accent', Step: 'tone-info', Playground: 'tone-good', Drill: 'tone-warn' };
  let flatIndex = 0;
  for (const type of order) {
    const hits = grouped.get(type);
    if (!hits.length) continue;
    const group = document.createElement('div');
    group.className = 'sr-group';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-labelledby', `sr-g-${type}`);
    const label = document.createElement('div');
    label.className = 'sr-group-label';
    label.id = `sr-g-${type}`;
    label.textContent = `${labels[type]} · ${hits.length}`;
    group.appendChild(label);
    for (const hit of hits) {
      const item = hit.item;
      const i = flatIndex++;
      const row = document.createElement('div');
      row.className = 'sr-item';
      row.id = `sr-opt-${i}`;
      row.dataset.index = String(i);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      const badge = document.createElement('span');
      badge.className = `sr-badge ${badgeTone[type] || 'tone-neutral'}`;
      badge.textContent = type;
      const main = document.createElement('span');
      main.className = 'sr-main';
      const t = document.createElement('span');
      t.className = 'sr-title';
      appendHighlighted(t, item.title, terms);
      const ctx = document.createElement('span');
      ctx.className = 'sr-context';
      ctx.textContent = item.context || '';
      const sn = document.createElement('span');
      sn.className = 'sr-snippet';
      const { snippet } = makeSnippet(item.text, terms);
      appendHighlighted(sn, snippet, terms);
      main.appendChild(t);
      if (item.context) main.appendChild(ctx);
      main.appendChild(sn);
      row.appendChild(badge);
      row.appendChild(main);
      row.addEventListener('mousemove', () => { if (state.searchSelection !== i) setSearchSelection(i, false); });
      row.addEventListener('click', () => activateSearch(i));
      group.appendChild(row);
    }
    box.appendChild(group);
  }
  els.searchInput.setAttribute('aria-expanded', 'true');
  setSearchSelection(0, false);
}

function setSearchSelection(i, scroll = true) {
  const n = state.searchHits.length;
  if (!n) return;
  const idx = ((i % n) + n) % n;
  state.searchSelection = idx;
  $$('.sr-item', els.searchResults).forEach((row) => {
    const on = Number(row.dataset.index) === idx;
    row.classList.toggle('is-selected', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
    if (on && scroll && row.scrollIntoView) { try { row.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ } }
  });
  els.searchInput.setAttribute('aria-activedescendant', `sr-opt-${idx}`);
}

function moveSearch(delta) {
  if (!state.searchHits.length) return;
  setSearchSelection(state.searchSelection + delta);
}

function activateSearch(i) {
  const item = state.searchHits[i];
  if (!item) return;
  const focus = item.type === 'Lesson' || item.type === 'Step' ? '#lessonTitle' : '.page-title';
  closeSearch({ restoreFocus: false });
  navigate(item.href, { focus });
}

// ---------------------------------------------------------------------------
// keyboard

function trapFocus(e, container) {
  const items = $$('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', container)
    .filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0 || el === document.activeElement);
  if (!items.length) return;
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (e.shiftKey) {
    if (active === first || !container.contains(active)) { e.preventDefault(); last.focus(); }
  } else if (active === last) {
    e.preventDefault();
    first.focus();
  }
}

function onKeydown(e) {
  const key = e.key;
  const mod = e.ctrlKey || e.metaKey;

  if (state.searchOpen) {
    if (key === 'Escape') { e.preventDefault(); closeSearch(); return; }
    if (key === 'ArrowDown') { e.preventDefault(); moveSearch(1); return; }
    if (key === 'ArrowUp') { e.preventDefault(); moveSearch(-1); return; }
    if (key === 'Enter') { if (state.searchHits.length) { e.preventDefault(); activateSearch(state.searchSelection); } return; }
    if (key === 'Tab') { trapFocus(e, els.searchPanel); return; }
    return;
  }

  if (key === 'Escape') {
    const card = $('#stageCard');
    if (card && card.classList.contains('is-faux-fs')) { e.preventDefault(); setFauxFs(card, false); return; }
    if (state.drawerOpen) { e.preventDefault(); closeDrawer(); return; }
    return;
  }

  if (mod && !e.altKey && (key === 'k' || key === 'K')) {
    e.preventDefault();
    openSearch();
    return;
  }

  const t = e.target;
  const typing = !!(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable));
  if (key === '/' && !typing && !mod && !e.altKey) {
    e.preventDefault();
    openSearch();
    return;
  }

  if (state.drawerOpen) {
    if (key === 'Tab') trapFocus(e, els.sidebar);
    return;
  }
  if (typing) return;

  if (state.route.type === 'lesson' && state.lesson) {
    if (key === 'ArrowLeft') { e.preventDefault(); goPrev(); }
    else if (key === 'ArrowRight') { e.preventDefault(); goNext(); }
  }
}

// ---------------------------------------------------------------------------
// boot

function init() {
  els.sidebar = $('#sidebar');
  els.backdrop = $('#backdrop');
  els.main = $('#main');
  els.view = $('#view');
  els.menuBtn = $('#menuBtn');
  els.searchBtn = $('#searchBtn');
  els.themeBtn = $('#themeBtn');
  els.searchKbd = $('#searchKbd');
  els.searchOverlay = $('#searchOverlay');
  els.searchPanel = $('#searchPanel');
  els.searchInput = $('#searchInput');
  els.searchClose = $('#searchClose');
  els.searchResults = $('#searchResults');
  els.live = $('#live');

  // platform hint for the search shortcut
  const isMac = /Mac|iPhone|iPad|iPod/i.test((navigator.platform || '') + ' ' + (navigator.userAgent || ''));
  if (els.searchKbd) els.searchKbd.textContent = isMac ? '⌘K' : 'Ctrl K';

  applyTheme(currentTheme(), {});
  buildSidebar();
  refreshSidebar();

  els.menuBtn.addEventListener('click', () => { if (state.drawerOpen) closeDrawer(); else openDrawer(); });
  els.backdrop.addEventListener('click', () => closeDrawer());
  els.searchBtn.addEventListener('click', openSearch);
  els.themeBtn.addEventListener('click', toggleTheme);
  els.searchClose.addEventListener('click', () => closeSearch());
  els.searchInput.addEventListener('input', runSearch);
  els.searchOverlay.addEventListener('mousedown', (e) => { if (e.target === els.searchOverlay) closeSearch(); });
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  document.addEventListener('webkitfullscreenchange', onFullscreenChange);

  // follow the OS only while the user has not picked a theme explicitly
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (ev) => { if (!getStoredTheme()) applyTheme(ev.matches ? 'dark' : 'light', {}); };
    if (mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq.addListener) mq.addListener(onChange);
  } catch { /* ignore */ }

  // close the drawer if the viewport grows into the desktop layout
  window.addEventListener('resize', () => { if (window.innerWidth >= 1024 && state.drawerOpen) closeDrawer({ restoreFocus: false }); });

  const initial = parseHash(location.hash);
  if (initial.type === 'home') {
    const target = defaultLessonRoute();
    try { history.replaceState(null, '', canonicalHash(target)); } catch { /* ignore */ }
    applyRoute(target, { scroll: false });
  } else {
    const ch = canonicalHash(initial);
    if (ch && location.hash !== ch) { try { history.replaceState(null, '', ch); } catch { /* ignore */ } }
    applyRoute(initial, { scroll: false });
  }
  window.addEventListener('hashchange', onHashChange);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
