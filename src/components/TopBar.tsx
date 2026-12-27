import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  FlaskConical,
  Maximize,
  Minimize,
  Radio,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatPanamaDate, formatPanamaTime } from '../lib/timePanama';
import type { DataSourceInfo, SeismicStation } from '../types/seismic';
import {
  ChristmasEditionBadge,
  ChristmasErrorBoundary,
  ChristmasHollyAccent,
  ChristmasLightsStrip,
  ChristmasSnowLayer,
  SantaHatOverlay,
} from './ChristmasTheme';

interface TopBarProps {
  sources: DataSourceInfo[];
  lastPollUtc: string | null;
  eventCount: number;
  stations: SeismicStation[];
  isPolling: boolean;
  onRefreshNow: () => void;
  simulationActive: boolean;
  simulationStepLabel?: string;
  autoplayBlocked: boolean;
  onUnlockAudio: () => void;
  soundMuted: boolean;
  onToggleMute: () => void;
  onEasterEggTrigger?: () => void;
  christmasActive?: boolean;
  christmasSimulateError?: boolean;
}

export function TopBar({
  sources,
  lastPollUtc,
  eventCount,
  stations,
  isPolling,
  onRefreshNow,
  simulationActive,
  simulationStepLabel,
  autoplayBlocked,
  onUnlockAudio,
  soundMuted,
  onToggleMute,
  onEasterEggTrigger,
  christmasActive = false,
  christmasSimulateError = false,
}: TopBarProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [logoError, setLogoError] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const logoClicksRef = useRef<number[]>([]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // In case iframe or browser prevents Fullscreen API, gracefully ignore
    }
  };

  const automatedSources = sources.filter((s) => s.pollIntervalSec > 0);
  const connectedCount = automatedSources.filter((s) => s.status === 'conectada').length;
  const totalAuto = automatedSources.length || 1;
  const confirmedStations = stations.filter(
    (s) => s.availabilityStatus === 'transmision_confirmada'
  ).length;
  const liveOnlineStations = stations.filter((s) => {
    const sl = s.seedlink;
    if (sl?.state === 'conectada') return true;
    if (
      sl?.state === 'datos_retrasados' &&
      typeof sl.latencySec === 'number' &&
      Number.isFinite(sl.latencySec) &&
      sl.latencySec <= 5.0
    ) {
      return true;
    }
    return s.availabilityStatus === 'transmision_confirmada';
  }).length;

  const overallColor =
    connectedCount >= 3
      ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
      : connectedCount >= 1
      ? 'text-amber-300 border-amber-500/30 bg-amber-500/10'
      : 'text-rose-400 border-rose-500/30 bg-rose-500/10';

  const overallLabel =
    connectedCount >= 3
      ? 'Sistema Operativo'
      : connectedCount >= 1
      ? 'Operación Parcial'
      : 'Sin Conexión Externa';

  return (
    <header
      className={`qp-compact-header relative border-b border-[#1e324e] bg-[#07101d] ${
        christmasActive ? 'qp-christmas-header' : ''
      }`}
    >
      {christmasActive && (
        <ChristmasErrorBoundary simulateError={christmasSimulateError}>
          <ChristmasSnowLayer active={christmasActive} surface="header" />
        </ChristmasErrorBoundary>
      )}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 px-3 py-2 lg:px-4">
        {/* Brand Identity (5x click on logo reveals Isaac Vigil authorship Easter Egg) */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                const now = Date.now();
                const recent = [...logoClicksRef.current.filter((t) => now - t < 2500), now];
                logoClicksRef.current = recent;
                if (recent.length >= 5) {
                  logoClicksRef.current = [];
                  onEasterEggTrigger?.();
                }
              }}
              title="QuakePa · QuakeStudio (Isaac Vigil & Heynner Mitra)"
              aria-label="Logo QuakePa"
              className="relative z-10 block rounded-md focus:outline-none"
            >
              {!logoError ? (
                <img
                  src={
                    christmasActive
                      ? '/assets/aistudio/Picsart_26-12-22_00-40-42-860_7c315a53.png'
                      : '/assets/aistudio/Picsart_26-12-17_02-03-54-023_69846965.png'
                  }
                  alt="QuakePa"
                  onError={() => setLogoError(true)}
                  className="h-8 w-8 rounded-md border border-emerald-500/40 object-cover shadow-sm"
                />
              ) : (
                <div className="flex h-8 w-8 items-center justify-center rounded-md border border-[#243b5c] bg-[#0e1c31] text-sky-400">
                  <Activity className="h-4 w-4" />
                </div>
              )}
            </button>
            {christmasActive && (
              <ChristmasErrorBoundary simulateError={christmasSimulateError}>
                <SantaHatOverlay active={christmasActive} />
              </ChristmasErrorBoundary>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-bold tracking-tight text-white sm:text-base">QuakePa</span>
              {christmasActive && (
                <ChristmasErrorBoundary simulateError={christmasSimulateError}>
                  <ChristmasEditionBadge active={christmasActive} />
                  <ChristmasHollyAccent active={christmasActive} className="hidden h-3.5 w-6 sm:inline-block" />
                </ChristmasErrorBoundary>
              )}
              <span className="hidden text-xs text-slate-400 md:inline">
                Sistema de Monitoreo Sísmico de Panamá
              </span>
            </div>
            <p className="qp-hide-short-landscape truncate text-[11px] text-slate-400">
              Plataforma independiente de consulta y análisis · Sin afiliación oficial IGC-UP / SINAPROC
            </p>
          </div>
        </div>

        {/* Telemetry Strip */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs sm:gap-2">
          {/* Connection & Overall Status */}
          <div
            className={`flex items-center gap-1.5 rounded-md border px-2 py-1 ${overallColor}`}
            title="Estado real de conexión con fuentes externas en tiempo real (latido 1s)"
          >
            <Radio className="h-3.5 w-3.5 shrink-0 animate-pulse" />
            <div className="leading-tight">
              <div className="text-[11px] font-semibold whitespace-nowrap">{overallLabel}</div>
              <div className="qp-hide-short-landscape text-[10px] opacity-85 whitespace-nowrap">
                Fuentes: {connectedCount}/{totalAuto} · 1s
              </div>
            </div>
          </div>

          {/* Panama National Time Clock (No UTC) */}
          <div className="flex items-center gap-2 rounded-md border border-[#1e324e] bg-[#0c1728] px-2 py-1">
            <div>
              <div className="font-mono text-xs font-semibold text-slate-100 tabular-nums">
                {formatPanamaTime(nowMs)}
              </div>
              <div className="qp-hide-short-landscape font-mono text-[10px] text-sky-300 tabular-nums">
                {formatPanamaDate(nowMs)} · Hora Nacional
              </div>
            </div>
          </div>

          {/* Counts & Last Update */}
          <div className="hidden items-center gap-3 rounded-md border border-[#1e324e] bg-[#0c1728] px-2.5 py-1 xl:flex">
            <div>
              <div className="font-mono text-xs font-semibold text-white tabular-nums">
                {eventCount}
              </div>
              <div className="text-[10px] text-slate-400">Eventos</div>
            </div>
            <div className="h-6 w-px bg-[#1e324e]" />
            <div title={`${stations.length} registradas · ${liveOnlineStations} transmitiendo en vivo (≤5 s) · ${confirmedStations} confirmadas ≤1 s`}>
              <div className="font-mono text-xs font-semibold text-white tabular-nums">
                {stations.length} <span className="text-emerald-400">({liveOnlineStations})</span>
              </div>
              <div className="text-[10px] text-slate-400">Est. (en vivo)</div>
            </div>
            <div className="h-6 w-px bg-[#1e324e]" />
            <div>
              <div className="font-mono text-xs text-slate-200 tabular-nums">
                {lastPollUtc ? formatPanamaTime(lastPollUtc) : '—'}
              </div>
              <div className="text-[10px] text-slate-400">Últ. act.</div>
            </div>
          </div>

          {/* Simulation Banner */}
          {simulationActive && (
            <div className="flex items-center gap-1.5 rounded-md border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 text-amber-300">
              <FlaskConical className="h-3.5 w-3.5 shrink-0" />
              <span className="font-semibold whitespace-nowrap">
                SIMULACIÓN ACTIVA{simulationStepLabel ? `: ${simulationStepLabel}` : ''}
              </span>
            </div>
          )}

          {/* Autoplay Blocked Banner / Audio Unlock */}
          {autoplayBlocked && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="flex items-center gap-1.5 rounded-md border border-amber-400/50 bg-amber-500/20 px-2.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/30 whitespace-nowrap"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>Habilitar Audio</span>
            </button>
          )}

          {/* Quick Audio Mute Toggle */}
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={soundMuted ? 'Activar audio' : 'Silenciar audio'}
            title={soundMuted ? 'Audio silenciado — clic para activar' : 'Silenciar alarmas y voz'}
            className={`rounded-md border p-2 transition-colors ${
              soundMuted
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                : 'border-[#1e324e] bg-[#0c1728] text-slate-300 hover:border-sky-500/40 hover:text-white'
            }`}
          >
            {soundMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>

          {/* Fullscreen Toggle */}
          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}
            title={isFullscreen ? 'Salir de pantalla completa (Esc)' : 'Ver en pantalla completa (sin marcos)'}
            className="rounded-md border border-[#1e324e] bg-[#0c1728] p-2 text-slate-300 hover:border-sky-500/40 hover:text-white transition-colors"
          >
            {isFullscreen ? <Minimize className="h-4 w-4 text-sky-400" /> : <Maximize className="h-4 w-4" />}
          </button>

          {/* Refresh Data */}
          <button
            type="button"
            onClick={onRefreshNow}
            disabled={isPolling}
            aria-label="Actualizar datos sísmicos"
            className="flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50 whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isPolling ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Actualizar</span>
          </button>
        </div>
      </div>
      {christmasActive && (
        <ChristmasErrorBoundary simulateError={christmasSimulateError}>
          <ChristmasLightsStrip active={christmasActive} />
        </ChristmasErrorBoundary>
      )}
    </header>
  );
}
