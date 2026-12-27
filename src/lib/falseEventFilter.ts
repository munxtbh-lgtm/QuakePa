import { haversineKm } from './geoPanama.ts';
import type {
  DetectionResult,
  DiscardAccuracyMetrics,
  DiscardedEventRecord,
  DiscardedEventRuleCode,
  PhasePick,
  SeismicEvent,
  SeismicStation,
  StationEnergyEvidence,
} from '../types/seismic.ts';

export interface DiscardEvaluationResult {
  shouldDiscard: boolean;
  ruleCode?: DiscardedEventRuleCode;
  confidence?: 'alta' | 'media';
  reason?: string;
  participatingStations: string[];
  stationCount: number;
  phaseCount: number;
  sPhaseCount: number;
  silentStations: string[];
  stationEnergyEvidence: StationEnergyEvidence[];
  expectedOnlineCount: number;
  ageSec: number;
  hasInstitutionalMatch: boolean;
}

export interface WindowEnergyRatioResult {
  rmsRatio: number;
  peakToBaselineRatio: number;
  sampleCount: number;
  baselineCount: number;
  hasEnergy: boolean;
}

const LOW_LATENCY_MAX_SEC = 15;
const INSTITUTIONAL_MATCH_TIME_MS = 120_000;
const INSTITUTIONAL_MATCH_DIST_KM = 110;
const FALSE_POSITIVE_CONFIRM_AGE_MS = 30 * 60_000; // 30 minutes without any agency match
export const AGENCY_TIMEOUT_M45_PLUS_SEC = 5 * 60; // 5 min for M >= 4.5
export const AGENCY_TIMEOUT_BELOW_M45_SEC = 10 * 60; // 10 min for M < 4.5 (or unknown mag)
const INSTITUTIONAL_SOURCE_RE = /\b(usgs|emsc|geofon|igc|sinaproc|ssn|ovsicori|rsn)\b/i;
export const ENERGY_CONFIRM_RMS_RATIO = 1.65;
export const ENERGY_CONFIRM_PEAK_RATIO = 2.6;

/**
 * Returns true if any official agency or institute has published a matching event
 * (revised OR preliminary, including matches recorded as corrections or revisions).
 */
function hasAgencyOrInstituteCorroboration(
  event: SeismicEvent,
  institutionalEvents: SeismicEvent[],
  originMs: number
): boolean {
  if (Number.isFinite(originMs)) {
    const matchedInst = institutionalEvents.some((inst) => {
      if (inst.internalId.startsWith('qp-live-') || inst.isSimulated) return false;
      const instMs = new Date(inst.originTimeUtc).getTime();
      if (!Number.isFinite(instMs)) return false;
      return (
        Math.abs(instMs - originMs) <= INSTITUTIONAL_MATCH_TIME_MS &&
        haversineKm(inst.latitude, inst.longitude, event.latitude, event.longitude) <= INSTITUTIONAL_MATCH_DIST_KM
      );
    });
    if (matchedInst) return true;
  }

  if (event.possibleMatches?.some((m) => INSTITUTIONAL_SOURCE_RE.test(m.source))) {
    return true;
  }
  if (event.corrections?.some((c) => INSTITUTIONAL_SOURCE_RE.test(c.sourceStationOrAgency))) {
    return true;
  }
  if (event.revisions?.some((r) => INSTITUTIONAL_SOURCE_RE.test(r.source))) {
    return true;
  }
  return false;
}

/**
 * Pure waveform energy detector comparing RMS & peak amplitude inside a target
 * arrival window against the pre-arrival baseline from a rolling ring buffer.
 * Demeans each slice so DC offsets never trigger false energy.
 */
