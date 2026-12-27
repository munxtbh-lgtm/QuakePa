import type {
  EpicenterRelocationRecord,
  MagnitudeType,
  SeismicEvent,
} from '../types/seismic.ts';
import { haversineKm, isValidCoordinate } from './geoPanama.ts';

/** Minimum horizontal shift (km) to treat a solution update as a genuine geographic relocation. */
export const MIN_GEOGRAPHIC_RELOCATION_KM = 0.15;

/** Same coordinate dedup tolerance (km) when normalizing concurrent or persisted records. */
const DUPLICATE_COORD_KM = 0.05;

export interface CandidateRelocationSolution {
  nextLatitude: number;
  nextLongitude: number;
  nextDepthKm?: number | null;
  nextMagnitude?: number | null;
  nextMagnitudeType?: MagnitudeType;
  nextSolutionId: string;
  timestampUtc: string;
  source: string;
  quality?: SeismicEvent['quality'];
  rmsSec?: number | null;
  uncertaintyKm?: number | null;
  forceDiscardReason?: string;
}

export function validateCandidateRelocationSolution(
  candidate: CandidateRelocationSolution
): { valid: boolean; reason?: string } {
  if (candidate.forceDiscardReason) {
    return { valid: false, reason: candidate.forceDiscardReason };
  }
  if (!isValidCoordinate(candidate.nextLatitude, candidate.nextLongitude)) {
    return { valid: false, reason: 'Coordenadas hipocentrales inválidas' };
  }
  if (candidate.quality === 'Insuficiente') {
    return { valid: false, reason: 'Solución descartada: calidad insuficiente' };
  }
  if (
    candidate.rmsSec !== undefined &&
    candidate.rmsSec !== null &&
    Number.isFinite(candidate.rmsSec) &&
    candidate.rmsSec > 1.25
  ) {
    return {
      valid: false,
      reason: `Solución descartada: RMS residual excesivo (${candidate.rmsSec.toFixed(2)} s > 1.25 s)`,
    };
  }
  if (
    candidate.uncertaintyKm !== undefined &&
    candidate.uncertaintyKm !== null &&
    Number.isFinite(candidate.uncertaintyKm) &&
    candidate.uncertaintyKm > 48
  ) {
    return {
      valid: false,
      reason: `Solución descartada: incertidumbre horizontal excesiva (±${candidate.uncertaintyKm} km > 48 km)`,
    };
  }
  return { valid: true };
}

/**
 * Normalizes a relocation history list:
 * - Chronologically orders 'valida' entries by timestampUtc ascending (preserving tie order)
 * - Removes duplicate coordinates or duplicate solutionId transitions
 * - Renumbers valid entries sequentially (1, 2, 3...)
 * - Keeps 'descartada' technical audit entries with relocationNumber: null
 */
export function normalizeRelocationHistory(
  records: EpicenterRelocationRecord[] | undefined | null
): EpicenterRelocationRecord[] {
  if (!records || records.length === 0) return [];

  const validList: EpicenterRelocationRecord[] = [];
  const discardedList: EpicenterRelocationRecord[] = [];
  const seenValidKey = new Set<string>();
  const seenDiscardedKey = new Set<string>();

  for (const rec of records) {
    if (!isValidCoordinate(rec.latitude, rec.longitude)) continue;

    if (rec.validationState === 'descartada') {
      const dKey = `${rec.solutionId}|${rec.timestampUtc}|${rec.latitude.toFixed(4)}|${rec.longitude.toFixed(4)}`;
      if (seenDiscardedKey.has(dKey)) continue;
      seenDiscardedKey.add(dKey);
      discardedList.push({
        ...rec,
        relocationNumber: null,
        validationState: 'descartada',
      });
      continue;
    }

    const vKey = `${rec.solutionId}|${rec.nextSolutionId || ''}|${rec.latitude.toFixed(4)}|${rec.longitude.toFixed(4)}`;
    if (seenValidKey.has(vKey)) continue;
    const isDuplicateSpatial = validList.some(
      (existing) =>
        haversineKm(existing.latitude, existing.longitude, rec.latitude, rec.longitude) <
          DUPLICATE_COORD_KM &&
        existing.nextSolutionId === rec.nextSolutionId &&
        existing.solutionId === rec.solutionId
    );
    if (isDuplicateSpatial) continue;

    seenValidKey.add(vKey);
    validList.push({ ...rec, validationState: 'valida' });
  }

  validList.sort((a, b) => {
    const tA = new Date(a.timestampUtc).getTime();
    const tB = new Date(b.timestampUtc).getTime();
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) {
      return tA - tB;
    }
    const nA = a.relocationNumber ?? Number.MAX_SAFE_INTEGER;
    const nB = b.relocationNumber ?? Number.MAX_SAFE_INTEGER;
    if (nA !== nB) return nA - nB;
    return a.solutionId.localeCompare(b.solutionId);
  });

  // Deduplicate adjacent identical geographic spots caused by concurrent updates
  const dedupedValid: EpicenterRelocationRecord[] = [];
  for (const item of validList) {
    const prev = dedupedValid[dedupedValid.length - 1];
    if (
      prev &&
      haversineKm(prev.latitude, prev.longitude, item.latitude, item.longitude) < DUPLICATE_COORD_KM
    ) {
      continue;
    }
    dedupedValid.push({
      ...item,
      relocationNumber: dedupedValid.length + 1,
      validationState: 'valida',
    });
  }

  return [...dedupedValid, ...discardedList];
}

