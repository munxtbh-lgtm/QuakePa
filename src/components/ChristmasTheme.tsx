import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';
import {
  CHRISTMAS_EDITION_LABEL,
  detectChristmasFailureSimulation,
  getChristmasLightBulbs,
  getChristmasSnowflakes,
  shouldRenderChristmasSnow,
} from '../lib/christmasTheme';

interface ChristmasErrorBoundaryProps {
  children: ReactNode;
  simulateError?: boolean;
  onFallback?: (error: Error) => void;
}

interface ChristmasErrorBoundaryState {
  hasError: boolean;
}

/**
 * Isolated safety boundary for all QuakePa Christmas Edition visuals.
 * If any decorative element throws, QuakePa continues operating normally without decoration,
 * never interrupting seismic monitoring, audio alerts, or persisted data.
 */
export class ChristmasErrorBoundary extends Component<
  ChristmasErrorBoundaryProps,
  ChristmasErrorBoundaryState
> {
  state: ChristmasErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ChristmasErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    console.warn('[QuakePa Christmas Edition] Capa decorativa desactivada por respaldo:', error.message);
    this.props.onFallback?.(error);
  }

  render() {
    if (this.state.hasError) {
      return null;
    }
    return (
      <>
        {this.props.simulateError ? <ChristmasFailureProbe /> : null}
        {this.props.children}
      </>
    );
  }
}

function ChristmasFailureProbe(): ReactNode {
  throw new Error('Fallo simulado de capa navideña para prueba de respaldo');
}

export function isChristmasFailureSimulated(): boolean {
  return detectChristmasFailureSimulation();
}

interface ChristmasSnowLayerProps {
  active: boolean;
  surface: 'header' | 'navigation';
}

/**
 * Subtle CSS-composited falling snow confined exclusively to non-map header/nav chrome.
 * Always pointer-events: none, aria-hidden, lightweight on mobile, respects reduced motion.
 */
export function ChristmasSnowLayer({ active, surface }: ChristmasSnowLayerProps) {
  if (!shouldRenderChristmasSnow({ active, surface })) {
    return null;
  }
  const flakes = getChristmasSnowflakes(surface, 'desktop');

  return (
    <div
      data-testid={`christmas-snow-${surface}`}
      data-christmas-layer="snow"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
    >
      {flakes.map((flake) => {
        const style: CSSProperties & { '--qp-snow-drift': string } = {
          left: `${flake.leftPct}%`,
          width: `${flake.sizePx}px`,
          height: `${flake.sizePx}px`,
          opacity: flake.opacity,
          animationDuration: `${flake.durationSec}s`,
          animationDelay: `${flake.delaySec}s`,
          '--qp-snow-drift': `${flake.driftPx}px`,
        };
        return (
          <span
            key={flake.id}
            style={style}
            className={`qp-christmas-snowflake ${flake.mobileVisible ? '' : 'hidden sm:block'}`}
          />
        );
      })}
    </div>
  );
}

interface ChristmasLightsStripProps {
  active: boolean;
}

/**
 * Delicate string of warm, emerald, crimson, and snow-white lights draped along the header edge.
 */
export function ChristmasLightsStrip({ active }: ChristmasLightsStripProps) {
  if (!active) return null;
  const bulbs = getChristmasLightBulbs(22);

  return (
    <div
      data-testid="christmas-lights-strip"
      data-christmas-layer="lights"
      aria-hidden="true"
      className="qp-christmas-lights pointer-events-none relative z-10 flex h-2.5 w-full items-start justify-around overflow-hidden px-1"
    >
      <div className="pointer-events-none absolute inset-x-0 top-[2px] h-px bg-[#2b4d3e]/75" />
      {bulbs.map((bulb, idx) => {
        const style: CSSProperties & { '--qp-bulb-glow': string } = {
          backgroundColor: bulb.color,
          animationDelay: `${bulb.delaySec}s`,
          animationDuration: `${bulb.durationSec}s`,
          '--qp-bulb-glow': bulb.glow,
        };
        return (
          <span
            key={bulb.id}
            className={`relative flex flex-col items-center ${idx % 2 === 1 ? 'hidden sm:flex' : 'flex'}`}
          >
            <span className="h-[3px] w-[3px] rounded-t-[1px] bg-[#1e3d32]" />
            <span className="qp-christmas-bulb" style={style} />
          </span>
        );
      })}
    </div>
  );
}

