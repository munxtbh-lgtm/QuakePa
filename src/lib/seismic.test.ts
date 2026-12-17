import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  classifyPanamaProvinceWithFeatures,
  haversineKm,
  isNearPanama,
  isValidCoordinate,
} from './geoPanama';
import { formatPanamaTime, formatUtcTime } from './timePanama';
import { associateCatalogEvents } from './catalogMerge';
import {
  associatePhases,
  estimateMagnitude,
  locateHypocenter,
  runStaLtaDetector,
} from './seismicProcessing';
import {
  computeEpicenterCameraZoom,
  computeEventWaveLifecycle,
  computeStationArrivalTimes,
  computeStationPhaseDetectability,
  computeWaveSnapshot,
} from './wavePropagation';
import { exportEventsToCsv, exportEventsToJson } from './exporters';
import { sanitizeTextForSpeech } from './speechQueue';
import { buildAnnouncementText } from './announcementTemplates';
import type { PhasePick, SeismicEvent, SeismicStation } from '../types/seismic';

const adm1 = JSON.parse(fs.readFileSync(new URL('../data/panama-adm1.json', import.meta.url), 'utf8'));

test('geoPanama classifies Panama provinces and validates coordinates', () => {
  assert.equal(isValidCoordinate(8.98, -79.52), true);
  assert.equal(isValidCoordinate(95, -79.52), false);
  assert.equal(isNearPanama(8.98, -79.52), true);
  assert.equal(isNearPanama(35.6, 139.7), false);

  const cityProv = classifyPanamaProvinceWithFeatures(8.9936, -79.5197, adm1.features);
  assert.equal(cityProv, 'Panamá');

  const davidProv = classifyPanamaProvinceWithFeatures(8.43, -82.43, adm1.features);
  assert.equal(davidProv, 'Chiriquí');

  const dist = haversineKm(8.98, -79.52, 8.43, -82.43);
  assert.ok(dist > 315 && dist < 335, `Expected ~325km, got ${dist}`);
});

test('timePanama formats America/Panama (UTC-5) and UTC accurately in 12h format', () => {
  const morningIso = '2026-12-16T15:30:45.000Z';
  const afternoonIso = '2026-12-16T20:30:45.000Z';
  assert.equal(formatUtcTime(morningIso), '03:30:45 p.m.');
  assert.equal(formatPanamaTime(morningIso), '10:30:45 a.m.');
  assert.equal(formatPanamaTime(afternoonIso), '03:30:45 p.m.');
});

test('catalogMerge links multi-source duplicates without erasing provenance', () => {
  const baseEvent: SeismicEvent = {
    internalId: 'qp-usgs-1',
    externalId: 'us123',
    source: 'USGS',
    sourceCatalog: 'USGS',
    originTimeUtc: '2026-12-16T10:00:00.000Z',
    receivedTimeUtc: '2026-12-16T10:02:00.000Z',
    latitude: 7.42,
    longitude: -80.59,
    depthKm: 10,
    magnitude: 5.0,
    magnitudeType: 'Mww',
    region: 'Tonosí, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 34,
    revisions: [],
  };
  const secondSource: SeismicEvent = {
    ...baseEvent,
    internalId: 'qp-gfz-1',
    externalId: 'gfz999',
    source: 'GEOFON',
    sourceCatalog: 'GFZ',
    originTimeUtc: '2026-12-16T10:00:04.000Z',
    latitude: 7.44,
    longitude: -80.61,
    magnitude: 4.8,
    magnitudeType: 'Mw',
  };

  const merged = associateCatalogEvents([baseEvent, secondSource]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].possibleMatches?.length, 1);
  assert.equal(merged[1].possibleMatches?.length, 1);
});

