import type {
  AppSettings,
  SoundAsset,
  SoundAssignmentKey,
} from '../types/seismic.ts';

export const GLOBAL_CONFIG_VERSION = 2;

export interface StoredSoundPreferenceRecord {
  id: string;
  enabled: boolean;
  volume: number;
  assignedTo: SoundAssignmentKey[];
}

export interface GlobalConfigMetadata {
  appliedGlobalVersion: number;
  customizedPaths: string[];
  lastGlobalSyncUtc: string;
  lastPersonalChangeUtc: string | null;
}

export interface IscSoundSpec {
  filename: string;
  name: string;
  category: string;
  volume: number;
  enabled: boolean;
  suggestedAssignments: SoundAssignmentKey[];
}

/**
 * Official centralized ISC sound catalog and assignments configured as QuakePa global defaults.
 * Any user opening QuakePa for the first time receives these exact sound mappings automatically.
 */
export const GLOBAL_ISC_SOUND_CATALOG: IscSoundSpec[] = [
  {
    filename: '1_6ee5a6de.mp3',
    name: 'ISC Alerta Nivel 1',
    category: 'Alerta Escalonada',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['eventos_normales'],
  },
  {
    filename: '2_dfe2261d.mp3',
    name: 'ISC Alerta Nivel 2',
    category: 'Alerta Escalonada',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['sacudida_esperada'],
  },
  {
    filename: '3_5cfff0c9.mp3',
    name: 'ISC Alerta Nivel 3',
    category: 'Alerta Escalonada',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['pruebas'],
  },
  {
    filename: 'Coincidencia_peligrosa___5351be8a.mp3',
    name: 'ISC Coincidencia Peligrosa',
    category: 'Asociación Crítica',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mmi_significativo'],
  },
  {
    filename: 'coincidencia_riesgosa_94b0c224.mp3',
    name: 'ISC Coincidencia Riesgosa',
    category: 'Asociación Crítica',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['eventos_importantes'],
  },
  {
    filename: 'Global_e7c6e493.mp3',
    name: 'ISC Evento Global / Significativo',
    category: 'Eventos',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['cluster_activacion'],
  },
  {
    filename: 'Onda_P_c9ff8753.mp3',
    name: 'ISC Detección Onda P',
    category: 'Fases Sísmicas',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['deteccion_onda_p'],
  },
  {
    filename: 'Onda_S_851e4632.mp3',
    name: 'ISC Detección Onda S',
    category: 'Fases Sísmicas',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['correcciones'],
  },
  {
    filename: 'onda_P_y_S_detectadas__doble_check___0517235b.mp3',
    name: 'ISC Ondas P y S Detectadas (Doble Check)',
    category: 'Fases Sísmicas',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['deteccion_onda_s'],
  },
  {
    filename: 'Shindo_1_28763e90.mp3',
    name: 'ISC Intensidad / Shindo 1',
    category: 'Escala Intensidad',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: [],
  },
  {
    filename: 'Shindo_2_fe953499.mp3',
    name: 'ISC Intensidad / Shindo 2',
    category: 'Escala Intensidad',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mag_lt_3'],
  },
  {
    filename: 'shindo_3_25fdb6a7.mp3',
    name: 'ISC Intensidad / Shindo 3',
    category: 'Escala Intensidad',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mag_3_to_3_9'],
  },
  {
    filename: 'shindo_4_97085398.mp3',
    name: 'ISC Intensidad / Shindo 4',
    category: 'Escala Intensidad',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mag_4_to_4_9'],
  },
  {
    filename: 'Shindo_5_e933983a.mp3',
    name: 'ISC Intensidad / Shindo 5',
    category: 'Escala Intensidad',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mag_5_to_5_9'],
  },
  {
    filename: 'shindo_6__b9570915.mp3',
    name: 'ISC Intensidad / Shindo 6',
    category: 'Escala Intensidad',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mag_gte_6'],
  },
  {
    filename: 'MMI_Intenso_EPICENTRO_____V___2__278407ca.mp3',
    name: 'MMI Intenso (Epicentro ≥ V)',
    category: 'Intensidad MMI',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['mmi_intenso'],
  },
  {
    filename: 'REPRODUCCI_N_por_6_veces__1_minuto__si_el_evento_es_en_vivo_y_detectado_por_QuakePa_3__2__2__8b77d4bd.mp3',
    name: 'QP Live (En vivo QuakePa)',
    category: 'Detección QuakePa',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: ['qp_live'],
  },
  {
    filename: 'EEW_Tsunami_Warning_6e20b686.mp3',
    name: 'EEW Tsunami Warning',
    category: 'Personalización / EEW',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: [],
  },
  {
    filename: 'EEW_75cf4113.mp3',
    name: 'EEW (Alerta Sísmica)',
    category: 'Personalización / EEW',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: [],
  },
  {
    filename: 'Jishin_Desu_fc53874c.mp3',
    name: 'Jishin Desu (Earthquake)',
    category: 'Personalización / EEW',
    volume: 0.85,
    enabled: true,
    suggestedAssignments: [],
  },
];

