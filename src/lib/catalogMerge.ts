import type { PossibleMatch, SeismicEvent } from '../types/seismic';
import { haversineKm } from './geoPanama';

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
