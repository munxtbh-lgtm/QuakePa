import { useState } from 'react';
import { Mic, Play, Trash2, Volume2 } from 'lucide-react';
import { VOICE_TEST_PHRASE } from '../lib/announcementTemplates';
import { formatPanamaTime } from '../lib/timePanama';
import type {
  AnnouncementEventType,
  AppSettings,
  VoiceAnnouncementItem,
  VoiceProfile,
} from '../types/seismic';

interface VoiceLibraryViewProps {
  voices: VoiceProfile[];
  settings: AppSettings['voiceSettings'];
  onUpdateVoiceSettings: (patch: Partial<AppSettings['voiceSettings']>) => void;
  onToggleVoiceEnabled: (voiceId: string) => void;
  onTestVoice: (voice: VoiceProfile, text: string) => void;
  queueState: {
    queue: VoiceAnnouncementItem[];
    history: VoiceAnnouncementItem[];
    speaking: VoiceAnnouncementItem | null;
    autoplayBlocked: boolean;
    lastTtsNotice?: string | null;
  };
  onCancelQueue: () => void;
  onUnlockAudio: () => void;
}

const DESIRED_STYLE_CATEGORIES = [
  'Institucional',
  'Informativa',
  'Operadora',
  'Alerta',
  'Masculina',
  'Femenina',
  'Neutra',
  'Calmante',
  'Firme',
  'Técnica',
];

const ANNOUNCEMENT_CATEGORIES: Array<{ key: AnnouncementEventType; label: string }> = [
  { key: 'sismo_en_curso', label: 'Sismo en curso (propagación activa)' },
  { key: 'nuevo_evento', label: 'Nuevo evento' },
  { key: 'correccion_sismo', label: 'Correcciones (N°1, N°2...)' },
  { key: 'sacudida_esperada', label: 'Sacudida esperada (¡Agáchate, cúbrete y sujétate!)' },
  { key: 'deteccion_automatica', label: 'Detección automática' },
  { key: 'localizacion_preliminar', label: 'Localización hipocentral preliminar' },
  { key: 'actualizacion_localizacion', label: 'Actualización de localización' },
  { key: 'determinacion_magnitud', label: 'Determinación de magnitud' },
  { key: 'magnitud_revisada', label: 'Magnitud revisada' },
  { key: 'asociacion_fases', label: 'Asociación de nuevas fases' },
  { key: 'relocalizacion', label: 'Relocalización' },
  { key: 'publicacion_institucional', label: 'Publicación institucional' },
  { key: 'cambio_sistema', label: 'Cambio importante del sistema' },
  { key: 'estado_estacion', label: 'Estado de una estación' },
  { key: 'inicio_simulacion', label: 'Inicio de simulación' },
  { key: 'fin_simulacion', label: 'Finalización de simulación' },
];

