import { useMemo, useState } from 'react';
import { Download, RadioTower, RefreshCw, Server } from 'lucide-react';
import { exportStationsToCsv } from '../lib/exporters';
import { formatCoordLat, formatCoordLon } from '../lib/geoPanama';
import { formatPanamaDateTime } from '../lib/timePanama';
import type { NetworkRegistryEntry, SeismicStation } from '../types/seismic';

interface StationsViewProps {
  stations: SeismicStation[];
  networks: NetworkRegistryEntry[];
  onRefreshStations: () => void;
  refreshing: boolean;
}

const STATUS_BADGE: Record<
  SeismicStation['availabilityStatus'],
  { label: string; color: string; symbolColor: string }
> = {
  transmision_confirmada: {
    label: 'Transmisión reciente confirmada',
    color: 'text-emerald-400',
    symbolColor: '#22c55e',
  },
  retrasada: {
    label: 'Transmisión retrasada',
    color: 'text-amber-300',
    symbolColor: '#eab308',
  },
  no_disponible: {
    label: 'Indisponible / Época finalizada',
    color: 'text-rose-400',
    symbolColor: '#ef4444',
  },
  desconocido: {
    label: 'Estado desconocido (metadatos válidos)',
    color: 'text-slate-300',
    symbolColor: '#94a3b8',
  },
};

