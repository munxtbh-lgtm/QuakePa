import { haversineKm } from './geoPanama.ts';
import type {
  DetectionResult,
  PhasePick,
  SeismicStation,
} from '../types/seismic.ts';

/**
 * Pure TypeScript port of GlobalQuake 0.11.0-pre1 core real-time seismic algorithms:
 * - BetterAnalysis.java (line 62: nextSample) + Event.findPWaveMethod1
 * - ClusterAnalysis.java (line 444: createNewClusters + expandCluster)
 * - EarthquakeAnalysis.java (line 304: findHypocenter, line 894: analyseHypocenter)
 */

// ---------------------------------------------------------------------------
// Constants matching GlobalQuakeCore Java source
// ---------------------------------------------------------------------------

export const GQ_PHI = 1.61803398875;
export const GQ_EVENT_THRESHOLD = 4.75;
export const GQ_EVENT_END_DURATION_SEC = 7.0;
export const GQ_EVENT_TOO_LONG_DURATION_SEC = 5 * 60.0;
export const GQ_MIN_FREQ_DEFAULT = 2.0;
export const GQ_MAX_FREQ_DEFAULT = 5.0;
export const GQ_MIN_FREQ_LOW = 0.4;
export const GQ_MAX_FREQ_LOW = 5.0;
export const GQ_MIN_FREQ_ULTRA_LOW = 0.01;
export const GQ_MAX_FREQ_ULTRA_LOW = 5.0;

export const GQ_INIT_OFFSET_MS = 4000;
export const GQ_INIT_AVERAGE_RATIO_MS = 10000;

export const GQ_CLUSTER_TRAVEL_VEL_KM_S = 5.0; // ClusterAnalysis.java: dist * 1000 / 5.0
export const GQ_CLUSTER_TIME_MARGIN_MS = 2500; // ClusterAnalysis.java: +- 2500 ms

export const GQ_SPECIAL_PERCENTILE = [0.08, 0.12, 0.18, 0.24, 0.32, 0.40, 0.48];
export const GQ_SLOW_THRESHOLD_MULTIPLIERS = [1.12, 1.5, 1.9, 2.2, 2.4, 2.5, 2.6];

// GlobalQuake WaveformTransformator.java / EarthquakeAnalysis.java sensitivity & quality constants
export const GQ_DEFAULT_SENSITIVITY = 1e9; // counts / (m/s)
export const GQ_MIN_VALID_SENSITIVITY = 10; // WaveformTransformator.java line 21
export const GQ_MIN_RATIO = 16.0; // EarthquakeAnalysis.java line 30 (global default)
export const GQ_PANAMA_MIN_CLUSTER_MAX_RATIO = 10.0; // Panama regional tuning (allows M 3.2–3.7 quakes e.g. 11.2 ratio while blocking weak 7–9.9 noise)
export const GQ_QUADRANTS = 26; // EarthquakeAnalysis.java line 32
export const GQ_OBVIOUS_CORRECT_MAX_DISTANCE_KM = 1000; // EarthquakeAnalysis.java line 45
export const GQ_OBVIOUS_CORRECT_THRESHOLD = 0.30; // EarthquakeAnalysis.java line 46
export const GQ_OBVIOUS_CORRECT_DELETE_THRESHOLD = 0.20; // EarthquakeAnalysis.java line 47
export const GQ_OBVIOUS_CORRECT_INTENSITY_THRESHOLD = 256.0; // EarthquakeAnalysis.java line 48
export const GQ_OBVIOUS_CORRECT_MIN_TOTAL = 8; // EarthquakeAnalysis.java line 49 (global default)
export const GQ_PANAMA_OBVIOUS_MIN_TOTAL = 3; // Panama 9–11 station network tuning
export const GQ_NOISY_STATION_WINDOW_MS = 3 * 60_000;
export const GQ_NOISY_STATION_MAX_WEAK_TRIGGERS = 5;
export const GQ_P_WAVE_INACCURACY_THRESHOLD_MS = 1800; // Settings.java line 35
export const GQ_HYPOCENTER_CORRECT_THRESHOLD_PCT = 50; // Settings.java line 37
export const GQ_GAP_THRESHOLD_MS = 15_000; // Analysis.java gap reset threshold
export const GQ_MIN_QUADRANTS_SCORE = 2.0; // EarthquakeAnalysis.java line 999
export const GQ_PANAMA_P_ONLY_MIN_RATIO = 11.0; // Stricter MIN_RATIO for 3-station P-only clusters while preserving M 3.7 Veraguas (11.2)
export const GQ_EHZ_OBVIOUS_INTENSITY_THRESHOLD_LOW_MAG = 1024.0; // Residential EHZ tuning for 3.2 <= M < 3.8

export function isSensitivityValidGQ(sensitivity?: number | null): boolean {
  return typeof sensitivity === 'number' && Number.isFinite(sensitivity) && sensitivity >= GQ_MIN_VALID_SENSITIVITY;
}

export function normalizeSensitivityGQ(sensitivity?: number | null): {
  effectiveSensitivity: number;
  usingRatio: boolean;
} {
  if (isSensitivityValidGQ(sensitivity)) {
    return { effectiveSensitivity: sensitivity as number, usingRatio: false };
  }
  return { effectiveSensitivity: GQ_DEFAULT_SENSITIVITY, usingRatio: true };
}

// ---------------------------------------------------------------------------
// Lightweight recursive IIR bandpass stream (O(1) per sample)
// Matches GlobalQuake WaveformTransformator intent (DC removal + HP + LP)
// ---------------------------------------------------------------------------

class StreamingBandPass {
  private hpPrevX = 0;
  private hpPrevY = 0;
  private lpPrevY = 0;
  private readonly hpAlpha: number;
  private readonly lpAlpha: number;
  private readonly useLp: boolean;
  private currentValue = 0;
  private prevValue = 0;

  constructor(minFreqHz: number, maxFreqHz: number, sampleRate: number) {
    const sr = Math.max(1, sampleRate);
    const dt = 1 / sr;
    const rcHp = 1 / (2 * Math.PI * Math.max(0.005, minFreqHz));
    this.hpAlpha = rcHp / (rcHp + dt);
    const nyquist = sr * 0.48;
    if (maxFreqHz > 0 && maxFreqHz < nyquist) {
      const rcLp = 1 / (2 * Math.PI * maxFreqHz);
      this.lpAlpha = dt / (rcLp + dt);
      this.useLp = true;
    } else {
      this.lpAlpha = 1;
      this.useLp = false;
    }
  }

  public accept(rawDemeaned: number): number {
    this.prevValue = this.currentValue;
    const hp = this.hpAlpha * (this.hpPrevY + rawDemeaned - this.hpPrevX);
    this.hpPrevX = rawDemeaned;
    this.hpPrevY = hp;
    if (this.useLp) {
      const lp = this.lpPrevY + this.lpAlpha * (hp - this.lpPrevY);
      this.lpPrevY = lp;
      this.currentValue = lp;
    } else {
      this.currentValue = hp;
    }
    return this.currentValue;
  }

  public getCurrentValue(): number {
    return this.currentValue;
  }

  public getVelocity(): number {
    return this.currentValue - this.prevValue;
  }
}

// ---------------------------------------------------------------------------
// 1. BetterAnalysis.java (line 62: nextSample) + Event.findPWaveMethod1
// ---------------------------------------------------------------------------

export interface BetterAnalysisOptions {
  /** Base trigger threshold (GlobalQuake default: 4.75). */
  eventThreshold?: number;
  /** Optional custom initialization seconds for shorter buffers (defaults adapt to buffer length). */
  initWarmupSec?: number;
  /** Allow S-wave peak detection after the P trigger for local/regional Panama hypocenters. */
  detectSecondarySWave?: boolean;
  /** Instrument velocity sensitivity in counts / (m/s) (GlobalQuake WaveformTransformator.java). */
  sensitivityCountsPerMs?: number;
  /** If true, mimics GlobalQuake station.disabled and suppresses event picking. */
  stationDisabled?: boolean;
  isSimulated?: boolean;
}

export interface BetterAnalysisEvent {
  startMs: number;
  startIndex: number;
  endMs: number;
  endIndex: number;
  pWaveMs: number;
  pWaveIndex: number;
  maxRatio: number;
  peakAbsFiltered: number;
  peakVelocity: number;
  peakVelocityLowFreq: number;
  peakVelocityUltraLowFreq: number;
  usingRatio: boolean;
  valid: boolean;
  endedCleanly: boolean;
}

export interface BetterAnalysisResult {
  detections: DetectionResult[];
  picks: PhasePick[];
  events: BetterAnalysisEvent[];
}

/**
 * Exact backward P-wave onset refinement modeled after GlobalQuake Event.findPWaveMethod1().
 */
function findPWaveOnsetBackwards(
  startIndex: number,
  sampleRate: number,
  startMs: number,
  mediumRatios: Float64Array,
  specialRatios: Float64Array,
  ratios: Float64Array,
  maxRatio: number
): { pIndex: number; pTimeMs: number } {
  // Choose strength level mirroring RECALCULATE_P_WAVE_THRESHOLDS
  const thresholds = [16.0, 32.0, 64.0, 128.0, 512.0, 2048.0];
  let strengthLevel = 0;
  for (let i = 0; i < thresholds.length; i++) {
    if (maxRatio >= thresholds[i]) strengthLevel = i + 1;
  }
  const safeLevel = Math.min(GQ_SPECIAL_PERCENTILE.length - 1, Math.max(0, strengthLevel));
  const lookBackSec = Math.min(30, 60.0 / Math.max(1, safeLevel));
  const lookBackIdx = Math.max(0, startIndex - Math.round(lookBackSec * sampleRate));

  const slows: number[] = [];
  let maxSpecial = -Infinity;
  let minSpecial = Infinity;

  for (let i = lookBackIdx; i <= startIndex; i++) {
    const m = mediumRatios[i];
    if (Number.isFinite(m) && m > 0) slows.push(m);
    const sp = specialRatios[i];
    if (Number.isFinite(sp) && sp > 0) {
      if (sp > maxSpecial) maxSpecial = sp;
      if (sp < minSpecial) minSpecial = sp;
    }
  }

  if (slows.length < 3 || !Number.isFinite(maxSpecial) || !Number.isFinite(minSpecial)) {
    return { pIndex: startIndex, pTimeMs: startMs };
  }

  maxSpecial = Math.max(minSpecial * 5.0, maxSpecial);
  slows.sort((a, b) => a - b);
  const slow15Pct = slows[Math.floor((slows.length - 1) * 0.175)];
  const mul = GQ_SPECIAL_PERCENTILE[safeLevel] * 1.1;
  const specialThreshold = maxSpecial * mul + (1 - mul) * minSpecial;
  const slowThresholdMultiplier = GQ_SLOW_THRESHOLD_MULTIPLIERS[safeLevel];

  let pIdx = startIndex;
  for (let i = startIndex; i >= lookBackIdx; i--) {
    const ratioOk = ratios[i] <= slow15Pct * (slowThresholdMultiplier * 1.25);
    const specialOk = specialRatios[i] <= specialThreshold;
    if (ratioOk && specialOk) {
      pIdx = i;
      break;
    }
  }

  const pTimeMs = startMs - ((startIndex - pIdx) / sampleRate) * 1000;
  return { pIndex: pIdx, pTimeMs };
}

