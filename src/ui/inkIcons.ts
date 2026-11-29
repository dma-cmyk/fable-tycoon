/**
 * Ink-line icon set for the newspaper/engraving theme.
 *
 * Every icon is a 24x24 inline SVG drawn with `currentColor`, so it inherits the ink
 * colour of whatever plate it sits on and stays crisp at any DPI (the old webp icon
 * set was glossy raster art and clashed with the paper look).
 *
 * `uiIcon()` in dom.ts prefers these over the webp/emoji fallbacks, and also maps the
 * emoji that call sites still pass inline (`uiIcon('skill', '✨')`, `uiIcon('x', '🎲')`)
 * so the HUD and command bar become consistent without touching every component.
 */

const S = 'fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const F = 'fill="currentColor" stroke="none"';

/** Inner markup keyed by icon id. Kept as raw SVG strings: trusted, static, no user data. */
export const INK_ICONS: Record<string, string> = {
  // ---- navigation / chrome -------------------------------------------------
  menu: `<path ${S} d="M4 7h16M4 12h16M4 17h10"/>`,
  close: `<path ${S} d="M6 6l12 12M18 6L6 18"/>`,
  plus: `<path ${S} d="M12 5v14M5 12h14"/>`,
  search: `<circle ${S} cx="11" cy="11" r="6"/><path ${S} d="M15.5 15.5L20 20"/>`,
  arrow: `<path ${S} d="M4 12h14M13 7l5 5-5 5"/>`,
  back: `<path ${S} d="M20 12H6M11 7l-5 5 5 5"/>`,
  home: `<path ${S} d="M4 11l8-6 8 6"/><path ${S} d="M6.5 9.6V19h11V9.6"/><path ${S} d="M10.5 19v-4.4h3V19"/>`,
  gear: `<circle ${S} cx="12" cy="12" r="3.1"/><circle ${S} cx="12" cy="12" r="6.4"/><path ${S} d="M12 2.9v2.2M12 18.9v2.2M2.9 12h2.2M18.9 12h2.2M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M5.6 18.4l1.6-1.6M16.8 7.2l1.6-1.6"/>`,
  help: `<circle ${S} cx="12" cy="12" r="8"/><path ${S} d="M9.4 9.3a2.7 2.7 0 015.2 1c0 1.8-2.6 1.9-2.6 3.6"/><circle ${F} cx="12" cy="17.2" r="1"/>`,
  clock: `<circle ${S} cx="12" cy="12" r="8"/><path ${S} d="M12 7.4V12l3 2"/>`,
  expand: `<path ${S} d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>`,
  shrink: `<path ${S} d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>`,
  hourglass: `<path ${S} d="M7 3.6h10M7 20.4h10"/><path ${S} d="M8 3.6c0 4 4 5.4 4 6.4 0 1-4 2.4-4 6.4M16 3.6c0 4-4 5.4-4 6.4 0 1 4 2.4 4 6.4"/><path ${S} d="M8.4 20.4c0-3.4 3.6-4.4 3.6-4.4s3.6 1 3.6 4.4"/>`,
  lock: `<rect ${S} x="6" y="10.5" width="12" height="9" rx="1.6"/><path ${S} d="M9 10.5V8a3 3 0 016 0v2.5"/><circle ${F} cx="12" cy="15" r="1.1"/>`,
  speaker: `<path ${S} d="M4 10v4h3l4 3.4V6.6L7 10H4z"/><path ${S} d="M15 9.2a4 4 0 010 5.6M17.6 7a7.4 7.4 0 010 10"/>`,
  eye: `<path ${S} d="M2.8 12S6 6.5 12 6.5 21.2 12 21.2 12 18 17.5 12 17.5 2.8 12 2.8 12z"/><circle ${S} cx="12" cy="12" r="2.6"/>`,
  star: `<path ${S} d="M12 4l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4L4.2 9.7l5.4-.8L12 4z"/>`,
  sparkle: `<path ${S} d="M11 3.5l1.9 5.1 5.1 1.9-5.1 1.9L11 17.5l-1.9-5.1L4 10.5l5.1-1.9L11 3.5z"/><path ${S} d="M18 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/>`,
  check: `<path ${S} d="M5 12.5l4.5 4.5L19 7.5"/>`,
  warning: `<path ${S} d="M12 4.2l8.4 15H3.6L12 4.2z"/><path ${S} d="M12 9.4v4.4"/><circle ${F} cx="12" cy="16.6" r="1"/>`,

  // ---- place / market ------------------------------------------------------
  globe: `<circle ${S} cx="12" cy="12" r="8"/><path ${S} d="M4.2 12h15.6M12 4c2.6 2.4 3.6 5.2 3.6 8s-1 5.6-3.6 8c-2.6-2.4-3.6-5.2-3.6-8s1-5.6 3.6-8z"/>`,
  flag: `<path ${S} d="M6 20V4"/><path ${S} d="M6 5h11l-2.2 3.4L17 12H6"/>`,
  pin: `<path ${S} d="M12 21s6-6.1 6-10.4A6 6 0 006 10.6C6 14.9 12 21 12 21z"/><circle ${S} cx="12" cy="10.4" r="2.2"/>`,
  target: `<circle ${S} cx="12" cy="12" r="7.4"/><circle ${S} cx="12" cy="12" r="3.4"/><circle ${F} cx="12" cy="12" r="1.1"/>`,
  bank: `<path ${S} d="M3.5 9.5L12 4.5l8.5 5"/><path ${S} d="M5 9.5V18M9.5 9.5V18M14.5 9.5V18M19 9.5V18"/><path ${S} d="M3.5 19.5h17"/>`,
  shop: `<path ${S} d="M5 10v9.5h14V10"/><path ${S} d="M4 10l1.6-5h12.8L20 10c0 1.4-1 2.4-2.3 2.4S15.4 11.4 15.4 10c0 1.4-1 2.4-2.3 2.4S10.8 11.4 10.8 10c0 1.4-1 2.4-2.3 2.4S6.2 11.4 6.2 10c0 1.4-1 2.4-2.2 2.4z"/>`,
  city: `<path ${S} d="M3.5 20h17"/><path ${S} d="M5 20V9.5h4.5V20M9.5 20V5.5h5V20M14.5 20v-7h4.5v7"/><path ${S} d="M11.4 8.4h1.2M11.4 11.2h1.2M6.6 12.6h1.2M6.6 15.6h1.2M16 15.4h1.4"/>`,
  house: `<path ${S} d="M4 11l8-6 8 6"/><path ${S} d="M6.5 9.6V19h11V9.6"/><path ${S} d="M10.5 19v-4.4h3V19"/>`,
  property: `<path ${S} d="M3.6 10.6L12 4l8.4 6.6"/><path ${S} d="M6 9.4V19h12V9.4"/><path ${S} d="M9.4 19v-5.2h5.2V19"/><path ${S} d="M12 11.4v1.6"/>`,
  plane: `<path ${S} d="M10.4 4.2c.5-.9 1.7-.9 2.2 0l1.5 4.6 5.3 2.6v2.1l-5-1.1-1.4 4 2.2 1.6v1.6L12 19l-3.2 1.2v-1.6l2.2-1.6-1.4-4-5 1.1v-2.1l5.3-2.6 1.5-4.6z"/>`,
  ship: `<path ${S} d="M4 14.5h16l-2 4H6l-2-4z"/><path ${S} d="M12 3.6v10.9M12 5.4l5 6.2M12 5.4L7 11.6"/>`,
  train: `<rect ${S} x="6" y="4" width="12" height="12" rx="2.4"/><path ${S} d="M6 10.5h12M9.5 16l-2 4M14.5 16l2 4"/><circle ${F} cx="9.6" cy="13.4" r="1"/><circle ${F} cx="14.4" cy="13.4" r="1"/>`,
  rocket: `<path ${S} d="M12 3.4c3.4 2.4 5.1 5.5 5.1 9.2l-2.6 4.6H9.5l-2.6-4.6c0-3.7 1.7-6.8 5.1-9.2z"/><circle ${S} cx="12" cy="10" r="1.9"/><path ${S} d="M9.5 17l-2 3.4 3.2-1M14.5 17l2 3.4-3.2-1"/>`,

  // ---- game objects --------------------------------------------------------
  cards: `<rect ${S} x="4" y="6.5" width="9.5" height="13" rx="1.4" transform="rotate(-8 8.7 13)"/><path ${S} d="M11.6 5.4l7.7 1.4a1.4 1.4 0 011.1 1.6l-1.8 10a1.4 1.4 0 01-1.6 1.1l-7.7-1.4"/>`,
  calendar: `<rect ${S} x="4" y="6" width="16" height="14" rx="1.8"/><path ${S} d="M4 10.4h16M8.4 4v3.6M15.6 4v3.6"/><circle ${F} cx="8.4" cy="14" r=".95"/><circle ${F} cx="12" cy="14" r=".95"/><circle ${F} cx="15.6" cy="14" r=".95"/>`,
  chart: `<path ${S} d="M4 4v16h16"/><path ${S} d="M7.8 16.5v-4M11.4 16.5V9M15 16.5v-6M18.6 16.5V6.5"/>`,
  chartUp: `<path ${S} d="M4 4v16h16"/><path ${S} d="M7 15l3.6-4 2.8 2.6L19 7.4"/><path ${S} d="M15.6 7.4H19v3.6"/>`,
  coins: `<circle ${S} cx="12" cy="12" r="8"/><path ${S} d="M9 7.8l3 3.8 3-3.8M12 11.6v5M9.6 13h4.8M9.6 15.2h4.8"/>`,
  moneybag: `<path ${S} d="M10 5.4h4l1.4 3.1c2.6 1.4 4.3 4.1 4.3 7.2 0 3-2.1 4.9-5.7 4.9h-4c-3.6 0-5.7-1.9-5.7-4.9 0-3.1 1.7-5.8 4.3-7.2L10 5.4z"/><path ${S} d="M9.6 5.4l2.4 3 2.4-3"/><path ${S} d="M12 11.2v5.6M10.5 12.8h3M10.5 15.2h3"/>`,
  treasure: `<rect ${S} x="4" y="9.5" width="16" height="9.5" rx="1.4"/><path ${S} d="M4 12.8h16M4 9.5l2-3h12l2 3"/><rect ${F} x="10.4" y="11.4" width="3.2" height="3.2" rx=".6"/>`,
  trophy: `<path ${S} d="M8 4h8v5.4a4 4 0 01-8 0V4z"/><path ${S} d="M8 5.4H5.2v2.2c0 1.7 1.2 2.8 2.8 2.8M16 5.4h2.8v2.2c0 1.7-1.2 2.8-2.8 2.8"/><path ${S} d="M12 13.4V17M8.6 20.4h6.8M10 17h4"/>`,
  card: `<rect ${S} x="6" y="3.6" width="12" height="16.8" rx="1.6"/><path ${S} d="M12 7.4l1.2 2.4 2.6.4-1.9 1.9.4 2.6-2.3-1.2-2.3 1.2.4-2.6L8.2 10.2l2.6-.4L12 7.4z"/>`,
  dice: `<rect ${S} x="4" y="4" width="16" height="16" rx="2.6"/><circle ${F} cx="9" cy="9" r="1.25"/><circle ${F} cx="15" cy="9" r="1.25"/><circle ${F} cx="12" cy="12" r="1.25"/><circle ${F} cx="9" cy="15" r="1.25"/><circle ${F} cx="15" cy="15" r="1.25"/>`,
  crown: `<path ${S} d="M4 8.4l3.6 2.6L12 5.4l4.4 5.6L20 8.4l-1.2 8.2H5.2L4 8.4z"/><path ${S} d="M5.6 19.4h12.8"/>`,
  robot: `<rect ${S} x="5" y="8" width="14" height="10.4" rx="2.6"/><path ${S} d="M12 4.4V8M9 18.4v2M15 18.4v2"/><circle ${F} cx="9.4" cy="12.4" r="1.2"/><circle ${F} cx="14.6" cy="12.4" r="1.2"/><path ${S} d="M9.6 15.4h4.8"/>`,
  person: `<circle ${S} cx="12" cy="8" r="3.6"/><path ${S} d="M4.8 20c.6-3.7 3.5-5.8 7.2-5.8s6.6 2.1 7.2 5.8"/>`,
  speakers: `<path ${S} d="M3.5 10h3L11 6.4v11.2L6.5 14h-3V10z"/><path ${S} d="M14 8.6a5 5 0 010 6.8M16.6 6.2a8.6 8.6 0 010 11.6"/>`,
  speech: `<path ${S} d="M4 5.6h16v10.2H12l-4.6 3.6v-3.6H4V5.6z"/><circle ${F} cx="8.4" cy="10.7" r="1"/><circle ${F} cx="12" cy="10.7" r="1"/><circle ${F} cx="15.6" cy="10.7" r="1"/>`,
  chat: `<path ${S} d="M4.4 5.4h15.2v9.6H11l-4.4 3.4v-3.4H4.4V5.4z"/><path ${S} d="M8 8.8h8M8 11.6h5"/>`,
  emote: `<circle ${S} cx="12" cy="12" r="8"/><circle ${F} cx="9.4" cy="10.2" r="1.1"/><circle ${F} cx="14.6" cy="10.2" r="1.1"/><path ${S} d="M8.4 14.2c1 1.7 2.1 2.5 3.6 2.5s2.6-.8 3.6-2.5"/>`,
  fire: `<path ${S} d="M12 3.6c3.4 3.2 5.8 5.9 5.8 9.2a5.8 5.8 0 01-11.6 0c0-1.9.9-3.9 2.6-5.8.2 1.6.9 2.5 2 2.9-.3-2.4-.1-4.3 1.2-6.3z"/>`,
  handshake: `<path ${S} d="M3.4 12.4l3.2-3.2 3 1.2 2.4-2.2 2.4 2.2 3-1.2 3.2 3.2"/><path ${S} d="M9.2 10.6l2.2 2.2 1.2-1.2 1.2 1.2-2.4 2.4-2.2-2.2M6.6 9.2l-2 2 2.6 2.6M17.4 9.2l2 2-2.6 2.6"/>`,
  newspaper: `<path ${S} d="M4 6h12.5v13.5H4z"/><path ${S} d="M16.5 8.5H20V19.5H4"/><path ${S} d="M6.6 9.2h7M6.6 11.6h7M6.6 14h4.4M6.6 16.4h4.4"/>`,
  book: `<path ${S} d="M12 6.4C10.2 5 8 4.6 4.4 4.9v13.2c3.6-.3 5.8.1 7.6 1.5 1.8-1.4 4-1.8 7.6-1.5V4.9C16 4.6 13.8 5 12 6.4z"/><path ${S} d="M12 6.4v13.2"/>`,
  scroll: `<path ${S} d="M6.4 4.4h11.2v15.2H6.4z"/><path ${S} d="M6.4 4.4H4.2v15.2h2.2M17.6 4.4h2.2v15.2h-2.2"/><path ${S} d="M9 8.4h6M9 11.4h6M9 14.4h3.8"/>`,
  ticket: `<path ${S} d="M3.6 8h16.8v3a2 2 0 000 4v3H3.6v-3a2 2 0 000-4V8z"/><path ${S} d="M9 8v10" stroke-dasharray="1.6 2"/>`,
  stamp: `<path ${S} d="M5 5h14v14H5z"/><path ${S} d="M8 8.4h8M8 12h8M8 15.6h4.6"/>`,
  music: `<circle ${S} cx="7" cy="16.6" r="2.6"/><circle ${S} cx="17" cy="14.6" r="2.6"/><path ${S} d="M9.6 16.6V6.4l10-2v10.2"/>`,
  inbox: `<path ${S} d="M4 13.6L6.6 5h10.8L20 13.6V19H4v-5.4z"/><path ${S} d="M4 13.6h4l1.2 2h5.6l1.2-2h4"/>`,
  wand: `<path ${S} d="M5 19L15.6 8.4M13.6 6.4l1.6 1.6M18 11l1.6 1.6M17 4l.6 1.8L19.4 6.4 17.6 7l-.6 1.8-.6-1.8L14.6 6.4l1.8-.6L17 4z"/>`,
};

