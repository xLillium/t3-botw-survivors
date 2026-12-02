/**
 * Hand-crafted inline SVG iconography for the WILDSONG HUD.
 *
 * Every icon is authored on a 48×48 grid with solid fills / strokes only
 * (no gradient or clipPath ids), so icons can be duplicated freely in the DOM
 * and still render correctly inside hidden or re-parented containers.
 */
import type { MetaUpgradeId } from '../meta/types';
import type { BlessingId, EnemyKind, WeaponId } from '../types/contracts';

const IVORY = '#F5EEDB';
const GOLD = '#E5BC5E';
const CYAN = '#4CE8D6';
const RED = '#E94B4B';
const EMBER = '#FF8A3D';
const GREEN = '#69E065';
const SLATE = '#1B242B';
const EMERALD = '#2FBF71';
const JADE = '#8BEAB5';
const STONE = '#6E7A86';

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
/* Foes (codex silhouettes)                                            */
/* ------------------------------------------------------------------ */

const ENEMY_ICONS: Record<EnemyKind, string> = {
  chuchu:
    `<path d="M24 7.5 C30.5 7.5 33.4 13.6 35.2 19.6 C40.4 22.6 43.5 28.4 43.5 33.6 C43.5 39.6 38.2 42.5 31 42.5 H17 C9.8 42.5 4.5 39.6 4.5 33.6 C4.5 28.4 7.6 22.6 12.8 19.6 C14.6 13.6 17.5 7.5 24 7.5 Z" fill="#5FA8E8" stroke="${IVORY}" stroke-width="1.8" stroke-linejoin="round"/>` +
    line('M16.5 15.5 C17.6 12.6 19.6 11 22 10.6', '#FFFFFF', 2.2, ' opacity=".6"') +
    `<ellipse cx="17.6" cy="29" rx="2.8" ry="3.8" fill="${SLATE}"/><ellipse cx="30.4" cy="29" rx="2.8" ry="3.8" fill="${SLATE}"/>` +
    `<circle cx="18.4" cy="27.6" r="1" fill="${IVORY}"/><circle cx="31.2" cy="27.6" r="1" fill="${IVORY}"/>` +
    line('M20.5 36 Q24 38.4 27.5 36', SLATE, 1.8),

  boko:
    `<path d="M11.5 22.5 L2.5 16.5 L9.8 30 Z M36.5 22.5 L45.5 16.5 L38.2 30 Z" fill="#B8553A" stroke="${IVORY}" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<path d="M24 11.5 C33 11.5 38.5 17.6 38.5 26 C38.5 33.8 32.8 39.5 24 39.5 C15.2 39.5 9.5 33.8 9.5 26 C9.5 17.6 15 11.5 24 11.5 Z" fill="#D2694A" stroke="${IVORY}" stroke-width="1.8"/>` +
    `<path d="M24 12 L21.2 2.8 L27.4 9.4 Z" fill="${IVORY}"/>` +
    `<circle cx="17.6" cy="23.6" r="2.6" fill="${GOLD}"/><circle cx="30.4" cy="23.6" r="2.6" fill="${GOLD}"/>` +
    `<circle cx="17.6" cy="23.6" r="1.1" fill="${SLATE}"/><circle cx="30.4" cy="23.6" r="1.1" fill="${SLATE}"/>` +
    `<ellipse cx="24" cy="31" rx="6.4" ry="4.6" fill="#F0A27E"/>` +
    `<circle cx="21.8" cy="30.4" r="1.1" fill="${SLATE}"/><circle cx="26.2" cy="30.4" r="1.1" fill="${SLATE}"/>` +
    `<path d="M18.6 35 L17.6 41 L21.2 36.2 Z M29.4 35 L30.4 41 L26.8 36.2 Z" fill="${IVORY}"/>`,

  keese:
    `<path d="M22 21 C17.5 14.5 10.5 11.2 2.5 12.8 C5.6 15.6 6.6 18.6 5.6 22.6 C9 21.6 11.8 22.8 12.8 26 C15 24.2 18 24.8 19.6 28 Z" fill="#7E5BB5" stroke="${IVORY}" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<path d="M26 21 C30.5 14.5 37.5 11.2 45.5 12.8 C42.4 15.6 41.4 18.6 42.4 22.6 C39 21.6 36.2 22.8 35.2 26 C33 24.2 30 24.8 28.4 28 Z" fill="#7E5BB5" stroke="${IVORY}" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<path d="M19.4 18.6 L18.6 12.6 L22 16.4 Z M28.6 18.6 L29.4 12.6 L26 16.4 Z" fill="#5A3E8A" stroke="${IVORY}" stroke-width="1.1" stroke-linejoin="round"/>` +
    `<ellipse cx="24" cy="25" rx="6.6" ry="8.4" fill="#5A3E8A" stroke="${IVORY}" stroke-width="1.6"/>` +
    `<circle cx="21.4" cy="23.4" r="1.9" fill="${EMBER}"/><circle cx="26.6" cy="23.4" r="1.9" fill="${EMBER}"/>` +
    `<path d="M22 29.2 L23 31.6 L24 29.4 L25 31.6 L26 29.2" fill="none" stroke="${IVORY}" stroke-width="1" stroke-linejoin="round"/>`,

  lizal:
    `<path d="M9.6 21 L7.6 10.6 L14.4 17.4 L15.8 7.6 L20.6 15.4 L24 6.6 L26.4 16 Z" fill="${GOLD}" stroke="${IVORY}" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<path d="M5.5 30.5 C5.5 22.4 12.6 16 22 16 C30 16 36.4 19 42.4 22.8 C44.6 24.3 44.6 27.2 42.4 28.4 C36.4 31.4 30 33.6 22 34.4 C13 35.4 5.5 35.4 5.5 30.5 Z" fill="#4FA36A" stroke="${IVORY}" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<circle cx="27.6" cy="22.4" r="2.8" fill="${GOLD}"/>` +
    line('M27.6 20.4 V24.4', SLATE, 1.3) +
    line('M29.6 28.6 L42 26.4', SLATE, 1.6) +
    `<path d="M32 28.2 L33 30.4 L34.2 27.8 L35.4 29.8 L36.4 27.4" fill="none" stroke="${IVORY}" stroke-width="1" stroke-linejoin="round"/>` +
    line('M10 38.5 C15 41.8 23 42.4 30 40', '#4FA36A', 3, ' opacity=".7"'),

  stalker:
    `<path d="M24 6.5 C34.2 6.5 40.5 13.6 40.5 22 C40.5 27.2 37.6 30.4 34 31.4 V37 C34 39.4 32.2 41.5 29.8 41.5 H18.2 C15.8 41.5 14 39.4 14 37 V31.4 C10.4 30.4 7.5 27.2 7.5 22 C7.5 13.6 13.8 6.5 24 6.5 Z" fill="#E6DCC4" stroke="${SLATE}" stroke-width="1.6" stroke-linejoin="round"/>` +
    `<ellipse cx="17.8" cy="21.6" rx="4.4" ry="4.9" fill="${SLATE}"/><ellipse cx="30.2" cy="21.6" rx="4.4" ry="4.9" fill="${SLATE}"/>` +
    `<circle cx="17.8" cy="22.2" r="1.7" fill="${RED}"/><circle cx="30.2" cy="22.2" r="1.7" fill="${RED}"/>` +
    `<path d="M24 26.6 L21.8 31 H26.2 Z" fill="${SLATE}"/>` +
    line('M19 35 V39 M22.3 35 V40 M25.7 35 V40 M29 35 V39', SLATE, 1.5) +
    line('M11 13 L6 6.5 M37 13 L42 6.5', '#E6DCC4', 2.6),

  warden:
    line('M13 32 L6.5 43 M20 33 L17.5 44 M28 33 L30.5 44 M35 32 L41.5 43', IVORY, 3.2) +
    `<path d="M7.5 29 C7.5 16.4 14.6 7.5 24 7.5 C33.4 7.5 40.5 16.4 40.5 29 Z" fill="${STONE}" stroke="${IVORY}" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<rect x="5.5" y="27.5" width="37" height="6" rx="2.4" fill="#4A545E" stroke="${GOLD}" stroke-width="1.4"/>` +
    line('M12.4 20 C13.6 15.6 16 12.6 19 11', CYAN, 1.6, ' opacity=".85"') +
    line('M35.6 20 C34.4 15.6 32 12.6 29 11', CYAN, 1.6, ' opacity=".85"') +
    `<circle cx="24" cy="19.5" r="6.4" fill="${SLATE}" stroke="${CYAN}" stroke-width="1.8"/>` +
    `<circle cx="24" cy="19.5" r="2.8" fill="${EMBER}"/>` +
    `<circle cx="13" cy="30.5" r="1.2" fill="${EMBER}"/><circle cx="24" cy="30.5" r="1.2" fill="${EMBER}"/><circle cx="35" cy="30.5" r="1.2" fill="${EMBER}"/>`,
};

