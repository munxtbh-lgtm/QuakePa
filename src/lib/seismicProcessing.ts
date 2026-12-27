import type {
  DetectionResult,
  EarlyCandidateCompatibilitySummary,
  HypocenterSolution,
  MagnitudeEstimate,
  MagnitudeType,
  PhaseAssociationResult,
  PhasePick,
  PipelineLatencyMetrics,
  SeismicStation,
} from '../types/seismic.ts';
import { haversineKm } from './geoPanama.ts';
import {
  createNewClustersGQ,
  findHypocenterGQ,
  type GQExactPickedEvent,
} from './globalQuakeEngine.ts';

export interface MiniSeedSummary {
  station: string;
  network: string;
  channel: string;
  location: string;
  startTimeUtc: string;
  lastSampleTimeUtc?: string;
  recordCount?: number;
  sampleRate: number;
  sampleCount: number;
  samples: number[];
  encoding: number;
}

function readBtime(buf: Uint8Array, offset: number): string {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const year = view.getUint16(offset, false);
  const doy = view.getUint16(offset + 2, false);
  const hour = buf[offset + 4];
  const min = buf[offset + 5];
  const sec = buf[offset + 6];
  const tenThousandths = view.getUint16(offset + 8, false);
  const ms = Math.round(tenThousandths / 10);
  const date = new Date(Date.UTC(year, 0, 1, hour, min, sec, ms));
  date.setUTCDate(date.getUTCDate() + (doy - 1));
  return date.toISOString();
}

function decodeSteim1(
  buf: Uint8Array,
  dataOffset: number,
  recordLen: number,
  numSamples: number
): number[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const samples: number[] = [];
  let currentValue = 0;

  for (let frameOffset = dataOffset; frameOffset + 64 <= recordLen; frameOffset += 64) {
    const nibblesWord = view.getUint32(frameOffset, false);
    const isFirstFrame = frameOffset === dataOffset;

    if (isFirstFrame && frameOffset + 12 < recordLen) {
      currentValue = view.getInt32(frameOffset + 4, false);
    }

    for (let w = 0; w < 16; w++) {
      if (isFirstFrame && w < 3) continue;
      if (samples.length >= numSamples) break;
      const shift = (15 - w) * 2;
      const nibble = (nibblesWord >>> shift) & 0x3;
      const wordOffset = frameOffset + w * 4;
      if (nibble === 0) continue;
      if (nibble === 1) {
        for (let b = 0; b < 4 && samples.length < numSamples; b++) {
          const diff = view.getInt8(wordOffset + b);
          currentValue = samples.length === 0 ? currentValue : currentValue + diff;
          samples.push(currentValue);
        }
      } else if (nibble === 2) {
        for (let h = 0; h < 2 && samples.length < numSamples; h++) {
          const diff = view.getInt16(wordOffset + h * 2, false);
          currentValue = samples.length === 0 ? currentValue : currentValue + diff;
          samples.push(currentValue);
        }
      } else if (nibble === 3) {
        const diff = view.getInt32(wordOffset, false);
        currentValue = samples.length === 0 ? currentValue : currentValue + diff;
        samples.push(currentValue);
      }
    }
  }
  return samples;
}

function decodeSteim2(
  buf: Uint8Array,
  dataOffset: number,
  recordLen: number,
  numSamples: number
): number[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const samples: number[] = [];
  let currentValue = 0;

  const signExtend = (val: number, bits: number): number => {
    const shift = 32 - bits;
    return (val << shift) >> shift;
  };

  for (let frameOffset = dataOffset; frameOffset + 64 <= recordLen; frameOffset += 64) {
    const nibblesWord = view.getUint32(frameOffset, false);
    const isFirstFrame = frameOffset === dataOffset;

    if (isFirstFrame && frameOffset + 12 < recordLen) {
      currentValue = view.getInt32(frameOffset + 4, false);
    }

    for (let w = 0; w < 16; w++) {
      if (isFirstFrame && w < 3) continue;
      if (samples.length >= numSamples) break;
      const nibble = (nibblesWord >>> ((15 - w) * 2)) & 0x3;
      const wordOffset = frameOffset + w * 4;
      const word = view.getInt32(wordOffset, false);
      const uword = view.getUint32(wordOffset, false);

      if (nibble === 0) continue;
      const pushDiff = (diff: number) => {
        if (samples.length === 0) {
          samples.push(currentValue);
        } else {
          currentValue += diff;
          samples.push(currentValue);
        }
      };

      if (nibble === 1) {
        for (let b = 0; b < 4 && samples.length < numSamples; b++) {
          pushDiff(view.getInt8(wordOffset + b));
        }
      } else if (nibble === 2) {
        const dnib = (uword >>> 30) & 0x3;
        if (dnib === 1) {
          pushDiff(signExtend(word, 30));
        } else if (dnib === 2) {
          for (let i = 0; i < 2 && samples.length < numSamples; i++) {
            pushDiff(signExtend(word >> (15 - i * 15), 15));
          }
        } else if (dnib === 3) {
          for (let i = 0; i < 3 && samples.length < numSamples; i++) {
            pushDiff(signExtend(word >> (20 - i * 10), 10));
          }
        }
      } else if (nibble === 3) {
        const dnib = (uword >>> 30) & 0x3;
        if (dnib === 0) {
          for (let i = 0; i < 5 && samples.length < numSamples; i++) {
            pushDiff(signExtend(word >> (24 - i * 6), 6));
          }
        } else if (dnib === 1) {
          for (let i = 0; i < 6 && samples.length < numSamples; i++) {
            pushDiff(signExtend(word >> (25 - i * 5), 5));
          }
        } else if (dnib === 2) {
          for (let i = 0; i < 7 && samples.length < numSamples; i++) {
            pushDiff(signExtend(word >> (24 - i * 4), 4));
          }
        }
      }
    }
  }
  return samples;
}

/**
 * Parses standard 512/4096-byte MiniSEED v2 data records returned by FDSN Dataselect.
 * Used internally for signal detection and picking (never rendered as waveform charts in UI).
 */
export function parseMiniSeedRecords(rawBytes: Uint8Array): MiniSeedSummary | null {
  if (rawBytes.length < 64) return null;
  const dec = new TextDecoder('ascii');
  let offset = 0;
  let meta: Omit<MiniSeedSummary, 'samples' | 'sampleCount' | 'lastSampleTimeUtc' | 'recordCount'> | null = null;
  const allSamples: number[] = [];
  let recordCount = 0;
  let lastSampleEndMs: number | null = null;

  while (offset + 64 <= rawBytes.length) {
    const rec = rawBytes.subarray(offset);
    const view = new DataView(rec.buffer, rec.byteOffset, rec.byteLength);
    const station = dec.decode(rec.subarray(8, 13)).trim();
    const location = dec.decode(rec.subarray(13, 15)).trim();
    const channel = dec.decode(rec.subarray(15, 18)).trim();
    const network = dec.decode(rec.subarray(18, 20)).trim();
    const startTimeUtc = readBtime(rec, 20);
    const numSamples = view.getUint16(30, false);
    const srFactor = view.getInt16(32, false);
    const srMult = view.getInt16(34, false);
    const sampleRate =
      srFactor > 0 && srMult > 0
        ? srFactor * srMult
        : srFactor > 0 && srMult < 0
        ? -srFactor / srMult
        : srFactor < 0 && srMult > 0
        ? -srMult / srFactor
        : srFactor < 0 && srMult < 0
        ? 1 / (srFactor * srMult)
        : 20;
    const dataOffset = view.getUint16(44, false) || 64;
    const blocketteOffset = view.getUint16(46, false);

    let encoding = 11;
    let recordLen = 512;
    if (blocketteOffset >= 48 && blocketteOffset + 8 <= rec.length) {
      const bType = view.getUint16(blocketteOffset, false);
      if (bType === 1000) {
        encoding = rec[blocketteOffset + 4];
        const recLenPow = rec[blocketteOffset + 6];
        if (recLenPow >= 8 && recLenPow <= 14) {
          recordLen = 1 << recLenPow;
        }
      }
    }

    if (offset + recordLen > rawBytes.length) break;
    if (!meta) {
      meta = { station, network, channel, location, startTimeUtc, sampleRate, encoding };
    }

    let decoded: number[] = [];
    if (encoding === 10) {
      decoded = decodeSteim1(rec, dataOffset, recordLen, numSamples);
    } else if (encoding === 11) {
      decoded = decodeSteim2(rec, dataOffset, recordLen, numSamples);
    } else if (encoding === 3) {
      for (let p = dataOffset; p + 4 <= recordLen && decoded.length < numSamples; p += 4) {
        decoded.push(view.getInt32(p, false));
      }
    } else if (encoding === 4) {
      for (let p = dataOffset; p + 4 <= recordLen && decoded.length < numSamples; p += 4) {
        decoded.push(view.getFloat32(p, false));
      }
    }

    if (decoded.length > 0) {
      recordCount += 1;
      const recStartMs = new Date(startTimeUtc).getTime();
      if (Number.isFinite(recStartMs) && sampleRate > 0) {
        const recEndMs = recStartMs + ((decoded.length - 1) / sampleRate) * 1000;
        if (lastSampleEndMs === null || recEndMs > lastSampleEndMs) {
          lastSampleEndMs = recEndMs;
        }
      }
      for (const s of decoded) allSamples.push(s);
    }
    offset += recordLen;
  }

  if (!meta || allSamples.length === 0) return null;
  return {
    ...meta,
    lastSampleTimeUtc: lastSampleEndMs !== null ? new Date(lastSampleEndMs).toISOString() : undefined,
    recordCount,
    sampleCount: allSamples.length,
    samples: allSamples,
  };
}

export interface StaLtaParams {
  staSec: number;
  ltaSec: number;
  triggerRatio: number;
  detriggerRatio: number;
}

export const DEFAULT_LIVE_STA_LTA_THRESHOLD = 7.0;
export const MIN_STA_LTA_THRESHOLD = 2.0;
export const MAX_STA_LTA_THRESHOLD = 25.0;

export const DEFAULT_STA_LTA_PARAMS: StaLtaParams = {
  staSec: 1.0,
  ltaSec: 15.0,
  triggerRatio: DEFAULT_LIVE_STA_LTA_THRESHOLD,
  detriggerRatio: 1.8,
};

export function validateStaLtaThreshold(raw: unknown): {
  valid: boolean;
  value: number;
  error?: string;
} {
  if (raw === null || raw === undefined || raw === '') {
    return {
      valid: false,
      value: DEFAULT_LIVE_STA_LTA_THRESHOLD,
      error: `Debe introducir un valor numérico entre ${MIN_STA_LTA_THRESHOLD.toFixed(1)} y ${MAX_STA_LTA_THRESHOLD.toFixed(1)}.`,
    };
  }
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num)) {
    return {
      valid: false,
      value: DEFAULT_LIVE_STA_LTA_THRESHOLD,
      error: 'El umbral STA/LTA debe ser un número válido (ej. 7.0).',
    };
  }
  if (num < MIN_STA_LTA_THRESHOLD || num > MAX_STA_LTA_THRESHOLD) {
    return {
      valid: false,
      value: DEFAULT_LIVE_STA_LTA_THRESHOLD,
      error: `El umbral STA/LTA permitido está entre ${MIN_STA_LTA_THRESHOLD.toFixed(1)} y ${MAX_STA_LTA_THRESHOLD.toFixed(1)}.`,
    };
  }
  return {
    valid: true,
    value: Number(num.toFixed(2)),
  };
}

