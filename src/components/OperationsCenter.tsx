import { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  EyeOff,
  Filter,
  Maximize2,
  Pause,
  Play,
  Radio,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { filterVisiblePanamaStations, formatCoordLat, formatCoordLon, haversineKm } from '../lib/geoPanama';
import { formatMagnitude } from '../lib/magnitudeFormat';
import {
  applyElapsedToArrivalSchedule,
  computePanamaProvinceArrivalSchedule,
  PANAMA_PROVINCE_CAPITALS,
} from '../lib/provinceWaveArrival';
import { classifyMmi, computePanamaShakeMap, estimatePointMmi } from '../lib/shakeMapMmi';
import { formatPanamaDateTime, formatPanamaTime, formatRelativeSpanish } from '../lib/timePanama';
import {
  computeEventWaveLifecycle,
  computeStationArrivalTimes,
  evaluateLiveWaveEligibility,
  isQuakePaLiveEvent,
} from '../lib/wavePropagation';
import type {
  AppSettings,
  DetectionResult,
  EarlyCandidateEvent,
  SeismicEvent,
  SeismicStation,
} from '../types/seismic';
import { PanamaMap } from './PanamaMap';
import { ProvinceWaveArrivalsCard } from './ProvinceWaveArrivalsCard';
import { ShakingExpectedAlert } from './ShakingExpectedAlert';

interface OperationsCenterProps {
  events: SeismicEvent[];
  stations: SeismicStation[];
  clusterReferenceStations?: SeismicStation[];
  selectedEvent: SeismicEvent | null;
  selectedStation: SeismicStation | null;
  latestRealEventId?: string | null;
  onSelectLatestEvent?: () => void;
  onSelectEvent: (ev: SeismicEvent) => void;
  onSelectStation: (sta: SeismicStation | null) => void;
  settings: AppSettings;
  onUpdateSettings: (partial: Partial<AppSettings>) => void;
  onToggleLayer: (layer: keyof AppSettings['mapLayers']) => void;
  waveControls: {
    playing: boolean;
    isReplay?: boolean;
    elapsedSec: number;
    pRadiusKm: number;
    sRadiusKm: number;
    pFrontActive: boolean;
    sFrontActive: boolean;
    onPlayPause: () => void;
    onReset: () => void;
    onSpeedChange: (mult: number) => void;
  };
  onVerifyFdsnForEvent: (ev: SeismicEvent) => Promise<string>;
  shakingAlertEvent: SeismicEvent | null;
  onDismissShakingAlert: () => void;
  detections: DetectionResult[];
  earlyCandidates?: EarlyCandidateEvent[];
  clusterBoxPreviewNonce?: number;
  onToggleHideStation?: (stationId: string) => void;
  hiddenStationIds?: string[];
  onDeleteEvent?: (eventId: string) => Promise<void> | void;
  onOpenSection: (section: 'institutions' | 'catalog' | 'stations' | 'history' | 'notifications' | 'test_mode') => void;
}

export function OperationsCenter({
  events,
  stations,
  clusterReferenceStations,
  selectedEvent,
  selectedStation,
  latestRealEventId,
  onSelectLatestEvent,
  onSelectEvent,
  onSelectStation,
  settings,
  onUpdateSettings,
  onToggleLayer,
  waveControls,
  onVerifyFdsnForEvent,
  shakingAlertEvent,
  onDismissShakingAlert,
  detections,
  earlyCandidates = [],
  clusterBoxPreviewNonce = 0,
  onToggleHideStation,
  hiddenStationIds = [],
  onDeleteEvent,
  onOpenSection,
}: OperationsCenterProps) {
  const [timeWindowHours, setTimeWindowHours] = useState<number>(0);
  const [minMag, setMinMag] = useState<number>(0);
  const [provinceFilter, setProvinceFilter] = useState<string>('Todas');
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const [detailTab, setDetailTab] = useState<'resumen' | 'ondas' | 'correcciones' | 'mmi'>('resumen');
  const [fullSheetOpen, setFullSheetOpen] = useState(false);
  const [fdsnChecking, setFdsnChecking] = useState(false);
  const [fdsnMsg, setFdsnMsg] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingEventId, setDeletingEventId] = useState<string | null>(null);

  const isInstitutionalReviewed = Boolean(
    selectedEvent &&
      (selectedEvent.status === 'Evento revisado por fuente institucional' ||
        /revisado|institucional/i.test(selectedEvent.status))
  );

  const activeEarlyCand = useMemo(() => {
    if (isInstitutionalReviewed) return null;
    return (
      earlyCandidates.find(
        (c) => c.stage === 'en_evaluacion' || c.stage === 'cluster_validado'
      ) || null
    );
  }, [earlyCandidates, isInstitutionalReviewed]);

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
        if (!Number.isFinite(diffH) || diffH > timeWindowHours) return false;
      }
      return true;
    });
  }, [events, minMag, provinceFilter, timeWindowHours]);

  const visibleStations = useMemo(
    () => filterVisiblePanamaStations(stations),
    [stations]
  );

  const activeStationsPool = useMemo(() => {
    const confirmed = visibleStations.filter((s) => s.availabilityStatus === 'transmision_confirmada');
    return confirmed.length > 0 ? confirmed : visibleStations;
  }, [visibleStations]);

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
      stations: visibleStations,
      vpKmS: settings.vpKmS,
      vsKmS: settings.vsKmS,
      magnitude: selectedEvent.magnitude,
      elapsedSec: waveControls.elapsedSec,
    });
  }, [selectedEvent, visibleStations, settings.vpKmS, settings.vsKmS, waveControls.elapsedSec]);

  const provinceSchedule = useMemo(() => {
    if (!selectedEvent) return null;
    return computePanamaProvinceArrivalSchedule({
      epicenterLat: selectedEvent.latitude,
      epicenterLon: selectedEvent.longitude,
      depthKm: selectedEvent.depthKm ?? 10,
      vpKmS: settings.vpKmS,
      vsKmS: settings.vsKmS,
    });
  }, [
    selectedEvent?.latitude,
    selectedEvent?.longitude,
    selectedEvent?.depthKm,
    settings.vpKmS,
    settings.vsKmS,
  ]);

  const provinceArrivalsLive = useMemo(() => {
    if (!provinceSchedule) return null;
    return applyElapsedToArrivalSchedule(provinceSchedule, waveControls.elapsedSec);
  }, [provinceSchedule, waveControls.elapsedSec]);

  const activeMmiZones = useMemo(() => {
    if (!selectedEvent || selectedEvent.magnitude === null) return [];
    return selectedEvent.mmiMap && selectedEvent.mmiMap.length > 0
      ? selectedEvent.mmiMap
      : computePanamaShakeMap(selectedEvent);
  }, [selectedEvent]);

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

  const mapWaveState = useMemo(
    () => ({
      pRadiusKm: waveControls.pRadiusKm,
      sRadiusKm: waveControls.sRadiusKm,
      pFrontActive: waveControls.pFrontActive,
      sFrontActive: waveControls.sFrontActive,
      elapsedSec: waveControls.elapsedSec,
    }),
    [
      waveControls.pRadiusKm,
      waveControls.sRadiusKm,
      waveControls.pFrontActive,
      waveControls.sFrontActive,
      waveControls.elapsedSec,
    ]
  );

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
              stations={visibleStations}
              clusterReferenceStations={clusterReferenceStations || stations}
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
              autoFollowWaves={settings.cinematicModeEnabled !== false}
              waveState={mapWaveState}
              wavePlaying={waveControls.playing}
              waveIsReplay={waveControls.isReplay}
              vpKmS={settings.vpKmS}
              vsKmS={settings.vsKmS}
              detections={detections}
              earlyCandidates={earlyCandidates}
              clusterMinStations={settings.clusterMinStations}
              clusterBoxPreviewNonce={clusterBoxPreviewNonce}
              colors={settings.colors}
              heightClass="min-h-[180px] flex-1"
            />
            {shakingAlertEvent && (shakingAlertEvent.magnitude ?? 0) >= 5.5 && (() => {
              const userLoc = settings.earlyWarningLocation || {
                province: 'Panamá',
                cabecera: 'Ciudad de Panamá',
              };
              const cap =
                PANAMA_PROVINCE_CAPITALS[userLoc.province] ||
                PANAMA_PROVINCE_CAPITALS['Panamá'];

              const userDistKm = haversineKm(
                shakingAlertEvent.latitude,
                shakingAlertEvent.longitude,
                cap.lat,
                cap.lon
              );
              const depth = shakingAlertEvent.depthKm ?? 10;
              const hypKm = Math.sqrt(userDistKm * userDistKm + depth * depth);
              const vs = settings.vsKmS || 3.5;
              const userSTravelSec = hypKm / vs;
              const userSRemainingSec = Math.max(0, userSTravelSec - waveControls.elapsedSec);

              const userMmiEst = estimatePointMmi({
                magnitude: shakingAlertEvent.magnitude ?? 5.5,
                depthKm: depth,
                epicentralDistanceKm: userDistKm,
              });
              const userMmiStep = classifyMmi(userMmiEst.mmi);

              return (
                <ShakingExpectedAlert
                  userProvince={userLoc.province}
                  userCabecera={userLoc.cabecera}
                  userSRemainingSec={userSRemainingSec}
                  userMmiRoman={userMmiStep.roman}
                  userMmiColor={userMmiStep.color}
                  userMmiLevel={userMmiStep.perceivedLevel}
                  userDistKm={userDistKm}
                  eventProvince={shakingAlertEvent.province}
                  magnitude={shakingAlertEvent.magnitude}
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
                {(waveControls.isReplay || !isQuakePaLiveEvent(selectedEvent)) && waveControls.playing && (
                  <span className="font-mono text-[10px] text-amber-300">(Reproducción diferida · modelo cinemático)</span>
                )}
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
                      <span>
                        {waveLifecycle?.isFinished
                          ? 'Repetir'
                          : waveControls.elapsedSec > 0
                          ? 'Reanudar'
                          : 'Iniciar'}
                      </span>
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

              {(() => {
                const isDone = Boolean(waveLifecycle?.isFinished);
                const endSec = waveLifecycle?.eventEndSec ?? waveControls.elapsedSec;
                const safeDepth = Math.max(0, selectedEvent?.depthKm ?? 10);
                const shownElapsed = isDone ? endSec : waveControls.elapsedSec;
                const shownPRadius = isDone
                  ? Math.sqrt(Math.max(0, (settings.vpKmS * endSec) ** 2 - safeDepth ** 2))
                  : waveControls.pRadiusKm;
                const shownSRadius = isDone
                  ? Math.sqrt(Math.max(0, (settings.vsKmS * endSec) ** 2 - safeDepth ** 2))
                  : waveControls.sRadiusKm;
                return (
              <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] tabular-nums">
                <span className="text-slate-300">
                  t = <strong className="text-white">{shownElapsed.toFixed(1)} s</strong>
                  {isDone && <span className="ml-1 text-[9.5px] text-emerald-400">(fin)</span>}
                </span>
                <label className="flex items-center gap-1 text-blue-400">
                  <input
                    type="checkbox"
                    checked={settings.mapLayers.pWave}
                    onChange={() => onToggleLayer('pWave')}
                    className="accent-blue-500"
                  />
                  <span>P ({settings.vpKmS.toFixed(2)}): {shownPRadius.toFixed(1)} km</span>
                </label>
                <label className="flex items-center gap-1 text-rose-400">
                  <input
                    type="checkbox"
                    checked={settings.mapLayers.sWave}
                    onChange={() => onToggleLayer('sWave')}
                    className="accent-rose-500"
                  />
                  <span>S ({settings.vsKmS.toFixed(2)}): {shownSRadius.toFixed(1)} km</span>
                </label>
                {waveLifecycle && (
                  <>
                    <span className="hidden text-slate-300 xl:inline" title="Arribo estimado de ondas sísmicas a Ciudad de Panamá">
                      Cd. de Panamá: P {waveLifecycle.panamaCityPArrivalSec.toFixed(0)}s · S {waveLifecycle.panamaCitySArrivalSec.toFixed(0)}s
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
                    value={waveControls.isReplay || !isQuakePaLiveEvent(selectedEvent) ? settings.waveSpeedMultiplier : 1}
                    disabled={!waveControls.isReplay && isQuakePaLiveEvent(selectedEvent)}
                    onChange={(e) => waveControls.onSpeedChange(Number(e.target.value))}
                    className="rounded border border-[#243b5c] bg-[#0d1a2d] px-1.5 py-0.5 text-[10.5px] text-slate-200 disabled:cursor-not-allowed disabled:opacity-60"
                    title={waveControls.isReplay || !isQuakePaLiveEvent(selectedEvent) ? 'Velocidad personalizable para reproducción diferida' : 'Bloqueado en 1x (Tiempo real estricto para eventos en vivo de QuakePa)'}
                  >
                    <option value={1}>{waveControls.isReplay || !isQuakePaLiveEvent(selectedEvent) ? '1x (Velocidad real · Replay)' : '1x (Tiempo real en vivo)'}</option>
                    <option value={0.25}>0.25x (Solo replay)</option>
                    <option value={0.5}>0.5x (Solo replay)</option>
                    <option value={2}>2x (Solo replay)</option>
                    <option value={5}>5x (Solo replay)</option>
                    <option value={10}>10x (Solo replay)</option>
                  </select>
                </div>
              </div>
                );
              })()}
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
          <section className="flex max-h-[61%] min-h-0 flex-col overflow-hidden rounded-lg border border-[#1e324e] bg-[#0c1728]">
            <div className="flex shrink-0 items-center justify-between border-b border-[#1e324e] px-3 py-1.5">
              {!rightCollapsed && (
                <div className="flex min-w-0 items-center gap-2">
                  <Activity className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                  <h2 className="truncate text-xs font-semibold text-slate-100">
                    {selectedStation ? 'Estación Seleccionada' : 'Sismo Actual / En Monitoreo'}
                  </h2>
                  {!selectedStation &&
                    selectedEvent &&
                    !selectedEvent.isSimulated &&
                    latestRealEventId &&
                    selectedEvent.internalId !== latestRealEventId &&
                    onSelectLatestEvent && (
                      <button
                        type="button"
                        onClick={onSelectLatestEvent}
                        className="shrink-0 rounded border border-sky-400/45 bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/35"
                      >
                        Más reciente →
                      </button>
                    )}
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
                {activeEarlyCand && (
                  <div
                    data-testid="early-candidate-banner"
                    className="mb-2.5 rounded-lg border border-amber-500/50 bg-amber-950/35 p-2.5 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="rounded bg-amber-500/25 px-1.5 py-0.5 font-mono text-[10px] font-extrabold uppercase tracking-wide text-amber-200">
                        {activeEarlyCand.stage === 'en_evaluacion'
                          ? 'EN EVALUACIÓN · Candidato temprano'
                          : 'Clúster validado · Calculando'}
                      </span>
                      <span className="font-mono text-[10px] text-amber-300 tabular-nums">
                        {activeEarlyCand.stations.length} est. · {activeEarlyCand.picks.length} fases
                      </span>
                    </div>
                    <div className="mt-1 font-mono text-[10.5px] font-semibold text-white">
                      {activeEarlyCand.stations.join(' + ')}
                    </div>
                    <div className="mt-0.5 text-[10px] text-slate-300">
                      {activeEarlyCand.compatibilitySummary.notes}
                    </div>
                    {activeEarlyCand.stage === 'en_evaluacion' && (
                      <div className="mt-1 text-[9.5px] text-amber-200/90">
                        Pendiente ≥ {Math.max(2, settings.clusterMinStations ?? 3)} estaciones para localización preliminar.
                      </div>
                    )}
                  </div>
                )}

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
                      <dt className="text-slate-400">Última señal:</dt>
                      <dd className="text-right font-mono text-sky-300">
                        {selectedStation.lastSignalAtUtc
                          ? formatPanamaDateTime(selectedStation.lastSignalAtUtc)
                          : 'Sin señal registrada'}
                      </dd>
                      {selectedStation.seedlink && (
                        <>
                          <dt className="text-slate-400">Telemetría:</dt>
                          <dd className="text-right font-mono text-emerald-300">
                            {selectedStation.seedlink.state} · {selectedStation.seedlink.packetsReceived} pkts
                          </dd>
                          {selectedStation.seedlink.latencySec !== null && selectedStation.seedlink.latencySec !== undefined && (
                            <>
                              <dt className="text-slate-400">Latencia:</dt>
                              <dd className="text-right font-mono text-sky-300">
                                {selectedStation.seedlink.latencySec.toFixed(1)} s
                                {selectedStation.seedlink.latencySec >= 60
                                  ? ` (~${(selectedStation.seedlink.latencySec / 60).toFixed(0)} min)`
                                  : ''}
                              </dd>
                            </>
                          )}
                        </>
                      )}
                    </dl>
                    <div className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px] text-slate-300">
                      {selectedStation.statusReason}
                    </div>
                    <div className="flex gap-1.5">
                      {onToggleHideStation && (() => {
                        const hiddenSet = new Set(hiddenStationIds.map((s) => s.toUpperCase()));
                        const selIsHidden =
                          hiddenSet.has(selectedStation.id.toUpperCase()) ||
                          hiddenSet.has(selectedStation.code.toUpperCase());
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              const id = selectedStation.id;
                              onToggleHideStation(id);
                              if (!selIsHidden) onSelectStation(null);
                            }}
                            className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded border py-1.5 text-center text-[11px] font-semibold ${
                              selIsHidden
                                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                                : 'border-rose-500/45 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                            }`}
                            title={
                              selIsHidden
                                ? 'Reactivar esta estación en el mapa y detección automática.'
                                : 'Ocultar temporalmente esta estación ruidosa del mapa y detección automática. Podrás reactivarla en Estaciones.'
                            }
                          >
                            <EyeOff className="h-3.5 w-3.5" />
                            <span>{selIsHidden ? 'Reactivar estación' : 'Ocultar estación'}</span>
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => onOpenSection('stations')}
                        className="flex-1 rounded border border-sky-500/40 bg-sky-500/10 py-1.5 text-center text-[11px] font-medium text-sky-300 hover:bg-sky-500/20"
                      >
                        Ver inventario
                      </button>
                    </div>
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
                          {!waveControls.isReplay &&
                            evaluateLiveWaveEligibility({
                              event: selectedEvent,
                              stations: activeStationsPool,
                              vpKmS: settings.vpKmS,
                              vsKmS: settings.vsKmS,
                            }).eligible && (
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
                          {onDeleteEvent &&
                            !selectedEvent.isSimulated &&
                            selectedEvent.internalId.startsWith('qp-live-') && (
                              confirmDeleteId === selectedEvent.internalId ? (
                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    disabled={deletingEventId === selectedEvent.internalId}
                                    onClick={async () => {
                                      setDeletingEventId(selectedEvent.internalId);
                                      try {
                                        await onDeleteEvent(selectedEvent.internalId);
                                        setConfirmDeleteId(null);
                                        setFullSheetOpen(false);
                                      } finally {
                                        setDeletingEventId(null);
                                      }
                                    }}
                                    className="rounded border border-rose-500 bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-rose-500 disabled:opacity-50"
                                  >
                                    {deletingEventId === selectedEvent.internalId ? '...' : 'Confirmar'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded border border-[#243b5c] bg-[#081220] px-1.5 py-0.5 text-[10px] text-slate-300 hover:text-white"
                                  >
                                    No
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(selectedEvent.internalId)}
                                  title="Eliminar permanentemente este evento detectado por QuakePa"
                                  className="flex items-center gap-1 rounded border border-rose-500/45 bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/30"
                                >
                                  <Trash2 className="h-2.5 w-2.5" />
                                  <span>Eliminar</span>
                                </button>
                              )
                            )}
                        </div>
                      </div>

                      {/* 4 Scannable KPI Tiles */}
                      <div className="mt-2 grid grid-cols-4 gap-1.5 text-center">
                        <div className="rounded border border-[#243b5c] bg-[#081220]/85 px-1.5 py-1">
                          <div className="text-[9px] uppercase text-slate-400">Mag.</div>
                          <div className="font-mono text-sm font-extrabold text-white tabular-nums">
                            {formatMagnitude(selectedEvent.magnitude, selectedEvent.magnitudeType)}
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
                    <div className="grid grid-cols-4 gap-1 rounded-md border border-[#1e324e] bg-[#081220] p-1 text-[10.5px]">
                      {(
                        [
                          ['resumen', 'Resumen'],
                          ['ondas', 'Onda S'],
                          ['mmi', 'ShakeMap'],
                          ['correcciones', `Correc. (${selectedEvent.corrections?.length ?? 0})`],
                        ] as const
                      ).map(([tabKey, tabLabel]) => (
                        <button
                          key={tabKey}
                          type="button"
                          onClick={() => setDetailTab(tabKey)}
                          className={`truncate rounded py-1 font-semibold transition-colors ${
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
                        <dl className="grid grid-cols-2 gap-y-0.5 rounded-md border border-[#1a2c47] bg-[#081220]/70 px-2 py-1.5 text-[10.5px]">
                          <dt className="text-slate-400">Hora origen est. (OT):</dt>
                          <dd className="flex flex-wrap items-center justify-end gap-1 text-right font-mono font-semibold text-emerald-300 tabular-nums">
                            <span className="whitespace-nowrap">{formatPanamaDateTime(selectedEvent.originTimeUtc)}</span>
                            {selectedEvent.originTimeAnalysis && (
                              <span
                                className={`whitespace-nowrap rounded px-1 py-0.5 text-[8.5px] font-bold ${
                                  selectedEvent.originTimeAnalysis.confirmed
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-amber-500/20 text-amber-300'
                                }`}
                                title={
                                  selectedEvent.originTimeAnalysis.insufficientDataReason ||
                                  selectedEvent.originTimeAnalysis.methodLabel
                                }
                              >
                                {selectedEvent.originTimeAnalysis.confirmed ? 'OT conf.' : 'OT prel.'}
                              </span>
                            )}
                          </dd>
                          <dt className="text-slate-400">Recepción QuakePa:</dt>
                          <dd className="text-right font-mono text-sky-200 tabular-nums">
                            {formatPanamaDateTime(selectedEvent.receivedTimeUtc)}
                          </dd>
                          {selectedEvent.originTimeAnalysis && (
                            <>
                              <dt className="text-slate-400">Método OT:</dt>
                              <dd className="text-right text-[9.5px] text-slate-300">
                                {selectedEvent.originTimeAnalysis.method === 'inversion_minimos_cuadrados'
                                  ? 'Mínimos cuadrados'
                                  : 'Promedio ponderado'}
                                {selectedEvent.originTimeAnalysis.uniformWeightsUsed ? ' · wᵢ=1.0' : ''}
                                {` · ${selectedEvent.originTimeAnalysis.iterations} iter.`}
                              </dd>
                            </>
                          )}
                          <dt className="text-slate-400">Epicentro:</dt>
                          <dd className="text-right font-mono text-slate-100 tabular-nums">
                            {formatCoordLat(selectedEvent.latitude)} · {formatCoordLon(selectedEvent.longitude)}
                          </dd>
                          <dt className="text-slate-400">Fuente / Estado:</dt>
                          <dd className="flex flex-wrap items-center justify-end gap-x-1.5 gap-y-0.5 text-right">
                            <span className="font-semibold text-slate-200">{selectedEvent.source}</span>
                            <span
                              className={`rounded px-1 py-0.5 text-[9px] font-bold ${
                                selectedEvent.status === 'Evento revisado por fuente institucional'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : selectedEvent.status === 'Localización hipocentral preliminar'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : selectedEvent.isInstitutionalPreliminary
                                  ? 'bg-amber-500/20 text-amber-200'
                                  : 'bg-sky-500/20 text-sky-300'
                              }`}
                            >
                              {selectedEvent.status === 'Evento revisado por fuente institucional'
                                  ? 'Revisado Inst.'
                                  : selectedEvent.status === 'Localización hipocentral preliminar'
                                  ? 'Preliminar Auto.'
                                  : selectedEvent.isInstitutionalPreliminary
                                  ? 'Preliminar (Inst.)'
                                  : 'Publicado'}
                            </span>
                            {selectedEvent.observationCount !== null && (
                              <span className="whitespace-nowrap font-mono text-slate-400">
                                {selectedEvent.observationCount} obs.
                              </span>
                            )}
                            {selectedEvent.uncertaintyKm !== undefined && selectedEvent.uncertaintyKm !== null && (
                              <span className="whitespace-nowrap font-mono text-amber-300">
                                ±{selectedEvent.uncertaintyKm.toFixed(1)} km H
                                {selectedEvent.depthUncertaintyKm !== undefined &&
                                selectedEvent.depthUncertaintyKm !== null
                                  ? ` / ±${selectedEvent.depthUncertaintyKm.toFixed(1)} km Z`
                                  : ''}
                              </span>
                            )}
                            {selectedEvent.magnitudeUncertainty !== undefined &&
                              selectedEvent.magnitudeUncertainty !== null && (
                                <span className="whitespace-nowrap font-mono text-sky-300">
                                  Mag ±{selectedEvent.magnitudeUncertainty.toFixed(1)}
                                </span>
                              )}
                          </dd>
                          {(selectedEvent.quality ||
                            selectedEvent.rmsSec !== undefined ||
                            selectedEvent.azimuthalGapDeg !== undefined) && (
                            <>
                              <dt className="text-slate-400">Calidad / Cobertura:</dt>
                              <dd className="text-right font-mono text-slate-200 tabular-nums">
                                {selectedEvent.quality ? (
                                  <span
                                    className={`mr-1.5 rounded px-1 py-0.5 text-[9.5px] font-bold ${
                                      selectedEvent.quality === 'A'
                                        ? 'bg-emerald-500/20 text-emerald-300'
                                        : selectedEvent.quality === 'B'
                                        ? 'bg-sky-500/20 text-sky-300'
                                        : 'bg-amber-500/20 text-amber-300'
                                    }`}
                                  >
                                    Calidad {selectedEvent.quality}
                                  </span>
                                ) : null}
                                {selectedEvent.rmsSec !== undefined && selectedEvent.rmsSec !== null
                                  ? `RMS ${selectedEvent.rmsSec.toFixed(2)}s`
                                  : ''}
                                {selectedEvent.azimuthalGapDeg !== undefined &&
                                selectedEvent.azimuthalGapDeg !== null
                                  ? ` · Brecha ${Math.round(selectedEvent.azimuthalGapDeg)}° (${
                                      selectedEvent.quadrantsCovered ?? '?'
                                    }/4)`
                                  : ''}
                              </dd>
                            </>
                          )}
                        </dl>

                        {(selectedEvent.originTimeAnalysis?.stationResiduals?.length ?? 0) > 0 ? (
                          <details className="rounded-md border border-[#1a2c47] bg-[#081220]/70 px-2 py-1 text-[10px]">
                            <summary className="cursor-pointer font-semibold text-sky-300">
                              Llegadas por estación (tᵢ) y residuos ({selectedEvent.originTimeAnalysis!.stationResiduals.length})
                            </summary>
                            <div className="mt-1 max-h-32 overflow-y-auto">
                              <table className="w-full border-collapse font-mono text-[9.5px] tabular-nums">
                                <thead className="text-slate-400">
                                  <tr className="border-b border-[#1e324e]">
                                    <th className="py-0.5 text-left">Est.</th>
                                    <th className="py-0.5 text-center">Fase</th>
                                    <th className="py-0.5 text-right">Llegada tᵢ</th>
                                    <th className="py-0.5 text-right">Tᵢ (s)</th>
                                    <th className="py-0.5 text-right">rᵢ (s)</th>
                                    <th className="py-0.5 text-right">wᵢ</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[#142339] text-slate-200">
                                  {selectedEvent.originTimeAnalysis!.stationResiduals.map((sr, i) => (
                                    <tr key={`${sr.stationId}-${sr.phaseType}-${i}`}>
                                      <td className="py-0.5 text-left text-sky-200">{sr.station}</td>
                                      <td className="py-0.5 text-center">{sr.phaseType}</td>
                                      <td className="py-0.5 text-right">{formatPanamaTime(sr.arrivalTimeUtc)}</td>
                                      <td className="py-0.5 text-right">{sr.travelTimeSec.toFixed(1)}</td>
                                      <td
                                        className={`py-0.5 text-right ${
                                          Math.abs(sr.residualSec) > 1.0 ? 'text-amber-300' : 'text-emerald-300'
                                        }`}
                                      >
                                        {sr.residualSec >= 0 ? `+${sr.residualSec.toFixed(2)}` : sr.residualSec.toFixed(2)}
                                      </td>
                                      <td className="py-0.5 text-right text-slate-400">{sr.weight.toFixed(1)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </details>
                        ) : (
                          (selectedEvent.participatingPhases?.length ?? 0) > 0 && (
                            <details className="rounded-md border border-[#1a2c47] bg-[#081220]/70 px-2 py-1 text-[10px]">
                              <summary className="cursor-pointer font-semibold text-sky-300">
                                Llegadas registradas por estación ({selectedEvent.participatingPhases!.length})
                              </summary>
                              <div className="mt-1 max-h-28 space-y-0.5 overflow-y-auto font-mono text-[9.5px] text-slate-300 tabular-nums">
                                {selectedEvent.participatingPhases!.map((ph, idx) => (
                                  <div key={`${ph.network}.${ph.station}-${ph.phaseType}-${idx}`} className="flex justify-between">
                                    <span className="text-sky-200">
                                      {ph.network}.{ph.station} ({ph.phaseType})
                                    </span>
                                    <span>{formatPanamaTime(ph.arrivalTimeUtc)}</span>
                                  </div>
                                ))}
                              </div>
                            </details>
                          )
                        )}

                        {selectedEvent.geometryWarning && (
                          <div className="rounded border border-amber-500/40 bg-amber-950/25 px-2 py-1 text-[10px] leading-snug text-amber-200">
                            {selectedEvent.geometryWarning}
                          </div>
                        )}

                        {selectedEvent.participatingStations &&
                          selectedEvent.participatingStations.length > 0 && (
                            <div className="rounded border border-[#1a2c47] bg-[#081220]/90 px-2 py-1 text-[10px] text-slate-300">
                              <span className="font-semibold text-emerald-300">Estaciones/Fases: </span>
                              <span className="font-mono">
                                {selectedEvent.participatingStations.join(', ')}
                                {selectedEvent.participatingPhases?.length
                                  ? ` (${selectedEvent.participatingPhases.length} fases P/S)`
                                  : ''}
                              </span>
                            </div>
                          )}

                        {selectedEvent.possibleMatches && selectedEvent.possibleMatches.length > 0 && (
                          <div className="rounded border border-sky-500/25 bg-sky-950/20 px-2 py-1 text-[10px] text-slate-300">
                            <span className="font-semibold text-sky-300">Fuentes consolidadas: </span>
                            {selectedEvent.possibleMatches
                              .map(
                                (m) =>
                                  `${m.source} (${
                                    m.magnitude !== undefined && m.magnitude !== null
                                      ? formatMagnitude(m.magnitude, m.magnitudeType || 'desconocido')
                                      : m.externalId
                                  }, Δ${m.distanceKm} km, Δ${m.originDiffSec}s)`
                              )
                              .join(' · ')}
                          </div>
                        )}

                        {provinceArrivalsLive && (
                          <ProvinceWaveArrivalsCard
                            arrivalState={provinceArrivalsLive}
                            isPropagating={waveControls.playing || waveControls.elapsedSec > 0}
                            compact
                            onExpandTab={() => setDetailTab('ondas')}
                          />
                        )}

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

                        {/* Read-only automatic FDSN waveform verification */}
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() => void handleRunFdsnVerify()}
                            disabled={fdsnChecking}
                            className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                          >
                            <Radio className="h-3 w-3" />
                            <span>{fdsnChecking ? 'FDSN...' : 'Verificar FDSN CU.BCIP'}</span>
                          </button>
                        </div>
                        {fdsnMsg && (
                          <div className="rounded border border-sky-500/30 bg-sky-950/30 p-1.5 text-[10px] text-sky-200">
                            {fdsnMsg}
                          </div>
                        )}
                      </div>
                    )}

                    {/* TAB 2: ONDA S (CIUDAD DE PANAMÁ, TODAS LAS PROVINCIAS Y ESTACIONES) */}
                    {detailTab === 'ondas' && (
                      <div className="space-y-2.5">
                        {provinceArrivalsLive && (
                          <ProvinceWaveArrivalsCard
                            arrivalState={provinceArrivalsLive}
                            isPropagating={waveControls.playing || waveControls.elapsedSec > 0}
                          />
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

                    {/* TAB 3: CORRECCIONES Y REVISIONES AUTOMÁTICAS */}
                    {detailTab === 'correcciones' && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-[11px] font-semibold text-amber-300">
                            Relocalización y Correcciones ({selectedEvent.corrections?.length ?? 0})
                          </h3>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                              selectedEvent.corrections && selectedEvent.corrections.length > 0
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {selectedEvent.corrections && selectedEvent.corrections.length > 0
                              ? `Relocalizado (${selectedEvent.corrections.length})`
                              : 'Ubicación estable'}
                          </span>
                        </div>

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
                            Sin correcciones automáticas posteriores. Solo se emitirán relocalizaciones cuando pasen ondas por más estaciones reales o la agencia publique una actualización oficial.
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
                                  {formatMagnitude(rev.magnitude, rev.magnitudeType)} ·{' '}
                                  {rev.depthKm !== null ? `${rev.depthKm.toFixed(1)} km` : '—'}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {selectedEvent.possibleMatches && selectedEvent.possibleMatches.length > 0 && (
                          <div className="border-t border-[#1e324e] pt-1.5">
                            <div className="mb-1 text-[10px] font-semibold text-sky-300">
                              Boletines secundarios consolidados ({selectedEvent.possibleMatches.length})
                            </div>
                            <div className="space-y-1">
                              {selectedEvent.possibleMatches.map((m) => (
                                <div
                                  key={m.eventId}
                                  className="flex items-center justify-between rounded bg-[#081220] px-2 py-1 text-[10px]"
                                >
                                  <span className="text-slate-200">
                                    {m.source} ({m.externalId})
                                  </span>
                                  <span className="font-mono text-slate-400">
                                    {m.magnitude !== undefined && m.magnitude !== null
                                      ? formatMagnitude(m.magnitude, m.magnitudeType || 'desconocido')
                                      : '—'}{' '}
                                    · Δ{m.distanceKm} km · Δ{m.originDiffSec} s
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* TAB 4: SHAKEMAP MMI */}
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
                  <div className="space-y-2 p-4 text-center text-xs text-slate-400">
                    <p>
                      {events.length === 0
                        ? 'Sin sismos detectados por QuakePa activos. Los boletines de agencias externas están en la pestaña Instituciones.'
                        : 'No hay eventos que coincidan con los filtros activos.'}
                    </p>
                    {events.length === 0 && (
                      <div className="flex justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenSection('institutions')}
                          className="rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"
                        >
                          Ver Instituciones
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenSection('catalog')}
                          className="rounded border border-[#1e324e] bg-[#0d1a2d] px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500/40"
                        >
                          Ver Catálogo
                        </button>
                      </div>
                    )}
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
                            {formatMagnitude(mag, ev.magnitudeType)}
                            {ev.corrections && ev.corrections.length > 0 && (
                              <span className="ml-1.5 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] text-amber-300">
                                Corr. N°{ev.corrections.length}
                              </span>
                            )}
                          </span>
                          <span className="flex items-center gap-1.5 text-[10px] text-slate-400">
                            {evaluateLiveWaveEligibility({
                              event: ev,
                              stations: activeStationsPool,
                              vpKmS: settings.vpKmS,
                              vsKmS: settings.vsKmS,
                            }).eligible && (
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
                  {formatMagnitude(selectedEvent.magnitude, selectedEvent.magnitudeType, { includeScale: true })} —{' '}
                  {selectedEvent.region}
                </h2>
                <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                  Hora Nacional Panamá: {formatPanamaDateTime(selectedEvent.originTimeUtc)} · Profundidad:{' '}
                  {selectedEvent.depthKm !== null ? `${selectedEvent.depthKm.toFixed(1)} km` : 'Desconocida'}
                  {selectedEvent.depthUncertaintyKm !== undefined &&
                  selectedEvent.depthUncertaintyKm !== null
                    ? ` (±${selectedEvent.depthUncertaintyKm.toFixed(1)} km)`
                    : ''}{' '}
                  · {formatCoordLat(selectedEvent.latitude)}, {formatCoordLon(selectedEvent.longitude)}
                  {selectedEvent.quality ? ` · Calidad ${selectedEvent.quality}` : ''}
                  {selectedEvent.rmsSec !== undefined && selectedEvent.rmsSec !== null
                    ? ` · RMS ${selectedEvent.rmsSec.toFixed(2)} s`
                    : ''}
                  {selectedEvent.azimuthalGapDeg !== undefined &&
                  selectedEvent.azimuthalGapDeg !== null
                    ? ` · Brecha ${Math.round(selectedEvent.azimuthalGapDeg)}°`
                    : ''}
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

                {provinceArrivalsLive && (
                  <ProvinceWaveArrivalsCard
                    arrivalState={provinceArrivalsLive}
                    isPropagating={waveControls.playing || waveControls.elapsedSec > 0}
                  />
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
