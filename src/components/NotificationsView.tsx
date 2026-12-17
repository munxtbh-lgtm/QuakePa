import { useMemo, useState } from 'react';
import { Bell, CheckCheck, ShieldAlert, Trash2, Volume2, VolumeX } from 'lucide-react';
import { formatPanamaDateTime } from '../lib/timePanama';
import type {
  AppNotification,
  AppSettings,
  NotificationCategory,
  PriorityLevel,
} from '../types/seismic';

interface NotificationsViewProps {
  notifications: AppNotification[];
  rules: AppSettings['notificationRules'];
  onUpdateRules: (patch: Partial<AppSettings['notificationRules']>) => void;
  onMarkRead: (id: string) => void;
  onMarkAllRead: () => void;
  onClearNotifications: () => void;
}

const CATEGORY_LABELS: Array<{ key: NotificationCategory; label: string }> = [
  { key: 'evento_nuevo', label: 'Evento nuevo en catálogo' },
  { key: 'correccion_sismo', label: 'Corrección N°X (Mag / Prof / MMI)' },
  { key: 'sacudida_esperada', label: 'Sacudida esperada (¡Agáchate, cúbrete y sujétate!)' },
  { key: 'evento_actualizado', label: 'Evento actualizado' },
  { key: 'magnitud_revisada', label: 'Magnitud revisada' },
  { key: 'localizacion_actualizada', label: 'Localización actualizada' },
  { key: 'profundidad_actualizada', label: 'Profundidad actualizada' },
  { key: 'nueva_fase_asociada', label: 'Nueva fase asociada' },
  { key: 'nueva_localizacion_hipocentral', label: 'Nueva localización hipocentral' },
  { key: 'relocalizacion', label: 'Relocalización de evento' },
  { key: 'cambio_estacion', label: 'Cambio de estado de estación' },
  { key: 'error_conexion', label: 'Error o caída de fuente' },
  { key: 'error_procesamiento', label: 'Error de procesamiento' },
  { key: 'inicio_simulacion', label: 'Inicio de simulación (Modo Prueba)' },
  { key: 'fin_simulacion', label: 'Fin de simulación (Modo Prueba)' },
];

