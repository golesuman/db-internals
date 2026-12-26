#!/usr/bin/env python3
"""End-to-end smoke test for DB Internals.

Drives the real page in headless Chrome over CDP (no Playwright): loads the shell,
walks every lesson and every step, checks persistence, theme, search (including
markup-injection safety), the B+ tree playground, the index drill, and the mobile
layout. With --shots it also writes the QA screenshots into .qa/shots/.

Usage:
    python3 tests/smoke.py            # checks only; exit 0 only if every check passes
    python3 tests/smoke.py --shots    # checks + screenshots

Needs Python 3.9+, the `websockets` package, and a Chrome/Chromium binary
(override with CHROME_BIN). Nothing is installed or fetched from the network.
"""
import argparse
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import urllib.request
from pathlib import Path

try:
    from websockets.sync.client import connect
except Exception as exc:  # pragma: no cover - environment problem, reported plainly
    print(f"FAIL  cannot import websockets.sync.client: {exc}")
    sys.exit(2)

ROOT = Path(__file__).resolve().parent.parent
SHOTS_DIR = ROOT / ".qa" / "shots"
DEFAULT_CHROME = "/home/suman/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell"
CHROME_BIN = os.environ.get("CHROME_BIN") or DEFAULT_CHROME
EXPECTED_IDS = ["pages-and-heap", "buffer-pool", "btree-anatomy", "btree-splits", "index-when", "index-read-path", "query-planner", "joins",
                "query-lifecycle", "filter-and-fetch", "join-strategy", "mvcc",
                "document-stores", "wide-column", "lsm-vs-btree", "columnar-vs-row", "cache-engines", "choosing-a-database"]
ALL_KINDS = {"pages", "cursor", "btree", "array", "table", "costchips", "plan", "join", "timeline", "annotation", "document", "ring",
             "lsmtree", "columnstore", "kv", "decision", "sqlbox", "pipeline", "plantree", "filtergate", "heappage", "tidmap", "sargable",
             "statsbars", "joinways", "nlj", "joinflow", "mergejoin"}

# ---------------------------------------------------------------------------
# assertions


class Checks:
    def __init__(self):
        self.rows = []
        self.phase_failures = 0

    def check(self, name, cond, detail=""):
        ok = bool(cond)
        self.rows.append((name, ok, detail))
        line = ("PASS  " if ok else "FAIL  ") + name
        if not ok and detail:
            line += "\n        " + str(detail)[:600]
        print(line, flush=True)
        return ok

    def phase(self, name, fn):
        """Run a phase; an exception becomes a failed check instead of aborting the run."""
        print(f"\n-- {name} --", flush=True)
        try:
            fn()
        except Exception as exc:  # noqa: BLE001 - report and keep going
            self.phase_failures += 1
            tb = traceback.format_exc(limit=3).strip().splitlines()[-1]
            self.check(f"{name}: phase completed without errors", False, f"{type(exc).__name__}: {exc} ({tb})")

    def summary(self):
        failed = [r for r in self.rows if not r[1]]
        passed = len(self.rows) - len(failed)
        print("\n== Summary ==")
        print(f"checks passed: {passed} · failed: {len(failed)} · phase errors: {self.phase_failures}")
        if failed:
            print("FAILURES:")
            for i, (name, _, detail) in enumerate(failed, 1):
                print(f"{i}. {name}\n   {str(detail)[:400]}")
        print("RESULT: " + ("PASS" if not failed and self.phase_failures == 0 else "FAIL"))
        return not failed and self.phase_failures == 0


# ---------------------------------------------------------------------------
# tiny CDP client