export function computeWindowEnergyRatio(
  values: number[],
  timesMs: number[],
  targetStartMs: number,
  targetEndMs: number,
  baselineSec: number = 20
): WindowEnergyRatioResult | null {
  const len = Math.min(values.length, timesMs.length);
  if (len < 20 || !Number.isFinite(targetStartMs) || !Number.isFinite(targetEndMs) || targetEndMs <= targetStartMs) {
    return null;
  }
  const baseStartMs = targetStartMs - Math.max(5, baselineSec) * 1000;

  let baseSum = 0;
  let baseCount = 0;
  let winSum = 0;
  let winCount = 0;

  for (let i = 0; i < len; i++) {
    const t = timesMs[i];
    const v = values[i];
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    if (t >= baseStartMs && t < targetStartMs) {
      baseSum += v;
      baseCount += 1;
    } else if (t >= targetStartMs && t <= targetEndMs) {
      winSum += v;
      winCount += 1;
    }
  }

  if (baseCount < 10 || winCount < 10) return null;

  const baseMean = baseSum / baseCount;
  const winMean = winSum / winCount;

  let baseSq = 0;
  let winSq = 0;
  let winPeak = 0;

  for (let i = 0; i < len; i++) {
    const t = timesMs[i];
    const v = values[i];
    if (!Number.isFinite(t) || !Number.isFinite(v)) continue;
    if (t >= baseStartMs && t < targetStartMs) {
      const d = v - baseMean;
      baseSq += d * d;
    } else if (t >= targetStartMs && t <= targetEndMs) {
      const d = v - winMean;
      winSq += d * d;
      const a = Math.abs(d);
      if (a > winPeak) winPeak = a;
    }
  }

  const baseRms = Math.sqrt(baseSq / baseCount);
  const winRms = Math.sqrt(winSq / winCount);
  if (!Number.isFinite(baseRms) || baseRms <= 1e-6) return null;

  const rmsRatio = Number((winRms / baseRms).toFixed(2));
  const peakToBaselineRatio = Number((winPeak / baseRms).toFixed(2));
  const hasEnergy = rmsRatio >= ENERGY_CONFIRM_RMS_RATIO || peakToBaselineRatio >= ENERGY_CONFIRM_PEAK_RATIO;

  return {
    rmsRatio,
    peakToBaselineRatio,
    sampleCount: winCount,
    baselineCount: baseCount,
    hasEnergy,
  };
}

/**
 * Lightweight pre-publication gate blocking obvious non-seismic impulse noise
 * (e.g., thunder/machinery glitches appearing as P-only picks on 2-3 close stations
 * with huge azimuthal gap and poor RMS/uncertainty).
 */
