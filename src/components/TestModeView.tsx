import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  FlaskConical,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  SkipForward,
  Square,
} from 'lucide-react';
import { formatCoordLat, formatCoordLon, haversineKm } from '../lib/geoPanama';
import { formatMagnitude } from '../lib/magnitudeFormat';
import { formatPanamaDateTime, formatPanamaTime } from '../lib/timePanama';
import { classifyMmi, computePanamaShakeMap, estimatePointMmi } from '../lib/shakeMapMmi';
import {
  applyElapsedToArrivalSchedule,
  computePanamaProvinceArrivalSchedule,
  PANAMA_PROVINCE_CAPITALS,
} from '../lib/provinceWaveArrival';
import { getEventPeakMmi, getMagnitudeSoundKey } from '../lib/soundPlayer';
import {
  buildRealisticSimulationTimeline,
  summarizeMmiTop,
  type SimulationTimelineState,
} from '../lib/testSimulationEngine';
import {
  computeEventWaveLifecycle,
  computeStationArrivalTimes,
  computeWaveSnapshot,
} from '../lib/wavePropagation';
import type {
  AnnouncementEventType,
  AppSettings,
  DetectionResult,
  HypocenterSolution,
  MagnitudeType,
  NotificationCategory,
  PriorityLevel,
  SeismicEvent,
  SeismicStation,
  SoundAssignmentKey,
  TestSimulationParams,
  TestSimulationReport,
} from '../types/seismic';
import { PanamaMap } from './PanamaMap';
import { ProvinceWaveArrivalsCard } from './ProvinceWaveArrivalsCard';
import { ShakingExpectedAlert } from './ShakingExpectedAlert';

interface TestModeViewProps {
  stations: SeismicStation[];
  settings: AppSettings;
  onToggleLayer?: (layer: keyof AppSettings['mapLayers']) => void;
  onSimulationStateChange: (state: {
    active: boolean;
    stepLabel: string;
    simulatedEvents: SeismicEvent[];
  }) => void;
  onTriggerSimNotification: (params: {
    type: NotificationCategory;
    priority: PriorityLevel;
    description: string;
    relatedEventId: string;
    simulationId: string;
  }) => void;
  onTriggerSimVoice: (
    eventType: AnnouncementEventType,
    priority: PriorityLevel,
    event: Partial<SeismicEvent>,
    extraNote?: string
  ) => void;
  onTriggerSimSound: (
    keys: SoundAssignmentKey[]
  ) => Promise<{ assetName: string; matchedKey: SoundAssignmentKey } | null>;
  onUnlockAudio?: () => void;
  onSaveReport: (report: TestSimulationReport) => void;
  pastReports: TestSimulationReport[];
}

