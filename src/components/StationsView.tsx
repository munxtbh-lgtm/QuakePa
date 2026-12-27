import { useMemo, useState } from 'react';
import { Download, EyeOff, MapPin, RadioTower, RefreshCw, RotateCcw, Server, X } from 'lucide-react';
import { exportStationsToCsv } from '../lib/exporters';
import { filterVisiblePanamaStations, formatCoordLat, formatCoordLon } from '../lib/geoPanama';
import { formatPanamaDateTime } from '../lib/timePanama';
import type {
  NetworkRegistryEntry,
  SeedLinkConnectionState,
  SeismicStation,
} from '../types/seismic';

interface StationsViewProps {
  stations: SeismicStation[];
  networks: NetworkRegistryEntry[];
  onRefreshStations: () => void;
  refreshing: boolean;
  onLocateStation?: (station: SeismicStation) => void;
  hiddenStationIds?: string[];
  onToggleHideStation?: (stationId: string) => void;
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

const SEEDLINK_BADGE: Record<SeedLinkConnectionState, { label: string; cls: string }> = {
  conectada: {
    label: 'SeedLink Conectada',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  datos_retrasados: {
    label: 'Datos retrasados',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  sin_datos_recientes: {
    label: 'Sin datos recientes',
    cls: 'border-slate-500/40 bg-slate-700/30 text-slate-300',
  },
  desconectada: {
    label: 'Desconectada',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  },
};

export function StationsView({
  stations,
  networks,
  onRefreshStations,
  refreshing,
  onLocateStation,
  hiddenStationIds = [],
  onToggleHideStation,
}: StationsViewProps) {
  const [networkFilter, setNetworkFilter] = useState('Todas');
  const [statusFilter, setStatusFilter] = useState('Todos');
  const [selectedId, setSelectedId] = useState<string | null>(stations[0]?.id || null);

  const hiddenSet = useMemo(
    () => new Set(hiddenStationIds.map((s) => s.toUpperCase())),
    [hiddenStationIds]
  );

  const visibleStations = useMemo(
    () => filterVisiblePanamaStations(stations),
    [stations]
  );

  const selected = useMemo(
    () => visibleStations.find((s) => s.id === selectedId) || visibleStations[0] || null,
    [visibleStations, selectedId]
  );

  const availableNetworks = useMemo(
    () => ['Todas', ...Array.from(new Set(visibleStations.map((s) => s.network))).sort()],
    [visibleStations]
  );

  const filtered = useMemo(() => {
    return visibleStations.filter((s) => {
      if (networkFilter !== 'Todas' && s.network !== networkFilter) return false;
      if (statusFilter !== 'Todos' && s.availabilityStatus !== statusFilter) return false;
      return true;
    });
  }, [visibleStations, networkFilter, statusFilter]);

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
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const seedlinkStations = useMemo(
    () => visibleStations.filter((s) => Boolean(s.seedlink)),
    [visibleStations]
  );

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white">Inventario Nacional de Estaciones Sismológicas</h1>
          <p className="text-xs text-slate-400">
            Flujo continuo en tiempo real SeedLink TCP (CU.BCIP, PA.BRU2) + Raspberry Shake CAPS WebSocket (&lt;2.5 s, 100 Hz) en Azuero/Los Santos (AM.R038E, AM.RE9F3), Ciudad de Panamá (AM.R0B80, AM.R9B15, AM.SA041) y Chiriquí (AM.S9BF0, AM.RFA73, AM.R2DC8, AM.SDE9D). Las señales regionales externas apoyan la inversión hipocentral en segundo plano.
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
        for (const s of visibleStations) {
          if (s.availabilityStatus === 'transmision_confirmada') active++;
          else if (s.availabilityStatus === 'retrasada') delayed++;
          else if (s.availabilityStatus === 'desconocido') unknown++;
          else if (s.availabilityStatus === 'no_disponible') inactive++;
        }
        const slConnected = seedlinkStations.filter(
          (s) =>
            (s.seedlink?.state === 'conectada' || s.seedlink?.state === 'datos_retrasados') &&
            (s.seedlink?.packetsReceived ?? 0) > 0
        ).length;
        const slSubSecond = seedlinkStations.filter((s) => s.seedlink?.state === 'conectada').length;
        return (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
            <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
              <div className="text-[11px] text-slate-400">Total estaciones</div>
              <div className="mt-1 font-mono text-xl font-bold text-white tabular-nums">{visibleStations.length}</div>
            </div>
            <div className="rounded-lg border border-sky-500/35 bg-sky-950/25 p-3">
              <div className="text-[11px] text-sky-300">SeedLink / CAPS Vivo</div>
              <div className="mt-1 font-mono text-xl font-bold text-sky-300 tabular-nums">
                {slConnected}/{seedlinkStations.length}
              </div>
              <div className="mt-0.5 text-[10px] text-sky-200/70">{slSubSecond} con latencia ≤ 1 s</div>
            </div>
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/25 p-3">
              <div className="text-[11px] text-emerald-300">Activas (En línea)</div>
              <div className="mt-1 font-mono text-xl font-bold text-emerald-400 tabular-nums">{active}</div>
            </div>
            <div className="rounded-lg border border-amber-500/30 bg-amber-950/25 p-3">
              <div className="text-[11px] text-amber-300">Retrasadas</div>
              <div className="mt-1 font-mono text-xl font-bold text-amber-400 tabular-nums">{delayed}</div>
              <div className="mt-0.5 text-[10px] text-amber-200/70">Latencia &gt; 1 s / API sin stream</div>
            </div>
            <div className="rounded-lg border border-slate-500/30 bg-slate-800/25 p-3">
              <div className="text-[11px] text-slate-300">Sin datos / Desc.</div>
              <div className="mt-1 font-mono text-xl font-bold text-slate-300 tabular-nums">{unknown}</div>
            </div>
            <div className="rounded-lg border border-rose-500/30 bg-rose-950/25 p-3">
              <div className="text-[11px] text-rose-300">Descon. / Históricas</div>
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
            <option value="desconocido">Sin datos recientes / Metadatos (Gris)</option>
            <option value="no_disponible">Desconectada / Histórica (Rojo)</option>
          </select>
        </div>
        <div className="ml-auto flex items-center gap-3 font-mono text-[11px] text-slate-300 tabular-nums">
          {hiddenSet.size > 0 && (
            <span className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
              <X className="h-3 w-3" />
              {hiddenSet.size} oculta{hiddenSet.size === 1 ? '' : 's'}
            </span>
          )}
          <span>
            Mostrando {filtered.length} de {visibleStations.length} estaciones documentadas
          </span>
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
                <th className="px-3 py-2">Última señal (Panamá)</th>
                <th className="px-3 py-2">Flujo / SeedLink</th>
                <th className="px-3 py-2">Disponibilidad</th>
                <th className="px-3 py-2 text-center">Mapa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#172840]">
              {filtered.map((sta) => {
                const badge = STATUS_BADGE[sta.availabilityStatus];
                const slBadge = sta.seedlink ? SEEDLINK_BADGE[sta.seedlink.state] : null;
                const active = selected?.id === sta.id;
                const isHidden =
                  hiddenSet.has(sta.id.toUpperCase()) || hiddenSet.has(sta.code.toUpperCase());
                return (
                  <tr
                    key={sta.id}
                    onClick={() => setSelectedId(sta.id)}
                    onDoubleClick={() => {
                      if (!isHidden) onLocateStation?.(sta);
                    }}
                    title={
                      isHidden
                        ? 'Estación oculta (ruidosa). Pulsa la X para reactivarla.'
                        : 'Doble clic para ubicar en el mapa'
                    }
                    className={`cursor-pointer ${
                      isHidden ? 'opacity-65 bg-rose-950/15' : active ? 'bg-[#162b49]' : 'hover:bg-[#112038]'
                    }`}
                  >
                    <td className="px-3 py-2 font-mono font-semibold text-white">
                      <span style={{ color: isHidden ? '#f43f5e' : badge.symbolColor }} className="mr-1.5">
                        {isHidden ? '✕' : '▲'}
                      </span>
                      {sta.network}.{sta.code}
                      {isHidden && onToggleHideStation && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleHideStation(sta.id);
                          }}
                          title="Clic para reactivar esta estación en QuakePa"
                          className="ml-2 inline-flex items-center gap-0.5 rounded border border-rose-500/50 bg-rose-500/20 px-1.5 py-0.5 text-[9.5px] font-bold text-rose-200 hover:bg-emerald-500/25 hover:border-emerald-400/50 hover:text-emerald-200"
                        >
                          <X className="h-2.5 w-2.5" />
                          <span>Oculta</span>
                        </button>
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <div className="text-slate-100">{sta.name}</div>
                      <div className="text-[10px] text-slate-400">{sta.institution}</div>
                    </td>
                    <td className="px-3 py-2 text-slate-200">{sta.province}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-300 tabular-nums">
                      {sta.lastSignalAtUtc || (sta.seedlink?.latencySec !== null && sta.seedlink?.latencySec !== undefined) ? (
                        <div>
                          {sta.lastSignalAtUtc && (
                            <div className="text-sky-300">{formatPanamaDateTime(sta.lastSignalAtUtc)}</div>
                          )}
                          {sta.seedlink?.latencySec !== null && sta.seedlink?.latencySec !== undefined && (
                            <div className="text-[10px] text-amber-300/90 font-medium">
                              Latencia: {sta.seedlink.latencySec.toFixed(1)} s
                              {sta.seedlink.latencySec >= 60 ? ` (~${(sta.seedlink.latencySec / 60).toFixed(0)} min)` : ''}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-[10.5px]">
                      {slBadge && sta.seedlink ? (
                        <div className="space-y-0.5">
                          <span className={`inline-block rounded border px-1.5 py-0.5 font-semibold ${slBadge.cls}`}>
                            {sta.seedlink.protocol === 'RS DataCast UDP/HTTP'
                              ? 'DataCast RS'
                              : sta.seedlink.protocol === 'RS CAPS WebSocket'
                              ? 'CAPS Vivo'
                              : slBadge.label}
                          </span>
                          <div className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {sta.seedlink.packetsReceived} pkts
                            {sta.seedlink.sampleRateHz ? ` · ${sta.seedlink.sampleRateHz} Hz` : ''}
                            {sta.seedlink.usingFdsnFallback ? ' · FDSN recup.' : ''}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-500">
                          {sta.network === 'AM' ? 'API RS / Archivo FDSN' : 'Sin SeedLink público'}
                        </span>
                      )}
                    </td>
                    <td className={`px-3 py-2 text-[11px] font-medium ${badge.color}`}>
                      {badge.label}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {onLocateStation && (
                        <button
                          type="button"
                          disabled={isHidden}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (isHidden) return;
                            setSelectedId(sta.id);
                            onLocateStation(sta);
                          }}
                          className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-medium text-sky-300 transition-colors hover:bg-sky-500/25 hover:text-white disabled:cursor-not-allowed disabled:border-slate-700 disabled:bg-slate-800/40 disabled:text-slate-500"
                          title={
                            isHidden
                              ? 'Reactiva la estación para ubicarla en el mapa'
                              : `Ubicar ${sta.network}.${sta.code} en el mapa`
                          }
                        >
                          <MapPin className="h-3 w-3 text-sky-400" />
                          <span>Ubicar</span>
                        </button>
                      )}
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

              <div className="flex gap-2">
                {onLocateStation && (() => {
                  const selHiddenForLocate =
                    hiddenSet.has(selected.id.toUpperCase()) ||
                    hiddenSet.has(selected.code.toUpperCase());
                  return (
                    <button
                      type="button"
                      disabled={selHiddenForLocate}
                      onClick={() => {
                        if (selHiddenForLocate) return;
                        onLocateStation(selected);
                      }}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-sky-500/50 bg-sky-600/30 px-2.5 py-2 text-xs font-semibold text-sky-200 transition-all hover:bg-sky-500/40 hover:text-white active:scale-[0.98] disabled:cursor-not-allowed disabled:border-slate-700 disabled:bg-slate-800/40 disabled:text-slate-500"
                      title={
                        selHiddenForLocate
                          ? 'Reactiva la estación para ubicarla en el mapa'
                          : 'Centrar y mostrar estación en el mapa interactivo de Panamá'
                      }
                    >
                      <MapPin className="h-3.5 w-3.5 text-sky-400" />
                      Ubicar
                    </button>
                  );
                })()}
                {onToggleHideStation && (() => {
                  const selHidden =
                    hiddenSet.has(selected.id.toUpperCase()) ||
                    hiddenSet.has(selected.code.toUpperCase());
                  return (
                    <button
                      type="button"
                      onClick={() => onToggleHideStation(selected.id)}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-md border px-2.5 py-2 text-xs font-semibold transition-all active:scale-[0.98] ${
                        selHidden
                          ? 'border-emerald-500/50 bg-emerald-600/25 text-emerald-200 hover:bg-emerald-500/35'
                          : 'border-rose-500/45 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                      }`}
                    >
                      {selHidden ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5" />
                          Reactivar estación
                        </>
                      ) : (
                        <>
                          <EyeOff className="h-3.5 w-3.5" />
                          Ocultar (ruidosa)
                        </>
                      )}
                    </button>
                  );
                })()}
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
                <dt className="text-slate-400">Canales:</dt>
                <dd className="text-right font-mono text-sky-300">
                  {selected.channels.length ? selected.channels.join(', ') : 'Desconocidos'}
                </dd>
                <dt className="text-slate-400">Tipo de sensor:</dt>
                <dd className="text-right text-slate-100">
                  {selected.sensorType || 'No documentado'}
                </dd>
                <dt className="text-slate-400">Última señal recibida:</dt>
                <dd className="text-right font-mono text-sky-300">
                  {selected.lastSignalAtUtc ? formatPanamaDateTime(selected.lastSignalAtUtc) : 'Sin señal registrada'}
                </dd>
                <dt className="text-slate-400">Última comprobación:</dt>
                <dd className="text-right font-mono text-slate-300">
                  {selected.lastCheckUtc ? formatPanamaDateTime(selected.lastCheckUtc) : '—'}
                </dd>
                <dt className="text-slate-400">Fuente:</dt>
                <dd className="text-right text-slate-200">{selected.infoSource}</dd>
              </dl>

              {selected.seedlink && (
                <div className="rounded border border-sky-500/30 bg-[#081220] p-2.5 text-[11px]">
                  <div className="flex items-center justify-between font-semibold text-sky-300">
                    <span>
                      Telemetría{' '}
                      {selected.seedlink.protocol === 'RS CAPS WebSocket'
                        ? 'CAPS WebSocket RS'
                        : 'SeedLink MiniSEED'}
                    </span>
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] ${SEEDLINK_BADGE[selected.seedlink.state].cls}`}>
                      {SEEDLINK_BADGE[selected.seedlink.state].label}
                    </span>
                  </div>
                  <dl className="mt-2 grid grid-cols-2 gap-y-1 font-mono text-[10.5px] tabular-nums">
                    <dt className="text-slate-400">Flujo NET.STA.LOC.CHA:</dt>
                    <dd className="text-right text-sky-300">
                      {selected.seedlink.network}.{selected.seedlink.station}.{selected.seedlink.location || '--'}.{selected.seedlink.channel}
                    </dd>
                    <dt className="text-slate-400">Paquetes MiniSEED:</dt>
                    <dd className="text-right text-slate-100">{selected.seedlink.packetsReceived}</dd>
                    <dt className="text-slate-400">Muestras procesadas:</dt>
                    <dd className="text-right text-slate-100">{selected.seedlink.samplesReceived}</dd>
                    <dt className="text-slate-400">Frecuencia:</dt>
                    <dd className="text-right text-slate-100">
                      {selected.seedlink.sampleRateHz ? `${selected.seedlink.sampleRateHz} Hz` : '—'}
                    </dd>
                    <dt className="text-slate-400">Latencia:</dt>
                    <dd className="text-right text-slate-100">
                      {selected.seedlink.latencySec !== null ? `${selected.seedlink.latencySec.toFixed(1)} s` : '—'}
                    </dd>
                    <dt className="text-slate-400">
                      Último paquete {selected.seedlink.protocol === 'RS CAPS WebSocket' ? 'WS' : 'TCP'}:
                    </dt>
                    <dd className="text-right text-slate-200">
                      {selected.seedlink.lastPacketAtUtc ? formatPanamaDateTime(selected.seedlink.lastPacketAtUtc) : '—'}
                    </dd>
                    <dt className="text-slate-400">Modo recuperación FDSN:</dt>
                    <dd className="text-right text-slate-200">
                      {selected.seedlink.usingFdsnFallback ? 'Activo' : 'En espera'}
                    </dd>
                  </dl>
                </div>
              )}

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