/**
 * Official centralized QuakePa Global Default Settings.
 * Used for every first-time visitor on any browser/device.
 */
export const GLOBAL_DEFAULT_SETTINGS: AppSettings = {
  language: 'es',
  timezone: 'America/Panama',
  theme: 'dark',
  mapStyle: 'satelite',
  borderTheme: 'blanco',
  pollIntervalSec: 60,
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
    relief: true,
    shakeMap: true,
    stations: true,
    epicenters: true,
    pWave: true,
    sWave: true,
    labels: true,
  },
  animationsEnabled: true,
  cinematicModeEnabled: true,
  clusterMinStations: 3,
  staLtaTriggerRatio: 7.0,
  vpKmS: 5.8,
  vsKmS: 3.5,
  waveSpeedMultiplier: 1.0,
  colors: {
    epicenter: '#ef4444',
    pWave: '#3b82f6',
    sWave: '#ef4444',
    clusterBox: '#22ff66',
  },
  soundMasterEnabled: true,
  soundMasterVolume: 1.0,
  voiceSettings: {
    enabled: true,
    selectedVoiceId: 'gemini-charon',
    selectedStyle: 'Institucional',
    model: 'gemini-3.8-flash-lite-tts',
    volume: 1.0,
    rate: 1.2,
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
      asociacion_fases: true,
      relocalizacion: true,
      publicacion_institucional: true,
      cambio_sistema: true,
      estado_estacion: true,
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
    repeatSound: true,
    muted: false,
    minMagnitudeAlert: 0,
    dedupeWindowSec: 0,
  },
  earlyWarningLocation: {
    province: 'Panamá',
    cabecera: 'Ciudad de Panamá',
  },
  institutionalPrelimFilter: {
    enabled: true,
    minMagnitude: 4.5,
  },
  hiddenStationIds: [],
  christmasEditionEnabled: true,
};

export const GLOBAL_DEFAULT_DISABLED_VOICES: Record<string, boolean> = {};

export function cloneValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function buildGlobalDefaultSoundPreferences(
  catalog: IscSoundSpec[] = GLOBAL_ISC_SOUND_CATALOG
): Record<string, StoredSoundPreferenceRecord> {
  const prefs: Record<string, StoredSoundPreferenceRecord> = {};
  for (const spec of catalog) {
    const id = `isc-${spec.filename}`;
    prefs[id] = {
      id,
      enabled: spec.enabled,
      volume: spec.volume,
      assignedTo: [...spec.suggestedAssignments],
    };
  }
  return prefs;
}

