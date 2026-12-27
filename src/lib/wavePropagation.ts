import type { SeismicStation } from '../types/seismic.ts';
import { haversineKm } from './geoPanama.ts';

export interface WaveSnapshot {
  elapsedSec: number;
  pRadiusKm: number;
  sRadiusKm: number;
  pFrontActive: boolean;
  sFrontActive: boolean;
}

export function computeWaveRadiusKm(velocityKmS: number, elapsedSec: number): number {
  if (!Number.isFinite(velocityKmS) || !Number.isFinite(elapsedSec) || elapsedSec <= 0 || velocityKmS <= 0) {
    return 0;
  }
  return velocityKmS * elapsedSec;
}

export function computeWaveSnapshot(
  elapsedSec: number,
  vpKmS: number = 6.0,
  vsKmS: number = 3.5,
  depthKm: number = 10
): WaveSnapshot {
  // Surface radius from hypocenter at depth: r_surface = sqrt(max(0, (v*t)^2 - depth^2))
  // or epicentral distance approximation when depth is small; using true slant distance when depth > 0
  const safeDepth = Math.max(0, depthKm);
  const pSlant = computeWaveRadiusKm(vpKmS, elapsedSec);
  const sSlant = computeWaveRadiusKm(vsKmS, elapsedSec);

  const pRadiusKm = pSlant > safeDepth ? Math.sqrt(pSlant * pSlant - safeDepth * safeDepth) : 0;
  const sRadiusKm = sSlant > safeDepth ? Math.sqrt(sSlant * sSlant - safeDepth * safeDepth) : 0;

  return {
    elapsedSec,
    pRadiusKm,
    sRadiusKm,
    pFrontActive: pSlant > safeDepth,
    sFrontActive: sSlant > safeDepth,
  };
}

export interface StationWaveEta {
  stationId: string;
  stationLabel: string;
  epicentralDistanceKm: number;
  hypocentralDistanceKm: number;
  pArrivalSec: number;
  sArrivalSec: number;
  sMinusPSec: number;
  pReached: boolean;
  sReached: boolean;
}

export function computeStationArrivalTimes(
  epicenterLat: number,
  epicenterLon: number,
  depthKm: number,
  stations: SeismicStation[],
  vpKmS: number = 6.0,
  vsKmS: number = 3.5,
  elapsedSec: number = 0
): StationWaveEta[] {
  const safeDepth = Math.max(0, depthKm);
  return stations
    .map((sta) => {
      const epicentralDistanceKm = haversineKm(epicenterLat, epicenterLon, sta.latitude, sta.longitude);
      const hypocentralDistanceKm = Math.sqrt(epicentralDistanceKm * epicentralDistanceKm + safeDepth * safeDepth);
      const pArrivalSec = hypocentralDistanceKm / vpKmS;
      const sArrivalSec = hypocentralDistanceKm / vsKmS;
      return {
        stationId: sta.id,
        stationLabel: `${sta.network}.${sta.code}`,
        epicentralDistanceKm,
        hypocentralDistanceKm,
        pArrivalSec,
        sArrivalSec,
        sMinusPSec: Math.max(0, sArrivalSec - pArrivalSec),
        pReached: elapsedSec >= pArrivalSec,
        sReached: elapsedSec >= sArrivalSec,
      };
    })
    .sort((a, b) => a.epicentralDistanceKm - b.epicentralDistanceKm);
}

export interface StationPhaseDetectability {
  pDetectable: boolean;
  sDetectable: boolean;
  minMagForP: number;
  minMagForS: number;
  sensorClass: 'broadband' | 'geophone';
  reason: string;
}

/**
 * Computes physically coherent P and S detectability thresholds based on:
 * - Hutton & Boore (1987) local magnitude distance attenuation:
 *   M_min,S(R) = C_sensor + 1.15 * log10(max(10, R_hyp)) + 0.002 * R_hyp
 * - Aki & Richards far-field elastic P/S amplitude scaling:
 *   A_P / A_S ≈ (Vs / Vp)^3 ≈ (3.35 / 5.8)^3 ≈ 0.193 => ΔM ≈ +0.72 mag units harder for P wave.
 */
