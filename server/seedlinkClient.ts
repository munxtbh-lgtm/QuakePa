import net from 'node:net';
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

export interface SeedLinkStationSpec {
  network: string;
  code: string;
  location: string;
  channel: string;
  latitude: number;
  longitude: number;
  scaleCountsPerMs: number;
}

export interface SeedLinkFrame {
  kind: 'data' | 'info';
  sequenceHex: string;
  miniSeedBytes: Uint8Array;
}

/**
 * Pure incremental parser for SeedLink v3/v4 TCP streams:
 * separates ASCII handshake lines (HELLO/OK/ERROR) from 520-byte SL+<6-hex> + 512-byte MiniSEED frames.
 */
export class SeedLinkStreamParser {
  private buffer: Buffer = Buffer.alloc(0);
  public handshakeLines: string[] = [];

  push(chunk: Buffer): SeedLinkFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: SeedLinkFrame[] = [];

    while (this.buffer.length > 0) {
      // Check if we are aligned on an SL frame header ('S' 'L' + 6 hex digits OR 'SLINFO')
      if (this.buffer.length >= 8 && this.buffer[0] === 0x53 && this.buffer[1] === 0x4c) {
        const tag = this.buffer.subarray(2, 8).toString('ascii');
        const isData = /^[0-9A-Fa-f]{6}$/.test(tag);
        const isInfo = tag.startsWith('INFO');

        if (isData || isInfo) {
          if (this.buffer.length < 520) {
            break; // Wait for remainder of 520-byte SeedLink frame
          }
          const payload = new Uint8Array(this.buffer.subarray(8, 520));
          frames.push({
            kind: isInfo ? 'info' : 'data',
            sequenceHex: tag,
            miniSeedBytes: payload,
          });
          this.buffer = this.buffer.subarray(520);
          continue;
        }
      }

      // Otherwise parse ASCII command response lines up to '\n'
      const nlIdx = this.buffer.indexOf(0x0a);
      if (nlIdx === -1) {
        // Wait for more bytes unless buffer is excessively large without 'SL' or '\n'
        if (this.buffer.length > 4096) {
          const slPos = this.buffer.indexOf('SL');
          this.buffer = slPos >= 0 ? this.buffer.subarray(slPos) : Buffer.alloc(0);
        }
        break;
      }

      const line = this.buffer.subarray(0, nlIdx).toString('ascii').replace(/\r/g, '').trim();
      if (line) this.handshakeLines.push(line);
      this.buffer = this.buffer.subarray(nlIdx + 1);
    }

    return frames;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
    this.handshakeLines = [];
  }
}

interface StationSampleBuffer {
  values: number[];
  timesMs: number[];
  sampleRate: number;
  lastEvaluatedMs: number;
  emittedTimesByKey: Map<string, number[]>;
}

export interface SeedLinkProcessedBatch {
  stationId: string;
  telemetry: SeedLinkStationTelemetry;
  detections: DetectionResult[];
  picks: PhasePick[];
  peakVelMs: number | null;
  peakWoodAndersonMm?: number | null;
  peakTimeMs?: number | null;
}

export interface SeedLinkClientOptions {
  host: string;
  port: number;
  stations: SeedLinkStationSpec[];
  staLtaTriggerRatio?: number;
  onBatchProcessed: (batch: SeedLinkProcessedBatch) => void;
  onTelemetryChanged: (telemetryList: SeedLinkStationTelemetry[]) => void;
}

