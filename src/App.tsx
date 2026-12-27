/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthorEasterEggModal } from './components/AuthorEasterEggModal';
import { EventCatalog } from './components/EventCatalog';
import { Navigation } from './components/Navigation';
import { OperationsCenter } from './components/OperationsCenter';
import { SeismicProcessingView } from './components/SeismicProcessingView';
import { StationsView } from './components/StationsView';
import { TopBar } from './components/TopBar';

const ActivityHistoryView = lazy(() =>
  import('./components/ActivityHistoryView').then((m) => ({ default: m.ActivityHistoryView }))
);
const EarlyWarningView = lazy(() =>
  import('./components/EarlyWarningView').then((m) => ({ default: m.EarlyWarningView }))
);
const HistoricalReplayView = lazy(() =>
  import('./components/HistoricalReplayView').then((m) => ({ default: m.HistoricalReplayView }))
);
const InstitutionsView = lazy(() =>
  import('./components/InstitutionsView').then((m) => ({ default: m.InstitutionsView }))
);
const NotificationsView = lazy(() =>
  import('./components/NotificationsView').then((m) => ({ default: m.NotificationsView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const SoundLibraryView = lazy(() =>
  import('./components/SoundLibraryView').then((m) => ({ default: m.SoundLibraryView }))
);
const StatisticsView = lazy(() =>
  import('./components/StatisticsView').then((m) => ({ default: m.StatisticsView }))
);
const TestModeView = lazy(() =>
  import('./components/TestModeView').then((m) => ({ default: m.TestModeView }))
);
const VoiceLibraryView = lazy(() =>
  import('./components/VoiceLibraryView').then((m) => ({ default: m.VoiceLibraryView }))
);
import { buildAnnouncementText } from './lib/announcementTemplates';
import {
  detectChristmasFailureSimulation,
  resolveChristmasThemeActive,
} from './lib/christmasTheme';
import { evaluateDetectionClusterAlert, sortEventsNewestFirst } from './lib/detectionCluster';
import {
  filterOutDiscardedEvents,
  mergeDiscardedIntoCatalog,
} from './lib/falseEventFilter';
import { filterVisiblePanamaStations } from './lib/geoPanama';
import { formatMagnitude } from './lib/magnitudeFormat';
import {
  mergeRetainedLivePreliminaryEvents,
  shouldEmitEventNotification,
} from './lib/notificationPolicy';
import { preserveRelocationHistoryOnEvents } from './lib/relocationHistory';
import { computePanamaShakeMap } from './lib/shakeMapMmi';
import { validateStaLtaThreshold } from './lib/seismicProcessing';
import {
  evaluateEventMmiAudioTriggers,
  getEventPeakMmi,
  soundPlayer,
} from './lib/soundPlayer';
import { speechQueue } from './lib/speechQueue';
import {
  applySoundPreferencesToAssets,
  GLOBAL_CONFIG_VERSION,
  type GlobalConfigBundle,
  type GlobalConfigMetadata,
} from './lib/globalConfig';
import {
  DEFAULT_SETTINGS,
  QuakeStorage,
  type ImportedAudioRecord,
  type StoredSoundPreference,
} from './lib/storageDb';
import {
  computeEventWaveLifecycle,
  computeLiveEventElapsedSec,
  computeStationArrivalTimes,
  computeWaveSnapshot,
  evaluateLiveWaveEligibility,
  isQuakePaLiveEvent,
} from './lib/wavePropagation';
import type {
  ActivityCategory,
  ActivityLogEntry,
  AppNotification,
  AppSettings,
  DataSourceInfo,
  DetectionResult,
  DiscardAccuracyMetrics,
  DiscardedEventRecord,
  EarlyCandidateEvent,
  EpicenterRelocationRecord,
  NavSectionId,
  NetworkRegistryEntry,
  NotificationCategory,
  PhasePick,
  PipelineLatencyMetrics,
  PriorityLevel,
  SeismicEvent,
  SeismicStation,
  SoundAsset,
  SoundAssignmentKey,
  TestSimulationReport,
  VoiceProfile,
} from './types/seismic';

function createId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function mergeUniqueById<T extends { id: string }>(
  incoming: T[],
  existing: T[],
  limit: number
): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const item of [...incoming, ...existing]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= limit) break;
  }
  return merged;
}

function getMagnitudeSoundKey(mag: number): SoundAssignmentKey {
  if (mag < 3.0) return 'mag_lt_3';
  if (mag < 4.0) return 'mag_3_to_3_9';
  if (mag < 5.0) return 'mag_4_to_4_9';
  if (mag < 6.0) return 'mag_5_to_5_9';
  return 'mag_gte_6';
}

function getBrowserSpanishVoices(disabledMap: Record<string, boolean>): VoiceProfile[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  const raw = window.speechSynthesis.getVoices() || [];
  return raw
    .filter((v) => v.lang.toLowerCase().startsWith('es'))
    .map((v) => {
      const id = `webspeech-${v.name}`;
      return {
        id,
        name: `${v.name} (Navegador)`,
        provider: 'web_speech' as const,
        language: v.lang,
        description: `Voz local del navegador (${v.lang}). Funciona sin conexión externa si el sistema operativo provee el motor.`,
        styles: ['Informativa', 'Neutra', 'Técnica'],
        available: true,
        enabled: !disabledMap[id],
      };
    });
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSectionId>('operations');
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const settingsLoadedRef = useRef(false);
  const pendingSettingsPatchRef = useRef<Partial<AppSettings> | null>(null);
  const [configMeta, setConfigMeta] = useState<GlobalConfigMetadata | null>(null);

  const [realEvents, setRealEvents] = useState<SeismicEvent[]>([]);
  const [institutionalBulletins, setInstitutionalBulletins] = useState<SeismicEvent[]>([]);
  const [simulatedEvents, setSimulatedEvents] = useState<SeismicEvent[]>([]);
  const [stations, setStations] = useState<SeismicStation[]>([]);
  const [networks, setNetworks] = useState<NetworkRegistryEntry[]>([]);
  const [sources, setSources] = useState<DataSourceInfo[]>([]);
  const [lastPollUtc, setLastPollUtc] = useState<string | null>(null);
  const [isPolling, setIsPolling] = useState(false);
  const [refreshingStations, setRefreshingStations] = useState(false);

  const [selectedEvent, setSelectedEvent] = useState<SeismicEvent | null>(null);
  const [selectedStation, setSelectedStation] = useState<SeismicStation | null>(null);

  const [detections, setDetections] = useState<DetectionResult[]>([]);
  const [picks, setPicks] = useState<PhasePick[]>([]);
  const [earlyCandidates, setEarlyCandidates] = useState<EarlyCandidateEvent[]>([]);
  const [discardedEvents, setDiscardedEvents] = useState<DiscardedEventRecord[]>([]);
  const [discardMetrics, setDiscardMetrics] = useState<DiscardAccuracyMetrics | null>(null);
  const [latencyMetrics, setLatencyMetrics] = useState<PipelineLatencyMetrics | null>(null);

  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [activityLogs, setActivityLogs] = useState<ActivityLogEntry[]>([]);

  const [sounds, setSounds] = useState<SoundAsset[]>([]);
  const [serverVoices, setServerVoices] = useState<VoiceProfile[]>([]);
  const [disabledVoices, setDisabledVoices] = useState<Record<string, boolean>>({});
  const [browserVoiceTick, setBrowserVoiceTick] = useState(0);

  const [speechState, setSpeechState] = useState(() => speechQueue.getSnapshot());
  const [soundAutoplayBlocked, setSoundAutoplayBlocked] = useState(false);

  const [wavePlaying, setWavePlaying] = useState(false);
  const [waveElapsedSec, setWaveElapsedSec] = useState(0);
  const [waveIsReplay, setWaveIsReplay] = useState(false);
  const [clusterBoxPreviewNonce, setClusterBoxPreviewNonce] = useState(0);

  const [simulationActive, setSimulationActive] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [simulationStepLabel, setSimulationStepLabel] = useState('');
  const [pastSimReports, setPastSimReports] = useState<TestSimulationReport[]>([]);
  const [shakingAlertEvent, setShakingAlertEvent] = useState<SeismicEvent | null>(null);
  const [authorModalOpen, setAuthorModalOpen] = useState(false);
  const [authorUnlockTrigger, setAuthorUnlockTrigger] = useState('Logo QuakePa (5x)');

  const knownEventsRef = useRef<Map<string, SeismicEvent>>(new Map());
  const realEventsRef = useRef<SeismicEvent[]>([]);
  realEventsRef.current = realEvents;
  const persistedNotifiedKeysRef = useRef<Set<string>>(new Set());
  const relocationHistoryByIdRef = useRef<Record<string, EpicenterRelocationRecord[]>>({});
  const lastEndpointErrorMsRef = useRef<number>(0);
  const stationsRef = useRef<SeismicStation[]>([]);
  stationsRef.current = stations;
  const detectionsRef = useRef<DetectionResult[]>([]);
  detectionsRef.current = detections;
  const wavePlayingRef = useRef(false);
  wavePlayingRef.current = wavePlaying;
  const soundsRef = useRef<SoundAsset[]>([]);
  soundsRef.current = sounds;
  const [pinnedEventId, setPinnedEventId] = useState<string | null>(null);
  const userPinnedEventIdRef = useRef<string | null>(null);
  const setPinnedEventIdSync = useCallback((id: string | null) => {
    userPinnedEventIdRef.current = id;
    setPinnedEventId(id);
  }, []);
  const lastLiveClusterAlertMsRef = useRef<number>(0);
  const initialPollDoneRef = useRef(false);
  const autoPlayedIdsRef = useRef<Set<string>>(new Set());
  const notificationDedupeRef = useRef<Map<string, number>>(new Map());
  const objectUrlsRef = useRef<string[]>([]);
  const shakingFiredRef = useRef<Set<string>>(new Set());
  const waveSoundFiredRef = useRef<{ eventId: string; p: boolean; s: boolean; cluster: boolean }>({
    eventId: '',
    p: false,
    s: false,
    cluster: false,
  });
  const mmiIntensoFiredRef = useRef<Set<string>>(new Set());
  const mmiSignificativoFiredRef = useRef<Set<string>>(new Set());
  const seenEarlyCandidateIdsRef = useRef<Set<string>>(new Set());
  const discardedIdsRef = useRef<Set<string>>(new Set());
  const seenDiscardedIdsRef = useRef<Set<string>>(new Set());
  const seenDetectionKeysRef = useRef<Set<string>>(new Set());
  const seenClusterLogKeysRef = useRef<Set<string>>(new Set());
  const deletedLiveIdsRef = useRef<Set<string>>(new Set());
  const inFlightEventsFetchRef = useRef(false);
  const lastSyncedEventsKeyRef = useRef('');
  const settingsRef = useRef<AppSettings>(settings);
  settingsRef.current = settings;
  const hiddenStationIdsRef = useRef<string[]>((settings.hiddenStationIds ?? []).map((s) => s.toUpperCase()));
  hiddenStationIdsRef.current = (settings.hiddenStationIds ?? []).map((s) => s.toUpperCase());
  const hiddenStationsUserEditedRef = useRef(false);
  const serverHiddenIdsRef = useRef<string[] | null>(null);
  const hiddenStationsSyncQueueRef = useRef<Promise<void>>(Promise.resolve());
  const qpLiveActiveEventIdRef = useRef<string | null>(null);
  const qpLiveLoopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const qpLiveStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const waveSSoundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSoundTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const soundTimers = pendingSoundTimersRef.current;
    return () => {
      if (qpLiveLoopTimerRef.current) {
        clearTimeout(qpLiveLoopTimerRef.current);
        qpLiveLoopTimerRef.current = null;
      }
      if (qpLiveStopTimerRef.current) {
        clearTimeout(qpLiveStopTimerRef.current);
        qpLiveStopTimerRef.current = null;
      }
      if (waveSSoundTimerRef.current) {
        clearTimeout(waveSSoundTimerRef.current);
        waveSSoundTimerRef.current = null;
      }
      for (const t of soundTimers) {
        clearTimeout(t);
      }
      soundTimers.clear();
      qpLiveActiveEventIdRef.current = null;
    };
  }, []);

  // Secret keyboard sequence Easter Egg ("isaac") for Isaac Vigil authorship credits
  useEffect(() => {
    let buffer = '';
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) return;
      if (e.key.length === 1 && /^[a-z]$/i.test(e.key)) {
        buffer = (buffer + e.key.toLowerCase()).slice(-8);
        if (buffer.endsWith('isaac')) {
          buffer = '';
          setAuthorUnlockTrigger('Secuencia secreta "isaac"');
          setAuthorModalOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const addLog = useCallback(
    (
      category: ActivityCategory,
      message: string,
      level: ActivityLogEntry['level'] = 'info',
      relatedEventId?: string,
      detail?: string
    ) => {
      const entry: ActivityLogEntry = {
        id: createId('log'),
        timestampUtc: new Date().toISOString(),
        category,
        message,
        level,
        relatedEventId,
        detail,
      };
      setActivityLogs((prev) => {
        const next = [entry, ...prev].slice(0, 600);
        void QuakeStorage.saveActivityHistory(next);
        return next;
      });
    },
    []
  );

  const addNotification = useCallback(
    (params: {
      type: NotificationCategory;
      priority: PriorityLevel;
      description: string;
      source: string;
      relatedEventId?: string;
      isSimulated?: boolean;
      simulationId?: string;
      dedupeKey?: string;
      eventTimestampUtc?: string;
    }) => {
      // Keep simulated exercises strictly out of the operational Notifications tray
      if (params.isSimulated) return;

      const rules = settings.notificationRules;
      if (rules.enabledCategories[params.type] === false) return;

      const key = params.dedupeKey || `${params.type}:${params.relatedEventId || params.description}`;
      const nowMs = Date.now();
      const prevMs = notificationDedupeRef.current.get(key);
      if (prevMs && nowMs - prevMs < rules.dedupeWindowSec * 1000) {
        return;
      }
      if (params.dedupeKey && persistedNotifiedKeysRef.current.has(params.dedupeKey)) {
        return;
      }
      notificationDedupeRef.current.set(key, nowMs);
      if (params.dedupeKey) {
        persistedNotifiedKeysRef.current.add(params.dedupeKey);
        void QuakeStorage.saveNotifiedEventKeys(Array.from(persistedNotifiedKeysRef.current));
      }

      const rawEventTs = params.eventTimestampUtc ? new Date(params.eventTimestampUtc).getTime() : NaN;
      const validTimestampUtc =
        Number.isFinite(rawEventTs) ? new Date(rawEventTs).toISOString() : new Date(nowMs).toISOString();

      const notif: AppNotification = {
        id: createId('notif'),
        timestampUtc: validTimestampUtc,
        type: params.type,
        priority: params.priority,
        relatedEventId: params.relatedEventId,
        source: params.source,
        description: params.description,
        read: false,
        isSimulated: false,
      };
      setNotifications((prev) => {
        const next = [notif, ...prev.filter((item) => !item.isSimulated)].slice(0, 200);
        void QuakeStorage.saveNotifications(next);
        return next;
      });
    },
    [settings.notificationRules]
  );

  // Merge server + browser voices cleanly
  const allVoices = useMemo(() => {
    const serverMapped = serverVoices.map((v) => ({
      ...v,
      enabled: !disabledVoices[v.id],
    }));
    const localVoices = getBrowserSpanishVoices(disabledVoices);
    void browserVoiceTick;
    return [...serverMapped, ...localVoices];
  }, [serverVoices, disabledVoices, browserVoiceTick]);

  // Keep SpeechQueue synced with active voice & user voice settings
  useEffect(() => {
    const selectedVoice =
      allVoices.find((v) => v.id === settings.voiceSettings.selectedVoiceId) || null;
    speechQueue.updateConfig({
      enabled: settings.voiceSettings.enabled && !settings.notificationRules.muted,
      voice: selectedVoice,
      style: settings.voiceSettings.selectedStyle,
      model: settings.voiceSettings.model,
      volume: settings.voiceSettings.volume,
      rate: settings.voiceSettings.rate,
      pitch: settings.voiceSettings.pitch,
      minIntervalSec: settings.voiceSettings.minIntervalSec,
      repeatCount: settings.voiceSettings.repeatCount,
      interruptLowerPriority: settings.voiceSettings.interruptLowerPriority,
    });
  }, [allVoices, settings.voiceSettings, settings.notificationRules.muted]);

  // Subscribe to SpeechQueue updates
  useEffect(() => {
    return speechQueue.subscribe((snap) => setSpeechState(snap));
  }, []);

  // Listen to browser speechSynthesis voice list population
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const bump = () => setBrowserVoiceTick((t) => t + 1);
    window.speechSynthesis.getVoices();
    const retryTimer = setTimeout(() => {
      window.speechSynthesis.getVoices();
      bump();
    }, 500);
    window.speechSynthesis.addEventListener?.('voiceschanged', bump);
    return () => {
      clearTimeout(retryTimer);
      window.speechSynthesis.removeEventListener?.('voiceschanged', bump);
    };
  }, []);

  // Unlock Web Audio Context once on first user gesture so delayed simulation/wave sounds play without autoplay block
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cleanup = () => {
      window.removeEventListener('pointerdown', unlockHandler, { capture: true });
      window.removeEventListener('keydown', unlockHandler, { capture: true });
    };
    const unlockHandler = () => {
      void soundPlayer.unlock().then((ok) => {
        if (ok) {
          setSoundAutoplayBlocked(false);
          cleanup();
        }
      });
      void speechQueue.unlockAudio();
    };
    window.addEventListener('pointerdown', unlockHandler, { passive: true, capture: true });
    window.addEventListener('keydown', unlockHandler, { passive: true, capture: true });
    return cleanup;
  }, []);

  // Hydrate persisted IndexedDB state & initial server datasets
  useEffect(() => {
    let active = true;

    async function hydrate() {
      const globalBundle = await fetch('/api/config/global')
        .then((r) => (r.ok ? (r.json() as Promise<GlobalConfigBundle>) : null))
        .catch(() => null);

      const [
        savedSettings,
        loadedConfigMeta,
        cachedEvents,
        savedRelocationHistories,
        savedLogs,
        savedNotifs,
        savedNotifiedKeys,
        savedSoundPrefs,
        savedDisabledVoices,
        importedAudio,
        savedReports,
      ] = await Promise.all([
        QuakeStorage.loadSettings(
          globalBundle
            ? {
                settings: globalBundle.settings,
                configVersion: globalBundle.configVersion,
              }
            : undefined
        ),
        QuakeStorage.loadConfigMeta(),
        QuakeStorage.loadCachedEvents(),
        QuakeStorage.loadRelocationHistories(),
        QuakeStorage.loadActivityHistory(),
        QuakeStorage.loadNotifications(),
        QuakeStorage.loadNotifiedEventKeys(),
        QuakeStorage.loadSoundPreferences(globalBundle?.soundPreferences),
        QuakeStorage.loadDisabledVoices(),
        QuakeStorage.loadImportedSounds(),
        QuakeStorage.loadSimulationReports(),
      ]);

      if (!active) return;
      const pendingPatch = pendingSettingsPatchRef.current;
      let mergedHiddenStationIds: string[] | undefined;
      if (pendingPatch?.hiddenStationIds) {
        if (hiddenStationsUserEditedRef.current) {
          mergedHiddenStationIds = Array.from(
            new Set(pendingPatch.hiddenStationIds.map((s) => s.toUpperCase()))
          ).sort();
        } else {
          mergedHiddenStationIds = Array.from(
            new Set([
              ...(savedSettings.hiddenStationIds ?? []).map((s) => s.toUpperCase()),
              ...pendingPatch.hiddenStationIds.map((s) => s.toUpperCase()),
            ])
          ).sort();
        }
      }
      const hydratedSettings: AppSettings = pendingPatch
        ? {
            ...savedSettings,
            ...pendingPatch,
            ...(mergedHiddenStationIds !== undefined
              ? { hiddenStationIds: mergedHiddenStationIds }
              : {}),
            ...(pendingPatch.mapLayers
              ? { mapLayers: { ...savedSettings.mapLayers, ...pendingPatch.mapLayers } }
              : {}),
          }
        : savedSettings;
      pendingSettingsPatchRef.current = null;
      settingsLoadedRef.current = true;
      hiddenStationIdsRef.current = (hydratedSettings.hiddenStationIds ?? []).map((s) =>
        s.toUpperCase()
      );
      setSettings(hydratedSettings);
      if (mergedHiddenStationIds && serverHiddenIdsRef.current) {
        const serverSet = new Set(serverHiddenIdsRef.current);
        const differs =
          mergedHiddenStationIds.length !== serverHiddenIdsRef.current.length ||
          mergedHiddenStationIds.some((id) => !serverSet.has(id));
        const shouldPush = hiddenStationsUserEditedRef.current
          ? differs
          : mergedHiddenStationIds.some((id) => !serverSet.has(id));
        if (shouldPush) {
          hiddenStationsSyncQueueRef.current = hiddenStationsSyncQueueRef.current
            .catch(() => {})
            .then(async () => {
              const resp = await fetch('/api/settings/hidden-stations', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ stationIds: mergedHiddenStationIds }),
              });
              if (resp.ok) {
                const body = (await resp.json().catch(() => null)) as { stationIds?: string[] } | null;
                if (body && Array.isArray(body.stationIds)) {
                  serverHiddenIdsRef.current = Array.from(
                    new Set(body.stationIds.map((s) => s.toUpperCase()))
                  ).sort();
                } else {
                  serverHiddenIdsRef.current = [...mergedHiddenStationIds];
                }
              }
            })
            .catch(() => {});
        }
      }
      if (pendingPatch) {
        void QuakeStorage.saveSettings(hydratedSettings).then((meta) => setConfigMeta(meta));
      } else {
        setConfigMeta(loadedConfigMeta);
      }
      setSettingsLoaded(true);
      persistedNotifiedKeysRef.current = new Set(savedNotifiedKeys);
      relocationHistoryByIdRef.current = savedRelocationHistories;
      if (cachedEvents.length > 0) {
        const enrichedCached = preserveRelocationHistoryOnEvents(
          cachedEvents,
          [],
          savedRelocationHistories
        );
        const sortedCached = sortEventsNewestFirst(enrichedCached);
        for (const cachedEv of sortedCached) {
          knownEventsRef.current.set(cachedEv.internalId, cachedEv);
        }
        realEventsRef.current = sortedCached;
        setRealEvents(sortedCached);
        setSelectedEvent((cur) => cur || sortedCached[0]);
      }
      if (savedLogs.length > 0) setActivityLogs(savedLogs);
      if (savedNotifs.length > 0) setNotifications(savedNotifs.filter((n) => !n.isSimulated));
      setDisabledVoices(savedDisabledVoices);
      setPastSimReports(savedReports);

      // Load ISC 15 original sounds + imported Blobs + current SeedLink live detections
      try {
        const [iscRes, voicesRes, liveDetRes] = await Promise.all([
          fetch('/api/sounds/isc').then((r) => r.json() as Promise<{ sounds: SoundAsset[] }>),
          fetch('/api/voices').then((r) => r.json() as Promise<{ voices: VoiceProfile[] }>),
          fetch('/api/detections/live')
            .then((r) =>
              r.ok
                ? (r.json() as Promise<{
                    detections?: DetectionResult[];
                    picks?: PhasePick[];
                    earlyCandidates?: EarlyCandidateEvent[];
                    discardedEvents?: DiscardedEventRecord[];
                    discardMetrics?: DiscardAccuracyMetrics | null;
                    latencyMetrics?: PipelineLatencyMetrics | null;
                  }>)
                : null
            )
            .catch(() => null),
        ]);
        if (!active) return;

        if (liveDetRes?.discardMetrics) {
          setDiscardMetrics(liveDetRes.discardMetrics);
        }
        if (liveDetRes?.discardedEvents?.length) {
          const nextDiscarded = new Set<string>();
          for (const d of liveDetRes.discardedEvents) {
            if (!d.restoredAtUtc) {
              nextDiscarded.add(d.internalId);
              seenDiscardedIdsRef.current.add(d.internalId);
              knownEventsRef.current.delete(d.internalId);
            }
          }
          discardedIdsRef.current = nextDiscarded;
          setDiscardedEvents(liveDetRes.discardedEvents);
          const filteredCached = filterOutDiscardedEvents(
            realEventsRef.current,
            discardedIdsRef.current
          );
          realEventsRef.current = filteredCached;
          setRealEvents(filteredCached);
          setSelectedEvent((cur) =>
            cur && discardedIdsRef.current.has(cur.internalId) ? null : cur
          );
        }

        if (liveDetRes?.detections?.length) {
          setDetections((prev) =>
            prev.length === 0 ? mergeUniqueById(liveDetRes.detections!, [], 100) : prev
          );
          for (const det of liveDetRes.detections.slice(0, 20)) {
            const detKey = `${det.network}.${det.station}.${det.detectedAtUtc.slice(0, 19)}`;
            const alreadyLogged = savedLogs.some((l) => l.detail === detKey);
            if (!seenDetectionKeysRef.current.has(detKey) && !alreadyLogged) {
              seenDetectionKeysRef.current.add(detKey);
              const usedThresh = det.staLtaThresholdUsed ?? savedSettings.staLtaTriggerRatio ?? 7.0;
              addLog(
                'procesamiento',
                `Detección STA/LTA ≥ ${usedThresh.toFixed(1)} en ${det.network}.${det.station}.${det.channel}: ratio ${det.staLtaRatio.toFixed(1)} (${det.quality} · ${det.dataSource})`,
                'info',
                undefined,
                detKey
              );
            }
          }
        }
        if (liveDetRes?.picks?.length) {
          setPicks((prev) =>
            prev.length === 0 ? mergeUniqueById(liveDetRes.picks!, [], 100) : prev
          );
        }
        if (liveDetRes?.earlyCandidates) {
          setEarlyCandidates(liveDetRes.earlyCandidates);
          for (const cand of liveDetRes.earlyCandidates) {
            const stageKey = `${cand.candidateId}:${cand.stage}`;
            const alreadyLogged = savedLogs.some((l) => l.detail === stageKey);
            if (!seenEarlyCandidateIdsRef.current.has(stageKey) && !alreadyLogged) {
              seenEarlyCandidateIdsRef.current.add(stageKey);
              if (cand.stage === 'en_evaluacion') {
                addLog(
                  'procesamiento',
                  `Candidato temprano EN EVALUACIÓN (STA/LTA ≥ ${(savedSettings.staLtaTriggerRatio ?? 7.0).toFixed(1)}): ${cand.stations.join(' + ')} (${cand.compatibilitySummary.notes})`,
                  'warning',
                  cand.linkedEventId,
                  stageKey
                );
              } else if (cand.stage === 'cluster_validado' || cand.stage === 'preliminar') {
                addLog(
                  'procesamiento',
                  `Clúster STA/LTA validado (${cand.stations.join(' + ')}): ${cand.status}`,
                  'success',
                  cand.linkedEventId,
                  stageKey
                );
              }
            }
          }
        }
        if (liveDetRes?.latencyMetrics) {
          setLatencyMetrics(liveDetRes.latencyMetrics);
        }

        const iscList = applySoundPreferencesToAssets(iscRes.sounds || [], savedSoundPrefs);

        const importedList: SoundAsset[] = importedAudio.map((rec: ImportedAudioRecord) => {
          const url = URL.createObjectURL(rec.blob);
          objectUrlsRef.current.push(url);
          const pref = savedSoundPrefs[rec.id];
          return {
            id: rec.id,
            name: rec.name,
            filename: rec.filename,
            url,
            format: rec.format,
            sizeBytes: rec.sizeBytes,
            durationSec: rec.durationSec,
            category: rec.category,
            origin: 'Importado por usuario',
            enabled: pref ? pref.enabled : rec.enabled,
            volume: pref ? pref.volume : rec.volume,
            assignedTo: pref ? pref.assignedTo : rec.assignedTo,
          };
        });

        const combinedSounds = [...iscList, ...importedList];
        setSounds(combinedSounds);
        setServerVoices(voicesRes.voices || []);

        // Probe real audio durations asynchronously
        for (const snd of combinedSounds) {
          if (snd.durationSec === null) {
            void soundPlayer.probeDuration(snd.url).then((dur) => {
              if (!active || dur === null) return;
              setSounds((prev) =>
                prev.map((item) => (item.id === snd.id ? { ...item, durationSec: dur } : item))
              );
            });
          }
        }
      } catch (err) {
        addLog(
          'errores',
          'Error cargando biblioteca de sonidos o voces desde el servidor',
          'error',
          undefined,
          err instanceof Error ? err.message : undefined
        );
      }
    }

    void hydrate();
    return () => {
      active = false;
      for (const u of objectUrlsRef.current) URL.revokeObjectURL(u);
    };
  }, [addLog]);

  // Apply real catalog poll update & detect new / revised earthquakes cleanly
  const processIncomingEvents = useCallback(
    (incomingEvents: SeismicEvent[], incomingSources: DataSourceInfo[], pollTime: string | null) => {
      setSources(incomingSources);
      if (pollTime) setLastPollUtc(pollTime);

      const known = knownEventsRef.current;
      const notDeleted = (e: SeismicEvent) => !deletedLiveIdsRef.current.has(e.internalId);
      const hadDeletedInCurrent = realEventsRef.current.some((e) => !notDeleted(e));
      const incomingReal = sortEventsNewestFirst(
        filterOutDiscardedEvents(
          incomingEvents.filter((e) => !e.isSimulated && notDeleted(e)),
          discardedIdsRef.current
        )
      );
      const retainedBase = filterOutDiscardedEvents(
        realEventsRef.current.filter(notDeleted),
        discardedIdsRef.current
      );
      const cleanReal = sortEventsNewestFirst(
        preserveRelocationHistoryOnEvents(
          filterOutDiscardedEvents(
            mergeRetainedLivePreliminaryEvents(incomingReal, retainedBase).filter(notDeleted),
            discardedIdsRef.current
          ),
          retainedBase,
          relocationHistoryByIdRef.current
        )
      );

      if (cleanReal.length > 0 || hadDeletedInCurrent || incomingEvents.length === 0) {
        realEventsRef.current = cleanReal;
        setRealEvents(cleanReal);
        void QuakeStorage.saveCachedEvents(cleanReal);
        if (cleanReal.length > 0) {
          void QuakeStorage.saveRelocationHistories(cleanReal, relocationHistoryByIdRef.current).then(
            (updatedMap) => {
              relocationHistoryByIdRef.current = updatedMap;
            }
          );
        }
      }

      // Clear manual pin automatically whenever a newer earthquake appears in the feed (preserve pin across consolidated/reconciled ID transitions)
      const isSupersedingId = (ev: SeismicEvent, oldId: string | null): boolean =>
        Boolean(oldId && (ev.reconciledFromId === oldId || ev.supersededIds?.includes(oldId)));

      const newest = cleanReal[0] || null;
      if (newest && !known.has(newest.internalId) && initialPollDoneRef.current) {
        const pinnedId = userPinnedEventIdRef.current;
        if (isSupersedingId(newest, pinnedId)) {
          setPinnedEventIdSync(newest.internalId);
        } else if (!newest.reconciledFromId && !newest.supersededIds?.length) {
          setPinnedEventIdSync(null);
        }
      }

      // Migrate pinned ID if any incoming event consolidated/superseded it
      if (userPinnedEventIdRef.current) {
        const reconciledForPin = cleanReal.find((e) =>
          isSupersedingId(e, userPinnedEventIdRef.current)
        );
        if (reconciledForPin) {
          setPinnedEventIdSync(reconciledForPin.internalId);
        }
      }

      setSelectedEvent((cur) => {
        if (!newest) return cur?.isSimulated ? cur : null;
        if (cur?.isSimulated) return cur;
        if (cur) {
          const reconciledCur = cleanReal.find((e) => isSupersedingId(e, cur.internalId));
          if (reconciledCur) return reconciledCur;
        }
        const pinnedId = userPinnedEventIdRef.current;
        if (pinnedId) {
          const pinnedMatch = cleanReal.find((e) => e.internalId === pinnedId);
          if (pinnedMatch) return pinnedMatch;
          setPinnedEventIdSync(null);
        }
        return newest;
      });
      const startWavePlaybackForEvent = (ev: SeismicEvent): 'live' | null => {
        if (stationsRef.current.length === 0) return null;
        if (autoPlayedIdsRef.current.has(ev.internalId)) return null;

        // Solo los eventos detectados en tiempo real por QuakePa (`qp-live-*`) cuya onda
        // física SIGUE propagándose pueden iniciarse automáticamente. Nunca boletines
        // institucionales (EMSC/USGS/GEOFON) ni eventos ya finalizados desde t=0.5s.
        const elig = evaluateLiveWaveEligibility({
          event: ev,
          stations: stationsRef.current,
          vpKmS: settings.vpKmS,
          vsKmS: settings.vsKmS,
        });
        if (!elig.eligible || !elig.lifecycle) return null;

        autoPlayedIdsRef.current.add(ev.internalId);
        setSelectedEvent(ev);
        waveSoundFiredRef.current = { eventId: ev.internalId, p: false, s: false, cluster: false };

        setWaveIsReplay(false);
        setWaveElapsedSec(elig.realElapsedSec);
        setWavePlaying(true);
        return 'live';
      };

      if (!initialPollDoneRef.current) {
        for (const ev of cleanReal) known.set(ev.internalId, ev);
        initialPollDoneRef.current = true;
        addLog(
          'fuentes',
          `Sincronización inicial completada: ${cleanReal.length} eventos en catálogo nacional`,
          'success'
        );
        const latest = cleanReal[0];
        if (latest) {
          const mode = startWavePlaybackForEvent(latest);
          if (mode === 'live' && settings.voiceSettings.enabledCategories.sismo_en_curso !== false) {
            const ageSec = Math.max(0.5, (Date.now() - new Date(latest.originTimeUtc).getTime()) / 1000);
            const lc = computeEventWaveLifecycle({
              epicenterLat: latest.latitude,
              epicenterLon: latest.longitude,
              depthKm: latest.depthKm ?? 10,
              stations: stationsRef.current,
              vpKmS: settings.vpKmS,
              vsKmS: settings.vsKmS,
              magnitude: latest.magnitude,
              elapsedSec: ageSec,
            });
            speechQueue.enqueue({
              eventType: 'sismo_en_curso',
              priority: 2,
              text: buildAnnouncementText(
                'sismo_en_curso',
                latest,
                `Tiempo estimado de llegada a Ciudad de Panamá: ${lc.panamaCitySArrivalSec.toFixed(0)} segundos.`
              ),
              dedupeKey: `ongoing-${latest.internalId}`,
            });
          }
        }
        return;
      }

      // Detect newly published, consolidated/reconciled, or substantially updated events between polls
      for (const ev of cleanReal) {
        const prev = known.get(ev.internalId);
        const supersededKnownIds = !prev
          ? Array.from(
              new Set([
                ...(ev.reconciledFromId ? [ev.reconciledFromId] : []),
                ...(ev.supersededIds || []),
              ])
            ).filter((oldId) => known.has(oldId))
          : [];

        if (!prev && supersededKnownIds.length > 0) {
          for (const oldId of supersededKnownIds) {
            known.delete(oldId);
            if (autoPlayedIdsRef.current.has(oldId)) {
              autoPlayedIdsRef.current.delete(oldId);
              autoPlayedIdsRef.current.add(ev.internalId);
            }
            if (shakingFiredRef.current.has(oldId)) {
              shakingFiredRef.current.delete(oldId);
              shakingFiredRef.current.add(ev.internalId);
            }
            if (waveSoundFiredRef.current.eventId === oldId) {
              waveSoundFiredRef.current.eventId = ev.internalId;
            }
          }
          known.set(ev.internalId, ev);

          const magLabel = formatMagnitude(ev.magnitude, ev.magnitudeType);
          const isRev = ev.status === 'Evento revisado por fuente institucional';
          addLog(
            'eventos',
            `Evento consolidado y ${isRev ? 'revisado' : 'oficializado'} (${ev.source}): ${magLabel} en ${ev.province} sustituye ${supersededKnownIds.join(', ')}`,
            'success',
            ev.internalId
          );

          const reconcileTs = ev.publishedTimeUtc || ev.originTimeUtc;
          const reconcileDedupe = `reconciled-${ev.internalId}-${isRev ? 'rev' : 'pub'}`;
          if (
            shouldEmitEventNotification({
              eventTimestampUtc: reconcileTs,
              dedupeKey: reconcileDedupe,
              persistedSeenKeys: persistedNotifiedKeysRef.current,
              isSimulated: ev.isSimulated,
            })
          ) {
            addNotification({
              type: 'correccion_sismo',
              priority: 2,
              relatedEventId: ev.internalId,
              source: ev.source,
              description: `Boletín de ${ev.source} (${isRev ? 'Revisado' : 'Publicado'}) actualiza y consolida el evento en ${ev.province}: ${magLabel}.`,
              dedupeKey: reconcileDedupe,
              eventTimestampUtc: reconcileTs,
            });

            if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
              void soundPlayer
                .playForAssignment(
                  soundsRef.current,
                  'correcciones',
                  settings.soundMasterEnabled,
                  settings.soundMasterVolume,
                  { stopPrevious: false, tag: 'correcciones' }
                )
                .then(({ result }) => {
                  if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                });
            }

            if (settings.voiceSettings.enabledCategories.correccion_sismo !== false) {
              speechQueue.enqueue({
                eventType: 'correccion_sismo',
                priority: 2,
                text: buildAnnouncementText(
                  'correccion_sismo',
                  ev,
                  `Boletín oficial de ${ev.source} ${isRev ? 'revisado' : 'publicado'} para el sismo en ${ev.province}: ${magLabel}.`
                ),
                dedupeKey: `voice-reconciled-${ev.internalId}`,
              });
            }
          }
        } else if (!prev) {
          known.set(ev.internalId, ev);
          const mag = ev.magnitude ?? 0;
          const isLiveAuto = ev.internalId.startsWith('qp-live-');
          const newEventDedupe = `new-${ev.internalId}`;
          const isRecentRealEvent = shouldEmitEventNotification({
            eventTimestampUtc: ev.originTimeUtc,
            dedupeKey: newEventDedupe,
            persistedSeenKeys: persistedNotifiedKeysRef.current,
            isSimulated: ev.isSimulated,
          });

          // 1. Evaluar intensidad MMI (independiente de magnitud, onda P o Shindo):
          // MMI Significativo >= IV (3.5+) y MMI Intenso >= V (4.5+) operan de forma independiente
          const peakMmi = getEventPeakMmi(ev);
          const isRecentMmiEvent = shouldEmitEventNotification({
            eventTimestampUtc: ev.originTimeUtc,
            dedupeKey: `mmi-eval-${ev.internalId}`,
            persistedSeenKeys: persistedNotifiedKeysRef.current,
            isSimulated: ev.isSimulated,
          });
          if (isRecentRealEvent || isRecentMmiEvent) {
            const mmiKeys = evaluateEventMmiAudioTriggers({
              eventId: ev.internalId,
              peakMmi,
              assets: soundsRef.current,
              soundMasterEnabled: settings.soundMasterEnabled,
              muted: settings.notificationRules.muted,
              firedSignificativo: mmiSignificativoFiredRef.current,
              firedIntenso: mmiIntensoFiredRef.current,
              persistedSeenKeys: persistedNotifiedKeysRef.current,
            });
            if (mmiKeys.length > 0) {
              void QuakeStorage.saveNotifiedEventKeys(Array.from(persistedNotifiedKeysRef.current));
              const playedAssetIds = new Set<string>();
              for (const mmiKey of mmiKeys) {
                const asset = soundsRef.current.find((s) => s.enabled && s.assignedTo.includes(mmiKey));
                if (!asset || playedAssetIds.has(asset.id)) continue;
                playedAssetIds.add(asset.id);
                void soundPlayer
                  .playAsset(asset, settings.soundMasterVolume, {
                    stopPrevious: false,
                    tag: mmiKey,
                  })
                  .then((result) => {
                    if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                  });
              }
            }
          }

          // 2. QP Live check (Detected by QuakePa and not by institutions, 1 min duration, cancels only previous qp_live)
          const isQpLiveDetected = isLiveAuto || /QuakePa/i.test(ev.source);
          if (isQpLiveDetected && isRecentRealEvent) {
            if (qpLiveLoopTimerRef.current) {
              clearTimeout(qpLiveLoopTimerRef.current);
              qpLiveLoopTimerRef.current = null;
            }
            if (qpLiveStopTimerRef.current) {
              clearTimeout(qpLiveStopTimerRef.current);
              qpLiveStopTimerRef.current = null;
            }
            if (qpLiveActiveEventIdRef.current) {
              soundPlayer.stop('qp_live');
              qpLiveActiveEventIdRef.current = null;
            }

            qpLiveActiveEventIdRef.current = ev.internalId;
            let qpPlayCount = 0;
            const runQpLiveLoop = async () => {
              if (qpLiveActiveEventIdRef.current !== ev.internalId) return;
              if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
                const { result } = await soundPlayer.playForAssignment(
                  soundsRef.current,
                  'qp_live',
                  settings.soundMasterEnabled,
                  settings.soundMasterVolume,
                  { stopPrevious: false, tag: 'qp_live' }
                );
                if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
              }
              qpPlayCount++;
              if (qpPlayCount < 6 && qpLiveActiveEventIdRef.current === ev.internalId) {
                qpLiveLoopTimerRef.current = setTimeout(runQpLiveLoop, 10_000);
              }
            };
            void runQpLiveLoop();
            qpLiveStopTimerRef.current = setTimeout(() => {
              if (qpLiveActiveEventIdRef.current === ev.internalId) {
                qpLiveActiveEventIdRef.current = null;
                if (qpLiveLoopTimerRef.current) {
                  clearTimeout(qpLiveLoopTimerRef.current);
                  qpLiveLoopTimerRef.current = null;
                }
              }
              qpLiveStopTimerRef.current = null;
            }, 60_000);
          }

          if (isRecentRealEvent) {
            addLog(
              'eventos',
              `Nuevo evento ${isLiveAuto ? 'detectado en vivo' : 'publicado'} (${ev.source}): ${formatMagnitude(ev.magnitude, ev.magnitudeType)} en ${ev.province}`,
              mag >= 4.5 || isLiveAuto ? 'warning' : 'info',
              ev.internalId
            );
          }

          if (isRecentRealEvent && (isLiveAuto || mag >= settings.notificationRules.minMagnitudeAlert)) {
            const prio: PriorityLevel = mag >= 5.0 ? 1 : mag >= 4.0 || isLiveAuto ? 2 : 3;
            addNotification({
              type: isLiveAuto ? 'nueva_localizacion_hipocentral' : 'evento_nuevo',
              priority: prio,
              relatedEventId: ev.internalId,
              source: ev.source,
              description: `Nuevo evento sísmico en ${ev.province} (${ev.region}): ${
                ev.magnitude !== null ? formatMagnitude(ev.magnitude, ev.magnitudeType) : 'Magnitud en cálculo'
              }.`,
              dedupeKey: newEventDedupe,
              eventTimestampUtc: ev.originTimeUtc,
            });

            if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
              const magKey = getMagnitudeSoundKey(mag);
              const importanceKey: SoundAssignmentKey =
                mag >= 4.5 ? 'eventos_importantes' : 'eventos_normales';
              const hasMagSound = soundsRef.current.some(
                (s) => s.enabled && s.assignedTo.includes(magKey)
              );
              const hasImportanceSound = soundsRef.current.some(
                (s) => s.enabled && s.assignedTo.includes(importanceKey)
              );
              if (hasMagSound) {
                void soundPlayer
                  .playForAssignment(
                    soundsRef.current,
                    magKey,
                    settings.soundMasterEnabled,
                    settings.soundMasterVolume,
                    { stopPrevious: false, tag: 'magnitude' }
                  )
                  .then(({ result }) => {
                    if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                  });
              }
              if (hasImportanceSound) {
                const delayMs = hasMagSound ? 450 : 0;
                const playImportance = () => {
                  const cur = settingsRef.current;
                  if (cur.notificationRules.muted || !cur.soundMasterEnabled) return;
                  void soundPlayer
                    .playForAssignment(
                      soundsRef.current,
                      importanceKey,
                      cur.soundMasterEnabled,
                      cur.soundMasterVolume,
                      { stopPrevious: false, tag: 'event_importance' }
                    )
                    .then(({ result }) => {
                      if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                    });
                };
                if (delayMs > 0) {
                  const timer = setTimeout(() => {
                    pendingSoundTimersRef.current.delete(timer);
                    playImportance();
                  }, delayMs);
                  pendingSoundTimersRef.current.add(timer);
                } else {
                  playImportance();
                }
              }
            }

            const liveOngoing = evaluateLiveWaveEligibility({
              event: ev,
              stations: stationsRef.current,
              vpKmS: settings.vpKmS,
              vsKmS: settings.vsKmS,
            }).eligible;

            if (liveOngoing && settings.voiceSettings.enabledCategories.sismo_en_curso !== false) {
              speechQueue.enqueue({
                eventType: 'sismo_en_curso',
                priority: 2,
                text: buildAnnouncementText('sismo_en_curso', ev),
                dedupeKey: `ongoing-${ev.internalId}`,
              });
            } else if (settings.voiceSettings.enabledCategories.nuevo_evento !== false) {
              speechQueue.enqueue({
                eventType: 'nuevo_evento',
                priority: prio,
                text: buildAnnouncementText('nuevo_evento', ev),
                dedupeKey: `new-${ev.internalId}`,
              });
            }

            if (mag >= 5.5 && !shakingFiredRef.current.has(ev.internalId)) {
              shakingFiredRef.current.add(ev.internalId);
              setShakingAlertEvent(ev);
              addNotification({
                type: 'sacudida_esperada',
                priority: 1,
                relatedEventId: ev.internalId,
                source: ev.source,
                description: `Sacudida esperada en ${ev.province}: ${formatMagnitude(ev.magnitude, ev.magnitudeType)}. ¡Agáchate, cúbrete y sujétate!`,
                dedupeKey: `shaking-${ev.internalId}`,
                eventTimestampUtc: ev.originTimeUtc,
              });
              if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
                void soundPlayer
                  .playForAssignment(
                    soundsRef.current,
                    'sacudida_esperada',
                    settings.soundMasterEnabled,
                    settings.soundMasterVolume,
                    { stopPrevious: false, tag: 'sacudida_esperada' }
                  )
                  .then(({ result }) => {
                    if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                  });
              }
              if (settings.voiceSettings.enabledCategories.sacudida_esperada !== false) {
                speechQueue.enqueue({
                  eventType: 'sacudida_esperada',
                  priority: 1,
                  text: buildAnnouncementText('sacudida_esperada', ev),
                  dedupeKey: `voice-shaking-${ev.internalId}`,
                });
              }
            }
          }

          // Auto-start real-time wave tracking or recent bulletin P/S replay (< 15 min)
          startWavePlaybackForEvent(ev);
        } else {
          const prevCorrCount = prev.corrections?.length ?? 0;
          const nextCorrCount = ev.corrections?.length ?? 0;
          const latestCorr =
            nextCorrCount > prevCorrCount ? ev.corrections?.[nextCorrCount - 1] : undefined;

          const magChanged =
            prev.magnitude !== ev.magnitude &&
            ev.magnitude !== null &&
            Math.abs((prev.magnitude ?? 0) - ev.magnitude) >= 0.1;
          const locChanged =
            Math.abs(prev.latitude - ev.latitude) > 0.008 ||
            Math.abs(prev.longitude - ev.longitude) > 0.008;
          const depthChanged =
            prev.depthKm !== ev.depthKm &&
            ev.depthKm !== null &&
            Math.abs((prev.depthKm ?? 0) - ev.depthKm) >= 0.5;
          const originChanged = prev.originTimeUtc !== ev.originTimeUtc;

          const prevPeakMmi = getEventPeakMmi(prev);
          const updatedPeakMmi = getEventPeakMmi(ev);
          const mmiMapChanged =
            (ev.mmiMap?.length ?? 0) > (prev.mmiMap?.length ?? 0) ||
            Math.abs(updatedPeakMmi - prevPeakMmi) >= 0.1;

          if (latestCorr || magChanged || locChanged || depthChanged || originChanged || mmiMapChanged) {
            known.set(ev.internalId, ev);
            const corrLabel = latestCorr?.label || `Actualización (${ev.source})`;
            const corrTs = latestCorr?.timestampUtc || ev.publishedTimeUtc || ev.originTimeUtc;
            const corrDedupe = `upd-${ev.internalId}-${nextCorrCount}-${ev.magnitude ?? 'na'}-${ev.latitude.toFixed(2)}`;
            const shouldNotifyCorr = shouldEmitEventNotification({
              eventTimestampUtc: corrTs,
              dedupeKey: corrDedupe,
              persistedSeenKeys: persistedNotifiedKeysRef.current,
              isSimulated: ev.isSimulated,
            });
            addLog(
              'eventos',
              `${corrLabel} en ${ev.province}: ${latestCorr?.summary || formatMagnitude(ev.magnitude, ev.magnitudeType)}`,
              'info',
              ev.internalId
            );
            if (shouldNotifyCorr) {
              addNotification({
                type: latestCorr ? 'correccion_sismo' : magChanged ? 'magnitud_revisada' : 'localizacion_actualizada',
                priority: 3,
                relatedEventId: ev.internalId,
                source: latestCorr?.sourceStationOrAgency || ev.source,
                description: latestCorr
                  ? `${latestCorr.label} en ${ev.province}: ${latestCorr.summary}`
                  : magChanged
                  ? `Magnitud revisada a ${formatMagnitude(ev.magnitude, ev.magnitudeType)} en ${ev.province}.`
                  : `Localización actualizada en ${ev.province}.`,
                dedupeKey: corrDedupe,
                eventTimestampUtc: corrTs,
              });
            }

            if (shouldNotifyCorr && !settings.notificationRules.muted && settings.soundMasterEnabled) {
              const key: SoundAssignmentKey = latestCorr ? 'correcciones' : 'actualizaciones';
              void soundPlayer
                .playForAssignment(soundsRef.current, key, settings.soundMasterEnabled, settings.soundMasterVolume, {
                  stopPrevious: false,
                  tag: key,
                })
                .then(({ result }) => {
                  if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                });
            }

            // Evaluar umbrales MMI IV / V independientemente en actualizaciones recientes (sin depender de magnitud o dedupe de corrección)
            const originMs = new Date(ev.originTimeUtc).getTime();
            const isRecentMmiUpdate =
              Boolean(ev.isSimulated) ||
              (Number.isFinite(originMs) && Date.now() - originMs <= 15 * 60 * 1000);
            if (isRecentMmiUpdate) {
              const updMmiKeys = evaluateEventMmiAudioTriggers({
                eventId: ev.internalId,
                peakMmi: updatedPeakMmi,
                assets: soundsRef.current,
                soundMasterEnabled: settings.soundMasterEnabled,
                muted: settings.notificationRules.muted,
                firedSignificativo: mmiSignificativoFiredRef.current,
                firedIntenso: mmiIntensoFiredRef.current,
                persistedSeenKeys: persistedNotifiedKeysRef.current,
              });
              if (updMmiKeys.length > 0) {
                void QuakeStorage.saveNotifiedEventKeys(Array.from(persistedNotifiedKeysRef.current));
                const playedAssetIds = new Set<string>();
                for (const mmiKey of updMmiKeys) {
                  const asset = soundsRef.current.find((s) => s.enabled && s.assignedTo.includes(mmiKey));
                  if (!asset || playedAssetIds.has(asset.id)) continue;
                  playedAssetIds.add(asset.id);
                  void soundPlayer
                    .playAsset(asset, settings.soundMasterVolume, {
                      stopPrevious: false,
                      tag: mmiKey,
                    })
                    .then((result) => {
                      if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                    });
                }
              }
            }

            if (shouldNotifyCorr && latestCorr && settings.voiceSettings.enabledCategories.correccion_sismo !== false) {
              speechQueue.enqueue({
                eventType: 'correccion_sismo',
                priority: 3,
                text: buildAnnouncementText(
                  'correccion_sismo',
                  ev,
                  `${latestCorr.label} para el evento en ${ev.province}: ${latestCorr.summary}.`
                ),
                dedupeKey: `corr-${ev.internalId}-${latestCorr.correctionNumber}`,
              });
            } else if (shouldNotifyCorr && magChanged && settings.voiceSettings.enabledCategories.magnitud_revisada !== false) {
              speechQueue.enqueue({
                eventType: 'magnitud_revisada',
                priority: 3,
                text: buildAnnouncementText('magnitud_revisada', ev),
                dedupeKey: `magrev-${ev.internalId}-${ev.magnitude?.toFixed(1)}`,
              });
            } else if (shouldNotifyCorr && locChanged && settings.voiceSettings.enabledCategories.actualizacion_localizacion !== false) {
              speechQueue.enqueue({
                eventType: 'actualizacion_localizacion',
                priority: 3,
                text: buildAnnouncementText('actualizacion_localizacion', ev),
                dedupeKey: `locupd-${ev.internalId}-${ev.latitude.toFixed(2)}-${ev.longitude.toFixed(2)}`,
              });
            }
          } else if (ev.revisions.length > prev.revisions.length) {
            known.set(ev.internalId, ev);
            const relocDedupe = `reloc-${ev.internalId}-v${ev.revisions.length}`;
            const shouldAnnounceReloc = shouldEmitEventNotification({
              eventTimestampUtc: ev.originTimeUtc,
              dedupeKey: relocDedupe,
              persistedSeenKeys: persistedNotifiedKeysRef.current,
              isSimulated: ev.isSimulated,
            });
            if (shouldAnnounceReloc && settings.voiceSettings.enabledCategories.relocalizacion !== false) {
              speechQueue.enqueue({
                eventType: 'relocalizacion',
                priority: 3,
                text: buildAnnouncementText('relocalizacion', ev),
                dedupeKey: relocDedupe,
              });
            }
          }
        }
      }
    },
    [
      addLog,
      addNotification,
      settings.notificationRules,
      settings.soundMasterEnabled,
      settings.soundMasterVolume,
      settings.voiceSettings.enabledCategories,
      settings.vpKmS,
      settings.vsKmS,
      setPinnedEventIdSync,
    ]
  );

  const fetchEventsNow = useCallback(
    async (forceRefresh = false) => {
      if (inFlightEventsFetchRef.current && !forceRefresh) return;
      inFlightEventsFetchRef.current = true;
      if (forceRefresh) setIsPolling(true);
      try {
        const res = await fetch(forceRefresh ? '/api/events/refresh' : '/api/events', {
          method: forceRefresh ? 'POST' : 'GET',
        });
        const contentType = res.headers.get('content-type') || '';
        if (!contentType.includes('application/json')) {
          throw new Error(`Respuesta no JSON del servidor (HTTP ${res.status})`);
        }
        const data = (await res.json()) as {
          events?: SeismicEvent[];
          institutionalBulletins?: SeismicEvent[];
          sources?: DataSourceInfo[];
          lastPollUtc?: string | null;
          error?: string;
        };
        if (data.institutionalBulletins) {
          setInstitutionalBulletins(data.institutionalBulletins);
        }
        if (data.events && data.sources) {
          const snapshotKey = `${data.lastPollUtc || ''}|${data.events
            .map((e) => `${e.internalId}:${e.revisions?.length || 0}:${e.magnitude ?? ''}:${e.status}`)
            .join(',')}`;
          if (forceRefresh || snapshotKey !== lastSyncedEventsKeyRef.current) {
            lastSyncedEventsKeyRef.current = snapshotKey;
            processIncomingEvents(data.events, data.sources, data.lastPollUtc || null);
          }
          lastEndpointErrorMsRef.current = 0;
        }
        if (data.error) {
          addLog('errores', data.error, 'error');
        } else if (!res.ok) {
          throw new Error(`HTTP ${res.status} en /api/events`);
        }
      } catch (err) {
        const nowMs = Date.now();
        if (nowMs - lastEndpointErrorMsRef.current > 90_000) {
          lastEndpointErrorMsRef.current = nowMs;
          addLog(
            'errores',
            'Error consultando endpoint de eventos /api/events (reintento automático activo)',
            'error',
            undefined,
            err instanceof Error ? err.message : undefined
          );
        }
      } finally {
        inFlightEventsFetchRef.current = false;
        if (forceRefresh) setIsPolling(false);
      }
    },
    [addLog, processIncomingEvents]
  );

  const fetchStationsNow = useCallback(
    async (forceRefresh = false) => {
      setRefreshingStations(true);
      try {
        const res = await fetch(`/api/stations${forceRefresh ? '?refresh=1' : ''}`);
        if (!res.ok) {
          throw new Error(`Error HTTP ${res.status} al consultar /api/stations`);
        }
        const data = (await res.json()) as {
          stations?: SeismicStation[];
          networks?: NetworkRegistryEntry[];
          sources?: DataSourceInfo[];
        };
        if (data.stations) {
          setStations(data.stations);
          setSelectedStation((cur) => (cur ? data.stations!.find((s) => s.id === cur.id) || cur : null));
        }
        if (data.networks) setNetworks(data.networks);
        if (data.sources) setSources(data.sources);
        addLog(
          'fuentes',
          `Inventario de estaciones actualizado (${data.stations?.length ?? 0} estaciones)`,
          'info'
        );
      } catch (err) {
        addLog(
          'errores',
          'Error consultando estaciones /api/stations',
          'error',
          undefined,
          err instanceof Error ? err.message : undefined
        );
      } finally {
        setRefreshingStations(false);
      }
    },
    [addLog]
  );

  const handleLiveDetections = useCallback(
    (
      rawIncomingDets: DetectionResult[],
      rawIncomingPicks: PhasePick[],
      rawIncomingCandidates?: EarlyCandidateEvent[],
      incomingLatency?: PipelineLatencyMetrics | null
    ) => {
      const hiddenNow = new Set(hiddenStationIdsRef.current.map((s) => s.toUpperCase()));
      const isHiddenSta = (network: string, station: string): boolean => {
        if (hiddenNow.size === 0) return false;
        const net = (network || '').toUpperCase();
        const code = (station || '').toUpperCase();
        return hiddenNow.has(`${net}.${code}`) || hiddenNow.has(code);
      };
      const incomingDets =
        hiddenNow.size === 0
          ? rawIncomingDets
          : rawIncomingDets.filter((d) => !isHiddenSta(d.network, d.station));
      const incomingPicks =
        hiddenNow.size === 0
          ? rawIncomingPicks
          : rawIncomingPicks.filter((p) => !isHiddenSta(p.network, p.station));
      const incomingCandidates =
        rawIncomingCandidates && hiddenNow.size > 0
          ? rawIncomingCandidates
              .map((c) => {
                const stations = c.stations.filter((staId) => {
                  const upper = staId.toUpperCase();
                  const [n = '', cd = upper] = upper.includes('.') ? upper.split('.') : ['', upper];
                  return !isHiddenSta(n, cd);
                });
                const detections = c.detections.filter((d) => !isHiddenSta(d.network, d.station));
                const picks = c.picks.filter((p) => !isHiddenSta(p.network, p.station));
                if (
                  stations.length === c.stations.length &&
                  detections.length === c.detections.length &&
                  picks.length === c.picks.length
                ) {
                  return c;
                }
                return { ...c, stations, detections, picks };
              })
              .filter((c) => c.stage !== 'en_evaluacion' || c.stations.length >= 2)
          : rawIncomingCandidates;

      if (incomingCandidates) {
        setEarlyCandidates(incomingCandidates);
        for (const cand of incomingCandidates) {
          const stageKey = `${cand.candidateId}:${cand.stage}`;
          if (!seenEarlyCandidateIdsRef.current.has(stageKey)) {
            seenEarlyCandidateIdsRef.current.add(stageKey);
            if (cand.stage === 'en_evaluacion' || cand.stage === 'cluster_validado') {
              addLog(
                'procesamiento',
                cand.stage === 'en_evaluacion'
                  ? `Posible sismo detectado EN EVALUACIÓN (STA/LTA ≥ ${(settings.staLtaTriggerRatio ?? 7.0).toFixed(1)}): ${cand.stations.join(' + ')} (${cand.compatibilitySummary.notes})`
                  : `Clúster STA/LTA validado (${cand.stations.join(' + ')}): ${cand.status}`,
                'warning',
                cand.linkedEventId,
                stageKey
              );

              const nowMs = Date.now();
              if (
                nowMs - lastLiveClusterAlertMsRef.current > 15_000 &&
                !settings.notificationRules.muted &&
                settings.soundMasterEnabled
              ) {
                lastLiveClusterAlertMsRef.current = nowMs;
                void soundPlayer
                  .playForAssignment(
                    soundsRef.current,
                    'cluster_activacion',
                    settings.soundMasterEnabled,
                    settings.soundMasterVolume,
                    { stopPrevious: false }
                  )
                  .then(({ result }) => {
                    if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                  });
              }

              if (settings.voiceSettings.enabledCategories.deteccion_automatica !== false) {
                speechQueue.enqueue({
                  eventType: 'deteccion_automatica',
                  priority: 2,
                  text: `Posible sismo detectado en ${cand.stations.join(' y ')}. Evaluación en tiempo real iniciada.`,
                  dedupeKey: `voice-cand-${cand.candidateId}`,
                });
              }
            }
          }
        }
      }
      if (incomingLatency) {
        setLatencyMetrics(incomingLatency);
      }
      if (incomingDets.length === 0 && incomingPicks.length === 0) return;
      if (incomingDets.length > 0) {
        const prevDets = detectionsRef.current;
        setDetections((prev) => mergeUniqueById(incomingDets, prev, 100));
        for (const det of incomingDets) {
          const detKey = `${det.network}.${det.station}.${det.detectedAtUtc.slice(0, 19)}`;
          if (!seenDetectionKeysRef.current.has(detKey)) {
            seenDetectionKeysRef.current.add(detKey);
            const usedThresh = det.staLtaThresholdUsed ?? settings.staLtaTriggerRatio ?? 7.0;
            addLog(
              'procesamiento',
              `Detección STA/LTA ≥ ${usedThresh.toFixed(1)} en ${det.network}.${det.station}.${det.channel}: ratio ${det.staLtaRatio.toFixed(1)} (${det.quality} · ${det.dataSource})`,
              'info',
              undefined,
              detKey
            );
          }
        }

        const nowMs = Date.now();
        const decision = evaluateDetectionClusterAlert({
          incomingDetections: incomingDets,
          recentDetections: prevDets,
          clusterMinStations: Math.max(1, Math.min(6, settings.clusterMinStations ?? 3)),
          hasVisibleWavefront: wavePlayingRef.current,
          nowMs,
        });

        // Trigger alert when either confirmed cluster (>= minStations) OR 2-station early candidate is active
        if (decision.isCluster || decision.isEarlyCandidateTwoStations) {
          const sortedClusterStations = decision.clusterStations.slice().sort();
          const clusterBucket = `cluster-${sortedClusterStations.join(',')}-${Math.floor(nowMs / 15_000)}`;
          if (!seenClusterLogKeysRef.current.has(clusterBucket)) {
            seenClusterLogKeysRef.current.add(clusterBucket);
            addLog(
              'procesamiento',
              decision.isCluster
                ? `Clúster sísmico activado por detecciones STA/LTA (${decision.clusterStationCount} estaciones: ${decision.clusterStations.join(', ')})`
                : `Posible sismo detectado en 2 estaciones STA/LTA (${decision.clusterStations.join(', ')}). En evaluación inmediata.`,
              'success',
              undefined,
              clusterBucket
            );
          }
          const canEmitClusterAlert = nowMs - lastLiveClusterAlertMsRef.current > 15_000;
          const shouldPlaySoundNow =
            canEmitClusterAlert &&
            decision.shouldPlayClusterSound &&
            !settings.notificationRules.muted &&
            settings.soundMasterEnabled;
          const shouldSpeakNow =
            canEmitClusterAlert &&
            decision.shouldSpeakClusterAlert &&
            settings.voiceSettings.enabledCategories.deteccion_automatica !== false;

          if (shouldPlaySoundNow || shouldSpeakNow) {
            lastLiveClusterAlertMsRef.current = nowMs;
          }

          if (shouldPlaySoundNow) {
            void soundPlayer
              .playForAssignment(
                soundsRef.current,
                'cluster_activacion',
                settings.soundMasterEnabled,
                settings.soundMasterVolume,
                { stopPrevious: false }
              )
              .then(({ result }) => {
                if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
              });
          }

          if (shouldSpeakNow) {
            speechQueue.enqueue({
              eventType: 'deteccion_automatica',
              priority: 2,
              text: buildAnnouncementText(
                'deteccion_automatica',
                undefined,
                decision.isCluster
                  ? `Clúster sísmico activo detectado simultáneamente en ${decision.clusterStationCount} estaciones: ${decision.clusterStations.join(', ')}.`
                  : `Posible sismo detectado. Detección simultánea en ${decision.clusterStations.join(' y ')}.`
              ),
              dedupeKey: `fdsn-cluster-${sortedClusterStations.join('-')}`,
            });
          }
        }
      }
      if (incomingPicks.length > 0) {
        setPicks((prev) => mergeUniqueById(incomingPicks, prev, 100));
      }
    },
    [
      addLog,
      settings.clusterMinStations,
      settings.staLtaTriggerRatio,
      settings.notificationRules.muted,
      settings.soundMasterEnabled,
      settings.soundMasterVolume,
      settings.voiceSettings.enabledCategories.deteccion_automatica,
    ]
  );

  const processIncomingEventsRef = useRef(processIncomingEvents);
  processIncomingEventsRef.current = processIncomingEvents;
  const handleLiveDetectionsRef = useRef(handleLiveDetections);
  handleLiveDetectionsRef.current = handleLiveDetections;

  // Initial fetch + SSE real-time stream + fast 2s local snapshot sync
  useEffect(() => {
    void fetchEventsNow(false);
    void fetchStationsNow(false);

    const sse = new EventSource('/api/stream');
    sse.onopen = () => setSseConnected(true);
    sse.onerror = () => setSseConnected(false);
    sse.addEventListener('events_update', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          events: SeismicEvent[];
          institutionalBulletins?: SeismicEvent[];
          sources: DataSourceInfo[];
          lastPollUtc: string | null;
          discardedEvents?: DiscardedEventRecord[];
          discardMetrics?: DiscardAccuracyMetrics | null;
          earlyCandidates?: EarlyCandidateEvent[];
          latencyMetrics?: PipelineLatencyMetrics | null;
        };
        if (payload.institutionalBulletins) {
          setInstitutionalBulletins(payload.institutionalBulletins);
        }
        if (payload.discardMetrics) {
          setDiscardMetrics(payload.discardMetrics);
        }
        if (payload.discardedEvents) {
          const nextDiscarded = new Set<string>();
          for (const d of payload.discardedEvents) {
            if (d.restoredAtUtc) continue;
            const wasSeen = seenDiscardedIdsRef.current.has(d.internalId);
            nextDiscarded.add(d.internalId);
            knownEventsRef.current.delete(d.internalId);
            if (!wasSeen) {
              seenDiscardedIdsRef.current.add(d.internalId);
              addLog(
                'procesamiento',
                `Evento descartado (${d.discardOrigin === 'manual' ? 'manual' : 'automático'} · ${d.internalId}): ${d.reason}`,
                'warning',
                d.internalId
              );
            }
          }
          discardedIdsRef.current = nextDiscarded;
          setDiscardedEvents(payload.discardedEvents);
          setShakingAlertEvent((cur) =>
            cur && discardedIdsRef.current.has(cur.internalId) ? null : cur
          );
          if (qpLiveActiveEventIdRef.current && discardedIdsRef.current.has(qpLiveActiveEventIdRef.current)) {
            soundPlayer.stop('qp_live');
            qpLiveActiveEventIdRef.current = null;
            if (qpLiveLoopTimerRef.current) {
              clearTimeout(qpLiveLoopTimerRef.current);
              qpLiveLoopTimerRef.current = null;
            }
            if (qpLiveStopTimerRef.current) {
              clearTimeout(qpLiveStopTimerRef.current);
              qpLiveStopTimerRef.current = null;
            }
          }
        }
        processIncomingEventsRef.current(payload.events, payload.sources, payload.lastPollUtc);
        if (payload.earlyCandidates) setEarlyCandidates(payload.earlyCandidates);
        if (payload.latencyMetrics) setLatencyMetrics(payload.latencyMetrics);
      } catch {
        // ignore malformed SSE frame
      }
    });

    sse.addEventListener('detections_update', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          detections?: DetectionResult[];
          picks?: PhasePick[];
          earlyCandidates?: EarlyCandidateEvent[];
          latencyMetrics?: PipelineLatencyMetrics | null;
        };
        handleLiveDetectionsRef.current(
          payload.detections || [],
          payload.picks || [],
          payload.earlyCandidates,
          payload.latencyMetrics
        );
      } catch {
        // ignore malformed SSE frame
      }
    });

    sse.addEventListener('seedlink_status', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          stations?: SeismicStation[];
          sources?: DataSourceInfo[];
        };
        if (payload.stations && payload.stations.length > 0) {
          setStations(payload.stations);
          setSelectedStation((cur) => (cur ? payload.stations!.find((s) => s.id === cur.id) || cur : null));
        }
        if (payload.sources && payload.sources.length > 0) {
          setSources(payload.sources);
        }
      } catch {
        // ignore malformed SeedLink SSE frame
      }
    });

    sse.addEventListener('heartbeat', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          lastPollUtc?: string | null;
        };
        if (payload.lastPollUtc) {
          setLastPollUtc(payload.lastPollUtc);
        }
      } catch {
        // ignore malformed heartbeat frame
      }
    });

    return () => {
      setSseConnected(false);
      sse.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!settingsLoaded) return;
    // When SSE is open, real-time events_update/detections_update push immediately without 1s HTTP polling;
    // reconcile cached state on the user's configured pollIntervalSec (faster recovery if SSE drops).
    const baseMs = Math.max(20_000, settings.pollIntervalSec * 1000);
    const ms = sseConnected ? Math.max(30_000, baseMs) : baseMs;
    const id = setInterval(() => {
      void fetchEventsNow(false);
    }, ms);
    return () => clearInterval(id);
  }, [settingsLoaded, settings.pollIntervalSec, sseConnected, fetchEventsNow]);

  // Keep server institutional preliminary threshold synchronized with user settings
  useEffect(() => {
    if (!settingsLoaded) return;
    const policy = settings.institutionalPrelimFilter || { enabled: true, minMagnitude: 4.5 };
    let active = true;
    void fetch('/api/settings/prelim-policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(policy),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (
          data: {
            events?: SeismicEvent[];
            institutionalBulletins?: SeismicEvent[];
            sources?: DataSourceInfo[];
            lastPollUtc?: string | null;
          } | null
        ) => {
          if (!active) return;
          if (data?.institutionalBulletins) {
            setInstitutionalBulletins(data.institutionalBulletins);
          }
          if (!data?.events || !data?.sources) return;
          processIncomingEventsRef.current(data.events, data.sources, data.lastPollUtc || null);
        }
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [
    settingsLoaded,
    settings.institutionalPrelimFilter?.enabled,
    settings.institutionalPrelimFilter?.minMagnitude,
  ]);

  // Keep backend seismic locator / cluster / live STA-LTA threshold policy synchronized with user settings
  useEffect(() => {
    if (!settingsLoaded) return;
    const thresholdCheck = validateStaLtaThreshold(settings.staLtaTriggerRatio);
    void fetch('/api/settings/engine-policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clusterMinStations: Math.max(1, Math.min(6, settings.clusterMinStations ?? 3)),
        vpKmS: settings.vpKmS,
        vsKmS: settings.vsKmS,
        staLtaTriggerRatio: thresholdCheck.value,
      }),
    }).catch(() => {});
  }, [
    settingsLoaded,
    settings.clusterMinStations,
    settings.vpKmS,
    settings.vsKmS,
    settings.staLtaTriggerRatio,
  ]);

  // Startup race guard: if a live QuakePa event arrives before stations finish loading,
  // start live wave propagation strictly at its real wall-clock elapsed time once stations arrive.
  useEffect(() => {
    if (simulationActive || wavePlaying || stations.length === 0 || realEvents.length === 0) return;
    const latest = realEvents[0];
    if (!latest || autoPlayedIdsRef.current.has(latest.internalId)) return;

    const elig = evaluateLiveWaveEligibility({
      event: latest,
      stations,
      vpKmS: settings.vpKmS,
      vsKmS: settings.vsKmS,
    });
    if (!elig.eligible || !elig.lifecycle) return;

    autoPlayedIdsRef.current.add(latest.internalId);
    setSelectedEvent(latest);
    waveSoundFiredRef.current = { eventId: latest.internalId, p: false, s: false, cluster: false };

    setWaveIsReplay(false);
    setWaveElapsedSec(elig.realElapsedSec);
    setWavePlaying(true);
    if (settings.voiceSettings.enabledCategories.sismo_en_curso !== false) {
      speechQueue.enqueue({
        eventType: 'sismo_en_curso',
        priority: 2,
        text: buildAnnouncementText(
          'sismo_en_curso',
          latest,
          `Tiempo estimado de llegada a Ciudad de Panamá: ${elig.lifecycle.panamaCitySArrivalSec.toFixed(0)} segundos.`
        ),
        dedupeKey: `ongoing-${latest.internalId}`,
      });
    }
  }, [
    simulationActive,
    wavePlaying,
    stations,
    realEvents,
    settings.vpKmS,
    settings.vsKmS,
    settings.voiceSettings.enabledCategories.sismo_en_curso,
  ]);

  const activeDiscardedIdSet = useMemo(
    () =>
      new Set(
        discardedEvents.filter((d) => !d.restoredAtUtc).map((d) => d.internalId)
      ),
    [discardedEvents]
  );

  // Full Panama Seismic Catalog retains discarded events (clearly flagged) for archival transparency
  const panamaCatalogEvents = useMemo(
    () => mergeDiscardedIntoCatalog(realEvents, discardedEvents),
    [realEvents, discardedEvents]
  );

  // OperationsCenter displays QuakePa-detected events (including those subsequently reconciled
  // with institutional bulletins) plus active isolated simulation events during Test Mode.
  const isQuakePaSovereignEvent = (ev: SeismicEvent): boolean =>
    ev.internalId.startsWith('qp-live-') ||
    Boolean(ev.reconciledFromId?.startsWith('qp-live-')) ||
    Boolean(ev.quakePaPreliminary);

  const displayedOpsEvents = useMemo(() => {
    const activeRealQuakePa = filterOutDiscardedEvents(realEvents, activeDiscardedIdSet).filter(
      (ev) => isQuakePaSovereignEvent(ev) && !deletedLiveIdsRef.current.has(ev.internalId)
    );
    const base =
      simulationActive && simulatedEvents.length > 0
        ? [...simulatedEvents, ...activeRealQuakePa]
        : activeRealQuakePa;
    return base.map((ev) =>
      ev.mmiMap && ev.mmiMap.length > 0
        ? ev
        : {
            ...ev,
            mmiMap: computePanamaShakeMap(ev),
            shakeMapOrigin: ev.magnitude !== null ? ('Calculado (GMPE + GMICE)' as const) : undefined,
          }
    );
  }, [simulationActive, simulatedEvents, realEvents, activeDiscardedIdSet]);

  const opsSelectedEvent = useMemo(() => {
    if (
      selectedEvent &&
      (displayedOpsEvents.some((e) => e.internalId === selectedEvent.internalId) ||
        pinnedEventId === selectedEvent.internalId)
    ) {
      return selectedEvent;
    }
    return displayedOpsEvents[0] || null;
  }, [selectedEvent, displayedOpsEvents, pinnedEventId]);

  const latestOpsRealEvent = useMemo(
    () =>
      filterOutDiscardedEvents(realEvents, activeDiscardedIdSet).find((ev) =>
        isQuakePaSovereignEvent(ev)
      ) || null,
    [realEvents, activeDiscardedIdSet]
  );

  const visibleStations = useMemo(
    () => filterVisiblePanamaStations(stations),
    [stations]
  );

  const hiddenStationIds = useMemo(
    () => settings.hiddenStationIds ?? [],
    [settings.hiddenStationIds]
  );

  const hiddenStationIdSet = useMemo(
    () => new Set(hiddenStationIds.map((s) => s.toUpperCase())),
    [hiddenStationIds]
  );

  const opsVisibleStations = useMemo(
    () =>
      visibleStations.filter(
        (s) =>
          !hiddenStationIdSet.has(s.id.toUpperCase()) &&
          !hiddenStationIdSet.has(s.code.toUpperCase())
      ),
    [visibleStations, hiddenStationIdSet]
  );

  const opsClusterReferenceStations = useMemo(
    () =>
      stations.filter(
        (s) =>
          !hiddenStationIdSet.has(s.id.toUpperCase()) &&
          !hiddenStationIdSet.has(s.code.toUpperCase())
      ),
    [stations, hiddenStationIdSet]
  );

  const opsDetections = useMemo(
    () =>
      detections.filter((d) => {
        const net = (d.network || '').toUpperCase();
        const code = (d.station || '').toUpperCase();
        return !hiddenStationIdSet.has(`${net}.${code}`) && !hiddenStationIdSet.has(code);
      }),
    [detections, hiddenStationIdSet]
  );

  const opsEarlyCandidates = useMemo(() => {
    if (hiddenStationIdSet.size === 0) return earlyCandidates;
    return earlyCandidates
      .map((c) => {
        const filteredStations = c.stations.filter((staId) => {
          const upper = staId.toUpperCase();
          const code = upper.includes('.') ? upper.split('.')[1] : upper;
          return !hiddenStationIdSet.has(upper) && !hiddenStationIdSet.has(code);
        });
        const filteredDets = c.detections.filter((d) => {
          const net = (d.network || '').toUpperCase();
          const code = (d.station || '').toUpperCase();
          return !hiddenStationIdSet.has(`${net}.${code}`) && !hiddenStationIdSet.has(code);
        });
        const filteredPicks = c.picks.filter((p) => {
          const net = (p.network || '').toUpperCase();
          const code = (p.station || '').toUpperCase();
          return !hiddenStationIdSet.has(`${net}.${code}`) && !hiddenStationIdSet.has(code);
        });
        if (
          filteredStations.length === c.stations.length &&
          filteredDets.length === c.detections.length &&
          filteredPicks.length === c.picks.length
        ) {
          return c;
        }
        return {
          ...c,
          stations: filteredStations,
          detections: filteredDets,
          picks: filteredPicks,
        };
      })
      .filter((c) => c.stage !== 'en_evaluacion' || c.stations.length >= 2);
  }, [earlyCandidates, hiddenStationIdSet]);

  const opsVisibleStationsRef = useRef<SeismicStation[]>([]);
  opsVisibleStationsRef.current = opsVisibleStations;

  const activeWaveLifecycle = useMemo(() => {
    if (!opsSelectedEvent) return null;
    return computeEventWaveLifecycle({
      epicenterLat: opsSelectedEvent.latitude,
      epicenterLon: opsSelectedEvent.longitude,
      depthKm: opsSelectedEvent.depthKm ?? 10,
      stations: opsVisibleStations,
      vpKmS: settings.vpKmS,
      vsKmS: settings.vsKmS,
      magnitude: opsSelectedEvent.magnitude,
      elapsedSec: waveElapsedSec,
    });
  }, [
    opsSelectedEvent,
    opsVisibleStations,
    settings.vpKmS,
    settings.vsKmS,
    waveElapsedSec,
  ]);

  const prevSelectedOriginRef = useRef<{ id: string; origin: string } | null>(null);

  // Dynamically re-sync live wave radius/timing whenever automatic relocation updates originTimeUtc or depthKm
  useEffect(() => {
    if (!opsSelectedEvent) {
      prevSelectedOriginRef.current = null;
      return;
    }
    const prev = prevSelectedOriginRef.current;
    if (!prev || prev.id !== opsSelectedEvent.internalId) {
      prevSelectedOriginRef.current = {
        id: opsSelectedEvent.internalId,
        origin: opsSelectedEvent.originTimeUtc,
      };
      return;
    }
    if (prev.origin !== opsSelectedEvent.originTimeUtc) {
      prevSelectedOriginRef.current = {
        id: opsSelectedEvent.internalId,
        origin: opsSelectedEvent.originTimeUtc,
      };
      if (wavePlaying && !waveIsReplay && !opsSelectedEvent.isSimulated && !opsSelectedEvent.isHistorical) {
        const liveSec = computeLiveEventElapsedSec({
          event: opsSelectedEvent,
          stations: opsVisibleStationsRef.current,
          nowMs: Date.now(),
          vpKmS: settings.vpKmS,
          vsKmS: settings.vsKmS,
        });
        setWaveElapsedSec((prev) => Math.max(prev, liveSec));
      }
    }
  }, [opsSelectedEvent, wavePlaying, waveIsReplay]);

  const opsSelectedEventRef = useRef<SeismicEvent | null>(null);
  opsSelectedEventRef.current = opsSelectedEvent;

  // Automatically start wave playback for live ongoing events when selected
  useEffect(() => {
    if (opsSelectedEvent && isQuakePaLiveEvent(opsSelectedEvent) && activeWaveLifecycle && !activeWaveLifecycle.isFinished) {
      setWavePlaying(true);
      setWaveIsReplay(false);
      const liveSec = computeLiveEventElapsedSec({
        event: opsSelectedEvent,
        stations: opsVisibleStationsRef.current,
        nowMs: Date.now(),
        vpKmS: settings.vpKmS,
        vsKmS: settings.vsKmS,
      });
      setWaveElapsedSec(liveSec);
    }
  }, [opsSelectedEvent?.internalId]);

  // Wave propagation simulation timer on OperationsCenter (stable on SSE refreshes via primitive deps)
  const selectedEvId = opsSelectedEvent?.internalId;
  const selectedEvLat = opsSelectedEvent?.latitude;
  const selectedEvLon = opsSelectedEvent?.longitude;
  const selectedEvDepth = opsSelectedEvent?.depthKm ?? 10;
  const selectedEvMag = opsSelectedEvent?.magnitude ?? null;

  const selectedEvOriginUtc = opsSelectedEvent?.originTimeUtc;
  const selectedEvIsLiveQp = isQuakePaLiveEvent(opsSelectedEvent);

  // Live real-time events must ALWAYS run at exact 1x real-time physics anchored to wall-clock originTimeUtc
  const effectiveSpeedMultiplier = waveIsReplay || !selectedEvIsLiveQp ? settings.waveSpeedMultiplier : 1.0;

  useEffect(() => {
    if (!wavePlaying || !selectedEvId || selectedEvLat === undefined || selectedEvLon === undefined) return;
    const originMs = selectedEvOriginUtc ? new Date(selectedEvOriginUtc).getTime() : NaN;
    const anchorToWallClock = !waveIsReplay && selectedEvIsLiveQp && Number.isFinite(originMs);
    let lastTick = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dtSec = Math.min(0.5, (now - lastTick) / 1000);
      lastTick = now;
      setWaveElapsedSec((prev) => {
        // Physical lower bound: always read latest event via ref so newly picked S/P stations update the wavefront immediately
        const curEv = opsSelectedEventRef.current;
        const liveMinSec = anchorToWallClock && curEv
          ? computeLiveEventElapsedSec({
              event: curEv,
              stations: opsVisibleStationsRef.current,
              nowMs: Date.now(),
              vpKmS: settings.vpKmS,
              vsKmS: settings.vsKmS,
            })
          : 0;
        const next = anchorToWallClock
          ? Number(Math.max(prev + dtSec * effectiveSpeedMultiplier, liveMinSec).toFixed(2))
          : Number((prev + dtSec * effectiveSpeedMultiplier).toFixed(2));
        const lc = computeEventWaveLifecycle({
          epicenterLat: selectedEvLat,
          epicenterLon: selectedEvLon,
          depthKm: selectedEvDepth,
          stations: opsVisibleStationsRef.current,
          vpKmS: settings.vpKmS,
          vsKmS: settings.vsKmS,
          magnitude: selectedEvMag,
          elapsedSec: next,
        });
        if (lc.isFinished) {
          return prev === lc.eventEndSec ? prev : lc.eventEndSec;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [
    wavePlaying,
    waveIsReplay,
    selectedEvId,
    selectedEvLat,
    selectedEvLon,
    selectedEvDepth,
    selectedEvMag,
    selectedEvOriginUtc,
    selectedEvIsLiveQp,
    opsVisibleStations.length,
    settings.vpKmS,
    settings.vsKmS,
    effectiveSpeedMultiplier,
  ]);

  // Stop wave animation cleanly at end of event & fetch latest institutional bulletin seal
  useEffect(() => {
    if (!wavePlaying || !activeWaveLifecycle?.isFinished || !opsSelectedEvent) return;
    const wasReplay = waveIsReplay;
    setWavePlaying(false);
    setWaveIsReplay(false);
    setShakingAlertEvent(null);
    addLog(
      'eventos',
      `Propagación finalizada en estaciones activas de Panamá (${opsSelectedEvent.province}); verificando boletín institucional.`,
      'info',
      opsSelectedEvent.internalId
    );
    if (!wasReplay && settings.voiceSettings.enabledCategories.publicacion_institucional !== false) {
      speechQueue.enqueue({
        eventType: 'publicacion_institucional',
        priority: 4,
        isSimulated: opsSelectedEvent.isSimulated,
        text: buildAnnouncementText(
          'publicacion_institucional',
          opsSelectedEvent,
          `Tránsito de ondas completado sobre estaciones activas de Panamá en ${opsSelectedEvent.province}. Fuente ${opsSelectedEvent.source}.`
        ),
        dedupeKey: `wave-done-${opsSelectedEvent.internalId}`,
      });
    }
    if (!wasReplay && !opsSelectedEvent.isSimulated && !opsSelectedEvent.isHistorical) {
      void fetchEventsNow(true);
    }
  }, [
    wavePlaying,
    waveIsReplay,
    activeWaveLifecycle?.isFinished,
    opsSelectedEvent,
    addLog,
    fetchEventsNow,
    settings.voiceSettings.enabledCategories.publicacion_institucional,
  ]);

  // Trigger cluster activation and P/S detection sounds & voices when cluster threshold of active stations is met
  useEffect(() => {
    if (!wavePlaying || !opsSelectedEvent || waveElapsedSec <= 0) return;
    if (waveSoundFiredRef.current.eventId !== opsSelectedEvent.internalId) {
      if (waveSSoundTimerRef.current) {
        clearTimeout(waveSSoundTimerRef.current);
        waveSSoundTimerRef.current = null;
      }
      waveSoundFiredRef.current = { eventId: opsSelectedEvent.internalId, p: false, s: false, cluster: false };
    }
    const active = opsVisibleStations.filter(
      (s) => s.availabilityStatus === 'transmision_confirmada' || s.availabilityStatus === 'retrasada'
    );
    if (active.length === 0) return;
    const arrivals = computeStationArrivalTimes(
      opsSelectedEvent.latitude,
      opsSelectedEvent.longitude,
      opsSelectedEvent.depthKm ?? 10,
      active,
      settings.vpKmS,
      settings.vsKmS,
      waveElapsedSec
    );
    if (arrivals.length === 0) return;

    const clusterMin = Math.max(1, Math.min(6, settings.clusterMinStations ?? 3));
    const reachedCount = arrivals.filter((a) => a.pReached).length;

    if (reachedCount >= clusterMin && !waveSoundFiredRef.current.cluster) {
      waveSoundFiredRef.current.cluster = true;
      const isLiveRecentWave =
        !waveIsReplay &&
        evaluateLiveWaveEligibility({
          event: opsSelectedEvent,
          stations: opsVisibleStations,
          vpKmS: settings.vpKmS,
          vsKmS: settings.vsKmS,
        }).eligible;

      if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
        void soundPlayer
          .playForAssignment(
            soundsRef.current,
            'cluster_activacion',
            settings.soundMasterEnabled,
            settings.soundMasterVolume,
            { stopPrevious: false, tag: 'cluster_activacion' }
          )
          .then(({ result }) => {
            if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
          });
      }
      addLog(
        'procesamiento',
        `Clúster sísmico activado: ${reachedCount} estaciones detectando simultáneamente (umbral: ≥${clusterMin})`,
        'success',
        opsSelectedEvent.internalId
      );
      if (isLiveRecentWave) {
        addNotification({
          type: 'nueva_localizacion_hipocentral',
          priority: 2,
          relatedEventId: opsSelectedEvent.internalId,
          source: 'QuakePa Real-Time Cluster Engine',
          description: `Clúster de estaciones activado (${reachedCount} estaciones): posible sismo detectado en tiempo real.`,
          dedupeKey: `cluster-wave-${opsSelectedEvent.internalId}`,
          eventTimestampUtc: opsSelectedEvent.originTimeUtc,
        });
      }
    }

    // Only allow P/S sound alerts if cluster threshold is met AND wavefront is visible on map
    const currentWave = computeWaveSnapshot(
      waveElapsedSec,
      settings.vpKmS,
      settings.vsKmS,
      opsSelectedEvent.depthKm ?? 10
    );
    if (reachedCount >= clusterMin && (currentWave.pRadiusKm > 0 || currentWave.sRadiusKm > 0)) {
      const nearest = arrivals[0];
      let pJustFired = false;
      if (nearest && nearest.pReached && !waveSoundFiredRef.current.p) {
        waveSoundFiredRef.current.p = true;
        pJustFired = true;
        if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
          void soundPlayer
            .playForAssignment(
              soundsRef.current,
              'deteccion_onda_p',
              settings.soundMasterEnabled,
              settings.soundMasterVolume,
              { stopPrevious: false, tag: 'wave_p' }
            )
            .then(({ result }) => {
              if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
            });
        }
        if (
          (opsSelectedEvent.magnitude ?? 0) >= 3.0 &&
          settings.voiceSettings.enabledCategories.deteccion_automatica !== false
        ) {
          speechQueue.enqueue({
            eventType: 'deteccion_automatica',
            priority: 3,
            isSimulated: opsSelectedEvent.isSimulated,
            text: buildAnnouncementText(
              'deteccion_automatica',
              opsSelectedEvent,
              `Arribo de onda P en clúster activo, estación ${nearest.stationLabel}, a ${nearest.epicentralDistanceKm.toFixed(0)} kilómetros del epicentro.`
            ),
            dedupeKey: `wave-p-${opsSelectedEvent.internalId}`,
          });
        }
      }
      if (nearest && nearest.sReached && !waveSoundFiredRef.current.s) {
        waveSoundFiredRef.current.s = true;
        const targetEventId = opsSelectedEvent.internalId;
        const delayMs = pJustFired ? 1200 : 0;
        const playSWave = () => {
          const cur = settingsRef.current;
          if (!wavePlayingRef.current || waveSoundFiredRef.current.eventId !== targetEventId) return;
          if (cur.notificationRules.muted || !cur.soundMasterEnabled) return;
          void soundPlayer
            .playForAssignment(
              soundsRef.current,
              'deteccion_onda_s',
              cur.soundMasterEnabled,
              cur.soundMasterVolume,
              { stopPrevious: false, tag: 'wave_s' }
            )
            .then(({ result }) => {
              if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
            });
        };
        if (waveSSoundTimerRef.current) {
          clearTimeout(waveSSoundTimerRef.current);
          waveSSoundTimerRef.current = null;
        }
        if (delayMs > 0) {
          waveSSoundTimerRef.current = setTimeout(() => {
            waveSSoundTimerRef.current = null;
            playSWave();
          }, delayMs);
        } else {
          playSWave();
        }
        if (
          (opsSelectedEvent.magnitude ?? 0) >= 4.0 &&
          settings.voiceSettings.enabledCategories.localizacion_preliminar !== false
        ) {
          speechQueue.enqueue({
            eventType: 'localizacion_preliminar',
            priority: 3,
            isSimulated: opsSelectedEvent.isSimulated,
            text: buildAnnouncementText('localizacion_preliminar', opsSelectedEvent),
            dedupeKey: `wave-s-${opsSelectedEvent.internalId}`,
          });
        }
      }
    }
  }, [
    wavePlaying,
    waveElapsedSec,
    waveIsReplay,
    opsSelectedEvent,
    opsVisibleStations,
    settings.vpKmS,
    settings.vsKmS,
    settings.clusterMinStations,
    settings.notificationRules.muted,
    settings.soundMasterEnabled,
    settings.soundMasterVolume,
    settings.voiceSettings.enabledCategories.deteccion_automatica,
    settings.voiceSettings.enabledCategories.localizacion_preliminar,
    addLog,
    addNotification,
  ]);

  const triggerShakingAlert = useCallback(
    (ev: SeismicEvent) => {
      setShakingAlertEvent(ev);
      addLog(
        'eventos',
        `Alerta de Sacudida Esperada activada para ${ev.province} (${formatMagnitude(ev.magnitude, ev.magnitudeType)})`,
        'warning',
        ev.internalId
      );
      addNotification({
        type: 'sacudida_esperada',
        priority: 1,
        relatedEventId: ev.internalId,
        source: ev.isSimulated ? 'Modo de Prueba (Aislado)' : ev.source,
        description: `Sacudida esperada en ${ev.province}: ${formatMagnitude(ev.magnitude, ev.magnitudeType)}. ¡Agáchate, cúbrete y sujétate!`,
        isSimulated: ev.isSimulated,
        dedupeKey: `shaking-${ev.internalId}`,
      });

      if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
        void soundPlayer
          .playForAssignment(
            soundsRef.current,
            'sacudida_esperada',
            settings.soundMasterEnabled,
            settings.soundMasterVolume,
            { stopPrevious: false }
          )
          .then(({ result }) => {
            if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
          });
      }

      if (settings.voiceSettings.enabledCategories.sacudida_esperada !== false) {
        speechQueue.enqueue({
          eventType: 'sacudida_esperada',
          priority: 1,
          text: buildAnnouncementText('sacudida_esperada', ev),
          dedupeKey: `voice-shaking-${ev.internalId}`,
          isSimulated: ev.isSimulated,
        });
      }
    },
    [
      addLog,
      addNotification,
      settings.notificationRules.muted,
      settings.soundMasterEnabled,
      settings.soundMasterVolume,
      settings.voiceSettings.enabledCategories.sacudida_esperada,
    ]
  );

  // Auto-trigger Shaking Expected corner alert + voice/sound ONLY for significant earthquakes M >= 5.5
  useEffect(() => {
    if (!wavePlaying || !opsSelectedEvent || waveElapsedSec <= 0) return;
    const mag = opsSelectedEvent.magnitude ?? 0;
    if (mag >= 5.5 && !shakingFiredRef.current.has(opsSelectedEvent.internalId)) {
      shakingFiredRef.current.add(opsSelectedEvent.internalId);
      triggerShakingAlert(opsSelectedEvent);
    }
  }, [wavePlaying, waveElapsedSec, opsSelectedEvent, triggerShakingAlert]);

  const syncHiddenStationsToServer = useCallback(
    (nextIds: string[], reportError = true) => {
      const normalizedIds = Array.from(
        new Set(nextIds.map((s) => s.trim().toUpperCase()).filter(Boolean))
      ).sort();
      hiddenStationsSyncQueueRef.current = hiddenStationsSyncQueueRef.current
        .catch(() => {})
        .then(async () => {
          const resp = await fetch('/api/settings/hidden-stations', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stationIds: normalizedIds }),
          });
          if (!resp.ok) {
            if (reportError) {
              addLog(
                'configuracion',
                'No se pudo sincronizar la lista de estaciones ocultas con el servidor.',
                'error'
              );
            }
            return;
          }
          const body = (await resp.json().catch(() => null)) as { stationIds?: string[] } | null;
          if (body && Array.isArray(body.stationIds)) {
            serverHiddenIdsRef.current = Array.from(
              new Set(body.stationIds.map((s) => s.toUpperCase()))
            ).sort();
          } else {
            serverHiddenIdsRef.current = normalizedIds;
          }
        })
        .catch(() => {
          if (reportError) {
            addLog(
              'configuracion',
              'Error de red al guardar estaciones ocultas en el servidor.',
              'error'
            );
          }
        });
    },
    [addLog]
  );

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      const next: AppSettings = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      if (patch.hiddenStationIds) {
        const normalizedHidden = Array.from(
          new Set(patch.hiddenStationIds.map((s) => s.trim().toUpperCase()).filter(Boolean))
        ).sort();
        hiddenStationsUserEditedRef.current = true;
        hiddenStationIdsRef.current = normalizedHidden;
        next.hiddenStationIds = normalizedHidden;
        syncHiddenStationsToServer(normalizedHidden);
      }
      if (!settingsLoadedRef.current) {
        pendingSettingsPatchRef.current = {
          ...(pendingSettingsPatchRef.current || {}),
          ...patch,
          ...(patch.hiddenStationIds ? { hiddenStationIds: hiddenStationIdsRef.current } : {}),
        };
      } else {
        void QuakeStorage.saveSettings(next).then((meta) => setConfigMeta(meta));
      }
      setSettings((prev) => ({
        ...prev,
        ...patch,
        ...(patch.hiddenStationIds ? { hiddenStationIds: hiddenStationIdsRef.current } : {}),
      }));
    },
    [syncHiddenStationsToServer]
  );

  const toggleMapLayer = useCallback(
    (layer: keyof AppSettings['mapLayers']) => {
      const cur = settingsRef.current;
      const nextLayers = { ...cur.mapLayers, [layer]: !cur.mapLayers[layer] };
      const next: AppSettings = { ...cur, mapLayers: nextLayers };
      settingsRef.current = next;
      if (!settingsLoadedRef.current) {
        pendingSettingsPatchRef.current = {
          ...(pendingSettingsPatchRef.current || {}),
          mapLayers: {
            ...(pendingSettingsPatchRef.current?.mapLayers || cur.mapLayers),
            [layer]: nextLayers[layer],
          },
        };
      } else {
        void QuakeStorage.saveSettings(next).then((meta) => setConfigMeta(meta));
      }
      setSettings((prev) => ({
        ...prev,
        mapLayers: { ...prev.mapLayers, [layer]: nextLayers[layer] },
      }));
    },
    []
  );

  // Sync hidden noisy stations with server detection filter on startup
  useEffect(() => {
    let cancelled = false;
    void fetch('/api/settings/hidden-stations')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { stationIds?: string[] } | null) => {
        if (cancelled || !data || !Array.isArray(data.stationIds)) return;
        const serverIds = Array.from(
          new Set(data.stationIds.map((s) => s.toUpperCase()))
        ).sort();
        serverHiddenIdsRef.current = serverIds;

        const localIds = hiddenStationIdsRef.current;
        const merged = hiddenStationsUserEditedRef.current
          ? Array.from(new Set(localIds)).sort()
          : Array.from(new Set([...localIds, ...serverIds])).sort();

        const unchanged =
          merged.length === localIds.length &&
          merged.every((id, i) => id === localIds[i]);

        if (!settingsLoadedRef.current) {
          pendingSettingsPatchRef.current = {
            ...(pendingSettingsPatchRef.current || {}),
            hiddenStationIds: merged,
          };
        }

        if (!unchanged) {
          hiddenStationIdsRef.current = merged;
          const nextSettings: AppSettings = { ...settingsRef.current, hiddenStationIds: merged };
          settingsRef.current = nextSettings;
          setSettings((prev) => ({ ...prev, hiddenStationIds: merged }));
          if (settingsLoadedRef.current) {
            void QuakeStorage.saveSettings(nextSettings).then((meta) => setConfigMeta(meta));
          }
        }

        // Push local changes to server (including unhiding when user edited before GET completed)
        const serverSet = new Set(serverIds);
        const needsPush = hiddenStationsUserEditedRef.current
          ? merged.length !== serverIds.length || merged.some((id) => !serverSet.has(id))
          : merged.some((id) => !serverSet.has(id));
        if (needsPush && (settingsLoadedRef.current || hiddenStationsUserEditedRef.current)) {
          syncHiddenStationsToServer(merged, false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [syncHiddenStationsToServer]);

  const toggleHideStation = useCallback(
    (stationId: string) => {
      const normalized = stationId.trim().toUpperCase();
      if (!normalized) return;

      const bareCode = normalized.includes('.') ? normalized.split('.')[1] : normalized;
      const cur = hiddenStationIdsRef.current;
      const matchesTarget = (id: string) =>
        id === normalized || (!id.includes('.') && id === bareCode);
      const exists = cur.some(matchesTarget);
      const nextIds = exists
        ? cur.filter((id) => !matchesTarget(id))
        : Array.from(new Set([...cur, normalized])).sort();
      const actionLabel: 'ocultada' | 'reactivada' = exists ? 'reactivada' : 'ocultada';

      hiddenStationsUserEditedRef.current = true;
      hiddenStationIdsRef.current = nextIds;

      const nextSettings: AppSettings = { ...settingsRef.current, hiddenStationIds: nextIds };
      settingsRef.current = nextSettings;
      if (!settingsLoadedRef.current) {
        pendingSettingsPatchRef.current = {
          ...(pendingSettingsPatchRef.current || {}),
          hiddenStationIds: nextIds,
        };
      }
      setSettings((prev) => ({ ...prev, hiddenStationIds: nextIds }));
      if (settingsLoadedRef.current) {
        void QuakeStorage.saveSettings(nextSettings).then((meta) => setConfigMeta(meta));
      }
      syncHiddenStationsToServer(nextIds);

      if (actionLabel === 'ocultada') {
        setSelectedStation((sel) =>
          sel && (sel.id.toUpperCase() === normalized || (!normalized.includes('.') && sel.code.toUpperCase() === normalized))
            ? null
            : sel
        );
        const isTarget = (net: string, sta: string) => {
          const full = `${(net || '').toUpperCase()}.${(sta || '').toUpperCase()}`;
          const code = (sta || '').toUpperCase();
          return matchesTarget(full) || (!normalized.includes('.') && code === bareCode);
        };
        setDetections((prev) => prev.filter((d) => !isTarget(d.network, d.station)));
        setPicks((prev) => prev.filter((p) => !isTarget(p.network, p.station)));
        setEarlyCandidates((prev) =>
          prev
            .map((c) => ({
              ...c,
              stations: c.stations.filter((s) => {
                const upper = s.toUpperCase();
                const [n = '', cd = upper] = upper.includes('.') ? upper.split('.') : ['', upper];
                return !isTarget(n, cd);
              }),
              detections: c.detections.filter((d) => !isTarget(d.network, d.station)),
              picks: c.picks.filter((p) => !isTarget(p.network, p.station)),
            }))
            .filter((c) => c.stage !== 'en_evaluacion' || c.stations.length >= 2)
        );
      }
      addLog(
        'configuracion',
        actionLabel === 'ocultada'
          ? `Estación ruidosa ocultada: ${normalized} (excluida del mapa y detección automática)`
          : `Estación reactivada: ${normalized} (visible de nuevo en mapa y detección automática)`,
        actionLabel === 'ocultada' ? 'warning' : 'success'
      );
    },
    [addLog, syncHiddenStationsToServer]
  );

  const handleDeleteQuakePaEvent = useCallback(
    async (eventId: string) => {
      if (!eventId.startsWith('qp-live-')) {
        addLog('eventos', 'Solo se pueden eliminar eventos detectados por QuakePa.', 'warning', eventId);
        return;
      }
      try {
        const resp = await fetch(`/api/events/${encodeURIComponent(eventId)}`, {
          method: 'DELETE',
        });
        const data = (await resp.json().catch(() => ({}))) as {
          ok?: boolean;
          error?: string;
          events?: SeismicEvent[];
          discardedEvents?: DiscardedEventRecord[];
          discardMetrics?: DiscardAccuracyMetrics;
        };
        if (!resp.ok || !data.ok) {
          addLog('eventos', data.error || 'No se pudo eliminar el evento de QuakePa.', 'error', eventId);
          return;
        }
        deletedLiveIdsRef.current.add(eventId);
        discardedIdsRef.current.delete(eventId);
        seenDiscardedIdsRef.current.delete(eventId);
        knownEventsRef.current.delete(eventId);
        if (userPinnedEventIdRef.current === eventId) {
          setPinnedEventIdSync(null);
        }
        setSelectedEvent((cur) => (cur && cur.internalId === eventId ? null : cur));
        setShakingAlertEvent((cur) => (cur && cur.internalId === eventId ? null : cur));
        if (qpLiveActiveEventIdRef.current === eventId) {
          soundPlayer.stop('qp_live');
          qpLiveActiveEventIdRef.current = null;
          if (qpLiveLoopTimerRef.current) {
            clearTimeout(qpLiveLoopTimerRef.current);
            qpLiveLoopTimerRef.current = null;
          }
          if (qpLiveStopTimerRef.current) {
            clearTimeout(qpLiveStopTimerRef.current);
            qpLiveStopTimerRef.current = null;
          }
        }
        if (data.discardedEvents) setDiscardedEvents(data.discardedEvents);
        if (data.discardMetrics) setDiscardMetrics(data.discardMetrics);
        if (data.events) {
          processIncomingEvents(data.events, sources, lastPollUtc);
        } else {
          const remaining = realEventsRef.current.filter((e) => e.internalId !== eventId);
          realEventsRef.current = remaining;
          setRealEvents(remaining);
          void QuakeStorage.saveCachedEvents(remaining);
        }
        addLog('eventos', `Evento de QuakePa eliminado permanentemente: ${eventId}`, 'warning', eventId);
      } catch {
        addLog('eventos', 'Error de red al intentar eliminar el evento de QuakePa.', 'error', eventId);
      }
    },
    [addLog, lastPollUtc, processIncomingEvents, sources]
  );

  const persistSoundPreferences = useCallback((updatedSounds: SoundAsset[]) => {
    const prefs: Record<string, StoredSoundPreference> = {};
    for (const s of updatedSounds) {
      prefs[s.id] = { id: s.id, enabled: s.enabled, volume: s.volume, assignedTo: s.assignedTo };
    }
    void QuakeStorage.saveSoundPreferences(prefs);
  }, []);

  const handleUpdateSound = useCallback(
    (id: string, patch: Partial<SoundAsset>) => {
      setSounds((prev) => {
        const next = prev.map((s) => (s.id === id ? { ...s, ...patch } : s));
        persistSoundPreferences(next);
        return next;
      });
    },
    [persistSoundPreferences]
  );

  const handleToggleSoundAssignment = useCallback(
    (id: string, key: SoundAssignmentKey) => {
      setSounds((prev) => {
        const next = prev.map((s) => {
          if (s.id !== id) return s;
          const exists = s.assignedTo.includes(key);
          return {
            ...s,
            assignedTo: exists ? s.assignedTo.filter((k) => k !== key) : [...s.assignedTo, key],
          };
        });
        persistSoundPreferences(next);
        return next;
      });
    },
    [persistSoundPreferences]
  );

  const handleImportAudioFile = useCallback(
    async (file: File) => {
      const ext = file.name.split('.').pop()?.toUpperCase();
      if (ext !== 'MP3' && ext !== 'WAV' && ext !== 'OGG') {
        throw new Error('Formato no soportado. Solo se aceptan archivos WAV, MP3 u OGG.');
      }
      if (file.size > 8 * 1024 * 1024) {
        throw new Error('El archivo excede el tamaño máximo permitido (8 MB).');
      }

      const url = URL.createObjectURL(file);
      const durationSec = await soundPlayer.probeDuration(url);
      if (durationSec === null) {
        URL.revokeObjectURL(url);
        throw new Error('El archivo no contiene audio decodificable por el navegador.');
      }
      objectUrlsRef.current.push(url);

      const id = createId('imp-snd');
      const record: ImportedAudioRecord = {
        id,
        name: file.name.replace(/\.(mp3|wav|ogg)$/i, ''),
        filename: file.name,
        format: ext,
        sizeBytes: file.size,
        durationSec,
        category: 'Personalizado',
        blob: file,
        enabled: true,
        volume: 0.9,
        assignedTo: [],
      };
      await QuakeStorage.saveImportedSound(record);

      const newAsset: SoundAsset = {
        id: record.id,
        name: record.name,
        filename: record.filename,
        url,
        format: record.format,
        sizeBytes: record.sizeBytes,
        durationSec: record.durationSec,
        category: record.category,
        origin: 'Importado por usuario',
        enabled: true,
        volume: 0.9,
        assignedTo: [],
      };

      setSounds((prev) => [...prev, newAsset]);
      addLog('sonidos', `Sonido importado a biblioteca local: ${file.name}`, 'success');
    },
    [addLog]
  );

  const handleDeleteImportedSound = useCallback(
    async (id: string) => {
      await QuakeStorage.deleteImportedSound(id);
      setSounds((prev) => {
        const target = prev.find((s) => s.id === id);
        if (target?.url.startsWith('blob:')) {
          URL.revokeObjectURL(target.url);
          objectUrlsRef.current = objectUrlsRef.current.filter((u) => u !== target.url);
        }
        return prev.filter((s) => s.id !== id);
      });
      addLog('sonidos', `Sonido personalizado eliminado (${id})`, 'info');
    },
    [addLog]
  );

  const handleToggleVoiceEnabled = useCallback(
    (voiceId: string) => {
      setDisabledVoices((prev) => {
        const next = { ...prev, [voiceId]: !prev[voiceId] };
        void QuakeStorage.saveDisabledVoices(next);
        return next;
      });
    },
    []
  );

  const handleTestVoice = useCallback(
    (voice: VoiceProfile, text: string) => {
      updateSettings({
        voiceSettings: { ...settings.voiceSettings, selectedVoiceId: voice.id },
      });
      speechQueue.updateConfig({
        enabled: true,
        voice,
        style: settings.voiceSettings.selectedStyle,
        model: settings.voiceSettings.model,
        volume: settings.voiceSettings.volume,
        rate: settings.voiceSettings.rate,
        pitch: settings.voiceSettings.pitch,
      });
      speechQueue.enqueue({
        eventType: 'cambio_sistema',
        priority: 1,
        text: text.trim() || 'Prueba de voz de QuakePa.',
        dedupeKey: `manual-test-${Date.now()}`,
        bypassRateLimit: true,
      });
      addLog('voz', `Prueba de locución solicitada con "${voice.name}"`, 'info');
    },
    [settings.voiceSettings, updateSettings, addLog]
  );

  const handleUnlockAudio = useCallback(async () => {
    const [soundOk, speechOk] = await Promise.all([
      soundPlayer.unlock(),
      speechQueue.unlockAudio(),
    ]);
    if (soundOk || speechOk) {
      setSoundAutoplayBlocked(false);
      addLog('sonidos', 'Audio del navegador habilitado tras interacción del usuario', 'success');
    }
  }, [addLog]);

  const handleVerifyFdsnForEvent = useCallback(
    async (ev: SeismicEvent): Promise<string> => {
      const rawCenterMs = new Date(ev.originTimeUtc).getTime();
      const centerMs = Number.isFinite(rawCenterMs) ? rawCenterMs : Date.now() - 40 * 60_000;
      const startIso = new Date(centerMs - 30_000).toISOString();
      const endIso = new Date(centerMs + 120_000).toISOString();
      try {
        const resp = await fetch('/api/processing/fdsn-analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            network: 'CU',
            station: 'BCIP',
            channel: 'BHZ',
            startIso,
            endIso,
          }),
        });
        const json = (await resp.json()) as {
          message?: string;
          error?: string;
          detections?: DetectionResult[];
          picks?: PhasePick[];
        };
        if (!resp.ok) {
          throw new Error(json.error || `Error HTTP ${resp.status}`);
        }
        if (json.detections && json.detections.length > 0) {
          setDetections((prev) => mergeUniqueById(json.detections!, prev, 100));
        }
        if (json.picks && json.picks.length > 0) {
          setPicks((prev) => mergeUniqueById(json.picks!, prev, 100));
        }
        addLog('procesamiento', `Verificación FDSN CU.BCIP para ${ev.externalId}: ${json.message}`, 'info', ev.internalId);
        return json.message || 'Consulta FDSN completada.';
      } catch (err) {
        return err instanceof Error ? err.message : 'Error consultando FDSN Dataselect.';
      }
    },
    [addLog]
  );

  const waveSnapshot = useMemo(
    () =>
      computeWaveSnapshot(
        waveElapsedSec,
        settings.vpKmS,
        settings.vsKmS,
        opsSelectedEvent?.depthKm ?? 10
      ),
    [waveElapsedSec, settings.vpKmS, settings.vsKmS, opsSelectedEvent?.depthKm]
  );

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.isSimulated && !n.read).length,
    [notifications]
  );

  const christmasSimulateError = useMemo(() => detectChristmasFailureSimulation(), []);
  const christmasActive = resolveChristmasThemeActive({
    enabled: settings.christmasEditionEnabled,
  });

  return (
    <div
      data-theme={settings.theme}
      data-christmas={christmasActive && !christmasSimulateError ? 'on' : 'off'}
      className={`flex min-h-screen flex-col bg-[#060d18] text-slate-100 ${
        activeSection === 'operations' ? 'md:h-dvh md:overflow-hidden' : ''
      }`}
    >
      <TopBar
        sources={sources}
        lastPollUtc={lastPollUtc}
        eventCount={realEvents.length}
        stations={visibleStations}
        isPolling={isPolling}
        onRefreshNow={() => void fetchEventsNow(true)}
        simulationActive={simulationActive}
        simulationStepLabel={simulationStepLabel}
        autoplayBlocked={speechState.autoplayBlocked || soundAutoplayBlocked}
        onUnlockAudio={() => void handleUnlockAudio()}
        soundMuted={settings.notificationRules.muted}
        onToggleMute={() =>
          updateSettings({
            notificationRules: {
              ...settings.notificationRules,
              muted: !settings.notificationRules.muted,
            },
          })
        }
        onEasterEggTrigger={() => {
          setAuthorUnlockTrigger('Logo QuakePa (5x)');
          setAuthorModalOpen(true);
        }}
        christmasActive={christmasActive}
        christmasSimulateError={christmasSimulateError}
      />

      <Navigation
        activeSection={activeSection}
        onSelect={setActiveSection}
        unreadNotifications={unreadNotifications}
        simulationActive={simulationActive}
        christmasActive={christmasActive}
        christmasSimulateError={christmasSimulateError}
      />

      <main className="flex min-h-0 flex-1 flex-col">
        {activeSection === 'operations' && (
          <OperationsCenter
            events={displayedOpsEvents}
            stations={opsVisibleStations}
            clusterReferenceStations={opsClusterReferenceStations}
            hiddenStationIds={hiddenStationIds}
            selectedEvent={opsSelectedEvent}
            selectedStation={selectedStation}
            latestRealEventId={latestOpsRealEvent?.internalId || null}
            onSelectLatestEvent={() => {
              setPinnedEventIdSync(null);
              if (latestOpsRealEvent) {
                setSelectedStation(null);
                setSelectedEvent(latestOpsRealEvent);
                const liveNow = evaluateLiveWaveEligibility({
                  event: latestOpsRealEvent,
                  stations: opsVisibleStationsRef.current,
                  vpKmS: settings.vpKmS,
                  vsKmS: settings.vsKmS,
                });
                if (liveNow.eligible) {
                  setWavePlaying(true);
                  setWaveIsReplay(false);
                  setWaveElapsedSec(liveNow.realElapsedSec);
                } else {
                  setWavePlaying(false);
                  setWaveIsReplay(false);
                  setWaveElapsedSec(0);
                }
                setShakingAlertEvent(null);
                waveSoundFiredRef.current = {
                  eventId: latestOpsRealEvent.internalId,
                  p: false,
                  s: false,
                  cluster: false,
                };
              }
            }}
            onSelectEvent={(ev) => {
              setPinnedEventIdSync(
                !ev.isSimulated && ev.internalId !== latestOpsRealEvent?.internalId ? ev.internalId : null
              );
              setSelectedEvent(ev);
              const liveNow = evaluateLiveWaveEligibility({
                event: ev,
                stations: opsVisibleStationsRef.current,
                vpKmS: settings.vpKmS,
                vsKmS: settings.vsKmS,
              });
              if (liveNow.eligible) {
                setWavePlaying(true);
                setWaveIsReplay(false);
                setWaveElapsedSec(liveNow.realElapsedSec);
              } else {
                setWavePlaying(false);
                setWaveIsReplay(false);
                setWaveElapsedSec(0);
              }
              setShakingAlertEvent(null);
              waveSoundFiredRef.current = { eventId: ev.internalId, p: false, s: false, cluster: false };
            }}
            onSelectStation={setSelectedStation}
            settings={settings}
            onUpdateSettings={updateSettings}
            onToggleLayer={toggleMapLayer}
            waveControls={{
              playing: wavePlaying,
              isReplay: waveIsReplay,
              elapsedSec: waveElapsedSec,
              pRadiusKm: waveSnapshot.pRadiusKm,
              sRadiusKm: waveSnapshot.sRadiusKm,
              pFrontActive: waveSnapshot.pFrontActive,
              sFrontActive: waveSnapshot.sFrontActive,
              onPlayPause: () => {
                void soundPlayer.unlock();
                void speechQueue.unlockAudio();
                const starting = !wavePlaying;
                const isFreshStart =
                  waveElapsedSec === 0 || Boolean(activeWaveLifecycle?.isFinished);
                const liveNow = evaluateLiveWaveEligibility({
                  event: opsSelectedEvent,
                  stations: opsVisibleStations,
                  vpKmS: settings.vpKmS,
                  vsKmS: settings.vsKmS,
                }).eligible;
                if (starting && isFreshStart) {
                  // Iniciar reproducción manual desde t=0 (o de un boletín institucional / sismo finalizado)
                  // siempre debe declararse como reproducción diferida (nunca "en vivo")
                  setWaveIsReplay(true);
                  if (activeWaveLifecycle?.isFinished) {
                    setWaveElapsedSec(0);
                  }
                }
                setWavePlaying((p) => !p);
                if (
                  starting &&
                  isFreshStart &&
                  opsSelectedEvent &&
                  liveNow &&
                  settings.voiceSettings.enabledCategories.sismo_en_curso !== false
                ) {
                  speechQueue.enqueue({
                    eventType: 'sismo_en_curso',
                    priority: 2,
                    isSimulated: opsSelectedEvent.isSimulated,
                    text: buildAnnouncementText(
                      'sismo_en_curso',
                      opsSelectedEvent,
                      activeWaveLifecycle
                        ? `Arribo estimado de onda S a Ciudad de Panamá en ${activeWaveLifecycle.panamaCitySArrivalSec.toFixed(0)} segundos.`
                        : undefined
                    ),
                    dedupeKey: `play-ongoing-${opsSelectedEvent.internalId}-${Date.now()}`,
                    bypassRateLimit: true,
                  });
                }
              },
              onReset: () => {
                setWavePlaying(false);
                setWaveIsReplay(false);
                setWaveElapsedSec(0);
                waveSoundFiredRef.current = {
                  eventId: opsSelectedEvent?.internalId || '',
                  p: false,
                  s: false,
                  cluster: false,
                };
              },
              onSpeedChange: (mult) => updateSettings({ waveSpeedMultiplier: mult }),
            }}
            onVerifyFdsnForEvent={handleVerifyFdsnForEvent}
            shakingAlertEvent={shakingAlertEvent}
            onDismissShakingAlert={() => setShakingAlertEvent(null)}
            detections={opsDetections}
            earlyCandidates={opsEarlyCandidates}
            clusterBoxPreviewNonce={clusterBoxPreviewNonce}
            onToggleHideStation={toggleHideStation}
            onDeleteEvent={handleDeleteQuakePaEvent}
            onOpenSection={(sec) => setActiveSection(sec)}
          />
        )}

        {activeSection === 'institutions' && (
          <InstitutionsView
            events={institutionalBulletins.length > 0 ? institutionalBulletins : realEvents}
            selectedEventId={opsSelectedEvent?.internalId || null}
            onSelectEvent={(eventId) => {
              const target =
                institutionalBulletins.find((e) => e.internalId === eventId) ||
                realEvents.find((e) => e.internalId === eventId);
              if (!target) return;
              setPinnedEventIdSync(target.internalId);
              setSelectedStation(null);
              setSelectedEvent(target);
              setWavePlaying(false);
              setWaveIsReplay(false);
              setWaveElapsedSec(0);
              setShakingAlertEvent(null);
              waveSoundFiredRef.current = { eventId: target.internalId, p: false, s: false, cluster: false };
              setActiveSection('operations');
            }}
          />
        )}

        {activeSection === 'catalog' && (
          <EventCatalog
            events={panamaCatalogEvents}
            simulatedEvents={simulatedEvents}
            onSelectEventAndCenter={(ev) => {
              setPinnedEventIdSync(
                !ev.isSimulated && ev.internalId !== latestOpsRealEvent?.internalId ? ev.internalId : null
              );
              setSelectedStation(null);
              setSelectedEvent(ev);
              setWavePlaying(false);
              setWaveIsReplay(false);
              setWaveElapsedSec(0);
              setShakingAlertEvent(null);
              waveSoundFiredRef.current = { eventId: ev.internalId, p: false, s: false, cluster: false };
              setActiveSection('operations');
            }}
            onDeleteQuakePaEvent={handleDeleteQuakePaEvent}
            onLogExport={(fmt, count) =>
              addLog('eventos', `Exportación de catálogo (${fmt}, ${count} eventos)`, 'info')
            }
          />
        )}

        {activeSection === 'stations' && (
          <StationsView
            stations={visibleStations}
            networks={networks}
            hiddenStationIds={hiddenStationIds}
            onToggleHideStation={toggleHideStation}
            onRefreshStations={() => void fetchStationsNow(true)}
            refreshing={refreshingStations}
            onLocateStation={(sta) => {
              if (
                hiddenStationIdSet.has(sta.id.toUpperCase()) ||
                hiddenStationIdSet.has(sta.code.toUpperCase())
              ) {
                addLog(
                  'configuracion',
                  `La estación ${sta.id} está oculta. Reactívala para ubicarla en el mapa.`,
                  'warning'
                );
                return;
              }
              setSelectedStation(sta);
              if (!settings.mapLayers.stations) {
                updateSettings({ mapLayers: { ...settings.mapLayers, stations: true } });
              }
              setActiveSection('operations');
            }}
          />
        )}

        {activeSection === 'processing' && (
          <SeismicProcessingView
            events={realEvents}
            stations={visibleStations}
            vpKmS={settings.vpKmS}
            vsKmS={settings.vsKmS}
            staLtaThreshold={settings.staLtaTriggerRatio}
            detections={detections}
            picks={picks}
            earlyCandidates={earlyCandidates}
            discardedEvents={discardedEvents}
            discardMetrics={discardMetrics}
            latencyMetrics={latencyMetrics}
            onRestoreDiscardedEvent={async (eventId) => {
              try {
                const resp = await fetch(`/api/events/discarded/${encodeURIComponent(eventId)}/restore`, {
                  method: 'POST',
                });
                const data = (await resp.json().catch(() => ({}))) as {
                  ok?: boolean;
                  error?: string;
                  events?: SeismicEvent[];
                  discardedEvents?: DiscardedEventRecord[];
                  discardMetrics?: DiscardAccuracyMetrics;
                };
                if (!resp.ok || !data.ok) {
                  addLog('procesamiento', data.error || 'No se pudo restaurar el evento descartado.', 'error', eventId);
                  return;
                }
                discardedIdsRef.current.delete(eventId);
                seenDiscardedIdsRef.current.delete(eventId);
                if (data.discardedEvents) setDiscardedEvents(data.discardedEvents);
                if (data.discardMetrics) setDiscardMetrics(data.discardMetrics);
                if (data.events) processIncomingEvents(data.events, sources, lastPollUtc);
                addLog('procesamiento', `Evento ${eventId} restaurado manualmente al catálogo.`, 'success', eventId);
              } catch {
                addLog('procesamiento', 'Error de red al intentar restaurar el evento.', 'error', eventId);
              }
            }}
            onManualDiscardEvent={async (eventId) => {
              try {
                const resp = await fetch(`/api/events/${encodeURIComponent(eventId)}/discard`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ reason: 'Descartado manualmente desde Procesamiento.' }),
                });
                const data = (await resp.json().catch(() => ({}))) as {
                  ok?: boolean;
                  error?: string;
                  events?: SeismicEvent[];
                  discardedEvents?: DiscardedEventRecord[];
                  discardMetrics?: DiscardAccuracyMetrics;
                };
                if (!resp.ok || !data.ok) {
                  addLog('procesamiento', data.error || 'No se pudo descartar el evento.', 'error', eventId);
                  return;
                }
                discardedIdsRef.current.add(eventId);
                seenDiscardedIdsRef.current.add(eventId);
                knownEventsRef.current.delete(eventId);
                setSelectedEvent((cur) => (cur && cur.internalId === eventId ? null : cur));
                setShakingAlertEvent((cur) => (cur && cur.internalId === eventId ? null : cur));
                if (qpLiveActiveEventIdRef.current === eventId) {
                  soundPlayer.stop('qp_live');
                  qpLiveActiveEventIdRef.current = null;
                  if (qpLiveLoopTimerRef.current) {
                    clearTimeout(qpLiveLoopTimerRef.current);
                    qpLiveLoopTimerRef.current = null;
                  }
                  if (qpLiveStopTimerRef.current) {
                    clearTimeout(qpLiveStopTimerRef.current);
                    qpLiveStopTimerRef.current = null;
                  }
                }
                if (data.discardedEvents) setDiscardedEvents(data.discardedEvents);
                if (data.discardMetrics) setDiscardMetrics(data.discardMetrics);
                if (data.events) processIncomingEvents(data.events, sources, lastPollUtc);
                addLog('procesamiento', `Evento ${eventId} descartado manualmente.`, 'warning', eventId);
              } catch {
                addLog('procesamiento', 'Error de red al intentar descartar el evento.', 'error', eventId);
              }
            }}
            onRecordDetections={(newDets, newPicks) => {
              if (newDets.length > 0) {
                setDetections((prev) => mergeUniqueById(newDets, prev, 250));
              }
              if (newPicks.length > 0) {
                setPicks((prev) => mergeUniqueById(newPicks, prev, 250));
              }
            }}
            onLogActivity={(msg, level) => addLog('procesamiento', msg, level || 'info')}
          />
        )}

        <Suspense
          fallback={
            <div className="flex min-h-[240px] items-center justify-center rounded-lg border border-[#1e324e] bg-[#0c1728] p-6 text-xs text-slate-400">
              Cargando módulo…
            </div>
          }
        >
        {activeSection === 'statistics' && <StatisticsView events={realEvents} />}

        {activeSection === 'test_mode' && (
          <TestModeView
            stations={opsVisibleStations}
            settings={settings}
            onToggleLayer={toggleMapLayer}
            onSimulationStateChange={({ active, stepLabel, simulatedEvents: simList }) => {
              setSimulationActive(active);
              setSimulationStepLabel(stepLabel);
              setSimulatedEvents(simList);
              if (active && simList[0]) {
                setSelectedEvent(simList[0]);
              }
            }}
            onTriggerSimNotification={({ type, priority, description, relatedEventId, simulationId }) => {
              addNotification({
                type,
                priority,
                description,
                relatedEventId,
                source: 'Modo de Prueba (Aislado)',
                isSimulated: true,
                simulationId,
                dedupeKey: `sim-${simulationId}-${type}-${Date.now()}`,
              });
              addLog('simulacion', description, 'warning', relatedEventId);
            }}
            onTriggerSimVoice={(eventType, priority, event, extraNote) => {
              if (!settings.voiceSettings.enabledCategories[eventType]) return;
              speechQueue.enqueue({
                eventType,
                priority,
                text: buildAnnouncementText(eventType, { ...event, isSimulated: true }, extraNote),
                dedupeKey: `sim-voice-${eventType}-${Date.now()}`,
                isSimulated: true,
                bypassRateLimit: true,
              });
            }}
            onUnlockAudio={() => void handleUnlockAudio()}
            onTriggerSimSound={async (keys) => {
              const cur = settingsRef.current;
              const enabled = cur.soundMasterEnabled && !cur.notificationRules.muted;
              if (keys.length === 1) {
                const singleKey = keys[0];
                const { playedAsset, result } = await soundPlayer.playForAssignment(
                  soundsRef.current,
                  singleKey,
                  enabled,
                  cur.soundMasterVolume,
                  { stopPrevious: false, tag: singleKey }
                );
                if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                if (playedAsset) {
                  addLog(
                    'sonidos',
                    `Sonido de simulación reproducido [${singleKey}]: ${playedAsset.name}`,
                    'info'
                  );
                  return { assetName: playedAsset.name, matchedKey: singleKey };
                }
                return null;
              }
              const { playedAsset, matchedKey, result } =
                await soundPlayer.playFirstMatchingAssignment(
                  soundsRef.current,
                  keys,
                  enabled,
                  cur.soundMasterVolume,
                  { stopPrevious: false, tag: keys[0] }
                );
              if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
              if (playedAsset && matchedKey) {
                addLog(
                  'sonidos',
                  `Sonido de simulación reproducido [${matchedKey}]: ${playedAsset.name}`,
                  'info'
                );
                return { assetName: playedAsset.name, matchedKey };
              }
              return null;
            }}
            onSaveReport={(rep) => {
              setPastSimReports((prev) => [rep, ...prev].slice(0, 25));
              void QuakeStorage.saveSimulationReport(rep);
              addLog(
                'simulacion',
                `Informe final de simulación generado (${rep.simulationId})`,
                'success'
              );
            }}
            pastReports={pastSimReports}
          />
        )}

        {activeSection === 'historical' && (
          <HistoricalReplayView stations={visibleStations} settings={settings} />
        )}

        {activeSection === 'history' && (
          <ActivityHistoryView
            logs={activityLogs}
            onClearLogs={() => {
              setActivityLogs([]);
              void QuakeStorage.saveActivityHistory([]);
            }}
          />
        )}

        {activeSection === 'notifications' && (
          <NotificationsView
            notifications={notifications}
            rules={settings.notificationRules}
            onUpdateRules={(patch) =>
              updateSettings({
                notificationRules: { ...settings.notificationRules, ...patch },
              })
            }
            onMarkRead={(id) => {
              setNotifications((prev) => {
                const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
                void QuakeStorage.saveNotifications(next);
                return next;
              });
            }}
            onMarkAllRead={() => {
              setNotifications((prev) => {
                const next = prev.map((n) => ({ ...n, read: true }));
                void QuakeStorage.saveNotifications(next);
                return next;
              });
            }}
            onClearNotifications={() => {
              setNotifications([]);
              void QuakeStorage.saveNotifications([]);
            }}
          />
        )}

        {activeSection === 'sounds' && (
          <SoundLibraryView
            sounds={sounds}
            masterEnabled={settings.soundMasterEnabled && !settings.notificationRules.muted}
            masterVolume={settings.soundMasterVolume}
            onUpdateSound={handleUpdateSound}
            onToggleAssignment={handleToggleSoundAssignment}
            onImportAudioFile={handleImportAudioFile}
            onDeleteImportedSound={handleDeleteImportedSound}
            onLogActivity={(msg, level) => addLog('sonidos', msg, level || 'info')}
          />
        )}

        {activeSection === 'voices' && (
          <VoiceLibraryView
            voices={allVoices}
            settings={settings.voiceSettings}
            onUpdateVoiceSettings={(patch) =>
              updateSettings({
                voiceSettings: { ...settings.voiceSettings, ...patch },
              })
            }
            onToggleVoiceEnabled={handleToggleVoiceEnabled}
            onTestVoice={handleTestVoice}
            queueState={speechState}
            onCancelQueue={() => speechQueue.cancelPending()}
            onUnlockAudio={() => void handleUnlockAudio()}
          />
        )}

        {activeSection === 'early_warning' && (
          <EarlyWarningView
            settings={settings}
            onUpdateSettings={updateSettings}
            selectedEvent={opsSelectedEvent}
            wavePlaying={wavePlaying}
            waveElapsedSec={waveElapsedSec}
            stations={opsVisibleStations}
            onTriggerTestSound={() =>
              void soundPlayer.playFirstMatchingAssignment(
                sounds,
                ['sacudida_esperada', 'eventos_importantes'],
                settings.soundMasterEnabled && !settings.notificationRules.muted,
                settings.soundMasterVolume
              )
            }
          />
        )}

        {activeSection === 'settings' && (
          <SettingsView
            settings={settings}
            sources={sources}
            configMeta={configMeta}
            globalVersion={GLOBAL_CONFIG_VERSION}
            onUpdateSettings={updateSettings}
            onPreviewClusterBox={() => {
              setClusterBoxPreviewNonce((n) => n + 1);
              setActiveSection('operations');
            }}
            onResetDefaults={async () => {
              const reset = await QuakeStorage.resetPreferencesToGlobalDefaults();
              const resetHidden = (reset.settings.hiddenStationIds ?? []).map((s) => s.toUpperCase());
              settingsRef.current = reset.settings;
              hiddenStationsUserEditedRef.current = true;
              hiddenStationIdsRef.current = resetHidden;
              setSettings(reset.settings);
              setDisabledVoices(reset.disabledVoices);
              setConfigMeta(reset.meta);
              setSounds((prev) => applySoundPreferencesToAssets(prev, reset.soundPrefs));
              syncHiddenStationsToServer(resetHidden);
              addLog('configuracion', 'Valores predeterminados globales restaurados', 'info');
            }}
            onImportSettingsJson={(imported) => {
              const normalizedHidden = Array.from(
                new Set(
                  (imported.hiddenStationIds ?? [])
                    .map((s) => s.trim().toUpperCase())
                    .filter(Boolean)
                )
              ).sort();
              const normalizedImported: AppSettings = {
                ...imported,
                hiddenStationIds: normalizedHidden,
              };
              settingsRef.current = normalizedImported;
              hiddenStationsUserEditedRef.current = true;
              hiddenStationIdsRef.current = normalizedHidden;
              setSettings(normalizedImported);
              void QuakeStorage.saveSettings(normalizedImported).then((meta) => setConfigMeta(meta));
              syncHiddenStationsToServer(normalizedHidden);
              addLog('configuracion', 'Configuración importada desde JSON', 'success');
            }}
            onOpenAuthorCredits={() => {
              setAuthorUnlockTrigger('Configuración · Autoría');
              setAuthorModalOpen(true);
            }}
          />
        )}
        </Suspense>
      </main>

      <AuthorEasterEggModal
        open={authorModalOpen}
        onClose={() => setAuthorModalOpen(false)}
        unlockTrigger={authorUnlockTrigger}
      />
    </div>
  );
}
