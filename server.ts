import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { getVerifiedIscSounds, PANAMA_NETWORK_REGISTRY } from './server/panamaData.ts';
import { SeismicBackendService } from './server/seismicService.ts';
import { getAvailableGeminiVoices, synthesizeSpanishAnnouncement } from './server/ttsService.ts';
import type { DetectionResult, PhasePick, SeismicEvent } from './src/types/seismic.ts';

const PORT = Number(process.env.PORT || 3000);
const seismicService = new SeismicBackendService();

let latestEvents: SeismicEvent[] = [];
let latestDetections: DetectionResult[] = [];
let latestPicks: PhasePick[] = [];
let lastPollUtc: string | null = null;
const sseClients = new Set<express.Response>();

function broadcastSse(event: string, payload: unknown): void {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

async function runPollCycle(): Promise<SeismicEvent[]> {
  latestEvents = await seismicService.pollAllEvents();
  lastPollUtc = new Date().toISOString();
  broadcastSse('events_update', {
    events: latestEvents,
    sources: Object.values(seismicService.sources),
    lastPollUtc,
  });
  return latestEvents;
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

  app.get('/api/events', async (req, res) => {
    try {
      const force = req.query.refresh === '1';
      if (force || latestEvents.length === 0) {
        await runPollCycle();
      }
      res.json({
        events: latestEvents,
        sources: Object.values(seismicService.sources),
        lastPollUtc,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Error consultando fuentes sísmicas',
        events: latestEvents,
        sources: Object.values(seismicService.sources),
        lastPollUtc,
      });
    }
  });

  app.post('/api/events/refresh', async (_req, res) => {
    try {
      const events = await runPollCycle();
      res.json({
        events,
        sources: Object.values(seismicService.sources),
        lastPollUtc,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Fallo al actualizar fuentes',
      });
    }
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
      lastPollUtc,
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
      : 'Kore';

    const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 80) : 'Institucional';
    const model =
      body.model === 'gemini-3.8-flash-tts' ? 'gemini-3.8-flash-tts' : 'gemini-3.8-flash-lite-tts';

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
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    sseClients.add(res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({
        connectedAtUtc: new Date().toISOString(),
        lastPollUtc,
      })}\n\n`
    );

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

  if (process.env.NODE_ENV !== 'production') {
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
    // Initial non-blocking poll + station probe
    runPollCycle().catch((err) => console.error('Initial poll failed:', err));
    seismicService.getPanamaStations(false).catch((err) => console.error('Initial stations failed:', err));

    // Real-time EMSC WebSocket push for immediate Panama earthquake detection (< 1s latency)
    seismicService.startEmscLiveWebSocket((allEvents, liveEv, action) => {
      latestEvents = allEvents;
      lastPollUtc = new Date().toISOString();
      broadcastSse('events_update', {
        events: latestEvents,
        sources: Object.values(seismicService.sources),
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

    // Rapid 10s catalog sync (USGS 1h + FDSN + EMSC + GEOFON)
    setInterval(() => {
      runPollCycle().catch((err) => console.error('Periodic poll failed:', err));
    }, 10_000);

    // Continuous 8s live FDSN STA/LTA waveform detection on confirmed active Panama stations
    setInterval(() => {
      seismicService
        .runLiveWaveformScan()
        .then(({ newDetections, newPicks, newEvents }) => {
          if (newDetections.length > 0 || newPicks.length > 0) {
            latestDetections = [...newDetections, ...latestDetections].slice(0, 120);
            latestPicks = [...newPicks, ...latestPicks].slice(0, 120);
            broadcastSse('detections_update', {
              detections: newDetections,
              picks: newPicks,
              checkedAtUtc: new Date().toISOString(),
            });
          }
          if (newEvents.length > 0) {
            runPollCycle().catch(() => {});
          }
        })
        .catch(() => {});
    }, 8_000);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
