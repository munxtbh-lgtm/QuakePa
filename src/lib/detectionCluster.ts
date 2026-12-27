import type {
  DetectionResult,
  EarlyCandidateEvent,
  SeismicEvent,
  SeismicStation,
} from '../types/seismic.ts';
import { haversineKm } from './geoPanama.ts';
import { computeStationPhaseDetectability } from './wavePropagation.ts';

export interface ClusterAlertDecision {
  isCluster: boolean;
  isEarlyCandidateTwoStations: boolean;
  stage: 'individual' | 'candidato_temprano' | 'cluster_validado';
  clusterStationCount: number;
  clusterStations: string[];
  shouldPlayPWaveSound: boolean;
  shouldPlayClusterSound: boolean;
  shouldSpeakClusterAlert: boolean;
}

/**
 * Evaluates raw FDSN STA/LTA detections strictly so single-station noise triggers
 * never fire voice announcements or P-wave sounds without an active multi-station cluster
 * or visible P/S waves on the map. Two-station compatibility can expose an early evaluation
 * state without lowering the confirmed clusterMinStations requirement.
 */
export function evaluateDetectionClusterAlert(params: {
  incomingDetections: DetectionResult[];
  recentDetections: DetectionResult[];
  clusterMinStations?: number;
  hasVisibleWavefront: boolean;
  nowMs?: number;
  windowMs?: number;
}): ClusterAlertDecision {
  const {
    incomingDetections,
    recentDetections,
    clusterMinStations = 3,
    hasVisibleWavefront,
    nowMs = Date.now(),
    windowMs = 60_000,
  } = params;

  if (incomingDetections.length === 0) {
    return {
      isCluster: false,
      isEarlyCandidateTwoStations: false,
      stage: 'individual',
      clusterStationCount: 0,
      clusterStations: [],
      shouldPlayPWaveSound: false,
      shouldPlayClusterSound: false,
      shouldSpeakClusterAlert: false,
    };
  }

  const requiredStations = Math.max(1, Math.min(6, Math.round(clusterMinStations)));
  const stationSet = new Set<string>();

  for (const det of [...incomingDetections, ...recentDetections]) {
    const detMs = new Date(det.detectedAtUtc).getTime();
    if (!Number.isFinite(detMs)) continue;
    const ageMs = nowMs - detMs;
    if (ageMs >= -30_000 && ageMs <= windowMs) {
      stationSet.add(`${det.network}.${det.station}`);
    }
  }

  const clusterStations = Array.from(stationSet);
  const isCluster = clusterStations.length >= requiredStations;
  const isEarlyCandidateTwoStations = !isCluster && clusterStations.length === 2;
  const stage: ClusterAlertDecision['stage'] = isCluster
    ? 'cluster_validado'
    : isEarlyCandidateTwoStations
    ? 'candidato_temprano'
    : 'individual';

  return {
    isCluster,
    isEarlyCandidateTwoStations,
    stage,
    clusterStationCount: clusterStations.length,
    clusterStations,
    shouldPlayPWaveSound: isCluster && hasVisibleWavefront,
    shouldPlayClusterSound: isCluster && !hasVisibleWavefront,
    shouldSpeakClusterAlert: isCluster,
  };
}

/**
 * Sorts seismic events strictly newest-first by originTimeUtc (fallback receivedTimeUtc),
 * ensuring index 0 is always the most recent earthquake for OperationsCenter monitoring.
 */
export function sortEventsNewestFirst(events: SeismicEvent[]): SeismicEvent[] {
  return [...events].sort((a, b) => {
    const tA = new Date(a.originTimeUtc).getTime();
    const tB = new Date(b.originTimeUtc).getTime();
    const validA = Number.isFinite(tA) ? tA : Number.NEGATIVE_INFINITY;
    const validB = Number.isFinite(tB) ? tB : Number.NEGATIVE_INFINITY;
    if (validB !== validA) return validB - validA;

    const rA = new Date(a.receivedTimeUtc).getTime();
    const rB = new Date(b.receivedTimeUtc).getTime();
    return (Number.isFinite(rB) ? rB : 0) - (Number.isFinite(rA) ? rA : 0);
  });
}