/* ------------------------------------------------------------------ */
/* Shrine of Blessings: permanent meta upgrades                        */
/* ------------------------------------------------------------------ */

const RUPEE_BODY =
  `<path d="M24 3.5 L35 13 V35 L24 44.5 L13 35 V13 Z" fill="${EMERALD}" stroke="${IVORY}" stroke-width="1.8" stroke-linejoin="round"/>` +
  `<path d="M24 10 L29.4 15 V33 L24 38 L18.6 33 V15 Z" fill="${JADE}" opacity=".75"/>` +
  line('M24 3.5 V10 M35 13 L29.4 15 M13 13 L18.6 15 M35 35 L29.4 33 M13 35 L18.6 33 M24 44.5 V38', IVORY, 1, ' opacity=".55"') +
  line('M21 14.5 V27', '#FFFFFF', 2, ' opacity=".7"');

const META_ICONS: Record<MetaUpgradeId, string> = {
  heart_vessel:
    `<path d="${'M24 42 C10 32 4 24 4 16 C4 9.5 9 5 15 5 C19 5 22.4 7.2 24 10.5 C25.6 7.2 29 5 33 5 C39 5 44 9.5 44 16 C44 24 38 32 24 42 Z'}" fill="${RED}" stroke="${GOLD}" stroke-width="2.6" stroke-linejoin="round"/>` +
    line('M10.5 15.5 C10.5 12 12.6 9.8 15.6 9.6', '#FFFFFF', 2.4, ' opacity=".55"') +
    line('M24 16.5 V29.5 M17.5 23 H30.5', IVORY, 3.2),

  ancient_edge:
    `<path d="M14 30 L36.6 7.4 L41.4 6.6 L40.6 11.4 L18 34 Z" fill="${IVORY}" stroke="${IVORY}" stroke-width="1.2" stroke-linejoin="round"/>` +
    line('M38.4 9.6 L17 31', CYAN, 1.6) +
    `<path d="M27 17 L31 21 L29 23 L25 19 Z" fill="${EMBER}"/>` +
    line('M10.5 27.5 L20.5 37.5', GOLD, 3.4) +
    line('M15.6 32.4 L8 40', GOLD, 3) +
    `<circle cx="7" cy="41" r="2.6" fill="${CYAN}"/>`,

  traveler_boots:
    `<path d="M15 6.5 H27 V24.5 L37.6 28.6 C40.6 29.8 42 32 42 34.6 V38.5 H11.5 C10 38.5 9 37.4 9.2 36 L12.4 26 Z" fill="#9A6A3C" stroke="${IVORY}" stroke-width="1.7" stroke-linejoin="round"/>` +
    `<rect x="9" y="38" width="33.5" height="4.5" rx="1.8" fill="#5A3D22" stroke="${IVORY}" stroke-width="1.3"/>` +
    line('M14 11.5 H28 M13.4 16.5 H27.4', GOLD, 1.8) +
    line('M27 25 L31 23.6 M29.6 26.6 L33.6 25.2', IVORY, 1.2, ' opacity=".55"') +
    line('M2.5 22 H8 M1.5 28 H8.6 M3 34 H7.6', CYAN, 2),

  stamina_vessel:
    `<circle cx="24" cy="24" r="17" fill="none" stroke="rgba(245,238,219,0.25)" stroke-width="6"/>` +
    `<path d="M24 7 A17 17 0 1 1 7.8 29.2" fill="none" stroke="${GREEN}" stroke-width="6" stroke-linecap="round"/>` +
    line('M21 17 L28 24 L21 31', IVORY, 3) +
    line('M14.6 19.6 L19 24 L14.6 28.4', CYAN, 2.4, ' opacity=".8"') +
    `<path d="M40 3 L41.4 6.6 L45 8 L41.4 9.4 L40 13 L38.6 9.4 L35 8 L38.6 6.6 Z" fill="${GOLD}"/>`,

  magnet_charm:
    line('M18 6.5 C18 3 30 3 30 6.5', GOLD, 2) +
    `<circle cx="24" cy="8.6" r="2.6" fill="none" stroke="${GOLD}" stroke-width="1.8"/>` +
    `<path d="M14 13 V27 A10 10 0 0 0 34 27 V13" fill="none" stroke="#7C8B98" stroke-width="7"/>` +
    `<path d="M14 13 V18.5" stroke="${RED}" stroke-width="7"/>` +
    `<path d="M34 13 V18.5" stroke="${CYAN}" stroke-width="7"/>` +
    `<path d="M24 39.5 L26.4 42 L24 44.5 L21.6 42 Z" fill="${EMERALD}" stroke="${IVORY}" stroke-width=".8"/>` +
    `<path d="M13 40.5 L14.6 42 L13 43.5 L11.4 42 Z" fill="${GOLD}"/><path d="M35 40.5 L36.6 42 L35 43.5 L33.4 42 Z" fill="${GOLD}"/>`,

  rupee_blessing:
    `<g transform="translate(-3 2) scale(0.92)">${RUPEE_BODY}</g>` +
    `<path d="M38.5 3 L40.4 8.6 L46 10.5 L40.4 12.4 L38.5 18 L36.6 12.4 L31 10.5 L36.6 8.6 Z" fill="${GOLD}"/>` +
    `<path d="M40 30 L41 33 L44 34 L41 35 L40 38 L39 35 L36 34 L39 33 Z" fill="${GOLD}" opacity=".8"/>`,
};

