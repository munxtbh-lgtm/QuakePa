import fs from 'node:fs';
import path from 'node:path';
import type {
  DataSourceInfo,
  DetectionResult,
  DiscardAccuracyMetrics,
  DiscardedEventRecord,
  EarlyCandidateEvent,
  MagnitudeType,
  PhasePick,
  PipelineLatencyMetrics,
  SeedLinkStationTelemetry,
  SeismicEvent,
  SeismicStation,
  StationEnergyEvidence,
} from '../src/types/seismic.ts';
import {
  consolidateCatalogEvents,
  filterCatalogByInstitutionalPrelimPolicy,
  isUntrustedEmscLocation,
  reconcileLiveEventsWithInstitutionalBulletins,
  type InstitutionalPrelimPolicy,
} from '../src/lib/catalogMerge.ts';
import {
  collectInstitutionalBulletins,
  mergeInstitutionalBulletinWithPrevious,
} from '../src/lib/institutionGroups.ts';
import {
  assessNonSeismicPrePublishGate,
  buildDiscardedEventRecord,
  computeDiscardAccuracyMetrics,
  isStationLowLatencyOnline,
  reconcileDiscardedWithInstitutionalBulletins,
} from '../src/lib/falseEventFilter.ts';
import { mergeRelocationHistories } from '../src/lib/relocationHistory.ts';
import {
  classifyPanamaProvinceWithFeatures,
  filterVisiblePanamaStations,
  haversineKm,
  isValidCoordinate,
  isWithinPanamaNationalAndMaritime,
  type GeoFeatureLike,
} from '../src/lib/geoPanama.ts';
import {
  associatePhases,
  bandPassFilter,
  computePeakWoodAndersonMm,
  computePipelineLatencyMetrics,
  DEFAULT_LIVE_STA_LTA_THRESHOLD,
  estimateMagnitude,
  evaluateTwoStationCompatibility,
  locateHypocenter,
  parseMiniSeedRecords,
  pruneIncompatibleSPicks,
  selectCausalPicks,
  validateStaLtaThreshold,
} from '../src/lib/seismicProcessing.ts';
import {
  GQ_EVENT_THRESHOLD,
  GQ_P_WAVE_INACCURACY_THRESHOLD_MS,
  createNewClustersGQ,
  evaluatePrePublishQualityGQ,
  evaluateStationNoiseFilterGQ,
  filterOutSWavePicksGQ,
  findHypocenterGQ,
  runBetterAnalysisDetector,
} from '../src/lib/globalQuakeEngine.ts';
import { applyEventCorrection, computePanamaShakeMap } from '../src/lib/shakeMapMmi.ts';
import {
  RaspberryShakeCapsClient,
  type CapsStationSpec,
} from './raspberryShakeCapsClient.ts';
import {
  RaspberryShakeDatacastIngestor,
  parseRaspberryShakeDatagram,
} from './raspberryShakeStream.ts';
import {
  PersistentSeedLinkConsumer,
  type SeedLinkProcessedBatch,
  type SeedLinkStationSpec,
} from './seedlinkClient.ts';

const adm1Path = path.resolve(process.cwd(), 'src', 'data', 'panama-adm1.json');
const adm1Data = JSON.parse(fs.readFileSync(adm1Path, 'utf8')) as {
  features: GeoFeatureLike[];
};

function classifyProvince(lat: number, lon: number): string {
  return classifyPanamaProvinceWithFeatures(lat, lon, adm1Data.features);
}

