import { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { AlertTriangle } from 'lucide-react';
import type { SeismicEvent } from '../types/seismic';

interface StatisticsViewProps {
  events: SeismicEvent[];
}

export function StatisticsView({ events }: StatisticsViewProps) {
  const [periodMode, setPeriodMode] = useState<'day' | 'week' | 'month' | 'year'>('day');

  // Strictly real events only (never simulated)
  const realEvents = useMemo(
    () => events.filter((e) => !e.isSimulated),
    [events]
  );

  const summary = useMemo(() => {
    const mags = realEvents
      .map((e) => e.magnitude)
      .filter((m): m is number => m !== null && Number.isFinite(m));
    const depths = realEvents
      .map((e) => e.depthKm)
      .filter((d): d is number => d !== null && Number.isFinite(d));

    return {
      total: realEvents.length,
      maxMag: mags.length ? Math.max(...mags) : null,
      minMag: mags.length ? Math.min(...mags) : null,
      avgMag: mags.length >= 2 ? mags.reduce((a, b) => a + b, 0) / mags.length : null,
      avgDepth: depths.length ? depths.reduce((a, b) => a + b, 0) / depths.length : null,
    };
  }, [realEvents]);

  const timeSeries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ev of realEvents) {
      const d = new Date(ev.originTimeUtc);
      if (Number.isNaN(d.getTime())) continue;
      let key = ev.originTimeUtc.slice(0, 10);
      if (periodMode === 'week') {
        const startOfYear = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
        const days = Math.floor((d.getTime() - startOfYear.getTime()) / 86_400_000);
        const week = Math.ceil((days + startOfYear.getUTCDay() + 1) / 7);
        key = `${d.getUTCFullYear()}-S${String(week).padStart(2, '0')}`;
      } else if (periodMode === 'month') {
        key = ev.originTimeUtc.slice(0, 7);
      } else if (periodMode === 'year') {
        key = ev.originTimeUtc.slice(0, 4);
      }
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-20)
      .map(([period, count]) => ({ period, count }));
  }, [realEvents, periodMode]);

  const magBins = useMemo(() => {
    const bins = [
      { label: '< 2.5', count: 0 },
      { label: '2.5–3.4', count: 0 },
      { label: '3.5–4.4', count: 0 },
      { label: '4.5–5.4', count: 0 },
      { label: '≥ 5.5', count: 0 },
    ];
    for (const ev of realEvents) {
      if (ev.magnitude === null) continue;
      if (ev.magnitude < 2.5) bins[0].count++;
      else if (ev.magnitude < 3.5) bins[1].count++;
      else if (ev.magnitude < 4.5) bins[2].count++;
      else if (ev.magnitude < 5.5) bins[3].count++;
      else bins[4].count++;
    }
    return bins;
  }, [realEvents]);

  const depthBins = useMemo(() => {
    const bins = [
      { label: '0–15 km', count: 0 },
      { label: '15–35 km', count: 0 },
      { label: '35–70 km', count: 0 },
      { label: '> 70 km', count: 0 },
    ];
    for (const ev of realEvents) {
      if (ev.depthKm === null) continue;
      if (ev.depthKm <= 15) bins[0].count++;
      else if (ev.depthKm <= 35) bins[1].count++;
      else if (ev.depthKm <= 70) bins[2].count++;
      else bins[3].count++;
    }
    return bins;
  }, [realEvents]);

  const provinceCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const ev of realEvents) {
      map.set(ev.province, (map.get(ev.province) || 0) + 1);
    }
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([province, count]) => ({ province, count }));
  }, [realEvents]);

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white">Estadísticas Sísmicas de Panamá</h1>
          <p className="text-xs text-slate-400">
            Análisis descriptivo basado exclusivamente en eventos reales del catálogo (eventos simulados excluidos).
          </p>
        </div>
        <div className="flex rounded-md border border-[#1e324e] bg-[#0a1424] p-0.5 text-xs">
          {(
            [
              ['day', 'Por día'],
              ['week', 'Por semana'],
              ['month', 'Por mes'],
              ['year', 'Por año'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPeriodMode(id)}
              className={`rounded px-2.5 py-1 font-medium ${
                periodMode === id ? 'bg-sky-600 text-white' : 'text-slate-300 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Scientific disclaimer */}
      <div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
        <span>
          Transparencia científica: las frecuencias estadísticas describen sismos ya ocurridos y no permiten predecir terremotos ni estimar probabilidades sísmicas futuras.
        </span>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          ['Total de eventos', String(summary.total)],
          ['Magnitud máxima', summary.maxMag !== null ? summary.maxMag.toFixed(1) : 'Sin datos'],
          ['Magnitud mínima', summary.minMag !== null ? summary.minMag.toFixed(1) : 'Sin datos'],
          ['Magnitud media', summary.avgMag !== null ? summary.avgMag.toFixed(2) : 'Insuficiente'],
          [
            'Profundidad media',
            summary.avgDepth !== null ? `${summary.avgDepth.toFixed(1)} km` : 'Sin datos',
          ],
        ].map(([label, val]) => (
          <div key={label} className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
            <div className="text-[11px] text-slate-400">{label}</div>
            <div className="mt-1 font-mono text-xl font-bold text-white tabular-nums">{val}</div>
          </div>
        ))}
      </div>

      {realEvents.length === 0 ? (
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-8 text-center text-xs text-slate-400">
          Aún no hay eventos reales cargados para construir gráficos estadísticos.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
            <h2 className="mb-2 text-xs font-semibold text-slate-200">
              Frecuencia de eventos (
              {periodMode === 'day'
                ? 'por día'
                : periodMode === 'week'
                ? 'por semana'
                : periodMode === 'month'
                ? 'por mes'
                : 'por año'}
              )
            </h2>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={timeSeries}>
                  <CartesianGrid stroke="#1e324e" strokeDasharray="3 3" />
                  <XAxis dataKey="period" tick={{ fill: '#94a3b8', fontSize: 10 }} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0c1728',
                      borderColor: '#243b5c',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" name="Eventos" fill="#38bdf8" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
            <h2 className="mb-2 text-xs font-semibold text-slate-200">
              Distribución por provincia o zona geográfica
            </h2>
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={provinceCounts} layout="vertical" margin={{ left: 8, right: 12 }}>
                  <CartesianGrid stroke="#1e324e" strokeDasharray="3 3" />
                  <XAxis type="number" tick={{ fill: '#94a3b8', fontSize: 10 }} allowDecimals={false} />
                  <YAxis
                    type="category"
                    dataKey="province"
                    width={165}
                    tick={{ fill: '#cbd5e1', fontSize: 10 }}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0c1728',
                      borderColor: '#243b5c',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" name="Eventos" fill="#22c55e" radius={[0, 3, 3, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
            <h2 className="mb-2 text-xs font-semibold text-slate-200">
              Distribución de magnitudes (valores publicados sin conversión)
            </h2>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={magBins}>
                  <CartesianGrid stroke="#1e324e" strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0c1728',
                      borderColor: '#243b5c',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" name="Eventos" fill="#ef4444" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3">
            <h2 className="mb-2 text-xs font-semibold text-slate-200">
              Distribución de profundidades hipocentrales
            </h2>
            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={depthBins}>
                  <CartesianGrid stroke="#1e324e" strokeDasharray="3 3" />
                  <XAxis dataKey="label" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 10 }} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0c1728',
                      borderColor: '#243b5c',
                      color: '#f8fafc',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" name="Eventos" fill="#eab308" radius={[3, 3, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Real-data Province Seismic Summary Table */}
      {provinceCounts.length > 0 && (
        <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-4">
          <h2 className="mb-3 text-sm font-bold text-white">
            Resumen de Actividad Sísmica por Provincia y Zona en Panamá (Catálogo Real)
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#1e324e] bg-[#081220] text-[11px] text-slate-400">
                  <th className="px-3 py-2">Provincia / Comarca / Región</th>
                  <th className="px-3 py-2 text-right">Eventos registrados</th>
                  <th className="px-3 py-2 text-right">Magnitud máxima (Mw/ML)</th>
                  <th className="px-3 py-2 text-right">Profundidad media</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172840]">
                {realEvents
                  .reduce<Array<{ province: string; count: number; maxMag: number | null; sumDepth: number; depthCount: number }>>((acc, ev) => {
                    let found = acc.find((x) => x.province === ev.province);
                    if (!found) {
                      found = { province: ev.province, count: 0, maxMag: null, sumDepth: 0, depthCount: 0 };
                      acc.push(found);
                    }
                    found.count++;
                    if (ev.magnitude !== null && (found.maxMag === null || ev.magnitude > found.maxMag)) {
                      found.maxMag = ev.magnitude;
                    }
                    if (ev.depthKm !== null && Number.isFinite(ev.depthKm)) {
                      found.sumDepth += ev.depthKm;
                      found.depthCount++;
                    }
                    return acc;
                  }, [])
                  .sort((a, b) => b.count - a.count)
                  .map((row) => (
                    <tr key={row.province} className="hover:bg-[#112038]">
                      <td className="px-3 py-2 font-medium text-slate-100">{row.province}</td>
                      <td className="px-3 py-2 text-right font-mono text-sky-300 tabular-nums">{row.count}</td>
                      <td className="px-3 py-2 text-right font-mono text-red-400 tabular-nums">
                        {row.maxMag !== null ? row.maxMag.toFixed(1) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-slate-300 tabular-nums">
                        {row.depthCount ? `${(row.sumDepth / row.depthCount).toFixed(1)} km` : '—'}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