export function assessNonSeismicPrePublishGate(params: {
  picks: PhasePick[];
  stationCount: number;
  rmsSec: number;
  uncertaintyKm: number;
  azimuthalGapDeg?: number;
  detections?: DetectionResult[];
  stationEnergyChecks?: Record<string, StationEnergyEvidence>;
  stationResiduals?: Array<{
    stationId: string;
    phaseType: 'P' | 'S';
    residualSec: number;
    distanceKm?: number;
  }>;
  primaryThreshold?: number;
}): { allowPublish: boolean; reason?: string } {
  if (params.stationCount < 3) {
    return { allowPublish: false, reason: 'Menos de 3 estaciones independientes.' };
  }
  const maxAllowedRms = params.stationCount <= 3 ? 1.25 : 2.8;
  const maxAllowedUncKm = params.stationCount <= 3 ? 85 : 130;
  if (params.rmsSec > maxAllowedRms || params.uncertaintyKm > maxAllowedUncKm) {
    return {
      allowPublish: false,
      reason: `Solución preliminar con error excesivo (RMS ${params.rmsSec.toFixed(2)} s, error ±${params.uncertaintyKm.toFixed(1)} km).`,
    };
  }

  let maxAbsPRes = 0;
  let unweightedRms = 0;
  let pUnweightedRms = 0;
  let pResCount = 0;
  const resList = params.stationResiduals;
  if (Array.isArray(resList) && resList.length > 0) {
    let sumSq = 0;
    let pSumSq = 0;
    let pOutlierCount = 0;
    for (const r of resList) {
      if (!Number.isFinite(r.residualSec)) continue;
      const absR = Math.abs(r.residualSec);
      sumSq += absR * absR;
      if (r.phaseType === 'P') {
        pSumSq += absR * absR;
        pResCount += 1;
        if (absR > maxAbsPRes) maxAbsPRes = absR;
        if (absR > 3.5) pOutlierCount += 1;
      }
    }
    unweightedRms = Math.sqrt(sumSq / resList.length);
    pUnweightedRms = pResCount > 0 ? Math.sqrt(pSumSq / pResCount) : unweightedRms;
    const strongCleanPCluster =
      params.stationCount >= 4 &&
      pResCount >= 4 &&
      pOutlierCount === 0 &&
      pUnweightedRms <= 1.6;
    if (params.stationCount <= 3 && (maxAbsPRes > 2.5 || unweightedRms > 1.8)) {
      return {
        allowPublish: false,
        reason: `Residuo no ponderado inconsistente con solo 3 estaciones (máx. |ΔP| ${maxAbsPRes.toFixed(2)} s, RMS real ${unweightedRms.toFixed(2)} s).`,
      };
    }
    if (
      params.stationCount >= 4 &&
      (pOutlierCount >= 2 || pUnweightedRms > 2.8 || (unweightedRms > 2.8 && !strongCleanPCluster))
    ) {
      return {
        allowPublish: false,
        reason: `Múltiples estaciones con residuos incompatibles (RMS real ${unweightedRms.toFixed(2)} s, ${pOutlierCount} atípicos P).`,
      };
    }
  }

  const primaryRatio =
    typeof params.primaryThreshold === 'number' && Number.isFinite(params.primaryThreshold)
      ? params.primaryThreshold
      : 7.0;
  const dets = params.detections;
  if (Array.isArray(dets) && dets.length > 0) {
    const primaryStations = new Set(
      dets
        .filter((d) => Number.isFinite(d.staLtaRatio) && d.staLtaRatio >= primaryRatio * 0.92)
        .map((d) => `${d.network}.${d.station}`.toUpperCase())
    );
    if (primaryStations.size === 0) {
      return {
        allowPublish: false,
        reason: `Ninguna estación superó el umbral primario STA/LTA (≈ ${primaryRatio.toFixed(1)}); solo detecciones secundarias débiles.`,
      };
    }

    const sPhaseCount = params.picks.filter((p) => p.phaseType === 'S').length;
    const gapDeg =
      typeof params.azimuthalGapDeg === 'number' && Number.isFinite(params.azimuthalGapDeg)
        ? params.azimuthalGapDeg
        : 0;
    const energyEntries = params.stationEnergyChecks
      ? Object.values(params.stationEnergyChecks)
      : [];
    const anyEnergyConfirmed = energyEntries.some((e) => e.hasEnergy);

    if (
      params.stationCount <= 3 &&
      sPhaseCount === 0 &&
      gapDeg >= 210 &&
      primaryStations.size < 3 &&
      energyEntries.length >= 2 &&
      !anyEnergyConfirmed
    ) {
      return {
        allowPublish: false,
        reason: `Solo fases P con geometría abierta (gap ${Math.round(gapDeg)}°) y energía plana en ${energyEntries.length} estaciones cercanas en línea.`,
      };
    }

    // Reject single-primary + 2 weak-secondary coincidences unless corroborated by waveform energy or clean S-wave residuals
    if (params.stationCount <= 3 && primaryStations.size < 2 && !anyEnergyConfirmed) {
      const cleanResiduals =
        !Array.isArray(resList) ||
        resList.length === 0 ||
        (maxAbsPRes <= 2.2 && unweightedRms <= 1.5);
      if (sPhaseCount === 0 || !cleanResiduals) {
        return {
          allowPublish: false,
          reason: `Solo ${primaryStations.size} estación superó el umbral primario STA/LTA (≈ ${primaryRatio.toFixed(1)}) sin confirmación energética adicional ni residuos P/S limpios.`,
        };
      }
    }
  }

  return { allowPublish: true };
}