/* ------------------------------------------------------------------ */
/* Hearts                                                              */
/* ------------------------------------------------------------------ */

const HEART_PATH =
  'M24 42 C10 32 4 24 4 16 C4 9.5 9 5 15 5 C19 5 22.4 7.2 24 10.5 C25.6 7.2 29 5 33 5 C39 5 44 9.5 44 16 C44 24 38 32 24 42 Z';
const HEART_LEFT_HALF = 'M24 42 C10 32 4 24 4 16 C4 9.5 9 5 15 5 C19 5 22.4 7.2 24 10.5 Z';
/** Inner crimson shade hugging the right lobe and the point (kept inside the outline). */
const HEART_SHADE = 'M38.6 13.4 C40 19.6 36.6 27 24 37.4';
const HEART_SHADE_HALF = 'M23.2 36.6 C16 31 11.6 26.6 9.4 22.4';
const RUBY_DEEP = '#A3202F';
const OBSIDIAN_RIM = '#2A1215';

export type HeartFill = 'full' | 'half' | 'empty';

/** Glossy ruby Heart Container: dark rim, crimson body, inner shade and a crisp specular. */
export function heartIcon(fill: HeartFill): string {
  const vessel = `<path d="${HEART_PATH}" fill="rgba(20,12,14,0.66)" stroke="${OBSIDIAN_RIM}" stroke-width="4.6" stroke-linejoin="round"/>`;
  const rim = (opacity: number): string =>
    `<path d="${HEART_PATH}" fill="none" stroke="${IVORY}" stroke-opacity="${opacity}" stroke-width="1.9" stroke-linejoin="round"/>`;
  if (fill === 'empty') return svg(vessel + rim(0.5), 'ws-ic ws-heart-svg');
  const specular =
    `<ellipse cx="13.6" cy="13.2" rx="4.6" ry="2.7" transform="rotate(-38 13.6 13.2)" fill="#FFFFFF" opacity=".82"/>` +
    `<circle cx="19.4" cy="9.6" r="1.25" fill="#FFFFFF" opacity=".7"/>`;
  const body =
    fill === 'full'
      ? `<path d="${HEART_PATH}" fill="${RED}"/>` + line(HEART_SHADE, RUBY_DEEP, 5.2, ' opacity=".7"')
      : `<path d="${HEART_LEFT_HALF}" fill="${RED}"/>` + line(HEART_SHADE_HALF, RUBY_DEEP, 4.4, ' opacity=".6"');
  return svg(vessel + body + specular + rim(0.92), 'ws-ic ws-heart-svg');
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
  rupee: svg(RUPEE_BODY, 'ws-ic ws-rupee-svg'),
  shrine: svg(
    line('M24 2.5 V11', CYAN, 2, ' opacity=".7"') +
      `<rect x="5" y="38" width="38" height="5.5" rx="1.4" fill="#39454F" stroke="${GOLD}" stroke-width="1.3"/>` +
      `<rect x="9.5" y="33.5" width="29" height="5" rx="1.2" fill="#2E3943" stroke="${GOLD}" stroke-width="1.1"/>` +
      `<path d="M11.5 33.5 C11.5 21 16.6 12 24 12 C31.4 12 36.5 21 36.5 33.5 Z" fill="#24313A" stroke="${CYAN}" stroke-width="1.7" stroke-linejoin="round"/>` +
      `<path d="M16.5 24.5 Q24 17.6 31.5 24.5 Q24 31.4 16.5 24.5 Z" fill="none" stroke="${EMBER}" stroke-width="1.7"/>` +
      `<circle cx="24" cy="24.5" r="2.5" fill="${EMBER}"/>` +
      line('M24 28.6 V32', EMBER, 1.6),
  ),
  codex: svg(
    `<rect x="8" y="5.5" width="32" height="37" rx="4.5" fill="${SLATE}" stroke="${GOLD}" stroke-width="1.7"/>` +
      `<rect x="12" y="10" width="24" height="22" rx="2" fill="#123A3C" stroke="${CYAN}" stroke-width="1.3"/>` +
      `<path d="M15.5 21 Q24 13.6 32.5 21 Q24 28.4 15.5 21 Z" fill="none" stroke="${CYAN}" stroke-width="1.6"/>` +
      `<circle cx="24" cy="21" r="2.6" fill="${CYAN}"/>` +
      line('M15 37 H25', GOLD, 1.8) +
      `<circle cx="32" cy="37" r="1.9" fill="${EMBER}"/>`,
  ),
  windDash: svg(
    line('M5 16.5 H26.5 C31.4 16.5 34.6 13.6 34.6 10 C34.6 7 32.2 4.8 29.4 4.8 C26.8 4.8 25 6.8 25 9', IVORY, 3) +
      line('M3 24.5 H36 C40.6 24.5 43.6 27.6 43.6 31.6 C43.6 35.2 41 37.8 37.8 37.8 C35 37.8 33 35.8 33 33.4', CYAN, 3) +
      line('M9 32.5 H24', IVORY, 3, ' opacity=".7"'),
  ),
  veiled: svg(
    `<path d="M5 24 Q24 7.5 43 24 Q24 40.5 5 24 Z" fill="none" stroke="${CYAN}" stroke-width="1.8" stroke-linejoin="round" opacity=".75"/>` +
      `<circle cx="24" cy="24" r="6" fill="none" stroke="${CYAN}" stroke-width="1.8" opacity=".85"/>` +
      `<circle cx="24" cy="24" r="2.2" fill="${CYAN}"/>` +
      line('M24 9 V4 M14.2 12 L11 8 M33.8 12 L37 8', CYAN, 1.8, ' opacity=".7"') +
      `<path d="M24 33.5 L21.6 41 H26.4 Z" fill="${CYAN}" opacity=".55"/>`,
  ),
  close: svg(line('M13 13 L35 35 M35 13 L13 35', IVORY, 3.2)),
  /** Hero Animation Studio: Aelion bust on a turntable plinth with motion arcs. */
  studio: svg(
    `<circle cx="24" cy="13.5" r="6" fill="${IVORY}"/>` +
      `<path d="M13 33.5 C13 25.6 18 21.5 24 21.5 C30 21.5 35 25.6 35 33.5 Z" fill="#3E7FB8" stroke="${IVORY}" stroke-width="1.6" stroke-linejoin="round"/>` +
      `<path d="M20.4 22.4 L24 27.4 L27.6 22.4" fill="none" stroke="${RED}" stroke-width="2.2" stroke-linejoin="round"/>` +
      `<ellipse cx="24" cy="38" rx="15" ry="4.2" fill="none" stroke="${GOLD}" stroke-width="2"/>` +
      line('M5.5 26 C4.4 20.6 6 15.6 9.4 12.2', CYAN, 2) +
      line('M42.5 26 C43.6 20.6 42 15.6 38.6 12.2', CYAN, 2) +
      `<path d="M38.6 12.2 L39.6 16.6 L35 15.6 Z" fill="${CYAN}"/>`,
  ),
  rotatePhone: rotatePhoneSvg(),
  installApp: installAppSvg(),
  fullscreenEnter: fullscreenSvg(false),
  fullscreenExit: fullscreenSvg(true),
  iosShare: iosShareSvg(),
  iosAddHome: iosAddHomeSvg(),
} as const;

