import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Filter,
  FlaskConical,
  Maximize2,
  Pause,
  Play,
  PlusCircle,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import { formatCoordLat, formatCoordLon } from '../lib/geoPanama';
import { computePanamaShakeMap } from '../lib/shakeMapMmi';
import { formatPanamaDateTime, formatPanamaTime, formatRelativeSpanish } from '../lib/timePanama';
import { computeEventWaveLifecycle, computeStationArrivalTimes } from '../lib/wavePropagation';
import type {
  ActivityLogEntry,
  AppNotification,
  AppSettings,
  DataSourceInfo,
  DetectionResult,
  SeismicEvent,
  SeismicStation,
  VoiceAnnouncementItem,
} from '../types/seismic';
import { PanamaMap } from './PanamaMap';
import { ShakingExpectedAlert } from './ShakingExpectedAlert';

interface OperationsCenterProps {
  events: SeismicEvent[];
  stations: SeismicStation[];
  sources: DataSourceInfo[];
  selectedEvent: SeismicEvent | null;
  selectedStation: SeismicStation | null;
  onSelectEvent: (ev: SeismicEvent) => void;
  onSelectStation: (sta: SeismicStation | null) => void;
  settings: AppSettings;
  onUpdateSettings: (partial: Partial<AppSettings>) => void;
  onToggleLayer: (layer: keyof AppSettings['mapLayers']) => void;
  waveControls: {
    playing: boolean;
    elapsedSec: number;
    pRadiusKm: number;
    sRadiusKm: number;
    pFrontActive: boolean;
    sFrontActive: boolean;
    onPlayPause: () => void;
    onReset: () => void;
    onSpeedChange: (mult: number) => void;
  };
  onApplyStationCorrection: (
    eventId: string,
    patch: {
      sourceStationOrAgency: string;
      newMagnitude?: number | null;
      newDepthKm?: number | null;
      notes?: string;
    }
  ) => void;
  onVerifyFdsnForEvent: (ev: SeismicEvent) => Promise<string>;
  shakingAlertEvent: SeismicEvent | null;
  onTriggerShakingAlert: (ev: SeismicEvent) => void;
  onDismissShakingAlert: () => void;
  activityLogs: ActivityLogEntry[];
  notifications: AppNotification[];
  detections: DetectionResult[];
  voiceState: {
    queue: VoiceAnnouncementItem[];
    speaking: VoiceAnnouncementItem | null;
    autoplayBlocked: boolean;
  };
  onCancelVoiceQueue: () => void;
  simulationActive: boolean;
  simulationStepLabel?: string;
  onOpenSection: (section: 'catalog' | 'stations' | 'history' | 'notifications' | 'test_mode') => void;
}

