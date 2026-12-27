import { useEffect, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  Download,
  RotateCcw,
  Settings,
  Upload,
} from 'lucide-react';
import type { GlobalConfigMetadata } from '../lib/globalConfig';
import {
  DEFAULT_LIVE_STA_LTA_THRESHOLD,
  MAX_STA_LTA_THRESHOLD,
  MIN_STA_LTA_THRESHOLD,
  validateStaLtaThreshold,
} from '../lib/seismicProcessing';
import { DEFAULT_SETTINGS, GLOBAL_CONFIG_VERSION } from '../lib/storageDb';
import { PANAMA_PROVINCE_CAPITALS } from '../lib/provinceWaveArrival';
import type { AppSettings, DataSourceInfo, ModuleMaturityCode } from '../types/seismic';

interface SettingsViewProps {
  settings: AppSettings;
  sources: DataSourceInfo[];
  configMeta?: GlobalConfigMetadata | null;
  globalVersion?: number;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onResetDefaults: () => Promise<void>;
  onImportSettingsJson: (imported: AppSettings) => void;
  onOpenAuthorCredits?: () => void;
  onPreviewClusterBox?: () => void;
}

const MATURITY_LEGEND: Record<ModuleMaturityCode, { label: string; cls: string }> = {
  A: { label: 'A · Operativa con datos reales verificados', cls: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/35' },
  B: { label: 'B · Implementada con cálculo local / parcial', cls: 'text-sky-300 bg-sky-500/15 border-sky-500/35' },
  C: { label: 'C · Arquitectura preparada (requiere ingesta continua)', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/35' },
  D: { label: 'D · Simulada únicamente en Modo de Prueba', cls: 'text-purple-300 bg-purple-500/15 border-purple-500/35' },
  E: { label: 'E · No disponible por limitación externa de fuente', cls: 'text-rose-400 bg-rose-500/15 border-rose-500/35' },
};

const MODULE_STATUS_TABLE: Array<{
  module: string;
  code: ModuleMaturityCode;
  detail: string;
}> = [
  {
    module: 'Mapa exclusivo de Panamá (13 provincias y comarcas, sin países vecinos)',
    code: 'A',
    detail: 'Polígonos reales geoBoundaries ADM0/ADM1 con máscara inversa estricta y simbología operativa.',
  },
  {
    module: 'Catálogo Multi-Fuente (USGS GeoJSON, EMSC JSON, GEOFON Text)',
    code: 'A',
    detail: 'Consulta en vivo desde backend Express con asociación prudente sin fusión prematura ni conversión de magnitudes.',
  },
  {
    module: 'Inventario Nacional y Metadatos de Estaciones (CU, PA, XV, AM)',
    code: 'A',
    detail: 'Consultado en tiempo real contra EarthScope FDSN Station y Raspberry Shake FDSN, diferenciando metadatos vs disponibilidad.',
  },
  {
    module: 'Consumidor Continuo SeedLink TCP v4.0 (rtserve.earthscope.org:18000)',
    code: 'A',
    detail: 'Flujo TCP persistente con reconexión automática, decodificación continua MiniSEED (CU.BCIP, PA.BRU2, TC.DRK0, TC.PIRO, CM.LCBC, G.HDC, II.JTS) y emisión SSE en tiempo real; FDSN Dataselect opera como recuperación.',
  },
  {
    module: 'Ingesta Raspberry Shake en Vivo (<2.5 s CAPS WebSocket + DataCast UDP / SeedLink Local)',
    code: 'A',
    detail: 'Flujo continuo 100 Hz vía CAPS WebSocket (<2.5 s) en Azuero/Los Santos (AM.R038E, AM.RE9F3), Panamá (AM.R0B80, AM.R9B15, AM.SA041) y Chiriquí (AM.S9BF0, AM.RFA73, AM.R2DC8, AM.SDE9D), además de receptor UDP :8800 / HTTP POST /api/raspberry/datacast y nodos SeedLink TCP locales.',
  },
  {
    module: 'Procesamiento Sísmico Continuo (STA/LTA, picado P/S, asociación, Geiger, ML)',
    code: 'A',
    detail: 'Ejecutado continuamente sobre búfer circular MiniSEED/DataCast y bajo demanda en FDSN Dataselect; rechaza localizaciones con < 3 estaciones y calcula incertidumbre y versiones previas.',
  },
  {
    module: 'Biblioteca de Sonidos (15 MP3 originales de ISC + importación local)',
    code: 'A',
    detail: 'Recuperados y servidos desde almacenamiento local con duración medida, control de volumen, habilitación y asignación libre.',
  },
  {
    module: 'Sistema de Voz en Español (Gemini TTS servidor + Web Speech respaldo)',
    code: 'B',
    detail: 'Cola priorizada P1–P5 y locución Gemini TTS en servidor si GEMINI_API_KEY está configurada; si falta clave o bloquea navegador, informa estado real.',
  },
  {
    module: 'Propagación de Ondas P y S / Reproducción Histórica / Estadísticas',
    code: 'B',
    detail: 'Modelo cinemático homogéneo aproximado (Vp/Vs configurables), 5 sismos históricos reales de Panamá y métricas descriptivas no predictivas.',
  },
  {
    module: 'Modo de Prueba Aislado (17 pasos con simulationId)',
    code: 'D',
    detail: 'Simulación completa en entorno aislado que nunca contamina el catálogo real ni la estadística histórica.',
  },
  {
    module: 'API pública / SeedLink abierto de IGC-UP (RP), ACP (PC), USMA (P0), UTP (VP)',
    code: 'E',
    detail: 'Ninguna de estas redes publica actualmente endpoints FDSN Dataselect/SeedLink abiertos ni JSON REST público documentado.',
  },
];

export function SettingsView({
  settings,
  sources,
  configMeta,
  globalVersion = GLOBAL_CONFIG_VERSION,
  onUpdateSettings,
  onResetDefaults,
  onImportSettingsJson,
  onOpenAuthorCredits,
  onPreviewClusterBox,
}: SettingsViewProps) {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const activeStaLta = validateStaLtaThreshold(
    settings.staLtaTriggerRatio ?? DEFAULT_LIVE_STA_LTA_THRESHOLD
  ).value;
  const [staLtaDraft, setStaLtaDraft] = useState<string>(() => String(activeStaLta));
  const [staLtaError, setStaLtaError] = useState<string | null>(null);
  const customCount = configMeta?.customizedPaths?.length ?? 0;

  useEffect(() => {
    const parsedDraft = validateStaLtaThreshold(staLtaDraft);
    if (parsedDraft.valid && parsedDraft.value !== activeStaLta) {
      setStaLtaDraft(String(activeStaLta));
      setStaLtaError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStaLta]);

  const handleStaLtaChange = (rawStr: string) => {
    setStaLtaDraft(rawStr);
    const check = validateStaLtaThreshold(rawStr);
    if (!check.valid) {
      setStaLtaError(check.error || 'Valor STA/LTA inválido.');
      return;
    }
    setStaLtaError(null);
    onUpdateSettings({ staLtaTriggerRatio: check.value });
  };

  const handleExportSettings = () => {
    const json = JSON.stringify(settings, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quakepa-configuracion-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMessage('Configuración exportada correctamente en JSON.');
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<AppSettings>;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        !parsed.mapLayers ||
        typeof parsed.mapLayers !== 'object' ||
        Array.isArray(parsed.mapLayers) ||
        !parsed.colors ||
        typeof parsed.colors !== 'object' ||
        Array.isArray(parsed.colors)
      ) {
        throw new Error('El archivo JSON no corresponde a una configuración válida de QuakePa.');
      }
      const numInRange = (val: unknown, fallback: number, min: number, max: number) =>
        typeof val === 'number' && Number.isFinite(val) ? Math.min(max, Math.max(min, val)) : fallback;
      const safeVp = numInRange(parsed.vpKmS, DEFAULT_SETTINGS.vpKmS, 4.0, 9.0);
      const safeVsRaw = numInRange(parsed.vsKmS, DEFAULT_SETTINGS.vsKmS, 2.0, 5.5);
      const safeVs = safeVsRaw >= safeVp ? Math.max(2.0, Number((safeVp / 1.73).toFixed(2))) : safeVsRaw;
      const merged: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        vpKmS: safeVp,
        vsKmS: safeVs,
        soundMasterVolume: numInRange(parsed.soundMasterVolume, DEFAULT_SETTINGS.soundMasterVolume, 0, 1),
        waveSpeedMultiplier: numInRange(parsed.waveSpeedMultiplier, DEFAULT_SETTINGS.waveSpeedMultiplier, 0.25, 10),
        clusterMinStations: Math.round(numInRange(parsed.clusterMinStations, DEFAULT_SETTINGS.clusterMinStations, 1, 10)),
        enabledSources: { ...DEFAULT_SETTINGS.enabledSources, ...(parsed.enabledSources || {}) },
        mapLayers: { ...DEFAULT_SETTINGS.mapLayers, ...(parsed.mapLayers || {}) },
        colors: { ...DEFAULT_SETTINGS.colors, ...(parsed.colors || {}) },
        voiceSettings: {
          ...DEFAULT_SETTINGS.voiceSettings,
          ...(parsed.voiceSettings || {}),
          enabledCategories: {
            ...DEFAULT_SETTINGS.voiceSettings.enabledCategories,
            ...(parsed.voiceSettings?.enabledCategories || {}),
          },
        },
        notificationRules: {
          ...DEFAULT_SETTINGS.notificationRules,
          ...(parsed.notificationRules || {}),
          enabledCategories: {
            ...DEFAULT_SETTINGS.notificationRules.enabledCategories,
            ...(parsed.notificationRules?.enabledCategories || {}),
          },
        },
        institutionalPrelimFilter: {
          ...DEFAULT_SETTINGS.institutionalPrelimFilter,
          ...(parsed.institutionalPrelimFilter || {}),
        },
        staLtaTriggerRatio: validateStaLtaThreshold(
          parsed.staLtaTriggerRatio ?? DEFAULT_LIVE_STA_LTA_THRESHOLD
        ).value,
        hiddenStationIds: Array.isArray(parsed.hiddenStationIds)
          ? parsed.hiddenStationIds
              .filter((id: unknown): id is string => typeof id === 'string')
              .map((id: string) => id.trim().toUpperCase())
              .filter((id: string) => /^[A-Z0-9.]{2,20}$/.test(id))
          : DEFAULT_SETTINGS.hiddenStationIds ?? [],
        christmasEditionEnabled:
          typeof parsed.christmasEditionEnabled === 'boolean'
            ? parsed.christmasEditionEnabled
            : DEFAULT_SETTINGS.christmasEditionEnabled,
      };
      setStaLtaDraft(String(merged.staLtaTriggerRatio));
      setStaLtaError(null);
      onImportSettingsJson(merged);
      setStatusMessage(`Configuración importada desde "${file.name}".`);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : 'Error leyendo el archivo JSON.');
    }
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <Settings className="h-5 w-5 text-sky-400" />
            <span>Configuración, Persistencia y Documentación Técnica</span>
          </h1>
          <p className="text-xs text-slate-400">
            Ajustes locales guardados en IndexedDB (quakepa_db), parámetros geofísicos de propagación y estado real de desarrollo por módulo.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={handleExportSettings}
            className="flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Exportar JSON</span>
          </button>
          <label className="flex cursor-pointer items-center gap-1.5 rounded border border-[#243b5c] bg-[#101e33] px-3 py-1.5 font-medium text-slate-200 hover:text-white">
            <Upload className="h-3.5 w-3.5" />
            <span>Importar JSON</span>
            <input type="file" accept=".json,application/json" onChange={handleImportFile} className="hidden" />
          </label>
          <button
            type="button"
            onClick={async () => {
              await onResetDefaults();
              setStaLtaDraft(String(DEFAULT_LIVE_STA_LTA_THRESHOLD));
              setStaLtaError(null);
              setStatusMessage('Valores por defecto restaurados correctamente.');
            }}
            className="flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 font-medium text-rose-300 hover:bg-rose-500/25"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Restaurar valores</span>
          </button>
        </div>
      </div>

      {statusMessage && (
        <div className="flex items-center gap-2 rounded border border-emerald-500/40 bg-emerald-950/35 px-3 py-2 text-xs text-emerald-200">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}

      {/* Core Settings Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* General & Polling */}
        <section className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <h2 className="font-semibold text-white">Parámetros Generales y Fuentes</h2>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <span className="block text-[10px] text-slate-400">Idioma / Zona Horaria</span>
              <div className="mt-0.5 rounded border border-[#1e324e] bg-[#081220] px-2 py-1 font-mono text-[11px] text-slate-200">
                es · America/Panama
              </div>
            </div>
            <div>
              <label htmlFor="cfg-theme" className="block text-[10px] text-slate-400">
                Contraste visual
              </label>
              <select
                id="cfg-theme"
                value={settings.theme}
                onChange={(e) =>
                  onUpdateSettings({ theme: e.target.value as AppSettings['theme'] })
                }
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
              >
                <option value="dark">Oscuro operativo</option>
                <option value="high_contrast">Alto contraste</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-poll" className="block text-[10px] text-slate-400">
                Respaldo HTTP catálogos (s)
              </label>
              <input
                id="cfg-poll"
                type="number"
                min={30}
                max={600}
                value={settings.pollIntervalSec}
                onChange={(e) => onUpdateSettings({ pollIntervalSec: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="cfg-cluster-min" className="block text-[10px] text-slate-400">
                Mínimo de estaciones en clúster (predet. 3)
              </label>
              <select
                id="cfg-cluster-min"
                value={Math.max(1, Math.min(6, settings.clusterMinStations ?? 3))}
                onChange={(e) => {
                  const val = Math.round(Number(e.target.value));
                  onUpdateSettings({
                    clusterMinStations: Number.isFinite(val) ? Math.max(1, Math.min(6, val)) : 3,
                  });
                }}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              >
                <option value={1}>1 estación</option>
                <option value={2}>2 estaciones</option>
                <option value={3}>3 estaciones (predet.)</option>
                <option value={4}>4 estaciones</option>
                <option value={5}>5 estaciones</option>
                <option value={6}>6 estaciones</option>
              </select>
              <p className="mt-0.5 text-[9.5px] leading-tight text-slate-400">
                1–2 activa detección inmediata (&lt; 2–3s) y epicentro preliminar; 3+ provee máxima restricción azimutal.
              </p>
            </div>
            <div className="col-span-2 rounded border border-[#1a2d47] bg-[#081220] p-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="cfg-sta-lta-ratio" className="text-[11px] font-semibold text-slate-200">
                  Umbral de activación STA/LTA (ratio, predet. 7.0)
                </label>
                <span
                  data-testid="active-stalta-badge"
                  className="rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-300 tabular-nums"
                >
                  Activo: {activeStaLta.toFixed(1)}
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  id="cfg-sta-lta-ratio"
                  type="number"
                  step="0.1"
                  min={MIN_STA_LTA_THRESHOLD}
                  max={MAX_STA_LTA_THRESHOLD}
                  value={staLtaDraft}
                  onChange={(e) => handleStaLtaChange(e.target.value)}
                  onBlur={() => {
                    if (!validateStaLtaThreshold(staLtaDraft).valid) {
                      setStaLtaDraft(String(activeStaLta));
                      setStaLtaError(null);
                    }
                  }}
                  className="w-28 rounded border border-[#243b5c] bg-[#0c1728] px-2 py-1 font-mono text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => handleStaLtaChange(String(DEFAULT_LIVE_STA_LTA_THRESHOLD))}
                  className="rounded border border-[#243b5c] bg-[#101e33] px-2 py-1 text-[10.5px] text-slate-300 hover:text-white"
                >
                  Restaurar 7.0
                </button>
                <span className="font-mono text-[10px] text-slate-400">
                  Rango: {MIN_STA_LTA_THRESHOLD.toFixed(1)}–{MAX_STA_LTA_THRESHOLD.toFixed(1)}
                </span>
              </div>
              {staLtaError && (
                <p role="alert" className="mt-1 text-[10.5px] font-medium text-rose-400">
                  {staLtaError}
                </p>
              )}
              <p className="mt-1 text-[9.5px] leading-relaxed text-slate-400">
                Representa la relación de energía STA/LTA (no es una magnitud sísmica). Se aplica en tiempo real al detector SeedLink/FDSN/DataCast sin reiniciar ni modificar detecciones pasadas.
              </p>
            </div>
            <div>
              <label htmlFor="cfg-master-vol" className="block text-[10px] text-slate-400">
                Volumen maestro ({Math.round(settings.soundMasterVolume * 100)}%)
              </label>
              <input
                id="cfg-master-vol"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.soundMasterVolume}
                onChange={(e) => onUpdateSettings({ soundMasterVolume: Number(e.target.value) })}
                className="mt-2 w-full accent-sky-500"
              />
            </div>
            <div className="col-span-2 rounded border border-[#1a2d47] bg-[#081220] p-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div
                    id="cfg-christmas-label"
                    className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-100"
                  >
                    <span>QuakePa Navideño</span>
                  </div>
                  <p className="mt-0.5 text-[9.5px] leading-relaxed text-slate-400">
                    Activa la decoración visual «QuakePa 1.0.5 Christmas Edition» (luces, nieve solo fuera del mapa, gorro y adornos discretos). Al desactivarla, regresa de inmediato a la apariencia original.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.christmasEditionEnabled !== false}
                  aria-labelledby="cfg-christmas-label"
                  data-testid="toggle-christmas-edition"
                  onClick={() =>
                    onUpdateSettings({
                      christmasEditionEnabled: settings.christmasEditionEnabled === false,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-sky-500/60 ${
                    settings.christmasEditionEnabled !== false
                      ? 'border-emerald-500/60 bg-emerald-600/80'
                      : 'border-[#2b4263] bg-[#0f1d33]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      settings.christmasEditionEnabled !== false ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
              <div className="mt-1.5 flex items-center justify-between text-[10px]">
                <span className="text-slate-400">Preferencia guardada por usuario (default global v{globalVersion})</span>
                <span
                  data-testid="christmas-edition-state"
                  className={`font-mono font-semibold ${
                    settings.christmasEditionEnabled !== false ? 'text-emerald-300' : 'text-slate-400'
                  }`}
                >
                  {settings.christmasEditionEnabled !== false ? 'Activado' : 'Desactivado'}
                </span>
              </div>
            </div>

            {/* Modo cinemático / seguimiento de ondas */}
            <div className="col-span-2 rounded border border-[#1a2d47] bg-[#081220] p-2.5">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div
                    id="cfg-cinematic-label"
                    className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-100"
                  >
                    <span>Modo cinemático (seguimiento de ondas)</span>
                  </div>
                  <p className="mt-0.5 text-[9.5px] leading-relaxed text-slate-400">
                    Sigue y centra automáticamente el mapa en el epicentro mientras se propagan las ondas en tiempo real o en pruebas. Desactívelo para mantener la cámara fija en su posición actual.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.cinematicModeEnabled !== false}
                  aria-labelledby="cfg-cinematic-label"
                  data-testid="toggle-cinematic-mode"
                  onClick={() =>
                    onUpdateSettings({
                      cinematicModeEnabled: settings.cinematicModeEnabled === false,
                    })
                  }
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-sky-500/60 ${
                    settings.cinematicModeEnabled !== false
                      ? 'border-sky-500/60 bg-sky-600/80'
                      : 'border-[#2b4263] bg-[#0f1d33]'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${
                      settings.cinematicModeEnabled !== false ? 'translate-x-5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1 flex items-center gap-1.5 font-semibold text-slate-200">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
              <span>Alerta Temprana · Tu Ubicación</span>
            </div>
            <p className="text-[10px] text-slate-400">
              Selecciona tu provincia; la cabecera o capital se asigna automáticamente para calcular la llegada de ondas sin requerir GPS.
            </p>
            <div className="mt-2 space-y-1.5">
              <div>
                <label htmlFor="cfg-province" className="block text-[10px] text-slate-400">
                  Provincia o comarca:
                </label>
                <select
                  id="cfg-province"
                  value={settings.earlyWarningLocation?.province || 'Panamá'}
                  onChange={(e) => {
                    const prov = e.target.value;
                    const cap = PANAMA_PROVINCE_CAPITALS[prov];
                    onUpdateSettings({
                      earlyWarningLocation: {
                        province: prov,
                        cabecera: cap ? cap.cabecera : prov,
                      },
                    });
                  }}
                  className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
                >
                  {Object.keys(PANAMA_PROVINCE_CAPITALS).map((prov) => (
                    <option key={prov} value={prov}>
                      {prov}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-center justify-between rounded border border-[#17273f] bg-[#081220] px-2 py-1 text-[11px]">
                <span className="flex items-center gap-1 text-slate-400">
                  <Building2 className="h-3 w-3 text-amber-400" />
                  <span>Cabecera:</span>
                </span>
                <span className="font-bold text-white">
                  {settings.earlyWarningLocation?.cabecera || 'Ciudad de Panamá'}
                </span>
              </div>
            </div>
          </div>

          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1.5 font-semibold text-slate-200">
              Sismos preliminares de institutos oficiales
            </div>
            <div className="space-y-2 rounded border border-[#1a2d47] bg-[#081220] p-2.5">
              <label className="flex cursor-pointer items-center justify-between gap-2 text-[11px] text-slate-200">
                <span>Recibir sismos preliminares de institutos</span>
                <input
                  id="cfg-inst-prelim-enabled"
                  type="checkbox"
                  checked={settings.institutionalPrelimFilter?.enabled ?? true}
                  onChange={(e) =>
                    onUpdateSettings({
                      institutionalPrelimFilter: {
                        enabled: e.target.checked,
                        minMagnitude: settings.institutionalPrelimFilter?.minMagnitude ?? 4.5,
                      },
                    })
                  }
                  className="accent-sky-500"
                />
              </label>
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="cfg-inst-prelim-mag" className="text-[11px] text-slate-300">
                  De magnitud mayor a (&gt;)
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] font-bold text-amber-300">M &gt;</span>
                  <input
                    id="cfg-inst-prelim-mag"
                    type="number"
                    step="0.1"
                    min="0"
                    max="9.9"
                    disabled={!(settings.institutionalPrelimFilter?.enabled ?? true)}
                    value={settings.institutionalPrelimFilter?.minMagnitude ?? 4.5}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      onUpdateSettings({
                        institutionalPrelimFilter: {
                          enabled: settings.institutionalPrelimFilter?.enabled ?? true,
                          minMagnitude: Number.isFinite(val) ? Math.max(0, Math.min(9.9, val)) : 4.5,
                        },
                      });
                    }}
                    className="w-20 rounded border border-[#243b5c] bg-[#0c1728] px-2 py-1 text-right font-mono text-slate-100 disabled:opacity-50"
                  />
                </div>
              </div>
              <p className="text-[10px] leading-relaxed text-slate-400">
                Los datos preliminares locales siguen viniendo de las estaciones de QuakePa y los revisados siempre entran; si activas esta opción, también se aceptan boletines preliminares de institutos (USGS, EMSC, GEOFON) cuando superen esta magnitud.
              </p>
            </div>
          </div>

          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1.5 font-semibold text-slate-200">Fuentes externas habilitadas</div>
            <div className="space-y-1">
              {sources.map((src) => (
                <label
                  key={src.id}
                  className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 text-[11px] hover:bg-[#13233b]"
                >
                  <span className="flex items-center gap-2 text-slate-200">
                    <input
                      type="checkbox"
                      checked={settings.enabledSources[src.id] ?? src.enabled}
                      onChange={(e) =>
                        onUpdateSettings({
                          enabledSources: {
                            ...settings.enabledSources,
                            [src.id]: e.target.checked,
                          },
                        })
                      }
                      className="accent-sky-500"
                    />
                    <span>{src.name}</span>
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">{src.serviceType}</span>
                </label>
              ))}
            </div>
          </div>
        </section>

        {/* Map & Geophysical Model */}
        <section className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <h2 className="font-semibold text-white">Mapa y Modelo Cinemático P / S</h2>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="cfg-map-style" className="block text-[10px] text-slate-400">
                Estilo del mapa
              </label>
              <select
                id="cfg-map-style"
                value={settings.mapStyle}
                onChange={(e) =>
                  onUpdateSettings({ mapStyle: e.target.value as AppSettings['mapStyle'] })
                }
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
              >
                <option value="marino">Marino (Clásico QuakePa)</option>
                <option value="negro">Negro (Nocturno puro)</option>
                <option value="gris">Gris (Neutro técnico)</option>
                <option value="blanco">Blanco (Claro)</option>
                <option value="satelite">Satélite (Imágenes Esri)</option>
              </select>
            </div>
            <div>
              <label htmlFor="cfg-border-theme" className="block text-[10px] text-slate-400">
                Color de límites
              </label>
              <select
                id="cfg-border-theme"
                value={settings.borderTheme}
                onChange={(e) =>
                  onUpdateSettings({ borderTheme: e.target.value as AppSettings['borderTheme'] })
                }
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
              >
                <option value="azul">Azul operativo</option>
                <option value="blanco">Blanco</option>
                <option value="negro">Negro</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="cfg-vp" className="block text-[10px] text-slate-400">
                Velocidad Vp (km/s)
              </label>
              <input
                id="cfg-vp"
                type="number"
                step="0.1"
                min="4.0"
                max="8.5"
                value={settings.vpKmS}
                onChange={(e) => onUpdateSettings({ vpKmS: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="cfg-vs" className="block text-[10px] text-slate-400">
                Velocidad Vs (km/s)
              </label>
              <input
                id="cfg-vs"
                type="number"
                step="0.1"
                min="2.0"
                max="5.0"
                value={settings.vsKmS}
                onChange={(e) => onUpdateSettings({ vsKmS: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div>
              <label htmlFor="cfg-col-epi" className="block text-[10px] text-slate-400">
                Color epicentro
              </label>
              <input
                id="cfg-col-epi"
                type="color"
                value={settings.colors.epicenter}
                onChange={(e) =>
                  onUpdateSettings({ colors: { ...settings.colors, epicenter: e.target.value } })
                }
                className="mt-1 h-7 w-full cursor-pointer rounded border border-[#243b5c] bg-[#081220]"
              />
            </div>
            <div>
              <label htmlFor="cfg-col-p" className="block text-[10px] text-slate-400">
                Color Onda P
              </label>
              <input
                id="cfg-col-p"
                type="color"
                value={settings.colors.pWave}
                onChange={(e) =>
                  onUpdateSettings({ colors: { ...settings.colors, pWave: e.target.value } })
                }
                className="mt-1 h-7 w-full cursor-pointer rounded border border-[#243b5c] bg-[#081220]"
              />
            </div>
            <div>
              <label htmlFor="cfg-col-s" className="block text-[10px] text-slate-400">
                Color Onda S
              </label>
              <input
                id="cfg-col-s"
                type="color"
                value={settings.colors.sWave}
                onChange={(e) =>
                  onUpdateSettings({ colors: { ...settings.colors, sWave: e.target.value } })
                }
                className="mt-1 h-7 w-full cursor-pointer rounded border border-[#243b5c] bg-[#081220]"
              />
            </div>
            <div>
              <label htmlFor="cfg-col-cluster" className="block text-[10px] text-slate-400">
                Cuadro clúster
              </label>
              <input
                id="cfg-col-cluster"
                type="color"
                value={settings.colors.clusterBox || '#22ff66'}
                onChange={(e) =>
                  onUpdateSettings({ colors: { ...settings.colors, clusterBox: e.target.value } })
                }
                className="mt-1 h-7 w-full cursor-pointer rounded border border-[#243b5c] bg-[#081220]"
              />
            </div>
          </div>
          {onPreviewClusterBox && (
            <button
              type="button"
              onClick={onPreviewClusterBox}
              data-testid="btn-preview-cluster-box"
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/20"
            >
              <span
                className="inline-block h-2.5 w-2.5 rounded-[1px] border-2"
                style={{ borderColor: settings.colors.clusterBox || '#22ff66' }}
              />
              <span>Probar cuadro de clúster en el mapa (prueba visual aislada)</span>
            </button>
          )}

          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1.5 font-semibold text-slate-200">Capas cartográficas visibles</div>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  ['provinces', 'Provincias'],
                  ['comarcas', 'Comarcas indígenas'],
                  ['relief', 'Relieve físico (opcional)'],
                  ['shakeMap', 'Mapa de intensidad MMI (ShakeMap)'],
                  ['stations', 'Estaciones sísmicas'],
                  ['epicenters', 'Epicentros (X)'],
                  ['pWave', 'Frente Onda P'],
                  ['sWave', 'Frente Onda S'],
                  ['labels', 'Etiquetas geográficas'],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300"
                >
                  <input
                    type="checkbox"
                    checked={settings.mapLayers[key]}
                    onChange={(e) =>
                      onUpdateSettings({
                        mapLayers: { ...settings.mapLayers, [key]: e.target.checked },
                      })
                    }
                    className="accent-sky-500"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
        </section>

        {/* Persistence & Technical Architecture Summary */}
        <section className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs">
          <h2 className="flex items-center gap-1.5 font-semibold text-white">
            <BookOpen className="h-4 w-4 text-sky-400" />
            <span>Arquitectura Técnica y Persistencia</span>
          </h2>
          <div className="space-y-2 text-[11px] text-slate-300">
            <div
              data-testid="global-config-status"
              className="rounded border border-sky-500/30 bg-[#081220] px-2.5 py-2 text-[11px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sky-200">
                  Configuración Global Predeterminada v{configMeta?.appliedGlobalVersion ?? globalVersion}
                </span>
                <span
                  className={`font-mono text-[10px] font-semibold ${
                    customCount > 0 ? 'text-amber-300' : 'text-emerald-400'
                  }`}
                >
                  {customCount > 0 ? `${customCount} ajuste(s) personal(es)` : 'Perfil oficial activo'}
                </span>
              </div>
              <p className="mt-1 text-[10px] text-slate-400">
                Todos los navegadores nuevos reciben la configuración oficial de QuakePa. Tus cambios locales en este dispositivo se conservan de forma independiente.
              </p>
            </div>
            <p>
              <strong>Separación de almacenamiento (IndexedDB):</strong> las colecciones{' '}
              <code className="text-sky-300">settings</code>,{' '}
              <code className="text-sky-300">config_meta</code>,{' '}
              <code className="text-sky-300">catalog_cache</code>,{' '}
              <code className="text-sky-300">activity_history</code>,{' '}
              <code className="text-sky-300">notifications</code>,{' '}
              <code className="text-sky-300">sound_preferences</code>,{' '}
              <code className="text-sky-300">disabled_voices</code>,{' '}
              <code className="text-sky-300">imported_sounds</code> y{' '}
              <code className="text-sky-300">simulations</code> se mantienen estrictamente separadas.
            </p>
            <p>
              <strong>Backend proxy Express (puerto 3000):</strong> realiza la consulta periódica a USGS, EMSC, GEOFON, EarthScope FDSN Station/Dataselect, sonda TCP SeedLink v4.0 y síntesis Gemini TTS en servidor (<code className="text-sky-300">/api/tts</code>) sin exponer credenciales en el navegador.
            </p>
            <p>
              <strong>Nota sobre IGC-UP:</strong> el portal nacional{' '}
              <code className="text-sky-300">sismosgeociencias.up.ac.pa</code> se registra como referencia institucional externa (HTML sin API REST/FDSN pública).
            </p>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded border border-sky-500/30 bg-[#081220] px-2.5 py-2 text-[11px]">
              <div className="space-y-0.5">
                <div>
                  <span className="text-slate-400">Autoría original y diseño de proyecto: </span>
                  <strong className="text-white">Isaac Vigil</strong>{' '}
                  <span className="font-mono text-[10px] text-sky-300">(vigilisaac837@gmail.com)</span>
                </div>
                <div>
                  <span className="text-slate-400">Grupo / GitHub: </span>
                  <strong className="text-indigo-300">QuakeStudio</strong>{' '}
                  <span className="text-[10px] text-slate-300">
                    (Isaac Vigil y Heynner Mitra) · Enfoque en QuakePa y futuros proyectos para Centroamérica y Sudamérica
                  </span>
                </div>
                <div>
                  <span className="text-slate-400">Colaboradores: </span>
                  <strong className="text-amber-300">Heynner Mitra</strong>{' '}
                  <span className="text-[10px] text-slate-400">(ideas y pruebas · Panamá)</span>
                  <span className="text-slate-500"> · </span>
                  <strong className="text-amber-300">Capp</strong>{' '}
                  <span className="text-[10px] text-slate-400">
                    (comunidad sísmica · sugerencia y código de referencia .zip para mejorar QuakePa)
                  </span>
                </div>
              </div>
              {onOpenAuthorCredits && (
                <button
                  type="button"
                  onClick={onOpenAuthorCredits}
                  className="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/30"
                >
                  Ver sello de autoría
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Module Maturity Matrix A/B/C/D/E */}
      <section className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-4 text-xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white">
            Estado de Madurez por Módulo (Clasificación A / B / C / D / E)
          </h2>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(MATURITY_LEGEND).map(([code, meta]) => (
              <span key={code} className={`rounded border px-2 py-0.5 text-[10px] font-medium ${meta.cls}`}>
                {meta.label}
              </span>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1e324e] bg-[#081220] text-[11px] text-slate-400">
                <th className="px-3 py-2">Módulo o capacidad</th>
                <th className="px-3 py-2">Clasificación</th>
                <th className="px-3 py-2">Justificación técnica verificada</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172840]">
              {MODULE_STATUS_TABLE.map((row) => {
                const badge = MATURITY_LEGEND[row.code];
                return (
                  <tr key={row.module} className="hover:bg-[#112038]">
                    <td className="px-3 py-2 font-medium text-slate-100">{row.module}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}>
                        {row.code}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[11px] text-slate-300">{row.detail}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
