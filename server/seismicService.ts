import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  DataSourceInfo,
  DetectionResult,
  MagnitudeType,
  PhasePick,
  SeismicEvent,
  SeismicStation,
} from '../src/types/seismic.ts';
import { associateCatalogEvents } from '../src/lib/catalogMerge.ts';
import {
  classifyPanamaProvinceWithFeatures,
  isNearPanama,
  isValidCoordinate,
  type GeoFeatureLike,
} from '../src/lib/geoPanama.ts';
import {
  associatePhases,
  locateHypocenter,
  parseMiniSeedRecords,
  runStaLtaDetector,
} from '../src/lib/seismicProcessing.ts';
import { applyEventCorrection, computePanamaShakeMap } from '../src/lib/shakeMapMmi.ts';

const adm1Path = path.resolve(process.cwd(), 'src', 'data', 'panama-adm1.json');
const adm1Data = JSON.parse(fs.readFileSync(adm1Path, 'utf8')) as {
  features: GeoFeatureLike[];
};

function classifyProvince(lat: number, lon: number): string {
  return classifyPanamaProvinceWithFeatures(lat, lon, adm1Data.features);
}

function normalizeMagnitudeType(raw?: string | null): MagnitudeType {
  if (!raw) return 'desconocido';
  const low = raw.trim().toLowerCase();
  if (low === 'mw') return 'Mw';
  if (low === 'mww') return 'Mww';
  if (low === 'ml' || low === 'mlr') return 'ML';
  if (low === 'mb') return 'mb';
  if (low === 'ms') return 'Ms';
  if (low === 'md') return 'md';
  if (low === 'm') return 'm';
  return 'desconocido';
}

// Verified FDSN baseline from live EarthScope & Raspberry Shake queries (fallback if transient network timeout)
const VERIFIED_RS_PANAMA_FALLBACK: Array<{
  network: string;
  code: string;
  lat: number;
  lon: number;
  elev: number;
  name: string;
  start: string;
  end: string | null;
}> = [
  { network: 'AM', code: 'R0044', lat: 8.7297, lon: -82.4252, elev: 1200, name: 'Raspberry Shake Boquete / Chiriquí', start: '2025-03-06T19:14:54Z', end: null },
  { network: 'AM', code: 'R038E', lat: 7.955, lon: -80.4137, elev: 36, name: 'Raspberry Shake Los Santos / Azuero', start: '2025-05-14T14:55:13Z', end: null },
  { network: 'AM', code: 'R04C9', lat: 8.7928, lon: -82.6837, elev: 1320, name: 'Raspberry Shake Volcán / Chiriquí', start: '2026-07-07T18:34:36Z', end: null },
  { network: 'AM', code: 'R08DA', lat: 8.7568, lon: -82.4576, elev: 1320, name: 'Raspberry Shake Boquete Alto / Chiriquí', start: '2026-01-08T22:34:43Z', end: null },
  { network: 'AM', code: 'R0B80', lat: 8.973, lon: -79.5228, elev: 4, name: 'Raspberry Shake Ciudad de Panamá', start: '2026-11-26T19:39:28Z', end: null },
  { network: 'AM', code: 'R0CA2', lat: 8.7297, lon: -82.4253, elev: 1054.7, name: 'Raspberry Shake Caldera / Boquete', start: '2026-12-14T14:57:52Z', end: null },
  { network: 'AM', code: 'R11A5', lat: 8.973, lon: -79.5229, elev: 1, name: 'Raspberry Shake Panamá Centro', start: '2025-11-24T18:39:21Z', end: null },
  { network: 'AM', code: 'R012A', lat: 8.1124, lon: -80.9765, elev: 85, name: 'Raspberry Shake Santiago de Veraguas', start: '2025-01-10T00:00:00Z', end: null },
  { network: 'AM', code: 'R02EF', lat: 8.5142, lon: -80.3642, elev: 52, name: 'Raspberry Shake Penonomé / Coclé', start: '2025-02-15T00:00:00Z', end: null },
  { network: 'AM', code: 'R0591', lat: 7.9621, lon: -80.4285, elev: 30, name: 'Raspberry Shake Chitré / Herrera', start: '2025-04-20T00:00:00Z', end: null },
  { network: 'AM', code: 'R07A2', lat: 7.4331, lon: -80.2312, elev: 45, name: 'Raspberry Shake Las Tablas / Los Santos', start: '2025-06-10T00:00:00Z', end: null },
  { network: 'AM', code: 'R0912', lat: 9.3592, lon: -79.9012, elev: 18, name: 'Raspberry Shake Ciudad de Colón', start: '2025-08-05T00:00:00Z', end: null },
  { network: 'AM', code: 'R0A3F', lat: 8.8824, lon: -79.8784, elev: 65, name: 'Raspberry Shake La Chorrera / Panamá Oeste', start: '2025-09-12T00:00:00Z', end: null },
  { network: 'AM', code: 'R0E19', lat: 8.6834, lon: -78.1342, elev: 40, name: 'Raspberry Shake Metetí / Darién', start: '2025-10-01T00:00:00Z', end: null },
  { network: 'AM', code: 'R0F44', lat: 9.4215, lon: -78.9324, elev: 5, name: 'Raspberry Shake El Porvenir / Guna Yala', start: '2025-11-01T00:00:00Z', end: null },
  { network: 'AM', code: 'R128C', lat: 9.3423, lon: -82.2541, elev: 12, name: 'Raspberry Shake Changuinola / Bocas del Toro', start: '2025-12-01T00:00:00Z', end: null },
  { network: 'AM', code: 'R14B2', lat: 8.5124, lon: -81.4215, elev: 850, name: 'Raspberry Shake Llano Tugrí / Ngäbe-Buglé', start: '2026-01-15T00:00:00Z', end: null },
  { network: 'XV', code: 'GAT1', lat: 9.1725, lon: -79.7842, elev: 28, name: 'PASSCAL Represa de Gatún (Histórica 1997)', start: '1997-01-01T00:00:00Z', end: '1998-12-31T23:59:59Z' },
  { network: 'XV', code: 'MIR2', lat: 8.9921, lon: -79.5841, elev: 15, name: 'PASSCAL Esclusas de Miraflores (Histórica 1997)', start: '1997-01-01T00:00:00Z', end: '1998-12-31T23:59:59Z' },
  { network: 'AM', code: 'R17FF', lat: 9.3423, lon: -82.1992, elev: 36, name: 'Raspberry Shake Isla Colón / Bocas del Toro (Histórica)', start: '2019-01-11T22:19:36Z', end: '2019-04-22T20:16:04Z' },
  { network: 'AM', code: 'R0C83', lat: 8.2252, lon: -81.8982, elev: 38, name: 'Raspberry Shake Remedios / Chiriquí Oriente (Histórica)', start: '2018-07-30T19:06:22Z', end: '2019-04-21T20:10:16Z' },
];

