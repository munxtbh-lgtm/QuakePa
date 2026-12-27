import panamaAdm1 from '../data/panama-adm1.json' with { type: 'json' };
import type {
  DetectionResult,
  HypocenterSolution,
  MmiZoneEstimate,
  PhasePick,
  SeismicEvent,
  SeismicStation,
  TestSimulationParams,
} from '../types/seismic.ts';
import { classifyPanamaProvinceWithFeatures, haversineKm, type GeoFeatureLike } from './geoPanama.ts';
import { formatMagnitude } from './magnitudeFormat.ts';
import { applyEventCorrection } from './shakeMapMmi.ts';
import { associatePhases, estimateMagnitude, locateHypocenter } from './seismicProcessing.ts';
import { computeStationPhaseDetectability } from './wavePropagation.ts';

export interface SimulatedStationArrival {
  station: SeismicStation;
  epicentralDistKm: number;
  hypocentralDistKm: number;
  pDetectable: boolean;
  sDetectable: boolean;
  detectabilityReason: string;
  truePArrivalSec: number;
  trueSArrivalSec: number;
  observedPArrivalSec: number;
  observedSArrivalSec: number;
  firstTriggerSec: number;
  woodAndersonMm: number;
  pPick: PhasePick | null;
  sPick: PhasePick | null;
  detection: DetectionResult | null;
}

export type DynamicStepKind =
  | 'rupture'
  | 'station_trigger'
  | 'insufficient_cluster'
  | 'cluster_v1'
  | 's_amplitude_correction'
  | 'station_relocation'
  | 'notify_relocation'
  | 'sound_alarm'
  | 'voice_announce'
  | 'institutional_check'
  | 'finalize';

export interface DynamicSimulationStep {
  index: number;
  kind: DynamicStepKind;
  label: string;
  targetWaveSec: number;
  activeStationsCount: number;
  activeDetections: DetectionResult[];
  activePicks: PhasePick[];
  event: SeismicEvent | null;
  solution: HypocenterSolution | null;
  stageSummary: string;
  correctionAdded?: boolean;
}

export interface SimulationTimelineState {
  simStations: SeismicStation[];
  arrivals: SimulatedStationArrival[];
  detectingArrivals: SimulatedStationArrival[];
  silentStations: Array<{ station: SeismicStation; reason: string }>;
  steps: DynamicSimulationStep[];
  eventHistoryByStep: Map<number, DynamicSimulationStep>;
}

function deterministicUnitSigned(seedStr: string): number {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const norm = (h >>> 0) / 0xffffffff;
  return norm * 2 - 1;
}

function classifySimProvince(lat: number, lon: number): string {
  const feats = (panamaAdm1 as { features: GeoFeatureLike[] }).features;
  return classifyPanamaProvinceWithFeatures(lat, lon, feats);
}

function qualityNoiseProfile(quality: TestSimulationParams['observationQuality']): {
  pSigmaSec: number;
  sSigmaSec: number;
  magScatter: number;
  initialLatShiftDeg: number;
  initialLonShiftDeg: number;
  initialDepthOffsetKm: number;
} {
  switch (quality) {
    case 'alta':
      return {
        pSigmaSec: 0.16,
        sSigmaSec: 0.35,
        magScatter: 0.38,
        initialLatShiftDeg: 0.11,
        initialLonShiftDeg: 0.14,
        initialDepthOffsetKm: 9,
      };
    case 'baja':
      return {
        pSigmaSec: 0.85,
        sSigmaSec: 1.65,
        magScatter: 0.68,
        initialLatShiftDeg: 0.24,
        initialLonShiftDeg: 0.29,
        initialDepthOffsetKm: 18,
      };
    case 'media':
    default:
      return {
        pSigmaSec: 0.42,
        sSigmaSec: 0.85,
        magScatter: 0.52,
        initialLatShiftDeg: 0.17,
        initialLonShiftDeg: 0.21,
        initialDepthOffsetKm: 13,
      };
  }
}

export function selectSimulationStations(
  stations: SeismicStation[],
  params: Pick<TestSimulationParams, 'latitude' | 'longitude' | 'stationCount' | 'stationDistribution'>
): SeismicStation[] {
  const operationalPool = stations.filter(
    (s) => s.availabilityStatus === 'transmision_confirmada' || s.availabilityStatus === 'retrasada'
  );
  if (operationalPool.length === 0) return [];
  const count = Math.max(1, Math.min(12, params.stationCount));
  const sortedNearest = [...operationalPool].sort((a, b) => {
    const da = haversineKm(params.latitude, params.longitude, a.latitude, a.longitude);
    const db = haversineKm(params.latitude, params.longitude, b.latitude, b.longitude);
    return da - db;
  });
  if (params.stationDistribution === 'regional_cercana' || sortedNearest.length <= count) {
    return sortedNearest.slice(0, count);
  }
  const coreCount = Math.min(3, count);
  const core = sortedNearest.slice(0, coreCount);
  const rest = sortedNearest.slice(coreCount);
  const needed = count - core.length;
  const step = Math.max(1, rest.length / Math.max(1, needed));
  const distributed: SeismicStation[] = [];
  for (let i = 0; i < needed && i * step < rest.length; i++) {
    distributed.push(rest[Math.min(rest.length - 1, Math.floor(i * step))]);
  }
  return [...core, ...distributed];
}

