import { useEffect, useState } from 'react';
import { ArrowRight, Cpu, Play, Radio, RefreshCw, RotateCcw, ShieldX, Trash2 } from 'lucide-react';
import { isExternalReferenceStation } from '../lib/geoPanama';
import {
  estimateMagnitude,
  runProgressiveRelocationPasses,
} from '../lib/seismicProcessing';
import { formatPanamaDateTime } from '../lib/timePanama';
import type {
  DetectionResult,
  DiscardAccuracyMetrics,
  DiscardedEventRecord,
  DiscardedEventRuleCode,
  EarlyCandidateEvent,
  HypocenterSolution,
  MagnitudeEstimate,
  PhaseAssociationResult,
  PhasePick,
  PipelineLatencyMetrics,
  SeedLinkConnectionState,
  SeedLinkStationTelemetry,
  SeismicEvent,
  SeismicStation,
} from '../types/seismic';

const DISCARD_RULE_META: Record<DiscardedEventRuleCode, { label: string; cls: string }> = {
  no_agency_publication_timeout: {
    label: 'Sin agencia (5/10 min)',
    cls: 'border-rose-500/40 bg-rose-500/20 text-rose-200',
  },
  high_rms_or_uncertainty: {
    label: 'RMS / Incert. alta',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  },
  silent_nearby_stations: {
    label: 'Estaciones mudas',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  p_only_no_s_timeout: {
    label: 'Solo P (sin S)',
    cls: 'border-orange-500/40 bg-orange-500/15 text-orange-300',
  },
  unconfirmed_low_station_ttl: {
    label: 'Sin confirmación',
    cls: 'border-slate-500/40 bg-slate-600/25 text-slate-300',
  },
  manual: {
    label: 'Manual',
    cls: 'border-purple-500/40 bg-purple-500/15 text-purple-300',
  },
};

const SL_STATE_META: Record<SeedLinkConnectionState, { label: string; cls: string }> = {
  conectada: {
    label: 'Conectada',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  datos_retrasados: {
    label: 'Datos retrasados',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  sin_datos_recientes: {
    label: 'Sin datos recientes',
    cls: 'border-slate-500/40 bg-slate-700/30 text-slate-300',
  },
  desconectada: {
    label: 'Desconectada',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  },
};

interface SeismicProcessingViewProps {
  events: SeismicEvent[];
  stations: SeismicStation[];
  vpKmS: number;
  vsKmS: number;
  staLtaThreshold?: number;
  detections: DetectionResult[];
  picks: PhasePick[];
  earlyCandidates?: EarlyCandidateEvent[];
  discardedEvents?: DiscardedEventRecord[];
  discardMetrics?: DiscardAccuracyMetrics | null;
  latencyMetrics?: PipelineLatencyMetrics | null;
  onRecordDetections: (d: DetectionResult[], p: PhasePick[]) => void;
  onRestoreDiscardedEvent?: (eventId: string) => Promise<void> | void;
  onManualDiscardEvent?: (eventId: string) => Promise<void> | void;
  onLogActivity: (msg: string, level?: 'info' | 'success' | 'warning' | 'error') => void;
}

export function SeismicProcessingView({
  events,
  stations,
  vpKmS,
  vsKmS,
  staLtaThreshold = 7.0,
  detections,
  picks,
  earlyCandidates = [],
  discardedEvents = [],
  discardMetrics = null,
  latencyMetrics = null,
  onRecordDetections,
  onRestoreDiscardedEvent,
  onManualDiscardEvent,
  onLogActivity,
}: SeismicProcessingViewProps) {
  const [targetStation, setTargetStation] = useState<string>('CU.BCIP');
  const [selectedEventId, setSelectedEventId] = useState<string>(events[0]?.internalId || '');
  const effectiveSelectedEventId = events.some((e) => e.internalId === selectedEventId)
    ? selectedEventId
    : events[0]?.internalId || '';
  const [loadingFdsn, setLoadingFdsn] = useState(false);
  const [busyDiscardId, setBusyDiscardId] = useState<string | null>(null);
  const [fdsnFeedback, setFdsnFeedback] = useState<string | null>(null);
  const [association, setAssociation] = useState<PhaseAssociationResult | null>(null);
  const [solutions, setSolutions] = useState<HypocenterSolution[]>([]);
  const [magnitudeEst, setMagnitudeEst] = useState<MagnitudeEstimate | null>(null);
  const [seedlinkSnapshot, setSeedlinkSnapshot] = useState<SeedLinkStationTelemetry[]>([]);
  const [rsStatus, setRsStatus] = useState<{
    udpPort: number;
    udpListening: boolean;
    udpBindError: string | null;
    httpEndpoint: string;
    customSeedLinkNodes: Array<{
      stationId: string;
      host: string;
      port: number;
      location: string;
      channel: string;
    }>;
  } | null>(null);
  const [rsStationCode, setRsStationCode] = useState('R0B80');
  const [rsHost, setRsHost] = useState('');
  const [rsPort, setRsPort] = useState('18000');
  const [rsChannel, setRsChannel] = useState('EHZ');
  const [rsConnectFeedback, setRsConnectFeedback] = useState<string | null>(null);
  const [rsSubmitting, setRsSubmitting] = useState(false);

  const loadRsStatus = async () => {
    try {
      const r = await fetch('/api/raspberry/status');
      if (r.ok) {
        const data = await r.json();
        setRsStatus(data);
      }
    } catch {
      // ignore transient network check
    }
  };

  useEffect(() => {
    void loadRsStatus();
  }, []);

  useEffect(() => {
    const fromStations = stations
      .filter((s) => !isExternalReferenceStation(s))
      .map((s) => s.seedlink)
      .filter((t): t is SeedLinkStationTelemetry => Boolean(t));
    if (fromStations.length > 0) {
      setSeedlinkSnapshot(fromStations);
      return;
    }
    let active = true;
    void fetch('/api/seedlink/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { stations?: SeedLinkStationTelemetry[] } | null) => {
        if (active && data?.stations?.length) {
          setSeedlinkSnapshot(
            data.stations.filter((t) => !isExternalReferenceStation({ network: t.network }))
          );
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [stations]);

  const handleConnectCustomSeedLink = async () => {
    setRsSubmitting(true);
    setRsConnectFeedback(null);
    try {
      const resp = await fetch('/api/seedlink/custom', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          host: rsHost.trim(),
          port: Number(rsPort) || 18000,
          network: 'AM',
          station: rsStationCode.trim().toUpperCase(),
          location: '00',
          channel: rsChannel.trim().toUpperCase() || 'EHZ',
        }),
      });
      const json = (await resp.json()) as {
        error?: string;
        node?: { stationId: string; host: string; port: number };
        status?: typeof rsStatus;
      };
      if (!resp.ok) throw new Error(json.error || `Error HTTP ${resp.status}`);
      if (json.status) setRsStatus(json.status);
      setRsConnectFeedback(
        `Nodo TCP ${json.node?.stationId} registrado hacia ${json.node?.host}:${json.node?.port}. El estado real pasará a Conectada al recibir frames MiniSEED.`
      );
      onLogActivity(`SeedLink local configurado para ${json.node?.stationId} (${json.node?.host}:${json.node?.port}).`, 'info');
    } catch (err) {
      setRsConnectFeedback(err instanceof Error ? err.message : 'Error conectando nodo SeedLink');
    } finally {
      setRsSubmitting(false);
    }
  };

  const handleRemoveCustomSeedLink = async (stationId: string) => {
    try {
      const resp = await fetch(`/api/seedlink/custom/${encodeURIComponent(stationId)}`, {
        method: 'DELETE',
      });
      const json = (await resp.json()) as { error?: string; status?: typeof rsStatus };
      if (!resp.ok) {
        throw new Error(json.error || `Error HTTP ${resp.status}`);
      }
      if (json.status) setRsStatus(json.status);
      onLogActivity(`Nodo SeedLink personalizado ${stationId} desconectado.`, 'info');
    } catch (err) {
      setRsConnectFeedback(
        err instanceof Error ? err.message : `Error desconectando nodo ${stationId}.`
      );
    }
  };

  const handleAnalyzeRealFdsn = async () => {
    setLoadingFdsn(true);
    setFdsnFeedback(null);
    const [network, station] = targetStation.split('.');
    const channel = network === 'CU' ? 'BHZ' : network === 'AM' ? 'EHZ' : 'HHZ';

    const refEvent = events.find((e) => e.internalId === effectiveSelectedEventId) || events[0];
    const rawCenterMs = refEvent ? new Date(refEvent.originTimeUtc).getTime() : NaN;
    const centerMs = Number.isFinite(rawCenterMs) ? rawCenterMs : Date.now() - 40 * 60_000;
    const startIso = new Date(centerMs - 30_000).toISOString();
    const endIso = new Date(centerMs + 120_000).toISOString();

    try {
      const resp = await fetch('/api/processing/fdsn-analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network, station, channel, startIso, endIso }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
        detections?: DetectionResult[];
        picks?: PhasePick[];
      };
      if (!resp.ok) {
        throw new Error(json.error || `Error HTTP ${resp.status}`);
      }
      setFdsnFeedback(json.message || 'Análisis completado.');
      if (json.detections && json.picks) {
        onRecordDetections(json.detections, json.picks);
      }
      onLogActivity(
        `Procesamiento FDSN Dataselect (${targetStation}): ${json.message || 'completado'}`,
        json.detections && json.detections.length > 0 ? 'success' : 'info'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error ejecutando análisis FDSN Dataselect';
      setFdsnFeedback(msg);
      onLogActivity(`Error en procesamiento instrumental: ${msg}`, 'error');
    } finally {
      setLoadingFdsn(false);
    }
  };

  const handleRunInversionPipeline = () => {
    const refEvent = events.find((e) => e.internalId === effectiveSelectedEventId) || events[0];
    if (!refEvent || stations.length < 3) {
      setFdsnFeedback('Se requiere un evento de referencia y al menos 3 estaciones registradas para la inversión demostrativa.');
      return;
    }

    // Progressive relocation across ALL active (non-ended) stations with deduplication of identical/no-op passes.
    // Online/delayed stations are prioritized first, followed by remaining active catalog stations.
    const result = runProgressiveRelocationPasses({
      refEvent,
      stations,
      vpKmS,
      vsKmS,
      minInitialStations: 3,
      onlyMaterialChanges: true,
    });

    if (result.orderedStations.length < 3 || result.solutions.length === 0) {
      setFdsnFeedback(
        'Se requieren al menos 3 estaciones activas (sin fecha de cierre) para iniciar la localización y las relocalizaciones progresivas.'
      );
      return;
    }

    setAssociation(result.finalAssociation);
    setSolutions(result.solutions);

    // Magnitude check: explicitly demonstrate calibrated vs uncalibrated refusal
    const magCheck = estimateMagnitude([], 'ML', false);
    setMagnitudeEst(magCheck);

    onRecordDetections([], result.generatedPicks);
    const initialStaCount = result.initialAssociation?.stationCount ?? 3;
    const finalStaCount = result.finalAssociation?.stationCount ?? result.orderedStations.length;
    onLogActivity(
      `Pipeline sismológico ejecutado: ${initialStaCount}→${finalStaCount} estaciones activas (${result.onlineStationCount} en línea/retrasadas), ${result.solutions.length} versiones significativas (omitidas pasadas idénticas).`,
      'success'
    );
  };

  return (
    <div className="space-y-4 p-4">
      <div>
        <h1 className="text-lg font-bold text-white">Procesamiento Sismológico Continuo</h1>
        <p className="text-xs text-slate-400">
          Adquisición continua en tiempo real por SeedLink TCP (MiniSEED) y Raspberry Shake CAPS WebSocket (&lt;2.5 s, 100 Hz) + detección automática STA/LTA en búfer circular, picado P/S, asociación multi-estación, localización hipocentral, magnitud ML y relocalización versionada (con FDSN Dataselect como recuperación).
        </p>
      </div>

      {/* Instrumental Pipeline Architecture Ribbon */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
        <div className="mb-2 text-xs font-semibold text-slate-200">
          Arquitectura Instrumental de Tiempo Real Continuo
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {[
            'SeedLink / RS CAPS (MiniSEED)',
            'Búfer circular continuo',
            'STA/LTA causal',
            'Picado fases (P / S)',
            'Asociación multi-estación',
            'Localización hipocentral',
            'Magnitud ML (Wood-Anderson)',
            'Relocalización + SSE',
            'FDSN (Recuperación)',
          ].map((stage, idx, arr) => (
            <div key={stage} className="flex items-center gap-1.5">
              <span className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-200">
                {stage}
              </span>
              {idx < arr.length - 1 && <ArrowRight className="h-3 w-3 text-sky-400" />}
            </div>
          ))}
        </div>
      </div>

      {/* Real-time SeedLink Telemetry Table */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Radio className="h-4 w-4 text-emerald-400" />
            <span>Flujo Continuo En Tiempo Real (SeedLink EarthScope + Raspberry Shake CAPS WebSocket)</span>
          </div>
          <span className="text-[11px] text-slate-400">
            Estaciones nacionales visibles en Azuero/Los Santos (AM.R038E, AM.RE9F3), Panamá y Chiriquí (&lt;2.5 s); las señales regionales externas apoyan la inversión en segundo plano.
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="border-b border-[#1e324e] text-slate-400">
              <tr>
                <th className="py-1.5 pr-3">Estación.Canal</th>
                <th className="py-1.5 pr-3">Estado real flujo</th>
                <th className="py-1.5 pr-3">Última señal recibida</th>
                <th className="py-1.5 pr-3">Latencia</th>
                <th className="py-1.5 pr-3">Paquetes MiniSEED</th>
                <th className="py-1.5 pr-3">Muestras</th>
                <th className="py-1.5">Muestreo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172840]">
              {seedlinkSnapshot.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-4 text-center text-slate-500">
                    Esperando telemetría de conexión SeedLink desde el servidor...
                  </td>
                </tr>
              ) : (
                seedlinkSnapshot.map((tel) => {
                  const st = SL_STATE_META[tel.state];
                  return (
                    <tr key={tel.stationId}>
                      <td className="py-1.5 pr-3 font-mono font-semibold text-white">
                        {tel.network}.{tel.station}.{tel.location || '--'}.{tel.channel}
                      </td>
                      <td className="py-1.5 pr-3">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${st.cls}`}>
                          {st.label}
                        </span>
                        {tel.protocol && (
                          <span className="ml-1.5 rounded border border-[#243b5c] bg-[#081220] px-1 py-0.5 text-[9.5px] text-slate-300">
                            {tel.protocol}
                          </span>
                        )}
                        {tel.usingFdsnFallback && (
                          <span className="ml-1.5 rounded border border-amber-500/35 bg-amber-500/10 px-1 py-0.5 text-[9.5px] text-amber-300">
                            FDSN Recup.
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-sky-300 tabular-nums">
                        {tel.lastSampleAtUtc
                          ? formatPanamaDateTime(tel.lastSampleAtUtc)
                          : tel.lastPacketAtUtc
                          ? formatPanamaDateTime(tel.lastPacketAtUtc)
                          : '—'}
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-slate-300 tabular-nums">
                        {tel.latencySec !== null ? `${tel.latencySec.toFixed(1)} s` : '—'}
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-slate-200 tabular-nums">
                        {tel.packetsReceived}
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-slate-200 tabular-nums">
                        {tel.samplesReceived}
                      </td>
                      <td className="py-1.5 font-mono text-slate-300 tabular-nums">
                        {tel.sampleRateHz ? `${tel.sampleRateHz} Hz` : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Raspberry Shake Sub-second (0.5-1s) Direct Ingest Panel */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-white">
            Ingesta Raspberry Shake en Cadencia 0.25–1.0 s (DataCast UDP / HTTP y SeedLink Local)
          </div>
          <span className="font-mono text-[10.5px] text-sky-300">
            {rsStatus?.udpListening
              ? `UDP :${rsStatus.udpPort} escuchando · POST ${rsStatus.httpEndpoint}`
              : `POST ${rsStatus?.httpEndpoint || '/api/raspberry/datacast'} · UDP :${rsStatus?.udpPort || 8800}`}
          </span>
        </div>
        <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
          Las estaciones públicas de <code className="text-slate-200">data.raspberryshake.org</code> en <strong className="text-slate-200">Azuero/Los Santos (AM.R038E, AM.RE9F3), Panamá (AM.R0B80, AM.R9B15, AM.SA041) y Chiriquí (AM.S9BF0, AM.RFA73, AM.R2DC8, AM.SDE9D)</strong> ya transmiten en vivo por <strong className="text-slate-200">CAPS WebSocket (&lt;2.5 s, 100 Hz)</strong>. Adicionalmente puedes recibir <strong className="text-slate-200">DataCast UDP (:8800 / POST /api/raspberry/datacast)</strong> o conectar un nodo <strong className="text-slate-200">SeedLink TCP (:18000)</strong> propio en red local/túnel (FDSN Dataselect de RS archiva con ~30 min y WWS 16022 quedó detenido en abril 2026).
        </p>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-5">
          <input
            type="text"
            aria-label="Código Raspberry Shake"
            placeholder="Estación (ej. R0B80)"
            value={rsStationCode}
            onChange={(e) => setRsStationCode(e.target.value)}
            className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 font-mono text-slate-100"
          />
          <input
            type="text"
            aria-label="Host o IP SeedLink"
            placeholder="Host / IP SeedLink local o túnel"
            value={rsHost}
            onChange={(e) => setRsHost(e.target.value)}
            className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 font-mono text-slate-100 sm:col-span-2"
          />
          <input
            type="number"
            aria-label="Puerto SeedLink"
            placeholder="18000"
            value={rsPort}
            onChange={(e) => setRsPort(e.target.value)}
            className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 font-mono text-slate-100"
          />
          <div className="flex gap-1.5">
            <input
              type="text"
              aria-label="Canal Raspberry Shake"
              placeholder="EHZ"
              value={rsChannel}
              onChange={(e) => setRsChannel(e.target.value)}
              className="w-16 rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 font-mono text-slate-100"
            />
            <button
              type="button"
              onClick={handleConnectCustomSeedLink}
              disabled={rsSubmitting || !rsHost.trim() || !rsStationCode.trim()}
              className="flex-1 rounded bg-sky-600 px-2.5 py-1.5 font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {rsSubmitting ? '...' : 'Conectar TCP'}
            </button>
          </div>
        </div>
        {rsConnectFeedback && (
          <div className="mt-2 rounded border border-[#243b5c] bg-[#081220] p-2 text-[11px] text-slate-200">
            {rsConnectFeedback}
          </div>
        )}
        {rsStatus?.customSeedLinkNodes && rsStatus.customSeedLinkNodes.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {rsStatus.customSeedLinkNodes.map((n) => (
              <div
                key={n.stationId}
                className="flex items-center gap-2 rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-[10.5px] text-slate-200"
              >
                <span>
                  {n.stationId}.{n.channel} ({n.host}:{n.port})
                </span>
                <button
                  type="button"
                  onClick={() => handleRemoveCustomSeedLink(n.stationId)}
                  className="text-rose-400 hover:text-rose-300"
                >
                  Desconectar
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Controls */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-white">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-sky-400" />
              <span>1. Análisis / Recuperación bajo demanda FDSN Dataselect (MiniSEED)</span>
            </div>
            <span
              data-testid="processing-stalta-threshold"
              className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-300 tabular-nums"
            >
              Umbral STA/LTA activo: {staLtaThreshold.toFixed(1)}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Además del flujo continuo SeedLink automático, permite consultar ventanas históricas o de recuperación MiniSEED desde EarthScope o archivo Raspberry Shake (≥30 min) y ejecutar STA/LTA (STA=1.0s, LTA=15.0s, umbral activo={staLtaThreshold.toFixed(1)}).
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="proc-sta" className="block text-[11px] text-slate-400">
                Estación con Dataselect público
              </label>
              <select
                id="proc-sta"
                value={targetStation}
                onChange={(e) => setTargetStation(e.target.value)}
                className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-slate-100"
              >
                <option value="CU.BCIP">CU.BCIP — Isla Barro Colorado (BHZ · EarthScope)</option>
                <option value="PA.BRU2">PA.BRU2 — Volcán Barú, ChiriNet (HHZ · EarthScope)</option>
                <option value="AM.R9B15">AM.R9B15 — Raspberry Shake Panamá (EHZ · Archivo RS)</option>
                <option value="AM.R0B80">AM.R0B80 — Raspberry Shake Panamá (EHZ · Archivo RS)</option>
                <option value="AM.R038E">AM.R038E — Raspberry Shake Los Santos (EHZ · Archivo RS)</option>
              </select>
            </div>
            <div>
              <label htmlFor="proc-ev" className="block text-[11px] text-slate-400">
                Ventana temporal según evento
              </label>
              <select
                id="proc-ev"
                value={effectiveSelectedEventId}
                onChange={(e) => setSelectedEventId(e.target.value)}
                className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-slate-100"
              >
                {events.slice(0, 20).map((e) => (
                  <option key={e.internalId} value={e.internalId}>
                    M{e.magnitude ?? '—'} · {e.province} ({formatPanamaDateTime(e.originTimeUtc)})
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleAnalyzeRealFdsn}
              disabled={loadingFdsn}
              className="flex items-center gap-1.5 rounded bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingFdsn ? 'animate-spin' : ''}`} />
              <span>{loadingFdsn ? 'Consultando MiniSEED...' : 'Ejecutar STA/LTA en FDSN'}</span>
            </button>
            <button
              type="button"
              onClick={handleRunInversionPipeline}
              className="flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/25"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Evaluar Asociación + Localización + Relocalización</span>
            </button>
          </div>
          {fdsnFeedback && (
            <div className="mt-3 rounded border border-[#243b5c] bg-[#081220] p-2.5 text-[11px] text-slate-200">
              {fdsnFeedback}
            </div>
          )}
        </div>

        {/* Summary of Hypocenter Location & Magnitude Modules */}
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <div className="font-semibold text-white">
            2. Localización Hipocentral, Relocalización y Determinación de Magnitud
          </div>
          {(() => {
            const liveComputed = events.filter(
              (e) =>
                !e.isSimulated &&
                (e.classification === 'calculado' ||
                  e.reconciledFromId?.startsWith('qp-live-') ||
                  e.source.includes('SeedLink'))
            );
            return (
              <div className="mt-2 space-y-2">
                {liveComputed.length > 0 && (
                  <div className="space-y-1.5 rounded border border-emerald-500/30 bg-emerald-950/15 p-2.5">
                    <div className="text-[11px] font-semibold text-emerald-300">
                      Soluciones automáticas en vivo desde SeedLink / FDSN ({liveComputed.length})
                    </div>
                    {liveComputed.slice(0, 3).map((ev) => (
                      <div key={ev.internalId} className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[10.5px]">
                        <div className="flex flex-wrap items-center justify-between gap-1 font-semibold text-white">
                          <span>
                            M {ev.magnitude !== null ? ev.magnitude.toFixed(1) : '—'}
                            {ev.magnitudeUncertainty !== undefined && ev.magnitudeUncertainty !== null
                              ? ` (±${ev.magnitudeUncertainty.toFixed(1)})`
                              : ''}{' '}
                            · {ev.province}
                          </span>
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[9.5px] text-amber-300">
                            {ev.status}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-slate-300 tabular-nums">
                          {ev.latitude.toFixed(4)}, {ev.longitude.toFixed(4)} · Prof.{' '}
                          {ev.depthKm !== null ? `${ev.depthKm.toFixed(1)} km` : '—'}
                          {ev.uncertaintyKm !== undefined && ev.uncertaintyKm !== null
                            ? ` · Incert. ±${ev.uncertaintyKm.toFixed(1)} km H${
                                ev.depthUncertaintyKm !== undefined && ev.depthUncertaintyKm !== null
                                  ? ` / ±${ev.depthUncertaintyKm.toFixed(1)} km Z`
                                  : ''
                              }`
                            : ''}
                          {ev.quality ? ` · Calidad ${ev.quality}` : ''}
                          {ev.rmsSec !== undefined && ev.rmsSec !== null ? ` · RMS ${ev.rmsSec.toFixed(2)}s` : ''}
                          {ev.azimuthalGapDeg !== undefined && ev.azimuthalGapDeg !== null
                            ? ` · Brecha ${Math.round(ev.azimuthalGapDeg)}° (${ev.quadrantsCovered ?? '?'}/4)`
                            : ''}
                          {' · '}Versiones conservadas: {ev.revisions.length}
                        </div>
                        {ev.geometryWarning && (
                          <div className="mt-1 rounded border border-amber-500/35 bg-amber-950/20 px-2 py-1 text-[10px] text-amber-200">
                            {ev.geometryWarning}
                          </div>
                        )}
                        {ev.participatingStations && ev.participatingStations.length > 0 && (
                          <div className="mt-1 text-[10px] text-slate-400">
                            Estaciones ({ev.participatingStations.length}): {ev.participatingStations.join(', ')}
                            {ev.participatingPhases?.length ? ` · ${ev.participatingPhases.length} fases P/S` : ''}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {solutions.length === 0 ? (
                  liveComputed.length === 0 && (
                    <p className="text-[11px] text-slate-400">
                      Sin eventos multiestación localizados automáticamente en esta sesión todavía. Las detecciones individuales STA/LTA nunca declaran un terremoto confirmado sin ≥ 3 estaciones compatibles; también puedes ejecutar una evaluación manual o análisis FDSN.
                    </p>
                  )
                ) : (
                  <>
                    {association && (
                      <div className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px]">
                        <span className="font-semibold text-sky-300">Asociación de fases: </span>
                        <span className="text-slate-200">{association.uncertaintyNote}</span>
                      </div>
                    )}
                    <div className="flex items-center justify-between text-[10.5px] text-slate-300">
                      <span className="font-semibold text-emerald-300">
                        Versiones significativas generadas: {solutions.length} (cambios reales sin repeticiones idénticas)
                      </span>
                    </div>
                    <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                      {solutions.map((sol) => (
                        <div
                          key={sol.version}
                          className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px]"
                        >
                          <div className="flex items-center justify-between font-semibold text-white">
                            <span>
                              Versión {sol.version} · {sol.status}
                            </span>
                            <span className="font-mono text-emerald-400">Calidad {sol.quality}</span>
                          </div>
                          <div className="mt-1 grid grid-cols-2 gap-1 font-mono text-[10px] text-slate-300 tabular-nums">
                            <div>Epicentro: {sol.latitude.toFixed(4)}, {sol.longitude.toFixed(4)}</div>
                            <div>
                              Profundidad: {sol.depthKm.toFixed(1)} km
                              {sol.depthUncertaintyKm !== undefined ? ` (±${sol.depthUncertaintyKm} km)` : ''}
                              {sol.depthConstrained ? ' [restringida]' : ''}
                            </div>
                            <div>Estaciones: {sol.stationCount} · Fases: {sol.phaseCount}</div>
                            <div>
                              RMS: {sol.rmsSec} s · Incert.: ±{sol.uncertaintyKm} km H
                            </div>
                            {sol.azimuthalGapDeg !== undefined && (
                              <div className="col-span-2 text-sky-300">
                                Brecha azimutal: {sol.azimuthalGapDeg}° · Cuadrantes:{' '}
                                {sol.quadrantsCovered ?? '?'}/4
                                {sol.minStationDistKm !== undefined ? ` · Δmin: ${sol.minStationDistKm} km` : ''}
                              </div>
                            )}
                            {sol.geometryWarning && (
                              <div className="col-span-2 rounded border border-amber-500/35 bg-amber-950/20 px-1.5 py-0.5 text-amber-200">
                                {sol.geometryWarning}
                              </div>
                            )}
                            {sol.deltaFromPreviousKm !== undefined && (
                              <div className="col-span-2 text-amber-300">
                                Relocalización Δ epicentro: {sol.deltaFromPreviousKm} km · Δ profundidad:{' '}
                                {sol.deltaDepthKm} km
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    {solutions[solutions.length - 1]?.originTimeAnalysis && (() => {
                      const ota = solutions[solutions.length - 1].originTimeAnalysis!;
                      return (
                        <div className="space-y-1.5 rounded border border-sky-500/35 bg-[#071222] p-2.5 text-[10.5px]">
                          <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="font-semibold text-sky-300">
                              Análisis de Hora de Origen (OT): {ota.methodLabel}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold ${
                                ota.confirmed
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                                  : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                              }`}
                            >
                              {ota.confirmed ? 'OT Confirmada' : 'OT Preliminar (datos insuf.)'}
                            </span>
                          </div>
                          {ota.insufficientDataReason && (
                            <p className="text-[10px] text-amber-200">{ota.insufficientDataReason}</p>
                          )}
                          <div className="grid grid-cols-1 gap-1 font-mono text-[10px] text-slate-200 sm:grid-cols-2 tabular-nums">
                            <div>OT inicial (prom. pond.): {formatPanamaDateTime(ota.initialWeightedOriginUtc)}</div>
                            <div className="text-emerald-300">
                              OT refinada (mín. cuad.): {formatPanamaDateTime(ota.refinedOriginUtc)}
                            </div>
                            <div>
                              RMS residuos: {ota.rmsResidualSec.toFixed(3)} s · {ota.iterations} iter.
                            </div>
                            <div>
                              Pesos: {ota.uniformWeightsUsed ? 'uniformes wᵢ=1.0 aplicados' : 'ponderados por calidad'}
                            </div>
                          </div>
                          {ota.stationResiduals.length > 0 && (
                            <div className="overflow-x-auto">
                              <table className="mt-1 w-full border-collapse font-mono text-[9.5px] tabular-nums">
                                <thead className="text-slate-400">
                                  <tr className="border-b border-[#1e324e]">
                                    <th className="py-0.5 text-left">Estación</th>
                                    <th className="py-0.5 text-center">Fase</th>
                                    <th className="py-0.5 text-right">Llegada tᵢ</th>
                                    <th className="py-0.5 text-right">Recepción QP</th>
                                    <th className="py-0.5 text-right">Tᵢ (s)</th>
                                    <th className="py-0.5 text-right">T₀ᵢ</th>
                                    <th className="py-0.5 text-right">rᵢ (s)</th>
                                    <th className="py-0.5 text-right">wᵢ</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-[#142339] text-slate-200">
                                  {ota.stationResiduals.map((sr, i) => (
                                    <tr key={`${sr.stationId}-${sr.phaseType}-${i}`}>
                                      <td className="py-0.5 text-left text-sky-200">{sr.stationId}</td>
                                      <td className="py-0.5 text-center">{sr.phaseType}</td>
                                      <td className="py-0.5 text-right">{formatPanamaDateTime(sr.arrivalTimeUtc)}</td>
                                      <td className="py-0.5 text-right text-slate-400">
                                        {sr.packetArrivalUtc ? formatPanamaDateTime(sr.packetArrivalUtc) : '—'}
                                      </td>
                                      <td className="py-0.5 text-right">{sr.travelTimeSec.toFixed(2)}</td>
                                      <td className="py-0.5 text-right text-slate-300">
                                        {formatPanamaDateTime(sr.individualOriginUtc)}
                                      </td>
                                      <td
                                        className={`py-0.5 text-right ${
                                          Math.abs(sr.residualSec) > 1.0 ? 'text-amber-300' : 'text-emerald-300'
                                        }`}
                                      >
                                        {sr.residualSec >= 0 ? `+${sr.residualSec.toFixed(3)}` : sr.residualSec.toFixed(3)}
                                      </td>
                                      <td className="py-0.5 text-right text-slate-400">{sr.weight.toFixed(2)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })()}
                    {magnitudeEst && (
                      <div className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px]">
                        <div className="font-semibold text-slate-200">
                          Determinación de magnitud ({magnitudeEst.method})
                        </div>
                        <div className="mt-0.5 text-slate-400">{magnitudeEst.note}</div>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Progressive Early Candidate Pipeline & Honest Stage Latency Telemetry */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-white">
              3. Evaluación Progresiva (2 Estaciones → Clúster Validado → Preliminar)
            </h2>
            <span className="font-mono text-[10.5px] text-slate-400">
              {earlyCandidates.length} reg.
            </span>
          </div>
          {earlyCandidates.length === 0 ? (
            <p className="mt-2 text-[11px] text-slate-400">
              Sin candidatos tempranos activos en esta sesión. Las detecciones individuales (Estado A) no generan candidatos hasta confirmar compatibilidad física P/S entre al menos 2 estaciones (Estado B: EN EVALUACIÓN).
            </p>
          ) : (
            <div className="mt-2 max-h-56 space-y-2 overflow-y-auto">
              {earlyCandidates.slice(0, 5).map((cand) => (
                <div
                  key={cand.candidateId}
                  className="rounded border border-[#1e324e] bg-[#081220] p-2.5 text-[11px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-mono font-bold text-white">
                      {cand.stations.join(' + ')}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        cand.stage === 'en_evaluacion'
                          ? 'bg-amber-500/20 text-amber-300'
                          : cand.stage === 'revisado'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : cand.stage === 'descartado'
                          ? 'bg-slate-600/30 text-slate-400'
                          : 'bg-sky-500/20 text-sky-300'
                      }`}
                    >
                      {cand.status}
                    </span>
                  </div>
                  <div className="mt-1 text-[10.5px] text-slate-300">
                    {cand.compatibilitySummary.notes}
                  </div>
                  {cand.updatesHistory.length > 0 && (
                    <ul className="mt-1.5 space-y-0.5 border-t border-[#172840] pt-1 font-mono text-[10px] text-slate-400">
                      {cand.updatesHistory.slice(-4).map((u, idx) => (
                        <li key={idx}>
                          [{formatPanamaDateTime(u.timestampUtc)}] ({u.stationCount} est · {u.phaseCount} fases) {u.summary}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold text-white">
              4. Telemetría Real de Latencia por Etapa (UTC)
            </h2>
            <span className="font-mono text-[10px] text-slate-400">Sin marcas ficticias</span>
          </div>
          {(() => {
            const lm = latencyMetrics || earlyCandidates[0]?.latencyMetrics || null;
            const fmtMs = (v: number | null | undefined) =>
              typeof v === 'number' && Number.isFinite(v)
                ? v >= 1000
                  ? `${(v / 1000).toFixed(2)} s (${v} ms)`
                  : `${v} ms`
                : 'N/D';
            if (!lm) {
              return (
                <p className="mt-2 text-[11px] text-slate-400">
                  Pendiente de disparo STA/LTA en tiempo real para medir tiempos de adquisición, procesamiento, comunicación y asociación.
                </p>
              );
            }
            return (
              <div className="mt-2 space-y-2 text-[11px]">
                <dl className="grid grid-cols-2 gap-1.5 rounded border border-[#1e324e] bg-[#081220] p-2.5 font-mono text-[10.5px] tabular-nums">
                  <dt className="text-slate-400">Latencia de adquisición (dato→paquete):</dt>
                  <dd className="text-right text-sky-300">{fmtMs(lm.acquisitionLatencyMs)}</dd>
                  <dt className="text-slate-400">Latencia de procesamiento STA/LTA:</dt>
                  <dd className="text-right text-emerald-300">{fmtMs(lm.processingLatencyMs)}</dd>
                  <dt className="text-slate-400">Latencia de comunicación al motor:</dt>
                  <dd className="text-right text-emerald-300">{fmtMs(lm.communicationLatencyMs)}</dd>
                  <dt className="text-slate-400">Latencia de asociación:</dt>
                  <dd className="text-right text-amber-300">{fmtMs(lm.associationLatencyMs)}</dd>
                  <dt className="text-slate-300 font-semibold">Total hasta candidato temprano:</dt>
                  <dd className="text-right font-bold text-amber-200">{fmtMs(lm.totalLatencyToCandidateMs)}</dd>
                  <dt className="text-slate-300 font-semibold">Total hasta solución preliminar:</dt>
                  <dd className="text-right font-bold text-white">{fmtMs(lm.totalLatencyToPreliminaryMs)}</dd>
                </dl>
                {lm.measurementNotes && (
                  <p className="text-[10px] text-slate-400">{lm.measurementNotes}</p>
                )}
              </div>
            );
          })()}
        </div>
      </div>

      {/* Section 5: Automatic Discard Eliminated / Manual Archive Only */}
      <div className="rounded-lg border border-emerald-500/30 bg-[#0c1728] p-3.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldX className="h-4 w-4 text-emerald-400" />
            <h2 className="font-semibold text-white">
              5. Descarte Automático Eliminado · Detecciones Propias de QuakePa (QP)
            </h2>
          </div>
          <span className="font-mono text-[10.5px] text-emerald-300">
            Sin descarte automático · {discardedEvents.length} en archivo manual
          </span>
        </div>
        <p className="mt-1.5 text-[11px] text-slate-300">
          El sistema de descarte automático fue <strong className="text-emerald-300">eliminado por completo</strong>. Ninguna detección propia de QuakePa (<span className="font-mono text-sky-300">qp-live-*</span>) se borra por tiempo de espera ni por falta de publicación de EMSC, USGS o GEOFON. Solo el operador puede archivar o restaurar eventos manualmente.
        </p>
        <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-4 text-[10.5px]">
          <div className="rounded border border-sky-500/30 bg-[#081220] px-2.5 py-1.5 text-slate-300">
            <span className="font-semibold text-sky-200">BetterAnalysis + Sensibilidad:</span>{' '}
            3 bandas IIR O(1) con línea base congelada y normalización instrumental (<span className="font-mono">WaveformTransformator</span>).
          </div>
          <div className="rounded border border-sky-500/30 bg-[#081220] px-2.5 py-1.5 text-slate-300">
            <span className="font-semibold text-sky-200">Guardia de Ruido por Estación:</span>{' '}
            Suprime sensores aislados con ≥5 disparos débiles o ≥4 micro-pulsos cortos (≤2.2 s) en 5 min sin vecinas (<span className="font-mono">station.disabled</span>).
          </div>
          <div className="rounded border border-sky-500/30 bg-[#081220] px-2.5 py-1.5 text-slate-300">
            <span className="font-semibold text-sky-200">ClusterAnalysis + MIN_RATIO:</span>{' '}
            Exclusión P/S de sismos previos (<span className="font-mono">Intensity ≥3</span>), pico ≥10–11, velocidad por pares y <span className="font-mono">deltaP</span> IQR.
          </div>
          <div className="rounded border border-sky-500/30 bg-[#081220] px-2.5 py-1.5 text-slate-300">
            <span className="font-semibold text-sky-200">ObviousArrivals + Calidad S–D:</span>{' '}
            Valida estaciones esperadas (<span className="font-mono">IntensityTable</span>), 26 cuadrantes, tope <span className="font-mono">MAX_DEPTH</span> y <span className="font-mono">QualityClass</span>.
          </div>
        </div>
        {discardMetrics && discardMetrics.totalDiscarded > 0 && (
          <p className="mt-2 text-[10px] text-slate-400">
            Archivo histórico/manual actual: {discardMetrics.totalDiscarded} registro(s). {discardMetrics.note}
          </p>
        )}

        {/* Manual override for active qp-live-* events */}
        {(() => {
          const activeLive = events.filter((e) => e.internalId.startsWith('qp-live-'));
          if (activeLive.length === 0 || !onManualDiscardEvent) return null;
          return (
            <div className="mt-2.5 rounded border border-[#1e324e] bg-[#081220] p-2.5 text-[11px]">
              <div className="mb-1.5 font-semibold text-slate-200">
                Detecciones preliminares activas (qp-live-*)
              </div>
              <div className="space-y-1.5">
                {activeLive.slice(0, 4).map((ev) => (
                  <div
                    key={ev.internalId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#172840] bg-[#0c1728] px-2.5 py-1.5"
                  >
                    <span className="font-mono text-slate-200">
                      {ev.magnitude !== null ? `M ${ev.magnitude.toFixed(2)}` : 'M s/d'} · {ev.province} ({ev.internalId})
                    </span>
                    <button
                      type="button"
                      disabled={busyDiscardId === ev.internalId}
                      onClick={async () => {
                        setBusyDiscardId(ev.internalId);
                        try {
                          await onManualDiscardEvent(ev.internalId);
                        } finally {
                          setBusyDiscardId((cur) => (cur === ev.internalId ? null : cur));
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      <Trash2 className="h-3 w-3" />
                      {busyDiscardId === ev.internalId ? 'Descartando…' : 'Descartar'}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {discardedEvents.length === 0 ? (
          <div className="mt-2.5 rounded border border-[#1e324e] bg-[#081220] px-3 py-3 text-center text-[11px] text-slate-400">
            Sin eventos archivados manualmente. El descarte automático está desactivado permanentemente.
          </div>
        ) : (
          <div className="mt-2.5 max-h-72 space-y-2 overflow-y-auto">
            {discardedEvents.map((d) => {
              const meta = DISCARD_RULE_META[d.discardRuleCode] || DISCARD_RULE_META.no_agency_publication_timeout;
              const isRestored = Boolean(d.restoredAtUtc);
              const isFalseDiscard = d.outcomeStatus === 'falso_descarte';
              const isConfirmedFalse = d.outcomeStatus === 'confirmado_falso_positivo';
              return (
                <div
                  key={d.internalId}
                  className={`rounded border bg-[#081220] p-2.5 text-[11px] ${
                    isFalseDiscard
                      ? 'border-rose-500/50'
                      : isRestored
                      ? 'border-emerald-500/40 opacity-80'
                      : 'border-[#1e324e]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-white">
                        {d.magnitude !== null ? `M ${d.magnitude.toFixed(2)}` : 'M s/d'} · {d.province}
                      </span>
                      <span className="font-mono text-[10px] text-slate-400">
                        Origen {formatPanamaDateTime(d.originTimeUtc)}
                      </span>
                      <span className="font-mono text-[10px] text-slate-500">
                        ({d.internalId})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${meta.cls}`}>
                        {meta.label}
                      </span>
                      {isRestored && (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                          Restaurado
                        </span>
                      )}
                      {!isRestored && isFalseDiscard && (
                        <span className="rounded border border-rose-500/50 bg-rose-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-200">
                          Falso descarte
                        </span>
                      )}
                      {!isRestored && isConfirmedFalse && (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                          Confirmado falso
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-slate-400">
                        Conf. {d.confidence}
                      </span>
                      {!isRestored && onRestoreDiscardedEvent && (
                        <button
                          type="button"
                          disabled={busyDiscardId === d.internalId}
                          onClick={async () => {
                            setBusyDiscardId(d.internalId);
                            try {
                              await onRestoreDiscardedEvent(d.internalId);
                            } finally {
                              setBusyDiscardId((cur) => (cur === d.internalId ? null : cur));
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
                        >
                          <RotateCcw className="h-2.5 w-2.5" />
                          {busyDiscardId === d.internalId ? 'Restaurando…' : 'Restaurar'}
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 text-slate-200">{d.reason}</p>
                  {isFalseDiscard && d.matchedInstitutionalSource && (
                    <p className="mt-1 text-[10.5px] font-semibold text-rose-300">
                      Coincidió posteriormente con boletín oficial de {d.matchedInstitutionalSource} ({d.matchedInstitutionalId}).
                    </p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-slate-400">
                    <span>Estaciones: {d.participatingStations.join(', ') || 'ninguna'} ({d.phaseCount} fases, {d.sPhaseCount} S)</span>
                    {d.rmsSec !== null && <span>RMS: {d.rmsSec.toFixed(2)} s</span>}
                    {d.uncertaintyKm !== null && <span>Incert.: ±{d.uncertaintyKm.toFixed(1)} km</span>}
                    {d.azimuthalGapDeg !== null && <span>Gap: {Math.round(d.azimuthalGapDeg)}°</span>}
                    <span>Descartado: {formatPanamaDateTime(d.discardedAtUtc)}</span>
                  </div>
                  {d.silentStations.length > 0 && (
                    <div className="mt-1 font-mono text-[10px] text-amber-300/90">
                      Estaciones en línea que no confirmaron onda S: {d.silentStations.join(', ')}
                    </div>
                  )}
                  {d.stationEnergyEvidence && d.stationEnergyEvidence.length > 0 && (
                    <div className="mt-1 font-mono text-[10px] text-sky-300/85">
                      Energía búfer:{' '}
                      {d.stationEnergyEvidence
                        .slice(0, 5)
                        .map((e) => `${e.stationId} RMS ${e.rmsRatio}x (${e.hasEnergy ? 'señal' : 'plana'})`)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Detections & Phase Picks Tables */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
          <h2 className="mb-2 text-xs font-semibold text-white">
            Detecciones Automáticas de Eventos ({detections.length})
          </h2>
          <div className="max-h-60 overflow-y-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-[#1e324e] text-slate-400">
                <tr>
                  <th className="py-1.5">Estación.Canal</th>
                  <th className="py-1.5">Hora Panamá</th>
                  <th className="py-1.5">Método</th>
                  <th className="py-1.5">STA/LTA</th>
                  <th className="py-1.5">Calidad</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172840]">
                {detections.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      Sin disparos STA/LTA registrados en esta sesión.
                    </td>
                  </tr>
                ) : (
                  detections.map((d) => (
                    <tr key={d.id}>
                      <td className="py-1.5 font-mono text-slate-100">
                        {d.network}.{d.station}.{d.channel}
                      </td>
                      <td className="py-1.5 font-mono text-slate-300">
                        {formatPanamaDateTime(d.detectedAtUtc)}
                      </td>
                      <td className="py-1.5 text-slate-300">{d.method}</td>
                      <td className="py-1.5 font-mono text-sky-300">{d.staLtaRatio}</td>
                      <td className="py-1.5 text-emerald-400">{d.quality}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
          <h2 className="mb-2 text-xs font-semibold text-white">
            Picado Automático de Fases Sísmicas ({picks.length})
          </h2>
          <div className="max-h-60 overflow-y-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="border-b border-[#1e324e] text-slate-400">
                <tr>
                  <th className="py-1.5">Estación</th>
                  <th className="py-1.5">Fase</th>
                  <th className="py-1.5">Arribo (Panamá)</th>
                  <th className="py-1.5">Calidad</th>
                  <th className="py-1.5">Incert.</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172840]">
                {picks.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-500">
                      Sin fases P o S picadas en esta sesión.
                    </td>
                  </tr>
                ) : (
                  picks.map((p) => (
                    <tr key={p.id}>
                      <td className="py-1.5 font-mono text-slate-100">
                        {p.network}.{p.station}.{p.channel}
                        {p.isSimulated && (
                          <span className="ml-1 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] text-amber-300">
                            Eval.
                          </span>
                        )}
                      </td>
                      <td
                        className={`py-1.5 font-mono font-bold ${
                          p.phaseType === 'P' ? 'text-blue-400' : 'text-rose-400'
                        }`}
                      >
                        {p.phaseType}
                      </td>
                      <td className="py-1.5 font-mono text-slate-300">
                        {formatPanamaDateTime(p.arrivalTimeUtc)}
                      </td>
                      <td className="py-1.5 text-slate-300">{p.quality}</td>
                      <td className="py-1.5 font-mono text-slate-400">±{p.uncertaintySec}s</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
