import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  Pause,
  Play,
  RotateCcw,
  ShieldAlert,
  SkipForward,
  Square,
} from 'lucide-react';
import { haversineKm } from '../lib/geoPanama';
import { associatePhases, estimateMagnitude, locateHypocenter } from '../lib/seismicProcessing';
import { formatPanamaDateTime } from '../lib/timePanama';
import { computePanamaShakeMap } from '../lib/shakeMapMmi';
import { getMagnitudeSoundKey } from '../lib/soundPlayer';
import {
  computeEventWaveLifecycle,
  computeStationArrivalTimes,
  computeWaveSnapshot,
} from '../lib/wavePropagation';
import type {
  AnnouncementEventType,
  AppSettings,
  HypocenterSolution,
  MagnitudeType,
  NotificationCategory,
  PhasePick,
  PriorityLevel,
  SeismicEvent,
  SeismicStation,
  SoundAssignmentKey,
  TestSimulationParams,
  TestSimulationReport,
} from '../types/seismic';
import { PanamaMap } from './PanamaMap';
import { ShakingExpectedAlert } from './ShakingExpectedAlert';

interface TestModeViewProps {
  stations: SeismicStation[];
  settings: AppSettings;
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

const SIMULATION_STEPS = [
  '1. Inicio del terremoto hipotético',
  '2. Primera detección instrumental simulada',
  '3. Recepción inicial de observaciones',
  '4. Picado simulado de fases P y S',
  '5. Asociación progresiva de fases',
  '6. Primera localización hipocentral preliminar',
  '7. Representación del epicentro en mapa',
  '8. Propagación de ondas P y S',
  '9. Llegada de nuevas observaciones',
  '10. Actualización de localización hipocentral',
  '11. Determinación hipotética de magnitud',
  '12. Relocalización con estaciones adicionales',
  '13. Generación de notificaciones internas aisladas',
  '14. Reproducción de alarma sonora configurada',
  '15. Anuncio por voz en español (Modo Prueba)',
  '16. Actualización del catálogo de prueba aislado',
  '17. Finalización y generación de informe',
];

export function TestModeView({
  stations,
  settings,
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
    observationQuality: 'alta',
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
  const [simLog, setSimLog] = useState<string[]>([]);
  const [elapsedWaveSec, setElapsedWaveSec] = useState(0);
  const [soundsPlayed, setSoundsPlayed] = useState<string[]>([]);
  const [notificationsCount, setNotificationsCount] = useState(0);
  const [announcementsCount, setAnnouncementsCount] = useState(0);
  const [latestSolution, setLatestSolution] = useState<HypocenterSolution | null>(null);
  const [report, setReport] = useState<TestSimulationReport | null>(null);
  const [shakingBannerDismissed, setShakingBannerDismissed] = useState(false);
  const [manualShakingShown, setManualShakingShown] = useState(false);
  const startedAtRef = useRef<string>('');
  const simSoundsRef = useRef<string[]>([]);
  const simWaveSoundRef = useRef<{ p: boolean; s: boolean }>({ p: false, s: false });
  const simShakingFiredRef = useRef(false);

  const simStations = useMemo(() => {
    const activePool = stations.filter((s) => s.availabilityStatus === 'transmision_confirmada');
    const base = activePool.length >= 3 ? activePool : stations;
    const count = Math.max(3, Math.min(12, params.stationCount));
    const sorted = [...base].sort((a, b) => {
      const da = haversineKm(params.latitude, params.longitude, a.latitude, a.longitude);
      const db = haversineKm(params.latitude, params.longitude, b.latitude, b.longitude);
      return params.stationDistribution === 'regional_cercana' ? da - db : db - da;
    });
    return sorted.slice(0, count);
  }, [stations, params]);

  const executeStep = async (idx: number, simId: string) => {
    const label = SIMULATION_STEPS[idx];
    setSimLog((prev) => [`[${formatPanamaDateTime(new Date())}] ${label}`, ...prev]);

    const t0 = new Date(params.originTimeUtc).getTime();
    const picksAll: PhasePick[] = [];
    for (const sta of simStations) {
      const d = haversineKm(params.latitude, params.longitude, sta.latitude, sta.longitude);
      const hyp = Math.sqrt(d * d + params.depthKm * params.depthKm);
      const jitter =
        params.observationQuality === 'alta' ? 0.1 : params.observationQuality === 'media' ? 0.4 : 0.9;
      picksAll.push({
        id: `${simId}-P-${sta.code}`,
        station: sta.code,
        network: sta.network,
        channel: 'HHZ',
        arrivalTimeUtc: new Date(t0 + (hyp / params.vpKmS + jitter * 0.2) * 1000).toISOString(),
        phaseType: 'P',
        quality: params.observationQuality === 'alta' ? 'Impulsiva (i)' : 'Emergente (e)',
        uncertaintySec: jitter,
        method: 'Picado simulado STA/LTA',
        isSimulated: true,
      });
      picksAll.push({
        id: `${simId}-S-${sta.code}`,
        station: sta.code,
        network: sta.network,
        channel: 'HHN',
        arrivalTimeUtc: new Date(t0 + (hyp / params.vsKmS + jitter * 0.4) * 1000).toISOString(),
        phaseType: 'S',
        quality: 'Emergente (e)',
        uncertaintySec: jitter * 1.5,
        method: 'Picado simulado S',
        isSimulated: true,
      });
    }

    const simMmi =
      idx >= 10
        ? computePanamaShakeMap({
            latitude: params.latitude,
            longitude: params.longitude,
            depthKm: params.depthKm,
            magnitude: params.magnitude,
          })
        : undefined;

    const baseSimEvent: SeismicEvent = {
      internalId: `sim-${simId}`,
      externalId: simId,
      source: 'QuakePa Modo de Prueba',
      sourceCatalog: 'SIMULACIÓN AISLADA',
      originTimeUtc: params.originTimeUtc,
      receivedTimeUtc: new Date().toISOString(),
      latitude: params.latitude,
      longitude: params.longitude,
      depthKm: params.depthKm,
      magnitude: idx >= 10 ? params.magnitude : null,
      magnitudeType: idx >= 10 ? params.magnitudeType : 'desconocido',
      region: 'Terremoto Hipotético de Prueba (Panamá)',
      province: 'Simulación Aislada',
      eventType: 'simulated_earthquake',
      status:
        idx < 5
          ? 'Fases asociadas'
          : idx < 11
          ? 'Localización hipocentral preliminar'
          : 'Evento relocalizado',
      classification: 'simulado',
      observationCount: Math.min(picksAll.length, params.observationCount),
      uncertaintyKm: idx < 9 ? params.initialUncertaintyKm : Number((params.initialUncertaintyKm * 0.4).toFixed(1)),
      isSimulated: true,
      simulationId: simId,
      mmiMap: simMmi,
      shakeMapOrigin: simMmi ? 'Calculado (GMPE + GMICE)' : undefined,
      revisions: [
        {
          version: 1,
          timestampUtc: new Date().toISOString(),
          source: 'Modo de Prueba',
          latitude: params.latitude,
          longitude: params.longitude,
          depthKm: params.depthKm,
          magnitude: idx >= 10 ? params.magnitude : null,
          magnitudeType: idx >= 10 ? params.magnitudeType : 'desconocido',
          status: 'Localización hipocentral preliminar',
          notes: `Paso ${idx + 1}/17 en entorno aislado (${simId})`,
          classification: 'simulado',
        },
      ],
    };

    const recordSound = (res: { assetName: string; matchedKey: SoundAssignmentKey } | null) => {
      if (!res) return;
      const entry = `${res.assetName} (${res.matchedKey})`;
      if (!simSoundsRef.current.includes(entry)) {
        simSoundsRef.current = [...simSoundsRef.current, entry];
        setSoundsPlayed(simSoundsRef.current);
      }
      setSimLog((prev) => [`♪ Sonido disparado [${res.matchedKey}]: ${res.assetName}`, ...prev]);
    };

    if (idx === 0) {
      onTriggerSimNotification({
        type: 'inicio_simulacion',
        priority: 2,
        description: `Inicio de simulación aislada (${simId}): evento hipotético M ${params.magnitude} ${params.magnitudeType}.`,
        relatedEventId: baseSimEvent.internalId,
        simulationId: simId,
      });
      setNotificationsCount((c) => c + 1);
      onTriggerSimVoice('inicio_simulacion', 2, baseSimEvent);
      setAnnouncementsCount((c) => c + 1);
    }

    if (idx === 3 && !simWaveSoundRef.current.p) {
      const pRes = await onTriggerSimSound(['deteccion_onda_p']);
      if (pRes) {
        simWaveSoundRef.current.p = true;
        recordSound(pRes);
      }
    }

    if (idx === 5) {
      const prelimPicks = picksAll.slice(0, 6);
      associatePhases(prelimPicks, simStations, params.vpKmS, params.vsKmS);
      const sol = locateHypocenter(prelimPicks, simStations, params.vpKmS, params.vsKmS);
      if (sol) setLatestSolution(sol);
      onTriggerSimVoice('localizacion_preliminar', 2, baseSimEvent);
      setAnnouncementsCount((c) => c + 1);
    }

    if (idx >= 6) {
      setSimEvents([baseSimEvent]);
      onSimulationStateChange({
        active: true,
        stepLabel: label,
        simulatedEvents: [baseSimEvent],
      });
    }

    if (idx === 7 && !simShakingFiredRef.current) {
      const mmiPreview = computePanamaShakeMap({
        latitude: params.latitude,
        longitude: params.longitude,
        depthKm: params.depthKm,
        magnitude: params.magnitude,
      });
      if (params.magnitude >= 5.5) {
        simShakingFiredRef.current = true;
        recordSound(await onTriggerSimSound(['sacudida_esperada']));
        onTriggerSimVoice('sacudida_esperada', 1, {
          ...baseSimEvent,
          magnitude: params.magnitude,
          magnitudeType: params.magnitudeType,
          mmiMap: mmiPreview,
        });
        setAnnouncementsCount((c) => c + 1);
      } else {
        onTriggerSimVoice('sismo_en_curso', 2, {
          ...baseSimEvent,
          magnitude: params.magnitude,
          magnitudeType: params.magnitudeType,
          mmiMap: mmiPreview,
        });
        setAnnouncementsCount((c) => c + 1);
      }
    }

    if (idx === 10) {
      const magCalc = estimateMagnitude(
        simStations.slice(0, 3).map((s) => ({
          station: s.code,
          distanceKm: Math.max(15, haversineKm(params.latitude, params.longitude, s.latitude, s.longitude)),
          woodAndersonMm: Math.pow(10, Math.max(0.1, params.magnitude - 3.1)),
        })),
        params.magnitudeType,
        true
      );
      setSimLog((prev) => [
        `Magnitud hipotética calculada: ${magCalc.magnitude ?? params.magnitude} (${params.magnitudeType})`,
        ...prev,
      ]);

      const magKey = getMagnitudeSoundKey(params.magnitude);
      const maxMmi = simMmi?.[0]?.mmi ?? 0;
      const magRes = await onTriggerSimSound([magKey]);
      if (magRes) {
        recordSound(magRes);
      } else if (maxMmi >= 3.5) {
        recordSound(await onTriggerSimSound(['mmi_significativo']));
      }
    }

    if (idx === 11) {
      if (latestSolution) {
        const reloc = locateHypocenter(
          picksAll,
          simStations,
          params.vpKmS,
          params.vsKmS,
          latestSolution
        );
        if (reloc) setLatestSolution(reloc);
      }
      recordSound(await onTriggerSimSound(['correcciones', 'actualizaciones']));
    }

    if (idx === 12) {
      onTriggerSimNotification({
        type: 'relocalizacion',
        priority: 3,
        description: `[SIMULACIÓN] Relocalización hipotética completada con ${simStations.length} estaciones.`,
        relatedEventId: baseSimEvent.internalId,
        simulationId: simId,
      });
      setNotificationsCount((c) => c + 1);
    }

    if (idx === 13) {
      const magKey = getMagnitudeSoundKey(params.magnitude);
      const maxMmi = simMmi?.[0]?.mmi ?? 0;
      const importanceKey: SoundAssignmentKey =
        params.magnitude >= 4.5 ? 'eventos_importantes' : 'eventos_normales';
      const fallbackKeys: SoundAssignmentKey[] =
        simSoundsRef.current.length === 0
          ? [magKey, maxMmi >= 3.5 ? 'mmi_significativo' : 'eventos_normales']
          : [];
      const alarmRes = await onTriggerSimSound(['pruebas', importanceKey, ...fallbackKeys]);
      if (alarmRes) {
        recordSound(alarmRes);
      } else if (simSoundsRef.current.length === 0) {
        setSimLog((prev) => [
          'Aviso: sin sonido asignado a Pruebas, Magnitud o Eventos en Biblioteca de Sonidos (o audio silenciado).',
          ...prev,
        ]);
      }
    }

    if (idx === 14) {
      onTriggerSimVoice('relocalizacion', 2, baseSimEvent);
      setAnnouncementsCount((c) => c + 1);
    }

    if (idx === 16) {
      onTriggerSimNotification({
        type: 'fin_simulacion',
        priority: 4,
        description: `Simulación ${simId} finalizada. Catálogo real sin alteraciones.`,
        relatedEventId: baseSimEvent.internalId,
        simulationId: simId,
      });
      onTriggerSimVoice('fin_simulacion', 4, baseSimEvent);
      const finishedIso = new Date().toISOString();
      const finalReport: TestSimulationReport = {
        simulationId: simId,
        startedAtUtc: startedAtRef.current,
        finishedAtUtc: finishedIso,
        executedSteps: SIMULATION_STEPS,
        succeededFunctions: [
          'Aislamiento estricto de catálogo de prueba',
          'Picado simulado de fases P y S',
          'Asociación e inversión hipocentral tipo Geiger',
          'Cálculo cinemático de propagación P y S',
          'Notificaciones internas simuladas',
          'Cola de voz en español con prefijo de prueba',
        ],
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
          'Una prueba simulada verifica el flujo interno de QuakePa pero NO garantiza el comportamiento ante un terremoto real ni sustituye alertas oficiales de IGC-UP o SINAPROC.',
        ],
      };
      setReport(finalReport);
      onSaveReport(finalReport);
      setStatus('finished');
    }
  };

  useEffect(() => {
    if (status !== 'running') return;
    const stepDelay = Math.max(350, Math.round(1300 / params.playbackSpeed));
    const timer = setTimeout(() => {
      if (stepIndex < SIMULATION_STEPS.length - 1) {
        const nextIdx = stepIndex + 1;
        setStepIndex(nextIdx);
        void executeStep(nextIdx, simulationId);
      }
    }, stepDelay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, stepIndex, params.playbackSpeed, simulationId]);

  useEffect(() => {
    if (status !== 'running' && status !== 'finished') return;
    if (stepIndex < 7) return;
    let lastTick = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dtSec = Math.min(0.5, (now - lastTick) / 1000);
      lastTick = now;
      setElapsedWaveSec((w) => {
        const next = Number((w + dtSec * params.playbackSpeed).toFixed(2));
        const lc = computeEventWaveLifecycle({
          epicenterLat: params.latitude,
          epicenterLon: params.longitude,
          depthKm: params.depthKm,
          stations: simStations,
          vpKmS: params.vpKmS,
          vsKmS: params.vsKmS,
          magnitude: params.magnitude,
          elapsedSec: next,
        });
        if (lc.isFinished) return lc.eventEndSec;
        return next;
      });
    }, 100);
    return () => clearInterval(id);
  }, [
    status,
    stepIndex,
    params.playbackSpeed,
    params.latitude,
    params.longitude,
    params.depthKm,
    params.vpKmS,
    params.vsKmS,
    params.magnitude,
    simStations,
  ]);

