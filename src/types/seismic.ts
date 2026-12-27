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
  | 'Evento publicado por fuente institucional'
  | 'Evento revisado por fuente institucional'
  | 'Evento descartado automáticamente'
  | 'Evento descartado manualmente';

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
  magnitude?: number | null;
  magnitudeType?: MagnitudeType;
  status?: RevisionStatus;
  originTimeUtc?: string;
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
  rmsSec?: number | null;
  quality?: 'A' | 'B' | 'C' | 'D' | 'Insuficiente';
  azimuthalGapDeg?: number | null;
  depthUncertaintyKm?: number | null;
}

export interface ParticipatingPhaseRecord {
  network: string;
  station: string;
  channel: string;
  phaseType: 'P' | 'S';
  arrivalTimeUtc: string;
  uncertaintySec: number;
  snr?: number;
}

export type OriginTimeMethodId =
  | 'inversion_minimos_cuadrados'
  | 'promedio_ponderado'
  | 'calculo_individual';

export interface OriginTimeStationResidual {
  stationId: string;
  network: string;
  station: string;
  channel: string;
  phaseType: 'P' | 'S';
  arrivalTimeUtc: string;
  packetArrivalUtc?: string | null;
  distanceKm: number;
  travelTimeSec: number;
  individualOriginUtc: string;
  residualSec: number;
  weight: number;
}

export interface OriginTimeAnalysis {
  method: OriginTimeMethodId;
  methodLabel: string;
  confirmed: boolean;
  insufficientDataReason?: string | null;
  initialWeightedOriginUtc: string;
  refinedOriginUtc: string;
  rmsResidualSec: number;
  iterations: number;
  uniformWeightsUsed: boolean;
  velocityModelLabel: string;
  stationCount: number;
  phaseCount: number;
  pPhaseCount: number;
  sPhaseCount: number;
  stationResiduals: OriginTimeStationResidual[];
}

export type RelocationValidationState = 'valida' | 'descartada';

export interface EpicenterRelocationRecord {
  relocationNumber: number | null;
  latitude: number;
  longitude: number;
  timestampUtc: string;
  magnitude: number | null;
  magnitudeType?: MagnitudeType;
  depthKm: number | null;
  solutionId: string;
  validationState: RelocationValidationState;
  nextSolutionId: string | null;
  nextLatitude?: number;
  nextLongitude?: number;
  displacementKm?: number;
  rejectionReason?: string;
  source?: string;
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
  magnitudeUncertainty?: number | null;
  region: string;
  province: string;
  eventType: string;
  status: RevisionStatus;
  rawStatus?: string;
  isInstitutionalPreliminary?: boolean;
  classification: DataClassification;
  observationCount: number | null;
  uncertaintyKm?: number | null;
  depthUncertaintyKm?: number | null;
  rmsSec?: number | null;
  quality?: 'A' | 'B' | 'C' | 'D' | 'Insuficiente';
  azimuthalGapDeg?: number | null;
  quadrantsCovered?: number | null;
  geometryWarning?: string | null;
  participatingStations?: string[];
  participatingPhases?: ParticipatingPhaseRecord[];
  originTimeAnalysis?: OriginTimeAnalysis;
  reconciledFromId?: string;
  supersededIds?: string[];
  quakePaPreliminary?: {
    internalId: string;
    originTimeUtc: string;
    receivedTimeUtc: string;
    latitude: number;
    longitude: number;
    depthKm: number | null;
    magnitude: number | null;
    magnitudeType: MagnitudeType;
    stationCount: number;
    phaseCount: number;
    rmsSec: number | null;
    uncertaintyKm: number | null;
    quality: 'A' | 'B' | 'C' | 'D' | 'Insuficiente';
    province: string;
    participatingStations: string[];
  };
  possibleMatches?: PossibleMatch[];
  revisions: EventRevision[];
  corrections?: EventCorrection[];
  relocationHistory?: EpicenterRelocationRecord[];
  mmiMap?: MmiZoneEstimate[];
  shakeMapOrigin?: 'USGS ShakeMap' | 'Calculado (GMPE + GMICE)';
  latencyMetrics?: PipelineLatencyMetrics;
  isSimulated?: boolean;
  simulationId?: string;
  isHistorical?: boolean;
  historicalNotes?: string;
  officialUrl?: string;
  discardInfo?: DiscardedEventRecord;
}

export type SeedLinkConnectionState =
  | 'conectada'
  | 'datos_retrasados'
  | 'sin_datos_recientes'
  | 'desconectada';

