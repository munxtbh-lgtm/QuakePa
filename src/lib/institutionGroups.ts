import type { SeismicEvent } from '../types/seismic.ts';
import { haversineKm } from './geoPanama.ts';

export interface InstitutionalBulletinGroup {
  groupId: string;
  anchorOriginTimeUtc: string;
  anchorLatitude: number;
  anchorLongitude: number;
  province: string;
  region: string;
  bestMagnitude: number | null;
  bestMagnitudeType: string;
  sourceNames: string[];
  bulletins: SeismicEvent[];
  hasRevisionSpread: boolean;
  magnitudeSpread: number | null;
}

const SOURCE_ORDER: Record<string, number> = {
  IGC: 1,
  'IGC-UP': 1,
  USGS: 2,
  GEOFON: 3,
  EMSC: 4,
};

function sourceRank(source: string): number {
  const upper = source.toUpperCase();
  for (const [key, rank] of Object.entries(SOURCE_ORDER)) {
    if (upper.includes(key)) return rank;
  }
  return 10;
}

/**
 * Returns true if an event is an institutional bulletin (not QuakePa-live and not simulated/discarded).
 */
export function isInstitutionalBulletin(ev: SeismicEvent): boolean {
  if (ev.isSimulated || ev.discardInfo) return false;
  if (ev.internalId.startsWith('qp-live-')) return false;
  if (ev.classification === 'publicado_institucional') return true;
  if (ev.internalId.startsWith('qp-usgs-')) return true;
  if (ev.internalId.startsWith('qp-emsc-')) return true;
  if (ev.internalId.startsWith('qp-geofon-')) return true;
  if (ev.internalId.startsWith('qp-igc')) return true;
  const src = (ev.source || '').toUpperCase();
  return (
    src.includes('USGS') ||
    src.includes('EMSC') ||
    src.includes('GEOFON') ||
    src.includes('IGC') ||
    src.includes('CSN')
  );
}

/**
 * Groups institutional earthquake bulletins that correspond to the same seismic event
 * using origin-time proximity (<= 120 s), spatial proximity (<= 120 km), or explicit match links.
 * Each group is sorted newest-first; bulletins within each group prioritize IGC > USGS > GEOFON > EMSC.
 */
