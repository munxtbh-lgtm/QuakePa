import {
  bandPassFilter,
  computePeakWoodAndersonMm,
  DEFAULT_LIVE_STA_LTA_THRESHOLD,
  parseMiniSeedRecords,
  validateStaLtaThreshold,
} from '../src/lib/seismicProcessing.ts';
import {
  GQ_EVENT_THRESHOLD,
  checkGapResetGQ,
  runBetterAnalysisDetector,
} from '../src/lib/globalQuakeEngine.ts';
import { computeWindowEnergyRatio } from '../src/lib/falseEventFilter.ts';
import type {
  DetectionResult,
  PhasePick,
  SeedLinkConnectionState,
  SeedLinkStationTelemetry,
  StationEnergyEvidence,
} from '../src/types/seismic.ts';
import type {
  SeedLinkProcessedBatch,
  SeedLinkStationSpec,
} from './seedlinkClient.ts';

export interface CapsRequestMeta {
  ID: number;
  SID: string;
  FMT: string;
  SFREQ?: number;
  SFREQDIV?: number;
  NET?: string;
  STA?: string;
  LOC?: string;
  CHA?: string;
}

export interface DecodedCapsFrame {
  streamId: string;
  network: string;
  station: string;
  location: string;
  channel: string;
  startTimeUtc: string;
  lastSampleTimeUtc: string;
  sampleRate: number;
  sampleCount: number;
  samples: number[];
}

export interface CapsStationSpec extends SeedLinkStationSpec {
  name: string;
  locality: string;
  province: string;
}

interface CapsSampleBuffer {
  values: number[];
  timesMs: number[];
  sampleRate: number;
  lastEvaluatedMs: number;
  emittedTimesByKey: Map<string, number[]>;
}

function formatCapsTimeUtc(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    d.getUTCFullYear(),
    pad(d.getUTCMonth() + 1),
    pad(d.getUTCDate()),
    pad(d.getUTCHours()),
    pad(d.getUTCMinutes()),
    pad(d.getUTCSeconds()),
  ].join(',');
}

/**
 * Pure parser for CAPS JSON control/metadata messages.
 */
export function parseCapsMetadataMessage(rawText: string): {
  meta?: CapsRequestMeta;
  isEndOfData?: boolean;
} {
  try {
    const obj = JSON.parse(rawText) as {
      REQUESTS?: CapsRequestMeta;
      STATUS?: { MSG?: string };
    };
    if (obj?.REQUESTS && typeof obj.REQUESTS.ID === 'number' && obj.REQUESTS.ID > 0 && obj.REQUESTS.SID) {
      return { meta: obj.REQUESTS };
    }
    if (obj?.STATUS?.MSG === 'EOD') {
      return { isEndOfData: true };
    }
  } catch {
    // Non-JSON handshake line (e.g. "caps..." or server banner)
  }
  return {};
}

/**
 * Pure binary frame decoder for Raspberry Shake CAPS WebSocket packets.
 * Supports MiniSEED ('MSEED') and RAW scalar formats ('RAW/INT8'..'RAW/FLOAT64').
 */