export function OperationsCenter({
  events,
  stations,
  sources,
  selectedEvent,
  selectedStation,
  onSelectEvent,
  onSelectStation,
  settings,
  onUpdateSettings,
  onToggleLayer,
  waveControls,
  onApplyStationCorrection,
  onVerifyFdsnForEvent,
  shakingAlertEvent,
  onTriggerShakingAlert,
  onDismissShakingAlert,
  activityLogs,
  notifications,
  detections,
  voiceState,
  onCancelVoiceQueue,
  simulationActive,
  simulationStepLabel,
  onOpenSection,
}: OperationsCenterProps) {
  const [timeWindowHours, setTimeWindowHours] = useState<number>(0);
  const [minMag, setMinMag] = useState<number>(0);
  const [provinceFilter, setProvinceFilter] = useState<string>('Todas');
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [bottomCollapsed, setBottomCollapsed] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight < 620 : false
  );
  const [detailTab, setDetailTab] = useState<'resumen' | 'correcciones' | 'mmi'>('resumen');
  const [fullSheetOpen, setFullSheetOpen] = useState(false);

  // Station correction form state
  const [corrFormOpen, setCorrFormOpen] = useState(false);
  const [corrStation, setCorrStation] = useState('CU.BCIP');
  const [corrMag, setCorrMag] = useState('');
  const [corrDepth, setCorrDepth] = useState('');
  const [corrNote, setCorrNote] = useState('');
  const [fdsnChecking, setFdsnChecking] = useState(false);
  const [fdsnMsg, setFdsnMsg] = useState<string | null>(null);

  const provinces = useMemo(() => {
    const set = new Set(events.map((e) => e.province).filter(Boolean));
    return ['Todas', ...Array.from(set).sort()];
  }, [events]);

  const filteredEvents = useMemo(() => {
    const nowMs = Date.now();
    return events.filter((ev) => {
      if (minMag > 0 && (ev.magnitude === null || ev.magnitude < minMag)) return false;
      if (provinceFilter !== 'Todas' && ev.province !== provinceFilter) return false;
      if (timeWindowHours > 0) {
        const diffH = (nowMs - new Date(ev.originTimeUtc).getTime()) / 3_600_000;
        if (diffH > timeWindowHours) return false;
      }
      return true;
    });
  }, [events, minMag, provinceFilter, timeWindowHours]);

  const activeStationsPool = useMemo(() => {
    const confirmed = stations.filter((s) => s.availabilityStatus === 'transmision_confirmada');
    return confirmed.length > 0 ? confirmed : stations;
  }, [stations]);

  const stationEtas = useMemo(() => {
    if (!selectedEvent) return [];
    return computeStationArrivalTimes(
      selectedEvent.latitude,
      selectedEvent.longitude,
      selectedEvent.depthKm ?? 10,
      activeStationsPool,
      settings.vpKmS,
      settings.vsKmS,
      waveControls.elapsedSec
    ).slice(0, 5);
  }, [selectedEvent, activeStationsPool, settings.vpKmS, settings.vsKmS, waveControls.elapsedSec]);

  const waveLifecycle = useMemo(() => {
    if (!selectedEvent) return null;
    return computeEventWaveLifecycle({
      epicenterLat: selectedEvent.latitude,
      epicenterLon: selectedEvent.longitude,
      depthKm: selectedEvent.depthKm ?? 10,
      stations,
      vpKmS: settings.vpKmS,
      vsKmS: settings.vsKmS,
      magnitude: selectedEvent.magnitude,
      elapsedSec: waveControls.elapsedSec,
    });
  }, [selectedEvent, stations, settings.vpKmS, settings.vsKmS, waveControls.elapsedSec]);

  const activeMmiZones = useMemo(() => {
    if (!selectedEvent || selectedEvent.magnitude === null) return [];
    return selectedEvent.mmiMap && selectedEvent.mmiMap.length > 0
      ? selectedEvent.mmiMap
      : computePanamaShakeMap(selectedEvent);
  }, [selectedEvent]);

  const openCorrectionForm = () => {
    if (!selectedEvent) return;
    setCorrMag(selectedEvent.magnitude !== null ? selectedEvent.magnitude.toFixed(1) : '4.0');
    setCorrDepth(selectedEvent.depthKm !== null ? selectedEvent.depthKm.toFixed(1) : '12.0');
    setCorrNote('');
    setCorrFormOpen((v) => !v);
  };

  const handleSubmitCorrection = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedEvent) return;
    const parsedMag = corrMag !== '' ? Number(corrMag) : selectedEvent.magnitude;
    const parsedDepth = corrDepth !== '' ? Number(corrDepth) : selectedEvent.depthKm;
    onApplyStationCorrection(selectedEvent.internalId, {
      sourceStationOrAgency: `${corrStation} (revisión de estación)`,
      newMagnitude: Number.isFinite(parsedMag) ? parsedMag : selectedEvent.magnitude,
      newDepthKm: Number.isFinite(parsedDepth) ? parsedDepth : selectedEvent.depthKm,
      notes: corrNote.trim() || 'Parámetros revisados tras lectura de estación',
    });
    setCorrFormOpen(false);
  };

  const handleRunFdsnVerify = async () => {
    if (!selectedEvent) return;
    setFdsnChecking(true);
    setFdsnMsg(null);
    try {
      const msg = await onVerifyFdsnForEvent(selectedEvent);
      setFdsnMsg(msg);
    } finally {
      setFdsnChecking(false);
    }
  };

  return (
    <div className="flex flex-1 flex-col gap-1.5 p-1.5 md:min-h-0 md:overflow-hidden lg:gap-2 lg:p-2">
      {/* Main 2-region operational workspace: fits cleanly inside laptop (720px) and landscape mobile (390px) viewports */}
      <div className="grid grid-cols-1 gap-2 md:min-h-0 md:flex-1 md:grid-cols-12 md:grid-rows-[minmax(0,1fr)] md:overflow-hidden lg:gap-2.5">
        {/* LEFT / CENTER AREA: Exclusive Panama Map + Real-Time Wave Controls */}
        <section
          aria-label="Mapa sísmico de Panamá y propagación de ondas"
          className={`flex min-h-0 flex-col gap-1.5 ${
            rightCollapsed ? 'md:col-span-11' : 'md:col-span-7 lg:col-span-8'
          }`}
        >
          <div className="relative flex min-h-0 flex-1 flex-col">
            <PanamaMap
              events={filteredEvents}
              stations={stations}
              selectedEvent={selectedEvent}
              selectedStation={selectedStation}
              onSelectEvent={(ev) => {
                onSelectStation(null);
                onSelectEvent(ev);
              }}
              onSelectStation={(sta) => onSelectStation(sta)}
              layers={settings.mapLayers}
              onToggleLayer={onToggleLayer}
              mapStyle={settings.mapStyle}
              borderTheme={settings.borderTheme}
              onChangeMapStyle={(mapStyle) => onUpdateSettings({ mapStyle })}
              onChangeBorderTheme={(borderTheme) => onUpdateSettings({ borderTheme })}
              waveState={{
                pRadiusKm: waveControls.pRadiusKm,
                sRadiusKm: waveControls.sRadiusKm,
                pFrontActive: waveControls.pFrontActive,
                sFrontActive: waveControls.sFrontActive,
                elapsedSec: waveControls.elapsedSec,
              }}
              wavePlaying={waveControls.playing}
              vpKmS={settings.vpKmS}
              vsKmS={settings.vsKmS}
              detections={detections}
              colors={settings.colors}
              heightClass="min-h-[180px] flex-1"
            />
            {shakingAlertEvent && (shakingAlertEvent.magnitude ?? 0) >= 5.5 && (() => {
              const alertZones =
                shakingAlertEvent.mmiMap && shakingAlertEvent.mmiMap.length > 0
                  ? shakingAlertEvent.mmiMap
                  : computePanamaShakeMap(shakingAlertEvent);
              const top = alertZones[0];
              const nearestEta = stationEtas[0];
              const sRemaining =
                nearestEta && waveControls.playing
                  ? Math.max(0, nearestEta.sArrivalSec - waveControls.elapsedSec)
                  : null;
              return (
                <ShakingExpectedAlert
                  province={top?.province || shakingAlertEvent.province}
                  magnitude={shakingAlertEvent.magnitude}
                  mmiRoman={top?.roman || 'V'}
                  mmiColor={top?.color || '#facc15'}
                  mmiLevel={top?.perceivedLevel || 'Moderado'}
                  sEtaSec={sRemaining}
                  isSimulated={shakingAlertEvent.isSimulated}
                  onDismiss={onDismissShakingAlert}
                />
              );
            })()}
          </div>

          {/* P & S Wave Propagation Control Strip */}
          <div className="flex flex-col gap-1.5 rounded-lg border border-[#1e324e] bg-[#0c1728] px-2.5 py-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-100">Ondas P y S</span>
                <button
                  type="button"
                  onClick={waveControls.onPlayPause}
                  disabled={!selectedEvent}
                  className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-600/20 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-600/35 disabled:opacity-40"
                >
                  {waveControls.playing ? (
                    <>
                      <Pause className="h-3 w-3" />
                      <span>Pausar</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" />
                      <span>{waveControls.elapsedSec > 0 ? 'Reanudar' : 'Iniciar'}</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={waveControls.onReset}
                  disabled={!selectedEvent}
                  className="flex items-center gap-1 rounded border border-[#243b5c] bg-[#101e33] px-2 py-0.5 text-[11px] text-slate-300 hover:text-white disabled:opacity-40"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reiniciar</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums">
                <span className="text-slate-300">
                  t = <strong className="text-white">{waveControls.elapsedSec.toFixed(1)} s</strong>
                </span>
                <label className="flex items-center gap-1 text-blue-400">
                  <input
                    type="checkbox"
                    checked={settings.mapLayers.pWave}
                    onChange={() => onToggleLayer('pWave')}
                    className="accent-blue-500"
                  />
                  <span>P ({settings.vpKmS.toFixed(1)}): {waveControls.pRadiusKm.toFixed(1)} km</span>
                </label>
                <label className="flex items-center gap-1 text-rose-400">
                  <input
                    type="checkbox"
                    checked={settings.mapLayers.sWave}
                    onChange={() => onToggleLayer('sWave')}
                    className="accent-rose-500"
                  />
                  <span>S ({settings.vsKmS.toFixed(2)}): {waveControls.sRadiusKm.toFixed(1)} km</span>
                </label>
                {waveLifecycle && (
                  <>
                    <span className="hidden text-slate-300 xl:inline" title="Arribo estimado de ondas sísmicas a Ciudad de Panamá">
                      Panamá: P {waveLifecycle.panamaCityPArrivalSec.toFixed(0)}s · S {waveLifecycle.panamaCitySArrivalSec.toFixed(0)}s
                    </span>
                    <span
                      className="hidden rounded border border-[#1e324e] bg-[#081220] px-1.5 py-0.5 text-[10px] text-slate-300 2xl:inline"
                      title="Estaciones activas cuyo umbral físico SNR supera el ruido para la magnitud y distancia de este sismo"
                    >
                      SNR: {waveLifecycle.detectableActiveCount}/{activeStationsPool.length}
                    </span>
                  </>
                )}
                <div className="flex items-center gap-1">
                  <SlidersHorizontal className="h-3 w-3 text-slate-400" />
                  <select
                    aria-label="Velocidad de reproducción de ondas"
                    value={settings.waveSpeedMultiplier}
                    onChange={(e) => waveControls.onSpeedChange(Number(e.target.value))}
                    className="rounded border border-[#243b5c] bg-[#0d1a2d] px-1.5 py-0.5 text-[10.5px] text-slate-200"
                  >
                    <option value={0.25}>0.25x (Lento)</option>
                    <option value={0.5}>0.5x (Lento)</option>
                    <option value={1}>1x (Tiempo real)</option>
                    <option value={2}>2x</option>
                    <option value={5}>5x</option>
                    <option value={10}>10x</option>
                  </select>
                </div>
              </div>
            </div>

            {waveLifecycle && waveControls.elapsedSec > 0 && (
              <div className="flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#081220]">
                  <div
                    className={`h-full transition-all duration-150 ${
                      waveLifecycle.isFinished
                        ? 'bg-emerald-500'
                        : waveLifecycle.isFading
                        ? 'bg-amber-400'
                        : 'bg-gradient-to-r from-sky-500 to-rose-500'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          2,
                          Math.round((waveControls.elapsedSec / Math.max(1, waveLifecycle.eventEndSec)) * 100)
                        )
                      )}%`,
                    }}
                  />
                </div>
                <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                  {waveLifecycle.isFinished
                    ? 'Evento revisado · tránsito completo'
                    : waveLifecycle.isFading
                    ? 'Atenuando ondas...'
                    : `Fin tránsito ≈ ${waveLifecycle.eventEndSec.toFixed(0)} s`}
                </span>
              </div>
            )}
          </div>
        </section>

        {/* RIGHT COLUMN: TOP = Sismo Actual (o Estación) + ShakeMap MMI + Correcciones | BOTTOM = Lista de Sismos */}
        <aside
          aria-label="Sismo actual y lista de sismos"
          className={`flex min-h-0 flex-col gap-2 overflow-hidden ${
            rightCollapsed ? 'md:col-span-1' : 'md:col-span-5 lg:col-span-4'
          }`}
        >
          {/* TOP RIGHT CARD: Sismo Actual / Estación Seleccionada */}
          <section className="flex max-h-[56%] min-h-0 flex-col overflow-hidden rounded-lg border border-[#1e324e] bg-[#0c1728]">
            <div className="flex shrink-0 items-center justify-between border-b border-[#1e324e] px-3 py-1.5">
              {!rightCollapsed && (
                <div className="flex items-center gap-2">
                  <Activity className="h-3.5 w-3.5 text-rose-400" />
                  <h2 className="text-xs font-semibold text-slate-100">
                    {selectedStation ? 'Estación Seleccionada' : 'Sismo Actual / En Monitoreo'}
                  </h2>
                </div>
              )}
              <button
                type="button"
                onClick={() => setRightCollapsed((v) => !v)}
                aria-label={rightCollapsed ? 'Expandir panel derecho' : 'Contraer panel derecho'}
                className="rounded p-1 text-slate-400 hover:bg-[#13233b] hover:text-white"
              >
                {rightCollapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
              </button>
            </div>

            {!rightCollapsed && (
              <div className="min-h-0 flex-1 overflow-y-auto p-2.5 text-xs">
                {selectedStation ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-sm font-bold text-white">
                        {selectedStation.network}.{selectedStation.code}
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectStation(null)}
                        className="text-[11px] text-sky-400 hover:underline"
                      >
                        Volver al sismo actual
                      </button>
                    </div>
                    <p className="text-slate-300">{selectedStation.name}</p>
                    <dl className="grid grid-cols-2 gap-y-1 text-[11px]">
                      <dt className="text-slate-400">Institución:</dt>
                      <dd className="text-right text-slate-100">{selectedStation.institution}</dd>
                      <dt className="text-slate-400">Provincia:</dt>
                      <dd className="text-right text-slate-100">{selectedStation.province}</dd>
                      <dt className="text-slate-400">Coordenadas:</dt>
                      <dd className="text-right font-mono text-slate-100">
                        {selectedStation.latitude.toFixed(4)}, {selectedStation.longitude.toFixed(4)}
                      </dd>
                      <dt className="text-slate-400">Elevación:</dt>
                      <dd className="text-right font-mono text-slate-100">
                        {selectedStation.elevationM !== null ? `${selectedStation.elevationM} m` : 'Desconocida'}
                      </dd>
                      <dt className="text-slate-400">Canales:</dt>
                      <dd className="text-right font-mono text-sky-300">
                        {selectedStation.channels.join(', ') || 'Desconocidos'}
                      </dd>
                      <dt className="text-slate-400">Sensor:</dt>
                      <dd className="text-right text-slate-200">
                        {selectedStation.sensorType || 'Desconocido'}
                      </dd>
                      <dt className="text-slate-400">Fuente:</dt>
                      <dd className="text-right text-slate-200">{selectedStation.infoSource}</dd>
                    </dl>
                    <div className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px] text-slate-300">
                      {selectedStation.statusReason}
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenSection('stations')}
                      className="w-full rounded border border-sky-500/40 bg-sky-500/10 py-1.5 text-center text-xs font-medium text-sky-300 hover:bg-sky-500/20"
                    >
                      Abrir inventario completo de estaciones
                    </button>
                  </div>
                ) : selectedEvent ? (
                  <div className="space-y-2.5">
                    {/* Clear Event Header */}
                    <div
                      className={`rounded-lg border p-2.5 ${
                        selectedEvent.isSimulated
                          ? 'border-amber-500/45 bg-amber-950/35'
                          : 'border-rose-500/35 bg-gradient-to-br from-rose-950/40 to-[#0a1526]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">
                            {selectedEvent.province}
                          </div>
                          <div className="text-[11px] text-slate-300 truncate">
                            {selectedEvent.region}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          {!selectedEvent.isSimulated &&
                            !selectedEvent.isHistorical &&
                            Date.now() - new Date(selectedEvent.originTimeUtc).getTime() <= 900_000 && (
                              <span className="flex items-center gap-1 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[9px] font-extrabold text-emerald-300">
                                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                                EN VIVO
                              </span>
                            )}
                          <span className="rounded bg-[#081220]/80 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-200">
                            {selectedEvent.isSimulated
                              ? 'SIMULADO'
                              : selectedEvent.isHistorical
                              ? 'HISTÓRICO'
                              : formatRelativeSpanish(selectedEvent.originTimeUtc)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setFullSheetOpen(true)}
                            title="Ampliar ficha completa del sismo sin salir del mapa"
                            className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 hover:bg-sky-500/30"
                          >
                            <Maximize2 className="h-2.5 w-2.5" />
                            <span>Ampliar</span>
                          </button>
                        </div>
                      </div>

                      {/* 4 Scannable KPI Tiles */}
                      <div className="mt-2 grid grid-cols-4 gap-1.5 text-center">
                        <div className="rounded border border-[#243b5c] bg-[#081220]/85 px-1.5 py-1">
                          <div className="text-[9px] uppercase text-slate-400">Mag.</div>
                          <div className="font-mono text-sm font-extrabold text-white tabular-nums">
                            {selectedEvent.magnitude !== null ? selectedEvent.magnitude.toFixed(1) : '—'}
                          </div>
                        </div>
                        <div className="rounded border border-[#243b5c] bg-[#081220]/85 px-1.5 py-1">
                          <div className="text-[9px] uppercase text-slate-400">Prof.</div>
                          <div className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                            {selectedEvent.depthKm !== null ? `${selectedEvent.depthKm.toFixed(0)} km` : '—'}
                          </div>
                        </div>
                        <div className="rounded border border-[#243b5c] bg-[#081220]/85 px-1.5 py-1">
                          <div className="text-[9px] uppercase text-slate-400">MMI Máx</div>
                          <div className="mt-0.5 flex items-center justify-center">
                            {activeMmiZones[0] ? (
                              <span
                                className="rounded px-1.5 py-0.5 font-mono text-[10px] font-extrabold"
                                style={{
                                  backgroundColor: activeMmiZones[0].color,
                                  color: activeMmiZones[0].mmi >= 6.5 ? '#ffffff' : '#0f172a',
                                }}
                              >
                                {activeMmiZones[0].roman}
                              </span>
                            ) : (
                              <span className="font-mono text-xs text-slate-400">—</span>
                            )}
                          </div>
                        </div>
                        <div className="rounded border border-[#243b5c] bg-[#081220]/85 px-1.5 py-1">
                          <div className="text-[9px] uppercase text-slate-400">Correc.</div>
                          <div className="font-mono text-sm font-bold text-amber-300 tabular-nums">
                            {selectedEvent.corrections?.length
                              ? `N°${selectedEvent.corrections.length}`
                              : '0'}
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Inline Tabs inside Sismo Actual (Zero section-switching needed!) */}
                    <div className="grid grid-cols-3 gap-1 rounded-md border border-[#1e324e] bg-[#081220] p-1 text-[11px]">
                      {(
                        [
                          ['resumen', 'Resumen'],
                          ['correcciones', `Correcciones (${selectedEvent.corrections?.length ?? 0})`],
                          ['mmi', 'MMI y Ondas'],
                        ] as const
                      ).map(([tabKey, tabLabel]) => (
                        <button
                          key={tabKey}
                          type="button"
                          onClick={() => setDetailTab(tabKey)}
                          className={`rounded py-1 font-semibold transition-colors ${
                            detailTab === tabKey
                              ? 'bg-sky-600 text-white'
                              : 'text-slate-400 hover:bg-[#101e33] hover:text-slate-200'
                          }`}
                        >
                          {tabLabel}
                        </button>
                      ))}
                    </div>

                    {/* TAB 1: RESUMEN */}
                    {detailTab === 'resumen' && (
                      <div className="space-y-2">
                        <dl className="grid grid-cols-2 gap-y-1 rounded-md border border-[#1a2c47] bg-[#081220]/70 p-2 text-[11px]">
                          <dt className="text-slate-400">Hora Nacional Panamá:</dt>
                          <dd className="text-right font-mono font-semibold text-slate-100 tabular-nums">
                            {formatPanamaDateTime(selectedEvent.originTimeUtc)}
                          </dd>
                          <dt className="text-slate-400">Epicentro:</dt>
                          <dd className="text-right font-mono text-slate-100 tabular-nums">
                            {formatCoordLat(selectedEvent.latitude)} · {formatCoordLon(selectedEvent.longitude)}
                          </dd>
                          <dt className="text-slate-400">Fuente / ID:</dt>
                          <dd className="text-right font-medium text-slate-100">
                            {selectedEvent.source} ({selectedEvent.externalId})
                          </dd>
                          <dt className="text-slate-400">Estado:</dt>
                          <dd className="text-right text-emerald-400">{selectedEvent.status}</dd>
                          <dt className="text-slate-400">Observaciones:</dt>
                          <dd className="text-right font-mono text-slate-100 tabular-nums">
                            {selectedEvent.observationCount ?? 'No reportado'}
                          </dd>
                        </dl>

                        {selectedEvent.corrections && selectedEvent.corrections.length > 0 && (
                          <div className="rounded border border-amber-500/35 bg-amber-950/20 p-2 text-[10px]">
                            <div className="flex items-center justify-between font-semibold text-amber-300">
                              <span>
                                Última: {selectedEvent.corrections[selectedEvent.corrections.length - 1].label}
                              </span>
                              <span className="font-mono text-slate-400">
                                {formatPanamaTime(
                                  selectedEvent.corrections[selectedEvent.corrections.length - 1].timestampUtc
                                )}
                              </span>
                            </div>
                            <div className="mt-0.5 text-slate-200">
                              {selectedEvent.corrections[selectedEvent.corrections.length - 1].summary}
                            </div>
                          </div>
                        )}

                        {activeMmiZones.length > 0 && (
                          <div className="space-y-1 text-[10px]">
                            <div className="flex items-center justify-between text-slate-300">
                              <span className="font-semibold">Zonas MMI principales</span>
                              <button
                                type="button"
                                onClick={() => setDetailTab('mmi')}
                                className="text-sky-400 hover:underline"
                              >
                                Ver todas ({activeMmiZones.length}) →
                              </button>
                            </div>
                            {activeMmiZones.slice(0, 3).map((z) => (
                              <div
                                key={z.province}
                                className="flex items-center justify-between gap-2 rounded bg-[#081220] px-2 py-1"
                              >
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className="inline-flex w-7 shrink-0 items-center justify-center rounded px-1 py-0.5 font-mono text-[9px] font-bold"
                                    style={{
                                      backgroundColor: z.color,
                                      color: z.mmi >= 6.5 ? '#ffffff' : '#0f172a',
                                    }}
                                  >
                                    {z.roman}
                                  </span>
                                  <span className="truncate text-slate-200">{z.province}</span>
                                </div>
                                <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                                  {z.perceivedLevel} · {z.distanceKm.toFixed(0)} km
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Quick Operational Buttons */}
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setDetailTab('correcciones');
                              openCorrectionForm();
                            }}
                            className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/20"
                          >
                            <PlusCircle className="h-3 w-3" />
                            <span>Corrección</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleRunFdsnVerify()}
                            disabled={fdsnChecking}
                            className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                          >
                            <Radio className="h-3 w-3" />
                            <span>{fdsnChecking ? 'FDSN...' : 'FDSN CU.BCIP'}</span>
                          </button>
                          {(selectedEvent.magnitude ?? 0) >= 5.5 && (
                            <button
                              type="button"
                              onClick={() => onTriggerShakingAlert(selectedEvent)}
                              className="flex items-center gap-1 rounded border border-rose-500/45 bg-rose-500/15 px-2 py-1 text-[10px] font-semibold text-rose-300 hover:bg-rose-500/25"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              <span>Sacudida Esperada</span>
                            </button>
                          )}
                        </div>
                        {fdsnMsg && (
                          <div className="rounded border border-sky-500/30 bg-sky-950/30 p-1.5 text-[10px] text-sky-200">
                            {fdsnMsg}
                          </div>
                        )}
                      </div>
                    )}

                    {/* TAB 2: CORRECCIONES Y REVISIONES */}
                    {detailTab === 'correcciones' && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-[11px] font-semibold text-amber-300">
                            Historial de Correcciones ({selectedEvent.corrections?.length ?? 0})
                          </h3>
                          <button
                            type="button"
                            onClick={openCorrectionForm}
                            className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/20"
                          >
                            <PlusCircle className="h-2.5 w-2.5" />
                            <span>{corrFormOpen ? 'Cerrar' : 'Nueva Corrección'}</span>
                          </button>
                        </div>

                        {corrFormOpen && (
                          <form
                            onSubmit={handleSubmitCorrection}
                            className="space-y-1.5 rounded border border-amber-500/35 bg-[#081220] p-2 text-[10px]"
                          >
                            <div className="font-semibold text-amber-200">
                              Registrar Corrección N°{(selectedEvent.corrections?.length ?? 0) + 1} por estación
                            </div>
                            <div className="grid grid-cols-3 gap-1.5">
                              <div>
                                <label htmlFor="corr-sta" className="block text-slate-400">Estación</label>
                                <select
                                  id="corr-sta"
                                  value={corrStation}
                                  onChange={(e) => setCorrStation(e.target.value)}
                                  className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0c1728] px-1 py-0.5 text-slate-100"
                                >
                                  {Array.from(
                                    new Set([
                                      'CU.BCIP',
                                      'PA.BRU2',
                                      ...activeStationsPool.slice(0, 10).map((s) => s.id),
                                    ])
                                  ).map((staId) => (
                                    <option key={staId} value={staId}>
                                      {staId}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div>
                                <label htmlFor="corr-mag" className="block text-slate-400">Nueva Mag.</label>
                                <input
                                  id="corr-mag"
                                  type="number"
                                  step="0.1"
                                  value={corrMag}
                                  onChange={(e) => setCorrMag(e.target.value)}
                                  className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0c1728] px-1 py-0.5 font-mono text-slate-100"
                                />
                              </div>
                              <div>
                                <label htmlFor="corr-depth" className="block text-slate-400">Nueva Prof (km)</label>
                                <input
                                  id="corr-depth"
                                  type="number"
                                  step="0.5"
                                  value={corrDepth}
                                  onChange={(e) => setCorrDepth(e.target.value)}
                                  className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0c1728] px-1 py-0.5 font-mono text-slate-100"
                                />
                              </div>
                            </div>
                            <div>
                              <label htmlFor="corr-note" className="block text-slate-400">Observación de estación</label>
                              <input
                                id="corr-note"
                                type="text"
                                value={corrNote}
                                onChange={(e) => setCorrNote(e.target.value)}
                                placeholder="Ej. Arribo S confirma profundidad y MMI local"
                                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0c1728] px-1.5 py-0.5 text-slate-100"
                              />
                            </div>
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setCorrFormOpen(false)}
                                className="rounded border border-[#243b5c] px-2 py-0.5 text-slate-300"
                              >
                                Cancelar
                              </button>
                              <button
                                type="submit"
                                className="rounded bg-amber-600 px-2 py-0.5 font-semibold text-white hover:bg-amber-500"
                              >
                                Aplicar Corrección
                              </button>
                            </div>
                          </form>
                        )}

                        {selectedEvent.corrections && selectedEvent.corrections.length > 0 ? (
                          <div className="space-y-1">
                            {selectedEvent.corrections.map((c) => (
                              <div
                                key={c.correctionNumber}
                                className="rounded border border-amber-500/30 bg-[#081220] p-1.5 text-[10px]"
                              >
                                <div className="flex items-center justify-between font-semibold text-amber-300">
                                  <span>{c.label} · {c.sourceStationOrAgency}</span>
                                  <span className="font-mono text-slate-400">
                                    {formatPanamaTime(c.timestampUtc)}
                                  </span>
                                </div>
                                <div className="mt-0.5 text-slate-200">{c.summary}</div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="rounded border border-[#1a2c47] bg-[#081220] p-2 text-[10px] text-slate-400">
                            Sin correcciones posteriores aún. Puedes esperar nuevas lecturas de catálogo o registrar una corrección de estación aquí mismo.
                          </div>
                        )}

                        {/* Institutional Solutions History */}
                        <div className="border-t border-[#1e324e] pt-1.5">
                          <div className="mb-1 text-[10px] font-semibold text-slate-300">
                            Soluciones registradas ({selectedEvent.revisions.length})
                          </div>
                          <div className="space-y-1">
                            {selectedEvent.revisions.map((rev) => (
                              <div
                                key={rev.version}
                                className="flex items-center justify-between rounded bg-[#081220] px-2 py-1 text-[10px]"
                              >
                                <span className="text-slate-200">
                                  v{rev.version} · {rev.source} ({rev.status})
                                </span>
                                <span className="font-mono text-sky-300">
                                  M {rev.magnitude?.toFixed(1) ?? '—'} · {rev.depthKm?.toFixed(1) ?? '—'} km
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}

                    {/* TAB 3: MMI Y ONDAS */}
                    {detailTab === 'mmi' && (
                      <div className="space-y-2.5">
                        {activeMmiZones.length > 0 && (
                          <div>
                            <div className="mb-1 flex items-center justify-between gap-2">
                              <h3 className="text-[11px] font-semibold text-slate-200">
                                Intensidad MMI por Zona (ShakeMap)
                              </h3>
                              <span className="text-[9px] text-sky-300">
                                {selectedEvent.shakeMapOrigin || 'Calculado (GMPE + GMICE)'}
                              </span>
                            </div>
                            <div className="space-y-1 text-[10px]">
                              {activeMmiZones.map((z) => (
                                <div
                                  key={z.province}
                                  className="flex items-center justify-between gap-2 rounded bg-[#081220] px-2 py-1"
                                >
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <span
                                      className="inline-flex w-7 shrink-0 items-center justify-center rounded px-1 py-0.5 font-mono text-[9px] font-bold"
                                      style={{
                                        backgroundColor: z.color,
                                        color: z.mmi >= 6.5 ? '#ffffff' : '#0f172a',
                                      }}
                                    >
                                      {z.roman}
                                    </span>
                                    <span className="truncate text-slate-200">{z.province}</span>
                                  </div>
                                  <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                                    {z.perceivedLevel} · {z.pgaG.toFixed(3)}g · {z.distanceKm.toFixed(0)} km
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {stationEtas.length > 0 && (
                          <div className="border-t border-[#1e324e] pt-2">
                            <h3 className="mb-1 text-[11px] font-semibold text-slate-200">
                              Arribos P / S a estaciones activas
                            </h3>
                            <div className="space-y-1 font-mono text-[10px] tabular-nums">
                              {stationEtas.map((eta) => (
                                <div
                                  key={eta.stationId}
                                  className="flex items-center justify-between rounded bg-[#081220] px-2 py-1"
                                >
                                  <span className="text-slate-200">{eta.stationLabel}</span>
                                  <span className="text-slate-400">{eta.epicentralDistanceKm.toFixed(0)} km</span>
                                  <span className={eta.pReached ? 'font-bold text-sky-400' : 'text-slate-400'}>
                                    P:{eta.pArrivalSec.toFixed(1)}s
                                  </span>
                                  <span className={eta.sReached ? 'font-bold text-rose-400' : 'text-slate-400'}>
                                    S:{eta.sArrivalSec.toFixed(1)}s
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {selectedEvent.officialUrl && (
                      <a
                        href={selectedEvent.officialUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-center gap-1.5 rounded border border-[#243b5c] bg-[#101e33] py-1.5 text-[11px] text-sky-300 hover:border-sky-500/40"
                      >
                        <span>Consultar ficha en fuente original</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-slate-400">
                    Selecciona un sismo en la lista inferior o en el mapa.
                  </div>
                )}
              </div>
            )}
          </section>

          {/* BOTTOM RIGHT CARD: Lista de Sismos (Ocurridos y en Curso) */}
          {!rightCollapsed && (
            <section
              aria-label="Lista de sismos ocurridos y recientes"
              className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#1e324e] bg-[#0c1728]"
            >
              <div className="flex shrink-0 items-center justify-between border-b border-[#1e324e] px-3 py-1.5">
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-semibold text-slate-100">
                    Sismos Ocurridos / en Curso
                  </h2>
                  <span className="font-mono text-xs text-sky-400 tabular-nums">
                    {filteredEvents.length}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenSection('catalog')}
                  className="text-[11px] text-sky-400 hover:text-sky-300"
                >
                  Ver catálogo →
                </button>
              </div>

              {/* Compact Filters */}
              <div className="shrink-0 border-b border-[#1e324e] bg-[#091322] p-1.5 text-xs">
                <div className="grid grid-cols-3 gap-1.5">
                  <div>
                    <label htmlFor="op-min-mag" className="flex items-center gap-1 text-[10px] text-slate-400">
                      <Filter className="h-2.5 w-2.5 text-sky-400" />
                      <span>Mag. mín.</span>
                    </label>
                    <select
                      id="op-min-mag"
                      value={minMag}
                      onChange={(e) => setMinMag(Number(e.target.value))}
                      className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0d1a2d] px-1.5 py-1 text-[11px] text-slate-100"
                    >
                      <option value={0}>Todas</option>
                      <option value={2.5}>≥ 2.5</option>
                      <option value={3.5}>≥ 3.5</option>
                      <option value={4.5}>≥ 4.5</option>
                      <option value={5.5}>≥ 5.5</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="op-window" className="block text-[10px] text-slate-400">
                      Período
                    </label>
                    <select
                      id="op-window"
                      value={timeWindowHours}
                      onChange={(e) => setTimeWindowHours(Number(e.target.value))}
                      className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0d1a2d] px-1.5 py-1 text-[11px] text-slate-100"
                    >
                      <option value={0}>Todos</option>
                      <option value={24}>24 horas</option>
                      <option value={72}>72 horas</option>
                      <option value={168}>7 días</option>
                      <option value={720}>30 días</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="op-prov" className="block text-[10px] text-slate-400">
                      Región
                    </label>
                    <select
                      id="op-prov"
                      value={provinceFilter}
                      onChange={(e) => setProvinceFilter(e.target.value)}
                      className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#0d1a2d] px-1.5 py-1 text-[11px] text-slate-100"
                    >
                      {provinces.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* Event List */}
              <div className="min-h-0 flex-1 divide-y divide-[#172840] overflow-y-auto">
                {filteredEvents.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-400">
                    No hay eventos que coincidan con los filtros activos.
                  </div>
                ) : (
                  filteredEvents.slice(0, 60).map((ev) => {
                    const selected = selectedEvent?.internalId === ev.internalId;
                    const mag = ev.magnitude;
                    const magColor =
                      ev.isSimulated
                        ? 'text-amber-300'
                        : mag === null
                        ? 'text-slate-400'
                        : mag >= 5.0
                        ? 'text-rose-400'
                        : mag >= 4.0
                        ? 'text-amber-400'
                        : 'text-emerald-400';

                    return (
                      <button
                        key={ev.internalId}
                        type="button"
                        onClick={() => {
                          onSelectStation(null);
                          onSelectEvent(ev);
                        }}
                        className={`w-full px-3 py-2 text-left transition-colors ${
                          selected ? 'bg-[#162b49]' : 'hover:bg-[#112038]'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className={`font-mono text-xs font-bold tabular-nums ${magColor}`}>
                            {ev.isSimulated ? '[SIM] ' : ''}
                            M {mag !== null ? mag.toFixed(1) : '—'}{' '}
                            <span className="text-[10px] font-normal text-slate-400">
                              {ev.magnitudeType !== 'desconocido' ? ev.magnitudeType : ''}
                            </span>
                            {ev.corrections && ev.corrections.length > 0 && (
                              <span className="ml-1.5 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] text-amber-300">
                                Corr. N°{ev.corrections.length}
                              </span>
                            )}
                          </span>
                          <span className="flex items-center gap-1.5 text-[10px] text-slate-400">
                            {!ev.isSimulated &&
                              !ev.isHistorical &&
                              Date.now() - new Date(ev.originTimeUtc).getTime() <= 900_000 && (
                                <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-bold text-emerald-300">
                                  EN VIVO
                                </span>
                              )}
                            {formatRelativeSpanish(ev.originTimeUtc)}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate text-xs font-medium text-slate-100">
                          {ev.province} · {ev.region}
                        </div>
                        <div className="mt-0.5 flex items-center justify-between font-mono text-[10px] text-slate-400 tabular-nums">
                          <span>{formatPanamaDateTime(ev.originTimeUtc)}</span>
                          <span>
                            Prof: {ev.depthKm !== null ? `${ev.depthKm.toFixed(1)} km` : '—'} ·{' '}
                            {ev.source}
                          </span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
          )}
        </aside>
      </div>

      {/* BOTTOM PANEL: Activity, Sources, Processing/Notifications, Voice/Simulation */}
      <section
        aria-label="Panel operativo inferior"
        className="rounded-lg border border-[#1e324e] bg-[#0c1728]"
      >
        <div className="flex items-center justify-between border-b border-[#1e324e] px-3 py-1.5">
          <span className="text-xs font-semibold text-slate-200">
            Supervisión Operativa (Actividad, Fuentes, Procesamiento y Voz)
          </span>
          <button
            type="button"
            onClick={() => setBottomCollapsed((v) => !v)}
            className="rounded p-1 text-slate-400 hover:bg-[#13233b] hover:text-white"
          >
            {bottomCollapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>

        {!bottomCollapsed && (
          <div className="grid grid-cols-1 divide-y divide-[#1e324e] md:grid-cols-2 md:divide-x md:divide-y-0 xl:grid-cols-4">
            {/* 1. Recent Activity */}
            <div className="p-2.5 text-xs">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold text-slate-200">Actividad Reciente</span>
                <button
                  type="button"
                  onClick={() => onOpenSection('history')}
                  className="text-[11px] text-sky-400 hover:underline"
                >
                  Ver historial →
                </button>
              </div>
              <div className="max-h-24 space-y-1 overflow-y-auto text-[11px]">
                {activityLogs.slice(0, 5).map((log) => (
                  <div key={log.id} className="flex items-start gap-2">
                    <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                      {formatPanamaTime(log.timestampUtc)}
                    </span>
                    <span
                      className={`truncate ${
                        log.level === 'error'
                          ? 'text-rose-400'
                          : log.level === 'warning'
                          ? 'text-amber-300'
                          : 'text-slate-300'
                      }`}
                    >
                      {log.message}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* 2. Sources Status */}
            <div className="p-2.5 text-xs">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold text-slate-200">Estado de Fuentes</span>
                <span className="text-[10px] text-slate-400">FDSN / Web</span>
              </div>
              <div className="space-y-1 text-[11px]">
                {sources.slice(0, 5).map((src) => {
                  const tone =
                    src.status === 'conectada'
                      ? 'text-emerald-400'
                      : src.status === 'degradada'
                      ? 'text-amber-300'
                      : src.status === 'solo_referencia'
                      ? 'text-sky-300'
                      : 'text-rose-400';
                  return (
                    <div key={src.id} className="flex items-center justify-between gap-2">
                      <span className="truncate text-slate-200">{src.name}</span>
                      <span className={`shrink-0 font-mono text-[10px] ${tone}`}>
                        {src.status === 'solo_referencia' ? 'Portal HTML' : src.status}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 3. Notifications & Processing Status */}
            <div className="p-2.5 text-xs">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="font-semibold text-slate-200">Notificaciones y Procesamiento</span>
                <button
                  type="button"
                  onClick={() => onOpenSection('notifications')}
                  className="text-[11px] text-sky-400 hover:underline"
                >
                  Ver todas
                </button>
              </div>
              <div className="space-y-1 text-[11px]">
                <div className="text-slate-300">
                  Detecciones instrumentales en sesión:{' '}
                  <strong className="font-mono text-sky-300 tabular-nums">{detections.length}</strong>
                </div>
                {notifications.slice(0, 3).map((n) => (
                  <div key={n.id} className="truncate text-slate-400">
                    <span className="font-mono text-[10px] text-slate-500">
                      {formatPanamaTime(n.timestampUtc)}
                    </span>{' '}
                    {n.description}
                  </div>
                ))}
                {notifications.length === 0 && (
                  <div className="text-slate-500">Sin notificaciones recientes pendientes.</div>
                )}
              </div>
            </div>

            {/* 4. Voice/Audio + Simulation Widget */}
            <div className="p-2.5 text-xs">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-slate-200">
                  <Volume2 className="h-3.5 w-3.5 text-sky-400" />
                  <span>Sistema de Voz y Audio</span>
                </span>
                {voiceState.queue.length > 0 && (
                  <button
                    type="button"
                    onClick={onCancelVoiceQueue}
                    className="text-[10px] text-rose-400 hover:underline"
                  >
                    Cancelar cola ({voiceState.queue.length})
                  </button>
                )}
              </div>
              <div className="space-y-1 text-[11px] text-slate-300">
                <div>
                  Locución:{' '}
                  <span className={settings.voiceSettings.enabled ? 'text-emerald-400' : 'text-slate-400'}>
                    {settings.voiceSettings.enabled ? 'Habilitada' : 'Desactivada'}
                  </span>{' '}
                  · Cola: <span className="font-mono">{voiceState.queue.length}</span>
                </div>
                {voiceState.speaking && (
                  <div className="truncate text-sky-300">
                    Anunciando: "{voiceState.speaking.text}"
                  </div>
                )}
                {simulationActive ? (
                  <div className="mt-1 flex items-center justify-between rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-amber-300">
                    <span className="flex items-center gap-1 font-semibold">
                      <FlaskConical className="h-3.5 w-3.5" />
                      {simulationStepLabel || 'Simulación en curso'}
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenSection('test_mode')}
                      className="text-[10px] underline"
                    >
                      Controlar
                    </button>
                  </div>
                ) : (
                  <div className="text-[10px] text-slate-500">
                    Modo de prueba inactivo · Datos reales protegidos
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Expandable Full Earthquake Sheet Modal inside Centro de Operaciones */}
      {fullSheetOpen && selectedEvent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Ficha ampliada del sismo seleccionado"
          className="fixed inset-0 z-[1200] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="max-h-[90vh] w-full max-w-4xl overflow-y-auto rounded-xl border border-[#2b476b] bg-[#0a1526] p-5 text-xs shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#1e324e] pb-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-sky-400">
                  Ficha Técnica en Tiempo Real · {selectedEvent.province}
                </div>
                <h2 className="mt-0.5 text-lg font-bold text-white">
                  M {selectedEvent.magnitude !== null ? selectedEvent.magnitude.toFixed(1) : '—'}{' '}
                  {selectedEvent.magnitudeType !== 'desconocido' ? selectedEvent.magnitudeType : ''} —{' '}
                  {selectedEvent.region}
                </h2>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                  Hora Nacional Panamá: {formatPanamaDateTime(selectedEvent.originTimeUtc)} · Profundidad:{' '}
                  {selectedEvent.depthKm !== null ? `${selectedEvent.depthKm.toFixed(1)} km` : 'Desconocida'} ·{' '}
                  {formatCoordLat(selectedEvent.latitude)}, {formatCoordLon(selectedEvent.longitude)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFullSheetOpen(false)}
                aria-label="Cerrar ficha ampliada"
                className="rounded-md border border-[#243b5c] bg-[#101e33] p-1.5 text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-xs font-bold text-amber-300">
                  Correcciones Secuenciales ({selectedEvent.corrections?.length ?? 0}) y Revisiones ({selectedEvent.revisions.length})
                </h3>
                {selectedEvent.corrections && selectedEvent.corrections.length > 0 ? (
                  <div className="space-y-1.5">
                    {selectedEvent.corrections.map((c) => (
                      <div key={c.correctionNumber} className="rounded border border-amber-500/30 bg-[#081220] p-2">
                        <div className="flex justify-between font-semibold text-amber-300">
                          <span>{c.label} · {c.sourceStationOrAgency}</span>
                          <span className="font-mono text-slate-400">{formatPanamaTime(c.timestampUtc)}</span>
                        </div>
                        <div className="mt-1 text-slate-200">{c.summary}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded border border-[#1a2c47] bg-[#081220] p-2.5 text-slate-400">
                    Sin correcciones posteriores registradas aún.
                  </div>
                )}

                <h3 className="pt-1 text-xs font-bold text-slate-200">Arribos P / S en estaciones activas</h3>
                <div className="space-y-1 font-mono text-[11px] tabular-nums">
                  {stationEtas.map((eta) => (
                    <div key={eta.stationId} className="flex justify-between rounded bg-[#081220] px-2.5 py-1.5">
                      <span className="text-slate-100">{eta.stationLabel}</span>
                      <span className="text-slate-400">{eta.epicentralDistanceKm.toFixed(1)} km</span>
                      <span className="text-sky-400">P: {eta.pArrivalSec.toFixed(1)} s</span>
                      <span className="text-rose-400">S: {eta.sArrivalSec.toFixed(1)} s</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-slate-200">ShakeMap MMI por Zona (Panamá)</h3>
                  <span className="text-[10px] text-sky-300">
                    {selectedEvent.shakeMapOrigin || 'Calculado (GMPE + GMICE)'}
                  </span>
                </div>
                <div className="space-y-1 text-[11px]">
                  {activeMmiZones.map((z) => (
                    <div
                      key={z.province}
                      className="flex items-center justify-between rounded bg-[#081220] px-2.5 py-1.5"
                    >
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-flex w-8 justify-center rounded px-1 py-0.5 font-mono text-[10px] font-bold"
                          style={{
                            backgroundColor: z.color,
                            color: z.mmi >= 6.5 ? '#ffffff' : '#0f172a',
                          }}
                        >
                          {z.roman}
                        </span>
                        <span className="font-medium text-slate-100">{z.province}</span>
                      </div>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {z.perceivedLevel} · {z.pgaG.toFixed(3)} g · {z.distanceKm.toFixed(0)} km
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