export function isStationLowLatencyOnline(station: SeismicStation): boolean {
  const sl = station.seedlink;
  if (sl) {
    if (sl.state === 'conectada') return true;
    if (
      sl.state === 'datos_retrasados' &&
      typeof sl.latencySec === 'number' &&
      Number.isFinite(sl.latencySec) &&
      sl.latencySec <= LOW_LATENCY_MAX_SEC
    ) {
      return true;
    }
    return false;
  }
  return station.availabilityStatus === 'transmision_confirmada';
}

function getStationIdFromPhase(network: string, station: string): string {
  const net = network.trim().toUpperCase();
  const sta = station.trim().toUpperCase();
  return net ? `${net}.${sta}` : sta;
}

export function evaluateLiveEventDiscardCandidate(params: {
  event: SeismicEvent;
  stations: SeismicStation[];
  recentPicks?: PhasePick[];
  recentDetections?: DetectionResult[];
  institutionalEvents?: SeismicEvent[];
  stationEnergyChecks?: Record<string, StationEnergyEvidence>;
  nowMs?: number;
  vsKmS?: number;
}): DiscardEvaluationResult {
  const { event, institutionalEvents = [] } = params;
  const nowMs = params.nowMs ?? Date.now();

  const phases = event.participatingPhases || [];
  const participatingSet = new Set<string>();
  let sPhaseCount = 0;
  for (const p of phases) {
    participatingSet.add(getStationIdFromPhase(p.network, p.station));
    if (p.phaseType === 'S') sPhaseCount += 1;
  }
  const participatingStations = Array.from(participatingSet).sort();
  const originMs = new Date(event.originTimeUtc).getTime();
  const ageSec = Number.isFinite(originMs) ? Math.max(0, (nowMs - originMs) / 1000) : 0;
  const hasInstitutionalMatch = hasAgencyOrInstituteCorroboration(event, institutionalEvents, originMs);

  // Automatic discarding is permanently disabled: QuakePa detections remain sovereign
  // and are never automatically deleted by timeouts or external institutional feeds.
  return {
    shouldDiscard: false,
    participatingStations,
    stationCount: participatingStations.length,
    phaseCount: phases.length,
    sPhaseCount,
    silentStations: [],
    stationEnergyEvidence: [],
    expectedOnlineCount: 0,
    ageSec,
    hasInstitutionalMatch,
  };
}

export function buildDiscardedEventRecord(
  event: SeismicEvent,
  evaluation: DiscardEvaluationResult,
  discardedAtUtc: string = new Date().toISOString(),
  options?: { discardOrigin?: 'automatico' | 'manual' }
): DiscardedEventRecord {
  return {
    internalId: event.internalId,
    originTimeUtc: event.originTimeUtc,
    latitude: event.latitude,
    longitude: event.longitude,
    depthKm: event.depthKm ?? 10,
    magnitude: event.magnitude,
    magnitudeType: event.magnitudeType,
    province: event.province,
    region: event.region,
    participatingStations: evaluation.participatingStations,
    stationCount: evaluation.stationCount,
    phaseCount: evaluation.phaseCount,
    sPhaseCount: evaluation.sPhaseCount,
    rmsSec: typeof event.rmsSec === 'number' && Number.isFinite(event.rmsSec) ? event.rmsSec : null,
    uncertaintyKm:
      typeof event.uncertaintyKm === 'number' && Number.isFinite(event.uncertaintyKm)
        ? event.uncertaintyKm
        : null,
    azimuthalGapDeg:
      typeof event.azimuthalGapDeg === 'number' && Number.isFinite(event.azimuthalGapDeg)
        ? event.azimuthalGapDeg
        : null,
    quality: event.quality || 'Insuficiente',
    silentStations: evaluation.silentStations,
    stationEnergyEvidence:
      evaluation.stationEnergyEvidence.length > 0 ? evaluation.stationEnergyEvidence : undefined,
    discardRuleCode: evaluation.ruleCode || 'no_agency_publication_timeout',
    discardOrigin: options?.discardOrigin || 'automatico',
    confidence: evaluation.confidence || 'media',
    reason: evaluation.reason || 'Descartado automáticamente por falta de confirmación.',
    discardedAtUtc,
    outcomeStatus: 'pendiente',
    matchedInstitutionalId: null,
    matchedInstitutionalSource: null,
    matchedAtUtc: null,
    restoredAtUtc: null,
  };
}

