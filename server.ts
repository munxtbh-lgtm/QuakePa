import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getVerifiedIscSounds, PANAMA_NETWORK_REGISTRY } from './server/panamaData.ts';
import { SeismicBackendService } from './server/seismicService.ts';
import { getAvailableGeminiVoices, synthesizeSpanishAnnouncement } from './server/ttsService.ts';
import { getOfficialGlobalConfigBundle } from './src/lib/globalConfig.ts';
import { validateStaLtaThreshold } from './src/lib/seismicProcessing.ts';
import type { DetectionResult, PhasePick, SeismicEvent } from './src/types/seismic.ts';

const PORT = Number(process.env.PORT || 3000);
const seismicService = new SeismicBackendService();

let latestEvents: SeismicEvent[] = seismicService.rebuildCatalogNow();
let latestDetections: DetectionResult[] = [];
let latestPicks: PhasePick[] = [];
let lastPollUtc: string | null = null;
let inFlightPollPromise: Promise<SeismicEvent[]> | null = null;
let inFlightRecovery = false;
const sseClients = new Set<express.Response>();

function mergeUniqueById<T extends { id: string }>(
  incoming: T[],
  existing: T[],
  limit: number
): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const item of [...incoming, ...existing]) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
    if (merged.length >= limit) break;
  }
  return merged;
}

function broadcastSse(event: string, payload: unknown): void {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
      const flushable = res as express.Response & { flush?: () => void };
      if (typeof flushable.flush === 'function') {
        flushable.flush();
      }
    } catch {
      sseClients.delete(res);
    }
  }
}

