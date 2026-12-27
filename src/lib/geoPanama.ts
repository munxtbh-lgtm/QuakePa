const EARTH_RADIUS_KM = 6371.0088;

export const PANAMA_BOUNDS = {
  minLat: 6.4,
  maxLat: 10.4,
  minLon: -83.8,
  maxLon: -76.8,
} as const;

export const PANAMA_CENTER: [number, number] = [8.55, -80.15];

export function isValidCoordinate(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}

export function isNearPanama(lat: number, lon: number): boolean {
  if (!isValidCoordinate(lat, lon)) return false;
  return (
    lat >= PANAMA_BOUNDS.minLat &&
    lat <= PANAMA_BOUNDS.maxLat &&
    lon >= PANAMA_BOUNDS.minLon &&
    lon <= PANAMA_BOUNDS.maxLon
  );
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

export interface GeoFeatureLike {
  properties: {
    shapeName?: string;
    name?: string;
  };
  geometry: {
    type: string;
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

export function normalizeProvinceName(rawName: string): string {
  const map: Record<string, string> = {
    'Colón Province': 'Colón',
    'Provincia de Bocas del Toro': 'Bocas del Toro',
    'Provincia de Darién': 'Darién',
    'Comarca Emberá-Wounaan': 'Comarca Emberá-Wounaan',
    'Comarca Guna Yala': 'Comarca Guna Yala',
    'Provincia de Herrera': 'Herrera',
    'Provincia de Los Santos': 'Los Santos',
    'Comarca Ngäbe-Buglé': 'Comarca Ngäbe-Buglé',
    'Provincia de Panamá Oeste': 'Panamá Oeste',
    'Provincia de Panamá': 'Panamá',
    'Provincia de Veraguas': 'Veraguas',
    'Provincia de Chiriquí': 'Chiriquí',
    'Provincia de Coclé': 'Coclé',
  };
  return map[rawName] || rawName;
}

export function isPointInPanamaLand(
  lat: number,
  lon: number,
  features: GeoFeatureLike[]
): boolean {
  if (!isValidCoordinate(lat, lon)) return false;
  for (const feature of features) {
    const geom = feature.geometry;
    if (geom.type === 'Polygon') {
      if (pointInPolygon(lon, lat, geom.coordinates as number[][][])) {
        return true;
      }
    } else if (geom.type === 'MultiPolygon') {
      const multi = geom.coordinates as number[][][][];
      for (const poly of multi) {
        if (pointInPolygon(lon, lat, poly)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Determines whether a coordinate belongs strictly to Panama's national territory
 * (ADM1 provinces/comarcas + islands) OR Panama's sovereign Pacific/Caribbean waters
 * (Golfo de Panamá, Golfo de Chiriquí, Sur de Azuero / Coiba, Mar Caribe & Pacífico Panameño),
 * explicitly rejecting earthquakes on Costa Rica or Colombia mainland.
 */
export function isWithinPanamaNationalAndMaritime(
  lat: number,
  lon: number,
  features: GeoFeatureLike[]
): boolean {
  if (!isValidCoordinate(lat, lon) || !isNearPanama(lat, lon)) return false;

  // 1. Inside authoritative Panama provincial/comarca land & island polygons -> always valid
  if (features.length > 0 && isPointInPanamaLand(lat, lon, features)) {
    return true;
  }

  // 2. Reject Costa Rica mainland, Osa Peninsula, Golfo Dulce, Talamanca, and CR Caribbean coast
  if (lat >= 8.03 && lon < -82.89) {
    return false;
  }
  // Costa Rica southeastern Caribbean coast (Sixaola / Limón) north-west of border mouth (9.57, -82.56)
  if (lat >= 9.42 && lon < -82.56) {
    return false;
  }
  // West of Puntarenas/Osa maritime wedge south of Punta Burica (8.03, -82.88) -> SSW boundary
  if (lat < 8.03) {
    const westMaritimeLimit = -82.88 - (8.03 - lat) * 0.28;
    if (lon < westMaritimeLimit) {
      return false;
    }
  }

  // 3. Reject Colombia mainland (Chocó, Urabá, Serranía del Darién east slope)
  // Points on Panama land in Darién/Guna Yala already returned true in step 1.
  // Any non-ADM1 point east of -77.36 is Golfo de Urabá / Colombian mainland
  if (lon > -77.36) {
    return false;
  }
  // Non-ADM1 points between 7.20N and 8.68N east of -77.95 belong to Colombian Chocó / Atrato basin
  if (lat >= 7.20 && lat <= 8.68 && lon > -77.95) {
    return false;
  }
  // South of 7.20N coastal Colombia (Juradó / Bahía Solano) east of -77.95
  if (lat < 7.20 && lon > -77.95) {
    return false;
  }

  // 4. Reject Central/Northern Pacific & Caribbean far outside Panama's national maritime domain
  if (lat > 10.35 || lat < 6.45) {
    return false;
  }

  // 5. Remaining valid ocean points: Golfo de Panamá, Golfo de Chiriquí, Sur de Azuero/Coiba, Mar Caribe & Pacífico Panameño
  return true;
}

export function isExternalReferenceStation(sta: {
  isExternalReference?: boolean;
  province?: string;
  network?: string;
}): boolean {
  if (sta.isExternalReference) return true;
  const prov = (sta.province || '').toLowerCase();
  if (prov.includes('frontera') || prov.includes('limítrofe')) return true;
  const net = (sta.network || '').toUpperCase();
  return net === 'CM' || net === 'TC' || net === 'G' || net === 'II' || net === 'OV';
}

export function filterVisiblePanamaStations<
  T extends { isExternalReference?: boolean; province?: string; network?: string }
>(stations: T[]): T[] {
  return stations.filter((s) => !isExternalReferenceStation(s));
}

export function classifyPanamaProvinceWithFeatures(
  lat: number,
  lon: number,
  features: GeoFeatureLike[]
): string {
  if (!isValidCoordinate(lat, lon)) return 'Coordenada inválida';
  for (const feature of features) {
    const geom = feature.geometry;
    const raw = feature.properties.shapeName || feature.properties.name || '';
    if (geom.type === 'Polygon') {
      if (pointInPolygon(lon, lat, geom.coordinates as number[][][])) {
        return normalizeProvinceName(raw);
      }
    } else if (geom.type === 'MultiPolygon') {
      const multi = geom.coordinates as number[][][][];
      for (const poly of multi) {
        if (pointInPolygon(lon, lat, poly)) {
          return normalizeProvinceName(raw);
        }
      }
    }
  }
  return classifyMaritimeOrBorderZone(lat, lon);
}

export function classifyMaritimeOrBorderZone(lat: number, lon: number): string {
  if (!isValidCoordinate(lat, lon)) return 'Coordenada inválida';

  // Costas y aguas de Bahía de Parita (Herrera, Los Santos, Coclé)
  if (lat >= 7.8 && lat <= 8.35 && lon >= -80.65 && lon <= -80.05) {
    return 'Bahía de Parita (Península de Azuero)';
  }

  // Costas y aguas del Sur de la Península de Azuero (Tonosí, Pedasí, Punta Mala, Cambutal, Isla Cañas)
  if (lat >= 7.0 && lat <= 7.85 && lon >= -81.15 && lon <= -79.95) {
    return 'Sur de Azuero (Península de Azuero)';
  }

  // Golfo de Montijo e Isla Coiba (Veraguas Sur)
  if (lat >= 7.1 && lat <= 7.85 && lon >= -81.9 && lon < -81.15) {
    return 'Golfo de Montijo / Isla Coiba';
  }

  // Golfo de Panamá (aguas este y centro hacia el archipiélago de Las Perlas)
  if (lat >= 7.5 && lat <= 9.0 && lon > -80.05 && lon <= -78.1) {
    return 'Golfo de Panamá';
  }

  // Golfo de Chiriquí
  if (lat >= 7.4 && lat <= 8.4 && lon >= -82.9 && lon <= -81.4) {
    return 'Golfo de Chiriquí';
  }

  if (lon < -82.85 && lat >= 7.8 && lat <= 9.7) {
    return 'Frontera Panamá - Costa Rica';
  }
  if (lon > -77.65 && lat >= 7.1 && lat <= 9.0) {
    return 'Frontera Panamá - Colombia';
  }
  if (lat >= 9.0 && lon >= -82.9 && lon <= -77.2) {
    return 'Mar Caribe (Panamá)';
  }
  if (lat < 8.6 && lon >= -83.8 && lon <= -77.2) {
    return 'Océano Pacífico (Panamá)';
  }
  return 'Territorio Nacional / Zona Limítrofe';
}

export function formatCoordLat(lat: number): string {
  if (!Number.isFinite(lat)) return '—';
  const hemi = lat >= 0 ? 'N' : 'S';
  return `${Math.abs(lat).toFixed(3)}° ${hemi}`;
}

export function formatCoordLon(lon: number): string {
  if (!Number.isFinite(lon)) return '—';
  const hemi = lon >= 0 ? 'E' : 'O';
  return `${Math.abs(lon).toFixed(3)}° ${hemi}`;
}