export interface SeedLinkStationTelemetry {
  stationId: string;
  network: string;
  station: string;
  location: string;
  channel: string;
  serverHost: string;
  port: number;
  protocol?: 'SeedLink TCP' | 'RS DataCast UDP/HTTP' | 'RS CAPS WebSocket';
  state: SeedLinkConnectionState;
  stateReason: string;
  connectedAtUtc: string | null;
  lastPacketAtUtc: string | null;
  lastSampleAtUtc: string | null;
  latencySec: number | null;
  packetsReceived: number;
  samplesReceived: number;
  sampleRateHz: number | null;
  lastSequenceHex: string | null;
  reconnectCount: number;
  usingFdsnFallback: boolean;
  lastError: string | null;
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
  lastSignalAtUtc?: string | null;
  seedlink?: SeedLinkStationTelemetry;
  infoSource: string;
  statusReason: string;
  /** External cross-border reference stations used silently for signal/inversion without UI map/list display */
  isExternalReference?: boolean;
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

export interface PipelineLatencyMetrics {
  dataTimestampUtc: string | null;
  dataArrivalUtc: string | null;
  processingStartUtc: string | null;
  staLtaDetectionUtc: string | null;
  centralTransmissionUtc: string | null;
  associationUtc: string | null;
  candidateActivationUtc: string | null;
  clusterValidationUtc: string | null;
  preliminarySolutionUtc: string | null;
  acquisitionLatencyMs: number | null;
  packetTransportLatencyMs: number | null;
  processingLatencyMs: number | null;
  communicationLatencyMs: number | null;
  associationLatencyMs: number | null;
  totalLatencyToCandidateMs: number | null;
  totalLatencyToPreliminaryMs: number | null;
  measurementNotes?: string;
}

export type EarlyCandidateStage =
  | 'en_evaluacion'
  | 'cluster_validado'
  | 'preliminar'
  | 'revisado'
  | 'descartado';

export interface EarlyCandidateUpdateEntry {
  timestampUtc: string;
  stage: EarlyCandidateStage;
  stationCount: number;
  phaseCount: number;
  summary: string;
}

export interface EarlyCandidateCompatibilitySummary {
  interStationDistKm: number;
  observedDeltaSec: number;
  maxPhysicalDeltaSec: number;
  temporalMarginSec: number;
  meanStaLtaRatio: number;
  spPhasesCount: number;
  clockSyncOk: boolean;
  notes: string;
}

export interface EarlyCandidateEvent {
  candidateId: string;
  status: 'En evaluación (candidato temprano)' | 'Clúster validado' | 'Preliminar' | 'Revisado' | 'Descartado';
  stage: EarlyCandidateStage;
  createdAtUtc: string;
  updatedAtUtc: string;
  stations: string[];
  picks: ParticipatingPhaseRecord[];
  detections: DetectionResult[];
  compatibilitySummary: EarlyCandidateCompatibilitySummary;
  latencyMetrics: PipelineLatencyMetrics;
  linkedEventId?: string;
  updatesHistory: EarlyCandidateUpdateEntry[];
}

export type DiscardedEventRuleCode =
  | 'no_agency_publication_timeout'
  | 'high_rms_or_uncertainty'
  | 'silent_nearby_stations'
  | 'p_only_no_s_timeout'
  | 'unconfirmed_low_station_ttl'
  | 'manual';

export type DiscardedEventOutcome =
  | 'pendiente'
  | 'confirmado_falso_positivo'
  | 'falso_descarte';

export interface StationEnergyEvidence {
  stationId: string;
  rmsRatio: number;
  peakToBaselineRatio: number;
  sampleCount: number;
  hasEnergy: boolean;
}

export interface DiscardAccuracyMetrics {
  totalDiscarded: number;
  confirmedFalsePositives: number;
  falseDiscards: number;
  pendingEvaluation: number;
  empiricalPrecisionPct: number | null;
  note: string;
}

export interface DiscardedEventRecord {
  internalId: string;
  originTimeUtc: string;
  latitude: number;
  longitude: number;
  depthKm: number;
  magnitude: number | null;
  magnitudeType: MagnitudeType;
  province: string;
  region: string;
  participatingStations: string[];
  stationCount: number;
  phaseCount: number;
  sPhaseCount: number;
  rmsSec: number | null;
  uncertaintyKm: number | null;
  azimuthalGapDeg: number | null;
  quality: 'A' | 'B' | 'C' | 'D' | 'Insuficiente';
  silentStations: string[];
  stationEnergyEvidence?: StationEnergyEvidence[];
  discardRuleCode: DiscardedEventRuleCode;
  discardOrigin?: 'automatico' | 'manual';
  confidence: 'alta' | 'media';
  reason: string;
  discardedAtUtc: string;
  outcomeStatus?: DiscardedEventOutcome;
  matchedInstitutionalId?: string | null;
  matchedInstitutionalSource?: string | null;
  matchedAtUtc?: string | null;
  restoredAtUtc?: string | null;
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
  staLtaThresholdUsed?: number;
  quality: 'Alta' | 'Media' | 'Baja';
  dataSource:
    | 'FDSN Dataselect (MiniSEED)'
    | 'SeedLink RingServer'
    | 'Raspberry Shake DataCast'
    | 'Raspberry Shake CAPS'
    | 'Simulación';
  packetArrivalUtc?: string;
  sampleEndUtc?: string;
  processingStartUtc?: string;
  detectedAtWallUtc?: string;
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
  packetArrivalUtc?: string;
  sampleEndUtc?: string;
  processingStartUtc?: string;
  detectedAtWallUtc?: string;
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
  depthUncertaintyKm?: number;
  rmsSec: number;
  quality: 'A' | 'B' | 'C' | 'D' | 'Insuficiente';
  azimuthalGapDeg?: number;
  secondaryGapDeg?: number;
  quadrantsCovered?: number;
  minStationDistKm?: number;
  depthConstrained?: boolean;
  geometryWarning?: string | null;
  status: RevisionStatus;
  classification: DataClassification;
  deltaFromPreviousKm?: number;
  deltaDepthKm?: number;
  incorporatedObservations?: number;
  originTimeAnalysis?: OriginTimeAnalysis;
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
  | 'mmi_intenso'
  | 'qp_live'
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
  | 'institutions'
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
  | 'early_warning'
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
  cinematicModeEnabled: boolean;
  clusterMinStations: number;
  staLtaTriggerRatio: number;
  vpKmS: number;
  vsKmS: number;
  waveSpeedMultiplier: number;
  colors: {
    epicenter: string;
    pWave: string;
    sWave: string;
    clusterBox?: string;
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
  earlyWarningLocation?: {
    province: string;
    cabecera: string;
  };
  institutionalPrelimFilter: {
    enabled: boolean;
    minMagnitude: number;
  };
  hiddenStationIds?: string[];
  christmasEditionEnabled: boolean;
}
