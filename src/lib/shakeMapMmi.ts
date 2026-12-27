import panamaAdm1 from '../data/panama-adm1.json' with { type: 'json' };
import type { EventCorrection, MmiZoneEstimate, SeismicEvent } from '../types/seismic.ts';
import { haversineKm, normalizeProvinceName } from './geoPanama.ts';
import { evaluateRelocationTransition } from './relocationHistory.ts';

export interface MmiScaleStep {
  minMmi: number;
  roman: string;
  perceivedLevel: string;
  color: string;
  textColor: string;
  description: string;
}

export const MMI_SCALE_PALETTE: MmiScaleStep[] = [
  { minMmi: 11.5, roman: 'XII', perceivedLevel: 'Catastrófico', color: '#4a0404', textColor: '#ffffff', description: 'Destrucción total, ondas visibles en el suelo' },
  { minMmi: 10.5, roman: 'XI', perceivedLevel: 'Extremo', color: '#7f1d1d', textColor: '#ffffff', description: 'Daño casi total, rieles doblados, estructuras destruidas' },
  { minMmi: 9.5, roman: 'X', perceivedLevel: 'Desastroso', color: '#990000', textColor: '#ffffff', description: 'Grietas grandes, destrucción severa en estructuras' },
  { minMmi: 8.5, roman: 'IX', perceivedLevel: 'Violento', color: '#b91c1c', textColor: '#ffffff', description: 'Pánico generalizado, daño considerable en edificios' },
  { minMmi: 7.5, roman: 'VIII', perceivedLevel: 'Severo', color: '#dc2626', textColor: '#ffffff', description: 'Daño moderado a fuerte en edificaciones' },
  { minMmi: 6.5, roman: 'VII', perceivedLevel: 'Muy fuerte', color: '#ea580c', textColor: '#ffffff', description: 'Difícil mantenerse en pie; daños leves a moderados' },
  { minMmi: 5.5, roman: 'VI', perceivedLevel: 'Fuerte', color: '#f59e0b', textColor: '#0f172a', description: 'Sentido por todos; objetos pesados se mueven' },
  { minMmi: 4.5, roman: 'V', perceivedLevel: 'Moderado', color: '#eab308', textColor: '#0f172a', description: 'Sentido por casi todos; cristales y vajilla vibran' },
  { minMmi: 3.5, roman: 'IV', perceivedLevel: 'Ligero', color: '#22c55e', textColor: '#0f172a', description: 'Sentido en interiores; vibración como camión pesado' },
  { minMmi: 2.5, roman: 'III', perceivedLevel: 'Débil', color: '#06b6d4', textColor: '#0f172a', description: 'Sentido por algunas personas en reposo' },
  { minMmi: 1.5, roman: 'II', perceivedLevel: 'Muy débil', color: '#7dd3fc', textColor: '#0f172a', description: 'Apenas perceptible en reposo' },
  { minMmi: 0, roman: 'I', perceivedLevel: 'No sentido', color: '#475569', textColor: '#e2e8f0', description: 'Registrado solo por sismógrafos' },
];

export function classifyMmi(mmiRaw: number): MmiScaleStep {
  const clamped = Math.max(1.0, Math.min(12.0, mmiRaw));
  for (const step of MMI_SCALE_PALETTE) {
    if (clamped >= step.minMmi) return step;
  }
  return MMI_SCALE_PALETTE[MMI_SCALE_PALETTE.length - 1];
}

interface ProvinceCentroid {
  region: string;
  province: string;
  centroidLat: number;
  centroidLon: number;
}

let cachedCentroids: ProvinceCentroid[] | null = null;

function extractRingCentroid(ring: number[][]): { lat: number; lon: number; count: number } {
  let sumLat = 0;
  let sumLon = 0;
  for (const pt of ring) {
    sumLon += pt[0];
    sumLat += pt[1];
  }
  return { lat: sumLat, lon: sumLon, count: ring.length };
}

