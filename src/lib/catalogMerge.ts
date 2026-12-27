import type { PossibleMatch, SeismicEvent } from '../types/seismic.ts';
import { haversineKm } from './geoPanama.ts';
import { mergeRelocationHistories } from './relocationHistory.ts';
import { applyEventCorrection, computePanamaShakeMap } from './shakeMapMmi.ts';

/**
 * Returns true only when EMSC is relaying an authoritative local/national catalog
 * (IGC / UPA / USGS) rather than a generic/untrusted regional bulletin (e.g. UNA/ke, EMSC/ae).
 */
export function isEmscIgcAuthority(ev: Pick<SeismicEvent, 'source' | 'rawStatus'>): boolean {
  return ev.source.toUpperCase() === 'EMSC' && /^\s*(IGC|UPA|USGS)\b/i.test(ev.rawStatus || '');
}

/**
 * Non-IGC/non-USGS EMSC events (e.g. UNA/ke, EMSC/ae, EMSC/ke) frequently exhibit
 * large location errors across Panama and must rank below QuakePa's own localizations.
 */
export function isUntrustedEmscLocation(ev: Pick<SeismicEvent, 'source' | 'rawStatus'>): boolean {
  return ev.source.toUpperCase() === 'EMSC' && !isEmscIgcAuthority(ev);
}

export interface AssociationConfig {
  maxTimeDiffSec: number;
  maxDistanceKm: number;
  maxMagDiff: number;
}

const DEFAULT_CONFIG: AssociationConfig = {
  maxTimeDiffSec: 45,
  maxDistanceKm: 75,
  maxMagDiff: 1.3,
};

/**
 * Compares events from multiple seismic catalogs (USGS, EMSC, GEOFON, local solutions)
 * using origin time, spatial geodesic distance, depth, and magnitude differences.
 * Does NOT merge uncertain duplicates blindly; instead preserves original records and
 * attaches cross-catalog association links with quantitative discrepancies.
 */