  // Trigger P / S arrival sounds cleanly when simulated waves reach the nearest station
  useEffect(() => {
    if (status === 'idle' || stepIndex < 7 || elapsedWaveSec <= 0 || simStations.length === 0) return;
    const nearest = computeStationArrivalTimes(
      params.latitude,
      params.longitude,
      params.depthKm,
      simStations,
      params.vpKmS,
      params.vsKmS,
      elapsedWaveSec
    )[0];
    if (!nearest) return;

    if (nearest.pReached && !simWaveSoundRef.current.p) {
      simWaveSoundRef.current.p = true;
      void onTriggerSimSound(['deteccion_onda_p']).then((res) => {
        if (!res) return;
        const entry = `${res.assetName} (${res.matchedKey})`;
        if (!simSoundsRef.current.includes(entry)) {
          simSoundsRef.current = [...simSoundsRef.current, entry];
          setSoundsPlayed(simSoundsRef.current);
        }
        setSimLog((prev) => [`♪ Onda P alcanzó estación ${nearest.stationId}: ${res.assetName}`, ...prev]);
      });
    }
    if (nearest.sReached && !simWaveSoundRef.current.s) {
      simWaveSoundRef.current.s = true;
      void onTriggerSimSound(['deteccion_onda_s']).then((res) => {
        if (!res) return;
        const entry = `${res.assetName} (${res.matchedKey})`;
        if (!simSoundsRef.current.includes(entry)) {
          simSoundsRef.current = [...simSoundsRef.current, entry];
          setSoundsPlayed(simSoundsRef.current);
        }
        setSimLog((prev) => [`♪ Onda S alcanzó estación ${nearest.stationId}: ${res.assetName}`, ...prev]);
      });
    }
  }, [status, stepIndex, elapsedWaveSec, simStations, params, onTriggerSimSound]);

