// js/icons.js — original geometric stroke icon set for DB Internals.
// 24×24 viewBox, currentColor, hairline strokes in the same family as the rest
// of the app. String-returning and DOM-free so views.js can embed icons while
// rendering markup in Node (validator) and in the browser.

export const ICON_NAMES = [
  'client', 'code', 'plan', 'gear', 'tree', 'frame', 'page', 'disk', 'table', 'filter',
  'gate', 'check', 'cross', 'bolt', 'clock', 'sort', 'stop', 'loop', 'hash', 'bucket',
  'merge', 'rows', 'warn', 'key', 'mem', 'stats', 'push', 'arrow',
];

const dot = (cx, cy, r = 0.9) => ['circle', { cx, cy, r, fill: 'currentColor', stroke: 'none' }];

const SHAPES = {
  client: [
    ['rect', { x: 3.5, y: 4.2, width: 17, height: 11.2, rx: 2 }],
    ['path', { d: 'M8.4 19.4h7.2M12 15.4v4' }],
    ['path', { d: 'M6.8 8.2h5.4M6.8 11h3.4' }],
  ],
  code: [
    ['path', { d: 'M8 6.2 3.6 12 8 17.8M16 6.2 20.4 12 16 17.8' }],
    ['path', { d: 'M13.6 4.4 10.4 19.6' }],
  ],
  plan: [
    ['rect', { x: 9.2, y: 3.4, width: 5.6, height: 4.4, rx: 1.1 }],
    ['rect', { x: 3.4, y: 15.6, width: 6, height: 4.4, rx: 1.1 }],
    ['rect', { x: 14.6, y: 15.6, width: 6, height: 4.4, rx: 1.1 }],
    ['path', { d: 'M12 7.8v3.6M6.4 15.6v-2.2h11.2v2.2M12 11.4v2' }],
  ],
  gear: [
    ['circle', { cx: 12, cy: 12, r: 3.1 }],
    ['path', { d: 'M12 3.4v3M12 17.6v3M3.4 12h3M17.6 12h3M6 6l2.1 2.1M15.9 15.9 18 18M18 6l-2.1 2.1M8.1 15.9 6 18' }],
  ],
  tree: [
    ['rect', { x: 8.8, y: 3.2, width: 6.4, height: 4.6, rx: 1.2 }],
    ['rect', { x: 3.2, y: 15.6, width: 6.6, height: 4.6, rx: 1.2 }],
    ['rect', { x: 14.2, y: 15.6, width: 6.6, height: 4.6, rx: 1.2 }],
    ['path', { d: 'M12 7.8v2.8M6.5 15.6v-2.4h11v2.4' }],
    ['path', { d: 'M5.2 17.9h2.6M16.2 17.9h2.6' }],
  ],
  frame: [
    ['rect', { x: 4, y: 4, width: 16, height: 16, rx: 2 }],
    ['path', { d: 'M12 4v16M4 12h16' }],
    ['rect', { x: 12.8, y: 12.8, width: 6.2, height: 6.2, rx: 0.8, fill: 'currentColor', stroke: 'none' }],
  ],
  page: [
    ['path', { d: 'M6.4 3.6h7.2l4 4v12.1a.7.7 0 0 1-.7.7H6.4a.7.7 0 0 1-.7-.7V4.3a.7.7 0 0 1 .7-.7z' }],
    ['path', { d: 'M13.6 3.6v4h4' }],
    ['path', { d: 'M8.7 11.6h6.6M8.7 14.2h6.6M8.7 16.8h4.2' }],
  ],
  disk: [
    ['circle', { cx: 12, cy: 12, r: 8.3 }],
    ['circle', { cx: 12, cy: 12, r: 2.1 }],
    ['path', { d: 'M12 3.7a8.3 8.3 0 0 1 7.6 4.9' }],
    ['path', { d: 'M12 12l5.4-5.4' }],
    dot(17.6, 6.4, 1),
  ],
  table: [
    ['rect', { x: 3.4, y: 4.4, width: 17.2, height: 15.2, rx: 1.9 }],
    ['path', { d: 'M3.4 9.4h17.2M3.4 14.6h17.2M9.4 4.4v15.2' }],
  ],
  filter: [
    ['path', { d: 'M3.6 5h16.8l-6.4 7.6v5.2l-4 2v-7.2z' }],
  ],
  gate: [
    ['path', { d: 'M5 20.2V4.6M19 20.2V4.6M5 8h14' }],
    ['path', { d: 'M8.2 13.8l2.5 2.5 5-5.4' }],
  ],
  check: [
    ['circle', { cx: 12, cy: 12, r: 8.3 }],
    ['path', { d: 'M7.9 12.2l2.7 2.7 5.4-5.7' }],
  ],
  cross: [
    ['circle', { cx: 12, cy: 12, r: 8.3 }],
    ['path', { d: 'M8.7 8.7l6.6 6.6M15.3 8.7l-6.6 6.6' }],
  ],
  bolt: [
    ['path', { d: 'M13.6 2.6 5.4 13.2h5.1L9.4 21.4l8.2-10.8h-5.1z' }],
  ],
  clock: [
    ['circle', { cx: 12, cy: 12, r: 8.3 }],
    ['path', { d: 'M12 7.2V12l3.4 2.1' }],
  ],
  sort: [
    ['path', { d: 'M5 7h9M5 12h6.4M5 17h3.4M17 4.6v14M14.2 15.8 17 18.6l2.8-2.8' }],
  ],
  stop: [
    ['path', { d: 'M8.2 3.6h7.6l4.6 4.6v7.6L15.8 20.4H8.2L3.6 15.8V8.2z' }],
    ['path', { d: 'M9 12h6' }],
  ],
  loop: [
    ['path', { d: 'M19.4 12a7.4 7.4 0 0 1-12.7 5.2M4.6 12a7.4 7.4 0 0 1 12.7-5.2' }],
    ['path', { d: 'M4.6 4.2v4.2h4.2M19.4 19.8v-4.2h-4.2' }],
  ],
  hash: [
    ['path', { d: 'M9.4 4 7.4 20M16.6 4l-2 16M4.4 9h16M3.6 15h16' }],
  ],
  bucket: [
    ['path', { d: 'M5.6 7h12.8l-1.5 12.6a1.4 1.4 0 0 1-1.4 1.2H8.5a1.4 1.4 0 0 1-1.4-1.2z' }],
    ['path', { d: 'M5.6 7c0-1.6 2.9-2.8 6.4-2.8s6.4 1.2 6.4 2.8' }],
    ['path', { d: 'M9.2 7c0 2.6 1.2 4.6 2.8 4.6s2.8-2 2.8-4.6' }],
  ],
  merge: [
    ['path', { d: 'M3.6 6.4h4.2c2.2 0 3.8 1.2 5.2 3M3.6 17.6h4.2c2.2 0 3.8-1.2 5.2-3M11 12h9.4M17.4 8.9 20.6 12l-3.2 3.1' }],
  ],
  rows: [
    ['rect', { x: 4, y: 4.4, width: 16, height: 4, rx: 1.2 }],
    ['rect', { x: 4, y: 10, width: 16, height: 4, rx: 1.2 }],
    ['rect', { x: 4, y: 15.6, width: 16, height: 4, rx: 1.2 }],
  ],
  warn: [
    ['path', { d: 'M12 3.8 21 19.4H3z' }],
    ['path', { d: 'M12 9.4v4.8' }],
    dot(12, 16.8),
  ],
  key: [
    ['circle', { cx: 8, cy: 15, r: 3.2 }],
    ['path', { d: 'M10.3 12.7 19 4M15.2 7.8l2.6 2.6M12.7 10.3l2.2 2.2' }],
  ],
  mem: [
    ['rect', { x: 2.5, y: 7.5, width: 19, height: 9, rx: 1.6 }],
    ['rect', { x: 5.2, y: 10, width: 3.6, height: 3.4, rx: 0.5 }],
    ['rect', { x: 10.2, y: 10, width: 3.6, height: 3.4, rx: 0.5 }],
    ['rect', { x: 15.2, y: 10, width: 3.6, height: 3.4, rx: 0.5 }],
    ['path', { d: 'M6 16.5v2.6M9.3 16.5v2.6M12.6 16.5v2.6M15.9 16.5v2.6M19 16.5v2.6' }],
  ],
  stats: [
    ['path', { d: 'M4 19.6h16M7.2 16.2V9.8M12 16.2V5.6M16.8 16.2v-4.2' }],
  ],
  push: [
    ['path', { d: 'M12 3.8v10.2M8.2 10.4 12 14.2l3.8-3.8M4.4 19.2h15.2' }],
  ],
  arrow: [
    ['path', { d: 'M4 12h15M13.2 6.2 19 12l-5.8 5.8' }],
  ],
};

const ICON_SET = new Set(ICON_NAMES);

export function hasIcon(name) {
  return typeof name === 'string' && ICON_SET.has(name);
}

function shapeSvg([tag, attrs]) {
  let out = `<${tag}`;
  for (const [k, v] of Object.entries(attrs)) out += ` ${k}="${v}"`;
  if (!('fill' in attrs)) out += ' fill="none"';
  return out + '/>';
}

/** Render an icon as an inline SVG string (decorative: aria-hidden). */
export function iconSvg(name, opts = {}) {
  const key = hasIcon(name) ? name : 'gear';
  const size = Number(opts.size) || 16;
  const sw = Number(opts.strokeWidth) || 1.6;
  const cls = `dbi-ico${opts.cls ? ` ${opts.cls}` : ''}`;
  const shapes = SHAPES[key].map(shapeSvg).join('');
  return `<svg class="${cls}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${shapes}</svg>`;
}
