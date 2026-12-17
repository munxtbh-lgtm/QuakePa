/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityHistoryView } from './components/ActivityHistoryView';
import { EventCatalog } from './components/EventCatalog';
import { HistoricalReplayView } from './components/HistoricalReplayView';
import { Navigation } from './components/Navigation';
import { NotificationsView } from './components/NotificationsView';
import { OperationsCenter } from './components/OperationsCenter';
import { SeismicProcessingView } from './components/SeismicProcessingView';
import { SettingsView } from './components/SettingsView';
import { SoundLibraryView } from './components/SoundLibraryView';
import { StationsView } from './components/StationsView';
import { StatisticsView } from './components/StatisticsView';
import { TestModeView } from './components/TestModeView';
import { TopBar } from './components/TopBar';
import { VoiceLibraryView } from './components/VoiceLibraryView';
import { buildAnnouncementText } from './lib/announcementTemplates';
import { applyEventCorrection, computePanamaShakeMap } from './lib/shakeMapMmi';
import { soundPlayer } from './lib/soundPlayer';
import { speechQueue } from './lib/speechQueue';
import {
  DEFAULT_SETTINGS,
  QuakeStorage,
  type ImportedAudioRecord,
  type StoredSoundPreference,
} from './lib/storageDb';
import {
  computeEventWaveLifecycle,
  computeStationArrivalTimes,
  computeWaveSnapshot,
} from './lib/wavePropagation';
import type {
  ActivityCategory,
  ActivityLogEntry,
  AnnouncementEventType,
  AppNotification,
  AppSettings,
  DataSourceInfo,
  DetectionResult,
  NavSectionId,
  NetworkRegistryEntry,
  NotificationCategory,
  PhasePick,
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

  const [realEvents, setRealEvents] = useState<SeismicEvent[]>([]);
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

  const [simulationActive, setSimulationActive] = useState(false);
  const [simulationStepLabel, setSimulationStepLabel] = useState('');
  const [pastSimReports, setPastSimReports] = useState<TestSimulationReport[]>([]);
  const [shakingAlertEvent, setShakingAlertEvent] = useState<SeismicEvent | null>(null);

  const knownEventsRef = useRef<Map<string, SeismicEvent>>(new Map());
  const stationsRef = useRef<SeismicStation[]>([]);
  stationsRef.current = stations;
  const initialPollDoneRef = useRef(false);
  const notificationDedupeRef = useRef<Map<string, number>>(new Map());
  const objectUrlsRef = useRef<string[]>([]);
  const shakingFiredRef = useRef<Set<string>>(new Set());
  const waveSoundFiredRef = useRef<{ eventId: string; p: boolean; s: boolean; cluster: boolean }>({
    eventId: '',
    p: false,
    s: false,
    cluster: false,
  });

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
    }) => {
      const rules = settings.notificationRules;
      if (rules.enabledCategories[params.type] === false) return;

      const key = params.dedupeKey || `${params.type}:${params.relatedEventId || params.description}`;
      const nowMs = Date.now();
      const prevMs = notificationDedupeRef.current.get(key);
      if (prevMs && nowMs - prevMs < rules.dedupeWindowSec * 1000) {
        return;
      }
      notificationDedupeRef.current.set(key, nowMs);

      const notif: AppNotification = {
        id: createId('notif'),
        timestampUtc: new Date(nowMs).toISOString(),
        type: params.type,
        priority: params.priority,
        relatedEventId: params.relatedEventId,
        source: params.source,
        description: params.description,
        read: false,
        isSimulated: params.isSimulated,
        simulationId: params.simulationId,
      };
      setNotifications((prev) => {
        const next = [notif, ...prev].slice(0, 200);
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
    const onVoicesChanged = () => setBrowserVoiceTick((t) => t + 1);
    window.speechSynthesis.addEventListener?.('voiceschanged', onVoicesChanged);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', onVoicesChanged);
    };
  }, []);

  // Unlock Web Audio Context on first user gesture so delayed simulation/wave sounds play without autoplay block
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const unlockOnce = () => {
      void soundPlayer.unlock().then((ok) => {
        if (ok) setSoundAutoplayBlocked(false);
      });
      void speechQueue.unlockAudio();
    };
    window.addEventListener('pointerdown', unlockOnce, { passive: true, capture: true });
    window.addEventListener('keydown', unlockOnce, { passive: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlockOnce, { capture: true });
      window.removeEventListener('keydown', unlockOnce, { capture: true });
    };
  }, []);

  // Hydrate persisted IndexedDB state & initial server datasets
  useEffect(() => {
    let active = true;

    async function hydrate() {
      const [savedSettings, cachedEvents, savedLogs, savedNotifs, savedSoundPrefs, savedDisabledVoices, importedAudio, savedReports] =
        await Promise.all([
          QuakeStorage.loadSettings(),
          QuakeStorage.loadCachedEvents(),
          QuakeStorage.loadActivityHistory(),
          QuakeStorage.loadNotifications(),
          QuakeStorage.loadSoundPreferences(),
          QuakeStorage.loadDisabledVoices(),
          QuakeStorage.loadImportedSounds(),
          QuakeStorage.loadSimulationReports(),
        ]);

      if (!active) return;
      setSettings(savedSettings);
      setSettingsLoaded(true);
      if (cachedEvents.length > 0) {
        setRealEvents(cachedEvents);
        setSelectedEvent((cur) => cur || cachedEvents[0]);
      }
      if (savedLogs.length > 0) setActivityLogs(savedLogs);
      if (savedNotifs.length > 0) setNotifications(savedNotifs);
      setDisabledVoices(savedDisabledVoices);
      setPastSimReports(savedReports);

      // Load ISC 15 original sounds + imported Blobs
      try {
        const [iscRes, voicesRes] = await Promise.all([
          fetch('/api/sounds/isc').then((r) => r.json() as Promise<{ sounds: SoundAsset[] }>),
          fetch('/api/voices').then((r) => r.json() as Promise<{ voices: VoiceProfile[] }>),
        ]);
        if (!active) return;

        const iscList = (iscRes.sounds || []).map((s) => {
          const pref = savedSoundPrefs[s.id];
          return pref
            ? { ...s, enabled: pref.enabled, volume: pref.volume, assignedTo: pref.assignedTo }
            : s;
        });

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
      // Preserve locally added user corrections if the server poll snapshot has fewer revisions/corrections
      const cleanReal = incomingEvents
        .filter((e) => !e.isSimulated)
        .map((ev) => {
          const prev = known.get(ev.internalId);
          if (prev && (prev.corrections?.length ?? 0) > (ev.corrections?.length ?? 0)) {
            return {
              ...ev,
              magnitude: prev.magnitude ?? ev.magnitude,
              depthKm: prev.depthKm ?? ev.depthKm,
              corrections: prev.corrections,
              revisions:
                prev.revisions.length > ev.revisions.length ? prev.revisions : ev.revisions,
              mmiMap: prev.mmiMap ?? ev.mmiMap,
            };
          }
          return ev;
        });

      setRealEvents(cleanReal);
      void QuakeStorage.saveCachedEvents(cleanReal);

      setSelectedEvent((cur) => {
        if (!cur) return cleanReal[0] || null;
        if (cur.isSimulated) return cur;
        return cleanReal.find((e) => e.internalId === cur.internalId) || cleanReal[0] || null;
      });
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
          const originMs = new Date(latest.originTimeUtc).getTime();
          const ageSec = (Date.now() - originMs) / 1000;
          if (Number.isFinite(ageSec) && ageSec >= -30 && ageSec <= 300) {
            const lc = computeEventWaveLifecycle({
              epicenterLat: latest.latitude,
              epicenterLon: latest.longitude,
              depthKm: latest.depthKm ?? 10,
              stations: stationsRef.current,
              vpKmS: settings.vpKmS,
              vsKmS: settings.vsKmS,
              magnitude: latest.magnitude,
              elapsedSec: Math.max(0.5, ageSec),
            });
            if (!lc.isFinished) {
              setSelectedEvent(latest);
              setWaveElapsedSec(Math.max(0.5, ageSec));
              setWavePlaying(true);
              waveSoundFiredRef.current = { eventId: latest.internalId, p: false, s: false, cluster: false };
              if (settings.voiceSettings.enabledCategories.sismo_en_curso !== false) {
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
          }
        }
        return;
      }

      // Detect newly published or substantially updated events between polls
      for (const ev of cleanReal) {
        const prev = known.get(ev.internalId);
        if (!prev) {
          known.set(ev.internalId, ev);
          const mag = ev.magnitude ?? 0;
          addLog(
            'eventos',
            `Nuevo evento publicado (${ev.source}): M ${ev.magnitude?.toFixed(1) ?? '—'} en ${ev.province}`,
            mag >= 4.5 ? 'warning' : 'info',
            ev.internalId
          );

          if (mag >= settings.notificationRules.minMagnitudeAlert) {
            const prio: PriorityLevel = mag >= 5.0 ? 1 : mag >= 4.0 ? 2 : 3;
            addNotification({
              type: 'evento_nuevo',
              priority: prio,
              relatedEventId: ev.internalId,
              source: ev.source,
              description: `Nuevo evento sísmico en ${ev.province} (${ev.region}): M ${ev.magnitude?.toFixed(1) ?? '—'} ${ev.magnitudeType}.`,
            });

            if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
              const magKey = getMagnitudeSoundKey(mag);
              const fallbackKey: SoundAssignmentKey =
                mag >= 4.5 ? 'eventos_importantes' : 'eventos_normales';
              const hasMagSound = sounds.some((s) => s.enabled && s.assignedTo.includes(magKey));
              const maxMmi = ev.mmiMap?.[0]?.mmi ?? 0;
              const hasMmiSound =
                maxMmi >= 3.5 &&
                sounds.some((s) => s.enabled && s.assignedTo.includes('mmi_significativo'));
              const chosenKey: SoundAssignmentKey = hasMagSound
                ? magKey
                : hasMmiSound
                ? 'mmi_significativo'
                : fallbackKey;
              void soundPlayer
                .playForAssignment(sounds, chosenKey, settings.soundMasterEnabled, settings.soundMasterVolume)
                .then(({ result }) => {
                  if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                });
            }

            const originMsCheck = new Date(ev.originTimeUtc).getTime();
            const ageSecCheck = (Date.now() - originMsCheck) / 1000;
            const liveOngoing =
              Number.isFinite(ageSecCheck) &&
              ageSecCheck >= -30 &&
              ageSecCheck <= 360 &&
              !computeEventWaveLifecycle({
                epicenterLat: ev.latitude,
                epicenterLon: ev.longitude,
                depthKm: ev.depthKm ?? 10,
                stations: stationsRef.current,
                vpKmS: settings.vpKmS,
                vsKmS: settings.vsKmS,
                magnitude: ev.magnitude,
                elapsedSec: Math.max(0.5, ageSecCheck),
              }).isFinished;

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
                description: `Sacudida esperada en ${ev.province}: M ${ev.magnitude?.toFixed(1) ?? '—'}. ¡Agáchate, cúbrete y sujétate!`,
                dedupeKey: `shaking-${ev.internalId}`,
              });
              if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
                void soundPlayer.playForAssignment(
                  sounds,
                  'sacudida_esperada',
                  settings.soundMasterEnabled,
                  settings.soundMasterVolume,
                  { stopPrevious: false }
                );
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

          // If a brand-new real earthquake occurred recently and waves have not finished crossing Panama, track live
          const originMs = new Date(ev.originTimeUtc).getTime();
          const ageSec = (Date.now() - originMs) / 1000;
          if (Number.isFinite(ageSec) && ageSec >= -30 && ageSec <= 360) {
            const lc = computeEventWaveLifecycle({
              epicenterLat: ev.latitude,
              epicenterLon: ev.longitude,
              depthKm: ev.depthKm ?? 10,
              stations: stationsRef.current,
              vpKmS: settings.vpKmS,
              vsKmS: settings.vsKmS,
              magnitude: ev.magnitude,
              elapsedSec: Math.max(0.5, ageSec),
            });
            if (!lc.isFinished) {
              setSelectedEvent(ev);
              setWaveElapsedSec(Math.max(0.5, ageSec));
              setWavePlaying(true);
              waveSoundFiredRef.current = { eventId: ev.internalId, p: false, s: false, cluster: false };
            }
          }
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
            Math.abs(prev.latitude - ev.latitude) > 0.02 ||
            Math.abs(prev.longitude - ev.longitude) > 0.02;

          if (latestCorr || magChanged || locChanged) {
            known.set(ev.internalId, ev);
            const corrLabel = latestCorr?.label || `Actualización (${ev.source})`;
            addLog(
              'eventos',
              `${corrLabel} en ${ev.province}: ${latestCorr?.summary || `M ${ev.magnitude?.toFixed(1) ?? '—'}`}`,
              'info',
              ev.internalId
            );
            addNotification({
              type: latestCorr ? 'correccion_sismo' : magChanged ? 'magnitud_revisada' : 'localizacion_actualizada',
              priority: 3,
              relatedEventId: ev.internalId,
              source: latestCorr?.sourceStationOrAgency || ev.source,
              description: latestCorr
                ? `${latestCorr.label} en ${ev.province}: ${latestCorr.summary}`
                : magChanged
                ? `Magnitud revisada a ${ev.magnitude?.toFixed(1)} ${ev.magnitudeType} en ${ev.province}.`
                : `Localización actualizada en ${ev.province}.`,
            });

            if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
              const key: SoundAssignmentKey = latestCorr ? 'correcciones' : 'actualizaciones';
              void soundPlayer
                .playForAssignment(sounds, key, settings.soundMasterEnabled, settings.soundMasterVolume)
                .then(({ result }) => {
                  if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
                });
            }

            if (latestCorr && settings.voiceSettings.enabledCategories.correccion_sismo !== false) {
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
            } else if (magChanged && settings.voiceSettings.enabledCategories.magnitud_revisada !== false) {
              speechQueue.enqueue({
                eventType: 'magnitud_revisada',
                priority: 3,
                text: buildAnnouncementText('magnitud_revisada', ev),
                dedupeKey: `magrev-${ev.internalId}-${ev.magnitude?.toFixed(1)}`,
              });
            } else if (locChanged && settings.voiceSettings.enabledCategories.actualizacion_localizacion !== false) {
              speechQueue.enqueue({
                eventType: 'actualizacion_localizacion',
                priority: 3,
                text: buildAnnouncementText('actualizacion_localizacion', ev),
                dedupeKey: `locupd-${ev.internalId}-${ev.latitude.toFixed(2)}-${ev.longitude.toFixed(2)}`,
              });
            }
          } else if (ev.revisions.length > prev.revisions.length) {
            known.set(ev.internalId, ev);
            if (settings.voiceSettings.enabledCategories.relocalizacion !== false) {
              speechQueue.enqueue({
                eventType: 'relocalizacion',
                priority: 3,
                text: buildAnnouncementText('relocalizacion', ev),
                dedupeKey: `reloc-${ev.internalId}-v${ev.revisions.length}`,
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
      sounds,
    ]
  );

  const fetchEventsNow = useCallback(
    async (forceRefresh = false) => {
      setIsPolling(true);
      try {
        const res = await fetch(forceRefresh ? '/api/events/refresh' : '/api/events', {
          method: forceRefresh ? 'POST' : 'GET',
        });
        const data = (await res.json()) as {
          events?: SeismicEvent[];
          sources?: DataSourceInfo[];
          lastPollUtc?: string | null;
          error?: string;
        };
        if (data.events && data.sources) {
          processIncomingEvents(data.events, data.sources, data.lastPollUtc || null);
        }
        if (data.error) {
          addLog('errores', data.error, 'error');
        }
      } catch (err) {
        addLog(
          'errores',
          'Error consultando endpoint de eventos /api/events',
          'error',
          undefined,
          err instanceof Error ? err.message : undefined
        );
      } finally {
        setIsPolling(false);
      }
    },
    [addLog, processIncomingEvents]
  );

  const fetchStationsNow = useCallback(
    async (forceRefresh = false) => {
      setRefreshingStations(true);
      try {
        const res = await fetch(`/api/stations${forceRefresh ? '?refresh=1' : ''}`);
        const data = (await res.json()) as {
          stations?: SeismicStation[];
          networks?: NetworkRegistryEntry[];
          sources?: DataSourceInfo[];
        };
        if (data.stations) setStations(data.stations);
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
    (incomingDets: DetectionResult[], incomingPicks: PhasePick[]) => {
      if (incomingDets.length === 0 && incomingPicks.length === 0) return;
      if (incomingDets.length > 0) {
        setDetections((prev) => [...incomingDets, ...prev].slice(0, 100));
        const first = incomingDets[0];
        addLog(
          'procesamiento',
          `Detección STA/LTA en vivo en ${first.network}.${first.station} (ratio ${first.staLtaRatio.toFixed(1)})`,
          'warning'
        );
        if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
          void soundPlayer
            .playForAssignment(
              sounds,
              'deteccion_onda_p',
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
            text: buildAnnouncementText(
              'deteccion_automatica',
              undefined,
              `Estación ${first.network}.${first.station}, relación STA sobre LTA de ${first.staLtaRatio.toFixed(1)}.`
            ),
            dedupeKey: `fdsn-det-${first.network}.${first.station}`,
          });
        }
      }
      if (incomingPicks.length > 0) {
        setPicks((prev) => [...incomingPicks, ...prev].slice(0, 100));
      }
    },
    [
      addLog,
      settings.notificationRules.muted,
      settings.soundMasterEnabled,
      settings.soundMasterVolume,
      settings.voiceSettings.enabledCategories.deteccion_automatica,
      sounds,
    ]
  );

  const processIncomingEventsRef = useRef(processIncomingEvents);
  processIncomingEventsRef.current = processIncomingEvents;
  const handleLiveDetectionsRef = useRef(handleLiveDetections);
  handleLiveDetectionsRef.current = handleLiveDetections;

  // Initial fetch + SSE real-time stream + configured poll interval fallback
  useEffect(() => {
    void fetchEventsNow(false);
    void fetchStationsNow(false);

    const sse = new EventSource('/api/stream');
    sse.addEventListener('events_update', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          events: SeismicEvent[];
          sources: DataSourceInfo[];
          lastPollUtc: string | null;
        };
        processIncomingEventsRef.current(payload.events, payload.sources, payload.lastPollUtc);
      } catch {
        // ignore malformed SSE frame
      }
    });

    sse.addEventListener('detections_update', (evt) => {
      try {
        const payload = JSON.parse((evt as MessageEvent).data) as {
          detections?: DetectionResult[];
          picks?: PhasePick[];
        };
        handleLiveDetectionsRef.current(payload.detections || [], payload.picks || []);
      } catch {
        // ignore malformed SSE frame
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

    return () => sse.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!settingsLoaded) return;
    const ms = Math.max(10_000, settings.pollIntervalSec * 1000);
    const id = setInterval(() => {
      void fetchEventsNow(true);
    }, ms);
    return () => clearInterval(id);
  }, [settingsLoaded, settings.pollIntervalSec, fetchEventsNow]);

  const activeWaveLifecycle = useMemo(() => {
    if (!selectedEvent) return null;
    return computeEventWaveLifecycle({
      epicenterLat: selectedEvent.latitude,
      epicenterLon: selectedEvent.longitude,
      depthKm: selectedEvent.depthKm ?? 10,
      stations,
      vpKmS: settings.vpKmS,
      vsKmS: settings.vsKmS,
      magnitude: selectedEvent.magnitude,
      elapsedSec: waveElapsedSec,
    });
  }, [
    selectedEvent,
    stations,
    settings.vpKmS,
    settings.vsKmS,
    waveElapsedSec,
  ]);

  // Wave propagation simulation timer on OperationsCenter (stable on SSE refreshes via primitive deps)
  const selectedEvId = selectedEvent?.internalId;
  const selectedEvLat = selectedEvent?.latitude;
  const selectedEvLon = selectedEvent?.longitude;
  const selectedEvDepth = selectedEvent?.depthKm ?? 10;
  const selectedEvMag = selectedEvent?.magnitude ?? null;

  useEffect(() => {
    if (!wavePlaying || !selectedEvId || selectedEvLat === undefined || selectedEvLon === undefined) return;
    let lastTick = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dtSec = Math.min(0.5, (now - lastTick) / 1000);
      lastTick = now;
      setWaveElapsedSec((prev) => {
        const next = Number((prev + dtSec * settings.waveSpeedMultiplier).toFixed(2));
        const lc = computeEventWaveLifecycle({
          epicenterLat: selectedEvLat,
          epicenterLon: selectedEvLon,
          depthKm: selectedEvDepth,
          stations: stationsRef.current,
          vpKmS: settings.vpKmS,
          vsKmS: settings.vsKmS,
          magnitude: selectedEvMag,
          elapsedSec: next,
        });
        if (lc.isFinished) {
          return lc.eventEndSec;
        }
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [
    wavePlaying,
    selectedEvId,
    selectedEvLat,
    selectedEvLon,
    selectedEvDepth,
    selectedEvMag,
    stations.length,
    settings.vpKmS,
    settings.vsKmS,
    settings.waveSpeedMultiplier,
  ]);

  // Stop wave animation cleanly at end of event & fetch latest institutional bulletin seal
  useEffect(() => {
    if (!wavePlaying || !activeWaveLifecycle?.isFinished || !selectedEvent) return;
    setWavePlaying(false);
    setShakingAlertEvent(null);
    addLog(
      'eventos',
      `Propagación finalizada en estaciones activas de Panamá (${selectedEvent.province}); verificando boletín institucional.`,
      'info',
      selectedEvent.internalId
    );
    if (settings.voiceSettings.enabledCategories.publicacion_institucional !== false) {
      speechQueue.enqueue({
        eventType: 'publicacion_institucional',
        priority: 4,
        isSimulated: selectedEvent.isSimulated,
        text: buildAnnouncementText(
          'publicacion_institucional',
          selectedEvent,
          `Tránsito de ondas completado sobre estaciones activas de Panamá en ${selectedEvent.province}. Fuente ${selectedEvent.source}.`
        ),
        dedupeKey: `wave-done-${selectedEvent.internalId}`,
      });
    }
    if (!selectedEvent.isSimulated && !selectedEvent.isHistorical) {
      void fetchEventsNow(true);
    }
  }, [
    wavePlaying,
    activeWaveLifecycle?.isFinished,
    selectedEvent,
    addLog,
    fetchEventsNow,
    settings.voiceSettings.enabledCategories.publicacion_institucional,
  ]);

  // Trigger cluster activation and P/S detection sounds & voices when cluster threshold of active stations is met
  useEffect(() => {
    if (!wavePlaying || !selectedEvent || waveElapsedSec <= 0) return;
    if (waveSoundFiredRef.current.eventId !== selectedEvent.internalId) {
      waveSoundFiredRef.current = { eventId: selectedEvent.internalId, p: false, s: false, cluster: false };
    }
    const active = stations.filter((s) => s.availabilityStatus === 'transmision_confirmada');
    if (active.length === 0) return;
    const arrivals = computeStationArrivalTimes(
      selectedEvent.latitude,
      selectedEvent.longitude,
      selectedEvent.depthKm ?? 10,
      active,
      settings.vpKmS,
      settings.vsKmS,
      waveElapsedSec
    );
    if (arrivals.length === 0) return;

    const clusterMin = settings.clusterMinStations ?? 2;
    const reachedCount = arrivals.filter((a) => a.pReached).length;

    if (reachedCount >= clusterMin && !waveSoundFiredRef.current.cluster) {
      waveSoundFiredRef.current.cluster = true;
      if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
        void soundPlayer.playForAssignment(
          sounds,
          'cluster_activacion',
          settings.soundMasterEnabled,
          settings.soundMasterVolume,
          { stopPrevious: false }
        );
      }
      addLog(
        'procesamiento',
        `Clúster sísmico activado: ${reachedCount} estaciones detectando simultáneamente (umbral: ≥${clusterMin})`,
        'success',
        selectedEvent.internalId
      );
      addNotification({
        type: 'nueva_localizacion_hipocentral',
        priority: 2,
        relatedEventId: selectedEvent.internalId,
        source: 'QuakePa Real-Time Cluster Engine',
        description: `Clúster de estaciones activado (${reachedCount} estaciones): posible sismo detectado en tiempo real.`,
      });
    }

    // Only allow P/S sound alerts if cluster threshold is met
    if (reachedCount >= clusterMin) {
      const nearest = arrivals[0];
      if (nearest.pReached && !waveSoundFiredRef.current.p) {
        waveSoundFiredRef.current.p = true;
        if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
          void soundPlayer.playForAssignment(
            sounds,
            'deteccion_onda_p',
            settings.soundMasterEnabled,
            settings.soundMasterVolume,
            { stopPrevious: false }
          );
        }
        if (
          (selectedEvent.magnitude ?? 0) >= 3.0 &&
          settings.voiceSettings.enabledCategories.deteccion_automatica !== false
        ) {
          speechQueue.enqueue({
            eventType: 'deteccion_automatica',
            priority: 3,
            isSimulated: selectedEvent.isSimulated,
            text: buildAnnouncementText(
              'deteccion_automatica',
              selectedEvent,
              `Arribo de onda P en clúster activo, estación ${nearest.stationLabel}, a ${nearest.epicentralDistanceKm.toFixed(0)} kilómetros del epicentro.`
            ),
            dedupeKey: `wave-p-${selectedEvent.internalId}`,
          });
        }
      }
      if (nearest.sReached && !waveSoundFiredRef.current.s) {
        waveSoundFiredRef.current.s = true;
        if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
          void soundPlayer.playForAssignment(
            sounds,
            'deteccion_onda_s',
            settings.soundMasterEnabled,
            settings.soundMasterVolume,
            { stopPrevious: false }
          );
        }
        if (
          (selectedEvent.magnitude ?? 0) >= 4.0 &&
          settings.voiceSettings.enabledCategories.localizacion_preliminar !== false
        ) {
          speechQueue.enqueue({
            eventType: 'localizacion_preliminar',
            priority: 3,
            isSimulated: selectedEvent.isSimulated,
            text: buildAnnouncementText('localizacion_preliminar', selectedEvent),
            dedupeKey: `wave-s-${selectedEvent.internalId}`,
          });
        }
      }
    }
  }, [
    wavePlaying,
    waveElapsedSec,
    selectedEvent,
    stations,
    settings.vpKmS,
    settings.vsKmS,
    settings.clusterMinStations,
    settings.notificationRules.muted,
    settings.soundMasterEnabled,
    settings.soundMasterVolume,
    settings.voiceSettings.enabledCategories.deteccion_automatica,
    settings.voiceSettings.enabledCategories.localizacion_preliminar,
    sounds,
    addLog,
    addNotification,
  ]);

  const triggerShakingAlert = useCallback(
    (ev: SeismicEvent, forceManual = false) => {
      setShakingAlertEvent(ev);
      addLog(
        'eventos',
        `Alerta de Sacudida Esperada activada para ${ev.province} (M ${ev.magnitude?.toFixed(1) ?? '—'})`,
        'warning',
        ev.internalId
      );
      addNotification({
        type: 'sacudida_esperada',
        priority: 1,
        relatedEventId: ev.internalId,
        source: ev.isSimulated ? 'Modo de Prueba (Aislado)' : ev.source,
        description: `Sacudida esperada en ${ev.province}: M ${ev.magnitude?.toFixed(1) ?? '—'}. ¡Agáchate, cúbrete y sujétate!`,
        isSimulated: ev.isSimulated,
        dedupeKey: forceManual ? `shaking-manual-${ev.internalId}-${Date.now()}` : `shaking-${ev.internalId}`,
      });

      if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
        void soundPlayer
          .playForAssignment(
            sounds,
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
          dedupeKey: forceManual
            ? `voice-shaking-manual-${ev.internalId}-${Date.now()}`
            : `voice-shaking-${ev.internalId}`,
          isSimulated: ev.isSimulated,
          bypassRateLimit: forceManual,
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
      sounds,
    ]
  );

  // Auto-trigger Shaking Expected corner alert + voice/sound ONLY for significant earthquakes M >= 5.5
  useEffect(() => {
    if (!wavePlaying || !selectedEvent || waveElapsedSec <= 0) return;
    const mag = selectedEvent.magnitude ?? 0;
    if (mag >= 5.5 && !shakingFiredRef.current.has(selectedEvent.internalId)) {
      shakingFiredRef.current.add(selectedEvent.internalId);
      triggerShakingAlert(selectedEvent, false);
    }
  }, [wavePlaying, waveElapsedSec, selectedEvent, triggerShakingAlert]);

  const updateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => {
        const next: AppSettings = { ...prev, ...patch };
        void QuakeStorage.saveSettings(next);
        return next;
      });
    },
    []
  );

  const toggleMapLayer = useCallback(
    (layer: keyof AppSettings['mapLayers']) => {
      setSettings((prev) => {
        const next: AppSettings = {
          ...prev,
          mapLayers: { ...prev.mapLayers, [layer]: !prev.mapLayers[layer] },
        };
        void QuakeStorage.saveSettings(next);
        return next;
      });
    },
    []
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
      setSounds((prev) => prev.filter((s) => s.id !== id));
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

  const handleApplyStationCorrection = useCallback(
    (
      eventId: string,
      patch: {
        sourceStationOrAgency: string;
        newMagnitude?: number | null;
        newDepthKm?: number | null;
        notes?: string;
      }
    ) => {
      const target =
        simulatedEvents.find((e) => e.internalId === eventId) ||
        realEvents.find((e) => e.internalId === eventId);
      if (!target) return;

      const { updatedEvent, correction } = applyEventCorrection(target, patch);
      if (target.isSimulated) {
        setSimulatedEvents((prev) =>
          prev.map((e) => (e.internalId === eventId ? updatedEvent : e))
        );
      } else {
        setRealEvents((prev) => {
          const next = prev.map((e) => (e.internalId === eventId ? updatedEvent : e));
          void QuakeStorage.saveCachedEvents(next);
          return next;
        });
      }
      setSelectedEvent((cur) => (cur?.internalId === eventId ? updatedEvent : cur));
      knownEventsRef.current.set(eventId, updatedEvent);

      addLog(
        'eventos',
        `${correction.label} (${correction.sourceStationOrAgency}): ${correction.summary}`,
        'info',
        eventId
      );
      addNotification({
        type: 'correccion_sismo',
        priority: 3,
        relatedEventId: eventId,
        source: correction.sourceStationOrAgency,
        description: `${correction.label} en ${updatedEvent.province}: ${correction.summary}`,
        isSimulated: updatedEvent.isSimulated,
        dedupeKey: `manual-corr-${eventId}-${correction.correctionNumber}`,
      });

      if (!settings.notificationRules.muted && settings.soundMasterEnabled) {
        void soundPlayer
          .playForAssignment(
            sounds,
            'correcciones',
            settings.soundMasterEnabled,
            settings.soundMasterVolume
          )
          .then(({ result }) => {
            if (result.blockedByAutoplay) setSoundAutoplayBlocked(true);
          });
      }

      if (settings.voiceSettings.enabledCategories.correccion_sismo) {
        speechQueue.enqueue({
          eventType: 'correccion_sismo',
          priority: 3,
          text: buildAnnouncementText(
            'correccion_sismo',
            updatedEvent,
            `${correction.label} para el sismo en ${updatedEvent.province}: ${correction.summary}.`
          ),
          dedupeKey: `voice-corr-${eventId}-${correction.correctionNumber}`,
        });
      }
    },
    [
      simulatedEvents,
      realEvents,
      addLog,
      addNotification,
      settings.notificationRules.muted,
      settings.soundMasterEnabled,
      settings.soundMasterVolume,
      settings.voiceSettings.enabledCategories.correccion_sismo,
      sounds,
    ]
  );

  const handleVerifyFdsnForEvent = useCallback(
    async (ev: SeismicEvent): Promise<string> => {
      const centerMs = new Date(ev.originTimeUtc).getTime();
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
          detections?: DetectionResult[];
          picks?: PhasePick[];
        };
        if (json.detections && json.picks) {
          setDetections((prev) => [...json.detections!, ...prev].slice(0, 100));
          setPicks((prev) => [...json.picks!, ...prev].slice(0, 100));
          if (json.detections.length > 0 && !settings.notificationRules.muted && settings.soundMasterEnabled) {
            void soundPlayer.playForAssignment(
              sounds,
              'deteccion_onda_p',
              settings.soundMasterEnabled,
              settings.soundMasterVolume
            );
          }
        }
        addLog('procesamiento', `Verificación FDSN CU.BCIP para ${ev.externalId}: ${json.message}`, 'info', ev.internalId);
        return json.message || 'Consulta FDSN completada.';
      } catch (err) {
        return err instanceof Error ? err.message : 'Error consultando FDSN Dataselect.';
      }
    },
    [
      addLog,
      settings.notificationRules.muted,
      settings.soundMasterEnabled,
      settings.soundMasterVolume,
      sounds,
    ]
  );

  // Combine real events + active isolated simulation events ONLY for OperationsCenter map visualization
  const displayedOpsEvents = useMemo(() => {
    const base =
      simulationActive && simulatedEvents.length > 0
        ? [...simulatedEvents, ...realEvents]
        : realEvents;
    return base.map((ev) =>
      ev.mmiMap && ev.mmiMap.length > 0
        ? ev
        : {
            ...ev,
            mmiMap: computePanamaShakeMap(ev),
            shakeMapOrigin: ev.magnitude !== null ? ('Calculado (GMPE + GMICE)' as const) : undefined,
          }
    );
  }, [simulationActive, simulatedEvents, realEvents]);

  const waveSnapshot = useMemo(
    () =>
      computeWaveSnapshot(
        waveElapsedSec,
        settings.vpKmS,
        settings.vsKmS,
        selectedEvent?.depthKm ?? 10
      ),
    [waveElapsedSec, settings.vpKmS, settings.vsKmS, selectedEvent?.depthKm]
  );

  const unreadNotifications = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications]
  );

  return (
    <div
      data-theme={settings.theme}
      className={`flex min-h-screen flex-col bg-[#060d18] text-slate-100 ${
        activeSection === 'operations' ? 'md:h-dvh md:overflow-hidden' : ''
      }`}
    >
      <TopBar
        sources={sources}
        lastPollUtc={lastPollUtc}
        eventCount={realEvents.length}
        stations={stations}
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
      />

      <Navigation
        activeSection={activeSection}
        onSelect={setActiveSection}
        unreadNotifications={unreadNotifications}
        simulationActive={simulationActive}
      />

      <main className="flex min-h-0 flex-1 flex-col">
        {activeSection === 'operations' && (
          <OperationsCenter
            events={displayedOpsEvents}
            stations={stations}
            sources={sources}
            selectedEvent={selectedEvent}
            selectedStation={selectedStation}
            onSelectEvent={(ev) => {
              setSelectedEvent(ev);
              setWavePlaying(false);
              setWaveElapsedSec(0);
              setShakingAlertEvent(null);
              waveSoundFiredRef.current = { eventId: ev.internalId, p: false, s: false, cluster: false };
            }}
            onSelectStation={setSelectedStation}
            settings={settings}
            onUpdateSettings={updateSettings}
            onToggleLayer={toggleMapLayer}
            waveControls={{
              playing: wavePlaying,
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
                if (starting && activeWaveLifecycle?.isFinished) {
                  setWaveElapsedSec(0);
                }
                setWavePlaying((p) => !p);
                if (
                  starting &&
                  isFreshStart &&
                  selectedEvent &&
                  settings.voiceSettings.enabledCategories.sismo_en_curso !== false
                ) {
                  speechQueue.enqueue({
                    eventType: 'sismo_en_curso',
                    priority: 2,
                    isSimulated: selectedEvent.isSimulated,
                    text: buildAnnouncementText(
                      'sismo_en_curso',
                      selectedEvent,
                      activeWaveLifecycle
                        ? `Arribo estimado de onda S a Ciudad de Panamá en ${activeWaveLifecycle.panamaCitySArrivalSec.toFixed(0)} segundos.`
                        : undefined
                    ),
                    dedupeKey: `play-ongoing-${selectedEvent.internalId}-${Date.now()}`,
                    bypassRateLimit: true,
                  });
                }
              },
              onReset: () => {
                setWavePlaying(false);
                setWaveElapsedSec(0);
                waveSoundFiredRef.current = {
                  eventId: selectedEvent?.internalId || '',
                  p: false,
                  s: false,
                  cluster: false,
                };
              },
              onSpeedChange: (mult) => updateSettings({ waveSpeedMultiplier: mult }),
            }}
            onApplyStationCorrection={handleApplyStationCorrection}
            onVerifyFdsnForEvent={handleVerifyFdsnForEvent}
            shakingAlertEvent={shakingAlertEvent}
            onTriggerShakingAlert={(ev) => triggerShakingAlert(ev, true)}
            onDismissShakingAlert={() => setShakingAlertEvent(null)}
            activityLogs={activityLogs}
            notifications={notifications}
            detections={detections}
            voiceState={speechState}
            onCancelVoiceQueue={() => speechQueue.cancelPending()}
            simulationActive={simulationActive}
            simulationStepLabel={simulationStepLabel}
            onOpenSection={(sec) => setActiveSection(sec)}
          />
        )}

        {activeSection === 'catalog' && (
          <EventCatalog
            events={realEvents}
            simulatedEvents={simulatedEvents}
            onSelectEventAndCenter={(ev) => {
              setSelectedStation(null);
              setSelectedEvent(ev);
              setWavePlaying(false);
              setWaveElapsedSec(0);
              setActiveSection('operations');
            }}
            onLogExport={(fmt, count) =>
              addLog('eventos', `Exportación de catálogo (${fmt}, ${count} eventos)`, 'info')
            }
          />
        )}

        {activeSection === 'stations' && (
          <StationsView
            stations={stations}
            networks={networks}
            onRefreshStations={() => void fetchStationsNow(true)}
            refreshing={refreshingStations}
          />
        )}

        {activeSection === 'processing' && (
          <SeismicProcessingView
            events={realEvents}
            stations={stations}
            vpKmS={settings.vpKmS}
            vsKmS={settings.vsKmS}
            detections={detections}
            picks={picks}
            onRecordDetections={(newDets, newPicks) => {
              setDetections((prev) => [...newDets, ...prev].slice(0, 100));
              setPicks((prev) => [...newPicks, ...prev].slice(0, 100));
            }}
            onLogActivity={(msg, level) => addLog('procesamiento', msg, level || 'info')}
          />
        )}

        {activeSection === 'statistics' && <StatisticsView events={realEvents} />}

        {activeSection === 'test_mode' && (
          <TestModeView
            stations={stations}
            settings={settings}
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
              const { playedAsset, matchedKey, result } =
                await soundPlayer.playFirstMatchingAssignment(
                  sounds,
                  keys,
                  settings.soundMasterEnabled && !settings.notificationRules.muted,
                  settings.soundMasterVolume,
                  { stopPrevious: false }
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
          <HistoricalReplayView stations={stations} settings={settings} />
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

        {activeSection === 'settings' && (
          <SettingsView
            settings={settings}
            sources={sources}
            onUpdateSettings={updateSettings}
            onResetDefaults={async () => {
              await QuakeStorage.clearAll();
              setSettings(DEFAULT_SETTINGS);
              setDisabledVoices({});
              addLog('configuracion', 'Valores por defecto restaurados', 'info');
            }}
            onImportSettingsJson={(imported) => {
              setSettings(imported);
              void QuakeStorage.saveSettings(imported);
              addLog('configuracion', 'Configuración importada desde JSON', 'success');
            }}
          />
        )}
      </main>
    </div>
  );
}