export function getPanamaProvinceCentroids(): ProvinceCentroid[] {
  if (cachedCentroids) return cachedCentroids;
  const feats = (panamaAdm1 as {
    features: Array<{
      properties?: { shapeName?: string };
      geometry: { type: string; coordinates: unknown };
    }>;
  }).features;

  const list: ProvinceCentroid[] = [];
  for (const f of feats) {
    const raw = String(f.properties?.shapeName || '');
    const province = normalizeProvinceName(raw);
    let totalLat = 0;
    let totalLon = 0;
    let totalPts = 0;

    if (f.geometry.type === 'Polygon') {
      const rings = f.geometry.coordinates as number[][][];
      if (rings[0]) {
        const c = extractRingCentroid(rings[0]);
        totalLat += c.lat;
        totalLon += c.lon;
        totalPts += c.count;
      }
    } else if (f.geometry.type === 'MultiPolygon') {
      const polys = f.geometry.coordinates as number[][][][];
      for (const poly of polys) {
        if (poly[0]) {
          const c = extractRingCentroid(poly[0]);
          totalLat += c.lat;
          totalLon += c.lon;
          totalPts += c.count;
        }
      }
    }

    if (totalPts > 0) {
      list.push({
        region: raw,
        province,
        centroidLat: Number((totalLat / totalPts).toFixed(4)),
        centroidLon: Number((totalLon / totalPts).toFixed(4)),
      });
    }
  }
  cachedCentroids = list;
  return list;
}

/**
 * Regional GMPE + GMICE ShakeMap estimator for Panama:
 * 1) Computes hypocentral distance Rhyp = sqrt(Repi^2 + depthKm^2)
 * 2) Distinguishes shallow crustal regime (depth <= 35 km, Boore et al. 2014 style attenuation)
 *    vs Wadati-Benioff/subduction interface (depth > 35 km, Zhao et al. 2006 lower anelastic decay)
 * 3) Converts PGA (g) & PGV (cm/s) via Worden et al. (2012) reversible GMICE to exact MMI (1.0 - 10.5)
 */
export function estimatePointMmi(params: {
  magnitude: number;
  depthKm: number;
  epicentralDistanceKm: number;
  vs30Ms?: number;
}): { mmi: number; pgaG: number; pgvCmS: number } {
  const M = Math.max(1.0, Math.min(9.0, params.magnitude));
  const h = Math.max(2.0, params.depthKm);
  const rEpi = Math.max(0.5, params.epicentralDistanceKm);
  const rHyp = Math.sqrt(rEpi * rEpi + h * h);
  const vs30 = params.vs30Ms ?? 450; // Panama stiff soil / weathered volcanic rock average

  // Near-source saturation term
  const rEff = Math.sqrt(rHyp * rHyp + Math.pow(Math.max(4, Math.exp(0.38 * M - 0.9)), 2));

  // Crustal vs Subduction attenuation regime
  const isSubduction = h > 35;
  const geomSpread = isSubduction ? -1.18 : -1.32;
  const anelasticDecay = isSubduction ? -0.0021 : -0.0034;
  const siteAmpPga = -0.35 * Math.log10(vs30 / 760);
  const siteAmpPgv = -0.52 * Math.log10(vs30 / 760);

  // Calibrated log10(PGA in cm/s^2) and log10(PGV in cm/s) aligned with USGS ShakeMap empirical benchmarks
  const log10PgaGal =
    0.54 * M +
    0.42 +
    geomSpread * Math.log10(rEff) +
    anelasticDecay * rEff +
    (isSubduction ? 0.10 : 0) +
    siteAmpPga;

  const log10PgvCmS =
    0.68 * M -
    1.25 +
    (geomSpread + 0.08) * Math.log10(rEff) +
    anelasticDecay * 0.75 * rEff +
    siteAmpPgv;

  const pgaGal = Math.pow(10, log10PgaGal);
  const pgaG = pgaGal / 980.665;
  const pgvCmS = Math.pow(10, log10PgvCmS);

  // Worden et al. (2012) California/global GMICE piecewise blend (PGA + PGV)
  const mmiFromPga =
    log10PgaGal <= 1.57
      ? 1.78 + 1.55 * log10PgaGal
      : -1.6 + 3.7 * log10PgaGal;

  const mmiFromPgv =
    log10PgvCmS <= 0.53
      ? 3.78 + 1.47 * log10PgvCmS
      : 2.89 + 3.16 * log10PgvCmS;

  // Weight PGV higher at moderate/strong intensities, PGA at low/high frequencies
  const blended = 0.45 * mmiFromPga + 0.55 * mmiFromPgv;
  const mmi = Number(Math.max(1.0, Math.min(12.0, blended)).toFixed(2));

  return {
    mmi,
    pgaG: Number(pgaG.toFixed(4)),
    pgvCmS: Number(pgvCmS.toFixed(3)),
  };
}