test('seismicProcessing runs STA/LTA, phase association, Geiger hypocenter, and refuses single-station location', () => {
  const sampleRate = 20;
  const samples = new Array(20 * 40).fill(0).map((_, i) => Math.sin(i * 0.2) * 5);
  // Inject P arrival at 20s and S arrival at 24s
  for (let i = 20 * 20; i < 20 * 22; i++) samples[i] += 180 * Math.sin(i * 0.8);
  for (let i = 20 * 24; i < 20 * 29; i++) samples[i] += 360 * Math.sin(i * 0.5);

  const { detections, picks } = runStaLtaDetector(
    samples,
    sampleRate,
    '2026-12-16T12:00:00.000Z',
    'CU',
    'BCIP',
    'BHZ',
    'FDSN Dataselect (MiniSEED)'
  );
  assert.ok(detections.length >= 1);
  assert.ok(picks.some((p) => p.phaseType === 'P'));

  const stations: SeismicStation[] = [
    {
      id: 'CU.BCIP',
      network: 'CU',
      code: 'BCIP',
      name: 'Barro Colorado',
      latitude: 9.1665,
      longitude: -79.8373,
      elevationM: 61,
      institution: 'USGS',
      locality: 'Gatún',
      province: 'Colón',
      startDate: '2006-12-02',
      endDate: null,
      channels: ['BHZ'],
      sensorType: 'STS-2',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'Test',
    },
    {
      id: 'PA.BRU2',
      network: 'PA',
      code: 'BRU2',
      name: 'Volcán Barú',
      latitude: 8.794,
      longitude: -82.6878,
      elevationM: 1320,
      institution: 'ChiriNet',
      locality: 'Chiriquí',
      province: 'Chiriquí',
      startDate: '2000-01-01',
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Trillium',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: null,
      availabilityStatus: 'desconocido',
      lifecycleCategory: 'metadatos_disponibles',
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'Test',
    },
    {
      id: 'AM.R038E',
      network: 'AM',
      code: 'R038E',
      name: 'Las Tablas',
      latitude: 7.955,
      longitude: -80.4137,
      elevationM: 36,
      institution: 'Raspberry Shake',
      locality: 'Los Santos',
      province: 'Los Santos',
      startDate: '2024-01-01',
      endDate: null,
      channels: ['EHZ'],
      sensorType: 'Geophone',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: null,
      availabilityStatus: 'desconocido',
      lifecycleCategory: 'metadatos_disponibles',
      lastCheckUtc: null,
      infoSource: 'RS',
      statusReason: 'Test',
    },
  ];

  // Single station must return null
  const singleOnly = locateHypocenter(
    [
      {
        id: 'p1',
        station: 'BCIP',
        network: 'CU',
        channel: 'BHZ',
        arrivalTimeUtc: '2026-12-16T12:00:10.000Z',
        phaseType: 'P',
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        method: 'test',
      },
    ],
    stations
  );
  assert.equal(singleOnly, null);

  // Synthetic true origin at 8.40, -81.00, depth 15 km, t0 = 2026-12-16T12:00:00Z
  const t0 = new Date('2026-12-16T12:00:00.000Z').getTime();
  const synthPicks: PhasePick[] = [];
  for (const sta of stations) {
    const d = haversineKm(8.4, -81.0, sta.latitude, sta.longitude);
    const hyp = Math.sqrt(d * d + 15 * 15);
    synthPicks.push({
      id: `p-${sta.code}`,
      station: sta.code,
      network: sta.network,
      channel: 'HHZ',
      arrivalTimeUtc: new Date(t0 + (hyp / 6.0) * 1000).toISOString(),
      phaseType: 'P',
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.1,
      method: 'test',
    });
    synthPicks.push({
      id: `s-${sta.code}`,
      station: sta.code,
      network: sta.network,
      channel: 'HHN',
      arrivalTimeUtc: new Date(t0 + (hyp / 3.5) * 1000).toISOString(),
      phaseType: 'S',
      quality: 'Emergente (e)',
      uncertaintySec: 0.2,
      method: 'test',
    });
  }

  const assoc = associatePhases(synthPicks, stations, 6.0, 3.5);
  assert.equal(assoc.compatible, true);

  const sol = locateHypocenter(synthPicks, stations, 6.0, 3.5);
  assert.ok(sol !== null);
  const errKm = haversineKm(8.4, -81.0, sol.latitude, sol.longitude);
  assert.ok(errKm < 15, `Expected <15km error, got ${errKm}`);

  // Magnitude refuses <2 stations
  const badMag = estimateMagnitude([{ station: 'BCIP', distanceKm: 100, woodAndersonMm: 12 }]);
  assert.equal(badMag.reliable, false);
  assert.equal(badMag.magnitude, null);

  const goodMag = estimateMagnitude([
    { station: 'BCIP', distanceKm: 120, woodAndersonMm: 15 },
    { station: 'BRU2', distanceKm: 180, woodAndersonMm: 8 },
  ]);
  assert.equal(goodMag.reliable, true);
  assert.ok(goodMag.magnitude !== null && goodMag.magnitude > 2 && goodMag.magnitude < 7);
});

