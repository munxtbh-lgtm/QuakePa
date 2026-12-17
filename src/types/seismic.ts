export type DataClassification =
  | 'observado'
  | 'publicado_institucional'
  | 'calculado'
  | 'estimado'
  | 'aproximado'
  | 'historico'
  | 'simulado';

export type MagnitudeType =
  | 'Mw'
  | 'Mww'
  | 'ML'
  | 'mb'
  | 'Ms'
  | 'md'
  | 'm'
  | 'desconocido';

export type RevisionStatus =
  | 'Evento detectado'
  | 'Fases detectadas'
  | 'Fases picadas'
  | 'Fases asociadas'
  | 'Localización hipocentral preliminar'
  | 'Localización hipocentral actualizada'
  | 'Magnitud preliminar'
  | 'Magnitud revisada'
  | 'Evento relocalizado'
  | 'Evento publicado por fuente institucional';

export interface EventRevision {
  version: number;
  timestampUtc: string;
  source: string;
  latitude: number;
  longitude: number;
  depthKm: number | null;
  magnitude: number | null;
  magnitudeType: MagnitudeType;
  status: RevisionStatus;
  notes: string;
  classification: DataClassification;
}

export interface PossibleMatch {
  eventId: string;
  source: string;
  externalId: string;
  distanceKm: number;
  originDiffSec: number;
  magDiff: number | null;
}

export interface MmiZoneEstimate {
  region: string;
  province: string;
  centroidLat: number;
  centroidLon: number;
  distanceKm: number;
  pgaG: number;
  pgvCmS: number;
  mmi: number;
  roman: string;
  perceivedLevel: string;
  color: string;
  source: 'usgs_shakemap' | 'gmpe_gmice';
}

export interface EventCorrection {
  correctionNumber: number;
  label: string;
  timestampUtc: string;
  sourceStationOrAgency: string;
  previousMag: number | null;
  newMag: number | null;
  deltaMag: number | null;
  previousDepthKm: number | null;
  newDepthKm: number | null;
  deltaDepthKm: number | null;
  deltaEpicenterKm: number;
  affectedZoneMmi: string;
  summary: string;
}

export interface SeismicEvent {
  internalId: string;
  externalId: string;
  source: string;
  sourceCatalog: string;
  originTimeUtc: string;
  receivedTimeUtc: string;
  publishedTimeUtc?: string;
  latitude: number;
  longitude: number;
  depthKm: number | null;
  magnitude: number | null;
  magnitudeType: MagnitudeType;
  region: string;
  province: string;
  eventType: string;
  status: RevisionStatus;
  rawStatus?: string;
  classification: DataClassification;
  observationCount: number | null;
  uncertaintyKm?: number | null;
  possibleMatches?: PossibleMatch[];
  revisions: EventRevision[];
  corrections?: EventCorrection[];
  mmiMap?: MmiZoneEstimate[];
  shakeMapOrigin?: 'USGS ShakeMap' | 'Calculado (GMPE + GMICE)';
  isSimulated?: boolean;
  simulationId?: string;
  isHistorical?: boolean;
  historicalNotes?: string;
  officialUrl?: string;
}

export type StationAvailabilityStatus =
  | 'transmision_confirmada'
  | 'retrasada'
  | 'no_disponible'
  | 'desconocido';

export type StationLifecycleCategory =
  | 'registrada'
  | 'metadatos_disponibles'
  | 'historica'
  | 'tiempo_real_confirmada'
  | 'retrasada'
  | 'desconocido'
  | 'indisponible';

export interface SeismicStation {
  id: string;
  network: string;
  code: string;
  name: string;
  latitude: number;
  longitude: number;
  elevationM: number | null;
  institution: string;
  locality: string;
  province: string;
  startDate: string | null;
  endDate: string | null;
  channels: string[];
  sensorType: string | null;
  metadataAvailable: boolean;
  historicalDataAvailable: boolean;
  realtimeDataAvailable: boolean | null;
  availabilityStatus: StationAvailabilityStatus;
  lifecycleCategory: StationLifecycleCategory;
  lastCheckUtc: string | null;
  infoSource: string;
  statusReason: string;
}

export interface NetworkRegistryEntry {
  code: string;
  name: string;
  institution: string;
  doi: string | null;
  startDate: string;
  endDate: string | null;
  fdsnStationUrl: string | null;
  dataselectUrl: string | null;
  seedlinkHost: string | null;
  publicCoordinatesAvailable: boolean;
  notes: string;
}

export type DataSourceStatus =
  | 'conectada'
  | 'degradada'
  | 'desconectada'
  | 'solo_referencia';