/** Name aliases where the call site passes the same token for name and emoji. */
INK_ICONS.skill = INK_ICONS.sparkle;
// `uiIcon('logo', '🏠')` on the result screen means "back to the title", i.e. a house.
INK_ICONS.logo = INK_ICONS.house;

/** Emoji that call sites pass as the fallback argument, mapped onto the ink set. */
export const EMOJI_TO_ICON: Record<string, string> = {
  '👑': 'crown',
  '✨': 'sparkle',
  '🎯': 'target',
  '💬': 'chat',
  '😆': 'emote',
  '🪙': 'coins',
  '💰': 'moneybag',
  '🏠': 'home',
  '🎲': 'dice',
  '🏆': 'trophy',
  '🎺': 'speakers',
  '🚩': 'flag',
  '⚠': 'warning',
  '📍': 'pin',
  '📜': 'scroll',
  '📰': 'newspaper',
  '📚': 'book',
  '🌐': 'globe',
  '🛒': 'shop',
  '🏙': 'city',
  '🏢': 'city',
  '🤖': 'robot',
  '👤': 'person',
  '🔥': 'fire',
  '💸': 'coins',
  '📈': 'chartUp',
  '📊': 'chart',
  '📅': 'calendar',
  '📄': 'scroll',
  '🛡': 'lock',
  '🚄': 'train',
  '✈': 'plane',
  '🚀': 'rocket',
  '🧞': 'wand',
  '🤝': 'handshake',
  '🎵': 'music',
  '🗣': 'speech',
  '▶': 'arrow',
  '➤': 'arrow',
};

/** Resolve a name or emoji to an ink icon id, or null when we have no ink drawing. */
export function inkIconId(name: string): string | null {
  if (INK_ICONS[name]) return name;
  const direct = EMOJI_TO_ICON[name];
  if (direct) return direct;
  // Some call sites pass base-form emoji without the variation selector.
  const stripped = name.replace(/[\uFE0F\uFE0E]/g, '');
  const alt = EMOJI_TO_ICON[stripped];
  return alt ?? null;
}

export function inkSvg(id: string): SVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.dataset.ink = id;
  svg.innerHTML = INK_ICONS[id] ?? '';
  return svg;
}
