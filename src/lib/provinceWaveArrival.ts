import panamaAdm1 from '../data/panama-adm1.json' with { type: 'json' };
import { haversineKm, normalizeProvinceName } from './geoPanama.ts';

export interface ProvinceCapitalInfo {
  province: string;
  cabecera: string;
  lat: number;
  lon: number;
  isComarca?: boolean;
}

/**
 * Official provincial and comarca capitals (cabeceras) of the Republic of Panama.
 * All coordinates are verified inside their respective ADM1 polygon boundaries so
 * epicenter-province arrivals measure to the cabecera rather than the border.
 */
export const PANAMA_PROVINCE_CAPITALS: Record<string, ProvinceCapitalInfo> = {
  'Bocas del Toro': {
    province: 'Bocas del Toro',
    cabecera: 'Bocas del Toro',
    lat: 9.3406,
    lon: -82.241,
  },
  'Coclé': {
    province: 'Coclé',
    cabecera: 'Penonomé',
    lat: 8.5189,
    lon: -80.3572,
  },
  'Colón': {
    province: 'Colón',
    cabecera: 'Colón',
    lat: 9.3545,
    lon: -79.9001,
  },
  'Chiriquí': {
    province: 'Chiriquí',
    cabecera: 'David',
    lat: 8.4273,
    lon: -82.4308,
  },
  'Darién': {
    province: 'Darién',
    cabecera: 'La Palma',
    lat: 8.4063,
    lon: -78.1396,
  },
  'Herrera': {
    province: 'Herrera',
    cabecera: 'Chitré',
    lat: 7.961,
    lon: -80.4294,
  },
  'Los Santos': {
    province: 'Los Santos',
    cabecera: 'Las Tablas',
    lat: 7.7647,
    lon: -80.2748,
  },
  'Panamá': {
    province: 'Panamá',
    cabecera: 'Ciudad de Panamá',
    lat: 8.9833,
    lon: -79.5167,
  },
  'Panamá Oeste': {
    province: 'Panamá Oeste',
    cabecera: 'La Chorrera',
    lat: 8.8803,
    lon: -79.7833,
  },
  'Veraguas': {
    province: 'Veraguas',
    cabecera: 'Santiago',
    lat: 8.1,
    lon: -80.9833,
  },
  'Comarca Emberá-Wounaan': {
    province: 'Comarca Emberá-Wounaan',
    cabecera: 'Unión Chocó',
    lat: 8.3768,
    lon: -77.4473,
    isComarca: true,
  },
  'Comarca Guna Yala': {
    province: 'Comarca Guna Yala',
    cabecera: 'Gaigirgordub',
    lat: 9.45,
    lon: -78.95,
    isComarca: true,
  },
  'Comarca Ngäbe-Buglé': {
    province: 'Comarca Ngäbe-Buglé',
    cabecera: 'Llano Tugrí',
    lat: 8.4167,
    lon: -81.6833,
    isComarca: true,
  },
};

export const PANAMA_CITY_TARGET = {
  id: 'ciudad-de-panama',
  name: 'Ciudad de Panamá',
  cabecera: 'Ciudad de Panamá',
  lat: 8.9833,
  lon: -79.5167,
} as const;

interface RawFeature {
  properties?: { shapeName?: string; name?: string };
  geometry: {
    type: 'Polygon' | 'MultiPolygon' | string;
    coordinates: number[][][] | number[][][][];
  };
}