export function parseCapsBinaryFrames(
  arrayBuffer: ArrayBuffer,
  metaById: Map<number, CapsRequestMeta>
): DecodedCapsFrame[] {
  const results: DecodedCapsFrame[] = [];
  const dv = new DataView(arrayBuffer);
  const totalLen = arrayBuffer.byteLength;
  let offset = 0;

  while (offset + 6 <= totalLen) {
    const streamNumericId = dv.getInt16(offset, true);
    const payloadLen = dv.getInt32(offset + 2, true);
    offset += 6;

    if (payloadLen <= 0 || offset + payloadLen > totalLen) {
      break;
    }

    const meta = metaById.get(streamNumericId);
    if (meta && meta.SID) {
      const sidParts = meta.SID.split('.');
      const net = (meta.NET || sidParts[0] || 'AM').trim();
      const sta = (meta.STA || sidParts[1] || '').trim();
      const loc = (meta.LOC || sidParts[2] || '00').trim();
      const cha = (meta.CHA || sidParts[3] || 'EHZ').trim();

      if (meta.FMT === 'MSEED') {
        const mseedBytes = new Uint8Array(arrayBuffer, offset, payloadLen);
        const parsed = parseMiniSeedRecords(mseedBytes);
        if (parsed && parsed.sampleCount > 0 && parsed.sampleRate > 0) {
          results.push({
            streamId: `${net}.${sta}`,
            network: net,
            station: sta,
            location: parsed.location || loc,
            channel: parsed.channel || cha,
            startTimeUtc: parsed.startTimeUtc,
            lastSampleTimeUtc: parsed.lastSampleTimeUtc || parsed.startTimeUtc,
            sampleRate: parsed.sampleRate,
            sampleCount: parsed.sampleCount,
            samples: parsed.samples,
          });
        }
      } else if (meta.FMT && meta.FMT.startsWith('RAW/') && payloadLen >= 12) {
        const rawFmt = meta.FMT.slice(4);
        const elemSize =
          rawFmt === 'INT8'
            ? 1
            : rawFmt === 'INT16'
            ? 2
            : rawFmt === 'INT32' || rawFmt === 'FLOAT'
            ? 4
            : rawFmt === 'DOUBLE'
            ? 8
            : 0;
        const sfreq = meta.SFREQ || 100;
        const sfreqDiv = meta.SFREQDIV || 1;
        const sr = sfreq / Math.max(1, sfreqDiv);
        if (elemSize > 0 && sr > 0) {
          const recDv = new DataView(arrayBuffer, offset, payloadLen);
          const secLow = recDv.getUint32(0, true);
          const secHigh = recDv.getInt32(4, true);
          const usec = recDv.getUint32(8, true);
          const stimeMs = (secHigh * 4294967296 + secLow) * 1000 + usec / 1000;
          const count = Math.floor((payloadLen - 12) / elemSize);
          if (count > 0 && Number.isFinite(stimeMs) && stimeMs > 1_000_000_000_000) {
            const samples: number[] = new Array(count);
            let pos = 12;
            for (let i = 0; i < count; i++, pos += elemSize) {
              if (rawFmt === 'INT8') samples[i] = recDv.getInt8(pos);
              else if (rawFmt === 'INT16') samples[i] = recDv.getInt16(pos, true);
              else if (rawFmt === 'INT32') samples[i] = recDv.getInt32(pos, true);
              else if (rawFmt === 'FLOAT') samples[i] = recDv.getFloat32(pos, true);
              else samples[i] = recDv.getFloat64(pos, true);
            }
            const endMs = stimeMs + ((count - 1) / sr) * 1000;
            results.push({
              streamId: `${net}.${sta}`,
              network: net,
              station: sta,
              location: loc,
              channel: cha,
              startTimeUtc: new Date(stimeMs).toISOString(),
              lastSampleTimeUtc: new Date(endMs).toISOString(),
              sampleRate: sr,
              sampleCount: count,
              samples,
            });
          }
        }
      }
    }

    offset += payloadLen;
  }

  return results;
}

/**
 * Resolves the public CAPS WebSocket URL dynamically from environment configuration
 * or Raspberry Shake's public DataView web client configuration without hardcoding secrets.
 */
async function resolveCapsEndpointUrl(): Promise<string> {
  const envUrl = process.env.QUAKEPA_RS_CAPS_URL?.trim();
  if (envUrl) return envUrl;

  try {
    const resp = await fetch('https://dataview.raspberryshake.org/main.js', {
      signal: AbortSignal.timeout(6_000),
    });
    if (resp.ok) {
      const jsText = await resp.text();
      const match = jsText.match(/wss:\/\/[a-zA-Z0-9._:@-]+\/caps\/?/);
      if (match && match[0]) {
        return match[0];
      }
    }
  } catch {
    // Fall back to anonymous public endpoint if DataView bundle is temporarily unreachable
  }

  return 'wss://data.raspberryshake.org/caps/';
}