/**
 * Reconciles previously discarded `qp-live-*` events against incoming institutional
 * bulletins to automatically flag false discards (falso_descarte) and confirm
 * true false positives after 30 minutes without agency corroboration.
 */
export function reconcileDiscardedWithInstitutionalBulletins(
  discardedEvents: DiscardedEventRecord[],
  institutionalEvents: SeismicEvent[],
  nowMs: number = Date.now()
): { updated: DiscardedEventRecord[]; changedCount: number } {
  const nowIso = new Date(nowMs).toISOString();
  let changedCount = 0;

  const updated = discardedEvents.map((rec) => {
    if (rec.restoredAtUtc) return rec;
    const originMs = new Date(rec.originTimeUtc).getTime();
    if (!Number.isFinite(originMs)) return rec;

    if (rec.outcomeStatus !== 'falso_descarte') {
      const match = institutionalEvents.find((inst) => {
        if (inst.internalId.startsWith('qp-live-') || inst.isSimulated) return false;
        const instMs = new Date(inst.originTimeUtc).getTime();
        if (!Number.isFinite(instMs)) return false;
        return (
          Math.abs(instMs - originMs) <= INSTITUTIONAL_MATCH_TIME_MS &&
          haversineKm(inst.latitude, inst.longitude, rec.latitude, rec.longitude) <= INSTITUTIONAL_MATCH_DIST_KM
        );
      });

      if (match) {
        changedCount += 1;
        return {
          ...rec,
          outcomeStatus: 'falso_descarte' as const,
          matchedInstitutionalId: match.internalId,
          matchedInstitutionalSource: match.source,
          matchedAtUtc: nowIso,
        };
      }
    }

    if (
      (!rec.outcomeStatus || rec.outcomeStatus === 'pendiente') &&
      nowMs - originMs >= FALSE_POSITIVE_CONFIRM_AGE_MS
    ) {
      changedCount += 1;
      return {
        ...rec,
        outcomeStatus: 'confirmado_falso_positivo' as const,
      };
    }

    return rec;
  });

  return { updated, changedCount };
}

/**
 * Computes real empirical discard accuracy metrics from recorded outcomes.
 * Returns `empiricalPrecisionPct: null` when zero events have been adjudicated
 * so the UI never fabricates an accuracy percentage.
 */
export function computeDiscardAccuracyMetrics(
  discardedEvents: DiscardedEventRecord[]
): DiscardAccuracyMetrics {
  const active = discardedEvents.filter((d) => !d.restoredAtUtc);
  const confirmedFalsePositives = active.filter(
    (d) => d.outcomeStatus === 'confirmado_falso_positivo'
  ).length;
  const falseDiscards = active.filter((d) => d.outcomeStatus === 'falso_descarte').length;
  const pendingEvaluation = active.length - confirmedFalsePositives - falseDiscards;
  const adjudicated = confirmedFalsePositives + falseDiscards;

  const empiricalPrecisionPct =
    adjudicated > 0 ? Number(((confirmedFalsePositives / adjudicated) * 100).toFixed(1)) : null;

  const adjLabel = adjudicated === 1 ? 'descarte evaluado' : 'descartes evaluados';
  const fpLabel =
    confirmedFalsePositives === 1 ? 'falso positivo confirmado' : 'falsos positivos confirmados';
  const fdLabel = falseDiscards === 1 ? 'falso descarte' : 'falsos descartes';
  const note =
    adjudicated === 0
      ? 'Sin muestra suficiente aún: se requieren eventos descartados contrastados >30 min contra USGS/EMSC/GEOFON.'
      : `Calculado sobre ${adjudicated} ${adjLabel} (${confirmedFalsePositives} ${fpLabel}, ${falseDiscards} ${fdLabel}).`;

  return {
    totalDiscarded: active.length,
    confirmedFalsePositives,
    falseDiscards,
    pendingEvaluation,
    empiricalPrecisionPct,
    note,
  };
}

