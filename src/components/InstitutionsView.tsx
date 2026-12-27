import { useMemo, useState } from 'react';
import {
  Building2,
  ExternalLink,
  MapPin,
  Search,
  AlertTriangle,
  Clock,
  Layers,
} from 'lucide-react';
import type { SeismicEvent } from '../types/seismic';
import {
  groupInstitutionalBulletins,
  isInstitutionalBulletinPreliminary,
} from '../lib/institutionGroups';
import { formatPanamaDateTime } from '../lib/timePanama';

interface InstitutionsViewProps {
  events: SeismicEvent[];
  selectedEventId: string | null;
  onSelectEvent: (eventId: string) => void;
}

type BulletinStatusFilter = 'Todos' | 'Preliminar' | 'Revisado';

function sourceBadgeStyle(source: string): string {
  const upper = source.toUpperCase();
  if (upper.includes('IGC')) {
    return 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300';
  }
  if (upper.includes('USGS')) {
    return 'border-sky-500/45 bg-sky-500/15 text-sky-300';
  }
  if (upper.includes('GEOFON')) {
    return 'border-indigo-500/45 bg-indigo-500/15 text-indigo-300';
  }
  if (upper.includes('EMSC')) {
    return 'border-amber-500/45 bg-amber-500/15 text-amber-300';
  }
  return 'border-slate-500/45 bg-slate-500/15 text-slate-300';
}

function magColor(mag: number | null): string {
  if (mag === null) return 'text-slate-300';
  if (mag >= 5.5) return 'text-rose-400';
  if (mag >= 4.5) return 'text-orange-400';
  if (mag >= 3.5) return 'text-amber-300';
  return 'text-sky-300';
}