/**
 * Persistent real-time CAPS WebSocket consumer (~0.8–2.5s end-to-end latency) for
 * public Raspberry Shake stations in Panama (Azuero/Los Santos, Panamá Centro, Chiriquí).
 */
export class RaspberryShakeCapsClient {
  private readonly specs: CapsStationSpec[];
  private readonly specByKey = new Map<string, CapsStationSpec>();
  private readonly telemetryByKey = new Map<string, SeedLinkStationTelemetry>();
  private readonly buffersByKey = new Map<string, CapsSampleBuffer>();
  private readonly onBatchProcessed: (batch: SeedLinkProcessedBatch) => void;
  private readonly onTelemetryChanged: (telemetryList: SeedLinkStationTelemetry[]) => void;

  private ws: WebSocket | null = null;
  private metaById = new Map<number, CapsRequestMeta>();
  private started = false;
  private stopped = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private lastAnyFrameMs = 0;
  private lastTelemetryBroadcastMs = 0;
  private lastEvalWallMs = new Map<string, number>();
  private staLtaTriggerRatio: number;
  private cachedEndpointUrl: string | null = null;

  constructor(options: {
    stations: CapsStationSpec[];
    staLtaTriggerRatio?: number;
    onBatchProcessed: (batch: SeedLinkProcessedBatch) => void;
    onTelemetryChanged: (telemetryList: SeedLinkStationTelemetry[]) => void;
  }) {
    this.specs = options.stations;
    this.staLtaTriggerRatio =
      validateStaLtaThreshold(options.staLtaTriggerRatio ?? DEFAULT_LIVE_STA_LTA_THRESHOLD).value;
    this.onBatchProcessed = options.onBatchProcessed;
    this.onTelemetryChanged = options.onTelemetryChanged;

    for (const spec of this.specs) {
      const id = `${spec.network}.${spec.code}`;
      this.specByKey.set(id, spec);
      this.telemetryByKey.set(id, {
        stationId: id,
        network: spec.network,
        station: spec.code,
        location: spec.location || '00',
        channel: spec.channel || 'EHZ',
        serverHost: 'data.raspberryshake.org',
        port: 443,
        protocol: 'RS CAPS WebSocket',
        state: 'desconectada',
        stateReason: 'Iniciando flujo CAPS WebSocket en tiempo real (data.raspberryshake.org)...',
        connectedAtUtc: null,
        lastPacketAtUtc: null,
        lastSampleAtUtc: null,
        latencySec: null,
        packetsReceived: 0,
        samplesReceived: 0,
        sampleRateHz: null,
        lastSequenceHex: null,
        reconnectCount: 0,
        usingFdsnFallback: false,
        lastError: null,
      });
      this.buffersByKey.set(id, {
        values: [],
        timesMs: [],
        sampleRate: 100,
        lastEvaluatedMs: 0,
        emittedTimesByKey: new Map<string, number[]>(),
      });
    }
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    void this.connect();

    this.watchdogTimer = setInterval(() => {
      if (this.stopped) return;
      const changed = this.refreshStalenessStates();
      const nowMs = Date.now();

      if (
        this.ws &&
        this.ws.readyState === WebSocket.OPEN &&
        this.lastAnyFrameMs > 0 &&
        nowMs - this.lastAnyFrameMs > 30_000
      ) {
        try {
          this.ws.close(4000, 'Silence >30s');
        } catch {
          // ignore
        }
        return;
      }

      if (changed || nowMs - this.lastTelemetryBroadcastMs >= 1_000) {
        this.emitTelemetryNow();
      }
    }, 1_000);
  }

  public stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  public getTelemetrySnapshot(): SeedLinkStationTelemetry[] {
    this.refreshStalenessStates();
    return Array.from(this.telemetryByKey.values()).map((t) => ({ ...t }));
  }