/* ------------------------------------------------------------------ */
/* Mobile / PWA glyphs                                                 */
/* ------------------------------------------------------------------ */

/**
 * Portrait phone turning to landscape inside a dashed landscape ghost frame,
 * circled by two Sheikah-cyan arc arrows. The handset sits in `.ws-ic-rot`
 * so CSS can animate the quarter turn (transform-box: fill-box).
 */
function rotatePhoneSvg(): string {
  return svg(
    `<rect x="5" y="15.5" width="38" height="17" rx="3.4" fill="none" stroke="${GOLD}" stroke-width="1.4" stroke-dasharray="2.4 2.6" opacity=".6"/>` +
      `<g class="ws-ic-rot">` +
      `<rect x="15.5" y="6.5" width="17" height="31" rx="3.6" fill="${SLATE}" stroke="${IVORY}" stroke-width="2.2"/>` +
      `<rect x="18.4" y="10.4" width="11.2" height="21.6" rx="1.2" fill="${CYAN}" opacity=".3"/>` +
      `<path d="M24 17.6 L26.6 21.2 L24 24.8 L21.4 21.2 Z" fill="${CYAN}"/>` +
      `<circle cx="24" cy="34.6" r="1.2" fill="${IVORY}"/>` +
      `</g>` +
      line('M35.6 6.4 C40.6 8.6 43.6 12.8 44.2 18.2', CYAN, 2.3) +
      `<path d="M41.4 17.4 L44.4 21.8 L47 17 Z" fill="${CYAN}"/>` +
      line('M12.4 41.6 C7.4 39.4 4.4 35.2 3.8 29.8', CYAN, 2.3) +
      `<path d="M6.6 30.6 L3.6 26.2 L1 31 Z" fill="${CYAN}"/>`,
    'ws-ic ws-ic--rotate',
  );
}