export function computeStationPhaseDetectability(
  station: Pick<SeismicStation, 'network' | 'sensorType' | 'availabilityStatus'>,
  magnitude: number | null | undefined,
  hypocentralDistanceKm: number
): StationPhaseDetectability {
  const isBroadband =
    station.network === 'CU' ||
    station.network === 'PA' ||
    Boolean(station.sensorType && /sts-?2|trillium|banda ancha|broadband/i.test(station.sensorType));
  const sensorClass: 'broadband' | 'geophone' = isBroadband ? 'broadband' : 'geophone';
  const cSensor = isBroadband ? 0.25 : 0.72;

  const r = Math.max(10, hypocentralDistanceKm);
  const minMagForS = Number((cSensor + 1.15 * Math.log10(r) + 0.002 * r).toFixed(2));
  // Far-field P wave is ~5x weaker (~0.72 magnitude units) than S wave
  const minMagForP = Number((minMagForS + 0.72).toFixed(2));

  const isOperationalTelemetry =
    station.availabilityStatus === 'transmision_confirmada' ||
    station.availabilityStatus === 'retrasada';

  if (!isOperationalTelemetry) {
    return {
      pDetectable: false,
      sDetectable: false,
      minMagForP,
      minMagForS,
      sensorClass,
      reason: 'Estación offline, histórica o sin transmisión operativa confirmada.',
    };
  }

  if (magnitude === null || magnitude === undefined || !Number.isFinite(magnitude)) {
    return {
      pDetectable: false,
      sDetectable: false,
      minMagForP,
      minMagForS,
      sensorClass,
      reason: 'Magnitud aún no determinada para evaluar umbral SNR.',
    };
  }

  const sDetectable = magnitude >= minMagForS;
  const pDetectable = magnitude >= minMagForP;
  const telemetryNote =
    station.availabilityStatus === 'retrasada' ? ' [telemetría FDSN retrasada]' : '';

  const reason = pDetectable
    ? `SNR estimado suficiente para P (≥${minMagForP}) y S (≥${minMagForS}) a ${r.toFixed(0)} km${telemetryNote}.`
    : sDetectable
    ? `Onda P (~19% de S, req. M≥${minMagForP}) debajo del ruido; S detectable (req. M≥${minMagForS}) a ${r.toFixed(0)} km${telemetryNote}.`
    : `Evento M ${magnitude.toFixed(1)} debajo del umbral SNR a ${r.toFixed(0)} km (req. S≥${minMagForS}, P≥${minMagForP})${telemetryNote}.`;

  return {
    pDetectable,
    sDetectable,
    minMagForP,
    minMagForS,
    sensorClass,
    reason,
  };
}

export const PANAMA_CITY_COORDS = { lat: 8.9833, lon: -79.5167 };

export interface EventWaveLifecycle {
  maxActiveSArrivalSec: number;
  fadeStartSec: number;
  eventEndSec: number;
  waveOpacity: number;
  isFading: boolean;
  isFinished: boolean;
  detectableActiveCount: number;
  panamaCityDistKm: number;
  panamaCityPArrivalSec: number;
  panamaCitySArrivalSec: number;
}

export function computeEventWaveLifecycle(params: {
  epicenterLat: number;
  epicenterLon: number;
  depthKm: number;
  stations: SeismicStation[];
  vpKmS?: number;
  vsKmS?: number;
  magnitude?: number | null;
  elapsedSec: number;
}): EventWaveLifecycle {
  const vp = params.vpKmS ?? 5.8;
  const vs = params.vsKmS ?? 3.35;
  const safeDepth = Math.max(0, params.depthKm);

  const operational = params.stations.filter(
    (s) => s.availabilityStatus === 'transmision_confirmada' || s.availabilityStatus === 'retrasada'
  );
  const detectableActive = operational.filter((sta) => {
    const d = haversineKm(params.epicenterLat, params.epicenterLon, sta.latitude, sta.longitude);
    const hyp = Math.sqrt(d * d + safeDepth * safeDepth);
    return computeStationPhaseDetectability(sta, params.magnitude, hyp).sDetectable;
  });

  const panamaCityDistKm = haversineKm(
    params.epicenterLat,
    params.epicenterLon,
    PANAMA_CITY_COORDS.lat,
    PANAMA_CITY_COORDS.lon
  );
  const panamaHyp = Math.sqrt(panamaCityDistKm * panamaCityDistKm + safeDepth * safeDepth);
  const panamaCitySArrivalSec = panamaHyp / vs;

  const mag = params.magnitude ?? 4.0;
  // Physical attenuation distance where sensible shaking decays to ambient noise
  const physicalAttenDistKm = Math.min(850, Math.max(140, Math.exp(0.82 * mag + 2.25)));
  const physicalAttenSec = physicalAttenDistKm / vs;

  let maxActiveSArrivalSec = Math.max(physicalAttenSec, panamaCitySArrivalSec);
  if (detectableActive.length > 0) {
    const maxDetS = Math.max(
      ...detectableActive.map((sta) => {
        const d = haversineKm(params.epicenterLat, params.epicenterLon, sta.latitude, sta.longitude);
        const hyp = Math.sqrt(d * d + safeDepth * safeDepth);
        return hyp / vs;
      })
    );
    maxActiveSArrivalSec = Math.max(maxActiveSArrivalSec, maxDetS);
  } else if (operational.length > 0) {
    const maxOpS = Math.max(
      ...operational.slice(0, 12).map((sta) => {
        const d = haversineKm(params.epicenterLat, params.epicenterLon, sta.latitude, sta.longitude);
        const hyp = Math.sqrt(d * d + safeDepth * safeDepth);
        return hyp / vs;
      })
    );
    maxActiveSArrivalSec = Math.max(maxActiveSArrivalSec, maxOpS);
  }
  // Allow waves to cross the entire national territory without premature cutoffs
  maxActiveSArrivalSec = Math.min(260, Math.max(60, maxActiveSArrivalSec));

  const codaSec = Math.min(45, Math.max(20, mag * 5.0));
  const eventEndSec = Number((maxActiveSArrivalSec + codaSec).toFixed(1));
  const fadeStartSec = Number(Math.max(25, maxActiveSArrivalSec * 0.72).toFixed(1));

  const t = Math.max(0, params.elapsedSec);
  const isFinished = t >= eventEndSec;
  const isFading = !isFinished && t >= fadeStartSec;

  // Progressive physical attenuation factor:
  // Starts at 1.0 near epicenter and fades smoothly to 0 as wave attenuates towards eventEndSec.
  const waveOpacity = isFinished
    ? 0
    : t <= fadeStartSec
    ? 1
    : Math.max(0, Math.pow(1 - (t - fadeStartSec) / Math.max(1, eventEndSec - fadeStartSec), 1.3));

  return {
    maxActiveSArrivalSec: Number(maxActiveSArrivalSec.toFixed(1)),
    fadeStartSec,
    eventEndSec,
    waveOpacity: Number(waveOpacity.toFixed(3)),
    isFading,
    isFinished,
    detectableActiveCount: detectableActive.length,
    panamaCityDistKm: Number(panamaCityDistKm.toFixed(1)),
    panamaCityPArrivalSec: Number((panamaHyp / vp).toFixed(1)),
    panamaCitySArrivalSec: Number((panamaHyp / vs).toFixed(1)),
  };
}

