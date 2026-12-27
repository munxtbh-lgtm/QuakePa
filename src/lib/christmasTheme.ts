export const CHRISTMAS_EDITION_LABEL = 'QuakePa 1.0.5 Christmas Edition';
export const CHRISTMAS_SETTING_LABEL = 'QuakePa Navideño';

export type ChristmasVisualSurface = 'header' | 'navigation' | 'map' | 'leaflet' | 'operations_map';

export interface ChristmasSnowflakeSpec {
  id: string;
  leftPct: number;
  sizePx: number;
  durationSec: number;
  delaySec: number;
  driftPx: number;
  opacity: number;
  mobileVisible: boolean;
}

export interface ChristmasLightBulbSpec {
  id: string;
  color: string;
  glow: string;
  delaySec: number;
  durationSec: number;
}

export interface ChristmasThemeResolutionInput {
  enabled: boolean | undefined | null;
  hasError?: boolean;
  forceSimulateError?: boolean;
}

/**
 * Resolves safely whether the Christmas Edition decorative layer should render.
 * Never throws; any missing preference defaults to enabled (v1.0.5), while any error
 * or simulated failure cleanly disables decoration so QuakePa keeps operating normally.
 */
export function resolveChristmasThemeActive(input: ChristmasThemeResolutionInput): boolean {
  try {
    if (input.hasError || input.forceSimulateError) {
      return false;
    }
    return input.enabled !== false;
  } catch {
    return false;
  }
}

/**
 * Enforces the strict visual rule: falling snow is allowed ONLY on non-map chrome surfaces.
 * Never on Leaflet / seismic map areas.
 */
export function shouldRenderChristmasSnow(params: {
  active: boolean;
  surface: ChristmasVisualSurface;
}): boolean {
  if (!params.active) return false;
  return params.surface === 'header' || params.surface === 'navigation';
}

const HEADER_SNOWFLAKES: ChristmasSnowflakeSpec[] = [
  { id: 'hf-1', leftPct: 4, sizePx: 3, durationSec: 7.5, delaySec: -1.2, driftPx: 8, opacity: 0.55, mobileVisible: true },
  { id: 'hf-2', leftPct: 14, sizePx: 2, durationSec: 8.8, delaySec: -4.1, driftPx: -6, opacity: 0.42, mobileVisible: false },
  { id: 'hf-3', leftPct: 24, sizePx: 3.5, durationSec: 6.9, delaySec: -2.4, driftPx: 10, opacity: 0.5, mobileVisible: true },
  { id: 'hf-4', leftPct: 33, sizePx: 2.5, durationSec: 9.2, delaySec: -5.3, driftPx: -8, opacity: 0.4, mobileVisible: false },
  { id: 'hf-5', leftPct: 44, sizePx: 3, durationSec: 7.2, delaySec: -0.6, driftPx: 7, opacity: 0.48, mobileVisible: true },
  { id: 'hf-6', leftPct: 55, sizePx: 2, durationSec: 8.4, delaySec: -3.5, driftPx: -7, opacity: 0.38, mobileVisible: false },
  { id: 'hf-7', leftPct: 65, sizePx: 3.2, durationSec: 7.8, delaySec: -2.1, driftPx: 9, opacity: 0.5, mobileVisible: true },
  { id: 'hf-8', leftPct: 74, sizePx: 2.2, durationSec: 9.0, delaySec: -6.0, driftPx: -9, opacity: 0.38, mobileVisible: false },
  { id: 'hf-9', leftPct: 84, sizePx: 3, durationSec: 7.1, delaySec: -1.7, driftPx: 6, opacity: 0.52, mobileVisible: false },
  { id: 'hf-10', leftPct: 94, sizePx: 2.6, durationSec: 8.2, delaySec: -4.7, driftPx: -6, opacity: 0.45, mobileVisible: true },
];

const NAV_SNOWFLAKES: ChristmasSnowflakeSpec[] = [
  { id: 'nf-1', leftPct: 9, sizePx: 2.2, durationSec: 6.2, delaySec: -1.1, driftPx: 5, opacity: 0.36, mobileVisible: true },
  { id: 'nf-2', leftPct: 28, sizePx: 2.5, durationSec: 7.0, delaySec: -3.2, driftPx: -5, opacity: 0.34, mobileVisible: false },
  { id: 'nf-3', leftPct: 52, sizePx: 2.0, durationSec: 6.5, delaySec: -2.0, driftPx: 6, opacity: 0.32, mobileVisible: true },
  { id: 'nf-4', leftPct: 76, sizePx: 2.4, durationSec: 7.3, delaySec: -4.4, driftPx: -4, opacity: 0.36, mobileVisible: false },
  { id: 'nf-5', leftPct: 91, sizePx: 2.0, durationSec: 6.8, delaySec: -0.9, driftPx: 5, opacity: 0.3, mobileVisible: true },
];

export function getChristmasSnowflakes(
  surface: 'header' | 'navigation',
  viewportMode: 'desktop' | 'mobile' = 'desktop'
): ChristmasSnowflakeSpec[] {
  const source = surface === 'header' ? HEADER_SNOWFLAKES : NAV_SNOWFLAKES;
  if (viewportMode === 'mobile') {
    return source.filter((flake) => flake.mobileVisible);
  }
  return source;
}

const BULB_PALETTE: Array<{ color: string; glow: string }> = [
  { color: '#ef4444', glow: 'rgba(239, 68, 68, 0.72)' },
  { color: '#22c55e', glow: 'rgba(34, 197, 94, 0.68)' },
  { color: '#fbbf24', glow: 'rgba(251, 191, 36, 0.78)' },
  { color: '#f8fafc', glow: 'rgba(248, 250, 252, 0.72)' },
];

export function getChristmasLightBulbs(count = 20): ChristmasLightBulbSpec[] {
  const safeCount = Math.max(6, Math.min(32, Math.floor(count)));
  return Array.from({ length: safeCount }, (_, idx) => {
    const tone = BULB_PALETTE[idx % BULB_PALETTE.length];
    return {
      id: `bulb-${idx}`,
      color: tone.color,
      glow: tone.glow,
      delaySec: Number(((idx * 0.37) % 2.8).toFixed(2)),
      durationSec: Number((2.2 + (idx % 3) * 0.65).toFixed(2)),
    };
  });
}

/**
 * Checks whether the optional test query parameter `?qp_christmas_fail=1` is present
 * so the ErrorBoundary fallback can be verified end-to-end without breaking normal users.
 */
export function detectChristmasFailureSimulation(search?: string): boolean {
  try {
    const query =
      typeof search === 'string'
        ? search
        : typeof window !== 'undefined' && window.location
        ? window.location.search
        : '';
    if (!query) return false;
    const params = new URLSearchParams(query);
    return params.get('qp_christmas_fail') === '1';
  } catch {
    return false;
  }
}