export function StationsView({
  stations,
  networks,
  onRefreshStations,
  refreshing,
}: StationsViewProps) {
  const [networkFilter, setNetworkFilter] = useState('Todas');
  const [statusFilter, setStatusFilter] = useState('Todos');
  const [selected, setSelected] = useState<SeismicStation | null>(stations[0] || null);

  const availableNetworks = useMemo(
    () => ['Todas', ...Array.from(new Set(stations.map((s) => s.network))).sort()],
    [stations]
  );

  const filtered = useMemo(() => {
    return stations.filter((s) => {
      if (networkFilter !== 'Todas' && s.network !== networkFilter) return false;
      if (statusFilter !== 'Todos' && s.availabilityStatus !== statusFilter) return false;
      return true;
    });
  }, [stations, networkFilter, statusFilter]);

  const handleExportCsv = () => {
    const csv = exportStationsToCsv(filtered);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quakepa-estaciones-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white">Inventario Nacional de Estaciones Sismológicas</h1>
          <p className="text-xs text-slate-400">
            Metadatos verificados vía FDSN Station (EarthScope y Raspberry Shake). La ausencia de conexión SeedLink no implica desconexión física de la estación.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 rounded-md border border-[#243b5c] bg-[#101e33] px-3 py-1.5 text-xs text-slate-200 hover:text-white"
          >
            <Download className="h-3.5 w-3.5 text-sky-400" />
            <span>Exportar CSV</span>
          </button>
          <button
            type="button"
            onClick={onRefreshStations}
            disabled={refreshing}
            className="flex items-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Verificar FDSN / SeedLink</span>
          </button>
        </div>
      </div>

      {/* Station Status Summary KPI Strip */}
      {(() => {
        let active = 0;
        let delayed = 0;
        let unknown = 0;
        let inactive = 0;
        for (const s of stations) {
          if (s.availabilityStatus === 'transmision_confirmada') active++;
          else if (s.availabilityStatus === 'retrasada') delayed++;
          else if (s.availabilityStatus === 'desconocido') unknown++;
          else if (s.availabilityStatus === 'no_disponible') inactive++;
        }
        return (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
              <div className="text-[11px] text-slate-400">Total estaciones</div>
              <div className="mt-1 font-mono text-xl font-bold text-white tabular-nums">{stations.length}</div>
            </div>
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/25 p-3">
              <div className="text-[11px] text-emerald-300">Activas (En línea)</div>
              <div className="mt-1 font-mono text-xl font-bold text-emerald-400 tabular-nums">{active}</div>
            </div>
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-3">
              <div className="text-[11px] text-amber-300">Retrasadas</div>
              <div className="mt-1 font-mono text-xl font-bold text-amber-400 tabular-nums">{delayed}</div>
            </div>
            <div className="rounded-lg border border-slate-500/30 bg-slate-800/25 p-3">
              <div className="text-[11px] text-slate-300">Desconocidas</div>
              <div className="mt-1 font-mono text-xl font-bold text-slate-300 tabular-nums">{unknown}</div>
            </div>
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/25 p-3">
              <div className="text-[11px] text-rose-300">Inactivas / Históricas</div>
              <div className="mt-1 font-mono text-xl font-bold text-rose-400 tabular-nums">{inactive}</div>
            </div>
          </div>
        );
      })()}

      {/* Panama FDSN Network Registry */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-100">
          <Server className="h-4 w-4 text-sky-400" />
          <span>Registro de Redes FDSN Vinculadas a Panamá (RP, PA, PC, P0, VP, CU, AM, XV)</span>
        </div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-4">
          {networks.map((net) => (
            <div key={net.code} className="rounded border border-[#1a2c47] bg-[#081220] p-2.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-mono text-xs font-bold text-sky-300">Red {net.code}</span>
                <span
                  className={
                    net.publicCoordinatesAvailable ? 'text-emerald-400' : 'text-slate-400'
                  }
                >
                  {net.publicCoordinatesAvailable ? 'FDSN público' : 'Sin FDSN público'}
                </span>
              </div>
              <div className="mt-0.5 font-medium text-slate-100">{net.name}</div>
              <div className="text-slate-400">{net.institution}</div>
              <div className="mt-1 text-[10px] text-slate-400">
                Inicio: {net.startDate} · Fin: {net.endDate || 'Activa'}
                {net.doi ? ` · DOI: ${net.doi}` : ''}
              </div>
              <p className="mt-1 text-[10px] leading-snug text-slate-400">{net.notes}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Station Filters */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
        <div>
          <label htmlFor="sta-net" className="mr-2 text-slate-400">
            Red:
          </label>
          <select
            id="sta-net"
            value={networkFilter}
            onChange={(e) => setNetworkFilter(e.target.value)}
            className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
          >
            {availableNetworks.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="sta-status" className="mr-2 text-slate-400">
            Disponibilidad:
          </label>
          <select
            id="sta-status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded border border-[#243b5c] bg-[#081220] px-2 py-1 text-slate-100"
          >
            <option value="Todos">Todos los estados</option>
            <option value="transmision_confirmada">Transmisión reciente confirmada (Verde)</option>
            <option value="retrasada">Transmisión retrasada (Amarillo)</option>
            <option value="desconocido">Estado desconocido (Gris)</option>
            <option value="no_disponible">Indisponibilidad / Histórica (Rojo)</option>
          </select>
        </div>
        <div className="ml-auto font-mono text-[11px] text-slate-300 tabular-nums">
          Mostrando {filtered.length} de {stations.length} estaciones documentadas
        </div>
      </div>

      {/* Split Table + Detail Card */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        <div className="overflow-x-auto rounded-lg border border-[#1e324e] bg-[#0c1728] lg:col-span-8">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[#1e324e] bg-[#081220] text-[11px] text-slate-400">
                <th className="px-3 py-2">Red.Estación</th>
                <th className="px-3 py-2">Nombre / Localidad</th>
                <th className="px-3 py-2">Provincia</th>
                <th className="px-3 py-2">Coordenadas</th>
                <th className="px-3 py-2">Elev.</th>
                <th className="px-3 py-2">Estado de Disponibilidad</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172840]">
              {filtered.map((sta) => {
                const badge = STATUS_BADGE[sta.availabilityStatus];
                const active = selected?.id === sta.id;
                return (
                  <tr
                    key={sta.id}
                    onClick={() => setSelected(sta)}
                    className={`cursor-pointer ${active ? 'bg-[#162b49]' : 'hover:bg-[#112038]'}`}
                  >
                    <td className="px-3 py-2 font-mono font-semibold text-white">
                      <span style={{ color: badge.symbolColor }} className="mr-1.5">
                        ▲
                      </span>
                      {sta.network}.{sta.code}
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-slate-100">{sta.name}</div>
                      <div className="text-[10px] text-slate-400">{sta.institution}</div>
                    </td>
                    <td className="px-3 py-2 text-slate-200">{sta.province}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-300 tabular-nums">
                      {sta.latitude.toFixed(4)}, {sta.longitude.toFixed(4)}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-300 tabular-nums">
                      {sta.elevationM !== null ? `${sta.elevationM} m` : '—'}
                    </td>
                    <td className={`px-3 py-2 text-[11px] font-medium ${badge.color}`}>
                      {badge.label}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Station Technical Sheet */}
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3.5 text-xs lg:col-span-4">
          {selected ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between border-b border-[#1e324e] pb-2">
                <div className="flex items-center gap-2">
                  <RadioTower className="h-4 w-4 text-sky-400" />
                  <h2 className="font-mono text-sm font-bold text-white">
                    {selected.network}.{selected.code}
                  </h2>
                </div>
                <span className={`text-[11px] font-semibold ${STATUS_BADGE[selected.availabilityStatus].color}`}>
                  {STATUS_BADGE[selected.availabilityStatus].label}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-y-1.5 text-[11px]">
                <dt className="text-slate-400">Nombre:</dt>
                <dd className="text-right text-slate-100">{selected.name}</dd>
                <dt className="text-slate-400">Red:</dt>
                <dd className="text-right font-mono text-sky-300">{selected.network}</dd>
                <dt className="text-slate-400">Institución:</dt>
                <dd className="text-right text-slate-100">{selected.institution}</dd>
                <dt className="text-slate-400">Localidad / Provincia:</dt>
                <dd className="text-right text-slate-100">{selected.province}</dd>
                <dt className="text-slate-400">Latitud / Longitud:</dt>
                <dd className="text-right font-mono text-slate-100">
                  {formatCoordLat(selected.latitude)}, {formatCoordLon(selected.longitude)}
                </dd>
                <dt className="text-slate-400">Elevación:</dt>
                <dd className="text-right font-mono text-slate-100">
                  {selected.elevationM !== null ? `${selected.elevationM} m` : 'Desconocida'}
                </dd>
                <dt className="text-slate-400">Inicio operación:</dt>
                <dd className="text-right font-mono text-slate-200">
                  {selected.startDate ? selected.startDate.slice(0, 10) : 'Desconocido'}
                </dd>
                <dt className="text-slate-400">Fin operación:</dt>
                <dd className="text-right font-mono text-slate-200">
                  {selected.endDate ? selected.endDate.slice(0, 10) : 'Abierta / Sin fecha fin'}
                </dd>
                <dt className="text-slate-400">Canales:</dt>
                <dd className="text-right font-mono text-sky-300">
                  {selected.channels.length ? selected.channels.join(', ') : 'Desconocidos'}
                </dd>
                <dt className="text-slate-400">Tipo de sensor:</dt>
                <dd className="text-right text-slate-100">
                  {selected.sensorType || 'No documentado'}
                </dd>
                <dt className="text-slate-400">Metadatos FDSN:</dt>
                <dd className="text-right text-emerald-400">
                  {selected.metadataAvailable ? 'Disponibles' : 'No disponibles'}
                </dd>
                <dt className="text-slate-400">Datos históricos:</dt>
                <dd className="text-right text-slate-200">
                  {selected.historicalDataAvailable ? 'Disponibles en archivo' : 'Desconocido'}
                </dd>
                <dt className="text-slate-400">Última comprobación:</dt>
                <dd className="text-right font-mono text-slate-300">
                  {selected.lastCheckUtc ? formatPanamaDateTime(selected.lastCheckUtc) : '—'}
                </dd>
                <dt className="text-slate-400">Fuente:</dt>
                <dd className="text-right text-slate-200">{selected.infoSource}</dd>
              </dl>

              <div className="rounded border border-[#1e324e] bg-[#081220] p-2.5 text-[11px] text-slate-300">
                <div className="font-semibold text-slate-200">Diagnóstico de disponibilidad</div>
                <p className="mt-1 leading-relaxed">{selected.statusReason}</p>
              </div>
            </div>
          ) : (
            <div className="py-12 text-center text-slate-400">
              Selecciona una estación de la tabla para ver su ficha completa.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