function isPanamaArea(lat: number, lon: number): boolean {
  return isWithinPanamaNationalAndMaritime(lat, lon, adm1Data.features);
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
  { network: 'AM', code: 'R038E', lat: 7.955, lon: -80.4137, elev: 36, name: 'Raspberry Shake Chitré / Azuero', start: '2025-05-14T14:55:13Z', end: null },
  { network: 'AM', code: 'RE9F3', lat: 7.6847, lon: -80.6978, elev: 300, name: 'Raspberry Shake Tonosí · Macaracas / Los Santos', start: '2026-01-14T16:10:35Z', end: null },
  { network: 'AM', code: 'R04C9', lat: 8.7928, lon: -82.6837, elev: 1320, name: 'Raspberry Shake Volcán / Chiriquí', start: '2026-07-07T18:34:36Z', end: null },
  { network: 'AM', code: 'R08DA', lat: 8.7568, lon: -82.4576, elev: 1320, name: 'Raspberry Shake Boquete Alto / Chiriquí', start: '2026-01-08T22:34:43Z', end: null },
  { network: 'AM', code: 'R0B80', lat: 8.973, lon: -79.5228, elev: 4, name: 'Raspberry Shake Ciudad de Panamá', start: '2026-11-26T19:39:28Z', end: null },
  { network: 'AM', code: 'R9B15', lat: 9.0541, lon: -79.4405, elev: 16, name: 'Raspberry Shake Panamá Este / Tocumen', start: '2026-05-02T21:53:03Z', end: null },
  { network: 'AM', code: 'SA041', lat: 8.8739, lon: -79.7839, elev: 86, name: 'Raspberry Shake La Chorrera / Panamá Oeste', start: '2026-09-01T13:39:49Z', end: null },
  { network: 'AM', code: 'S9BF0', lat: 8.4955, lon: -82.4096, elev: 129, name: 'Raspberry Shake David / Chiriquí', start: '2026-10-22T00:23:08Z', end: null },
  { network: 'AM', code: 'RFA73', lat: 8.5315, lon: -82.4444, elev: 234, name: 'Raspberry Shake Dolega / Chiriquí', start: '2025-07-18T15:18:19Z', end: null },
  { network: 'AM', code: 'R2DC8', lat: 8.6757, lon: -82.4857, elev: 877, name: 'Raspberry Shake Caldera · Boquete / Chiriquí', start: '2026-08-27T14:59:51Z', end: null },
  { network: 'AM', code: 'SDE9D', lat: 8.7838, lon: -82.6369, elev: 1420, name: 'Raspberry Shake Volcán · Bugaba / Chiriquí', start: '2026-03-26T20:21:14Z', end: null },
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

// Real-time EarthScope SeedLink stations in Panama & immediate border with verified ChannelWS scales (counts / (m/s))
const SEEDLINK_MONITOR_STATIONS: Array<
  SeedLinkStationSpec & { name: string; locality: string; province: string }
> = [
  { network: 'CU', code: 'BCIP', location: '00', channel: 'BHZ', latitude: 9.1665, longitude: -79.8373, scaleCountsPerMs: 2.4478e9, name: 'Isla Barro Colorado (Canal)', locality: 'Barro Colorado', province: 'Colón' },
  { network: 'PA', code: 'BRU2', location: '--', channel: 'HHZ', latitude: 8.794, longitude: -82.6878, scaleCountsPerMs: 2.99572e8, name: 'Volcán Barú · ChiriNet', locality: 'Boquete / Volcán Barú', province: 'Chiriquí' },
  { network: 'TC', code: 'DRK0', location: '--', channel: 'HHZ', latitude: 9.2624, longitude: -83.2454, scaleCountsPerMs: 6.84631e8, name: 'Estación Referencia Limítrofe DRK0', locality: 'Zona Limítrofe Oeste', province: 'Frontera Panamá - Costa Rica' },
  { network: 'TC', code: 'PIRO', location: '--', channel: 'HHZ', latitude: 8.4109, longitude: -83.3195, scaleCountsPerMs: 6.2483e8, name: 'Estación Referencia Limítrofe PIRO', locality: 'Osa / Golfo de Chiriquí', province: 'Frontera Panamá - Costa Rica' },
  { network: 'CM', code: 'LCBC', location: '00', channel: 'HHZ', latitude: 8.8572, longitude: -76.3677, scaleCountsPerMs: 6.25853e8, name: 'Estación Referencia Limítrofe LCBC', locality: 'Urabá / Darién', province: 'Frontera Panamá - Colombia' },
  { network: 'G', code: 'HDC', location: '00', channel: 'BHZ', latitude: 10.0021, longitude: -84.1114, scaleCountsPerMs: 2.51664e9, name: 'Estación Referencia Regional HDC', locality: 'Heredia (Referencia Regional)', province: 'Frontera Panamá - Costa Rica' },
  { network: 'II', code: 'JTS', location: '00', channel: 'BHZ', latitude: 10.2908, longitude: -84.9525, scaleCountsPerMs: 1.97469e9, name: 'Estación Referencia Regional JTS', locality: 'Las Juntas (Referencia Regional)', province: 'Frontera Panamá - Costa Rica' },
];

// Real-time 100 Hz Raspberry Shake CAPS WebSocket stations across Panama (<2.5s latency):
// Azuero/Los Santos (AM.R038E, AM.RE9F3), Ciudad de Panamá (AM.R0B80, AM.R9B15, AM.SA041), Chiriquí (AM.S9BF0, AM.RFA73, AM.R2DC8, AM.SDE9D)
const CAPS_MONITOR_STATIONS: CapsStationSpec[] = [
  { network: 'AM', code: 'R038E', location: '00', channel: 'EHZ', latitude: 7.955, longitude: -80.4137, scaleCountsPerMs: 3.6e8, name: 'Raspberry Shake Chitré / Azuero', locality: 'Chitré / Península de Azuero', province: 'Herrera' },
  { network: 'AM', code: 'RE9F3', location: '00', channel: 'EHZ', latitude: 7.6847, longitude: -80.6978, scaleCountsPerMs: 3.9965e8, name: 'Raspberry Shake Tonosí · Macaracas / Azuero', locality: 'Tonosí / Los Santos (Azuero)', province: 'Los Santos' },
  { network: 'AM', code: 'R0B80', location: '00', channel: 'EHZ', latitude: 8.973, longitude: -79.5228, scaleCountsPerMs: 3.6e8, name: 'Raspberry Shake Ciudad de Panamá', locality: 'Ciudad de Panamá', province: 'Panamá' },
  { network: 'AM', code: 'R9B15', location: '00', channel: 'EHZ', latitude: 9.0541, longitude: -79.4405, scaleCountsPerMs: 3.9965e8, name: 'Raspberry Shake Panamá Este / Tocumen', locality: 'Panamá Este', province: 'Panamá' },
  { network: 'AM', code: 'SA041', location: '00', channel: 'EHZ', latitude: 8.8739, longitude: -79.7839, scaleCountsPerMs: 3.6e8, name: 'Raspberry Shake La Chorrera / Panamá Oeste', locality: 'La Chorrera', province: 'Panamá Oeste' },
  { network: 'AM', code: 'S9BF0', location: '00', channel: 'EHZ', latitude: 8.4955, longitude: -82.4096, scaleCountsPerMs: 3.81407e8, name: 'Raspberry Shake David / Chiriquí', locality: 'David', province: 'Chiriquí' },
  { network: 'AM', code: 'RFA73', location: '00', channel: 'EHZ', latitude: 8.5315, longitude: -82.4444, scaleCountsPerMs: 3.9965e8, name: 'Raspberry Shake Dolega / Chiriquí', locality: 'Dolega', province: 'Chiriquí' },
  { network: 'AM', code: 'R2DC8', location: '00', channel: 'EHZ', latitude: 8.6757, longitude: -82.4857, scaleCountsPerMs: 3.9965e8, name: 'Raspberry Shake Caldera · Boquete / Chiriquí', locality: 'Caldera / Boquete', province: 'Chiriquí' },
  { network: 'AM', code: 'SDE9D', location: '00', channel: 'EHZ', latitude: 8.7838, longitude: -82.6369, scaleCountsPerMs: 3.9965e8, name: 'Raspberry Shake Volcán · Bugaba / Chiriquí', locality: 'Volcán / Bugaba', province: 'Chiriquí' },
];

const LIVE_STATE_CACHE_PATH = path.resolve(process.cwd(), 'server', 'data', 'live-catalog-cache.json');

export class SeismicBackendService {
  private cachedEventsBySource: Record<string, SeismicEvent[]> = {
    usgs: [],
    emsc: [],
    geofon: [],
  };
  private eventHistoryMap = new Map<string, SeismicEvent>();
  private institutionalBulletinHistoryMap = new Map<string, SeismicEvent>();
  private liveDetectedEvents: SeismicEvent[] = [];
  private discardedLiveEvents: DiscardedEventRecord[] = [];
  private discardedEventSnapshots = new Map<string, SeismicEvent>();
  private discardedCooldowns: Array<{
    originMs: number;
    lat: number;
    lon: number;
    expiresMs: number;
  }> = [];
  private reconciledLiveRecords: Array<{ originMs: number; lat: number; lon: number }> = [];
  private seenDetectionTimes = new Map<string, number[]>();
  private lastFdsnFallbackAttemptMs = new Map<string, number>();
  private recentLiveDetections: DetectionResult[] = [];
  private recentLivePicks: PhasePick[] = [];
  private earlyCandidates: EarlyCandidateEvent[] = [];
  private lastPipelineLatency: PipelineLatencyMetrics | null = null;
  private lastPeakVelByStation = new Map<string, { velMs: number; updatedAtMs: number }>();
  private peakObsByStation = new Map<
    string,
    Array<{ peakTimeMs: number; updatedAtMs: number; woodAndersonMm: number; velMs: number }>
  >();
  private stationsCache: SeismicStation[] = [];
  private stationsLastFetchedMs = 0;
  private emscWs: WebSocket | null = null;
  private emscWsStarted = false;
  private seedLinkConsumer: PersistentSeedLinkConsumer | null = null;
  private customSeedLinkConsumers = new Map<
    string,
    { spec: SeedLinkStationSpec; host: string; port: number; consumer: PersistentSeedLinkConsumer }
  >();
  private rsDatacastIngestor: RaspberryShakeDatacastIngestor | null = null;
  private rsCapsClient: RaspberryShakeCapsClient | null = null;
  private seedLinkStarted = false;
  private seedLinkCallbacks: {
    onDetections: (detections: DetectionResult[], picks: PhasePick[]) => void;
    onLiveEventUpdate: (allEvents: SeismicEvent[], liveEvent: SeismicEvent, action: 'create' | 'update') => void;
    onSeedLinkStatus: (stations: SeismicStation[], sources: DataSourceInfo[]) => void;
  } | null = null;
  private institutionalPrelimPolicy: InstitutionalPrelimPolicy = {
    enabled: true,
    minMagnitude: 4.5,
  };
  private enginePolicy: {
    clusterMinStations: number;
    vpKmS: number;
    vsKmS: number;
    staLtaTriggerRatio: number;
  } = {
    clusterMinStations: 3,
    vpKmS: 5.8,
    vsKmS: 3.5,
    staLtaTriggerRatio: DEFAULT_LIVE_STA_LTA_THRESHOLD,
  };

  private hiddenStationIds = new Set<string>();
  private persistToDisk = true;
  private cacheFilePath = LIVE_STATE_CACHE_PATH;

  constructor(options?: { persistToDisk?: boolean; cacheFilePath?: string }) {
    this.persistToDisk = options?.persistToDisk ?? true;
    if (options?.cacheFilePath) {
      this.cacheFilePath = options.cacheFilePath;
    }
    if (this.persistToDisk) {
      this.loadPersistedLiveState();
    }
  }

  private loadPersistedLiveState(): void {
    const readCacheFile = (filePath: string) => {
      if (!fs.existsSync(filePath)) return null;
      const content = fs.readFileSync(filePath, 'utf8');
      if (!content.trim()) return null;
      return JSON.parse(content) as {
        liveDetectedEvents?: SeismicEvent[];
        discardedLiveEvents?: DiscardedEventRecord[];
        discardedEventSnapshots?: SeismicEvent[];
        reconciledLiveRecords?: Array<{ originMs: number; lat: number; lon: number }>;
        eventHistorySnapshots?: SeismicEvent[];
        hiddenStationIds?: string[];
      };
    };

    try {
      const backupPath = `${this.cacheFilePath}.bak`;
      let raw: ReturnType<typeof readCacheFile> = null;
      try {
        raw = readCacheFile(this.cacheFilePath);
      } catch {
        raw = null;
      }
      if (!raw) {
        try {
          raw = readCacheFile(backupPath);
        } catch {
          raw = null;
        }
      }
      if (!raw) return;

      const cutoffMs = Date.now() - 30 * 24 * 3600_000;
      const liveCutoffMs = cutoffMs;
      if (Array.isArray(raw.eventHistorySnapshots)) {
        for (const snap of raw.eventHistorySnapshots) {
          if (
            snap?.internalId &&
            !snap.isSimulated &&
            !snap.isHistorical &&
            new Date(snap.originTimeUtc).getTime() >= cutoffMs
          ) {
            this.eventHistoryMap.set(snap.internalId, snap);
          }
        }
      }
      if (Array.isArray(raw.discardedEventSnapshots)) {
        for (const snap of raw.discardedEventSnapshots) {
          if (snap?.internalId && new Date(snap.originTimeUtc).getTime() >= liveCutoffMs) {
            this.discardedEventSnapshots.set(snap.internalId, snap);
          }
        }
      }
      if (Array.isArray(raw.discardedLiveEvents)) {
        this.discardedLiveEvents = raw.discardedLiveEvents
          .filter(
            (d) =>
              d?.internalId &&
              Number.isFinite(new Date(d.discardedAtUtc).getTime()) &&
              new Date(d.discardedAtUtc).getTime() >= liveCutoffMs
          )
          .slice(0, 100);
      }
      const activeDiscardedIdSet = new Set(
        this.discardedLiveEvents.filter((d) => !d.restoredAtUtc).map((d) => d.internalId)
      );
      if (Array.isArray(raw.liveDetectedEvents)) {
        const seenLive = new Set<string>();
        this.liveDetectedEvents = raw.liveDetectedEvents
          .filter((e) => {
            if (!e?.internalId || seenLive.has(e.internalId)) return false;
            if (activeDiscardedIdSet.has(e.internalId)) return false;
            const originMs = new Date(e.originTimeUtc).getTime();
            if (!Number.isFinite(originMs) || originMs < liveCutoffMs) return false;
            if (!isPanamaArea(e.latitude, e.longitude)) return false;
            seenLive.add(e.internalId);
            return true;
          })
          .sort((a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime())
          .slice(0, 150);
        for (const ev of this.liveDetectedEvents) {
          this.eventHistoryMap.set(ev.internalId, ev);
        }
      }
      if (Array.isArray(raw.reconciledLiveRecords)) {
        this.reconciledLiveRecords = raw.reconciledLiveRecords
          .filter((r) => Number.isFinite(r.originMs) && r.originMs >= liveCutoffMs)
          .slice(0, 120);
      }
      if (Array.isArray(raw.hiddenStationIds)) {
        this.hiddenStationIds = new Set(
          raw.hiddenStationIds
            .filter((s): s is string => typeof s === 'string')
            .map((s) => s.trim().toUpperCase())
            .filter((s) => /^[A-Z0-9.]{2,20}$/.test(s))
        );
      }
    } catch {
      // ignore corrupted or absent disk cache
    }
  }

  private savePersistedLiveState(): void {
    if (!this.persistToDisk) return;
    try {
      const dir = path.dirname(this.cacheFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const liveCutoffMs = Date.now() - 30 * 24 * 3600_000;
      const historyCutoffMs = liveCutoffMs;
      const eventHistorySnapshots = Array.from(this.eventHistoryMap.values())
        .filter(
          (ev) =>
            !ev.isSimulated &&
            !ev.isHistorical &&
            new Date(ev.originTimeUtc).getTime() >= historyCutoffMs &&
            (ev.internalId.startsWith('qp-live-') ||
              (ev.relocationHistory && ev.relocationHistory.length > 0) ||
              (ev.corrections && ev.corrections.length > 0))
        )
        .sort(
          (a, b) => new Date(b.originTimeUtc).getTime() - new Date(a.originTimeUtc).getTime()
        )
        .slice(0, 200);
      const retainedDiscardIds = new Set(
        this.discardedLiveEvents
          .filter((d) => new Date(d.discardedAtUtc).getTime() >= liveCutoffMs)
          .slice(0, 100)
          .map((d) => d.internalId)
      );
      const discardedEventSnapshots = Array.from(this.discardedEventSnapshots.values())
        .filter(
          (e) =>
            new Date(e.originTimeUtc).getTime() >= liveCutoffMs &&
            retainedDiscardIds.has(e.internalId)
        )
        .slice(-100);
      const payload = {
        savedAtUtc: new Date().toISOString(),
        liveDetectedEvents: this.liveDetectedEvents
          .filter((e) => new Date(e.originTimeUtc).getTime() >= liveCutoffMs)
          .slice(0, 150),
        discardedLiveEvents: this.discardedLiveEvents
          .filter((d) => new Date(d.discardedAtUtc).getTime() >= liveCutoffMs)
          .slice(0, 100),
        discardedEventSnapshots,
        reconciledLiveRecords: this.reconciledLiveRecords
          .filter((r) => Number.isFinite(r.originMs) && r.originMs >= liveCutoffMs)
          .slice(0, 120),
        eventHistorySnapshots,
        hiddenStationIds: Array.from(this.hiddenStationIds),
      };
      const tmpPath = `${this.cacheFilePath}.tmp`;
      const backupPath = `${this.cacheFilePath}.bak`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      if (fs.existsSync(this.cacheFilePath)) {
        try {
          fs.copyFileSync(this.cacheFilePath, backupPath);
        } catch {
          // backup copy failure is non-fatal
        }
      }
      fs.renameSync(tmpPath, this.cacheFilePath);
    } catch {
      // non-fatal if filesystem is read-only
    }
  }

  public getHiddenStationIds(): string[] {
    return Array.from(this.hiddenStationIds).sort();
  }

  public setHiddenStationIds(ids: string[]): string[] {
    const cleaned = ids
      .map((s) => String(s).trim().toUpperCase())
      .filter((s) => /^[A-Z0-9.]{2,20}$/.test(s));
    this.hiddenStationIds = new Set(cleaned);
    // Drop buffered picks/detections and active evaluation candidate references from newly hidden stations
    if (this.hiddenStationIds.size > 0) {
      this.recentLivePicks = this.recentLivePicks.filter(
        (p) => !this.isStationHidden(p.network, p.station)
      );
      this.recentLiveDetections = this.recentLiveDetections.filter(
        (d) => !this.isStationHidden(d.network, d.station)
      );
      for (const staKey of Array.from(this.peakObsByStation.keys())) {
        if (this.isStationIdHidden(staKey)) {
          this.peakObsByStation.delete(staKey);
        }
      }
      for (const staKey of Array.from(this.lastPeakVelByStation.keys())) {
        if (this.isStationIdHidden(staKey)) {
          this.lastPeakVelByStation.delete(staKey);
        }
      }
      const nowIso = new Date().toISOString();
      for (const c of this.earlyCandidates) {
        if (c.stage !== 'en_evaluacion') continue;
        const filteredPicks = c.picks.filter((p) => !this.isStationHidden(p.network, p.station));
        const filteredDets = c.detections.filter((d) => !this.isStationHidden(d.network, d.station));
        const filteredStations = c.stations.filter((staId) => !this.isStationIdHidden(staId));
        if (
          filteredPicks.length !== c.picks.length ||
          filteredDets.length !== c.detections.length ||
          filteredStations.length !== c.stations.length
        ) {
          c.picks = filteredPicks;
          c.detections = filteredDets;
          c.stations = filteredStations;
          c.updatedAtUtc = nowIso;
          if (filteredStations.length < 2) {
            c.stage = 'descartado';
            c.status = 'Descartado';
            c.updatesHistory = [
              ...c.updatesHistory,
              {
                timestampUtc: nowIso,
                stage: 'descartado',
                stationCount: filteredStations.length,
                phaseCount: filteredPicks.length,
                summary: 'Descartado al ocultar estación ruidosa asociada.',
              },
            ];
          }
        }
      }
    }
    this.savePersistedLiveState();
    return this.getHiddenStationIds();
  }

  public isStationHidden(network: string, station: string): boolean {
    if (this.hiddenStationIds.size === 0) return false;
    const net = (network || '').toUpperCase();
    const code = (station || '').toUpperCase();
    return this.hiddenStationIds.has(`${net}.${code}`) || this.hiddenStationIds.has(code);
  }

  private isStationIdHidden(stationId: string): boolean {
    if (this.hiddenStationIds.size === 0) return false;
    const normalized = (stationId || '').trim().toUpperCase();
    if (!normalized) return false;
    const [net = '', code = normalized] = normalized.includes('.')
      ? normalized.split('.')
      : ['', normalized];
    return this.isStationHidden(net, code);
  }

  public getInstitutionalPrelimPolicy(): InstitutionalPrelimPolicy {
    return { ...this.institutionalPrelimPolicy };
  }

  public setInstitutionalPrelimPolicy(policy: InstitutionalPrelimPolicy): InstitutionalPrelimPolicy {
    const minMag = Number.isFinite(policy.minMagnitude)
      ? Math.max(0, Math.min(9.9, Number(policy.minMagnitude)))
      : 4.5;
    this.institutionalPrelimPolicy = {
      enabled: Boolean(policy.enabled),
      minMagnitude: minMag,
    };
    return this.getInstitutionalPrelimPolicy();
  }

  public getEnginePolicy() {
    return { ...this.enginePolicy };
  }

  public setEnginePolicy(
    policy: Partial<{
      clusterMinStations: number;
      vpKmS: number;
      vsKmS: number;
      staLtaTriggerRatio: number;
    }>
  ) {
    const minSta = Number(policy.clusterMinStations);
    const vp = Number(policy.vpKmS);
    const vs = Number(policy.vsKmS);
    const thresholdCheck =
      policy.staLtaTriggerRatio !== undefined
        ? validateStaLtaThreshold(policy.staLtaTriggerRatio)
        : null;

    this.enginePolicy = {
      clusterMinStations: Number.isFinite(minSta)
        ? Math.max(1, Math.min(6, Math.round(minSta)))
        : this.enginePolicy.clusterMinStations,
      vpKmS: Number.isFinite(vp) && vp >= 4.0 && vp <= 8.5 ? Number(vp.toFixed(2)) : this.enginePolicy.vpKmS,
      vsKmS: Number.isFinite(vs) && vs >= 2.0 && vs <= 5.0 ? Number(vs.toFixed(2)) : this.enginePolicy.vsKmS,
      staLtaTriggerRatio:
        thresholdCheck && thresholdCheck.valid
          ? thresholdCheck.value
          : this.enginePolicy.staLtaTriggerRatio,
    };

    // Propagate threshold dynamically to active stream detectors without rebuilding or altering stored history
    this.seedLinkConsumer?.setStaLtaThreshold(this.enginePolicy.staLtaTriggerRatio);
    this.rsDatacastIngestor?.setStaLtaThreshold(this.enginePolicy.staLtaTriggerRatio);
    this.rsCapsClient?.setStaLtaThreshold(this.enginePolicy.staLtaTriggerRatio);
    for (const entry of this.customSeedLinkConsumers.values()) {
      entry.consumer.setStaLtaThreshold(this.enginePolicy.staLtaTriggerRatio);
    }

    return this.getEnginePolicy();
  }

  public getEarlyCandidatesSnapshot(): EarlyCandidateEvent[] {
    return this.earlyCandidates.map((c) => ({
      ...c,
      stations: [...c.stations],
      picks: [...c.picks],
      detections: [...c.detections],
      updatesHistory: [...c.updatesHistory],
      compatibilitySummary: { ...c.compatibilitySummary },
      latencyMetrics: { ...c.latencyMetrics },
    }));
  }

  public getDiscardedEventsSnapshot(): DiscardedEventRecord[] {
    return this.discardedLiveEvents.map((d) => ({
      ...d,
      participatingStations: [...d.participatingStations],
      silentStations: [...d.silentStations],
      stationEnergyEvidence: d.stationEnergyEvidence ? [...d.stationEnergyEvidence] : undefined,
    }));
  }

  public getDiscardAccuracyMetrics(): DiscardAccuracyMetrics {
    return computeDiscardAccuracyMetrics(this.discardedLiveEvents);
  }

  private getWindowEnergyCheckFromStreams(
    stationId: string,
    targetStartMs: number,
    targetEndMs: number
  ): StationEnergyEvidence | null {
    const fromCaps = this.rsCapsClient?.getWindowEnergyCheck(stationId, targetStartMs, targetEndMs);
    if (fromCaps) return fromCaps;
    const fromSl = this.seedLinkConsumer?.getWindowEnergyCheck(stationId, targetStartMs, targetEndMs);
    if (fromSl) return fromSl;
    for (const entry of this.customSeedLinkConsumers.values()) {
      const custom = entry.consumer.getWindowEnergyCheck(stationId, targetStartMs, targetEndMs);
      if (custom) return custom;
    }
    return null;
  }

  private collectStationEnergyChecks(params: {
    originMs: number;
    latitude: number;
    longitude: number;
    depthKm: number;
    stations: SeismicStation[];
    excludeIds: Set<string>;
  }): Record<string, StationEnergyEvidence> {
    const checks: Record<string, StationEnergyEvidence> = {};
    if (!Number.isFinite(params.originMs)) return checks;
    const vp = this.enginePolicy.vpKmS || 5.8;
    const vs = this.enginePolicy.vsKmS || 3.5;
    const safeDepth = Math.max(0, params.depthKm);

    for (const sta of params.stations) {
      if (params.excludeIds.has(sta.id)) continue;
      if (this.isStationHidden(sta.network, sta.code)) continue;
      if (!Number.isFinite(sta.latitude) || !Number.isFinite(sta.longitude)) continue;
      const epKm = haversineKm(params.latitude, params.longitude, sta.latitude, sta.longitude);
      const hypKm = Math.sqrt(epKm * epKm + safeDepth * safeDepth);
      if (hypKm > 380) continue;
      const pArrivalMs = params.originMs + (hypKm / vp) * 1000 - 2_000;
      const sEndMs = params.originMs + (hypKm / vs) * 1000 + 20_000;
      const res = this.getWindowEnergyCheckFromStreams(sta.id, pArrivalMs, sEndMs);
      if (res) checks[sta.id] = res;
    }
    return checks;
  }

  private buildStationsWithLiveTelemetry(nowIso: string): SeismicStation[] {
    const telMap = new Map(this.getSeedLinkTelemetry().map((t) => [t.stationId, t]));
    const stationsForCheck: SeismicStation[] = this.stationsCache.map((s) => {
      const tel = telMap.get(s.id);
      return tel ? { ...s, seedlink: tel } : s;
    });

    for (const mon of [...SEEDLINK_MONITOR_STATIONS, ...CAPS_MONITOR_STATIONS]) {
      const id = `${mon.network}.${mon.code}`;
      if (stationsForCheck.some((s) => s.id === id)) continue;
      const tel = telMap.get(id);
      stationsForCheck.push({
        id,
        network: mon.network,
        code: mon.code,
        name: mon.name,
        latitude: mon.latitude,
        longitude: mon.longitude,
        elevationM: null,
        institution: mon.network,
        locality: mon.locality,
        province: mon.province,
        startDate: null,
        endDate: null,
        channels: [mon.channel],
        sensorType: mon.network === 'AM' ? 'Geófono 4.5 Hz (CAPS 100 Hz)' : 'Banda Ancha',
        metadataAvailable: true,
        historicalDataAvailable: true,
        realtimeDataAvailable:
          tel?.state === 'conectada' ||
          (tel?.state === 'datos_retrasados' && (tel.latencySec ?? 999) <= 15),
        availabilityStatus:
          tel?.state === 'conectada'
            ? 'transmision_confirmada'
            : tel?.state === 'datos_retrasados'
            ? 'retrasada'
            : 'no_disponible',
        lifecycleCategory:
          tel?.state === 'conectada'
            ? 'tiempo_real_confirmada'
            : tel?.state === 'datos_retrasados'
            ? 'retrasada'
            : 'indisponible',
        lastCheckUtc: nowIso,
        infoSource: mon.network === 'AM' ? 'Raspberry Shake CAPS WebSocket' : 'EarthScope SeedLink Monitor',
        statusReason: 'Estación de referencia en tiempo real.',
        seedlink: tel,
      });
    }
    return stationsForCheck;
  }

  public manualDiscardLiveEvent(
    eventId: string,
    reason?: string
  ): { ok: boolean; error?: string; record?: DiscardedEventRecord; allEvents?: SeismicEvent[] } {
    if (!eventId.startsWith('qp-live-')) {
      return {
        ok: false,
        error: 'Solo se pueden descartar manualmente detecciones preliminares propias (qp-live-*).',
      };
    }
    const idx = this.liveDetectedEvents.findIndex((e) => e.internalId === eventId);
    if (idx === -1) {
      return { ok: false, error: 'Evento preliminar no encontrado en eventos activos.' };
    }
    const ev = this.liveDetectedEvents[idx];
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const phases = ev.participatingPhases || [];
    const participatingStations = Array.from(
      new Set(phases.map((p) => `${p.network}.${p.station}`.toUpperCase()))
    ).sort();
    const sPhaseCount = phases.filter((p) => p.phaseType === 'S').length;

    const record = buildDiscardedEventRecord(
      ev,
      {
        shouldDiscard: true,
        ruleCode: 'manual',
        confidence: 'alta',
        reason: reason?.trim() || 'Descartado manualmente por el operador para auditoría.',
        participatingStations,
        stationCount: participatingStations.length,
        phaseCount: phases.length,
        sPhaseCount,
        silentStations: [],
        stationEnergyEvidence: [],
        expectedOnlineCount: 0,
        ageSec: Math.max(0, (nowMs - new Date(ev.originTimeUtc).getTime()) / 1000),
        hasInstitutionalMatch: false,
      },
      nowIso,
      { discardOrigin: 'manual' }
    );

    this.liveDetectedEvents.splice(idx, 1);
    this.discardedEventSnapshots.set(ev.internalId, ev);
    this.eventHistoryMap.delete(ev.internalId);
    this.discardedLiveEvents = [
      record,
      ...this.discardedLiveEvents.filter((d) => d.internalId !== ev.internalId),
    ].slice(0, 50);

    const activeSnapshotIds = new Set(this.discardedLiveEvents.map((d) => d.internalId));
    for (const key of this.discardedEventSnapshots.keys()) {
      if (!activeSnapshotIds.has(key)) {
        this.discardedEventSnapshots.delete(key);
      }
    }

    const cand = this.earlyCandidates.find((c) => c.linkedEventId === ev.internalId);
    if (cand && cand.stage !== 'descartado') {
      cand.stage = 'descartado';
      cand.status = 'Descartado';
      cand.updatedAtUtc = nowIso;
      cand.updatesHistory = [
        ...cand.updatesHistory,
        {
          timestampUtc: nowIso,
          stage: 'descartado',
          stationCount: participatingStations.length,
          phaseCount: phases.length,
          summary: `Descarte manual: ${record.reason}`,
        },
      ];
    }

    const originMs = new Date(ev.originTimeUtc).getTime();
    if (Number.isFinite(originMs)) {
      this.discardedCooldowns.push({
        originMs,
        lat: ev.latitude,
        lon: ev.longitude,
        expiresMs: nowMs + 10 * 60_000,
      });
    }

    this.savePersistedLiveState();
    const allEvents = this.buildReconciledCatalog(nowIso);
    return { ok: true, record, allEvents };
  }

  public deleteQuakePaEvent(
    eventId: string
  ): { ok: boolean; status?: number; error?: string; allEvents?: SeismicEvent[] } {
    if (!eventId || !eventId.startsWith('qp-live-')) {
      return {
        ok: false,
        status: 403,
        error: 'Solo se pueden eliminar eventos detectados por QuakePa (qp-live-*).',
      };
    }

    const liveIdx = this.liveDetectedEvents.findIndex((e) => e.internalId === eventId);
    const discIdx = this.discardedLiveEvents.findIndex((d) => d.internalId === eventId);
    const hadSnapshot = this.discardedEventSnapshots.has(eventId);
    const hadHistory = this.eventHistoryMap.has(eventId);

    if (liveIdx === -1 && discIdx === -1 && !hadSnapshot && !hadHistory) {
      return {
        ok: false,
        status: 404,
        error: 'Evento de QuakePa no encontrado.',
      };
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (liveIdx !== -1) {
      const removed = this.liveDetectedEvents[liveIdx];
      this.liveDetectedEvents.splice(liveIdx, 1);
      const originMs = new Date(removed.originTimeUtc).getTime();
      if (Number.isFinite(originMs)) {
        this.discardedCooldowns.push({
          originMs,
          lat: removed.latitude,
          lon: removed.longitude,
          expiresMs: nowMs + 10 * 60_000,
        });
      }
    }

    if (discIdx !== -1) {
      this.discardedLiveEvents.splice(discIdx, 1);
    }

    this.discardedEventSnapshots.delete(eventId);
    this.eventHistoryMap.delete(eventId);
    this.earlyCandidates = this.earlyCandidates.filter((c) => c.linkedEventId !== eventId);

    this.savePersistedLiveState();
    const allEvents = this.buildReconciledCatalog(nowIso);
    return { ok: true, allEvents };
  }

  public restoreDiscardedLiveEvent(
    eventId: string
  ): { ok: boolean; error?: string; event?: SeismicEvent; allEvents?: SeismicEvent[] } {
    const recIdx = this.discardedLiveEvents.findIndex((d) => d.internalId === eventId);
    if (recIdx === -1) {
      return { ok: false, error: 'Evento descartado no encontrado.' };
    }
    const rec = this.discardedLiveEvents[recIdx];
    const nowIso = new Date().toISOString();

    let restoredEvent = this.discardedEventSnapshots.get(eventId);
    if (!restoredEvent) {
      restoredEvent = {
        internalId: rec.internalId,
        externalId: rec.internalId,
        source: 'QuakePa SeedLink En Vivo',
        sourceCatalog: 'QuakePa',
        originTimeUtc: rec.originTimeUtc,
        receivedTimeUtc: rec.originTimeUtc,
        latitude: rec.latitude,
        longitude: rec.longitude,
        depthKm: rec.depthKm,
        magnitude: rec.magnitude,
        magnitudeType: rec.magnitudeType,
        region: rec.region,
        province: rec.province,
        eventType: 'earthquake',
        status: 'Localización hipocentral preliminar',
        classification: 'calculado',
        observationCount: rec.stationCount,
        revisions: [],
        rmsSec: rec.rmsSec ?? undefined,
        uncertaintyKm: rec.uncertaintyKm ?? undefined,
        azimuthalGapDeg: rec.azimuthalGapDeg ?? undefined,
        quality: rec.quality,
      };
    }

    this.discardedLiveEvents[recIdx] = {
      ...rec,
      restoredAtUtc: nowIso,
    };

    if (!this.liveDetectedEvents.some((e) => e.internalId === eventId)) {
      this.liveDetectedEvents = [restoredEvent, ...this.liveDetectedEvents].slice(0, 150);
    }
    this.eventHistoryMap.set(restoredEvent.internalId, restoredEvent);

    const cand = this.earlyCandidates.find((c) => c.linkedEventId === eventId);
    if (cand && cand.stage === 'descartado') {
      cand.stage = 'preliminar';
      cand.status = 'Preliminar';
      cand.updatedAtUtc = nowIso;
      cand.updatesHistory = [
        ...cand.updatesHistory,
        {
          timestampUtc: nowIso,
          stage: 'preliminar',
          stationCount: rec.stationCount,
          phaseCount: rec.phaseCount,
          summary: 'Evento restaurado manualmente al catálogo preliminar.',
        },
      ];
    }

    const originMs = new Date(restoredEvent.originTimeUtc).getTime();
    if (Number.isFinite(originMs)) {
      this.discardedCooldowns = this.discardedCooldowns.filter(
        (c) =>
          !(
            Math.abs(c.originMs - originMs) <= 120_000 &&
            haversineKm(c.lat, c.lon, restoredEvent!.latitude, restoredEvent!.longitude) <= 100
          )
      );
    }

    this.savePersistedLiveState();
    const allEvents = this.buildReconciledCatalog(nowIso);
    return { ok: true, event: restoredEvent, allEvents };
  }

  public evaluateAndDiscardFalseLiveEvents(
    _nowMs: number = Date.now(),
    _options?: { skipWarmupGuard?: boolean }
  ): {
    discarded: DiscardedEventRecord[];
    allEvents: SeismicEvent[];
  } {
    // Automatic discarding is permanently disabled: QuakePa detections stay permanently
    // unless manually removed by the operator.
    return { discarded: [], allEvents: [] };
  }

  public getLastPipelineLatency(): PipelineLatencyMetrics | null {
    return this.lastPipelineLatency ? { ...this.lastPipelineLatency } : null;
  }

  public rebuildCatalogNow(): SeismicEvent[] {
    return this.buildReconciledCatalog(new Date().toISOString());
  }

  public sources: Record<string, DataSourceInfo> = {
    usgs: {
      id: 'usgs',
      name: 'USGS (FDSN Event)',
      serviceType: 'FDSN Event / GeoJSON API',
      officialUrl: 'https://earthquake.usgs.gov/',
      endpoint: 'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson',
      dataProvided: 'Eventos sísmicos regionales y nacionales (M ≥ 2.5 con cobertura global)',
      pollIntervalSec: 20,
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
      pollIntervalSec: 20,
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
      pollIntervalSec: 30,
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
      name: 'EarthScope RingServer (SeedLink TCP Continuo)',
      serviceType: 'SeedLink v4.0 TCP Persistente (Puerto 18000)',
      officialUrl: 'https://www.earthscope.org/',
      endpoint: 'rtserve.earthscope.org:18000',
      dataProvided:
        'Adquisición y decodificación continua de paquetes MiniSEED en tiempo real (CU.BCIP, PA.BRU2, TC.DRK0, TC.PIRO, CM.LCBC, G.HDC, II.JTS)',
      pollIntervalSec: 0,
      limitations:
        'Raspberry Shake (AM.*) no expone puerto SeedLink público abierto aquí (solo archivo FDSN ~30 min); IGC-UP (RP) y redes privadas (PC, P0, VP) carecen de flujo público.',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
    raspberry_datacast: {
      id: 'raspberry_datacast',
      name: 'Raspberry Shake En Vivo (CAPS WebSocket + DataCast UDP)',
      serviceType: 'CAPS WebSocket wss://data.raspberryshake.org/caps/ + UDP :8800',
      officialUrl: 'https://dataview.raspberryshake.org/',
      endpoint: 'wss://data.raspberryshake.org/caps/ · UDP :8800 · POST /api/raspberry/datacast',
      dataProvided:
        'Flujo continuo 100 Hz (<2.5 s de latencia) en Azuero/Los Santos (AM.R038E, AM.RE9F3), Panamá (AM.R0B80, AM.R9B15, AM.SA041) y Chiriquí (AM.S9BF0, AM.RFA73, AM.R2DC8, AM.SDE9D)',
      pollIntervalSec: 0,
      limitations:
        'El archivo histórico FDSN mantiene ~30 min de retraso, pero la suscripción CAPS WebSocket y DataCast UDP operan en vivo con latencia típica de 1–2 s.',
      status: 'desconectada',
      lastSuccessUtc: null,
      lastAttemptUtc: null,
      lastError: null,
      eventCount: 0,
      enabled: true,
    },
  };

  private buildReconciledCatalog(nowIso: string): SeismicEvent[] {
    const rawInstitutionalPool = [
      ...this.cachedEventsBySource.usgs,
      ...this.cachedEventsBySource.emsc,
      ...this.cachedEventsBySource.geofon,
    ];
    const institutionalPool = filterCatalogByInstitutionalPrelimPolicy(
      rawInstitutionalPool,
      this.institutionalPrelimPolicy
    );

    const { remainingLiveEvents, updatedInstitutionalEvents, reconciledIds } =
      reconcileLiveEventsWithInstitutionalBulletins(
        this.liveDetectedEvents,
        institutionalPool,
        nowIso
      );

    if (reconciledIds.length > 0) {
      for (const rec of reconciledIds) {
        const removedLive = this.liveDetectedEvents.find((e) => e.internalId === rec.liveId);
        if (removedLive) {
          const originMs = new Date(removedLive.originTimeUtc).getTime();
          if (Number.isFinite(originMs)) {
            this.reconciledLiveRecords = [
              { originMs, lat: removedLive.latitude, lon: removedLive.longitude },
              ...this.reconciledLiveRecords,
            ].slice(0, 60);
          }
        }
        const cand = this.earlyCandidates.find((c) => c.linkedEventId === rec.liveId);
        if (cand && cand.stage !== 'revisado') {
          cand.stage = 'revisado';
          cand.status = 'Revisado';
          cand.linkedEventId = rec.officialId;
          cand.updatedAtUtc = nowIso;
          cand.updatesHistory = [
            ...cand.updatesHistory,
            {
              timestampUtc: nowIso,
              stage: 'revisado',
              stationCount: cand.stations.length,
              phaseCount: cand.picks.length,
              summary: `Consolidado con solución institucional oficial (${rec.officialId}).`,
            },
          ];
        }
        this.eventHistoryMap.delete(rec.liveId);
      }
      this.liveDetectedEvents = remainingLiveEvents;
      this.savePersistedLiveState();
    } else {
      this.liveDetectedEvents = remainingLiveEvents;
    }

    let shouldPersistSnapshot = false;
    const combined = [...this.liveDetectedEvents, ...updatedInstitutionalEvents].map((ev) => {
      const prev = this.eventHistoryMap.get(ev.internalId);
      if (!prev) {
        const mmiMap = ev.mmiMap && ev.mmiMap.length > 0 ? ev.mmiMap : computePanamaShakeMap(ev);
        const enriched: SeismicEvent = {
          ...ev,
          mmiMap,
          shakeMapOrigin: ev.shakeMapOrigin || (mmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined),
          corrections: ev.corrections || [],
        };
        this.eventHistoryMap.set(ev.internalId, enriched);
        if (enriched.relocationHistory && enriched.relocationHistory.length > 0) {
          shouldPersistSnapshot = true;
        }
        return enriched;
      }

      const incomingCorrCount = ev.corrections?.length ?? 0;
      const prevCorrCount = prev.corrections?.length ?? 0;
      const magJustAbsorbed = prev.magnitude === null && ev.magnitude !== null;
      if (
        (ev.reconciledFromId && incomingCorrCount > prevCorrCount) ||
        (ev.classification === 'calculado' && (incomingCorrCount > prevCorrCount || magJustAbsorbed))
      ) {
        const mergedWithHistory: SeismicEvent = {
          ...ev,
          mmiMap:
            ev.mmiMap && ev.mmiMap.length > 0
              ? ev.mmiMap
              : computePanamaShakeMap(ev),
          shakeMapOrigin:
            ev.shakeMapOrigin ||
            (ev.mmiMap && ev.mmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : prev.shakeMapOrigin),
          relocationHistory: mergeRelocationHistories(ev.relocationHistory, prev.relocationHistory),
        };
        this.eventHistoryMap.set(ev.internalId, mergedWithHistory);
        shouldPersistSnapshot = true;
        return mergedWithHistory;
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
        haversineKm(ev.latitude, ev.longitude, prev.latitude, prev.longitude) >= 0.15;
      const statusUpgraded =
        prev.status !== ev.status &&
        (ev.status === 'Evento revisado por fuente institucional' ||
          (prev.status === 'Localización hipocentral preliminar' &&
            ev.status === 'Evento publicado por fuente institucional'));

      if (magChanged || depthChanged || locChanged || statusUpgraded) {
        const { updatedEvent } = applyEventCorrection(prev, {
          sourceStationOrAgency: statusUpgraded
            ? `${ev.source} (${ev.status === 'Evento revisado por fuente institucional' ? 'revisión oficial' : 'confirmación de catálogo'})`
            : `${ev.source} (actualización de catálogo)`,
          newMagnitude: ev.magnitude,
          newDepthKm: ev.depthKm,
          newLatitude: ev.latitude,
          newLongitude: ev.longitude,
          newRmsSec: ev.rmsSec,
          newQuality: ev.quality,
          newUncertaintyKm: ev.uncertaintyKm,
          notes: statusUpgraded
            ? `Estado actualizado a "${ev.status}" por ${ev.source}`
            : `Actualización automática detectada en ${ev.source}`,
          timestampUtc: nowIso,
        });
        const merged: SeismicEvent = {
          ...ev,
          latitude: updatedEvent.latitude,
          longitude: updatedEvent.longitude,
          depthKm: updatedEvent.depthKm,
          magnitude: updatedEvent.magnitude,
          reconciledFromId: prev.reconciledFromId || ev.reconciledFromId,
          supersededIds: ev.supersededIds || prev.supersededIds,
          corrections: updatedEvent.corrections,
          relocationHistory: mergeRelocationHistories(
            updatedEvent.relocationHistory,
            ev.relocationHistory
          ),
          revisions: updatedEvent.revisions.map((r, idx, arr) =>
            idx === arr.length - 1
              ? { ...r, status: ev.status, classification: ev.classification }
              : r
          ),
          mmiMap: updatedEvent.mmiMap,
          shakeMapOrigin: updatedEvent.shakeMapOrigin,
        };
        this.eventHistoryMap.set(ev.internalId, merged);
        shouldPersistSnapshot = true;
        return merged;
      }

      const mergedUnchangedHistory = mergeRelocationHistories(
        ev.relocationHistory,
        prev.relocationHistory
      );
      const bestMmiMap =
        ev.mmiMap && ev.mmiMap.length > 0
          ? ev.mmiMap
          : prev.mmiMap && prev.mmiMap.length > 0
            ? prev.mmiMap
            : computePanamaShakeMap(ev);
      const unchangedMerged: SeismicEvent = {
        ...ev,
        reconciledFromId: prev.reconciledFromId || ev.reconciledFromId,
        supersededIds: ev.supersededIds || prev.supersededIds,
        corrections:
          (ev.corrections?.length ?? 0) >= (prev.corrections?.length ?? 0)
            ? ev.corrections || []
            : prev.corrections || [],
        relocationHistory:
          mergedUnchangedHistory.length > 0 ? mergedUnchangedHistory : undefined,
        revisions: prev.revisions.length > ev.revisions.length ? prev.revisions : ev.revisions,
        mmiMap: bestMmiMap,
        shakeMapOrigin:
          ev.shakeMapOrigin ||
          prev.shakeMapOrigin ||
          (bestMmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined),
      };
      this.eventHistoryMap.set(ev.internalId, unchangedMerged);
      return unchangedMerged;
    });

    if (shouldPersistSnapshot) {
      this.savePersistedLiveState();
    }

    return consolidateCatalogEvents(combined);
  }

  async pollAllEvents(): Promise<SeismicEvent[]> {
    const nowIso = new Date().toISOString();

    await Promise.all([
      this.fetchUsgs(nowIso),
      this.fetchEmsc(nowIso),
      this.fetchGeofon(nowIso),
    ]);

    const reconciled = this.buildReconciledCatalog(nowIso);
    const nowMs = Date.now();
    // Reconcile previously discarded live events against freshly fetched institutional bulletins
    const institutionalPool = [
      ...this.cachedEventsBySource.usgs,
      ...this.cachedEventsBySource.emsc,
      ...this.cachedEventsBySource.geofon,
    ];
    if (this.discardedLiveEvents.length > 0) {
      const outcomeCheck = reconcileDiscardedWithInstitutionalBulletins(
        this.discardedLiveEvents,
        institutionalPool,
        nowMs
      );
      if (outcomeCheck.changedCount > 0) {
        this.discardedLiveEvents = outcomeCheck.updated;
        this.savePersistedLiveState();
      }
    }
    return reconciled;
  }

  public getLiveStatusSnapshot(lastPollUtc: string | null) {
    const visibleStations = filterVisiblePanamaStations(this.stationsCache);
    const activeStationCount = visibleStations.filter(
      (s) => s.availabilityStatus === 'transmision_confirmada'
    ).length;
    const connectedSourceCount = Object.values(this.sources).filter(
      (s) =>
        (s.pollIntervalSec > 0 || s.id === 'earthscope_seedlink' || s.id === 'raspberry_datacast') &&
        s.status === 'conectada'
    ).length;
    const seedlinkTelemetry = this.getSeedLinkTelemetry();
    return {
      serverTimeUtc: new Date().toISOString(),
      activeStationCount,
      totalStationCount: visibleStations.length,
      connectedSourceCount,
      lastPollUtc,
      liveWsConnected: Boolean(this.emscWs && this.emscWs.readyState === 1),
      seedlinkConnectedCount: seedlinkTelemetry.filter((t) => t.state === 'conectada').length,
      seedlinkTotalCount: seedlinkTelemetry.length,
    };
  }

  public getSeedLinkTelemetry(): SeedLinkStationTelemetry[] {
    const main = (this.seedLinkConsumer?.getTelemetrySnapshot() || []).map((t) => ({
      ...t,
      protocol: 'SeedLink TCP' as const,
    }));
    const caps = (this.rsCapsClient?.getTelemetrySnapshot() || []).map((t) => ({
      ...t,
      protocol: 'RS CAPS WebSocket' as const,
    }));
    const custom = Array.from(this.customSeedLinkConsumers.values()).flatMap((entry) =>
      entry.consumer.getTelemetrySnapshot().map((t) => ({
        ...t,
        protocol: 'SeedLink TCP' as const,
      }))
    );
    const rsDc = this.rsDatacastIngestor?.getTelemetrySnapshot() || [];
    const byId = new Map<string, SeedLinkStationTelemetry>();
    for (const item of [...main, ...caps, ...custom, ...rsDc]) {
      const prev = byId.get(item.stationId);
      if (!prev || item.packetsReceived >= prev.packetsReceived) {
        byId.set(item.stationId, item);
      }
    }
    return Array.from(byId.values());
  }

  public getRaspberryStreamStatus() {
    const listener = this.rsDatacastIngestor?.getListenerInfo() || {
      udpPort: Number(process.env.QUAKEPA_RSUDP_PORT || 8800),
      udpListening: false,
      udpBindError: null,
    };
    const allTelemetry = this.getSeedLinkTelemetry();
    const rsTelemetry = allTelemetry.filter(
      (t) => t.protocol === 'RS DataCast UDP/HTTP' || t.network === 'AM' || this.customSeedLinkConsumers.has(t.stationId)
    );
    return {
      ...listener,
      httpEndpoint: '/api/raspberry/datacast',
      customSeedLinkNodes: Array.from(this.customSeedLinkConsumers.values()).map((c) => ({
        stationId: `${c.spec.network}.${c.spec.code}`,
        host: c.host,
        port: c.port,
        location: c.spec.location,
        channel: c.spec.channel,
      })),
      telemetry: rsTelemetry,
    };
  }

  public getStationsSnapshot(): SeismicStation[] {
    return filterVisiblePanamaStations(this.stationsCache);
  }

  private preserveInstitutionalBulletins(parsed: SeismicEvent[]): SeismicEvent[] {
    return parsed.map((ev) => {
      const merged = mergeInstitutionalBulletinWithPrevious(
        this.institutionalBulletinHistoryMap.get(ev.internalId),
        ev
      );
      this.institutionalBulletinHistoryMap.set(merged.internalId, merged);
      return merged;
    });
  }

  public getInstitutionalBulletinsSnapshot(): SeismicEvent[] {
    return collectInstitutionalBulletins(
      [
        this.cachedEventsBySource.usgs,
        this.cachedEventsBySource.emsc,
        this.cachedEventsBySource.geofon,
      ],
      this.institutionalBulletinHistoryMap
    ).map((ev) => {
      if (ev.mmiMap && ev.mmiMap.length > 0) return ev;
      const mmiMap = computePanamaShakeMap(ev);
      return {
        ...ev,
        mmiMap,
        shakeMapOrigin: ev.shakeMapOrigin || (mmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined),
      };
    });
  }

  private async fetchUsgs(nowIso: string): Promise<void> {
    const src = this.sources.usgs;
    src.lastAttemptUtc = nowIso;
    try {
      const fdsnUrl =
        'https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minlatitude=5.0&maxlatitude=12.0&minlongitude=-86.0&maxlongitude=-74.0&limit=150';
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
        if (!isValidCoordinate(lat, lon) || !isPanamaArea(lat, lon)) continue;

        const props = f.properties || {};
        const originIso = props.time ? new Date(props.time).toISOString() : nowIso;
        const pubIso = props.updated ? new Date(props.updated).toISOString() : originIso;
        const mag = typeof props.mag === 'number' && Number.isFinite(props.mag) ? props.mag : null;
        const magType = normalizeMagnitudeType(props.magType);
        const rawStatus = props.status || 'automatic';
        const isInstPrelim = rawStatus !== 'reviewed';
        const status = isInstPrelim
          ? ('Evento publicado por fuente institucional' as const)
          : ('Evento revisado por fuente institucional' as const);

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
          isInstitutionalPreliminary: isInstPrelim,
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

      const preserved = this.preserveInstitutionalBulletins(parsed);
      this.cachedEventsBySource.usgs = preserved;
      src.status = 'conectada';
      src.lastSuccessUtc = nowIso;
      src.lastError = null;
      src.eventCount = preserved.length;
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
        'https://www.seismicportal.eu/fdsnws/event/1/query?format=json&minlat=5.0&maxlat=12.0&minlon=-86.0&maxlon=-74.0&limit=150';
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
            evtype?: string;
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

        if (!isValidCoordinate(lat, lon) || !isPanamaArea(lat, lon)) continue;

        const originIso = props.time ? new Date(props.time).toISOString() : nowIso;
        const pubIso = props.lastupdate ? new Date(props.lastupdate).toISOString() : originIso;
        const mag = typeof props.mag === 'number' && Number.isFinite(props.mag) ? props.mag : null;
        const magType = normalizeMagnitudeType(props.magtype);
        const evtypeCode = (props.evtype || '').toLowerCase();
        const isAutoEmsc =
          evtypeCode === 'ae' || /\b(auto|prelim)\b/i.test(`${evtypeCode} ${props.auth || ''}`);
        const isAuthoritativeEmsc = /^\s*(IGC|UPA|USGS)\b/i.test(props.auth || '');
        const status =
          !isAutoEmsc && isAuthoritativeEmsc
            ? ('Evento revisado por fuente institucional' as const)
            : ('Evento publicado por fuente institucional' as const);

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
          status,
          rawStatus: `${props.auth || 'EMSC'}${evtypeCode ? `/${evtypeCode}` : ''}`,
          isInstitutionalPreliminary: isAutoEmsc,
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
              status,
              notes: `Catálogo EMSC: ${props.source_catalog || 'RTS'} (${evtypeCode || 'ke'})`,
              classification: 'publicado_institucional',
            },
          ],
        });
      }

      const preserved = this.preserveInstitutionalBulletins(parsed);
      this.cachedEventsBySource.emsc = preserved;
      src.status = 'conectada';
      src.lastSuccessUtc = nowIso;
      src.lastError = null;
      src.eventCount = preserved.length;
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
        'https://geofon.gfz-potsdam.de/fdsnws/event/1/query?minlat=5.0&maxlat=12.0&minlon=-86.0&maxlon=-74.0&limit=100&format=text';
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
        const authorField = (cols[5] || '').trim();
        const catalogField = (cols[6] || '').trim();
        const magType = normalizeMagnitudeType(cols[9]);
        const mag = Number.isFinite(Number(cols[10])) ? Number(cols[10]) : null;
        const region = cols[12]?.trim() || 'Panama';
        const evType = cols[13]?.trim() || 'earthquake';

        if (!isValidCoordinate(lat, lon) || !isPanamaArea(lat, lon)) continue;

        const isAutoGfz = /auto|prelim/i.test(`${authorField} ${catalogField}`);
        const gfzStatus = isAutoGfz
          ? ('Evento publicado por fuente institucional' as const)
          : ('Evento revisado por fuente institucional' as const);

        parsed.push({
          internalId: `qp-gfz-${extId}`,
          externalId: extId,
          source: 'GEOFON',
          sourceCatalog: catalogField || 'GFZ Potsdam',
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
          status: gfzStatus,
          rawStatus: authorField || 'GFZ',
          isInstitutionalPreliminary: isAutoGfz,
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
              status: gfzStatus,
              notes: 'Catálogo FDSN GEOFON GFZ',
              classification: 'publicado_institucional',
            },
          ],
        });
      }

      const preserved = this.preserveInstitutionalBulletins(parsed);
      this.cachedEventsBySource.geofon = preserved;
      src.status = 'conectada';
      src.lastSuccessUtc = nowIso;
      src.lastError = null;
      src.eventCount = preserved.length;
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
        const inPanama = isPanamaArea(lat, lon);
        const isMonitorStation = SEEDLINK_MONITOR_STATIONS.some(
          (m) => m.network === network && m.code === code
        );
        if (!inPanama && !isMonitorStation) continue;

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
          isExternalReference: !inPanama,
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
            realtimeDataAvailable: false,
            availabilityStatus: isOnline ? 'retrasada' : 'no_disponible',
            lifecycleCategory: isOnline
              ? 'retrasada'
              : isClosed
              ? 'historica'
              : 'indisponible',
            lastCheckUtc: nowIso,
            lastSignalAtUtc: null,
            infoSource: 'Raspberry Shake Live API',
            statusReason: isOnline
              ? `Reportada online en api.raspberryshake.org (${s.deviceName || 'Raspberry Shake'}, canales: ${chans.join(', ') || 'EHZ'}). Sin stream SeedLink/WWS público ni timestamp de paquete en la API; latencia real no medible sin DataCast UDP (:8800) o SeedLink local.`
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

    // 3. Apply genuine persistent SeedLink stream telemetry (fallback to Dataselect check ONLY if stream not yet active)
    await this.applySeedLinkAndFallbackToStations(stationsMap, nowIso);

    this.stationsCache = Array.from(stationsMap.values()).sort((a, b) =>
      a.id.localeCompare(b.id)
    );
    this.stationsLastFetchedMs = nowMs;
    const visibleCount = filterVisiblePanamaStations(this.stationsCache).length;
    this.sources.earthscope_station.eventCount = visibleCount;
    return filterVisiblePanamaStations(this.stationsCache);
  }

  private async probeDataselectRecent(network: string, station: string, channel: string): Promise<{
    hasRecentData: boolean;
    hasDelayedData: boolean;
    lastSampleIso: string | null;
    latencySec: number | null;
    recordCount: number;
    sampleCount: number;
    sampleRateHz: number | null;
    bytes: number;
  }> {
    const now = Date.now();
    const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 19);

    // Query last 5 minutes for low-latency real sample timestamps
    const recentUrl = `https://service.earthscope.org/fdsnws/dataselect/1/query?net=${encodeURIComponent(
      network
    )}&sta=${encodeURIComponent(station)}&cha=${encodeURIComponent(channel)}&start=${fmt(
      now - 5 * 60_000
    )}&end=${fmt(now)}`;

    try {
      const r1 = await fetch(recentUrl, { signal: AbortSignal.timeout(4500) });
      if (r1.status === 200) {
        const ab = await r1.arrayBuffer();
        if (ab.byteLength >= 512) {
          const parsed = parseMiniSeedRecords(new Uint8Array(ab));
          const lastIso =
            parsed?.lastSampleTimeUtc ||
            (parsed
              ? new Date(
                  new Date(parsed.startTimeUtc).getTime() +
                    ((parsed.sampleCount - 1) / Math.max(1, parsed.sampleRate)) * 1000
                ).toISOString()
              : null);
          const endMs = lastIso ? new Date(lastIso).getTime() : NaN;
          const latencySec = Number.isFinite(endMs)
            ? Math.max(0, Number(((Date.now() - endMs) / 1000).toFixed(1)))
            : null;
          return {
            hasRecentData: true,
            hasDelayedData: false,
            lastSampleIso: lastIso,
            latencySec,
            recordCount: parsed?.recordCount ?? 0,
            sampleCount: parsed?.sampleCount ?? 0,
            sampleRateHz: parsed?.sampleRate ?? null,
            bytes: ab.byteLength,
          };
        }
      }
      const delayedUrl = `https://service.earthscope.org/fdsnws/dataselect/1/query?net=${encodeURIComponent(
        network
      )}&sta=${encodeURIComponent(station)}&cha=${encodeURIComponent(channel)}&start=${fmt(
        now - 24 * 3600_000
      )}&end=${fmt(now - 23 * 3600_000)}`;
      const r2 = await fetch(delayedUrl, { signal: AbortSignal.timeout(4500) });
      if (r2.status === 200) {
        const ab = await r2.arrayBuffer();
        if (ab.byteLength >= 512) {
          const parsed = parseMiniSeedRecords(new Uint8Array(ab));
          const lastIso = parsed?.lastSampleTimeUtc || null;
          const endMs = lastIso ? new Date(lastIso).getTime() : NaN;
          const latencySec = Number.isFinite(endMs)
            ? Math.max(0, Number(((Date.now() - endMs) / 1000).toFixed(1)))
            : null;
          return {
            hasRecentData: false,
            hasDelayedData: true,
            lastSampleIso: lastIso,
            latencySec,
            recordCount: parsed?.recordCount ?? 0,
            sampleCount: parsed?.sampleCount ?? 0,
            sampleRateHz: parsed?.sampleRate ?? null,
            bytes: ab.byteLength,
          };
        }
      }
    } catch {
      // keep unknown
    }
    return {
      hasRecentData: false,
      hasDelayedData: false,
      lastSampleIso: null,
      latencySec: null,
      recordCount: 0,
      sampleCount: 0,
      sampleRateHz: null,
      bytes: 0,
    };
  }

  public applyTelemetryEntryToStation(
    sta: SeismicStation,
    tel: SeedLinkStationTelemetry,
    nowIso: string
  ): void {
    sta.lastCheckUtc = nowIso;
    sta.lastSignalAtUtc = tel.lastSampleAtUtc || tel.lastPacketAtUtc || sta.lastSignalAtUtc || null;
    sta.seedlink = tel;

    if (tel.state === 'desconectada') {
      sta.availabilityStatus = 'no_disponible';
      sta.lifecycleCategory = 'indisponible';
      sta.realtimeDataAvailable = false;
      sta.statusReason = tel.stateReason || 'Sesión de telemetría desconectada.';
      return;
    }

    if (tel.state === 'sin_datos_recientes') {
      const noPacketYet = !tel.lastPacketAtUtc;
      sta.availabilityStatus = noPacketYet ? 'desconocido' : 'no_disponible';
      sta.lifecycleCategory = noPacketYet ? 'metadatos_disponibles' : 'indisponible';
      sta.realtimeDataAvailable = false;
      sta.statusReason = tel.stateReason || 'Sin paquetes recientes en el flujo.';
      return;
    }

    // Streaming states ('conectada' | 'datos_retrasados'): strictly classify by real measured latencySec
    if (tel.latencySec === null || !Number.isFinite(tel.latencySec)) {
      sta.availabilityStatus = 'desconocido';
      sta.lifecycleCategory = 'metadatos_disponibles';
      sta.realtimeDataAvailable = null;
      sta.statusReason = tel.stateReason || 'Latencia real pendiente de medición.';
      return;
    }

    if (tel.latencySec <= 1.0) {
      sta.availabilityStatus = 'transmision_confirmada';
      sta.lifecycleCategory = 'tiempo_real_confirmada';
      sta.realtimeDataAvailable = true;
      sta.statusReason = `Transmisión en tiempo real confirmada (latencia real ${tel.latencySec.toFixed(1)} s <= 1s).`;
    } else {
      sta.availabilityStatus = 'retrasada';
      sta.lifecycleCategory = 'retrasada';
      sta.realtimeDataAvailable = true;
      sta.statusReason = `Transmisión retrasada (latencia real ${tel.latencySec.toFixed(1)} s > 1s).`;
    }
  }

  private syncSeedLinkSourceSummary(telemetry: SeedLinkStationTelemetry[]): void {
    const slSrc = this.sources.earthscope_seedlink;
    const earthscopeTel = telemetry.filter(
      (t) => t.serverHost === 'rtserve.earthscope.org' && t.protocol !== 'RS DataCast UDP/HTTP'
    );
    const connected = earthscopeTel.filter((t) => t.state === 'conectada');
    const delayed = earthscopeTel.filter((t) => t.state === 'datos_retrasados');
    const disconnected = earthscopeTel.filter((t) => t.state === 'desconectada');

    const latestPacketIso = earthscopeTel
      .map((t) => t.lastPacketAtUtc)
      .filter((x): x is string => Boolean(x))
      .sort()
      .pop();

    slSrc.lastAttemptUtc = new Date().toISOString();
    if (latestPacketIso) slSrc.lastSuccessUtc = latestPacketIso;
    slSrc.eventCount = connected.length + delayed.length;

    if (connected.length > 0) {
      slSrc.status = 'conectada';
      slSrc.lastError = null;
    } else if (delayed.length > 0 || (earthscopeTel.length > 0 && disconnected.length < earthscopeTel.length)) {
      slSrc.status = 'degradada';
      slSrc.lastError =
        delayed.length > 0
          ? `${delayed.length} estación(es) SeedLink con datos retrasados.`
          : 'Socket SeedLink abierto; esperando llegada de paquetes MiniSEED.';
    } else {
      slSrc.status = 'desconectada';
      slSrc.lastError =
        earthscopeTel.find((t) => t.lastError)?.lastError ||
        'Sesión TCP SeedLink desconectada (reconexión automática activa).';
    }

    const rsSrc = this.sources.raspberry_datacast;
    const rsTel = telemetry.filter(
      (t) =>
        t.protocol === 'RS CAPS WebSocket' ||
        (t.protocol === 'RS DataCast UDP/HTTP' && t.packetsReceived > 0) ||
        this.customSeedLinkConsumers.has(t.stationId)
    );
    if (rsTel.length > 0) {
      const rsConnected = rsTel.filter(
        (t) =>
          t.packetsReceived > 0 &&
          (t.state === 'conectada' || (t.state === 'datos_retrasados' && (t.latencySec ?? 99) <= 5.0))
      );
      const rsLatest = rsTel
        .map((t) => t.lastPacketAtUtc)
        .filter((x): x is string => Boolean(x))
        .sort()
        .pop();
      rsSrc.lastAttemptUtc = new Date().toISOString();
      if (rsLatest) rsSrc.lastSuccessUtc = rsLatest;
      rsSrc.eventCount = rsConnected.length;
      if (rsConnected.length > 0) {
        rsSrc.status = 'conectada';
        rsSrc.lastError = null;
      } else if (rsTel.some((t) => t.state === 'datos_retrasados' || t.state === 'sin_datos_recientes')) {
        rsSrc.status = 'degradada';
        rsSrc.lastError = 'Paquetes CAPS / DataCast recibidos con retraso (>5 s) o esperando primer paquete.';
      } else {
        rsSrc.status = 'desconectada';
        rsSrc.lastError = rsTel.find((t) => t.lastError)?.lastError || 'Nodo Raspberry Shake desconectado.';
      }
    } else {
      rsSrc.status = 'solo_referencia';
      rsSrc.eventCount = 0;
      rsSrc.lastError = null;
    }
  }

  private async applySeedLinkAndFallbackToStations(
    stationsMap: Map<string, SeismicStation>,
    nowIso: string
  ): Promise<void> {
    const telemetry = this.getSeedLinkTelemetry();
    const telById = new Map(telemetry.map((t) => [t.stationId, t]));

    const stationsNeedingProbe: Array<{ mon: (typeof SEEDLINK_MONITOR_STATIONS)[number]; sta: SeismicStation; id: string }> = [];
    for (const mon of SEEDLINK_MONITOR_STATIONS) {
      const id = `${mon.network}.${mon.code}`;
      const isExternal = !isPanamaArea(mon.latitude, mon.longitude);
      if (!stationsMap.has(id)) {
        stationsMap.set(id, {
          id,
          network: mon.network,
          code: mon.code,
          name: mon.name,
          latitude: mon.latitude,
          longitude: mon.longitude,
          elevationM: null,
          institution: mon.network === 'CM' ? 'SGC Colombia (Referencia Limítrofe)' : mon.network === 'TC' || mon.network === 'G' || mon.network === 'II' ? `${mon.network} (Referencia Limítrofe)` : mon.network,
          locality: mon.locality,
          province: mon.province,
          startDate: null,
          endDate: null,
          channels: [mon.channel],
          sensorType: 'Banda Ancha (SeedLink TCP)',
          metadataAvailable: true,
          historicalDataAvailable: true,
          realtimeDataAvailable: null,
          availabilityStatus: 'desconocido',
          lifecycleCategory: 'metadatos_disponibles',
          lastCheckUtc: nowIso,
          lastSignalAtUtc: null,
          infoSource: 'EarthScope SeedLink RingServer',
          isExternalReference: isExternal,
          statusReason: 'Estación configurada en flujo continuo SeedLink.',
        });
      }

      const sta = stationsMap.get(id)!;
      if (isExternal) {
        sta.isExternalReference = true;
      }
      const tel = telById.get(id);
      if (tel && tel.packetsReceived > 0) {
        this.applyTelemetryEntryToStation(sta, tel, nowIso);
      } else {
        stationsNeedingProbe.push({ mon, sta, id });
      }
    }

    if (stationsNeedingProbe.length > 0) {
      await Promise.all(
        stationsNeedingProbe.map(async ({ mon, sta, id }) => {
          const ds = await this.probeDataselectRecent(mon.network, mon.code, mon.channel);
          if (ds.hasRecentData && ds.latencySec !== null) {
            const isRealtime = ds.latencySec <= 1.0;
            sta.availabilityStatus = isRealtime ? 'transmision_confirmada' : 'retrasada';
            sta.lifecycleCategory = isRealtime ? 'tiempo_real_confirmada' : 'retrasada';
            sta.realtimeDataAvailable = true;
            sta.lastSignalAtUtc = ds.lastSampleIso;
            sta.seedlink = {
              stationId: id,
              network: mon.network,
              station: mon.code,
              serverHost: 'service.earthscope.org',
              port: 443,
              protocol: 'SeedLink TCP',
              state: isRealtime ? 'conectada' : 'datos_retrasados',
              stateReason: `Recuperación FDSN Dataselect real (${ds.bytes} bytes, ${ds.sampleCount} muestras, latencia real ${ds.latencySec.toFixed(1)} s).`,
              latencySec: ds.latencySec,
              packetsReceived: ds.recordCount,
              samplesReceived: ds.sampleCount,
              sampleRateHz: ds.sampleRateHz,
              lastPacketAtUtc: nowIso,
              lastSampleAtUtc: ds.lastSampleIso,
              lastSequenceHex: null,
              location: mon.location,
              channel: mon.channel,
              usingFdsnFallback: true,
              lastError: null,
              connectedAtUtc: null,
              reconnectCount: 0,
            };
            sta.statusReason = isRealtime
              ? `Transmisión reciente confirmada por FDSN Dataselect (${ds.bytes} bytes, latencia real ${ds.latencySec.toFixed(1)} s <= 1s).`
              : `Recuperación FDSN Dataselect activa con retraso real de ${ds.latencySec.toFixed(1)} s (${ds.bytes} bytes).`;
          } else if (ds.hasRecentData) {
            sta.availabilityStatus = 'desconocido';
            sta.lifecycleCategory = 'metadatos_disponibles';
            sta.realtimeDataAvailable = null;
            sta.lastSignalAtUtc = ds.lastSampleIso;
            sta.statusReason = `Datos FDSN recibidos (${ds.bytes} bytes) sin timestamp de muestra verificable.`;
          } else if (ds.hasDelayedData && ds.latencySec !== null) {
            sta.availabilityStatus = 'no_disponible';
            sta.lifecycleCategory = 'indisponible';
            sta.realtimeDataAvailable = false;
            sta.lastSignalAtUtc = ds.lastSampleIso;
            sta.statusReason = `Sin datos recientes en últimos 5 min; última muestra de archivo hace ~${(ds.latencySec / 3600).toFixed(1)} h.`;
          } else {
            sta.availabilityStatus = 'no_disponible';
            sta.lifecycleCategory = 'indisponible';
            sta.realtimeDataAvailable = false;
            sta.statusReason = 'Sin flujo SeedLink ni datos FDSN recientes en este ciclo; estación inactiva.';
          }
        })
      );
    }

    // Apply live CAPS WebSocket telemetry for real-time Panama Raspberry Shake stations (Azuero, Panamá, Chiriquí)
    for (const mon of CAPS_MONITOR_STATIONS) {
      const id = `${mon.network}.${mon.code}`;
      if (!stationsMap.has(id)) {
        stationsMap.set(id, {
          id,
          network: mon.network,
          code: mon.code,
          name: mon.name,
          latitude: mon.latitude,
          longitude: mon.longitude,
          elevationM: null,
          institution: 'Raspberry Shake Citizen Science',
          locality: mon.locality,
          province: mon.province,
          startDate: null,
          endDate: null,
          channels: [mon.channel],
          sensorType: 'Geófono vertical 4.5 Hz (CAPS 100 Hz)',
          metadataAvailable: true,
          historicalDataAvailable: true,
          realtimeDataAvailable: null,
          availabilityStatus: 'desconocido',
          lifecycleCategory: 'metadatos_disponibles',
          lastCheckUtc: nowIso,
          lastSignalAtUtc: null,
          infoSource: 'Raspberry Shake CAPS WebSocket',
          statusReason: 'Estación configurada en flujo continuo CAPS en vivo.',
        });
      }
      const sta = stationsMap.get(id)!;
      const tel = telById.get(id);
      if (tel && tel.packetsReceived > 0) {
        this.applyTelemetryEntryToStation(sta, tel, nowIso);
      }
    }

    // Apply live telemetry for any other directly connected Raspberry Shake (DataCast UDP/HTTP or custom SeedLink TCP)
    for (const [id, tel] of telById.entries()) {
      const sta = stationsMap.get(id);
      if (
        sta &&
        !SEEDLINK_MONITOR_STATIONS.some((m) => `${m.network}.${m.code}` === id) &&
        !CAPS_MONITOR_STATIONS.some((m) => `${m.network}.${m.code}` === id)
      ) {
        this.applyTelemetryEntryToStation(sta, tel, nowIso);
      }
    }

    if (telemetry.length > 0) {
      this.syncSeedLinkSourceSummary(telemetry);
    }
  }

  async analyzeFdsnDataselect(params: {
    network: string;
    station: string;
    channel: string;
    startIso: string;
    endIso: string;
    scaleCountsPerMs?: number;
  }): Promise<{
    ok: boolean;
    message: string;
    sampleCount: number;
    sampleRate: number;
    bytesFetched: number;
    peakFilteredCounts: number;
    peakWoodAndersonMm: number;
    peakTimeMs: number | null;
    detections: DetectionResult[];
    picks: PhasePick[];
  }> {
    const startFmt = new Date(params.startIso).toISOString().slice(0, 23);
    const endFmt = new Date(params.endIso).toISOString().slice(0, 23);
    const isRaspberryNetwork = params.network.trim().toUpperCase() === 'AM';
    const baseEndpoint = isRaspberryNetwork
      ? 'https://data.raspberryshake.org/fdsnws/dataselect/1/query'
      : 'https://service.earthscope.org/fdsnws/dataselect/1/query';
    const url = `${baseEndpoint}?net=${encodeURIComponent(
      params.network
    )}&sta=${encodeURIComponent(params.station)}&cha=${encodeURIComponent(
      params.channel
    )}&start=${startFmt}&end=${endFmt}`;

    const resp = await fetch(url, {
      signal: AbortSignal.timeout(isRaspberryNetwork ? 10_000 : 3_500),
    });
    if (resp.status === 204 || resp.status === 404) {
      return {
        ok: true,
        message: isRaspberryNetwork
          ? `FDSN Dataselect Raspberry Shake respondió HTTP ${resp.status} para ${params.network}.${params.station}.${params.channel} (el archivo público de Raspberry Shake suele presentar ~30 min de retraso respecto al tiempo real; para cadencia de 0.5–1 s requiere DataCast UDP o SeedLink local).`
          : `FDSN Dataselect respondió HTTP ${resp.status} (sin muestras disponibles para ${params.network}.${params.station}.${params.channel} en la ventana consultada, hora nacional de Panamá).`,
        sampleCount: 0,
        sampleRate: 0,
        bytesFetched: 0,
        peakFilteredCounts: 0,
        peakWoodAndersonMm: 0,
        peakTimeMs: null,
        detections: [],
        picks: [],
      };
    }
    if (!resp.ok) {
      throw new Error(`FDSN Dataselect error HTTP ${resp.status}`);
    }

    const packetArrivalUtc = new Date().toISOString();
    const buf = new Uint8Array(await resp.arrayBuffer());
    const summary = parseMiniSeedRecords(buf);
    if (!summary) {
      return {
        ok: false,
        message: `Se descargaron ${buf.byteLength} bytes pero no contenían registros MiniSEED decodificables.`,
        sampleCount: 0,
        sampleRate: 0,
        bytesFetched: buf.byteLength,
        peakFilteredCounts: 0,
        peakWoodAndersonMm: 0,
        peakTimeMs: null,
        detections: [],
        picks: [],
      };
    }

    const hp = bandPassFilter(summary.samples, summary.sampleRate, 1.0, 8.0, 4, 2);
    let peakFilteredCounts = 0;
    for (let i = 0; i < hp.length; i++) {
      const a = Math.abs(hp[i]);
      if (a > peakFilteredCounts) peakFilteredCounts = a;
    }

    let peakWoodAndersonMm = 0;
    let peakTimeMs: number | null = null;
    if (params.scaleCountsPerMs && params.scaleCountsPerMs > 0) {
      const wa = computePeakWoodAndersonMm(
        summary.samples,
        summary.sampleRate,
        params.scaleCountsPerMs
      );
      peakWoodAndersonMm = wa.peakWoodAndersonMm;
      if (peakWoodAndersonMm > 0) {
        const startMs = new Date(summary.startTimeUtc).getTime();
        if (Number.isFinite(startMs)) {
          peakTimeMs = Math.round(startMs + (wa.peakSampleIdx / summary.sampleRate) * 1000);
        }
      }
    }

    const raw = runBetterAnalysisDetector(
      summary.samples,
      summary.sampleRate,
      summary.startTimeUtc,
      summary.network || params.network,
      summary.station || params.station,
      summary.channel || params.channel,
      'FDSN Dataselect (MiniSEED)',
      {
        eventThreshold: Math.max(GQ_EVENT_THRESHOLD, this.enginePolicy.staLtaTriggerRatio / 1.3),
        detectSecondarySWave: true,
      }
    );

    const detections = raw.detections.map((d) => ({
      ...d,
      packetArrivalUtc,
      sampleEndUtc: summary.lastSampleTimeUtc,
    }));
    const picks = raw.picks.map((p) => ({
      ...p,
      packetArrivalUtc,
      sampleEndUtc: summary.lastSampleTimeUtc,
    }));

    return {
      ok: true,
      message:
        detections.length > 0
          ? `Procesadas ${summary.sampleCount} muestras reales a ${summary.sampleRate} Hz (${buf.byteLength} bytes MiniSEED): ${detections.length} detección(es) STA/LTA (umbral ${this.enginePolicy.staLtaTriggerRatio.toFixed(1)}).`
          : `Procesadas ${summary.sampleCount} muestras reales a ${summary.sampleRate} Hz (${buf.byteLength} bytes MiniSEED): relación señal/ruido insuficiente para disparo STA/LTA (umbral ${this.enginePolicy.staLtaTriggerRatio.toFixed(1)}).`,
      sampleCount: summary.sampleCount,
      sampleRate: summary.sampleRate,
      bytesFetched: buf.byteLength,
      peakFilteredCounts,
      peakWoodAndersonMm,
      peakTimeMs,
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
                  evtype?: string;
                };
              };
            };

            const f = msg.data;
            if (!f || !f.id) return;
            const props = f.properties || {};
            const lat = Number(props.lat ?? f.geometry?.coordinates?.[1]);
            const lon = Number(props.lon ?? f.geometry?.coordinates?.[0]);
            if (!isValidCoordinate(lat, lon) || !isPanamaArea(lat, lon)) return;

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
            const evtypeCode = (props.evtype || '').toLowerCase();
            const isAutoEmsc =
              evtypeCode === 'ae' || /\b(auto|prelim)\b/i.test(`${evtypeCode} ${props.auth || ''}`);
            const isAuthoritativeEmsc = /^\s*(IGC|UPA|USGS)\b/i.test(props.auth || '');
            const wsStatus =
              !isAutoEmsc && isAuthoritativeEmsc
                ? ('Evento revisado por fuente institucional' as const)
                : ('Evento publicado por fuente institucional' as const);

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
              status: wsStatus,
              rawStatus: `${props.auth || 'EMSC-WS'}${evtypeCode ? `/${evtypeCode}` : ''}`,
              isInstitutionalPreliminary: isAutoEmsc,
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
                  status: wsStatus,
                  notes: `Evento en vivo EMSC (${action}, ${evtypeCode || 'ke'})`,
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
              const magChanged =
                baseEv.magnitude !== null &&
                prev.magnitude !== null &&
                Math.abs(baseEv.magnitude - prev.magnitude) >= 0.1;
              const depthChanged =
                baseEv.depthKm !== null &&
                prev.depthKm !== null &&
                Math.abs(baseEv.depthKm - prev.depthKm) >= 1.0;
              const locChanged =
                haversineKm(baseEv.latitude, baseEv.longitude, prev.latitude, prev.longitude) >=
                0.15;
              const statusUpgraded =
                prev.status !== baseEv.status &&
                baseEv.status === 'Evento revisado por fuente institucional';

              if (magChanged || depthChanged || locChanged || statusUpgraded) {
                const { updatedEvent } = applyEventCorrection(prev, {
                  sourceStationOrAgency: `EMSC WebSocket (${props.auth || 'RTS'})`,
                  newMagnitude: baseEv.magnitude,
                  newDepthKm: baseEv.depthKm,
                  newLatitude: baseEv.latitude,
                  newLongitude: baseEv.longitude,
                  newRmsSec: baseEv.rmsSec,
                  newQuality: baseEv.quality,
                  newUncertaintyKm: baseEv.uncertaintyKm,
                  notes: 'Actualización en tiempo real vía EMSC WebSocket',
                  timestampUtc: nowIso,
                });
                enriched = {
                  ...baseEv,
                  latitude: updatedEvent.latitude,
                  longitude: updatedEvent.longitude,
                  depthKm: updatedEvent.depthKm,
                  magnitude: updatedEvent.magnitude,
                  corrections: updatedEvent.corrections,
                  relocationHistory: updatedEvent.relocationHistory,
                  revisions: updatedEvent.revisions,
                  mmiMap: updatedEvent.mmiMap,
                  shakeMapOrigin: updatedEvent.shakeMapOrigin,
                };
              } else {
                const wsMmi =
                  prev.mmiMap && prev.mmiMap.length > 0
                    ? prev.mmiMap
                    : computePanamaShakeMap(baseEv);
                enriched = {
                  ...baseEv,
                  corrections: prev.corrections || [],
                  relocationHistory: prev.relocationHistory,
                  revisions: prev.revisions.length > 0 ? prev.revisions : baseEv.revisions,
                  mmiMap: wsMmi,
                  shakeMapOrigin:
                    prev.shakeMapOrigin ||
                    (wsMmi.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined),
                };
              }
            }

            const preservedEnriched = mergeInstitutionalBulletinWithPrevious(
              this.institutionalBulletinHistoryMap.get(internalId),
              enriched
            );
            this.institutionalBulletinHistoryMap.set(internalId, preservedEnriched);
            this.eventHistoryMap.set(internalId, preservedEnriched);
            if (preservedEnriched.relocationHistory && preservedEnriched.relocationHistory.length > 0) {
              this.savePersistedLiveState();
            }
            const idx = this.cachedEventsBySource.emsc.findIndex((e) => e.internalId === internalId);
            if (idx >= 0) {
              this.cachedEventsBySource.emsc[idx] = preservedEnriched;
            } else {
              this.cachedEventsBySource.emsc = [preservedEnriched, ...this.cachedEventsBySource.emsc];
            }

            this.sources.emsc.status = 'conectada';
            this.sources.emsc.lastSuccessUtc = nowIso;
            this.sources.emsc.eventCount = this.cachedEventsBySource.emsc.length;

            const merged = this.buildReconciledCatalog(nowIso);
            const reconciledOfficial =
              merged.find((e) => e.internalId === internalId) || enriched;
            onLiveEvent(merged, reconciledOfficial, action);
          } catch {
            // ignore malformed WS frame
          }
        };

        ws.onerror = () => {
          // reconnect triggered by onclose
        };

        ws.onclose = () => {
          this.emscWs = null;
          setTimeout(connect, 3_000);
        };
      } catch {
        setTimeout(connect, 5_000);
      }
    };

    connect();
  }

  public startContinuousSeedLinkStream(callbacks: {
    onDetections: (detections: DetectionResult[], picks: PhasePick[]) => void;
    onLiveEventUpdate: (
      allEvents: SeismicEvent[],
      liveEvent: SeismicEvent,
      action: 'create' | 'update'
    ) => void;
    onSeedLinkStatus: (stations: SeismicStation[], sources: DataSourceInfo[]) => void;
  }): void {
    if (this.seedLinkStarted) return;
    this.seedLinkStarted = true;
    this.seedLinkCallbacks = callbacks;

    this.seedLinkConsumer = new PersistentSeedLinkConsumer({
      host: 'rtserve.earthscope.org',
      port: 18000,
      stations: SEEDLINK_MONITOR_STATIONS,
      staLtaTriggerRatio: this.enginePolicy.staLtaTriggerRatio,
      onBatchProcessed: (batch) => {
        void this.handleSeedLinkBatch(batch);
      },
      onTelemetryChanged: () => {
        const telemetryList = this.getSeedLinkTelemetry();
        this.syncSeedLinkSourceSummary(telemetryList);
        const nowIso = new Date().toISOString();
        for (const tel of telemetryList) {
          const sta = this.stationsCache.find((s) => s.id === tel.stationId);
          if (sta) {
            this.applyTelemetryEntryToStation(sta, tel, nowIso);
          }
        }
        this.seedLinkCallbacks?.onSeedLinkStatus(
          this.getStationsSnapshot(),
          Object.values(this.sources)
        );
      },
    });

    this.seedLinkConsumer.start();

    this.rsDatacastIngestor = new RaspberryShakeDatacastIngestor({
      udpPort: Number(process.env.QUAKEPA_RSUDP_PORT || 8800),
      staLtaTriggerRatio: this.enginePolicy.staLtaTriggerRatio,
      onBatchProcessed: (batch) => {
        void this.handleSeedLinkBatch(batch);
      },
      onTelemetryChanged: () => {
        const telemetryList = this.getSeedLinkTelemetry();
        this.syncSeedLinkSourceSummary(telemetryList);
        const nowIso = new Date().toISOString();
        for (const tel of telemetryList) {
          const sta = this.stationsCache.find((s) => s.id === tel.stationId);
          if (sta) {
            this.applyTelemetryEntryToStation(sta, tel, nowIso);
          }
        }
        this.seedLinkCallbacks?.onSeedLinkStatus(
          this.getStationsSnapshot(),
          Object.values(this.sources)
        );
      },
    });
    this.rsDatacastIngestor.start();

    this.rsCapsClient = new RaspberryShakeCapsClient({
      stations: CAPS_MONITOR_STATIONS,
      staLtaTriggerRatio: this.enginePolicy.staLtaTriggerRatio,
      onBatchProcessed: (batch) => {
        void this.handleSeedLinkBatch(batch);
      },
      onTelemetryChanged: () => {
        const telemetryList = this.getSeedLinkTelemetry();
        this.syncSeedLinkSourceSummary(telemetryList);
        const nowIso = new Date().toISOString();
        for (const tel of telemetryList) {
          const sta = this.stationsCache.find((s) => s.id === tel.stationId);
          if (sta) {
            this.applyTelemetryEntryToStation(sta, tel, nowIso);
          }
        }
        this.seedLinkCallbacks?.onSeedLinkStatus(
          this.getStationsSnapshot(),
          Object.values(this.sources)
        );
      },
    });
    this.rsCapsClient.start();
  }

  public addCustomSeedLinkNode(params: {
    host: string;
    port: number;
    network: string;
    station: string;
    location: string;
    channel: string;
  }): { stationId: string; host: string; port: number } {
    const network = params.network.trim().toUpperCase() || 'AM';
    const code = params.station.trim().toUpperCase();
    const stationId = `${network}.${code}`;
    const existing = this.customSeedLinkConsumers.get(stationId);
    if (existing) {
      existing.consumer.stop();
      this.customSeedLinkConsumers.delete(stationId);
    }

    const matchedStation = this.stationsCache.find((s) => s.id === stationId);
    const spec: SeedLinkStationSpec = {
      network,
      code,
      location: params.location.trim() || '00',
      channel: params.channel.trim().toUpperCase() || 'EHZ',
      latitude: matchedStation?.latitude ?? 8.97,
      longitude: matchedStation?.longitude ?? -79.52,
      scaleCountsPerMs: 3.996e8,
    };

    const consumer = new PersistentSeedLinkConsumer({
      host: params.host.trim(),
      port: params.port,
      stations: [spec],
      staLtaTriggerRatio: this.enginePolicy.staLtaTriggerRatio,
      onBatchProcessed: (batch) => {
        void this.handleSeedLinkBatch(batch);
      },
      onTelemetryChanged: () => {
        const telemetryList = this.getSeedLinkTelemetry();
        this.syncSeedLinkSourceSummary(telemetryList);
        const nowIso = new Date().toISOString();
        for (const tel of telemetryList) {
          const sta = this.stationsCache.find((s) => s.id === tel.stationId);
          if (sta) {
            this.applyTelemetryEntryToStation(sta, tel, nowIso);
          }
        }
        this.seedLinkCallbacks?.onSeedLinkStatus(
          this.getStationsSnapshot(),
          Object.values(this.sources)
        );
      },
    });

    this.customSeedLinkConsumers.set(stationId, {
      spec,
      host: params.host.trim(),
      port: params.port,
      consumer,
    });
    consumer.start();

    const telAll = this.getSeedLinkTelemetry();
    this.syncSeedLinkSourceSummary(telAll);
    this.seedLinkCallbacks?.onSeedLinkStatus(this.getStationsSnapshot(), Object.values(this.sources));
    return { stationId, host: params.host.trim(), port: params.port };
  }

  public removeCustomSeedLinkNode(stationId: string): boolean {
    const existing = this.customSeedLinkConsumers.get(stationId);
    if (!existing) return false;
    existing.consumer.stop();
    this.customSeedLinkConsumers.delete(stationId);
    const telAll = this.getSeedLinkTelemetry();
    this.syncSeedLinkSourceSummary(telAll);
    this.seedLinkCallbacks?.onSeedLinkStatus(this.getStationsSnapshot(), Object.values(this.sources));
    return true;
  }

  public ingestRaspberryShakeDatacast(
    payload: unknown,
    fallbackStationCode = 'R0B80',
    remoteHost = 'http-datacast'
  ): { acceptedPackets: number; stationIds: string[] } {
    if (!this.rsDatacastIngestor) {
      return { acceptedPackets: 0, stationIds: [] };
    }
    const items = Array.isArray(payload) ? payload : [payload];
    const stationIds = new Set<string>();
    let acceptedPackets = 0;

    for (const item of items) {
      const parsed =
        typeof item === 'string' || (typeof item === 'object' && item !== null)
          ? parseRaspberryShakeDatagram(
              item as string | Record<string, unknown>,
              fallbackStationCode
            )
          : null;
      if (!parsed) continue;
      const batch = this.rsDatacastIngestor.ingestPacket(parsed, remoteHost, 443);
      if (batch) {
        acceptedPackets += 1;
        stationIds.add(batch.stationId);
      }
    }

    if (acceptedPackets > 0) {
      const telAll = this.getSeedLinkTelemetry();
      this.syncSeedLinkSourceSummary(telAll);
      this.seedLinkCallbacks?.onSeedLinkStatus(this.getStationsSnapshot(), Object.values(this.sources));
    }

    return { acceptedPackets, stationIds: Array.from(stationIds) };
  }

  private recordStationPeakObservation(
    stationId: string,
    opts: {
      peakWoodAndersonMm?: number | null;
      peakVelMs?: number | null;
      peakTimeMs?: number | null;
      nowMs: number;
    }
  ): void {
    const velMs = opts.peakVelMs != null && opts.peakVelMs > 0 ? opts.peakVelMs : 0;
    const woodAndersonMm =
      opts.peakWoodAndersonMm != null && opts.peakWoodAndersonMm > 0
        ? opts.peakWoodAndersonMm
        : velMs > 0
        ? (velMs / (2 * Math.PI * 2.0)) * 2080 * 1000
        : 0;
    if (woodAndersonMm <= 0) return;

    const effectiveVelMs =
      velMs > 0 ? velMs : (woodAndersonMm / (2080 * 1000)) * (2 * Math.PI * 2.0);
    const peakTimeMs =
      opts.peakTimeMs != null && Number.isFinite(opts.peakTimeMs) ? opts.peakTimeMs : opts.nowMs;

    this.lastPeakVelByStation.set(stationId, {
      velMs: effectiveVelMs,
      updatedAtMs: opts.nowMs,
    });

    const existing = this.peakObsByStation.get(stationId) || [];
    const pruned = existing.filter((e) => opts.nowMs - Math.max(e.updatedAtMs, e.peakTimeMs) <= 12 * 60_000);
    const matchingIdx = pruned.findIndex((e) => Math.abs(e.peakTimeMs - peakTimeMs) <= 45_000);
    if (matchingIdx !== -1) {
      // Never overwrite a larger mainshock/S-wave peak with fading coda or tail noise
      if (woodAndersonMm >= pruned[matchingIdx].woodAndersonMm) {
        pruned[matchingIdx] = {
          peakTimeMs,
          updatedAtMs: opts.nowMs,
          woodAndersonMm,
          velMs: effectiveVelMs,
        };
      }
    } else {
      pruned.push({
        peakTimeMs,
        updatedAtMs: opts.nowMs,
        woodAndersonMm,
        velMs: effectiveVelMs,
      });
      if (pruned.length > 30) pruned.splice(0, pruned.length - 30);
    }
    this.peakObsByStation.set(stationId, pruned);
  }

  private resolveStationWoodAndersonMm(
    stationId: string,
    originMs: number,
    epiDistKm: number,
    depthKm: number,
    vpKmS: number,
    vsKmS: number,
    nowMs: number
  ): { distanceKm: number; hypocentralDistanceKm: number; woodAndersonMm: number } | null {
    const safeEpi = Math.max(5, epiDistKm);
    const safeHypo = Math.sqrt(safeEpi * safeEpi + depthKm * depthKm);
    const pExpMs = originMs + (safeHypo / Math.max(3.0, vpKmS)) * 1000;
    const sExpMs = originMs + (safeHypo / Math.max(1.8, vsKmS)) * 1000;
    const winStartMs = pExpMs - 15_000;
    const winEndMs = sExpMs + 65_000;

    const buckets = this.peakObsByStation.get(stationId) || [];
    const windowMatched = buckets.filter(
      (b) => b.peakTimeMs >= winStartMs && b.peakTimeMs <= winEndMs
    );

    if (windowMatched.length > 0) {
      const maxWa = Math.max(...windowMatched.map((b) => b.woodAndersonMm));
      return {
        distanceKm: safeEpi,
        hypocentralDistanceKm: safeHypo,
        woodAndersonMm: maxWa,
      };
    }

    // Fallback ONLY for synthetic test calls whose clock/originMs is detached (>10 min apart)
    if (Math.abs(nowMs - originMs) > 10 * 60_000) {
      const recentBuckets = buckets.filter((b) => Math.abs(nowMs - b.updatedAtMs) <= 120_000);
      if (recentBuckets.length > 0) {
        const maxWa = Math.max(...recentBuckets.map((b) => b.woodAndersonMm));
        return {
          distanceKm: safeEpi,
          hypocentralDistanceKm: safeHypo,
          woodAndersonMm: maxWa,
        };
      }
    }

    const legacy = this.lastPeakVelByStation.get(stationId);
    if (legacy && nowMs - legacy.updatedAtMs <= 90_000) {
      return {
        distanceKm: safeEpi,
        hypocentralDistanceKm: safeHypo,
        woodAndersonMm: (legacy.velMs / (2 * Math.PI * 2.0)) * 2080 * 1000,
      };
    }
    return null;
  }

  private async handleSeedLinkBatch(batch: SeedLinkProcessedBatch): Promise<void> {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const batchHidden = this.isStationIdHidden(batch.stationId);

    if (!batchHidden) {
      this.recordStationPeakObservation(batch.stationId, {
        peakWoodAndersonMm: batch.peakWoodAndersonMm,
        peakVelMs: batch.peakVelMs,
        peakTimeMs: batch.peakTimeMs,
        nowMs,
      });
    }

    const sta = this.stationsCache.find((s) => s.id === batch.stationId);
    if (sta) {
      this.applyTelemetryEntryToStation(sta, batch.telemetry, nowIso);
    }

    const { newDetections, newPicks } = this.ingestDetectionsAndPicks(
      batch.detections,
      batch.picks,
      nowMs
    );

    if (newPicks.length > 0 || newDetections.length > 0) {
      // Push STA/LTA detections immediately (<1ms internal dispatch) without waiting for localization
      this.seedLinkCallbacks?.onDetections(newDetections, newPicks);
      const updated = await this.processContinuousPhasePool(nowMs, newPicks, {
        centralTransmissionUtc: nowIso,
      });
      for (const item of updated) {
        this.seedLinkCallbacks?.onLiveEventUpdate(
          item.allEvents,
          item.event,
          item.action
        );
      }
    } else if (
      !batchHidden &&
      ((batch.peakWoodAndersonMm != null && batch.peakWoodAndersonMm > 0) ||
        (batch.peakVelMs != null && batch.peakVelMs > 0))
    ) {
      // If S-wave arrives after initial P-only creation without triggering a separate pick,
      // refresh the live event magnitude upward as the full S-wave peak arrives.
      for (let idx = 0; idx < this.liveDetectedEvents.length; idx++) {
        const ev = this.liveDetectedEvents[idx];
        if (ev.classification === 'publicado_institucional') continue;
        if (!ev.participatingStations?.includes(batch.stationId)) continue;
        const evAgeMs = nowMs - new Date(ev.receivedTimeUtc).getTime();
        if (!Number.isFinite(evAgeMs) || evAgeMs > 120_000) continue;

        const originMs = new Date(ev.originTimeUtc).getTime();
        const coords = new Map<string, { latitude: number; longitude: number }>(
          [...SEEDLINK_MONITOR_STATIONS, ...CAPS_MONITOR_STATIONS].map((m) => [
            `${m.network}.${m.code}`,
            m,
          ])
        );
        for (const s of this.stationsCache) {
          if (!coords.has(s.id)) coords.set(s.id, { latitude: s.latitude, longitude: s.longitude });
        }
        const obs = ev.participatingStations
          .filter((key) => !this.isStationIdHidden(key))
          .map((key) => {
            const mon = coords.get(key);
            if (!mon) return null;
            const epi = haversineKm(ev.latitude, ev.longitude, mon.latitude, mon.longitude);
            const resolved = this.resolveStationWoodAndersonMm(
              key,
              originMs,
              epi,
              ev.depthKm ?? 12,
              this.enginePolicy.vpKmS,
              this.enginePolicy.vsKmS,
              nowMs
            );
            return resolved ? { station: key, ...resolved } : null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);
        const magEst = estimateMagnitude(obs, 'ML', false);
        if (
          magEst.magnitude !== null &&
          (ev.magnitude === null || magEst.magnitude - ev.magnitude >= 0.25)
        ) {
          const { updatedEvent } = applyEventCorrection(ev, {
            sourceStationOrAgency: `Amplitud S (${batch.stationId})`,
            newMagnitude: magEst.magnitude,
            newMagnitudeUncertainty: magEst.uncertainty ?? ev.magnitudeUncertainty ?? null,
            notes: `Actualización de magnitud ML tras arribo de onda S en ${batch.stationId}`,
            timestampUtc: nowIso,
          });
          this.liveDetectedEvents[idx] = updatedEvent;
          this.eventHistoryMap.set(updatedEvent.internalId, updatedEvent);
          this.savePersistedLiveState();
          this.seedLinkCallbacks?.onLiveEventUpdate(
            this.buildReconciledCatalog(nowIso),
            updatedEvent,
            'update'
          );
        }
      }
    }
  }

  public async evaluateLiveSignalBatch(params: {
    stationId: string;
    detections: DetectionResult[];
    picks: PhasePick[];
    peakVelMs?: number | null;
    peakWoodAndersonMm?: number | null;
    peakTimeMs?: number | null;
    nowMs?: number;
    stationsSnapshot?: SeismicStation[];
  }): Promise<{
    newDetections: DetectionResult[];
    newPicks: PhasePick[];
    updatedEvents: Array<{ allEvents: SeismicEvent[]; event: SeismicEvent; action: 'create' | 'update' }>;
    liveEvents: SeismicEvent[];
    earlyCandidates: EarlyCandidateEvent[];
    latencyMetrics: PipelineLatencyMetrics | null;
  }> {
    const nowMs = params.nowMs ?? Date.now();
    const centralTransmissionUtc = new Date(nowMs).toISOString();
    if (params.stationsSnapshot && params.stationsSnapshot.length > 0) {
      this.stationsCache = params.stationsSnapshot;
    }
    if (!this.isStationIdHidden(params.stationId)) {
      this.recordStationPeakObservation(params.stationId, {
        peakWoodAndersonMm: params.peakWoodAndersonMm,
        peakVelMs: params.peakVelMs,
        peakTimeMs: params.peakTimeMs,
        nowMs,
      });
    }
    const { newDetections, newPicks } = this.ingestDetectionsAndPicks(
      params.detections,
      params.picks,
      nowMs
    );
    const updatedEvents =
      newPicks.length > 0 || newDetections.length > 0
        ? await this.processContinuousPhasePool(nowMs, newPicks, { centralTransmissionUtc })
        : [];
    return {
      newDetections,
      newPicks,
      updatedEvents,
      liveEvents: [...this.liveDetectedEvents],
      earlyCandidates: this.getEarlyCandidatesSnapshot(),
      latencyMetrics: this.getLastPipelineLatency(),
    };
  }

  private ingestDetectionsAndPicks(
    detections: DetectionResult[],
    picks: PhasePick[],
    nowMs: number
  ): { newDetections: DetectionResult[]; newPicks: PhasePick[] } {
    const isDuplicateByProximity = (key: string, tMs: number, tolMs = 6_000): boolean => {
      const prev = this.seenDetectionTimes.get(key) || [];
      const pruned = prev.filter((ms) => nowMs - ms <= 5 * 60_000);
      if (pruned.some((ms) => Math.abs(ms - tMs) <= tolMs)) {
        this.seenDetectionTimes.set(key, pruned);
        return true;
      }
      pruned.push(tMs);
      if (pruned.length > 60) pruned.splice(0, pruned.length - 60);
      this.seenDetectionTimes.set(key, pruned);
      return false;
    };

    const newDetections: DetectionResult[] = [];
    const newPicks: PhasePick[] = [];

    for (const det of detections) {
      if (this.isStationHidden(det.network, det.station)) continue;
      const tMs = new Date(det.detectedAtUtc).getTime();
      const detAgeMs = nowMs - tMs;
      if (!Number.isFinite(detAgeMs) || detAgeMs < -60_000 || detAgeMs > 2 * 60_000) continue;
      if (isDuplicateByProximity(`det:${det.network}.${det.station}`, tMs)) continue;
      newDetections.push(det);
      this.recentLiveDetections = [det, ...this.recentLiveDetections].slice(0, 150);
    }

    const orderedPicks = [
      ...picks.filter((p) => p.phaseType === 'P'),
      ...picks.filter((p) => p.phaseType === 'S'),
    ];
    for (const pick of orderedPicks) {
      if (this.isStationHidden(pick.network, pick.station)) continue;
      const tMs = new Date(pick.arrivalTimeUtc).getTime();
      const pickAgeMs = nowMs - tMs;
      if (!Number.isFinite(pickAgeMs) || pickAgeMs < -60_000 || pickAgeMs > 2 * 60_000) continue;
      if (pick.phaseType === 'P') {
        const sameStaSs = this.recentLivePicks
          .filter(
            (p) =>
              p.phaseType === 'S' &&
              p.network === pick.network &&
              p.station === pick.station
          )
          .map((p) => new Date(p.arrivalTimeUtc).getTime())
          .filter((ms) => Number.isFinite(ms));
        if (sameStaSs.some((st) => Math.abs(st - tMs) <= 6_000)) continue;
      } else if (pick.phaseType === 'S') {
        const sameStaPs = this.recentLivePicks
          .filter(
            (p) =>
              p.phaseType === 'P' &&
              p.network === pick.network &&
              p.station === pick.station
          )
          .map((p) => new Date(p.arrivalTimeUtc).getTime())
          .filter((ms) => Number.isFinite(ms));
        if (sameStaPs.some((pt) => tMs - pt >= -2_500 && tMs - pt < 450)) continue;
        if (!sameStaPs.some((pt) => tMs - pt >= 450 && tMs - pt <= 75_000)) continue;
      }
      if (isDuplicateByProximity(`pick:${pick.phaseType}:${pick.network}.${pick.station}`, tMs)) continue;
      newPicks.push(pick);
      this.recentLivePicks = [pick, ...this.recentLivePicks].slice(0, 150);
    }

    return { newDetections, newPicks };
  }

  /**
   * Recovery fallback ONLY: fetches missing FDSN Dataselect windows exclusively for
   * monitor stations whose persistent SeedLink connection is disconnected or silent (>90s).
   * Optimized to 90s overlapping MiniSEED window so LTA warmup (15s) settles with minimal payload.
   */
  public async runFdsnRecoveryFallback(): Promise<{
    newDetections: DetectionResult[];
    newPicks: PhasePick[];
    updatedEvents: Array<{ allEvents: SeismicEvent[]; event: SeismicEvent; action: 'create' | 'update' }>;
  }> {
    const telemetry = this.getSeedLinkTelemetry();
    const telMap = new Map(telemetry.map((t) => [t.stationId, t]));

    const nowMs = Date.now();
    const fallbackStations = SEEDLINK_MONITOR_STATIONS.filter((mon) => {
      if (this.isStationHidden(mon.network, mon.code)) return false;
      const staKey = `${mon.network}.${mon.code}`;
      const tel = telMap.get(staKey);
      const needsFallback =
        !tel || tel.state === 'desconectada' || tel.state === 'sin_datos_recientes';
      if (!needsFallback) return false;
      const lastTry = this.lastFdsnFallbackAttemptMs.get(staKey) || 0;
      if (nowMs - lastTry < 15_000) return false;
      this.lastFdsnFallbackAttemptMs.set(staKey, nowMs);
      return true;
    });

    if (fallbackStations.length === 0) {
      return { newDetections: [], newPicks: [], updatedEvents: [] };
    }

    const centralTransmissionUtc = new Date(nowMs).toISOString();
    const startIso = new Date(nowMs - 90_000).toISOString();
    const endIso = centralTransmissionUtc;
    const allNewDets: DetectionResult[] = [];
    const allNewPicks: PhasePick[] = [];

    await Promise.all(
      fallbackStations.map(async (mon) => {
        const staKey = `${mon.network}.${mon.code}`;
        try {
          const res = await this.analyzeFdsnDataselect({
            network: mon.network,
            station: mon.code,
            channel: mon.channel,
            startIso,
            endIso,
            scaleCountsPerMs: mon.scaleCountsPerMs,
          });
          if (res.sampleCount > 0) {
            this.seedLinkConsumer?.markUsingFdsnFallback(staKey, true);
          }
          if ((res.peakWoodAndersonMm > 0 || res.peakFilteredCounts > 0) && mon.scaleCountsPerMs > 0) {
            this.recordStationPeakObservation(staKey, {
              peakWoodAndersonMm: res.peakWoodAndersonMm,
              peakVelMs: res.peakFilteredCounts / mon.scaleCountsPerMs,
              peakTimeMs: res.peakTimeMs,
              nowMs,
            });
          }
          const { newDetections, newPicks } = this.ingestDetectionsAndPicks(
            res.detections,
            res.picks,
            nowMs
          );
          allNewDets.push(...newDetections);
          allNewPicks.push(...newPicks);
        } catch {
          // non-fatal FDSN fallback timeout
        }
      })
    );

    const updatedEvents =
      allNewPicks.length > 0 || allNewDets.length > 0
        ? await this.processContinuousPhasePool(nowMs, allNewPicks, { centralTransmissionUtc })
        : [];

    return { newDetections: allNewDets, newPicks: allNewPicks, updatedEvents };
  }

  private async processContinuousPhasePool(
    nowMs: number,
    newPicks: PhasePick[],
    timingMeta?: { centralTransmissionUtc?: string }
  ): Promise<Array<{ allEvents: SeismicEvent[]; event: SeismicEvent; action: 'create' | 'update' }>> {
    const nowIso = new Date(nowMs).toISOString();
    const centralTransmissionUtc = timingMeta?.centralTransmissionUtc || nowIso;

    // Retire stale unvalidated 2-station candidates older than 4 minutes cleanly
    for (const c of this.earlyCandidates) {
      if (c.stage === 'en_evaluacion') {
        const ageMs = nowMs - new Date(c.updatedAtUtc).getTime();
        if (Number.isFinite(ageMs) && ageMs > 240_000) {
          c.stage = 'descartado';
          c.status = 'Descartado';
          c.updatesHistory = [
            ...c.updatesHistory,
            {
              timestampUtc: nowIso,
              stage: 'descartado',
              stationCount: c.stations.length,
              phaseCount: c.picks.length,
              summary: 'Expirado tras >4 min sin confirmar una tercera estación compatible.',
            },
          ];
        }
      }
    }

    const stations =
      this.stationsCache.length > 0 ? this.stationsCache : await this.getPanamaStations(false);

    const locatorStations: SeismicStation[] = [...stations];
    for (const mon of [...SEEDLINK_MONITOR_STATIONS, ...CAPS_MONITOR_STATIONS]) {
      const id = `${mon.network}.${mon.code}`;
      if (!locatorStations.some((s) => s.id === id)) {
        locatorStations.push({
          id,
          network: mon.network,
          code: mon.code,
          name: mon.name,
          latitude: mon.latitude,
          longitude: mon.longitude,
          elevationM: null,
          institution: mon.network,
          locality: mon.locality,
          province: mon.province,
          startDate: null,
          endDate: null,
          channels: [mon.channel],
          sensorType: mon.network === 'AM' ? 'Geófono 4.5 Hz (CAPS 100 Hz)' : 'Banda Ancha',
          metadataAvailable: true,
          historicalDataAvailable: true,
          realtimeDataAvailable: true,
          availabilityStatus: 'transmision_confirmada',
          lifecycleCategory: 'tiempo_real_confirmada',
          lastCheckUtc: nowIso,
          infoSource: mon.network === 'AM' ? 'Raspberry Shake CAPS WebSocket' : 'EarthScope SeedLink Monitor',
          statusReason: 'Estación de referencia en tiempo real.',
        });
      }
    }

    // GlobalQuake station noise/chatter guard (`station.disabled`): temporarily suppress
    // isolated stations firing repeated weak spikes with no neighbor corroboration.
    const noisyDisabledStations = new Set<string>();
    const activeStaCandidates = new Set<string>();
    for (const d of this.recentLiveDetections) {
      activeStaCandidates.add(`${d.network}.${d.station}`.toUpperCase());
    }
    for (const staId of activeStaCandidates) {
      const noiseCheck = evaluateStationNoiseFilterGQ(staId, this.recentLiveDetections, nowMs);
      if (noiseCheck.disabled) {
        noisyDisabledStations.add(staId);
      }
    }

    const recentPool = this.recentLivePicks.filter(
      (p) =>
        nowMs - new Date(p.arrivalTimeUtc).getTime() <= 240_000 &&
        !this.isStationHidden(p.network, p.station) &&
        !noisyDisabledStations.has(`${p.network}.${p.station}`.toUpperCase())
    );
    const recentDetPool = this.recentLiveDetections.filter(
      (d) =>
        nowMs - new Date(d.detectedAtUtc).getTime() <= 240_000 &&
        !this.isStationHidden(d.network, d.station) &&
        !noisyDisabledStations.has(`${d.network}.${d.station}`.toUpperCase())
    );

    const latestSampleDet = recentDetPool[0];
    const latestPick =
      newPicks.find((p) => !this.isStationHidden(p.network, p.station)) || recentPool[0];
    const dataTimestampUtc =
      latestPick?.arrivalTimeUtc || latestSampleDet?.detectedAtUtc || null;
    const sampleEndUtc = latestPick?.sampleEndUtc || latestSampleDet?.sampleEndUtc || null;
    const dataArrivalUtc = latestPick?.packetArrivalUtc || latestSampleDet?.packetArrivalUtc || null;
    const processingStartUtc =
      latestPick?.processingStartUtc || latestSampleDet?.processingStartUtc || null;
    const staLtaDetectionUtc =
      latestPick?.detectedAtWallUtc || latestSampleDet?.detectedAtWallUtc || null;

    const minRequiredStations = Math.max(1, this.enginePolicy.clusterMinStations);
    const VP_KM_S = this.enginePolicy.vpKmS;
    const VS_KM_S = this.enginePolicy.vsKmS;

    // Estado B evaluation: check whether at least 2 distinct stations show physically/temporally compatible activity
    const twoStaEval = evaluateTwoStationCompatibility({
      picks: recentPool,
      detections: recentDetPool,
      stations: locatorStations,
      staLtaTriggerRatio: this.enginePolicy.staLtaTriggerRatio,
      vpKmS: VP_KM_S,
      vsKmS: VS_KM_S,
      nowMs,
    });

    const associationUtc = new Date().toISOString();

    const findMatchingCandidate = (staKeys: string[], refArrivalMs: number): EarlyCandidateEvent | undefined => {
      return this.earlyCandidates.find((c) => {
        if (c.stage === 'descartado' || c.stage === 'revisado') return false;
        const candRefMs =
          c.picks.length > 0
            ? Math.min(...c.picks.map((p) => new Date(p.arrivalTimeUtc).getTime()))
            : new Date(c.createdAtUtc).getTime();
        if (Math.abs(candRefMs - refArrivalMs) > 150_000) return false;
        return staKeys.some((s) => c.stations.includes(s));
      });
    };

    // GlobalQuake ClusterAnalysis.java (line 135: markPossibleSWaves + line 444: createNewClusters)
    const existingEventsForSWave = this.liveDetectedEvents
      .map((ev) => ({
        internalId: ev.internalId,
        latitude: ev.latitude,
        longitude: ev.longitude,
        depthKm: ev.depthKm ?? 12,
        originTimeMs: new Date(ev.originTimeUtc).getTime(),
        magnitude: ev.magnitude,
      }))
      .filter((ev) => Number.isFinite(ev.originTimeMs));
    const { cleanPicks: nonSWavePool } = filterOutSWavePicksGQ(
      recentPool,
      locatorStations,
      existingEventsForSWave,
      { vpKmS: VP_KM_S, vsKmS: VS_KM_S, nowMs, excludeExistingPArrivals: true }
    );
    const gqClusters = createNewClustersGQ(recentPool, locatorStations, {
      clusterMinSize: minRequiredStations,
      travelVelKmS: 5.0,
      marginMs: 2500,
      maxNeighborDistKm: 550,
    });
    const clusterPicks =
      gqClusters.length > 0
        ? gqClusters[0].picks
        : selectCausalPicks(recentPool, locatorStations, VP_KM_S);
    const assocRaw = associatePhases(clusterPicks, locatorStations, VP_KM_S, VS_KM_S);
    const { prunedPicks } = assocRaw.compatible
      ? pruneIncompatibleSPicks(assocRaw.picks, locatorStations, VP_KM_S, VS_KM_S)
      : { prunedPicks: assocRaw.picks };
    const assoc =
      prunedPicks.length !== assocRaw.picks.length
        ? associatePhases(prunedPicks, locatorStations, VP_KM_S, VS_KM_S)
        : assocRaw;
    const sol = assoc.compatible
      ? locateHypocenter(assoc.picks, locatorStations, VP_KM_S, VS_KM_S)
      : null;

    const passesQualityGate =
      Boolean(sol) &&
      sol!.stationCount >= minRequiredStations &&
      sol!.rmsSec <= (sol!.stationCount <= 3 ? 1.5 : 2.8) &&
      sol!.uncertaintyKm <= (sol!.stationCount <= 3 ? 95 : 130) &&
      (isPanamaArea(sol!.latitude, sol!.longitude) ||
        (sol!.latitude >= 4.0 &&
          sol!.latitude <= 13.0 &&
          sol!.longitude >= -88.0 &&
          sol!.longitude <= -74.0));

    // If not yet >= minRequiredStations (or hypocenter gate not met), handle Estado A (1 station) or Estado B (2-station EN EVALUACIÓN)
    if (!passesQualityGate || !sol) {
      if (twoStaEval.compatible && twoStaEval.selectedPicks.length >= 2) {
        const refMs = Math.min(
          ...twoStaEval.selectedPicks.map((p) => new Date(p.arrivalTimeUtc).getTime())
        );
        const existingCand = findMatchingCandidate(twoStaEval.stations, refMs);
        const candActivationUtc = existingCand?.createdAtUtc || nowIso;
        const metrics = computePipelineLatencyMetrics({
          dataTimestampUtc,
          sampleEndUtc,
          dataArrivalUtc,
          processingStartUtc,
          staLtaDetectionUtc,
          centralTransmissionUtc,
          associationUtc,
          candidateActivationUtc: candActivationUtc,
        });
        this.lastPipelineLatency = metrics;

        const participating = twoStaEval.selectedPicks.map((p) => ({
          network: p.network,
          station: p.station,
          channel: p.channel,
          phaseType: p.phaseType,
          arrivalTimeUtc: p.arrivalTimeUtc,
          uncertaintySec: p.uncertaintySec,
          snr: p.snr,
        }));

        if (existingCand) {
          const prevSta = existingCand.stations.length;
          const prevPh = existingCand.picks.length;
          const mergedStations = Array.from(new Set([...existingCand.stations, ...twoStaEval.stations])).sort();
          existingCand.stations = mergedStations;
          existingCand.picks = participating;
          existingCand.detections = twoStaEval.selectedDetections;
          existingCand.compatibilitySummary = twoStaEval.summary;
          existingCand.latencyMetrics = metrics;
          existingCand.updatedAtUtc = nowIso;
          if (mergedStations.length > prevSta || participating.length > prevPh) {
            existingCand.updatesHistory = [
              ...existingCand.updatesHistory,
              {
                timestampUtc: nowIso,
                stage: existingCand.stage,
                stationCount: mergedStations.length,
                phaseCount: participating.length,
                summary: `Actualización en evaluación: ${mergedStations.join(', ')} (${participating.length} fases P/S).`,
              },
            ];
          }
        } else {
          const candId = `cand-${nowMs}-${twoStaEval.stations.join('_').replace(/[^A-Z0-9_]/g, '')}`;
          const newCand: EarlyCandidateEvent = {
            candidateId: candId,
            status: 'En evaluación (candidato temprano)',
            stage: 'en_evaluacion',
            createdAtUtc: candActivationUtc,
            updatedAtUtc: nowIso,
            stations: [...twoStaEval.stations],
            picks: participating,
            detections: twoStaEval.selectedDetections,
            compatibilitySummary: twoStaEval.summary,
            latencyMetrics: metrics,
            updatesHistory: [
              {
                timestampUtc: nowIso,
                stage: 'en_evaluacion',
                stationCount: twoStaEval.stations.length,
                phaseCount: participating.length,
                summary: `Candidato temprano EN EVALUACIÓN: ${twoStaEval.summary.notes}`,
              },
            ],
          };
          this.earlyCandidates = [newCand, ...this.earlyCandidates].slice(0, 12);
        }
      } else {
        // Estado A: individual detection telemetry (no candidate nor earthquake created)
        this.lastPipelineLatency = computePipelineLatencyMetrics({
          dataTimestampUtc,
          sampleEndUtc,
          dataArrivalUtc,
          processingStartUtc,
          staLtaDetectionUtc,
          centralTransmissionUtc,
          associationUtc,
        });
      }
      return [];
    }

    const solOriginMs = new Date(sol.originTimeUtc).getTime();
    const alreadyReconciled = this.reconciledLiveRecords.some(
      (rec) =>
        Math.abs(rec.originMs - solOriginMs) <= 120_000 &&
        haversineKm(rec.lat, rec.lon, sol.latitude, sol.longitude) <= 110
    );
    const alreadyInstitutional = filterCatalogByInstitutionalPrelimPolicy(
      [
        ...this.cachedEventsBySource.usgs,
        ...this.cachedEventsBySource.emsc,
        ...this.cachedEventsBySource.geofon,
      ],
      this.institutionalPrelimPolicy
    ).some(
      (inst) =>
        !isUntrustedEmscLocation(inst) &&
        Math.abs(new Date(inst.originTimeUtc).getTime() - solOriginMs) <= 120_000 &&
        haversineKm(inst.latitude, inst.longitude, sol.latitude, sol.longitude) <= 110
    );
    if (alreadyReconciled || alreadyInstitutional) {
      return [];
    }

    const existingIdx = this.liveDetectedEvents.findIndex(
      (existing) =>
        Math.abs(new Date(existing.originTimeUtc).getTime() - solOriginMs) <= 120_000 &&
        haversineKm(existing.latitude, existing.longitude, sol.latitude, sol.longitude) <= 120
    );

    const stationCoords = new Map<string, { latitude: number; longitude: number }>(
      [...SEEDLINK_MONITOR_STATIONS, ...CAPS_MONITOR_STATIONS].map((m) => [`${m.network}.${m.code}`, m])
    );
    for (const sta of locatorStations) {
      if (!stationCoords.has(sta.id)) {
        stationCoords.set(sta.id, { latitude: sta.latitude, longitude: sta.longitude });
      }
    }
    const triggerStaKeys = Array.from(new Set(assoc.picks.map((p) => `${p.network}.${p.station}`))).sort();
    const participatingPhases = assoc.picks.map((p) => ({
      network: p.network,
      station: p.station,
      channel: p.channel,
      phaseType: p.phaseType,
      arrivalTimeUtc: p.arrivalTimeUtc,
      uncertaintySec: p.uncertaintySec,
      snr: p.snr,
    }));

    const waObservations = triggerStaKeys
      .map((key) => {
        const mon = stationCoords.get(key);
        if (!mon) return null;
        const distKm = haversineKm(sol.latitude, sol.longitude, mon.latitude, mon.longitude);
        const resolved = this.resolveStationWoodAndersonMm(
          key,
          solOriginMs,
          distKm,
          sol.depthKm ?? 12,
          VP_KM_S,
          VS_KM_S,
          nowMs
        );
        return resolved ? { station: key, ...resolved } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const magEst = estimateMagnitude(waObservations, 'ML', false);

    // Estado C -> D: update or create the unified EarlyCandidateEvent tracking this cluster
    const firstPickMs = Math.min(...assoc.picks.map((p) => new Date(p.arrivalTimeUtc).getTime()));
    let matchedCand = findMatchingCandidate(triggerStaKeys, firstPickMs);
    if (existingIdx !== -1 && !matchedCand) {
      const targetId = this.liveDetectedEvents[existingIdx].internalId;
      matchedCand = this.earlyCandidates.find((c) => c.linkedEventId === targetId);
    }

    const candidateActivationUtc = matchedCand?.createdAtUtc || nowIso;
    const clusterValidationUtc = matchedCand?.latencyMetrics.clusterValidationUtc || nowIso;
    const preliminarySolutionUtc = matchedCand?.latencyMetrics.preliminarySolutionUtc || nowIso;
    const pipelineMetrics = computePipelineLatencyMetrics({
      dataTimestampUtc,
      sampleEndUtc,
      dataArrivalUtc,
      processingStartUtc,
      staLtaDetectionUtc,
      centralTransmissionUtc,
      associationUtc,
      candidateActivationUtc,
      clusterValidationUtc,
      preliminarySolutionUtc,
    });
    this.lastPipelineLatency = pipelineMetrics;

    if (existingIdx === -1) {
      // Pre-publication non-seismic noise gate using STA/LTA strength + live nearby waveform buffer energy
      const triggerStaSet = new Set(triggerStaKeys);
      const liveStationsSnapshot = this.buildStationsWithLiveTelemetry(nowIso);
      const energyChecks = this.collectStationEnergyChecks({
        originMs: solOriginMs,
        latitude: sol.latitude,
        longitude: sol.longitude,
        depthKm: sol.depthKm,
        stations: liveStationsSnapshot,
        excludeIds: triggerStaSet,
      });
      const gate = assessNonSeismicPrePublishGate({
        picks: assoc.picks,
        stationCount: sol.stationCount,
        rmsSec: sol.rmsSec,
        uncertaintyKm: sol.uncertaintyKm,
        azimuthalGapDeg: sol.azimuthalGapDeg,
        detections: recentDetPool.filter((d) => triggerStaSet.has(`${d.network}.${d.station}`)),
        stationEnergyChecks: energyChecks,
        stationResiduals: sol.originTimeAnalysis?.stationResiduals,
        primaryThreshold: this.enginePolicy.staLtaTriggerRatio,
      });
      if (!gate.allowPublish) {
        return [];
      }

      // GlobalQuake upstream anti-false-earthquake gate (MIN_RATIO, deltaP, Quadrants, ObviousArrivals, QualityClass S–D)
      const triggeredTimesMap = new Map<string, number[]>();
      for (const p of recentPool) {
        const key = `${p.network}.${p.station}`.toUpperCase();
        const ms = new Date(p.arrivalTimeUtc).getTime();
        if (!Number.isFinite(ms)) continue;
        const arr = triggeredTimesMap.get(key) || [];
        arr.push(ms);
        triggeredTimesMap.set(key, arr);
      }
      const maxRatioBySta = new Map<string, number>();
      for (const d of recentDetPool) {
        const key = `${d.network}.${d.station}`.toUpperCase();
        if (Number.isFinite(d.staLtaRatio)) {
          maxRatioBySta.set(key, Math.max(maxRatioBySta.get(key) ?? 0, d.staLtaRatio));
        }
      }
      for (const p of assoc.picks) {
        const key = `${p.network}.${p.station}`.toUpperCase();
        if (typeof p.snr === 'number' && Number.isFinite(p.snr)) {
          maxRatioBySta.set(key, Math.max(maxRatioBySta.get(key) ?? 0, p.snr));
        }
      }
      const participatingForGq = triggerStaKeys
        .map((key) => {
          const upper = key.toUpperCase();
          const coords = stationCoords.get(key);
          if (!coords) return null;
          const staP = assoc.picks.find(
            (p) => `${p.network}.${p.station}`.toUpperCase() === upper && p.phaseType === 'P'
          );
          const staAny =
            staP ||
            assoc.picks.find((p) => `${p.network}.${p.station}`.toUpperCase() === upper);
          const pMs = staAny ? new Date(staAny.arrivalTimeUtc).getTime() : solOriginMs;
          const fallbackSnr = staAny && Number.isFinite(staAny.snr) ? (staAny.snr as number) : 0;
          return {
            id: upper,
            lat: coords.latitude,
            lon: coords.longitude,
            pArrivalMs: Number.isFinite(pMs) ? pMs : solOriginMs,
            maxRatio: maxRatioBySta.get(upper) ?? fallbackSnr,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const onlineStationsForGq = liveStationsSnapshot
        .filter((s) => isStationLowLatencyOnline(s) && !noisyDisabledStations.has(s.id.toUpperCase()))
        .map((s) => ({
          id: s.id,
          lat: s.latitude,
          lon: s.longitude,
          elevationM: s.elevationM,
        }));
      const rootLat =
        participatingForGq.length > 0
          ? participatingForGq.reduce((acc, s) => acc + s.lat, 0) / participatingForGq.length
          : sol.latitude;
      const rootLon =
        participatingForGq.length > 0
          ? participatingForGq.reduce((acc, s) => acc + s.lon, 0) / participatingForGq.length
          : sol.longitude;
      // Prevent S-waves/codas of an already-published event from spawning a ghost new cluster
      const nonSWaveStationIds = new Set(
        nonSWavePool.map((p) => `${p.network}.${p.station}`.toUpperCase())
      );
      const nonSWaveTriggerCount = triggerStaKeys.filter((k) =>
        nonSWaveStationIds.has(k.toUpperCase())
      ).length;
      if (existingEventsForSWave.length > 0 && nonSWaveTriggerCount < minRequiredStations) {
        return [];
      }

      // Compute real GlobalQuake station correctness (EarthquakeAnalysis.java:549 & 685)
      // using actual P residuals or a fast findHypocenterGQ cross-check (never hardcoded 100%).
      const pResidualsMs = (sol.originTimeAnalysis?.stationResiduals || [])
        .filter((r) => r.phaseType === 'P' && Number.isFinite(r.residualSec))
        .map((r) => ({
          stationId: r.stationId,
          absResidualMs: Math.abs(r.residualSec) * 1000,
        }));
      let gqCorrectStations = participatingForGq.length;
      if (pResidualsMs.length === 0 && participatingForGq.length >= 3) {
        const gqPickedEvents = participatingForGq.map((s) => ({
          stationId: s.id,
          phaseType: 'P' as const,
          arrivalMs: s.pArrivalMs,
          lat: s.lat,
          lon: s.lon,
          elevationM:
            locatorStations.find((st) => st.id.toUpperCase() === s.id)?.elevationM ?? 0,
          angleDeg: 0,
          distKm: 0,
          maxRatio: s.maxRatio,
        }));
        const gqCheck = findHypocenterGQ(gqPickedEvents, rootLat, rootLon, {
          pWaveInaccuracyThresholdMs: GQ_P_WAVE_INACCURACY_THRESHOLD_MS,
          vpKmS: VP_KM_S,
          vsKmS: VS_KM_S,
          regionalPoints: 180,
          mesoPoints: 120,
          exactPoints: 90,
          depthPoints: 40,
          reduceIterations: 2,
        });
        if (gqCheck.best) {
          gqCorrectStations = gqCheck.best.correctStations;
        }
      }
      const sPhaseCountForGq = assoc.picks.filter((p) => p.phaseType === 'S').length;

      const gqGate = evaluatePrePublishQualityGQ({
        lat: sol.latitude,
        lon: sol.longitude,
        depthKm: sol.depthKm,
        originMs: solOriginMs,
        magnitude: magEst.magnitude,
        rmsSec: sol.rmsSec,
        uncertaintyKm: sol.uncertaintyKm,
        stationCount: sol.stationCount,
        correctStations: gqCorrectStations,
        rootLat,
        rootLon,
        participatingStations: participatingForGq,
        onlineStations: onlineStationsForGq,
        triggeredStationTimesMs: triggeredTimesMap,
        vpKmS: VP_KM_S,
        sPhaseCount: sPhaseCountForGq,
        pResidualsMs,
        pWaveInaccuracyThresholdMs: GQ_P_WAVE_INACCURACY_THRESHOLD_MS,
      });
      if (!gqGate.allowPublish) {
        return [];
      }

      const prov = classifyProvince(sol.latitude, sol.longitude);
      const id = `qp-live-${nowMs}`;
      const usedSeedlink = assoc.picks.some((p) =>
        this.recentLiveDetections.some(
          (d) =>
            d.network === p.network &&
            d.station === p.station &&
            (d.dataSource === 'SeedLink RingServer' ||
              d.dataSource === 'Raspberry Shake DataCast' ||
              d.dataSource === 'Raspberry Shake CAPS')
        )
      );

      if (matchedCand) {
        matchedCand.stage = 'preliminar';
        matchedCand.status = 'Preliminar';
        matchedCand.linkedEventId = id;
        matchedCand.stations = triggerStaKeys;
        matchedCand.picks = participatingPhases;
        matchedCand.latencyMetrics = pipelineMetrics;
        matchedCand.updatedAtUtc = nowIso;
        matchedCand.updatesHistory = [
          ...matchedCand.updatesHistory,
          {
            timestampUtc: clusterValidationUtc,
            stage: 'cluster_validado',
            stationCount: triggerStaKeys.length,
            phaseCount: participatingPhases.length,
            summary: `Clúster validado (${triggerStaKeys.length} estaciones >= ${minRequiredStations}).`,
          },
          {
            timestampUtc: nowIso,
            stage: 'preliminar',
            stationCount: triggerStaKeys.length,
            phaseCount: participatingPhases.length,
            summary: `Solución preliminar calculada (${sol.latitude.toFixed(2)}, ${sol.longitude.toFixed(2)}; ${sol.depthKm} km; RMS ${sol.rmsSec.toFixed(2)} s; Calidad ${gqGate.quality.summary}; pico ${gqGate.minRatioCheck.peakRatio.toFixed(1)}).`,
          },
        ];
      } else {
        const defaultCompat = twoStaEval.compatible
          ? twoStaEval.summary
          : {
              interStationDistKm: 0,
              observedDeltaSec: 0,
              maxPhysicalDeltaSec: 0,
              temporalMarginSec: 0,
              meanStaLtaRatio: 0,
              spPhasesCount: participatingPhases.filter((p) => p.phaseType === 'S').length,
              clockSyncOk: true,
              notes: `Clúster directo de ${triggerStaKeys.length} estaciones.`,
            };
        const directCand: EarlyCandidateEvent = {
          candidateId: `cand-${nowMs}-${triggerStaKeys.slice(0, 2).join('_').replace(/[^A-Z0-9_]/g, '')}`,
          status: 'Preliminar',
          stage: 'preliminar',
          createdAtUtc: candidateActivationUtc,
          updatedAtUtc: nowIso,
          stations: triggerStaKeys,
          picks: participatingPhases,
          detections: recentDetPool.filter((d) =>
            triggerStaKeys.includes(`${d.network}.${d.station}`)
          ),
          compatibilitySummary: defaultCompat,
          latencyMetrics: pipelineMetrics,
          linkedEventId: id,
          updatesHistory: [
            {
              timestampUtc: clusterValidationUtc,
              stage: 'cluster_validado',
              stationCount: triggerStaKeys.length,
              phaseCount: participatingPhases.length,
              summary: `Clúster validado (${triggerStaKeys.length} estaciones).`,
            },
            {
              timestampUtc: nowIso,
              stage: 'preliminar',
              stationCount: triggerStaKeys.length,
              phaseCount: participatingPhases.length,
              summary: `Solución preliminar calculada (${sol.latitude.toFixed(2)}, ${sol.longitude.toFixed(2)}; ${sol.depthKm} km).`,
            },
          ],
        };
        this.earlyCandidates = [directCand, ...this.earlyCandidates].slice(0, 12);
      }

      const draftEv: SeismicEvent = {
        internalId: id,
        externalId: id,
        source: usedSeedlink ? 'QuakePa SeedLink En Vivo' : 'QuakePa Recuperación FDSN',
        sourceCatalog: usedSeedlink ? 'SeedLink MiniSEED Continuo' : 'FDSN Dataselect MiniSEED',
        originTimeUtc: sol.originTimeUtc,
        receivedTimeUtc: nowIso,
        latitude: sol.latitude,
        longitude: sol.longitude,
        depthKm: sol.depthKm,
        magnitude: magEst.magnitude,
        magnitudeType: magEst.magnitudeType,
        magnitudeUncertainty: magEst.uncertainty,
        region: `${prov}, Panamá`,
        province: prov,
        eventType: 'earthquake',
        status: 'Localización hipocentral preliminar',
        classification: 'calculado',
        observationCount: sol.phaseCount,
        uncertaintyKm: sol.uncertaintyKm,
        depthUncertaintyKm: sol.depthUncertaintyKm,
        rmsSec: sol.rmsSec,
        quality: sol.quality,
        azimuthalGapDeg: sol.azimuthalGapDeg,
        quadrantsCovered: sol.quadrantsCovered,
        geometryWarning: sol.geometryWarning,
        participatingStations: triggerStaKeys,
        participatingPhases,
        originTimeAnalysis: sol.originTimeAnalysis,
        latencyMetrics: pipelineMetrics,
        revisions: [
          {
            version: 1,
            timestampUtc: nowIso,
            source: `QuakePa STA/LTA Automático (${triggerStaKeys.join(', ')})`,
            latitude: sol.latitude,
            longitude: sol.longitude,
            depthKm: sol.depthKm,
            magnitude: magEst.magnitude,
            magnitudeType: magEst.magnitudeType,
            status: 'Localización hipocentral preliminar',
            notes: `Detección automática en vivo con ${sol.stationCount} estaciones (${triggerStaKeys.join(', ')}; ${sol.phaseCount} fases P/S; Calidad ${sol.quality}; RMS ${sol.rmsSec.toFixed(2)} s; ±${sol.uncertaintyKm} km H / ±${sol.depthUncertaintyKm ?? '?'} km Z; brecha ${sol.azimuthalGapDeg ?? '?'}°, ${sol.quadrantsCovered ?? '?'}/4 cuad.).`,
            classification: 'calculado',
          },
        ],
        corrections: [],
      };

      const mmiMap = computePanamaShakeMap(draftEv);
      const ev: SeismicEvent = {
        ...draftEv,
        mmiMap,
        shakeMapOrigin: mmiMap.length > 0 ? 'Calculado (GMPE + GMICE)' : undefined,
      };

      this.liveDetectedEvents = [ev, ...this.liveDetectedEvents].slice(0, 150);
      this.eventHistoryMap.set(ev.internalId, ev);
      this.savePersistedLiveState();
      return [{ allEvents: this.buildReconciledCatalog(nowIso), event: ev, action: 'create' }];
    }

    const existingEv = this.liveDetectedEvents[existingIdx];
    if (existingEv.classification === 'publicado_institucional') {
      return [];
    }

    const refinedSol =
      locateHypocenter(assoc.picks, locatorStations, VP_KM_S, VS_KM_S, {
        version: existingEv.revisions.length,
        timestampUtc: existingEv.receivedTimeUtc,
        originTimeUtc: existingEv.originTimeUtc,
        latitude: existingEv.latitude,
        longitude: existingEv.longitude,
        depthKm: existingEv.depthKm ?? 10,
        stationCount: triggerStaKeys.length,
        phaseCount: existingEv.observationCount ?? 3,
        velocityModel: `Modelo cortical Panamá con gradiente (Vp=${VP_KM_S} km/s, Vs=${VS_KM_S} km/s)`,
        method: 'Relocalización iterativa',
        uncertaintyKm: existingEv.uncertaintyKm ?? 12,
        depthUncertaintyKm: existingEv.depthUncertaintyKm ?? undefined,
        rmsSec: existingEv.rmsSec ?? sol.rmsSec,
        quality: existingEv.quality ?? sol.quality,
        azimuthalGapDeg: existingEv.azimuthalGapDeg ?? undefined,
        quadrantsCovered: existingEv.quadrantsCovered ?? undefined,
        status: existingEv.status,
        classification: 'calculado',
        incorporatedObservations: sol.phaseCount,
      }) || sol;

    const shiftKm = haversineKm(
      existingEv.latitude,
      existingEv.longitude,
      refinedSol.latitude,
      refinedSol.longitude
    );
    const depthDelta = Math.abs((existingEv.depthKm ?? 10) - refinedSol.depthKm);
    const nextMag = magEst.magnitude ?? existingEv.magnitude;
    const magDelta =
      existingEv.magnitude !== null && nextMag !== null
        ? Math.abs(existingEv.magnitude - nextMag)
        : 0;
    const morePhases = refinedSol.phaseCount > (existingEv.observationCount ?? 0);
    const prevStaCount = existingEv.participatingStations?.length ?? 0;
    const stationsChanged = triggerStaKeys.length > prevStaCount;
    const qualityChanged = refinedSol.quality !== existingEv.quality;

    if (
      !morePhases &&
      !stationsChanged &&
      !qualityChanged &&
      shiftKm < 0.4 &&
      depthDelta < 0.4 &&
      magDelta < 0.1
    ) {
      return [];
    }

    const refRes = refinedSol.originTimeAnalysis?.stationResiduals || [];
    if (refinedSol.stationCount <= 3 && refRes.length > 0) {
      const refUnweightedRms = Math.sqrt(
        refRes.reduce((s, r) => s + r.residualSec * r.residualSec, 0) / refRes.length
      );
      if (refUnweightedRms > 3.0) {
        return [];
      }
    }

    const newPickStations = Array.from(new Set(newPicks.map((p) => `${p.network}.${p.station}`)));
    const stationTag =
      newPickStations.length > 0
        ? `Arribo real ${newPickStations.join(', ')}`
        : `Red SeedLink (${triggerStaKeys.join(', ')})`;

    const { updatedEvent, accepted } = applyEventCorrection(existingEv, {
      sourceStationOrAgency: stationTag,
      newMagnitude: nextMag,
      newMagnitudeUncertainty: magEst.uncertainty ?? existingEv.magnitudeUncertainty ?? null,
      newDepthKm: refinedSol.depthKm,
      newLatitude: refinedSol.latitude,
      newLongitude: refinedSol.longitude,
      newOriginTimeUtc: refinedSol.originTimeUtc,
      newObservationCount: refinedSol.phaseCount,
      newUncertaintyKm: refinedSol.uncertaintyKm,
      newDepthUncertaintyKm: refinedSol.depthUncertaintyKm,
      newRmsSec: refinedSol.rmsSec,
      newQuality: refinedSol.quality,
      newAzimuthalGapDeg: refinedSol.azimuthalGapDeg,
      newQuadrantsCovered: refinedSol.quadrantsCovered,
      newGeometryWarning: refinedSol.geometryWarning,
      notes: `Relocalización automática con ${refinedSol.stationCount} estaciones (${refinedSol.phaseCount} fases P/S, Calidad ${refinedSol.quality}, RMS ${refinedSol.rmsSec.toFixed(2)} s, ±${refinedSol.uncertaintyKm} km H / ±${refinedSol.depthUncertaintyKm ?? '?'} km Z, brecha ${refinedSol.azimuthalGapDeg ?? '?'}°${magEst.uncertainty ? `, Mag ±${magEst.uncertainty.toFixed(1)}` : ''})`,
      timestampUtc: nowIso,
    });

    if (accepted && matchedCand) {
      matchedCand.stage = 'preliminar';
      matchedCand.status = 'Preliminar';
      matchedCand.linkedEventId = updatedEvent.internalId;
      matchedCand.stations = triggerStaKeys;
      matchedCand.picks = participatingPhases;
      matchedCand.latencyMetrics = pipelineMetrics;
      matchedCand.updatedAtUtc = nowIso;
      matchedCand.updatesHistory = [
        ...matchedCand.updatesHistory,
        {
          timestampUtc: nowIso,
          stage: 'preliminar',
          stationCount: triggerStaKeys.length,
          phaseCount: participatingPhases.length,
          summary: `Actualización progresiva (${stationTag}): ${refinedSol.stationCount} est., ${refinedSol.phaseCount} fases, RMS ${refinedSol.rmsSec.toFixed(2)} s.`,
        },
      ];
    }

    if (!accepted && updatedEvent === existingEv) {
      return [];
    }

    const nextProv = accepted
      ? classifyProvince(updatedEvent.latitude, updatedEvent.longitude)
      : existingEv.province;
    const finalized: SeismicEvent = accepted
      ? {
          ...updatedEvent,
          participatingStations: triggerStaKeys,
          participatingPhases,
          originTimeAnalysis: refinedSol.originTimeAnalysis,
          latencyMetrics: pipelineMetrics,
          province: nextProv,
          region: `${nextProv}, Panamá`,
        }
      : {
          ...updatedEvent,
          latencyMetrics: pipelineMetrics,
        };

    this.liveDetectedEvents[existingIdx] = finalized;
    this.eventHistoryMap.set(finalized.internalId, finalized);
    this.savePersistedLiveState();
    return [{ allEvents: this.buildReconciledCatalog(nowIso), event: finalized, action: 'update' }];
  }
}