async function runPollCycle(): Promise<SeismicEvent[]> {
  if (inFlightPollPromise) {
    return inFlightPollPromise;
  }
  inFlightPollPromise = (async () => {
    try {
      latestEvents = await seismicService.pollAllEvents();
      lastPollUtc = new Date().toISOString();
      broadcastSse('events_update', {
        events: latestEvents,
        institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
        sources: Object.values(seismicService.sources),
        discardedEvents: seismicService.getDiscardedEventsSnapshot(),
        discardMetrics: seismicService.getDiscardAccuracyMetrics(),
        earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
        lastPollUtc,
      });
      return latestEvents;
    } finally {
      inFlightPollPromise = null;
    }
  })();
  return inFlightPollPromise;
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Serve public assets explicitly so /assets/aistudio/* resolves in both dev and prod
  const publicDir = path.resolve(process.cwd(), 'public');
  if (fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      platform: 'QuakePa',
      timezone: 'America/Panama',
      lastPollUtc,
      eventCount: latestEvents.length,
    });
  });

  app.get('/api/config/global', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(getOfficialGlobalConfigBundle());
  });

  app.get('/api/events', async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      if (force || !lastPollUtc) {
        await runPollCycle();
      }
      res.json({
        events: latestEvents,
        institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
        sources: Object.values(seismicService.sources),
        lastPollUtc,
      });
    } catch (err) {
      if (latestEvents.length > 0) {
        res.json({
          events: latestEvents,
          institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
          sources: Object.values(seismicService.sources),
          lastPollUtc,
        });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando fuentes sísmicas',
        events: latestEvents,
        institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
        sources: Object.values(seismicService.sources),
        lastPollUtc,
      });
    }
  });

  app.get('/api/institutions/bulletins', (_req, res) => {
    res.json({
      bulletins: seismicService.getInstitutionalBulletinsSnapshot(),
      sources: Object.values(seismicService.sources),
      lastPollUtc,
    });
  });

  app.get('/api/events/discarded', (_req, res) => {
    res.json({
      discardedEvents: seismicService.getDiscardedEventsSnapshot(),
      discardMetrics: seismicService.getDiscardAccuracyMetrics(),
      checkedAtUtc: new Date().toISOString(),
    });
  });

  app.post('/api/events/:id/discard', (req, res) => {
    const id = String(req.params.id || '').trim();
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 240) : undefined;
    const result = seismicService.manualDiscardLiveEvent(id, reason);
    if (!result.ok || !result.allEvents) {
      res.status(400).json({ error: result.error || 'No se pudo descartar el evento.' });
      return;
    }
    latestEvents = result.allEvents;
    lastPollUtc = new Date().toISOString();
    const discardedEvents = seismicService.getDiscardedEventsSnapshot();
    const discardMetrics = seismicService.getDiscardAccuracyMetrics();
    broadcastSse('events_update', {
      events: latestEvents,
      institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
      sources: Object.values(seismicService.sources),
      discardedEvents,
      discardMetrics,
      earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
      lastPollUtc,
    });
    res.json({ ok: true, record: result.record, events: latestEvents, discardedEvents, discardMetrics });
  });

  app.post('/api/events/discarded/:id/restore', (req, res) => {
    const id = String(req.params.id || '').trim();
    const result = seismicService.restoreDiscardedLiveEvent(id);
    if (!result.ok || !result.allEvents) {
      res.status(404).json({ error: result.error || 'No se pudo restaurar el evento.' });
      return;
    }
    latestEvents = result.allEvents;
    lastPollUtc = new Date().toISOString();
    const discardedEvents = seismicService.getDiscardedEventsSnapshot();
    const discardMetrics = seismicService.getDiscardAccuracyMetrics();
    broadcastSse('events_update', {
      events: latestEvents,
      institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
      sources: Object.values(seismicService.sources),
      discardedEvents,
      discardMetrics,
      earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
      lastPollUtc,
    });
    res.json({ ok: true, event: result.event, events: latestEvents, discardedEvents, discardMetrics });
  });

  app.delete('/api/events/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const result = seismicService.deleteQuakePaEvent(id);
    if (!result.ok || !result.allEvents) {
      res.status(result.status ?? 400).json({ error: result.error || 'No se pudo eliminar el evento.' });
      return;
    }
    latestEvents = result.allEvents;
    lastPollUtc = new Date().toISOString();
    const discardedEvents = seismicService.getDiscardedEventsSnapshot();
    const discardMetrics = seismicService.getDiscardAccuracyMetrics();
    broadcastSse('events_update', {
      events: latestEvents,
      institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
      sources: Object.values(seismicService.sources),
      discardedEvents,
      discardMetrics,
      earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
      lastPollUtc,
    });
    res.json({ ok: true, deletedId: id, events: latestEvents, discardedEvents, discardMetrics });
  });

  app.get('/api/settings/hidden-stations', (_req, res) => {
    res.json({ stationIds: seismicService.getHiddenStationIds() });
  });

  app.post('/api/settings/hidden-stations', (req, res) => {
    const raw = req.body?.stationIds;
    if (!Array.isArray(raw)) {
      res.status(400).json({ error: 'Se esperaba un arreglo stationIds válido.' });
      return;
    }
    const sanitized = raw
      .filter((s): s is string => typeof s === 'string')
      .map((s) => s.trim().toUpperCase())
      .filter((s) => /^[A-Z0-9.]{2,20}$/.test(s))
      .slice(0, 200);
    const saved = seismicService.setHiddenStationIds(sanitized);
    broadcastSse('events_update', {
      events: latestEvents,
      institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
      sources: Object.values(seismicService.sources),
      discardedEvents: seismicService.getDiscardedEventsSnapshot(),
      discardMetrics: seismicService.getDiscardAccuracyMetrics(),
      earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
      lastPollUtc,
    });
    res.json({ ok: true, stationIds: saved });
  });

  app.post('/api/events/refresh', async (_req, res) => {
    try {
      const events = await runPollCycle();
      res.json({
        events,
        institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
        sources: Object.values(seismicService.sources),
        lastPollUtc,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Fallo al actualizar fuentes',
      });
    }
  });

  app.post('/api/settings/prelim-policy', (req, res) => {
    const body = req.body as { enabled?: unknown; minMagnitude?: unknown };
    const enabled = typeof body?.enabled === 'boolean' ? body.enabled : true;
    const rawMin = Number(body?.minMagnitude);
    const minMagnitude = Number.isFinite(rawMin) ? Math.max(0, Math.min(9.9, rawMin)) : 4.5;
    const policy = seismicService.setInstitutionalPrelimPolicy({ enabled, minMagnitude });
    latestEvents = seismicService.rebuildCatalogNow();
    const institutionalBulletins = seismicService.getInstitutionalBulletinsSnapshot();
    broadcastSse('events_update', {
      events: latestEvents,
      institutionalBulletins,
      sources: Object.values(seismicService.sources),
      lastPollUtc,
    });
    res.json({
      ok: true,
      policy,
      events: latestEvents,
      institutionalBulletins,
      sources: Object.values(seismicService.sources),
      lastPollUtc,
    });
  });

  app.get('/api/settings/engine-policy', (_req, res) => {
    res.json({ ok: true, policy: seismicService.getEnginePolicy() });
  });

  app.post('/api/settings/engine-policy', (req, res) => {
    const body = req.body as {
      clusterMinStations?: unknown;
      vpKmS?: unknown;
      vsKmS?: unknown;
      staLtaTriggerRatio?: unknown;
    };
    if (body?.staLtaTriggerRatio !== undefined) {
      const check = validateStaLtaThreshold(body.staLtaTriggerRatio);
      if (!check.valid) {
        res.status(400).json({ error: check.error || 'Umbral STA/LTA fuera de rango.' });
        return;
      }
    }
    const policy = seismicService.setEnginePolicy({
      clusterMinStations: Number(body?.clusterMinStations),
      vpKmS: Number(body?.vpKmS),
      vsKmS: Number(body?.vsKmS),
      staLtaTriggerRatio:
        body?.staLtaTriggerRatio !== undefined ? Number(body.staLtaTriggerRatio) : undefined,
    });
    res.json({ ok: true, policy });
  });

  app.get('/api/sources', (_req, res) => {
    res.json({
      sources: Object.values(seismicService.sources),
      lastPollUtc,
    });
  });

  app.get('/api/stations', async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      const stations = await seismicService.getPanamaStations(force);
      res.json({
        stations,
        networks: PANAMA_NETWORK_REGISTRY,
        sources: Object.values(seismicService.sources),
        checkedAtUtc: new Date().toISOString(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando estaciones FDSN',
      });
    }
  });

  app.get('/api/networks', (_req, res) => {
    res.json({ networks: PANAMA_NETWORK_REGISTRY });
  });

  app.get('/api/detections/live', (_req, res) => {
    res.json({
      detections: latestDetections,
      picks: latestPicks,
      earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
      discardedEvents: seismicService.getDiscardedEventsSnapshot(),
      discardMetrics: seismicService.getDiscardAccuracyMetrics(),
      latencyMetrics: seismicService.getLastPipelineLatency(),
      enginePolicy: seismicService.getEnginePolicy(),
      lastPollUtc,
    });
  });

  app.get('/api/seedlink/status', (_req, res) => {
    res.json({
      checkedAtUtc: new Date().toISOString(),
      source: seismicService.sources.earthscope_seedlink,
      stations: seismicService.getSeedLinkTelemetry(),
    });
  });

  app.get('/api/raspberry/status', (_req, res) => {
    res.json({
      checkedAtUtc: new Date().toISOString(),
      source: seismicService.sources.raspberry_datacast,
      ...seismicService.getRaspberryStreamStatus(),
    });
  });

  app.post('/api/raspberry/datacast', (req, res) => {
    const body = req.body as {
      station?: unknown;
      packets?: unknown;
      packet?: unknown;
    } & Record<string, unknown>;

    const staToken =
      typeof body?.station === 'string' && /^[A-Za-z0-9]{1,8}$/.test(body.station.trim())
        ? body.station.trim().toUpperCase()
        : 'R0B80';

    const payload =
      body && 'packets' in body && Array.isArray(body.packets)
        ? body.packets
        : body && 'packet' in body
        ? body.packet
        : body;

    const result = seismicService.ingestRaspberryShakeDatacast(
      payload,
      staToken,
      req.ip || 'http-datacast'
    );

    if (result.acceptedPackets === 0) {
      res.status(400).json({
        error:
          'Formato DataCast inválido. Envíe paquete RSUDP ("{\'EHZ\', timestamp, ...}") o JSON { station, channel, timestampSec, sampleRateHz, samples }.',
      });
      return;
    }

    res.json({
      ok: true,
      ...result,
      telemetry: seismicService.getRaspberryStreamStatus().telemetry,
    });
  });

  app.post('/api/seedlink/custom', (req, res) => {
    const body = req.body as {
      host?: unknown;
      port?: unknown;
      network?: unknown;
      station?: unknown;
      location?: unknown;
      channel?: unknown;
    };
    const host = typeof body?.host === 'string' ? body.host.trim() : '';
    const port = Number(body?.port ?? 18000);
    const network =
      typeof body?.network === 'string' && /^[A-Za-z0-9]{1,4}$/.test(body.network.trim())
        ? body.network.trim().toUpperCase()
        : 'AM';
    const station =
      typeof body?.station === 'string' && /^[A-Za-z0-9]{1,6}$/.test(body.station.trim())
        ? body.station.trim().toUpperCase()
        : '';
    const location =
      typeof body?.location === 'string' && /^(--|[A-Za-z0-9]{1,2})$/.test(body.location.trim())
        ? body.location.trim()
        : '00';
    const channel =
      typeof body?.channel === 'string' && /^[A-Za-z0-9]{2,4}$/.test(body.channel.trim())
        ? body.channel.trim().toUpperCase()
        : 'EHZ';

    if (
      !host ||
      host.length > 120 ||
      !/^[A-Za-z0-9.-]+$/.test(host) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      !station
    ) {
      res.status(400).json({
        error:
          'Parámetros SeedLink inválidos. Indique host/IP válido, puerto (1-65535) y código de estación (ej. R0B80).',
      });
      return;
    }

    const added = seismicService.addCustomSeedLinkNode({
      host,
      port,
      network,
      station,
      location,
      channel,
    });
    res.json({
      ok: true,
      node: added,
      status: seismicService.getRaspberryStreamStatus(),
    });
  });

  app.delete('/api/seedlink/custom/:stationId', (req, res) => {
    const stationId = req.params.stationId.trim().toUpperCase();
    const removed = seismicService.removeCustomSeedLinkNode(stationId);
    res.json({
      ok: removed,
      status: seismicService.getRaspberryStreamStatus(),
    });
  });

  app.post('/api/processing/fdsn-analyze', async (req, res) => {
    const body = req.body as {
      network?: unknown;
      station?: unknown;
      channel?: unknown;
      startIso?: unknown;
      endIso?: unknown;
    };

    const fdsnToken = /^[A-Za-z0-9]{1,8}$/;
    const network = typeof body.network === 'string' && fdsnToken.test(body.network) ? body.network : '';
    const station = typeof body.station === 'string' && fdsnToken.test(body.station) ? body.station : '';
    const channel = typeof body.channel === 'string' && fdsnToken.test(body.channel) ? body.channel : '';
    const startIso = typeof body.startIso === 'string' ? body.startIso : '';
    const endIso = typeof body.endIso === 'string' ? body.endIso : '';

    if (!network || !station || !channel || !startIso || !endIso) {
      res.status(400).json({
        error: 'Parámetros FDSN inválidos. Se requieren network, station, channel, startIso y endIso válidos.',
      });
      return;
    }

    const tStart = new Date(startIso).getTime();
    const tEnd = new Date(endIso).getTime();
    if (Number.isNaN(tStart) || Number.isNaN(tEnd) || tEnd <= tStart || tEnd - tStart > 15 * 60_000) {
      res.status(400).json({
        error: 'Ventana temporal inválida (debe ser positiva y menor o igual a 15 minutos).',
      });
      return;
    }

    try {
      const result = await seismicService.analyzeFdsnDataselect({
        network,
        station,
        channel,
        startIso,
        endIso,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Error consultando FDSN Dataselect',
      });
    }
  });

  app.get('/api/sounds/isc', (_req, res) => {
    const sounds = getVerifiedIscSounds();
    res.json({
      origin: 'ISC (Instituto de Sismología de Caimitillo)',
      count: sounds.length,
      sounds,
    });
  });

  app.get('/api/voices', (_req, res) => {
    const voices = getAvailableGeminiVoices();
    res.json({
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      voices,
    });
  });

  app.post('/api/tts', async (req, res) => {
    const body = req.body as {
      text?: unknown;
      voiceName?: unknown;
      style?: unknown;
      model?: unknown;
    };

    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 600) {
      res.status(400).json({ error: 'El texto del anuncio debe tener entre 1 y 600 caracteres.' });
      return;
    }

    const allowedVoices = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr'] as const;
    const voiceName = allowedVoices.includes(body.voiceName as (typeof allowedVoices)[number])
      ? (body.voiceName as (typeof allowedVoices)[number])
      : 'Charon';

    const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 80) : 'Institucional';
    const model =
      body.model === 'gemini-3.8-flash-tts' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';

    if (!process.env.GEMINI_API_KEY) {
      res.status(200).json({
        unavailable: true,
        configured: false,
        fallback: 'web_speech',
        error: 'GEMINI_API_KEY no está configurada en el entorno del servidor.',
      });
      return;
    }

    try {
      const result = await synthesizeSpanishAnnouncement({
        text,
        voiceName,
        style,
        model,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Error generando voz con Gemini TTS',
      });
    }
  });

  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    req.socket?.setNoDelay(true);
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({
        connectedAtUtc: new Date().toISOString(),
        lastPollUtc,
      })}\n\n`
    );

    if (latestEvents.length > 0) {
      res.write(
        `event: events_update\ndata: ${JSON.stringify({
          events: latestEvents,
          institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
          sources: Object.values(seismicService.sources),
          discardedEvents: seismicService.getDiscardedEventsSnapshot(),
          discardMetrics: seismicService.getDiscardAccuracyMetrics(),
          earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
          lastPollUtc,
        })}\n\n`
      );
    }

    const stationsSnapshot = seismicService.getStationsSnapshot();
    if (stationsSnapshot.length > 0) {
      res.write(
        `event: seedlink_status\ndata: ${JSON.stringify({
          stations: stationsSnapshot,
          sources: Object.values(seismicService.sources),
          telemetry: seismicService.getSeedLinkTelemetry(),
          updatedAtUtc: new Date().toISOString(),
        })}\n\n`
      );
    }

    const keepAlive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  // Return explicit JSON 404 for unknown API endpoints instead of serving SPA index.html
  app.all('/api/*', (req, res) => {
    res.status(404).json({
      error: `Ruta de API no encontrada: ${req.method} ${req.path}`,
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`QuakePa server running on http://0.0.0.0:${PORT}`);

    // Start continuous persistent SeedLink TCP consumer immediately (real MiniSEED packet streaming)
    seismicService.startContinuousSeedLinkStream({
      onDetections: (newDetections, newPicks) => {
        latestDetections = mergeUniqueById(newDetections, latestDetections, 150);
        latestPicks = mergeUniqueById(newPicks, latestPicks, 150);
        broadcastSse('detections_update', {
          detections: newDetections,
          picks: newPicks,
          earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
          latencyMetrics: seismicService.getLastPipelineLatency(),
          checkedAtUtc: new Date().toISOString(),
        });
      },
      onLiveEventUpdate: (allEvents, liveEv, action) => {
        latestEvents = allEvents;
        lastPollUtc = new Date().toISOString();
        broadcastSse('events_update', {
          events: latestEvents,
          institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
          sources: Object.values(seismicService.sources),
          earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
          latencyMetrics: seismicService.getLastPipelineLatency(),
          lastPollUtc,
          liveTrigger: { eventId: liveEv.internalId, action },
        });
      },
      onSeedLinkStatus: (stations, sources) => {
        if (sseClients.size > 0) {
          broadcastSse('seedlink_status', {
            stations,
            sources,
            telemetry: seismicService.getSeedLinkTelemetry(),
            updatedAtUtc: new Date().toISOString(),
          });
        }
      },
    });

    // Initial non-blocking catalog poll + station inventory load
    runPollCycle().catch((err) => console.error('Initial poll failed:', err));
    seismicService.getPanamaStations(false).catch((err) => console.error('Initial stations failed:', err));

    // Real-time EMSC WebSocket push for immediate Panama earthquake bulletins (< 1s latency)
    seismicService.startEmscLiveWebSocket((allEvents, liveEv, action) => {
      latestEvents = allEvents;
      lastPollUtc = new Date().toISOString();
      broadcastSse('events_update', {
        events: latestEvents,
        institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
        sources: Object.values(seismicService.sources),
        earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
        latencyMetrics: seismicService.getLastPipelineLatency(),
        lastPollUtc,
        liveTrigger: { eventId: liveEv.internalId, action },
      });
    });

    // Real-time 1-second heartbeat pushed to connected browsers
    setInterval(() => {
      if (sseClients.size > 0) {
        broadcastSse('heartbeat', seismicService.getLiveStatusSnapshot(lastPollUtc));
      }
    }, 1_000);

    // Institutional catalog reconciliation sync every 15s (realtime events arrive immediately via SeedLink + CAPS + EMSC WS)
    setInterval(() => {
      runPollCycle().catch((err) => console.error('Periodic poll failed:', err));
    }, 15_000);

    // Automatic false-event discard sweep removed: QuakePa detections remain permanently
    // unless explicitly removed by the operator.

    // FDSN Dataselect recovery fallback ONLY for stations without active SeedLink stream (3s guarded cadence)
    setInterval(() => {
      if (inFlightRecovery) return;
      inFlightRecovery = true;
      seismicService
        .runFdsnRecoveryFallback()
        .then(({ newDetections, newPicks, updatedEvents }) => {
          if (newDetections.length > 0 || newPicks.length > 0) {
            latestDetections = mergeUniqueById(newDetections, latestDetections, 150);
            latestPicks = mergeUniqueById(newPicks, latestPicks, 150);
            broadcastSse('detections_update', {
              detections: newDetections,
              picks: newPicks,
              earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
              latencyMetrics: seismicService.getLastPipelineLatency(),
              checkedAtUtc: new Date().toISOString(),
            });
          }
          for (const item of updatedEvents) {
            latestEvents = item.allEvents;
            lastPollUtc = new Date().toISOString();
            broadcastSse('events_update', {
              events: latestEvents,
              institutionalBulletins: seismicService.getInstitutionalBulletinsSnapshot(),
              sources: Object.values(seismicService.sources),
              earlyCandidates: seismicService.getEarlyCandidatesSnapshot(),
              latencyMetrics: seismicService.getLastPipelineLatency(),
              lastPollUtc,
              liveTrigger: { eventId: item.event.internalId, action: item.action },
            });
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlightRecovery = false;
        });
    }, 3_000);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