/**
 * Computes Web Mercator zoom level so an expanding seismic wave front of radius `waveRadiusKm`
 * fits comfortably inside the viewport while keeping the epicenter centered.
 */
export function computeEpicenterCameraZoom(params: {
  waveRadiusKm: number;
  viewportWidthPx: number;
  viewportHeightPx: number;
  epicenterLat: number;
  minZoom?: number;
  maxZoom?: number;
}): number {
  const minZoom = params.minZoom ?? 6.25;
  const maxZoom = params.maxZoom ?? 9.75;
  const w = params.viewportWidthPx > 0 ? params.viewportWidthPx : 800;
  const h = params.viewportHeightPx > 0 ? params.viewportHeightPx : 480;
  const minDimPx = Math.max(180, Math.min(w, h));
  const cosLat = Math.max(0.2, Math.cos((params.epicenterLat * Math.PI) / 180));
  const targetSpanKm = Math.max(36, Math.max(0, params.waveRadiusKm) * 2.65);
  const targetKmPerPx = targetSpanKm / (minDimPx * 0.84);
  const rawZoom = Math.log2((40075.016686 * cosLat) / (256 * targetKmPerPx));
  if (!Number.isFinite(rawZoom)) return maxZoom;
  const clamped = Math.max(minZoom, Math.min(maxZoom, rawZoom));
  return Number((Math.round(clamped * 20) / 20).toFixed(2));
}

export interface LiveWaveEligibility {
  eligible: boolean;
  realElapsedSec: number;
  isFinished: boolean;
  reason: 'ok' | 'simulated_or_historical' | 'institutional_only' | 'invalid_origin' | 'future_origin' | 'already_finished';
  lifecycle: EventWaveLifecycle | null;
}

/**
 * Only events detected in real time by QuakePa's own station network (`qp-live-*`)
 * may trigger automatic "EN VIVO" wave propagation and live EEW badges.
 * Institutional catalog events (EMSC, USGS, GEOFON) are bulletins published after the fact
 * and must never masquerade as live real-time wave alerts.
 */
export function isQuakePaLiveEvent(
  event: { internalId: string; isSimulated?: boolean; isHistorical?: boolean } | null | undefined
): boolean {
  if (!event || event.isSimulated || event.isHistorical) return false;
  return event.internalId.startsWith('qp-live-');
}

/**
 * Computes the honest physical elapsed time for a real-time event.
 * If stations in participatingPhases have already detected P or S waves, the physical
 * wavefront MUST already be at or past those stations. It is physically impossible
 * for an S-wave to be at radius 2 km when 5 stations at 120 km have already detected it.
 */