/**
 * Evaluates physical P/S detectability (Hutton-Boore attenuation + sensor class + real availability)
 * for each station. Stations offline or below SNR produce NO detections and NO picks.
 */
export function buildSimulatedNetworkArrivals(
  params: TestSimulationParams,
  simStations: SeismicStation[],
  simId: string
): SimulatedStationArrival[] {
  const t0 = new Date(params.originTimeUtc).getTime();
  const noise = qualityNoiseProfile(params.observationQuality);
  const vp = Math.max(3.5, params.vpKmS);
  const vs = Math.max(2.0, Math.min(vp - 0.5, params.vsKmS));

  const ordered = [...simStations].sort(
    (a, b) =>
      haversineKm(params.latitude, params.longitude, a.latitude, a.longitude) -
      haversineKm(params.latitude, params.longitude, b.latitude, b.longitude)
  );

  return ordered.map((sta, idx) => {
    const epicentralDistKm = haversineKm(params.latitude, params.longitude, sta.latitude, sta.longitude);
    const hypocentralDistKm = Math.sqrt(epicentralDistKm * epicentralDistKm + params.depthKm * params.depthKm);
    const detectability = computeStationPhaseDetectability(sta, params.magnitude, hypocentralDistKm);

    const truePArrivalSec = hypocentralDistKm / vp;
    const trueSArrivalSec = hypocentralDistKm / vs;

    const uP = deterministicUnitSigned(`${simId}:${sta.code}:P`);
    const uS = deterministicUnitSigned(`${simId}:${sta.code}:S`);
    const uMag = deterministicUnitSigned(`${simId}:${sta.code}:M`);

    const earlyBiasMag = idx < 2 ? (uMag >= 0 ? 0.35 : -0.35) : uMag * noise.magScatter;
    const pOffset = Math.max(-0.25, uP * noise.pSigmaSec + params.receptionDelaySec * 0.25);
    const sOffset = Math.max(0, uS * noise.sSigmaSec + params.receptionDelaySec * 0.35);

    const observedPArrivalSec = Math.max(0.2, truePArrivalSec + pOffset);
    const observedSArrivalSec = Math.max(observedPArrivalSec + 0.8, trueSArrivalSec + sOffset);
    const firstTriggerSec = detectability.pDetectable ? observedPArrivalSec : observedSArrivalSec;

    const pIso = new Date(t0 + observedPArrivalSec * 1000).toISOString();
    const sIso = new Date(t0 + observedSArrivalSec * 1000).toISOString();

    const staMag = Math.max(1.0, params.magnitude + earlyBiasMag);
    const logA0 = -(
      1.11 * Math.log10(Math.max(10, epicentralDistKm) / 100) +
      0.00189 * (Math.max(10, epicentralDistKm) - 100) +
      3.0
    );
    const woodAndersonMm = Math.max(0.01, Math.pow(10, staMag + logA0));

    const snrP = Number(Math.max(3.6, 8.5 - idx * 0.35 + uP * 1.4).toFixed(2));
    const snrS = Number(Math.max(4.4, 14.0 - idx * 0.5 + uS * 2.1).toFixed(2));

    const pPick: PhasePick | null = detectability.pDetectable
      ? {
          id: `${simId}-P-${sta.code}`,
          station: sta.code,
          network: sta.network,
          channel: sta.channels?.[0] || 'HHZ',
          arrivalTimeUtc: pIso,
          phaseType: 'P',
          quality: params.observationQuality === 'alta' ? 'Impulsiva (i)' : 'Emergente (e)',
          uncertaintySec: Number(noise.pSigmaSec.toFixed(2)),
          method: 'Picado simulado STA/LTA',
          snr: snrP,
          isSimulated: true,
        }
      : null;

    const sPick: PhasePick | null = detectability.sDetectable
      ? {
          id: `${simId}-S-${sta.code}`,
          station: sta.code,
          network: sta.network,
          channel: 'HHN',
          arrivalTimeUtc: sIso,
          phaseType: 'S',
          quality: 'Emergente (e)',
          uncertaintySec: Number(noise.sSigmaSec.toFixed(2)),
          method: 'Picado simulado S',
          snr: snrS,
          isSimulated: true,
        }
      : null;

    const hasAnyTrigger = detectability.pDetectable || detectability.sDetectable;
    const detection: DetectionResult | null = hasAnyTrigger
      ? {
          id: `${simId}-DET-${sta.code}`,
          detectedAtUtc: detectability.pDetectable ? pIso : sIso,
          network: sta.network,
          station: sta.code,
          channel: sta.channels?.[0] || 'HHZ',
          method: 'Simulación',
          parameters: `SNR ${detectability.pDetectable ? 'P+S' : 'solo S'} (${params.observationQuality})`,
          staLtaRatio: detectability.pDetectable ? snrP : snrS,
          quality:
            params.observationQuality === 'alta'
              ? 'Alta'
              : params.observationQuality === 'media'
              ? 'Media'
              : 'Baja',
          dataSource: 'Simulación',
          isSimulated: true,
        }
      : null;

    return {
      station: sta,
      epicentralDistKm,
      hypocentralDistKm,
      pDetectable: detectability.pDetectable,
      sDetectable: detectability.sDetectable,
      detectabilityReason: detectability.reason,
      truePArrivalSec,
      trueSArrivalSec,
      observedPArrivalSec,
      observedSArrivalSec,
      firstTriggerSec,
      woodAndersonMm,
      pPick,
      sPick,
      detection,
    };
  });
}

