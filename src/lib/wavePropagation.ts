import type { SeismicStation } from '../types/seismic';
import { haversineKm } from './geoPanama';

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
  const cSensor = isBroadband ? 0.55 : 1.15;

  const r = Math.max(10, hypocentralDistanceKm);
  const minMagForS = Number((cSensor + 1.15 * Math.log10(r) + 0.002 * r).toFixed(2));
  // Far-field P wave is ~5x weaker (~0.72 magnitude units) than S wave
  const minMagForP = Number((minMagForS + 0.72).toFixed(2));

  if (station.availabilityStatus !== 'transmision_confirmada') {
    return {
      pDetectable: false,
      sDetectable: false,
      minMagForP,
      minMagForS,
      sensorClass,
      reason: 'Estación sin transmisión en tiempo real confirmada.',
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

  const reason = pDetectable
    ? `SNR estimado suficiente para P (≥${minMagForP}) y S (≥${minMagForS}) a ${r.toFixed(0)} km.`
    : sDetectable
    ? `Onda P (~19% de S, req. M≥${minMagForP}) debajo del ruido; S detectable (req. M≥${minMagForS}) a ${r.toFixed(0)} km.`
    : `Evento M ${magnitude.toFixed(1)} debajo del umbral SNR a ${r.toFixed(0)} km (req. S≥${minMagForS}, P≥${minMagForP}).`;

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

  const active = params.stations.filter((s) => s.availabilityStatus === 'transmision_confirmada');
  const detectableActive = active.filter((sta) => {
    const d = haversineKm(params.epicenterLat, params.epicenterLon, sta.latitude, sta.longitude);
    const hyp = Math.sqrt(d * d + safeDepth * safeDepth);
    return computeStationPhaseDetectability(sta, params.magnitude, hyp).sDetectable;
  });

  let maxActiveSArrivalSec = 25;
  if (detectableActive.length > 0) {
    maxActiveSArrivalSec = Math.max(
      ...detectableActive.map((sta) => {
        const d = haversineKm(params.epicenterLat, params.epicenterLon, sta.latitude, sta.longitude);
        const hyp = Math.sqrt(d * d + safeDepth * safeDepth);
        return hyp / vs;
      })
    );
  } else if (active.length > 0 && (params.magnitude === null || params.magnitude === undefined)) {
    maxActiveSArrivalSec = Math.max(
      ...active.map((sta) => {
        const d = haversineKm(params.epicenterLat, params.epicenterLon, sta.latitude, sta.longitude);
        const hyp = Math.sqrt(d * d + safeDepth * safeDepth);
        return hyp / vs;
      })
    );
  }

  const codaSec =
    detectableActive.length > 0
      ? Math.min(26, Math.max(12, (params.magnitude ?? 4.0) * 3.2))
      : 12;
  const fadeDurationSec = 10;
  const eventEndSec = Number((maxActiveSArrivalSec + codaSec).toFixed(1));
  const fadeStartSec = Number(Math.max(maxActiveSArrivalSec + 2, eventEndSec - fadeDurationSec).toFixed(1));

  const t = Math.max(0, params.elapsedSec);
  const isFinished = t >= eventEndSec;
  const isFading = !isFinished && t >= fadeStartSec;
  const waveOpacity = isFinished
    ? 0
    : t <= fadeStartSec
    ? 1
    : Math.max(0, 1 - (t - fadeStartSec) / Math.max(1, eventEndSec - fadeStartSec));

  const panamaCityDistKm = haversineKm(
    params.epicenterLat,
    params.epicenterLon,
    PANAMA_CITY_COORDS.lat,
    PANAMA_CITY_COORDS.lon
  );
  const panamaHyp = Math.sqrt(panamaCityDistKm * panamaCityDistKm + safeDepth * safeDepth);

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