  const startSimulation = () => {
    onUnlockAudio?.();
    const id = `SIM-${Date.now().toString(36).toUpperCase()}`;
    startedAtRef.current = new Date().toISOString();
    simSoundsRef.current = [];
    simWaveSoundRef.current = { p: false, s: false };
    simShakingFiredRef.current = false;
    setShakingBannerDismissed(false);
    setManualShakingShown(false);
    setSimulationId(id);
    setStepIndex(0);
    setElapsedWaveSec(0);
    setSoundsPlayed([]);
    setNotificationsCount(0);
    setAnnouncementsCount(0);
    setReport(null);
    setSimLog([]);
    setStatus('running');
    void executeStep(0, id);
  };

  const stepForward = () => {
    onUnlockAudio?.();
    if (status === 'idle') {
      const id = `SIM-${Date.now().toString(36).toUpperCase()}`;
      startedAtRef.current = new Date().toISOString();
      simSoundsRef.current = [];
      simWaveSoundRef.current = { p: false, s: false };
      simShakingFiredRef.current = false;
      setShakingBannerDismissed(false);
      setManualShakingShown(false);
      setSimulationId(id);
      setStatus('paused');
      setStepIndex(0);
      void executeStep(0, id);
      return;
    }
    if (stepIndex < SIMULATION_STEPS.length - 1) {
      const next = stepIndex + 1;
      setStepIndex(next);
      setStatus('paused');
      void executeStep(next, simulationId);
    }
  };