export function computePanamaShakeMap(
  event: Pick<SeismicEvent, 'latitude' | 'longitude' | 'depthKm' | 'magnitude'>,
  publishedOverrideByProvince?: Record<string, number>
): MmiZoneEstimate[] {
  if (event.magnitude === null || event.magnitude === undefined) return [];
  const depth = event.depthKm ?? 12;
  const centroids = getPanamaProvinceCentroids();

  return centroids
    .map((c) => {
      const distKm = haversineKm(event.latitude, event.longitude, c.centroidLat, c.centroidLon);
      const est = estimatePointMmi({
        magnitude: event.magnitude!,
        depthKm: depth,
        epicentralDistanceKm: distKm,
      });
      const publishedMmi = publishedOverrideByProvince?.[c.province];
      const finalMmi = publishedMmi !== undefined ? publishedMmi : est.mmi;
      const step = classifyMmi(finalMmi);
      return {
        region: c.region,
        province: c.province,
        centroidLat: c.centroidLat,
        centroidLon: c.centroidLon,
        distanceKm: Number(distKm.toFixed(1)),
        pgaG: est.pgaG,
        pgvCmS: est.pgvCmS,
        mmi: Number(finalMmi.toFixed(2)),
        roman: step.roman,
        perceivedLevel: step.perceivedLevel,
        color: step.color,
        source: (publishedMmi !== undefined ? 'usgs_shakemap' : 'gmpe_gmice') as
          | 'usgs_shakemap'
          | 'gmpe_gmice',
      };
    })
    .sort((a, b) => b.mmi - a.mmi);
}

export interface ShakeMapContourBand {
  mmiThreshold: number;
  roman: string;
  perceivedLevel: string;
  color: string;
  textColor: string;
  radiusKm: number;
  fillOpacity: number;
}

/**
 * Computes continuous radial isoseismal contours (Shaking Intensity MMI II..IX)
 * independent of provincial/comarca borders so ShakeMap renders as smooth
 * geographic intensity contours over the territory and adjacent sea.
 */
export function computeShakeMapContours(
  event: Pick<SeismicEvent, 'depthKm' | 'magnitude'>
): ShakeMapContourBand[] {
  if (event.magnitude === null || event.magnitude === undefined) return [];
  const depth = event.depthKm ?? 12;
  const maxCheck = estimatePointMmi({
    magnitude: event.magnitude,
    depthKm: depth,
    epicentralDistanceKm: 0.5,
  }).mmi;

  const bands: ShakeMapContourBand[] = [];
  // Order outer -> inner (MMI II up to MMI X+) so concentric fills stack cleanly
  const ordered = [...MMI_SCALE_PALETTE]
    .filter((s) => s.minMmi >= 1.5)
    .sort((a, b) => a.minMmi - b.minMmi);

  for (let i = 0; i < ordered.length; i++) {
    const step = ordered[i];
    if (maxCheck < step.minMmi) continue;

    // Monotonic binary search for radius (0.5 km .. 650 km) where MMI crosses step.minMmi
    let lo = 0.5;
    let hi = 650;
    for (let iter = 0; iter < 22; iter++) {
      const mid = (lo + hi) * 0.5;
      const val = estimatePointMmi({
        magnitude: event.magnitude,
        depthKm: depth,
        epicentralDistanceKm: mid,
      }).mmi;
      if (val >= step.minMmi) {
        lo = mid;
      } else {
        hi = mid;
      }
    }

    const radiusKm = Number(lo.toFixed(1));
    if (radiusKm < 3) continue;

    bands.push({
      mmiThreshold: step.minMmi,
      roman: step.roman,
      perceivedLevel: step.perceivedLevel,
      color: step.color,
      textColor: step.textColor,
      radiusKm,
      fillOpacity: Math.min(0.42, 0.14 + i * 0.045),
    });
  }

  return bands;
}