import {
  applyEventCorrection,
  computePanamaShakeMap,
  computeShakeMapContours,
  estimatePointMmi,
} from './shakeMapMmi';

test('wavePropagation and exporters produce accurate outputs', () => {
  const snap = computeWaveSnapshot(20, 6.0, 3.5, 0);
  assert.equal(snap.pRadiusKm, 120);
  assert.equal(snap.sRadiusKm, 70);

  const etas = computeStationArrivalTimes(8.5, -80.0, 10, [
    {
      id: 'CU.BCIP',
      network: 'CU',
      code: 'BCIP',
      name: 'Barro Colorado',
      latitude: 9.1665,
      longitude: -79.8373,
      elevationM: 61,
      institution: 'USGS',
      locality: 'Gatún',
      province: 'Colón',
      startDate: null,
      endDate: null,
      channels: ['BHZ'],
      sensorType: null,
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: null,
      availabilityStatus: 'desconocido',
      lifecycleCategory: 'metadatos_disponibles',
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'Test',
    },
  ]);
  assert.equal(etas.length, 1);
  assert.ok(etas[0].sArrivalSec > etas[0].pArrivalSec);

  const testStations = [
    {
      id: 'CU.BCIP',
      network: 'CU',
      code: 'BCIP',
      name: 'Barro Colorado',
      latitude: 9.1665,
      longitude: -79.8373,
      elevationM: 61,
      institution: 'USGS',
      locality: 'Gatún',
      province: 'Colón',
      startDate: null,
      endDate: null,
      channels: ['BHZ'],
      sensorType: null,
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada' as const,
      lifecycleCategory: 'tiempo_real_confirmada' as const,
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'Test',
    },
  ];
  const life = computeEventWaveLifecycle({
    epicenterLat: 8.3,
    epicenterLon: -82.8,
    depthKm: 15,
    stations: testStations,
    vpKmS: 5.8,
    vsKmS: 3.35,
    magnitude: 7.7,
    elapsedSec: 50,
  });
  assert.ok(life.panamaCityPArrivalSec > 55 && life.panamaCityPArrivalSec < 75);
  assert.equal(life.waveOpacity, 1);
  assert.equal(life.isFinished, false);

  const fading = computeEventWaveLifecycle({
    epicenterLat: 8.3,
    epicenterLon: -82.8,
    depthKm: 15,
    stations: testStations,
    vpKmS: 5.8,
    vsKmS: 3.35,
    magnitude: 7.7,
    elapsedSec: life.fadeStartSec + 5,
  });
  assert.equal(fading.isFading, true);
  assert.ok(fading.waveOpacity > 0 && fading.waveOpacity < 1);

  const ended = computeEventWaveLifecycle({
    epicenterLat: 8.3,
    epicenterLon: -82.8,
    depthKm: 15,
    stations: testStations,
    vpKmS: 5.8,
    vsKmS: 3.35,
    magnitude: 7.7,
    elapsedSec: life.eventEndSec + 1,
  });
  assert.equal(ended.isFinished, true);
  assert.equal(ended.waveOpacity, 0);

  // Physical P vs S detectability tests (P ~ 5x weaker than S; weak/distant events must NOT trigger)
  const geophoneActive = {
    network: 'AM',
    sensorType: 'Geófono vertical 4.5 Hz (Raspberry Shake)',
    availabilityStatus: 'transmision_confirmada' as const,
  };
  const broadbandActive = {
    network: 'CU',
    sensorType: 'STS-2 / Banda Ancha',
    availabilityStatus: 'transmision_confirmada' as const,
  };
  const offlineStation = {
    network: 'AM',
    sensorType: 'Geófono vertical 4.5 Hz',
    availabilityStatus: 'no_disponible' as const,
  };

  // M 2.5 at 80 km: too weak for both P and S on citizen geophone
  const weakFar = computeStationPhaseDetectability(geophoneActive, 2.5, 80);
  assert.equal(weakFar.pDetectable, false);
  assert.equal(weakFar.sDetectable, false);

  // M 3.6 at 79 km: S detectable on nearby geophone, but much weaker P wave is NOT detectable
  const modClose = computeStationPhaseDetectability(geophoneActive, 3.6, 79);
  assert.equal(modClose.sDetectable, true);
  assert.equal(modClose.pDetectable, false);

  // M 3.6 at 240 km: out of range even for S wave
  const modDistant = computeStationPhaseDetectability(geophoneActive, 3.6, 240);
  assert.equal(modDistant.pDetectable, false);
  assert.equal(modDistant.sDetectable, false);

  // M 6.0 at 200 km on broadband: both P and S clearly detectable
  const majorBb = computeStationPhaseDetectability(broadbandActive, 6.0, 200);
  assert.equal(majorBb.pDetectable, true);
  assert.equal(majorBb.sDetectable, true);

  // Offline/inactive station NEVER detects regardless of magnitude
  const offMaj = computeStationPhaseDetectability(offlineStation, 7.0, 20);
  assert.equal(offMaj.pDetectable, false);
  assert.equal(offMaj.sDetectable, false);

  // Camera epicenter follow: zoomed in closely at origin, smoothly zooms out as waves expand
  const zOrigin = computeEpicenterCameraZoom({
    waveRadiusKm: 4,
    viewportWidthPx: 840,
    viewportHeightPx: 500,
    epicenterLat: 8.4,
  });
  const zMid = computeEpicenterCameraZoom({
    waveRadiusKm: 90,
    viewportWidthPx: 840,
    viewportHeightPx: 500,
    epicenterLat: 8.4,
  });
  const zWide = computeEpicenterCameraZoom({
    waveRadiusKm: 240,
    viewportWidthPx: 840,
    viewportHeightPx: 500,
    epicenterLat: 8.4,
  });
  assert.equal(zOrigin, 9.75);
  assert.ok(zOrigin > zMid && zMid > zWide, `Expected monotonic zoom out: ${zOrigin} > ${zMid} > ${zWide}`);
  assert.ok(zWide >= 6.25 && zWide <= 7.5);

  const csv = exportEventsToCsv([]);
  assert.ok(csv.includes('ID Interno'));
  const json = exportEventsToJson([]);
  assert.ok(json.includes('"platform": "QuakePa"'));
});

