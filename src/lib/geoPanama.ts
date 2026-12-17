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
  if (lat >= 7.5 && lat <= 9.0 && lon >= -80.2 && lon <= -78.1) {
    return 'Golfo de Panamá';
  }
  if (lat >= 7.4 && lat <= 8.4 && lon >= -82.9 && lon <= -81.4) {
    return 'Golfo de Chiriquí';
  }
  if (lat >= 7.0 && lat <= 7.8 && lon >= -81.4 && lon <= -80.4) {
    return 'Sur de Azuero / Isla Coiba';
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
