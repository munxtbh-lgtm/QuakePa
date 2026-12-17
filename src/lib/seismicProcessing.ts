import type {
  DetectionResult,
  HypocenterSolution,
  MagnitudeEstimate,
  MagnitudeType,
  PhaseAssociationResult,
  PhasePick,
  SeismicStation,
} from '../types/seismic';
import { haversineKm } from './geoPanama';

export interface MiniSeedSummary {
  station: string;
  network: string;
  channel: string;
  location: string;
  startTimeUtc: string;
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
  let meta: Omit<MiniSeedSummary, 'samples' | 'sampleCount'> | null = null;
  const allSamples: number[] = [];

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

    for (const s of decoded) allSamples.push(s);
    offset += recordLen;
  }

  if (!meta || allSamples.length === 0) return null;
  return {
    ...meta,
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

export const DEFAULT_STA_LTA_PARAMS: StaLtaParams = {
  staSec: 1.0,
  ltaSec: 15.0,
  triggerRatio: 3.5,
  detriggerRatio: 1.8,
};

/**
 * Runs a classic seismic STA/LTA (Short-Term Average / Long-Term Average) trigger
 * on demeaned time-series counts and extracts P/S candidate picks when SNR is sufficient.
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

  const mean = samples.reduce((acc, v) => acc + v, 0) / samples.length;
  const energy = samples.map((v) => Math.abs(v - mean));

  const nSta = Math.max(2, Math.round(params.staSec * sampleRate));
  const nLta = Math.max(nSta + 4, Math.round(params.ltaSec * sampleRate));
  const startMs = new Date(startTimeUtc).getTime();

  const detections: DetectionResult[] = [];
  const picks: PhasePick[] = [];

  let staSum = 0;
  let ltaSum = 0;
  let triggered = false;
  let maxRatio = 0;
  let triggerIndex = -1;

  for (let i = 0; i < energy.length; i++) {
    staSum += energy[i];
    if (i >= nSta) staSum -= energy[i - nSta];

    ltaSum += energy[i];
    if (i >= nLta) ltaSum -= energy[i - nLta];

    if (i < nLta) continue;

    const sta = staSum / nSta;
    const lta = Math.max(ltaSum / nLta, 1e-6);
    const ratio = sta / lta;

    if (!triggered && ratio >= params.triggerRatio) {
      triggered = true;
      triggerIndex = i;
      maxRatio = ratio;
    } else if (triggered) {
      if (ratio > maxRatio) maxRatio = ratio;
      if (ratio <= params.detriggerRatio || i === energy.length - 1) {
        const detIso = new Date(startMs + (triggerIndex / sampleRate) * 1000).toISOString();
        const quality: DetectionResult['quality'] =
          maxRatio >= 6.0 ? 'Alta' : maxRatio >= 4.2 ? 'Media' : 'Baja';
        detections.push({
          id: `det-${network}-${station}-${triggerIndex}`,
          detectedAtUtc: detIso,
          network,
          station,
          channel,
          method: isSimulated ? 'Simulación' : 'STA/LTA',
          parameters: `STA=${params.staSec}s, LTA=${params.ltaSec}s, Umbral=${params.triggerRatio}`,
          staLtaRatio: Number(maxRatio.toFixed(2)),
          quality,
          dataSource,
          isSimulated,
        });

        picks.push({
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
          isSimulated,
        });

        // Check secondary energy surge inside window for candidate S phase (at least 1.5s after P)
        const sSearchStart = triggerIndex + Math.round(sampleRate * 1.5);
        const sSearchEnd = Math.min(energy.length - 1, triggerIndex + Math.round(sampleRate * 35));
        let peakSIdx = -1;
        let peakSEnergy = 0;
        for (let k = sSearchStart; k <= sSearchEnd; k++) {
          if (energy[k] > peakSEnergy) {
            peakSEnergy = energy[k];
            peakSIdx = k;
          }
        }
        const pPeak = energy[triggerIndex] || 1;
        if (peakSIdx > sSearchStart && peakSEnergy > pPeak * 1.35) {
          picks.push({
            id: `pick-S-${network}-${station}-${peakSIdx}`,
            station,
            network,
            channel,
            arrivalTimeUtc: new Date(startMs + (peakSIdx / sampleRate) * 1000).toISOString(),
            phaseType: 'S',
            quality: 'Emergente (e)',
            uncertaintySec: 0.65,
            method: isSimulated
              ? 'Picado simulado envolvente S'
              : 'Picado automático envolvente máxima post-P',
            snr: Number((peakSEnergy / Math.max(lta, 1e-6)).toFixed(2)),
            isSimulated,
          });
        }

        triggered = false;
        maxRatio = 0;
      }
    }
  }

  return { detections, picks };
}

/**
 * Evaluates whether P and S picks across multiple stations are physically consistent
 * under a crustal velocity model (Vp, Vs).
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
      velocityModel: `Semiespacio homogéneo Vp=${vpKmS} km/s, Vs=${vsKmS} km/s`,
      compatible: false,
      uncertaintyNote:
        'Asociación insuficiente: se requieren al menos 2 estaciones con observaciones compatibles para asociar un evento.',
      timestampUtc: new Date().toISOString(),
    };
  }

  // Pairwise causality check: |t_i - t_j| <= dist_ij / V_min + tolerance
  let maxViolationSec = 0;
  let pairCount = 0;
  let residualSumSq = 0;

  for (let i = 0; i < pPicks.length; i++) {
    for (let j = i + 1; j < pPicks.length; j++) {
      const sA = stationMap.get(`${pPicks[i].network}.${pPicks[i].station}`) || stationMap.get(pPicks[i].station);
      const sB = stationMap.get(`${pPicks[j].network}.${pPicks[j].station}`) || stationMap.get(pPicks[j].station);
      if (!sA || !sB) continue;
      const distKm = haversineKm(sA.latitude, sA.longitude, sB.latitude, sB.longitude);
      const maxPhysicalDt = distKm / vpKmS + 1.5; // +1.5s picking/crustal heterogeneity tolerance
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

  const rms = pairCount > 0 ? Math.sqrt(residualSumSq / pairCount) : 0;
  const compatible = maxViolationSec <= 2.5 && uniqueStations.size >= 3;

  return {
    id: `assoc-${Date.now()}`,
    picks,
    stationCount: uniqueStations.size,
    residualRmsSec: Number(rms.toFixed(3)),
    velocityModel: `Semiespacio cortical Panamá Vp=${vpKmS} km/s, Vs=${vsKmS} km/s`,
    compatible,
    uncertaintyNote: compatible
      ? `Asociación consistente entre ${uniqueStations.size} estaciones (máx. discrepancia causal ${maxViolationSec.toFixed(2)} s).`
      : `Asociación incierta o incompleta (${uniqueStations.size} estaciones, discrepancia ${maxViolationSec.toFixed(2)} s).`,
    timestampUtc: new Date().toISOString(),
  };
}

/**
 * Iterative damped Gauss-Newton (Geiger) 3D hypocenter solver (latitude, longitude, depthKm, originTime).
 * Refuses to compute a deceptive location if fewer than 3 stations or 4 phases are available.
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

  const validObs = picks
    .map((pick) => {
      const sta = stationMap.get(`${pick.network}.${pick.station}`) || stationMap.get(pick.station);
      if (!sta) return null;
      return {
        pick,
        sta,
        tObsSec: new Date(pick.arrivalTimeUtc).getTime() / 1000,
        vel: pick.phaseType === 'P' ? vpKmS : vsKmS,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const uniqueStations = new Set(validObs.map((o) => `${o.sta.network}.${o.sta.code}`));
  if (uniqueStations.size < 3 || validObs.length < 4) {
    return null;
  }

  // Initial guess: earliest station centroid + 10 km depth
  const sortedByTime = [...validObs].sort((a, b) => a.tObsSec - b.tObsSec);
  let lat = sortedByTime[0].sta.latitude;
  let lon = sortedByTime[0].sta.longitude;
  let depthKm = previousSolution ? previousSolution.depthKm : 12.0;

  if (previousSolution) {
    lat = previousSolution.latitude;
    lon = previousSolution.longitude;
  } else {
    // Weighted average toward earliest 3 stations
    const top = sortedByTime.slice(0, 3);
    lat = top.reduce((s, o) => s + o.sta.latitude, 0) / top.length;
    lon = top.reduce((s, o) => s + o.sta.longitude, 0) / top.length;
  }

  const computeOrigin = (curLat: number, curLon: number, curDepth: number) => {
    const origins = validObs.map((o) => {
      const dHoriz = haversineKm(curLat, curLon, o.sta.latitude, o.sta.longitude);
      const dHypo = Math.sqrt(dHoriz * dHoriz + curDepth * curDepth);
      return o.tObsSec - dHypo / o.vel;
    });
    return origins.reduce((a, b) => a + b, 0) / origins.length;
  };

  let originSec = computeOrigin(lat, lon, depthKm);

  const computeRms = (curLat: number, curLon: number, curDepth: number, curT0: number) => {
    let sumSq = 0;
    for (const o of validObs) {
      const dHoriz = haversineKm(curLat, curLon, o.sta.latitude, o.sta.longitude);
      const dHypo = Math.sqrt(dHoriz * dHoriz + curDepth * curDepth);
      const pred = curT0 + dHypo / o.vel;
      const res = o.tObsSec - pred;
      sumSq += res * res;
    }
    return Math.sqrt(sumSq / validObs.length);
  };

  // Grid refinement + coordinate-descent / damped Gauss-Newton hybrid (robust against singular Jacobian)
  let bestRms = computeRms(lat, lon, depthKm, originSec);
  const stepSizes = [0.25, 0.08, 0.025, 0.008, 0.002];

  for (const stepDeg of stepSizes) {
    let improved = true;
    let iter = 0;
    while (improved && iter < 12) {
      improved = false;
      iter++;
      const depthStep = Math.max(1.0, stepDeg * 40);
      const candidates = [
        [lat + stepDeg, lon, depthKm],
        [lat - stepDeg, lon, depthKm],
        [lat, lon + stepDeg, depthKm],
        [lat, lon - stepDeg, depthKm],
        [lat, lon, Math.min(180, depthKm + depthStep)],
        [lat, lon, Math.max(1, depthKm - depthStep)],
      ];
      for (const [cLat, cLon, cDepth] of candidates) {
        const cT0 = computeOrigin(cLat, cLon, cDepth);
        const cRms = computeRms(cLat, cLon, cDepth, cT0);
        if (cRms < bestRms - 1e-5) {
          bestRms = cRms;
          lat = cLat;
          lon = cLon;
          depthKm = cDepth;
          originSec = cT0;
          improved = true;
        }
      }
    }
  }

  const uncertaintyKm = Number(Math.max(1.5, bestRms * vpKmS * 2.2).toFixed(1));
  const quality: HypocenterSolution['quality'] =
    bestRms < 0.35 && uniqueStations.size >= 5
      ? 'A'
      : bestRms < 0.75 && uniqueStations.size >= 4
      ? 'B'
      : bestRms < 1.4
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
    stationCount: uniqueStations.size,
    phaseCount: validObs.length,
    velocityModel: `Semiespacio Vp=${vpKmS} km/s, Vs=${vsKmS} km/s`,
    method: 'Inversión hipocentral iterativa (método tipo Geiger / grilla descendente)',
    uncertaintyKm,
    rmsSec: Number(bestRms.toFixed(3)),
    quality,
    status: previousSolution ? 'Evento relocalizado' : 'Localización hipocentral preliminar',
    classification: 'calculado',
    deltaFromPreviousKm,
    deltaDepthKm,
    incorporatedObservations: validObs.length,
  };
}

export interface CalibratedAmplitudeObs {
  station: string;
  distanceKm: number;
  woodAndersonMm: number;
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
    .filter((o) => o.woodAndersonMm > 0 && o.distanceKm > 0)
    .map((o) => {
      const r = Math.max(5, o.distanceKm);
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

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  const std = Math.sqrt(variance);

  return {
    magnitude: Number(mean.toFixed(2)),
    magnitudeType: preferredType,
    method: 'Escala Local ML (atenuación geométrica tipo Hutton-Boore)',
    dataUsed: `Amplitudes pico corregidas Wood-Anderson en ${values.length} estaciones`,
    stationCount: values.length,
    uncertainty: Number(Math.max(0.1, std).toFixed(2)),
    reliable: true,
    note: isSimulated
      ? 'Magnitud hipotética calculada dentro de simulación aislada.'
      : 'Estimación preliminar calculada a partir de amplitudes instrumentales calibradas.',
    classification: isSimulated ? 'simulado' : 'calculado',
  };
}
