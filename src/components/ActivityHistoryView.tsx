import { useMemo, useState } from 'react';
import { Clock, Download, Search, Trash2 } from 'lucide-react';
import { exportActivityToJson } from '../lib/exporters';
import { formatPanamaDateTime } from '../lib/timePanama';
import type { ActivityCategory, ActivityLogEntry } from '../types/seismic';

interface ActivityHistoryViewProps {
  logs: ActivityLogEntry[];
  onClearLogs: () => void;
}

const CATEGORY_LABELS: Record<ActivityCategory, string> = {
  fuentes: 'Conexión / Fuentes',
  eventos: 'Eventos y Catálogo',
  procesamiento: 'Procesamiento Sísmico',
  notificaciones: 'Notificaciones',
  voz: 'Locución por Voz',
  sonidos: 'Sonidos',
  errores: 'Errores',
  simulacion: 'Modo de Prueba',
  configuracion: 'Configuración',
};

export function ActivityHistoryView({ logs, onClearLogs }: ActivityHistoryViewProps) {
  const [category, setCategory] = useState<string>('Todas');
  const [dateFilter, setDateFilter] = useState<string>('');
  const [searchEvent, setSearchEvent] = useState<string>('');

  const filtered = useMemo(() => {
    const q = searchEvent.trim().toLowerCase();
    return logs.filter((entry) => {
      if (category !== 'Todas' && entry.category !== category) return false;
      if (dateFilter && !entry.timestampUtc.startsWith(dateFilter)) return false;
      if (q) {
        const hay = `${entry.message} ${entry.detail || ''} ${entry.relatedEventId || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [logs, category, dateFilter, searchEvent]);

  const handleExport = () => {
    const json = exportActivityToJson(filtered);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quakepa-actividad-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <Clock className="h-5 w-5 text-sky-400" />
            <span>Historial de Actividad del Sistema ({filtered.length})</span>
          </h1>
          <p className="text-xs text-slate-400">
            Registro cronológico verificable de consultas a fuentes, actualizaciones de eventos, cálculos, sonidos, locuciones y simulaciones.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 font-medium text-sky-200 hover:bg-sky-500/25"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Exportar JSON</span>
          </button>
          <button
            type="button"
            onClick={onClearLogs}
            disabled={logs.length === 0}
            className="flex items-center gap-1.5 rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 font-medium text-rose-300 hover:bg-rose-500/25 disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Limpiar registro</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs sm:grid-cols-4">
        <div className="sm:col-span-2">
          <label htmlFor="hist-search" className="block text-[10px] text-slate-400">
            Buscar por evento, ID o descripción
          </label>
          <div className="relative mt-0.5">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              id="hist-search"
              type="text"
              value={searchEvent}
              onChange={(e) => setSearchEvent(e.target.value)}
              placeholder="Ej: Chiriquí, USGS, M 4.8, simulacion..."
              className="w-full rounded border border-[#243b5c] bg-[#081220] py-1.5 pr-2 pl-8 text-xs text-slate-100"
            />
          </div>
        </div>
        <div>
          <label htmlFor="hist-cat" className="block text-[10px] text-slate-400">
            Categoría
          </label>
          <select
            id="hist-cat"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          >
            <option value="Todas">Todas</option>
            {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>
          <div>
            <label htmlFor="hist-date" className="block text-[10px] text-slate-400">
              Fecha (YYYY-MM-DD)
            </label>
            <input
              id="hist-date"
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              className="mt-0.5 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
            />
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto rounded-lg border border-[#1e324e] bg-[#0c1728]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1e324e] bg-[#081220] text-[11px] text-slate-400">
                <th className="px-3 py-2">Hora Nacional Panamá</th>
                <th className="px-3 py-2">Categoría</th>
                <th className="px-3 py-2">Evento asociado</th>
                <th className="px-3 py-2">Registro de actividad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172840]">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-8 text-center text-slate-500">
                    No existen registros de actividad para los filtros aplicados.
                  </td>
                </tr>
              ) : (
                filtered.map((entry) => {
                  const levelTone =
                    entry.level === 'error'
                      ? 'text-rose-400'
                      : entry.level === 'warning'
                      ? 'text-amber-300'
                      : entry.level === 'success'
                      ? 'text-emerald-400'
                      : 'text-slate-100';
                  return (
                    <tr key={entry.id} className="hover:bg-[#112038]">
                      <td className="px-3 py-2 font-mono text-[11px] text-slate-300 tabular-nums whitespace-nowrap">
                        {formatPanamaDateTime(entry.timestampUtc)}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-slate-300 whitespace-nowrap">
                        {CATEGORY_LABELS[entry.category] || entry.category}
                      </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-400">
                      {entry.relatedEventId || '—'}
                    </td>
                    <td className="px-3 py-2">
                      <div className={`font-medium ${levelTone}`}>{entry.message}</div>
                      {entry.detail && (
                        <div className="mt-0.5 text-[11px] text-slate-400">{entry.detail}</div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