const PRIORITY_STYLE: Record<PriorityLevel, { label: string; cls: string }> = {
  1: { label: 'P1 Crítica', cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300' },
  2: { label: 'P2 Alta', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300' },
  3: { label: 'P3 Media', cls: 'border-sky-500/40 bg-sky-500/15 text-sky-300' },
  4: { label: 'P4 Baja', cls: 'border-slate-500/40 bg-slate-500/15 text-slate-300' },
  5: { label: 'P5 Info', cls: 'border-slate-600/40 bg-slate-800/60 text-slate-400' },
};

export function NotificationsView({
  notifications,
  rules,
  onUpdateRules,
  onMarkRead,
  onMarkAllRead,
  onClearNotifications,
}: NotificationsViewProps) {
  const [categoryFilter, setCategoryFilter] = useState<string>('Todas');
  const [priorityFilter, setPriorityFilter] = useState<string>('Todas');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'unread' | 'real' | 'simulated'>('all');

  const filtered = useMemo(() => {
    return notifications.filter((n) => {
      if (categoryFilter !== 'Todas' && n.type !== categoryFilter) return false;
      if (priorityFilter !== 'Todas' && String(n.priority) !== priorityFilter) return false;
      if (scopeFilter === 'unread' && n.read) return false;
      if (scopeFilter === 'real' && n.isSimulated) return false;
      if (scopeFilter === 'simulated' && !n.isSimulated) return false;
      return true;
    });
  }, [notifications, categoryFilter, priorityFilter, scopeFilter]);

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <Bell className="h-5 w-5 text-sky-400" />
            <span>Notificaciones y Reglas Operativas ({unreadCount} sin leer)</span>
          </h1>
          <p className="text-xs text-slate-400">
            Registro interno de avisos sísmicos y operativos con reglas de prioridad, ventana de deduplicación y aislamiento de simulaciones.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => onUpdateRules({ muted: !rules.muted })}
            className={`flex items-center gap-1.5 rounded border px-3 py-1.5 font-medium ${
              rules.muted
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                : 'border-[#243b5c] bg-[#101e33] text-slate-200 hover:text-white'
            }`}
          >
            {rules.muted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            <span>{rules.muted ? 'Notificaciones silenciadas' : 'Silenciar avisos'}</span>
          </button>
          <button
            type="button"
            onClick={onMarkAllRead}
            disabled={unreadCount === 0}
            className="flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
          >
            <CheckCheck className="h-3.5 w-3.5" />
            <span>Marcar todas leídas</span>
          </button>
          <button
            type="button"
            onClick={onClearNotifications}
            disabled={notifications.length === 0}
            className="flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 font-medium text-rose-300 hover:bg-rose-500/25 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Limpiar bandeja</span>
          </button>
        </div>
      </div>

      {/* Explicit non-official alert notice */}
      <div className="flex items-start gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/30 p-3 text-xs text-amber-200">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <div>
          <strong className="font-semibold">Distinción operativa obligatoria:</strong> Las notificaciones de QuakePa son avisos informativos generados a partir de catálogos públicos y cálculos experimentales propios. No constituyen alertas tempranas ni boletines oficiales de SINAPROC o del Instituto de Geociencias de la Universidad de Panamá (IGC-UP).
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Rules editor */}
        <section
          aria-label="Reglas de notificación"
          className="space-y-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs lg:col-span-5"
        >
          <h2 className="font-semibold text-white">Reglas de Disparo y Deduplicación</h2>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label htmlFor="notif-min-mag" className="block text-[10px] text-slate-400">
                Mag. mín. aviso
              </label>
              <input
                id="notif-min-mag"
                type="number"
                step="0.5"
                min="0"
                max="8"
                value={rules.minMagnitudeAlert}
                onChange={(e) => onUpdateRules({ minMagnitudeAlert: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="notif-dedupe" className="block text-[10px] text-slate-400">
                Antirrepetición (s)
              </label>
              <input
                id="notif-dedupe"
                type="number"
                min="10"
                max="3600"
                value={rules.dedupeWindowSec}
                onChange={(e) => onUpdateRules({ dedupeWindowSec: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
            <div>
              <label htmlFor="notif-dur" className="block text-[10px] text-slate-400">
                Visibilidad (ms)
              </label>
              <input
                id="notif-dur"
                type="number"
                step="1000"
                min="2000"
                max="30000"
                value={rules.durationMs}
                onChange={(e) => onUpdateRules({ durationMs: Number(e.target.value) })}
                className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1 font-mono text-slate-100"
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11px] text-slate-200">
            <input
              type="checkbox"
              checked={rules.repeatSound}
              onChange={(e) => onUpdateRules({ repeatSound: e.target.checked })}
              className="accent-sky-500"
            />
            <span>Permitir repetición sonora en eventos de prioridad crítica (P1)</span>
          </label>

          <div className="border-t border-[#1e324e] pt-2.5">
            <div className="mb-1.5 font-semibold text-slate-200">Categorías habilitadas</div>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {CATEGORY_LABELS.map(({ key, label }) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] text-slate-300 hover:bg-[#13233b]"
                >
                  <input
                    type="checkbox"
                    checked={rules.enabledCategories[key]}
                    onChange={(e) =>
                      onUpdateRules({
                        enabledCategories: {
                          ...rules.enabledCategories,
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
        </section>

        {/* Notification Inbox */}
        <section
          aria-label="Bandeja de notificaciones"
          className="flex flex-col rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs lg:col-span-7"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold text-white">
              Bandeja de Avisos ({filtered.length})
            </h2>
            <div className="flex flex-wrap gap-2">
              <select
                aria-label="Filtrar notificaciones por ámbito"
                value={scopeFilter}
                onChange={(e) =>
                  setScopeFilter(e.target.value as 'all' | 'unread' | 'real' | 'simulated')
                }
                className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="all">Todas</option>
                <option value="unread">Solo sin leer</option>
                <option value="real">Solo eventos reales</option>
                <option value="simulated">Solo simuladas</option>
              </select>
              <select
                aria-label="Filtrar notificaciones por categoría"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="Todas">Todas las categorías</option>
                {CATEGORY_LABELS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Filtrar notificaciones por prioridad"
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="Todas">Todas las prioridades</option>
                <option value="1">P1 Crítica</option>
                <option value="2">P2 Alta</option>
                <option value="3">P3 Media</option>
                <option value="4">P4 Baja</option>
                <option value="5">P5 Info</option>
              </select>
            </div>
          </div>

          <div className="max-h-[480px] flex-1 space-y-2 overflow-y-auto pr-1">
            {filtered.length === 0 ? (
              <div className="rounded border border-[#1e324e] bg-[#081220] py-10 text-center text-slate-500">
                No hay notificaciones que coincidan con los filtros seleccionados.
              </div>
            ) : (
              filtered.map((n) => {
                const prio = PRIORITY_STYLE[n.priority];
                const catLabel = CATEGORY_LABELS.find((c) => c.key === n.type)?.label || n.type;
                return (
                  <div
                    key={n.id}
                    className={`rounded-md border p-2.5 transition-colors ${
                      n.read
                        ? 'border-[#182942] bg-[#081220] opacity-80'
                        : 'border-sky-500/40 bg-[#0e1d33]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${prio.cls}`}>
                          {prio.label}
                        </span>
                        <span className="font-semibold text-slate-100">{catLabel}</span>
                        {n.isSimulated && (
                          <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                            SIMULADA ({n.simulationId})
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                          {formatPanamaDateTime(n.timestampUtc)}
                        </span>
                        {!n.read && (
                          <button
                            type="button"
                            onClick={() => onMarkRead(n.id)}
                            className="text-[10px] text-sky-400 hover:underline"
                          >
                            Marcar leída
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-1 text-xs text-slate-200">{n.description}</p>
                    <div className="mt-1 flex items-center gap-3 text-[10px] text-slate-400">
                      <span>Origen: {n.source}</span>
                      {n.relatedEventId && <span className="font-mono">Evento: {n.relatedEventId}</span>}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