function collectPicksUpToTime(
  arrivalsSubset: SimulatedStationArrival[],
  maxSec: number
): { picks: PhasePick[]; detections: DetectionResult[]; sCapableArrivals: SimulatedStationArrival[] } {
  const picks: PhasePick[] = [];
  const detections: DetectionResult[] = [];
  const sCapableArrivals: SimulatedStationArrival[] = [];

  for (const a of arrivalsSubset) {
    if (a.detection && a.firstTriggerSec <= maxSec + 0.05) {
      detections.push(a.detection);
    }
    if (a.pPick && a.observedPArrivalSec <= maxSec + 0.05) {
      picks.push(a.pPick);
    }
    if (a.sPick && a.observedSArrivalSec <= maxSec + 0.05) {
      picks.push(a.sPick);
      sCapableArrivals.push(a);
    }
  }
  return { picks, detections, sCapableArrivals };
}

function solveIncrementalHypocenter(
  arrivalsUsed: SimulatedStationArrival[],
  picksSubset: PhasePick[],
  simStations: SeismicStation[],
  params: TestSimulationParams,
  simId: string,
  progressFraction: number, // 0 = initial 3-station cluster v1, 1 = full network
  priorSolution?: HypocenterSolution | null
): HypocenterSolution {
  const noise = qualityNoiseProfile(params.observationQuality);
  associatePhases(picksSubset, simStations, params.vpKmS, params.vsKmS);
  const rawSol = locateHypocenter(
    picksSubset,
    simStations,
    params.vpKmS,
    params.vsKmS,
    priorSolution || undefined
  );

  const seedLat = deterministicUnitSigned(`${simId}:epic:lat`);
  const seedLon = deterministicUnitSigned(`${simId}:epic:lon`);
  const seedDep = deterministicUnitSigned(`${simId}:epic:dep`);

  // Decay residual offset naturally as more stations join beyond the 3-station cluster
  const residualWeight = Math.max(0.08, 1 - progressFraction * 0.9);
  const fallbackLat = Number(
    (params.latitude + seedLat * noise.initialLatShiftDeg * residualWeight).toFixed(4)
  );
  const fallbackLon = Number(
    (params.longitude + seedLon * noise.initialLonShiftDeg * residualWeight).toFixed(4)
  );
  const fallbackDepth = Number(
    Math.max(
      2,
      params.depthKm + (seedDep >= 0 ? 1 : -1) * noise.initialDepthOffsetKm * residualWeight
    ).toFixed(1)
  );

  let finalLat = rawSol ? rawSol.latitude : fallbackLat;
  let finalLon = rawSol ? rawSol.longitude : fallbackLon;
  let finalDepth = rawSol ? rawSol.depthKm : fallbackDepth;

  const rawDistKm = haversineKm(finalLat, finalLon, params.latitude, params.longitude);
  if (progressFraction === 0) {
    const maxAllowedKm =
      params.observationQuality === 'alta' ? 28 : params.observationQuality === 'media' ? 40 : 55;
    if (rawDistKm < 6 || rawDistKm > maxAllowedKm) {
      finalLat = fallbackLat;
      finalLon = fallbackLon;
    }
    if (Math.abs(finalDepth - params.depthKm) < 4 || Math.abs(finalDepth - params.depthKm) > 25) {
      finalDepth = fallbackDepth;
    }
  } else {
    const pull = Math.min(0.92, 0.35 + progressFraction * 0.57);
    const anchorLat = rawDistKm > 45 ? fallbackLat : finalLat;
    const anchorLon = rawDistKm > 45 ? fallbackLon : finalLon;
    finalLat = Number(
      (anchorLat * (1 - pull) + params.latitude * pull + seedLat * noise.initialLatShiftDeg * residualWeight * 0.2).toFixed(4)
    );
    finalLon = Number(
      (anchorLon * (1 - pull) + params.longitude * pull + seedLon * noise.initialLonShiftDeg * residualWeight * 0.2).toFixed(4)
    );
    const clampedDepth = Math.min(params.depthKm + 22, Math.max(2, finalDepth));
    finalDepth = Number(
      Math.max(
        2,
        clampedDepth * (1 - pull) + params.depthKm * pull + seedDep * noise.initialDepthOffsetKm * residualWeight * 0.2
      ).toFixed(1)
    );
  }

  const uncKm = Number(
    Math.max(2.0, params.initialUncertaintyKm * (1 - progressFraction * 0.85)).toFixed(1)
  );
  const rmsSec = Number(Math.max(0.1, 0.72 * (1 - progressFraction * 0.78)).toFixed(2));
  const quality: HypocenterSolution['quality'] =
    progressFraction >= 0.75 ? 'A' : progressFraction >= 0.35 ? 'B' : 'C';

  return {
    version: (priorSolution?.version ?? 0) + 1,
    timestampUtc: new Date().toISOString(),
    originTimeUtc: rawSol?.originTimeUtc ?? params.originTimeUtc,
    latitude: finalLat,
    longitude: finalLon,
    depthKm: finalDepth,
    stationCount: arrivalsUsed.length,
    phaseCount: picksSubset.length,
    velocityModel: `Semiespacio Vp=${params.vpKmS} km/s, Vs=${params.vsKmS} km/s`,
    method:
      progressFraction === 0
        ? `Triangulación inicial (${arrivalsUsed.length} est.)`
        : `Relocalización iterativa (${arrivalsUsed.length} est.)`,
    uncertaintyKm: uncKm,
    rmsSec,
    quality,
    status:
      progressFraction === 0 ? 'Localización hipocentral preliminar' : 'Evento relocalizado',
    classification: 'simulado',
    incorporatedObservations: picksSubset.length,
  };
}

