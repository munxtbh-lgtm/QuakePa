import { useMemo, useState } from 'react';
import { Crosshair, Download, Search } from 'lucide-react';
import { exportEventsToCsv, exportEventsToJson } from '../lib/exporters';
import { formatPanamaDateTime } from '../lib/timePanama';
import type { SeismicEvent } from '../types/seismic';

interface EventCatalogProps {
  events: SeismicEvent[];
  simulatedEvents: SeismicEvent[];
  onSelectEventAndCenter: (ev: SeismicEvent) => void;
  onLogExport: (format: string, count: number) => void;
}

type SortField = 'originTimeUtc' | 'magnitude' | 'depthKm' | 'source';

export function EventCatalog({
  events,
  simulatedEvents,
  onSelectEventAndCenter,
  onLogExport,
}: EventCatalogProps) {
  const [catalogMode, setCatalogMode] = useState<'real' | 'simulated'>('real');
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [minMag, setMinMag] = useState('');
  const [maxMag, setMaxMag] = useState('');
  const [maxDepth, setMaxDepth] = useState('');
  const [province, setProvince] = useState('Todas');
  const [sourceFilter, setSourceFilter] = useState('Todas');
  const [statusFilter, setStatusFilter] = useState('Todos');
  const [sortField, setSortField] = useState<SortField>('originTimeUtc');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [detailEvent, setDetailEvent] = useState<SeismicEvent | null>(null);

  const activeDataset = catalogMode === 'real' ? events : simulatedEvents;

  const provinces = useMemo(
    () => ['Todas', ...Array.from(new Set(activeDataset.map((e) => e.province))).sort()],
    [activeDataset]
  );
  const sources = useMemo(
    () => ['Todas', ...Array.from(new Set(activeDataset.map((e) => e.source))).sort()],
    [activeDataset]
  );
  const statuses = useMemo(
    () => ['Todos', ...Array.from(new Set(activeDataset.map((e) => e.status))).sort()],
    [activeDataset]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const minM = minMag !== '' ? Number(minMag) : null;
    const maxM = maxMag !== '' ? Number(maxMag) : null;
    const maxD = maxDepth !== '' ? Number(maxDepth) : null;

    return activeDataset
      .filter((ev) => {
        if (q) {
          const hay = `${ev.internalId} ${ev.externalId} ${ev.region} ${ev.province} ${ev.source}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (startDate && ev.originTimeUtc.slice(0, 10) < startDate) return false;
        if (endDate && ev.originTimeUtc.slice(0, 10) > endDate) return false;
        if (minM !== null && (ev.magnitude === null || ev.magnitude < minM)) return false;
        if (maxM !== null && (ev.magnitude === null || ev.magnitude > maxM)) return false;
        if (maxD !== null && (ev.depthKm === null || ev.depthKm > maxD)) return false;
        if (province !== 'Todas' && ev.province !== province) return false;
        if (sourceFilter !== 'Todas' && ev.source !== sourceFilter) return false;
        if (statusFilter !== 'Todos' && ev.status !== statusFilter) return false;
        return true;
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === 'originTimeUtc') {
          cmp = new Date(a.originTimeUtc).getTime() - new Date(b.originTimeUtc).getTime();
        } else if (sortField === 'magnitude') {
          cmp = (a.magnitude ?? -99) - (b.magnitude ?? -99);
        } else if (sortField === 'depthKm') {
          cmp = (a.depthKm ?? 9999) - (b.depthKm ?? 9999);
        } else {
          cmp = a.source.localeCompare(b.source);
        }
        return sortDir === 'asc' ? cmp : -cmp;
      });
  }, [
    activeDataset,
    search,
    startDate,
    endDate,
    minMag,
    maxMag,
    maxDepth,
    province,
    sourceFilter,
    statusFilter,
    sortField,
    sortDir,
  ]);

  const triggerDownload = (content: string, filename: string, mime: string, fmtLabel: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onLogExport(fmtLabel, filtered.length);
  };

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('desc');
    }
  };

  return (
    <div className="space-y-4 p-4">
      {/* Header & Isolation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white">Catálogo Sísmico de Panamá</h1>
          <p className="text-xs text-slate-400">
            Registro consolidado con procedencia original, tipos de magnitud sin conversión arbitraria y asociación entre fuentes.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-[#1e324e] bg-[#0a1424] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setCatalogMode('real')}
              className={`rounded px-3 py-1 font-medium ${
                catalogMode === 'real' ? 'bg-sky-600 text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              Catálogo Real ({events.length})
            </button>
            <button
              type="button"
              onClick={() => setCatalogMode('simulated')}
              className={`rounded px-3 py-1 font-medium ${
                catalogMode === 'simulated'
                  ? 'bg-amber-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              Catálogo de Prueba ({simulatedEvents.length})
            </button>
          </div>
          <button
            type="button"
            onClick={() =>
              triggerDownload(
                exportEventsToCsv(filtered),
                `quakepa-catalogo-${catalogMode}-${new Date().toISOString().slice(0, 10)}.csv`,
                'text/csv;charset=utf-8',
                'CSV'
              )
            }
            className="flex items-center gap-1.5 rounded-md border border-[#243b5c] bg-[#101e33] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-white"
          >
            <Download className="h-3.5 w-3.5 text-sky-400" />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={() =>
              triggerDownload(
                exportEventsToJson(filtered),
                `quakepa-catalogo-${catalogMode}-${new Date().toISOString().slice(0, 10)}.json`,
                'application/json;charset=utf-8',
                'JSON'
              )
            }
            className="flex items-center gap-1.5 rounded-md border border-[#243b5c] bg-[#101e33] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-sky-500/50 hover:text-white"
          >
            <Download className="h-3.5 w-3.5 text-emerald-400" />
            <span>Exportar JSON</span>
          </button>
        </div>
      </div>

      {/* Filter Matrix */}
      <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs sm:grid-cols-2 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <label htmlFor="cat-search" className="block text-[11px] text-slate-400">
            Buscar (ID, región, provincia)
          </label>
          <div className="relative mt-1">
            <Search className="absolute top-2 left-2.5 h-3.5 w-3.5 text-slate-400" />
            <input
              id="cat-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Ej. Chiriquí, Tonosí, us6000..."
              className="w-full rounded border border-[#243b5c] bg-[#081220] py-1.5 pr-2 pl-8 text-xs text-slate-100"
            />
          </div>
        </div>
        <div>
          <label htmlFor="cat-start" className="block text-[11px] text-slate-400">
            Fecha inicial
          </label>
          <input
            id="cat-start"
            type="date"
            value={startDate}
            onChange={(e) => setStartDate(e.target.value)}
            className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="cat-end" className="block text-[11px] text-slate-400">
            Fecha final
          </label>
          <input
            id="cat-end"
            type="date"
            value={endDate}
            onChange={(e) => setEndDate(e.target.value)}
            className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          />
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label htmlFor="cat-minm" className="block text-[11px] text-slate-400">
              Mag. mín.
            </label>
            <input
              id="cat-minm"
              type="number"
              step="0.1"
              value={minMag}
              onChange={(e) => setMinMag(e.target.value)}
              placeholder="0.0"
              className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="cat-maxm" className="block text-[11px] text-slate-400">
              Mag. máx.
            </label>
            <input
              id="cat-maxm"
              type="number"
              step="0.1"
              value={maxMag}
              onChange={(e) => setMaxMag(e.target.value)}
              placeholder="9.0"
              className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
            />
          </div>
        </div>
        <div>
          <label htmlFor="cat-depth" className="block text-[11px] text-slate-400">
            Prof. máx. (km)
          </label>
          <input
            id="cat-depth"
            type="number"
            value={maxDepth}
            onChange={(e) => setMaxDepth(e.target.value)}
            placeholder="300"
            className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="cat-prov" className="block text-[11px] text-slate-400">
            Provincia / Zona
          </label>
          <select
            id="cat-prov"
            value={province}
            onChange={(e) => setProvince(e.target.value)}
            className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          >
            {provinces.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="cat-src" className="block text-[11px] text-slate-400">
            Fuente
          </label>
          <select
            id="cat-src"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          >
            {sources.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="cat-status" className="block text-[11px] text-slate-400">
            Estado de revisión
          </label>
          <select
            id="cat-status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="mt-1 w-full rounded border border-[#243b5c] bg-[#081220] px-2 py-1.5 text-xs text-slate-100"
          >
            {statuses.map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setStartDate('');
              setEndDate('');
              setMinMag('');
              setMaxMag('');
              setMaxDepth('');
              setProvince('Todas');
              setSourceFilter('Todas');
              setStatusFilter('Todos');
            }}
            className="w-full rounded border border-[#243b5c] bg-[#101e33] py-1.5 text-xs text-slate-300 hover:text-white"
          >
            Limpiar filtros ({filtered.length})
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-lg border border-[#1e324e] bg-[#0c1728]">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[#1e324e] bg-[#081220] text-[11px] text-slate-400">
              <th className="px-3 py-2">ID Interno / Externo</th>
              <th className="px-3 py-2">
                <button type="button" onClick={() => toggleSort('originTimeUtc')} className="hover:text-white">
                  Hora Nacional Panamá {sortField === 'originTimeUtc' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </button>
              </th>
              <th className="px-3 py-2">
                <button type="button" onClick={() => toggleSort('magnitude')} className="hover:text-white">
                  Magnitud / Tipo {sortField === 'magnitude' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </button>
              </th>
              <th className="px-3 py-2">
                <button type="button" onClick={() => toggleSort('depthKm')} className="hover:text-white">
                  Prof. {sortField === 'depthKm' ? (sortDir === 'asc' ? '↑' : '↓') : ''}
                </button>
              </th>
              <th className="px-3 py-2">Coordenadas</th>
              <th className="px-3 py-2">Provincia / Región</th>
              <th className="px-3 py-2">
                <button type="button" onClick={() => toggleSort('source')} className="hover:text-white">
                  Fuente
                </button>
              </th>
              <th className="px-3 py-2">Estado</th>
              <th className="px-3 py-2 text-right">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#172840]">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                  No se encontraron eventos para los criterios seleccionados.
                </td>
              </tr>
            ) : (
              filtered.map((ev) => (
                <tr key={ev.internalId} className="hover:bg-[#112038]">
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-300">
                    <div className="text-slate-100">{ev.externalId}</div>
                    <div className="text-[10px] text-slate-500">{ev.internalId}</div>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums">
                    <div className="text-slate-100">{formatPanamaDateTime(ev.originTimeUtc)}</div>
                    <div className="text-[10px] text-slate-400">Hora Nacional</div>
                  </td>
                  <td className="px-3 py-2 font-mono font-bold tabular-nums">
                    <span className={ev.isSimulated ? 'text-amber-300' : 'text-rose-400'}>
                      {ev.magnitude !== null ? ev.magnitude.toFixed(1) : '—'}
                    </span>{' '}
                    <span className="text-[10px] font-normal text-slate-400">{ev.magnitudeType}</span>
                  </td>
                  <td className="px-3 py-2 font-mono tabular-nums text-slate-200">
                    {ev.depthKm !== null ? `${ev.depthKm.toFixed(1)} km` : '—'}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums text-slate-300">
                    {ev.latitude.toFixed(3)}, {ev.longitude.toFixed(3)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-medium text-slate-100">{ev.province}</div>
                    <div className="max-w-[210px] truncate text-[11px] text-slate-400">{ev.region}</div>
                  </td>
                  <td className="px-3 py-2 text-slate-200">{ev.source}</td>
                  <td className="px-3 py-2 text-[11px] text-slate-300">{ev.status}</td>
                  <td className="px-3 py-2 text-right">
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setDetailEvent(ev)}
                        className="rounded border border-[#243b5c] bg-[#101e33] px-2 py-1 text-[11px] text-slate-200 hover:text-white"
                      >
                        Detalles
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectEventAndCenter(ev)}
                        title="Centrar en el mapa principal"
                        className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] text-sky-300 hover:bg-sky-500/25"
                      >
                        <Crosshair className="h-3 w-3" />
                        <span>Mapa</span>
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Event Details Modal */}
      {detailEvent && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-lg border border-[#243b5c] bg-[#0c1728] p-4 text-xs shadow-2xl">
            <div className="flex items-center justify-between border-b border-[#1e324e] pb-2">
              <h3 className="text-sm font-bold text-white">
                Ficha Completa · {detailEvent.externalId}
              </h3>
              <button
                type="button"
                onClick={() => setDetailEvent(null)}
                className="rounded border border-[#243b5c] px-2 py-1 text-slate-300 hover:text-white"
              >
                Cerrar
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <div><span className="text-slate-400">ID Interno:</span> <span className="font-mono">{detailEvent.internalId}</span></div>
              <div><span className="text-slate-400">Fuente:</span> {detailEvent.source} ({detailEvent.sourceCatalog})</div>
              <div><span className="text-slate-400">Magnitud:</span> {detailEvent.magnitude ?? 'Desconocida'} ({detailEvent.magnitudeType})</div>
              <div><span className="text-slate-400">Profundidad:</span> {detailEvent.depthKm ?? 'Desconocida'} km</div>
              <div><span className="text-slate-400">Hora Origen (Panamá):</span> <span className="font-mono">{formatPanamaDateTime(detailEvent.originTimeUtc)}</span></div>
              <div><span className="text-slate-400">Recepción:</span> <span className="font-mono">{formatPanamaDateTime(detailEvent.receivedTimeUtc)}</span></div>
              <div className="col-span-2"><span className="text-slate-400">Clasificación de dato:</span> {detailEvent.classification}</div>
              <div className="col-span-2"><span className="text-slate-400">Región:</span> {detailEvent.region} ({detailEvent.province})</div>
            </div>
            <div className="mt-4">
              <h4 className="mb-1.5 font-semibold text-slate-200">Versiones y revisiones</h4>
              <div className="space-y-1.5">
                {detailEvent.revisions.map((r) => (
                  <div key={r.version} className="rounded border border-[#1e324e] bg-[#081220] p-2">
                    <div className="font-semibold">v{r.version} · {r.source} · {r.status}</div>
                    <div className="text-slate-400">{r.notes}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