/** Install emblem: ivory arrow landing in a gilded tray with a Sheikah diamond. */
function installAppSvg(): string {
  return svg(
    line('M24 5.5 V28', IVORY, 3) +
      line('M15.5 20 L24 28.8 L32.5 20', IVORY, 3) +
      line('M7.5 29.5 V37.8 C7.5 40 9 41.5 11.2 41.5 H36.8 C39 41.5 40.5 40 40.5 37.8 V29.5', GOLD, 2.8) +
      `<path d="M24 33.2 L26.4 35.6 L24 38 L21.6 35.6 Z" fill="${CYAN}"/>`,
    'ws-ic ws-ic--install',
  );
}

/** Four gold corner brackets pointing out (enter) or in (exit), cyan core. */
function fullscreenSvg(exit: boolean): string {
  const corners = exit
    ? 'M17 6 V17 H6 M31 6 V17 H42 M17 42 V31 H6 M31 42 V31 H42'
    : 'M6 16 V6 H16 M32 6 H42 V16 M6 32 V42 H16 M42 32 V42 H32';
  return svg(
    line(corners, IVORY, 3) + `<path d="M24 19.5 L28.5 24 L24 28.5 L19.5 24 Z" fill="${CYAN}"/>`,
    `ws-ic ws-ic--fullscreen-${exit ? 'exit' : 'enter'}`,
  );
}