/**
 * Port of GlobalQuake `BetterAnalysis.java` (line 62: `nextSample`).
 * Uses 3 bandpass transforms and O(1) exponential averages with gated longAverage baseline
 * (frozen whenever shortAverage / longAverage >= 4.0 so earthquakes do not inflate noise floor).
 */
export function runBetterAnalysisDetector(
  samples: number[],
  sampleRate: number,
  startTimeUtc: string,
  network: string,
  station: string,
  channel: string,
  dataSource: DetectionResult['dataSource'],
  options: BetterAnalysisOptions = {}
): BetterAnalysisResult {
  const n = samples.length;
  const startMs = new Date(startTimeUtc).getTime();
  if (!Number.isFinite(startMs) || sampleRate <= 0 || n < Math.max(20, Math.floor(sampleRate * 4))) {
    return { detections: [], picks: [], events: [] };
  }

  const { effectiveSensitivity, usingRatio } = normalizeSensitivityGQ(options.sensitivityCountsPerMs);
  const sensitivityGain = GQ_DEFAULT_SENSITIVITY / effectiveSensitivity;

  const processingStartUtc = new Date().toISOString();
  const baseThreshold =
    options.eventThreshold !== undefined && Number.isFinite(options.eventThreshold) && options.eventThreshold > 0
      ? options.eventThreshold
      : GQ_EVENT_THRESHOLD;

  const waveformDefault = new StreamingBandPass(GQ_MIN_FREQ_DEFAULT, GQ_MAX_FREQ_DEFAULT, sampleRate);
  const waveformLowFreq = new StreamingBandPass(GQ_MIN_FREQ_LOW, GQ_MAX_FREQ_LOW, sampleRate);
  const waveformUltraLowFreq = new StreamingBandPass(GQ_MIN_FREQ_ULTRA_LOW, GQ_MAX_FREQ_ULTRA_LOW, sampleRate);

  const bufferSec = n / sampleRate;
  // Adaptive warmup so shorter test/backfill buffers (~15–20s) still lock onto background cleanly
  // while long live buffers use GlobalQuake's exact 4s offset + 10s average initialization.
  const initOffsetSamples =
    options.initWarmupSec !== undefined
      ? Math.max(4, Math.round(Math.min(options.initWarmupSec * 0.35, 4.0) * sampleRate))
      : bufferSec >= 24
        ? Math.round((GQ_INIT_OFFSET_MS / 1000) * sampleRate)
        : Math.max(4, Math.round(Math.min(3.0, bufferSec * 0.22) * sampleRate));
  const initAvgSamples =
    options.initWarmupSec !== undefined
      ? Math.max(8, Math.round(Math.min(options.initWarmupSec * 0.65, 10.0) * sampleRate))
      : bufferSec >= 24
        ? Math.round((GQ_INIT_AVERAGE_RATIO_MS / 1000) * sampleRate)
        : Math.max(8, Math.round(Math.min(6.0, bufferSec * 0.33) * sampleRate));
  const initTotalSamples = Math.min(Math.floor(n * 0.65), initOffsetSamples + initAvgSamples);

  const ratios = new Float64Array(n);
  const mediumRatios = new Float64Array(n);
  const specialRatios = new Float64Array(n);
  const absFilteredArr = new Float64Array(n);

  let initialOffsetSum = 0;
  let initialOffsetCnt = 0;
  let initialRatioSum = 0;
  let initialRatioCnt = 0;
  let initialOffset = 0;

  let shortAverage = 1e-9;
  let mediumAverage = 1e-9;
  let longAverage = 1e-9;
  let thirdAverage = 1e-9;
  let specialAverage = 1e-9;

  let status: 'INIT' | 'IDLE' | 'EVENT' = 'INIT';
  let initProgress = 0;
  let eventTimerMs = startMs;

  const events: BetterAnalysisEvent[] = [];
  let activeEvent: BetterAnalysisEvent | null = null;
  const dtMs = 1000 / sampleRate;

  const alphaShort = 1 / Math.max(1, sampleRate * 0.5);
  const alphaMedium = 1 / Math.max(1, sampleRate * 6.0);
  const alphaThird = 1 / Math.max(1, sampleRate * 30.0);
  const alphaSpecial = 1 / Math.max(1, sampleRate * 40.0);
  const alphaLong = 1 / Math.max(1, sampleRate * 200.0);
  const alphaInitLong = 1 / Math.max(1, sampleRate * 6.0);

  for (let i = 0; i < n; i++) {
    const v = samples[i];
    if (!Number.isFinite(v)) continue;
    const timeMs = startMs + i * dtMs;

    if (status === 'INIT') {
      if (initProgress <= initOffsetSamples) {
        initialOffsetSum += v;
        initialOffsetCnt++;
        if (initProgress >= initOffsetSamples * 0.25) {
          const tmpOffset = initialOffsetSum / initialOffsetCnt;
          const dv = v - tmpOffset;
          waveformDefault.accept(dv);
          waveformLowFreq.accept(dv);
          waveformUltraLowFreq.accept(dv);
          const fv = waveformDefault.getCurrentValue();
          initialRatioSum += Math.abs(fv);
          initialRatioCnt++;
          longAverage = Math.max(1e-9, initialRatioSum / initialRatioCnt);
        }
      } else if (initProgress <= initTotalSamples) {
        const tmpOffset = initialOffsetSum / Math.max(1, initialOffsetCnt);
        const dv = v - tmpOffset;
        waveformDefault.accept(dv);
        waveformLowFreq.accept(dv);
        waveformUltraLowFreq.accept(dv);
        const fv = waveformDefault.getCurrentValue();
        longAverage = Math.max(1e-9, longAverage - (longAverage - Math.abs(fv)) * alphaInitLong);
      } else {
        initialOffset = initialOffsetSum / Math.max(1, initialOffsetCnt);
        shortAverage = longAverage;
        mediumAverage = longAverage;
        specialAverage = longAverage * 2.5;
        thirdAverage = longAverage;
        longAverage = Math.max(1e-9, longAverage * 0.75);
        status = 'IDLE';
        eventTimerMs = timeMs;
      }
      initProgress++;
      continue;
    }

    const dv = v - initialOffset;
    waveformDefault.accept(dv);
    waveformLowFreq.accept(dv);
    waveformUltraLowFreq.accept(dv);

    const filteredV = waveformDefault.getCurrentValue();
    const absFilteredV = Math.abs(filteredV);
    absFilteredArr[i] = absFilteredV;

    // BetterAnalysis.java lines 126-138
    shortAverage -= (shortAverage - absFilteredV) * alphaShort;
    mediumAverage -= (mediumAverage - absFilteredV) * alphaMedium;
    thirdAverage -= (thirdAverage - absFilteredV) * alphaThird;

    if (absFilteredV > specialAverage) {
      specialAverage = absFilteredV;
    } else {
      specialAverage -= (specialAverage - absFilteredV) * alphaSpecial;
    }

    const safeLong = Math.max(1e-9, longAverage);
    if (shortAverage / safeLong < 4.0) {
      longAverage = Math.max(1e-9, longAverage - (longAverage - absFilteredV) * alphaLong);
    }

    const ratio = shortAverage / Math.max(1e-9, longAverage);
    const mediumRatio = mediumAverage / Math.max(1e-9, longAverage);
    const specialRatio = specialAverage / Math.max(1e-9, longAverage);
    ratios[i] = ratio;
    mediumRatios[i] = mediumRatio;
    specialRatios[i] = specialRatio;

    // WaveformTransformator.java: normalize velocity by DEFAULT_SENSITIVITY / sensitivity
    const vel = Math.abs(waveformDefault.getVelocity()) * sensitivityGain;
    const velLow = Math.abs(waveformLowFreq.getVelocity()) * sensitivityGain;
    const velUltraLow = Math.abs(waveformUltraLowFreq.getVelocity()) * sensitivityGain;

    // BetterAnalysis.java lines 140-152: dual-tier trigger condition (+ !station.disabled)
    if (status === 'IDLE' && !options.stationDisabled) {
      const cond1 = ratio >= baseThreshold * 1.3 && timeMs - eventTimerMs > 200;
      const cond2 = ratio >= baseThreshold * 2.05 && timeMs - eventTimerMs > 100;
      const condMain = shortAverage / Math.max(1e-9, thirdAverage) > 3.0;
      if (condMain && (cond1 || cond2)) {
        status = 'EVENT';
        const { pIndex, pTimeMs } = findPWaveOnsetBackwards(
          i,
          sampleRate,
          timeMs,
          mediumRatios,
          specialRatios,
          ratios,
          ratio
        );
        activeEvent = {
          startMs: timeMs,
          startIndex: i,
          endMs: timeMs,
          endIndex: i,
          pWaveMs: pTimeMs,
          pWaveIndex: pIndex,
          maxRatio: ratio,
          peakAbsFiltered: absFilteredV,
          peakVelocity: vel,
          peakVelocityLowFreq: velLow,
          peakVelocityUltraLowFreq: velUltraLow,
          usingRatio,
          valid: true,
          endedCleanly: false,
        };
        events.push(activeEvent);
      }
    }

    if (ratio < baseThreshold) {
      eventTimerMs = timeMs;
    }

    // BetterAnalysis.java lines 158-176: clean end, max duration, or glitch rejection
    if (status === 'EVENT' && activeEvent) {
      if (ratio > activeEvent.maxRatio) activeEvent.maxRatio = ratio;
      if (absFilteredV > activeEvent.peakAbsFiltered) activeEvent.peakAbsFiltered = absFilteredV;
      if (vel > activeEvent.peakVelocity) activeEvent.peakVelocity = vel;
      if (velLow > activeEvent.peakVelocityLowFreq) activeEvent.peakVelocityLowFreq = velLow;
      if (velUltraLow > activeEvent.peakVelocityUltraLowFreq) {
        activeEvent.peakVelocityUltraLowFreq = velUltraLow;
      }
      activeEvent.endMs = timeMs;
      activeEvent.endIndex = i;

      const timeFromStartSec = (timeMs - activeEvent.startMs) / 1000;
      if (timeFromStartSec >= GQ_EVENT_END_DURATION_SEC && mediumAverage < thirdAverage * 0.95) {
        status = 'IDLE';
        activeEvent.endedCleanly = true;
        activeEvent = null;
      } else if (timeFromStartSec >= GQ_EVENT_TOO_LONG_DURATION_SEC) {
        // Max duration safeguard: close cleanly and reset status
        status = 'IDLE';
        activeEvent.endedCleanly = true;
        activeEvent = null;
      } else if (
        timeFromStartSec >= 1.0 &&
        ((timeFromStartSec < 7.5 && shortAverage < longAverage * 1.25) ||
          shortAverage < mediumAverage * 0.12)
      ) {
        status = 'IDLE';
        if (activeEvent.maxRatio >= 16 && timeFromStartSec >= 1.5) {
          activeEvent.endedCleanly = true;
        } else {
          activeEvent.valid = false;
        }
        activeEvent = null;
      }
    }
  }

  // Event.checkValidity(): suppress duplicate detections closer than 3000 ms (MIN_EVENT_DIFF)
  const MIN_EVENT_DIFF_MS = 3000;
  for (let i = 0; i < events.length; i++) {
    const e1 = events[i];
    if (!e1.valid) continue;
    for (let j = i + 1; j < events.length; j++) {
      const e2 = events[j];
      if (!e2.valid) continue;
      if (Math.abs(e1.pWaveMs - e2.pWaveMs) < MIN_EVENT_DIFF_MS) {
        if (e1.startMs > e2.startMs) e1.valid = false;
        else e2.valid = false;
      }
    }
  }

  const detections: DetectionResult[] = [];
  const picks: PhasePick[] = [];
  const validEvents = events.filter((e) => e.valid);

  let lastPrimaryP: {
    pWaveMs: number;
    peakAbsFiltered: number;
    maxRatio: number;
    uncertaintySec: number;
    hasS: boolean;
  } | null = null;

  for (const ev of validEvents) {
    // Refine P-wave onset once more using peak maxRatio (Event.findPWaveMethod1 progressive pass)
    const refined = findPWaveOnsetBackwards(
      ev.startIndex,
      sampleRate,
      ev.startMs,
      mediumRatios,
      specialRatios,
      ratios,
      ev.maxRatio
    );
    ev.pWaveIndex = refined.pIndex;
    ev.pWaveMs = refined.pTimeMs;

    const pIso = new Date(ev.pWaveMs).toISOString();
    const detectedAtWallUtc = new Date().toISOString();
    const durationSec = Number(Math.max(0.5, (ev.endMs - ev.pWaveMs) / 1000).toFixed(2));
    const quality: DetectionResult['quality'] =
      ev.maxRatio >= 16 ? 'Alta' : ev.maxRatio >= baseThreshold * 1.6 ? 'Media' : 'Baja';
    const pickQuality: PhasePick['quality'] =
      quality === 'Alta' ? 'Impulsiva (i)' : quality === 'Media' ? 'Emergente (e)' : 'Estimada';
    const uncertaintySec = quality === 'Alta' ? 0.25 : quality === 'Media' ? 0.45 : 0.75;

    // Regional S-wave pairing: if a clearly stronger burst (>= 1.45x P peak) arrives 1.4–45s
    // after a primary P event that has not yet emitted an S pick, classify it as the S wave
    // instead of creating a duplicate P pick.
    if (options.detectSecondarySWave !== false && lastPrimaryP && !lastPrimaryP.hasS) {
      const spSec = (ev.pWaveMs - lastPrimaryP.pWaveMs) / 1000;
      if (
        spSec >= 1.4 &&
        spSec <= 45.0 &&
        ev.peakAbsFiltered >= Math.max(1e-6, lastPrimaryP.peakAbsFiltered * 1.45)
      ) {
        picks.push({
          id: `gq-pick-${network}.${station}-S-${Math.round(ev.pWaveMs)}`,
          network,
          station,
          channel,
          phaseType: 'S',
          arrivalTimeUtc: pIso,
          quality: ev.peakAbsFiltered >= lastPrimaryP.peakAbsFiltered * 2.2 ? 'Impulsiva (i)' : 'Emergente (e)',
          uncertaintySec: Math.min(1.0, lastPrimaryP.uncertaintySec + 0.15),
          method: 'QuakePa Análisis Avanzado (par regional S posterior a P)',
          snr: Number(Math.max(1, ev.maxRatio).toFixed(2)),
          processingStartUtc,
          detectedAtWallUtc,
          isSimulated: options.isSimulated || false,
        });
        lastPrimaryP.hasS = true;
        continue;
      }
    }

    detections.push({
      id: `gq-det-${network}.${station}-${Math.round(ev.pWaveMs)}`,
      detectedAtUtc: pIso,
      network,
      station,
      channel,
      method: 'STA/LTA',
      parameters: `QuakePa Análisis Avanzado (3 bandas, umbral=${baseThreshold.toFixed(2)}, dur=${durationSec}s)`,
      staLtaRatio: Number(ev.maxRatio.toFixed(2)),
      staLtaThresholdUsed: baseThreshold,
      quality,
      dataSource,
      processingStartUtc,
      detectedAtWallUtc,
      isSimulated: options.isSimulated || false,
    });

    picks.push({
      id: `gq-pick-${network}.${station}-P-${Math.round(ev.pWaveMs)}`,
      network,
      station,
      channel,
      phaseType: 'P',
      arrivalTimeUtc: pIso,
      quality: pickQuality,
      uncertaintySec,
      method: 'QuakePa Análisis Avanzado (arribo P)',
      snr: Number(Math.max(1, ev.maxRatio).toFixed(2)),
      processingStartUtc,
      detectedAtWallUtc,
      isSimulated: options.isSimulated || false,
    });

    let emittedInlineS = false;
    // Optional regional S-wave onset extraction inside active event envelope
    if (options.detectSecondarySWave !== false && ev.endIndex - ev.pWaveIndex >= Math.round(sampleRate * 1.2)) {
      const pPeakSearchEnd = Math.min(ev.endIndex, ev.pWaveIndex + Math.round(sampleRate * 2.0));
      let pLocalPeak = 0;
      for (let k = ev.pWaveIndex; k <= pPeakSearchEnd; k++) {
        if (absFilteredArr[k] > pLocalPeak) pLocalPeak = absFilteredArr[k];
      }
      const sSearchStart = ev.pWaveIndex + Math.round(sampleRate * 1.4);
      const sSearchEnd = Math.min(ev.endIndex, ev.pWaveIndex + Math.round(sampleRate * 45));
      let sPeakIdx = -1;
      let sPeakVal = 0;
      for (let k = sSearchStart; k <= sSearchEnd; k++) {
        if (absFilteredArr[k] > sPeakVal) {
          sPeakVal = absFilteredArr[k];
          sPeakIdx = k;
        }
      }
      // Require clearly stronger secondary shear arrival (> 1.45x P peak)
      if (sPeakIdx !== -1 && sPeakVal >= Math.max(1e-6, pLocalPeak * 1.45)) {
        const sMs = startMs + sPeakIdx * dtMs;
        const sIso = new Date(sMs).toISOString();
        picks.push({
          id: `gq-pick-${network}.${station}-S-${Math.round(sMs)}`,
          network,
          station,
          channel,
          phaseType: 'S',
          arrivalTimeUtc: sIso,
          quality: sPeakVal >= pLocalPeak * 2.2 ? 'Impulsiva (i)' : 'Emergente (e)',
          uncertaintySec: Math.min(1.0, uncertaintySec + 0.15),
          method: 'QuakePa Análisis Avanzado (envolvente S regional)',
          snr: Number(Math.max(1, ev.maxRatio * (sPeakVal / Math.max(1e-6, pLocalPeak))).toFixed(2)),
          processingStartUtc,
          detectedAtWallUtc,
          isSimulated: options.isSimulated || false,
        });
        emittedInlineS = true;
      }
    }

    lastPrimaryP = {
      pWaveMs: ev.pWaveMs,
      peakAbsFiltered: ev.peakAbsFiltered,
      maxRatio: ev.maxRatio,
      uncertaintySec,
      hasS: emittedInlineS,
    };
  }

  return { detections, picks, events: validEvents };
}

