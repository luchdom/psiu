// Each path uses the same 24-unit grid and inherits the control's foreground.
const paths = {
  check: 'M4.5 12.5 9.5 17l10-10.5',
  wave: 'M3 10v4m4-8v12m5-16v20m5-15v10m4-7v4',
  copilot: 'M5.5 4.5h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H11l-5.5 3v-3a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z M8 11h.1m3.9 0h.1m3.9 0h.1',
  debrief: 'M6 3.5h9l4 4V20H6z M14.5 3.5V8H19 M9 12h7m-7 4h5',
  settings: 'M9.5 3.5l.7-1h3.6l.7 2.6 2 .9 2.5-.8 1.8 3.1-1.8 1.9.2 2.1 1.6 1.9-1.8 3.1-2.6-.7-1.8 1.1-.8 2.9h-3.6l-.8-2.7-2-1.1-2.5.8-1.8-3.1L5 13.5v-2.3l-1.8-2 1.8-3.1 2.6.8 1.8-1z M15.3 12a3.3 3.3 0 1 1-6.6 0 3.3 3.3 0 0 1 6.6 0z',
  companion: 'M3 4.5h18v15H3z M12.5 11h6v5.5h-6z',
  'one-line': 'M3 9h18v6H3z M8 12h8',
  translate: 'M2.5 5.5h11M8 3v2.5M5 8c1.2 3.3 3 5.4 6 7m1-9c-.8 4.3-3.7 8.5-8.5 11 M13 20l4.3-10 4.2 10m-6.8-3h5.2',
  copy: 'M8.5 8.5h11v12h-11z M15.5 5.5v-2h-12v13h2',
  download: 'M12 3v11m-4-4 4 4 4-4 M4 15v5h16v-5',
  sliders: 'M3 7h5m4 0h9M3 17h10m4 0h4 M12 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0z M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
  mic: 'M8.5 6a3.5 3.5 0 0 1 7 0v6a3.5 3.5 0 0 1-7 0z M5 11.5a7 7 0 0 0 14 0M12 18.5V22m-3 0h6',
  monitor: 'M3 4.5h18v12H3z M12 16.5v3.7m-4 0h8',
  shield: 'M12 2.8 20 6v5.2c0 4.8-3.2 8.1-8 10.6-4.8-2.5-8-5.8-8-10.6V6z M8.4 12l2.4 2.5 4.9-5.2',
  close: 'M6 6l12 12M18 6 6 18',
  send: 'm3.5 10.5 17-7-6.1 17-3.3-7z M11.1 13.5l9.4-10',
  corner: 'M5 6h14v12H5z M10 6v12',
  cpu: 'M6 6h12v12H6z M9 2.5V6m6-3.5V6M9 18v3.5m6-3.5v3.5M2.5 9H6m-3.5 6H6m12-6h3.5M18 15h3.5 M9.5 9.5h5v5h-5z',
  speakers: 'M14 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z M3 20v-1.5c0-3 3-5 7.5-5s7.5 2 7.5 5V20 M16.5 5a3.5 3.5 0 0 1 0 6.5m2.5 2.8c1.5.7 2.3 2 2.3 3.7',
  folder: 'M3 6a1.5 1.5 0 0 1 1.5-1.5H10L12 7h7.5A1.5 1.5 0 0 1 21 8.5v9.7a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.2z'
};

export function mountIcons(root = document) {
  const namespace = 'http://www.w3.org/2000/svg';
  for (const slot of root.querySelectorAll('[data-icon]')) {
    const pathData = paths[slot.dataset.icon];
    if (!pathData || slot.firstElementChild) continue;
    const svg = document.createElementNS(namespace, 'svg');
    for (const [name, value] of Object.entries({
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      'stroke-width': '1.65', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      focusable: 'false', 'aria-hidden': 'true'
    })) svg.setAttribute(name, value);
    const path = document.createElementNS(namespace, 'path');
    path.setAttribute('d', pathData);
    svg.append(path);
    slot.setAttribute('aria-hidden', 'true');
    slot.append(svg);
  }
}