/** Safari's share glyph: open box with an upward arrow. */
function iosShareSvg(): string {
  return svg(
    line('M17.5 19 H13.6 C11.6 19 10.5 20.1 10.5 22.1 V39.4 C10.5 41.4 11.6 42.5 13.6 42.5 H34.4 C36.4 42.5 37.5 41.4 37.5 39.4 V22.1 C37.5 20.1 36.4 19 34.4 19 H30.5', IVORY, 2.6) +
      line('M24 29.5 V5', CYAN, 2.8) +
      line('M16.8 12.2 L24 5 L31.2 12.2', CYAN, 2.8),
    'ws-ic ws-ic--ios-share',
  );
}

/** "Add to Home Screen": rounded square with a plus. */
function iosAddHomeSvg(): string {
  return svg(
    `<rect x="7.5" y="7.5" width="33" height="33" rx="8" fill="none" stroke="${IVORY}" stroke-width="2.6"/>` +
      line('M24 15.5 V32.5 M15.5 24 H32.5', CYAN, 3),
    'ws-ic ws-ic--ios-add',
  );
}

export const rotatePhoneIcon = ICONS.rotatePhone;
export const installAppIcon = ICONS.installApp;
export const fullscreenEnterIcon = ICONS.fullscreenEnter;
export const fullscreenExitIcon = ICONS.fullscreenExit;
export const iosShareIcon = ICONS.iosShare;
export const iosAddHomeIcon = ICONS.iosAddHome;

export function weaponIcon(id: WeaponId): string {
  return svg(WEAPON_ICONS[id] ?? WEAPON_ICONS.gale_blade, `ws-ic ws-ic--${id}`);
}

export function blessingIcon(id: BlessingId): string {
  return svg(BLESSING_ICONS[id] ?? BLESSING_ICONS.swiftleaf_feather, `ws-ic ws-ic--${id}`);
}

export function enemyIcon(kind: EnemyKind): string {
  return svg(ENEMY_ICONS[kind] ?? ENEMY_ICONS.chuchu, `ws-ic ws-ic--${kind}`);
}

export function metaUpgradeIcon(id: MetaUpgradeId): string {
  return svg(META_ICONS[id] ?? META_ICONS.heart_vessel, `ws-ic ws-ic--${id}`);
}