export function VoiceLibraryView({
  voices,
  settings,
  onUpdateVoiceSettings,
  onToggleVoiceEnabled,
  onTestVoice,
  queueState,
  onCancelQueue,
  onUnlockAudio,
}: VoiceLibraryViewProps) {
  const [testPhrase, setTestPhrase] = useState(VOICE_TEST_PHRASE);
  const [styleFilter, setStyleFilter] = useState<string>('Todas');

  const visibleVoices =
    styleFilter === 'Todas'
      ? voices
      : voices.filter((v) => v.styles.includes(styleFilter));

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white">Biblioteca de Voces y Anuncios en Español</h1>
          <p className="text-xs text-slate-400">
            Locución prioritaria en español mediante Gemini TTS (servidor) con <strong className="text-slate-200">Charon</strong> como voz predeterminada y respaldo automático entre modelos si se agota la cuota diaria.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {queueState.autoplayBlocked && (
            <button
              type="button"
              onClick={onUnlockAudio}
              className="flex items-center gap-1.5 rounded border border-amber-400/50 bg-amber-500/20 px-3 py-1.5 text-xs font-semibold text-amber-200"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>Habilitar Audio del Navegador</span>
            </button>
          )}
          <button
            type="button"
            onClick={onCancelQueue}
            disabled={queueState.queue.length === 0 && !queueState.speaking}
            className="flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-300 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Cancelar Cola ({queueState.queue.length})</span>
          </button>
        </div>
      </div>

      {queueState.lastTtsNotice && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {queueState.lastTtsNotice}
        </div>
      )}

      {/* Test Phrase & Global Voice Config */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs lg:col-span-7">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold text-white">
              <Mic className="h-4 w-4 text-sky-400" />
              <span>Frase de evaluación de pronunciación panameña</span>
            </span>
            <label className="flex items-center gap-1.5 text-slate-200">
              <input
                type="checkbox"
                checked={settings.enabled}
                onChange={(e) => onUpdateVoiceSettings({ enabled: e.target.checked })}
                className="accent-sky-500"
              />
              <span>Locución automática habilitada</span>
            </label>
          </div>

          <textarea
            aria-label="Frase de prueba de voz"
            rows={2}
            value={testPhrase}
            onChange={(e) => setTestPhrase(e.target.value)}
            className="w-full rounded border border-[#243b5c] bg-[#081220] p-2 text-xs text-slate-100"
          />

          {/* Quick preset phrases to verify pronunciation */}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[10px] text-slate-400">Ejemplos rápidos:</span>
            {[
              {
                label: 'Sismo M 5.8 (Chiriquí)',
                text: 'QuakePa. Nuevo evento sísmico registrado en Chiriquí, con magnitud 5.8, profundidad 12 kilómetros.',
              },
              {
                label: 'Alerta Sacudida (M 6.5)',
                text: '¡Atención! Sacudida sísmica esperada en Chiriquí, con magnitud 6.5. ¡Agáchate, cúbrete y sujétate!',
              },
              {
                label: 'Arribo Ondas P y S',
                text: 'Arribo de onda P en estación BPA, a 35 kilómetros del epicentro. Onda S arribando en 12 segundos.',
              },
              {
                label: 'Corrección Sísmica',
                text: 'Corrección Número 1 para el evento en Veraguas: magnitud de 5.2 a 5.6, profundidad de 10 a 14 kilómetros.',
              },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => setTestPhrase(preset.text)}
                className="rounded border border-[#1e3452] bg-[#091526] px-2 py-0.5 text-[10px] text-sky-300 hover:border-sky-500 hover:text-white"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div>
              <label htmlFor="v-model" className="block text-[10px] text-slate-400">
                Modelo Gemini TTS
              </label>
              <select
                id="v-model"
                value={settings.model}
                onChange={(e) =>
                  onUpdateVoiceSettings({
                    model: e.target.value as 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts',
                  })
                }
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-100"
              >
                <option value="gemini-3.8-flash-lite-tts">gemini-3.8-flash-lite-tts</option>
                <option value="gemini-3.8-flash-tts">gemini-3.8-flash-tts</option>
              </select>
            </div>
            <div>
              <label htmlFor="v-style" className="block text-[10px] text-slate-400">
                Estilo de locución
              </label>
              <select
                id="v-style"
                value={settings.selectedStyle}
                onChange={(e) => onUpdateVoiceSettings({ selectedStyle: e.target.value })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-100"
              >
                {DESIRED_STYLE_CATEGORIES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="v-vol" className="block text-[10px] text-slate-400">
                Volumen ({Math.round(settings.volume * 100)}%)
              </label>
              <input
                id="v-vol"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.volume}
                onChange={(e) => onUpdateVoiceSettings({ volume: Number(e.target.value) })}
                className="mt-2 w-full accent-sky-500"
              />
            </div>
            <div>
              <label htmlFor="v-rate" className="block text-[10px] text-slate-400">
                Velocidad ({settings.rate.toFixed(2)}x)
              </label>
              <input
                id="v-rate"
                type="range"
                min={0.7}
                max={1.4}
                step={0.05}
                value={settings.rate}
                onChange={(e) => onUpdateVoiceSettings({ rate: Number(e.target.value) })}
                className="mt-2 w-full accent-sky-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div>
              <label htmlFor="v-pitch" className="block text-[10px] text-slate-400">
                Tono (Web Speech) ({settings.pitch.toFixed(1)})
              </label>
              <input
                id="v-pitch"
                type="range"
                min={0.6}
                max={1.4}
                step={0.1}
                value={settings.pitch}
                onChange={(e) => onUpdateVoiceSettings({ pitch: Number(e.target.value) })}
                className="mt-2 w-full accent-sky-500"
              />
            </div>
            <div>
              <label htmlFor="v-interval" className="block text-[10px] text-slate-400">
                Intervalo mínimo (s)
              </label>
              <input
                id="v-interval"
                type="number"
                min={0}
                max={60}
                value={settings.minIntervalSec}
                onChange={(e) => onUpdateVoiceSettings({ minIntervalSec: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="v-repeat" className="block text-[10px] text-slate-400">
                Repeticiones
              </label>
              <input
                id="v-repeat"
                type="number"
                min={1}
                max={3}
                value={settings.repeatCount}
                onChange={(e) => onUpdateVoiceSettings({ repeatCount: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-100"
              />
            </div>
            <label className="flex items-end gap-1.5 pb-1 text-[11px] text-slate-200">
              <input
                type="checkbox"
                checked={settings.interruptLowerPriority}
                onChange={(e) =>
                  onUpdateVoiceSettings({ interruptLowerPriority: e.target.checked })
                }
                className="accent-sky-500"
              />
              <span>Interrumpir baja prioridad</span>
            </label>
          </div>
        </div>

        {/* Announcement Categories */}
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs lg:col-span-5">
          <div className="mb-2 font-semibold text-white">Categorías de Anuncio Activas</div>
          <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
            {ANNOUNCEMENT_CATEGORIES.map(({ key, label }) => (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] text-slate-200 hover:bg-[#13233b]"
              >
                <input
                  type="checkbox"
                  checked={settings.enabledCategories[key]}
                  onChange={(e) =>
                    onUpdateVoiceSettings({
                      enabledCategories: {
                        ...settings.enabledCategories,
                        [key]: e.target.checked,
                      },
                    })
                  }
                  className="accent-sky-500"
                />
                <span className="truncate">{label}</span>
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Style Filter */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="mr-1 text-slate-400">Filtrar estilos deseados:</span>
        {['Todas', ...DESIRED_STYLE_CATEGORIES].map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStyleFilter(st)}
            className={`rounded border px-2 py-1 text-[11px] ${
              styleFilter === st
                ? 'border-sky-500 bg-sky-600 text-white'
                : 'border-[#243b5c] bg-[#0c1728] text-slate-300 hover:text-white'
            }`}
          >
            {st}
          </button>
        ))}
      </div>

      {/* Voice Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {visibleVoices.map((voice) => {
          const isSelected = settings.selectedVoiceId === voice.id;
          return (
            <div
              key={voice.id}
              className={`flex flex-col justify-between rounded-lg border p-3.5 text-xs ${
                isSelected
                  ? 'border-sky-500 bg-[#10223b]'
                  : 'border-[#1e324e] bg-[#0c1728]'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5 font-semibold text-white">
                      <span>{voice.name}</span>
                      {voice.id === 'gemini-charon' && (
                        <span className="rounded border border-sky-400/50 bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-sky-200">
                          Predeterminada
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Idioma: {voice.language} ·{' '}
                      {voice.provider === 'gemini_tts' ? 'Gemini TTS Servidor' : 'Síntesis del Navegador'}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-semibold ${
                      voice.available && voice.enabled
                        ? 'text-emerald-400'
                        : !voice.enabled
                        ? 'text-slate-500'
                        : 'text-amber-300'
                    }`}
                  >
                    {!voice.enabled
                      ? 'Excluida'
                      : voice.available
                      ? 'Disponible'
                      : 'No disponible'}
                  </span>
                </div>
                <p className="mt-2 text-[11px] text-slate-300">{voice.description}</p>
                <div className="mt-2 text-[10px] text-slate-400">
                  Estilos compatibles: {voice.styles.join(' · ')}
                </div>
                {voice.unavailableReason && (
                  <div className="mt-1.5 text-[10px] text-amber-300">{voice.unavailableReason}</div>
                )}
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#1e324e] pt-2.5">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => onTestVoice(voice, testPhrase)}
                    disabled={!voice.available || !voice.enabled}
                    className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    <Play className="h-3 w-3" />
                    <span>Probar muestra</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateVoiceSettings({ selectedVoiceId: voice.id })}
                    disabled={!voice.enabled}
                    className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                      isSelected
                        ? 'border-emerald-500 bg-emerald-600/25 text-emerald-200'
                        : 'border-[#243b5c] bg-[#081220] text-slate-300 hover:text-white'
                    }`}
                  >
                    {isSelected ? 'Seleccionada' : 'Seleccionar'}
                  </button>
                </div>

                <label className="flex cursor-pointer items-center gap-1 text-[11px] text-slate-400">
                  <input
                    type="checkbox"
                    checked={voice.enabled}
                    onChange={() => onToggleVoiceEnabled(voice.id)}
                    className="accent-sky-500"
                  />
                  <span>Activa</span>
                </label>
              </div>
            </div>
          );
        })}
      </div>

      {!voices.some((v) => v.provider === 'web_speech') && (
        <div className="rounded-lg border border-[#1e324e] bg-[#0a1424] px-3 py-2 text-[11px] text-slate-400">
          Este navegador no reportó voces locales en español (Web Speech). Las voces de servidor <strong className="text-slate-200">Gemini TTS</strong> (incluida <strong className="text-slate-200">Charon</strong>) funcionan independientemente del sistema operativo.
        </div>
      )}

      {/* Speech Queue History */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
        <div className="mb-2 font-semibold text-white">
          Historial de Locuciones y Cola de Voz ({queueState.history.length})
        </div>
        <div className="max-h-56 overflow-y-auto">
          <table className="w-full text-left text-[11px]">
            <thead className="border-b border-[#1e324e] text-slate-400">
              <tr>
                <th className="py-1.5">Hora Panamá</th>
                <th className="py-1.5">Prioridad</th>
                <th className="py-1.5">Categoría</th>
                <th className="py-1.5">Texto emitido</th>
                <th className="py-1.5">Estado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172840]">
              {queueState.history.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-5 text-center text-slate-500">
                    Sin anuncios registrados todavía. Prueba una voz para verificar la cola.
                  </td>
                </tr>
              ) : (
                queueState.history.map((h) => (
                  <tr key={h.id}>
                    <td className="py-1.5 font-mono text-slate-400">
                      {formatPanamaTime(h.timestampUtc)}
                    </td>
                    <td className="py-1.5 font-mono text-sky-300">P{h.priority}</td>
                    <td className="py-1.5 text-slate-300">{h.eventType}</td>
                    <td className="max-w-md truncate py-1.5 text-slate-100">{h.text}</td>
                    <td
                      className={`py-1.5 font-medium ${
                        h.status === 'completado'
                          ? 'text-emerald-400'
                          : h.status === 'error'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {h.status}
                      {h.errorMessage ? ` (${h.errorMessage})` : ''}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