export function applySoundPreferencesToAssets(
  assets: SoundAsset[],
  prefs: Record<string, StoredSoundPreferenceRecord>
): SoundAsset[] {
  return assets.map((asset) => {
    const pref = prefs[asset.id];
    if (!pref) return asset;
    return {
      ...asset,
      enabled: pref.enabled,
      volume: pref.volume,
      assignedTo: [...pref.assignedTo],
    };
  });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Merges a global defaults tree with saved personal preferences strictly additively:
 * - Every value already saved in `saved` ALWAYS wins (user edits are never overwritten).
 * - Only keys missing from `saved` (either fresh install or newly introduced keys in a global config version bump)
 *   are filled from `defaults`.
 */
export function mergeAdditiveDefaults<T extends object>(
  defaults: T,
  saved: Partial<T> | Record<string, unknown> | null | undefined
): T {
  if (!saved || !isPlainObject(saved)) {
    return cloneValue(defaults);
  }
  const result: Record<string, unknown> = { ...cloneValue(saved) };
  for (const [key, defVal] of Object.entries(defaults as Record<string, unknown>)) {
    const savedVal = (saved as Record<string, unknown>)[key];
    if (savedVal === undefined) {
      result[key] = cloneValue(defVal);
    } else if (isPlainObject(defVal) && isPlainObject(savedVal)) {
      result[key] = mergeAdditiveDefaults(defVal, savedVal);
    } else {
      result[key] = cloneValue(savedVal);
    }
  }
  return result as T;
}

/**
 * Flattens top-level/sub-key differences between an AppSettings object and Global Defaults
 * so personal customizations can be inspected or preserved transparently.
 */
export function listCustomizedSettingPaths(
  current: AppSettings,
  globalDefaults: AppSettings = GLOBAL_DEFAULT_SETTINGS
): string[] {
  const diffPaths: string[] = [];

  const walk = (curObj: unknown, defObj: unknown, prefix: string) => {
    if (!isPlainObject(curObj) || !isPlainObject(defObj)) {
      if (JSON.stringify(curObj) !== JSON.stringify(defObj)) {
        diffPaths.push(prefix);
      }
      return;
    }
    const keys = new Set([...Object.keys(defObj), ...Object.keys(curObj)]);
    for (const k of keys) {
      const nextPrefix = prefix ? `${prefix}.${k}` : k;
      walk(curObj[k], defObj[k], nextPrefix);
    }
  };

  walk(current, globalDefaults, '');
  return diffPaths.sort();
}

export interface ResolveSettingsInput<T extends object = AppSettings> {
  savedSettings: Partial<T> | null;
  savedMeta: GlobalConfigMetadata | null;
  globalDefaults?: T;
  globalVersion?: number;
  nowUtc?: string;
}

export interface ResolveSettingsOutput<T extends object = AppSettings> {
  settings: T;
  meta: GlobalConfigMetadata;
  isFirstVisit: boolean;
  migratedNewVersion: boolean;
  shouldPersist: boolean;
}

/**
 * Resolves the active configuration separating Global Defaults from Personal Settings:
 * 1. First visit (`savedSettings === null`): returns official Global Defaults and marks appliedGlobalVersion.
 * 2. Return visit (`savedSettings !== null`): strictly preserves all personal choices and only adds
 *    newly introduced keys if `globalVersion` increased (`migratedNewVersion: true`).
 */
export function resolveClientConfiguration<T extends object = AppSettings>(
  input: ResolveSettingsInput<T>
): ResolveSettingsOutput<T> {
  const globalDefaults = (input.globalDefaults ?? GLOBAL_DEFAULT_SETTINGS) as T;
  const globalVersion = input.globalVersion ?? GLOBAL_CONFIG_VERSION;
  const nowUtc = input.nowUtc ?? new Date().toISOString();

  if (!input.savedSettings) {
    const initialized = cloneValue(globalDefaults);
    return {
      settings: initialized,
      meta: {
        appliedGlobalVersion: globalVersion,
        customizedPaths: [],
        lastGlobalSyncUtc: nowUtc,
        lastPersonalChangeUtc: null,
      },
      isFirstVisit: true,
      migratedNewVersion: false,
      shouldPersist: true,
    };
  }

  const merged = mergeAdditiveDefaults(globalDefaults, input.savedSettings);
  const prevVersion = input.savedMeta?.appliedGlobalVersion ?? 0;
  const migratedNewVersion = prevVersion < globalVersion;
  const customizedPaths =
    isPlainObject(merged) && isPlainObject(globalDefaults)
      ? listCustomizedSettingPaths(
          merged as unknown as AppSettings,
          globalDefaults as unknown as AppSettings
        )
      : input.savedMeta?.customizedPaths ?? [];

  return {
    settings: merged,
    meta: {
      appliedGlobalVersion: Math.max(prevVersion, globalVersion),
      customizedPaths,
      lastGlobalSyncUtc: migratedNewVersion ? nowUtc : input.savedMeta?.lastGlobalSyncUtc ?? nowUtc,
      lastPersonalChangeUtc: input.savedMeta?.lastPersonalChangeUtc ?? null,
    },
    isFirstVisit: false,
    migratedNewVersion,
    shouldPersist: !input.savedMeta || migratedNewVersion,
  };
}

export function resolveClientSoundPreferences(input: {
  savedSoundPrefs: Record<string, StoredSoundPreferenceRecord> | null;
  globalSoundDefaults?: Record<string, StoredSoundPreferenceRecord>;
}): {
  soundPrefs: Record<string, StoredSoundPreferenceRecord>;
  isFirstVisit: boolean;
  addedNewKeys: boolean;
} {
  const globalSoundDefaults =
    input.globalSoundDefaults ?? buildGlobalDefaultSoundPreferences();

  if (!input.savedSoundPrefs) {
    return {
      soundPrefs: cloneValue(globalSoundDefaults),
      isFirstVisit: true,
      addedNewKeys: false,
    };
  }

  const next: Record<string, StoredSoundPreferenceRecord> = cloneValue(input.savedSoundPrefs);
  let addedNewKeys = false;
  for (const [id, defPref] of Object.entries(globalSoundDefaults)) {
    if (!next[id]) {
      next[id] = cloneValue(defPref);
      addedNewKeys = true;
    }
  }

  return {
    soundPrefs: next,
    isFirstVisit: false,
    addedNewKeys,
  };
}

export interface GlobalConfigBundle {
  configVersion: number;
  settings: AppSettings;
  soundPreferences: Record<string, StoredSoundPreferenceRecord>;
  disabledVoices: Record<string, boolean>;
}

export function getOfficialGlobalConfigBundle(): GlobalConfigBundle {
  return {
    configVersion: GLOBAL_CONFIG_VERSION,
    settings: cloneValue(GLOBAL_DEFAULT_SETTINGS),
    soundPreferences: buildGlobalDefaultSoundPreferences(),
    disabledVoices: cloneValue(GLOBAL_DEFAULT_DISABLED_VOICES),
  };
}