export interface ClusterBoxBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  stationCount: number;
}

/**
 * Computes the thin unfilled bounding-box frame enclosing currently activated cluster stations.
 * Disappears automatically once BOTH the P-wave and S-wave have been detected.
 */
export function computeClusterBoxBounds(params: {
  activatedStations: Array<{ latitude: number; longitude: number }>;
  clusterMinStations?: number;
  pDetected: boolean;
  sDetected: boolean;
  padDeg?: number;
  minHalfSpanDeg?: number;
}): ClusterBoxBounds | null {
  const {
    activatedStations,
    clusterMinStations = 3,
    pDetected,
    sDetected,
    padDeg = 0.12,
    minHalfSpanDeg = 0.22,
  } = params;

  const requiredStations = Math.max(1, Math.min(6, Math.round(clusterMinStations)));
  if (activatedStations.length < requiredStations) return null;
  if (pDetected && sDetected) return null;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;

  for (const s of activatedStations) {
    if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;
    if (s.latitude < minLat) minLat = s.latitude;
    if (s.latitude > maxLat) maxLat = s.latitude;
    if (s.longitude < minLon) minLon = s.longitude;
    if (s.longitude > maxLon) maxLon = s.longitude;
  }

  if (!Number.isFinite(minLat) || !Number.isFinite(minLon)) return null;

  const centerLat = (minLat + maxLat) / 2;
  const centerLon = (minLon + maxLon) / 2;
  const halfLat = Math.max(minHalfSpanDeg, (maxLat - minLat) / 2 + padDeg);
  const halfLon = Math.max(minHalfSpanDeg, (maxLon - minLon) / 2 + padDeg);

  return {
    minLat: Number((centerLat - halfLat).toFixed(5)),
    maxLat: Number((centerLat + halfLat).toFixed(5)),
    minLon: Number((centerLon - halfLon).toFixed(5)),
    maxLon: Number((centerLon + halfLon).toFixed(5)),
    stationCount: activatedStations.length,
  };
}

export interface ClusterSquareCell {
  key: string;
  row: number;
  col: number;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  stationCount: number;
}

/**
 * Snaps activated cluster stations onto a uniform grid of crisp, equal-sized squares
 * (Tetris-style expansion) so adding distant stations adds neighboring squares instead
 * of stretching one huge rectangle across the map.
 * Disappears automatically once BOTH the P-wave and S-wave have been detected.
 */
export function computeClusterSquareCells(params: {
  activatedStations: Array<{ latitude: number; longitude: number }>;
  clusterMinStations?: number;
  pDetected: boolean;
  sDetected: boolean;
  cellSizeDeg?: number;
  referenceLatDeg?: number;
}): ClusterSquareCell[] {
  const {
    activatedStations,
    clusterMinStations = 3,
    pDetected,
    sDetected,
    cellSizeDeg = 0.42,
    referenceLatDeg = 8.5,
  } = params;

  const requiredStations = Math.max(1, Math.min(6, Math.round(clusterMinStations)));
  if (activatedStations.length < requiredStations) return [];
  if (pDetected && sDetected) return [];

  const cosRef = Math.max(0.2, Math.cos((referenceLatDeg * Math.PI) / 180));
  const cellLatDeg = Math.max(0.15, cellSizeDeg);
  // Adjust longitude step by 1/cos(lat) so every tile renders as a true visual square in Web Mercator
  const cellLonDeg = cellLatDeg / cosRef;

  const cells = new Map<string, ClusterSquareCell>();
  for (const s of activatedStations) {
    if (!Number.isFinite(s.latitude) || !Number.isFinite(s.longitude)) continue;
    const row = Math.floor(s.latitude / cellLatDeg);
    const col = Math.floor(s.longitude / cellLonDeg);
    const key = `${row}:${col}`;
    const existing = cells.get(key);
    if (existing) {
      existing.stationCount += 1;
    } else {
      const minLat = Number((row * cellLatDeg).toFixed(5));
      const maxLat = Number(((row + 1) * cellLatDeg).toFixed(5));
      const minLon = Number((col * cellLonDeg).toFixed(5));
      const maxLon = Number(((col + 1) * cellLonDeg).toFixed(5));
      cells.set(key, { key, row, col, minLat, maxLat, minLon, maxLon, stationCount: 1 });
    }
  }

  return Array.from(cells.values()).sort((a, b) => a.row - b.row || a.col - b.col);
}

