import dgram from 'node:dgram';
import {
  bandPassFilter,
  computePeakWoodAndersonMm,
  DEFAULT_LIVE_STA_LTA_THRESHOLD,
  validateStaLtaThreshold,
} from '../src/lib/seismicProcessing.ts';
import {
  GQ_EVENT_THRESHOLD,
  checkGapResetGQ,
  runBetterAnalysisDetector,
} from '../src/lib/globalQuakeEngine.ts';
import type {
  DetectionResult,
  PhasePick,
  SeedLinkStationTelemetry,
} from '../src/types/seismic.ts';

export interface ParsedRsDatacastPacket {
  network: string;
  station: string;
  location: string;
  channel: string;
  startTimeMs: number;
  sampleRateHz: number | null;
  samples: number[];
}

/**
 * Parses official Raspberry Shake UDP DataCast / RSUDP tuple packets:
 *   e.g. "{'EHZ', 1734710400.000, -124, -120, ...}"
 * Or JSON packets:
 *   e.g. { "network": "AM", "station": "R0B80", "channel": "EHZ", "timestampSec": 1734710400.0, "sampleRateHz": 100, "samples": [...] }
 */
export function parseRaspberryShakeDatagram(
  rawInput: string | Record<string, unknown>,
  fallbackStationCode = 'R0B80'
): ParsedRsDatacastPacket | null {
  if (typeof rawInput === 'object' && rawInput !== null) {
    const netRaw = typeof rawInput.network === 'string' ? rawInput.network.trim().toUpperCase() : 'AM';
    const staRaw = typeof rawInput.station === 'string' ? rawInput.station.trim().toUpperCase() : fallbackStationCode;
    const locRaw = typeof rawInput.location === 'string' ? rawInput.location.trim() : '00';
    const chaRaw = typeof rawInput.channel === 'string' ? rawInput.channel.trim().toUpperCase() : 'EHZ';
    const tsSec =
      typeof rawInput.timestampSec === 'number'
        ? rawInput.timestampSec
        : typeof rawInput.timestamp === 'number'
        ? rawInput.timestamp
        : typeof rawInput.startTimeMs === 'number'
        ? rawInput.startTimeMs / 1000
        : NaN;
    const sr =
      typeof rawInput.sampleRateHz === 'number' && rawInput.sampleRateHz > 0
        ? rawInput.sampleRateHz
        : null;
    const rawSamples = Array.isArray(rawInput.samples)
      ? rawInput.samples.map(Number).filter((v) => Number.isFinite(v))
      : [];

    if (!staRaw || !chaRaw || !Number.isFinite(tsSec) || rawSamples.length === 0) {
      return null;
    }

    return {
      network: netRaw || 'AM',
      station: staRaw,
      location: locRaw || '00',
      channel: chaRaw,
      startTimeMs: Math.round(tsSec * 1000),
      sampleRateHz: sr,
      samples: rawSamples,
    };
  }

  const trimmed = String(rawInput).trim();
  if (!trimmed) return null;

  // Support JSON string
  if (trimmed.startsWith('{') && trimmed.includes('"')) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      return parseRaspberryShakeDatagram(parsed, fallbackStationCode);
    } catch {
      // fall through to RSUDP tuple parser
    }
  }

  // Native Raspberry Shake UDP tuple: {'EHZ', 1734710400.000, -12, 4, ...}
  const inner = trimmed.replace(/^[\s{[(]+|[\s}\])]+$/g, '');
  const parts = inner.split(',').map((p) => p.trim());
  if (parts.length < 3) return null;

  const chan = parts[0].replace(/^['"]|['"]$/g, '').trim().toUpperCase();
  const tsSec = Number(parts[1]);
  if (!/^[A-Z0-9]{2,4}$/.test(chan) || !Number.isFinite(tsSec) || tsSec <= 1_000_000_000) {
    return null;
  }

  const samples: number[] = [];
  for (let i = 2; i < parts.length; i++) {
    const val = Number(parts[i]);
    if (Number.isFinite(val)) {
      samples.push(val);
    }
  }
  if (samples.length === 0) return null;

  return {
    network: 'AM',
    station: fallbackStationCode.trim().toUpperCase() || 'R0B80',
    location: '00',
    channel: chan,
    startTimeMs: Math.round(tsSec * 1000),
    sampleRateHz: null,
    samples,
  };
}

interface RsStationBuffer {
  values: number[];
  timesMs: number[];
  sampleRateHz: number;
  lastPacketStartMs: number;
  lastPacketSampleCount: number;
  lastEvaluatedMs: number;
  emittedTimesByKey: Map<string, number[]>;
}

export interface RsProcessedBatch {
  stationId: string;
  telemetry: SeedLinkStationTelemetry;
  detections: DetectionResult[];
  picks: PhasePick[];
  peakVelMs: number | null;
  peakWoodAndersonMm?: number | null;
  peakTimeMs?: number | null;
}

/**
 * Ingests real 0.25s–1.0s Raspberry Shake DataCast packets (via UDP port or HTTP JSON bridge)
 * and executes continuous causal STA/LTA + P/S picking without inventing data.
 */
export class RaspberryShakeDatacastIngestor {
  private readonly udpPort: number;
  private readonly scaleCountsPerMs: number;
  private readonly telemetryByKey = new Map<string, SeedLinkStationTelemetry>();
  private readonly buffersByKey = new Map<string, RsStationBuffer>();
  private readonly onBatchProcessed: (batch: RsProcessedBatch) => void;
  private readonly onTelemetryChanged: (telemetryList: SeedLinkStationTelemetry[]) => void;

  private udpSocket: dgram.Socket | null = null;
  private udpListening = false;
  private udpBindError: string | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private staLtaTriggerRatio: number;

  constructor(options: {
    udpPort?: number;
    scaleCountsPerMs?: number;
    staLtaTriggerRatio?: number;
    onBatchProcessed: (batch: RsProcessedBatch) => void;
    onTelemetryChanged: (telemetryList: SeedLinkStationTelemetry[]) => void;
  }) {
    this.udpPort = options.udpPort ?? 8800;
    // Typical Raspberry Shake 4D/1D vertical geophone count sensitivity (~3.996e8 counts/(m/s))
    this.scaleCountsPerMs = options.scaleCountsPerMs ?? 3.996e8;
    this.staLtaTriggerRatio =
      validateStaLtaThreshold(options.staLtaTriggerRatio ?? DEFAULT_LIVE_STA_LTA_THRESHOLD).value;
    this.onBatchProcessed = options.onBatchProcessed;
    this.onTelemetryChanged = options.onTelemetryChanged;
  }

  public start(): void {
    if (!this.udpSocket) {
      try {
        const sock = dgram.createSocket('udp4');
        this.udpSocket = sock;

        sock.on('listening', () => {
          this.udpListening = true;
          this.udpBindError = null;
        });

        sock.on('message', (msg, rinfo) => {
          const text = msg.toString('utf8');
          const parsed = parseRaspberryShakeDatagram(text, 'RSUDP');
          if (!parsed) return;
          this.ingestPacket(parsed, rinfo.address, rinfo.port);
        });

        sock.on('error', (err) => {
          this.udpListening = false;
          this.udpBindError = err.message;
        });

        sock.bind(this.udpPort, '0.0.0.0');
      } catch (err) {
        this.udpBindError = err instanceof Error ? err.message : 'UDP bind error';
      }
    }

    if (!this.watchdogTimer) {
      this.watchdogTimer = setInterval(() => {
        const changed = this.refreshStalenessStates();
        if (changed) {
          this.onTelemetryChanged(this.getTelemetrySnapshot());
        }
      }, 1_000);
    }
  }

  public stop(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.udpSocket) {
      try {
        this.udpSocket.close();
      } catch {
        // ignore close error
      }
      this.udpSocket = null;
      this.udpListening = false;
    }
  }

  public getListenerInfo(): { udpPort: number; udpListening: boolean; udpBindError: string | null } {
    return {
      udpPort: this.udpPort,
      udpListening: this.udpListening,
      udpBindError: this.udpBindError,
    };
  }

  public getTelemetrySnapshot(): SeedLinkStationTelemetry[] {
    this.refreshStalenessStates();
    return Array.from(this.telemetryByKey.values()).map((t) => ({ ...t }));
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

  public ingestPacket(
    packet: ParsedRsDatacastPacket,
    remoteHost = 'datacast',
    remotePort = this.udpPort
  ): RsProcessedBatch | null {
    const stationId = `${packet.network}.${packet.station}`;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    let buf = this.buffersByKey.get(stationId);
    let tel = this.telemetryByKey.get(stationId);

    if (!buf) {
      buf = {
        values: [],
        timesMs: [],
        sampleRateHz: packet.sampleRateHz ?? 100,
        lastPacketStartMs: 0,
        lastPacketSampleCount: 0,
        lastEvaluatedMs: 0,
        emittedTimesByKey: new Map<string, number[]>(),
      };
      this.buffersByKey.set(stationId, buf);
    }

    // Infer exact sample rate from packet spacing if explicit sampleRateHz was omitted (e.g. 25 samples / 0.25s = 100 Hz)
    if (packet.sampleRateHz && packet.sampleRateHz > 0) {
      buf.sampleRateHz = packet.sampleRateHz;
    } else if (
      buf.lastPacketStartMs > 0 &&
      buf.lastPacketSampleCount > 0 &&
      packet.startTimeMs > buf.lastPacketStartMs
    ) {
      const deltaSec = (packet.startTimeMs - buf.lastPacketStartMs) / 1000;
      if (deltaSec >= 0.1 && deltaSec <= 5.0) {
        const inferred = Math.round(buf.lastPacketSampleCount / deltaSec);
        if (inferred >= 20 && inferred <= 250) {
          buf.sampleRateHz = inferred;
        }
      }
    }

    buf.lastPacketStartMs = packet.startTimeMs;
    buf.lastPacketSampleCount = packet.samples.length;

    const dtMs = 1000 / buf.sampleRateHz;
    const lastExistingMs = buf.timesMs.length > 0 ? buf.timesMs[buf.timesMs.length - 1] : -Infinity;
    for (let i = 0; i < packet.samples.length; i++) {
      const tMs = packet.startTimeMs + i * dtMs;
      if (tMs > lastExistingMs + dtMs * 0.25) {
        buf.values.push(packet.samples[i]);
        buf.timesMs.push(tMs);
      }
    }

    const maxSamples = Math.max(2000, Math.round(buf.sampleRateHz * 180));
    if (buf.values.length > maxSamples) {
      const cut = buf.values.length - maxSamples;
      buf.values.splice(0, cut);
      buf.timesMs.splice(0, cut);
    }

    const endSampleMs = packet.startTimeMs + (packet.samples.length - 1) * dtMs;
    const latencySec = Math.max(0, Number(((nowMs - endSampleMs) / 1000).toFixed(2)));
    const state = latencySec > 1.0 ? 'datos_retrasados' : 'conectada';

    if (!tel) {
      tel = {
        stationId,
        network: packet.network,
        station: packet.station,
        location: packet.location,
        channel: packet.channel,
        serverHost: remoteHost,
        port: remotePort,
        protocol: 'RS DataCast UDP/HTTP',
        state,
        stateReason:
          state === 'conectada'
            ? `DataCast RS activo en tiempo real (${buf.sampleRateHz} Hz, latencia ${latencySec.toFixed(1)} s <= 1s).`
            : `DataCast RS con retraso (${buf.sampleRateHz} Hz, latencia ${latencySec.toFixed(1)} s > 1s).`,
        connectedAtUtc: nowIso,
        lastPacketAtUtc: nowIso,
        lastSampleAtUtc: new Date(endSampleMs).toISOString(),
        latencySec,
        packetsReceived: 1,
        samplesReceived: packet.samples.length,
        sampleRateHz: buf.sampleRateHz,
        lastSequenceHex: null,
        reconnectCount: 0,
        usingFdsnFallback: false,
        lastError: null,
      };
      this.telemetryByKey.set(stationId, tel);
    } else {
      tel.channel = packet.channel;
      tel.location = packet.location;
      tel.serverHost = remoteHost;
      tel.port = remotePort;
      tel.protocol = 'RS DataCast UDP/HTTP';
      tel.lastPacketAtUtc = nowIso;
      tel.lastSampleAtUtc = new Date(endSampleMs).toISOString();
      tel.latencySec = latencySec;
      tel.packetsReceived += 1;
      tel.samplesReceived += packet.samples.length;
      tel.sampleRateHz = buf.sampleRateHz;
      tel.lastError = null;
      tel.state = state;
      tel.stateReason =
        state === 'conectada'
          ? `DataCast RS activo en tiempo real (${tel.packetsReceived} paquetes, ${packet.samples.length} muestras/paquete, latencia ${latencySec.toFixed(1)} s <= 1s).`
          : `DataCast RS con retraso (latencia ${latencySec.toFixed(1)} s > 1s).`;
    }

    // Only process Z-like vertical channels for primary STA/LTA + ML
    const isVertical = packet.channel.endsWith('Z');
    let detections: DetectionResult[] = [];
    let picks: PhasePick[] = [];
    let peakVelMs: number | null = null;
    let peakWoodAndersonMm: number | null = null;
    let peakTimeMs: number | null = null;

    if (isVertical && buf.values.length >= Math.max(400, Math.round(buf.sampleRateHz * 15.6))) {
      const expectedDtMs = 1000 / buf.sampleRateHz;
      const maxSegLen = Math.round(buf.sampleRateHz * 75);
      let segStartIdx = buf.values.length - 1;
      while (segStartIdx > 0 && buf.values.length - segStartIdx < maxSegLen) {
        const gap = buf.timesMs[segStartIdx] - buf.timesMs[segStartIdx - 1];
        if (gap > expectedDtMs * 3.5) break;
        segStartIdx--;
      }
      const segValues = buf.values.slice(segStartIdx);
      if (segValues.length >= Math.round(buf.sampleRateHz * 15.6)) {
        const segStartMs = buf.timesMs[segStartIdx];
        const sampleEndIso = new Date(endSampleMs).toISOString();
        const gapReset =
          segStartIdx > 0
            ? checkGapResetGQ(buf.timesMs[segStartIdx - 1], buf.timesMs[segStartIdx])
            : { shouldReset: false, gapMs: 0 };
        if (gapReset.shouldReset) {
          buf.emittedTimesByKey.clear();
        }
        const raw = runBetterAnalysisDetector(
          segValues,
          buf.sampleRateHz,
          new Date(segStartMs).toISOString(),
          packet.network,
          packet.station,
          packet.channel,
          'Raspberry Shake DataCast',
          {
            eventThreshold: Math.max(GQ_EVENT_THRESHOLD, this.staLtaTriggerRatio / 1.3),
            detectSecondarySWave: true,
            sensitivityCountsPerMs: this.scaleCountsPerMs,
          }
        );

        const newWatermarkMs = buf.timesMs[buf.timesMs.length - 1];
        const minNewDetPMs = Math.max(segStartMs, newWatermarkMs - 30_000);
        const minNewSMs = Math.max(segStartMs, newWatermarkMs - 68_000);
        const hasRecentOrSameEmission = (key: string, tMs: number, tolMs = 6_000): boolean => {
          const prevList = buf!.emittedTimesByKey.get(key) || [];
          const pruned = prevList.filter((prevMs) => newWatermarkMs - prevMs <= 180_000);
          if (pruned.some((prevMs) => Math.abs(prevMs - tMs) <= tolMs)) {
            buf!.emittedTimesByKey.set(key, pruned);
            return true;
          }
          pruned.push(tMs);
          if (pruned.length > 40) pruned.splice(0, pruned.length - 40);
          buf!.emittedTimesByKey.set(key, pruned);
          return false;
        };

        detections = raw.detections
          .filter((d) => {
            const tMs = new Date(d.detectedAtUtc).getTime();
            if (!Number.isFinite(tMs) || tMs < minNewDetPMs) return false;
            return !hasRecentOrSameEmission(`det:${stationId}`, tMs);
          })
          .map((d) => ({
            ...d,
            packetArrivalUtc: nowIso,
            sampleEndUtc: sampleEndIso,
          }));

        // Emit P picks first so causal S-phase validation compares against actually emitted P arrivals
        const priorEmittedSTimes = buf.emittedTimesByKey.get(`pick:S:${stationId}`) || [];
        const acceptedPPicks = raw.picks
          .filter((p) => p.phaseType === 'P')
          .filter((p) => {
            const tMs = new Date(p.arrivalTimeUtc).getTime();
            if (!Number.isFinite(tMs) || tMs < minNewDetPMs) return false;
            if (priorEmittedSTimes.some((st) => newWatermarkMs - st <= 180_000 && Math.abs(st - tMs) <= 6_000)) {
              return false;
            }
            return !hasRecentOrSameEmission(`pick:P:${stationId}`, tMs);
          });

        const emittedPTimes = buf.emittedTimesByKey.get(`pick:P:${stationId}`) || [];
        const acceptedSPicks = raw.picks
          .filter((p) => p.phaseType === 'S')
          .filter((p) => {
            const tMs = new Date(p.arrivalTimeUtc).getTime();
            if (!Number.isFinite(tMs) || tMs < minNewSMs) return false;
            if (emittedPTimes.some((pt) => tMs - pt >= -2_500 && tMs - pt < 450)) return false;
            const hasPairedP = emittedPTimes.some(
              (pt) => tMs - pt >= 450 && tMs - pt <= 68_000 && (newWatermarkMs - tMs <= 40_000 || newWatermarkMs - pt <= 68_000)
            );
            if (!hasPairedP) return false;
            return !hasRecentOrSameEmission(`pick:S:${stationId}`, tMs);
          });

        picks = [...acceptedPPicks, ...acceptedSPicks].map((p) => ({
          ...p,
          packetArrivalUtc: nowIso,
          sampleEndUtc: sampleEndIso,
        }));

        const recentRawPickTimesMs = raw.picks
          .map((p) => new Date(p.arrivalTimeUtc).getTime())
          .filter((t) => Number.isFinite(t) && t >= segStartMs && newWatermarkMs - t <= 72_000);
        const activeEmittedPTimes = (buf.emittedTimesByKey.get(`pick:P:${stationId}`) || [])
          .filter((t) => Number.isFinite(t) && t >= segStartMs && newWatermarkMs - t <= 72_000);
        const anchorPickTimesMs = Array.from(new Set([...recentRawPickTimesMs, ...activeEmittedPTimes]));

        if (anchorPickTimesMs.length > 0 || detections.length > 0) {
          const hp = bandPassFilter(segValues, buf.sampleRateHz, 1.0, 8.0, 4, 2);
          let ampStartIdx = Math.max(0, hp.length - Math.round(buf.sampleRateHz * 25));
          let ampEndIdx = hp.length - 1;
          if (anchorPickTimesMs.length > 0) {
            const minPickMs = Math.min(...anchorPickTimesMs);
            const maxPickMs = Math.max(...anchorPickTimesMs);
            ampStartIdx = Math.max(0, Math.floor(((minPickMs - segStartMs) / 1000 - 1.0) * buf.sampleRateHz));
            ampEndIdx = Math.min(hp.length - 1, Math.ceil(((maxPickMs - segStartMs) / 1000 + 55.0) * buf.sampleRateHz));
          }
          let peakCounts = 0;
          for (let i = ampStartIdx; i <= ampEndIdx; i++) {
            const a = Math.abs(hp[i]);
            if (a > peakCounts) peakCounts = a;
          }
          peakVelMs = peakCounts > 0 ? peakCounts / this.scaleCountsPerMs : null;
          if (this.scaleCountsPerMs > 0) {
            const wa = computePeakWoodAndersonMm(
              segValues,
              buf.sampleRateHz,
              this.scaleCountsPerMs,
              ampStartIdx,
              ampEndIdx
            );
            peakWoodAndersonMm = wa.peakWoodAndersonMm > 0 ? wa.peakWoodAndersonMm : null;
            if (peakWoodAndersonMm !== null) {
              peakTimeMs = Math.round(segStartMs + (wa.peakSampleIdx / buf.sampleRateHz) * 1000);
            }
          }
        }

        buf.lastEvaluatedMs = newWatermarkMs;
      }
    }

    const batch: RsProcessedBatch = {
      stationId,
      telemetry: { ...tel },
      detections,
      picks,
      peakVelMs,
      peakWoodAndersonMm,
      peakTimeMs,
    };
    this.onBatchProcessed(batch);
    return batch;
  }

  private refreshStalenessStates(): boolean {
    const nowMs = Date.now();
    let changed = false;
    for (const tel of this.telemetryByKey.values()) {
      const prev = tel.state;
      const prevLat = tel.latencySec;
      if (!tel.lastPacketAtUtc) continue;
      const packetAgeSec = (nowMs - new Date(tel.lastPacketAtUtc).getTime()) / 1000;
      const sampleAgeSec = tel.lastSampleAtUtc
        ? (nowMs - new Date(tel.lastSampleAtUtc).getTime()) / 1000
        : packetAgeSec;
      const realLatencySec = Number.isFinite(sampleAgeSec)
        ? Math.max(0, Number(sampleAgeSec.toFixed(2)))
        : Math.max(0, Number(packetAgeSec.toFixed(2)));
      tel.latencySec = realLatencySec;

      if (packetAgeSec > 15) {
        tel.state = 'sin_datos_recientes';
        tel.stateReason = `Sin nuevos paquetes DataCast RS desde hace ${Math.round(packetAgeSec)} s (latencia actual ${realLatencySec.toFixed(1)} s).`;
      } else if (realLatencySec > 1.0) {
        tel.state = 'datos_retrasados';
        tel.stateReason = `DataCast RS con retraso (latencia ${realLatencySec.toFixed(1)} s > 1s).`;
      } else {
        tel.state = 'conectada';
        tel.stateReason = `DataCast RS activo en tiempo real (latencia ${realLatencySec.toFixed(1)} s <= 1s).`;
      }
      if (tel.state !== prev || (prevLat !== tel.latencySec && Math.abs((prevLat ?? 0) - tel.latencySec) >= 0.5)) {
        changed = true;
      }
    }
    return changed;
  }
}
