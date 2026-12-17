import type {
  ActivityLogEntry,
  AppNotification,
  AppSettings,
  SeismicEvent,
  SoundAssignmentKey,
  TestSimulationReport,
} from '../types/seismic';

const DB_NAME = 'quakepa_db';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'es',
  timezone: 'America/Panama',
  theme: 'dark',
  mapStyle: 'marino',
  borderTheme: 'azul',
  pollIntervalSec: 15,
  enabledSources: {
    usgs: true,
    emsc: true,
    geofon: true,
    igcup: true,
    earthscope_station: true,
    earthscope_seedlink: true,
  },
  minMagnitudeFilter: 0,
  maxDepthFilter: 300,
  regionFilter: 'Todas',
  mapLayers: {
    provinces: true,
    comarcas: true,
    relief: false,
    shakeMap: true,
    stations: true,
    epicenters: true,
    pWave: true,
    sWave: true,
    labels: true,
  },
  animationsEnabled: true,
  clusterMinStations: 2,
  vpKmS: 5.8,
  vsKmS: 3.35,
  waveSpeedMultiplier: 1.0,
  colors: {
    epicenter: '#ef4444',
    pWave: '#3b82f6',
    sWave: '#ef4444',
  },
  soundMasterEnabled: true,
  soundMasterVolume: 0.85,
  voiceSettings: {
    enabled: true,
    selectedVoiceId: 'gemini-kore',
    selectedStyle: 'Institucional',
    model: 'gemini-3.8-flash-lite-tts',
    volume: 0.9,
    rate: 1.0,
    pitch: 1.0,
    minIntervalSec: 4,
    repeatCount: 1,
    interruptLowerPriority: true,
    enabledCategories: {
      sismo_en_curso: true,
      nuevo_evento: true,
      correccion_sismo: true,
      sacudida_esperada: true,
      deteccion_automatica: true,
      localizacion_preliminar: true,
      actualizacion_localizacion: true,
      determinacion_magnitud: true,
      magnitud_revisada: true,
      asociacion_fases: false,
      relocalizacion: true,
      publicacion_institucional: true,
      cambio_sistema: false,
      estado_estacion: false,
      inicio_simulacion: true,
      fin_simulacion: true,
    },
  },
  notificationRules: {
    enabledCategories: {
      evento_nuevo: true,
      evento_actualizado: true,
      correccion_sismo: true,
      sacudida_esperada: true,
      magnitud_revisada: true,
      localizacion_actualizada: true,
      profundidad_actualizada: true,
      nueva_fase_asociada: true,
      nueva_localizacion_hipocentral: true,
      relocalizacion: true,
      cambio_estacion: true,
      error_conexion: true,
      error_procesamiento: true,
      inicio_simulacion: true,
      fin_simulacion: true,
    },
    durationMs: 6000,
    repeatSound: false,
    muted: false,
    minMagnitudeAlert: 2.0,
    dedupeWindowSec: 120,
  },
};

export interface StoredSoundPreference {
  id: string;
  enabled: boolean;
  volume: number;
  assignedTo: SoundAssignmentKey[];
}

