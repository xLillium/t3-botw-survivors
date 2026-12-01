/**
 * Hand-crafted inline SVG iconography for the WILDSONG HUD.
 *
 * Every icon is authored on a 48×48 grid with solid fills / strokes only
 * (no gradient or clipPath ids), so icons can be duplicated freely in the DOM
 * and still render correctly inside hidden or re-parented containers.
 */
import type { BlessingId, WeaponId } from '../types/contracts';

const IVORY = '#F5EEDB';
const GOLD = '#E5BC5E';
const CYAN = '#4CE8D6';
const RED = '#E94B4B';
const EMBER = '#FF8A3D';
const GREEN = '#69E065';
const SLATE = '#1B242B';

export function svg(inner: string, className = 'ws-ic'): string {
  return `<svg class="${className}" viewBox="0 0 48 48" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">${inner}</svg>`;
}

const line = (d: string, color: string, width = 2.4, extra = ''): string =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;

/* ------------------------------------------------------------------ */
/* Weapons                                                             */
/* ------------------------------------------------------------------ */

const WEAPON_ICONS: Record<WeaponId, string> = {
  gale_blade:
    line('M5.5 20 C9.5 12 17 8.6 25.5 9.6', CYAN, 2, ' opacity=".85"') +
    line('M27 41.5 C34.5 40.5 40 35 41.8 27.5', CYAN, 2, ' opacity=".85"') +
    `<path d="M15.6 28.4 L37 8 L41.2 6.8 L40 11 L19.6 32.4 Z" fill="${IVORY}" stroke="${IVORY}" stroke-width="1.2" stroke-linejoin="round"/>` +
    line('M38.6 9.4 L20.6 27.4', CYAN, 1.3) +
    line('M12.5 25.5 L21.5 34.5', GOLD, 3.2) +
    line('M16.6 30.4 L9.6 37.4', GOLD, 3) +
    `<circle cx="8.2" cy="38.8" r="2.4" fill="${GOLD}"/>`,

  rune_boomerang:
    line('M27 43 C35 42 41.5 36 42.5 27.5', CYAN, 2, ' opacity=".8"') +
    `<path d="M12.5 8.6 L39.2 14.2 C41.6 14.8 41.4 18.4 39 18.6 L20.2 19.8 L19 38.8 C18.7 41.3 15.3 41.4 14.8 39 L9.2 12.4 C8.8 10 10.4 8.2 12.5 8.6 Z" fill="${GOLD}" stroke="${IVORY}" stroke-width="1.6" stroke-linejoin="round"/>` +
    `<path d="M14.6 11.6 L17.4 14.4 L14.6 17.2 L11.8 14.4 Z" fill="${CYAN}"/>` +
    `<circle cx="24" cy="15.6" r="1.4" fill="${CYAN}"/><circle cx="31" cy="16.4" r="1.2" fill="${CYAN}"/>` +
    `<circle cx="15.6" cy="24" r="1.4" fill="${CYAN}"/><circle cx="16.4" cy="31" r="1.2" fill="${CYAN}"/>`,

  spirit_orbs:
    `<circle cx="24" cy="24" r="17" fill="none" stroke="${CYAN}" stroke-width="1.4" stroke-dasharray="3 4" opacity=".65"/>` +
    `<path d="M24 18.5 L29.5 24 L24 29.5 L18.5 24 Z" fill="${GOLD}"/>` +
    `<circle cx="24" cy="7" r="5.2" fill="${CYAN}"/><circle cx="22.4" cy="5.4" r="1.6" fill="${IVORY}"/>` +
    `<circle cx="38.7" cy="32.5" r="5.2" fill="${CYAN}"/><circle cx="37.1" cy="30.9" r="1.6" fill="${IVORY}"/>` +
    `<circle cx="9.3" cy="32.5" r="5.2" fill="${CYAN}"/><circle cx="7.7" cy="30.9" r="1.6" fill="${IVORY}"/>`,

  ember_bombs:
    `<circle cx="21" cy="28.5" r="13" fill="${SLATE}" stroke="${IVORY}" stroke-width="2"/>` +
    line('M13.6 25 C14.6 21.6 17 19.6 20 19', IVORY, 2, ' opacity=".55"') +
    line('M15.5 32.5 C18.5 35.5 23.5 35.5 26.5 31.5', EMBER, 2.2) +
    `<rect x="25.4" y="12.6" width="8" height="6" rx="1.5" fill="${GOLD}" transform="rotate(40 29.4 15.6)"/>` +
    line('M32.4 12 C34 8.4 36.6 7.6 38.6 6', IVORY, 1.8) +
    `<circle cx="40" cy="5" r="3.6" fill="#FFD27A" opacity=".45"/>` +
    `<path d="M40 0.6 L41.3 3.7 L44.4 5 L41.3 6.3 L40 9.4 L38.7 6.3 L35.6 5 L38.7 3.7 Z" fill="${EMBER}"/>`,

  skyfall_arrows:
    line('M24 4 V33', IVORY, 2.4) +
    `<path d="M19 31 L24 41 L29 31 Z" fill="${GOLD}"/>` +
    line('M24 5 L20 1.5 M24 5 L28 1.5 M24 10 L20 6.5 M24 10 L28 6.5', CYAN, 1.8) +
    line('M12 9 V27', IVORY, 2.2, ' opacity=".8"') +
    `<path d="M8 25.5 L12 33.5 L16 25.5 Z" fill="${GOLD}" opacity=".9"/>` +
    line('M12 10 L9 7.5 M12 10 L15 7.5', CYAN, 1.6) +
    line('M36 9 V27', IVORY, 2.2, ' opacity=".8"') +
    `<path d="M32 25.5 L36 33.5 L40 25.5 Z" fill="${GOLD}" opacity=".9"/>` +
    line('M36 10 L33 7.5 M36 10 L39 7.5', CYAN, 1.6) +
    line('M7 45 Q24 38.5 41 45', CYAN, 2, ' opacity=".7"'),

  gale_pulse:
    `<circle cx="24" cy="24" r="18" fill="none" stroke="${IVORY}" stroke-width="1.6" stroke-dasharray="6 4" opacity=".55"/>` +
    `<circle cx="24" cy="24" r="12" fill="none" stroke="${CYAN}" stroke-width="2.2" opacity=".85"/>` +
    `<circle cx="24" cy="24" r="6.8" fill="${CYAN}" opacity=".3"/>` +
    `<path d="M24 18 L30 24 L24 30 L18 24 Z" fill="${IVORY}"/>` +
    line('M37 7 C40.5 9.5 42 13 41 16.5', CYAN, 2) +
    line('M11 41 C7.5 38.5 6 35 7 31.5', CYAN, 2) +
    line('M41 31.5 C42 35 40.5 38.5 37 41', GOLD, 2) +
    line('M7 16.5 C6 13 7.5 9.5 11 7', GOLD, 2),
};