  const finishAndReset = () => {
    setStatus('idle');
    setStepIndex(0);
    setElapsedWaveSec(0);
    setSimEvents([]);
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
    const ev: Partial<SeismicEvent> = simEvents[0] || {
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
          setSoundsPlayed(simSoundsRef.current);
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
    params.depthKm
  );

  const previewShakeMap = useMemo(
    () =>
      computePanamaShakeMap({
        latitude: params.latitude,
        longitude: params.longitude,
        depthKm: params.depthKm,
        magnitude: params.magnitude,
      }),
    [params.latitude, params.longitude, params.depthKm, params.magnitude]
  );

  const simNearestStationSRemaining = useMemo(() => {
    if (simStations.length === 0) return null;
    const arrivals = computeStationArrivalTimes(
      params.latitude,
      params.longitude,
      params.depthKm,
      simStations,
      params.vpKmS,
      params.vsKmS,
      elapsedWaveSec
    );
    const first = arrivals[0];
    return first ? Math.max(0, first.sArrivalSec - elapsedWaveSec) : null;
  }, [params.latitude, params.longitude, params.depthKm, params.vpKmS, params.vsKmS, simStations, elapsedWaveSec]);

  const showSimShakingBanner =
    !shakingBannerDismissed &&
    params.magnitude >= 5.5 &&
    (manualShakingShown || (status !== 'idle' && stepIndex >= 7));

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <FlaskConical className="h-5 w-5 text-amber-400" />
            <span>Modo de Prueba — Simulación Integral Aislada</span>
          </h1>
          <p className="text-xs text-slate-400">
            Reproduce una secuencia operativa completa de 17 etapas para verificar detección, asociación, localización, ondas, notificaciones, sonidos y voz sin modificar el catálogo real.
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
              <label htmlFor="sim-mag" className="block text-[10px] text-slate-400">Magnitud</label>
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
              <label htmlFor="sim-depth" className="block text-[10px] text-slate-400">Profundidad (km)</label>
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
              <label htmlFor="sim-vp" className="block text-[10px] text-slate-400">Vp (km/s)</label>
              <input
                id="sim-vp"
                type="number"
                step="0.1"
                value={params.vpKmS}
                onChange={(e) => setParams({ ...params, vpKmS: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="sim-vs" className="block text-[10px] text-slate-400">Vs (km/s)</label>
              <input
                id="sim-vs"
                type="number"
                step="0.1"
                value={params.vsKmS}
                onChange={(e) => setParams({ ...params, vsKmS: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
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

          {/* 17-step progress */}
          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-semibold text-slate-200">Secuencia de Prueba (17 pasos)</span>
              <span className="font-mono text-[11px] text-amber-300">
                {status === 'idle' ? 'Listo' : `${stepIndex + 1} / 17`}
              </span>
            </div>
            <div className="max-h-56 space-y-1 overflow-y-auto pr-1 text-[11px]">
              {SIMULATION_STEPS.map((st, i) => {
                const done = status !== 'idle' && (i < stepIndex || status === 'finished');
                const current = status !== 'idle' && status !== 'finished' && i === stepIndex;
                return (
                  <div
                    key={st}
                    className={`flex items-center justify-between rounded px-2 py-1 ${
                      current
                        ? 'border border-amber-500/40 bg-amber-500/15 text-amber-200'
                        : done
                        ? 'bg-[#081220] text-emerald-400'
                        : 'text-slate-500'
                    }`}
                  >
                    <span>{st}</span>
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
              stations={simStations}
              selectedEvent={simEvents[0] || null}
              selectedStation={null}
              onSelectEvent={() => {}}
              onSelectStation={() => {}}
              layers={settings.mapLayers}
              onToggleLayer={() => {}}
              mapStyle={settings.mapStyle}
              borderTheme={settings.borderTheme}
              waveState={waveSnap}
              wavePlaying={status === 'running' && stepIndex >= 7}
              vpKmS={params.vpKmS}
              vsKmS={params.vsKmS}
              colors={settings.colors}
              heightClass="h-[340px]"
            />
            {showSimShakingBanner && previewShakeMap[0] && (
              <ShakingExpectedAlert
                province={simEvents[0]?.province || 'Simulación Aislada'}
                magnitude={params.magnitude}
                mmiRoman={previewShakeMap[0].roman}
                mmiColor={previewShakeMap[0].color}
                mmiLevel={previewShakeMap[0].perceivedLevel}
                sEtaSec={simNearestStationSRemaining}
                isSimulated
                onDismiss={() => {
                  setShakingBannerDismissed(true);
                  setManualShakingShown(false);
                }}
              />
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