function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, rings: number[][][]): boolean {
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

function pointInFeature(lon: number, lat: number, feature: RawFeature): boolean {
  if (feature.geometry.type === 'Polygon') {
    return pointInPolygon(lon, lat, feature.geometry.coordinates as number[][][]);
  }
  if (feature.geometry.type === 'MultiPolygon') {
    const multi = feature.geometry.coordinates as number[][][][];
    return multi.some((poly) => pointInPolygon(lon, lat, poly));
  }
  return false;
}

/**
 * Computes exact minimum surface distance (km) from (epiLat, epiLon) to any edge segment
 * of all exterior rings in a province GeoJSON feature.
 */
function minDistanceToFeatureBoundaryKm(
  epiLat: number,
  epiLon: number,
  feature: RawFeature
): { distKm: number; closestLat: number; closestLon: number } {
  const polys: number[][][][] =
    feature.geometry.type === 'Polygon'
      ? [feature.geometry.coordinates as number[][][]]
      : feature.geometry.type === 'MultiPolygon'
      ? (feature.geometry.coordinates as number[][][][])
      : [];

  let minDist = Infinity;
  let bestLat = epiLat;
  let bestLon = epiLon;

  const kmPerDegLat = 110.574;
  const cosRef = Math.max(0.2, Math.cos((epiLat * Math.PI) / 180));
  const kmPerDegLon = 111.32 * cosRef;

  for (const poly of polys) {
    // Use outer ring of each polygon (index 0)
    const ring = poly[0];
    if (!ring || ring.length === 0) continue;

    for (let i = 0; i < ring.length; i++) {
      const p1 = ring[i];
      const p2 = ring[(i + 1) % ring.length];
      const ax = (p1[0] - epiLon) * kmPerDegLon;
      const ay = (p1[1] - epiLat) * kmPerDegLat;
      const bx = (p2[0] - epiLon) * kmPerDegLon;
      const by = (p2[1] - epiLat) * kmPerDegLat;

      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;

      let t = 0;
      if (lenSq > 1e-12) {
        t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
      }

      const candLon = p1[0] + t * (p2[0] - p1[0]);
      const candLat = p1[1] + t * (p2[1] - p1[1]);
      // Quick Euclidean bound check to avoid redundant trig when far away
      const approxDist = Math.hypot(ax + t * dx, ay + t * dy);
      if (approxDist < minDist + 2.5) {
        const dKm = haversineKm(epiLat, epiLon, candLat, candLon);
        if (dKm < minDist) {
          minDist = dKm;
          bestLat = candLat;
          bestLon = candLon;
        }
      }
    }
  }

  return {
    distKm: Number.isFinite(minDist) ? minDist : 0,
    closestLat: bestLat,
    closestLon: bestLon,
  };
}

export interface ProvinceWaveTarget {
  id: string;
  province: string;
  cabecera: string;
  isComarca: boolean;
  isEpicenterProvince: boolean;
  referenceMode: 'cabecera' | 'limite';
  referenceLabel: string;
  targetLat: number;
  targetLon: number;
  epicentralDistanceKm: number;
  hypocentralDistanceKm: number;
  pArrivalSec: number;
  sArrivalSec: number;
}

export interface ProvinceWaveArrivalStatus extends ProvinceWaveTarget {
  sRemainingSec: number;
  pRemainingSec: number;
  pReached: boolean;
  sReached: boolean;
}

export interface PanamaProvinceArrivalSchedule {
  epicenterProvince: string | null;
  panamaCity: ProvinceWaveTarget;
  provinces: ProvinceWaveTarget[];
}

export interface PanamaProvinceArrivalLiveState {
  epicenterProvince: string | null;
  panamaCity: ProvinceWaveArrivalStatus;
  provinces: ProvinceWaveArrivalStatus[];
}

/**
 * Computes seismic wave arrival times for Ciudad de Panamá AND every province/comarca of Panama:
 * - For Ciudad de Panamá: exact hypocentral distance to Ciudad de Panamá (8.9833°N, 79.5167°W).
 * - For provinces outside the epicenter: distance to the nearest boundary/limit of that province
 *   (first point touched by the expanding wavefront).
 * - Exception for the epicenter province: measures distance to the provincial cabecera (capital)
 *   instead of 0 km boundary.
 */
export function computePanamaProvinceArrivalSchedule(params: {
  epicenterLat: number;
  epicenterLon: number;
  depthKm: number;
  vpKmS?: number;
  vsKmS?: number;
}): PanamaProvinceArrivalSchedule {
  const vp = params.vpKmS && params.vpKmS > 0 ? params.vpKmS : 5.8;
  const vs = params.vsKmS && params.vsKmS > 0 ? params.vsKmS : 3.5;
  const safeDepth = Math.max(0, Number.isFinite(params.depthKm) ? params.depthKm : 10);

  // 1. Dedicated Ciudad de Panamá calculation
  const cityDistKm = haversineKm(
    params.epicenterLat,
    params.epicenterLon,
    PANAMA_CITY_TARGET.lat,
    PANAMA_CITY_TARGET.lon
  );
  const cityHypKm = Math.sqrt(cityDistKm * cityDistKm + safeDepth * safeDepth);
  const panamaCity: ProvinceWaveTarget = {
    id: PANAMA_CITY_TARGET.id,
    province: PANAMA_CITY_TARGET.name,
    cabecera: PANAMA_CITY_TARGET.cabecera,
    isComarca: false,
    isEpicenterProvince: false,
    referenceMode: 'cabecera',
    referenceLabel: 'Ciudad capital',
    targetLat: PANAMA_CITY_TARGET.lat,
    targetLon: PANAMA_CITY_TARGET.lon,
    epicentralDistanceKm: Number(cityDistKm.toFixed(1)),
    hypocentralDistanceKm: Number(cityHypKm.toFixed(1)),
    pArrivalSec: Number((cityHypKm / vp).toFixed(1)),
    sArrivalSec: Number((cityHypKm / vs).toFixed(1)),
  };

  // 2. All 13 ADM1 provinces & comarcas
  const features = (panamaAdm1 as { features: RawFeature[] }).features;
  let detectedEpicenterProvince: string | null = null;
  const provinces: ProvinceWaveTarget[] = [];

  for (const feat of features) {
    const rawName = feat.properties?.shapeName || feat.properties?.name || '';
    const provName = normalizeProvinceName(rawName);
    const capInfo = PANAMA_PROVINCE_CAPITALS[provName];
    if (!capInfo) continue;

    const isInside = pointInFeature(params.epicenterLon, params.epicenterLat, feat);
    if (isInside && !detectedEpicenterProvince) {
      detectedEpicenterProvince = provName;
    }

    let epiDistKm: number;
    let targetLat: number;
    let targetLon: number;
    let referenceMode: 'cabecera' | 'limite';
    let referenceLabel: string;

    if (isInside) {
      epiDistKm = haversineKm(params.epicenterLat, params.epicenterLon, capInfo.lat, capInfo.lon);
      targetLat = capInfo.lat;
      targetLon = capInfo.lon;
      referenceMode = 'cabecera';
      referenceLabel = `Cabecera: ${capInfo.cabecera}`;
    } else {
      const border = minDistanceToFeatureBoundaryKm(params.epicenterLat, params.epicenterLon, feat);
      epiDistKm = border.distKm;
      targetLat = border.closestLat;
      targetLon = border.closestLon;
      referenceMode = 'limite';
      referenceLabel = 'Al límite';
    }

    const hypKm = Math.sqrt(epiDistKm * epiDistKm + safeDepth * safeDepth);
    provinces.push({
      id: provName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      province: provName,
      cabecera: capInfo.cabecera,
      isComarca: Boolean(capInfo.isComarca),
      isEpicenterProvince: isInside,
      referenceMode,
      referenceLabel,
      targetLat: Number(targetLat.toFixed(4)),
      targetLon: Number(targetLon.toFixed(4)),
      epicentralDistanceKm: Number(epiDistKm.toFixed(1)),
      hypocentralDistanceKm: Number(hypKm.toFixed(1)),
      pArrivalSec: Number((hypKm / vp).toFixed(1)),
      sArrivalSec: Number((hypKm / vs).toFixed(1)),
    });
  }

  provinces.sort((a, b) => a.sArrivalSec - b.sArrivalSec || a.province.localeCompare(b.province));

  return {
    epicenterProvince: detectedEpicenterProvince,
    panamaCity,
    provinces,
  };
}

export function applyElapsedToArrivalSchedule(
  schedule: PanamaProvinceArrivalSchedule,
  elapsedSec: number
): PanamaProvinceArrivalLiveState {
  const t = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const attach = (target: ProvinceWaveTarget): ProvinceWaveArrivalStatus => ({
    ...target,
    pRemainingSec: Number(Math.max(0, target.pArrivalSec - t).toFixed(1)),
    sRemainingSec: Number(Math.max(0, target.sArrivalSec - t).toFixed(1)),
    pReached: t >= target.pArrivalSec,
    sReached: t >= target.sArrivalSec,
  });

  return {
    epicenterProvince: schedule.epicenterProvince,
    panamaCity: attach(schedule.panamaCity),
    provinces: schedule.provinces.map(attach),
  };
}
