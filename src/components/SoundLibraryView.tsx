import { useState, type ChangeEvent } from 'react';
import { Play, Square, Trash2, Upload, Volume2 } from 'lucide-react';
import { soundPlayer } from '../lib/soundPlayer';
import type { SoundAsset, SoundAssignmentKey } from '../types/seismic';

interface SoundLibraryViewProps {
  sounds: SoundAsset[];
  masterEnabled: boolean;
  masterVolume: number;
  onUpdateSound: (id: string, patch: Partial<SoundAsset>) => void;
  onToggleAssignment: (id: string, key: SoundAssignmentKey) => void;
  onImportAudioFile: (file: File) => Promise<void>;
  onDeleteImportedSound: (id: string) => Promise<void>;
  onLogActivity: (msg: string, level?: 'info' | 'success' | 'warning' | 'error') => void;
}

const ASSIGNMENT_LABELS: Array<{
  key: SoundAssignmentKey;
  label: string;
  group: 'Magnitud' | 'Sismología y Correcciones' | 'Sistema';
}> = [
  { key: 'mag_lt_3', label: 'Mag. < 3.0', group: 'Magnitud' },
  { key: 'mag_3_to_3_9', label: 'Mag. 3.0 – 3.9', group: 'Magnitud' },
  { key: 'mag_4_to_4_9', label: 'Mag. 4.0 – 4.9', group: 'Magnitud' },
  { key: 'mag_5_to_5_9', label: 'Mag. 5.0 – 5.9', group: 'Magnitud' },
  { key: 'mag_gte_6', label: 'Mag. ≥ 6.0', group: 'Magnitud' },
  { key: 'correcciones', label: 'Correcciones (N°1, N°2...)', group: 'Sismología y Correcciones' },
  { key: 'deteccion_onda_p', label: 'Detección Onda P', group: 'Sismología y Correcciones' },
  { key: 'deteccion_onda_s', label: 'Detección Onda S', group: 'Sismología y Correcciones' },
  { key: 'mmi_significativo', label: 'MMI Significativo (≥ IV)', group: 'Sismología y Correcciones' },
  { key: 'sacudida_esperada', label: 'Sacudida Esperada (Agáchate/Cúbrete)', group: 'Sismología y Correcciones' },
  { key: 'mmi_intenso', label: 'MMI Intenso (Epicentro ≥ V)', group: 'Sismología y Correcciones' },
  { key: 'qp_live', label: 'QP Live (Detectado por QuakePa)', group: 'Sismología y Correcciones' },
  { key: 'cluster_activacion', label: 'Activación de Clúster (≥ N estaciones)', group: 'Sismología y Correcciones' },
  { key: 'eventos_normales', label: 'Eventos normales', group: 'Sistema' },
  { key: 'eventos_importantes', label: 'Eventos importantes', group: 'Sistema' },
  { key: 'actualizaciones', label: 'Actualizaciones', group: 'Sistema' },
  { key: 'mensajes_sistema', label: 'Mensajes de sistema', group: 'Sistema' },
  { key: 'pruebas', label: 'Pruebas', group: 'Sistema' },
  { key: 'errores_conexion', label: 'Errores de conexión', group: 'Sistema' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function SoundLibraryView({
  sounds,
  masterEnabled,
  masterVolume,
  onUpdateSound,
  onToggleAssignment,
  onImportAudioFile,
  onDeleteImportedSound,
  onLogActivity,
}: SoundLibraryViewProps) {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [playbackNotice, setPlaybackNotice] = useState<string | null>(null);

  const iscCount = sounds.filter(
    (s) => s.origin.startsWith('ISC') && s.category !== 'Personalización / EEW'
  ).length;
  const customEewCount = sounds.filter((s) => s.category === 'Personalización / EEW').length;

  const handlePlay = async (asset: SoundAsset) => {
    setPlaybackNotice(null);
    if (playingId === asset.id) {
      soundPlayer.stop();
      setPlayingId(null);
      return;
    }
    setPlayingId(asset.id);
    const res = await soundPlayer.playAsset(asset, masterVolume);
    if (!res.ok) {
      setPlayingId(null);
      setPlaybackNotice(res.error || 'Error de reproducción.');
      onLogActivity(`Error reproduciendo sonido ${asset.filename}: ${res.error}`, 'error');
    } else {
      onLogActivity(`Sonido reproducido manualmente: ${asset.name}`, 'info');
    }
  };

  const handleTestAssignment = async (key: SoundAssignmentKey) => {
    setPlaybackNotice(null);
    const { playedAsset, result } = await soundPlayer.playForAssignment(
      sounds,
      key,
      masterEnabled,
      masterVolume
    );
    if (!result.ok) {
      setPlaybackNotice(result.error || 'No se pudo reproducir.');
    } else if (playedAsset) {
      setPlayingId(playedAsset.id);
      setPlaybackNotice(`Prueba ejecutada con: ${playedAsset.name}`);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      await onImportAudioFile(file);
      setPlaybackNotice(`Archivo "${file.name}" importado y validado correctamente.`);
    } catch (err) {
      setPlaybackNotice(
        err instanceof Error ? err.message : 'Archivo de audio inválido o no compatible.'
      );
    }
  };

  const groups: Array<'Magnitud' | 'Sismología y Correcciones' | 'Sistema'> = [
    'Magnitud',
    'Sismología y Correcciones',
    'Sistema',
  ];

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white">
            Biblioteca de Sonidos ({sounds.length} archivos)
          </h1>
          <p className="text-xs text-slate-400">
            Incluye {iscCount} archivos originales recuperados del proyecto ISC (Instituto de Sismología de Caimitillo)
            {customEewCount > 0 ? ` y ${customEewCount} sonidos adicionales personalizables` : ''}. Asigna sonidos por rango de magnitud, correcciones (N°1, N°2...), ondas P/S, intensidad MMI o eventos del sistema.
          </p>
        </div>

        <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25">
          <Upload className="h-3.5 w-3.5" />
          <span>Importar WAV / MP3 / OGG</span>
          <input
            type="file"
            accept=".wav,.mp3,.ogg,audio/wav,audio/mpeg,audio/ogg"
            onChange={handleFileChange}
            className="hidden"
          />
        </label>
      </div>

      {playbackNotice && (
        <div className="rounded-md border border-sky-500/35 bg-sky-950/40 px-3 py-2 text-xs text-sky-200">
          {playbackNotice}
        </div>
      )}

      {/* Assignment Test Strip */}
      <div className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Volume2 className="h-4 w-4 text-sky-400" />
          <span>Probar asignaciones por magnitud, correcciones y eventos</span>
        </div>
        {groups.map((grp) => (
          <div key={grp} className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
              {grp}
            </div>
            <div className="flex flex-wrap gap-2">
              {ASSIGNMENT_LABELS.filter((a) => a.group === grp).map(({ key, label }) => {
                const assigned = sounds.find((s) => s.enabled && s.assignedTo.includes(key));
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleTestAssignment(key)}
                    className="rounded border border-[#243b5c] bg-[#081220] px-2.5 py-1.5 text-left text-[11px] hover:border-sky-500/40"
                  >
                    <div className="flex items-center gap-1.5 font-semibold text-slate-100">
                      <Play className="h-2.5 w-2.5 text-sky-400" />
                      <span>{label}</span>
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {assigned ? assigned.name : 'Sin asignar'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Sound Table */}
      <div className="overflow-x-auto rounded-lg border border-[#1e324e] bg-[#0c1728]">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#1e324e] bg-[#081220] text-[11px] text-slate-400">
              <th className="px-3 py-2">Sonido / Procedencia</th>
              <th className="px-3 py-2">Archivo</th>
              <th className="px-3 py-2">Formato / Duración / Tamaño</th>
              <th className="px-3 py-2">Volumen</th>
              <th className="px-3 py-2">Activo</th>
              <th className="px-3 py-2">Asignación a magnitudes, correcciones y eventos</th>
              <th className="px-3 py-2 text-right">Probar</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#172840]">
            {sounds.map((asset) => (
              <tr key={asset.id} className="hover:bg-[#112038]">
                <td className="px-3 py-2">
                  <div className="font-semibold text-slate-100">{asset.name}</div>
                  <div className="text-[10px] text-slate-400">
                    {asset.category} · {asset.origin}
                  </div>
                </td>
                <td className="px-3 py-2 font-mono text-[11px] text-slate-300">
                  <div className="max-w-[180px] truncate" title={asset.filename}>
                    {asset.filename}
                  </div>
                </td>
                <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-slate-300 tabular-nums">
                  {asset.format} ·{' '}
                  {asset.durationSec !== null ? `${asset.durationSec.toFixed(1)} s` : '—'} ·{' '}
                  {formatBytes(asset.sizeBytes)}
                </td>
                <td className="px-3 py-2">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    aria-label={`Volumen de ${asset.name}`}
                    value={asset.volume}
                    onChange={(e) =>
                      onUpdateSound(asset.id, { volume: Number(e.target.value) })
                    }
                    className="w-20 accent-sky-500"
                  />
                </td>
                <td className="px-3 py-2">
                  <input
                    type="checkbox"
                    aria-label={`Activar ${asset.name}`}
                    checked={asset.enabled}
                    onChange={(e) => onUpdateSound(asset.id, { enabled: e.target.checked })}
                    className="accent-sky-500"
                  />
                </td>
                <td className="px-3 py-2">
                  <div className="flex min-w-[320px] max-w-[460px] flex-wrap gap-1">
                    {ASSIGNMENT_LABELS.map(({ key, label }) => {
                      const active = asset.assignedTo.includes(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => onToggleAssignment(asset.id, key)}
                          className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${
                            active
                              ? 'border-sky-500 bg-sky-500/20 text-sky-200'
                              : 'border-[#243b5c] bg-[#081220] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </td>
                <td className="px-3 py-2 text-right">
                  <div className="flex justify-end gap-1">
                    <button
                      type="button"
                      onClick={() => handlePlay(asset)}
                      aria-label={`Reproducir ${asset.name}`}
                      className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200 hover:bg-sky-500/25"
                    >
                      {playingId === asset.id ? (
                        <>
                          <Square className="h-3 w-3" />
                          <span>Detener</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3 w-3" />
                          <span>Reproducir</span>
                        </>
                      )}
                    </button>
                    {asset.origin === 'Importado por usuario' && (
                      <button
                        type="button"
                        onClick={() => onDeleteImportedSound(asset.id)}
                        aria-label={`Eliminar ${asset.name}`}
                        className="rounded border border-rose-500/30 p-1 text-rose-400 hover:bg-rose-500/15"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