/**
 * Two-stage recursive IIR high-pass filter (-40 dB/decade, default 1.2 Hz) that removes DC offset
 * and low-frequency ocean microseisms (0.1–0.4 Hz) so P and S body waves trigger cleanly.
 */
export function highPassFilter(
  samples: number[],
  sampleRate: number,
  cutoffHz: number = 1.2,
  passes: number = 2
): number[] {
  if (samples.length < 2 || sampleRate <= 0 || cutoffHz <= 0) return samples;
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * cutoffHz);
  const alpha = rc / (rc + dt);
  let cur = samples;
  for (let p = 0; p < Math.max(1, passes); p++) {
    const out = new Array<number>(cur.length);
    out[0] = 0;
    for (let i = 1; i < cur.length; i++) {
      out[i] = alpha * (out[i - 1] + cur[i] - cur[i - 1]);
    }
    cur = out;
  }
  return cur;
}

/**
 * Recursive IIR low-pass filter used as the upper corner of the regional body-wave bandpass
 * to attenuate high-frequency urban spikes and cultural/machinery noise above ~8 Hz.
 */
export function lowPassFilter(
  samples: number[],
  sampleRate: number,
  cutoffHz: number = 8.0,
  passes: number = 2
): number[] {
  if (samples.length < 2 || sampleRate <= 0 || cutoffHz <= 0) return samples;
  // Never filter above 42% of sampling rate (respect Nyquist safety margin)
  const safeCut = Math.min(cutoffHz, sampleRate * 0.42);
  if (safeCut <= 0) return samples;
  const dt = 1 / sampleRate;
  const rc = 1 / (2 * Math.PI * safeCut);
  const alpha = dt / (rc + dt);
  let cur = samples;
  for (let p = 0; p < Math.max(1, passes); p++) {
    const out = new Array<number>(cur.length);
    out[0] = cur[0];
    for (let i = 1; i < cur.length; i++) {
      out[i] = out[i - 1] + alpha * (cur[i] - out[i - 1]);
    }
    cur = out;
  }
  return cur;
}

/**
 * Standard regional short-period bandpass filter (default 1.0–8.0 Hz, aligned with
 * USGS/IGC-UP body-wave picking practice): suppresses ocean microseisms (0.1–0.5 Hz)
 * and high-frequency cultural/instrumental spikes while preserving local/regional P and S waves.
 */
export function bandPassFilter(
  samples: number[],
  sampleRate: number,
  lowCutHz: number = 1.0,
  highCutHz: number = 8.0,
  hpPasses: number = 4,
  lpPasses: number = 2
): number[] {
  if (samples.length < 2 || sampleRate <= 0) return samples;
  const hp = highPassFilter(samples, sampleRate, lowCutHz, hpPasses);
  if (highCutHz > lowCutHz && highCutHz < sampleRate * 0.45) {
    return lowPassFilter(hp, sampleRate, highCutHz, lpPasses);
  }
  return hp;
}

/**
 * Runs a classic seismic STA/LTA (Short-Term Average / Long-Term Average) trigger
 * on bandpass-filtered (1.0–8.0 Hz) time-series counts and extracts P/S candidate picks.
 * Causal optimization: once the minimum sustained signal duration is verified against spikes,
 * detections and P picks are emitted immediately instead of blocking 10–20s until detrigger.
 */
export function runStaLtaDetector(
  samples: number[],
  sampleRate: number,
  startTimeUtc: string,
  network: string,
  station: string,
  channel: string,
  dataSource: DetectionResult['dataSource'],
  params: StaLtaParams = DEFAULT_STA_LTA_PARAMS,
  isSimulated: boolean = false
): { detections: DetectionResult[]; picks: PhasePick[] } {
  if (samples.length < Math.max(20, Math.floor(sampleRate * 4)) || sampleRate <= 0) {
    return { detections: [], picks: [] };
  }

  const processingStartUtc = new Date().toISOString();
  // Standard regional body-wave bandpass 1.0–8.0 Hz (4-stage 1.0 Hz HP + 2-stage 8.0 Hz LP):
  // rejects Panama ocean microseisms (0.1–0.5 Hz), drift, and high-frequency cultural spikes.
  const filtered = bandPassFilter(samples, sampleRate, 1.0, 8.0, 4, 2);
  const mean = filtered.reduce((acc, v) => acc + v, 0) / filtered.length;
  const energy = filtered.map((v) => Math.abs(v - mean));

  const nSta = Math.max(2, Math.round(params.staSec * sampleRate));
  const nLta = Math.max(nSta + 4, Math.round(params.ltaSec * sampleRate));
  const startMs = new Date(startTimeUtc).getTime();
  if (!Number.isFinite(startMs)) {
    return { detections: [], picks: [] };
  }

  const detections: DetectionResult[] = [];
  const picks: PhasePick[] = [];

  let staSum = 0;
  let ltaSum = 0;
  let triggered = false;
  let activeTriggerEmitted = false;
  const activeState: { detection: DetectionResult | null; pPick: PhasePick | null } = {
    detection: null,
    pPick: null,
  };
  let activeIsPostDetriggerS = false;
  let maxRatio = 0;
  let triggerIndex = -1;
  let lastPPickIndex = -Infinity;
  let lastPAlreadyHasS = false;
  const minSustainedSamples = Math.max(3, Math.round(sampleRate * 0.18));

  const walkBackSOnset = (
    pIdx: number,
    sSearchStart: number,
    peakSIdx: number,
    peakSEnergy: number,
    ltaRef: number
  ) => {
    const pPeak = energy[pIdx] || 1;
    const codaWinStart = Math.max(pIdx + Math.round(sampleRate * 0.6), sSearchStart - Math.round(sampleRate * 2));
    let codaSum = 0;
    let codaCnt = 0;
    for (let k = codaWinStart; k < Math.max(codaWinStart + 1, Math.min(sSearchStart, peakSIdx)); k++) {
      codaSum += energy[k];
      codaCnt++;
    }
    const codaBaseline = codaCnt > 0 ? codaSum / codaCnt : pPeak * 0.7;
    const onsetThreshold = Math.max(codaBaseline * 1.55, peakSEnergy * 0.28);
    const minSOnsetIdx = pIdx + Math.max(1, Math.round(sampleRate * 0.6));
    const backLimit = Math.max(sSearchStart, minSOnsetIdx, peakSIdx - Math.round(sampleRate * 4.5));
    let sOnsetIdx = Math.max(minSOnsetIdx, peakSIdx);
    const winHalf = Math.max(1, Math.round(sampleRate * 0.2));
    for (let k = backLimit; k <= peakSIdx; k++) {
      let localAvg = 0;
      let nWin = 0;
      for (let w = k; w <= Math.min(peakSIdx, k + winHalf); w++) {
        localAvg += energy[w];
        nWin++;
      }
      if (nWin > 0 && localAvg / nWin >= onsetThreshold) {
        sOnsetIdx = k;
        break;
      }
    }

    const sClarity = peakSEnergy / Math.max(codaBaseline, ltaRef, 1e-6);
    const sUnc = Number(
      Math.max(0.35, Math.min(0.95, 1.15 - Math.min(0.8, (sClarity - 1.5) * 0.14))).toFixed(2)
    );
    picks.push({
      id: `pick-S-${network}-${station}-${sOnsetIdx}`,
      station,
      network,
      channel,
      arrivalTimeUtc: new Date(startMs + (sOnsetIdx / sampleRate) * 1000).toISOString(),
      phaseType: 'S',
      quality: sClarity >= 3.2 ? 'Emergente (e)' : 'Estimada',
      uncertaintySec: sUnc,
      method: isSimulated
        ? 'Picado simulado inicio envolvente S'
        : 'Picado automático inicio de fase S (anti-coda)',
      snr: Number((peakSEnergy / Math.max(ltaRef, 1e-6)).toFixed(2)),
      processingStartUtc,
      detectedAtWallUtc: new Date().toISOString(),
      isSimulated,
    });
  };

  const verifySustainedWaveform = (endIdx: number): boolean => {
    const scanStart = Math.max(1, triggerIndex - nSta + 1);
    const preEnd = Math.max(1, triggerIndex - Math.floor(nSta * 0.5));
    const preStart = Math.max(1, preEnd - Math.min(nLta, Math.round(sampleRate * 4.5)));
    let preDiffSum = 0;
    let preValSum = 0;
    let preDiffCnt = 0;
    for (let k = preStart; k < preEnd; k++) {
      preDiffSum += Math.abs(samples[k] - samples[k - 1]);
      preValSum += samples[k];
      preDiffCnt++;
    }
    const preMeanDiff = preDiffCnt > 0 ? preDiffSum / preDiffCnt : 0;
    const preMeanVal = preDiffCnt > 0 ? preValSum / preDiffCnt : 0;
    let preMadSum = 0;
    for (let k = preStart; k < preEnd; k++) {
      preMadSum += Math.abs(samples[k] - preMeanVal);
    }
    const preMad = preDiffCnt > 0 ? preMadSum / preDiffCnt : 0;

    let winPeakDiff = 0;
    let winPeakDev = 0;
    for (let k = scanStart; k <= endIdx; k++) {
      const d = Math.abs(samples[k] - samples[k - 1]);
      if (d > winPeakDiff) winPeakDiff = d;
      const dev = Math.abs(samples[k] - preMeanVal);
      if (dev > winPeakDev) winPeakDev = dev;
    }
    const diffThresh = Math.max(preMeanDiff * 3.0, winPeakDiff * 0.08, 1e-6);
    const devThresh = Math.max(preMad * 2.5, winPeakDev * 0.10, 1e-6);
    let rawDiffSustained = 0;
    let rawDevSustained = 0;
    for (let k = scanStart; k <= endIdx; k++) {
      if (Math.abs(samples[k] - samples[k - 1]) >= diffThresh) {
        rawDiffSustained++;
      }
      if (Math.abs(samples[k] - preMeanVal) >= devThresh) {
        rawDevSustained++;
      }
    }
    return rawDiffSustained >= minSustainedSamples || rawDevSustained >= minSustainedSamples;
  };

  const emitActiveOnset = (ltaRef: number) => {
    const detIso = new Date(startMs + (triggerIndex / sampleRate) * 1000).toISOString();
    const detectedWallIso = new Date().toISOString();
    const quality: DetectionResult['quality'] =
      maxRatio >= Math.max(7.5, params.triggerRatio * 1.15)
        ? 'Alta'
        : maxRatio >= Math.max(4.5, params.triggerRatio)
        ? 'Media'
        : 'Baja';

    const sinceLastPSec = (triggerIndex - lastPPickIndex) / sampleRate;
    const isPostDetriggerS =
      lastPPickIndex >= 0 &&
      !lastPAlreadyHasS &&
      sinceLastPSec >= 1.5 &&
      sinceLastPSec <= 65.0;

    const detObj: DetectionResult = {
      id: `det-${network}-${station}-${triggerIndex}`,
      detectedAtUtc: detIso,
      network,
      station,
      channel,
      method: isSimulated ? 'Simulación' : 'STA/LTA',
      parameters: `STA=${params.staSec}s, LTA=${params.ltaSec}s, Umbral=${params.triggerRatio}`,
      staLtaRatio: Number(maxRatio.toFixed(2)),
      staLtaThresholdUsed: params.triggerRatio,
      quality,
      dataSource,
      processingStartUtc,
      detectedAtWallUtc: detectedWallIso,
      isSimulated,
    };
    detections.push(detObj);
    activeState.detection = detObj;
    activeTriggerEmitted = true;
    activeIsPostDetriggerS = isPostDetriggerS;

    if (!isPostDetriggerS) {
      const pickObj: PhasePick = {
        id: `pick-P-${network}-${station}-${triggerIndex}`,
        station,
        network,
        channel,
        arrivalTimeUtc: detIso,
        phaseType: 'P',
        quality: maxRatio >= 6.0 ? 'Impulsiva (i)' : 'Emergente (e)',
        uncertaintySec: maxRatio >= 6.0 ? 0.15 : 0.4,
        method: isSimulated ? 'Picado simulado STA/LTA' : 'Picado automático STA/LTA + AIC',
        snr: Number(maxRatio.toFixed(2)),
        processingStartUtc,
        detectedAtWallUtc: detectedWallIso,
        isSimulated,
      };
      picks.push(pickObj);
      activeState.pPick = pickObj;
      lastPPickIndex = triggerIndex;
      lastPAlreadyHasS = false;
    } else {
      activeState.pPick = null;
      const peakEnd = Math.min(energy.length - 1, triggerIndex + Math.round(sampleRate * 4));
      let peakSIdx = triggerIndex;
      let peakSEnergy = energy[triggerIndex] || 0;
      for (let k = triggerIndex; k <= peakEnd; k++) {
        if (energy[k] > peakSEnergy) {
          peakSEnergy = energy[k];
          peakSIdx = k;
        }
      }
      walkBackSOnset(lastPPickIndex, triggerIndex, peakSIdx, peakSEnergy, ltaRef);
      lastPAlreadyHasS = true;
    }
  };

  for (let i = 0; i < energy.length; i++) {
    staSum += energy[i];
    if (i >= nSta) {
      staSum -= energy[i - nSta];
      ltaSum += energy[i - nSta];
      if (i >= nSta + nLta) {
        ltaSum -= energy[i - nSta - nLta];
      }
    }

    if (i < nLta) continue;

    const effectiveLtaCount = Math.min(nLta, i - nSta + 1);
    const sta = staSum / nSta;
    const lta = Math.max(ltaSum / Math.max(1, effectiveLtaCount), 1e-6);
    const ratio = sta / lta;

    if (!triggered && ratio >= params.triggerRatio) {
      triggered = true;
      activeTriggerEmitted = false;
      activeState.detection = null;
      activeState.pPick = null;
      activeIsPostDetriggerS = false;
      triggerIndex = i;
      maxRatio = ratio;
    } else if (triggered) {
      if (ratio > maxRatio) {
        maxRatio = ratio;
        if (activeState.detection) {
          activeState.detection.staLtaRatio = Number(maxRatio.toFixed(2));
          activeState.detection.quality =
            maxRatio >= Math.max(7.5, params.triggerRatio * 1.15)
              ? 'Alta'
              : maxRatio >= Math.max(4.5, params.triggerRatio)
              ? 'Media'
              : 'Baja';
        }
        if (activeState.pPick) {
          activeState.pPick.snr = Number(maxRatio.toFixed(2));
          activeState.pPick.quality = maxRatio >= 6.0 ? 'Impulsiva (i)' : 'Emergente (e)';
          activeState.pPick.uncertaintySec = maxRatio >= 6.0 ? 0.15 : 0.4;
        }
      }

      // Immediate causal emission once minimum sustained excitation duration is verified
      if (!activeTriggerEmitted && i - triggerIndex >= minSustainedSamples) {
        if (verifySustainedWaveform(i)) {
          emitActiveOnset(lta);
        }
      }

      if (ratio <= params.detriggerRatio || i === energy.length - 1) {
        if (!activeTriggerEmitted && verifySustainedWaveform(i)) {
          emitActiveOnset(lta);
        }

        // After full P wave window or detrigger, search for distinct in-window S arrival (never inside initial P crest)
        if (activeTriggerEmitted && !activeIsPostDetriggerS && !lastPAlreadyHasS && lastPPickIndex === triggerIndex) {
          const sSearchStart = triggerIndex + Math.round(sampleRate * 2.2);
          const sSearchEnd = Math.min(i, triggerIndex + Math.round(sampleRate * 65));
          let peakSIdx = -1;
          let peakSEnergy = 0;
          for (let k = sSearchStart; k <= sSearchEnd; k++) {
            if (energy[k] > peakSEnergy) {
              peakSEnergy = energy[k];
              peakSIdx = k;
            }
          }
          const pWinEnd = Math.min(i, triggerIndex + Math.round(sampleRate * 2.2));
          let pPeak = energy[triggerIndex] || 1;
          for (let k = triggerIndex; k <= pWinEnd; k++) {
            if (energy[k] > pPeak) {
              pPeak = energy[k];
            }
          }
          const minSPeakSep = triggerIndex + Math.round(sampleRate * 3.0);
          if (peakSIdx >= minSPeakSep && peakSEnergy > pPeak * 1.6) {
            walkBackSOnset(triggerIndex, sSearchStart, peakSIdx, peakSEnergy, lta);
            lastPAlreadyHasS = true;
          }
        }

        triggered = false;
        activeTriggerEmitted = false;
        activeState.detection = null;
        activeState.pPick = null;
        maxRatio = 0;
      }
    }
  }

  return { detections, picks };
}