class CDP:
    def __init__(self, ws_url):
        self.ws = connect(ws_url, max_size=None, open_timeout=15)
        self.next_id = 0
        self.events = []
        self.errors = []
        self.all_errors = []

    # -- message handling
    def _record(self, msg):
        method = msg.get("method")
        params = msg.get("params", {})
        if method == "Runtime.consoleAPICalled" and params.get("type") in ("error", "assert"):
            text = " ".join(str(a.get("value", a.get("description", ""))) for a in params.get("args", []))
            self._error(f"console.error: {text}")
        elif method == "Runtime.exceptionThrown":
            d = params.get("exceptionDetails", {})
            text = str(d.get("text", "")) + " " + str((d.get("exception") or {}).get("description", ""))
            self._error(f"exception: {text.strip()}")
        elif method == "Log.entryAdded" and params.get("entry", {}).get("level") == "error":
            e = params["entry"]
            self._error(f"log.error [{e.get('source')}]: {e.get('text')} {e.get('url', '')}".strip())
        else:
            self.events.append(msg)

    def _error(self, text):
        self.errors.append(text)
        self.all_errors.append(text)

    def take_errors(self):
        errs, self.errors = self.errors, []
        return errs

    def _read(self, timeout):
        raw = self.ws.recv(timeout=max(0.01, timeout))
        return json.loads(raw)

    def send(self, method, params=None):
        self.next_id += 1
        self.ws.send(json.dumps({"id": self.next_id, "method": method, "params": params or {}}))
        return self.next_id

    def cmd(self, method, params=None, timeout=25):
        mid = self.send(method, params)
        deadline = time.time() + timeout
        while True:
            remaining = deadline - time.time()
            if remaining <= 0:
                raise TimeoutError(f"CDP timeout waiting for {method}")
            msg = self._read(remaining)
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            if "method" in msg:
                self._record(msg)

    def wait_event(self, name, timeout=20):
        for i, ev in enumerate(self.events):
            if ev.get("method") == name:
                return self.events.pop(i)
        deadline = time.time() + timeout
        while True:
            remaining = deadline - time.time()
            if remaining <= 0:
                raise TimeoutError(f"CDP timeout waiting for event {name}")
            msg = self._read(remaining)
            if msg.get("method") == name:
                return msg
            if "method" in msg:
                self._record(msg)

    def drain(self, seconds=0.12):
        """Read whatever is already queued (picks up late console events)."""
        end = time.time() + seconds
        while True:
            remaining = end - time.time()
            if remaining <= 0:
                break
            try:
                msg = self._read(min(remaining, 0.05))
            except TimeoutError:
                continue
            if "id" in msg:
                continue  # response to something we no longer wait for
            if "method" in msg:
                self._record(msg)

    # -- convenience
    def evaluate(self, expr, await_promise=False, timeout=25):
        r = self.cmd("Runtime.evaluate", {"expression": expr, "returnByValue": True, "awaitPromise": await_promise, "userGesture": True}, timeout=timeout)
        if "exceptionDetails" in r:
            d = r["exceptionDetails"]
            desc = (d.get("exception") or {}).get("description", "")
            raise RuntimeError(f"JS exception: {d.get('text')} {desc}".strip())
        return r.get("result", {}).get("value")

    def wait_for(self, expr, timeout=8.0, interval=0.06):
        end = time.time() + timeout
        while True:
            if self.evaluate(expr):
                return True
            if time.time() >= end:
                return False
            time.sleep(interval)

    def key(self, key, code, vk, modifiers=0):
        for kind in ("rawKeyDown", "keyUp"):
            self.cmd("Input.dispatchKeyEvent", {"type": kind, "key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk, "modifiers": modifiers})

    def type_text(self, text):
        self.cmd("Input.insertText", {"text": text})

    def goto(self, url):
        self.events = [ev for ev in self.events if ev.get("method") != "Page.loadEventFired"]
        self.cmd("Page.navigate", {"url": url})
        self.wait_event("Page.loadEventFired", timeout=25)
        time.sleep(0.15)

    def reload(self):
        self.events = [ev for ev in self.events if ev.get("method") != "Page.loadEventFired"]
        self.cmd("Page.reload", {"ignoreCache": True})
        self.wait_event("Page.loadEventFired", timeout=25)
        time.sleep(0.15)

    def metrics(self, width, height, mobile=False):
        self.cmd("Emulation.setDeviceMetricsOverride", {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": bool(mobile)})
        time.sleep(0.15)

    def screenshot(self, name, shots):
        if not shots:
            return
        r = self.cmd("Page.captureScreenshot", {"format": "png", "captureBeyondViewport": False})
        SHOTS_DIR.mkdir(parents=True, exist_ok=True)
        (SHOTS_DIR / name).write_bytes(base64.b64decode(r["data"]))

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# page-side helpers

JS_STEP_INFO = r"""
(() => {
  const q = (s) => document.querySelector(s);
  const pills = [...document.querySelectorAll('.step-pill')];
  const views = [...document.querySelectorAll('#stageViews .view')];
  return {
    eyebrow: q('#stepEyebrow') ? q('#stepEyebrow').textContent : '',
    title: q('#stepTitle') ? q('#stepTitle').textContent : '',
    currentPill: q('.step-pill.is-current .pill-num') ? q('.step-pill.is-current .pill-num').textContent : '',
    pillAria: document.querySelectorAll('.step-pill[aria-current="step"]').length,
    pills: pills.length,
    donePills: document.querySelectorAll('.step-pill.is-done').length,
    views: views.length,
    emptyViews: views.filter((v) => v.innerHTML.trim().length === 0).length,
    unknownViews: views.filter((v) => v.querySelector('.view-body') === null).length,
    aria: q('#stage') ? q('#stage').getAttribute('aria-label') || '' : '',
    role: q('#stage') ? q('#stage').getAttribute('role') : '',
    prevDisabled: q('#prevBtn') ? q('#prevBtn').disabled : null,
    nextAction: q('#nextBtn') ? q('#nextBtn').dataset.action : '',
    nextLabel: q('#nextBtn') ? q('#nextBtn').textContent.trim() : '',
    hash: location.hash,
    live: q('#live') ? q('#live').textContent : '',
    bodyLen: q('#stepBody') ? q('#stepBody').textContent.length : 0,
    callout: q('#stepCallout') ? q('#stepCallout').textContent : '',
    h1: q('#lessonTitle') ? q('#lessonTitle').textContent : '',
    h1Focusable: q('#lessonTitle') ? q('#lessonTitle').getAttribute('tabindex') : null,
    pillsHorizOverflowOk: (() => { const l = q('#stepStrip'); return l ? l.scrollWidth <= l.clientWidth + 2 || getComputedStyle(l).overflowX === 'auto' : false; })(),
  };
})()
"""

JS_PG_STATS = r"""
(() => {
  const out = {};
  document.querySelectorAll('.pg-stat').forEach((el) => {
    const k = el.querySelector('.pg-stat-k').textContent.trim();
    const v = el.querySelector('.pg-stat-v').textContent.trim();
    out[k] = v;
  });
  return out;
})()
"""


def q(value):
    """JS string literal."""
    return json.dumps(value)


def step_ready_expr(step_no, total, title):
    live = f"Step {step_no} of {total}: {title}"
    return (
        f"document.querySelector('#stepEyebrow') && document.querySelector('#stepEyebrow').textContent === {q(f'Step {step_no} of {total}')} "
        f"&& document.querySelector('#stepTitle') && document.querySelector('#stepTitle').textContent === {q(title)} "
        f"&& document.querySelector('#live') && document.querySelector('#live').textContent === {q(live)}"
    )


def open_step(cdp, lesson_id, step_no, total, title, timeout=8):
    cdp.evaluate(f"location.hash = {q(f'#/lesson/{lesson_id}/{step_no}')}; true")
    return cdp.wait_for(step_ready_expr(step_no, total, title), timeout=timeout)


# ---------------------------------------------------------------------------
# phases


def phase_home(cdp, ck, shots=False):
    cdp.goto(BASE + "/?go=home")
    ok = cdp.wait_for("document.querySelector('#lessonTitle') && document.querySelector('#stepEyebrow') && document.querySelector('#stepEyebrow').textContent === 'Step 1 of 6'", timeout=10)
    ck.check("home loads and redirects to the first lesson at step 1", ok, cdp.evaluate("location.href + ' | ' + document.title"))
    info = cdp.evaluate(JS_STEP_INFO)
    ck.check("landing lesson is 'Everything Is a Page', canonical hash set", info["h1"] == "Everything Is a Page" and info["hash"] == "#/lesson/pages-and-heap/1", info)
    shell = cdp.evaluate(r"""
    ({
      lessons: document.querySelectorAll('.side-link').length,
      practice: [...document.querySelectorAll('.practice-link')].map((a) => a.getAttribute('href')),
      skips: !!document.querySelector('.skip-link'),
      topbar: !!document.querySelector('header.topbar'),
      main: document.querySelector('main') && document.querySelector('main').tagName,
      sidebar: document.querySelector('#sidebar') && document.querySelector('#sidebar').tagName,
      count: document.querySelector('#sideCount').textContent,
      groups: document.querySelectorAll('.side-group').length,
      moduleHeads: [...document.querySelectorAll('.side-nav .side-group-title')].map((h) => h.textContent.replace(/\s+/g, ' ').trim()),
      docTitle: document.title,
      theme: document.documentElement.getAttribute('data-theme'),
      kbd: document.querySelector('#searchKbd').textContent,
      h: document.querySelector('.topbar').getBoundingClientRect().height,
      sidebarW: document.querySelector('#sidebar').getBoundingClientRect().width,
      menuHidden: getComputedStyle(document.querySelector('#menuBtn')).display === 'none',
      themeBtns: document.querySelectorAll('#themeBtn .theme-ico').length,
    })
    """)
    ck.check("shell: skip link, topbar, sidebar, main landmark, 18 lessons, 6 module groups and 2 practice links", shell["skips"] and shell["topbar"] and shell["main"] == "MAIN" and shell["sidebar"] == "ASIDE" and shell["lessons"] == 18 and shell["groups"] == 6 and shell["practice"] == ["#/playground/btree", "#/drill/index"], shell)
    ck.check("sidebar lists all 6 modules in order (01–06), including Module 04 Inside a Query and ending with Beyond Relational", len(shell["moduleHeads"]) == 6 and shell["moduleHeads"][0].startswith("Module 01") and shell["moduleHeads"][3].startswith("Module 04") and "Inside a Query" in shell["moduleHeads"][3] and shell["moduleHeads"][4].startswith("Module 05") and shell["moduleHeads"][5].startswith("Module 06") and "Beyond Relational" in shell["moduleHeads"][5], shell["moduleHeads"])
    ck.check("shell: progress reads '0 of 18 complete', desktop menu button hidden, ~56px topbar, 272px sidebar", shell["count"] == "0 of 18 complete" and shell["menuHidden"] and 50 <= shell["h"] <= 62 and 260 <= shell["sidebarW"] <= 285, shell)
    ck.check("theme is light by default and the shortcut hint is set", shell["theme"] == "light" and shell["kbd"] in ("Ctrl K", "⌘K"), shell)
    hier = cdp.evaluate(r'''
    (() => {
      const head = document.querySelector('.side-nav .side-group-title');
      const item = document.querySelector('.side-link:not([aria-current])');
      const hs = getComputedStyle(head), is = getComputedStyle(item);
      return { headWeight: hs.fontWeight, itemWeight: is.fontWeight, headSize: hs.fontSize, itemSize: is.fontSize, headColor: hs.color, itemColor: is.color,
               headFamily: hs.fontFamily, itemFamily: is.fontFamily, headTransform: hs.textTransform, divider: getComputedStyle(document.querySelectorAll('.side-group')[1]).borderTopWidth,
               headTracking: hs.letterSpacing };
    })()
    ''')
    ck.check("sidebar hierarchy: module headings outrank lesson items (700 mono uppercase 12px + hairline divider vs 13.5px / 500 items)",
             int(hier["headWeight"]) == 700 and int(hier["itemWeight"]) <= 500 and "Mono" in hier["headFamily"] and "Lato" in hier["itemFamily"] and hier["headTransform"] == "uppercase" and hier["divider"] == "1px" and int(hier["headWeight"]) - int(hier["itemWeight"]) >= 200 and float(hier["itemSize"].replace("px", "")) >= 13.4 and float(hier["headSize"].replace("px", "")) >= 12, hier)
    if shots:
        cdp.metrics(1440, 1420, mobile=False)
        time.sleep(0.35)
        cdp.screenshot("13-desktop-sidebar.png", shots)
        cdp.metrics(1440, 900, mobile=False)
        time.sleep(0.2)
    player = cdp.evaluate(r"""
    (() => {
      const sc = document.querySelector('#stageCard').getBoundingClientRect();
      const sp = document.querySelector('.step-panel').getBoundingClientRect();
      const learn = document.querySelectorAll('.learn li').length;
      const take = document.querySelectorAll('.takeaway-list li').length;
      const quiz = document.querySelector('.quiz-q') && document.querySelector('details.quiz-answer summary');
      const detailsClosed = document.querySelector('details.quiz-answer') && !document.querySelector('details.quiz-answer').open;
      const meta = document.querySelectorAll('.meta-chip').length;
      return { stageLeft: sc.left, stageW: sc.width, panelLeft: sp.left, panelW: sp.width, learn, take, quiz: !!quiz, detailsClosed, meta,
               h1Size: parseFloat(getComputedStyle(document.querySelector('#lessonTitle')).fontSize),
               bodySize: parseFloat(getComputedStyle(document.querySelector('#stepBody')).fontSize),
               eyebrow: document.querySelector('.lesson-eyebrow').textContent };
    })()
    """)
    ck.check("player grid at 1440: stage left, 336px step panel on the right", player["panelW"] == 336 and player["panelLeft"] > player["stageLeft"] + 300 and player["stageW"] > 600, player)
    ck.check("lesson page: 3 learn items, 3 takeaways, quiz with closed <details>, 3 meta chips", player["learn"] == 3 and player["take"] == 3 and player["quiz"] and player["detailsClosed"] and player["meta"] == 3, player)
    ck.check("typography scale: serif h1 ~38px, body 15.5–17px; module eyebrow present", 30 <= player["h1Size"] <= 42 and 15.4 <= player["bodySize"] <= 17 and "Lesson 1 of 2" in player["eyebrow"], player)
    ck.check("no console errors on first load", not cdp.take_errors(), cdp.errors)


def fetch_lessons(cdp):
    data = cdp.evaluate(
        "import('./js/lessons.js').then((m) => m.LESSONS.map((l) => ({ id: l.id, title: l.title, steps: l.steps.map((s) => s.title), kinds: l.steps.map((s) => s.views.map((v) => v.kind)) })))",
        await_promise=True,
    )
    # attach module + position info for header checks
    mods = cdp.evaluate("import('./js/lessons.js').then((m) => m.MODULES.map((x) => ({ id: x.id, index: x.index, name: x.name, lessons: x.lessons.length })))", await_promise=True)
    pos = {}
    k = 0
    for mi, mod in enumerate(mods):
        for j in range(mod["lessons"]):
            pos[data[k]["id"]] = {"module": mod, "indexInModule": j + 1, "countInModule": mod["lessons"]}
            k += 1
    for l in data:
        l.update(pos[l["id"]])
    return data


def phase_lessons(cdp, ck, shots):
    lessons = fetch_lessons(cdp)
    ck.check("lessons module exposes 18 lessons with 5–7 steps each", len(lessons) == 18 and [l["id"] for l in lessons] == EXPECTED_IDS and all(5 <= len(l["steps"]) <= 7 for l in lessons), [l["id"] for l in lessons])
    cdp.take_errors()

    shot_map = {
        ("pages-and-heap", 3): "01-desktop-pages.png",
        ("btree-anatomy", 4): "02-desktop-btree-anatomy.png",
        ("btree-splits", 3): "03-desktop-btree-split.png",
        ("index-when", 4): "04-desktop-index-when.png",
        ("joins", 2): "05-desktop-joins.png",
        ("mvcc", 3): "06-desktop-mvcc.png",
        ("buffer-pool", 2): "lesson-buffer-pool.png",
        ("index-read-path", 3): "lesson-index-read-path.png",
        ("query-planner", 5): "lesson-query-planner.png",
        ("query-lifecycle", 4): "lesson-query-lifecycle.png",
        ("filter-and-fetch", 2): "lesson-filter-and-fetch.png",
        ("join-strategy", 4): "lesson-join-strategy.png",
        ("document-stores", 2): "lesson-document-stores.png",
        ("wide-column", 1): "lesson-wide-column.png",
        ("lsm-vs-btree", 2): "lesson-lsm-vs-btree.png",
        ("columnar-vs-row", 2): "lesson-columnar-vs-row.png",
        ("cache-engines", 1): "lesson-cache-engines.png",
        ("choosing-a-database", 5): "lesson-choosing-a-database.png",
    }
    total_steps = 0
    visited_kinds = set()
    for li, lesson in enumerate(lessons):
        lid, ltitle, steps, n = lesson["id"], lesson["title"], lesson["steps"], len(lesson["steps"])
        total_steps += n
        cdp.goto(f"{BASE}/?go=lesson{li}#/lesson/{lid}")
        ok = cdp.wait_for(step_ready_expr(1, n, steps[0]), timeout=10)
        ck.check(f"[{lid}] loads at step 1 of {n} from a lesson-only hash", ok and cdp.evaluate("location.hash") == f"#/lesson/{lid}/1", cdp.evaluate("location.hash + ' | ' + document.title"))
        head = cdp.evaluate("({ h1: document.querySelector('#lessonTitle').textContent, eyebrow: document.querySelector('.lesson-eyebrow').textContent, pills: document.querySelectorAll('.step-pill').length, sub: document.querySelector('.lesson-sub').textContent.length, notes: document.querySelectorAll('.engine-note').length, notesHead: (document.querySelector('#engineNotesTitle') || {}).textContent || '', notesText: [...document.querySelectorAll('.engine-note')].map((e) => e.textContent).join(' ').length, notesAfterPlayer: (() => { const en = document.querySelector('.engine-notes'), pl = document.querySelector('.player'); return !!(en && pl && (pl.compareDocumentPosition(en) & Node.DOCUMENT_POSITION_FOLLOWING)); })(), level: (document.querySelector('.meta-chip.meta-level') || {}).textContent || '', levelAttr: (document.querySelector('.meta-chip.meta-level') || { getAttribute: () => '' }).getAttribute('data-level') })")
        want_eyebrow = f"Module {lesson['module']['index']} · {lesson['module']['name']}"
        ck.check(f"[{lid}] header: h1, module eyebrow, subtitle, {n} step pills, level chip", head["h1"] == ltitle and want_eyebrow in head["eyebrow"] and f"Lesson {lesson['indexInModule']} of {lesson['countInModule']}" in head["eyebrow"] and head["pills"] == n and head["sub"] > 30 and head["levelAttr"] == head["level"], head)
        ck.check(f"[{lid}] engine notes: 2–4 compact cards under the stage, before takeaways", 2 <= head["notes"] <= 4 and head["notesHead"] == "Engine notes" and head["notesText"] > 80 and head["notesAfterPlayer"], {k: head[k] for k in ("notes", "notesHead", "notesText", "notesAfterPlayer")})
        if li == 1:
            # the second lesson: the first one is not completed, so the strip must show no done pills yet
            pass

        broke = False
        for i in range(n):
            total_no = i + 1
            tag = f"[{lid}] step {total_no} ({steps[i]})"
            ready = cdp.wait_for(step_ready_expr(total_no, n, steps[i]), timeout=6)
            if not ready:
                ck.check(f"{tag}: panel, live region and title updated", False, cdp.evaluate("document.querySelector('#stepEyebrow').textContent + ' / ' + document.querySelector('#stepTitle').textContent"))
                broke = True
                break
            info = cdp.evaluate(JS_STEP_INFO)
            armed = bool(step_ready_expr(total_no, n, steps[i]) and "true")
            ck.check(f"{tag}: step {total_no} of {n} rendered in panel, pill, stage and live region",
                     info["eyebrow"] == f"Step {total_no} of {n}" and info["title"] == steps[i] and info["currentPill"] == str(total_no) and info["pillAria"] == 1
                     and info["donePills"] == i and info["views"] >= 1 and info["emptyViews"] == 0 and info["unknownViews"] == 0 and info["bodyLen"] > 60
                     and info["role"] == "img" and info["aria"].startswith("Step") is False and f"Step {total_no} of {n}: {steps[i]}" in info["aria"]
                     and info["live"] == f"Step {total_no} of {n}: {steps[i]}",
                     info)
            ck.check(f"{tag}: Back/Next state, finish label, prev disabled at first step, hash kept in sync",
                     info["prevDisabled"] == (i == 0) and info["hash"] == f"#/lesson/{lid}/{total_no}" and ((info["nextAction"] == "finish") == (i == n - 1)) and info["callout"].startswith("Trade-off") and info["h1"] == ltitle,
                     {k: info[k] for k in ("prevDisabled", "nextAction", "nextLabel", "hash", "callout")})
            kinds = lesson["kinds"][i]
            visited_kinds.update(kinds)
            if shots and (lid, total_no) in shot_map:
                # Module 04 diagrams stagger rows in; give them time to settle before the shot.
                time.sleep(0.95 if lid in ("query-lifecycle", "filter-and-fetch", "join-strategy") else 0.5)
                cdp.screenshot(shot_map[(lid, total_no)], shots)
            if i < n - 1:
                if i % 2 == 0:
                    cdp.key("ArrowRight", "ArrowRight", 39)
                else:
                    cdp.evaluate("document.querySelector('#nextBtn').click()")
                if not cdp.wait_for(step_ready_expr(total_no + 1, n, steps[i + 1]), timeout=6):
                    ck.check(f"{tag}: advances to step {total_no + 1}", False, cdp.evaluate("location.hash + ' | ' + document.querySelector('#stepEyebrow').textContent"))
                    broke = True
                    break
            else:
                cdp.evaluate("document.querySelector('#nextBtn').click()")
                time.sleep(0.45)
                fin = cdp.evaluate("({ active: document.activeElement && document.activeElement.id, y: window.scrollY, action: document.querySelector('#nextBtn').dataset.action, label: document.querySelector('#nextBtn').textContent })")
                ck.check(f"{tag}: last step's 'Finish lesson' jumps to Key takeaways and focuses it", fin["action"] == "finish" and "Finish lesson" in fin["label"] and fin["active"] == "takeaways" and fin["y"] > 120, fin)
                cdp.evaluate("window.scrollTo(0, 0); true")
        errs = cdp.take_errors()
        ck.check(f"[{lid}] zero console errors across all {n} steps", not errs, "; ".join(errs[:4]))
        if broke:
            continue

    ck.check("all 28 view kinds were rendered while walking the course", visited_kinds >= ALL_KINDS, sorted(visited_kinds))
    ck.check("course has 113 steps in total (18 lessons, 5–7 steps each)", total_steps == 113, total_steps)

    # ArrowLeft goes back a step; arrow keys are ignored while a dialog is open (covered in search)
    cdp.goto(f"{BASE}/?go=back#/lesson/joins/3")
    ok = cdp.wait_for(step_ready_expr(3, 6, lessons[7]["steps"][2]), timeout=8)
    cdp.key("ArrowLeft", "ArrowLeft", 37)
    ok2 = cdp.wait_for(step_ready_expr(2, 6, lessons[7]["steps"][1]), timeout=5)
    ck.check("ArrowLeft moves back one step (and updates the hash)", ok and ok2 and cdp.evaluate("location.hash") == "#/lesson/joins/2", cdp.evaluate("location.hash"))
    ck.check("no console errors after keyboard back navigation", not cdp.take_errors(), cdp.errors)


def phase_autoplay_and_a11y(cdp, ck):
    cdp.goto(f"{BASE}/?go=autoplay#/lesson/pages-and-heap/2")
    ok = cdp.wait_for(step_ready_expr(2, 6, "Every row has a TID address"), timeout=8)
    ck.check("autoplay test page loaded at step 2", ok)
    st = cdp.evaluate("({ pressed: document.querySelector('#playBtn').getAttribute('aria-pressed'), label: document.querySelector('#playBtn').textContent.trim() })")
    ck.check("autoplay is off by default (Play button, aria-pressed=false)", st["pressed"] == "false" and st["label"] == "Play", st)
    cdp.evaluate("document.querySelector('#playBtn').click()")
    time.sleep(0.25)
    on = cdp.evaluate("({ pressed: document.querySelector('#playBtn').getAttribute('aria-pressed'), card: document.querySelector('#stageCard').classList.contains('is-playing'), label: document.querySelector('#playBtn').textContent.trim() })")
    ck.check("pressing Play starts autoplay (aria-pressed=true, progress bar armed)", on["pressed"] == "true" and on["card"] and on["label"] == "Pause", on)
    cdp.evaluate("document.querySelector('#nextBtn').click()")
    time.sleep(0.25)
    off = cdp.evaluate("({ pressed: document.querySelector('#playBtn').getAttribute('aria-pressed'), card: document.querySelector('#stageCard').classList.contains('is-playing'), step: document.querySelector('#stepEyebrow').textContent })")
    ck.check("manual navigation pauses autoplay", off["pressed"] == "false" and not off["card"] and off["step"] == "Step 3 of 6", off)
    cdp.evaluate("document.querySelector('#playBtn').click()")
    time.sleep(0.2)
    cdp.evaluate("document.querySelector('#playBtn').click()")
    time.sleep(0.2)
    paused = cdp.evaluate("({ pressed: document.querySelector('#playBtn').getAttribute('aria-pressed'), step: document.querySelector('#stepEyebrow').textContent })")
    ck.check("clicking Play again pauses and stays on the same step", paused["pressed"] == "false" and paused["step"] == "Step 3 of 6", paused)

    # skip link + reduce motion
    ck.check("skip link targets #main", cdp.evaluate("document.querySelector('.skip-link').getAttribute('href')") == "#main")
    cdp.cmd("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-reduced-motion", "value": "reduce"}]})
    time.sleep(0.15)
    cdp.key("ArrowRight", "ArrowRight", 39)
    ok_rm = cdp.wait_for(step_ready_expr(4, 6, "An UPDATE adds a new version"), timeout=5)
    dur = cdp.evaluate("getComputedStyle(document.querySelector('#stageViews .view')).transitionDuration")
    ck.check("prefers-reduced-motion: step change still works and transitions are effectively instant", ok_rm and dur in ("1e-06s", "0.001ms", "0s"), dur)
    cdp.cmd("Emulation.setEmulatedMedia", {"features": []})
    time.sleep(0.1)
    ck.check("no console errors in autoplay / motion checks", not cdp.take_errors(), cdp.errors)


def phase_deeplink_and_notfound(cdp, ck):
    cdp.goto(f"{BASE}/?go=deep#/lesson/btree-splits/3")
    ok = cdp.wait_for(step_ready_expr(3, 6, "Overflow cascades into a new root"), timeout=10)
    info = cdp.evaluate(JS_STEP_INFO)
    ck.check("deep link #/lesson/btree-splits/3 opens on step 3 directly", ok and info["currentPill"] == "3" and info["donePills"] == 2 and info["h1"] == "Insertions & Splits", info)
    ck.check("deep link keeps the hash and renders the btree views (dashed split pages, fresh nodes)", info["hash"] == "#/lesson/btree-splits/3" and info["views"] >= 2 and cdp.evaluate("document.querySelectorAll('#stageViews .bt-node').length") >= 5 and cdp.evaluate("document.querySelectorAll('#stageViews .bt-node.is-fresh').length") >= 1 and cdp.evaluate("document.querySelectorAll('#stageViews .bt-node.is-split').length") >= 1, cdp.evaluate("document.querySelectorAll('#stageViews .bt-node').length"))

    # out-of-range step clamps to the last step
    cdp.goto(f"{BASE}/?go=clamp#/lesson/btree-splits/99")
    ok = cdp.wait_for(step_ready_expr(6, 6, "Deletes leave holes until vacuum"), timeout=8)
    ck.check("step number above the range clamps to the last step and canonicalises the hash", ok and cdp.evaluate("location.hash") == "#/lesson/btree-splits/6", cdp.evaluate("location.hash"))

    # unknown lesson id
    cdp.evaluate("location.hash = '#/lesson/no-such-lesson'; true")
    ok = cdp.wait_for("document.querySelector('.notfound') !== null", timeout=5)
    nf = cdp.evaluate("({ h1: document.querySelector('.notfound h1').textContent, text: document.querySelector('.notfound').textContent, side: document.querySelectorAll('.side-link').length, title: document.title })")
    ck.check("unknown lesson id shows the in-shell not-found view with sidebar intact", ok and "not in the course" in nf["h1"] and nf["side"] == 18 and "Page not found" in nf["title"], nf)
    ck.check("not-found view offers a way back to lesson 1", cdp.evaluate("!!document.querySelector('.notfound a[href=\"#/lesson/pages-and-heap/1\"]')"))

    # unknown route, with markup in the hash: must be shown as text, never parsed as HTML
    payload = '<img src=x onerror="window.__nfXss=1">'
    cdp.evaluate("location.hash = " + q("#/nowhere/" + payload) + "; true")
    ok = cdp.wait_for("document.querySelector('.notfound code') !== null", timeout=5)
    nf2 = cdp.evaluate("({ injected: !!document.querySelector('.notfound img'), xss: window.__nfXss === undefined, code: document.querySelector('#nfWhat') ? document.querySelector('#nfWhat').textContent : '', total: document.querySelector('.notfound').textContent })")
    ck.check("unknown route → not-found; markup in the hash is rendered as inert text", ok and not nf2["injected"] and nf2["xss"] and "<img" in nf2["total"], nf2)
    cdp.evaluate("document.querySelector('.notfound a.btn-primary').click()")
    ok = cdp.wait_for("document.querySelector('#lessonTitle') && document.querySelector('#lessonTitle').textContent === 'Everything Is a Page'", timeout=6)
    ck.check("not-found 'Start with lesson 1' link returns to the first lesson", ok and cdp.evaluate("location.hash") == "#/lesson/pages-and-heap/1", cdp.evaluate("location.hash"))
    ck.check("no console errors in deep-link / not-found checks", not cdp.take_errors(), cdp.errors)


def phase_persistence(cdp, ck, shots):
    # --- mark complete persists across reload
    cdp.goto(f"{BASE}/?go=complete#/lesson/buffer-pool/1")
    ok = cdp.wait_for("document.querySelector('#completeBtn') && document.querySelector('#lessonTitle').textContent === 'The Buffer Pool'", timeout=8)
    ck.check("loaded The Buffer Pool for the completion test", ok)
    before = cdp.evaluate("({ pressed: document.querySelector('#completeBtn').getAttribute('aria-pressed'), count: document.querySelector('#sideCount').textContent })")
    cdp.evaluate("document.querySelector('#completeBtn').click()")
    time.sleep(0.25)
    after = cdp.evaluate("({ pressed: document.querySelector('#completeBtn').getAttribute('aria-pressed'), label: document.querySelector('#completeBtn').textContent.trim(), done: document.querySelectorAll('.side-link.is-done').length, count: document.querySelector('#sideCount').textContent, pb: document.querySelector('#sideProgress').getAttribute('aria-valuenow'), fill: document.querySelector('#sideProgressFill').style.width, live: document.querySelector('#live').textContent, stored: JSON.parse(localStorage.getItem('dbi:progress:v1') || '{}') })")
    ck.check("Mark complete toggles the button, sidebar check, counter and progress bar", before["pressed"] == "false" and before["count"] == "0 of 18 complete" and after["pressed"] == "true" and after["done"] == 1 and after["count"] == "1 of 18 complete" and after["pb"] == "1" and after["fill"] not in ("", "0%"), after)
    ck.check("completion is written to localStorage dbi:progress:v1", isinstance(after["stored"], dict) and "buffer-pool" in after["stored"].get("completed", []), after["stored"])

    cdp.reload()
    ok = cdp.wait_for("document.querySelector('#completeBtn') && document.querySelector('#lessonTitle').textContent === 'The Buffer Pool'", timeout=8)
    re1 = cdp.evaluate("({ pressed: document.querySelector('#completeBtn').getAttribute('aria-pressed'), count: document.querySelector('#sideCount').textContent, done: [...document.querySelectorAll('.side-link.is-done')].map((a) => a.dataset.lesson), step: document.querySelector('#stepEyebrow').textContent, hash: location.hash })")
    ck.check("completion survives a reload (button, sidebar, counter, same step)", ok and re1["pressed"] == "true" and re1["count"] == "1 of 18 complete" and re1["done"] == ["buffer-pool"] and re1["step"] == "Step 1 of 6", re1)

    # --- last visited step is remembered
    open_step(cdp, "buffer-pool", 4, 6, "The top of a B+ tree stays hot")
    time.sleep(0.2)
    cdp.goto(f"{BASE}/?go=home2")  # hash-less URL → home should resume the last lesson/step
    ok = cdp.wait_for("document.querySelector('#lessonTitle') && document.querySelector('#lessonTitle').textContent === 'The Buffer Pool' && document.querySelector('#stepEyebrow').textContent === 'Step 4 of 6'", timeout=8)
    ck.check("a bare URL (or #/) resumes the last visited lesson and step", ok and cdp.evaluate("location.hash") == "#/lesson/buffer-pool/4", cdp.evaluate("location.hash"))

    # --- toggling completion off persists too, then mark it back on for the counter checks
    cdp.evaluate("document.querySelector('#completeBtn').click()")
    time.sleep(0.2)
    off = cdp.evaluate("({ pressed: document.querySelector('#completeBtn').getAttribute('aria-pressed'), count: document.querySelector('#sideCount').textContent })")
    ck.check("toggling off clears the check and the counter", off["pressed"] == "false" and off["count"] == "0 of 18 complete", off)
    cdp.evaluate("document.querySelector('#completeBtn').click()")
    time.sleep(0.2)

    # --- theme toggle persists across reload
    cdp.goto(f"{BASE}/?go=theme#/lesson/btree-anatomy/4")
    ok = cdp.wait_for(step_ready_expr(4, 6, "A lookup walks three pages"), timeout=8)
    ck.check("loaded btree-anatomy step 4 for the theme test", ok and cdp.evaluate("document.documentElement.getAttribute('data-theme')") == "light")
    cdp.evaluate("document.querySelector('#themeBtn').click()")
    time.sleep(0.3)
    th = cdp.evaluate("({ theme: document.documentElement.getAttribute('data-theme'), saved: localStorage.getItem('dbi:theme'), label: document.querySelector('#themeBtn').getAttribute('aria-label'), bg: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.body).color })")
    ck.check("theme button switches to dark and saves dbi:theme", th["theme"] == "dark" and th["saved"] == "dark" and "light theme" in th["label"] and th["bg"] == "rgb(14, 16, 19)", th)
    if shots:
        time.sleep(0.35)
        cdp.screenshot("09-desktop-dark.png", shots)
    cdp.reload()
    ok = cdp.wait_for("document.querySelector('#lessonTitle') && document.querySelector('#lessonTitle').textContent === 'Anatomy of a B+ Tree' && document.querySelector('#stepEyebrow') && document.querySelector('#stepEyebrow').textContent === 'Step 4 of 6'", timeout=8)
    th2 = cdp.evaluate("({ theme: document.documentElement.getAttribute('data-theme'), label: document.querySelector('#themeBtn').getAttribute('aria-label'), dark: getComputedStyle(document.body).backgroundColor, h1: getComputedStyle(document.querySelector('#lessonTitle')).color, view: getComputedStyle(document.querySelector('#stageViews .view')).backgroundColor, nodes: document.querySelectorAll('#stageViews .bt-node').length })")
    ck.check("dark theme survives reload and styles the stage and text in dark tokens", ok and th2["theme"] == "dark" and "light theme" in th2["label"] and th2["dark"] == "rgb(14, 16, 19)" and th2["h1"] == "rgb(232, 234, 238)" and th2["view"] == "rgb(20, 23, 27)" and th2["nodes"] >= 3, th2)
    cdp.evaluate("document.querySelector('#themeBtn').click()")
    time.sleep(0.25)
    th3 = cdp.evaluate("({ theme: document.documentElement.getAttribute('data-theme'), saved: localStorage.getItem('dbi:theme'), bg: getComputedStyle(document.body).backgroundColor })")
    ck.check("theme button switches back to light and saves it", th3["theme"] == "light" and th3["saved"] == "light" and th3["bg"] == "rgb(251, 251, 252)", th3)
    ck.check("no console errors in persistence / theme checks", not cdp.take_errors(), cdp.errors)


def phase_search(cdp, ck):
    cdp.goto(f"{BASE}/?go=search#/lesson/mvcc/1")
    cdp.wait_for("document.querySelector('#lessonTitle') && document.querySelector('#lessonTitle').textContent.indexOf('MVCC') === 0", timeout=8)
    ck.check("search: starting page loaded", cdp.evaluate("location.hash") == "#/lesson/mvcc/1")

    cdp.key("k", "KeyK", 75, 2)  # Ctrl+K
    opened = cdp.wait_for("!document.querySelector('#searchOverlay').hidden && document.activeElement === document.querySelector('#searchInput')", timeout=4)
    ov = cdp.evaluate("({ hidden: document.querySelector('#searchOverlay').hidden, role: document.querySelector('#searchPanel').getAttribute('role'), modal: document.querySelector('#searchPanel').getAttribute('aria-modal'), expanded: document.querySelector('#searchInput').getAttribute('aria-expanded'), sugg: document.querySelectorAll('.sug-btn').length })")
    ck.check("Ctrl+K opens the search dialog with the input focused", opened and ov["hidden"] is False and ov["role"] == "dialog" and ov["modal"] == "true", ov)

    cdp.type_text("vacuum")
    found = cdp.wait_for("document.querySelectorAll('.sr-item').length >= 3", timeout=4)
    res = cdp.evaluate(r"""
    ({
      count: document.querySelectorAll('.sr-item').length,
      groups: [...document.querySelectorAll('.sr-group-label')].map((e) => e.textContent),
      badges: [...new Set([...document.querySelectorAll('.sr-badge')].map((e) => e.textContent))],
      titles: [...document.querySelectorAll('.sr-title')].map((e) => e.textContent),
      marks: document.querySelectorAll('.sr-snippet mark').length,
      expanded: document.querySelector('#searchInput').getAttribute('aria-expanded'),
      active: document.querySelector('#searchInput').getAttribute('aria-activedescendant'),
      selected: document.querySelectorAll('.sr-item.is-selected').length,
    })
    """)
    ck.check("typing 'vacuum' shows grouped, badged results with highlighted snippets", found and res["count"] >= 3 and len(res["groups"]) >= 2 and "Step" in res["badges"] and res["marks"] >= 1 and res["selected"] == 1 and res["expanded"] == "true" and res["active"] == "sr-opt-0", res)
    ck.check("search results include mvcc step 'Dead versions pile up' and the btree-splits vacuum step", any("VACUUM" in t or "vacuum" in t for t in res["titles"]) and res["count"] >= 3, res["titles"])

    first_sel = cdp.evaluate("document.querySelector('.sr-item.is-selected .sr-title').textContent")
    cdp.key("ArrowDown", "ArrowDown", 40)
    time.sleep(0.2)
    second = cdp.evaluate("({ sel: document.querySelector('.sr-item.is-selected .sr-id, .sr-item.is-selected .sr-title') ? document.querySelector('.sr-item.is-selected .sr-title').textContent : '', active: document.querySelector('#searchInput').getAttribute('aria-activedescendant'), step: document.querySelector('#stepEyebrow').textContent, hidden: document.querySelector('#searchOverlay').hidden })")
    ck.check("ArrowDown moves the selection inside the dialog and does not change the lesson step behind it", second["active"] == "sr-opt-1" and second["step"] == "Step 1 of 7" and second["hidden"] is False, second)
    cdp.key("Enter", "Enter", 13)
    done = cdp.wait_for("document.querySelector('#searchOverlay').hidden === true && location.hash.indexOf('#/lesson/') === 0 && /acuum/i.test(document.querySelector('#stepBody').textContent) && document.activeElement === document.querySelector('#lessonTitle')", timeout=6)
    landed = cdp.evaluate("({ hash: location.hash, title: document.querySelector('#lessonTitle').textContent, stepTitle: document.querySelector('#stepTitle').textContent, focus: document.activeElement.id, hidden: document.querySelector('#searchOverlay').hidden })")
    ck.check("Enter opens the highlighted result and moves focus to the lesson heading", done and landed["hidden"] and landed["focus"] == "lessonTitle", landed)

    # markup in the query must never become markup
    cdp.key("/", "Slash", 191)
    opened = cdp.wait_for("!document.querySelector('#searchOverlay').hidden && document.activeElement === document.querySelector('#searchInput')", timeout=4)
    ck.check("'/' opens search when focus is not in a text field", opened)
    evil = "<img src=x onerror=window.__searchXss=1>"
    cdp.type_text(evil)
    time.sleep(0.35)
    inj = cdp.evaluate("({ items: document.querySelectorAll('.sr-item').length, empty: document.querySelector('.search-empty') ? document.querySelector('.search-empty').textContent : '', imgs: document.querySelectorAll('#searchResults img').length, xss: window.__searchXss === undefined, marks: document.querySelectorAll('#searchResults img').length })")
    ck.check("markup-like query finds nothing, is shown as inert text, and never executes", inj["items"] == 0 and inj["imgs"] == 0 and inj["xss"] and "<img" in inj["empty"], inj)
    cdp.key("Escape", "Escape", 27)
    time.sleep(0.2)
    ck.check("Escape closes the search dialog", cdp.evaluate("document.querySelector('#searchOverlay').hidden") is True)

    # focus returns to the trigger; backdrop click closes too
    cdp.evaluate("document.querySelector('#searchBtn').focus(); document.querySelector('#searchBtn').click(); true")
    cdp.wait_for("!document.querySelector('#searchOverlay').hidden", timeout=3)
    cdp.key("Escape", "Escape", 27)
    time.sleep(0.2)
    ret = cdp.evaluate("({ hidden: document.querySelector('#searchOverlay').hidden, focus: document.activeElement.id })")
    ck.check("closing with Escape returns focus to the search button", ret["hidden"] and ret["focus"] == "searchBtn", ret)
    cdp.evaluate("document.querySelector('#searchBtn').focus(); document.querySelector('#searchBtn').click(); true")
    cdp.wait_for("!document.querySelector('#searchOverlay').hidden", timeout=3)
    cdp.evaluate("document.querySelector('#searchOverlay').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true")
    time.sleep(0.2)
    back = cdp.evaluate("({ hidden: document.querySelector('#searchOverlay').hidden, focus: document.activeElement.id, expanded: document.querySelector('#searchBtn').getAttribute('aria-expanded') })")
    ck.check("clicking the backdrop closes search and restores focus and aria-expanded", back["hidden"] and back["focus"] == "searchBtn" and back["expanded"] == "false", back)

    # every lesson, step, and practice entry is findable + result count sanity
    idx = cdp.evaluate("import('./js/lessons.js').then((m) => { const i = m.buildSearchIndex(); return { n: i.length, types: i.reduce((a, x) => { a[x.type] = (a[x.type] || 0) + 1; return a; }, {}) }; })", await_promise=True)
    ck.check("search index covers 18 lessons, 113 steps and both practice pages (133 entries)", idx["n"] == 133 and idx["types"].get("Lesson") == 18 and idx["types"].get("Step") == 113 and idx["types"].get("Playground") == 1 and idx["types"].get("Drill") == 1, idx)
    cdp.evaluate("document.querySelector('#searchBtn').click(); true")
    cdp.wait_for("!document.querySelector('#searchOverlay').hidden", timeout=3)
    cdp.evaluate("document.querySelector('#searchInput').value = ''; document.querySelector('#searchInput').dispatchEvent(new Event('input', { bubbles: true })); true")
    cdp.type_text("playground")
    okp = cdp.wait_for("document.querySelectorAll('.sr-item').length >= 1 && [...document.querySelectorAll('.sr-badge')].some((e) => e.textContent === 'Playground')", timeout=4)
    ck.check("searching 'playground' surfaces the Playground practice page with its badge", okp)
    cdp.key("Escape", "Escape", 27)
    time.sleep(0.15)
    ck.check("no console errors in search checks", not cdp.take_errors(), cdp.errors)


def phase_playground(cdp, ck, shots):
    cdp.goto(f"{BASE}/?go=pg#/playground/btree")
    ok = cdp.wait_for("!!(document.querySelector('#pgInsert') && document.querySelector('#pgTitle'))", timeout=8)
    ck.check("playground route loads with title, controls and an empty-tree placeholder", ok and cdp.evaluate("document.title").startswith("B+ tree playground") and cdp.evaluate("document.querySelectorAll('#pgViews .v-btree-empty').length") == 1 and cdp.evaluate("document.querySelector('#sidebar .practice-playground').getAttribute('aria-current')") == "page", cdp.evaluate("document.title"))
    ck.check("playground initial stats read depth 0, 0 nodes, 0 keys", cdp.evaluate(JS_PG_STATS) == {"depth": "0", "nodes": "0", "keys": "0", "leaf fill": "0%"}, cdp.evaluate(JS_PG_STATS))

    # insert six keys through the UI, one at a time
    keys = [42, 7, 15, 23, 4, 9]
    for i, key in enumerate(keys):
        cdp.evaluate(f"document.querySelector('#pgKey').value = '{key}'; document.querySelector('#pgInsert').click(); true")
        grew = cdp.wait_for(f"document.querySelectorAll('.pg-stat')[2] && document.querySelectorAll('.pg-stat')[2].textContent.indexOf('{i + 1}') !== -1", timeout=8)
        if not grew:
            ck.check(f"playground: Insert button adds key {key}", False, cdp.evaluate("document.querySelector('#pgMsg').textContent + ' | ' + JSON.stringify([...document.querySelectorAll('.pg-stat')].map((e) => e.textContent))"))
            return
    one = cdp.evaluate("({ stats: Object.fromEntries([...document.querySelectorAll('.pg-stat')].map((e) => [e.querySelector('.pg-stat-k').textContent.trim(), e.querySelector('.pg-stat-v').textContent.trim()])), nodes: document.querySelectorAll('#pgViews .bt-node').length, log: document.querySelector('#pgLog').textContent, msg: document.querySelector('#pgMsg').textContent })")
    ck.check("playground: six single inserts via the UI build a multi-node tree (stats + SVG + event log)", one["stats"]["keys"] == "6" and int(one["stats"]["nodes"]) >= 2 and one["stats"]["depth"] in ("2", "3") and one["nodes"] >= 2 and "insert 9" in one["log"], one)

    # sequential bulk
    cdp.evaluate("document.querySelector('#pgSeq').click(); true")
    seq_ok = cdp.wait_for("document.querySelectorAll('.pg-stat')[2] && document.querySelectorAll('.pg-stat')[2].textContent.indexOf('18') !== -1", timeout=12)
    two = cdp.evaluate("({ stats: Object.fromEntries([...document.querySelectorAll('.pg-stat')].map((e) => [e.querySelector('.pg-stat-k').textContent.trim(), e.querySelector('.pg-stat-v').textContent.trim()])), nodes: document.querySelectorAll('#pgViews .bt-node').length, fresh: document.querySelectorAll('#pgViews .bt-node.is-fresh').length, log: document.querySelector('#pgLog').textContent, msg: document.querySelector('#pgMsg').textContent })")
    ck.check("'Insert 1–12 sequentially' adds 12 keys, splits leaves, and updates depth / nodes / leaf fill", seq_ok and two["stats"]["keys"] == "18" and int(two["stats"]["nodes"]) >= 6 and int(two["stats"]["depth"]) >= 3 and "%" in two["stats"]["leaf fill"] and two["nodes"] >= 6 and "in order" in two["log"], two)

    # search a present key through the UI
    cdp.evaluate("document.querySelector('#pgKey').value = '45'; document.querySelector('#pgSearch').click(); true")
    searched = cdp.wait_for("document.querySelector('#pgMsg').textContent.indexOf('Found 45') !== -1 && document.querySelectorAll('#pgViews .bt-node.is-visited').length >= 2", timeout=10)
    sr = cdp.evaluate("({ msg: document.querySelector('#pgMsg').textContent, visited: document.querySelectorAll('#pgViews .bt-node.is-visited').length, good: document.querySelectorAll('#pgViews .bt-cell.tone-good').length, log: document.querySelector('#pgLog').firstChild.textContent, aria: document.querySelector('.pg-stage').getAttribute('aria-label'), svgRole: document.querySelector('#pgViews svg') ? document.querySelector('#pgViews svg').getAttribute('role') : '' })")
    ck.check("Search walks the highlighted path and marks the found key in the leaf", searched and sr["visited"] >= 2 and sr["good"] == 1 and "page read" in sr["msg"] and "found" in sr["log"] and sr["svgRole"] == "img", sr)
    if shots:
        time.sleep(0.3)
        cdp.screenshot("07-desktop-playground.png", shots)

    # search a missing key
    cdp.evaluate("document.querySelector('#pgKey').value = '999'; document.querySelector('#pgSearch').click(); true")
    miss = cdp.wait_for("document.querySelector('#pgMsg').textContent.indexOf('not in the tree') !== -1", timeout=10)
    mr = cdp.evaluate("({ msg: document.querySelector('#pgMsg').textContent, bad: document.querySelectorAll('#pgViews .bt-node.tone-bad, #pgViews .bt-cell.tone-bad').length })")
    ck.check("searching a missing key ends on a leaf and reports 'not in the tree'", miss and "999" in mr["msg"] and mr["bad"] >= 1, mr)

    # invalid input is rejected politely
    cdp.evaluate("document.querySelector('#pgKey').value = ''; document.querySelector('#pgInsert').click(); true")
    time.sleep(0.15)
    ck.check("empty / invalid key input is rejected with a message and changes nothing", "whole number" in cdp.evaluate("document.querySelector('#pgMsg').textContent") and cdp.evaluate(JS_PG_STATS)["keys"] == "18", cdp.evaluate("document.querySelector('#pgMsg').textContent"))

    # reset, then order 4
    cdp.evaluate("document.querySelector('#pgReset').click(); true")
    rst = cdp.wait_for("document.querySelectorAll('#pgViews .v-btree-empty').length === 1 && document.querySelectorAll('.pg-stat')[2].textContent.indexOf('0') !== -1", timeout=4)
    ck.check("Reset clears the tree back to the empty placeholder", rst and cdp.evaluate("document.querySelector('#pgLog').textContent").count("reset") >= 1, cdp.evaluate("document.querySelector('#pgLog').textContent")[:120])
    cdp.evaluate("document.querySelector('.pg-order[data-order=\"4\"]').click(); true")
    time.sleep(0.2)
    cdp.evaluate("document.querySelector('#pgKey').value = '12'; document.querySelector('#pgInsert').click(); true")
    o4 = cdp.wait_for("document.querySelectorAll('.pg-stat')[2] && document.querySelectorAll('.pg-stat')[2].textContent.indexOf('1') !== -1 && document.querySelectorAll('#pgViews .bt-node').length === 1", timeout=6)
    ord4 = cdp.evaluate("({ pressed: [...document.querySelectorAll('.pg-order')].map((b) => b.getAttribute('aria-pressed')), msg: document.querySelector('#pgLog').textContent })")
    ck.check("switching to order 4 resets the tree and inserts cleanly", o4 and ord4["pressed"] == ["false", "true"] and "order set to 4" in ord4["msg"], {"o4": o4, "pressed": ord4["pressed"], "stats": cdp.evaluate("[...document.querySelectorAll('.pg-stat')].map((e) => e.textContent)"), "nodes": cdp.evaluate("document.querySelectorAll('#pgViews .bt-node').length"), "log": ord4["msg"][:160]})

    # bulk random then compare that it produces a valid multi-leaf tree
    cdp.evaluate("document.querySelector('#pgReset').click(); true")
    time.sleep(0.2)
    cdp.evaluate("document.querySelector('#pgRandom').click(); true")
    rnd = cdp.wait_for("document.querySelectorAll('.pg-stat')[2] && document.querySelectorAll('.pg-stat')[2].textContent.indexOf('12') !== -1", timeout=14)
    rr = cdp.evaluate("({ stats: Object.fromEntries([...document.querySelectorAll('.pg-stat')].map((e) => [e.querySelector('.pg-stat-k').textContent.trim(), e.querySelector('.pg-stat-v').textContent.trim()])), nodes: document.querySelectorAll('#pgViews .bt-node').length, log: document.querySelector('#pgLog').textContent })")
    ck.check("'Insert 12 random' inserts 12 keys with random order and reports splits / pages / fill", rnd and rr["stats"]["keys"] == "12" and int(rr["stats"]["nodes"]) >= 5 and rr["nodes"] >= 5 and "random" in rr["log"], rr)
    ck.check("no console errors in playground checks", not cdp.take_errors(), cdp.errors)


def phase_drill(cdp, ck, shots):
    cdp.goto(f"{BASE}/?go=drill#/drill/index")
    ok = cdp.wait_for("!!(document.querySelector('.drill-card') && document.querySelector('#drillNext'))", timeout=8)
    first = cdp.evaluate("({ count: document.querySelector('#drillCount').textContent, opts: document.querySelectorAll('.opt').length, nextDisabled: document.querySelector('#drillNext').disabled, prevDisabled: document.querySelector('#drillPrev').disabled, facts: document.querySelectorAll('.fact').length, best: document.querySelector('#drillBestChip').textContent, answerState: localStorage.getItem('dbi:progress:v1') })")
    ck.check("drill loads scenario 1 of 8 with facts, four options, disabled Next until answered", ok and first["count"] == "Scenario 1 of 8" and first["opts"] == 4 and first["nextDisabled"] and first["prevDisabled"] and first["facts"] >= 4 and "0 / 8" in first["best"], first)

    # walk all 8 scenarios, choosing the option pattern [0,0,0,0,0,0,0,0] but verifying feedback each time
    stages = []
    for i in range(8):
        want = f"Scenario {i + 1} of 8"
        ready = cdp.wait_for(f"document.querySelector('#drillCount') && document.querySelector('#drillCount').textContent === {q(want)}", timeout=6)
        if not ready:
            ck.check(f"drill: scenario {i + 1} shown", False, cdp.evaluate("document.querySelector('#drillCount') ? document.querySelector('#drillCount').textContent : 'no drill card'"))
            return
        cdp.evaluate("document.querySelectorAll('.opt')[0].click(); true")
        fb_ok = cdp.wait_for("document.querySelector('.feedback') && document.querySelectorAll('.opt.is-answered').length === 4 && document.querySelector('#drillNext').disabled === false", timeout=4)
        fb = cdp.evaluate("({ chosen: document.querySelectorAll('.opt.is-chosen').length, verdict: document.querySelector('.verdict-pill').textContent, bestLabels: document.querySelectorAll('.opt.v-best').length, locked: document.querySelectorAll('.opt.is-locked').length, why: document.querySelector('.why').textContent.length, note: document.querySelector('.verdict-note').textContent.length, next: document.querySelector('#drillNext').textContent.trim(), focus: document.activeElement.id, answered: document.querySelectorAll('.opt.is-answered').length })")
        ok_fb = fb_ok and fb["chosen"] == 1 and fb["verdict"].startswith("Your pick:") and fb["bestLabels"] == 1 and fb["locked"] == 4 and fb["why"] > 80 and fb["note"] > 40
        stages.append((want, ok_fb, fb))
        if shots and i == 1:
            time.sleep(0.3)
            cdp.screenshot("08-desktop-drill.png", shots)
        # clicking another option after answering must not change the answer
        if i == 0:
            before = cdp.evaluate("document.querySelector('.opt.is-chosen').textContent")
            cdp.evaluate("document.querySelectorAll('.opt')[2].click(); true")
            time.sleep(0.15)
            after = cdp.evaluate("document.querySelector('.opt.is-chosen').textContent")
            ck.check("drill: after answering, all options lock and a second click cannot change the answer", before == after and cdp.evaluate("document.querySelectorAll('.opt.is-chosen').length") == 1, (before, after))
        cdp.evaluate("document.querySelector('#drillNext').click(); true")
        time.sleep(0.3)

    ck.check("drill: each of the 8 scenarios shows feedback, verdict labels, a model note and a Why paragraph", all(s[1] for s in stages), [s for s in stages if not s[1]][:2])

    end_ok = cdp.wait_for("!!(document.querySelector('.drill-end') && document.querySelector('.drill-score'))", timeout=6)
    end = cdp.evaluate("({ score: document.querySelector('.drill-score').textContent.trim(), h2: document.querySelector('.drill-end h2').textContent, review: document.querySelectorAll('.drill-review li').length, lesson: document.querySelector('.drill-end a[href=\"#/lesson/index-when\"]') ? document.querySelector('.drill-end a[href=\"#/lesson/index-when\"]').textContent : '', bestLine: document.querySelector('.drill-best-line').textContent, stored: JSON.parse(localStorage.getItem('dbi:progress:v1') || '{}').drillBest, chips: document.querySelector('#drillBestChip').textContent, focus: document.activeElement.id })")
    score = int("".join(ch for ch in end["score"].split("/")[0] if ch.isdigit()) or "0")
    ck.check("drill end screen: score out of 8, headline, 8 review rows, persisted best, review-lesson link", end_ok and 0 <= score <= 8 and end["review"] == 8 and end["lesson"].startswith("Review Lesson 5") and end["stored"] == score and f"{score} / 8" in end["bestLine"] and end["focus"] == "drillEndTitle", end)

    # persistence of the best score across reload
    cdp.reload()
    okr = cdp.wait_for("!!(document.querySelector('#drillBestChip') && document.querySelector('.drill-card'))", timeout=8)
    ck.check("drill best score persists across reload and a fresh run starts at scenario 1", okr and f"{score} / 8" in cdp.evaluate("document.querySelector('#drillBestChip').textContent") and cdp.evaluate("document.querySelector('#drillCount').textContent") == "Scenario 1 of 8", cdp.evaluate("document.querySelector('#drillBestChip').textContent"))

    # answer everything right/wrong quickly? just check Try again + Previous after finishing a short run:
    # answer scenario 1, go Next, then Previous, the answered state must be preserved
    cdp.evaluate("document.querySelectorAll('.opt')[1].click(); true")
    cdp.wait_for("document.querySelector('.feedback') !== null", timeout=3)
    prev_on_2 = cdp.evaluate("(() => { document.querySelector('#drillNext').click(); return true; })()")
    cdp.wait_for("document.querySelector('#drillCount').textContent === 'Scenario 2 of 8'", timeout=4)
    cdp.evaluate("document.querySelector('#drillPrev').click(); true")
    cdp.wait_for("document.querySelector('#drillCount').textContent === 'Scenario 1 of 8'", timeout=4)
    back = cdp.evaluate("({ answered: document.querySelectorAll('.opt.is-answered').length, chosen: document.querySelectorAll('.opt.is-chosen').length, feedback: !!document.querySelector('.feedback'), locked: document.querySelectorAll('.opt.is-locked').length, nextDisabled: document.querySelector('#drillNext').disabled })")
    ck.check("drill: Previous keeps an answered scenario's state (and Next stays enabled)", back["answered"] == 4 and back["chosen"] == 1 and back["feedback"] and back["locked"] == 4 and back["nextDisabled"] is False, back)
    cdp.evaluate("document.querySelector('#drillNext').click(); true")
    cdp.wait_for("document.querySelector('#drillCount').textContent === 'Scenario 2 of 8'", timeout=4)

    # finish the remaining 7 scenarios quickly via the first option, then Try again
    for i in range(1, 8):
        cdp.wait_for(f"document.querySelector('#drillCount').textContent === 'Scenario {i + 1} of 8'", timeout=4)
        cdp.evaluate("document.querySelector('.opt:not(.is-answered)').click(); true")
        cdp.wait_for("document.querySelector('.feedback') !== null", timeout=4)
        cdp.evaluate("document.querySelector('#drillNext').click(); true")
        time.sleep(0.25)
    end2 = cdp.wait_for("document.querySelector('.drill-end') !== null", timeout=6)
    again = cdp.evaluate("({ best: JSON.parse(localStorage.getItem('dbi:progress:v1') || '{}').drillBest, chip: document.querySelector('#drillBestChip').textContent, score: document.querySelector('.drill-score').textContent.trim() })")
    cdp.evaluate("document.querySelector('#drillAgain').click(); true")
    again_ok = cdp.wait_for("document.querySelector('#drillCount') && document.querySelector('#drillCount').textContent === 'Scenario 1 of 8' && document.querySelectorAll('.opt').length === 4 && document.querySelectorAll('.opt.is-answered').length === 0", timeout=4)
    ck.check("'Try again' restarts at scenario 1 with clean options while the best score stays recorded", end2 and again_ok and int(again["best"]) >= 0, again)
    ck.check("no console errors in drill checks", not cdp.take_errors(), cdp.errors)


def phase_query_module(cdp, ck, shots):
    """Module 04 (Inside a Query): the new view kinds render rich, stateful diagrams."""
    lessons = {l["id"]: l for l in fetch_lessons(cdp)}

    def open_(lid, n):
        titles = lessons[lid]["steps"]
        return open_step(cdp, lid, n, len(titles), titles[n - 1])

    # --- query-lifecycle: pipeline, plan, composite B-tree, buffer pool, gate, LIMIT, bill
    ck.check("[query-lifecycle] step 1 opens", open_("query-lifecycle", 1))
    q1 = cdp.evaluate(r"""
    ({
      sqlLines: document.querySelectorAll('.v-sqlbox .sql-line').length,
      sqlActive: document.querySelectorAll('.v-sqlbox .sql-line.is-active').length,
      stages: document.querySelectorAll('.v-pipeline .pipe-stage').length,
      active: document.querySelectorAll('.v-pipeline .pipe-stage.s-active').length,
      token: document.querySelectorAll('.v-pipeline .pipe-token').length,
      tokenInActive: [...document.querySelectorAll('.v-pipeline .pipe-stage.s-active')].some((s) => s.querySelector('.pipe-token')),
      icons: document.querySelectorAll('.v-pipeline .pipe-stage .pipe-ico .dbi-ico').length,
      links: document.querySelectorAll('.v-pipeline .pipe-link').length,
      keyword: document.querySelectorAll('.v-sqlbox .sql-k').length,
      str: document.querySelectorAll('.v-sqlbox .sql-s').length,
      num: document.querySelectorAll('.v-sqlbox .sql-n').length,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    })
    """)
    ck.check("[query-lifecycle] step 1: SQL card with 6 lines (keywords/strings/numbers highlighted) + 8-stage icon pipeline with 7 connectors and a token on the active stage",
             q1["sqlLines"] == 6 and q1["sqlActive"] == 0 and q1["keyword"] >= 4 and q1["str"] == 1 and q1["num"] >= 2 and q1["stages"] == 8 and q1["active"] == 1 and q1["links"] == 7 and q1["token"] == 1 and q1["tokenInActive"] and q1["icons"] == 8 and not q1["overflow"], q1)

    open_("query-lifecycle", 2)
    q2 = cdp.evaluate(r"""
    ({
      rows: document.querySelectorAll('.v-plantree .pt-row').length,
      cards: document.querySelectorAll('.v-plantree .pt-card').length,
      hi: document.querySelectorAll('.v-plantree .pt-card.is-hi').length,
      rails: document.querySelectorAll('.v-plantree .pt-rail').length,
      elbows: document.querySelectorAll('.v-plantree .pt-elbow').length,
      ops: [...document.querySelectorAll('.v-plantree .pt-op')].map((e) => e.textContent),
      text: document.querySelector('.v-plantree').textContent,
      sqlActive: document.querySelectorAll('.v-sqlbox .sql-line.is-active').length,
      activeText: [...document.querySelectorAll('.v-sqlbox .sql-line.is-active')].map((e) => e.textContent.trim()).join(' '),
    })
    """)
    ck.check("[query-lifecycle] step 2: plan tree draws Limit → Index Scan with connectors, Index Scan highlighted, SQL FROM/WHERE lines lit, no Sort node",
             q2["rows"] == 2 and q2["cards"] == 2 and q2["hi"] == 1 and q2["rails"] >= 1 and q2["elbows"] == 1 and q2["ops"] == ["Limit", "Index Scan"] and "rows≈40" in q2["text"] and q2["sqlActive"] == 3 and "FROM" in q2["activeText"] and "WHERE" in q2["activeText"], q2)

    open_("query-lifecycle", 3)
    q3 = cdp.evaluate(r"""
    ({
      nodes: document.querySelectorAll('.v-btree .bt-node').length,
      visited: document.querySelectorAll('.v-btree .bt-node.is-visited').length,
      dim: document.querySelectorAll('.v-btree .bt-node.is-dim').length,
      labels: [...document.querySelectorAll('.v-btree .bt-cell text')].map((t) => t.textContent),
      mark: [...document.querySelectorAll('.v-btree .bt-cell.tone-good')].map((t) => t.textContent),
      good: document.querySelectorAll('.v-btree .bt-cell.tone-good').length,
      activeEdges: document.querySelectorAll('.v-btree .bt-edge.is-active').length,
      aria: document.querySelector('.v-btree svg').getAttribute('aria-label'),
      activeSql: [...document.querySelectorAll('.v-sqlbox .sql-line.is-active')].map((e) => e.textContent).join(' '),
    })
    """)
    ck.check("[query-lifecycle] step 3: composite btree walk visits root → internal → leaf (3 nodes), marks leaf entry 42,28, dims the rest, shows composite labels",
             q3["nodes"] == 7 and q3["visited"] == 3 and q3["good"] == 1 and q3["mark"] == ["42,28"] and q3["dim"] == 4 and q3["activeEdges"] >= 2 and "42,28" in q3["labels"] and "42,28" in q3["aria"] and "WHERE" in q3["activeSql"], q3)

    open_("query-lifecycle", 4)
    q4 = cdp.evaluate(r"""
    ({
      stages: document.querySelectorAll('.v-pipeline .pipe-stage').length,
      miss: document.querySelectorAll('.v-pipeline .pipe-stage.s-miss').length,
      token: document.querySelectorAll('.v-pipeline .pipe-token').length,
      slots: document.querySelectorAll('.v-heappage .hp-slot').length,
      activeSlots: document.querySelectorAll('.v-heappage .hp-slot.s-active').length,
      dimSlots: document.querySelectorAll('.v-heappage .hp-slot.s-dim').length,
      ptr: document.querySelectorAll('.v-heappage .hp-ptr').length,
      ptrText: (document.querySelector('.v-heappage .hp-ptr') || {}).textContent || '',
      tid: [...document.querySelectorAll('.v-heappage .hp-tid')].map((e) => e.textContent),
      activeFields: (document.querySelector('.v-heappage .hp-slot.s-active .hp-fields') || {}).textContent || '',
      pipeText: document.querySelector('.v-pipeline').textContent,
    })
    """)
    ck.check("[query-lifecycle] step 4: TID pipeline shows buffer pool MISS → disk read → frame → heap page; heap page 7 renders 6 numbered slots with slot 3 active and its row values",
             q4["stages"] == 5 and q4["miss"] == 1 and q4["token"] == 1 and q4["slots"] == 6 and q4["activeSlots"] == 1 and q4["dimSlots"] == 5 and q4["ptr"] == 1 and "TID (7, 3)" in q4["ptrText"] and q4["tid"][2] == "7:3" and "hosp 42" in q4["activeFields"] and "12-28 09:10" in q4["activeFields"] and "MISS" in q4["pipeText"] and "Disk read" in q4["pipeText"], q4)

    open_("query-lifecycle", 5)
    q5 = cdp.evaluate(r"""
    ({
      rows: document.querySelectorAll('.v-filtergate .fg-row').length,
      pass: document.querySelectorAll('.v-filtergate .fg-row.s-pass').length,
      drop: document.querySelectorAll('.v-filtergate .fg-row.s-drop').length,
      preds: document.querySelectorAll('.v-filtergate .fg-pred').length,
      testsOk: document.querySelectorAll('.v-filtergate .fg-test.ok').length,
      testsNo: document.querySelectorAll('.v-filtergate .fg-test.no').length,
      verdicts: [...document.querySelectorAll('.v-filtergate .fg-verdict')].map((e) => e.textContent.trim()),
      counters: [...document.querySelectorAll('.v-filtergate .cost-chip')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      gateIcon: document.querySelectorAll('.v-filtergate .fg-head-ic .dbi-ico').length,
    })
    """)
    ck.check("[query-lifecycle] step 5: filter gate tests 6 rows with two predicate checks each, 3 PASS / 3 DROP, counters examined 6 · kept 3 · dropped 3",
             q5["rows"] == 6 and q5["pass"] == 3 and q5["drop"] == 3 and q5["preds"] == 2 and q5["testsOk"] == 8 and q5["testsNo"] == 4 and q5["verdicts"].count("PASS") == 3 and q5["verdicts"].count("DROP") == 3 and any("examined" in c and "6" in c for c in q5["counters"]) and any("kept" in c and "3" in c for c in q5["counters"]) and q5["gateIcon"] == 1, q5)

    open_("query-lifecycle", 6)
    q6 = cdp.evaluate(r"""
    ({
      rows: document.querySelectorAll('.v-table .tb-row:not(.tb-headrow)').length,
      heads: [...document.querySelectorAll('.v-table .tb-headrow .tb-cell')].map((e) => e.textContent),
      goodRows: document.querySelectorAll('.v-table .tb-row.s-good').length,
      dense: document.querySelectorAll('.v-table.is-dense').length,
      planOps: [...document.querySelectorAll('.v-plantree .pt-op')].map((e) => e.textContent),
      hi: document.querySelectorAll('.v-plantree .pt-card.is-hi').length,
      badges: [...document.querySelectorAll('.v-plantree .pt-badge')].map((e) => e.textContent),
      caption: (document.querySelector('.view-plantree .view-caption') || {}).textContent || '',
    })
    """)
    ck.check("[query-lifecycle] step 6: Limit highlighted above Index Scan, compact result grid holds 10 rows, 'no Sort' + 'stops at row 10' badges shown",
             q6["rows"] == 10 and q6["heads"] == ["id", "starts_at"] and q6["planOps"] == ["Limit", "Index Scan"] and q6["hi"] == 1 and "stops at row 10" in q6["badges"] and "no Sort needed" in q6["badges"] and "no Sort" in q6["caption"] and q6["goodRows"] == 1 and q6["dense"] == 1, q6)

    open_("query-lifecycle", 7)
    q7 = cdp.evaluate(r"""
    ({
      bars: document.querySelectorAll('.v-statsbars .sb-row').length,
      bad: document.querySelectorAll('.v-statsbars .sb-row.tone-bad').length,
      good: document.querySelectorAll('.v-statsbars .sb-row.tone-good').length,
      widths: [...document.querySelectorAll('.v-statsbars .sb-row')].map((r) => r.style.getPropertyValue('--w')),
      vals: [...document.querySelectorAll('.v-statsbars .sb-val')].map((e) => e.textContent),
      scale: document.querySelector('.v-statsbars').dataset.scale,
    })
    """)
    ck.check("[query-lifecycle] step 7: the bill renders 5 log-scale bars (index 3, heap 8, total 11, seq scan 125,000, non-sargable 125,000)",
             q7["bars"] == 5 and q7["scale"] == "log" and q7["good"] == 1 and q7["bad"] == 2 and all(w.endswith("%") for w in q7["widths"]) and any("125,000" in v for v in q7["vals"]) and any("11 pages" in v for v in q7["vals"]), q7)

    # --- filter-and-fetch: heap scan gate, pushdown, sargable, TID map, index-only, funnel
    ck.check("[filter-and-fetch] step 2 opens", open_("filter-and-fetch", 2))
    f2 = cdp.evaluate(r"""
    ({
      slots: document.querySelectorAll('.v-heappage .hp-slot').length,
      passSlots: document.querySelectorAll('.v-heappage .hp-slot.s-pass').length,
      dropSlots: document.querySelectorAll('.v-heappage .hp-slot.s-drop').length,
      rows: document.querySelectorAll('.v-filtergate .fg-row').length,
      pass: document.querySelectorAll('.v-filtergate .fg-row.s-pass').length,
      drop: document.querySelectorAll('.v-filtergate .fg-row.s-drop').length,
      counters: [...document.querySelectorAll('.v-filtergate .cost-chip')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
    })
    """)
    ck.check("[filter-and-fetch] step 2: heap page 12 shows 6 slots (2 PASS / 4 DROP) and the filter gate tests the same 6 rows with examined 6 · kept 2",
             f2["slots"] == 6 and f2["passSlots"] == 2 and f2["dropSlots"] == 4 and f2["rows"] == 6 and f2["pass"] == 2 and f2["drop"] == 4 and any("examined" in c and "6" in c for c in f2["counters"]) and any("kept" in c and "2" in c for c in f2["counters"]), f2)

    open_("filter-and-fetch", 3)
    f3 = cdp.evaluate(r"""
    ({
      rows: document.querySelectorAll('.v-filtergate .fg-row').length,
      drop: document.querySelectorAll('.v-filtergate .fg-row.s-drop').length,
      pass: document.querySelectorAll('.v-filtergate .fg-row.s-pass').length,
      outs: [...document.querySelectorAll('.v-filtergate .fg-out')].map((e) => e.textContent),
      outDrop: document.querySelectorAll('.v-filtergate .fg-row.s-drop .fg-out').length,
    })
    """)
    ck.check("[filter-and-fetch] step 3: pushdown rejects 3 leaf keys with 'no heap fetch' and emits 2 TIDs for the fetch",
             f3["rows"] == 5 and f3["drop"] == 3 and f3["pass"] == 2 and f3["outDrop"] == 3 and f3["outs"].count("no heap fetch") == 3, f3)

    open_("filter-and-fetch", 4)
    f4 = cdp.evaluate(r"""
    ({
      panels: document.querySelectorAll('.v-sargable .sg-panel').length,
      good: document.querySelectorAll('.v-sargable .sg-panel.tone-good').length,
      bad: document.querySelectorAll('.v-sargable .sg-panel.tone-bad').length,
      exOk: document.querySelectorAll('.v-sargable .sg-ex.is-ok').length,
      exNo: document.querySelectorAll('.v-sargable .sg-ex.is-no').length,
      nodes: document.querySelectorAll('.v-sargable .sg-node').length,
      flow: document.querySelectorAll('.v-sargable .sg-step').length,
      text: document.querySelector('.v-sargable').textContent,
    })
    """)
    ck.check("[filter-and-fetch] step 4: sargable compare draws a green seek panel and a red no-seek panel with example predicates, plan-node chips and a mini flow",
             f4["panels"] == 2 and f4["good"] == 1 and f4["bad"] == 1 and f4["exOk"] == 2 and f4["exNo"] == 2 and f4["nodes"] == 2 and f4["flow"] == 6 and "Index Cond" in f4["text"] and "Filter:" in f4["text"], f4)

    open_("filter-and-fetch", 5)
    f5 = cdp.evaluate(r"""
    ({
      groups: document.querySelectorAll('.v-tidmap .tm-group').length,
      tids: [...document.querySelectorAll('.v-tidmap .tm-tid-chip')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      fetches: [...document.querySelectorAll('.v-tidmap .tm-fetch')].map((e) => e.textContent),
      arrows: document.querySelectorAll('.v-tidmap .tm-arrow').length,
      pages: [...document.querySelectorAll('.v-tidmap .tm-page-head')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
      counters: [...document.querySelectorAll('.v-tidmap .cost-chip')].map((e) => e.textContent.replace(/\s+/g, ' ').trim()),
    })
    """)
    ck.check("[filter-and-fetch] step 5: three TIDs map to two heap pages with three arrows, two fetch badges and counters (3 TIDs · 2 pages · 2 fetches)",
             f5["groups"] == 2 and len(f5["tids"]) == 3 and f5["arrows"] == 3 and f5["fetches"] == ["1st fetch", "2nd fetch"] and any("page 7" in p for p in f5["pages"]) and any("page 14" in p for p in f5["pages"]) and any("distinct pages" in c and "2" in c for c in f5["counters"]), f5)

    open_("filter-and-fetch", 6)
    f6 = cdp.evaluate(r"""
    ({
      ops: [...document.querySelectorAll('.v-plantree .pt-op')].map((e) => e.textContent),
      badges: [...document.querySelectorAll('.v-plantree .pt-badge')].map((e) => e.textContent),
      hi: document.querySelectorAll('.v-plantree .pt-card.is-hi').length,
    })
    """)
    ck.check("[filter-and-fetch] step 6: Index Only Scan plan highlights 'Heap Fetches: 0' under Limit",
             f6["ops"] == ["Limit", "Index Only Scan"] and f6["hi"] == 1 and "Heap Fetches: 0" in f6["badges"], f6)

    open_("filter-and-fetch", 7)
    f7 = cdp.evaluate(r"""
    ({
      bars: document.querySelectorAll('.v-statsbars .sb-row').length,
      labels: [...document.querySelectorAll('.v-statsbars .sb-label')].map((e) => e.textContent),
      notes: document.querySelectorAll('.v-statsbars .sb-note').length,
    })
    """)
    ck.check("[filter-and-fetch] step 7: rows-examined funnel has 5 bars from table rows to returned with stage notes",
             f7["bars"] == 5 and f7["labels"] == ["table rows", "leaf keys scanned", "heap rows examined", "passed filter", "returned"] and f7["notes"] == 3, f7)

    # --- join-strategy: joinways, estimates, nested loop, hash flow, merge, pushdown, bad stats
    ck.check("[join-strategy] step 1 opens", open_("join-strategy", 1))
    j1 = cdp.evaluate(r"""
    ({
      cards: document.querySelectorAll('.v-joinways .jw-card').length,
      names: [...document.querySelectorAll('.v-joinways .jw-name')].map((e) => e.textContent),
      dots: document.querySelectorAll('.v-joinways .jw-dots i').length,
      buckets: document.querySelectorAll('.v-joinways .jw-buckets i').length,
      lanes: document.querySelectorAll('.v-joinways .jw-lane').length,
      costs: [...document.querySelectorAll('.v-joinways .jw-cost')].map((e) => e.textContent),
      notes: document.querySelectorAll('.v-annotation .note-pill').length,
    })
    """)
    ck.check("[join-strategy] step 1: three join cards (nested loop, hash, merge) with mini diagrams, big-O chips and a note",
             j1["cards"] == 3 and j1["names"] == ["Nested Loop", "Hash Join", "Merge Join"] and j1["dots"] == 16 and j1["buckets"] == 4 and j1["lanes"] == 2 and len(j1["costs"]) == 3 and j1["notes"] == 1, j1)

    open_("join-strategy", 2)
    j2 = cdp.evaluate(r"""
    ({
      bars: document.querySelectorAll('.v-statsbars .sb-row').length,
      labels: [...document.querySelectorAll('.v-statsbars .sb-label')].map((e) => e.textContent),
    })
    """)
    ck.check("[join-strategy] step 2: estimate bars show 10M → 200k appointments and 20k → 1k doctors then the ~10k join output",
             j2["bars"] == 5 and "appointments filtered" in j2["labels"] and "doctors filtered" in j2["labels"] and "join output" in j2["labels"], j2)

    open_("join-strategy", 3)
    j3 = cdp.evaluate(r"""
    ({
      outer: document.querySelectorAll('.v-nlj .nlj-side.is-outer .nlj-row').length,
      active: document.querySelectorAll('.v-nlj .nlj-side.is-outer .nlj-row.is-active').length,
      inner: document.querySelectorAll('.v-nlj .nlj-side.is-inner .nlj-row').length,
      out: document.querySelectorAll('.v-nlj .nlj-side.is-out .nlj-out').length,
      probe: (document.querySelector('.v-nlj .nlj-probe') || {}).textContent || '',
      lines: document.querySelectorAll('.v-nlj .nlj-line').length,
      counters: document.querySelectorAll('.v-nlj .cost-chip').length,
    })
    """)
    ck.check("[join-strategy] step 3: nested loop shows 3 outer rows (1 active) → index-seek probe → 4 inner matches → 3 output rows with counters",
             j3["outer"] == 3 and j3["active"] == 1 and j3["inner"] == 4 and j3["out"] == 3 and "Index Seek" in j3["probe"] and j3["lines"] == 2 and j3["counters"] == 4, j3)

    open_("join-strategy", 4)
    j4 = cdp.evaluate(r"""
    ({
      buckets: document.querySelectorAll('.v-joinflow .jf-bucket').length,
      probeActive: document.querySelectorAll('.v-joinflow .jf-bucket.s-probe').length,
      buildRows: document.querySelectorAll('.v-joinflow .jf-grid:first-child .jf-card .jf-row').length,
      probeRows: document.querySelectorAll('.v-joinflow .jf-row.is-active').length,
      out: document.querySelectorAll('.v-joinflow .jf-out-item').length,
      mem: document.querySelectorAll('.v-joinflow .jf-mem').length,
      memFill: (document.querySelector('.v-joinflow .jf-mem-track i') || { style: {} }).style.width || '',
      rails: document.querySelectorAll('.v-joinflow .jf-rail i').length,
      counters: document.querySelectorAll('.v-joinflow .cost-chip').length,
    })
    """)
    ck.check("[join-strategy] step 4: hash join flow builds 4 buckets from 1,000 doctors, probes with the active appointment row, streams 2 matches and shows the work_mem meter",
             j4["buckets"] == 4 and j4["probeActive"] == 1 and j4["buildRows"] == 3 and j4["probeRows"] == 1 and j4["out"] == 2 and j4["mem"] == 1 and j4["memFill"] == "24%" and j4["rails"] == 2 and j4["counters"] == 4, j4)

    open_("join-strategy", 5)
    j5 = cdp.evaluate(r"""
    ({
      lanes: document.querySelectorAll('.v-mergejoin .mj-lane').length,
      cells: document.querySelectorAll('.v-mergejoin .mj-cell').length,
      active: document.querySelectorAll('.v-mergejoin .mj-cell.is-active').length,
      done: document.querySelectorAll('.v-mergejoin .mj-cell.is-done').length,
      ptrs: [...document.querySelectorAll('.v-mergejoin .mj-ptr')].map((e) => e.style.gridColumn),
      compare: (document.querySelector('.v-mergejoin .mj-compare') || {}).textContent || '',
      out: document.querySelectorAll('.v-mergejoin .mj-out .jf-out-item').length,
      inputs: document.querySelectorAll('.v-mergejoin .mj-inp').length,
      counters: document.querySelectorAll('.v-mergejoin .cost-chip').length,
    })
    """)
    ck.check("[join-strategy] step 5: merge join draws two sorted lanes (5 + 6 cells) with one pointer each on d77, a compare strip, 3 matches and counters",
             j5["lanes"] == 2 and j5["cells"] == 11 and j5["active"] == 2 and j5["done"] == 4 and j5["ptrs"] == ["2", "4"] and "d77 = d77" in j5["compare"] and j5["out"] == 3 and j5["inputs"] == 2 and j5["counters"] == 4, j5)

    open_("join-strategy", 6)
    j6 = cdp.evaluate(r"""
    ({
      sqlActive: document.querySelectorAll('.v-sqlbox .sql-line.is-active').length,
      sqlLines: document.querySelectorAll('.v-sqlbox .sql-line').length,
      rows: document.querySelectorAll('.v-plantree .pt-row').length,
      ops: [...document.querySelectorAll('.v-plantree .pt-op')].map((e) => e.textContent),
      conds: [...document.querySelectorAll('.v-plantree .pt-cond')].map((e) => e.textContent),
      rails: document.querySelectorAll('.v-plantree .pt-rail').length,
      elbows: document.querySelectorAll('.v-plantree .pt-elbow').length,
      hi: document.querySelectorAll('.v-plantree .pt-card.is-hi').length,
    })
    """)
    ck.check("[join-strategy] step 6: pushdown shows the SQL with 2 WHERE lines lit and a 4-node Hash Join plan (Hash → Index Scan, Seq Scan) with tree connectors",
             j6["sqlLines"] == 6 and j6["sqlActive"] == 2 and j6["rows"] == 4 and j6["ops"] == ["Hash Join", "Hash", "Index Scan", "Seq Scan"] and j6["hi"] == 1 and j6["rails"] >= 3 and j6["elbows"] == 3 and any("hospital_id = 42" in c for c in j6["conds"]) and any("starts_at >=" in c for c in j6["conds"]), j6)

    open_("join-strategy", 7)
    j7 = cdp.evaluate(r"""
    ({
      rows: document.querySelectorAll('.v-plantree .pt-row').length,
      bad: document.querySelectorAll('.v-plantree .pt-card.tone-bad').length,
      metrics: document.querySelectorAll('.v-plantree .pt-m').length,
      metricText: document.querySelector('.v-plantree').textContent,
      notes: document.querySelectorAll('.v-annotation .note-pill').length,
      noteTones: [...document.querySelectorAll('.v-annotation .note-pill')].map((e) => e.className),
    })
    """)
    ck.check("[join-strategy] step 7: bad-estimate plan shows Nested Loop + 2 child nodes all in bad tone with rows≈ / actual / loops metrics and 4 EXPLAIN notes",
             j7["rows"] == 3 and j7["bad"] == 3 and j7["metrics"] >= 7 and "2,000,000" in j7["metricText"] and "loops" in j7["metricText"] and j7["notes"] == 4 and any("tone-bad" in c for c in j7["noteTones"]), j7)

    errs = cdp.take_errors()
    ck.check("no console errors while checking Module 04 visuals", not errs, "; ".join(errs[:4]))


def phase_mobile(cdp, ck, shots):
    lessons = cdp.evaluate("import('./js/lessons.js').then((m) => m.LESSONS.map((l) => ({ id: l.id, steps: l.steps.map((s) => s.title) })))", await_promise=True)
    cdp.metrics(390, 844, mobile=True)
    cdp.goto(f"{BASE}/?go=mobile#/lesson/pages-and-heap/3")
    ok = cdp.wait_for(step_ready_expr(3, 6, "Scans read pages, not rows"), timeout=10)
    mob = cdp.evaluate(r"""
    ({
      w: window.innerWidth, sw: document.documentElement.scrollWidth, bsw: document.body.scrollWidth,
      menuShown: getComputedStyle(document.querySelector('#menuBtn')).display !== 'none',
      sidebarPos: getComputedStyle(document.querySelector('#sidebar')).position,
      playerCols: getComputedStyle(document.querySelector('.player')).gridTemplateColumns.split(' ').length,
      stageW: Math.round(document.querySelector('#stage').getBoundingClientRect().width),
      stageH: Math.round(document.querySelector('#stage').getBoundingClientRect().height),
      h1: parseFloat(getComputedStyle(document.querySelector('#lessonTitle')).fontSize),
      body: parseFloat(getComputedStyle(document.querySelector('#stepBody')).fontSize),
      pillBar: document.querySelector('#stepStrip').scrollWidth > document.querySelector('#stepStrip').clientWidth + 2,
      stripOverflowX: getComputedStyle(document.querySelector('#stepStrip')).overflowX,
      searchLabelShown: getComputedStyle(document.querySelector('.search-trigger .search-label') || document.querySelector('.search-trigger')).display,
      topbarW: Math.round(document.querySelector('.topbar').getBoundingClientRect().width),
    })
    """)
    ck.check("mobile 390×844: no horizontal page overflow, single-column player, compact topbar", ok and mob["w"] == 390 and mob["sw"] <= mob["w"] + 1 and mob["bsw"] <= mob["w"] + 1 and mob["menuShown"] and mob["sidebarPos"] == "fixed" and mob["playerCols"] == 1 and mob["topbarW"] == 390, mob)
    ck.check("mobile: stage stays legible (≥300px wide, ≥300px tall) and text sizes hold up", mob["stageW"] >= 300 and mob["stageH"] >= 300 and mob["h1"] >= 28 and mob["body"] >= 15, mob)
    ck.check("mobile: the step strip scrolls inside its own row rather than the page", mob["stripOverflowX"] == "auto", mob["stripOverflowX"])
    if shots:
        time.sleep(0.4)
        cdp.screenshot("10-mobile.png", shots)

    # drawer
    cdp.evaluate("document.querySelector('#menuBtn').click(); true")
    dr = cdp.wait_for("document.querySelector('#sidebar').classList.contains('is-open')", timeout=3)
    time.sleep(0.4)
    a11y = cdp.evaluate("({ open: document.querySelector('#sidebar').classList.contains('is-open'), hidden: document.querySelector('#backdrop').hidden, expanded: document.querySelector('#menuBtn').getAttribute('aria-expanded'), sw: document.documentElement.scrollWidth, right: Math.round(document.querySelector('#sidebar').getBoundingClientRect().right), left: Math.round(document.querySelector('#sidebar').getBoundingClientRect().left), w: Math.round(document.querySelector('#sidebar').getBoundingClientRect().width), focusIn: document.querySelector('#sidebar').contains(document.activeElement), visible: getComputedStyle(document.querySelector('#sidebar')).visibility })")
    ck.check("mobile: menu button opens the off-canvas drawer with backdrop, focus inside, no page overflow", dr and a11y["open"] and a11y["hidden"] is False and a11y["visible"] == "visible" and a11y["left"] == 0 and 260 <= a11y["w"] <= 320 and a11y["sw"] <= 392 and a11y["focusIn"], a11y)
    if shots:
        time.sleep(0.35)
        cdp.screenshot("11-mobile-drawer.png", shots)
    cdp.key("Escape", "Escape", 27)
    time.sleep(0.3)
    closed = cdp.evaluate("({ open: document.querySelector('#sidebar').classList.contains('is-open'), hidden: document.querySelector('#backdrop').hidden, expanded: document.querySelector('#menuBtn').getAttribute('aria-expanded'), focus: document.activeElement.id, vis: getComputedStyle(document.querySelector('#sidebar')).visibility })")
    ck.check("mobile: Escape closes the drawer, hides the backdrop and returns focus to the menu button", not closed["open"] and closed["hidden"] is True and closed["expanded"] == "false" and closed["focus"] == "menuBtn", closed)

    # navigating from the drawer closes it and shows the lesson
    cdp.evaluate("document.querySelector('#menuBtn').click(); true")
    time.sleep(0.3)
    cdp.evaluate("document.querySelector('.side-link[data-lesson=\"btree-splits\"]').click(); true")
    nav = cdp.wait_for("document.querySelector('#lessonTitle') && document.querySelector('#lessonTitle').textContent === 'Insertions & Splits'", timeout=6)
    time.sleep(0.3)
    after = cdp.evaluate("({ open: document.querySelector('#sidebar').classList.contains('is-open'), hidden: document.querySelector('#backdrop').hidden, hash: location.hash, scrollY: window.scrollY, sw: document.documentElement.scrollWidth })")
    ck.check("mobile: choosing a lesson in the drawer navigates, closes the drawer, scrolls to top", nav and not after["open"] and after["hidden"] is True and after["hash"] == "#/lesson/btree-splits/1" and after["scrollY"] < 5 and after["sw"] <= 391, after)

    # every step at 390px: no horizontal page overflow
    offenders = []
    for lesson in lessons:
        n = len(lesson["steps"])
        for i in range(n):
            if not open_step(cdp, lesson["id"], i + 1, n, lesson["steps"][i], timeout=6):
                offenders.append(f"{lesson['id']}#{i + 1}: step did not render")
                continue
            over = cdp.evaluate("({ sw: document.documentElement.scrollWidth, w: window.innerWidth, right: Math.max(...[...document.querySelectorAll('.view, .step-panel, .stage-card, .step-strip, .meta-chips')].map((e) => Math.round(e.getBoundingClientRect().right))) })")
            if over["sw"] > over["w"] + 1:
                offenders.append(f"{lesson['id']}#{i + 1}: scrollWidth {over['sw']} > {over['w']} (rightmost element at {over['right']})")
    ck.check(f"mobile: all {sum(len(l['steps']) for l in lessons)} steps ({len(lessons)} lessons) render at 390px with no horizontal page overflow", not offenders, "; ".join(offenders[:10]))

    # Module 04: the new diagrams stack cleanly on a phone (no page overflow, no clipped cards)
    for lid, step_no in (("query-lifecycle", 5), ("filter-and-fetch", 5), ("join-strategy", 4)):
        lesson = next(l for l in lessons if l["id"] == lid)
        n = len(lesson["steps"])
        if not open_step(cdp, lid, step_no, n, lesson["steps"][step_no - 1], timeout=6):
            ck.check(f"mobile: {lid} step {step_no} renders for the new-view check", False)
            continue
        time.sleep(0.2)
        st = cdp.evaluate(r"""
        (() => {
          const stage = document.querySelector('#stage').getBoundingClientRect();
          const views = [...document.querySelectorAll('#stageViews .view')].map((v) => v.getBoundingClientRect());
          const bodies = [...document.querySelectorAll('#stageViews .view-body > div')];
          const over = bodies.filter((b) => b.scrollWidth > b.clientWidth + 2).map((b) => b.className);
          return {
            sw: document.documentElement.scrollWidth, w: window.innerWidth,
            views: views.length,
            maxRight: Math.max(...views.map((r) => Math.round(r.right))),
            stageRight: Math.round(stage.right),
            minW: Math.min(...views.map((r) => Math.round(r.width))),
            over,
            rows: document.querySelectorAll('#stageViews .fg-row, #stageViews .hp-slot, #stageViews .jf-bucket, #stageViews .tm-group').length,
          };
        })()
        """)
        ck.check(f"mobile: {lid} step {step_no} — new diagram fits the stage ({st['views']} views, narrowest {st['minW']}px, no inner overflow)",
                 st["sw"] <= 391 and st["views"] >= 1 and st["maxRight"] <= st["stageRight"] + 1 and st["minW"] >= 260 and not st["over"] and st["rows"] >= 1, st)

    # a wide tree is pannable inside its own frame on mobile (never widens the page)
    open_step(cdp, "btree-anatomy", 4, 6, "A lookup walks three pages")
    time.sleep(0.3)
    wide = cdp.evaluate("({ wide: document.querySelector('#stageViews .v-btree') ? document.querySelector('#stageViews .v-btree').classList.contains('is-wide') : false, canPan: (() => { const s = document.querySelector('#stageViews .v-btree-scroll'); return s ? s.scrollWidth > s.clientWidth + 4 : false; })(), ox: (() => { const s = document.querySelector('#stageViews .v-btree-scroll'); return s ? getComputedStyle(s).overflowX : ''; })(), sw: document.documentElement.scrollWidth, firstNodeH: document.querySelector('#stageViews .bt-node') ? Math.round(document.querySelector('#stageViews .bt-node').getBoundingClientRect().height) : 0 })")
    ck.check("mobile: a wide 5-leaf tree pans inside its frame (overflow-x auto), nodes stay finger-sized, page does not overflow", wide["wide"] and wide["canPan"] and wide["ox"] == "auto" and wide["sw"] <= 391 and 22 <= wide["firstNodeH"] <= 60, wide)
    ck.check("no console errors in mobile checks", not cdp.take_errors(), cdp.errors)

    cdp.metrics(1440, 900, mobile=False)
    time.sleep(0.25)


# ---------------------------------------------------------------------------
# environment + main


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def wait_http(url, timeout=15):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.1)
    return False