/* ------------------------------------------------------------------ */
/* Blessings                                                           */
/* ------------------------------------------------------------------ */

const BLESSING_ICONS: Record<BlessingId, string> = {
  swiftleaf_feather:
    `<path d="M38.5 5.5 C24.5 7.5 13.5 18 11.4 32.6 L10.8 38 C25.5 36 36.4 25 38.5 5.5 Z" fill="${GREEN}" fill-opacity=".85" stroke="${IVORY}" stroke-width="1.6" stroke-linejoin="round"/>` +
    line('M7.5 42.5 L33 13', IVORY, 1.9) +
    line('M16.6 30.4 L23.4 31 M20 26.2 L27.6 26.4 M24 21.4 L31 21.2', IVORY, 1.2, ' opacity=".6"') +
    line('M29 35.5 H41 M33.5 40.5 H44', CYAN, 2),

  hearty_truffle:
    `<path d="M8 25 C8 14 16 8 24 8 C32 8 40 14 40 25 C40 27 38.5 28 36.5 28 H11.5 C9.5 28 8 27 8 25 Z" fill="#C9763E" stroke="${IVORY}" stroke-width="1.6" stroke-linejoin="round"/>` +
    `<circle cx="17" cy="17.5" r="2.6" fill="${IVORY}" opacity=".85"/><circle cx="27.5" cy="13.6" r="2" fill="${IVORY}" opacity=".85"/><circle cx="32.4" cy="21" r="2.2" fill="${IVORY}" opacity=".85"/>` +
    `<path d="M17 28 H31 L30 38 C29.7 40.5 28 42 25.5 42 H22.5 C20 42 18.3 40.5 18 38 Z" fill="${IVORY}"/>` +
    `<path d="M24 39.4 C21 37.2 19.4 35.6 19.4 33.8 C19.4 32.5 20.4 31.5 21.7 31.5 C22.7 31.5 23.5 32.1 24 32.9 C24.5 32.1 25.3 31.5 26.3 31.5 C27.6 31.5 28.6 32.5 28.6 33.8 C28.6 35.6 27 37.2 24 39.4 Z" fill="${RED}"/>`,

  magnet_stone:
    `<path d="M13 8 V24 A11 11 0 0 0 35 24 V8" fill="none" stroke="#7C8B98" stroke-width="7"/>` +
    `<path d="M13 8 V14" stroke="${RED}" stroke-width="7"/>` +
    `<path d="M35 8 V14" stroke="${CYAN}" stroke-width="7"/>` +
    line('M18.5 24 A5.5 5.5 0 0 0 29.5 24', CYAN, 1.4, ' opacity=".85"') +
    `<path d="M24 41.5 L26 43.5 L24 45.5 L22 43.5 Z" fill="${GOLD}"/>` +
    `<path d="M14 40 L15.4 41.4 L14 42.8 L12.6 41.4 Z" fill="${GOLD}" opacity=".8"/>` +
    `<path d="M34 40 L35.4 41.4 L34 42.8 L32.6 41.4 Z" fill="${GOLD}" opacity=".8"/>`,

  hylian_whetstone:
    `<g transform="rotate(-12 24 33)"><rect x="7" y="27" width="34" height="12" rx="4" fill="#6F7F8C" stroke="${IVORY}" stroke-width="1.6"/>` +
    line('M12 33 H20 M24.5 31.5 H34 M15 36 H27', IVORY, 1.1, ' opacity=".35"') +
    `</g>` +
    `<path d="M8 22.5 L35.5 9.6 L40.2 10.4 L12.6 25.8 Z" fill="${IVORY}"/>` +
    line('M10.5 23 L36 11.2', CYAN, 1, ' opacity=".9"') +
    `<path d="M39 15.5 L40.2 19.6 L44.4 20.8 L40.2 22 L39 26 L37.8 22 L33.6 20.8 L37.8 19.6 Z" fill="${GOLD}"/>` +
    `<circle cx="31.5" cy="19.5" r="1.3" fill="${CYAN}"/>`,

  chrono_amber:
    `<path d="M24 4.5 L39.5 13.8 V34.2 L24 43.5 L8.5 34.2 V13.8 Z" fill="#E59A2E" fill-opacity=".92" stroke="${IVORY}" stroke-width="1.6" stroke-linejoin="round"/>` +
    line('M24 4.5 V11.5 M39.5 13.8 L33.4 17.2 M8.5 13.8 L14.6 17.2 M24 43.5 V36.5 M39.5 34.2 L33.4 30.8 M8.5 34.2 L14.6 30.8', IVORY, 1.1, ' opacity=".5"') +
    `<circle cx="24" cy="24" r="9.2" fill="#3A2410" fill-opacity=".6" stroke="${GOLD}" stroke-width="1.4"/>` +
    line('M24 24 V17.6 M24 24 L28.6 26.6', IVORY, 1.9) +
    `<circle cx="24" cy="24" r="1.5" fill="${CYAN}"/>`,

  echo_prism:
    line('M2.5 26.5 L15 22.5', IVORY, 2.2) +
    `<path d="M20 7 L35 36.5 H5 Z" fill="${CYAN}" fill-opacity=".22" stroke="${IVORY}" stroke-width="1.8" stroke-linejoin="round"/>` +
    line('M20 7 L22.2 36.5', IVORY, 1, ' opacity=".45"') +
    line('M27.4 22 L45 15.5', CYAN, 2) +
    line('M28.4 24.6 L45.5 24.6', GOLD, 2) +
    line('M29.2 27.2 L44.5 33.5', '#B48CFF', 2),
};