function formatSeedLinkTimeUtc(ms: number): string {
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

export class PersistentSeedLinkConsumer {
  private readonly host: string;
  private readonly port: number;
  private readonly specs: SeedLinkStationSpec[];
  private readonly specByKey = new Map<string, SeedLinkStationSpec>();
  private readonly telemetryByKey = new Map<string, SeedLinkStationTelemetry>();
  private readonly buffersByKey = new Map<string, StationSampleBuffer>();
  private readonly onBatchProcessed: SeedLinkClientOptions['onBatchProcessed'];
  private readonly onTelemetryChanged: SeedLinkClientOptions['onTelemetryChanged'];

  private socket: net.Socket | null = null;
  private parser = new SeedLinkStreamParser();
  private started = false;
  private stopped = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private lastAnySocketByteMs = 0;
  private lastTelemetryBroadcastMs = 0;
  private lastBackfillEvalMs = new Map<string, number>();
  private usedSeqResumeByKey = new Map<string, boolean>();
  private staLtaTriggerRatio: number;

  constructor(options: SeedLinkClientOptions) {
    this.host = options.host;
    this.port = options.port;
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
        location: spec.location,
        channel: spec.channel,
        serverHost: this.host,
        port: this.port,
        state: 'desconectada',
        stateReason: `Conexión TCP persistente pendiente hacia ${this.host}:${this.port}.`,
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
        sampleRate: 20,
        lastEvaluatedMs: 0,
        emittedTimesByKey: new Map<string, number[]>(),
      });
    }
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.connect();

    // Supervise socket silence, real packet latency transitions, and reconnects (NO data polling!)
    this.watchdogTimer = setInterval(() => {
      if (this.stopped) return;
      const changed = this.refreshStalenessStates();
      const nowMs = Date.now();

      // If socket has been connected but completely silent across ALL streams for >45s, recycle TCP socket
      if (
        this.socket &&
        !this.socket.destroyed &&
        this.lastAnySocketByteMs > 0 &&
        nowMs - this.lastAnySocketByteMs > 45_000
      ) {
        this.socket.destroy(new Error('Silencio TCP >45 s sin frames SeedLink'));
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
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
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

  public markUsingFdsnFallback(stationId: string, active: boolean): void {
    const tel = this.telemetryByKey.get(stationId);
    if (!tel) return;
    tel.usingFdsnFallback = active;
  }

  private emitTelemetryNow(): void {
    this.lastTelemetryBroadcastMs = Date.now();
    this.onTelemetryChanged(this.getTelemetrySnapshot());
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.parser.reset();
    const socket = net.createConnection({ host: this.host, port: this.port, timeout: 12_000 });
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 10_000);
    this.socket = socket;

    socket.on('connect', () => {
      if (this.stopped) {
        socket.destroy();
        return;
      }
      const nowIso = new Date().toISOString();
      this.lastAnySocketByteMs = Date.now();
      this.reconnectAttempt = 0;

      // Ultra-low-latency 16-second backfill on first connect: primes 15s LTA immediately and locks onto live stream head within <1s
      const backfillIso = formatSeedLinkTimeUtc(Date.now() - 16_000);
      const commands: string[] = ['HELLO'];

      for (const spec of this.specs) {
        const id = `${spec.network}.${spec.code}`;
        const tel = this.telemetryByKey.get(id)!;
        tel.connectedAtUtc = nowIso;
        tel.lastError = null;
        if (tel.packetsReceived === 0) {
          tel.state = 'sin_datos_recientes';
          tel.stateReason = `TCP SeedLink conectado a ${this.host}:${this.port}; esperando primer paquete MiniSEED.`;
        }

        const locPrefix =
          spec.location && spec.location !== '--' && spec.location.trim() !== ''
            ? spec.location.trim()
            : '';
        commands.push(`STATION ${spec.code} ${spec.network}`);
        commands.push(`SELECT ${locPrefix}${spec.channel}.D`);
        if (tel.lastSequenceHex) {
          this.usedSeqResumeByKey.set(id, true);
          commands.push(`DATA ${tel.lastSequenceHex}`);
        } else {
          this.usedSeqResumeByKey.set(id, false);
          commands.push(`TIME ${backfillIso}`);
        }
      }
      commands.push('END');

      socket.write(`${commands.join('\r\n')}\r\n`);
      this.emitTelemetryNow();
    });

    socket.on('data', (chunk: Buffer) => {
      this.lastAnySocketByteMs = Date.now();
      const frames = this.parser.push(chunk);
      if (this.parser.handshakeLines.length > 0) {
        const hasError = this.parser.handshakeLines.some((line) => line === 'ERROR');
        if (hasError) {
          for (const spec of this.specs) {
            const id = `${spec.network}.${spec.code}`;
            if (this.usedSeqResumeByKey.get(id)) {
              const tel = this.telemetryByKey.get(id);
              if (tel) tel.lastSequenceHex = null;
              this.usedSeqResumeByKey.set(id, false);
            }
          }
        }
        this.parser.handshakeLines = [];
      }

      let processedAny = false;
      let stateChanged = false;
      for (const frame of frames) {
        if (frame.kind === 'data') {
          if (this.handleMiniSeedFrame(frame)) {
            stateChanged = true;
          }
          processedAny = true;
        }
      }
      if (processedAny && (stateChanged || Date.now() - this.lastTelemetryBroadcastMs >= 500)) {
        this.emitTelemetryNow();
      }
    });

    socket.on('timeout', () => {
      socket.destroy(new Error('Timeout TCP en sesión SeedLink'));
    });

    socket.on('error', (err) => {
      for (const tel of this.telemetryByKey.values()) {
        tel.state = 'desconectada';
        tel.lastError = err.message;
        tel.stateReason = `Error de socket SeedLink (${err.message}); reconexión automática en curso.`;
      }
      this.emitTelemetryNow();
    });

    socket.on('close', () => {
      this.socket = null;
      if (this.stopped) return;
      this.reconnectAttempt += 1;
      for (const tel of this.telemetryByKey.values()) {
        tel.state = 'desconectada';
        tel.reconnectCount += 1;
        tel.stateReason = tel.lastError
          ? `Sesión SeedLink cerrada (${tel.lastError}); reintentando automáticamente.`
          : 'Sesión SeedLink cerrada; reintentando conexión persistente.';
      }
      this.emitTelemetryNow();

      const delayMs = Math.min(30_000, 1_500 * Math.pow(2, Math.min(4, this.reconnectAttempt - 1)));
      this.reconnectTimer = setTimeout(() => this.connect(), delayMs);
    });
  }

  private handleMiniSeedFrame(frame: SeedLinkFrame): boolean {
    const summary = parseMiniSeedRecords(frame.miniSeedBytes);
    if (!summary || summary.sampleCount === 0 || summary.sampleRate <= 0) return false;

    const netCode = summary.network.trim();
    const staCode = summary.station.trim();
    const id = `${netCode}.${staCode}`;
    const spec = this.specByKey.get(id);
    const tel = this.telemetryByKey.get(id);
    const buf = this.buffersByKey.get(id);
    if (!spec || !tel || !buf) return false;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const startMs = new Date(summary.startTimeUtc).getTime();
    if (!Number.isFinite(startMs)) return false;

    const dtMs = 1000 / summary.sampleRate;
    const endSampleMs = startMs + (summary.sampleCount - 1) * dtMs;
    const latencySec = Math.max(0, Number(((nowMs - endSampleMs) / 1000).toFixed(1)));

    const prevState: SeedLinkConnectionState = tel.state;
    tel.lastPacketAtUtc = nowIso;
    tel.lastSampleAtUtc = new Date(endSampleMs).toISOString();
    tel.latencySec = latencySec;
    tel.packetsReceived += 1;
    tel.samplesReceived += summary.sampleCount;
    tel.sampleRateHz = summary.sampleRate;
    tel.lastSequenceHex = frame.sequenceHex;
    tel.location = summary.location || tel.location;
    tel.channel = summary.channel || tel.channel;
    tel.usingFdsnFallback = false;
    tel.lastError = null;
    tel.state = latencySec > 1.0 ? 'datos_retrasados' : 'conectada';
    tel.stateReason =
      tel.state === 'conectada'
        ? `Flujo SeedLink activo (${tel.packetsReceived} paquetes MiniSEED, latencia ${latencySec.toFixed(1)} s <= 1s).`
        : `Flujo SeedLink activo con datos retrasados (latencia ${latencySec.toFixed(1)} s > 1s).`;

    // Append chronologically into continuous ring buffer (avoid duplicate or out-of-order overlap)
    buf.sampleRate = summary.sampleRate;
    const lastExistingMs = buf.timesMs.length > 0 ? buf.timesMs[buf.timesMs.length - 1] : -Infinity;
    for (let i = 0; i < summary.samples.length; i++) {
      const sampleTimeMs = startMs + i * dtMs;
      if (sampleTimeMs > lastExistingMs + dtMs * 0.25) {
        buf.values.push(summary.samples[i]);
        buf.timesMs.push(sampleTimeMs);
      }
    }

    // Retain trailing ~180s continuous samples
    const maxSamples = Math.max(400, Math.round(summary.sampleRate * 180));
    if (buf.values.length > maxSamples) {
      const cut = buf.values.length - maxSamples;
      buf.values.splice(0, cut);
      buf.timesMs.splice(0, cut);
    }

    // Evaluate immediately for live/delayed packets (<=35s); throttle older backfill bursts lightly (60ms)
    const lastEvalWallMs = this.lastBackfillEvalMs.get(id) || 0;
    const shouldRunDetector = latencySec <= 35 || nowMs - lastEvalWallMs >= 60;
    let detections: DetectionResult[] = [];
    let picks: PhasePick[] = [];
    let peakVelMs: number | null = null;
    let peakWoodAndersonMm: number | null = null;
    let peakTimeMs: number | null = null;
    if (shouldRunDetector) {
      this.lastBackfillEvalMs.set(id, nowMs);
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
    spec: SeedLinkStationSpec,
    buf: StationSampleBuffer,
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

    // Walk backward from the newest sample to extract only the latest contiguous gap-free segment (up to 75s)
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
      'SeedLink RingServer',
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
    const socketAlive = Boolean(this.socket && !this.socket.destroyed && this.socket.writable);

    for (const tel of this.telemetryByKey.values()) {
      const prev = tel.state;
      const prevLat = tel.latencySec;
      if (!socketAlive) {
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
        const computedLatency = Number(Math.max(0, sampleAgeSec).toFixed(1));
        tel.latencySec = Number.isFinite(computedLatency) ? computedLatency : tel.latencySec;

        if (packetAgeSec > 90) {
          tel.state = 'sin_datos_recientes';
          tel.stateReason = `TCP SeedLink activo, pero sin nuevos paquetes MiniSEED en ${Math.round(packetAgeSec)} s.`;
        } else if ((tel.latencySec ?? 0) > 1.0) {
          tel.state = 'datos_retrasados';
          tel.stateReason = `Flujo SeedLink activo con datos retrasados (latencia ${(tel.latencySec ?? 0).toFixed(1)} s > 1s).`;
        } else {
          tel.state = 'conectada';
          tel.stateReason = `Flujo SeedLink activo (${tel.packetsReceived} paquetes MiniSEED, latencia ${(tel.latencySec ?? 0).toFixed(1)} s <= 1s).`;
        }
      }
      if (tel.state !== prev || (prevLat !== tel.latencySec && Math.abs((prevLat ?? 0) - (tel.latencySec ?? 0)) >= 0.5)) {
        changed = true;
      }
    }

    return changed;
  }
}