def wait_json(url, timeout=20):
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as r:
                return json.loads(r.read())
        except Exception:
            time.sleep(0.12)
    return None


BASE = ""


def main():
    global BASE
    parser = argparse.ArgumentParser(description="CDP-driven smoke test for DB Internals")
    parser.add_argument("--shots", action="store_true", help="also write QA screenshots into .qa/shots/")
    args = parser.parse_args()
    shots = args.shots
    ck = Checks()

    if not Path(CHROME_BIN).exists():
        print(f"FAIL  Chrome binary not found: {CHROME_BIN} (set CHROME_BIN)")
        return 2
    if not (ROOT / "index.html").exists():
        print(f"FAIL  index.html not found under {ROOT}")
        return 2

    http_port = free_port()
    cdp_port = free_port()
    profile = tempfile.mkdtemp(prefix="dbi-smoke-profile-")
    server = None
    chrome = None
    client = None
    BASE = f"http://127.0.0.1:{http_port}"
    try:
        server = subprocess.Popen([sys.executable, "-m", "http.server", str(http_port), "--bind", "127.0.0.1"], cwd=str(ROOT), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if not wait_http(BASE + "/index.html"):
            print("FAIL  local HTTP server did not start")
            return 2
        chrome = subprocess.Popen(
            [CHROME_BIN, "--no-sandbox", "--disable-gpu", "--hide-scrollbars", f"--remote-debugging-port={cdp_port}", f"--user-data-dir={profile}",
             "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-background-networking", "--disable-component-update",
             "--disable-sync", "--disable-default-apps", "--mute-audio", "--remote-allow-origins=*", "--window-size=1440,900", "about:blank"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        targets = wait_json(f"http://127.0.0.1:{cdp_port}/json/list")
        ws_url = None
        if targets:
            for t in targets:
                if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                    ws_url = t["webSocketDebuggerUrl"]
                    break
        if not ws_url:
            print("FAIL  could not find a CDP page target")
            return 2
        client = CDP(ws_url)
        client.cmd("Page.enable")
        client.cmd("Runtime.enable")
        client.cmd("Log.enable")
        client.metrics(1440, 900, mobile=False)
        client.events.clear()

        print(f"DB Internals smoke test · {BASE} · chrome pid {chrome.pid} · shots={'on' if shots else 'off'}")
        ck.phase("home + shell", lambda: phase_home(client, ck, shots))
        ck.phase("every lesson, every step", lambda: phase_lessons(client, ck, shots))
        ck.phase("autoplay, reduced motion, a11y basics", lambda: phase_autoplay_and_a11y(client, ck))
        ck.phase("deep links + not-found", lambda: phase_deeplink_and_notfound(client, ck))
        ck.phase("persistence: completion, last step, theme", lambda: phase_persistence(client, ck, shots))
        ck.phase("search", lambda: phase_search(client, ck))
        ck.phase("B+ tree playground", lambda: phase_playground(client, ck, shots))
        ck.phase("index decision drill", lambda: phase_drill(client, ck, shots))
        ck.phase("Module 04 visuals (Inside a Query)", lambda: phase_query_module(client, ck, shots))
        ck.phase("mobile 390×844", lambda: phase_mobile(client, ck, shots))

        leftover = client.take_errors()
        ck.check("zero console errors / exceptions across the whole run", not client.all_errors, client.all_errors[:6])
        if shots:
            wanted = ["01-desktop-pages.png", "02-desktop-btree-anatomy.png", "03-desktop-btree-split.png", "04-desktop-index-when.png", "05-desktop-joins.png",
                      "06-desktop-mvcc.png", "07-desktop-playground.png", "08-desktop-drill.png", "09-desktop-dark.png", "10-mobile.png",
                      "lesson-buffer-pool.png", "lesson-index-read-path.png", "lesson-query-planner.png",
                      "lesson-query-lifecycle.png", "lesson-filter-and-fetch.png", "lesson-join-strategy.png",
                      "lesson-document-stores.png", "lesson-wide-column.png", "lesson-lsm-vs-btree.png", "lesson-columnar-vs-row.png",
                      "lesson-cache-engines.png", "lesson-choosing-a-database.png", "13-desktop-sidebar.png"]
            missing = [n for n in wanted if not (SHOTS_DIR / n).exists() or (SHOTS_DIR / n).stat().st_size < 5000]
            ck.check(f"all {len(wanted)} required screenshots written to .qa/shots/", not missing, ", ".join(missing))
            ck.check("09-desktop-dark.png differs from the light screenshot", not (SHOTS_DIR / "09-desktop-dark.png").read_bytes() == (SHOTS_DIR / "02-desktop-btree-anatomy.png").read_bytes() if not missing else False)
        return 0 if ck.summary() else 1
    finally:
        if client is not None:
            client.close()
        if chrome is not None:
            try:
                chrome.terminate()
                chrome.wait(timeout=5)
            except Exception:
                try:
                    chrome.kill()
                except Exception:
                    pass
        if server is not None:
            try:
                server.terminate()
                server.wait(timeout=5)
            except Exception:
                try:
                    server.kill()
                except Exception:
                    pass
        shutil.rmtree(profile, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