export interface DataSourceInfo {
  id: string;
  name: string;
  serviceType: string;
  officialUrl: string;
  endpoint: string;
  dataProvided: string;
  pollIntervalSec: number;
  limitations: string;
  status: DataSourceStatus;
  lastSuccessUtc: string | null;
  lastAttemptUtc: string | null;
  lastError: string | null;
  eventCount: number;
  enabled: boolean;
}

export interface DetectionResult {
  id: string;
  detectedAtUtc: string;
  network: string;
  station: string;
  channel: string;
  method: 'STA/LTA' | 'Umbral RMS' | 'Envolvente Energética' | 'Simulación';
  parameters: string;
  staLtaRatio: number;
  quality: 'Alta' | 'Media' | 'Baja';
  dataSource: 'FDSN Dataselect (MiniSEED)' | 'SeedLink RingServer' | 'Simulación';
  isSimulated?: boolean;
}

export interface PhasePick {
  id: string;
  station: string;
  network: string;
  channel: string;
  arrivalTimeUtc: string;
  phaseType: 'P' | 'S';
  quality: 'Impulsiva (i)' | 'Emergente (e)' | 'Estimada';
  uncertaintySec: number;
  method: string;
  snr?: number;
  isSimulated?: boolean;
}

export interface PhaseAssociationResult {
  id: string;
  picks: PhasePick[];
  stationCount: number;
  residualRmsSec: number;
  velocityModel: string;
  compatible: boolean;
  uncertaintyNote: string;
  timestampUtc: string;
}

export interface HypocenterSolution {
  version: number;
  timestampUtc: string;
  originTimeUtc: string;
  latitude: number;
  longitude: number;
  depthKm: number;
  stationCount: number;
  phaseCount: number;
  velocityModel: string;
  method: string;
  uncertaintyKm: number;
  rmsSec: number;
  quality: 'A' | 'B' | 'C' | 'D' | 'Insuficiente';
  status: RevisionStatus;
  classification: DataClassification;
  deltaFromPreviousKm?: number;
  deltaDepthKm?: number;
  incorporatedObservations?: number;
}

export interface MagnitudeEstimate {
  magnitude: number | null;
  magnitudeType: MagnitudeType;
  method: string;
  dataUsed: string;
  stationCount: number;
  uncertainty: number | null;
  reliable: boolean;
  note: string;
  classification: DataClassification;
}

export type NotificationCategory =
  | 'evento_nuevo'
  | 'evento_actualizado'
  | 'correccion_sismo'
  | 'sacudida_esperada'
  | 'magnitud_revisada'
  | 'localizacion_actualizada'
  | 'profundidad_actualizada'
  | 'nueva_fase_asociada'
  | 'nueva_localizacion_hipocentral'
  | 'relocalizacion'
  | 'cambio_estacion'
  | 'error_conexion'
  | 'error_procesamiento'
  | 'inicio_simulacion'
  | 'fin_simulacion';

export type PriorityLevel = 1 | 2 | 3 | 4 | 5;

export interface AppNotification {
  id: string;
  timestampUtc: string;
  type: NotificationCategory;
  priority: PriorityLevel;
  relatedEventId?: string;
  source: string;
  description: string;
  read: boolean;
  isSimulated?: boolean;
  simulationId?: string;
}

export type SoundAssignmentKey =
  | 'mag_lt_3'
  | 'mag_3_to_3_9'
  | 'mag_4_to_4_9'
  | 'mag_5_to_5_9'
  | 'mag_gte_6'
  | 'correcciones'
  | 'deteccion_onda_p'
  | 'deteccion_onda_s'
  | 'mmi_significativo'
  | 'sacudida_esperada'
  | 'eventos_normales'
  | 'eventos_importantes'
  | 'actualizaciones'
  | 'mensajes_sistema'
  | 'pruebas'
  | 'errores_conexion'
  | 'cluster_activacion';

export interface SoundAsset {
  id: string;
  name: string;
  filename: string;
  url: string;
  format: 'MP3' | 'WAV' | 'OGG';
  sizeBytes: number;
  durationSec: number | null;
  category: string;
  origin: 'ISC (Instituto de Sismología de Caimitillo)' | 'Importado por usuario';
  enabled: boolean;
  volume: number;
  assignedTo: SoundAssignmentKey[];
}

export type VoiceProvider = 'gemini_tts' | 'web_speech';

export interface VoiceProfile {
  id: string;
  name: string;
  provider: VoiceProvider;
  geminiVoiceName?: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  language: string;
  description: string;
  styles: string[];
  available: boolean;
  unavailableReason?: string;
  enabled: boolean;
}