export function groupInstitutionalBulletins(
  events: SeismicEvent[],
  timeWindowSec: number = 120,
  distWindowKm: number = 120
): InstitutionalBulletinGroup[] {
  const institutional = events
    .filter(isInstitutionalBulletin)
    .sort((a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime());

  // Build union-find index for transitive matches (possibleMatches / reconciledFromId / supersededIds)
  const n = institutional.length;
  if (n === 0) return [];

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const idToIdx = new Map<string, number>();
  institutional.forEach((ev, idx) => {
    idToIdx.set(ev.internalId, idx);
    if (ev.externalId) idToIdx.set(ev.externalId, idx);
  });

  // Explicit link grouping
  for (let i = 0; i < n; i++) {
    const ev = institutional[i];
    if (ev.reconciledFromId && idToIdx.has(ev.reconciledFromId)) {
      union(i, idToIdx.get(ev.reconciledFromId)!);
    }
    if (ev.supersededIds) {
      for (const sid of ev.supersededIds) {
        if (idToIdx.has(sid)) union(i, idToIdx.get(sid)!);
      }
    }
    if (ev.possibleMatches) {
      for (const m of ev.possibleMatches) {
        const targetIdx = idToIdx.get(m.eventId) ?? idToIdx.get(m.externalId);
        if (targetIdx !== undefined) union(i, targetIdx);
      }
    }
  }

  // Space-time window grouping (only comparing pairs within window since list is sorted newest-first)
  const originMsList = institutional.map((e) => new Date(e.originTimeUtc).getTime());
  for (let i = 0; i < n; i++) {
    const tI = originMsList[i];
    if (!Number.isFinite(tI)) continue;
    for (let j = i + 1; j < n; j++) {
      const tJ = originMsList[j];
      if (!Number.isFinite(tJ)) continue;
      const dtSec = Math.abs(tI - tJ) / 1000;
      if (dtSec > timeWindowSec) break;
      const evA = institutional[i];
      const evB = institutional[j];
      const distKm = haversineKm(evA.latitude, evA.longitude, evB.latitude, evB.longitude);
      if (distKm <= distWindowKm) {
        union(i, j);
      }
    }
  }

  const buckets = new Map<number, SeismicEvent[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = buckets.get(root) ?? [];
    list.push(institutional[i]);
    buckets.set(root, list);
  }

  const groups: InstitutionalBulletinGroup[] = [];
  for (const bulletins of buckets.values()) {
    bulletins.sort((a, b) => {
      const ra = sourceRank(a.source);
      const rb = sourceRank(b.source);
      if (ra !== rb) return ra - rb;
      return new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime();
    });

    const anchor = bulletins[0];
    const sourceNames = Array.from(new Set(bulletins.map((b) => b.source)));
    const mags = bulletins
      .map((b) => b.magnitude)
      .filter((m): m is number => typeof m === 'number' && Number.isFinite(m));
    const magnitudeSpread =
      mags.length >= 2 ? Number((Math.max(...mags) - Math.min(...mags)).toFixed(2)) : null;

    groups.push({
      groupId: `grp-${anchor.internalId}`,
      anchorOriginTimeUtc: anchor.originTimeUtc,
      anchorLatitude: anchor.latitude,
      anchorLongitude: anchor.longitude,
      province: anchor.province || 'Panamá',
      region: anchor.region || 'Panamá',
      bestMagnitude: anchor.magnitude,
      bestMagnitudeType: anchor.magnitudeType || 'desconocido',
      sourceNames,
      bulletins,
      hasRevisionSpread: magnitudeSpread !== null && magnitudeSpread >= 0.3,
      magnitudeSpread,
    });
  }

  groups.sort(
    (a, b) => new Date(b.anchorOriginTimeUtc).getTime() - new Date(a.anchorOriginTimeUtc).getTime()
  );

  return groups;
}

/**
 * Returns true if an institutional bulletin represents a preliminary/automatic solution.
 */
export function isInstitutionalBulletinPreliminary(ev: SeismicEvent): boolean {
  if (ev.isInstitutionalPreliminary === true) return true;
  if (ev.status.toLowerCase().includes('preliminar')) return true;
  const raw = (ev.rawStatus || '').toLowerCase();
  if (raw === 'reviewed') return false;
  return (
    raw === 'automatic' ||
    raw.endsWith('/ae') ||
    /\b(auto|prelim)\b/i.test(raw)
  );
}

/**
 * Preserves chronological revision history (e.g. preliminary -> reviewed updates)
 * whenever the same institutional bulletin updates across polling cycles or WebSocket pushes.
 */
export function mergeInstitutionalBulletinWithPrevious(
  prev: SeismicEvent | undefined,
  incoming: SeismicEvent
): SeismicEvent {
  if (!prev) return incoming;

  const incomingStatusLower = (incoming.status || '').toLowerCase();
  const prevStatusLower = (prev.status || '').toLowerCase();
  const magChanged =
    incoming.magnitude !== null &&
    prev.magnitude !== null &&
    Math.abs(incoming.magnitude - prev.magnitude) >= 0.05;
  const depthChanged =
    incoming.depthKm !== null &&
    prev.depthKm !== null &&
    Math.abs(incoming.depthKm - prev.depthKm) >= 0.5;
  const locChanged =
    haversineKm(incoming.latitude, incoming.longitude, prev.latitude, prev.longitude) >= 0.15;
  const prelimChanged =
    Boolean(prev.isInstitutionalPreliminary) !== Boolean(incoming.isInstitutionalPreliminary) ||
    prevStatusLower !== incomingStatusLower ||
    (prev.rawStatus || '') !== (incoming.rawStatus || '');

  const seenKeys = new Set<string>();
  const combinedRevisions = [...(prev.revisions || []), ...(incoming.revisions || [])].filter((rev) => {
    const k = `${rev.source}|${rev.status}|${rev.latitude.toFixed(3)}|${rev.longitude.toFixed(3)}|${rev.depthKm ?? 'nd'}|${rev.magnitude ?? 'nd'}`;
    if (seenKeys.has(k)) return false;
    seenKeys.add(k);
    return true;
  });

  if (combinedRevisions.length === 0 && (magChanged || depthChanged || locChanged || prelimChanged)) {
    combinedRevisions.push(
      ...(prev.revisions || []),
      ...(incoming.revisions || [])
    );
  }

  const sortedRevisions = combinedRevisions
    .sort((a, b) => new Date(a.timestampUtc).getTime() - new Date(b.timestampUtc).getTime())
    .map((rev, idx) => ({ ...rev, version: idx + 1 }));

  return {
    ...incoming,
    revisions: sortedRevisions.length > 0 ? sortedRevisions : incoming.revisions,
    corrections:
      (incoming.corrections?.length ?? 0) >= (prev.corrections?.length ?? 0)
        ? incoming.corrections
        : prev.corrections,
    mmiMap:
      incoming.mmiMap && incoming.mmiMap.length > 0
        ? incoming.mmiMap
        : prev.mmiMap,
    shakeMapOrigin: incoming.shakeMapOrigin || prev.shakeMapOrigin,
  };
}

/**
 * Collects ALL institutional bulletins (both preliminary and reviewed, across all magnitudes
 * and all agencies) without applying institutional preliminary filtering or cross-agency consolidation,
 * so the Instituciones view always renders every agency's preliminary and reviewed data.
 */
export function collectInstitutionalBulletins(
  sourceLists: SeismicEvent[][],
  historyMap?: Map<string, SeismicEvent>
): SeismicEvent[] {
  const byId = new Map<string, SeismicEvent>();

  for (const list of sourceLists) {
    for (const rawEv of list) {
      if (!isInstitutionalBulletin(rawEv)) continue;
      const existing = byId.get(rawEv.internalId);
      const historical = historyMap?.get(rawEv.internalId);
      const base = existing || historical;
      const merged = mergeInstitutionalBulletinWithPrevious(base, rawEv);
      byId.set(merged.internalId, merged);
    }
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime()
  );
}