export interface ClusterVisualStateInput {
  stations: SeismicStation[];
  visibleStationIds?: Set<string>;
  detections?: DetectionResult[];
  earlyCandidates?: EarlyCandidateEvent[];
  selectedEvent?: SeismicEvent | null;
  waveElapsedSec?: number;
  waveFinished?: boolean;
  wavePlaying?: boolean;
  vpKmS?: number;
  vsKmS?: number;
  clusterMinStations?: number;
  nowMs?: number;
  detectionWindowMs?: number;
}

export interface ResolvedClusterVisualState {
  blinkingStationIds: Set<string>;
  clusterStationIds: Set<string>;
  activatedStations: Array<{ id: string; latitude: number; longitude: number }>;
  stationPhaseById: Map<string, 'DET' | 'P' | 'S'>;
  stationNoteById: Map<string, { etaNote?: string; snrRejectedNote?: string }>;
  pDetected: boolean;
  sDetected: boolean;
  extraVisibleStationIds: Set<string>;
}

export function isOperationalStationStatus(
  status: SeismicStation['availabilityStatus'] | undefined | null
): boolean {
  return status === 'transmision_confirmada' || status === 'retrasada';
}

function stationStatusRank(status: SeismicStation['availabilityStatus'] | undefined | null): number {
  if (status === 'transmision_confirmada') return 3;
  if (status === 'retrasada') return 2;
  if (status === 'desconocido') return 1;
  return 0;
}

/**
 * Resolves the unified visual state (station blinking + Tetris green cluster squares)
 * from active STA/LTA detections, backend earlyCandidates, live event participatingStations,
 * and wavefront arrivals. Strictly ensures:
 * - Offline / unknown stations never blink.
 * - Both detectedAtWallUtc and detectedAtUtc are checked so packet transport lag never drops an active cluster.
 * - P+S completion requires >= clusterMinStations completing S (a single close station reaching tS never destroys boxes prematurely).
 */