test('shakeMapMmi computes attenuated regional MMI and sequential numbered corrections', () => {
  const near = estimatePointMmi({ magnitude: 5.5, depthKm: 10, epicentralDistanceKm: 10 });
  const far = estimatePointMmi({ magnitude: 5.5, depthKm: 10, epicentralDistanceKm: 220 });
  assert.ok(near.mmi > far.mmi, `Expected near MMI (${near.mmi}) > far MMI (${far.mmi})`);
  assert.ok(near.mmi >= 4.5 && near.mmi <= 9.0);

  const baseEvent: SeismicEvent = {
    internalId: 'qp-test-sm',
    externalId: 'test-sm',
    source: 'USGS',
    sourceCatalog: 'USGS',
    originTimeUtc: '2026-12-16T14:00:00.000Z',
    receivedTimeUtc: '2026-12-16T14:01:00.000Z',
    latitude: 8.43,
    longitude: -82.43,
    depthKm: 15,
    magnitude: 5.2,
    magnitudeType: 'Mw',
    region: 'David, Chiriquí',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'publicado_institucional',
    observationCount: 8,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-16T14:01:00.000Z',
        source: 'USGS',
        latitude: 8.43,
        longitude: -82.43,
        depthKm: 15,
        magnitude: 5.2,
        magnitudeType: 'Mw',
        status: 'Localización hipocentral preliminar',
        notes: 'Inicial',
        classification: 'publicado_institucional',
      },
    ],
  };

  const zones = computePanamaShakeMap(baseEvent);
  assert.equal(zones.length, 13);
  assert.equal(zones[0].province, 'Chiriquí');

  const c1 = applyEventCorrection(baseEvent, {
    sourceStationOrAgency: 'CU.BCIP (FDSN)',
    newMagnitude: 5.4,
    newDepthKm: 12,
    notes: 'Revisión tras arribo de onda S',
  });
  assert.equal(c1.correction.label, 'Corrección N°1');
  assert.equal(c1.correction.deltaMag, 0.2);
  assert.equal(c1.correction.deltaDepthKm, -3);
  assert.equal(c1.updatedEvent.corrections?.length, 1);

  const c2 = applyEventCorrection(c1.updatedEvent, {
    sourceStationOrAgency: 'AM.R038E',
    newMagnitude: 5.5,
    newDepthKm: 11,
  });
  assert.equal(c2.correction.label, 'Corrección N°2');
  assert.equal(c2.updatedEvent.corrections?.length, 2);

  const contours = computeShakeMapContours({ magnitude: 6.2, depthKm: 12 });
  assert.ok(contours.length >= 4, 'Expected multiple radial MMI contour bands for M6.2');
  for (let i = 1; i < contours.length; i++) {
    assert.ok(
      contours[i].radiusKm < contours[i - 1].radiusKm,
      'Inner higher-MMI contour radius should be strictly smaller than outer contour'
    );
  }
});