interface SantaHatOverlayProps {
  active: boolean;
}

/**
 * Small crisp inline SVG Santa hat perched lightly over the QuakePa logo corner.
 * Strictly pointer-events: none so the 5x click Easter egg and accessibility stay intact.
 */
export function SantaHatOverlay({ active }: SantaHatOverlayProps) {
  if (!active) return null;

  return (
    <svg
      data-testid="christmas-santa-hat"
      data-christmas-layer="hat"
      aria-hidden="true"
      viewBox="0 0 36 26"
      className="pointer-events-none absolute -top-2.5 -right-2 z-20 h-5 w-6 rotate-[18deg] drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)]"
      fill="none"
    >
      <path
        d="M5 18C6.5 8.5 14 2.5 23.5 5.2C27.2 6.2 30.2 9.4 31.8 14.5C28.8 13.8 26.8 11.4 25.4 9.5C21.8 10.8 19.6 14 19 18H5Z"
        fill="#dc2626"
      />
      <path
        d="M7 16.5C8.6 9.5 14.5 5.2 21.8 6.4"
        stroke="#fca5a5"
        strokeOpacity="0.45"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <rect x="3" y="16.5" width="18.5" height="5" rx="2.5" fill="#f8fafc" />
      <circle cx="31.5" cy="15.5" r="3.2" fill="#f8fafc" />
    </svg>
  );
}

interface ChristmasEditionBadgeProps {
  active: boolean;
}

/**
 * Clean identifying badge for QuakePa 1.0.5 Christmas Edition.
 */
export function ChristmasEditionBadge({ active }: ChristmasEditionBadgeProps) {
  if (!active) return null;

  return (
    <span
      data-testid="christmas-edition-badge"
      data-christmas-layer="badge"
      className="inline-flex shrink-0 items-center gap-1 rounded border border-emerald-500/45 bg-[#0f2920]/90 px-1.5 py-0.5 text-[10px] font-semibold tracking-tight text-amber-200 whitespace-nowrap"
    >
      <svg aria-hidden="true" viewBox="0 0 16 16" className="h-2.5 w-2.5 shrink-0" fill="none">
        <path
          d="M8 1.5L9.4 5.4L13.5 5.6L10.3 8.1L11.4 12L8 9.8L4.6 12L5.7 8.1L2.5 5.6L6.6 5.4L8 1.5Z"
          fill="#fbbf24"
        />
      </svg>
      <span>{CHRISTMAS_EDITION_LABEL}</span>
    </span>
  );
}

interface ChristmasHollyAccentProps {
  active: boolean;
  className?: string;
}

/**
 * Discrete holly & berries SVG ornament for subtle seasonal craft in chrome bars.
 */
export function ChristmasHollyAccent({ active, className = '' }: ChristmasHollyAccentProps) {
  if (!active) return null;

  return (
    <svg
      data-christmas-layer="ornament"
      aria-hidden="true"
      viewBox="0 0 28 16"
      className={`pointer-events-none shrink-0 ${className}`}
      fill="none"
    >
      <path
        d="M13 8C10 3.5 5 2 1.5 5C3.5 7 3.8 9.5 2 12C6 12.5 10 11 13 8Z"
        fill="#15803d"
        stroke="#22c55e"
        strokeOpacity="0.45"
        strokeWidth="0.7"
      />
      <path
        d="M15 8C18 3.5 23 2 26.5 5C24.5 7 24.2 9.5 26 12C22 12.5 18 11 15 8Z"
        fill="#166534"
        stroke="#22c55e"
        strokeOpacity="0.45"
        strokeWidth="0.7"
      />
      <circle cx="14" cy="7.5" r="2.1" fill="#ef4444" />
      <circle cx="12.2" cy="9.5" r="1.7" fill="#dc2626" />
      <circle cx="15.8" cy="9.5" r="1.7" fill="#b91c1c" />
      <circle cx="13.4" cy="6.8" r="0.6" fill="#fecaca" />
    </svg>
  );
}
