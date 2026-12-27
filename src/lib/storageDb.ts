import {
  buildGlobalDefaultSoundPreferences,
  cloneValue,
  GLOBAL_CONFIG_VERSION,
  GLOBAL_DEFAULT_DISABLED_VOICES,
  GLOBAL_DEFAULT_SETTINGS,
  listCustomizedSettingPaths,
  resolveClientConfiguration,
  resolveClientSoundPreferences,
  type GlobalConfigMetadata,
  type StoredSoundPreferenceRecord,
} from './globalConfig.ts';
import type {
  ActivityLogEntry,
  AppNotification,
  AppSettings,
  EpicenterRelocationRecord,
  SeismicEvent,
  SoundAssignmentKey,
  TestSimulationReport,
} from '../types/seismic.ts';

const DB_NAME = 'quakepa_db';
const DB_VERSION = 1;

export { GLOBAL_CONFIG_VERSION };
export const DEFAULT_SETTINGS: AppSettings = GLOBAL_DEFAULT_SETTINGS;

export type StoredSoundPreference = StoredSoundPreferenceRecord;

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
  async loadConfigMeta(): Promise<GlobalConfigMetadata | null> {
    return await idbGet<GlobalConfigMetadata>('config_meta');
  },

  async loadSettings(remoteGlobal?: {
    settings?: AppSettings;
    configVersion?: number;
  }): Promise<AppSettings> {
    const [saved, savedMeta] = await Promise.all([
      idbGet<Partial<AppSettings>>('settings'),
      idbGet<GlobalConfigMetadata>('config_meta'),
    ]);
    const globalDefaults = remoteGlobal?.settings ?? GLOBAL_DEFAULT_SETTINGS;
    const globalVersion = remoteGlobal?.configVersion ?? GLOBAL_CONFIG_VERSION;
    const resolved = resolveClientConfiguration<AppSettings>({
      savedSettings: saved,
      savedMeta,
      globalDefaults,
      globalVersion,
    });
    if (resolved.shouldPersist) {
      await Promise.all([
        idbSet('settings', resolved.settings),
        idbSet('config_meta', resolved.meta),
      ]);
    }
    return resolved.settings;
  },

  async saveSettings(settings: AppSettings): Promise<GlobalConfigMetadata> {
    const existingMeta = await idbGet<GlobalConfigMetadata>('config_meta');
    const nowUtc = new Date().toISOString();
    const nextMeta: GlobalConfigMetadata = {
      appliedGlobalVersion: existingMeta?.appliedGlobalVersion ?? GLOBAL_CONFIG_VERSION,
      customizedPaths: listCustomizedSettingPaths(settings, GLOBAL_DEFAULT_SETTINGS),
      lastGlobalSyncUtc: existingMeta?.lastGlobalSyncUtc ?? nowUtc,
      lastPersonalChangeUtc: nowUtc,
    };
    await Promise.all([idbSet('settings', settings), idbSet('config_meta', nextMeta)]);
    return nextMeta;
  },

  async loadCachedEvents(): Promise<SeismicEvent[]> {
    return (await idbGet<SeismicEvent[]>('catalog_cache')) || [];
  },

  async saveCachedEvents(events: SeismicEvent[]): Promise<void> {
    // Never persist simulated events into real catalog_cache; always preserve qp-live-* events
    const realOnly = events.filter((e) => !e.isSimulated && !e.isHistorical);
    const liveOnly = realOnly.filter((e) => e.internalId.startsWith('qp-live-')).slice(0, 150);
    const liveIds = new Set(liveOnly.map((e) => e.internalId));
    const others = realOnly.filter((e) => !liveIds.has(e.internalId));
    const merged = [...liveOnly, ...others].slice(0, Math.max(300, liveOnly.length));
    await idbSet('catalog_cache', merged);
  },

  async loadRelocationHistories(): Promise<Record<string, EpicenterRelocationRecord[]>> {
    return (await idbGet<Record<string, EpicenterRelocationRecord[]>>('relocation_histories')) || {};
  },

  async saveRelocationHistories(
    events: SeismicEvent[],
    existingMap: Record<string, EpicenterRelocationRecord[]> = {}
  ): Promise<Record<string, EpicenterRelocationRecord[]>> {
    const nextMap: Record<string, EpicenterRelocationRecord[]> = { ...existingMap };
    for (const ev of events) {
      if (ev.isSimulated || ev.isHistorical) continue;
      if (ev.relocationHistory && ev.relocationHistory.length > 0) {
        nextMap[ev.internalId] = ev.relocationHistory;
      }
    }
    // Keep most recent 400 keys bounded
    const entries = Object.entries(nextMap);
    const bounded = entries.length > 400 ? Object.fromEntries(entries.slice(-400)) : nextMap;
    await idbSet('relocation_histories', bounded);
    return bounded;
  },

  async loadActivityHistory(): Promise<ActivityLogEntry[]> {
    return (await idbGet<ActivityLogEntry[]>('activity_history')) || [];
  },

  async saveActivityHistory(entries: ActivityLogEntry[]): Promise<void> {
    await idbSet('activity_history', entries.slice(0, 600));
  },

  async loadNotifications(): Promise<AppNotification[]> {
    const items = (await idbGet<AppNotification[]>('notifications')) || [];
    return items.filter((n) => !n.isSimulated);
  },

  async saveNotifications(items: AppNotification[]): Promise<void> {
    // Keep real notifications completely isolated from simulated test runs
    await idbSet('notifications', items.filter((n) => !n.isSimulated).slice(0, 200));
  },

  async loadNotifiedEventKeys(): Promise<string[]> {
    return (await idbGet<string[]>('notified_event_keys')) || [];
  },

  async saveNotifiedEventKeys(keys: string[]): Promise<void> {
    await idbSet('notified_event_keys', keys.slice(-600));
  },

  async loadSoundPreferences(
    remoteGlobalSoundPrefs?: Record<string, StoredSoundPreference>
  ): Promise<Record<string, StoredSoundPreference>> {
    const saved = await idbGet<Record<string, StoredSoundPreference>>('sound_preferences');
    const resolved = resolveClientSoundPreferences({
      savedSoundPrefs: saved,
      globalSoundDefaults: remoteGlobalSoundPrefs ?? buildGlobalDefaultSoundPreferences(),
    });
    if (resolved.isFirstVisit || resolved.addedNewKeys) {
      await idbSet('sound_preferences', resolved.soundPrefs);
    }
    return resolved.soundPrefs;
  },

  async saveSoundPreferences(prefs: Record<string, StoredSoundPreference>): Promise<void> {
    await idbSet('sound_preferences', prefs);
  },

  async loadDisabledVoices(): Promise<Record<string, boolean>> {
    const saved = await idbGet<Record<string, boolean>>('disabled_voices');
    if (saved) return saved;
    const initial = cloneValue(GLOBAL_DEFAULT_DISABLED_VOICES);
    await idbSet('disabled_voices', initial);
    return initial;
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

  async resetPreferencesToGlobalDefaults(): Promise<{
    settings: AppSettings;
    soundPrefs: Record<string, StoredSoundPreference>;
    disabledVoices: Record<string, boolean>;
    meta: GlobalConfigMetadata;
  }> {
    const settings = cloneValue(GLOBAL_DEFAULT_SETTINGS);
    const soundPrefs = buildGlobalDefaultSoundPreferences();
    const disabledVoices = cloneValue(GLOBAL_DEFAULT_DISABLED_VOICES);
    const meta: GlobalConfigMetadata = {
      appliedGlobalVersion: GLOBAL_CONFIG_VERSION,
      customizedPaths: [],
      lastGlobalSyncUtc: new Date().toISOString(),
      lastPersonalChangeUtc: null,
    };
    await Promise.all([
      idbSet('settings', settings),
      idbSet('sound_preferences', soundPrefs),
      idbSet('disabled_voices', disabledVoices),
      idbSet('config_meta', meta),
    ]);
    return { settings, soundPrefs, disabledVoices, meta };
  },

  async clearAll(): Promise<void> {
    const defaults = buildGlobalDefaultSoundPreferences();
    const nowUtc = new Date().toISOString();
    await Promise.all([
      idbSet('settings', cloneValue(GLOBAL_DEFAULT_SETTINGS)),
      idbSet('catalog_cache', []),
      idbSet('relocation_histories', {}),
      idbSet('activity_history', []),
      idbSet('notifications', []),
      idbSet('sound_preferences', defaults),
      idbSet('disabled_voices', cloneValue(GLOBAL_DEFAULT_DISABLED_VOICES)),
      idbSet('config_meta', {
        appliedGlobalVersion: GLOBAL_CONFIG_VERSION,
        customizedPaths: [],
        lastGlobalSyncUtc: nowUtc,
        lastPersonalChangeUtc: null,
      } satisfies GlobalConfigMetadata),
    ]);
  },
};
