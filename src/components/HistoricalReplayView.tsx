import { useEffect, useMemo, useState } from 'react';
import { History, Pause, Play, RotateCcw } from 'lucide-react';
import { HISTORICAL_PANAMA_EVENTS } from '../data/historicalEvents';
import { formatMagnitude } from '../lib/magnitudeFormat';
import { formatPanamaDateTime } from '../lib/timePanama';
import { computeEventWaveLifecycle, computeWaveSnapshot } from '../lib/wavePropagation';
import type { AppSettings, SeismicEvent, SeismicStation } from '../types/seismic';
import { PanamaMap } from './PanamaMap';

interface HistoricalReplayViewProps {
  stations: SeismicStation[];
  settings: AppSettings;
}

export function HistoricalReplayView({ stations, settings }: HistoricalReplayViewProps) {
  const [selected, setSelected] = useState<SeismicEvent>(HISTORICAL_PANAMA_EVENTS[0]);
  const [revisionIdx, setRevisionIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    setRevisionIdx(0);
    setPlaying(false);
    setElapsedSec(0);
  }, [selected.internalId]);

  const activeRevision = selected.revisions[revisionIdx] || selected.revisions[0];
  const displayedEvent: SeismicEvent = activeRevision
    ? {
        ...selected,
        latitude: activeRevision.latitude,
        longitude: activeRevision.longitude,
        depthKm: activeRevision.depthKm,
        magnitude: activeRevision.magnitude,
        magnitudeType: activeRevision.magnitudeType,
        status: activeRevision.status,
      }
    : selected;

  const historicalEndSec = useMemo(
    () =>
      computeEventWaveLifecycle({
        epicenterLat: displayedEvent.latitude,
        epicenterLon: displayedEvent.longitude,
        depthKm: displayedEvent.depthKm ?? 10,
        stations,
        vpKmS: settings.vpKmS,
        vsKmS: settings.vsKmS,
        magnitude: displayedEvent.magnitude,
        elapsedSec: 0,
      }).eventEndSec,
    [
      displayedEvent.latitude,
      displayedEvent.longitude,
      displayedEvent.depthKm,
      displayedEvent.magnitude,
      stations,
      settings.vpKmS,
      settings.vsKmS,
    ]
  );

  useEffect(() => {
    if (!playing || !Number.isFinite(historicalEndSec) || historicalEndSec <= 0) return;
    let lastTick = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const dtSec = Math.min(0.5, (now - lastTick) / 1000);
      lastTick = now;
      setElapsedSec((prev) => {
        const next = Number((prev + dtSec * settings.waveSpeedMultiplier).toFixed(2));
        return next >= historicalEndSec ? historicalEndSec : next;
      });
    }, 100);
    return () => window.clearInterval(id);
  }, [playing, settings.waveSpeedMultiplier, historicalEndSec]);

  useEffect(() => {
    if (playing && Number.isFinite(historicalEndSec) && historicalEndSec > 0 && elapsedSec >= historicalEndSec) {
      setPlaying(false);
    }
  }, [playing, elapsedSec, historicalEndSec]);

  const depthForWave = activeRevision?.depthKm ?? selected.depthKm ?? 10;
  const waveSnap = useMemo(
    () => computeWaveSnapshot(elapsedSec, settings.vpKmS, settings.vsKmS, depthForWave),
    [elapsedSec, settings.vpKmS, settings.vsKmS, depthForWave]
  );

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-white">Reproducción de Eventos Históricos de Panamá</h1>
          <p className="text-xs text-slate-400">
            Consulta y visualización de sismos históricos relevantes documentados. No se inventan fases ni cronologías sintéticas para completar datos faltantes.
          </p>
        </div>
        <div className="rounded border border-sky-500/40 bg-sky-500/10 px-3 py-1 text-xs font-semibold text-sky-300">
          Modo Histórico (Diferenciado de eventos actuales)
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
        {/* Historical Events List */}
        <div className="space-y-2 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 lg:col-span-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <History className="h-4 w-4 text-sky-400" />
            <span>Eventos Históricos Documentados ({HISTORICAL_PANAMA_EVENTS.length})</span>
          </div>
          <div className="space-y-2">
            {HISTORICAL_PANAMA_EVENTS.map((ev) => {
              const active = selected.internalId === ev.internalId;
              return (
                <button
                  key={ev.internalId}
                  type="button"
                  onClick={() => setSelected(ev)}
                  className={`w-full rounded-md border p-2.5 text-left text-xs transition-colors ${
                    active
                      ? 'border-sky-500/60 bg-[#162b49]'
                      : 'border-[#1a2c47] bg-[#081220] hover:border-[#2c4a73]'
                  }`}
                >
                  <div className="flex items-baseline justify-between">
                    <span className="font-mono font-bold text-rose-400">
                      {formatMagnitude(ev.magnitude, ev.magnitudeType)}
                    </span>
                    <span className="font-mono text-[10px] text-slate-400">
                      {ev.originTimeUtc.slice(0, 10)}
                    </span>
                  </div>
                  <div className="mt-0.5 font-semibold text-slate-100">{ev.region}</div>
                  <div className="mt-1 text-[11px] text-slate-400">{ev.historicalNotes}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Map & Revision Timeline */}
        <div className="space-y-3 lg:col-span-8">
          <PanamaMap
            events={[displayedEvent]}
            stations={stations}
            selectedEvent={displayedEvent}
            selectedStation={null}
            onSelectEvent={() => {}}
            onSelectStation={() => {}}
            layers={settings.mapLayers}
            onToggleLayer={() => {}}
            mapStyle={settings.mapStyle}
            borderTheme={settings.borderTheme}
            waveState={waveSnap}
            wavePlaying={playing}
            vpKmS={settings.vpKmS}
            vsKmS={settings.vsKmS}
            colors={settings.colors}
            heightClass="h-[390px]"
          />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                className="flex items-center gap-1 rounded bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-500"
              >
                {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                <span>{playing ? 'Pausar ondas' : 'Reproducir propagación'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setElapsedSec(0);
                }}
                className="flex items-center gap-1 rounded border border-[#243b5c] bg-[#101e33] px-2.5 py-1.5 text-slate-200 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reiniciar</span>
              </button>
            </div>
            <div className="font-mono text-[11px] text-slate-300 tabular-nums">
              t = {elapsedSec.toFixed(1)}s · Onda P: {waveSnap.pRadiusKm.toFixed(1)} km · Onda S:{' '}
              {waveSnap.sRadiusKm.toFixed(1)} km
            </div>
          </div>

          <div className="rounded-lg border border-[#1e324e] bg-[#0c1728] p-3 text-xs">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-semibold text-white">
                Secuencia Histórica Documentada ({selected.revisions.length} revisión/es)
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                Hora Nacional Panamá: {formatPanamaDateTime(selected.originTimeUtc)}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {selected.revisions.map((rev, idx) => (
                <button
                  key={rev.version}
                  type="button"
                  onClick={() => setRevisionIdx(idx)}
                  className={`rounded border px-3 py-1.5 text-left text-[11px] ${
                    revisionIdx === idx
                      ? 'border-sky-500 bg-sky-500/15 text-white'
                      : 'border-[#1e324e] bg-[#081220] text-slate-300'
                  }`}
                >
                  <div className="font-semibold">
                    v{rev.version} · {rev.source}
                  </div>
                  <div className="text-[10px] text-slate-400">
                    {formatMagnitude(rev.magnitude, rev.magnitudeType)} · Prof {rev.depthKm} km · {rev.notes}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