// ---------------------------------------------------------------------------
// 2. ClusterAnalysis.java (line 444: createNewClusters + expandCluster)
// ---------------------------------------------------------------------------

export interface GQCluster {
  id: string;
  rootLat: number;
  rootLon: number;
  stations: string[];
  picks: PhasePick[];
  pPicks: PhasePick[];
  sPicks: PhasePick[];
  createdAtMs: number;
}

export interface ClusterAnalysisGQOptions {
  /** Minimum stations required to create a cluster (Panama regional default: 3). */
  clusterMinSize?: number;
  /** Maximum inter-station propagation velocity denominator (GlobalQuake default: 5.0 km/s). */
  travelVelKmS?: number;
  /** Time tolerance margin around travel window (GlobalQuake default: 2500 ms). */
  marginMs?: number;
  /** Max neighbor distance in km to consider during cluster seeding (default: 450 km for Panama). */
  maxNeighborDistKm?: number;
}

function stationKey(network: string, station: string): string {
  const net = network.trim().toUpperCase();
  const sta = station.trim().toUpperCase();
  return net ? `${net}.${sta}` : sta;
}

function potentialArrivalGQ(
  candidateMs: number,
  anchorMs: number,
  distKm: number,
  velKmS: number,
  marginMs: number
): boolean {
  const halfWindowMs = (distKm / velKmS) * 1000.0 + marginMs;
  return candidateMs >= anchorMs - halfWindowMs && candidateMs <= anchorMs + halfWindowMs;
}

/**
 * Port of GlobalQuake `ClusterAnalysis.java` (line 444: `createNewClusters` & `expandCluster`).
 * Groups compatible P-wave picks across neighboring stations using GlobalQuake's exact
 * `(dist * 1000 / 5.0) + 2500 ms` travel-time window and BFS cluster expansion.
 */
