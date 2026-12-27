import { AlertTriangle, MapPin, ShieldAlert, X } from 'lucide-react';

interface ShakingExpectedAlertProps {
  userProvince?: string;
  userCabecera?: string;
  userSRemainingSec?: number | null;
  userMmiRoman?: string;
  userMmiColor?: string;
  userMmiLevel?: string;
  userDistKm?: number;
  eventProvince?: string;
  province?: string;
  cabecera?: string;
  magnitude: number | null;
  mmiRoman?: string;
  mmiColor?: string;
  mmiLevel?: string;
  sEtaSec?: number | null;
  isSimulated?: boolean;
  onDismiss: () => void;
}

export function ShakingExpectedAlert({
  userProvince,
  userCabecera,
  userSRemainingSec,
  userMmiRoman,
  userMmiColor,
  userDistKm,
  province,
  cabecera,
  mmiRoman = 'V',
  mmiColor = '#eab308',
  sEtaSec,
  isSimulated,
  onDismiss,
}: ShakingExpectedAlertProps) {
  const displayProvince = userProvince || province || 'Panamá';
  const displayCabecera = userCabecera || cabecera || 'Ciudad de Panamá';
  const remainingSec =
    userSRemainingSec !== undefined && userSRemainingSec !== null
      ? userSRemainingSec
      : (sEtaSec ?? 0);
  const displayRoman = userMmiRoman || mmiRoman;
  const displayColor = userMmiColor || mmiColor;

  return (
    <div
      role="alert"
      aria-live="assertive"
      className="pointer-events-auto absolute right-2.5 bottom-10 z-[800] max-h-[calc(100%-56px)] w-[270px] max-w-[calc(100%-20px)] overflow-y-auto rounded-lg border-2 border-rose-500/80 bg-[#14040c]/95 p-2.5 shadow-xl backdrop-blur-md"
    >
      <div className="flex items-start justify-between gap-1.5">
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
                className="rounded px-1.5 py-0.2 font-mono text-[9.5px] font-bold"
                style={{
                  backgroundColor: displayColor,
                  color: ['VII', 'VIII', 'IX', 'X', 'XI', 'XII'].includes(displayRoman)
                    ? '#ffffff'
                    : '#0f172a',
                }}
              >
                MMI {displayRoman}
              </span>
            </div>

            {/* User Location & Distance to Epicenter */}
            <div className="flex items-center gap-1 text-[11px] font-semibold text-white">
              <MapPin className="h-3 w-3 text-amber-400 shrink-0" />
              <span>{displayProvince}</span>
              <span className="text-slate-400">·</span>
              <span className="text-amber-200">{displayCabecera}</span>
            </div>

            {userDistKm !== undefined && (
              <div className="font-mono text-[10px] font-semibold text-slate-300 tabular-nums">
                {userDistKm.toFixed(0)} km del epicentro
              </div>
            )}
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

      <div className="mt-1.5 flex items-center gap-1.5 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-1">
        <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-300" />
        <div className="text-[10.5px] font-bold tracking-tight text-amber-200">
          ¡Agáchate, cúbrete y sujétate!
        </div>
      </div>

      {/* Inline countdown: Tiempo restante + bold white number with small 's' */}
      <div className="mt-1.5 flex items-center justify-between text-[10.5px]">
        <span className="font-medium text-slate-300">Tiempo restante</span>
        <span className="font-mono text-sm leading-none font-bold text-white tabular-nums">
          {remainingSec > 0 ? (
            <>
              {remainingSec.toFixed(0)}
              <span className="ml-0.5 text-[10px] font-bold text-white">s</span>
            </>
          ) : (
            <>
              0<span className="ml-0.5 text-[10px] font-bold text-white">s</span>
            </>
          )}
        </span>
      </div>
    </div>
  );
}