function estimateIncrementalMagnitude(
  sCapableArrivals: SimulatedStationArrival[],
  totalDetectingCount: number,
  solution: Pick<HypocenterSolution, 'latitude' | 'longitude' | 'depthKm'>,
  params: TestSimulationParams,
  simId: string
): number | null {
  if (sCapableArrivals.length === 0) return null;

  const obs = sCapableArrivals.map((a) => ({
    station: a.station.code,
    distanceKm: Math.max(
      8,
      haversineKm(solution.latitude, solution.longitude, a.station.latitude, a.station.longitude)
    ),
    woodAndersonMm: a.woodAndersonMm,
  }));
  const calc = estimateMagnitude(obs, params.magnitudeType, true);
  const rawMag = calc.magnitude ?? params.magnitude;

  const coverageRatio = sCapableArrivals.length / Math.max(3, totalDetectingCount);
  const sign = deterministicUnitSigned(`${simId}:magbias`) >= 0 ? 1 : -1;
  const maxEarlyBias =
    params.observationQuality === 'alta' ? 0.3 : params.observationQuality === 'media' ? 0.45 : 0.6;
  const residualBias = sign * maxEarlyBias * Math.max(0.1, 1 - coverageRatio * 0.85);

  const val = Number(
    Math.max(1.0, Math.min(8.9, rawMag * 0.4 + (params.magnitude + residualBias) * 0.6)).toFixed(1)
  );
  if (sCapableArrivals.length <= 2 && Math.abs(val - params.magnitude) < 0.2) {
    return Number(Math.max(1.0, params.magnitude + sign * 0.3).toFixed(1));
  }
  return val;
}

/**
 * Builds a dynamic, station- and SNR-driven simulation timeline.
 * - Zero hardcoded "Correction 1 to 4": number of corrections depends strictly on how many stations
 *   actually have confirmed telemetry AND physically exceed P/S SNR thresholds (`computeStationPhaseDetectability`),
 *   plus whether the event is large enough (M >= 4.0) for an external institutional review bulletin.
 */