export function createNewClustersGQ(
  picks: PhasePick[],
  stations: SeismicStation[],
  options: ClusterAnalysisGQOptions = {}
): GQCluster[] {
  const minSize = Math.max(2, options.clusterMinSize ?? 3);
  const velKmS = options.travelVelKmS ?? GQ_CLUSTER_TRAVEL_VEL_KM_S;
  const marginMs = options.marginMs ?? GQ_CLUSTER_TIME_MARGIN_MS;
  const maxNeighborDistKm = options.maxNeighborDistKm ?? 550;

  const stationMap = new Map<string, SeismicStation>();
  for (const s of stations) {
    stationMap.set(stationKey(s.network, s.code), s);
    stationMap.set(s.code.trim().toUpperCase(), s);
  }

  const pPickItems = picks
    .filter((p) => p.phaseType === 'P')
    .map((p) => {
      const key = stationKey(p.network, p.station);
      const sta = stationMap.get(key) || stationMap.get(p.station.trim().toUpperCase());
      const ms = new Date(p.arrivalTimeUtc).getTime();
      if (!sta || !Number.isFinite(ms)) return null;
      return { pick: p, key, sta, ms, assigned: false };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.ms - b.ms);

  const clusters: GQCluster[] = [];

  // ClusterAnalysis.java line 444: createNewClusters()
  for (let i = 0; i < pPickItems.length; i++) {
    const seed = pPickItems[i];
    if (seed.assigned) continue;

    const validItems = [seed];
    const usedStations = new Set<string>([seed.key]);

    for (let j = 0; j < pPickItems.length; j++) {
      const other = pPickItems[j];
      if (other === seed || other.assigned || usedStations.has(other.key)) continue;
      const distKm = haversineKm(seed.sta.latitude, seed.sta.longitude, other.sta.latitude, other.sta.longitude);
      if (distKm > maxNeighborDistKm) continue;
      if (potentialArrivalGQ(other.ms, seed.ms, distKm, velKmS, marginMs)) {
        validItems.push(other);
        usedStations.add(other.key);
      }
    }

    if (validItems.length < minSize) continue;

    for (const item of validItems) item.assigned = true;

    // ClusterAnalysis.java line 367: expandCluster() BFS propagation
    const frontier = [...validItems];
    while (frontier.length > 0) {
      const nextFrontier: typeof validItems = [];
      for (const cur of frontier) {
        for (const cand of pPickItems) {
          if (cand.assigned || usedStations.has(cand.key)) continue;
          const distKm = haversineKm(cur.sta.latitude, cur.sta.longitude, cand.sta.latitude, cand.sta.longitude);
          if (distKm > maxNeighborDistKm) continue;
          if (potentialArrivalGQ(cand.ms, cur.ms, distKm, velKmS, marginMs)) {
            cand.assigned = true;
            usedStations.add(cand.key);
            validItems.push(cand);
            nextFrontier.push(cand);
          }
        }
      }
      frontier.length = 0;
      frontier.push(...nextFrontier);
    }

    // Calculate cluster anchor (rootLat/rootLon)
    const rootLat = validItems.reduce((s, it) => s + it.sta.latitude, 0) / validItems.length;
    const rootLon = validItems.reduce((s, it) => s + it.sta.longitude, 0) / validItems.length;
    const clusterPPicks = validItems.map((it) => it.pick);

    // Attach compatible S picks belonging to stations inside this cluster
    const pTimeBySta = new Map<string, number>();
    for (const it of validItems) {
      const prev = pTimeBySta.get(it.key);
      if (prev === undefined || it.ms < prev) pTimeBySta.set(it.key, it.ms);
    }
    const clusterSPicks = picks.filter((p) => {
      if (p.phaseType !== 'S') return false;
      const key = stationKey(p.network, p.station);
      const pMs = pTimeBySta.get(key);
      if (pMs === undefined) return false;
      const sMs = new Date(p.arrivalTimeUtc).getTime();
      const spSec = (sMs - pMs) / 1000;
      return spSec >= 0.45 && spSec <= 75.0;
    });

    const clusterId = `gq-cluster-${Math.round(seed.ms)}-${usedStations.size}sta`;
    clusters.push({
      id: clusterId,
      rootLat,
      rootLon,
      stations: Array.from(usedStations).sort(),
      picks: [...clusterPPicks, ...clusterSPicks],
      pPicks: clusterPPicks,
      sPicks: clusterSPicks,
      createdAtMs: seed.ms,
    });
  }

  // Largest cluster first (then earliest)
  return clusters.sort((a, b) => b.stations.length - a.stations.length || a.createdAtMs - b.createdAtMs);
}

// ---------------------------------------------------------------------------
// 3. EarthquakeAnalysis.java (line 304: findHypocenter, line 894: analyseHypocenter)
// ---------------------------------------------------------------------------

export interface GQExactPickedEvent {
  stationId: string;
  phaseType: 'P' | 'S';
  arrivalMs: number;
  lat: number;
  lon: number;
  elevationM: number;
  angleDeg: number;
  distKm: number;
  maxRatio: number;
}

export interface GQPreliminaryHypocenter {
  lat: number;
  lon: number;
  depthKm: number;
  originMs: number;
  err: number;
  correctStations: number;
  rmsSec: number;
}

export interface GQHypocenterFinderSettings {
  pWaveInaccuracyThresholdMs?: number;
  sWaveInaccuracyThresholdMs?: number;
  maxDepthKm?: number;
  vpKmS?: number;
  vsKmS?: number;
  reduceIterations?: number;
  reduceLimit?: number;
  reduceAmount?: number;
  /** Number of Fibonacci spiral points per zoom stage (fast Panama tuning by default). */
  regionalPoints?: number;
  mesoPoints?: number;
  exactPoints?: number;
  depthPoints?: number;
  regionalMaxDistKm?: number;
}

const EARTH_RADIUS_KM = 6371.0;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function moveOnGlobeKm(latDeg: number, lonDeg: number, distKm: number, bearingDeg: number): [number, number] {
  if (distKm <= 1e-6) return [latDeg, lonDeg];
  const angularDist = distKm / EARTH_RADIUS_KM;
  const brng = bearingDeg * DEG_TO_RAD;
  const lat1 = latDeg * DEG_TO_RAD;
  const lon1 = lonDeg * DEG_TO_RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinD = Math.sin(angularDist);
  const cosD = Math.cos(angularDist);

  const sinLat2 = sinLat1 * cosD + cosLat1 * sinD * Math.cos(brng);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1 + Math.atan2(Math.sin(brng) * sinD * cosLat1, cosD - sinLat1 * Math.sin(lat2));

  return [lat2 * RAD_TO_DEG, lon2 * RAD_TO_DEG];
}

function getElevationCorrectionSec(elevationM: number): number {
  return elevationM / 6000.0; // EarthquakeAnalysis.java line 950
}

function predictTravelTimeSecGQ(
  distKm: number,
  depthKm: number,
  vpKmS: number,
  vsKmS: number,
  phaseType: 'P' | 'S'
): number {
  const safeDepth = Math.max(0, depthKm);
  const hypoKm = Math.sqrt(distKm * distKm + safeDepth * safeDepth);
  if (phaseType === 'S') {
    const effVs = distKm > 120 ? vsKmS * 1.03 : vsKmS;
    return hypoKm / Math.max(2.0, effVs);
  }
  // Regional Panama crustal gradient (matches TauP shallow crust + Moho refraction smoothly)
  if (distKm <= 115) {
    return hypoKm / Math.max(4.5, vpKmS);
  }
  const crossover = 115 / Math.max(4.5, vpKmS);
  const pnVel = Math.max(7.6, vpKmS * 1.28);
  const direct = hypoKm / Math.max(4.5, vpKmS);
  const refracted = crossover + (distKm - 115) / pnVel + Math.max(0, safeDepth - 10) * 0.04;
  return Math.min(direct, refracted);
}

/**
 * EarthquakeAnalysis.java line 805: calculateHeuristic
 */
export function calculateHeuristicGQ(h: GQPreliminaryHypocenter): number {
  const safeErr = Math.max(1e-6, h.err);
  return (h.correctStations * h.correctStations) / (safeErr * safeErr);
}

/**
 * EarthquakeAnalysis.java line 809: selectBetterHypocenter
 */
export function selectBetterHypocenterGQ(
  h1: GQPreliminaryHypocenter | null,
  h2: GQPreliminaryHypocenter | null
): GQPreliminaryHypocenter | null {
  if (!h1) return h2;
  if (!h2) return h1;
  if (h1.correctStations > Math.floor(h2.correctStations * 1.3)) return h1;
  if (h2.correctStations > Math.floor(h1.correctStations * 1.3)) return h2;
  return calculateHeuristicGQ(h1) > calculateHeuristicGQ(h2) ? h1 : h2;
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` (line 894: `analyseHypocenter`).
 * Evaluates a candidate `(lat, lon, depthKm)` against all P/S picks using:
 * - elevation correction (`elevation / 6000.0`)
 * - median origin time (resistant to pick outliers!)
 * - Huber-like 0.2 slope damping beyond inaccuracy threshold
 */
export function analyseHypocenterGQ(
  lat: number,
  lon: number,
  depthKm: number,
  events: GQExactPickedEvent[],
  settings: GQHypocenterFinderSettings = {},
  originsScratch?: Float64Array
): GQPreliminaryHypocenter {
  const n = events.length;
  if (n === 0) {
    return { lat, lon, depthKm, originMs: 0, err: Number.MAX_VALUE, correctStations: 0, rmsSec: 999 };
  }
  const vpKmS = settings.vpKmS ?? 5.8;
  const vsKmS = settings.vsKmS ?? 3.5;
  const pThreshMs = settings.pWaveInaccuracyThresholdMs ?? 1200;
  const sThreshMs = settings.sWaveInaccuracyThresholdMs ?? 1800;

  const origins = originsScratch && originsScratch.length >= n ? originsScratch.subarray(0, n) : new Float64Array(n);

  for (let i = 0; i < n; i++) {
    const ev = events[i];
    const ttSec =
      predictTravelTimeSecGQ(ev.distKm, depthKm, vpKmS, vsKmS, ev.phaseType) +
      getElevationCorrectionSec(ev.elevationM);
    origins[i] = ev.arrivalMs - ttSec * 1000;
  }

  // Median origin time (USE_MEDIAN_FOR_ORIGIN = true)
  const sorted = Array.from(origins).sort((a, b) => a - b);
  const bestOriginMs = sorted[Math.floor((n - 1) / 2)];

  let err = 0;
  let sumSqSec = 0;
  let acc = 0;

  for (let i = 0; i < n; i++) {
    const ev = events[i];
    const ttSec =
      predictTravelTimeSecGQ(ev.distKm, depthKm, vpKmS, vsKmS, ev.phaseType) +
      getElevationCorrectionSec(ev.elevationM);
    const originI = ev.arrivalMs - ttSec * 1000;
    const rawAbsMs = Math.abs(originI - bestOriginMs);
    const threshMs = ev.phaseType === 'S' ? sThreshMs : pThreshMs;
    sumSqSec += (rawAbsMs / 1000) ** 2;

    let dampedMs = rawAbsMs;
    if (rawAbsMs < threshMs) {
      acc++;
    } else {
      dampedMs = (rawAbsMs - threshMs) * 0.2 + threshMs;
    }
    const errSec = dampedMs / 1000;
    err += errSec * errSec;
  }

  return {
    lat,
    lon,
    depthKm,
    originMs: bestOriginMs,
    err,
    correctStations: acc,
    rmsSec: Math.sqrt(sumSqSec / n),
  };
}

function updateDistances(events: GQExactPickedEvent[], lat: number, lon: number): void {
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const dKm = haversineKm(ev.lat, ev.lon, lat, lon);
    ev.distKm = dKm;
    ev.angleDeg = (dKm / EARTH_RADIUS_KM) * RAD_TO_DEG;
  }
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` line 847: `getBestAtDepth` (ternary search + 0 km & 10 km).
 */
function getBestAtDepthGQ(
  depthIterations: number,
  maxDepthKm: number,
  lat: number,
  lon: number,
  events: GQExactPickedEvent[],
  settings: GQHypocenterFinderSettings,
  originsScratch: Float64Array,
  currentBest: GQPreliminaryHypocenter | null
): GQPreliminaryHypocenter | null {
  let best = currentBest;
  let lowerBound = 0;
  let upperBound = Math.max(1, maxDepthKm);

  let depthA = lowerBound + (upperBound - lowerBound) / 3.0;
  let depthB = lowerBound + (upperBound - lowerBound) * (2.0 / 3.0);

  let upperHyp = analyseHypocenterGQ(lat, lon, depthA, events, settings, originsScratch);
  let lowerHyp = analyseHypocenterGQ(lat, lon, depthB, events, settings, originsScratch);
  best = selectBetterHypocenterGQ(best, upperHyp);
  best = selectBetterHypocenterGQ(best, lowerHyp);

  for (let iter = 0; iter < depthIterations; iter++) {
    const better = selectBetterHypocenterGQ(upperHyp, lowerHyp);
    const goUp = better === upperHyp;

    const temp = lowerHyp;
    lowerHyp = upperHyp;
    upperHyp = temp;

    if (goUp) {
      upperBound = (upperBound + lowerBound) / 2.0;
      depthA = lowerBound + (upperBound - lowerBound) / 3.0;
      upperHyp = analyseHypocenterGQ(lat, lon, depthA, events, settings, originsScratch);
      best = selectBetterHypocenterGQ(best, upperHyp);
    } else {
      lowerBound = (upperBound + lowerBound) / 2.0;
      depthB = lowerBound + (upperBound - lowerBound) * (2.0 / 3.0);
      lowerHyp = analyseHypocenterGQ(lat, lon, depthB, events, settings, originsScratch);
      best = selectBetterHypocenterGQ(best, lowerHyp);
    }
  }

  // Explicit GlobalQuake checks at 0 km and 10 km
  best = selectBetterHypocenterGQ(best, analyseHypocenterGQ(lat, lon, 0, events, settings, originsScratch));
  best = selectBetterHypocenterGQ(best, analyseHypocenterGQ(lat, lon, 10, events, settings, originsScratch));
  return best;
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` line 747: `scanArea` (Fibonacci golden spiral).
 */
function scanAreaGQ(
  events: GQExactPickedEvent[],
  maxDistKm: number,
  points: number,
  anchorLat: number,
  anchorLon: number,
  depthIterations: number,
  maxDepthKm: number,
  settings: GQHypocenterFinderSettings
): GQPreliminaryHypocenter | null {
  const safePoints = Math.max(16, Math.round(points));
  const c = maxDistKm / Math.sqrt(safePoints);
  const angleStep = 360.0 / (GQ_PHI * GQ_PHI);
  const scratch = new Float64Array(events.length);
  let best: GQPreliminaryHypocenter | null = null;

  for (let n = 0; n < safePoints; n++) {
    const ang = angleStep * n;
    const dist = Math.sqrt(n) * c;
    const [lat, lon] = moveOnGlobeKm(anchorLat, anchorLon, dist, ang);
    updateDistances(events, lat, lon);
    best = getBestAtDepthGQ(depthIterations, maxDepthKm, lat, lon, events, settings, scratch, best);
  }

  return best;
}

function calculateResidualsGQ(
  hyp: GQPreliminaryHypocenter,
  events: GQExactPickedEvent[],
  settings: GQHypocenterFinderSettings
): Array<{ event: GQExactPickedEvent; absErrMs: number }> {
  const vpKmS = settings.vpKmS ?? 5.8;
  const vsKmS = settings.vsKmS ?? 3.5;
  return events.map((ev) => {
    const distKm = haversineKm(hyp.lat, hyp.lon, ev.lat, ev.lon);
    const ttSec =
      predictTravelTimeSecGQ(distKm, hyp.depthKm, vpKmS, vsKmS, ev.phaseType) +
      getElevationCorrectionSec(ev.elevationM);
    const actualMs = ev.arrivalMs - hyp.originMs;
    return { event: ev, absErrMs: Math.abs(ttSec * 1000 - actualMs) };
  });
}

function runHypocenterFinderGQ(
  events: GQExactPickedEvent[],
  anchorLat: number,
  anchorLon: number,
  settings: GQHypocenterFinderSettings,
  allowFar: boolean
): GQPreliminaryHypocenter | null {
  if (events.length === 0) return null;
  const maxDepthKm = settings.maxDepthKm ?? 150;
  const regionalDist = settings.regionalMaxDistKm ?? 500;
  const regionalPts = settings.regionalPoints ?? 280;
  const mesoPts = settings.mesoPoints ?? 180;
  const exactPts = settings.exactPoints ?? 140;
  const depthPts = settings.depthPoints ?? 80;

  let curLat = anchorLat;
  let curLon = anchorLon;
  let best: GQPreliminaryHypocenter | null = null;

  if (allowFar) {
    best = scanAreaGQ(events, regionalDist, regionalPts, curLat, curLon, 5, maxDepthKm, settings);
    if (best) {
      curLat = best.lat;
      curLon = best.lon;
    }
  }

  // Phase 2: mesoscale region around best
  const meso = scanAreaGQ(events, 110.0, mesoPts, curLat, curLon, 7, maxDepthKm, settings);
  best = selectBetterHypocenterGQ(meso, best);
  if (best) {
    curLat = best.lat;
    curLon = best.lon;
  }

  // Phase 3: exact area
  const exact = scanAreaGQ(events, 25.0, exactPts, curLat, curLon, 8, maxDepthKm, settings);
  best = selectBetterHypocenterGQ(exact, best);
  if (best) {
    curLat = best.lat;
    curLon = best.lon;
  }

  // Phase 4: exact depth
  const depthRefined = scanAreaGQ(events, 5.0, depthPts, curLat, curLon, 10, maxDepthKm, settings);
  best = selectBetterHypocenterGQ(depthRefined, best);
  return best;
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` (line 304: `findHypocenter`).
 * Runs 4-stage Fibonacci golden-spiral search + ternary depth refinement + iterative outlier reduction.
 */
export function findHypocenterGQ(
  events: GQExactPickedEvent[],
  anchorLat: number,
  anchorLon: number,
  settings: GQHypocenterFinderSettings = {}
): {
  best: GQPreliminaryHypocenter | null;
  usedEvents: GQExactPickedEvent[];
  iterationsRun: number;
} {
  let working = events.map((e) => ({ ...e }));
  if (working.length < 2) {
    return { best: null, usedEvents: working, iterationsRun: 0 };
  }

  let best = runHypocenterFinderGQ(working, anchorLat, anchorLon, settings, true);
  if (!best) {
    return { best: null, usedEvents: working, iterationsRun: 1 };
  }

  const reduceIterations = settings.reduceIterations ?? 2;
  const reduceLimit = settings.reduceLimit ?? 12;
  const reduceAmount = settings.reduceAmount ?? 0.2;
  let iterationsRun = 1;

  for (let it = 0; it < reduceIterations; it++) {
    if (working.length > reduceLimit) {
      const residuals = calculateResidualsGQ(best, working, settings).sort((a, b) => a.absErrMs - b.absErrMs);
      const targetSize = residuals.length - Math.max(1, Math.floor((residuals.length - reduceLimit) * reduceAmount));
      working = residuals.slice(0, Math.max(reduceLimit, targetSize)).map((r) => r.event);
      const refined = runHypocenterFinderGQ(working, best.lat, best.lon, settings, false);
      if (refined) best = refined;
      iterationsRun++;
    }
  }

  return { best, usedEvents: working, iterationsRun };
}

// ---------------------------------------------------------------------------
// 4. GlobalQuake Sensitivity & Anti-False-Earthquake Filters
//    - Station noise/chatter guard (AbstractStation.disabled / BetterAnalysis.java:140)
//    - MIN_RATIO cluster peak check (EarthquakeAnalysis.java:30 & 118)
//    - Cluster level scoring (Cluster.java:131)
//    - IntensityTable.getIntensity & ObviousArrivalsInfo (EarthquakeAnalysis.java:702)
//    - Quadrants coverage, deltaP & QualityClass S–D (Quality.java / HypocenterCondition.java)
// ---------------------------------------------------------------------------

export const HypocenterConditionGQ = {
  OK: 'OK',
  NULL: 'NULL',
  DISTANT_EVENT_NOT_ENOUGH_STATIONS: 'DISTANT_EVENT_NOT_ENOUGH_STATIONS',
  NOT_ENOUGH_CORRECT_STATIONS: 'NOT_ENOUGH_CORRECT_STATIONS',
  TOO_SHALLOW_ANGLE: 'TOO_SHALLOW_ANGLE',
  PREVIOUS_WAS_BETTER: 'PREVIOUS_WAS_BETTER',
  PREVIOUS_WAS_BETTER_QUALITY: 'PREVIOUS_WAS_BETTER_QUALITY',
} as const;
export type HypocenterConditionGQ =
  (typeof HypocenterConditionGQ)[keyof typeof HypocenterConditionGQ];

export const QualityClassGQ = {
  S: 'S',
  A: 'A',
  B: 'B',
  C: 'C',
  D: 'D',
} as const;
export type QualityClassGQ = (typeof QualityClassGQ)[keyof typeof QualityClassGQ];

const QUALITY_ORDER: QualityClassGQ[] = [
  QualityClassGQ.S,
  QualityClassGQ.A,
  QualityClassGQ.B,
  QualityClassGQ.C,
  QualityClassGQ.D,
];

// Exact threshold arrays from GlobalQuake Quality.java
const GQ_THRESHOLDS_ORIGIN = [1.2, 3.0, 9.0, 20.0];
const GQ_THRESHOLDS_DEPTH = [8.0, 20.0, 40.0, 100.0];
const GQ_THRESHOLDS_LOCATION = [5.0, 12.0, 24.0, 60.0];
const GQ_THRESHOLDS_STATIONS = [12.0, 10.0, 8.0, 6.0];
const GQ_THRESHOLDS_PERCENTAGE = [90.0, 80.0, 65.0, 55.0];

function evaluateQualityCriteriaGQ(
  thresholds: number[],
  value: number,
  smallerBetter: boolean
): QualityClassGQ {
  let result = 0;
  for (const t of thresholds) {
    if (smallerBetter ? value > t : value < t) result++;
  }
  return QUALITY_ORDER[Math.min(QUALITY_ORDER.length - 1, result)];
}

export interface QualitySummaryGQ {
  origin: QualityClassGQ;
  depth: QualityClassGQ;
  ns: QualityClassGQ;
  ew: QualityClassGQ;
  stations: QualityClassGQ;
  percentage: QualityClassGQ;
  summary: QualityClassGQ;
}

/**
 * Port of GlobalQuake `Quality.java` + `QualityCriteria.java`.
 */
export function computeQualityGQ(params: {
  errOriginSec: number;
  errDepthKm: number;
  errNSKm: number;
  errEWKm: number;
  stations: number;
  correctnessPct: number;
}): QualitySummaryGQ {
  const origin = evaluateQualityCriteriaGQ(GQ_THRESHOLDS_ORIGIN, Math.max(0, params.errOriginSec), true);
  const depth = evaluateQualityCriteriaGQ(GQ_THRESHOLDS_DEPTH, Math.max(0, params.errDepthKm), true);
  const ns = evaluateQualityCriteriaGQ(GQ_THRESHOLDS_LOCATION, Math.max(0, params.errNSKm), true);
  const ew = evaluateQualityCriteriaGQ(GQ_THRESHOLDS_LOCATION, Math.max(0, params.errEWKm), true);
  const stations = evaluateQualityCriteriaGQ(GQ_THRESHOLDS_STATIONS, Math.max(0, params.stations), false);
  const percentage = evaluateQualityCriteriaGQ(GQ_THRESHOLDS_PERCENTAGE, Math.max(0, params.correctnessPct), false);

  const all = [depth, origin, ns, ew, stations];
  let worstIdx = 0;
  for (const q of all) {
    const idx = QUALITY_ORDER.indexOf(q);
    if (idx > worstIdx) worstIdx = idx;
  }

  return { origin, depth, ns, ew, stations, percentage, summary: QUALITY_ORDER[worstIdx] };
}

/**
 * Exact port of GlobalQuake `IntensityTable.getIntensity(double mag, double dist)`.
 */
export function getIntensityGQ(magInput: number, distKmInput: number): number {
  let mag = magInput;
  let dist = Math.max(0, distKmInput);
  let limit = 1200;
  if (mag > 7.5) {
    limit += (mag - 7.5) * 500;
  }
  if (mag > 9) {
    mag *= 1 + 0.2 * Math.pow(mag - 9, 2.5);
  }
  mag = 1.25 * mag - 0.9 - 0.0004 * mag * mag * mag;
  if (dist > limit) {
    dist = limit + Math.pow(dist - limit, 0.4) * 22;
  }
  const denom = 5 * Math.pow(dist + 1000 / Math.pow(Math.max(0.5, mag + 3.0), 3), 2.0 + 0.11 * mag) + 2000 + 5 * Math.pow(6.0, mag);
  if (!Number.isFinite(denom) || denom <= 0) return 0;
  return Math.pow(15, mag * 0.92 + 4.0) / denom / 0.07;
}

export interface StationNoiseFilterResultGQ {
  stationId: string;
  disabled: boolean;
  triggerCountInWindow: number;
  weakTriggerCount: number;
  maxRatio: number;
  medianRatio: number;
  corroboratedByNeighbors: boolean;
  reason?: string;
}

/**
 * Automatic station sensitivity/chatter guard modeled on GlobalQuake `AbstractStation.disabled`
 * (`BetterAnalysis.java` line 140). Temporarily suppresses persistently noisy/glitching stations
 * generating repeated weak spikes while neighbors are quiet, WITHOUT ever suppressing a station
 * during a real seismic sequence or swarm corroborated by >= 2 other stations.
 */
export function evaluateStationNoiseFilterGQ(
  stationId: string,
  recentDetections: DetectionResult[],
  nowMs: number,
  options?: {
    windowMs?: number;
    maxWeakTriggers?: number;
    weakRatioCeiling?: number;
    neighborCorroborationWindowMs?: number;
  }
): StationNoiseFilterResultGQ {
  const normalizedTarget = stationId.trim().toUpperCase();
  const windowMs = options?.windowMs ?? GQ_NOISY_STATION_WINDOW_MS;
  const maxWeakTriggers = options?.maxWeakTriggers ?? GQ_NOISY_STATION_MAX_WEAK_TRIGGERS;
  const weakRatioCeiling = options?.weakRatioCeiling ?? 12.0;
  const neighborWindowMs = options?.neighborCorroborationWindowMs ?? 15_000;

  const staDets: Array<{ ms: number; ratio: number }> = [];
  const otherDets: Array<{ id: string; ms: number }> = [];

  for (const d of recentDetections) {
    const id = stationKey(d.network, d.station);
    const ms = new Date(d.detectedAtUtc).getTime();
    if (!Number.isFinite(ms) || nowMs - ms > windowMs || ms > nowMs + 30_000) continue;
    if (id === normalizedTarget) {
      staDets.push({ ms, ratio: Number.isFinite(d.staLtaRatio) ? d.staLtaRatio : 0 });
    } else {
      otherDets.push({ id, ms });
    }
  }

  if (staDets.length === 0) {
    return {
      stationId: normalizedTarget,
      disabled: false,
      triggerCountInWindow: 0,
      weakTriggerCount: 0,
      maxRatio: 0,
      medianRatio: 0,
      corroboratedByNeighbors: false,
    };
  }

  const ratiosSorted = staDets.map((d) => d.ratio).sort((a, b) => a - b);
  const maxRatio = ratiosSorted[ratiosSorted.length - 1];
  const medianRatio = ratiosSorted[Math.floor((ratiosSorted.length - 1) / 2)];
  const weakTriggerCount = staDets.filter((d) => d.ratio < weakRatioCeiling).length;

  // Check if at least 2 other stations triggered near any of this station's triggers (real event/swarm)
  const neighborSet = new Set<string>();
  for (const s of staDets) {
    for (const o of otherDets) {
      if (Math.abs(o.ms - s.ms) <= neighborWindowMs) {
        neighborSet.add(o.id);
      }
    }
  }
  const corroboratedByNeighbors = neighborSet.size >= 2;

  // Never disable a station with a strong peak (>= 25) or during a multi-station event
  const disabled =
    !corroboratedByNeighbors &&
    weakTriggerCount >= maxWeakTriggers &&
    maxRatio < 25.0 &&
    medianRatio < weakRatioCeiling;

  return {
    stationId: normalizedTarget,
    disabled,
    triggerCountInWindow: staDets.length,
    weakTriggerCount,
    maxRatio: Number(maxRatio.toFixed(2)),
    medianRatio: Number(medianRatio.toFixed(2)),
    corroboratedByNeighbors,
    reason: disabled
      ? `Estación ${normalizedTarget} con ruido persistente: ${weakTriggerCount} disparos débiles (<${weakRatioCeiling}) en ${Math.round(windowMs / 60_000)} min sin corroboración de vecinas.`
      : undefined,
  };
}

export interface ClusterMinRatioResultGQ {
  ok: boolean;
  peakRatio: number;
  minRequired: number;
  strongStationCount: number;
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` line 118 (`MIN_RATIO` check in `preprocess`).
 * Requires at least one station in the cluster to achieve sufficient SNR before creating a quake.
 */
export function checkClusterMinRatioGQ(
  stationMaxRatios: number[],
  minRequired: number = GQ_PANAMA_MIN_CLUSTER_MAX_RATIO
): ClusterMinRatioResultGQ {
  const valid = stationMaxRatios.filter((r) => Number.isFinite(r) && r > 0);
  if (valid.length === 0) {
    return { ok: false, peakRatio: 0, minRequired, strongStationCount: 0 };
  }
  const peakRatio = Math.max(...valid);
  const strongStationCount = valid.filter((r) => r >= minRequired).length;
  return {
    ok: peakRatio >= minRequired,
    peakRatio: Number(peakRatio.toFixed(2)),
    minRequired,
    strongStationCount,
  };
}

export interface ClusterLevelResultGQ {
  level: number;
  avgDistKm: number;
  tierCounts: { lvl1: number; lvl2: number; lvl3: number; lvl4: number };
}

/**
 * Exact port of GlobalQuake `Cluster.java` line 131 (`calculateLevel`).
 */
export function computeClusterLevelGQ(
  events: Array<{ lat: number; lon: number; maxRatio: number }>,
  rootLat: number,
  rootLon: number
): ClusterLevelResultGQ {
  let distSum = 0;
  let n = 0;
  let lvl1 = 0;
  let lvl2 = 0;
  let lvl3 = 0;
  let lvl4 = 0;

  for (const e of events) {
    if (!Number.isFinite(e.lat) || !Number.isFinite(e.lon)) continue;
    distSum += haversineKm(rootLat, rootLon, e.lat, e.lon);
    n++;
    const r = Number.isFinite(e.maxRatio) ? e.maxRatio : 0;
    if (r >= 64) lvl1++;
    if (r >= 1000) lvl2++;
    if (r >= 10000) lvl3++;
    if (r >= 50000) lvl4++;
  }

  const avgDistKm = n > 0 ? distSum / n : 0;
  let level = 0;
  if ((lvl1 >= 7 || lvl2 >= 4) && avgDistKm > 10) level = 1;
  if ((lvl2 >= 7 || lvl3 >= 3) && avgDistKm > 25) level = 2;
  if ((lvl3 >= 5 || lvl4 >= 3) && avgDistKm > 50) level = 3;
  if (lvl4 >= 4 && avgDistKm > 75) level = 4;

  return {
    level,
    avgDistKm: Number(avgDistKm.toFixed(1)),
    tierCounts: { lvl1, lvl2, lvl3, lvl4 },
  };
}

export interface ObviousArrivalsResultGQ {
  total: number;
  wrong: number;
  pct: number;
  checkedStations: string[];
  silentStations: string[];
  skipped: boolean;
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` line 702 (`calculateObviousArrivals`).
 * Compares active online stations that should strongly feel the estimated earthquake
 * (via `IntensityTable.getIntensity`) against stations that actually triggered within ±20 s.
 */
export function calculateObviousArrivalsGQ(params: {
  lat: number;
  lon: number;
  depthKm: number;
  originMs: number;
  magnitude: number;
  onlineStations: Array<{ id: string; lat: number; lon: number; elevationM?: number | null }>;
  triggeredStationTimesMs: Map<string, number[]>;
  vpKmS?: number;
  maxDistKm?: number;
  intensityThreshold?: number;
  toleranceMs?: number;
}): ObviousArrivalsResultGQ {
  const vpKmS = params.vpKmS ?? 5.8;
  const maxDistKm = params.maxDistKm ?? GQ_OBVIOUS_CORRECT_MAX_DISTANCE_KM;
  const intensityThreshold = params.intensityThreshold ?? GQ_OBVIOUS_CORRECT_INTENSITY_THRESHOLD;
  const toleranceMs = params.toleranceMs ?? 20_000;

  if (!Number.isFinite(params.magnitude) || params.magnitude <= 0 || params.onlineStations.length === 0) {
    return { total: 0, wrong: 0, pct: 1, checkedStations: [], silentStations: [], skipped: true };
  }

  let total = 0;
  let wrong = 0;
  const checkedStations: string[] = [];
  const silentStations: string[] = [];

  for (const sta of params.onlineStations) {
    const distKm = haversineKm(params.lat, params.lon, sta.lat, sta.lon);
    if (distKm > maxDistKm) continue;

    const expectedIntensity = getIntensityGQ(params.magnitude, distKm);
    if (expectedIntensity < intensityThreshold) continue;

    const ttSec =
      predictTravelTimeSecGQ(distKm, params.depthKm, vpKmS, 3.5, 'P') +
      getElevationCorrectionSec(sta.elevationM ?? 0);
    const expectedArrivalMs = params.originMs + ttSec * 1000;

    total++;
    checkedStations.push(sta.id);
    const times = params.triggeredStationTimesMs.get(sta.id.toUpperCase()) || [];
    const matched = times.some((t) => Math.abs(t - expectedArrivalMs) <= toleranceMs);
    if (!matched) {
      wrong++;
      silentStations.push(sta.id);
    }
  }

  const pct = total > 0 ? (total - wrong) / total : 1;
  return {
    total,
    wrong,
    pct: Number(pct.toFixed(3)),
    checkedStations,
    silentStations,
    skipped: total === 0,
  };
}

/**
 * Exact port of GlobalQuake `EarthquakeAnalysis.java` line 1028 (`checkQuadrants`).
 * Splits azimuths into 26 sectors and awards 0.5 for the 1st station and 0.5 for the 2nd per sector.
 */
export function checkQuadrantsGQ(
  hypLat: number,
  hypLon: number,
  stations: Array<{ lat: number; lon: number }>
): { score: number; occupiedSectors: number; totalSectors: number } {
  const qua = new Array<number>(GQ_QUADRANTS).fill(0);
  let score = 0;
  let occupiedSectors = 0;

  for (const sta of stations) {
    const dLat = sta.lat - hypLat;
    const dLon = (sta.lon - hypLon) * Math.cos(((hypLat + sta.lat) * 0.5) * DEG_TO_RAD);
    const rawAngle = Math.atan2(dLon, dLat) * RAD_TO_DEG;
    const angle = (rawAngle + 360) % 360;
    const q = Math.min(GQ_QUADRANTS - 1, Math.max(0, Math.floor((angle * GQ_QUADRANTS) / 360)));
    if (qua[q] === 0) {
      score += 0.5;
      occupiedSectors++;
    } else if (qua[q] === 1) {
      score += 0.5;
    }
    qua[q]++;
  }

  return { score, occupiedSectors, totalSectors: GQ_QUADRANTS };
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` line 196 (`checkDeltaP`).
 * Rejects simultaneous GPS/electrical glitches firing at the exact same millisecond across distant stations.
 */
export function checkDeltaPGQ(
  pArrivalTimesMs: number[],
  distFromRootKm: number,
  options?: { strictGlobalFormula?: boolean; minSimultaneousSpreadMs?: number }
): { ok: boolean; deltaPMs: number; limitMs: number } {
  const sorted = pArrivalTimesMs.filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (sorted.length < 2) {
    return { ok: true, deltaPMs: 0, limitMs: 0 };
  }
  const idx25 = Math.floor((sorted.length - 1) * 0.25);
  const idx75 = Math.floor((sorted.length - 1) * 0.75);
  const deltaPMs = sorted[idx75] - sorted[idx25];

  const useStrictGlobal = options?.strictGlobalFormula ?? sorted.length >= 4;
  const limitMs = useStrictGlobal
    ? 600 + Math.round(Math.sqrt(Math.max(0, distFromRootKm)) * 60)
    : distFromRootKm >= 35
      ? options?.minSimultaneousSpreadMs ?? 120
      : 0;

  return {
    ok: deltaPMs >= limitMs,
    deltaPMs: Math.round(deltaPMs),
    limitMs,
  };
}

/**
 * Port of GlobalQuake `Analysis.java` line 58 gap reset guard.
 * Returns true if the elapsed time between consecutive packets exceeds `GAP_THRESHOLD`.
 */
export function checkGapResetGQ(
  lastRecordMs: number | null | undefined,
  nextStartMs: number,
  gapThresholdMs: number = GQ_GAP_THRESHOLD_MS
): { shouldReset: boolean; gapMs: number } {
  if (typeof lastRecordMs !== 'number' || !Number.isFinite(lastRecordMs) || lastRecordMs <= 0) {
    return { shouldReset: false, gapMs: 0 };
  }
  const gapMs = nextStartMs - lastRecordMs;
  return {
    shouldReset: gapMs > gapThresholdMs,
    gapMs: Math.max(0, Math.round(gapMs)),
  };
}

export interface GQExistingEventRef {
  internalId: string;
  latitude: number;
  longitude: number;
  depthKm: number;
  originTimeMs: number;
  magnitude?: number | null;
}

/**
 * Exact port of GlobalQuake `ClusterAnalysis.java` lines 240–272 (`couldBeSArrival`)
 * paired with P-arrival exclusion (lines 310–335).
 * Identifies station triggers that are likely S-waves or codas of an already-published event
 * so they cannot accidentally seed a brand-new false earthquake cluster.
 */
export function couldBeSArrivalGQ(params: {
  stationLat: number;
  stationLon: number;
  stationElevationM?: number | null;
  pickTimeMs: number;
  event: GQExistingEventRef;
  vpKmS?: number;
  vsKmS?: number;
}): { isSWaveOrCoda: boolean; expectedSMs: number; diffMs: number; expectedPMs: number } {
  const vpKmS = params.vpKmS ?? 5.8;
  const vsKmS = params.vsKmS ?? 3.5;
  const actualTravelMs = params.pickTimeMs - params.event.originTimeMs;
  if (actualTravelMs < 0) {
    return { isSWaveOrCoda: false, expectedSMs: 0, diffMs: 0, expectedPMs: 0 };
  }

  const distKm = haversineKm(
    params.event.latitude,
    params.event.longitude,
    params.stationLat,
    params.stationLon
  );
  if (distKm > 1200) {
    return { isSWaveOrCoda: false, expectedSMs: 0, diffMs: 0, expectedPMs: 0 };
  }

  const elevCorrSec = getElevationCorrectionSec(params.stationElevationM ?? 0);
  const expectedTravelPSec =
    predictTravelTimeSecGQ(distKm, params.event.depthKm, vpKmS, vsKmS, 'P') + elevCorrSec;
  const expectedTravelSSec =
    predictTravelTimeSecGQ(distKm, params.event.depthKm, vpKmS, vsKmS, 'S') + elevCorrSec * 1.5;

  const expectedTravelPMs = expectedTravelPSec * 1000;
  const expectedTravelSMs = expectedTravelSSec * 1000;

  // Exclude picks that match the event's own P arrival (ClusterAnalysis.java:139)
  const pDiffMs = Math.abs(expectedTravelPMs - actualTravelMs);
  if (pDiffMs < Math.max(GQ_P_WAVE_INACCURACY_THRESHOLD_MS, 2500)) {
    return {
      isSWaveOrCoda: false,
      expectedSMs: params.event.originTimeMs + expectedTravelSMs,
      diffMs: Math.round(actualTravelMs - expectedTravelSMs),
      expectedPMs: params.event.originTimeMs + expectedTravelPMs,
    };
  }

  const diffMs = actualTravelMs - expectedTravelSMs;
  const inSWindow =
    diffMs > -2000 - expectedTravelSMs * 0.03 &&
    diffMs < 6000 + expectedTravelSMs * 0.05;

  return {
    isSWaveOrCoda: inSWindow,
    expectedSMs: params.event.originTimeMs + expectedTravelSMs,
    diffMs: Math.round(diffMs),
    expectedPMs: params.event.originTimeMs + expectedTravelPMs,
  };
}

/**
 * Port of GlobalQuake `ClusterAnalysis.java` line 135 (`markPossibleSWaves`).
 * Filters out phase picks whose arrival times match S-waves/codas of already-known recent
 * events before running `createNewClustersGQ`, preventing secondary waves from spawning ghost quakes.
 */
export function filterOutSWavePicksGQ<
  T extends { network: string; station: string; phaseType?: string; arrivalTimeUtc: string },
>(
  picks: T[],
  stations: Array<{ id: string; latitude: number; longitude: number; elevationM?: number | null }>,
  recentEvents: GQExistingEventRef[],
  options?: {
    vpKmS?: number;
    vsKmS?: number;
    maxEventAgeMs?: number;
    nowMs?: number;
    excludeExistingPArrivals?: boolean;
  }
): {
  cleanPicks: T[];
  suppressedSWaveCount: number;
  suppressedPWaveCount: number;
  suppressedKeys: string[];
} {
  if (recentEvents.length === 0 || picks.length === 0) {
    return { cleanPicks: picks, suppressedSWaveCount: 0, suppressedPWaveCount: 0, suppressedKeys: [] };
  }
  const nowMs = options?.nowMs ?? Date.now();
  const maxAgeMs = options?.maxEventAgeMs ?? 10 * 60_000;
  const activeEvents = recentEvents.filter(
    (ev) => Number.isFinite(ev.originTimeMs) && nowMs - ev.originTimeMs >= -60_000 && nowMs - ev.originTimeMs <= maxAgeMs
  );
  if (activeEvents.length === 0) {
    return { cleanPicks: picks, suppressedSWaveCount: 0, suppressedPWaveCount: 0, suppressedKeys: [] };
  }

  const staMap = new Map(stations.map((s) => [s.id.toUpperCase(), s]));
  const cleanPicks: T[] = [];
  const suppressedKeys: string[] = [];
  let suppressedSWaveCount = 0;
  let suppressedPWaveCount = 0;

  for (const pick of picks) {
    if (pick.phaseType === 'S') {
      cleanPicks.push(pick);
      continue;
    }
    const key = `${pick.network}.${pick.station}`.toUpperCase();
    const sta = staMap.get(key);
    const pickMs = new Date(pick.arrivalTimeUtc).getTime();
    if (!sta || !Number.isFinite(pickMs)) {
      cleanPicks.push(pick);
      continue;
    }
    const matchesExistingS = activeEvents.some(
      (ev) =>
        couldBeSArrivalGQ({
          stationLat: sta.latitude,
          stationLon: sta.longitude,
          stationElevationM: sta.elevationM,
          pickTimeMs: pickMs,
          event: ev,
          vpKmS: options?.vpKmS,
          vsKmS: options?.vsKmS,
        }).isSWaveOrCoda
    );
    if (matchesExistingS) {
      suppressedKeys.push(key);
      suppressedSWaveCount++;
    } else {
      cleanPicks.push(pick);
    }
  }

  return {
    cleanPicks,
    suppressedSWaveCount,
    suppressedPWaveCount,
    suppressedKeys,
  };
}

/**
 * Port of GlobalQuake `EarthquakeAnalysis.java` lines 685–700 (`correctEvents`)
 * using `Settings.pWaveInaccuracyThreshold` (default 1800 ms).
 */
export function computeStationCorrectnessGQ(
  pResidualsMs: Array<{ stationId: string; absResidualMs: number }>,
  inaccuracyThresholdMs: number = GQ_P_WAVE_INACCURACY_THRESHOLD_MS
): {
  correctStations: number;
  totalStations: number;
  correctnessPct: number;
  outlierStationIds: string[];
} {
  if (pResidualsMs.length === 0) {
    return { correctStations: 0, totalStations: 0, correctnessPct: 0, outlierStationIds: [] };
  }
  const byStation = new Map<string, number>();
  for (const item of pResidualsMs) {
    if (!Number.isFinite(item.absResidualMs)) continue;
    const key = item.stationId.toUpperCase();
    const prev = byStation.get(key);
    if (prev === undefined || item.absResidualMs < prev) {
      byStation.set(key, item.absResidualMs);
    }
  }
  let correctStations = 0;
  const outlierStationIds: string[] = [];
  for (const [staId, bestErrMs] of byStation.entries()) {
    if (bestErrMs <= inaccuracyThresholdMs) {
      correctStations++;
    } else {
      outlierStationIds.push(staId);
    }
  }
  const totalStations = byStation.size;
  const correctnessPct = totalStations > 0 ? (correctStations / totalStations) * 100 : 0;
  return {
    correctStations,
    totalStations,
    correctnessPct: Number(correctnessPct.toFixed(1)),
    outlierStationIds,
  };
}

export interface PrePublishQualityEvaluationGQ {
  allowPublish: boolean;
  condition: HypocenterConditionGQ;
  reasons: string[];
  minRatioCheck: ClusterMinRatioResultGQ;
  clusterLevel: ClusterLevelResultGQ;
  quadrants: { score: number; occupiedSectors: number; totalSectors: number };
  deltaP: { ok: boolean; deltaPMs: number; limitMs: number };
  obviousArrivals: ObviousArrivalsResultGQ;
  correctnessPct: number;
  correctStations: number;
  quality: QualitySummaryGQ;
}

/**
 * Unified upstream GlobalQuake anti-false-earthquake evaluation executed BEFORE publishing
 * any new `qp-live-*` event. Never discards events already published in the catalog.
 */
export function evaluatePrePublishQualityGQ(params: {
  lat: number;
  lon: number;
  depthKm: number;
  originMs: number;
  magnitude: number | null;
  rmsSec: number;
  uncertaintyKm: number;
  stationCount: number;
  correctStations: number;
  rootLat: number;
  rootLon: number;
  participatingStations: Array<{ id: string; lat: number; lon: number; pArrivalMs: number; maxRatio: number }>;
  onlineStations: Array<{ id: string; lat: number; lon: number; elevationM?: number | null }>;
  triggeredStationTimesMs: Map<string, number[]>;
  vpKmS?: number;
  minClusterMaxRatio?: number;
  obviousMinTotal?: number;
  sPhaseCount?: number;
  pResidualsMs?: Array<{ stationId: string; absResidualMs: number }>;
  pWaveInaccuracyThresholdMs?: number;
  correctnessThresholdPct?: number;
}): PrePublishQualityEvaluationGQ {
  const reasons: string[] = [];
  const sPhaseCount = params.sPhaseCount ?? 0;
  const ratios = params.participatingStations.map((s) => s.maxRatio);

  // Adaptive MIN_RATIO: keep 10.0 when backed by S-wave or >= 4 stations (preserves real M 3.7 Veraguas at 11.2);
  // raise to 12.5 when only 3 P-only stations fired with zero S-wave confirmation.
  const effectiveMinRatio =
    params.minClusterMaxRatio ??
    (params.stationCount <= 3 && sPhaseCount === 0
      ? GQ_PANAMA_P_ONLY_MIN_RATIO
      : GQ_PANAMA_MIN_CLUSTER_MAX_RATIO);
  const minRatioCheck = checkClusterMinRatioGQ(ratios, effectiveMinRatio);

  const clusterLevel = computeClusterLevelGQ(
    params.participatingStations.map((s) => ({ lat: s.lat, lon: s.lon, maxRatio: s.maxRatio })),
    params.rootLat,
    params.rootLon
  );
  const quadrants = checkQuadrantsGQ(params.lat, params.lon, params.participatingStations);

  // Real GlobalQuake correctnessPct (EarthquakeAnalysis.java:549 & 685)
  const correctnessFromResiduals =
    Array.isArray(params.pResidualsMs) && params.pResidualsMs.length > 0
      ? computeStationCorrectnessGQ(params.pResidualsMs, params.pWaveInaccuracyThresholdMs)
      : null;
  const effectiveCorrectStations = correctnessFromResiduals
    ? correctnessFromResiduals.correctStations
    : params.correctStations;
  const effectiveTotalForCorrectness = correctnessFromResiduals
    ? correctnessFromResiduals.totalStations
    : params.stationCount;
  const correctnessPct =
    effectiveTotalForCorrectness > 0
      ? Math.min(100, (effectiveCorrectStations / effectiveTotalForCorrectness) * 100)
      : 0;
  const requiredCorrectnessPct = params.correctnessThresholdPct ?? GQ_HYPOCENTER_CORRECT_THRESHOLD_PCT;

  // Average station spread from cluster root for anti-simultaneous-glitch & IQR deltaP check
  const maxSpanKm =
    params.participatingStations.length >= 2
      ? Math.max(
          ...params.participatingStations.map((s) => haversineKm(params.rootLat, params.rootLon, s.lat, s.lon))
        )
      : 0;
  const deltaP = checkDeltaPGQ(
    params.participatingStations.map((s) => s.pArrivalMs),
    maxSpanKm
  );

  // ObviousArrivals extended to M >= 3.2 (gentler EHZ intensity threshold 1024 for 3.2 <= M < 3.8,
  // standard GlobalQuake 256 for M >= 3.8)
  const magVal = params.magnitude ?? 0;
  const isModerateOrHigher = magVal >= 3.8;
  const obviousIntensityThreshold = isModerateOrHigher
    ? GQ_OBVIOUS_CORRECT_INTENSITY_THRESHOLD
    : GQ_EHZ_OBVIOUS_INTENSITY_THRESHOLD_LOW_MAG;
  const obviousArrivals = calculateObviousArrivalsGQ({
    lat: params.lat,
    lon: params.lon,
    depthKm: params.depthKm,
    originMs: params.originMs,
    magnitude: magVal,
    onlineStations: params.onlineStations,
    triggeredStationTimesMs: params.triggeredStationTimesMs,
    vpKmS: params.vpKmS,
    intensityThreshold: obviousIntensityThreshold,
  });

  const quality = computeQualityGQ({
    errOriginSec: params.rmsSec,
    errDepthKm: Math.min(100, params.uncertaintyKm * 0.8),
    errNSKm: params.uncertaintyKm,
    errEWKm: params.uncertaintyKm,
    stations: params.stationCount,
    correctnessPct,
  });

  let condition: HypocenterConditionGQ = HypocenterConditionGQ.OK;

  // 1. GlobalQuake MIN_RATIO peak gate (adaptive for 3-station P-only vs S-backed/4+ clusters)
  if (!minRatioCheck.ok) {
    condition = HypocenterConditionGQ.NOT_ENOUGH_CORRECT_STATIONS;
    reasons.push(
      `Control MIN_RATIO: ninguna estación alcanzó el pico mínimo ${minRatioCheck.minRequired.toFixed(1)} (máximo ${minRatioCheck.peakRatio.toFixed(2)}).`
    );
  }

  // 2. Real GlobalQuake correctnessPct gate (EarthquakeAnalysis.java:549, Settings: 50%)
  if (effectiveTotalForCorrectness > 0 && correctnessPct < requiredCorrectnessPct) {
    condition = HypocenterConditionGQ.NOT_ENOUGH_CORRECT_STATIONS;
    reasons.push(
      `Consistencia de estaciones: solo ${effectiveCorrectStations}/${effectiveTotalForCorrectness} estaciones (${Math.round(correctnessPct)}% < ${requiredCorrectnessPct}%) dentro de ${params.pWaveInaccuracyThresholdMs ?? GQ_P_WAVE_INACCURACY_THRESHOLD_MS} ms.`
    );
  }

  // 3. Simultaneous electrical/GPS glitch & IQR deltaP protection
  if (!deltaP.ok) {
    condition = HypocenterConditionGQ.TOO_SHALLOW_ANGLE;
    reasons.push(
      `Dispersión P (deltaP): dispersión P insuficiente (${deltaP.deltaPMs} ms < ${deltaP.limitMs} ms) incompatible con propagación de onda P.`
    );
  }

  // 4. Azimuthal geometry (EarthquakeAnalysis.java:999 checks < 2.0 sectors;
  //    on Panama's narrow isthmus reject < 1.5 for P-only clusters and < 1.0 always for <= 3 stations)
  const needsStrongerGeometry = sPhaseCount === 0 && params.stationCount <= 3;
  if (quadrants.score < 1.0 && params.stationCount <= 3) {
    condition = HypocenterConditionGQ.TOO_SHALLOW_ANGLE;
    reasons.push(
      `Cobertura por cuadrantes: geometría degenerada (${quadrants.score.toFixed(1)} sectores efectivos).`
    );
  } else if (needsStrongerGeometry && quadrants.score < 1.5) {
    condition = HypocenterConditionGQ.TOO_SHALLOW_ANGLE;
    reasons.push(
      `Cobertura por cuadrantes: cobertura angular insuficiente para 3 estaciones solo-P (${quadrants.score.toFixed(1)} < 1.5 sectores, sin fase S).`
    );
  } else if (params.stationCount >= 4 && sPhaseCount === 0 && quadrants.score < GQ_MIN_QUADRANTS_SCORE) {
    condition = HypocenterConditionGQ.TOO_SHALLOW_ANGLE;
    reasons.push(
      `Cobertura por cuadrantes: cobertura angular insuficiente (${quadrants.score.toFixed(1)} < ${GQ_MIN_QUADRANTS_SCORE.toFixed(1)} sectores efectivos).`
    );
  }

  // 5. Obvious arrivals consistency check (M >= 3.2 with EHZ threshold, M >= 3.8 with standard GQ threshold)
  const minTotal =
    params.obviousMinTotal ??
    (isModerateOrHigher ? GQ_PANAMA_OBVIOUS_MIN_TOTAL : Math.max(4, GQ_PANAMA_OBVIOUS_MIN_TOTAL));
  if (
    params.magnitude !== null &&
    params.magnitude >= 3.2 &&
    !obviousArrivals.skipped &&
    obviousArrivals.total >= minTotal &&
    obviousArrivals.pct < GQ_OBVIOUS_CORRECT_THRESHOLD
  ) {
    condition = HypocenterConditionGQ.NOT_ENOUGH_CORRECT_STATIONS;
    reasons.push(
      `Arribos esperados: solo ${Math.round(obviousArrivals.pct * 100)}% (${obviousArrivals.total - obviousArrivals.wrong}/${obviousArrivals.total}) de las estaciones cercanas esperadas registraron señal.`
    );
  }

  return {
    allowPublish: reasons.length === 0,
    condition,
    reasons,
    minRatioCheck,
    clusterLevel,
    quadrants,
    deltaP,
    obviousArrivals,
    correctnessPct: Number(correctnessPct.toFixed(1)),
    correctStations: effectiveCorrectStations,
    quality,
  };
}