export function resolveClusterVisualState(
  input: ClusterVisualStateInput
): ResolvedClusterVisualState {
  const {
    stations,
    visibleStationIds,
    detections = [],
    earlyCandidates = [],
    selectedEvent = null,
    waveElapsedSec = 0,
    waveFinished = false,
    wavePlaying = false,
    vpKmS = 5.8,
    vsKmS = 3.35,
    clusterMinStations = 3,
    nowMs = Date.now(),
    detectionWindowMs = 150_000,
  } = input;

  const requiredStations = Math.max(1, Math.min(6, Math.round(clusterMinStations || 3)));
  const stationById = new Map<string, SeismicStation>();
  for (const s of stations) {
    const existing = stationById.get(s.id);
    if (!existing || stationStatusRank(s.availabilityStatus) > stationStatusRank(existing.availabilityStatus)) {
      stationById.set(s.id, s);
    }
  }

  // 1. Live STA/LTA detections (accommodate buffered EarthScope / RS packets via wall arrival clock fallback)
  const detectedStationIds = new Set<string>();
  for (const d of detections) {
    const detMs = new Date(d.detectedAtUtc).getTime();
    const wallMs = d.detectedAtWallUtc ? new Date(d.detectedAtWallUtc).getTime() : NaN;
    const refMs =
      Number.isFinite(wallMs) && Number.isFinite(detMs)
        ? Math.max(wallMs, detMs)
        : Number.isFinite(wallMs)
        ? wallMs
        : detMs;
    if (!Number.isFinite(refMs)) continue;
    const ageMs = nowMs - refMs;
    if (ageMs >= -30_000 && ageMs <= detectionWindowMs) {
      detectedStationIds.add(`${d.network}.${d.station}`);
    }
  }

  // 2. Backend active earlyCandidates (en_evaluacion / cluster_validado / preliminar)
  const candidateStationIds = new Set<string>();
  const candidatePStations = new Set<string>();
  const candidateSStations = new Set<string>();
  const candidateWindowMs = Math.max(detectionWindowMs, 180_000);
  for (const cand of earlyCandidates) {
    if (
      cand.stage !== 'en_evaluacion' &&
      cand.stage !== 'cluster_validado' &&
      cand.stage !== 'preliminar'
    ) {
      continue;
    }
    const updMs = new Date(cand.updatedAtUtc).getTime();
    if (!Number.isFinite(updMs)) continue;
    const ageMs = nowMs - updMs;
    if (ageMs < -30_000 || ageMs > candidateWindowMs) continue;

    for (const id of cand.stations || []) {
      candidateStationIds.add(id);
    }
    for (const p of cand.picks || []) {
      const id = `${p.network}.${p.station}`;
      if (p.phaseType === 'P') candidatePStations.add(id);
      if (p.phaseType === 'S') candidateSStations.add(id);
    }
  }

  // 3. Active real event window (before wave finishes)
  const eventAgeMs = selectedEvent
    ? nowMs - new Date(selectedEvent.originTimeUtc).getTime()
    : Infinity;
  const isActiveRealEventWindow = Boolean(
    selectedEvent &&
      !selectedEvent.isSimulated &&
      !selectedEvent.isHistorical &&
      Number.isFinite(eventAgeMs) &&
      eventAgeMs >= -30_000 &&
      eventAgeMs <= 180_000
  );
  const eventParticipatingIds = new Set<string>();
  const eventPStations = new Set<string>();
  const eventSStations = new Set<string>();
  if (isActiveRealEventWindow && !waveFinished && selectedEvent) {
    for (const id of selectedEvent.participatingStations || []) {
      eventParticipatingIds.add(id);
    }
    for (const p of selectedEvent.participatingPhases || []) {
      const id = `${p.network}.${p.station}`;
      if (p.phaseType === 'P') eventPStations.add(id);
      if (p.phaseType === 'S') eventSStations.add(id);
    }
  }

  // 4. Wavefront arrivals across operational stations
  const waveActive = Boolean(selectedEvent && waveElapsedSec > 0 && !waveFinished);
  const depth = Math.max(0, selectedEvent?.depthKm ?? 10);
  const snrWavePhase = new Map<string, 'P' | 'S'>();
  const geomWavePhase = new Map<string, 'P' | 'S'>();
  const stationNoteById = new Map<string, { etaNote?: string; snrRejectedNote?: string }>();
  const snrWavePIds = new Set<string>();
  const snrWaveSIds = new Set<string>();
  const geomWavePIds = new Set<string>();
  const geomWaveSIds = new Set<string>();

  if (waveActive && selectedEvent) {
    for (const sta of stationById.values()) {
      if (!isOperationalStationStatus(sta.availabilityStatus)) continue;

      const dHoriz = haversineKm(
        selectedEvent.latitude,
        selectedEvent.longitude,
        sta.latitude,
        sta.longitude
      );
      const dHypo = Math.sqrt(dHoriz * dHoriz + depth * depth);
      const tP = dHypo / Math.max(0.1, vpKmS);
      const tS = dHypo / Math.max(0.1, vsKmS);
      const detect = computeStationPhaseDetectability(sta, selectedEvent.magnitude, dHypo);

      if (waveElapsedSec >= tP) {
        geomWavePIds.add(sta.id);
        geomWavePhase.set(sta.id, waveElapsedSec >= tS ? 'S' : 'P');
      }
      if (waveElapsedSec >= tS) {
        geomWaveSIds.add(sta.id);
      }

      if (waveElapsedSec >= tS && detect.sDetectable) {
        snrWavePhase.set(sta.id, 'S');
        snrWavePIds.add(sta.id);
        snrWaveSIds.add(sta.id);
        stationNoteById.set(sta.id, {
          etaNote: `Onda S sobre umbral SNR estimado (t=${tS.toFixed(1)}s · req. M≥${detect.minMagForS}; proyección cinemática)`,
        });
      } else if (waveElapsedSec >= tP && detect.pDetectable) {
        snrWavePhase.set(sta.id, 'P');
        snrWavePIds.add(sta.id);
        stationNoteById.set(sta.id, {
          etaNote: `Onda P sobre umbral SNR estimado (t=${tP.toFixed(1)}s · req. M≥${detect.minMagForP}; proyección cinemática)`,
        });
      } else if (waveElapsedSec >= tP) {
        stationNoteById.set(sta.id, { snrRejectedNote: detect.reason });
      }
    }
  }

  // Real/replay live wave propagation triggers cluster_activacion audio on geometric P arrivals
  // even when magnitude is temporarily null or below synthetic AM geophone threshold.
  const useGeometricWaveCluster = Boolean(
    waveActive &&
      selectedEvent &&
      !selectedEvent.isSimulated &&
      (wavePlaying || isActiveRealEventWindow) &&
      geomWavePIds.size >= requiredStations &&
      snrWavePIds.size < requiredStations
  );
  const activeWavePhase = useGeometricWaveCluster ? geomWavePhase : snrWavePhase;
  const activeWavePIds = useGeometricWaveCluster ? geomWavePIds : snrWavePIds;
  const activeWaveSIds = useGeometricWaveCluster ? geomWaveSIds : snrWaveSIds;

  // 5. Merge active/delayed operational stations into blinking set & cluster box pool
  const blinkingStationIds = new Set<string>();
  const clusterStationIds = new Set<string>();
  const activatedStations: Array<{ id: string; latitude: number; longitude: number }> = [];
  const stationPhaseById = new Map<string, 'DET' | 'P' | 'S'>();
  const extraVisibleStationIds = new Set<string>();

  for (const [id, sta] of stationById.entries()) {
    if (!isOperationalStationStatus(sta.availabilityStatus)) continue;

    const hasDet = detectedStationIds.has(id);
    const inCand = candidateStationIds.has(id);
    const inEventCluster = eventParticipatingIds.has(id);
    const wavePhase = activeWavePhase.get(id) || null;

    if (hasDet || inCand || inEventCluster || wavePhase !== null) {
      blinkingStationIds.add(id);
      clusterStationIds.add(id);
      activatedStations.push({ id, latitude: sta.latitude, longitude: sta.longitude });
      stationPhaseById.set(
        id,
        hasDet || inCand || inEventCluster ? 'DET' : (wavePhase as 'P' | 'S')
      );
      if (visibleStationIds && !visibleStationIds.has(id)) {
        extraVisibleStationIds.add(id);
      }
    }
  }

  // 6. Evaluate cluster-level P & S completion (only counting operational stations)
  const totalPStations = new Set<string>([
    ...Array.from(detectedStationIds).filter((id) => isOperationalStationStatus(stationById.get(id)?.availabilityStatus)),
    ...Array.from(candidateStationIds).filter((id) => isOperationalStationStatus(stationById.get(id)?.availabilityStatus)),
    ...Array.from(candidatePStations).filter((id) => isOperationalStationStatus(stationById.get(id)?.availabilityStatus)),
    ...Array.from(eventPStations).filter((id) => isOperationalStationStatus(stationById.get(id)?.availabilityStatus)),
    ...activeWavePIds,
  ]);
  const pDetected =
    totalPStations.size >= requiredStations || activatedStations.length >= requiredStations;

  const sDetected = waveActive
    ? activeWaveSIds.size >= requiredStations
    : candidateSStations.size >= requiredStations ||
      (isActiveRealEventWindow && eventSStations.size >= requiredStations);

  return {
    blinkingStationIds,
    clusterStationIds,
    activatedStations,
    stationPhaseById,
    stationNoteById,
    pDetected,
    sDetected,
    extraVisibleStationIds,
  };
}