/**
 * Depth- and distance-compensated Panama crustal velocity model anchored to configured surface Vp/Vs.
 * Accounts smoothly for lower-crustal velocity increase and regional ray turning (>85 km)
 * to eliminate systematic positive residual drift on distant stations while keeping local rays exact.
 */
export function predictPanamaTravelTimeSec(
  distHorizKm: number,
  depthKm: number,
  vpSurfaceKmS: number = 6.0,
  vsSurfaceKmS: number = 3.5,
  phaseType: 'P' | 'S' = 'P'
): number {
  const safeVp = Math.max(2.0, vpSurfaceKmS);
  const safeVs = Math.max(1.0, vsSurfaceKmS);
  const depthBoost = Math.min(0.055, Math.max(0, depthKm - 10) * 0.0022);
  const regionalBoost = Math.min(0.038, Math.max(0, distHorizKm - 140) * 0.00016);
  const vP = safeVp * (1 + Math.min(0.08, depthBoost + regionalBoost));
  const vPhase = phaseType === 'P' ? vP : vP * (safeVs / safeVp);
  const dHypo = Math.sqrt(distHorizKm * distHorizKm + depthKm * depthKm);
  return dHypo / Math.max(0.5, vPhase);
}

export interface AzimuthalCoverageMetrics {
  azimuthalGapDeg: number;
  secondaryGapDeg: number;
  quadrantsCovered: number;
  missingQuadrants: string[];
  minStationDistKm: number;
  geometryWarning: string | null;
}

const QUADRANT_LABELS = [
  'NE (Caribe Este)',
  'SE (Pacífico Este/Darién)',
  'SO (Pacífico Oeste/Azuero)',
  'NO (Caribe Oeste/Chiriquí)',
] as const;

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const rLat1 = toRad(lat1);
  const rLat2 = toRad(lat2);
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
  const brng = (Math.atan2(y, x) * 180) / Math.PI;
  return (brng + 360) % 360;
}

export function computeAzimuthalCoverage(
  epicenterLat: number,
  epicenterLon: number,
  stations: Array<{ latitude: number; longitude: number }>,
  depthKm: number = 10
): AzimuthalCoverageMetrics {
  if (stations.length === 0) {
    return {
      azimuthalGapDeg: 360,
      secondaryGapDeg: 360,
      quadrantsCovered: 0,
      missingQuadrants: [...QUADRANT_LABELS],
      minStationDistKm: 999,
      geometryWarning: 'Sin estaciones participantes para evaluar cobertura angular.',
    };
  }

  let minStationDistKm = Infinity;
  const azimuths: number[] = [];
  const coveredQuadSet = new Set<number>();

  for (const s of stations) {
    const dist = haversineKm(epicenterLat, epicenterLon, s.latitude, s.longitude);
    if (dist < minStationDistKm) minStationDistKm = dist;
    const az = bearingDeg(epicenterLat, epicenterLon, s.latitude, s.longitude);
    azimuths.push(az);
    coveredQuadSet.add(Math.min(3, Math.floor(az / 90)));
  }

  const computeMaxGap = (azList: number[]): number => {
    if (azList.length < 2) return 360;
    const sorted = [...azList].sort((a, b) => a - b);
    let maxGap = 0;
    for (let i = 1; i < sorted.length; i++) {
      const g = sorted[i] - sorted[i - 1];
      if (g > maxGap) maxGap = g;
    }
    const wrapGap = 360 - sorted[sorted.length - 1] + sorted[0];
    if (wrapGap > maxGap) maxGap = wrapGap;
    return maxGap;
  };

  const azimuthalGapDeg = Number(computeMaxGap(azimuths).toFixed(0));
  let secondaryGapDeg = azimuthalGapDeg;
  if (azimuths.length >= 3) {
    let maxDropGap = 0;
    for (let i = 0; i < azimuths.length; i++) {
      const g = computeMaxGap(azimuths.filter((_, idx) => idx !== i));
      if (g > maxDropGap) maxDropGap = g;
    }
    secondaryGapDeg = Number(maxDropGap.toFixed(0));
  }

  const quadrantsCovered = coveredQuadSet.size;
  const missingQuadrants = QUADRANT_LABELS.filter((_, idx) => !coveredQuadSet.has(idx));
  const safeMinDist = Number.isFinite(minStationDistKm) ? Number(minStationDistKm.toFixed(1)) : 999;

  let geometryWarning: string | null = null;
  if (azimuthalGapDeg > 180) {
    geometryWarning = `Brecha azimutal amplia (${azimuthalGapDeg}°): sin estaciones en cuadrante(s) ${missingQuadrants.join(', ')}; menor restricción epicentral y de profundidad.`;
  } else if (quadrantsCovered <= 2) {
    geometryWarning = `Cobertura concentrada (${quadrantsCovered}/4 cuadrantes cubiertos; faltan ${missingQuadrants.join(', ')}).`;
  } else if (safeMinDist > Math.max(35, depthKm * 2.2)) {
    geometryWarning = `Estación más cercana a ${safeMinDist.toFixed(0)} km (>2× profundidad): profundidad controlada con incertidumbre vertical elevada.`;
  }

  return {
    azimuthalGapDeg,
    secondaryGapDeg,
    quadrantsCovered,
    missingQuadrants,
    minStationDistKm: safeMinDist,
    geometryWarning,
  };
}

/**
 * Evaluates whether P and S picks across multiple stations are physically consistent
 * under a Panama crustal velocity model (Vp, Vs).
 */