export type AnnouncementEventType =
  | 'sismo_en_curso'
  | 'nuevo_evento'
  | 'correccion_sismo'
  | 'sacudida_esperada'
  | 'deteccion_automatica'
  | 'localizacion_preliminar'
  | 'actualizacion_localizacion'
  | 'determinacion_magnitud'
  | 'magnitud_revisada'
  | 'asociacion_fases'
  | 'relocalizacion'
  | 'publicacion_institucional'
  | 'cambio_sistema'
  | 'estado_estacion'
  | 'inicio_simulacion'
  | 'fin_simulacion';

export interface VoiceAnnouncementItem {
  id: string;
  dedupeKey: string;
  eventType: AnnouncementEventType;
  priority: PriorityLevel;
  text: string;
  timestampUtc: string;
  status: 'en_cola' | 'reproduciendo' | 'completado' | 'cancelado' | 'omitido' | 'error';
  voiceId: string;
  providerUsed?: VoiceProvider;
  errorMessage?: string;
  isSimulated?: boolean;
}

export type ActivityCategory =
  | 'fuentes'
  | 'eventos'
  | 'procesamiento'
  | 'notificaciones'
  | 'voz'
  | 'sonidos'
  | 'errores'
  | 'simulacion'
  | 'configuracion';

export interface ActivityLogEntry {
  id: string;
  timestampUtc: string;
  category: ActivityCategory;
  relatedEventId?: string;
  message: string;
  detail?: string;
  level: 'info' | 'success' | 'warning' | 'error';
}

export interface TestSimulationParams {
  latitude: number;
  longitude: number;
  magnitude: number;
  magnitudeType: MagnitudeType;
  depthKm: number;
  originTimeUtc: string;
  stationCount: number;
  stationDistribution: 'nacional' | 'regional_cercana' | 'dispersa';
  observationQuality: 'alta' | 'media' | 'baja';
  receptionDelaySec: number;
  vpKmS: number;
  vsKmS: number;
  initialUncertaintyKm: number;
  observationCount: number;
  playbackSpeed: number;
}

export interface TestSimulationReport {
  simulationId: string;
  startedAtUtc: string;
  finishedAtUtc: string;
  executedSteps: string[];
  succeededFunctions: string[];
  notificationsGenerated: number;
  soundsPlayed: string[];
  announcementsMade: number;
  simulatedResponseTimeSec: number;
  modifiedDatasets: string[];
  errors: string[];
  pendingFunctions: string[];
  limitations: string[];
}

export type NavSectionId =
  | 'operations'
  | 'catalog'
  | 'stations'
  | 'processing'
  | 'statistics'
  | 'test_mode'
  | 'historical'
  | 'history'
  | 'notifications'
  | 'sounds'
  | 'voices'
  | 'settings';

export type ModuleMaturityCode = 'A' | 'B' | 'C' | 'D' | 'E';

export type MapStyleId = 'marino' | 'negro' | 'gris' | 'blanco' | 'satelite';
export type MapBorderTheme = 'azul' | 'blanco' | 'negro';

export interface AppSettings {
  language: 'es';
  timezone: 'America/Panama';
  theme: 'dark' | 'high_contrast';
  mapStyle: MapStyleId;
  borderTheme: MapBorderTheme;
  pollIntervalSec: number;
  enabledSources: Record<string, boolean>;
  minMagnitudeFilter: number;
  maxDepthFilter: number;
  regionFilter: string;
  mapLayers: {
    provinces: boolean;
    comarcas: boolean;
    relief: boolean;
    shakeMap: boolean;
    stations: boolean;
    epicenters: boolean;
    pWave: boolean;
    sWave: boolean;
    labels: boolean;
  };
  animationsEnabled: boolean;
  clusterMinStations: number;
  vpKmS: number;
  vsKmS: number;
  waveSpeedMultiplier: number;
  colors: {
    epicenter: string;
    pWave: string;
    sWave: string;
  };
  soundMasterEnabled: boolean;
  soundMasterVolume: number;
  voiceSettings: {
    enabled: boolean;
    selectedVoiceId: string;
    selectedStyle: string;
    model: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
    volume: number;
    rate: number;
    pitch: number;
    minIntervalSec: number;
    repeatCount: number;
    interruptLowerPriority: boolean;
    enabledCategories: Record<AnnouncementEventType, boolean>;
  };
  notificationRules: {
    enabledCategories: Record<NotificationCategory, boolean>;
    durationMs: number;
    repeatSound: boolean;
    muted: boolean;
    minMagnitudeAlert: number;
    dedupeWindowSec: number;
  };
}
