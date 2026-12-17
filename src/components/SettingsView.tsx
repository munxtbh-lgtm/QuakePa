import { useState, type ChangeEvent } from 'react';
import { BookOpen, CheckCircle2, Download, RotateCcw, Settings, Upload } from 'lucide-react';
import { DEFAULT_SETTINGS } from '../lib/storageDb';
import type { AppSettings, DataSourceInfo, ModuleMaturityCode } from '../types/seismic';

interface SettingsViewProps {
  settings: AppSettings;
  sources: DataSourceInfo[];
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onResetDefaults: () => Promise<void>;
  onImportSettingsJson: (imported: AppSettings) => void;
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
    module: 'Sonda SeedLink TCP v4.0 (rtserve.earthscope.org:18000)',
    code: 'B',
    detail: 'Handshake TCP real en backend para CU.BCIP y PA.BRU2. Flujo continuo WebSocket/RingBuffer multi-estación queda documentado para ampliación.',
  },
  {
    module: 'Procesamiento Sísmico (MiniSEED STEIM-1/2, STA/LTA, picado P/S, Geiger, ML)',
    code: 'B',
    detail: 'Algoritmos matemáticos completos ejecutados sobre datos FDSN Dataselect reales (1 estación) o secuencias multi-estación verificables; rechaza cálculos sin datos suficientes.',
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
  onUpdateSettings,
  onResetDefaults,
  onImportSettingsJson,
}: SettingsViewProps) {
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const handleExportSettings = () => {
    const json = JSON.stringify(settings, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quakepa-configuracion-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusMessage('Configuración exportada correctamente en JSON.');
  };

  const handleImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<AppSettings>;
      if (!parsed || typeof parsed !== 'object' || !parsed.mapLayers || !parsed.colors) {
        throw new Error('El archivo JSON no corresponde a una configuración válida de QuakePa.');
      }
      const merged: AppSettings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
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
      };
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
                Intervalo consulta (s)
              </label>
              <input
                id="cfg-poll"
                type="number"
                min={20}
                max={600}
                value={settings.pollIntervalSec}
                onChange={(e) => onUpdateSettings({ pollIntervalSec: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="cfg-cluster-min" className="block text-[10px] text-slate-400">
                Mínimo de estaciones en clúster
              </label>
              <input
                id="cfg-cluster-min"
                type="number"
                min={1}
                max={5}
                value={settings.clusterMinStations ?? 2}
                onChange={(e) => onUpdateSettings({ clusterMinStations: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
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

          <div className="grid grid-cols-3 gap-2">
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
          </div>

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
            <p>
              <strong>Separación de almacenamiento (IndexedDB):</strong> las colecciones{' '}
              <code className="text-sky-300">settings</code>,{' '}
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