/**
 * Evaluates a relocation candidate against the current accepted event position.
 * - If candidate fails validation: records technical 'descartada' audit entry ONLY and preserves current epicenter.
 * - If geographic shift < MIN_GEOGRAPHIC_RELOCATION_KM (e.g. mag-only, depth-only, metadata-only):
 *   does NOT record a relocation position.
 * - Otherwise preserves the previous epicenter coordinate in relocationHistory numbered chronologically.
 */
export function evaluateRelocationTransition(
  currentEvent: SeismicEvent,
  candidate: CandidateRelocationSolution
): {
  acceptedGeographicRelocation: boolean;
  validationState: 'valida' | 'descartada' | 'sin_cambio_geografico';
  rejectionReason?: string;
  updatedHistory: EpicenterRelocationRecord[];
} {
  const existing = currentEvent.relocationHistory || [];
  const check = validateCandidateRelocationSolution(candidate);

  if (!check.valid) {
    const discardedEntry: EpicenterRelocationRecord = {
      relocationNumber: null,
      latitude: isValidCoordinate(candidate.nextLatitude, candidate.nextLongitude)
        ? candidate.nextLatitude
        : currentEvent.latitude,
      longitude: isValidCoordinate(candidate.nextLatitude, candidate.nextLongitude)
        ? candidate.nextLongitude
        : currentEvent.longitude,
      timestampUtc: candidate.timestampUtc,
      magnitude:
        candidate.nextMagnitude !== undefined ? candidate.nextMagnitude : currentEvent.magnitude,
      magnitudeType: candidate.nextMagnitudeType || currentEvent.magnitudeType,
      depthKm: candidate.nextDepthKm !== undefined ? candidate.nextDepthKm : currentEvent.depthKm,
      solutionId: candidate.nextSolutionId,
      validationState: 'descartada',
      nextSolutionId: null,
      rejectionReason: check.reason,
      source: candidate.source,
    };
    return {
      acceptedGeographicRelocation: false,
      validationState: 'descartada',
      rejectionReason: check.reason,
      updatedHistory: normalizeRelocationHistory([...existing, discardedEntry]),
    };
  }

  const displacementKm = haversineKm(
    currentEvent.latitude,
    currentEvent.longitude,
    candidate.nextLatitude,
    candidate.nextLongitude
  );

  if (!Number.isFinite(displacementKm) || displacementKm < MIN_GEOGRAPHIC_RELOCATION_KM) {
    return {
      acceptedGeographicRelocation: false,
      validationState: 'sin_cambio_geografico',
      updatedHistory: normalizeRelocationHistory(existing),
    };
  }

  const lastRev =
    currentEvent.revisions && currentEvent.revisions.length > 0
      ? currentEvent.revisions[currentEvent.revisions.length - 1]
      : null;
  const prevSolutionId = `${currentEvent.internalId}:rev-${lastRev?.version ?? 1}`;
  const prevTimestampUtc =
    lastRev?.timestampUtc || currentEvent.receivedTimeUtc || currentEvent.originTimeUtc;

  // Guard against duplicate transition when the same posterior solution or exact previous coords were already recorded
  const validSoFar = normalizeRelocationHistory(existing).filter(
    (r) => r.validationState === 'valida'
  );
  const alreadyRecordedSameTransition = validSoFar.some(
    (r) =>
      r.nextSolutionId === candidate.nextSolutionId ||
      (r.solutionId === prevSolutionId &&
        haversineKm(r.latitude, r.longitude, currentEvent.latitude, currentEvent.longitude) <
          DUPLICATE_COORD_KM)
  );
  if (alreadyRecordedSameTransition) {
    return {
      acceptedGeographicRelocation: false,
      validationState: 'sin_cambio_geografico',
      updatedHistory: normalizeRelocationHistory(existing),
    };
  }

  const newValidEntry: EpicenterRelocationRecord = {
    relocationNumber: validSoFar.length + 1,
    latitude: currentEvent.latitude,
    longitude: currentEvent.longitude,
    timestampUtc: prevTimestampUtc,
    magnitude: currentEvent.magnitude,
    magnitudeType: currentEvent.magnitudeType,
    depthKm: currentEvent.depthKm,
    solutionId: prevSolutionId,
    validationState: 'valida',
    nextSolutionId: candidate.nextSolutionId,
    nextLatitude: candidate.nextLatitude,
    nextLongitude: candidate.nextLongitude,
    displacementKm: Number(displacementKm.toFixed(2)),
    source: lastRev?.source || currentEvent.source,
  };

  return {
    acceptedGeographicRelocation: true,
    validationState: 'valida',
    updatedHistory: normalizeRelocationHistory([...existing, newValidEntry]),
  };
}

