import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

interface ShakingExpectedAlertProps {
  province: string;
  magnitude: number | null;
  mmiRoman: string;
  mmiColor: string;
  mmiLevel: string;
  sEtaSec?: number | null;
  isSimulated?: boolean;
  onDismiss: () => void;
}

export function ShakingExpectedAlert({
  province,
  magnitude,
  mmiRoman,
  mmiColor,
  mmiLevel,
  sEtaSec,
  isSimulated,
  onDismiss,
}: ShakingExpectedAlertProps) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className="pointer-events-auto absolute right-2.5 bottom-10 z-[800] max-h-[calc(100%-56px)] w-[285px] max-w-[calc(100%-20px)] overflow-y-auto rounded-lg border-2 border-rose-500/80 bg-[#1a0912]/95 p-2.5 shadow-2xl backdrop-blur-md"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-rose-500/20 text-rose-400">
            <AlertTriangle className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-extrabold tracking-wide text-rose-300 uppercase">
                {isSimulated ? '[SIM] Sacudida Esperada' : 'Sacudida Esperada'}
              </span>
              <span
                className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold"
                style={{
                  backgroundColor: mmiColor,
                  color: ['VII', 'VIII', 'IX', 'X+'].includes(mmiRoman) ? '#ffffff' : '#0f172a',
                }}
              >
                MMI {mmiRoman}
              </span>
            </div>
            <div className="text-[11px] text-slate-300">
              {province} · M {magnitude !== null ? magnitude.toFixed(1) : '—'} ({mmiLevel})
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Cerrar alerta de sacudida esperada"
          className="rounded p-0.5 text-slate-400 hover:bg-rose-500/20 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-2 flex items-center gap-2 rounded-md border border-amber-400/50 bg-amber-500/15 px-2.5 py-1.5">
        <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300" />
        <div className="text-xs font-extrabold tracking-tight text-amber-200">
          ¡Agáchate, cúbrete y sujétate!
        </div>
      </div>

      {sEtaSec !== undefined && sEtaSec !== null && (
        <div className="mt-1.5 flex items-center justify-between font-mono text-[10px] text-rose-200 tabular-nums">
          <span>
            {sEtaSec > 0
              ? `Arribo estimado Onda S: ${sEtaSec.toFixed(0)} s`
              : 'Onda S en progreso — mantente protegido'}
          </span>
        </div>
      )}
    </div>
  );
}