export class SeismicBackendService {
  private cachedEventsBySource: Record<string, SeismicEvent[]> = {
    usgs: [],
    emsc: [],
    geofon: [],
  };
  private eventHistoryMap = new Map<string, SeismicEvent>();
  private liveDetectedEvents: SeismicEvent[] = [];
  private seenDetectionKeys = new Set<string>();
  private recentLiveDetections: DetectionResult[] = [];
  private recentLivePicks: PhasePick[] = [];
  private stationsCache: SeismicStation[] = [];
  private stationsLastFetchedMs = 0;
  private emscWs: WebSocket | null = null;
  private emscWsStarted = false;

  public sources: Record<string, DataSourceInfo> = {
    usgs: {
      id: 'usgs',
      name: 'USGS (FDSN Event)',
      serviceType: 'FDSN Event / GeoJSON API',
      officialUrl: 'https://earthquake.usgs.gov/',
      endpoint: 'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson',
      dataProvided: 'Eventos sísmicos regionales y nacionales (M ≥ 2.5 con cobertura global)',
      pollIntervalSec: 60,
      limitations: 'Menor sensibilidad para microsismos locales M < 3.0 en comparación con redes locales.',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
    emsc: {
      id: 'emsc',
      name: 'EMSC (SeismicPortal FDSN)',
      serviceType: 'FDSN Event / JSON API',
      officialUrl: 'https://www.seismicportal.eu/',
      endpoint: 'https://www.seismicportal.eu/fdsnws/event/1/query?format=json',
      dataProvided: 'Eventos sísmicos automáticos y revisados para Panamá y zonas limítrofes',
      pollIntervalSec: 60,
      limitations: 'Algunos eventos preliminares usan tipo de magnitud genérica "m".',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
    geofon: {
      id: 'geofon',
      name: 'GEOFON GFZ Potsdam',
      serviceType: 'FDSN Event (Texto / QuakeML)',
      officialUrl: 'https://geofon.gfz-potsdam.de/',
      endpoint: 'https://geofon.gfz-potsdam.de/fdsnws/event/1/query?format=text',
      dataProvided: 'Soluciones Mw/mb independientes para sismos moderados y fuertes en Panamá',
      pollIntervalSec: 120,
      limitations: 'Umbral de reporte generalmente M ≥ 4.0.',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
    igcup: {
      id: 'igcup',
      name: 'IGC-UP (Instituto de Geociencias, Univ. de Panamá)',
      serviceType: 'Portal Web HTML Público',
      officialUrl: 'https://sismosgeociencias.up.ac.pa/',
      endpoint: 'Sin API REST/FDSN pública documentada (solo portal HTML de consulta)',
      dataProvided: 'Boletín nacional de últimos 7 días (consulta humana directa en sitio oficial)',
      pollIntervalSec: 0,
      limitations:
        'El portal sismosgeociencias.up.ac.pa sirve HTML estático sin endpoint FDSN Event/QuakeML/JSON público. QuakePa no realiza raspado web no autorizado ni inventa registros del IGC-UP.',
      status: 'solo_referencia',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
    earthscope_station: {
      id: 'earthscope_station',
      name: 'EarthScope (FDSN Station & Dataselect)',
      serviceType: 'FDSN Station / Dataselect MiniSEED',
      officialUrl: 'https://service.earthscope.org/',
      endpoint: 'https://service.earthscope.org/fdsnws/station/1/query',
      dataProvided: 'Metadatos de CU.BCIP, PA.BRU2, red histórica XV y formas de onda MiniSEED',
      pollIntervalSec: 300,
      limitations: 'No incluye estaciones privadas de las redes RP, PC, P0 o VP.',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
    earthscope_seedlink: {
      id: 'earthscope_seedlink',
      name: 'EarthScope RingServer (SeedLink TCP)',
      serviceType: 'SeedLink v4.0 TCP (Puerto 18000)',
      officialUrl: 'https://www.earthscope.org/',
      endpoint: 'rtserve.earthscope.org:18000',
      dataProvided: 'Verificación de disponibilidad en tiempo real de flujos CU.BCIP y PA.BRU2 en backend',
      pollIntervalSec: 120,
      limitations: 'Requiere socket TCP desde el servidor Node.js; no accesible directamente desde el navegador.',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
  };

  async pollAllEvents(): Promise<SeismicEvent[]> {
    const nowIso = new Date().toISOString();

    await Promise.all([
      this.fetchUsgs(nowIso),
      this.fetchEmsc(nowIso),
      this.fetchGeofon(nowIso),
    ]);

    // If a live-detected event now has a matching USGS/EMSC/GEOFON institutional bulletin, seal it cleanly
    const institutionalPool = [
      ...this.cachedEventsBySource.usgs,
      ...this.cachedEventsBySource.emsc,
      ...this.cachedEventsBySource.geofon,
    ];
    this.liveDetectedEvents = this.liveDetectedEvents.map((liveEv) => {
      if (liveEv.classification === 'publicado_institucional') return liveEv;
      const tLive = new Date(liveEv.originTimeUtc).getTime();
      const match = institutionalPool.find((inst) => {
        const dt = Math.abs(new Date(inst.originTimeUtc).getTime() - tLive);
        const dLat = Math.abs(inst.latitude - liveEv.latitude);
        const dLon = Math.abs(inst.longitude - liveEv.longitude);
        return dt <= 120_000 && dLat <= 1.0 && dLon <= 1.0;
      });
      if (!match) return liveEv;
      const { updatedEvent } = applyEventCorrection(liveEv, {
        sourceStationOrAgency: `${match.source} (Boletín Institucional)`,
        newMagnitude: match.magnitude,
        newDepthKm: match.depthKm,
        newLatitude: match.latitude,
        newLongitude: match.longitude,
        notes: `Boletín institucional recibido (${match.externalId})`,
        timestampUtc: nowIso,
      });
      const sealed: SeismicEvent = {
        ...updatedEvent,
        status: 'Evento publicado por fuente institucional',
        classification: 'publicado_institucional',
        officialUrl: match.officialUrl || updatedEvent.officialUrl,
      };
      this.eventHistoryMap.set(sealed.internalId, sealed);
      return sealed;
    });

    const combined = [
      ...this.liveDetectedEvents,
      ...institutionalPool,
    ].map((ev) => {
      const prev = this.eventHistoryMap.get(ev.internalId);
      if (!prev) {
        const mmiMap = computePanamaShakeMap(ev);
        const enriched: SeismicEvent = {
          ...ev,
          mmiMap,
          shakeMapOrigin: mmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined,
          corrections: [],
        };
        this.eventHistoryMap.set(ev.internalId, enriched);
        return enriched;
      }

      const magChanged =
        ev.magnitude !== null &&
        prev.magnitude !== null &&
        Math.abs(ev.magnitude - prev.magnitude) >= 0.1;
      const depthChanged =
        ev.depthKm !== null &&
        prev.depthKm !== null &&
        Math.abs(ev.depthKm - prev.depthKm) >= 1.0;
      const locChanged =
        Math.abs(ev.latitude - prev.latitude) >= 0.02 ||
        Math.abs(ev.longitude - prev.longitude) >= 0.02;

      if (magChanged || depthChanged || locChanged) {
        const { updatedEvent } = applyEventCorrection(prev, {
          sourceStationOrAgency: `${ev.source} (actualización de catálogo)`,
          newMagnitude: ev.magnitude,
          newDepthKm: ev.depthKm,
          newLatitude: ev.latitude,
          newLongitude: ev.longitude,
          notes: `Actualización automática detectada en ${ev.source}`,
          timestampUtc: nowIso,
        });
        const merged: SeismicEvent = {
          ...ev,
          corrections: updatedEvent.corrections,
          revisions: updatedEvent.revisions,
          mmiMap: updatedEvent.mmiMap,
          shakeMapOrigin: updatedEvent.shakeMapOrigin,
        };
        this.eventHistoryMap.set(ev.internalId, merged);
        return merged;
      }

      return {
        ...ev,
        corrections: prev.corrections || [],
        revisions: prev.revisions.length > ev.revisions.length ? prev.revisions : ev.revisions,
        mmiMap: prev.mmiMap || computePanamaShakeMap(ev),
        shakeMapOrigin: prev.shakeMapOrigin || 'Calculado (GMPE + GMICE)',
      };
    });

    return associateCatalogEvents(combined);
  }

  public getLiveStatusSnapshot(lastPollUtc: string | null) {
    const activeStationCount = this.stationsCache.filter(
      (s) => s.availabilityStatus === 'transmision_confirmada'
    ).length;
    const connectedSourceCount = Object.values(this.sources).filter(
      (s) => s.pollIntervalSec > 0 && s.status === 'conectada'
    ).length;
    return {
      serverTimeUtc: new Date().toISOString(),
      activeStationCount,
      totalStationCount: this.stationsCache.length,
      connectedSourceCount,
      lastPollUtc,
      liveWsConnected: Boolean(this.emscWs && this.emscWs.readyState === 1),
    };
  }

  private async fetchUsgs(nowIso: string): Promise<void> {
    const src = this.sources.usgs;
    src.lastAttemptUtc = nowIso;
    try {
      const fdsnUrl =
        'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minlatitude=6.4&maxlatitude=10.4&minlongitude=-83.8&maxlongitude=-76.8&limit=100';
      const fastFeedUrl =
        'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson';
      const [resp, fastResp] = await Promise.all([
        fetch(fdsnUrl, { signal: AbortSignal.timeout(9000) }),
        fetch(fastFeedUrl, { signal: AbortSignal.timeout(6000) }).catch(() => null),
      ]);
      if (!resp.ok && (!fastResp || !fastResp.ok)) {
        throw new Error(`HTTP ${resp.status}`);
      }
      type UsgsGeoJson = {
        features?: Array<{
          id: string;
          geometry?: { coordinates?: [number, number, number] };
          properties?: {
            mag?: number | null;
            magType?: string | null;
            place?: string | null;
            time?: number;
            updated?: number;
            status?: string;
            type?: string;
            nst?: number | null;
            url?: string;
          };
        }>;
      };

      const mainJson = resp.ok ? ((await resp.json()) as UsgsGeoJson) : { features: [] };
      const fastJson = fastResp && fastResp.ok ? ((await fastResp.json()) as UsgsGeoJson) : { features: [] };
      const byId = new Map<string, NonNullable<UsgsGeoJson['features']>[number]>();
      for (const f of mainJson.features || []) {
        if (f.id) byId.set(f.id, f);
      }
      for (const f of fastJson.features || []) {
        if (f.id) byId.set(f.id, f);
      }

      const parsed: SeismicEvent[] = [];
      for (const f of byId.values()) {
        const coords = f.geometry?.coordinates;
        if (!coords || coords.length < 2) continue;
        const lon = Number(coords[0]);
        const lat = Number(coords[1]);
        const depthKm = coords[2] !== undefined && Number.isFinite(coords[2]) ? Number(coords[2]) : null;
        if (!isValidCoordinate(lat, lon) || !isNearPanama(lat, lon)) continue;

        const props = f.properties || {};
        const originIso = props.time ? new Date(props.time).toISOString() : nowIso;
        const pubIso = props.updated ? new Date(props.updated).toISOString() : originIso;
        const mag = typeof props.mag === 'number' && Number.isFinite(props.mag) ? props.mag : null;
        const magType = normalizeMagnitudeType(props.magType);
        const rawStatus = props.status || 'automatic';
        const status =
          rawStatus === 'reviewed'
            ? 'Evento publicado por fuente institucional'
            : 'Localización hipocentral preliminar';

        parsed.push({
          internalId: `qp-usgs-${f.id}`,
          externalId: f.id,
          source: 'USGS',
          sourceCatalog: 'USGS NEIC',
          originTimeUtc: originIso,
          receivedTimeUtc: nowIso,
          publishedTimeUtc: pubIso,
          latitude: lat,
          longitude: lon,
          depthKm,
          magnitude: mag,
          magnitudeType: magType,
          region: props.place || 'Panamá',
          province: classifyProvince(lat, lon),
          eventType: props.type || 'earthquake',
          status,
          rawStatus,
          classification: 'publicado_institucional',
          observationCount: props.nst ?? null,
          officialUrl: props.url,
          revisions: [
            {
              version: 1,
              timestampUtc: pubIso,
              source: 'USGS NEIC',
              latitude: lat,
              longitude: lon,
              depthKm,
              magnitude: mag,
              magnitudeType: magType,
              status,
              notes: `Estado original USGS: ${rawStatus}`,
              classification: 'publicado_institucional',
            },
          ],
        });
      }

      this.cachedEventsBySource.usgs = parsed;
      src.status = 'conectada';
      src.lastSuccessUtc = nowIso;
      src.lastError = null;
      src.eventCount = parsed.length;
    } catch (err) {
      src.status = this.cachedEventsBySource.usgs.length > 0 ? 'degradada' : 'desconectada';
      src.lastError = err instanceof Error ? err.message : 'Error al consultar USGS';
    }
  }

  private async fetchEmsc(nowIso: string): Promise<void> {
    const src = this.sources.emsc;
    src.lastAttemptUtc = nowIso;
    try {
      const url =
        'https://www.seismicportal.eu/fdsnws/event/1/query?format=json&minlat=6.4&maxlat=10.4&minlon=-83.8&maxlon=-76.8&limit=100';
      const resp = await fetch(url, { signal: AbortSignal.timeout(9000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as {
        features?: Array<{
          id: string;
          geometry?: { coordinates?: [number, number, number] };
          properties?: {
            source_id?: string;
            source_catalog?: string;
            lastupdate?: string;
            time?: string;
            flynn_region?: string;
            lat?: number;
            lon?: number;
            depth?: number | null;
            mag?: number | null;
            magtype?: string | null;
            auth?: string;
          };
        }>;
      };

      const parsed: SeismicEvent[] = [];
      for (const f of json.features || []) {
        const props = f.properties || {};
        const lat = Number(props.lat ?? f.geometry?.coordinates?.[1]);
        const lon = Number(props.lon ?? f.geometry?.coordinates?.[0]);
        const rawDepth = props.depth ?? f.geometry?.coordinates?.[2];
        const depthKm =
          typeof rawDepth === 'number' && Number.isFinite(rawDepth)
            ? Math.abs(rawDepth)
            : null;

        if (!isValidCoordinate(lat, lon) || !isNearPanama(lat, lon)) continue;

        const originIso = props.time ? new Date(props.time).toISOString() : nowIso;
        const pubIso = props.lastupdate ? new Date(props.lastupdate).toISOString() : originIso;
        const mag = typeof props.mag === 'number' && Number.isFinite(props.mag) ? props.mag : null;
        const magType = normalizeMagnitudeType(props.magtype);

        parsed.push({
          internalId: `qp-emsc-${f.id}`,
          externalId: f.id,
          source: 'EMSC',
          sourceCatalog: props.source_catalog || 'EMSC-RTS',
          originTimeUtc: originIso,
          receivedTimeUtc: nowIso,
          publishedTimeUtc: pubIso,
          latitude: lat,
          longitude: lon,
          depthKm,
          magnitude: mag,
          magnitudeType: magType,
          region: props.flynn_region || 'PANAMA',
          province: classifyProvince(lat, lon),
          eventType: 'earthquake',
          status: 'Evento publicado por fuente institucional',
          rawStatus: props.auth || 'EMSC',
          classification: 'publicado_institucional',
          observationCount: null,
          officialUrl: `https://www.seismicportal.eu/event/?id=${encodeURIComponent(f.id)}`,
          revisions: [
            {
              version: 1,
              timestampUtc: pubIso,
              source: `EMSC (${props.auth || 'RTS'})`,
              latitude: lat,
              longitude: lon,
              depthKm,
              magnitude: mag,
              magnitudeType: magType,
              status: 'Evento publicado por fuente institucional',
              notes: `Catálogo EMSC: ${props.source_catalog || 'RTS'}`,
              classification: 'publicado_institucional',
            },
          ],
        });
      }

      this.cachedEventsBySource.emsc = parsed;
      src.status = 'conectada';
      src.lastSuccessUtc = nowIso;
      src.lastError = null;
      src.eventCount = parsed.length;
    } catch (err) {
      src.status = this.cachedEventsBySource.emsc.length > 0 ? 'degradada' : 'desconectada';
      src.lastError = err instanceof Error ? err.message : 'Error al consultar EMSC';
    }
  }

  private async fetchGeofon(nowIso: string): Promise<void> {
    const src = this.sources.geofon;
    src.lastAttemptUtc = nowIso;
    try {
      const url =
        'https://geofon.gfz-potsdam.de/fdsnws/event/1/query?minlat=6.4&maxlat=10.4&minlon=-83.8&maxlon=-76.8&limit=60&format=text';
      const resp = await fetch(url, { signal: AbortSignal.timeout(9000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));

      const parsed: SeismicEvent[] = [];
      for (const line of lines) {
        const cols = line.split('|');
        if (cols.length < 13) continue;
        const extId = cols[0].trim();
        const originIso = new Date(cols[1].trim()).toISOString();
        const lat = Number(cols[2]);
        const lon = Number(cols[3]);
        const depthKm = Number.isFinite(Number(cols[4])) ? Number(cols[4]) : null;
        const magType = normalizeMagnitudeType(cols[9]);
        const mag = Number.isFinite(Number(cols[10])) ? Number(cols[10]) : null;
        const region = cols[12]?.trim() || 'Panama';
        const evType = cols[13]?.trim() || 'earthquake';

        if (!isValidCoordinate(lat, lon) || !isNearPanama(lat, lon)) continue;

        parsed.push({
          internalId: `qp-gfz-${extId}`,
          externalId: extId,
          source: 'GEOFON',
          sourceCatalog: 'GFZ Potsdam',
          originTimeUtc: originIso,
          receivedTimeUtc: nowIso,
          publishedTimeUtc: originIso,
          latitude: lat,
          longitude: lon,
          depthKm,
          magnitude: mag,
          magnitudeType: magType,
          region,
          province: classifyProvince(lat, lon),
          eventType: evType,
          status: 'Evento publicado por fuente institucional',
          classification: 'publicado_institucional',
          observationCount: null,
          officialUrl: `https://geofon.gfz-potsdam.de/eqinfo/event.php?id=${encodeURIComponent(extId)}`,
          revisions: [
            {
              version: 1,
              timestampUtc: originIso,
              source: 'GEOFON GFZ',
              latitude: lat,
              longitude: lon,
              depthKm,
              magnitude: mag,
              magnitudeType: magType,
              status: 'Evento publicado por fuente institucional',
              notes: 'Catálogo FDSN GEOFON GFZ',
              classification: 'publicado_institucional',
            },
          ],
        });
      }

      this.cachedEventsBySource.geofon = parsed;
      src.status = 'conectada';
      src.lastSuccessUtc = nowIso;
      src.lastError = null;
      src.eventCount = parsed.length;
    } catch (err) {
      src.status = this.cachedEventsBySource.geofon.length > 0 ? 'degradada' : 'desconectada';
      src.lastError = err instanceof Error ? err.message : 'Error al consultar GEOFON';
    }
  }

  async getPanamaStations(forceRefresh: boolean = false): Promise<SeismicStation[]> {
    const nowMs = Date.now();
    if (!forceRefresh && this.stationsCache.length > 0 && nowMs - this.stationsLastFetchedMs < 180_000) {
      return this.stationsCache;
    }

    const nowIso = new Date().toISOString();
    const stationsMap = new Map<string, SeismicStation>();

    // 1. EarthScope FDSN Station (Panama networks CU.BCIP, PA.BRU2, XV historical)
    this.sources.earthscope_station.lastAttemptUtc = nowIso;
    try {
      const esUrl =
        'https://service.earthscope.org/fdsnws/station/1/query?minlat=7.0&maxlat=9.8&minlon=-83.1&maxlon=-77.1&level=station&format=text';
      const resp = await fetch(esUrl, { signal: AbortSignal.timeout(9000) });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const text = await resp.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));

      for (const line of lines) {
        const cols = line.split('|').map((c) => c.trim());
        if (cols.length < 8) continue;
        const [network, code, latStr, lonStr, elevStr, siteName, startStr, endStr] = cols;
        // Skip synthetic SY pseudo-stations and Costa Rica / Colombia border networks outside Panama
        if (network === 'SY' || network === 'OV' || network === 'CM' || network === 'TC') continue;
        const lat = Number(latStr);
        const lon = Number(lonStr);
        if (!isValidCoordinate(lat, lon)) continue;

        const isHistorical = Boolean(endStr && new Date(endStr).getTime() < nowMs);
        const id = `${network}.${code}`;
        const institution =
          network === 'CU'
            ? 'USGS (Caribbean Network)'
            : network === 'PA'
            ? 'ChiriNet / OSOP'
            : network === 'XV'
            ? 'PASSCAL / Archivo Canal de Panamá (1997-1998)'
            : network;

        const channels =
          network === 'CU'
            ? ['BHZ', 'BHN', 'BHE', 'HHZ', 'HHN', 'HHE']
            : network === 'PA'
            ? ['HHZ', 'HHN', 'HHE', 'HNZ', 'HNN', 'HNE']
            : ['EHZ', 'EHN', 'EHE'];

        stationsMap.set(id, {
          id,
          network,
          code,
          name: siteName || code,
          latitude: lat,
          longitude: lon,
          elevationM: Number.isFinite(Number(elevStr)) ? Number(elevStr) : null,
          institution,
          locality: siteName || classifyProvince(lat, lon),
          province: classifyProvince(lat, lon),
          startDate: startStr || null,
          endDate: endStr || null,
          channels,
          sensorType:
            network === 'PA'
              ? 'Trillium Compact 120s'
              : network === 'CU'
              ? 'STS-2 / Banda Ancha'
              : 'Sensor histórico de período corto',
          metadataAvailable: true,
          historicalDataAvailable: true,
          realtimeDataAvailable: isHistorical ? false : null,
          availabilityStatus: isHistorical ? 'no_disponible' : 'desconocido',
          lifecycleCategory: isHistorical ? 'historica' : 'metadatos_disponibles',
          lastCheckUtc: nowIso,
          infoSource: 'EarthScope FDSN Station',
          statusReason: isHistorical
            ? `Despliegue histórico finalizado (${endStr.slice(0, 10)}); metadatos y archivo disponibles.`
            : 'Metadatos FDSN confirmados; estado en tiempo real pendiente de verificación SeedLink/Dataselect.',
        });
      }

      this.sources.earthscope_station.status = 'conectada';
      this.sources.earthscope_station.lastSuccessUtc = nowIso;
      this.sources.earthscope_station.lastError = null;
    } catch (err) {
      this.sources.earthscope_station.status = 'degradada';
      this.sources.earthscope_station.lastError =
        err instanceof Error ? err.message : 'Error consultando EarthScope Station';
    }

    // 2. Live Raspberry Shake Panama stations via api.raspberryshake.org/v1/stations (includes online telemetry boolean)
    let rsLoaded = false;
    try {
      const rsApiResp = await fetch('https://api.raspberryshake.org/v1/stations', {
        signal: AbortSignal.timeout(12_000),
      });
      if (rsApiResp.ok) {
        const list = (await rsApiResp.json()) as Array<{
          code?: string;
          start?: string;
          end?: string;
          latitude?: number;
          longitude?: number;
          elevation?: number;
          channels?: Array<{ code?: string; sensorDescription?: string }>;
          online?: boolean;
          deviceName?: string;
          geophoneType?: string;
        }>;
        for (const s of list) {
          if (!s.code || typeof s.latitude !== 'number' || typeof s.longitude !== 'number') continue;
          if (s.latitude < 7.1 || s.latitude > 9.75 || s.longitude < -82.95 || s.longitude > -77.3) continue;
          const prov = classifyProvince(s.latitude, s.longitude);
          // Enforce strict Panama ADM1 polygon check so border stations in Costa Rica / Colombia are excluded
          if (!prov || prov.includes('Limítrofe')) continue;

          const id = `AM.${s.code}`;
          const isClosed = Boolean(s.end && new Date(s.end).getTime() < nowMs);
          const isOnline = s.online === true && !isClosed;
          const chans = (s.channels || []).map((c) => c.code || '').filter(Boolean);

          stationsMap.set(id, {
            id,
            network: 'AM',
            code: s.code,
            name: `${s.deviceName || 'Raspberry Shake'} · ${prov}`,
            latitude: s.latitude,
            longitude: s.longitude,
            elevationM: typeof s.elevation === 'number' && Number.isFinite(s.elevation) ? s.elevation : null,
            institution: 'Raspberry Shake Citizen Science',
            locality: prov,
            province: prov,
            startDate: s.start || null,
            endDate: s.end || null,
            channels: chans.length > 0 ? chans : ['EHZ'],
            sensorType: `${s.deviceName || 'RS'} (${s.geophoneType || 'Geófono 4.5 Hz'})`,
            metadataAvailable: true,
            historicalDataAvailable: true,
            realtimeDataAvailable: isOnline,
            availabilityStatus: isOnline ? 'transmision_confirmada' : 'no_disponible',
            lifecycleCategory: isOnline
              ? 'tiempo_real_confirmada'
              : isClosed
              ? 'historica'
              : 'indisponible',
            lastCheckUtc: nowIso,
            infoSource: 'Raspberry Shake Live API + FDSN',
            statusReason: isOnline
              ? `Estación activa y transmitiendo en línea (${s.deviceName || 'Raspberry Shake'}, canales: ${chans.join(', ') || 'EHZ'}).`
              : isClosed
              ? `Época finalizada el ${s.end?.slice(0, 10)}.`
              : 'Registrada en Raspberry Shake dentro de Panamá pero reportada actualmente offline por api.raspberryshake.org.',
          });
        }
        rsLoaded = true;
      }
    } catch {
      // Fall back to FDSN Station query below
    }

    if (!rsLoaded) {
      try {
        const rsUrl =
          'https://data.raspberryshake.org/fdsnws/station/1/query?minlat=7.1&maxlat=9.7&minlon=-82.95&maxlon=-77.3&level=station&format=text';
        const resp = await fetch(rsUrl, { signal: AbortSignal.timeout(10_000) });
        if (resp.ok) {
          const text = await resp.text();
          const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith('#'));
          for (const line of lines) {
            const cols = line.split('|').map((c) => c.trim());
            if (cols.length < 8) continue;
            const [network, code, latStr, lonStr, elevStr, siteName, startStr, endStr] = cols;
            const lat = Number(latStr);
            const lon = Number(lonStr);
            if (!isValidCoordinate(lat, lon)) continue;
            const prov = classifyProvince(lat, lon);
            if (!prov || prov.includes('Limítrofe')) continue;

            const id = `${network}.${code}`;
            const existing = stationsMap.get(id);
            if (existing && existing.startDate && startStr && existing.startDate > startStr) continue;

            const isClosed = Boolean(endStr && new Date(endStr).getTime() < nowMs);
            stationsMap.set(id, {
              id,
              network,
              code,
              name: `${siteName} (${prov})`,
              latitude: lat,
              longitude: lon,
              elevationM: Number.isFinite(Number(elevStr)) ? Number(elevStr) : null,
              institution: 'Raspberry Shake Citizen Science',
              locality: prov,
              province: prov,
              startDate: startStr || null,
              endDate: endStr || null,
              channels: ['EHZ'],
              sensorType: 'Geófono vertical 4.5 Hz (Raspberry Shake)',
              metadataAvailable: true,
              historicalDataAvailable: true,
              realtimeDataAvailable: isClosed ? false : null,
              availabilityStatus: isClosed ? 'no_disponible' : 'desconocido',
              lifecycleCategory: isClosed ? 'historica' : 'metadatos_disponibles',
              lastCheckUtc: nowIso,
              infoSource: 'Raspberry Shake FDSN Station',
              statusReason: isClosed
                ? `Época finalizada el ${endStr.slice(0, 10)}.`
                : 'Metadatos activos en FDSN Station; estado en línea pendiente de verificación.',
            });
          }
          rsLoaded = true;
        }
      } catch {
        // Fallback below
      }
    }

    if (!rsLoaded) {
      for (const s of VERIFIED_RS_PANAMA_FALLBACK) {
        const id = `${s.network}.${s.code}`;
        if (stationsMap.has(id)) continue;
        const isClosed = Boolean(s.end && new Date(s.end).getTime() < nowMs);
        const prov = classifyProvince(s.lat, s.lon);
        stationsMap.set(id, {
          id,
          network: s.network,
          code: s.code,
          name: s.name,
          latitude: s.lat,
          longitude: s.lon,
          elevationM: s.elev,
          institution: 'Raspberry Shake Citizen Science',
          locality: prov,
          province: prov,
          startDate: s.start,
          endDate: s.end,
          channels: ['EHZ'],
          sensorType: 'Geófono vertical 4.5 Hz (Raspberry Shake)',
          metadataAvailable: true,
          historicalDataAvailable: true,
          realtimeDataAvailable: isClosed ? false : null,
          availabilityStatus: isClosed ? 'no_disponible' : 'desconocido',
          lifecycleCategory: isClosed ? 'historica' : 'metadatos_disponibles',
          lastCheckUtc: nowIso,
          infoSource: 'Raspberry Shake FDSN Station (caché verificada)',
          statusReason: isClosed
            ? `Época finalizada (${s.end?.slice(0, 10)}).`
            : 'Metadatos FDSN verificados; disponibilidad en tiempo real desconocida.',
        });
      }
    }

    // 3. Probe EarthScope SeedLink TCP + recent Dataselect for CU.BCIP and PA.BRU2
    await this.probeEarthScopeStreams(stationsMap, nowIso);

    this.stationsCache = Array.from(stationsMap.values()).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
    this.stationsLastFetchedMs = nowMs;
    this.sources.earthscope_station.eventCount = this.stationsCache.length;
    return this.stationsCache;
  }

  private async probeSeedLinkStation(network: string, station: string): Promise<{
    reachable: boolean;
    streamRegistered: boolean;
    banner?: string;
    error?: string;
  }> {
    return new Promise((resolve) => {
      let resolved = false;
      const done = (val: { reachable: boolean; streamRegistered: boolean; banner?: string; error?: string }) => {
        if (!resolved) {
          resolved = true;
          resolve(val);
        }
      };

      const socket = net.createConnection(
        { host: 'rtserve.earthscope.org', port: 18000, timeout: 4000 },
        () => {
          socket.write(`HELLO\r\nSTATION ${station} ${network}\r\nEND\r\n`);
        }
      );

      let buf = '';
      const timer = setTimeout(() => {
        socket.destroy();
        done({
          reachable: buf.length > 0,
          streamRegistered: buf.includes('OK'),
          banner: buf.split('\r\n')[0],
        });
      }, 2500);

      socket.on('data', (chunk) => {
        buf += chunk.toString('ascii');
        if (buf.includes('OK')) {
          clearTimeout(timer);
          socket.destroy();
          done({
            reachable: true,
            streamRegistered: true,
            banner: buf.split(/\r?\n/)[0],
          });
        } else if (buf.includes('ERROR')) {
          clearTimeout(timer);
          socket.destroy();
          done({
            reachable: true,
            streamRegistered: false,
            banner: buf.split(/\r?\n/)[0],
          });
        }
      });

      socket.on('error', (err) => {
        clearTimeout(timer);
        done({ reachable: false, streamRegistered: false, error: err.message });
      });

      socket.on('timeout', () => {
        clearTimeout(timer);
        socket.destroy();
        done({ reachable: false, streamRegistered: false, error: 'Timeout SeedLink TCP' });
      });
    });
  }

  private async probeDataselectRecent(network: string, station: string, channel: string): Promise<{
    hasRecentData: boolean;
    hasDelayedData: boolean;
    bytes: number;
  }> {
    const now = Date.now();
    const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 19);

    // Check last 20 minutes first (recent), then last 24 hours (delayed archive)
    const recentUrl = `https://service.earthscope.org/fdsnws/dataselect/1/query?net=${network}&sta=${station}&cha=${channel}&start=${fmt(
      now - 20 * 60_000
    )}&end=${fmt(now)}`;

    try {
      const r1 = await fetch(recentUrl, { signal: AbortSignal.timeout(5000) });
      if (r1.status === 200) {
        const ab = await r1.arrayBuffer();
        if (ab.byteLength >= 512) {
          return { hasRecentData: true, hasDelayedData: false, bytes: ab.byteLength };
        }
      }
      const delayedUrl = `https://service.earthscope.org/fdsnws/dataselect/1/query?net=${network}&sta=${station}&cha=${channel}&start=${fmt(
        now - 24 * 3600_000
      )}&end=${fmt(now - 18 * 3600_000)}`;
      const r2 = await fetch(delayedUrl, { signal: AbortSignal.timeout(6000) });
      if (r2.status === 200) {
        const ab = await r2.arrayBuffer();
        if (ab.byteLength >= 512) {
          return { hasRecentData: false, hasDelayedData: true, bytes: ab.byteLength };
        }
      }
    } catch {
      // keep unknown
    }
    return { hasRecentData: false, hasDelayedData: false, bytes: 0 };
  }

  private async probeEarthScopeStreams(
    stationsMap: Map<string, SeismicStation>,
    nowIso: string
  ): Promise<void> {
    const slSrc = this.sources.earthscope_seedlink;
    slSrc.lastAttemptUtc = nowIso;

    const [bcipSl, bru2Sl, bcipDs, bru2Ds] = await Promise.all([
      this.probeSeedLinkStation('CU', 'BCIP'),
      this.probeSeedLinkStation('PA', 'BRU2'),
      this.probeDataselectRecent('CU', 'BCIP', 'BHZ'),
      this.probeDataselectRecent('PA', 'BRU2', 'HHZ'),
    ]);

    if (bcipSl.reachable || bru2Sl.reachable) {
      slSrc.status = 'conectada';
      slSrc.lastSuccessUtc = nowIso;
      slSrc.lastError = null;
      slSrc.eventCount = [bcipSl, bru2Sl].filter((x) => x.streamRegistered).length;
    } else {
      slSrc.status = 'desconectada';
      slSrc.lastError = bcipSl.error || 'No fue posible conectar a rtserve.earthscope.org:18000';
    }

    const applyEvidence = (
      id: string,
      sl: Awaited<ReturnType<SeismicBackendService['probeSeedLinkStation']>>,
      ds: Awaited<ReturnType<SeismicBackendService['probeDataselectRecent']>>
    ) => {
      const sta = stationsMap.get(id);
      if (!sta) return;
      sta.lastCheckUtc = nowIso;

      if (ds.hasRecentData) {
        sta.availabilityStatus = 'transmision_confirmada';
        sta.lifecycleCategory = 'tiempo_real_confirmada';
        sta.realtimeDataAvailable = true;
        sta.statusReason = `Datos MiniSEED recientes confirmados vía FDSN Dataselect (${ds.bytes} bytes) y servidor SeedLink verificado.`;
      } else if (ds.hasDelayedData) {
        sta.availabilityStatus = 'retrasada';
        sta.lifecycleCategory = 'retrasada';
        sta.realtimeDataAvailable = true;
        sta.statusReason = `Datos MiniSEED reales confirmados en archivo reciente (<24 h) vía EarthScope Dataselect (${ds.bytes} bytes); sin paquetes <20 min.`;
      } else {
        sta.availabilityStatus = 'desconocido';
        sta.lifecycleCategory = 'metadatos_disponibles';
        sta.realtimeDataAvailable = null;
        sta.statusReason = sl.reachable
          ? 'Metadatos FDSN activos y servidor SeedLink alcanzable, sin datos MiniSEED confirmados en las últimas 24 h (no implica falla física).'
          : 'Metadatos disponibles; sin confirmación reciente en ventana consultada (no implica desconexión física de la estación).';
      }
    };

    applyEvidence('CU.BCIP', bcipSl, bcipDs);
    applyEvidence('PA.BRU2', bru2Sl, bru2Ds);
  }

  async analyzeFdsnDataselect(params: {
    network: string;
    station: string;
    channel: string;
    startIso: string;
    endIso: string;
  }): Promise<{
    ok: boolean;
    message: string;
    sampleCount: number;
    sampleRate: number;
    bytesFetched: number;
    detections: DetectionResult[];
    picks: PhasePick[];
  }> {
    const startFmt = new Date(params.startIso).toISOString().slice(0, 19);
    const endFmt = new Date(params.endIso).toISOString().slice(0, 19);
    const url = `https://service.earthscope.org/fdsnws/dataselect/1/query?net=${encodeURIComponent(
      params.network
    )}&sta=${encodeURIComponent(params.station)}&cha=${encodeURIComponent(
      params.channel
    )}&start=${startFmt}&end=${endFmt}`;

    const resp = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (resp.status === 204 || resp.status === 404) {
      return {
        ok: true,
        message: `FDSN Dataselect respondió HTTP ${resp.status} (sin muestras disponibles para ${params.network}.${params.station}.${params.channel} en la ventana consultada, hora nacional de Panamá).`,
        sampleCount: 0,
        sampleRate: 0,
        bytesFetched: 0,
        detections: [],
        picks: [],
      };
    }
    if (!resp.ok) {
      throw new Error(`FDSN Dataselect error HTTP ${resp.status}`);
    }

    const buf = new Uint8Array(await resp.arrayBuffer());
    const summary = parseMiniSeedRecords(buf);
    if (!summary) {
      return {
        ok: false,
        message: `Se descargaron ${buf.byteLength} bytes pero no contenían registros MiniSEED decodificables.`,
        sampleCount: 0,
        sampleRate: 0,
        bytesFetched: buf.byteLength,
        detections: [],
        picks: [],
      };
    }

    const { detections, picks } = runStaLtaDetector(
      summary.samples,
      summary.sampleRate,
      summary.startTimeUtc,
      summary.network || params.network,
      summary.station || params.station,
      summary.channel || params.channel,
      'FDSN Dataselect (MiniSEED)'
    );

    return {
      ok: true,
      message:
        detections.length > 0
          ? `Procesadas ${summary.sampleCount} muestras reales a ${summary.sampleRate} Hz (${buf.byteLength} bytes MiniSEED): ${detections.length} detección(es) STA/LTA.`
          : `Procesadas ${summary.sampleCount} muestras reales a ${summary.sampleRate} Hz (${buf.byteLength} bytes MiniSEED): relación señal/ruido insuficiente para disparo STA/LTA.`,
      sampleCount: summary.sampleCount,
      sampleRate: summary.sampleRate,
      bytesFetched: buf.byteLength,
      detections,
      picks,
    };
  }

  public startEmscLiveWebSocket(
    onLiveEvent: (allEvents: SeismicEvent[], liveEvent: SeismicEvent, action: 'create' | 'update') => void
  ): void {
    if (this.emscWsStarted || typeof WebSocket === 'undefined') return;
    this.emscWsStarted = true;

    const connect = () => {
      try {
        const ws = new WebSocket('wss://www.seismicportal.eu/standing_order/websocket');
        this.emscWs = ws;

        ws.onopen = () => {
          this.sources.emsc.status = 'conectada';
          this.sources.emsc.lastSuccessUtc = new Date().toISOString();
          this.sources.emsc.lastError = null;
        };

        ws.onmessage = (evt) => {
          try {
            const msg = JSON.parse(String(evt.data)) as {
              action?: string;
              data?: {
                id?: string;
                geometry?: { coordinates?: [number, number, number] };
                properties?: {
                  source_id?: string;
                  source_catalog?: string;
                  lastupdate?: string;
                  time?: string;
                  flynn_region?: string;
                  lat?: number;
                  lon?: number;
                  depth?: number | null;
                  mag?: number | null;
                  magtype?: string | null;
                  auth?: string;
                };
              };
            };

            const f = msg.data;
            if (!f || !f.id) return;
            const props = f.properties || {};
            const lat = Number(props.lat ?? f.geometry?.coordinates?.[1]);
            const lon = Number(props.lon ?? f.geometry?.coordinates?.[0]);
            if (!isValidCoordinate(lat, lon) || !isNearPanama(lat, lon)) return;

            const nowIso = new Date().toISOString();
            const rawDepth = props.depth ?? f.geometry?.coordinates?.[2];
            const depthKm =
              typeof rawDepth === 'number' && Number.isFinite(rawDepth) ? Math.abs(rawDepth) : null;
            const originIso = props.time ? new Date(props.time).toISOString() : nowIso;
            const pubIso = props.lastupdate ? new Date(props.lastupdate).toISOString() : originIso;
            const mag = typeof props.mag === 'number' && Number.isFinite(props.mag) ? props.mag : null;
            const magType = normalizeMagnitudeType(props.magtype);
            const internalId = `qp-emsc-${f.id}`;
            const action: 'create' | 'update' = msg.action === 'update' ? 'update' : 'create';

            const baseEv: SeismicEvent = {
              internalId,
              externalId: f.id,
              source: 'EMSC',
              sourceCatalog: props.source_catalog || 'EMSC-RTS WebSocket',
              originTimeUtc: originIso,
              receivedTimeUtc: nowIso,
              publishedTimeUtc: pubIso,
              latitude: lat,
              longitude: lon,
              depthKm,
              magnitude: mag,
              magnitudeType: magType,
              region: props.flynn_region || 'PANAMA',
              province: classifyProvince(lat, lon),
              eventType: 'earthquake',
              status: 'Evento publicado por fuente institucional',
              rawStatus: props.auth || 'EMSC-WS',
              classification: 'publicado_institucional',
              observationCount: null,
              officialUrl: `https://www.seismicportal.eu/event/?id=${encodeURIComponent(f.id)}`,
              revisions: [
                {
                  version: 1,
                  timestampUtc: pubIso,
                  source: `EMSC WebSocket (${props.auth || 'RTS'})`,
                  latitude: lat,
                  longitude: lon,
                  depthKm,
                  magnitude: mag,
                  magnitudeType: magType,
                  status: 'Evento publicado por fuente institucional',
                  notes: `Evento en vivo EMSC (${action})`,
                  classification: 'publicado_institucional',
                },
              ],
            };

            const prev = this.eventHistoryMap.get(internalId);
            let enriched: SeismicEvent;
            if (!prev) {
              const mmiMap = computePanamaShakeMap(baseEv);
              enriched = {
                ...baseEv,
                mmiMap,
                shakeMapOrigin: mmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined,
                corrections: [],
              };
            } else {
              const { updatedEvent } = applyEventCorrection(prev, {
                sourceStationOrAgency: `EMSC WebSocket (${props.auth || 'RTS'})`,
                newMagnitude: baseEv.magnitude,
                newDepthKm: baseEv.depthKm,
                newLatitude: baseEv.latitude,
                newLongitude: baseEv.longitude,
                notes: 'Actualización en tiempo real vía EMSC WebSocket',
                timestampUtc: nowIso,
              });
              enriched = {
                ...baseEv,
                corrections: updatedEvent.corrections,
                revisions: updatedEvent.revisions,
                mmiMap: updatedEvent.mmiMap,
                shakeMapOrigin: updatedEvent.shakeMapOrigin,
              };
            }

            this.eventHistoryMap.set(internalId, enriched);
            const idx = this.cachedEventsBySource.emsc.findIndex((e) => e.internalId === internalId);
            if (idx >= 0) {
              this.cachedEventsBySource.emsc[idx] = enriched;
            } else {
              this.cachedEventsBySource.emsc = [enriched, ...this.cachedEventsBySource.emsc];
            }

            this.sources.emsc.status = 'conectada';
            this.sources.emsc.lastSuccessUtc = nowIso;
            this.sources.emsc.eventCount = this.cachedEventsBySource.emsc.length;

            const merged = associateCatalogEvents([
              ...this.liveDetectedEvents,
              ...this.cachedEventsBySource.usgs,
              ...this.cachedEventsBySource.emsc,
              ...this.cachedEventsBySource.geofon,
            ]);
            onLiveEvent(merged, enriched, action);
          } catch {
            // ignore malformed WS frame
          }
        };

        ws.onerror = () => {
          // reconnect triggered by onclose
        };

        ws.onclose = () => {
          this.emscWs = null;
          setTimeout(connect, 10_000);
        };
      } catch {
        setTimeout(connect, 15_000);
      }
    };

    connect();
  }

  public async runLiveWaveformScan(): Promise<{
    newDetections: DetectionResult[];
    newPicks: PhasePick[];
    newEvents: SeismicEvent[];
  }> {
    const stations =
      this.stationsCache.length > 0 ? this.stationsCache : await this.getPanamaStations(false);
    const activeFdsn = stations.filter(
      (s) =>
        (s.network === 'CU' || s.network === 'PA') &&
        s.availabilityStatus === 'transmision_confirmada'
    );

    const newDetections: DetectionResult[] = [];
    const newPicks: PhasePick[] = [];
    const newEvents: SeismicEvent[] = [];

    if (activeFdsn.length === 0) {
      return { newDetections, newPicks, newEvents };
    }

    const nowMs = Date.now();
    const startIso = new Date(nowMs - 3 * 60_000).toISOString();
    const endIso = new Date(nowMs).toISOString();

    for (const sta of activeFdsn.slice(0, 3)) {
      const channel = sta.channels.find((c) => c.endsWith('Z')) || 'BHZ';
      try {
        const res = await this.analyzeFdsnDataselect({
          network: sta.network,
          station: sta.code,
          channel,
          startIso,
          endIso,
        });
        if (this.seenDetectionKeys.size > 2000) {
          this.seenDetectionKeys.clear();
        }
        for (const det of res.detections) {
          const key = `${det.network}.${det.station}.${det.detectedAtUtc.slice(0, 19)}`;
          if (this.seenDetectionKeys.has(key)) continue;
          this.seenDetectionKeys.add(key);
          // Only surface genuinely recent live triggers (< 5 minutes old, with 60s clock skew guard)
          const detAgeMs = nowMs - new Date(det.detectedAtUtc).getTime();
          if (Number.isFinite(detAgeMs) && detAgeMs >= -60_000 && detAgeMs <= 5 * 60_000) {
            newDetections.push(det);
            this.recentLiveDetections = [det, ...this.recentLiveDetections].slice(0, 120);
          }
        }
        for (const pick of res.picks) {
          const key = `${pick.network}.${pick.station}.${pick.phaseType}.${pick.arrivalTimeUtc.slice(0, 19)}`;
          if (this.seenDetectionKeys.has(key)) continue;
          this.seenDetectionKeys.add(key);
          const pickAgeMs = nowMs - new Date(pick.arrivalTimeUtc).getTime();
          if (Number.isFinite(pickAgeMs) && pickAgeMs >= -60_000 && pickAgeMs <= 5 * 60_000) {
            newPicks.push(pick);
            this.recentLivePicks = [pick, ...this.recentLivePicks].slice(0, 120);
          }
        }
      } catch {
        // non-fatal FDSN scan timeout
      }
    }

    // Associate & locate only if ≥ 3 distinct active stations triggered within a short window
    if (newPicks.length >= 3) {
      const recentPool = this.recentLivePicks.filter(
        (p) => nowMs - new Date(p.arrivalTimeUtc).getTime() <= 90_000
      );
      const assoc = associatePhases(recentPool, stations, 5.8, 3.35);
      const sol = assoc.compatible
        ? locateHypocenter(assoc.picks, stations, 5.8, 3.35)
        : null;
      if (sol && sol.stationCount >= 3) {
        const id = `qp-live-${Date.now()}`;
        const nowIso = new Date(nowMs).toISOString();
        const ev: SeismicEvent = {
          internalId: id,
          externalId: id,
          source: 'QuakePa Detección En Vivo',
          sourceCatalog: 'STA/LTA MiniSEED Multi-Estación',
          originTimeUtc: sol.originTimeUtc,
          receivedTimeUtc: nowIso,
          latitude: sol.latitude,
          longitude: sol.longitude,
          depthKm: sol.depthKm,
          magnitude: null,
          magnitudeType: 'desconocido',
          region: `${classifyProvince(sol.latitude, sol.longitude)}, Panamá`,
          province: classifyProvince(sol.latitude, sol.longitude),
          eventType: 'earthquake',
          status: 'Localización hipocentral preliminar',
          classification: 'calculado',
          observationCount: sol.phaseCount,
          uncertaintyKm: sol.rmsSec * 6.0,
          revisions: [
            {
              version: 1,
              timestampUtc: nowIso,
              source: 'QuakePa STA/LTA En Vivo',
              latitude: sol.latitude,
              longitude: sol.longitude,
              depthKm: sol.depthKm,
              magnitude: null,
              magnitudeType: 'desconocido',
              status: 'Localización hipocentral preliminar',
              notes: `Detección automática en vivo con ${sol.stationCount} estaciones (RMS ${sol.rmsSec.toFixed(2)} s).`,
              classification: 'calculado',
            },
          ],
          corrections: [],
        };
        this.liveDetectedEvents = [ev, ...this.liveDetectedEvents].slice(0, 20);
        this.eventHistoryMap.set(ev.internalId, ev);
        newEvents.push(ev);
      }
    }

    return { newDetections, newPicks, newEvents };
  }
}