  public getWindowEnergyCheck(
    stationId: string,
    targetStartMs: number,
    targetEndMs: number
  ): StationEnergyEvidence | null {
    const buf = this.buffersByKey.get(stationId);
    if (!buf || buf.values.length < 20) return null;
    const res = computeWindowEnergyRatio(buf.values, buf.timesMs, targetStartMs, targetEndMs);
    if (!res) return null;
    return {
      stationId,
      rmsRatio: res.rmsRatio,
      peakToBaselineRatio: res.peakToBaselineRatio,
      sampleCount: res.sampleCount,
      hasEnergy: res.hasEnergy,
    };
  }

  public getStaLtaThreshold(): number {
    return this.staLtaTriggerRatio;
  }

  public setStaLtaThreshold(rawRatio: number): number {
    const validated = validateStaLtaThreshold(rawRatio);
    if (validated.valid) {
      this.staLtaTriggerRatio = validated.value;
    }
    return this.staLtaTriggerRatio;
  }

  private emitTelemetryNow(): void {
    this.lastTelemetryBroadcastMs = Date.now();
    this.onTelemetryChanged(this.getTelemetrySnapshot());
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      if (!this.cachedEndpointUrl) {
        this.cachedEndpointUrl = await resolveCapsEndpointUrl();
      }
      if (this.stopped) return;

      const parsedUrl = new URL(this.cachedEndpointUrl);
      const username = decodeURIComponent(parsedUrl.username || '');
      const password = decodeURIComponent(parsedUrl.password || '');
      const cleanUrl = `${parsedUrl.protocol}//${parsedUrl.host}${parsedUrl.pathname}`;

      this.metaById.clear();
      const ws = new WebSocket(cleanUrl, 'caps');
      ws.binaryType = 'arraybuffer';
      this.ws = ws;

      let handshakeCompleted = false;

      ws.onopen = () => {
        if (this.stopped) {
          ws.close();
          return;
        }
        this.lastAnyFrameMs = Date.now();
        this.reconnectAttempt = 0;
        const nowIso = new Date().toISOString();
        for (const tel of this.telemetryByKey.values()) {
          tel.connectedAtUtc = nowIso;
          tel.lastError = null;
          if (tel.packetsReceived === 0) {
            tel.state = 'sin_datos_recientes';
            tel.stateReason = 'CAPS WebSocket conectado; esperando primer paquete MiniSEED en vivo.';
          }
        }
        ws.send('hello');
        this.emitTelemetryNow();
      };

      ws.onmessage = (evt: MessageEvent) => {
        this.lastAnyFrameMs = Date.now();

        if (!handshakeCompleted) {
          handshakeCompleted = true;
          if (username) {
            ws.send(password ? `auth ${username} ${password}` : `auth ${username}`);
          }
          // 16s backfill warms up 15s LTA immediately and locks onto <2s live edge
          const startStr = formatCapsTimeUtc(Date.now() - 16_000);
          const lines = [`begin request`, `time ${startStr}:`];
          for (const spec of this.specs) {
            const loc = spec.location && spec.location !== '--' ? spec.location.trim() : '00';
            lines.push(`stream add ${spec.network}.${spec.code}.${loc}.${spec.channel}`);
          }
          lines.push('end');
          ws.send(lines.join('\n'));
          return;
        }

        if (typeof evt.data === 'string') {
          const parsedMeta = parseCapsMetadataMessage(evt.data);
          if (parsedMeta.meta) {
            this.metaById.set(parsedMeta.meta.ID, parsedMeta.meta);
          }
          return;
        }

        if (evt.data instanceof ArrayBuffer) {
          const decodedFrames = parseCapsBinaryFrames(evt.data, this.metaById);
          let stateChanged = false;
          for (const frame of decodedFrames) {
            if (this.handleDecodedFrame(frame)) {
              stateChanged = true;
            }
          }
          if (decodedFrames.length > 0 && (stateChanged || Date.now() - this.lastTelemetryBroadcastMs >= 500)) {
            this.emitTelemetryNow();
          }
        }
      };

      ws.onerror = () => {
        for (const tel of this.telemetryByKey.values()) {
          tel.state = 'desconectada';
          tel.lastError = 'Error de conexión CAPS WebSocket';
          tel.stateReason = 'Error CAPS WebSocket en data.raspberryshake.org; reconectando automáticamente.';
        }
        this.emitTelemetryNow();
      };

      ws.onclose = () => {
        this.ws = null;
        if (this.stopped) return;
        this.reconnectAttempt += 1;
        this.cachedEndpointUrl = null;
        for (const tel of this.telemetryByKey.values()) {
          tel.state = 'desconectada';
          tel.reconnectCount += 1;
          tel.stateReason = 'Sesión CAPS WebSocket cerrada; reintentando conexión automática.';
        }
        this.emitTelemetryNow();
        const delayMs = Math.min(30_000, 1_500 * Math.pow(2, Math.min(4, this.reconnectAttempt - 1)));
        this.reconnectTimer = setTimeout(() => {
          void this.connect();
        }, delayMs);
      };
    } catch (err) {
      this.reconnectAttempt += 1;
      for (const tel of this.telemetryByKey.values()) {
        tel.state = 'desconectada';
        tel.lastError = err instanceof Error ? err.message : 'Error CAPS WebSocket';
      }
      const delayMs = Math.min(30_000, 1_500 * Math.pow(2, Math.min(4, this.reconnectAttempt - 1)));
      this.reconnectTimer = setTimeout(() => {
        void this.connect();
      }, delayMs);
    }
  }

  public handleDecodedFrame(frame: DecodedCapsFrame): boolean {
    const id = frame.streamId;
    const spec = this.specByKey.get(id);
    const tel = this.telemetryByKey.get(id);
    const buf = this.buffersByKey.get(id);
    if (!spec || !tel || !buf || frame.sampleCount === 0 || frame.sampleRate <= 0) {
      return false;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const startMs = new Date(frame.startTimeUtc).getTime();
    const endSampleMs = new Date(frame.lastSampleTimeUtc).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endSampleMs)) return false;

    const latencySec = Math.max(0, Number(((nowMs - endSampleMs) / 1000).toFixed(1)));
    const prevState: SeedLinkConnectionState = tel.state;
    tel.lastPacketAtUtc = nowIso;
    tel.lastSampleAtUtc = frame.lastSampleTimeUtc;
    tel.latencySec = latencySec;
    tel.packetsReceived += 1;
    tel.samplesReceived += frame.sampleCount;
    tel.sampleRateHz = frame.sampleRate;
    tel.location = frame.location || tel.location;
    tel.channel = frame.channel || tel.channel;
    tel.usingFdsnFallback = false;
    tel.lastError = null;
    tel.state = latencySec > 1.0 ? 'datos_retrasados' : 'conectada';
    tel.stateReason =
      tel.state === 'conectada'
        ? `Flujo CAPS RS en vivo (${tel.packetsReceived} paquetes, latencia ${latencySec.toFixed(1)} s <= 1s).`
        : `Flujo CAPS RS activo (${tel.packetsReceived} paquetes, latencia ${latencySec.toFixed(1)} s).`;

    const dtMs = 1000 / frame.sampleRate;
    buf.sampleRate = frame.sampleRate;
    const lastExistingMs = buf.timesMs.length > 0 ? buf.timesMs[buf.timesMs.length - 1] : -Infinity;
    for (let i = 0; i < frame.samples.length; i++) {
      const sampleTimeMs = startMs + i * dtMs;
      if (sampleTimeMs > lastExistingMs + dtMs * 0.25) {
        buf.values.push(frame.samples[i]);
        buf.timesMs.push(sampleTimeMs);
      }
    }

    const maxSamples = Math.max(400, Math.round(frame.sampleRate * 180));
    if (buf.values.length > maxSamples) {
      const cut = buf.values.length - maxSamples;
      buf.values.splice(0, cut);
      buf.timesMs.splice(0, cut);
    }

    const lastWall = this.lastEvalWallMs.get(id) || 0;
    const shouldEval = latencySec <= 35 || nowMs - lastWall >= 60;
    let detections: DetectionResult[] = [];
    let picks: PhasePick[] = [];
    let peakVelMs: number | null = null;
    let peakWoodAndersonMm: number | null = null;
    let peakTimeMs: number | null = null;

    if (shouldEval) {
      this.lastEvalWallMs.set(id, nowMs);
      const processed = this.processStationRingBuffer(spec, buf, {
        packetArrivalUtc: nowIso,
        sampleEndUtc: tel.lastSampleAtUtc || nowIso,
      });
      detections = processed.detections;
      picks = processed.picks;
      peakVelMs =
        processed.peakFilteredCounts > 0 && spec.scaleCountsPerMs > 0
          ? processed.peakFilteredCounts / spec.scaleCountsPerMs
          : null;
      peakWoodAndersonMm =
        processed.peakWoodAndersonMm > 0 ? processed.peakWoodAndersonMm : null;
      peakTimeMs = processed.peakTimeMs;
    }

    if (
      detections.length > 0 ||
      picks.length > 0 ||
      peakVelMs !== null ||
      peakWoodAndersonMm !== null ||
      prevState !== tel.state
    ) {
      this.onBatchProcessed({
        stationId: id,
        telemetry: { ...tel },
        detections,
        picks,
        peakVelMs,
        peakWoodAndersonMm,
        peakTimeMs,
      });
    }

    return prevState !== tel.state || detections.length > 0 || picks.length > 0;
  }

  private processStationRingBuffer(
    spec: CapsStationSpec,
    buf: CapsSampleBuffer,
    timing: { packetArrivalUtc: string; sampleEndUtc: string }
  ): {
    detections: DetectionResult[];
    picks: PhasePick[];
    peakFilteredCounts: number;
    peakWoodAndersonMm: number;
    peakTimeMs: number | null;
  } {
    if (buf.values.length < Math.max(40, Math.round(buf.sampleRate * 15.6))) {
      return {
        detections: [],
        picks: [],
        peakFilteredCounts: 0,
        peakWoodAndersonMm: 0,
        peakTimeMs: null,
      };
    }

    const expectedDtMs = 1000 / buf.sampleRate;
    const maxSegLen = Math.round(buf.sampleRate * 75);
    let segStartIdx = buf.values.length - 1;
    while (segStartIdx > 0 && buf.values.length - segStartIdx < maxSegLen) {
      const gap = buf.timesMs[segStartIdx] - buf.timesMs[segStartIdx - 1];
      if (gap > expectedDtMs * 3.5) break;
      segStartIdx--;
    }

    const segValues = buf.values.slice(segStartIdx);
    if (segValues.length < Math.max(40, Math.round(buf.sampleRate * 15.6))) {
      return {
        detections: [],
        picks: [],
        peakFilteredCounts: 0,
        peakWoodAndersonMm: 0,
        peakTimeMs: null,
      };
    }

    const segStartMs = buf.timesMs[segStartIdx];
    const segStartIso = new Date(segStartMs).toISOString();
    const gapReset =
      segStartIdx > 0
        ? checkGapResetGQ(buf.timesMs[segStartIdx - 1], buf.timesMs[segStartIdx])
        : { shouldReset: false, gapMs: 0 };
    if (gapReset.shouldReset) {
      buf.emittedTimesByKey.clear();
    }
    const raw = runBetterAnalysisDetector(
      segValues,
      buf.sampleRate,
      segStartIso,
      spec.network,
      spec.code,
      spec.channel,
      'Raspberry Shake CAPS',
      {
        eventThreshold: Math.max(GQ_EVENT_THRESHOLD, this.staLtaTriggerRatio / 1.3),
        detectSecondarySWave: true,
        sensitivityCountsPerMs: spec.scaleCountsPerMs,
      }
    );

    const newWatermarkMs = buf.timesMs[buf.timesMs.length - 1];
    const minNewDetPMs = Math.max(segStartMs, newWatermarkMs - 30_000);
    const minNewSMs = Math.max(segStartMs, newWatermarkMs - 68_000);
    const hasRecentOrSameEmission = (key: string, tMs: number, tolMs = 6_000): boolean => {
      const prevList = buf.emittedTimesByKey.get(key) || [];
      const pruned = prevList.filter((prevMs) => newWatermarkMs - prevMs <= 180_000);
      if (pruned.some((prevMs) => Math.abs(prevMs - tMs) <= tolMs)) {
        buf.emittedTimesByKey.set(key, pruned);
        return true;
      }
      pruned.push(tMs);
      if (pruned.length > 40) pruned.splice(0, pruned.length - 40);
      buf.emittedTimesByKey.set(key, pruned);
      return false;
    };

    const detections = raw.detections
      .filter((d) => {
        const tMs = new Date(d.detectedAtUtc).getTime();
        if (!Number.isFinite(tMs) || tMs < minNewDetPMs) return false;
        return !hasRecentOrSameEmission(`det:${spec.network}.${spec.code}`, tMs);
      })
      .map((d) => ({
        ...d,
        packetArrivalUtc: timing.packetArrivalUtc,
        sampleEndUtc: timing.sampleEndUtc,
      }));

    // Emit P picks first so causal S-phase validation compares against actually emitted P arrivals
    const priorEmittedSTimes = buf.emittedTimesByKey.get(`pick:S:${spec.network}.${spec.code}`) || [];
    const acceptedPPicks = raw.picks
      .filter((p) => p.phaseType === 'P')
      .filter((p) => {
        const tMs = new Date(p.arrivalTimeUtc).getTime();
        if (!Number.isFinite(tMs) || tMs < minNewDetPMs) return false;
        if (priorEmittedSTimes.some((st) => newWatermarkMs - st <= 180_000 && Math.abs(st - tMs) <= 6_000)) {
          return false;
        }
        return !hasRecentOrSameEmission(`pick:P:${spec.network}.${spec.code}`, tMs);
      });

    const emittedPTimes = buf.emittedTimesByKey.get(`pick:P:${spec.network}.${spec.code}`) || [];
    const acceptedSPicks = raw.picks
      .filter((p) => p.phaseType === 'S')
      .filter((p) => {
        const tMs = new Date(p.arrivalTimeUtc).getTime();
        if (!Number.isFinite(tMs) || tMs < minNewSMs) return false;
        // Never allow an S pick to precede or land <0.45s after an emitted P pick
        if (emittedPTimes.some((pt) => tMs - pt >= -2_500 && tMs - pt < 450)) return false;
        // Require every S pick to pair causally with an actually emitted P arrival
        const hasPairedP = emittedPTimes.some(
          (pt) => tMs - pt >= 450 && tMs - pt <= 68_000 && (newWatermarkMs - tMs <= 40_000 || newWatermarkMs - pt <= 68_000)
        );
        if (!hasPairedP) return false;
        return !hasRecentOrSameEmission(`pick:S:${spec.network}.${spec.code}`, tMs);
      });

    const picks = [...acceptedPPicks, ...acceptedSPicks].map((p) => ({
      ...p,
      packetArrivalUtc: timing.packetArrivalUtc,
      sampleEndUtc: timing.sampleEndUtc,
    }));

    let peakFilteredCounts = 0;
    let peakWoodAndersonMm = 0;
    let peakTimeMs: number | null = null;
    const recentRawPickTimesMs = raw.picks
      .map((p) => new Date(p.arrivalTimeUtc).getTime())
      .filter((t) => Number.isFinite(t) && t >= segStartMs && newWatermarkMs - t <= 72_000);
    const activeEmittedPTimes = (buf.emittedTimesByKey.get(`pick:P:${spec.network}.${spec.code}`) || [])
      .filter((t) => Number.isFinite(t) && t >= segStartMs && newWatermarkMs - t <= 72_000);
    const anchorPickTimesMs = Array.from(new Set([...recentRawPickTimesMs, ...activeEmittedPTimes]));

    if (anchorPickTimesMs.length > 0 || detections.length > 0) {
      const hp = bandPassFilter(segValues, buf.sampleRate, 1.0, 8.0, 4, 2);
      let idxStart: number;
      let idxEnd: number;
      if (anchorPickTimesMs.length > 0) {
        const winStartMs = Math.min(...anchorPickTimesMs) - 1_000;
        const winEndMs = Math.max(...anchorPickTimesMs) + 55_000;
        idxStart = Math.max(0, Math.floor(((winStartMs - segStartMs) / 1000) * buf.sampleRate));
        idxEnd = Math.min(hp.length - 1, Math.ceil(((winEndMs - segStartMs) / 1000) * buf.sampleRate));
      } else {
        idxStart = Math.max(0, hp.length - Math.round(buf.sampleRate * 25));
        idxEnd = hp.length - 1;
      }
      for (let i = idxStart; i <= idxEnd; i++) {
        const a = Math.abs(hp[i]);
        if (a > peakFilteredCounts) peakFilteredCounts = a;
      }
      if (spec.scaleCountsPerMs > 0) {
        const wa = computePeakWoodAndersonMm(
          segValues,
          buf.sampleRate,
          spec.scaleCountsPerMs,
          idxStart,
          idxEnd
        );
        peakWoodAndersonMm = wa.peakWoodAndersonMm;
        if (peakWoodAndersonMm > 0) {
          peakTimeMs = Math.round(segStartMs + (wa.peakSampleIdx / buf.sampleRate) * 1000);
        }
      }
    }

    buf.lastEvaluatedMs = newWatermarkMs;
    return { detections, picks, peakFilteredCounts, peakWoodAndersonMm, peakTimeMs };
  }

  private refreshStalenessStates(): boolean {
    const nowMs = Date.now();
    let changed = false;
    const wsAlive = Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);

    for (const tel of this.telemetryByKey.values()) {
      const prev = tel.state;
      const prevLat = tel.latencySec;
      if (!wsAlive) {
        tel.state = 'desconectada';
        if (tel.lastSampleAtUtc) {
          const sampleAgeSec = (nowMs - new Date(tel.lastSampleAtUtc).getTime()) / 1000;
          if (Number.isFinite(sampleAgeSec)) {
            tel.latencySec = Number(Math.max(0, sampleAgeSec).toFixed(1));
          }
        }
      } else if (!tel.lastPacketAtUtc) {
        tel.state = 'sin_datos_recientes';
      } else {
        const packetAgeSec = (nowMs - new Date(tel.lastPacketAtUtc).getTime()) / 1000;
        const sampleAgeSec = tel.lastSampleAtUtc
          ? (nowMs - new Date(tel.lastSampleAtUtc).getTime()) / 1000
          : packetAgeSec;
        const computed = Number(Math.max(0, sampleAgeSec).toFixed(1));
        tel.latencySec = Number.isFinite(computed) ? computed : tel.latencySec;

        if (packetAgeSec > 90) {
          tel.state = 'sin_datos_recientes';
          tel.stateReason = `CAPS WebSocket abierto, pero sin nuevos paquetes desde hace ${Math.round(packetAgeSec)} s.`;
        } else if ((tel.latencySec ?? 0) > 1.0) {
          tel.state = 'datos_retrasados';
          tel.stateReason = `Flujo CAPS RS activo (latencia ${(tel.latencySec ?? 0).toFixed(1)} s).`;
        } else {
          tel.state = 'conectada';
          tel.stateReason = `Flujo CAPS RS en vivo (latencia ${(tel.latencySec ?? 0).toFixed(1)} s <= 1s).`;
        }
      }

      if (tel.state !== prev || (prevLat !== tel.latencySec && Math.abs((prevLat ?? 0) - (tel.latencySec ?? 0)) >= 0.5)) {
        changed = true;
      }
    }

    return changed;
  }
}
