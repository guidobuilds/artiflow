export const ICONS = {
  chev: "M7 10l5 5 5-5",
  x: "M6 6l12 12M18 6 6 18",
  chat: "M4 5h16v11H9l-5 4z",
  lock: "M5 10.5h14v10h-14z M8 10.5V8a4 4 0 0 1 8 0v2.5",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z M9.5 12a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0z",
  play: "M7 4.5v15L19 12z",
  max: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  min: "M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5",
  refresh: "M20 4v6h-6M4 20v-6h6M20 10A8 8 0 0 0 5 7M4 14a8 8 0 0 0 15 3",
  prev: "M15 6l-6 6 6 6",
  right: "M9 6l6 6-6 6",
  phone: "M7 3h10v18h-10z M11 18h2",
  desk: "M3 4h18v12h-18z M8 20h8M12 16v4",
  keyboard: "M2.5 6h19v12h-19z M6 10h1M10 10h1M14 10h1M18 10h1M7 14h10",
  layers: "M12 4l8 4-8 4-8-4 8-4zM4 12l8 4 8-4M4 16l8 4 8-4",
  slides: "M3 8h18v12h-18z M6 4h12",
  frame: "M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4 M8 8h8v8h-8z",
  html: "M14 3H5v18h14V8z M14 3v5h5M10 12l-2 2 2 2M14 12l2 2-2 2",
  markdown: "M14 3H5v18h14V8z M14 3v5h5M8 17v-5m0 0-1.8 1.8M8 12l1.8 1.8M16 12v5m0 0 1.8-1.8M16 17l-1.8-1.8",
  check: "M5 12.5l4.5 4.5L19 7.5",
  minus: "M4 12h16",
  plus: "M12 4v16M4 12h16",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  pointer: "M6 3v15l4-4 3 7 2.5-1-3-7H18z",
  artboard: "M8 3v18M16 3v18M3 8h18M3 16h18",
  rect: "M4 6h16v12h-16z",
  hand: "M8 13V6a1.5 1.5 0 0 1 3 0v5M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V6a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a5 5 0 0 1-4-2l-3-4.5a1.5 1.5 0 0 1 2.4-1.8L8 13",
} as const;

export type IconName = keyof typeof ICONS;

export const iconSvg = (name: IconName, className = ""): string =>
  `<svg${className === "" ? "" : ` class="${className}"`} viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[name]}"></path></svg>`;