export interface ImportedAudioRecord {
  id: string;
  name: string;
  filename: string;
  format: 'MP3' | 'WAV' | 'OGG';
  sizeBytes: number;
  durationSec: number | null;
  category: string;
  blob: Blob;
  enabled: boolean;
  volume: number;
  assignedTo: SoundAssignmentKey[];
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en este entorno'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('imported_sounds')) {
        db.createObjectStore('imported_sounds', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('simulations')) {
        db.createObjectStore('simulations', { keyPath: 'simulationId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const store = tx.objectStore('kv');
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      const store = tx.objectStore('kv');
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Graceful no-op if storage quota exceeded
  }
}

export const QuakeStorage = {
  async loadSettings(): Promise<AppSettings> {
    const saved = await idbGet<Partial<AppSettings>>('settings');
    if (!saved) return DEFAULT_SETTINGS;
    return {
      ...DEFAULT_SETTINGS,
      ...saved,
      enabledSources: { ...DEFAULT_SETTINGS.enabledSources, ...(saved.enabledSources || {}) },
      mapLayers: { ...DEFAULT_SETTINGS.mapLayers, ...(saved.mapLayers || {}) },
      colors: { ...DEFAULT_SETTINGS.colors, ...(saved.colors || {}) },
      voiceSettings: {
        ...DEFAULT_SETTINGS.voiceSettings,
        ...(saved.voiceSettings || {}),
        enabledCategories: {
          ...DEFAULT_SETTINGS.voiceSettings.enabledCategories,
          ...(saved.voiceSettings?.enabledCategories || {}),
        },
      },
      notificationRules: {
        ...DEFAULT_SETTINGS.notificationRules,
        ...(saved.notificationRules || {}),
        enabledCategories: {
          ...DEFAULT_SETTINGS.notificationRules.enabledCategories,
          ...(saved.notificationRules?.enabledCategories || {}),
        },
      },
    };
  },

  async saveSettings(settings: AppSettings): Promise<void> {
    await idbSet('settings', settings);
  },

  async loadCachedEvents(): Promise<SeismicEvent[]> {
    return (await idbGet<SeismicEvent[]>('catalog_cache')) || [];
  },

  async saveCachedEvents(events: SeismicEvent[]): Promise<void> {
    // Never persist simulated events into real catalog_cache
    const realOnly = events.filter((e) => !e.isSimulated && !e.isHistorical);
    await idbSet('catalog_cache', realOnly.slice(0, 300));
  },

  async loadActivityHistory(): Promise<ActivityLogEntry[]> {
    return (await idbGet<ActivityLogEntry[]>('activity_history')) || [];
  },

  async saveActivityHistory(entries: ActivityLogEntry[]): Promise<void> {
    await idbSet('activity_history', entries.slice(0, 600));
  },

  async loadNotifications(): Promise<AppNotification[]> {
    return (await idbGet<AppNotification[]>('notifications')) || [];
  },

  async saveNotifications(items: AppNotification[]): Promise<void> {
    // Keep real notifications isolated from transient simulation runs if persisted
    await idbSet('notifications', items.filter((n) => !n.isSimulated).slice(0, 200));
  },

  async loadSoundPreferences(): Promise<Record<string, StoredSoundPreference>> {
    return (await idbGet<Record<string, StoredSoundPreference>>('sound_preferences')) || {};
  },

  async saveSoundPreferences(prefs: Record<string, StoredSoundPreference>): Promise<void> {
    await idbSet('sound_preferences', prefs);
  },

  async loadDisabledVoices(): Promise<Record<string, boolean>> {
    return (await idbGet<Record<string, boolean>>('disabled_voices')) || {};
  },

  async saveDisabledVoices(map: Record<string, boolean>): Promise<void> {
    await idbSet('disabled_voices', map);
  },

  async loadImportedSounds(): Promise<ImportedAudioRecord[]> {
    try {
      const db = await openDb();
      return await new Promise<ImportedAudioRecord[]>((resolve, reject) => {
        const tx = db.transaction('imported_sounds', 'readonly');
        const req = tx.objectStore('imported_sounds').getAll();
        req.onsuccess = () => resolve((req.result as ImportedAudioRecord[]) || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  },

  async saveImportedSound(record: ImportedAudioRecord): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('imported_sounds', 'readwrite');
      const req = tx.objectStore('imported_sounds').put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  },

  async deleteImportedSound(id: string): Promise<void> {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('imported_sounds', 'readwrite');
      const req = tx.objectStore('imported_sounds').delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  },

  async loadSimulationReports(): Promise<TestSimulationReport[]> {
    try {
      const db = await openDb();
      return await new Promise<TestSimulationReport[]>((resolve, reject) => {
        const tx = db.transaction('simulations', 'readonly');
        const req = tx.objectStore('simulations').getAll();
        req.onsuccess = () => resolve((req.result as TestSimulationReport[]) || []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  },

  async saveSimulationReport(report: TestSimulationReport): Promise<void> {
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('simulations', 'readwrite');
        const req = tx.objectStore('simulations').put(report);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch {
      // ignore
    }
  },

  async clearAll(): Promise<void> {
    await Promise.all([
      idbSet('settings', DEFAULT_SETTINGS),
      idbSet('catalog_cache', []),
      idbSet('activity_history', []),
      idbSet('notifications', []),
      idbSet('sound_preferences', {}),
      idbSet('disabled_voices', {}),
    ]);
  },
};