export function associateCatalogEvents(
  events: SeismicEvent[],
  config: AssociationConfig = DEFAULT_CONFIG
): SeismicEvent[] {
  const cloned: SeismicEvent[] = events.map((ev) => ({
    ...ev,
    possibleMatches: [],
  }));

  for (let i = 0; i < cloned.length; i++) {
    const a = cloned[i];
    const tA = new Date(a.originTimeUtc).getTime();
    if (Number.isNaN(tA)) continue;

    for (let j = i + 1; j < cloned.length; j++) {
      const b = cloned[j];
      if (a.source === b.source && a.externalId === b.externalId) continue;
      if (a.isSimulated !== b.isSimulated || a.isHistorical !== b.isHistorical) continue;

      const tB = new Date(b.originTimeUtc).getTime();
      if (Number.isNaN(tB)) continue;

      const originDiffSec = Math.abs(tA - tB) / 1000;
      if (originDiffSec > config.maxTimeDiffSec) continue;

      const distanceKm = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
      if (distanceKm > config.maxDistanceKm) continue;

      const magDiff =
        a.magnitude !== null && b.magnitude !== null
          ? Number(Math.abs(a.magnitude - b.magnitude).toFixed(2))
          : null;
      if (magDiff !== null && magDiff > config.maxMagDiff) continue;

      const matchForA: PossibleMatch = {
        eventId: b.internalId,
        source: b.source,
        externalId: b.externalId,
        distanceKm: Number(distanceKm.toFixed(1)),
        originDiffSec: Number(originDiffSec.toFixed(1)),
        magDiff,
      };
      const matchForB: PossibleMatch = {
        eventId: a.internalId,
        source: a.source,
        externalId: a.externalId,
        distanceKm: Number(distanceKm.toFixed(1)),
        originDiffSec: Number(originDiffSec.toFixed(1)),
        magDiff,
      };

      a.possibleMatches = [...(a.possibleMatches || []), matchForA];
      b.possibleMatches = [...(b.possibleMatches || []), matchForB];
    }
  }

  return cloned.sort(
    (a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime()
  );
}

function statusPriorityScore(ev: SeismicEvent): number {
  if (isUntrustedEmscLocation(ev)) return 10;
  const isReviewed =
    ev.rawStatus?.toLowerCase() === 'reviewed' ||
    ev.status === 'Evento revisado por fuente institucional';
  if (isReviewed) return 1000;
  if (ev.status === 'Evento publicado por fuente institucional') return 500;
  if (ev.classification === 'publicado_institucional') return 250;
  return 150; // Preliminary experimental QuakePa detection (above untrusted non-IGC EMSC)
}

function magnitudeTypePriorityScore(magType: SeismicEvent['magnitudeType']): number {
  switch (magType) {
    case 'Mww':
      return 45;
    case 'Mw':
      return 40;
    case 'mb':
      return 30;
    case 'Ms':
      return 25;
    case 'ML':
      return 20;
    case 'md':
      return 15;
    case 'm':
      return 8;
    default:
      return 5;
  }
}

function agencyPriorityScore(ev: Pick<SeismicEvent, 'source' | 'rawStatus'>): number {
  const s = ev.source.toUpperCase();
  if (s === 'USGS') return 80;
  if (isEmscIgcAuthority(ev)) return 65;
  if (s === 'GEOFON') return 50;
  if (s.includes('QUAKEPA')) return 35;
  if (isUntrustedEmscLocation(ev)) return 0;
  return 10;
}

export function eventQualityScore(ev: SeismicEvent): number {
  const hasMag = ev.magnitude !== null ? 50 : 0;
  const obsScore = Math.min(25, (ev.observationCount ?? 0) * 0.5);
  return (
    statusPriorityScore(ev) +
    hasMag +
    magnitudeTypePriorityScore(ev.magnitudeType) +
    agencyPriorityScore(ev) +
    obsScore
  );
}

const CONSOLIDATION_CONFIG: AssociationConfig = {
  maxTimeDiffSec: 90,
  maxDistanceKm: 120,
  maxMagDiff: 1.5,
};

/**
 * Consolidates cross-agency duplicate bulletins (USGS, EMSC, GEOFON, QuakePa live)
 * that represent the same physical earthquake into ONE canonical catalog row.
 * Always prioritizes reviewed bulletins over preliminary/automatic ones, then
 * stronger magnitude types (Mww/Mw > mb/ML/m) and institutional hierarchy,
 * while preserving discarded duplicates in `possibleMatches`, `revisions`, and `supersededIds`.
 */
export function consolidateCatalogEvents(
  events: SeismicEvent[],
  config: AssociationConfig = CONSOLIDATION_CONFIG
): SeismicEvent[] {
  if (events.length <= 1) {
    return [...events].sort(
      (a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime()
    );
  }

  const n = events.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const clusterSources = events.map((ev) => new Set([ev.source]));
  const clusterHasOnlyUntrustedEmsc = events.map((ev) => isUntrustedEmscLocation(ev));
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unionIfDisjointSources = (a: number, b: number, allowUntrustedEmscAbsorption = false) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const sa = clusterSources[ra];
    const sb = clusterSources[rb];
    const overlappingSources: string[] = [];
    for (const src of sa) {
      if (sb.has(src)) overlappingSources.push(src);
    }
    if (overlappingSources.length > 0) {
      const canAbsorbUntrustedEmsc =
        allowUntrustedEmscAbsorption &&
        overlappingSources.length === 1 &&
        overlappingSources[0].toUpperCase() === 'EMSC' &&
        (clusterHasOnlyUntrustedEmsc[ra] !== clusterHasOnlyUntrustedEmsc[rb]);
      if (!canAbsorbUntrustedEmsc) return; // Never put two distinct events from the same agency into one cluster
    }
    parent[rb] = ra;
    for (const src of sb) sa.add(src);
    clusterHasOnlyUntrustedEmsc[ra] =
      clusterHasOnlyUntrustedEmsc[ra] && clusterHasOnlyUntrustedEmsc[rb];
  };

  const candidateEdges: Array<{
    i: number;
    j: number;
    score: number;
    allowUntrustedEmscAbsorption: boolean;
  }> = [];

  for (let i = 0; i < n; i++) {
    const a = events[i];
    if (a.isSimulated || a.isHistorical) continue;
    const tA = new Date(a.originTimeUtc).getTime();
    if (!Number.isFinite(tA)) continue;

    for (let j = i + 1; j < n; j++) {
      const b = events[j];
      if (b.isSimulated || b.isHistorical) continue;
      const untrustedEmscPairMismatch =
        a.source === b.source &&
        a.source.toUpperCase() === 'EMSC' &&
        isUntrustedEmscLocation(a) !== isUntrustedEmscLocation(b);
      if (a.source === b.source && !untrustedEmscPairMismatch) continue;

      const tB = new Date(b.originTimeUtc).getTime();
      if (!Number.isFinite(tB)) continue;

      const originDiffSec = Math.abs(tA - tB) / 1000;
      if (originDiffSec > config.maxTimeDiffSec) continue;

      const distanceKm = haversineKm(a.latitude, a.longitude, b.latitude, b.longitude);
      const involvesUntrustedEmsc = isUntrustedEmscLocation(a) || isUntrustedEmscLocation(b);
      const allowUntrustedEmscAbsorption = involvesUntrustedEmsc && originDiffSec <= 50;
      const effectiveMaxDistKm = allowUntrustedEmscAbsorption
        ? Math.max(config.maxDistanceKm, 320)
        : config.maxDistanceKm;
      if (distanceKm > effectiveMaxDistKm) continue;

      const effectiveMaxMagDiff = allowUntrustedEmscAbsorption
        ? Math.min(config.maxMagDiff, 1.2)
        : config.maxMagDiff;

      if (a.magnitude !== null && b.magnitude !== null) {
        const magDiff = Math.abs(a.magnitude - b.magnitude);
        if (magDiff > effectiveMaxMagDiff) continue;
      }

      // Closest pairs in origin time & space merge first
      candidateEdges.push({
        i,
        j,
        score: originDiffSec + distanceKm * 0.5,
        allowUntrustedEmscAbsorption,
      });
    }
  }

  candidateEdges.sort((e1, e2) => e1.score - e2.score);
  for (const edge of candidateEdges) {
    unionIfDisjointSources(edge.i, edge.j, edge.allowUntrustedEmscAbsorption);
  }

  const clusters = new Map<number, SeismicEvent[]>();
  for (let i = 0; i < n; i++) {
    const ev = events[i];
    if (ev.isSimulated || ev.isHistorical) {
      clusters.set(-(i + 1), [ev]);
      continue;
    }
    const root = find(i);
    const list = clusters.get(root);
    if (list) list.push(ev);
    else clusters.set(root, [ev]);
  }

  const consolidated: SeismicEvent[] = [];

  for (const group of clusters.values()) {
    if (group.length === 1) {
      consolidated.push(group[0]);
      continue;
    }

    const sortedByQuality = [...group].sort((a, b) => {
      const scoreDiff = eventQualityScore(b) - eventQualityScore(a);
      if (scoreDiff !== 0) return scoreDiff;
      const pubB = new Date(b.publishedTimeUtc || b.receivedTimeUtc).getTime();
      const pubA = new Date(a.publishedTimeUtc || a.receivedTimeUtc).getTime();
      return pubB - pubA;
    });

    const winner = sortedByQuality[0];
    const secondaries = sortedByQuality.slice(1);
    const tW = new Date(winner.originTimeUtc).getTime();

    const secondaryMatches: PossibleMatch[] = secondaries.map((sec) => {
      const tS = new Date(sec.originTimeUtc).getTime();
      const originDiffSec = Number.isFinite(tW) && Number.isFinite(tS) ? Math.abs(tW - tS) / 1000 : 0;
      const distanceKm = haversineKm(winner.latitude, winner.longitude, sec.latitude, sec.longitude);
      const magDiff =
        winner.magnitude !== null && sec.magnitude !== null
          ? Number(Math.abs(winner.magnitude - sec.magnitude).toFixed(2))
          : null;
      return {
        eventId: sec.internalId,
        source: sec.source,
        externalId: sec.externalId,
        magnitude: sec.magnitude,
        magnitudeType: sec.magnitudeType,
        status: sec.status,
        originTimeUtc: sec.originTimeUtc,
        distanceKm: Number(distanceKm.toFixed(1)),
        originDiffSec: Number(originDiffSec.toFixed(1)),
        magDiff,
      };
    });

    // Preserve unique revisions across merged bulletins chronologically (with winner as final entry)
    const seenRevKey = new Set<string>();
    const combinedRevisions = [...secondaries.flatMap((s) => s.revisions || []), ...(winner.revisions || [])]
      .filter((r) => {
        const key = `${r.source}|${r.timestampUtc}|${r.magnitude}|${r.status}`;
        if (seenRevKey.has(key)) return false;
        seenRevKey.add(key);
        return true;
      })
      .sort((a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime())
      .map((r, idx) => ({ ...r, version: idx + 1 }));

    const superseded = Array.from(
      new Set([
        ...(winner.supersededIds || []),
        ...secondaries.flatMap((s) => [s.internalId, ...(s.supersededIds || [])]),
      ])
    ).filter((id) => id !== winner.internalId);

    const reconciledFrom =
      winner.reconciledFromId ||
      secondaries.find((s) => s.internalId.startsWith('qp-live-'))?.internalId;

    const existingMatches = (winner.possibleMatches || []).filter(
      (m) => !secondaryMatches.some((sm) => sm.eventId === m.eventId)
    );

    const participatingStations = Array.from(
      new Set([
        ...(winner.participatingStations || []),
        ...secondaries.flatMap((s) => s.participatingStations || []),
      ])
    );
    const participatingPhases =
      winner.participatingPhases && winner.participatingPhases.length > 0
        ? winner.participatingPhases
        : secondaries.find((s) => s.participatingPhases && s.participatingPhases.length > 0)
            ?.participatingPhases;

    const mergedRelocationHistory = mergeRelocationHistories(
      winner.relocationHistory,
      ...secondaries.map((s) => s.relocationHistory)
    );

    const adoptedMagSource =
      winner.magnitude === null ? secondaries.find((s) => s.magnitude !== null) : undefined;
    const adoptedMagnitude = adoptedMagSource ? adoptedMagSource.magnitude : winner.magnitude;
    const adoptedMagnitudeType = adoptedMagSource
      ? adoptedMagSource.magnitudeType
      : winner.magnitudeType;
    const adoptedDepthKm =
      winner.depthKm !== null
        ? winner.depthKm
        : (secondaries.find((s) => s.depthKm !== null)?.depthKm ?? null);
    const adoptedOfficialUrl =
      winner.officialUrl || secondaries.find((s) => s.officialUrl)?.officialUrl;

    const recomputedMmiMap =
      winner.magnitude === null && adoptedMagnitude !== null
        ? computePanamaShakeMap({
            latitude: winner.latitude,
            longitude: winner.longitude,
            depthKm: adoptedDepthKm,
            magnitude: adoptedMagnitude,
          })
        : winner.mmiMap;

    consolidated.push({
      ...winner,
      magnitude: adoptedMagnitude,
      magnitudeType: adoptedMagnitudeType,
      depthKm: adoptedDepthKm,
      officialUrl: adoptedOfficialUrl,
      mmiMap: recomputedMmiMap,
      shakeMapOrigin:
        winner.shakeMapOrigin ||
        (recomputedMmiMap && recomputedMmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined),
      participatingStations:
        participatingStations.length > 0 ? participatingStations : undefined,
      participatingPhases,
      reconciledFromId: reconciledFrom,
      supersededIds: superseded.length > 0 ? superseded : undefined,
      possibleMatches: [...secondaryMatches, ...existingMatches],
      revisions: combinedRevisions.length > 0 ? combinedRevisions : winner.revisions,
      corrections:
        winner.corrections && winner.corrections.length > 0
          ? winner.corrections
          : secondaries.flatMap((s) => s.corrections || []),
      relocationHistory: mergedRelocationHistory.length > 0 ? mergedRelocationHistory : undefined,
    });
  }

  return consolidated.sort(
    (a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime()
  );
}

function institutionalRank(ev: SeismicEvent): number {
  if (isUntrustedEmscLocation(ev)) return -100;
  const isReviewed =
    ev.rawStatus?.toLowerCase() === 'reviewed' ||
    ev.status === 'Evento revisado por fuente institucional';
  const sourceScore =
    ev.source === 'USGS'
      ? 50
      : isEmscIgcAuthority(ev)
      ? 40
      : ev.source === 'GEOFON'
      ? 30
      : ev.source === 'EMSC'
      ? 10
      : 5;
  return (isReviewed ? 1000 : 0) + sourceScore;
}

/**
 * Reconciles preliminary live-detected QuakePa experimental events against official
 * institutional bulletins (USGS, EMSC, GEOFON). When an official institute publishes
 * a matching bulletin:
 * 1. The preliminary QuakePa event is removed/superseded so no experimental duplicate stays behind.
 * 2. The official institutional event inherits the prior experimental correction/revision trail
 *    plus an official transition correction updating magnitude, depth, epicenter, and status ("Revisado" if reviewed).
 */
export function reconcileLiveEventsWithInstitutionalBulletins(
  liveEvents: SeismicEvent[],
  institutionalEvents: SeismicEvent[],
  nowIso: string = new Date().toISOString()
): {
  remainingLiveEvents: SeismicEvent[];
  updatedInstitutionalEvents: SeismicEvent[];
  reconciledIds: Array<{ liveId: string; officialId: string; officialSource: string; isReviewed: boolean }>;
} {
  const remainingLiveEvents: SeismicEvent[] = [];
  const institutionalById = new Map<string, SeismicEvent>();
  const consumedUntrustedEmscIds = new Set<string>();
  for (const inst of institutionalEvents) {
    institutionalById.set(inst.internalId, inst);
  }
  const reconciledIds: Array<{
    liveId: string;
    officialId: string;
    officialSource: string;
    isReviewed: boolean;
  }> = [];

  for (const liveEv of liveEvents) {
    const tLive = new Date(liveEv.originTimeUtc).getTime();
    if (!Number.isFinite(tLive)) {
      remainingLiveEvents.push(liveEv);
      continue;
    }

    const authoritativeCandidates = institutionalEvents.filter((inst) => {
      if (inst.isSimulated || inst.isHistorical) return false;
      if (isUntrustedEmscLocation(inst)) return false;
      const tInst = new Date(inst.originTimeUtc).getTime();
      if (!Number.isFinite(tInst)) return false;
      const dtMs = Math.abs(tInst - tLive);
      const distKm = haversineKm(inst.latitude, inst.longitude, liveEv.latitude, liveEv.longitude);
      return dtMs <= 120_000 && distKm <= 110;
    });

    if (authoritativeCandidates.length === 0) {
      const untrustedEmscCandidates = institutionalEvents.filter((inst) => {
        if (inst.isSimulated || inst.isHistorical) return false;
        if (!isUntrustedEmscLocation(inst)) return false;
        const tInst = new Date(inst.originTimeUtc).getTime();
        if (!Number.isFinite(tInst)) return false;
        const dtMs = Math.abs(tInst - tLive);
        const distKm = haversineKm(inst.latitude, inst.longitude, liveEv.latitude, liveEv.longitude);
        return (dtMs <= 120_000 && distKm <= 110) || (dtMs <= 50_000 && distKm <= 320);
      });

      if (untrustedEmscCandidates.length === 0) {
        remainingLiveEvents.push(liveEv);
        continue;
      }

      // Hierarchy: QuakePa own location beats untrusted non-IGC EMSC location,
      // while adopting EMSC's magnitude, depth fallback, and officialUrl without replacing QuakePa's epicenter.
      const primaryEmsc = untrustedEmscCandidates[0];
      for (const emscCand of untrustedEmscCandidates) {
        consumedUntrustedEmscIds.add(emscCand.internalId);
      }

      const alreadySuperseded = new Set(liveEv.supersededIds || []);
      const isNewLink = !alreadySuperseded.has(primaryEmsc.internalId);

      const adoptedMag =
        liveEv.magnitude !== null ? liveEv.magnitude : primaryEmsc.magnitude;
      const adoptedMagType =
        liveEv.magnitude !== null ? liveEv.magnitudeType : primaryEmsc.magnitudeType;
      const adoptedDepth =
        liveEv.depthKm !== null ? liveEv.depthKm : primaryEmsc.depthKm;
      const magJustAdopted = liveEv.magnitude === null && adoptedMag !== null;

      const recomputedMmi =
        magJustAdopted || !liveEv.mmiMap || liveEv.mmiMap.length === 0
          ? computePanamaShakeMap({
              latitude: liveEv.latitude,
              longitude: liveEv.longitude,
              depthKm: adoptedDepth,
              magnitude: adoptedMag,
            })
          : liveEv.mmiMap;

      const existingMatches = liveEv.possibleMatches || [];
      const addedMatches: PossibleMatch[] = untrustedEmscCandidates
        .filter((emscCand) => !existingMatches.some((m) => m.eventId === emscCand.internalId))
        .map((emscCand) => {
          const tInst = new Date(emscCand.originTimeUtc).getTime();
          const originDiffSec = Number.isFinite(tInst) ? Math.abs(tInst - tLive) / 1000 : 0;
          const distKm = haversineKm(
            liveEv.latitude,
            liveEv.longitude,
            emscCand.latitude,
            emscCand.longitude
          );
          const magDiff =
            adoptedMag !== null && emscCand.magnitude !== null
              ? Number(Math.abs(adoptedMag - emscCand.magnitude).toFixed(2))
              : null;
          return {
            eventId: emscCand.internalId,
            source: emscCand.source,
            externalId: emscCand.externalId,
            magnitude: emscCand.magnitude,
            magnitudeType: emscCand.magnitudeType,
            status: emscCand.status,
            originTimeUtc: emscCand.originTimeUtc,
            distanceKm: Number(distKm.toFixed(1)),
            originDiffSec: Number(originDiffSec.toFixed(1)),
            magDiff,
          };
        });

      const nextSuperseded = Array.from(
        new Set([
          ...(liveEv.supersededIds || []),
          ...untrustedEmscCandidates.map((c) => c.internalId),
        ])
      );

      let nextRevisions = liveEv.revisions;
      let nextCorrections = liveEv.corrections || [];
      if (isNewLink || magJustAdopted) {
        const distDiffKm = haversineKm(
          liveEv.latitude,
          liveEv.longitude,
          primaryEmsc.latitude,
          primaryEmsc.longitude
        ).toFixed(1);
        const topZone = recomputedMmi[0];
        const zoneText = topZone
          ? `${topZone.province}: MMI ${topZone.roman} (${topZone.mmi.toFixed(1)})`
          : liveEv.province;
        const nextRevVersion = (liveEv.revisions[liveEv.revisions.length - 1]?.version || 1) + 1;
        const note = `Epicentro QuakePa mantenido (Δ${distDiffKm} km vs EMSC ${primaryEmsc.rawStatus || primaryEmsc.externalId}); adoptados metadatos EMSC${adoptedMag !== null ? ` (M ${adoptedMag.toFixed(1)} ${adoptedMagType})` : ''} hasta confirmación de IGC o USGS`;

        nextRevisions = [
          ...liveEv.revisions,
          {
            version: nextRevVersion,
            timestampUtc: nowIso,
            source: `QuakePa (metadatos EMSC ${primaryEmsc.rawStatus || 'RTS'})`,
            latitude: liveEv.latitude,
            longitude: liveEv.longitude,
            depthKm: adoptedDepth,
            magnitude: adoptedMag,
            magnitudeType: adoptedMagType,
            status: liveEv.status,
            notes: note,
            classification: liveEv.classification,
          },
        ];

        if (magJustAdopted) {
          const nextCorrNum = nextCorrections.length + 1;
          nextCorrections = [
            ...nextCorrections,
            {
              correctionNumber: nextCorrNum,
              label: `Corrección N°${nextCorrNum}`,
              timestampUtc: nowIso,
              sourceStationOrAgency: `EMSC (${primaryEmsc.rawStatus || 'metadatos'})`,
              previousMag: liveEv.magnitude,
              newMag: adoptedMag,
              deltaMag: null,
              previousDepthKm: liveEv.depthKm,
              newDepthKm: adoptedDepth,
              deltaDepthKm:
                liveEv.depthKm !== null && adoptedDepth !== null
                  ? Number((adoptedDepth - liveEv.depthKm).toFixed(1))
                  : null,
              deltaEpicenterKm: 0,
              affectedZoneMmi: zoneText,
              summary: note,
            },
          ];
        }
      }

      remainingLiveEvents.push({
        ...liveEv,
        magnitude: adoptedMag,
        magnitudeType: adoptedMagType,
        depthKm: adoptedDepth,
        officialUrl: liveEv.officialUrl || primaryEmsc.officialUrl,
        mmiMap: recomputedMmi,
        shakeMapOrigin:
          liveEv.shakeMapOrigin || (recomputedMmi.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined),
        supersededIds: nextSuperseded,
        possibleMatches: [...existingMatches, ...addedMatches],
        revisions: nextRevisions,
        corrections: nextCorrections,
      });
      continue;
    }

    const bestInst = [...authoritativeCandidates].sort(
      (a, b) => institutionalRank(b) - institutionalRank(a)
    )[0];
    const currentOfficial = institutionalById.get(bestInst.internalId) || bestInst;
    const isReviewed =
      currentOfficial.rawStatus?.toLowerCase() === 'reviewed' ||
      currentOfficial.status === 'Evento revisado por fuente institucional';

    const { updatedEvent: reconciled } = applyEventCorrection(liveEv, {
      sourceStationOrAgency: `${currentOfficial.source} (${isReviewed ? 'Boletín Revisado' : 'Boletín Institucional'})`,
      newMagnitude: currentOfficial.magnitude,
      newDepthKm: currentOfficial.depthKm,
      newLatitude: currentOfficial.latitude,
      newLongitude: currentOfficial.longitude,
      newOriginTimeUtc: currentOfficial.originTimeUtc,
      newObservationCount: currentOfficial.observationCount,
      notes: isReviewed
        ? `Oficializado y revisado por ${currentOfficial.source} (${currentOfficial.externalId}); reemplaza solución experimental preliminar de QuakePa`
        : `Publicado oficialmente por ${currentOfficial.source} (${currentOfficial.externalId}); reemplaza solución experimental preliminar de QuakePa`,
      timestampUtc: nowIso,
    });

    const finalStatus = isReviewed
      ? ('Evento revisado por fuente institucional' as const)
      : ('Evento publicado por fuente institucional' as const);

    const officialMerged: SeismicEvent = {
      ...currentOfficial,
      status: finalStatus,
      classification: 'publicado_institucional',
      participatingStations:
        liveEv.participatingStations && liveEv.participatingStations.length > 0
          ? liveEv.participatingStations
          : currentOfficial.participatingStations,
      participatingPhases:
        liveEv.participatingPhases && liveEv.participatingPhases.length > 0
          ? liveEv.participatingPhases
          : currentOfficial.participatingPhases,
      reconciledFromId: liveEv.internalId,
      quakePaPreliminary: currentOfficial.quakePaPreliminary || {
        internalId: liveEv.internalId,
        originTimeUtc: liveEv.originTimeUtc,
        receivedTimeUtc: liveEv.receivedTimeUtc,
        latitude: liveEv.latitude,
        longitude: liveEv.longitude,
        depthKm: liveEv.depthKm,
        magnitude: liveEv.magnitude,
        magnitudeType: liveEv.magnitudeType,
        stationCount: liveEv.participatingStations?.length ?? 0,
        phaseCount: liveEv.participatingPhases?.length ?? liveEv.observationCount ?? 0,
        rmsSec: liveEv.rmsSec ?? null,
        uncertaintyKm: liveEv.uncertaintyKm ?? null,
        quality: liveEv.quality || 'Insuficiente',
        province: liveEv.province,
        participatingStations: [...(liveEv.participatingStations || [])],
      },
      supersededIds: Array.from(
        new Set([
          ...(currentOfficial.supersededIds || []),
          ...(liveEv.supersededIds || []),
          liveEv.internalId,
        ])
      ),
      corrections: reconciled.corrections,
      relocationHistory: mergeRelocationHistories(
        reconciled.relocationHistory,
        currentOfficial.relocationHistory
      ),
      revisions: reconciled.revisions.map((r, idx, arr) =>
        idx === arr.length - 1
          ? {
              ...r,
              magnitudeType: currentOfficial.magnitudeType,
              status: finalStatus,
              classification: 'publicado_institucional',
            }
          : r
      ),
      mmiMap: reconciled.mmiMap,
      shakeMapOrigin: reconciled.shakeMapOrigin,
    };

    institutionalById.set(officialMerged.internalId, officialMerged);
    reconciledIds.push({
      liveId: liveEv.internalId,
      officialId: officialMerged.internalId,
      officialSource: currentOfficial.source,
      isReviewed,
    });
  }

  return {
    remainingLiveEvents,
    updatedInstitutionalEvents: institutionalEvents
      .filter((inst) => !consumedUntrustedEmscIds.has(inst.internalId))
      .map((inst) => institutionalById.get(inst.internalId) || inst),
    reconciledIds,
  };
}

export interface InstitutionalPrelimPolicy {
  enabled: boolean;
  minMagnitude: number;
}

export function isInstitutionalPreliminary(ev: SeismicEvent): boolean {
  if (ev.isSimulated || ev.isHistorical) return false;
  if (ev.internalId.startsWith('qp-live-') || ev.classification === 'calculado') return false;
  if (ev.isInstitutionalPreliminary === true) return true;
  if (ev.isInstitutionalPreliminary === false) return false;
  if (ev.status === 'Evento revisado por fuente institucional') return false;
  const raw = (ev.rawStatus || '').toLowerCase();
  if (raw === 'reviewed') return false;
  if (
    raw === 'automatic' ||
    raw.endsWith('/ae') ||
    raw.includes('auto') ||
    raw.includes('prelim')
  ) {
    return true;
  }
  return ev.classification === 'publicado_institucional' && ev.status === 'Evento publicado por fuente institucional';
}

export function filterCatalogByInstitutionalPrelimPolicy(
  events: SeismicEvent[],
  policy: InstitutionalPrelimPolicy
): SeismicEvent[] {
  const threshold = Number.isFinite(policy.minMagnitude) ? policy.minMagnitude : 4.5;
  return events.filter((ev) => {
    if (!isInstitutionalPreliminary(ev)) return true;
    if (!policy.enabled) return false;
    return ev.magnitude !== null && Number.isFinite(ev.magnitude) && ev.magnitude > threshold;
  });
}

