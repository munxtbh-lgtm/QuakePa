import { useEffect } from 'react';
import { Award, Code2, ShieldCheck, Users, Waves, X } from 'lucide-react';

export const QUAKEPA_AUTHOR = {
  name: 'Isaac Vigil',
  email: 'vigilisaac837@gmail.com',
  signature: 'QP-AUTH-ISAAC-VIGIL-PANAMA-2026',
  project: 'QuakePa — Sistema de Monitoreo Sísmico de Panamá',
} as const;

export const QUAKESTUDIO_GROUP = {
  name: 'QuakeStudio',
  githubHandle: 'QuakeStudio',
  members: ['Isaac Vigil', 'Heynner Mitra'] as const,
  vision:
    'Actualmente enfocados en QuakePa, con planes futuros de desarrollar proyectos de monitoreo sísmico para Centroamérica y potencialmente países de Sudamérica.',
} as const;

export const QUAKEPA_COLLABORATORS = [
  {
    name: 'Heynner Mitra',
    role: 'Co-integrante de QuakeStudio',
    country: 'Panamá',
    contributions:
      'Parte del equipo fundador de QuakeStudio; ideas operativas, pruebas y mejoras como el ocultamiento de estaciones ruidosas.',
  },
  {
    name: 'Capp',
    role: 'Colaborador',
    country: 'Comunidad sísmica',
    contributions:
      'Aporte de la sugerencia y código de referencia en paquete .zip que ayudaron a fortalecer la detección y confiabilidad de QuakePa.',
  },
] as const;

interface AuthorEasterEggModalProps {
  open: boolean;
  onClose: () => void;
  unlockTrigger: string;
}

export function AuthorEasterEggModal({
  open,
  onClose,
  unlockTrigger,
}: AuthorEasterEggModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Créditos de autoría original de QuakePa"
      className="fixed inset-0 z-[1400] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-xl border border-sky-500/45 bg-gradient-to-b from-[#0b192e] to-[#060d18] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[#1e324e] bg-[#081323] px-4 py-3">
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-sky-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-sky-300">
              Autoría y Créditos Originales
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar créditos"
            className="rounded p-1 text-slate-400 hover:bg-[#14253e] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-5 text-xs">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/Picsart_26-12-17_02-03-54-023_69846965.png"
              alt="Logo oficial QuakePa"
              className="h-12 w-12 rounded-lg border border-sky-500/40 object-cover shadow-md"
            />
            <div>
              <h2 className="text-base font-extrabold text-white">QuakePa</h2>
              <p className="text-[11px] text-slate-300">
                Monitoreo Sísmico en Tiempo Real · República de Panamá
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-sky-500/35 bg-[#081426] p-3.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-sky-400">
              Creador, Ideación y Autor Original
            </div>
            <div className="mt-1 flex items-center justify-between gap-2">
              <span className="text-lg font-extrabold tracking-tight text-white">
                {QUAKEPA_AUTHOR.name}
              </span>
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                <ShieldCheck className="h-3 w-3" />
                Autor Verificado
              </span>
            </div>
            <div className="mt-1 font-mono text-[11px] text-slate-300">
              {QUAKEPA_AUTHOR.email} · Panamá
            </div>
          </div>

          <div className="space-y-1.5 rounded-lg border border-indigo-500/35 bg-indigo-950/20 p-3 text-[11px] text-slate-200">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-indigo-300">
                <Users className="h-3.5 w-3.5" />
                <span>Estudio / Grupo</span>
              </div>
              <span className="inline-flex items-center gap-1 rounded border border-indigo-400/35 bg-indigo-500/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-200">
                <Code2 className="h-3 w-3" />
                GitHub: {QUAKESTUDIO_GROUP.githubHandle}
              </span>
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="text-sm font-extrabold text-white">{QUAKESTUDIO_GROUP.name}</span>
              <span className="text-[11px] text-slate-300">
                {QUAKESTUDIO_GROUP.members.join(' y ')}
              </span>
            </div>
            <p className="text-[11px] leading-snug text-slate-300">{QUAKESTUDIO_GROUP.vision}</p>
          </div>

          <div className="space-y-2 rounded-lg border border-amber-500/30 bg-amber-950/15 p-3 text-[11px] text-slate-200">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              Colaboradores y Aportes
            </div>
            {QUAKEPA_COLLABORATORS.map((col) => (
              <div
                key={col.name}
                className="flex flex-col gap-0.5 border-t border-amber-500/20 pt-2 first:border-t-0 first:pt-0"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-bold text-white">{col.name}</span>
                  <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                    {col.role} · {col.country}
                  </span>
                </div>
                <p className="text-[11px] leading-snug text-slate-300">{col.contributions}</p>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 rounded-lg border border-[#1e324e] bg-[#07101e] p-3 text-[11px] text-slate-300">
            <div className="flex items-center gap-1.5 font-semibold text-slate-100">
              <Waves className="h-3.5 w-3.5 text-sky-400" />
              <span>Arquitectura Original Protegida</span>
            </div>
            <p className="leading-relaxed text-slate-300">
              Concepto, diseño operativo, motor multi-estación STA/LTA en tiempo real, relocalización progresiva sobre estaciones reales, ShakeMap MMI regional y sistema de alertas de voz de QuakePa creados por{' '}
              <strong className="text-white">{QUAKEPA_AUTHOR.name}</strong> ({QUAKESTUDIO_GROUP.name}).
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1e324e] pt-2.5 font-mono text-[10px] text-slate-400">
            <span>Firma: {QUAKEPA_AUTHOR.signature}</span>
            <span className="text-sky-400">{unlockTrigger}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