export function applyEventCorrection(
  event: SeismicEvent,
  update: {
    sourceStationOrAgency: string;
    newMagnitude?: number | null;
    newDepthKm?: number | null;
    newLatitude?: number;
    newLongitude?: number;
    newOriginTimeUtc?: string;
    newObservationCount?: number | null;
    newUncertaintyKm?: number | null;
    newDepthUncertaintyKm?: number | null;
    newRmsSec?: number | null;
    newQuality?: SeismicEvent['quality'];
    newAzimuthalGapDeg?: number | null;
    newQuadrantsCovered?: number | null;
    newGeometryWarning?: string | null;
    newMagnitudeUncertainty?: number | null;
    forceDiscardReason?: string;
    notes?: string;
    timestampUtc?: string;
  }
): { updatedEvent: SeismicEvent; correction: EventCorrection; accepted: boolean } {
  const ts = update.timestampUtc || new Date().toISOString();
  const prevMag = event.magnitude;
  const nextMag = update.newMagnitude !== undefined ? update.newMagnitude : event.magnitude;
  const prevDepth = event.depthKm;
  const nextDepth = update.newDepthKm !== undefined ? update.newDepthKm : event.depthKm;
  const nextLat = update.newLatitude !== undefined ? update.newLatitude : event.latitude;
  const nextLon = update.newLongitude !== undefined ? update.newLongitude : event.longitude;
  const nextOrigin = update.newOriginTimeUtc || event.originTimeUtc;

  const deltaMag =
    prevMag !== null && nextMag !== null ? Number((nextMag - prevMag).toFixed(2)) : null;
  const deltaDepthKm =
    prevDepth !== null && nextDepth !== null ? Number((nextDepth - prevDepth).toFixed(1)) : null;
  const deltaEpicenterKm = Number(
    haversineKm(event.latitude, event.longitude, nextLat, nextLon).toFixed(2)
  );

  const nextRms = update.newRmsSec !== undefined ? update.newRmsSec : event.rmsSec;
  const nextQual = update.newQuality !== undefined ? update.newQuality : event.quality;
  const nextGap =
    update.newAzimuthalGapDeg !== undefined ? update.newAzimuthalGapDeg : event.azimuthalGapDeg;
  const nextQuads =
    update.newQuadrantsCovered !== undefined ? update.newQuadrantsCovered : event.quadrantsCovered;
  const nextDepthUnc =
    update.newDepthUncertaintyKm !== undefined
      ? update.newDepthUncertaintyKm
      : event.depthUncertaintyKm;
  const nextGeomWarn =
    update.newGeometryWarning !== undefined ? update.newGeometryWarning : event.geometryWarning;
  const nextHorizUnc =
    update.newUncertaintyKm !== undefined ? update.newUncertaintyKm : event.uncertaintyKm;

  const nextVersion = (event.revisions[event.revisions.length - 1]?.version || 1) + 1;
  const nextSolutionId = `${event.internalId}:rev-${nextVersion}`;

  const relocEval = evaluateRelocationTransition(event, {
    nextLatitude: nextLat,
    nextLongitude: nextLon,
    nextDepthKm: nextDepth,
    nextMagnitude: nextMag,
    nextMagnitudeType: event.magnitudeType,
    nextSolutionId,
    timestampUtc: ts,
    source: update.sourceStationOrAgency,
    quality: nextQual,
    rmsSec: nextRms,
    uncertaintyKm: nextHorizUnc,
    forceDiscardReason: update.forceDiscardReason,
  });

  if (relocEval.validationState === 'descartada') {
    const existingCorrections = event.corrections || [];
    const nextNumber = existingCorrections.length + 1;
    const discardSummary = relocEval.rejectionReason || 'Solución candidata descartada por control de calidad';
    const discardCorrection: EventCorrection = {
      correctionNumber: nextNumber,
      label: `Intento descartado N°${nextNumber}`,
      timestampUtc: ts,
      sourceStationOrAgency: update.sourceStationOrAgency,
      previousMag: prevMag,
      newMag: prevMag,
      deltaMag: 0,
      previousDepthKm: prevDepth,
      newDepthKm: prevDepth,
      deltaDepthKm: 0,
      deltaEpicenterKm: 0,
      affectedZoneMmi: event.province,
      summary: discardSummary,
      rmsSec: nextRms ?? undefined,
      quality: nextQual,
      azimuthalGapDeg: nextGap ?? undefined,
      depthUncertaintyKm: nextDepthUnc ?? undefined,
    };
    return {
      updatedEvent: {
        ...event,
        relocationHistory: relocEval.updatedHistory,
        corrections: [...existingCorrections, discardCorrection],
      },
      correction: discardCorrection,
      accepted: false,
    };
  }

  const nextMmiMap = computePanamaShakeMap({
    latitude: nextLat,
    longitude: nextLon,
    depthKm: nextDepth,
    magnitude: nextMag,
  });
  const topZone = nextMmiMap[0];
  const affectedZoneMmi = topZone
    ? `${topZone.province}: MMI ${topZone.roman} (${topZone.mmi.toFixed(1)})`
    : event.province;

  const existingCorrections = event.corrections || [];
  const nextNumber = existingCorrections.length + 1;
  const label = `Corrección N°${nextNumber}`;

  const parts: string[] = [];
  if (deltaMag !== null && deltaMag !== 0) {
    parts.push(
      `Mag M ${prevMag?.toFixed(1)}→M ${nextMag?.toFixed(1)} (${deltaMag > 0 ? '+' : ''}${deltaMag.toFixed(1)})`
    );
  }
  if (deltaDepthKm !== null && deltaDepthKm !== 0) {
    parts.push(
      `Prof ${prevDepth?.toFixed(1)}→${nextDepth?.toFixed(1)} km (${deltaDepthKm > 0 ? '+' : ''}${deltaDepthKm.toFixed(1)} km)`
    );
  }
  if (deltaEpicenterKm > 0.1) {
    parts.push(`Epicentro Δ${deltaEpicenterKm} km`);
  }
  if (update.newQuality) {
    parts.push(`Calidad ${update.newQuality}`);
  }
  if (update.newAzimuthalGapDeg !== undefined && update.newAzimuthalGapDeg !== null) {
    parts.push(`Brecha ${update.newAzimuthalGapDeg}°`);
  }
  parts.push(`Zona máx: ${affectedZoneMmi}`);

  const summary = update.notes ? `${update.notes} · ${parts.join(' · ')}` : parts.join(' · ');

  const correction: EventCorrection = {
    correctionNumber: nextNumber,
    label,
    timestampUtc: ts,
    sourceStationOrAgency: update.sourceStationOrAgency,
    previousMag: prevMag,
    newMag: nextMag,
    deltaMag,
    previousDepthKm: prevDepth,
    newDepthKm: nextDepth,
    deltaDepthKm,
    deltaEpicenterKm,
    affectedZoneMmi,
    summary,
    rmsSec: nextRms ?? undefined,
    quality: nextQual,
    azimuthalGapDeg: nextGap ?? undefined,
    depthUncertaintyKm: nextDepthUnc ?? undefined,
  };

  const updatedEvent: SeismicEvent = {
    ...event,
    originTimeUtc: nextOrigin,
    latitude: nextLat,
    longitude: nextLon,
    depthKm: nextDepth,
    magnitude: nextMag,
    magnitudeUncertainty:
      update.newMagnitudeUncertainty !== undefined
        ? update.newMagnitudeUncertainty
        : event.magnitudeUncertainty,
    observationCount:
      update.newObservationCount !== undefined ? update.newObservationCount : event.observationCount,
    uncertaintyKm: nextHorizUnc,
    depthUncertaintyKm: nextDepthUnc,
    rmsSec: nextRms,
    quality: nextQual,
    azimuthalGapDeg: nextGap,
    quadrantsCovered: nextQuads,
    geometryWarning: nextGeomWarn,
    status: 'Evento relocalizado',
    mmiMap: nextMmiMap,
    shakeMapOrigin: 'Calculado (GMPE + GMICE)',
    corrections: [...existingCorrections, correction],
    relocationHistory: relocEval.updatedHistory,
    revisions: [
      ...event.revisions,
      {
        version: nextVersion,
        timestampUtc: ts,
        source: update.sourceStationOrAgency,
        latitude: nextLat,
        longitude: nextLon,
        depthKm: nextDepth,
        magnitude: nextMag,
        magnitudeType: event.magnitudeType,
        status: 'Evento relocalizado',
        notes: `${label}: ${summary}`,
        classification: event.isSimulated ? 'simulado' : 'calculado',
      },
    ],
  };

  return { updatedEvent, correction, accepted: true };
}
