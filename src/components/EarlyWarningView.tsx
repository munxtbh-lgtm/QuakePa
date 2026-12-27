import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Compass,
  MapPin,
  Radio,
  ShieldAlert,
  Volume2,
} from 'lucide-react';
import { haversineKm } from '../lib/geoPanama';
import {
  PANAMA_PROVINCE_CAPITALS,
  type ProvinceCapitalInfo,
} from '../lib/provinceWaveArrival';
import { classifyMmi, estimatePointMmi } from '../lib/shakeMapMmi';
import type {
  AppSettings,
  SeismicEvent,
  SeismicStation,
} from '../types/seismic';

interface EarlyWarningViewProps {
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  selectedEvent: SeismicEvent | null;
  wavePlaying: boolean;
  waveElapsedSec: number;
  stations: SeismicStation[];
  onTriggerTestSound?: () => void;
}

export function EarlyWarningView({
  settings,
  onUpdateSettings,
  selectedEvent,
  wavePlaying,
  waveElapsedSec,
  stations,
  onTriggerTestSound,
}: EarlyWarningViewProps) {
  const currentLoc = settings.earlyWarningLocation || {
    province: 'Panamá',
    cabecera: 'Ciudad de Panamá',
  };

  const [selectedProvince, setSelectedProvince] = useState(currentLoc.province);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [simulatedWarningSec, setSimulatedWarningSec] = useState<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  // Sync state if settings update
  useEffect(() => {
    if (settings.earlyWarningLocation?.province) {
      setSelectedProvince(settings.earlyWarningLocation.province);
    }
  }, [settings.earlyWarningLocation?.province]);

  const capitalInfo: ProvinceCapitalInfo =
    PANAMA_PROVINCE_CAPITALS[selectedProvince] || PANAMA_PROVINCE_CAPITALS['Panamá'];

  const handleSelectProvince = (prov: string) => {
    setSelectedProvince(prov);
    const cap = PANAMA_PROVINCE_CAPITALS[prov];
    if (cap) {
      onUpdateSettings({
        earlyWarningLocation: {
          province: cap.province,
          cabecera: cap.cabecera,
        },
      });
      setSaveSuccess(true);
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        setSaveSuccess(false);
      }, 3000);
    }
  };

  // Find nearest active seismic station to this provincial cabecera
  const nearestStations = useMemo(() => {
    const active = stations.filter((s) => s.availabilityStatus === 'transmision_confirmada');
    const pool = active.length > 0 ? active : stations;
    return pool
      .map((sta) => {
        const dist = haversineKm(capitalInfo.lat, capitalInfo.lon, sta.latitude, sta.longitude);
        return { ...sta, distKm: Number(dist.toFixed(1)) };
      })
      .sort((a, b) => a.distKm - b.distKm)
      .slice(0, 3);
  }, [stations, capitalInfo.lat, capitalInfo.lon]);

  // Real or selected ongoing event calculation relative to user's cabecera
  const liveWarning = useMemo(() => {
    if (!selectedEvent || (!wavePlaying && simulatedWarningSec === null)) return null;

    const distKm = haversineKm(
      selectedEvent.latitude,
      selectedEvent.longitude,
      capitalInfo.lat,
      capitalInfo.lon
    );
    const depth = selectedEvent.depthKm ?? 10;
    const hypKm = Math.sqrt(distKm * distKm + depth * depth);
    const vp = settings.vpKmS || 5.8;
    const vs = settings.vsKmS || 3.5;
    const pArrivalSec = hypKm / vp;
    const sArrivalSec = hypKm / vs;

    const elapsed = simulatedWarningSec !== null ? simulatedWarningSec : waveElapsedSec;
    const sRemainingSec = Math.max(0, sArrivalSec - elapsed);
    const sReached = elapsed >= sArrivalSec;

    const pointMmi = estimatePointMmi({
      magnitude: selectedEvent.magnitude ?? 5.0,
      depthKm: depth,
      epicentralDistanceKm: distKm,
    });
    const mmiClass = classifyMmi(pointMmi.mmi);

    return {
      event: selectedEvent,
      distKm: Number(distKm.toFixed(1)),
      pArrivalSec: Number(pArrivalSec.toFixed(1)),
      sArrivalSec: Number(sArrivalSec.toFixed(1)),
      sRemainingSec: Number(sRemainingSec.toFixed(1)),
      sReached,
      mmi: pointMmi.mmi,
      mmiClass,
    };
  }, [selectedEvent, wavePlaying, simulatedWarningSec, waveElapsedSec, capitalInfo, settings.vpKmS, settings.vsKmS]);

  // Simulator timer (stable 1s interval, not recreated on every tick)
  const isSimActive = simulatedWarningSec !== null;
  useEffect(() => {
    if (!isSimActive) return;
    const interval = window.setInterval(() => {
      setSimulatedWarningSec((prev) => {
        if (prev === null) return null;
        if (prev >= 45) return null; // End simulation after 45s
        return Number((prev + 1).toFixed(1));
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isSimActive]);

  const startLocalSimulation = () => {
    setSimulatedWarningSec(0);
    onTriggerTestSound?.();
  };

  const stopLocalSimulation = () => {
    setSimulatedWarningSec(null);
  };

  return (
    <div className="space-y-4 p-4 text-slate-100">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <AlertTriangle className="h-5 w-5 text-amber-400" />
            <span>Alerta Temprana Sísmica · Tu Ubicación</span>
          </h1>
          <p className="text-xs text-slate-400">
            Monitoreo y estimación de llegada de ondas P y S personalizada a la cabecera o capital de tu provincia en Panamá.
          </p>
        </div>

        {saveSuccess && (
          <div className="flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-950/40 px-3 py-1.5 text-xs text-emerald-300">
            <CheckCircle2 className="h-4 w-4" />
            <span>Ubicación guardada en tu dispositivo</span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* Location Picker Card */}
        <section className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-4 text-xs">
          <div className="flex items-center gap-2 border-b border-[#17263c] pb-2 font-semibold text-slate-200">
            <MapPin className="h-4 w-4 text-sky-400" />
            <span>Configuración de Tu Provincia y Cabecera</span>
          </div>

          <div>
            <label htmlFor="user-province-select" className="block text-[11px] font-medium text-slate-300">
              Selecciona tu provincia o comarca:
            </label>
            <select
              id="user-province-select"
              value={selectedProvince}
              onChange={(e) => handleSelectProvince(e.target.value)}
              className="mt-1.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2.5 py-1.5 font-medium text-slate-100 focus:border-sky-500 focus:outline-none"
            >
              {Object.keys(PANAMA_PROVINCE_CAPITALS).map((prov) => (
                <option key={prov} value={prov}>
                  {prov}
                </option>
              ))}
            </select>
          </div>

          <div className="rounded border border-[#17273f] bg-[#081220] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-slate-300">
              <span className="flex items-center gap-1.5 font-medium">
                <Building2 className="h-3.5 w-3.5 text-amber-400" />
                <span>Cabecera o Capital:</span>
              </span>
              <span className="font-bold text-white text-[13px]">{capitalInfo.cabecera}</span>
            </div>
            <div className="flex items-center justify-between text-[10.5px] text-slate-400">
              <span className="flex items-center gap-1">
                <Compass className="h-3 w-3 text-slate-500" />
                <span>Coordenadas de referencia:</span>
              </span>
              <span className="font-mono text-slate-300">
                {capitalInfo.lat.toFixed(4)}°N, {Math.abs(capitalInfo.lon).toFixed(4)}°W
              </span>
            </div>
            {capitalInfo.isComarca && (
              <div className="text-[10px] text-amber-300/80">
                Comarca indígena con cabecera gubernamental oficial en {capitalInfo.cabecera}.
              </div>
            )}
          </div>

          <div className="rounded border border-sky-500/25 bg-sky-950/20 p-2.5 text-[11px] text-sky-200 space-y-1">
            <div className="font-semibold text-sky-300">Privacidad y Simplicidad:</div>
            <p className="text-slate-300">
              No requiere GPS continuo ni registra tu dirección exacta. Al seleccionar tu cabecera provincial, el sistema calcula de inmediato el tiempo exacto que tardará en llegar la onda S hasta tu zona.
            </p>
          </div>

          {/* Nearest Stations */}
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-300">
              <Radio className="h-3.5 w-3.5 text-emerald-400" />
              <span>Estaciones sismológicas más cercanas a tu cabecera:</span>
            </div>
            <div className="space-y-1">
              {nearestStations.map((sta) => (
                <div
                  key={sta.id}
                  className="flex items-center justify-between rounded border border-[#13233b] bg-[#07101d] px-2 py-1 text-[10.5px]"
                >
                  <span className="font-mono text-slate-200">
                    {sta.network}.{sta.code} · {sta.name}
                  </span>
                  <span className="font-mono font-bold text-emerald-400">{sta.distKm} km</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live Early Warning Display */}
        <section className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-4 text-xs lg:col-span-2">
          <div className="flex items-center justify-between border-b border-[#17263c] pb-2">
            <div className="flex items-center gap-2 font-semibold text-slate-200">
              <ShieldAlert className="h-4 w-4 text-rose-400" />
              <span>Estado en Tiempo Real para {capitalInfo.cabecera} ({capitalInfo.province})</span>
            </div>

            {simulatedWarningSec !== null ? (
              <button
                type="button"
                onClick={stopLocalSimulation}
                className="rounded bg-rose-600 px-2 py-1 text-[11px] font-bold text-white hover:bg-rose-500"
              >
                Detener Prueba
              </button>
            ) : (
              <button
                type="button"
                onClick={startLocalSimulation}
                className="flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                <Volume2 className="h-3.5 w-3.5" />
                <span>Simular Alerta en mi Cabecera</span>
              </button>
            )}
          </div>

          {liveWarning ? (
            <div className="rounded-xl border-2 border-rose-500 bg-[#1e0714] p-4 space-y-3 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/30 px-2.5 py-0.5 text-[11px] font-black text-rose-300 uppercase tracking-wide">
                    <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping" />
                    ¡Alerta Temprana en Progreso!
                  </span>
                  <h2 className="mt-1 text-base font-extrabold text-white">
                    Sismo en {liveWarning.event.province} · Magnitud M {liveWarning.event.magnitude?.toFixed(1) || '—'}
                  </h2>
                </div>

                <div
                  className="rounded-lg px-3 py-1 text-center font-mono text-xs font-black shadow"
                  style={{
                    backgroundColor: liveWarning.mmiClass.color,
                    color: liveWarning.mmiClass.textColor,
                  }}
                >
                  <div>Intensidad esperada</div>
                  <div className="text-base">MMI {liveWarning.mmiClass.roman}</div>
                </div>
              </div>

              {/* Giant Countdown */}
              <div className="flex flex-col sm:flex-row items-center justify-between rounded-lg border border-rose-500/40 bg-[#2d0b1d] p-3 gap-3">
                <div>
                  <div className="text-[11px] font-bold text-slate-300 uppercase tracking-wide">
                    Arribo de Sacudida Principal (Onda S) a {capitalInfo.cabecera}:
                  </div>
                  <div className="text-xs text-rose-200">
                    Distancia epicentral: <span className="font-mono font-bold text-white">{liveWarning.distKm} km</span>
                  </div>
                </div>

                <div className="font-mono text-4xl sm:text-5xl font-black text-rose-400 tabular-nums animate-pulse drop-shadow-lg">
                  {liveWarning.sRemainingSec > 0 ? `${liveWarning.sRemainingSec.toFixed(0)} s` : '¡EN CURSO!'}
                </div>
              </div>

              {/* Safety Badge */}
              <div className="flex items-center gap-2.5 rounded-lg border border-amber-400/60 bg-amber-500/20 px-3.5 py-2.5 shadow">
                <ShieldAlert className="h-6 w-6 shrink-0 text-amber-300 animate-bounce" />
                <div>
                  <div className="text-sm font-black text-amber-200">
                    ¡AGÁCHATE, CÚBRETE Y SUJÉTATE!
                  </div>
                  <div className="text-[11px] text-amber-100/90">
                    Aléjate de ventanas, repisas y cables. Permanece en un lugar seguro hasta que cese la sacudida.
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-5 space-y-3">
              <div className="flex items-center gap-2.5 text-emerald-300">
                <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-400" />
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Monitoreo Activo · Tu zona está en calma
                  </h2>
                  <p className="text-[11px] text-emerald-200/80">
                    No se detectan ondas sísmicas aproximándose a la cabecera de {capitalInfo.province} ({capitalInfo.cabecera}).
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 text-[11px]">
                <div className="rounded border border-[#172944] bg-[#091424] p-2.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Clock className="h-3.5 w-3.5 text-sky-400" />
                    <span>Tiempo de Anticipación Típico</span>
                  </div>
                  <p className="mt-1 text-slate-400 text-[10.5px]">
                    En Panamá, la diferencia de velocidad entre la Onda P (~{(settings.vpKmS || 5.8).toFixed(2)} km/s) y la Onda S (~{(settings.vsKmS || 3.5).toFixed(2)} km/s) otorga entre <span className="font-semibold text-sky-300">10 y 65 segundos</span> de alerta temprana según la distancia al epicentro.
                  </p>
                </div>

                <div className="rounded border border-[#172944] bg-[#091424] p-2.5">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                    <Building2 className="h-3.5 w-3.5 text-amber-400" />
                    <span>Tu Cabecera de Referencia</span>
                  </div>
                  <p className="mt-1 text-slate-400 text-[10.5px]">
                    Configurada en <span className="font-semibold text-white">{capitalInfo.cabecera}</span> ({capitalInfo.province}). Cuando ocurra un sismo en cualquier parte del país, tu alerta mostrará el tiempo de llegada directo a tu capital.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Quick Explanatory Guide */}
          <div className="rounded-lg border border-[#17273f] bg-[#081220] p-3 text-[11px] space-y-1.5">
            <div className="font-semibold text-slate-200">¿Cómo funciona la Alerta Temprana en QuakeFAST?</div>
            <ol className="list-decimal pl-4 space-y-1 text-slate-400 text-[10.5px]">
              <li>
                <strong className="text-slate-300">Detección de Onda P:</strong> Los sismógrafos detectan primero las ondas compresionales (P), que viajan rápido pero no generan daños destructivos.
              </li>
              <li>
                <strong className="text-slate-300">Asociación y Localización:</strong> Con 3 o más estaciones se determina el epicentro y la profundidad del evento sísmico.
              </li>
              <li>
                <strong className="text-slate-300">Cuenta Regresiva a tu Cabecera:</strong> Se calcula de inmediato la llegada de la Onda S (la sacudida fuerte) a tu cabecera provincial, brindándote segundos cruciales para protegerte.
              </li>
            </ol>
          </div>
        </section>
      </div>
    </div>
  );
}