/* ------------------------------------------------------------------ */
/* Hearts                                                              */
/* ------------------------------------------------------------------ */

const HEART_PATH =
  'M24 42 C10 32 4 24 4 16 C4 9.5 9 5 15 5 C19 5 22.4 7.2 24 10.5 C25.6 7.2 29 5 33 5 C39 5 44 9.5 44 16 C44 24 38 32 24 42 Z';
const HEART_LEFT_HALF = 'M24 42 C10 32 4 24 4 16 C4 9.5 9 5 15 5 C19 5 22.4 7.2 24 10.5 Z';
const HEART_SHINE = 'M10.5 15.5 C10.5 12 12.6 9.8 15.6 9.6';

export type HeartFill = 'full' | 'half' | 'empty';

export function heartIcon(fill: HeartFill): string {
  const base = `<path d="${HEART_PATH}" fill="rgba(24,14,16,0.62)" stroke="${IVORY}" stroke-opacity="${fill === 'empty' ? 0.55 : 0.95}" stroke-width="2.6" stroke-linejoin="round"/>`;
  if (fill === 'empty') return svg(base, 'ws-ic ws-heart-svg');
  const red =
    fill === 'full'
      ? `<path d="${HEART_PATH}" fill="${RED}" stroke="${IVORY}" stroke-width="2.6" stroke-linejoin="round"/>`
      : `${base}<path d="${HEART_LEFT_HALF}" fill="${RED}"/><path d="${HEART_PATH}" fill="none" stroke="${IVORY}" stroke-width="2.6" stroke-linejoin="round"/>`;
  return svg(red + line(HEART_SHINE, '#FFFFFF', 2.6, ' opacity=".55"'), 'ws-ic ws-heart-svg');
}

/* ------------------------------------------------------------------ */
/* Emblems & controls                                                  */
/* ------------------------------------------------------------------ */