export function TestModeView({
  stations,
  settings,
  onToggleLayer,
  onSimulationStateChange,
  onTriggerSimNotification,
  onTriggerSimVoice,
  onTriggerSimSound,
  onUnlockAudio,
  onSaveReport,
  pastReports,
}: TestModeViewProps) {
  const [params, setParams] = useState<TestSimulationParams>({
    latitude: 8.42,
    longitude: -82.45,
    magnitude: 5.4,
    magnitudeType: 'ML',
    depthKm: 14,
    originTimeUtc: new Date().toISOString(),
    stationCount: 6,
    stationDistribution: 'nacional',
    observationQuality: 'media',
    receptionDelaySec: 2,
    vpKmS: settings.vpKmS,
    vsKmS: settings.vsKmS,
    initialUncertaintyKm: 18,
    observationCount: 12,
    playbackSpeed: 1,
  });

  const [status, setStatus] = useState<'idle' | 'running' | 'paused' | 'finished'>('idle');
  const [stepIndex, setStepIndex] = useState(0);
  const [simulationId, setSimulationId] = useState<string>('');
  const [simEvents, setSimEvents] = useState<SeismicEvent[]>([]);
  const [simDetections, setSimDetections] = useState<DetectionResult[]>([]);
  const [stageSummary, setStageSummary] = useState<string>(
    'Configura el sismo hipotético y presiona "Iniciar Simulación" o "Paso a paso".'
  );
  const [simLog, setSimLog] = useState<string[]>([]);
  const [elapsedWaveSec, setElapsedWaveSec] = useState(0);
  const [notificationsCount, setNotificationsCount] = useState(0);
  const [announcementsCount, setAnnouncementsCount] = useState(0);
  const [latestSolution, setLatestSolution] = useState<HypocenterSolution | null>(null);
  const [report, setReport] = useState<TestSimulationReport | null>(null);
  const [shakingBannerDismissed, setShakingBannerDismissed] = useState(false);
  const [manualShakingShown, setManualShakingShown] = useState(false);
  const [detailTab, setDetailTab] = useState<'resumen' | 'ondas' | 'mmi' | 'correcciones'>('resumen');
  const startedAtRef = useRef<string>('');
  const simSoundsRef = useRef<string[]>([]);
  const simWaveSoundRef = useRef<{ p: boolean; s: boolean }>({ p: false, s: false });
  const simShakingFiredRef = useRef(false);
  const timelineRef = useRef<SimulationTimelineState | null>(null);
  const [runningTimeline, setRunningTimeline] = useState<SimulationTimelineState | null>(null);

  const previewTimeline = useMemo(
    () => buildRealisticSimulationTimeline(params, stations, 'PREVIEW'),
    [params, stations]
  );

  const activeTimeline = status === 'idle' ? previewTimeline : runningTimeline || previewTimeline;
  const activeSteps = activeTimeline.steps;
  const activeSimStations = activeTimeline.simStations;
  const activeSimStationsRef = useRef<SeismicStation[]>(activeSimStations);
  activeSimStationsRef.current = activeSimStations;

  const executeStep = async (
    idx: number,
    simId: string,
    explicitTimeline?: SimulationTimelineState
  ) => {
    const timeline =
      explicitTimeline ||
      timelineRef.current ||
      buildRealisticSimulationTimeline(params, stations, simId);
    timelineRef.current = timeline;
    setRunningTimeline(timeline);

    const snap = timeline.steps[idx] || timeline.eventHistoryByStep.get(idx);
    if (!snap) return;
    const label = snap.label;
    const currentEv = snap.event || null;

    setSimDetections(snap.activeDetections || []);
    setLatestSolution(snap.solution || null);
    setStageSummary(snap.stageSummary || label);
    setSimEvents(currentEv ? [currentEv] : []);
    setSimLog((prev) => [
      `[${formatPanamaDateTime(new Date())}] ${label}${snap.stageSummary ? ` — ${snap.stageSummary}` : ''}`,
      ...prev,
    ]);

    onSimulationStateChange({
      active: true,
      stepLabel: label,
      simulatedEvents: currentEv ? [currentEv] : [],
    });

    if (snap.targetWaveSec > 0) {
      setElapsedWaveSec((prev) => (prev < snap.targetWaveSec ? snap.targetWaveSec : prev));
    }

    const recordSound = (res: { assetName: string; matchedKey: SoundAssignmentKey } | null) => {
      if (!res) return;
      const entry = `${res.assetName} (${res.matchedKey})`;
      if (!simSoundsRef.current.includes(entry)) {
        simSoundsRef.current = [...simSoundsRef.current, entry];
      }
      setSimLog((prev) => [`♪ Sonido disparado [${res.matchedKey}]: ${res.assetName}`, ...prev]);
    };

    switch (snap.kind) {
      case 'rupture': {
        const startNoticeEvent: Partial<SeismicEvent> = {
          internalId: `sim-${simId}`,
          province: 'Entorno de Prueba',
          region: 'Terremoto Hipotético Configurado',
          magnitude: params.magnitude,
          magnitudeType: params.magnitudeType,
          isSimulated: true,
        };
        onTriggerSimNotification({
          type: 'inicio_simulacion',
          priority: 2,
          description: `Inicio de simulación aislada (${simId}): ruptura hipotética t=0s (${formatMagnitude(params.magnitude, params.magnitudeType, { includeScale: true })}). ${timeline.detectingArrivals.length}/${timeline.simStations.length} estaciones superan umbral SNR.`,
          relatedEventId: `sim-${simId}`,
          simulationId: simId,
        });
        setNotificationsCount((c) => c + 1);
        onTriggerSimVoice('inicio_simulacion', 2, startNoticeEvent);
        setAnnouncementsCount((c) => c + 1);
        break;
      }

      case 'station_trigger': {
        if (snap.activeStationsCount >= 3 && !simWaveSoundRef.current.p) {
          const pRes = await onTriggerSimSound(['deteccion_onda_p']);
          if (pRes) {
            simWaveSoundRef.current.p = true;
            recordSound(pRes);
          }
        }
        break;
      }

      case 'insufficient_cluster': {
        onTriggerSimNotification({
          type: 'nueva_fase_asociada',
          priority: 4,
          description: `[SIMULACIÓN] ${snap.stageSummary}`,
          relatedEventId: `sim-${simId}`,
          simulationId: simId,
        });
        setNotificationsCount((c) => c + 1);
        break;
      }

      case 'cluster_v1': {
        recordSound(await onTriggerSimSound(['cluster_activacion']));
        if (currentEv) {
          onTriggerSimVoice('localizacion_preliminar', 2, currentEv);
          setAnnouncementsCount((c) => c + 1);
        }
        break;
      }

      case 's_amplitude_correction': {
        if (currentEv) {
          if (!simWaveSoundRef.current.s) {
            const sRes = await onTriggerSimSound(['deteccion_onda_s']);
            if (sRes) {
              simWaveSoundRef.current.s = true;
              recordSound(sRes);
            }
          }
          recordSound(await onTriggerSimSound(['correcciones']));
          const estMag = currentEv.magnitude ?? 0;
          if (estMag >= 5.5 && !simShakingFiredRef.current) {
            simShakingFiredRef.current = true;
            recordSound(await onTriggerSimSound(['sacudida_esperada']));
            onTriggerSimVoice('sacudida_esperada', 1, currentEv);
            setAnnouncementsCount((c) => c + 1);
          } else {
            onTriggerSimVoice('determinacion_magnitud', 2, currentEv);
            setAnnouncementsCount((c) => c + 1);
          }
        }
        break;
      }

      case 'station_relocation': {
        if (currentEv) {
          recordSound(await onTriggerSimSound(['correcciones']));
          recordSound(await onTriggerSimSound(['actualizaciones']));
          const estMag = currentEv.magnitude ?? 0;
          if (estMag >= 5.5 && !simShakingFiredRef.current) {
            simShakingFiredRef.current = true;
            recordSound(await onTriggerSimSound(['sacudida_esperada']));
            onTriggerSimVoice('sacudida_esperada', 1, currentEv);
            setAnnouncementsCount((c) => c + 1);
          }
        }
        break;
      }

      case 'notify_relocation': {
        if (currentEv) {
          const lastCorr = currentEv.corrections?.[currentEv.corrections.length - 1];
          onTriggerSimNotification({
            type: 'relocalizacion',
            priority: 3,
            description: `[SIMULACIÓN] ${currentEv.corrections?.length ?? 0} correcciones aplicadas (${snap.activeStationsCount} est. con señal): ${lastCorr?.summary || formatMagnitude(currentEv.magnitude, currentEv.magnitudeType)}`,
            relatedEventId: currentEv.internalId,
            simulationId: simId,
          });
          setNotificationsCount((c) => c + 1);
        }
        break;
      }

      case 'sound_alarm': {
        if (currentEv) {
          const estMag = currentEv.magnitude ?? params.magnitude;
          const magKey = getMagnitudeSoundKey(estMag);
          const peakMmi = getEventPeakMmi(currentEv);
          const importanceKey: SoundAssignmentKey =
            estMag >= 4.5 ? 'eventos_importantes' : 'eventos_normales';

          // Trigger each configured alarm category independently so none shadows the others
          const pruebasRes = await onTriggerSimSound(['pruebas']);
          if (pruebasRes) recordSound(pruebasRes);

          const magRes = await onTriggerSimSound([magKey]);
          if (magRes) recordSound(magRes);

          const impRes = await onTriggerSimSound([importanceKey]);
          if (impRes) recordSound(impRes);

          // Evaluate QP Live if configured
          const qpRes = await onTriggerSimSound(['qp_live']);
          if (qpRes) recordSound(qpRes);

          // Evaluate both MMI thresholds completely independent of magnitude:
          // MMI >= IV activates mmi_significativo; MMI >= V ALSO activates mmi_intenso
          if (peakMmi >= 3.5) {
            const sigRes = await onTriggerSimSound(['mmi_significativo']);
            if (sigRes) recordSound(sigRes);
          }
          if (peakMmi >= 4.5) {
            const intRes = await onTriggerSimSound(['mmi_intenso']);
            if (intRes) recordSound(intRes);
          }
          if (!pruebasRes && !magRes && !impRes && simSoundsRef.current.length === 0) {
            setSimLog((prev) => [
              'Aviso: sin sonido asignado a Pruebas, Magnitud o Eventos en Biblioteca de Sonidos (o audio silenciado).',
              ...prev,
            ]);
          }
        }
        break;
      }

      case 'voice_announce': {
        if (currentEv) {
          onTriggerSimVoice('relocalizacion', 2, currentEv);
          setAnnouncementsCount((c) => c + 1);
        }
        break;
      }

      case 'institutional_check': {
        if (snap.correctionAdded && currentEv) {
          recordSound(await onTriggerSimSound(['actualizaciones']));
          recordSound(await onTriggerSimSound(['correcciones']));
          const lastCorr = currentEv.corrections?.[currentEv.corrections.length - 1];
          onTriggerSimNotification({
            type: 'evento_actualizado',
            priority: 3,
            description: `[SIMULACIÓN] ${lastCorr?.label || 'Revisión'} (Revisado oficial simulado): ${formatMagnitude(currentEv.magnitude, currentEv.magnitudeType)}, Prof. ${currentEv.depthKm?.toFixed(1)} km, ${summarizeMmiTop(currentEv.mmiMap)}.`,
            relatedEventId: currentEv.internalId,
            simulationId: simId,
          });
          setNotificationsCount((c) => c + 1);
        } else {
          setSimLog((prev) => [
            `[SIMULACIÓN] M ${params.magnitude.toFixed(1)} < 4.0: sin boletín institucional externo.`,
            ...prev,
          ]);
        }
        break;
      }

      case 'finalize': {
        const finishedEvent = currentEv;
        const totalCorrCount = finishedEvent?.corrections?.length ?? 0;
        const hadInstitutionalReview = timeline.steps.some(
          (s) => s.kind === 'institutional_check' && s.correctionAdded
        );
        onTriggerSimNotification({
          type: 'fin_simulacion',
          priority: 4,
          description: `Simulación ${simId} finalizada (${timeline.detectingArrivals.length}/${timeline.simStations.length} est. con SNR, ${totalCorrCount} correcciones). Catálogo real intacto.`,
          relatedEventId: finishedEvent?.internalId || `sim-${simId}`,
          simulationId: simId,
        });
        onTriggerSimVoice('fin_simulacion', 4, finishedEvent || { isSimulated: true });
        const finishedIso = new Date().toISOString();
        const succeededFunctions: string[] = [
          `Evaluación real SNR/transmisión: ${timeline.detectingArrivals.length}/${timeline.simStations.length} estaciones detectaron señal`,
          ...(finishedEvent
            ? [
                'Localización preliminar v1 con cluster mínimo (sin magnitud ni MMI instantáneo)',
                `${totalCorrCount} correcciones dinámicas generadas según arribos reales de estaciones`,
                hadInstitutionalReview
                  ? 'Revisión oficial institucional aplicada al cierre (M ≥ 4.0)'
                  : 'Sin boletín internacional (M < 4.0): conservada solución local de estaciones',
              ]
            : ['Cluster bloqueado (< 3 estaciones sobre umbral SNR): 0 localizaciones y 0 correcciones']),
          'Aislamiento estricto de catálogo, notificaciones y cola de voz',
        ];
        const finalReport: TestSimulationReport = {
          simulationId: simId,
          startedAtUtc: startedAtRef.current,
          finishedAtUtc: finishedIso,
          executedSteps: timeline.steps.map((s) => s.label),
          succeededFunctions,
          notificationsGenerated: notificationsCount + 2,
          soundsPlayed: simSoundsRef.current,
          announcementsMade: announcementsCount + 2,
          simulatedResponseTimeSec: Number(
            ((new Date(finishedIso).getTime() - new Date(startedAtRef.current).getTime()) / 1000).toFixed(1)
          ),
          modifiedDatasets: ['Catálogo de Prueba (aislado)', 'Notificaciones de Prueba', 'Historial de Actividad'],
          errors:
            simSoundsRef.current.length === 0
              ? ['Sin sonido asignado (Magnitud, Onda P/S, Correcciones o Pruebas) o audio silenciado']
              : [],
          pendingFunctions: ['Ingesta de formas de onda SeedLink multi-estación RP/PC/P0/VP'],
          limitations: [
            'Una prueba simulada verifica el flujo progresivo de QuakePa pero NO garantiza el comportamiento ante un terremoto real ni sustituye alertas oficiales de IGC-UP o SINAPROC.',
          ],
        };
        setReport(finalReport);
        onSaveReport(finalReport);
        setStatus('finished');
        break;
      }
    }
  };

  useEffect(() => {
    if (status !== 'running') return;
    const stepDelay = Math.max(450, Math.round(1450 / params.playbackSpeed));
    const timer = setTimeout(() => {
      const total = timelineRef.current?.steps.length ?? previewTimeline.steps.length;
      if (stepIndex < total - 1) {
        const nextIdx = stepIndex + 1;
        setStepIndex(nextIdx);
        void executeStep(nextIdx, simulationId);
      }
    }, stepDelay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, stepIndex, params.playbackSpeed, simulationId]);

  const activeSimEvent = simEvents[0] || null;
  const waveEpicenterLat = activeSimEvent?.latitude ?? params.latitude;
  const waveEpicenterLon = activeSimEvent?.longitude ?? params.longitude;
  const waveDepthKm = activeSimEvent?.depthKm ?? params.depthKm;
  const waveMagnitude = activeSimEvent?.magnitude ?? null;

  useEffect(() => {
    if (status !== 'running' && status !== 'finished') return;
    if (!activeSimEvent) return;
    let lastTick = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dtSec = Math.min(0.5, (now - lastTick) / 1000);
      lastTick = now;
      setElapsedWaveSec((w) => {
        const next = Number((w + dtSec * params.playbackSpeed).toFixed(2));
        const lc = computeEventWaveLifecycle({
          epicenterLat: waveEpicenterLat,
          epicenterLon: waveEpicenterLon,
          depthKm: waveDepthKm,
          stations: activeSimStationsRef.current,
          vpKmS: params.vpKmS,
          vsKmS: params.vsKmS,
          magnitude: waveMagnitude ?? params.magnitude,
          elapsedSec: next,
        });
        if (lc.isFinished) return w === lc.eventEndSec ? w : lc.eventEndSec;
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [
    status,
    activeSimEvent,
    params.playbackSpeed,
    params.vpKmS,
    params.vsKmS,
    params.magnitude,
    waveEpicenterLat,
    waveEpicenterLon,
    waveDepthKm,
    waveMagnitude,
  ]);

  const startSimulation = () => {
    onUnlockAudio?.();
    const id = `SIM-${Date.now().toString(36).toUpperCase()}`;
    const freshParams = { ...params, originTimeUtc: new Date().toISOString() };
    setParams(freshParams);
    const tl = buildRealisticSimulationTimeline(freshParams, stations, id);
    timelineRef.current = tl;
    setRunningTimeline(tl);
    startedAtRef.current = new Date().toISOString();
    simSoundsRef.current = [];
    simWaveSoundRef.current = { p: false, s: false };
    simShakingFiredRef.current = false;
    setShakingBannerDismissed(false);
    setManualShakingShown(false);
    setSimulationId(id);
    setStepIndex(0);
    setElapsedWaveSec(0);
    setNotificationsCount(0);
    setAnnouncementsCount(0);
    setReport(null);
    setSimLog([]);
    setStatus('running');
    void executeStep(0, id, tl);
  };

  const stepForward = () => {
    onUnlockAudio?.();
    if (status === 'idle') {
      const id = `SIM-${Date.now().toString(36).toUpperCase()}`;
      const freshParams = { ...params, originTimeUtc: new Date().toISOString() };
      setParams(freshParams);
      const tl = buildRealisticSimulationTimeline(freshParams, stations, id);
      timelineRef.current = tl;
      setRunningTimeline(tl);
      startedAtRef.current = new Date().toISOString();
      simSoundsRef.current = [];
      simWaveSoundRef.current = { p: false, s: false };
      simShakingFiredRef.current = false;
      setShakingBannerDismissed(false);
      setManualShakingShown(false);
      setSimulationId(id);
      setStatus('paused');
      setStepIndex(0);
      setElapsedWaveSec(0);
      setSimLog([]);
      void executeStep(0, id, tl);
      return;
    }
    const total = timelineRef.current?.steps.length ?? activeSteps.length;
    if (stepIndex < total - 1) {
      const next = stepIndex + 1;
      setStepIndex(next);
      setStatus('paused');
      void executeStep(next, simulationId);
    }
  };

  const finishAndReset = () => {
    timelineRef.current = null;
    setRunningTimeline(null);
    setStatus('idle');
    setStepIndex(0);
    setElapsedWaveSec(0);
    setSimEvents([]);
    setSimDetections([]);
    setLatestSolution(null);
    setStageSummary('Configura el sismo hipotético y presiona "Iniciar Simulación" o "Paso a paso".');
    simShakingFiredRef.current = false;
    setShakingBannerDismissed(false);
    setManualShakingShown(false);
    onSimulationStateChange({ active: false, stepLabel: '', simulatedEvents: [] });
  };

  const triggerManualShakingAlert = () => {
    onUnlockAudio?.();
    setShakingBannerDismissed(false);
    setManualShakingShown(true);
    const previewMmi = computePanamaShakeMap({
      latitude: params.latitude,
      longitude: params.longitude,
      depthKm: params.depthKm,
      magnitude: params.magnitude,
    });
    const ev: Partial<SeismicEvent> = activeSimEvent || {
      internalId: simulationId || 'sim-preview',
      province: 'Simulación Aislada',
      region: 'Terremoto Hipotético de Prueba (Panamá)',
      magnitude: params.magnitude,
      magnitudeType: params.magnitudeType,
      mmiMap: previewMmi,
      isSimulated: true,
    };
    void onTriggerSimSound(['sacudida_esperada']).then((res) => {
      if (res) {
        const entry = `${res.assetName} (${res.matchedKey})`;
        if (!simSoundsRef.current.includes(entry)) {
          simSoundsRef.current = [...simSoundsRef.current, entry];
        }
        setSimLog((prev) => [`♪ Sacudida Esperada [${res.matchedKey}]: ${res.assetName}`, ...prev]);
      }
    });
    onTriggerSimVoice('sacudida_esperada', 1, ev);
  };

  const waveSnap = computeWaveSnapshot(
    elapsedWaveSec,
    params.vpKmS,
    params.vsKmS,
    waveDepthKm
  );

  const mapWaveSnap = useMemo(
    () =>
      status === 'finished'
        ? {
            pRadiusKm: 0,
            sRadiusKm: 0,
            pFrontActive: false,
            sFrontActive: false,
            elapsedSec: 0,
          }
        : waveSnap,
    [
      status,
      waveSnap.pRadiusKm,
      waveSnap.sRadiusKm,
      waveSnap.pFrontActive,
      waveSnap.sFrontActive,
      waveSnap.elapsedSec,
    ]
  );

  const activeMapDetections = useMemo(
    () => (status === 'finished' ? [] : simDetections),
    [status, simDetections]
  );

  const simWaveLifecycle = useMemo(() => {
    if (!activeSimEvent) return null;
    return computeEventWaveLifecycle({
      epicenterLat: activeSimEvent.latitude,
      epicenterLon: activeSimEvent.longitude,
      depthKm: activeSimEvent.depthKm ?? params.depthKm,
      stations: activeSimStations,
      vpKmS: params.vpKmS,
      vsKmS: params.vsKmS,
      magnitude: activeSimEvent.magnitude,
      elapsedSec: elapsedWaveSec,
    });
  }, [activeSimEvent, params.depthKm, params.vpKmS, params.vsKmS, activeSimStations, elapsedWaveSec]);

  const simProvinceSchedule = useMemo(() => {
    if (!activeSimEvent) return null;
    return computePanamaProvinceArrivalSchedule({
      epicenterLat: activeSimEvent.latitude,
      epicenterLon: activeSimEvent.longitude,
      depthKm: activeSimEvent.depthKm ?? params.depthKm,
      vpKmS: params.vpKmS,
      vsKmS: params.vsKmS,
    });
  }, [
    activeSimEvent?.latitude,
    activeSimEvent?.longitude,
    activeSimEvent?.depthKm,
    params.depthKm,
    params.vpKmS,
    params.vsKmS,
  ]);

  const simProvinceArrivalsLive = useMemo(() => {
    if (!simProvinceSchedule) return null;
    return applyElapsedToArrivalSchedule(simProvinceSchedule, elapsedWaveSec);
  }, [simProvinceSchedule, elapsedWaveSec]);

  const simStationEtas = useMemo(() => {
    if (!activeSimEvent) return [];
    return computeStationArrivalTimes(
      activeSimEvent.latitude,
      activeSimEvent.longitude,
      activeSimEvent.depthKm ?? params.depthKm,
      activeSimStations,
      params.vpKmS,
      params.vsKmS,
      elapsedWaveSec
    ).slice(0, 6);
  }, [activeSimEvent, params.depthKm, params.vpKmS, params.vsKmS, activeSimStations, elapsedWaveSec]);

  const activeMmiZones = useMemo(() => {
    if (!activeSimEvent || activeSimEvent.magnitude === null) return [];
    return activeSimEvent.mmiMap && activeSimEvent.mmiMap.length > 0
      ? activeSimEvent.mmiMap
      : computePanamaShakeMap(activeSimEvent);
  }, [activeSimEvent]);

  const showSimShakingBanner =
    !shakingBannerDismissed &&
    (manualShakingShown
      ? params.magnitude >= 5.5
      : status !== 'idle' && (activeSimEvent?.magnitude ?? 0) >= 5.5);

  const epicenterErrorKm = activeSimEvent
    ? haversineKm(activeSimEvent.latitude, activeSimEvent.longitude, params.latitude, params.longitude)
    : null;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <FlaskConical className="h-5 w-5 text-amber-400" />
            <span>Modo de Prueba — Simulación Integral Aislada</span>
          </h1>
          <p className="text-xs text-slate-400">
            Simula el flujo operativo dinámico: evalúa transmisión y relación señal/ruido (SNR) por estación; sin 3 estaciones válidas no forma cluster ni correcciones, y cada estación adicional genera su propia relocalización real.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {status === 'idle' || status === 'finished' ? (
            <button
              type="button"
              onClick={startSimulation}
              className="flex items-center gap-1.5 rounded bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-500"
            >
              <Play className="h-3.5 w-3.5" />
              <span>{status === 'finished' ? 'Repetir Simulación' : 'Iniciar Simulación'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setStatus(status === 'running' ? 'paused' : 'running')}
              className="flex items-center gap-1.5 rounded bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-500"
            >
              {status === 'running' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{status === 'running' ? 'Pausar' : 'Reanudar'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={stepForward}
            disabled={status === 'finished'}
            className="flex items-center gap-1 rounded border border-[#243b5c] bg-[#101e33] px-2.5 py-1.5 text-slate-200 hover:text-white disabled:opacity-40"
          >
            <SkipForward className="h-3.5 w-3.5" />
            <span>Paso a paso</span>
          </button>
          <button
            type="button"
            onClick={startSimulation}
            className="flex items-center gap-1 rounded border border-[#243b5c] bg-[#101e33] px-2.5 py-1.5 text-slate-200 hover:text-white"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reiniciar</span>
          </button>
          <button
            type="button"
            onClick={finishAndReset}
            className="flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2.5 py-1.5 text-rose-300 hover:bg-rose-500/25"
          >
            <Square className="h-3.5 w-3.5" />
            <span>Finalizar</span>
          </button>
          <button
            type="button"
            onClick={triggerManualShakingAlert}
            disabled={params.magnitude < 5.5}
            title={
              params.magnitude < 5.5
                ? 'La alerta de sacudida esperada solo se activa para eventos M ≥ 5.5'
                : 'Probar alerta de sacudida esperada'
            }
            className="flex items-center gap-1 rounded border border-amber-500/50 bg-amber-500/15 px-2.5 py-1.5 font-semibold text-amber-200 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>Alerta Sacudida (≥5.5)</span>
          </button>
        </div>
      </div>

      {/* Parameters + Live Map */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs lg:col-span-5">
          <div className="font-semibold text-white">Parámetros del Terremoto Hipotético</div>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <div>
              <label htmlFor="sim-lat" className="block text-[10px] text-slate-400">Latitud (°N)</label>
              <input
                id="sim-lat"
                type="number"
                step="0.05"
                value={params.latitude}
                onChange={(e) => setParams({ ...params, latitude: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="sim-lon" className="block text-[10px] text-slate-400">Longitud (°O)</label>
              <input
                id="sim-lon"
                type="number"
                step="0.05"
                value={params.longitude}
                onChange={(e) => setParams({ ...params, longitude: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="sim-mag" className="block text-[10px] text-slate-400">Magnitud real</label>
              <input
                id="sim-mag"
                type="number"
                step="0.1"
                min="1"
                max="8.5"
                value={params.magnitude}
                onChange={(e) => setParams({ ...params, magnitude: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="sim-mtype" className="block text-[10px] text-slate-400">Tipo Mag.</label>
              <select
                id="sim-mtype"
                value={params.magnitudeType}
                onChange={(e) =>
                  setParams({ ...params, magnitudeType: e.target.value as MagnitudeType })
                }
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
              >
                <option value="ML">ML</option>
                <option value="Mw">Mw</option>
                <option value="mb">mb</option>
              </select>
            </div>
            <div>
              <label htmlFor="sim-depth" className="block text-[10px] text-slate-400">Prof. real (km)</label>
              <input
                id="sim-depth"
                type="number"
                min="1"
                max="200"
                value={params.depthKm}
                onChange={(e) => setParams({ ...params, depthKm: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="sim-sta" className="block text-[10px] text-slate-400">Estaciones sim.</label>
              <input
                id="sim-sta"
                type="number"
                min="3"
                max="12"
                value={params.stationCount}
                onChange={(e) => setParams({ ...params, stationCount: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="sim-quality" className="block text-[10px] text-slate-400">Calidad obs.</label>
              <select
                id="sim-quality"
                value={params.observationQuality}
                onChange={(e) =>
                  setParams({
                    ...params,
                    observationQuality: e.target.value as TestSimulationParams['observationQuality'],
                  })
                }
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
              >
                <option value="alta">Alta (ruido bajo)</option>
                <option value="media">Media (realista)</option>
                <option value="baja">Baja (ruido alto)</option>
              </select>
            </div>
            <div>
              <label htmlFor="sim-vp" className="block text-[10px] text-slate-400">Vp / Vs (km/s)</label>
              <div className="mt-0.5 flex gap-1">
                <input
                  id="sim-vp"
                  aria-label="Vp (km/s)"
                  type="number"
                  step="0.1"
                  value={params.vpKmS}
                  onChange={(e) => setParams({ ...params, vpKmS: Number(e.target.value) })}
                  className="w-1/2 rounded border border-[#243b5c] bg-[#081220] px-1.5 py-1 font-mono text-slate-100"
                />
                <input
                  id="sim-vs"
                  aria-label="Vs (km/s)"
                  type="number"
                  step="0.1"
                  value={params.vsKmS}
                  onChange={(e) => setParams({ ...params, vsKmS: Number(e.target.value) })}
                  className="w-1/2 rounded border border-[#243b5c] bg-[#081220] px-1.5 py-1 font-mono text-slate-100"
                />
              </div>
            </div>
            <div>
              <label htmlFor="sim-speed" className="block text-[10px] text-slate-400">Velocidad sim.</label>
              <select
                id="sim-speed"
                value={params.playbackSpeed}
                onChange={(e) => setParams({ ...params, playbackSpeed: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
              >
                <option value={0.5}>0.5x</option>
                <option value={1}>1x</option>
                <option value={2}>2x</option>
                <option value={4}>4x</option>
              </select>
            </div>
          </div>

          {/* Dynamic station-driven progress */}
          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-semibold text-slate-200">
                Secuencia Dinámica ({activeSteps.length} etapas · {activeTimeline.detectingArrivals.length}/{activeTimeline.simStations.length} est. SNR)
              </span>
              <span className="font-mono text-[11px] text-amber-300">
                {status === 'idle' ? 'Listo' : `${stepIndex + 1} / ${activeSteps.length}`}
              </span>
            </div>
            {activeTimeline.silentStations.length > 0 && (
              <div className="mb-1.5 rounded border border-slate-700/60 bg-[#081220] px-2 py-1 text-[10px] text-slate-400">
                {activeTimeline.silentStations.length} est. bajo umbral SNR o sin transmisión ({activeTimeline.silentStations.slice(0, 3).map((s) => s.station.code).join(', ')}{activeTimeline.silentStations.length > 3 ? '…' : ''})
              </div>
            )}
            <div className="max-h-56 space-y-1 overflow-y-auto pr-1 text-[11px]">
              {activeSteps.map((st, i) => {
                const done = status !== 'idle' && (i < stepIndex || status === 'finished');
                const current = status !== 'idle' && status !== 'finished' && i === stepIndex;
                return (
                  <div
                    key={`${st.index}-${st.label}`}
                    className={`flex items-center justify-between rounded px-2 py-1 ${
                      current
                        ? 'border border-amber-500/40 bg-amber-500/15 text-amber-200'
                        : done
                        ? 'bg-[#081220] text-emerald-400'
                        : 'text-slate-500'
                    }`}
                  >
                    <span>{st.label}</span>
                    {done && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="space-y-3 lg:col-span-7">
          <div className="relative">
            <PanamaMap
              events={simEvents}
              stations={stations}
              selectedEvent={activeSimEvent}
              selectedStation={null}
              onSelectEvent={() => {}}
              onSelectStation={() => {}}
              layers={settings.mapLayers}
              onToggleLayer={(layer) => onToggleLayer?.(layer)}
              mapStyle={settings.mapStyle}
              borderTheme={settings.borderTheme}
              waveState={mapWaveSnap}
              wavePlaying={status === 'running' && activeSimEvent !== null}
              vpKmS={params.vpKmS}
              vsKmS={params.vsKmS}
              detections={activeMapDetections}
              clusterMinStations={settings.clusterMinStations}
              colors={settings.colors}
              heightClass="h-[340px]"
            />
            {showSimShakingBanner && activeSimEvent && (() => {
              const userLoc = settings.earlyWarningLocation || {
                province: 'Panamá',
                cabecera: 'Ciudad de Panamá',
              };
              const cap =
                PANAMA_PROVINCE_CAPITALS[userLoc.province] ||
                PANAMA_PROVINCE_CAPITALS['Panamá'];

              const useLat = activeSimEvent.latitude;
              const useLon = activeSimEvent.longitude;
              const depth = activeSimEvent.depthKm ?? params.depthKm;
              const useMag = activeSimEvent.magnitude ?? params.magnitude;

              const userDistKm = haversineKm(useLat, useLon, cap.lat, cap.lon);
              const hypKm = Math.sqrt(userDistKm * userDistKm + depth * depth);
              const vs = params.vsKmS || settings.vsKmS || 3.5;
              const userSTravelSec = hypKm / vs;
              const userSRemainingSec = Math.max(0, userSTravelSec - elapsedWaveSec);

              const userMmiEst = estimatePointMmi({
                magnitude: useMag,
                depthKm: depth,
                epicentralDistanceKm: userDistKm,
              });
              const userMmiStep = classifyMmi(userMmiEst.mmi);

              return (
                <ShakingExpectedAlert
                  userProvince={userLoc.province}
                  userCabecera={userLoc.cabecera}
                  userSRemainingSec={userSRemainingSec}
                  userMmiRoman={userMmiStep.roman}
                  userMmiColor={userMmiStep.color}
                  userMmiLevel={userMmiStep.perceivedLevel}
                  userDistKm={userDistKm}
                  eventProvince={activeSimEvent.province || 'Simulación Aislada'}
                  magnitude={useMag}
                  isSimulated
                  onDismiss={() => {
                    setShakingBannerDismissed(true);
                    setManualShakingShown(false);
                  }}
                />
              );
            })()}
          </div>

          {/* P & S Wave Propagation Strip (mirrors Centro de Operaciones) */}
          <div className="flex flex-col gap-1.5 rounded-lg border border-[#1e324e] bg-[#0c1728] px-2.5 py-1.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
              <span className="font-sans font-semibold text-slate-100">Ondas P y S</span>
              <span className="text-slate-300">
                t = <strong className="text-white">{elapsedWaveSec.toFixed(1)} s</strong>
              </span>
              <label className="flex items-center gap-1 text-blue-400">
                <input
                  type="checkbox"
                  checked={settings.mapLayers.pWave}
                  onChange={() => onToggleLayer?.('pWave')}
                  className="accent-blue-500"
                />
                <span>P ({params.vpKmS.toFixed(1)}): {waveSnap.pRadiusKm.toFixed(1)} km</span>
              </label>
              <label className="flex items-center gap-1 text-rose-400">
                <input
                  type="checkbox"
                  checked={settings.mapLayers.sWave}
                  onChange={() => onToggleLayer?.('sWave')}
                  className="accent-rose-500"
                />
                <span>S ({params.vsKmS.toFixed(2)}): {waveSnap.sRadiusKm.toFixed(1)} km</span>
              </label>
              {simWaveLifecycle && (
                <>
                  <span className="text-slate-300">
                    Cd. de Panamá: P {simWaveLifecycle.panamaCityPArrivalSec.toFixed(0)}s · S {simWaveLifecycle.panamaCitySArrivalSec.toFixed(0)}s
                  </span>
                  <span className="rounded border border-[#1e324e] bg-[#081220] px-1.5 py-0.5 text-[10px] text-slate-300">
                    SNR: {activeTimeline.detectingArrivals.length}/{activeTimeline.simStations.length}
                  </span>
                </>
              )}
            </div>
            {simWaveLifecycle && elapsedWaveSec > 0 && (
              <div className="flex items-center gap-2">
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#081220]">
                  <div
                    className={`h-full transition-all duration-150 ${
                      simWaveLifecycle.isFinished
                        ? 'bg-emerald-500'
                        : simWaveLifecycle.isFading
                        ? 'bg-amber-400'
                        : 'bg-gradient-to-r from-sky-500 to-rose-500'
                    }`}
                    style={{
                      width: `${Math.min(
                        100,
                        Math.max(
                          2,
                          Math.round((elapsedWaveSec / Math.max(1, simWaveLifecycle.eventEndSec)) * 100)
                        )
                      )}%`,
                    }}
                  />
                </div>
                <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                  {activeSimEvent?.status === 'Evento revisado por fuente institucional' && simWaveLifecycle.isFinished
                    ? 'Evento consolidado · tránsito completo'
                    : simWaveLifecycle.isFinished
                    ? 'Tránsito completo'
                    : simWaveLifecycle.isFading
                    ? 'Atenuando ondas...'
                    : `Fin tránsito ≈ ${simWaveLifecycle.eventEndSec.toFixed(0)} s`}
                </span>
              </div>
            )}
          </div>

          {/* Live Estimation vs Truth & Operations-Center Parity Inspector */}
          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1e324e] pb-2">
              <div className="flex items-center gap-1.5 font-semibold text-white">
                <Activity className="h-4 w-4 text-amber-400" />
                <span>Evolución Hipocentral y Correcciones en Vivo</span>
              </div>
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                  activeSimEvent?.status === 'Evento revisado por fuente institucional'
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                    : 'border-amber-500/35 bg-amber-500/15 text-amber-300'
                }`}
              >
                {activeSimEvent
                  ? `${activeSimEvent.status} · ${activeSimEvent.corrections?.length ?? 0} corr.`
                  : status === 'idle'
                  ? `Preview: ${activeTimeline.detectingArrivals.length}/${activeTimeline.simStations.length} est. SNR`
                  : activeTimeline.detectingArrivals.length < 3
                  ? `Insuficiente (${simDetections.length}/3 est. · 0 corr.)`
                  : `Cluster: ${simDetections.length}/3 est.`}
              </span>
            </div>

            <div className="mt-2 rounded bg-[#081220] px-2.5 py-1.5 text-[11px] text-sky-200">
              {stageSummary}
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded border border-[#1a2c47] bg-[#081220] p-2">
                <div className="text-[10px] text-slate-400">Magnitud Estimada</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-amber-300">
                  {activeSimEvent?.magnitude !== null && activeSimEvent?.magnitude !== undefined
                    ? formatMagnitude(activeSimEvent.magnitude, activeSimEvent.magnitudeType)
                    : status === 'idle'
                    ? '—'
                    : 'Pendiente'}
                </div>
                <div className="text-[10px] text-slate-500">
                  Real: {formatMagnitude(params.magnitude, params.magnitudeType)}
                </div>
              </div>

              <div className="rounded border border-[#1a2c47] bg-[#081220] p-2">
                <div className="text-[10px] text-slate-400">Profundidad Est.</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-slate-100">
                  {activeSimEvent?.depthKm !== null && activeSimEvent?.depthKm !== undefined
                    ? `${activeSimEvent.depthKm.toFixed(1)} km`
                    : status === 'idle'
                    ? '—'
                    : 'Pendiente'}
                </div>
                <div className="text-[10px] text-slate-500">Real: {params.depthKm.toFixed(1)} km</div>
              </div>

              <div className="rounded border border-[#1a2c47] bg-[#081220] p-2">
                <div className="text-[10px] text-slate-400">Error Epicentro</div>
                <div className="mt-0.5 font-mono text-sm font-bold text-sky-300">
                  {epicenterErrorKm !== null ? `Δ ${epicenterErrorKm.toFixed(1)} km` : status === 'idle' ? '—' : 'Sin cluster'}
                </div>
                <div className="text-[10px] text-slate-500">
                  Incert.: {latestSolution ? `±${latestSolution.uncertaintyKm} km` : '—'}
                </div>
              </div>

              <div className="rounded border border-[#1a2c47] bg-[#081220] p-2">
                <div className="text-[10px] text-slate-400">MMI Máximo Est.</div>
                <div className="mt-0.5 flex items-center gap-1.5 font-mono text-xs font-bold">
                  {activeMmiZones[0] ? (
                    <span
                      className="rounded px-1.5 py-0.5 font-mono text-[10px] font-extrabold"
                      style={{
                        backgroundColor: activeMmiZones[0].color,
                        color: activeMmiZones[0].mmi >= 6.5 ? '#ffffff' : '#0f172a',
                      }}
                    >
                      MMI {activeMmiZones[0].roman}
                    </span>
                  ) : (
                    <span className="text-slate-400">{status === 'idle' ? '—' : 'Sin MMI aún'}</span>
                  )}
                </div>
                <div className="mt-0.5 truncate text-[10px] text-slate-500">
                  {activeMmiZones[0]
                    ? `${activeMmiZones[0].province} (${activeMmiZones[0].mmi.toFixed(1)})`
                    : `${simDetections.length} est. disp.`}
                </div>
              </div>
            </div>

            {activeSimEvent && (
              <div className="mt-3 space-y-2.5 border-t border-[#1e324e] pt-2.5">
                {/* Identical 4-tab bar as Centro de Operaciones */}
                <div className="grid grid-cols-4 gap-1 rounded-md border border-[#1e324e] bg-[#081220] p-1 text-[10.5px]">
                  {(
                    [
                      ['resumen', 'Resumen'],
                      ['ondas', 'Onda S'],
                      ['mmi', 'ShakeMap'],
                      ['correcciones', `Correc. (${activeSimEvent.corrections?.length ?? 0})`],
                    ] as const
                  ).map(([tabKey, tabLabel]) => (
                    <button
                      key={tabKey}
                      type="button"
                      onClick={() => setDetailTab(tabKey)}
                      className={`truncate rounded py-1 font-semibold transition-colors ${
                        detailTab === tabKey
                          ? 'bg-sky-600 text-white'
                          : 'text-slate-400 hover:bg-[#101e33] hover:text-slate-200'
                      }`}
                    >
                      {tabLabel}
                    </button>
                  ))}
                </div>

                {detailTab === 'resumen' && (
                  <div className="space-y-2">
                    <dl className="grid grid-cols-2 gap-y-0.5 rounded-md border border-[#1a2c47] bg-[#081220]/70 px-2 py-1.5 text-[10.5px]">
                      <dt className="text-slate-400">Hora Nacional:</dt>
                      <dd className="text-right font-mono font-semibold text-slate-100 tabular-nums">
                        {formatPanamaDateTime(activeSimEvent.originTimeUtc)}
                      </dd>
                      <dt className="text-slate-400">Epicentro Est.:</dt>
                      <dd className="text-right font-mono text-slate-100 tabular-nums">
                        {formatCoordLat(activeSimEvent.latitude)} · {formatCoordLon(activeSimEvent.longitude)}
                      </dd>
                      <dt className="text-slate-400">Fuente / Estado:</dt>
                      <dd className="flex items-center justify-end gap-1.5 truncate text-right">
                        <span className="font-semibold text-slate-200">{activeSimEvent.source}</span>
                        <span
                          className={`rounded px-1 py-0.5 text-[9px] font-bold ${
                            activeSimEvent.status === 'Evento revisado por fuente institucional'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : activeSimEvent.status === 'Localización hipocentral preliminar'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-sky-500/20 text-sky-300'
                          }`}
                        >
                          {activeSimEvent.status === 'Evento revisado por fuente institucional'
                            ? 'Revisado'
                            : activeSimEvent.status === 'Localización hipocentral preliminar'
                            ? 'Preliminar'
                            : 'Relocalizado'}
                        </span>
                        {activeSimEvent.observationCount !== null && (
                          <span className="font-mono text-slate-400">
                            · {activeSimEvent.observationCount} obs.
                          </span>
                        )}
                      </dd>
                    </dl>

                    {activeSimEvent.possibleMatches && activeSimEvent.possibleMatches.length > 0 && (
                      <div className="rounded border border-sky-500/30 bg-sky-950/25 px-2 py-1.5 text-[10px] text-slate-300">
                        <span className="font-semibold text-sky-300">Fuentes consolidadas: </span>
                        {activeSimEvent.possibleMatches
                          .map(
                            (m) =>
                              `${m.source} (${
                                m.magnitude !== undefined && m.magnitude !== null
                                  ? formatMagnitude(m.magnitude, m.magnitudeType || 'desconocido')
                                  : 'Mag. pend.'
                              }, Δ${m.distanceKm} km, Δ${m.originDiffSec}s)`
                          )
                          .join(' · ')}
                      </div>
                    )}

                    {simProvinceArrivalsLive && (
                      <ProvinceWaveArrivalsCard
                        arrivalState={simProvinceArrivalsLive}
                        isPropagating={status === 'running' || elapsedWaveSec > 0}
                        compact
                        onExpandTab={() => setDetailTab('ondas')}
                      />
                    )}

                    {activeMmiZones.length > 0 && (
                      <div className="space-y-1 text-[10px]">
                        <div className="flex items-center justify-between text-slate-300">
                          <span className="font-semibold">Zonas MMI estimadas principales</span>
                          <button
                            type="button"
                            onClick={() => setDetailTab('mmi')}
                            className="text-sky-400 hover:underline"
                          >
                            Ver ShakeMap ({activeMmiZones.length}) →
                          </button>
                        </div>
                        {activeMmiZones.slice(0, 3).map((z) => (
                          <div
                            key={z.province}
                            className="flex items-center justify-between gap-2 rounded bg-[#081220] px-2 py-1"
                          >
                            <div className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="inline-flex w-7 shrink-0 items-center justify-center rounded px-1 py-0.5 font-mono text-[9px] font-bold"
                                style={{
                                  backgroundColor: z.color,
                                  color: z.mmi >= 6.5 ? '#ffffff' : '#0f172a',
                                }}
                              >
                                {z.roman}
                              </span>
                              <span className="truncate text-slate-200">{z.province}</span>
                            </div>
                            <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                              {z.perceivedLevel} · {z.distanceKm.toFixed(0)} km
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {detailTab === 'ondas' && (
                  <div className="space-y-2.5">
                    {simProvinceArrivalsLive && (
                      <ProvinceWaveArrivalsCard
                        arrivalState={simProvinceArrivalsLive}
                        isPropagating={status === 'running' || elapsedWaveSec > 0}
                      />
                    )}
                    {simStationEtas.length > 0 && (
                      <div className="border-t border-[#1e324e] pt-2">
                        <div className="mb-1 text-[11px] font-semibold text-slate-200">
                          Arribos P / S a estaciones simuladas
                        </div>
                        <div className="space-y-1 font-mono text-[10px] tabular-nums">
                          {simStationEtas.map((eta) => (
                            <div
                              key={eta.stationId}
                              className="flex items-center justify-between rounded bg-[#081220] px-2 py-1"
                            >
                              <span className="text-slate-200">{eta.stationLabel}</span>
                              <span className="text-slate-400">{eta.epicentralDistanceKm.toFixed(0)} km</span>
                              <span className={eta.pReached ? 'font-bold text-sky-400' : 'text-slate-400'}>
                                P:{eta.pArrivalSec.toFixed(1)}s
                              </span>
                              <span className={eta.sReached ? 'font-bold text-rose-400' : 'text-slate-400'}>
                                S:{eta.sArrivalSec.toFixed(1)}s
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {detailTab === 'mmi' && (
                  <div className="space-y-2.5">
                    {activeMmiZones.length > 0 ? (
                      <>
                        <div>
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-slate-200">
                              Intensidad MMI Estimada por Zona (ShakeMap)
                            </span>
                            <span className="text-[9px] text-sky-300">
                              {activeSimEvent.shakeMapOrigin || 'Calculado (GMPE + GMICE)'}
                            </span>
                          </div>
                          <div className="max-h-52 space-y-1 overflow-y-auto pr-1 text-[10px]">
                            {activeMmiZones.map((z) => (
                              <div
                                key={z.province}
                                className="flex items-center justify-between gap-2 rounded bg-[#081220] px-2 py-1"
                              >
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span
                                    className="inline-flex w-7 shrink-0 items-center justify-center rounded px-1 py-0.5 font-mono text-[9px] font-bold"
                                    style={{
                                      backgroundColor: z.color,
                                      color: z.mmi >= 6.5 ? '#ffffff' : '#0f172a',
                                    }}
                                  >
                                    {z.roman}
                                  </span>
                                  <span className="truncate text-slate-200">{z.province}</span>
                                </div>
                                <span className="shrink-0 font-mono text-slate-400 tabular-nums">
                                  {z.perceivedLevel} · {z.pgaG.toFixed(3)}g · {z.distanceKm.toFixed(0)} km
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {activeSimEvent.corrections && activeSimEvent.corrections.length > 0 && (
                          <div className="border-t border-[#1e324e] pt-2">
                            <div className="mb-1 text-[10px] font-semibold text-amber-300">
                              Evolución de la Estimación MMI por Corrección
                            </div>
                            <div className="space-y-1 text-[10px]">
                              <div className="flex items-center justify-between rounded bg-[#081220] px-2 py-1 text-slate-400">
                                <span>v1 (Cluster P inicial)</span>
                                <span className="font-mono">Pendiente (sin onda S)</span>
                              </div>
                              {activeSimEvent.corrections.map((c) => (
                                <div
                                  key={c.correctionNumber}
                                  className="flex items-center justify-between gap-2 rounded bg-[#081220] px-2 py-1"
                                >
                                  <span className="truncate text-amber-200">
                                    {c.label} ({c.newMag !== null ? formatMagnitude(c.newMag, activeSimEvent.magnitudeType) : '—'})
                                  </span>
                                  <span className="shrink-0 font-mono text-emerald-300">
                                    {c.affectedZoneMmi}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="rounded border border-[#1a2c47] bg-[#081220] p-2.5 text-[10.5px] text-slate-400">
                        El mapa de intensidad MMI aún está pendiente: en v1 inicial solo existen arribos P; la estimación MMI aparecerá con la Corrección N°1 tras el arribo de onda S y cambiará en cada relocalización.
                      </div>
                    )}
                  </div>
                )}

                {detailTab === 'correcciones' && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-amber-300">
                        Relocalización y Correcciones ({activeSimEvent.corrections?.length ?? 0})
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                          activeSimEvent.status === 'Evento revisado por fuente institucional'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : activeSimEvent.corrections && activeSimEvent.corrections.length > 0
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-slate-500/20 text-slate-300'
                        }`}
                      >
                        {activeSimEvent.status === 'Evento revisado por fuente institucional'
                          ? 'Consolidado y Revisado'
                          : activeSimEvent.corrections && activeSimEvent.corrections.length > 0
                          ? `Relocalizado (${activeSimEvent.corrections.length})`
                          : 'Preliminar'}
                      </span>
                    </div>

                    {activeSimEvent.corrections && activeSimEvent.corrections.length > 0 ? (
                      <div className="max-h-44 space-y-1 overflow-y-auto pr-1">
                        {activeSimEvent.corrections.map((c) => (
                          <div
                            key={c.correctionNumber}
                            className="rounded border border-amber-500/30 bg-[#081220] px-2 py-1 text-[10px]"
                          >
                            <div className="flex items-center justify-between font-semibold text-amber-300">
                              <span>{c.label} · {c.sourceStationOrAgency}</span>
                              <span className="font-mono text-slate-400">{formatPanamaTime(c.timestampUtc)}</span>
                            </div>
                            <div className="mt-0.5 text-slate-200">{c.summary}</div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="rounded border border-[#1a2c47] bg-[#081220] p-2 text-[10px] text-slate-400">
                        Sin correcciones posteriores aún. Las correcciones se generan conforme llegan más fases a las estaciones.
                      </div>
                    )}

                    <div className="border-t border-[#1e324e] pt-1.5">
                      <div className="mb-1 text-[10px] font-semibold text-slate-300">
                        Soluciones registradas ({activeSimEvent.revisions.length})
                      </div>
                      <div className="space-y-1">
                        {activeSimEvent.revisions.map((rev) => (
                          <div
                            key={rev.version}
                            className="flex items-center justify-between rounded bg-[#081220] px-2 py-1 text-[10px]"
                          >
                            <span className="truncate text-slate-200">
                              v{rev.version} · {rev.source} ({rev.status})
                            </span>
                            <span className="shrink-0 font-mono text-sky-300">
                              {formatMagnitude(rev.magnitude, rev.magnitudeType)} ·{' '}
                              {rev.depthKm !== null ? `${rev.depthKm.toFixed(1)} km` : '—'}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {activeSimEvent.possibleMatches && activeSimEvent.possibleMatches.length > 0 && (
                      <div className="border-t border-[#1e324e] pt-1.5">
                        <div className="mb-1 text-[10px] font-semibold text-sky-300">
                          Boletines secundarios consolidados ({activeSimEvent.possibleMatches.length})
                        </div>
                        <div className="space-y-1">
                          {activeSimEvent.possibleMatches.map((m) => (
                            <div
                              key={m.eventId}
                              className="flex items-center justify-between rounded bg-[#081220] px-2 py-1 text-[10px]"
                            >
                              <span className="text-slate-200">
                                {m.source} ({m.externalId})
                              </span>
                              <span className="font-mono text-slate-400">
                                {m.magnitude !== undefined && m.magnitude !== null
                                  ? formatMagnitude(m.magnitude, m.magnitudeType || 'desconocido')
                                  : '—'}{' '}
                                · Δ{m.distanceKm} km · Δ{m.originDiffSec} s
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
            <div className="mb-1.5 font-semibold text-slate-200">Bitácora Aislada de Simulación</div>
            <div className="max-h-36 space-y-1 overflow-y-auto font-mono text-[11px] text-slate-300">
              {simLog.length === 0 ? (
                <div className="text-slate-500">Presiona "Iniciar Simulación" o "Paso a paso".</div>
              ) : (
                simLog.map((line, i) => <div key={i}>{line}</div>)
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Final Report */}
      {report && (
        <div className="rounded-lg border border-amber-500/40 bg-[#0c1728] p-4 text-xs">
          <div className="flex items-center justify-between border-b border-[#1e324e] pb-2">
            <h2 className="text-sm font-bold text-amber-300">
              Informe Final de Simulación · {report.simulationId}
            </h2>
            <span className="font-mono text-[11px] text-slate-400">
              Duración: {report.simulatedResponseTimeSec} s
            </span>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <div className="font-semibold text-slate-200">Funciones verificadas</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-emerald-300">
                {report.succeededFunctions.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-semibold text-slate-200">Salidas y aislamiento</div>
              <div className="mt-1 space-y-1 text-[11px] text-slate-300">
                <div>Notificaciones generadas: {report.notificationsGenerated}</div>
                <div>Anuncios por voz: {report.announcementsMade}</div>
                <div>Sonidos reproducidos: {report.soundsPlayed.join(', ') || 'Ninguno asignado'}</div>
                <div>Datos tocados: {report.modifiedDatasets.join(', ')}</div>
              </div>
            </div>
            <div>
              <div className="font-semibold text-slate-200">Limitaciones y advertencia</div>
              <div className="mt-1 space-y-1 text-[11px] text-amber-200">
                {report.limitations.map((l) => (
                  <p key={l}>{l}</p>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {pastReports.length > 0 && (
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
          <div className="mb-1.5 font-semibold text-slate-200">
            Informes de Pruebas Anteriores ({pastReports.length})
          </div>
          <div className="flex flex-wrap gap-2">
            {pastReports.slice(0, 6).map((r) => (
              <button
                key={r.simulationId}
                type="button"
                onClick={() => setReport(r)}
                className="rounded border border-[#243b5c] bg-[#081220] px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
              >
                {r.simulationId} · {formatPanamaDateTime(r.finishedAtUtc)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