export function InstitutionsView({
  events,
  selectedEventId,
  onSelectEvent,
}: InstitutionsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [sourceFilter, setSourceFilter] = useState<string>('Todas');
  const [statusFilter, setStatusFilter] = useState<BulletinStatusFilter>('Todos');

  const allGroups = useMemo(() => groupInstitutionalBulletins(events), [events]);

  const availableSources = useMemo(() => {
    const set = new Set<string>();
    for (const grp of allGroups) {
      for (const s of grp.sourceNames) set.add(s);
    }
    return Array.from(set).sort();
  }, [allGroups]);

  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allGroups
      .map((grp) => {
        const visibleBulletins = grp.bulletins.filter((b) => {
          if (sourceFilter !== 'Todas' && b.source !== sourceFilter) {
            return false;
          }
          const isPrelim = isInstitutionalBulletinPreliminary(b);
          if (statusFilter === 'Preliminar' && !isPrelim) return false;
          if (statusFilter === 'Revisado' && isPrelim) return false;
          if (!q) return true;
          return (
            grp.province.toLowerCase().includes(q) ||
            grp.region.toLowerCase().includes(q) ||
            b.source.toLowerCase().includes(q) ||
            (b.externalId || '').toLowerCase().includes(q) ||
            (b.region || '').toLowerCase().includes(q) ||
            (b.rawStatus || '').toLowerCase().includes(q)
          );
        });
        return {
          ...grp,
          bulletins: visibleBulletins,
        };
      })
      .filter((grp) => grp.bulletins.length > 0);
  }, [allGroups, searchQuery, sourceFilter, statusFilter]);

  const { totalBulletins, prelimCount, reviewedCount } = useMemo(() => {
    let total = 0;
    let prelim = 0;
    let reviewed = 0;
    for (const grp of filteredGroups) {
      for (const b of grp.bulletins) {
        total++;
        if (isInstitutionalBulletinPreliminary(b)) prelim++;
        else reviewed++;
      }
    }
    return { totalBulletins: total, prelimCount: prelim, reviewedCount: reviewed };
  }, [filteredGroups]);

  return (
    <div className="space-y-3 p-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1e324e] bg-[#0b1526] p-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-md border border-sky-500/40 bg-sky-500/15 text-sky-300">
            <Building2 className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-white">Publicaciones por Instituciones</h2>
            <p className="text-[11px] text-slate-400">
              Boletines preliminares y revisados (IGC, USGS, GEOFON, EMSC) separados del Centro de Operaciones. Cada grupo entre líneas corresponde al mismo sismo.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          <div className="rounded border border-[#1e324e] bg-[#07101e] px-2.5 py-1 text-slate-200">
            Grupos: <span className="font-bold text-sky-300">{filteredGroups.length}</span>
          </div>
          <div className="rounded border border-[#1e324e] bg-[#07101e] px-2.5 py-1 text-slate-200">
            Boletines: <span className="font-bold text-white">{totalBulletins}</span>
          </div>
          <div className="rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-amber-200">
            Preliminares: <span className="font-bold text-amber-300">{prelimCount}</span>
          </div>
          <div className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-emerald-200">
            Revisados: <span className="font-bold text-emerald-300">{reviewedCount}</span>
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#1e324e] bg-[#0a1322] p-2.5 text-xs">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por provincia, región, agencia o ID…"
            aria-label="Buscar publicaciones institucionales"
            className="w-full rounded border border-[#1e324e] bg-[#07101e] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
          />
        </div>
        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          aria-label="Filtrar por institución"
          className="rounded border border-[#1e324e] bg-[#07101e] px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
        >
          <option value="Todas">Todas las instituciones</option>
          {availableSources.map((src) => (
            <option key={src} value={src}>
              {src}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as BulletinStatusFilter)}
          aria-label="Filtrar por estado de boletín"
          className="rounded border border-[#1e324e] bg-[#07101e] px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
        >
          <option value="Todos">Todos (Preliminares y Revisados)</option>
          <option value="Preliminar">Solo Preliminares</option>
          <option value="Revisado">Solo Revisados</option>
        </select>
      </div>

      {/* Grouped feed separated by crisp horizontal divider lines */}
      <div className="rounded-lg border border-[#1e324e] bg-[#0a1322]">
        {filteredGroups.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            No hay publicaciones institucionales que coincidan con el filtro actual.
          </div>
        ) : (
          <div className="divide-y-2 divide-sky-500/45">
            {filteredGroups.map((group, groupIdx) => (
              <section
                key={group.groupId}
                aria-label={`Grupo sísmico ${groupIdx + 1}: ${group.region}`}
                className="p-3 transition-colors hover:bg-[#0d192d]/60"
              >
                {/* Group heading */}
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-sky-300">
                      Grupo #{filteredGroups.length - groupIdx}
                    </span>
                    <span className="flex items-center gap-1 text-xs font-semibold text-white">
                      <MapPin className="h-3.5 w-3.5 text-sky-400" />
                      {group.province}
                      {group.region && group.region !== group.province ? ` · ${group.region}` : ''}
                    </span>
                    <span className="flex items-center gap-1 font-mono text-[11px] text-slate-400">
                      <Clock className="h-3 w-3" />
                      {formatPanamaDateTime(group.anchorOriginTimeUtc)}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="flex items-center gap-1 font-mono text-slate-300">
                      <Layers className="h-3 w-3 text-slate-400" />
                      {group.bulletins.length}{' '}
                      {group.bulletins.length === 1 ? 'boletín' : 'boletines'}
                    </span>
                    {group.hasRevisionSpread && group.magnitudeSpread !== null && (
                      <span
                        className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300"
                        title="Diferencia de magnitud entre las instituciones que publicaron este mismo sismo"
                      >
                        <AlertTriangle className="h-3 w-3" />
                        ΔM {group.magnitudeSpread.toFixed(2)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Bulletins for the same earthquake */}
                <div className="space-y-1.5 pl-1">
                  {group.bulletins.map((ev) => {
                    const isSelected = selectedEventId === ev.internalId;
                    const isPrelim = isInstitutionalBulletinPreliminary(ev);
                    const hasMultipleRevisions = ev.revisions && ev.revisions.length > 1;
                    return (
                      <div
                        key={ev.internalId}
                        onClick={() => onSelectEvent(ev.internalId)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onSelectEvent(ev.internalId);
                          }
                        }}
                        className={`rounded border px-2.5 py-2 text-xs transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-sky-400 bg-sky-950/35'
                            : 'border-[#1e324e] bg-[#07101e] hover:border-sky-500/50 hover:bg-[#0d1a2f]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${sourceBadgeStyle(
                                ev.source
                              )}`}
                            >
                              {ev.source}
                            </span>
                            <span
                              className={`font-mono text-sm font-extrabold tabular-nums ${magColor(
                                ev.magnitude
                              )}`}
                            >
                              {ev.magnitude !== null ? ev.magnitude.toFixed(1) : 'N/D'}{' '}
                              <span className="text-[10px] font-normal text-slate-400">
                                {ev.magnitudeType !== 'desconocido' ? ev.magnitudeType : 'M'}
                              </span>
                            </span>
                            <span className="font-mono text-[11px] text-slate-300 tabular-nums">
                              {ev.depthKm !== null ? `${ev.depthKm.toFixed(1)} km` : 'Prof. N/D'}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                              {ev.latitude.toFixed(3)}°, {ev.longitude.toFixed(3)}°
                            </span>
                            <span className="truncate text-[11px] text-slate-300">
                              {ev.region || ev.province}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                            <span className="text-slate-400">
                              OT: {formatPanamaDateTime(ev.originTimeUtc)}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 font-semibold ${
                                isPrelim
                                  ? 'border-amber-500/35 bg-amber-500/10 text-amber-300'
                                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                              }`}
                            >
                              {isPrelim ? 'Preliminar' : 'Revisado'}
                            </span>
                            {ev.officialUrl && (
                              <a
                                href={ev.officialUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1 rounded border border-[#1e324e] px-1.5 py-0.5 text-sky-300 hover:border-sky-400 hover:text-sky-200"
                                title="Abrir boletín oficial"
                              >
                                <ExternalLink className="h-3 w-3" />
                                Fuente
                              </a>
                            )}
                          </div>
                        </div>

                        {hasMultipleRevisions && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-[#162742] pt-1.5 font-mono text-[10px] text-slate-400">
                            <span className="text-slate-500">Historial:</span>
                            {ev.revisions.map((rev) => {
                              const revIsPrelim =
                                rev.status.toLowerCase().includes('preliminar') ||
                                (rev.notes || '').toLowerCase().includes('automatic') ||
                                (rev.notes || '').toLowerCase().includes('prelim') ||
                                (rev.notes || '').toLowerCase().includes('(ae)');
                              return (
                                <span
                                  key={`${ev.internalId}-rev-${rev.version}`}
                                  className={`rounded border px-1.5 py-0.5 ${
                                    revIsPrelim
                                      ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                                      : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                                  }`}
                                >
                                  v{rev.version} {revIsPrelim ? 'Prelim.' : 'Rev.'} ·{' '}
                                  {rev.magnitude !== null ? `M${rev.magnitude.toFixed(1)}` : 'N/D'} ·{' '}
                                  {rev.depthKm !== null ? `${rev.depthKm.toFixed(0)} km` : 'Prof. N/D'}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