export function filterOutDiscardedEvents<T extends { internalId: string }>(
  events: T[],
  discardedIds: Set<string> | string[]
): T[] {
  const idSet = discardedIds instanceof Set ? discardedIds : new Set(discardedIds);
  if (idSet.size === 0) return events;
  return events.filter((ev) => !idSet.has(ev.internalId));
}

/**
 * Projects a non-restored DiscardedEventRecord into a SeismicEvent strictly for
 * archival display in the full Panama Seismic Catalog (never for OperationsCenter active feeds).
 */
export function buildCatalogEventFromDiscarded(rec: DiscardedEventRecord): SeismicEvent {
  const status =
    rec.discardOrigin === 'manual'
      ? 'Evento descartado manualmente'
      : 'Evento descartado automáticamente';

  return {
    internalId: rec.internalId,
    externalId: rec.internalId,
    source: 'QuakePa (Descartado)',
    sourceCatalog: 'QuakePa',
    originTimeUtc: rec.originTimeUtc,
    receivedTimeUtc: rec.discardedAtUtc,
    latitude: rec.latitude,
    longitude: rec.longitude,
    depthKm: rec.depthKm,
    magnitude: rec.magnitude,
    magnitudeType: rec.magnitudeType,
    region: rec.region,
    province: rec.province,
    eventType: 'earthquake',
    status,
    classification: 'calculado',
    observationCount: rec.stationCount,
    uncertaintyKm: rec.uncertaintyKm,
    rmsSec: rec.rmsSec,
    quality: rec.quality,
    azimuthalGapDeg: rec.azimuthalGapDeg,
    participatingStations: [...rec.participatingStations],
    discardInfo: {
      ...rec,
      participatingStations: [...rec.participatingStations],
      silentStations: [...rec.silentStations],
    },
    revisions: [
      {
        version: 1,
        timestampUtc: rec.discardedAtUtc,
        source: 'QuakePa',
        latitude: rec.latitude,
        longitude: rec.longitude,
        depthKm: rec.depthKm,
        magnitude: rec.magnitude,
        magnitudeType: rec.magnitudeType,
        status,
        notes: rec.reason,
        classification: 'calculado',
      },
    ],
  };
}

/**
 * Merges non-restored discarded events into the full Panama Seismic Catalog list
 * sorted newest-first without duplicating events already active or restored.
 */
export function mergeDiscardedIntoCatalog(
  activeEvents: SeismicEvent[],
  discardedEvents: DiscardedEventRecord[]
): SeismicEvent[] {
  if (discardedEvents.length === 0) return activeEvents;
  const activeIds = new Set(activeEvents.map((e) => e.internalId));
  const extra: SeismicEvent[] = [];

  for (const rec of discardedEvents) {
    if (rec.restoredAtUtc) continue;
    if (activeIds.has(rec.internalId)) continue;
    extra.push(buildCatalogEventFromDiscarded(rec));
  }

  if (extra.length === 0) return activeEvents;

  return [...activeEvents, ...extra].sort((a, b) => {
    const tA = new Date(a.originTimeUtc).getTime();
    const tB = new Date(b.originTimeUtc).getTime();
    return (Number.isFinite(tB) ? tB : 0) - (Number.isFinite(tA) ? tA : 0);
  });
}