export function associatePhases(
  picks: PhasePick[],
  stations: SeismicStation[],
  vpKmS: number = 6.0,
  vsKmS: number = 3.5
): PhaseAssociationResult {
  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(`${s.network}.${s.code}`, s);
    stationMap.set(s.code, s);
  }

  const pPicks = picks.filter((p) => p.phaseType === 'P');
  const uniqueStations = new Set(picks.map((p) => `${p.network}.${p.station}`));

  if (uniqueStations.size < 2 || pPicks.length < 2) {
    return {
      id: `assoc-${Date.now()}`,
      picks,
      stationCount: uniqueStations.size,
      residualRmsSec: 0,
      velocityModel: `Modelo cortical Panamá Vp=${vpKmS} km/s (gradiente regional), Vs=${vsKmS} km/s`,
      compatible: false,
      uncertaintyNote:
        'Asociación insuficiente: se requieren al menos 2 estaciones con observaciones compatibles para asociar un evento.',
      timestampUtc: new Date().toISOString(),
    };
  }

  // Pairwise P causality check allowing shallow Pg/crustal velocity + S causality validation
  let maxViolationSec = 0;
  let pairCount = 0;
  let residualSumSq = 0;

  for (let i = 0; i < pPicks.length; i++) {
    for (let j = i + 1; j < pPicks.length; j++) {
      const sA = stationMap.get(`${pPicks[i].network}.${pPicks[i].station}`) || stationMap.get(pPicks[i].station);
      const sB = stationMap.get(`${pPicks[j].network}.${pPicks[j].station}`) || stationMap.get(pPicks[j].station);
      if (!sA || !sB) continue;
      const distKm = haversineKm(sA.latitude, sA.longitude, sB.latitude, sB.longitude);
      const maxPhysicalDt = distKm / Math.max(4.6, vpKmS * 0.9) + 1.8;
      const actualDt =
        Math.abs(
          new Date(pPicks[i].arrivalTimeUtc).getTime() -
            new Date(pPicks[j].arrivalTimeUtc).getTime()
        ) / 1000;
      const violation = Math.max(0, actualDt - maxPhysicalDt);
      if (violation > maxViolationSec) maxViolationSec = violation;
      residualSumSq += violation * violation;
      pairCount++;
    }
  }

  // Validate S arrivals are causally after same-station P arrival and within regional Wadati bounds
  const pBySta = new Map<string, number>();
  for (const p of pPicks) {
    const key = `${p.network}.${p.station}`;
    const t = new Date(p.arrivalTimeUtc).getTime() / 1000;
    if (!pBySta.has(key) || t < pBySta.get(key)!) pBySta.set(key, t);
  }
  const validatedPicks = picks.filter((pick) => {
    if (pick.phaseType !== 'S') return true;
    const pSec = pBySta.get(`${pick.network}.${pick.station}`);
    if (pSec === undefined) return false;
    const sSec = new Date(pick.arrivalTimeUtc).getTime() / 1000;
    const spSec = sSec - pSec;
    return spSec >= 0.45 && spSec <= 75.0;
  });

  const rms = pairCount > 0 ? Math.sqrt(residualSumSq / pairCount) : 0;
  const compatible = maxViolationSec <= 3.0 && uniqueStations.size >= 2;

  return {
    id: `assoc-${Date.now()}`,
    picks: validatedPicks,
    stationCount: uniqueStations.size,
    residualRmsSec: Number(rms.toFixed(3)),
    velocityModel: `Modelo cortical Panamá Vp=${vpKmS} km/s (gradiente regional), Vs=${vsKmS} km/s`,
    compatible,
    uncertaintyNote: compatible
      ? `Asociación consistente entre ${uniqueStations.size} estaciones (máx. discrepancia causal ${maxViolationSec.toFixed(2)} s).`
      : `Asociación incierta o incompleta (${uniqueStations.size} estaciones, discrepancia ${maxViolationSec.toFixed(2)} s).`,
    timestampUtc: new Date().toISOString(),
  };
}

/**
 * Multi-hypothesis causal pick cluster selector: searches across all candidate P picks
 * per station (so an earlier micro-spike never poisons a station) and retains matching P+S picks.
 */
export function selectCausalPicks(
  picks: PhasePick[],
  stations: SeismicStation[],
  vpKmS: number = 6.0
): PhasePick[] {
  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(`${s.network}.${s.code}`, s);
    stationMap.set(s.code, s);
  }

  const pPicksBySta = new Map<string, PhasePick[]>();
  const sPicksBySta = new Map<string, PhasePick[]>();
  const sorted = [...picks].sort(
    (a, b) => new Date(a.arrivalTimeUtc).getTime() - new Date(b.arrivalTimeUtc).getTime()
  );

  for (const p of sorted) {
    const key = `${p.network}.${p.station}`;
    if (!stationMap.get(key) && !stationMap.get(p.station)) continue;
    if (p.phaseType === 'P') {
      const list = pPicksBySta.get(key) || [];
      list.push(p);
      pPicksBySta.set(key, list);
    } else if (p.phaseType === 'S') {
      const list = sPicksBySta.get(key) || [];
      list.push(p);
      sPicksBySta.set(key, list);
    }
  }

  if (pPicksBySta.size < 2) return picks;

  // GlobalQuake ClusterAnalysis.java (line 444): BFS cluster expansion with (dist/5.0)*1000 ± 2500 ms
  const gqClusters = createNewClustersGQ(picks, stations, {
    clusterMinSize: 2,
    travelVelKmS: 5.0,
    marginMs: 2500,
    maxNeighborDistKm: 550,
  });
  if (gqClusters.length > 0 && gqClusters[0].stations.length >= 2) {
    // Prefer largest cluster; break ties by total SNR
    const topSize = gqClusters[0].stations.length;
    const ranked = gqClusters
      .filter((c) => c.stations.length === topSize)
      .sort(
        (a, b) =>
          b.pPicks.reduce((s, p) => s + (p.snr ?? 1), 0) -
          a.pPicks.reduce((s, p) => s + (p.snr ?? 1), 0)
      );
    const winner = ranked[0];
    if (winner && winner.picks.length >= 2) {
      return winner.picks;
    }
  }

  const allPSeeds = Array.from(pPicksBySta.values()).flat();

  let bestCluster: PhasePick[] = [];
  let bestScore = -1;

  for (const seed of allPSeeds) {
    const seedKey = `${seed.network}.${seed.station}`;
    const cluster: PhasePick[] = [seed];
    const usedSta = new Set<string>([seedKey]);

    for (const [staKey, staPicks] of pPicksBySta.entries()) {
      if (usedSta.has(staKey)) continue;
      const sOth = stationMap.get(staKey) || stationMap.get(staPicks[0].station)!;

      // Pick the compatible P arrival on this station with strongest SNR / closeness to cluster
      let bestMatch: PhasePick | null = null;
      for (const candidate of staPicks) {
        const tOth = new Date(candidate.arrivalTimeUtc).getTime() / 1000;
        const fitsAll = cluster.every((member) => {
          const sMem =
            stationMap.get(`${member.network}.${member.station}`) ||
            stationMap.get(member.station)!;
          const tMem = new Date(member.arrivalTimeUtc).getTime() / 1000;
          const distKm = haversineKm(sMem.latitude, sMem.longitude, sOth.latitude, sOth.longitude);
          return Math.abs(tOth - tMem) <= distKm / Math.max(4.6, vpKmS * 0.9) + 3.0;
        });
        if (fitsAll && (!bestMatch || (candidate.snr ?? 0) > (bestMatch.snr ?? 0))) {
          bestMatch = candidate;
        }
      }
      if (bestMatch) {
        cluster.push(bestMatch);
        usedSta.add(staKey);
      }
    }

    const totalSnr = cluster.reduce((sum, p) => sum + (p.snr ?? 1), 0);
    const score = cluster.length * 1000 + totalSnr;
    if (cluster.length > bestCluster.length || (cluster.length === bestCluster.length && score > bestScore)) {
      bestCluster = cluster;
      bestScore = score;
    }
  }

  if (bestCluster.length < 2) return picks;

  const selected: PhasePick[] = [...bestCluster];
  for (const pPick of bestCluster) {
    const key = `${pPick.network}.${pPick.station}`;
    const tPSec = new Date(pPick.arrivalTimeUtc).getTime() / 1000;
    const sCands = (sPicksBySta.get(key) || []).filter((s) => {
      const tSSec = new Date(s.arrivalTimeUtc).getTime() / 1000;
      const dt = tSSec - tPSec;
      return dt >= 0.45 && dt <= 75.0;
    });
    if (sCands.length > 0) {
      // Choose earliest clear causal S pick after P
      selected.push(sCands[0]);
    }
  }

  return selected;
}

/**
 * Prunes physically incompatible S picks (e.g., coda bumps mistakenly labeled S) when >= 3 stations
 * have coherent P arrivals with low P-only RMS, preventing outlier S picks from corrupting
 * epicentral convergence or blocking valid earthquake publication.
 */
export function pruneIncompatibleSPicks(
  picks: PhasePick[],
  stations: SeismicStation[],
  vpKmS: number = 6.0,
  vsKmS: number = 3.5,
  maxSResidualSec: number = 4.2
): {
  prunedPicks: PhasePick[];
  removedSPicks: PhasePick[];
} {
  const pPicks = picks.filter((p) => p.phaseType === 'P');
  const sPicks = picks.filter((p) => p.phaseType === 'S');
  const pStations = new Set(pPicks.map((p) => `${p.network}.${p.station}`));
  if (sPicks.length === 0 || pStations.size < 3) {
    return { prunedPicks: picks, removedSPicks: [] };
  }

  const pSol = locateHypocenter(pPicks, stations, vpKmS, vsKmS);
  const pResiduals = pSol?.originTimeAnalysis?.stationResiduals || [];
  if (!pSol || pResiduals.length < 3) {
    return { prunedPicks: picks, removedSPicks: [] };
  }

  const pUnweightedRms = Math.sqrt(
    pResiduals.reduce((acc, r) => acc + r.residualSec * r.residualSec, 0) / pResiduals.length
  );
  const pOutliers = pResiduals.filter((r) => Math.abs(r.residualSec) > 3.2).length;
  if (pUnweightedRms > 1.8 || pOutliers > 1) {
    return { prunedPicks: picks, removedSPicks: [] };
  }

  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(`${s.network}.${s.code}`, s);
    stationMap.set(s.code, s);
  }
  const pOriginSec = new Date(pSol.originTimeUtc).getTime() / 1000;

  const keptS: PhasePick[] = [];
  const removedSPicks: PhasePick[] = [];
  for (const sPick of sPicks) {
    const sta = stationMap.get(`${sPick.network}.${sPick.station}`) || stationMap.get(sPick.station);
    const sObsSec = new Date(sPick.arrivalTimeUtc).getTime() / 1000;
    if (!sta || !Number.isFinite(sObsSec)) {
      removedSPicks.push(sPick);
      continue;
    }
    const dHoriz = haversineKm(pSol.latitude, pSol.longitude, sta.latitude, sta.longitude);
    const predS = pOriginSec + predictPanamaTravelTimeSec(dHoriz, pSol.depthKm, vpKmS, vsKmS, 'S');
    if (Math.abs(sObsSec - predS) <= maxSResidualSec) {
      keptS.push(sPick);
    } else {
      removedSPicks.push(sPick);
    }
  }

  if (removedSPicks.length === 0) {
    return { prunedPicks: picks, removedSPicks: [] };
  }
  return {
    prunedPicks: [...pPicks, ...keptS],
    removedSPicks,
  };
}

/**
 * Iterative regularized multi-start hypocenter solver (latitude, longitude, depthKm, originTime)
 * with crustal depth stabilization, P/S quality weighting, degrees-of-freedom overfit protection,
 * and azimuthal geometry grading.
 */
