import { haversineKm } from './geoPanama.ts';
import type { SeismicEvent } from '../types/seismic.ts';

export const LIVE_NOTIFICATION_MAX_AGE_MS = 90 * 60_000; // 90 minutes
export const PRESERVE_LOCAL_PRELIM_MAX_AGE_MS = 30 * 24 * 3600_000; // 30 days

export function isTimestampRecent(
  isoUtc: string | undefined | null,
  nowMs: number = Date.now(),
  maxAgeMs: number = LIVE_NOTIFICATION_MAX_AGE_MS
): boolean {
  if (!isoUtc) return false;
  const ts = new Date(isoUtc).getTime();
  if (!Number.isFinite(ts)) return false;
  const ageMs = nowMs - ts;
  return ageMs >= -120_000 && ageMs <= maxAgeMs;
}

export function shouldEmitEventNotification(params: {
  eventTimestampUtc: string | undefined | null;
  dedupeKey: string;
  persistedSeenKeys: Set<string>;
  nowMs?: number;
  maxAgeMs?: number;
  isSimulated?: boolean;
}): boolean {
  if (params.isSimulated) return false;
  const nowMs = params.nowMs ?? Date.now();
  if (params.persistedSeenKeys.has(params.dedupeKey)) {
    return false;
  }
  return isTimestampRecent(
    params.eventTimestampUtc,
    nowMs,
    params.maxAgeMs ?? LIVE_NOTIFICATION_MAX_AGE_MS
  );
}

/**
 * Merges incoming server catalog with locally cached `qp-live-*` preliminary events so
 * transient server restarts do not erase a detected earthquake before an institutional
 * bulletin supersedes it.
 */
export function mergeRetainedLivePreliminaryEvents(
  serverEvents: SeismicEvent[],
  cachedEvents: SeismicEvent[],
  nowMs: number = Date.now()
): SeismicEvent[] {
  if (serverEvents.length === 0) return cachedEvents;
  const serverIds = new Set(serverEvents.map((e) => e.internalId));
  const retained: SeismicEvent[] = [];

  for (const cached of cachedEvents) {
    if (!cached.internalId.startsWith('qp-live-') || cached.isSimulated || cached.isHistorical) {
      continue;
    }
    if (serverIds.has(cached.internalId)) continue;

    const cachedOriginMs = new Date(cached.originTimeUtc).getTime();
    if (!Number.isFinite(cachedOriginMs) || nowMs - cachedOriginMs > PRESERVE_LOCAL_PRELIM_MAX_AGE_MS) {
      continue;
    }

    const supersededByServer = serverEvents.some((srv) => {
      if (srv.reconciledFromId === cached.internalId) return true;
      if (srv.supersededIds?.includes(cached.internalId)) return true;
      const srvMs = new Date(srv.originTimeUtc).getTime();
      if (!Number.isFinite(srvMs)) return false;
      return (
        Math.abs(srvMs - cachedOriginMs) <= 120_000 &&
        haversineKm(srv.latitude, srv.longitude, cached.latitude, cached.longitude) <= 110
      );
    });

    if (!supersededByServer) {
      retained.push(cached);
    }
  }

  return [...retained, ...serverEvents];
}