export function mergeRelocationHistories(
  ...lists: Array<EpicenterRelocationRecord[] | undefined | null>
): EpicenterRelocationRecord[] {
  const combined: EpicenterRelocationRecord[] = [];
  for (const list of lists) {
    if (list && list.length > 0) {
      combined.push(...list);
    }
  }
  return normalizeRelocationHistory(combined);
}

/**
 * Returns ONLY valid historical epicenter coordinates eligible for rendering as gray numbered circles,
 * ordered strictly chronologically (1, 2, 3...) and excluding any position matching the current epicenter.
 * Falls back gracefully to legacy `event.revisions` only when structured `relocationHistory` is absent.
 */
export function getRenderablePreviousRelocations(
  event: SeismicEvent | null | undefined
): EpicenterRelocationRecord[] {
  if (!event) return [];

  if (event.relocationHistory && event.relocationHistory.length > 0) {
    const valid = normalizeRelocationHistory(event.relocationHistory)
      .filter((r) => r.validationState === 'valida')
      .filter(
        (r) =>
          haversineKm(r.latitude, r.longitude, event.latitude, event.longitude) >=
          MIN_GEOGRAPHIC_RELOCATION_KM
      );
    return valid.map((r, idx) => ({
      ...r,
      relocationNumber: idx + 1,
    }));
  }

  // Backwards-compatible derivation for legacy cached events without explicit relocationHistory
  if (!event.revisions || event.revisions.length <= 1) return [];
  const sortedRevs = [...event.revisions].sort((a, b) => {
    const tA = new Date(a.timestampUtc).getTime();
    const tB = new Date(b.timestampUtc).getTime();
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) return tA - tB;
    return a.version - b.version;
  });

  const legacy: EpicenterRelocationRecord[] = [];
  for (let i = 0; i < sortedRevs.length; i++) {
    const rev = sortedRevs[i];
    if (!isValidCoordinate(rev.latitude, rev.longitude)) continue;
    // Exclude final point equal to current epicenter
    if (
      haversineKm(rev.latitude, rev.longitude, event.latitude, event.longitude) <
      MIN_GEOGRAPHIC_RELOCATION_KM
    ) {
      continue;
    }
    const prev = legacy[legacy.length - 1];
    if (
      prev &&
      haversineKm(prev.latitude, prev.longitude, rev.latitude, rev.longitude) <
        MIN_GEOGRAPHIC_RELOCATION_KM
    ) {
      continue;
    }
    const nextRev = sortedRevs[i + 1];
    legacy.push({
      relocationNumber: legacy.length + 1,
      latitude: rev.latitude,
      longitude: rev.longitude,
      timestampUtc: rev.timestampUtc,
      magnitude: rev.magnitude,
      magnitudeType: rev.magnitudeType,
      depthKm: rev.depthKm,
      solutionId: `${event.internalId}:rev-${rev.version}`,
      validationState: 'valida',
      nextSolutionId: nextRev ? `${event.internalId}:rev-${nextRev.version}` : null,
      source: rev.source,
    });
  }
  return legacy;
}

/**
 * Ensures incoming catalog/SSE updates never strip persisted relocationHistory cached on the client
 * (IndexedDB / React memory) when matching by internalId, reconciledFromId, or supersededIds.
 */
export function preserveRelocationHistoryOnEvents(
  incomingEvents: SeismicEvent[],
  existingEvents: SeismicEvent[],
  persistedHistoryById: Record<string, EpicenterRelocationRecord[]> = {}
): SeismicEvent[] {
  if (incomingEvents.length === 0) return incomingEvents;
  const existingById = new Map<string, SeismicEvent>();
  for (const ex of existingEvents) {
    existingById.set(ex.internalId, ex);
  }

  return incomingEvents.map((ev) => {
    const directExisting = existingById.get(ev.internalId);
    const reconciledExisting = ev.reconciledFromId
      ? existingById.get(ev.reconciledFromId)
      : undefined;
    const supersededHistories = (ev.supersededIds || []).flatMap((sid) => {
      const m = existingById.get(sid);
      return [
        ...(m?.relocationHistory || []),
        ...(persistedHistoryById[sid] || []),
      ];
    });

    const merged = mergeRelocationHistories(
      ev.relocationHistory,
      directExisting?.relocationHistory,
      persistedHistoryById[ev.internalId],
      reconciledExisting?.relocationHistory,
      ev.reconciledFromId ? persistedHistoryById[ev.reconciledFromId] : undefined,
      supersededHistories
    );

    if (merged.length === 0) return ev;
    return {
      ...ev,
      relocationHistory: merged,
    };
  });
}