export function locateHypocenter(
  picks: PhasePick[],
  stations: SeismicStation[],
  vpKmS: number = 6.0,
  vsKmS: number = 3.5,
  previousSolution?: HypocenterSolution
): HypocenterSolution | null {
  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(`${s.network}.${s.code}`, s);
    stationMap.set(s.code, s);
  }

  let uniformWeightsCount = 0;
  const validObs = picks
    .map((pick) => {
      const sta = stationMap.get(`${pick.network}.${pick.station}`) || stationMap.get(pick.station);
      if (!sta) return null;
      const tObsMs = new Date(pick.arrivalTimeUtc).getTime();
      if (!Number.isFinite(tObsMs)) return null;
      const hasKnownQuality = Number.isFinite(pick.uncertaintySec) && pick.uncertaintySec > 0;
      let qualityWeight = 1.0;
      if (hasKnownQuality) {
        const clampedUnc = Math.max(0.14, Math.min(1.5, pick.uncertaintySec));
        const snrFactor =
          pick.snr !== undefined && Number.isFinite(pick.snr) && pick.snr > 0
            ? Math.max(0.7, Math.min(1.4, pick.snr / 5.0))
            : 1.0;
        qualityWeight = Math.min(25, (1 / (clampedUnc * clampedUnc)) * snrFactor);
      } else {
        // Requisito: si no se conoce la calidad de la detección, iniciar con peso uniforme wᵢ = 1.0
        qualityWeight = 1.0;
        uniformWeightsCount++;
      }
      return {
        pick,
        sta,
        tObsSec: tObsMs / 1000,
        qualityWeight,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const uniformWeightsUsed = uniformWeightsCount > 0;

  const uniqueStationMap = new Map<string, SeismicStation>();
  for (const o of validObs) {
    uniqueStationMap.set(`${o.sta.network}.${o.sta.code}`, o.sta);
  }
  const uniqueStationsList = Array.from(uniqueStationMap.values());
  const stationCount = uniqueStationsList.length;

  if (stationCount < 2 || validObs.length < 2) {
    return null;
  }

  // With <= 3 total P-only observations (e.g. 2 or 3 stations with zero S picks),
  // the 4-parameter hypocenter (lat, lon, depth, T0) is mathematically underdetermined (DoF <= -1).
  // Fix depth at 12.0 km only in that case; enable full free depth inversion for >= 4 picks or S phases.
  const pOnly2Or3Sta = stationCount <= 3 && validObs.length <= 3;
  const allowDepthInversion = !pOnly2Or3Sta;

  const sortedByTime = [...validObs].sort((a, b) => a.tObsSec - b.tObsSec);
  const topSlice = sortedByTime.slice(0, Math.min(2, sortedByTime.length));
  const centroidLat = topSlice.reduce((s, o) => s + o.sta.latitude, 0) / topSlice.length;
  const centroidLon = topSlice.reduce((s, o) => s + o.sta.longitude, 0) / topSlice.length;

  const computeOrigin = (curLat: number, curLon: number, curDepth: number): number => {
    const rawOrigins = validObs.map((o) => {
      const dHoriz = haversineKm(curLat, curLon, o.sta.latitude, o.sta.longitude);
      const tt = predictPanamaTravelTimeSec(dHoriz, curDepth, vpKmS, vsKmS, o.pick.phaseType);
      const distWeight = 1 / (1 + (dHoriz / 260) ** 2);
      return {
        t0: o.tObsSec - tt,
        w: o.qualityWeight * distWeight,
      };
    });
    let wSum = 0;
    let tSum = 0;
    for (const item of rawOrigins) {
      wSum += item.w;
      tSum += item.t0 * item.w;
    }
    const initT0 = tSum / Math.max(1e-6, wSum);

    // Second pass with Huber damping so noisy late S-coda picks don't bias origin time
    let w2Sum = 0;
    let t2Sum = 0;
    for (const item of rawOrigins) {
      const res = Math.abs(item.t0 - initT0);
      const huber = res <= 1.2 ? 1.0 : 1.2 / res;
      const wEff = item.w * huber;
      w2Sum += wEff;
      t2Sum += item.t0 * wEff;
    }
    return t2Sum / Math.max(1e-6, w2Sum);
  };

  const evaluateFit = (curLat: number, curLon: number, curDepth: number, curT0: number) => {
    let sumSq = 0;
    let weightSum = 0;
    let minDist = Infinity;

    for (const o of validObs) {
      const dHoriz = haversineKm(curLat, curLon, o.sta.latitude, o.sta.longitude);
      if (dHoriz < minDist) minDist = dHoriz;
      const pred = curT0 + predictPanamaTravelTimeSec(dHoriz, curDepth, vpKmS, vsKmS, o.pick.phaseType);
      const res = Math.abs(o.tObsSec - pred);
      const huber = res <= 1.5 ? 1.0 : 1.5 / res;
      const distWeight = 1 / (1 + (dHoriz / 260) ** 2);
      const weight = o.qualityWeight * distWeight * huber;
      sumSq += res * res * weight;
      weightSum += weight;
    }

    const wrmsSec = Math.sqrt(sumSq / Math.max(1e-6, weightSum));

    // Cortical depth regularization when vertical geometry is weak (few stations, scarce S picks, or distant nearest station)
    // Prevents artificial shallow 2 km clamps or 38–65 km depth blowups in sparse networks without blocking genuine deep events on well-recorded networks.
    let depthPriorPenalty = 0;
    if (allowDepthInversion) {
      const sObsCount = validObs.filter((o) => o.pick.phaseType === 'S').length;
      const sparse3Sta = stationCount === 3;
      const sparse4Sta = stationCount === 4;
      const poorVerticalAperture = minDist > 24 || sObsCount < 2;
      const sigmaDepthKm = sparse3Sta
        ? poorVerticalAperture
          ? 5.5
          : 12.0
        : sparse4Sta
        ? poorVerticalAperture
          ? 10.5
          : 26.0
        : poorVerticalAperture
        ? 22.0
        : 55.0;
      const lambdaDepth = sparse3Sta ? 0.28 : sparse4Sta ? 0.13 : sObsCount < 2 ? 0.08 : 0.025;
      const normDiff = (curDepth - 10.0) / sigmaDepthKm;
      depthPriorPenalty = lambdaDepth * normDiff * normDiff;
    }

    return {
      wrmsSec,
      objective: wrmsSec + depthPriorPenalty,
    };
  };

  const initialWeightedOriginSec = computeOrigin(
    centroidLat,
    centroidLon,
    pOnly2Or3Sta ? 12.0 : 10.0
  );

  const runOptimizationFromSeed = (seedLat: number, seedLon: number, seedDepth: number) => {
    let lat = seedLat;
    let lon = seedLon;
    let depthKm = pOnly2Or3Sta ? 12.0 : Math.max(2.0, Math.min(180.0, seedDepth));
    let originSec = computeOrigin(lat, lon, depthKm);
    let fit = evaluateFit(lat, lon, depthKm, originSec);
    let totalIterations = 0;

    const stepConfigs: Array<{ deg: number; depthStep: number }> = [
      { deg: 0.22, depthStep: 5.0 },
      { deg: 0.07, depthStep: 2.5 },
      { deg: 0.022, depthStep: 1.2 },
      { deg: 0.007, depthStep: 0.5 },
      { deg: 0.002, depthStep: 0.25 },
      { deg: 0.0006, depthStep: 0.2 },
    ];

    for (const { deg, depthStep } of stepConfigs) {
      let improved = true;
      let iter = 0;
      while (improved && iter < 14) {
        improved = false;
        iter++;
        totalIterations++;
        const candidates: Array<[number, number, number]> = [
          [lat + deg, lon, depthKm],
          [lat - deg, lon, depthKm],
          [lat, lon + deg, depthKm],
          [lat, lon - deg, depthKm],
          ...(allowDepthInversion
            ? [
                [lat, lon, Math.min(180, depthKm + depthStep)] as [number, number, number],
                [lat, lon, Math.max(2, depthKm - depthStep)] as [number, number, number],
              ]
            : []),
        ];
        for (const [cLat, cLon, cDepth] of candidates) {
          const cT0 = computeOrigin(cLat, cLon, cDepth);
          const cFit = evaluateFit(cLat, cLon, cDepth, cT0);
          if (cFit.objective < fit.objective - 1e-5) {
            fit = cFit;
            lat = cLat;
            lon = cLon;
            depthKm = cDepth;
            originSec = cT0;
            improved = true;
          }
        }
      }
    }

    // 1D global depth check at converged epicenter to prevent local minimum depth traps during relocations
    if (allowDepthInversion) {
      for (const probeDepth of [4, 7, 10, 14, 20, 28, 40, 60]) {
        const cT0 = computeOrigin(lat, lon, probeDepth);
        const cFit = evaluateFit(lat, lon, probeDepth, cT0);
        if (cFit.objective < fit.objective - 1e-4) {
          fit = cFit;
          depthKm = probeDepth;
          originSec = cT0;
        }
      }
      // Fine polish after depth jump
      for (const { deg, depthStep } of stepConfigs.slice(3)) {
        let improved = true;
        let iter = 0;
        while (improved && iter < 8) {
          improved = false;
          iter++;
          totalIterations++;
          const candidates: Array<[number, number, number]> = [
            [lat + deg, lon, depthKm],
            [lat - deg, lon, depthKm],
            [lat, lon + deg, depthKm],
            [lat, lon - deg, depthKm],
            [lat, lon, Math.min(180, depthKm + depthStep)],
            [lat, lon, Math.max(2, depthKm - depthStep)],
          ];
          for (const [cLat, cLon, cDepth] of candidates) {
            const cT0 = computeOrigin(cLat, cLon, cDepth);
            const cFit = evaluateFit(cLat, cLon, cDepth, cT0);
            if (cFit.objective < fit.objective - 1e-5) {
              fit = cFit;
              lat = cLat;
              lon = cLon;
              depthKm = cDepth;
              originSec = cT0;
              improved = true;
            }
          }
        }
      }
    }

    return { lat, lon, depthKm, originSec, fit, totalIterations };
  };

  // GlobalQuake EarthquakeAnalysis.java (line 304: findHypocenter, line 894: analyseHypocenter):
  // 4-stage Fibonacci golden-spiral + ternary depth search + median origin time + Huber damping
  const gqEvents: GQExactPickedEvent[] = validObs.map((o) => ({
    stationId: `${o.sta.network}.${o.sta.code}`,
    phaseType: o.pick.phaseType,
    arrivalMs: o.tObsSec * 1000,
    lat: o.sta.latitude,
    lon: o.sta.longitude,
    elevationM: o.sta.elevationM ?? 0,
    angleDeg: 0,
    distKm: 0,
    maxRatio: o.pick.snr ?? 1,
  }));
  const gqResult = findHypocenterGQ(gqEvents, centroidLat, centroidLon, {
    vpKmS,
    vsKmS,
    maxDepthKm: allowDepthInversion ? 150 : 12,
    pWaveInaccuracyThresholdMs: 1200,
    sWaveInaccuracyThresholdMs: 1800,
    regionalMaxDistKm: 420,
    regionalPoints: 220,
    mesoPoints: 140,
    exactPoints: 110,
    depthPoints: 60,
  });

  // Multi-start: compare GlobalQuake golden-spiral optimum vs centroid @ 10/12 km vs previousSolution
  let bestRun = gqResult.best
    ? runOptimizationFromSeed(
        gqResult.best.lat,
        gqResult.best.lon,
        pOnly2Or3Sta ? 12.0 : Math.max(2.0, Math.min(180.0, gqResult.best.depthKm))
      )
    : runOptimizationFromSeed(centroidLat, centroidLon, pOnly2Or3Sta ? 12.0 : 10.0);
  if (gqResult.best) {
    const centroidRun = runOptimizationFromSeed(
      centroidLat,
      centroidLon,
      pOnly2Or3Sta ? 12.0 : 10.0
    );
    if (centroidRun.fit.objective < bestRun.fit.objective) {
      bestRun = centroidRun;
    }
  }
  if (previousSolution) {
    const prevRun = runOptimizationFromSeed(
      previousSolution.latitude,
      previousSolution.longitude,
      previousSolution.depthKm
    );
    if (prevRun.fit.objective < bestRun.fit.objective) {
      bestRun = prevRun;
    }
  }

  const { lat, lon, depthKm, originSec, fit, totalIterations } = bestRun;
  const bestRms = fit.wrmsSec;

  // Build strict mathematical Origin Time analysis differentiating T₀, station arrival tᵢ, and QuakePa reception
  const pPhaseCount = validObs.filter((o) => o.pick.phaseType === 'P').length;
  const sPhaseCount = validObs.filter((o) => o.pick.phaseType === 'S').length;
  const otConfirmed = stationCount >= 3 && validObs.length >= 4;
  const otMethod: 'inversion_minimos_cuadrados' | 'promedio_ponderado' =
    stationCount >= 3 ? 'inversion_minimos_cuadrados' : 'promedio_ponderado';
  const velocityModelLabel = `Corteza estratificada Panamá Vp=${vpKmS} km/s (gradiente), Vs=${vsKmS} km/s`;
  const stationResiduals = validObs
    .map((o) => {
      const dHoriz = haversineKm(lat, lon, o.sta.latitude, o.sta.longitude);
      const tt = predictPanamaTravelTimeSec(dHoriz, depthKm, vpKmS, vsKmS, o.pick.phaseType);
      const individualOriginSec = o.tObsSec - tt;
      const residualSec = o.tObsSec - (originSec + tt);
      return {
        stationId: `${o.sta.network}.${o.sta.code}`,
        network: o.sta.network,
        station: o.sta.code,
        channel: o.pick.channel,
        phaseType: o.pick.phaseType,
        arrivalTimeUtc: o.pick.arrivalTimeUtc,
        packetArrivalUtc: o.pick.packetArrivalUtc ?? null,
        distanceKm: Number(dHoriz.toFixed(2)),
        travelTimeSec: Number(tt.toFixed(3)),
        individualOriginUtc: new Date(individualOriginSec * 1000).toISOString(),
        residualSec: Number(residualSec.toFixed(3)),
        weight: Number(o.qualityWeight.toFixed(3)),
      };
    })
    .sort((a, b) => new Date(a.arrivalTimeUtc).getTime() - new Date(b.arrivalTimeUtc).getTime());

  const originTimeAnalysis = {
    method: otMethod,
    methodLabel:
      otMethod === 'inversion_minimos_cuadrados'
        ? 'Mínimos cuadrados ponderados (inversión conjunta lat, lon, h, T₀)'
        : 'Promedio ponderado de T₀ (preliminar, geometría insuficiente)',
    confirmed: otConfirmed,
    insufficientDataReason: otConfirmed
      ? null
      : stationCount < 3
      ? `Solo ${stationCount} estación(es) observada(s); se requieren ≥ 3 estaciones y ≥ 4 fases para confirmar OT.`
      : `Solo ${validObs.length} fase(s) observada(s); se requieren ≥ 4 fases (idealmente P y S) para confirmar OT.`,
    initialWeightedOriginUtc: new Date(initialWeightedOriginSec * 1000).toISOString(),
    refinedOriginUtc: new Date(originSec * 1000).toISOString(),
    rmsResidualSec: Number(bestRms.toFixed(3)),
    iterations: totalIterations,
    uniformWeightsUsed,
    velocityModelLabel,
    stationCount,
    phaseCount: validObs.length,
    pPhaseCount,
    sPhaseCount,
    stationResiduals,
  };

  // Evaluate azimuthal & vertical station geometry
  const coverage = computeAzimuthalCoverage(lat, lon, uniqueStationsList, depthKm);
  const depthConstrained =
    pOnly2Or3Sta ||
    stationCount <= 3 ||
    coverage.minStationDistKm > Math.max(30, depthKm * 2.1);

  // Degrees-of-freedom & overfit protection on RMS / uncertainty:
  // A tiny RMS like 0.008 s on sparse observations (low DoF) cannot claim ±0.1 km precision.
  const pEff = pOnly2Or3Sta ? 3 : 4;
  const dof = Math.max(1, validObs.length - pEff);
  const dofFactor = Math.sqrt(validObs.length / dof);
  const modelErrorFloorSec = stationCount <= 3 ? 0.35 : dof <= 6 ? 0.22 : 0.14;
  const sigmaTimeEff = Math.sqrt((bestRms * dofFactor) ** 2 + modelErrorFloorSec ** 2);

  const gapPenaltyFactor =
    (1 + Math.max(0, coverage.azimuthalGapDeg - 115) / 90) *
    (coverage.quadrantsCovered <= 2 ? 1.35 : 1.0);
  const minHorizUncKm = stationCount <= 3 ? 4.5 : 2.2;
  const uncertaintyKm = Number(
    Math.min(120, Math.max(minHorizUncKm, sigmaTimeEff * vpKmS * 1.9 * gapPenaltyFactor)).toFixed(1)
  );

  const distVerticalFactor =
    coverage.minStationDistKm > 20 ? 1 + (coverage.minStationDistKm - 20) / 30 : 1.0;
  const gapVerticalFactor =
    coverage.azimuthalGapDeg > 160 ? 1 + (coverage.azimuthalGapDeg - 160) / 140 : 1.0;
  const depthUncertaintyKm = Number(
    Math.min(65, Math.max(2.5, sigmaTimeEff * 3.8 * distVerticalFactor * gapVerticalFactor)).toFixed(1)
  );

  // Geometry + Residual Quality Grade:
  // Quality A strictly requires >=5 stations, >=8 phases, low RMS, gap <=135°, and >=3 covered quadrants
  const quality: HypocenterSolution['quality'] =
    stationCount >= 5 &&
    validObs.length >= 8 &&
    bestRms <= 0.45 &&
    coverage.azimuthalGapDeg <= 135 &&
    coverage.quadrantsCovered >= 3
      ? 'A'
      : stationCount >= 4 &&
        validObs.length >= 6 &&
        bestRms <= 0.75 &&
        coverage.azimuthalGapDeg <= 185 &&
        coverage.quadrantsCovered >= 2
      ? 'B'
      : stationCount >= 3 && bestRms <= 1.35
      ? 'C'
      : 'D';

  const version = previousSolution ? previousSolution.version + 1 : 1;
  const deltaFromPreviousKm = previousSolution
    ? Number(haversineKm(previousSolution.latitude, previousSolution.longitude, lat, lon).toFixed(2))
    : undefined;
  const deltaDepthKm = previousSolution
    ? Number((depthKm - previousSolution.depthKm).toFixed(1))
    : undefined;

  return {
    version,
    timestampUtc: new Date().toISOString(),
    originTimeUtc: new Date(originSec * 1000).toISOString(),
    latitude: Number(lat.toFixed(4)),
    longitude: Number(lon.toFixed(4)),
    depthKm: Number(depthKm.toFixed(1)),
    stationCount,
    phaseCount: validObs.length,
    velocityModel: velocityModelLabel,
    method: 'QuakePa Hipocentro 3D (espiral áurea Fibonacci + búsqueda ternaria de profundidad + mediana T₀)',
    uncertaintyKm,
    depthUncertaintyKm,
    rmsSec: Number(bestRms.toFixed(3)),
    quality,
    azimuthalGapDeg: coverage.azimuthalGapDeg,
    secondaryGapDeg: coverage.secondaryGapDeg,
    quadrantsCovered: coverage.quadrantsCovered,
    minStationDistKm: coverage.minStationDistKm,
    depthConstrained,
    geometryWarning: coverage.geometryWarning,
    status: previousSolution ? 'Evento relocalizado' : 'Localización hipocentral preliminar',
    classification: 'calculado',
    deltaFromPreviousKm,
    deltaDepthKm,
    incorporatedObservations: validObs.length,
    originTimeAnalysis,
  };
}

export interface CalibratedAmplitudeObs {
  station: string;
  distanceKm: number;
  hypocentralDistanceKm?: number;
  woodAndersonMm: number;
}

/**
 * Simulates a standard Wood-Anderson torsion seismograph (T0 = 0.8 s, h = 0.8, V = 2080)
 * from raw velocity counts via Tustin bilinear transform after gentle 0.25–18 Hz drift/anti-alias
 * conditioning, returning peak equivalent displacement amplitude in millimeters and its sample index.
 */
export function computePeakWoodAndersonMm(
  samples: number[],
  sampleRate: number,
  scaleCountsPerMs: number,
  windowStartIdx?: number,
  windowEndIdx?: number
): { peakWoodAndersonMm: number; peakSampleIdx: number } {
  if (samples.length < 4 || sampleRate <= 0 || scaleCountsPerMs <= 0) {
    return { peakWoodAndersonMm: 0, peakSampleIdx: 0 };
  }

  let mean = 0;
  for (let i = 0; i < samples.length; i++) {
    mean += samples[i];
  }
  mean /= samples.length;
  const demeaned = new Array<number>(samples.length);
  for (let i = 0; i < samples.length; i++) {
    demeaned[i] = samples[i] - mean;
  }

  // Gentle 0.25 Hz HP removes ocean microseisms/DC drift without attenuating 0.6–5 Hz S waves
  const conditioned = bandPassFilter(demeaned, sampleRate, 0.25, 18.0, 2, 1);

  const w0 = (2 * Math.PI) / 0.8;
  const h = 0.8;
  const V = 2080;
  const c = 2 * sampleRate;
  const b0 = -V * c;
  const b2 = V * c;
  const a0 = c * c + 2 * h * w0 * c + w0 * w0;
  const a1 = 2 * w0 * w0 - 2 * c * c;
  const a2 = c * c - 2 * h * w0 * c + w0 * w0;

  const waMm = new Array<number>(conditioned.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < conditioned.length; i++) {
    const x0 = conditioned[i] / scaleCountsPerMs;
    const outM = (b0 * x0 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    waMm[i] = outM * 1000;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = outM;
  }

  const rawStart = Math.max(0, Math.floor(windowStartIdx ?? 0));
  const rawEnd = Math.min(waMm.length - 1, Math.ceil(windowEndIdx ?? waMm.length - 1));
  const transientSkip = Math.min(Math.floor(waMm.length * 0.15), Math.round(sampleRate * 2.5));
  const scanStart = rawEnd > transientSkip ? Math.max(rawStart, transientSkip) : rawStart;

  let peakWoodAndersonMm = 0;
  let peakSampleIdx = scanStart;
  for (let i = scanStart; i <= rawEnd; i++) {
    const a = Math.abs(waMm[i]);
    if (a > peakWoodAndersonMm) {
      peakWoodAndersonMm = a;
      peakSampleIdx = i;
    }
  }

  return { peakWoodAndersonMm, peakSampleIdx };
}

/**
 * Estimates Richter Local Magnitude (ML) ONLY when calibrated Wood-Anderson equivalent
 * displacement amplitudes (mm) and >= 2 stations are provided.
 * Refuses to invent magnitude from uncalibrated raw counts.
 */
export function estimateMagnitude(
  observations: CalibratedAmplitudeObs[],
  preferredType: MagnitudeType = 'ML',
  isSimulated: boolean = false
): MagnitudeEstimate {
  if (observations.length < 2) {
    return {
      magnitude: null,
      magnitudeType: 'desconocido',
      method: 'Richter Local (ML)',
      dataUsed: `${observations.length} estaciones calibradas`,
      stationCount: observations.length,
      uncertainty: null,
      reliable: false,
      note: 'Información instrumental calibrada insuficiente (se requieren >= 2 estaciones con respuesta instrumental corregida).',
      classification: isSimulated ? 'simulado' : 'estimado',
    };
  }

  // Hutton & Boore (1987) local magnitude calibrated for Wood-Anderson amplitude in mm (1 mm at 100 km -> ML = 3.0):
  // ML = log10(A_mm) + 1.11*log10(R) + 0.00189*R + 0.591
  const values = observations
    .filter((o) => o.woodAndersonMm > 0 && (o.hypocentralDistanceKm ?? o.distanceKm) > 0)
    .map((o) => {
      const r = Math.max(5, o.hypocentralDistanceKm ?? o.distanceKm);
      return Math.log10(o.woodAndersonMm) + 1.11 * Math.log10(r) + 0.00189 * r + 0.591;
    });

  if (values.length < 2) {
    return {
      magnitude: null,
      magnitudeType: 'desconocido',
      method: 'Richter Local (ML)',
      dataUsed: 'Amplitudes fuera de rango válido',
      stationCount: values.length,
      uncertainty: null,
      reliable: false,
      note: 'No se pudo determinar una magnitud confiable con los datos disponibles.',
      classification: isSimulated ? 'simulado' : 'estimado',
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  // Trim extreme single-station glitch outliers when >=3 stations are available
  const cleanValues =
    sorted.length >= 3
      ? sorted.filter((v) => Math.abs(v - median) <= 1.2)
      : sorted;
  const effectiveValues = cleanValues.length >= 2 ? cleanValues : sorted;
  const finalSorted = [...effectiveValues].sort((a, b) => a - b);
  const fMid = Math.floor(finalSorted.length / 2);
  const robustMag =
    finalSorted.length >= 3
      ? finalSorted.length % 2 === 1
        ? finalSorted[fMid]
        : (finalSorted[fMid - 1] + finalSorted[fMid]) / 2
      : effectiveValues.reduce((a, b) => a + b, 0) / effectiveValues.length;

  const variance =
    effectiveValues.reduce((a, b) => a + (b - robustMag) ** 2, 0) / effectiveValues.length;
  const std = Math.sqrt(variance);

  return {
    magnitude: Number(robustMag.toFixed(2)),
    magnitudeType: preferredType,
    method: 'Escala Local ML (atenuación Hutton-Boore con mediana robusta)',
    dataUsed: `Amplitudes pico corregidas Wood-Anderson en ${effectiveValues.length} estaciones`,
    stationCount: effectiveValues.length,
    uncertainty: Number(Math.max(0.1, std).toFixed(2)),
    reliable: true,
    note: isSimulated
      ? 'Magnitud hipotética calculada dentro de simulación aislada.'
      : 'Estimación preliminar calculada con mediana robusta sobre amplitudes calibradas.',
    classification: isSimulated ? 'simulado' : 'calculado',
  };
}

export interface TwoStationCompatibilityEvaluation {
  compatible: boolean;
  reason: string;
  stations: string[];
  selectedPicks: PhasePick[];
  selectedDetections: DetectionResult[];
  summary: EarlyCandidateCompatibilitySummary;
}

/**
 * Evaluates whether detections/picks from two distinct stations can plausibly belong to
 * the same seismic source (Estado B: Candidato temprano "EN EVALUACIÓN") while rejecting
 * coincident noise, clock-skewed stations, duplicate picks, and physically acausal arrivals.
 */
export function evaluateTwoStationCompatibility(params: {
  picks: PhasePick[];
  detections?: DetectionResult[];
  stations: SeismicStation[];
  staLtaTriggerRatio?: number;
  vpKmS?: number;
  vsKmS?: number;
  nowMs?: number;
  maxDistKm?: number;
}): TwoStationCompatibilityEvaluation {
  const {
    picks,
    detections = [],
    stations,
    staLtaTriggerRatio = DEFAULT_LIVE_STA_LTA_THRESHOLD,
    vpKmS = 6.0,
    nowMs = Date.now(),
    maxDistKm = 550,
  } = params;

  const emptySummary: EarlyCandidateCompatibilitySummary = {
    interStationDistKm: 0,
    observedDeltaSec: 0,
    maxPhysicalDeltaSec: 0,
    temporalMarginSec: 0,
    meanStaLtaRatio: 0,
    spPhasesCount: 0,
    clockSyncOk: true,
    notes: 'Sin par de estaciones evaluable.',
  };

  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(`${s.network}.${s.code}`, s);
    stationMap.set(s.code, s);
  }

  // Deduplicate P picks per station keeping highest-SNR recent valid arrival
  const pBySta = new Map<string, PhasePick[]>();
  const sBySta = new Map<string, PhasePick[]>();
  let clockSyncOk = true;
  let clockIssueReason = '';

  for (const pick of picks) {
    const key = `${pick.network}.${pick.station}`;
    const sta = stationMap.get(key) || stationMap.get(pick.station);
    if (!sta) continue;
    const tMs = new Date(pick.arrivalTimeUtc).getTime();
    if (!Number.isFinite(tMs)) {
      clockSyncOk = false;
      clockIssueReason = `Marca temporal inválida en ${key}`;
      continue;
    }
    if (tMs - nowMs > 10_000) {
      clockSyncOk = false;
      clockIssueReason = `Reloj adelantado o desincronizado en ${key} (+${((tMs - nowMs) / 1000).toFixed(1)} s)`;
      continue;
    }

    if (pick.phaseType === 'P') {
      const arr = pBySta.get(key) || [];
      const dup = arr.some(
        (existing) => Math.abs(new Date(existing.arrivalTimeUtc).getTime() - tMs) < 1200
      );
      if (!dup) arr.push(pick);
      pBySta.set(key, arr);
    } else if (pick.phaseType === 'S') {
      const arr = sBySta.get(key) || [];
      arr.push(pick);
      sBySta.set(key, arr);
    }
  }

  if (!clockSyncOk && pBySta.size < 2) {
    return {
      compatible: false,
      reason: clockIssueReason || 'Problema de sincronización horaria en estación.',
      stations: [],
      selectedPicks: [],
      selectedDetections: [],
      summary: { ...emptySummary, clockSyncOk: false, notes: clockIssueReason },
    };
  }

  const staKeys = Array.from(pBySta.keys());
  if (staKeys.length < 2) {
    return {
      compatible: false,
      reason: 'Solo se dispone de detección válida en una estación (Estado A individual).',
      stations: staKeys,
      selectedPicks: [],
      selectedDetections: [],
      summary: { ...emptySummary, clockSyncOk },
    };
  }

  const minReqRatio = Math.max(2.0, staLtaTriggerRatio * 0.92);
  let bestPair: {
    picks: PhasePick[];
    stations: string[];
    distKm: number;
    dtSec: number;
    maxPhysDtSec: number;
    meanRatio: number;
    spCount: number;
    score: number;
  } | null = null;
  let lastRejectionReason = 'Las estaciones no cumplen compatibilidad temporal o de relación STA/LTA.';

  for (let i = 0; i < staKeys.length; i++) {
    for (let j = i + 1; j < staKeys.length; j++) {
      const kA = staKeys[i];
      const kB = staKeys[j];
      const sA = stationMap.get(kA) || stationMap.get(kA.split('.')[1]);
      const sB = stationMap.get(kB) || stationMap.get(kB.split('.')[1]);
      if (!sA || !sB) continue;

      const distKm = haversineKm(sA.latitude, sA.longitude, sB.latitude, sB.longitude);
      if (distKm < 3 || distKm > maxDistKm) {
        lastRejectionReason = `Distancia entre ${kA} y ${kB} (${distKm.toFixed(1)} km) fuera de rango regional válido (3–${maxDistKm} km).`;
        continue;
      }

      const maxPhysDtSec = distKm / Math.max(4.6, vpKmS * 0.9) + 1.8;

      for (const pA of pBySta.get(kA) || []) {
        for (const pB of pBySta.get(kB) || []) {
          const tA = new Date(pA.arrivalTimeUtc).getTime();
          const tB = new Date(pB.arrivalTimeUtc).getTime();
          const dtSec = Math.abs(tA - tB) / 1000;

          if (dtSec > maxPhysDtSec) {
            lastRejectionReason = `Diferencia temporal Δt=${dtSec.toFixed(1)} s entre ${kA} y ${kB} excede causalidad sísmica máxima (${maxPhysDtSec.toFixed(1)} s para ${distKm.toFixed(0)} km).`;
            continue;
          }

          const snrA = pA.snr ?? 0;
          const snrB = pB.snr ?? 0;
          if (snrA < minReqRatio || snrB < minReqRatio) {
            lastRejectionReason = `Señal insuficiente frente a ruido ambiental (${kA}: ${snrA.toFixed(1)}, ${kB}: ${snrB.toFixed(1)}; mínimo ${minReqRatio.toFixed(1)}).`;
            continue;
          }

          if (pA.uncertaintySec > 0.9 || pB.uncertaintySec > 0.9) {
            lastRejectionReason = `Calidad de picado baja en ${kA}/${kB}.`;
            continue;
          }

          const sCandsA = (sBySta.get(kA) || []).filter((s) => {
            const sp = (new Date(s.arrivalTimeUtc).getTime() - tA) / 1000;
            return sp >= 0.45 && sp <= 75.0;
          });
          const sCandsB = (sBySta.get(kB) || []).filter((s) => {
            const sp = (new Date(s.arrivalTimeUtc).getTime() - tB) / 1000;
            return sp >= 0.45 && sp <= 75.0;
          });

          const chosenPicks: PhasePick[] = [pA, pB];
          if (sCandsA.length > 0) chosenPicks.push(sCandsA[0]);
          if (sCandsB.length > 0) chosenPicks.push(sCandsB[0]);

          const spCount = (sCandsA.length > 0 ? 1 : 0) + (sCandsB.length > 0 ? 1 : 0);
          const meanRatio = (snrA + snrB) / 2;
          const margin = maxPhysDtSec - dtSec;
          const score = meanRatio + spCount * 3.0 + Math.min(4, margin * 0.2);

          if (!bestPair || score > bestPair.score) {
            bestPair = {
              picks: chosenPicks,
              stations: [kA, kB].sort(),
              distKm,
              dtSec,
              maxPhysDtSec,
              meanRatio,
              spCount,
              score,
            };
          }
        }
      }
    }
  }

  if (!bestPair) {
    return {
      compatible: false,
      reason: lastRejectionReason,
      stations: staKeys,
      selectedPicks: [],
      selectedDetections: [],
      summary: {
        ...emptySummary,
        clockSyncOk,
        notes: lastRejectionReason,
      },
    };
  }

  const pairStaSet = new Set(bestPair.stations);
  const selectedDetections = detections.filter((d) =>
    pairStaSet.has(`${d.network}.${d.station}`)
  );

  const marginSec = Number((bestPair.maxPhysDtSec - bestPair.dtSec).toFixed(2));
  const summary: EarlyCandidateCompatibilitySummary = {
    interStationDistKm: Number(bestPair.distKm.toFixed(1)),
    observedDeltaSec: Number(bestPair.dtSec.toFixed(2)),
    maxPhysicalDeltaSec: Number(bestPair.maxPhysDtSec.toFixed(2)),
    temporalMarginSec: marginSec,
    meanStaLtaRatio: Number(bestPair.meanRatio.toFixed(2)),
    spPhasesCount: bestPair.spCount,
    clockSyncOk,
    notes: `Par compatible ${bestPair.stations.join(' + ')} (dist=${bestPair.distKm.toFixed(1)} km, Δt=${bestPair.dtSec.toFixed(2)} s <= ${bestPair.maxPhysDtSec.toFixed(2)} s, ratio medio=${bestPair.meanRatio.toFixed(1)}).`,
  };

  return {
    compatible: true,
    reason: summary.notes,
    stations: bestPair.stations,
    selectedPicks: bestPair.picks,
    selectedDetections,
    summary,
  };
}

/**
 * Computes non-fabricated stage-by-stage latency measurements from real UTC timestamps.
 * Null timestamps always yield null latency (never invents acquisition = poll time).
 */
export function computePipelineLatencyMetrics(input: {
  dataTimestampUtc?: string | null;
  sampleEndUtc?: string | null;
  dataArrivalUtc?: string | null;
  processingStartUtc?: string | null;
  staLtaDetectionUtc?: string | null;
  centralTransmissionUtc?: string | null;
  associationUtc?: string | null;
  candidateActivationUtc?: string | null;
  clusterValidationUtc?: string | null;
  preliminarySolutionUtc?: string | null;
  measurementNotes?: string;
}): PipelineLatencyMetrics {
  const toMs = (iso?: string | null): number | null => {
    if (!iso) return null;
    const ms = new Date(iso).getTime();
    return Number.isFinite(ms) ? ms : null;
  };
  const diffMs = (fromIso?: string | null, toIso?: string | null): number | null => {
    const a = toMs(fromIso);
    const b = toMs(toIso);
    if (a === null || b === null) return null;
    return Math.max(0, Math.round(b - a));
  };

  const dataTs = input.dataTimestampUtc ?? null;
  const arrivalTs = input.dataArrivalUtc ?? null;
  const procStartTs = input.processingStartUtc ?? null;
  const detWallTs = input.staLtaDetectionUtc ?? null;
  const centralTs = input.centralTransmissionUtc ?? null;
  const assocTs = input.associationUtc ?? null;
  const candTs = input.candidateActivationUtc ?? null;
  const clusterTs = input.clusterValidationUtc ?? null;
  const prelimTs = input.preliminarySolutionUtc ?? null;

  const acquisitionLatencyMs = diffMs(dataTs, arrivalTs);
  const packetTransportLatencyMs = input.sampleEndUtc
    ? diffMs(input.sampleEndUtc, arrivalTs)
    : acquisitionLatencyMs;
  const processingLatencyMs = diffMs(procStartTs, detWallTs);
  const communicationLatencyMs = diffMs(detWallTs, centralTs);
  const assocEndTs = clusterTs || candTs || assocTs;
  const associationLatencyMs = diffMs(centralTs || procStartTs, assocEndTs);

  const originRefTs = dataTs || arrivalTs || procStartTs;
  const totalLatencyToCandidateMs = candTs ? diffMs(originRefTs, candTs) : null;
  const totalLatencyToPreliminaryMs = prelimTs ? diffMs(originRefTs, prelimTs) : null;

  return {
    dataTimestampUtc: dataTs,
    dataArrivalUtc: arrivalTs,
    processingStartUtc: procStartTs,
    staLtaDetectionUtc: detWallTs,
    centralTransmissionUtc: centralTs,
    associationUtc: assocTs,
    candidateActivationUtc: candTs,
    clusterValidationUtc: clusterTs,
    preliminarySolutionUtc: prelimTs,
    acquisitionLatencyMs,
    packetTransportLatencyMs,
    processingLatencyMs,
    communicationLatencyMs,
    associationLatencyMs,
    totalLatencyToCandidateMs,
    totalLatencyToPreliminaryMs,
    measurementNotes:
      input.measurementNotes ||
      'Medición real por marcas UTC (sin suplantar llegada real por hora de consulta).',
  };
}

export interface ProgressiveRelocationInput {
  refEvent: {
    latitude: number;
    longitude: number;
    depthKm: number | null;
    originTimeUtc: string;
  };
  stations: SeismicStation[];
  vpKmS: number;
  vsKmS: number;
  minInitialStations?: number;
  /** When true, omit redundant intermediate passes whose parameters did not materially improve over the prior kept version. */
  onlyMaterialChanges?: boolean;
}

export interface ProgressiveRelocationResult {
  orderedStations: SeismicStation[];
  onlineStationCount: number;
  generatedPicks: PhasePick[];
  initialAssociation: PhaseAssociationResult | null;
  finalAssociation: PhaseAssociationResult | null;
  solutions: HypocenterSolution[];
}

function getStationOperationalTier(station: SeismicStation): number {
  if (
    station.availabilityStatus === 'transmision_confirmada' ||
    station.seedlink?.state === 'conectada' ||
    station.realtimeDataAvailable === true
  ) {
    return 0;
  }
  if (
    station.availabilityStatus === 'retrasada' ||
    station.seedlink?.state === 'datos_retrasados'
  ) {
    return 1;
  }
  return 2;
}

/**
 * Runs sequential Geiger/grid relocations incorporating every active (non-ended)
 * station progressively, starting at minInitialStations (default 3) and adding
 * +1 station per pass with NO hardcoded maximum cap on stations or versions.
 *
 * Synthetic picks generated here use the crustal travel-time model strictly for
 * algorithm evaluation and are explicitly flagged with isSimulated: true.
 */
export function runProgressiveRelocationPasses(
  input: ProgressiveRelocationInput
): ProgressiveRelocationResult {
  const minSta = Math.max(3, Math.round(input.minInitialStations ?? 3));
  const seen = new Set<string>();

  const eligible: SeismicStation[] = [];
  for (const s of input.stations) {
    if (s.endDate) continue;
    if (
      !Number.isFinite(s.latitude) ||
      !Number.isFinite(s.longitude) ||
      Math.abs(s.latitude) > 90 ||
      Math.abs(s.longitude) > 180
    ) {
      continue;
    }
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    eligible.push(s);
  }

  eligible.sort((a, b) => {
    const tierDiff = getStationOperationalTier(a) - getStationOperationalTier(b);
    if (tierDiff !== 0) return tierDiff;
    const distA = haversineKm(input.refEvent.latitude, input.refEvent.longitude, a.latitude, a.longitude);
    const distB = haversineKm(input.refEvent.latitude, input.refEvent.longitude, b.latitude, b.longitude);
    if (distA !== distB) return distA - distB;
    return a.id.localeCompare(b.id);
  });

  const onlineStationCount = eligible.filter((s) => getStationOperationalTier(s) <= 1).length;

  if (eligible.length < minSta) {
    return {
      orderedStations: eligible,
      onlineStationCount,
      generatedPicks: [],
      initialAssociation: null,
      finalAssociation: null,
      solutions: [],
    };
  }

  const t0Ms = new Date(input.refEvent.originTimeUtc).getTime();
  const baseMs = Number.isFinite(t0Ms) ? t0Ms : Date.now();
  const depth = input.refEvent.depthKm ?? 12;
  const runStamp = Date.now();
  const generatedPicks: PhasePick[] = [];

  for (const sta of eligible) {
    const dHoriz = haversineKm(
      input.refEvent.latitude,
      input.refEvent.longitude,
      sta.latitude,
      sta.longitude
    );
    const ttP = predictPanamaTravelTimeSec(dHoriz, depth, input.vpKmS, input.vsKmS, 'P');
    const ttS = predictPanamaTravelTimeSec(dHoriz, depth, input.vpKmS, input.vsKmS, 'S');
    generatedPicks.push({
      id: `inv-P-${sta.id}-${runStamp}`,
      station: sta.code,
      network: sta.network,
      channel: sta.channels[0] || 'HHZ',
      arrivalTimeUtc: new Date(baseMs + ttP * 1000).toISOString(),
      phaseType: 'P',
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.2,
      method: 'Tiempos teóricos sobre catálogo (evaluación de algoritmo Geiger)',
      isSimulated: true,
    });
    generatedPicks.push({
      id: `inv-S-${sta.id}-${runStamp}`,
      station: sta.code,
      network: sta.network,
      channel: sta.channels[0] || 'HHN',
      arrivalTimeUtc: new Date(baseMs + ttS * 1000).toISOString(),
      phaseType: 'S',
      quality: 'Emergente (e)',
      uncertaintySec: 0.35,
      method: 'Tiempos teóricos sobre catálogo (evaluación de algoritmo Geiger)',
      isSimulated: true,
    });
  }

  const solutions: HypocenterSolution[] = [];
  let initialAssociation: PhaseAssociationResult | null = null;
  let finalAssociation: PhaseAssociationResult | null = null;
  let prevSolution: HypocenterSolution | undefined;

  for (let k = minSta; k <= eligible.length; k++) {
    const stationsSoFar = eligible.slice(0, k);
    const picksSoFar = generatedPicks.slice(0, k * 2);
    const assoc = associatePhases(picksSoFar, stationsSoFar, input.vpKmS, input.vsKmS);
    if (k === minSta) initialAssociation = assoc;
    finalAssociation = assoc;

    const sol = locateHypocenter(picksSoFar, stationsSoFar, input.vpKmS, input.vsKmS, prevSolution);
    if (sol) {
      if (input.onlyMaterialChanges && prevSolution) {
        const epicenterShiftKm =
          sol.deltaFromPreviousKm ??
          haversineKm(prevSolution.latitude, prevSolution.longitude, sol.latitude, sol.longitude);
        const depthShiftKm = Math.abs(sol.depthKm - prevSolution.depthKm);
        const horizUncShiftKm = Math.abs(sol.uncertaintyKm - prevSolution.uncertaintyKm);
        const depthUncShiftKm = Math.abs(
          (sol.depthUncertaintyKm ?? 0) - (prevSolution.depthUncertaintyKm ?? 0)
        );
        const gapShiftDeg = Math.abs(
          (sol.azimuthalGapDeg ?? 0) - (prevSolution.azimuthalGapDeg ?? 0)
        );
        const minDistShiftKm = Math.abs(
          (sol.minStationDistKm ?? 0) - (prevSolution.minStationDistKm ?? 0)
        );
        const isMaterial =
          epicenterShiftKm >= 0.15 ||
          depthShiftKm >= 0.2 ||
          horizUncShiftKm >= 0.2 ||
          depthUncShiftKm >= 0.2 ||
          gapShiftDeg >= 2.0 ||
          minDistShiftKm >= 1.0 ||
          sol.quadrantsCovered !== prevSolution.quadrantsCovered ||
          sol.quality !== prevSolution.quality ||
          sol.depthConstrained !== prevSolution.depthConstrained;
        if (!isMaterial) {
          continue;
        }
      }
      solutions.push(sol);
      prevSolution = sol;
    }
  }

  return {
    orderedStations: eligible,
    onlineStationCount,
    generatedPicks,
    initialAssociation,
    finalAssociation,
    solutions,
  };
}