export function computeLiveEventElapsedSec(params: {
  event: {
    originTimeUtc: string;
    latitude: number;
    longitude: number;
    depthKm?: number | null;
    participatingPhases?: Array<{
      network?: string;
      station?: string;
      phaseType?: string;
      arrivalTimeUtc?: string;
    }>;
    participatingStations?: string[];
  } | null | undefined;
  stations: SeismicStation[];
  nowMs?: number;
  vpKmS?: number;
  vsKmS?: number;
}): number {
  const { event, stations, nowMs = Date.now(), vpKmS = 5.8, vsKmS = 3.35 } = params;
  if (!event) return 0;

  const originMs = new Date(event.originTimeUtc).getTime();
  const baseElapsed = Number.isFinite(originMs) ? (nowMs - originMs) / 1000 : 0;
  let minPhysicalElapsed = 0;

  const safeDepth = Math.max(0, event.depthKm ?? 10);
  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(`${s.network}.${s.code}`.toUpperCase(), s);
    stationMap.set(s.code.toUpperCase(), s);
    stationMap.set(s.id.toUpperCase(), s);
  }

  // Calculate required travel time to every station that detected phases
  if (Array.isArray(event.participatingPhases) && event.participatingPhases.length > 0) {
    for (const p of event.participatingPhases) {
      const net = (p.network || '').toUpperCase();
      const code = (p.station || '').toUpperCase();
      const sta = stationMap.get(`${net}.${code}`) || stationMap.get(code);
      if (!sta) continue;

      const dKm = haversineKm(event.latitude, event.longitude, sta.latitude, sta.longitude);
      const slantKm = Math.sqrt(dKm * dKm + safeDepth * safeDepth);
      const isS = p.phaseType === 'S';
      const v = isS ? vsKmS : vpKmS;
      const travelSec = slantKm / Math.max(0.1, v);

      const arrivalMs = p.arrivalTimeUtc ? new Date(p.arrivalTimeUtc).getTime() : NaN;
      const timeSinceArrivalSec = Number.isFinite(arrivalMs) ? Math.max(0, (nowMs - arrivalMs) / 1000) : 0;

      const totalRequiredSec = travelSec + timeSinceArrivalSec;
      if (totalRequiredSec > minPhysicalElapsed) {
        minPhysicalElapsed = totalRequiredSec;
      }
    }
  } else if (Array.isArray(event.participatingStations) && event.participatingStations.length > 0) {
    for (const staKey of event.participatingStations) {
      const key = staKey.toUpperCase();
      const sta = stationMap.get(key);
      if (!sta) continue;
      const dKm = haversineKm(event.latitude, event.longitude, sta.latitude, sta.longitude);
      const slantKm = Math.sqrt(dKm * dKm + safeDepth * safeDepth);
      const travelSec = slantKm / Math.max(0.1, vpKmS);
      if (travelSec > minPhysicalElapsed) {
        minPhysicalElapsed = travelSec;
      }
    }
  }

  return Number(Math.max(0.5, baseElapsed, minPhysicalElapsed).toFixed(2));
}

/**
 * Strictly determines whether a real-time QuakePa event is currently propagating right now.
 * Never falls back to a t=0.5s replay when the wave lifecycle has already finished.
 */
export function evaluateLiveWaveEligibility(params: {
  event: {
    internalId: string;
    isSimulated?: boolean;
    isHistorical?: boolean;
    originTimeUtc: string;
    latitude: number;
    longitude: number;
    depthKm: number | null;
    magnitude: number | null;
    participatingPhases?: Array<{
      network?: string;
      station?: string;
      phaseType?: string;
      arrivalTimeUtc?: string;
    }>;
    participatingStations?: string[];
  } | null | undefined;
  stations: SeismicStation[];
  nowMs?: number;
  vpKmS?: number;
  vsKmS?: number;
}): LiveWaveEligibility {
  const { event, stations, nowMs = Date.now(), vpKmS = 5.8, vsKmS = 3.35 } = params;
  if (!event || event.isSimulated || event.isHistorical) {
    return { eligible: false, realElapsedSec: 0, isFinished: true, reason: 'simulated_or_historical', lifecycle: null };
  }
  if (!isQuakePaLiveEvent(event)) {
    return { eligible: false, realElapsedSec: 0, isFinished: true, reason: 'institutional_only', lifecycle: null };
  }
  const realElapsedSec = computeLiveEventElapsedSec({
    event,
    stations,
    nowMs,
    vpKmS,
    vsKmS,
  });
  const lifecycle = computeEventWaveLifecycle({
    epicenterLat: event.latitude,
    epicenterLon: event.longitude,
    depthKm: event.depthKm ?? 10,
    stations,
    vpKmS,
    vsKmS,
    magnitude: event.magnitude,
    elapsedSec: realElapsedSec,
  });
  if (lifecycle.isFinished) {
    return { eligible: false, realElapsedSec, isFinished: true, reason: 'already_finished', lifecycle };
  }
  return { eligible: true, realElapsedSec, isFinished: false, reason: 'ok', lifecycle };
}