export const ICONS = {
  crest: svg(
    `<circle cx="24" cy="24" r="21" fill="none" stroke="${GOLD}" stroke-width="1.4"/>` +
      `<circle cx="24" cy="24" r="17" fill="none" stroke="${GOLD}" stroke-width=".9" stroke-dasharray="1.6 2.6" opacity=".75"/>` +
      `<path d="M24 1.5 L27.2 20.8 L46.5 24 L27.2 27.2 L24 46.5 L20.8 27.2 L1.5 24 L20.8 20.8 Z" fill="${GOLD}"/>` +
      `<path d="M24 11 L25.8 22.2 L37 24 L25.8 25.8 L24 37 L22.2 25.8 L11 24 L22.2 22.2 Z" fill="${IVORY}" opacity=".9" transform="rotate(45 24 24)"/>` +
      `<circle cx="24" cy="24" r="5.4" fill="${SLATE}" stroke="${CYAN}" stroke-width="1.6"/>` +
      `<circle cx="24" cy="24" r="2" fill="${CYAN}"/>`,
    'ws-ic ws-crest-svg',
  ),
  audioOn: svg(
    `<path d="M7 19 H14.5 L25 10.5 V37.5 L14.5 29 H7 Z" fill="${IVORY}" stroke="${IVORY}" stroke-width="1.4" stroke-linejoin="round"/>` +
      line('M30.5 18 A8.5 8.5 0 0 1 30.5 30', IVORY, 2.6) +
      line('M35 12.5 A15.5 15.5 0 0 1 35 35.5', CYAN, 2.6),
  ),
  audioOff: svg(
    `<path d="M7 19 H14.5 L25 10.5 V37.5 L14.5 29 H7 Z" fill="${IVORY}" stroke="${IVORY}" stroke-width="1.4" stroke-linejoin="round" opacity=".75"/>` +
      line('M31 18.5 L42 29.5 M42 18.5 L31 29.5', RED, 2.8),
  ),
  pause: svg(
    `<rect x="12" y="10" width="8" height="28" rx="2.4" fill="${IVORY}"/><rect x="28" y="10" width="8" height="28" rx="2.4" fill="${IVORY}"/>`,
  ),
  play: svg(`<path d="M15 9.5 L38 24 L15 38.5 Z" fill="${IVORY}" stroke="${IVORY}" stroke-width="2" stroke-linejoin="round"/>`),
  restart: svg(
    line('M37.5 24 A13.5 13.5 0 1 1 33.6 14.4', IVORY, 3) +
      `<path d="M36.6 6.8 L37.6 17.6 L26.8 16.4 Z" fill="${GOLD}"/>`,
  ),
  dash: svg(
    line('M24 13 L35 24 L24 35', IVORY, 3.4) +
      line('M14 15.5 L22.5 24 L14 32.5', IVORY, 3, ' opacity=".65"') +
      line('M4 18 H11 M3 24 H13 M4 30 H11', CYAN, 2.2),
  ),
  swords: svg(
    line('M9 9 L31 31 M39 9 L17 31', IVORY, 2.8) +
      line('M26.5 35.5 L35.5 26.5 M12.5 26.5 L21.5 35.5', GOLD, 2.8) +
      line('M33 33 L39.5 39.5 M15 33 L8.5 39.5', GOLD, 3),
  ),
  hourglass: svg(
    line('M13 6 H35 M13 42 H35', GOLD, 2.6) +
      `<path d="M15.5 6 C15.5 16 24 19 24 24 C24 29 15.5 32 15.5 42 H32.5 C32.5 32 24 29 24 24 C24 19 32.5 16 32.5 6 Z" fill="none" stroke="${IVORY}" stroke-width="2.2" stroke-linejoin="round"/>` +
      `<path d="M19 38.5 C20 34 24 32 24 30 C24 32 28 34 29 38.5 Z" fill="${CYAN}"/>`,
  ),
  spark: svg(`<path d="M24 3 L28 20 L45 24 L28 28 L24 45 L20 28 L3 24 L20 20 Z" fill="${GOLD}"/>`),
  heartFull: heartIcon('full'),
  scroll: svg(
    `<rect x="11" y="8" width="26" height="32" rx="3" fill="none" stroke="${IVORY}" stroke-width="2.2"/>` +
      line('M17 16 H31 M17 22 H31 M17 28 H26', GOLD, 2),
  ),
} as const;

export function weaponIcon(id: WeaponId): string {
  return svg(WEAPON_ICONS[id] ?? WEAPON_ICONS.gale_blade, `ws-ic ws-ic--${id}`);
}

export function blessingIcon(id: BlessingId): string {
  return svg(BLESSING_ICONS[id] ?? BLESSING_ICONS.swiftleaf_feather, `ws-ic ws-ic--${id}`);
}
