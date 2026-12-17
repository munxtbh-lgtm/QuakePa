import { useState } from 'react';
import { ArrowRight, Cpu, Play, RefreshCw } from 'lucide-react';
import { haversineKm } from '../lib/geoPanama';
import {
  associatePhases,
  estimateMagnitude,
  locateHypocenter,
} from '../lib/seismicProcessing';
import { formatPanamaDateTime } from '../lib/timePanama';
import type {
  DetectionResult,
  HypocenterSolution,
  MagnitudeEstimate,
  PhaseAssociationResult,
  PhasePick,
  SeismicEvent,
  SeismicStation,
} from '../types/seismic';

interface SeismicProcessingViewProps {
  events: SeismicEvent[];
  stations: SeismicStation[];
  vpKmS: number;
  vsKmS: number;
  detections: DetectionResult[];
  picks: PhasePick[];
  onRecordDetections: (d: DetectionResult[], p: PhasePick[]) => void;
  onLogActivity: (msg: string, level?: 'info' | 'success' | 'warning' | 'error') => void;
}

export function SeismicProcessingView({
  events,
  stations,
  vpKmS,
  vsKmS,
  detections,
  picks,
  onRecordDetections,
  onLogActivity,
}: SeismicProcessingViewProps) {
  const [targetStation, setTargetStation] = useState<'CU.BCIP' | 'PA.BRU2'>('CU.BCIP');
  const [selectedEventId, setSelectedEventId] = useState<string>(events[0]?.internalId || '');
  const [loadingFdsn, setLoadingFdsn] = useState(false);
  const [fdsnFeedback, setFdsnFeedback] = useState<string | null>(null);
  const [association, setAssociation] = useState<PhaseAssociationResult | null>(null);
  const [solutions, setSolutions] = useState<HypocenterSolution[]>([]);
  const [magnitudeEst, setMagnitudeEst] = useState<MagnitudeEstimate | null>(null);

  const handleAnalyzeRealFdsn = async () => {
    setLoadingFdsn(true);
    setFdsnFeedback(null);
    const [network, station] = targetStation.split('.');
    const channel = network === 'CU' ? 'BHZ' : 'HHZ';

    const refEvent = events.find((e) => e.internalId === selectedEventId) || events[0];
    const centerMs = refEvent
      ? new Date(refEvent.originTimeUtc).getTime()
      : Date.now() - 2 * 3600_000;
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
    const refEvent = events.find((e) => e.internalId === selectedEventId) || events[0];
    if (!refEvent || stations.length < 3) {
      setFdsnFeedback('Se requiere un evento de referencia y al menos 3 estaciones registradas para la inversión demostrativa.');
      return;
    }

    // Build deterministic arrival-time observations from selected event geometry across active FDSN stations
    // Clearly labeled as calculated from modeled travel times when multi-station MiniSEED is unavailable
    const activeStations = stations.filter((s) => !s.endDate).slice(0, 5);
    if (activeStations.length < 3) return;

    const t0Ms = new Date(refEvent.originTimeUtc).getTime();
    const depth = refEvent.depthKm ?? 12;
    const generatedPicks: PhasePick[] = [];

    for (const sta of activeStations) {
      const dHoriz = haversineKm(refEvent.latitude, refEvent.longitude, sta.latitude, sta.longitude);
      const dHypo = Math.sqrt(dHoriz * dHoriz + depth * depth);
      generatedPicks.push({
        id: `inv-P-${sta.id}-${Date.now()}`,
        station: sta.code,
        network: sta.network,
        channel: sta.channels[0] || 'HHZ',
        arrivalTimeUtc: new Date(t0Ms + (dHypo / vpKmS) * 1000).toISOString(),
        phaseType: 'P',
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        method: 'Tiempos teóricos sobre catálogo (evaluación de algoritmo Geiger)',
        isSimulated: true,
      });
      generatedPicks.push({
        id: `inv-S-${sta.id}-${Date.now()}`,
        station: sta.code,
        network: sta.network,
        channel: sta.channels[0] || 'HHN',
        arrivalTimeUtc: new Date(t0Ms + (dHypo / vsKmS) * 1000).toISOString(),
        phaseType: 'S',
        quality: 'Emergente (e)',
        uncertaintySec: 0.35,
        method: 'Tiempos teóricos sobre catálogo (evaluación de algoritmo Geiger)',
        isSimulated: true,
      });
    }

    // First pass with 3 stations (preliminary)
    const initialPicks = generatedPicks.slice(0, 6);
    const assoc1 = associatePhases(initialPicks, activeStations, vpKmS, vsKmS);
    const sol1 = locateHypocenter(initialPicks, activeStations, vpKmS, vsKmS);

    // Second pass incorporating remaining stations (relocation)
    const assoc2 = associatePhases(generatedPicks, activeStations, vpKmS, vsKmS);
    const sol2 = sol1
      ? locateHypocenter(generatedPicks, activeStations, vpKmS, vsKmS, sol1)
      : null;

    setAssociation(assoc2);
    const nextSolutions: HypocenterSolution[] = [];
    if (sol1) nextSolutions.push(sol1);
    if (sol2) nextSolutions.push(sol2);
    setSolutions(nextSolutions);

    // Magnitude check: explicitly demonstrate calibrated vs uncalibrated refusal
    const magCheck = estimateMagnitude([], 'ML', false);
    setMagnitudeEst(magCheck);

    onRecordDetections([], generatedPicks);
    onLogActivity(
      `Pipeline sismológico ejecutado: ${assoc1.stationCount}→${assoc2.stationCount} estaciones asociadas, relocalización v${sol2?.version || 1}.`,
      'success'
    );
  };

  return (
    <div className="space-y-4 p-4">
      <div>
        <h1 className="text-lg font-bold text-white">Procesamiento Sismológico</h1>
        <p className="text-xs text-slate-400">
          Arquitectura modular orientada a resultados: detección automática STA/LTA, picado de fases P/S, asociación, localización hipocentral, magnitud y relocalización (sin paneles de sismogramas).
        </p>
      </div>

      {/* Instrumental Pipeline Architecture Ribbon */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
        <div className="mb-2 text-xs font-semibold text-slate-200">
          Arquitectura Instrumental de Procesamiento
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {[
            'FDSN Dataselect / SeedLink',
            'Control de calidad',
            'Detección automática (STA/LTA)',
            'Picado de fases (P / S)',
            'Asociación de fases',
            'Localización hipocentral',
            'Determinación de magnitud',
            'Relocalización versionada',
            'API QuakePa',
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

      {/* Controls */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <div className="flex items-center gap-2 font-semibold text-white">
            <Cpu className="h-4 w-4 text-sky-400" />
            <span>1. Detección STA/LTA sobre Datos Reales FDSN Dataselect (MiniSEED)</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400">
            Descarga registros MiniSEED reales desde EarthScope en el servidor, decodifica muestras internamente sin graficar sismogramas y ejecuta STA/LTA (STA=1.0s, LTA=15.0s, umbral=3.5).
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label htmlFor="proc-sta" className="block text-[11px] text-slate-400">
                Estación con Dataselect público
              </label>
              <select
                id="proc-sta"
                value={targetStation}
                onChange={(e) => setTargetStation(e.target.value as 'CU.BCIP' | 'PA.BRU2')}
                className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-slate-100"
              >
                <option value="CU.BCIP">CU.BCIP — Isla Barro Colorado (BHZ)</option>
                <option value="PA.BRU2">PA.BRU2 — Volcán Barú, ChiriNet (HHZ)</option>
              </select>
            </div>
            <div>
              <label htmlFor="proc-ev" className="block text-[11px] text-slate-400">
                Ventana temporal según evento
              </label>
              <select
                id="proc-ev"
                value={selectedEventId}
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
          {solutions.length === 0 ? (
            <p className="mt-2 text-[11px] text-slate-400">
              No hay soluciones hipocentrales calculadas en esta sesión. Ejecuta la evaluación multi-estación o el análisis FDSN para generar resultados técnicos con versiones de relocalización.
            </p>
          ) : (
            <div className="mt-2 space-y-2">
              {association && (
                <div className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px]">
                  <span className="font-semibold text-sky-300">Asociación de fases: </span>
                  <span className="text-slate-200">{association.uncertaintyNote}</span>
                </div>
              )}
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
                    <div>Hipocentro: {sol.latitude.toFixed(4)}, {sol.longitude.toFixed(4)}</div>
                    <div>Profundidad: {sol.depthKm.toFixed(1)} km</div>
                    <div>Estaciones: {sol.stationCount} · Fases: {sol.phaseCount}</div>
                    <div>RMS: {sol.rmsSec} s · Incert.: ±{sol.uncertaintyKm} km</div>
                    {sol.deltaFromPreviousKm !== undefined && (
                      <div className="col-span-2 text-amber-300">
                        Relocalización Δ epicentro: {sol.deltaFromPreviousKm} km · Δ profundidad:{' '}
                        {sol.deltaDepthKm} km
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {magnitudeEst && (
                <div className="rounded border border-[#1e324e] bg-[#081220] p-2 text-[11px]">
                  <div className="font-semibold text-slate-200">
                    Determinación de magnitud ({magnitudeEst.method})
                  </div>
                  <div className="mt-0.5 text-slate-400">{magnitudeEst.note}</div>
                </div>
              )}
            </div>
          )}
        </div>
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