test('speechQueue sanitizes magnitude, units, and phases without saying metros or mangling Onda S', () => {
  // Test 1: M before number must expand to "magnitud"
  assert.equal(sanitizeTextForSpeech('Sismo M 6.2 en Chiriquí'), 'Sismo magnitud 6.2 en Chiriquí');
  assert.equal(sanitizeTextForSpeech('Sismo M: 6.2 en Veraguas'), 'Sismo magnitud 6.2 en Veraguas');
  assert.equal(sanitizeTextForSpeech('Sismo M6.2 en Darién'), 'Sismo magnitud 6.2 en Darién');

  // Test 2: Never pronounce magnitude as "metros"
  assert.equal(sanitizeTextForSpeech('con magnitud 6.2 m'), 'con magnitud 6.2');
  assert.equal(sanitizeTextForSpeech('con magnitud 6.2 M'), 'con magnitud 6.2');
  assert.equal(sanitizeTextForSpeech('con magnitud 6.2 Mw'), 'con magnitud 6.2');
  assert.equal(sanitizeTextForSpeech('evento hipotético M 6.6 Mw'), 'evento hipotético magnitud 6.6');

  // Test 3: Onda S and Onda P must remain intact, while seconds are expanded
  assert.equal(sanitizeTextForSpeech('Onda S arribando en 15s'), 'Onda S arribando en 15 segundos');
  assert.equal(sanitizeTextForSpeech('Onda P detectada a 20 km'), 'Onda P detectada a 20 kilómetros');
  assert.equal(sanitizeTextForSpeech('Onda S en 5 seg'), 'Onda S en 5 segundos');

  // Test 4: MMI Roman numerals expand cleanly
  assert.equal(sanitizeTextForSpeech('Intensidad máxima MMI VII en David'), 'Intensidad máxima intensidad siete en David');
  assert.equal(sanitizeTextForSpeech('MMI VIII'), 'intensidad ocho');

  // Test 5: Announcement templates produce clean natural Spanish
  const text1 = buildAnnouncementText('nuevo_evento', {
    province: 'Chiriquí',
    magnitude: 6.2,
    magnitudeType: 'Mw',
  });
  assert.ok(!text1.includes(' metros'), 'Announcement must not contain "metros" for magnitude');
  assert.ok(text1.includes('con magnitud de momento 6.2') || text1.includes('con magnitud 6.2'));

  const text2 = buildAnnouncementText('sismo_en_curso', {
    province: 'Veraguas',
    magnitude: 5.5,
    magnitudeType: 'm',
  });
  assert.ok(!text2.includes('5.5 m'), 'Must not have trailing raw "m"');
  assert.ok(text2.includes('con magnitud 5.5'));
});

