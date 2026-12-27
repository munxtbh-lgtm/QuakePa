import type { PanamaProvinceArrivalLiveState, ProvinceWaveArrivalStatus } from '../lib/provinceWaveArrival';

interface ProvinceWaveArrivalsCardProps {
  arrivalState: PanamaProvinceArrivalLiveState;
  isPropagating: boolean;
  compact?: boolean;
  onExpandTab?: () => void;
}

function formatArrivalReadout(item: ProvinceWaveArrivalStatus, isPropagating: boolean) {
  if (isPropagating) {
    if (item.sReached) {
      return {
        primary: `Llegó (${item.sArrivalSec.toFixed(1)} s)`,
        secondary: `P ${item.pArrivalSec.toFixed(1)} s`,
        toneClass: 'text-emerald-400',
      };
    }
    return {
      primary: `en ${item.sRemainingSec.toFixed(1)} s`,
      secondary: `S total ${item.sArrivalSec.toFixed(1)} s`,
      toneClass: 'text-rose-300',
    };
  }
  return {
    primary: `S: ${item.sArrivalSec.toFixed(1)} s`,
    secondary: `P: ${item.pArrivalSec.toFixed(1)} s`,
    toneClass: 'text-rose-300',
  };
}

export function ProvinceWaveArrivalsCard({
  arrivalState,
  isPropagating,
  compact = false,
  onExpandTab,
}: ProvinceWaveArrivalsCardProps) {
  const cityReadout = formatArrivalReadout(arrivalState.panamaCity, isPropagating);

  return (
    <div
      data-testid="province-s-arrivals-card"
      className="space-y-1.5 rounded-md border border-[#1a2c47] bg-[#081220]/85 p-2 text-[10.5px]"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-100">
          Llegada Onda S · Cd. Panamá y Provincias
        </span>
        {onExpandTab ? (
          <button
            type="button"
            onClick={onExpandTab}
            className="shrink-0 text-[10px] text-sky-400 hover:underline"
          >
            Detalle completo →
          </button>
        ) : (
          <span className="shrink-0 text-[9.5px] text-slate-400">
            Al límite · Epicentro: cabecera
          </span>
        )}
      </div>

      {/* Dedicated Ciudad de Panamá arrival row */}
      <div
        data-testid="panama-city-s-arrival"
        className="flex items-center justify-between gap-2 rounded border border-sky-500/25 bg-[#0c1b30] px-2 py-1.5"
      >
        <div className="min-w-0">
          <div className="truncate font-semibold text-white">Ciudad de Panamá</div>
          <div className="truncate font-mono text-[9.5px] text-slate-400 tabular-nums">
            Ciudad capital · {arrivalState.panamaCity.epicentralDistanceKm.toFixed(1)} km
          </div>
        </div>
        <div className="shrink-0 text-right font-mono tabular-nums">
          <div className={`text-[11px] font-bold ${cityReadout.toneClass}`}>{cityReadout.primary}</div>
          <div className="text-[9.5px] text-slate-400">{cityReadout.secondary}</div>
        </div>
      </div>

      {/* All provinces & comarcas: boundary distance (outside) or provincial cabecera (epicenter province) */}
      <div
        data-testid="province-s-arrivals-list"
        className={`divide-y divide-[#13233b] rounded border border-[#14253d] bg-[#07101d] ${
          compact ? 'max-h-44 overflow-y-auto' : 'max-h-72 overflow-y-auto'
        }`}
      >
        {arrivalState.provinces.map((item) => {
          const readout = formatArrivalReadout(item, isPropagating);
          return (
            <div
              key={item.id}
              data-province-row={item.province}
              data-reference-mode={item.referenceMode}
              className="flex items-center justify-between gap-2 px-2 py-1.5"
            >
              <div className="min-w-0">
                <div
                  className={`truncate font-medium ${
                    item.isEpicenterProvince ? 'text-amber-200' : 'text-slate-200'
                  }`}
                >
                  {item.province}
                </div>
                <div className="truncate font-mono text-[9.5px] tabular-nums">
                  <span
                    className={
                      item.isEpicenterProvince ? 'font-semibold text-amber-300' : 'text-slate-400'
                    }
                  >
                    {item.referenceLabel}
                  </span>
                  <span className="text-slate-500"> · </span>
                  <span className="text-slate-400">{item.epicentralDistanceKm.toFixed(1)} km</span>
                </div>
              </div>
              <div className="shrink-0 text-right font-mono tabular-nums">
                <div className={`text-[10.5px] font-bold ${readout.toneClass}`}>{readout.primary}</div>
                <div className="text-[9px] text-slate-500">{readout.secondary}</div>
              </div>
            </div>
          );
        })}
      </div>

      {compact && (
        <div className="text-[9.5px] text-slate-400">
          Frontera más cercana para cada provincia · Cabecera en la provincia del epicentro.
        </div>
      )}
    </div>
  );
}