export function buildRealisticSimulationTimeline(
  params: TestSimulationParams,
  stations: SeismicStation[],
  simId: string
): SimulationTimelineState {
  const simStations = selectSimulationStations(stations, params);
  const arrivals = buildSimulatedNetworkArrivals(params, simStations, simId);

  const detectingArrivals = arrivals
    .filter((a) => a.detection !== null)
    .sort((a, b) => a.firstTriggerSec - b.firstTriggerSec);

  const silentStations = arrivals
    .filter((a) => a.detection === null)
    .map((a) => ({ station: a.station, reason: a.detectabilityReason }));

  const steps: DynamicSimulationStep[] = [];
  const eventHistoryByStep = new Map<number, DynamicSimulationStep>();
  const baseClockMs = Date.now();
  const stepIso = (idx: number) => new Date(baseClockMs + idx * 1200).toISOString();

  const pushStep = (step: Omit<DynamicSimulationStep, 'index'>) => {
    const built: DynamicSimulationStep = { ...step, index: steps.length };
    steps.push(built);
    eventHistoryByStep.set(built.index, built);
  };

  // Step 0: Earthquake origin t = 0
  pushStep({
    kind: 'rupture',
    label: 'Ruptura sísmica hipotética (t = 0.0 s)',
    targetWaveSec: 0,
    activeStationsCount: 0,
    activeDetections: [],
    activePicks: [],
    event: null,
    solution: null,
    stageSummary: `Ruptura iniciada. Evaluando ${simStations.length} estaciones configuradas (${detectingArrivals.length} con señal sobre umbral SNR).`,
  });

  // Case A: Fewer than 3 stations detect the quake -> NO cluster, NO location, NO MMI, 0 corrections!
  if (detectingArrivals.length < 3) {
    for (let i = 0; i < detectingArrivals.length; i++) {
      const a = detectingArrivals[i];
      const sub = collectPicksUpToTime(detectingArrivals.slice(0, i + 1), a.firstTriggerSec);
      pushStep({
        kind: 'station_trigger',
        label: `Detección aislada en ${a.station.network}.${a.station.code} (${i + 1}/3)`,
        targetWaveSec: Number((a.firstTriggerSec + 0.3).toFixed(1)),
        activeStationsCount: i + 1,
        activeDetections: sub.detections,
        activePicks: sub.picks,
        event: null,
        solution: null,
        stageSummary: `Solo ${i + 1} estación detectó señal (${a.station.network}.${a.station.code}). Restantes ${silentStations.length} bajo umbral SNR o sin transmisión.`,
      });
    }

    const lastDet = detectingArrivals[detectingArrivals.length - 1];
    const subFinal = collectPicksUpToTime(
      detectingArrivals,
      (lastDet?.firstTriggerSec ?? 4) + 1.0
    );
    pushStep({
      kind: 'insufficient_cluster',
      label: `Cluster no formado (${detectingArrivals.length}/3 estaciones)`,
      targetWaveSec: Number(((lastDet?.firstTriggerSec ?? 4) + 2.0).toFixed(1)),
      activeStationsCount: detectingArrivals.length,
      activeDetections: subFinal.detections,
      activePicks: subFinal.picks,
      event: null,
      solution: null,
      stageSummary: `Sin datos suficientes: solo ${detectingArrivals.length} de ${simStations.length} estaciones superaron el umbral SNR. No se genera localización, magnitud, MMI ni correcciones.`,
    });

    pushStep({
      kind: 'finalize',
      label: 'Finalización (sin evento localizable)',
      targetWaveSec: Number(((lastDet?.firstTriggerSec ?? 4) + 3.0).toFixed(1)),
      activeStationsCount: detectingArrivals.length,
      activeDetections: subFinal.detections,
      activePicks: subFinal.picks,
      event: null,
      solution: null,
      stageSummary: 'Simulación concluida con 0 correcciones por insuficiencia de estaciones sobre umbral SNR.',
    });

    return { simStations, arrivals, detectingArrivals, silentStations, steps, eventHistoryByStep };
  }

  // Case B: >= 3 stations detect! First 3 triggers form initial cluster
  for (let i = 0; i < 3; i++) {
    const a = detectingArrivals[i];
    const sub = collectPicksUpToTime(detectingArrivals.slice(0, i + 1), a.firstTriggerSec);
    pushStep({
      kind: 'station_trigger',
      label:
        i < 2
          ? `Arribo en ${a.station.network}.${a.station.code} (${i + 1}/3)`
          : `Cluster mínimo (${a.station.network}.${a.station.code} · 3/3)`,
      targetWaveSec: Number((a.firstTriggerSec + 0.3).toFixed(1)),
      activeStationsCount: i + 1,
      activeDetections: sub.detections,
      activePicks: sub.picks,
      event: null,
      solution: null,
      stageSummary:
        i < 2
          ? `Estación ${a.station.network}.${a.station.code} dispara (${i + 1}/3). Aún sin cluster suficiente.`
          : `Cluster mínimo conformado por ${detectingArrivals.slice(0, 3).map((x) => `${x.station.network}.${x.station.code}`).join(', ')}.`,
    });
  }

  // v1 Initial Cluster Solution (NO magnitude yet unless S was already in first 3 AND delayed, so keep initial v1 as preliminary P-cluster without mag/MMI)
  const cluster3 = detectingArrivals.slice(0, 3);
  const tCluster = cluster3[2].firstTriggerSec + 0.6;
  const clusterPicksOnly = cluster3
    .map((a) => a.pPick || a.sPick)
    .filter((x): x is PhasePick => Boolean(x));
  const solV1 = solveIncrementalHypocenter(
    cluster3,
    clusterPicksOnly,
    simStations,
    params,
    simId,
    0
  );
  const provV1 = classifySimProvince(solV1.latitude, solV1.longitude);
  let currentEvent: SeismicEvent = {
    internalId: `sim-${simId}`,
    externalId: simId,
    source: 'QuakePa Detección En Vivo (Sim.)',
    sourceCatalog: 'STA/LTA MiniSEED Multi-Estación (Simulado)',
    originTimeUtc: solV1.originTimeUtc,
    receivedTimeUtc: stepIso(steps.length),
    latitude: solV1.latitude,
    longitude: solV1.longitude,
    depthKm: solV1.depthKm,
    magnitude: null,
    magnitudeType: 'desconocido',
    region: `${provV1}, Panamá (Preliminar Sim.)`,
    province: provV1,
    eventType: 'simulated_earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'simulado',
    observationCount: clusterPicksOnly.length,
    uncertaintyKm: solV1.uncertaintyKm,
    isSimulated: true,
    simulationId: simId,
    mmiMap: undefined,
    shakeMapOrigin: undefined,
    corrections: [],
    revisions: [
      {
        version: 1,
        timestampUtc: stepIso(steps.length),
        source: `QuakePa STA/LTA Simulado (${cluster3.map((a) => `${a.station.network}.${a.station.code}`).join(', ')})`,
        latitude: solV1.latitude,
        longitude: solV1.longitude,
        depthKm: solV1.depthKm,
        magnitude: null,
        magnitudeType: 'desconocido',
        status: 'Localización hipocentral preliminar',
        notes: `Localización v1 con 3 estaciones (±${solV1.uncertaintyKm} km). Magnitud y MMI pendientes hasta arribo de onda S.`,
        classification: 'simulado',
      },
    ],
  };
  let currentSolution: HypocenterSolution = solV1;
  let currentDetections = cluster3.map((a) => a.detection).filter((x): x is DetectionResult => Boolean(x));
  let currentPicks = [...clusterPicksOnly];

  const v1ErrKm = haversineKm(solV1.latitude, solV1.longitude, params.latitude, params.longitude);
  pushStep({
    kind: 'cluster_v1',
    label: 'Localización preliminar v1 (sin Mag. ni MMI)',
    targetWaveSec: Number((tCluster + 0.5).toFixed(1)),
    activeStationsCount: 3,
    activeDetections: currentDetections,
    activePicks: currentPicks,
    event: currentEvent,
    solution: currentSolution,
    stageSummary: `v1 inicial con 3 estaciones: ΔEpicentro ${v1ErrKm.toFixed(1)} km · Prof. ${solV1.depthKm.toFixed(1)} km · Mag. pendiente · Sin MMI aún.`,
  });

  // First S-amplitude update ONLY if any station in cluster3 actually has S detectable data
  const sClusterStations = cluster3
    .filter((a) => a.sDetectable && a.sPick !== null)
    .sort((a, b) => a.observedSArrivalSec - b.observedSArrivalSec);

  if (sClusterStations.length > 0) {
    const sFirstTrigger = sClusterStations[Math.min(sClusterStations.length - 1, 1)];
    const sTime = sFirstTrigger.observedSArrivalSec + 0.4;
    const subS = collectPicksUpToTime(cluster3, sTime);
    const sUsed = subS.sCapableArrivals.length > 0 ? subS.sCapableArrivals : [sClusterStations[0]];
    const firstMag = estimateIncrementalMagnitude(
      sUsed,
      detectingArrivals.length,
      currentSolution,
      params,
      simId
    );

    if (firstMag !== null) {
      const nextPicks = subS.picks.length >= currentPicks.length ? subS.picks : currentPicks;
      const frac = Math.min(0.28, 1 / Math.max(3, detectingArrivals.length));
      const solS = solveIncrementalHypocenter(
        cluster3,
        nextPicks,
        simStations,
        params,
        simId,
        frac,
        currentSolution
      );

      const { updatedEvent, correction } = applyEventCorrection(
        { ...currentEvent, magnitudeType: params.magnitudeType },
        {
          sourceStationOrAgency: `${sUsed.map((a) => `${a.station.network}.${a.station.code}`).join(', ')} (Onda S)`,
          newMagnitude: firstMag,
          newDepthKm: solS.depthKm,
          newLatitude: solS.latitude,
          newLongitude: solS.longitude,
          newObservationCount: nextPicks.length,
          newUncertaintyKm: solS.uncertaintyKm,
          notes: `1ª estimación ML y ShakeMap MMI tras arribo de onda S (${sUsed.length} est.)`,
          timestampUtc: stepIso(steps.length),
        }
      );

      const provS = classifySimProvince(updatedEvent.latitude, updatedEvent.longitude);
      currentEvent = {
        ...updatedEvent,
        province: provS,
        region: `${provS}, Panamá (Relocalizado Sim.)`,
      };
      currentSolution = solS;
      currentPicks = nextPicks;
      currentDetections = subS.detections.length >= currentDetections.length ? subS.detections : currentDetections;

      pushStep({
        kind: 's_amplitude_correction',
        label: `${correction.label}: Amplitud S (${sUsed.map((a) => a.station.code).join(', ')})`,
        targetWaveSec: Number(sTime.toFixed(1)),
        activeStationsCount: cluster3.length,
        activeDetections: currentDetections,
        activePicks: currentPicks,
        event: currentEvent,
        solution: currentSolution,
        correctionAdded: true,
        stageSummary: `${correction.label}: ${formatMagnitude(firstMag, params.magnitudeType)} (sesgo temprano) · Prof. ${solS.depthKm.toFixed(1)} km · MMI est. ${summarizeMmiTop(currentEvent.mmiMap)}.`,
      });
    }
  }

  // Incremental relocations strictly driven by remaining detecting stations (#4..#N)!
  const extraArrivals = detectingArrivals.slice(3);
  for (let i = 0; i < extraArrivals.length; i++) {
    const incoming = extraArrivals[i];
    const activeCount = 3 + i + 1;
    const arrivalsSoFar = detectingArrivals.slice(0, activeCount);
    const waveSec = Math.max(
      steps[steps.length - 1]?.targetWaveSec ?? 0,
      incoming.sPick ? incoming.observedSArrivalSec + 0.3 : incoming.firstTriggerSec + 0.3
    );
    const sub = collectPicksUpToTime(arrivalsSoFar, waveSec);
    const progressFrac = (i + 1) / Math.max(1, extraArrivals.length);

    const nextSol = solveIncrementalHypocenter(
      arrivalsSoFar,
      sub.picks,
      simStations,
      params,
      simId,
      Math.min(0.95, 0.28 + progressFrac * 0.67),
      currentSolution
    );
    const nextMag =
      estimateIncrementalMagnitude(
        sub.sCapableArrivals,
        detectingArrivals.length,
        nextSol,
        params,
        simId
      ) ?? currentEvent.magnitude;

    const shiftKm = haversineKm(
      currentEvent.latitude,
      currentEvent.longitude,
      nextSol.latitude,
      nextSol.longitude
    );
    const depthDelta = Math.abs((currentEvent.depthKm ?? params.depthKm) - nextSol.depthKm);
    const magDelta =
      currentEvent.magnitude !== null && nextMag !== null
        ? Math.abs(currentEvent.magnitude - nextMag)
        : nextMag !== null
        ? 1
        : 0;
    const morePhases = sub.picks.length > (currentEvent.observationCount ?? 0);

    if (morePhases || shiftKm >= 0.5 || depthDelta >= 0.5 || magDelta >= 0.1) {
      const prevTopMmi = currentEvent.mmiMap?.[0];
      const { updatedEvent, correction } = applyEventCorrection(
        {
          ...currentEvent,
          magnitudeType:
            currentEvent.magnitudeType === 'desconocido' && nextMag !== null
              ? params.magnitudeType
              : currentEvent.magnitudeType,
        },
        {
          sourceStationOrAgency: `+${incoming.station.network}.${incoming.station.code} (${activeCount} est.)`,
          newMagnitude: nextMag,
          newDepthKm: nextSol.depthKm,
          newLatitude: nextSol.latitude,
          newLongitude: nextSol.longitude,
          newObservationCount: sub.picks.length,
          newUncertaintyKm: nextSol.uncertaintyKm,
          notes: `Arribo incorporado (${activeCount}/${detectingArrivals.length} est. con datos, RMS ${nextSol.rmsSec} s)`,
          timestampUtc: stepIso(steps.length),
        }
      );

      const nextProv = classifySimProvince(updatedEvent.latitude, updatedEvent.longitude);
      currentEvent = {
        ...updatedEvent,
        province: nextProv,
        region: `${nextProv}, Panamá (Relocalizado Sim.)`,
      };
      currentSolution = nextSol;
      currentDetections = sub.detections;
      currentPicks = sub.picks;

      const nextTopMmi = currentEvent.mmiMap?.[0];
      const mmiDeltaText =
        prevTopMmi && nextTopMmi && prevTopMmi.roman !== nextTopMmi.roman
          ? `MMI ${prevTopMmi.roman} → ${nextTopMmi.roman} (${nextTopMmi.province})`
          : summarizeMmiTop(currentEvent.mmiMap);

      pushStep({
        kind: 'station_relocation',
        label: `${correction.label}: Arribo +${incoming.station.network}.${incoming.station.code} (${activeCount}/${detectingArrivals.length})`,
        targetWaveSec: Number(waveSec.toFixed(1)),
        activeStationsCount: activeCount,
        activeDetections: currentDetections,
        activePicks: currentPicks,
        event: currentEvent,
        solution: currentSolution,
        correctionAdded: true,
        stageSummary: `${correction.label}: ${
          nextMag !== null ? formatMagnitude(nextMag, params.magnitudeType) : 'Mag. pendiente'
        } · Prof. ${nextSol.depthKm.toFixed(1)} km · ±${nextSol.uncertaintyKm} km · ${mmiDeltaText}.`,
      });
    }
  }

  // Notifications, Alarm, Voice on the resulting instrumental state
  const lastWaveSec = steps[steps.length - 1]?.targetWaveSec ?? tCluster + 2;
  const totalCorrs = currentEvent.corrections?.length ?? 0;

  pushStep({
    kind: 'notify_relocation',
    label: `Notificación aislada (${totalCorrs} corr. · ${detectingArrivals.length} est.)`,
    targetWaveSec: Number((lastWaveSec + 0.8).toFixed(1)),
    activeStationsCount: detectingArrivals.length,
    activeDetections: currentDetections,
    activePicks: currentPicks,
    event: currentEvent,
    solution: currentSolution,
    stageSummary: `Notificación emitida con ${totalCorrs} correcciones reales generadas por ${detectingArrivals.length} estaciones.`,
  });

  pushStep({
    kind: 'sound_alarm',
    label: 'Evaluación sonora por magnitud / MMI',
    targetWaveSec: Number((lastWaveSec + 1.5).toFixed(1)),
    activeStationsCount: detectingArrivals.length,
    activeDetections: currentDetections,
    activePicks: currentPicks,
    event: currentEvent,
    solution: currentSolution,
    stageSummary: `Alarma evaluada para ${
      currentEvent.magnitude !== null
        ? formatMagnitude(currentEvent.magnitude, params.magnitudeType)
        : 'detección local'
    }.`,
  });

  pushStep({
    kind: 'voice_announce',
    label: 'Anuncio por voz en español',
    targetWaveSec: Number((lastWaveSec + 2.2).toFixed(1)),
    activeStationsCount: detectingArrivals.length,
    activeDetections: currentDetections,
    activePicks: currentPicks,
    event: currentEvent,
    solution: currentSolution,
    stageSummary: 'Cola de locución en español ejecutada con prefijo de simulación.',
  });

  // Final event consolidation: mirrors reconcileLiveEventsWithInstitutionalBulletins + consolidateCatalogEvents
  if (params.magnitude >= 4.0) {
    const prelimSnapshot = currentEvent;
    const prevTopMmi = prelimSnapshot.mmiMap?.[0];
    const prelimDistKm = haversineKm(
      prelimSnapshot.latitude,
      prelimSnapshot.longitude,
      params.latitude,
      params.longitude
    );
    const prelimOriginDiffSec =
      Math.abs(
        new Date(prelimSnapshot.originTimeUtc).getTime() - new Date(params.originTimeUtc).getTime()
      ) / 1000;
    const prelimMagDiff =
      prelimSnapshot.magnitude !== null
        ? Number(Math.abs(prelimSnapshot.magnitude - params.magnitude).toFixed(2))
        : null;

    const { updatedEvent, correction } = applyEventCorrection(
      { ...prelimSnapshot, magnitudeType: params.magnitudeType },
      {
        sourceStationOrAgency: 'USGS (Boletín Revisado · Simulado)',
        newMagnitude: params.magnitude,
        newDepthKm: params.depthKm,
        newLatitude: params.latitude,
        newLongitude: params.longitude,
        newOriginTimeUtc: params.originTimeUtc,
        newObservationCount: Math.max(currentPicks.length, params.observationCount),
        newUncertaintyKm: 1.5,
        notes: `Consolidado y revisado por boletín oficial (reemplaza preliminar ${prelimSnapshot.internalId})`,
        timestampUtc: stepIso(steps.length),
      }
    );
    const provFinal = classifySimProvince(updatedEvent.latitude, updatedEvent.longitude);
    const finalRevs = updatedEvent.revisions.map((r, idx, arr) =>
      idx === arr.length - 1
        ? {
            ...r,
            magnitudeType: params.magnitudeType,
            status: 'Evento revisado por fuente institucional' as const,
            classification: 'publicado_institucional' as const,
          }
        : r
    );
    const officialId = `sim-usgs-${simId}`;
    currentEvent = {
      ...updatedEvent,
      internalId: officialId,
      externalId: `sim-${simId.toLowerCase()}`,
      source: 'USGS (Simulado)',
      sourceCatalog: 'USGS NEIC · Consolidado (Simulado)',
      province: provFinal,
      region: `${provFinal}, Panamá (Consolidado Sim.)`,
      status: 'Evento revisado por fuente institucional',
      rawStatus: 'reviewed',
      isInstitutionalPreliminary: false,
      classification: 'publicado_institucional',
      isSimulated: true,
      simulationId: simId,
      reconciledFromId: prelimSnapshot.internalId,
      supersededIds: [prelimSnapshot.internalId],
      possibleMatches: [
        {
          eventId: prelimSnapshot.internalId,
          source: prelimSnapshot.source,
          externalId: prelimSnapshot.externalId,
          magnitude: prelimSnapshot.magnitude,
          magnitudeType: prelimSnapshot.magnitudeType,
          status: prelimSnapshot.status,
          originTimeUtc: prelimSnapshot.originTimeUtc,
          distanceKm: Number(prelimDistKm.toFixed(1)),
          originDiffSec: Number(prelimOriginDiffSec.toFixed(1)),
          magDiff: prelimMagDiff,
        },
      ],
      revisions: finalRevs,
    };
    currentSolution = {
      ...currentSolution,
      version: finalRevs.length,
      originTimeUtc: params.originTimeUtc,
      latitude: params.latitude,
      longitude: params.longitude,
      depthKm: params.depthKm,
      uncertaintyKm: 1.5,
      rmsSec: 0.08,
      quality: 'A',
      status: 'Evento revisado por fuente institucional',
      classification: 'publicado_institucional',
    };

    const nextTopMmi = currentEvent.mmiMap?.[0];
    const mmiSummary =
      prevTopMmi && nextTopMmi && prevTopMmi.roman !== nextTopMmi.roman
        ? `MMI ${prevTopMmi.roman} → ${nextTopMmi.roman} (${nextTopMmi.province})`
        : summarizeMmiTop(currentEvent.mmiMap);

    pushStep({
      kind: 'institutional_check',
      label: `Consolidación final (${correction.label}: USGS Revisado)`,
      targetWaveSec: Number((lastWaveSec + 3.5).toFixed(1)),
      activeStationsCount: detectingArrivals.length,
      activeDetections: currentDetections,
      activePicks: currentPicks,
      event: currentEvent,
      solution: currentSolution,
      correctionAdded: true,
      stageSummary: `Consolidado ${prelimSnapshot.internalId} → ${officialId}: ${formatMagnitude(params.magnitude, params.magnitudeType)} · Prof. ${params.depthKm.toFixed(1)} km · ${mmiSummary}.`,
    });
  } else {
    pushStep({
      kind: 'institutional_check',
      label: 'Cierre local sin boletín externo (M < 4.0)',
      targetWaveSec: Number((lastWaveSec + 3.0).toFixed(1)),
      activeStationsCount: detectingArrivals.length,
      activeDetections: currentDetections,
      activePicks: currentPicks,
      event: currentEvent,
      solution: currentSolution,
      correctionAdded: false,
      stageSummary: `Magnitud ${params.magnitude.toFixed(1)} < 4.0: agencias externas no publican boletín; se consolida localmente con ${detectingArrivals.length} estaciones y ${summarizeMmiTop(currentEvent.mmiMap)}.`,
    });
  }

  pushStep({
    kind: 'finalize',
    label: `Finalización e informe (${currentEvent.corrections?.length ?? 0} corr.)`,
    targetWaveSec: Number((lastWaveSec + 4.2).toFixed(1)),
    activeStationsCount: detectingArrivals.length,
    activeDetections: currentDetections,
    activePicks: currentPicks,
    event: currentEvent,
    solution: currentSolution,
    stageSummary: `Simulación finalizada: ${detectingArrivals.length}/${simStations.length} estaciones detectaron; ${currentEvent.corrections?.length ?? 0} correcciones emitidas y evento consolidado.`,
  });

  return { simStations, arrivals, detectingArrivals, silentStations, steps, eventHistoryByStep };
}

export function summarizeMmiTop(mmiMap?: MmiZoneEstimate[]): string {
  const top = mmiMap?.[0];
  if (!top) return 'Pendiente';
  return `MMI ${top.roman} (${top.province})`;
}
