import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GLOBAL_ISC_SOUND_CATALOG } from './globalConfig';
import {
  collectInstitutionalBulletins,
  groupInstitutionalBulletins,
  isInstitutionalBulletin,
  isInstitutionalBulletinPreliminary,
  mergeInstitutionalBulletinWithPrevious,
} from './institutionGroups';
import {
  classifyMaritimeOrBorderZone,
  classifyPanamaProvinceWithFeatures,
  filterVisiblePanamaStations,
  haversineKm,
  isExternalReferenceStation,
  isNearPanama,
  isValidCoordinate,
  isWithinPanamaNationalAndMaritime,
  type GeoFeatureLike,
} from './geoPanama';
import { formatPanamaTime, formatUtcTime } from './timePanama';
import {
  associateCatalogEvents,
  consolidateCatalogEvents,
  filterCatalogByInstitutionalPrelimPolicy,
  isEmscIgcAuthority,
  isUntrustedEmscLocation,
  reconcileLiveEventsWithInstitutionalBulletins,
} from './catalogMerge';
import {
  assessNonSeismicPrePublishGate,
  buildDiscardedEventRecord,
  computeDiscardAccuracyMetrics,
  computeWindowEnergyRatio,
  evaluateLiveEventDiscardCandidate,
  filterOutDiscardedEvents,
  mergeDiscardedIntoCatalog,
  reconcileDiscardedWithInstitutionalBulletins,
} from './falseEventFilter';
import {
  associatePhases,
  bandPassFilter,
  computeAzimuthalCoverage,
  computePipelineLatencyMetrics,
  DEFAULT_LIVE_STA_LTA_THRESHOLD,
  estimateMagnitude,
  evaluateTwoStationCompatibility,
  highPassFilter,
  locateHypocenter,
  predictPanamaTravelTimeSec,
  pruneIncompatibleSPicks,
  runProgressiveRelocationPasses,
  runStaLtaDetector,
  selectCausalPicks,
  validateStaLtaThreshold,
} from './seismicProcessing';
import {
  analyseHypocenterGQ,
  calculateObviousArrivalsGQ,
  checkClusterMinRatioGQ,
  checkDeltaPGQ,
  checkQuadrantsGQ,
  computeClusterLevelGQ,
  computeQualityGQ,
  createNewClustersGQ,
  evaluatePrePublishQualityGQ,
  evaluateStationNoiseFilterGQ,
  findHypocenterGQ,
  getIntensityGQ,
  HypocenterConditionGQ,
  isSensitivityValidGQ,
  normalizeSensitivityGQ,
  QualityClassGQ,
  checkGapResetGQ,
  computeStationCorrectnessGQ,
  couldBeSArrivalGQ,
  filterOutSWavePicksGQ,
  runBetterAnalysisDetector,
  type GQExactPickedEvent,
} from './globalQuakeEngine';
import {
  evaluateEventMmiAudioTriggers,
  getEventPeakMmi,
  parseMmiValue,
  resolveEventIntensitySoundKey,
  resolveEventIntensitySoundKeys,
  soundPlayer,
} from './soundPlayer';
import {
  computeEpicenterCameraZoom,
  computeEventWaveLifecycle,
  computeLiveEventElapsedSec,
  computeStationArrivalTimes,
  computeStationPhaseDetectability,
  computeWaveSnapshot,
  evaluateLiveWaveEligibility,
  isQuakePaLiveEvent,
} from './wavePropagation';
import { exportEventsToCsv, exportEventsToJson } from './exporters';
import {
  computeClusterBoxBounds,
  computeClusterSquareCells,
  evaluateDetectionClusterAlert,
  isOperationalStationStatus,
  resolveClusterVisualState,
  sortEventsNewestFirst,
} from './detectionCluster';
import {
  applyElapsedToArrivalSchedule,
  computePanamaProvinceArrivalSchedule,
} from './provinceWaveArrival';
import { formatMagnitude } from './magnitudeFormat';
import {
  pickMatchingBrowserVoice,
  resolveBrowserVoiceMatchName,
  sanitizeTextForSpeech,
} from './speechQueue';
import { buildAnnouncementText } from './announcementTemplates';
import {
  buildRealisticSimulationTimeline,
  selectSimulationStations,
} from './testSimulationEngine';
import {
  evaluateRelocationTransition,
  getRenderablePreviousRelocations,
  mergeRelocationHistories,
  normalizeRelocationHistory,
  preserveRelocationHistoryOnEvents,
} from './relocationHistory';
import {
  mergeRetainedLivePreliminaryEvents,
  shouldEmitEventNotification,
} from './notificationPolicy';
import {
  applySoundPreferencesToAssets,
  buildGlobalDefaultSoundPreferences,
  getOfficialGlobalConfigBundle,
  GLOBAL_CONFIG_VERSION,
  GLOBAL_DEFAULT_SETTINGS,
  listCustomizedSettingPaths,
  resolveClientConfiguration,
  resolveClientSoundPreferences,
} from './globalConfig';
import {
  CHRISTMAS_EDITION_LABEL,
  CHRISTMAS_SETTING_LABEL,
  detectChristmasFailureSimulation,
  getChristmasLightBulbs,
  getChristmasSnowflakes,
  resolveChristmasThemeActive,
  shouldRenderChristmasSnow,
} from './christmasTheme';
import { getVerifiedIscSounds } from '../../server/panamaData';
import net from 'node:net';
import { PersistentSeedLinkConsumer, SeedLinkStreamParser } from '../../server/seedlinkClient';
import {
  RaspberryShakeDatacastIngestor,
  parseRaspberryShakeDatagram,
} from '../../server/raspberryShakeStream';
import {
  parseCapsBinaryFrames,
  parseCapsMetadataMessage,
  RaspberryShakeCapsClient,
  type CapsRequestMeta,
} from '../../server/raspberryShakeCapsClient';
import { SeismicBackendService } from '../../server/seismicService';
import { parseMiniSeedRecords } from './seismicProcessing';
import type {
  DetectionResult,
  DiscardedEventRecord,
  PhasePick,
  SeismicEvent,
  SeismicStation,
  SoundAsset,
  SoundAssignmentKey,
  TestSimulationParams,
} from '../types/seismic';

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

  // Test 4: MMI Roman numerals expand cleanly and QuakePa is pronounced in English
  assert.equal(sanitizeTextForSpeech('Intensidad máxima MMI VII en David'), 'Intensidad máxima intensidad siete en David');
  assert.equal(sanitizeTextForSpeech('MMI VIII'), 'intensidad ocho');
  assert.equal(sanitizeTextForSpeech('Alerta de QuakePa'), 'Alerta de Cueic-Pa');

  // Test 5: Station codes with DC (e.g. AM.R2DC8, HDC) must never expand to "después de Cristo"
  assert.equal(
    sanitizeTextForSpeech('Posible sismo detectado en AM.R2DC8 y AM.S9BF0.'),
    'Posible sismo detectado en estación R2 de ce 8 y estación S9BF0.'
  );
  assert.equal(sanitizeTextForSpeech('Estación HDC'), 'Estación H de ce');
  assert.equal(sanitizeTextForSpeech('Sensor R2DC8 activo'), 'Sensor R2 de ce 8 activo');

  // Test 6: Announcement templates produce clean natural Spanish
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

test('highPassFilter, selectCausalPicks, 3-station locator, and local M2.5-3.0 detectability work accurately', () => {
  // 1. Heavy 0.2 Hz microseism drift + sharp 2.5 Hz P-wave burst at t=20s
  const sr = 20;
  const nSamples = sr * 40;
  const noisyWithDrift = new Array(nSamples).fill(0).map((_, i) => {
    const t = i / sr;
    const microseism = 500 * Math.sin(2 * Math.PI * 0.2 * t);
    const pBurst = t >= 20 && t <= 22.5 ? 240 * Math.sin(2 * Math.PI * 2.5 * t) : 0;
    return microseism + pBurst;
  });

  const hp = highPassFilter(noisyWithDrift, sr, 1.5);
  assert.equal(hp.length, nSamples);
  const preMax = Math.max(...hp.slice(sr * 5, sr * 18).map(Math.abs));
  const burstMax = Math.max(...hp.slice(sr * 20, sr * 22).map(Math.abs));
  assert.ok(burstMax > preMax * 3, `Expected P burst (${burstMax}) >> microseism residual (${preMax})`);

  const { detections } = runStaLtaDetector(
    noisyWithDrift,
    sr,
    '2026-12-18T12:00:00.000Z',
    'CU',
    'BCIP',
    'BHZ',
    'FDSN Dataselect (MiniSEED)'
  );
  assert.ok(detections.length >= 1, 'High-pass STA/LTA must trigger on high-frequency P wave despite microseism drift');

  // 2. 3-station cluster with 1 non-causal outlier spike -> selectCausalPicks removes outlier and locateHypocenter solves 2D (lat, lon, t0)
  const panamaTestStations: SeismicStation[] = [
    {
      id: 'CU.BCIP',
      network: 'CU',
      code: 'BCIP',
      name: 'Barro Colorado',
      latitude: 9.1665,
      longitude: -79.8373,
      elevationM: 61,
      institution: 'USGS',
      locality: 'Colón',
      province: 'Colón',
      startDate: null,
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
      id: 'TC.DRK0',
      network: 'TC',
      code: 'DRK0',
      name: 'Drake',
      latitude: 9.2624,
      longitude: -83.2454,
      elevationM: 50,
      institution: 'OVSICORI',
      locality: 'Frontera',
      province: 'Frontera',
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Broadband',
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
      id: 'CM.LCBC',
      network: 'CM',
      code: 'LCBC',
      name: 'Las Changas',
      latitude: 8.8572,
      longitude: -76.3677,
      elevationM: 40,
      institution: 'SGC',
      locality: 'Frontera',
      province: 'Frontera',
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Broadband',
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
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Trillium',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'Test',
    },
  ];

  // True event at (8.5, -79.8), depth 12 km, t0 = 12:00:00Z -> observed on CU.BCIP, TC.DRK0, CM.LCBC + outlier on PA.BRU2 (+90s later)
  const originMs = new Date('2026-12-18T12:00:00.000Z').getTime();
  const makeP = (sta: SeismicStation, dtOffsetSec = 0): PhasePick => {
    const d = haversineKm(8.5, -79.8, sta.latitude, sta.longitude);
    const hyp = Math.sqrt(d * d + 12 * 12);
    return {
      id: `p-${sta.code}`,
      station: sta.code,
      network: sta.network,
      channel: 'HHZ',
      arrivalTimeUtc: new Date(originMs + (hyp / 5.8 + dtOffsetSec) * 1000).toISOString(),
      phaseType: 'P',
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.2,
      method: 'test',
    };
  };

  const noisyPicks = [
    makeP(panamaTestStations[0]),
    makeP(panamaTestStations[1]),
    makeP(panamaTestStations[2]),
    makeP(panamaTestStations[3], 95), // outlier spike 95s out of causal window
  ];

  const causal = selectCausalPicks(noisyPicks, panamaTestStations, 5.8);
  assert.equal(causal.length, 3);
  assert.ok(!causal.some((p) => p.station === 'BRU2'), 'Outlier station must be filtered out');

  const sol3 = locateHypocenter(causal, panamaTestStations, 5.8, 3.35);
  assert.ok(sol3 !== null, '3-station preliminary localization must succeed');
  assert.equal(sol3.depthKm, 12);
  const err3Km = haversineKm(8.5, -79.8, sol3.latitude, sol3.longitude);
  assert.ok(err3Km < 25, `Expected 3-station location within 25 km, got ${err3Km.toFixed(1)} km`);

  // 3. Nearby local M 2.6 event triggers S on close Raspberry Shake (<= 22 km) while still rejecting distant stations
  const localGeophone = {
    network: 'AM',
    sensorType: 'Geófono vertical 4.5 Hz (Raspberry Shake)',
    availabilityStatus: 'transmision_confirmada' as const,
  };
  const closeLocal = computeStationPhaseDetectability(localGeophone, 2.6, 20);
  assert.equal(closeLocal.sDetectable, true);
  assert.equal(closeLocal.pDetectable, false);

  const farLocal = computeStationPhaseDetectability(localGeophone, 2.5, 80);
  assert.equal(farLocal.sDetectable, false);
});

test('formatMagnitude enforces uppercase M before number and never trailing m', () => {
  assert.equal(formatMagnitude(2.7, 'm'), 'M 2.7');
  assert.equal(formatMagnitude(2.7, 'm', { includeScale: true }), 'M 2.7');
  assert.equal(formatMagnitude(5.4, 'Mww'), 'M 5.4');
  assert.equal(formatMagnitude(5.4, 'Mww', { includeScale: true }), 'M 5.4 (Mww)');
  assert.equal(formatMagnitude(3.1, 'desconocido', { includeScale: true }), 'M 3.1');
  assert.equal(formatMagnitude(null, 'Mw'), 'M —');

  assert.equal(sanitizeTextForSpeech(formatMagnitude(2.7, 'm')), 'magnitud 2.7');
  assert.equal(sanitizeTextForSpeech('Evento M 2.7 m en Chiriquí'), 'Evento magnitud 2.7 en Chiriquí');
});

test('progressive station-by-station relocalization refines hypocenter, revisions, and surface wave radii', () => {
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
      locality: 'Colón',
      province: 'Colón',
      startDate: null,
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
      id: 'TC.DRK0',
      network: 'TC',
      code: 'DRK0',
      name: 'Drake',
      latitude: 9.2624,
      longitude: -83.2454,
      elevationM: 50,
      institution: 'OVSICORI',
      locality: 'Frontera',
      province: 'Frontera',
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Broadband',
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
      id: 'CM.LCBC',
      network: 'CM',
      code: 'LCBC',
      name: 'Las Changas',
      latitude: 8.8572,
      longitude: -76.3677,
      elevationM: 40,
      institution: 'SGC',
      locality: 'Frontera',
      province: 'Frontera',
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Broadband',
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
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Trillium',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'Test',
    },
  ];

  // True event at (7.90, -80.40), depth 28 km, t0 = 12:00:00Z
  const trueLat = 7.9;
  const trueLon = -80.4;
  const trueDepth = 28;
  const originMs = new Date('2026-12-18T12:00:00.000Z').getTime();

  const makePick = (sta: SeismicStation, phase: 'P' | 'S'): PhasePick => {
    const d = haversineKm(trueLat, trueLon, sta.latitude, sta.longitude);
    const hyp = Math.sqrt(d * d + trueDepth * trueDepth);
    const vel = phase === 'P' ? 5.8 : 3.35;
    return {
      id: `${phase}-${sta.code}`,
      station: sta.code,
      network: sta.network,
      channel: 'HHZ',
      arrivalTimeUtc: new Date(originMs + (hyp / vel) * 1000).toISOString(),
      phaseType: phase,
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.15,
      method: 'test',
    };
  };

  // Phase 1: 3 stations arrive -> preliminary 2D fix
  const prelimPicks = [
    makePick(stations[0], 'P'),
    makePick(stations[1], 'P'),
    makePick(stations[2], 'P'),
  ];
  const prelimSol = locateHypocenter(prelimPicks, stations, 5.8, 3.35);
  assert.ok(prelimSol !== null);
  assert.equal(prelimSol.stationCount, 3);

  const prelimEvent: SeismicEvent = {
    internalId: 'qp-live-reloc-test',
    externalId: 'qp-live-reloc-test',
    source: 'QuakePa Detección En Vivo',
    sourceCatalog: 'STA/LTA',
    originTimeUtc: prelimSol.originTimeUtc,
    receivedTimeUtc: '2026-12-18T12:00:25.000Z',
    latitude: prelimSol.latitude,
    longitude: prelimSol.longitude,
    depthKm: prelimSol.depthKm,
    magnitude: 4.1,
    magnitudeType: 'ML',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: prelimSol.phaseCount,
    uncertaintyKm: prelimSol.uncertaintyKm,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-18T12:00:25.000Z',
        source: 'QuakePa STA/LTA',
        latitude: prelimSol.latitude,
        longitude: prelimSol.longitude,
        depthKm: prelimSol.depthKm,
        magnitude: 4.1,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'Inicial 3 estaciones',
        classification: 'calculado',
      },
    ],
    corrections: [],
  };

  // Phase 2: 4th station P + S arrivals reach -> full 4D relocation
  const refinedPicks = [
    ...prelimPicks,
    makePick(stations[0], 'S'),
    makePick(stations[3], 'P'),
    makePick(stations[3], 'S'),
  ];
  const refinedSol = locateHypocenter(refinedPicks, stations, 5.8, 3.35, prelimSol);
  assert.ok(refinedSol !== null);
  assert.equal(refinedSol.stationCount, 4);

  const refinedErrKm = haversineKm(trueLat, trueLon, refinedSol.latitude, refinedSol.longitude);
  assert.ok(refinedErrKm < 15, `Expected 4-station relocalization within 15km, got ${refinedErrKm.toFixed(1)}km`);

  const { updatedEvent, correction } = applyEventCorrection(prelimEvent, {
    sourceStationOrAgency: 'Arribo real PA.BRU2',
    newMagnitude: 4.4,
    newDepthKm: refinedSol.depthKm,
    newLatitude: refinedSol.latitude,
    newLongitude: refinedSol.longitude,
    newOriginTimeUtc: refinedSol.originTimeUtc,
    newObservationCount: refinedSol.phaseCount,
    newUncertaintyKm: refinedSol.uncertaintyKm,
    notes: 'Relocalización automática con 4 estaciones',
  });

  assert.equal(updatedEvent.revisions.length, 2);
  assert.equal(correction.correctionNumber, 1);
  assert.equal(updatedEvent.originTimeUtc, refinedSol.originTimeUtc);

  // Wavefront radii dynamically resize when depth changes across corrections
  const snapBefore = computeWaveSnapshot(15, 5.8, 3.35, 12);
  const snapDeeper = computeWaveSnapshot(15, 5.8, 3.35, 28);
  assert.ok(
    snapDeeper.pRadiusKm < snapBefore.pRadiusKm,
    `Deeper corrected hypocenter should shrink surface P wave radius (${snapDeeper.pRadiusKm} < ${snapBefore.pRadiusKm})`
  );
});

test('detectionCluster suppresses single-station noise speech/P-wave chime and sortEventsNewestFirst picks latest', () => {
  const nowMs = new Date('2026-12-18T14:00:00.000Z').getTime();
  const det1: DetectionResult = {
    id: 'd1',
    station: 'PIRO',
    network: 'TC',
    channel: 'HHZ',
    detectedAtUtc: new Date(nowMs - 4000).toISOString(),
    method: 'STA/LTA',
    parameters: 'STA=0.8s, LTA=12s',
    staLtaRatio: 13.5,
    quality: 'Alta',
    dataSource: 'FDSN Dataselect (MiniSEED)',
  };
  const det1Repeat: DetectionResult = {
    ...det1,
    id: 'd1b',
    detectedAtUtc: new Date(nowMs - 1000).toISOString(),
  };

  // Single station (even repeated) NEVER speaks or plays P-wave sound when no cluster or waves exist
  const singleRes = evaluateDetectionClusterAlert({
    incomingDetections: [det1],
    recentDetections: [det1Repeat],
    clusterMinStations: 3,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(singleRes.isCluster, false);
  assert.equal(singleRes.shouldPlayPWaveSound, false);
  assert.equal(singleRes.shouldPlayClusterSound, false);
  assert.equal(singleRes.shouldSpeakClusterAlert, false);

  // Two distinct stations do NOT form a cluster when threshold is 3 (default),
  // DO form a cluster when user explicitly configures 2, and 1 works when user sets 1.
  const det2: DetectionResult = {
    id: 'd2',
    station: 'BCIP',
    network: 'CU',
    channel: 'BHZ',
    detectedAtUtc: new Date(nowMs - 2000).toISOString(),
    method: 'STA/LTA',
    parameters: 'STA=0.8s, LTA=12s',
    staLtaRatio: 4.8,
    quality: 'Alta',
    dataSource: 'FDSN Dataselect (MiniSEED)',
  };
  const twoStationsWithDefault3 = evaluateDetectionClusterAlert({
    incomingDetections: [det2],
    recentDetections: [det1],
    clusterMinStations: 3,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(twoStationsWithDefault3.isCluster, false);
  assert.equal(twoStationsWithDefault3.clusterStationCount, 2);

  const twoStationsWithMin2 = evaluateDetectionClusterAlert({
    incomingDetections: [det2],
    recentDetections: [det1],
    clusterMinStations: 2,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(twoStationsWithMin2.isCluster, true);
  assert.equal(twoStationsWithMin2.clusterStationCount, 2);

  const oneStationWithMin1 = evaluateDetectionClusterAlert({
    incomingDetections: [det1],
    recentDetections: [],
    clusterMinStations: 1,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(oneStationWithMin1.isCluster, true);
  assert.equal(oneStationWithMin1.clusterStationCount, 1);

  // Cluster bounding box encloses activated stations until BOTH P and S are detected
  const boxBeforeThreshold = computeClusterBoxBounds({
    activatedStations: [{ latitude: 8.4, longitude: -82.4 }],
    clusterMinStations: 2,
    pDetected: false,
    sDetected: false,
  });
  assert.equal(boxBeforeThreshold, null);

  const boxSingleActive = computeClusterBoxBounds({
    activatedStations: [{ latitude: 8.4, longitude: -82.4 }],
    clusterMinStations: 1,
    pDetected: false,
    sDetected: false,
  });
  assert.ok(boxSingleActive);
  assert.ok(boxSingleActive.minLat < 8.4 && boxSingleActive.maxLat > 8.4);
  assert.ok(boxSingleActive.minLon < -82.4 && boxSingleActive.maxLon > -82.4);

  const boxOnlyP = computeClusterBoxBounds({
    activatedStations: [
      { latitude: 8.4, longitude: -82.4 },
      { latitude: 9.1, longitude: -79.8 },
    ],
    clusterMinStations: 2,
    pDetected: true,
    sDetected: false,
  });
  assert.ok(boxOnlyP);
  assert.ok(boxOnlyP.minLat < 8.4 && boxOnlyP.maxLat > 9.1);

  const boxRemovedAfterPS = computeClusterBoxBounds({
    activatedStations: [
      { latitude: 8.4, longitude: -82.4 },
      { latitude: 9.1, longitude: -79.8 },
    ],
    clusterMinStations: 2,
    pDetected: true,
    sDetected: true,
  });
  assert.equal(boxRemovedAfterPS, null);

  // Tetris-style square cells: same cell deduplicates, distant stations spawn separate squares (never one stretched rectangle)
  const cellsBelowMin = computeClusterSquareCells({
    activatedStations: [{ latitude: 8.4, longitude: -82.4 }],
    clusterMinStations: 2,
    pDetected: false,
    sDetected: false,
  });
  assert.equal(cellsBelowMin.length, 0);

  const cellsTetris = computeClusterSquareCells({
    activatedStations: [
      { latitude: 8.45, longitude: -82.45 },
      { latitude: 8.46, longitude: -82.44 }, // same cell -> deduplicated
      { latitude: 9.15, longitude: -79.85 }, // distant -> separate square
      { latitude: 7.95, longitude: -80.45 }, // third cell -> third square
    ],
    clusterMinStations: 3,
    pDetected: true,
    sDetected: false,
  });
  assert.equal(cellsTetris.length, 3);
  assert.ok(cellsTetris.some((c) => c.stationCount === 2));
  const latSpan = cellsTetris[0].maxLat - cellsTetris[0].minLat;
  const lonSpan = cellsTetris[0].maxLon - cellsTetris[0].minLon;
  assert.ok(lonSpan > latSpan && lonSpan < latSpan * 1.03, 'Cells should be Web-Mercator squares near 8.5° N');

  const cellsAfterPS = computeClusterSquareCells({
    activatedStations: [
      { latitude: 8.45, longitude: -82.45 },
      { latitude: 9.15, longitude: -79.85 },
      { latitude: 7.95, longitude: -80.45 },
    ],
    clusterMinStations: 3,
    pDetected: true,
    sDetected: true,
  });
  assert.equal(cellsAfterPS.length, 0);

  // Three distinct stations within 45s form a valid cluster (P-wave chime stays false if no wavefront is active)
  const det3: DetectionResult = {
    id: 'd3',
    station: 'BRU2',
    network: 'PA',
    channel: 'HHZ',
    detectedAtUtc: new Date(nowMs - 1000).toISOString(),
    method: 'STA/LTA',
    parameters: 'STA=0.8s, LTA=12s',
    staLtaRatio: 5.1,
    quality: 'Alta',
    dataSource: 'SeedLink RingServer',
  };
  const clusterNoWave = evaluateDetectionClusterAlert({
    incomingDetections: [det3],
    recentDetections: [det1, det2],
    clusterMinStations: 3,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(clusterNoWave.isCluster, true);
  assert.equal(clusterNoWave.clusterStationCount, 3);
  assert.equal(clusterNoWave.shouldPlayPWaveSound, false);
  assert.equal(clusterNoWave.shouldPlayClusterSound, true);
  assert.equal(clusterNoWave.shouldSpeakClusterAlert, true);

  // Stale detection (>60s old) does NOT count toward an active cluster
  const staleDet: DetectionResult = {
    ...det1,
    detectedAtUtc: new Date(nowMs - 90_000).toISOString(),
  };
  const staleRes = evaluateDetectionClusterAlert({
    incomingDetections: [det3],
    recentDetections: [staleDet, det2],
    clusterMinStations: 3,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(staleRes.isCluster, false);
  assert.equal(staleRes.shouldSpeakClusterAlert, false);

  // Sorting places most recent earthquake strictly at index 0
  const mkEv = (id: string, iso: string): SeismicEvent => ({
    internalId: id,
    externalId: id,
    source: 'EMSC',
    sourceCatalog: 'EMSC',
    originTimeUtc: iso,
    receivedTimeUtc: iso,
    latitude: 8.0,
    longitude: -80.5,
    depthKm: 10,
    magnitude: 3.0,
    magnitudeType: 'ML',
    region: 'Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 5,
    revisions: [],
  });
  const sorted = sortEventsNewestFirst([
    mkEv('old', '2026-12-17T08:00:00.000Z'),
    mkEv('newest', '2026-12-18T13:55:00.000Z'),
    mkEv('mid', '2026-12-18T05:00:00.000Z'),
  ]);
  assert.equal(sorted[0].internalId, 'newest');
  assert.equal(sorted[2].internalId, 'old');

  const json = exportEventsToJson([]);
  assert.ok(json.includes('"author": "Isaac Vigil"'));
});

test('provinceWaveArrival measures border distances for outside provinces, cabeceras for epicenter province, and separate Ciudad de Panamá ETA', () => {
  // 1) Epicenter inside Los Santos (7.80 N, -80.40 W)
  const lsSchedule = computePanamaProvinceArrivalSchedule({
    epicenterLat: 7.8,
    epicenterLon: -80.4,
    depthKm: 10,
    vpKmS: 5.8,
    vsKmS: 3.35,
  });

  assert.equal(lsSchedule.epicenterProvince, 'Los Santos');
  assert.equal(lsSchedule.provinces.length, 13);

  const lsProv = lsSchedule.provinces.find((p) => p.province === 'Los Santos');
  const chiriquiProv = lsSchedule.provinces.find((p) => p.province === 'Chiriquí');
  const panamaProv = lsSchedule.provinces.find((p) => p.province === 'Panamá');

  assert.ok(lsProv && chiriquiProv && panamaProv);
  assert.equal(lsProv.isEpicenterProvince, true);
  assert.equal(lsProv.referenceMode, 'cabecera');
  assert.equal(lsProv.cabecera, 'Las Tablas');
  assert.ok(lsProv.epicentralDistanceKm > 5, 'Epicenter province measures to cabecera Las Tablas (>5km away)');

  // Outside provinces measure distance to nearest border ("Al límite")
  assert.equal(chiriquiProv.isEpicenterProvince, false);
  assert.equal(chiriquiProv.referenceMode, 'limite');
  assert.equal(chiriquiProv.referenceLabel, 'Al límite');
  assert.ok(chiriquiProv.sArrivalSec > 35, `Expected Chiriquí border S arrival > 35s, got ${chiriquiProv.sArrivalSec}`);

  // Ciudad de Panamá has its own arrival time, distinct from Panamá province boundary
  assert.equal(lsSchedule.panamaCity.province, 'Ciudad de Panamá');
  assert.ok(
    lsSchedule.panamaCity.sArrivalSec > panamaProv.sArrivalSec,
    `Ciudad de Panamá (${lsSchedule.panamaCity.sArrivalSec}s) should differ from Panamá province nearest border (${panamaProv.sArrivalSec}s)`
  );

  // 2) Epicenter inside Chiriquí -> uses cabecera David
  const chSchedule = computePanamaProvinceArrivalSchedule({
    epicenterLat: 8.55,
    epicenterLon: -82.55,
    depthKm: 12,
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  const chSelf = chSchedule.provinces.find((p) => p.province === 'Chiriquí');
  assert.equal(chSchedule.epicenterProvince, 'Chiriquí');
  assert.equal(chSelf?.referenceMode, 'cabecera');
  assert.equal(chSelf?.cabecera, 'David');

  // 3) Epicenter inside Panamá province -> uses cabecera Ciudad de Panamá
  const paSchedule = computePanamaProvinceArrivalSchedule({
    epicenterLat: 9.15,
    epicenterLon: -79.2,
    depthKm: 10,
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  const paSelf = paSchedule.provinces.find((p) => p.province === 'Panamá');
  assert.equal(paSchedule.epicenterProvince, 'Panamá');
  assert.equal(paSelf?.referenceMode, 'cabecera');
  assert.equal(paSelf?.cabecera, 'Ciudad de Panamá');
  assert.equal(paSelf?.sArrivalSec, paSchedule.panamaCity.sArrivalSec);

  // 4) Dynamic countdown at elapsed = 12s marks earlier arrivals reached and decrements later ones
  const live = applyElapsedToArrivalSchedule(lsSchedule, 12);
  assert.ok(live.panamaCity.sReached === (12 >= live.panamaCity.sArrivalSec));
  const chiriquiLive = live.provinces.find((p) => p.province === 'Chiriquí')!;
  assert.equal(chiriquiLive.sReached, false);
  assert.equal(
    chiriquiLive.sRemainingSec,
    Number(Math.max(0, chiriquiLive.sArrivalSec - 12).toFixed(1))
  );
});

test('reconcileLiveEventsWithInstitutionalBulletins replaces preliminary event with reviewed official bulletin', () => {
  const prelimLive: SeismicEvent = {
    internalId: 'qp-live-1700000',
    externalId: 'qp-live-1700000',
    source: 'QuakePa Detección En Vivo',
    sourceCatalog: 'STA/LTA MiniSEED Multi-Estación',
    originTimeUtc: '2026-12-19T12:00:00.000Z',
    receivedTimeUtc: '2026-12-19T12:00:22.000Z',
    latitude: 8.38,
    longitude: -82.42,
    depthKm: 12,
    magnitude: 4.5,
    magnitudeType: 'ML',
    region: 'Chiriquí, Panamá',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 4,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-19T12:00:22.000Z',
        source: 'QuakePa STA/LTA En Vivo (PA.BRU2, TC.DRK0, CU.BCIP)',
        latitude: 8.38,
        longitude: -82.42,
        depthKm: 12,
        magnitude: 4.5,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'Solución experimental preliminar',
        classification: 'calculado',
      },
    ],
    corrections: [],
  };

  const automaticEmsc: SeismicEvent = {
    internalId: 'qp-emsc-901',
    externalId: 'emsc-901',
    source: 'EMSC',
    sourceCatalog: 'EMSC-RTS',
    originTimeUtc: '2026-12-19T12:00:03.000Z',
    receivedTimeUtc: '2026-12-19T12:01:30.000Z',
    latitude: 8.41,
    longitude: -82.46,
    depthKm: 14,
    magnitude: 4.7,
    magnitudeType: 'mb',
    region: 'PANAMA',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    rawStatus: 'EMSC',
    classification: 'publicado_institucional',
    observationCount: 16,
    revisions: [],
  };

  const reviewedUsgs: SeismicEvent = {
    internalId: 'qp-usgs-us7000abc',
    externalId: 'us7000abc',
    source: 'USGS',
    sourceCatalog: 'USGS NEIC',
    originTimeUtc: '2026-12-19T12:00:02.000Z',
    receivedTimeUtc: '2026-12-19T12:03:00.000Z',
    latitude: 8.44,
    longitude: -82.48,
    depthKm: 18.5,
    magnitude: 4.9,
    magnitudeType: 'Mww',
    region: '12 km W of David, Panama',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    rawStatus: 'reviewed',
    classification: 'publicado_institucional',
    observationCount: 42,
    officialUrl: 'https://earthquake.usgs.gov/earthquakes/eventpage/us7000abc',
    revisions: [],
  };

  const result = reconcileLiveEventsWithInstitutionalBulletins(
    [prelimLive],
    [automaticEmsc, reviewedUsgs],
    '2026-12-19T12:03:05.000Z'
  );

  // Preliminary QuakePa detection is removed (no duplicate row)
  assert.equal(result.remainingLiveEvents.length, 0);
  assert.equal(result.reconciledIds.length, 1);
  assert.equal(result.reconciledIds[0].officialId, 'qp-usgs-us7000abc');
  assert.equal(result.reconciledIds[0].isReviewed, true);

  // Prefers reviewed USGS bulletin over automatic EMSC
  const officialUsgs = result.updatedInstitutionalEvents.find(
    (e) => e.internalId === 'qp-usgs-us7000abc'
  )!;
  assert.equal(officialUsgs.status, 'Evento revisado por fuente institucional');
  assert.equal(officialUsgs.classification, 'publicado_institucional');
  assert.equal(officialUsgs.reconciledFromId, 'qp-live-1700000');
  assert.equal(officialUsgs.magnitude, 4.9);
  assert.equal(officialUsgs.depthKm, 18.5);
  assert.equal(officialUsgs.corrections?.length, 1);
  assert.equal(officialUsgs.revisions.length, 2);
  assert.ok((officialUsgs.mmiMap?.length ?? 0) === 13);
});

test('consolidateCatalogEvents merges QuakePa station preliminary and reviewed institutional bulletins into 1 canonical reviewed event', () => {
  // Preliminary comes strictly from QuakePa's own stations; Reviewed comes strictly from official institutes.
  const quakepaStationPrelim: SeismicEvent = {
    internalId: 'qp-live-1700001',
    externalId: 'qp-live-1700001',
    source: 'QuakePa Detección En Vivo',
    sourceCatalog: 'STA/LTA MiniSEED Multi-Estación',
    originTimeUtc: '2026-12-19T10:00:32.000Z', // +32s preliminary shift vs USGS
    receivedTimeUtc: '2026-12-19T10:00:55.000Z',
    latitude: 7.52,
    longitude: -80.42,
    depthKm: 15,
    magnitude: 4.5,
    magnitudeType: 'ML',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 4,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-19T10:00:55.000Z',
        source: 'QuakePa STA/LTA En Vivo (CU.BCIP, PA.BRU2, TC.DRK0)',
        latitude: 7.52,
        longitude: -80.42,
        depthKm: 15,
        magnitude: 4.5,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'Datos preliminares de estaciones QuakePa',
        classification: 'calculado',
      },
    ],
  };

  const gfzReviewed: SeismicEvent = {
    internalId: 'qp-gfz-2026abcd',
    externalId: 'gfz2026abcd',
    source: 'GEOFON',
    sourceCatalog: 'GFZ Potsdam',
    originTimeUtc: '2026-12-19T10:00:02.000Z',
    receivedTimeUtc: '2026-12-19T10:04:00.000Z',
    latitude: 7.42,
    longitude: -80.58,
    depthKm: 10,
    magnitude: 4.8,
    magnitudeType: 'Mw',
    region: 'Panama',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 20,
    revisions: [],
  };

  const usgsReviewed: SeismicEvent = {
    internalId: 'qp-usgs-us6000rev',
    externalId: 'us6000rev',
    source: 'USGS',
    sourceCatalog: 'USGS NEIC',
    originTimeUtc: '2026-12-19T10:00:00.000Z',
    receivedTimeUtc: '2026-12-19T10:08:00.000Z',
    latitude: 7.38,
    longitude: -80.50,
    depthKm: 10,
    magnitude: 5.0,
    magnitudeType: 'Mww',
    region: 'South of Panama',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    rawStatus: 'reviewed',
    classification: 'publicado_institucional',
    observationCount: 45,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-19T10:08:00.000Z',
        source: 'USGS NEIC',
        latitude: 7.38,
        longitude: -80.50,
        depthKm: 10,
        magnitude: 5.0,
        magnitudeType: 'Mww',
        status: 'Evento revisado por fuente institucional',
        notes: 'reviewed',
        classification: 'publicado_institucional',
      },
    ],
  };

  // Distinct reviewed aftershock from USGS later must remain separate!
  const usgsAftershock: SeismicEvent = {
    ...usgsReviewed,
    internalId: 'qp-usgs-us6000after',
    externalId: 'us6000after',
    originTimeUtc: '2026-12-19T10:01:45.000Z',
    magnitude: 3.8,
    magnitudeType: 'ML',
  };

  const consolidated = consolidateCatalogEvents([
    quakepaStationPrelim,
    gfzReviewed,
    usgsReviewed,
    usgsAftershock,
  ]);

  // Mainshock cluster (QuakePa prelim + GEOFON + USGS reviewed) collapses to 1 event; aftershock stays separate -> 2 total
  assert.equal(consolidated.length, 2);

  const mainWinner = consolidated.find((e) => e.internalId === 'qp-usgs-us6000rev');
  assert.ok(mainWinner, 'Reviewed USGS bulletin must win over QuakePa station prelim and GEOFON');
  assert.equal(mainWinner.status, 'Evento revisado por fuente institucional');
  assert.equal(mainWinner.magnitude, 5.0);
  assert.equal(mainWinner.possibleMatches?.length, 2);
  assert.equal(mainWinner.reconciledFromId, 'qp-live-1700001');
  assert.ok(mainWinner.supersededIds?.includes('qp-live-1700001'));
  assert.ok(mainWinner.supersededIds?.includes('qp-gfz-2026abcd'));
  assert.ok(
    mainWinner.revisions.some((r) => r.source.includes('QuakePa STA/LTA')),
    'Consolidated event must retain earlier QuakePa station preliminary revision'
  );
  assert.ok(
    consolidated.some((e) => e.internalId === 'qp-usgs-us6000after'),
    'Separate USGS aftershock must never be merged into USGS mainshock'
  );
});

test('filterCatalogByInstitutionalPrelimPolicy enforces strict mag > threshold while keeping reviewed and QuakePa station prelims', () => {
  const mk = (overrides: Partial<SeismicEvent>): SeismicEvent => ({
    internalId: 'id',
    externalId: 'ext',
    source: 'USGS',
    sourceCatalog: 'USGS',
    originTimeUtc: '2026-12-20T01:08:55.000Z',
    receivedTimeUtc: '2026-12-20T01:10:00.000Z',
    latitude: 7.4,
    longitude: -80.4,
    depthKm: 10,
    magnitude: 4.0,
    magnitudeType: 'ML',
    region: 'Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 10,
    revisions: [],
    ...overrides,
  });

  const quakepaOwnPrelim = mk({
    internalId: 'qp-live-1',
    source: 'QuakePa Detección En Vivo',
    magnitude: 2.9,
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
  });
  const usgsReviewedSmall = mk({
    internalId: 'qp-usgs-rev',
    magnitude: 3.1,
    status: 'Evento revisado por fuente institucional',
    rawStatus: 'reviewed',
    isInstitutionalPreliminary: false,
  });
  const usgsAutoAtBoundary = mk({
    internalId: 'qp-usgs-eq',
    magnitude: 4.5,
    rawStatus: 'automatic',
    isInstitutionalPreliminary: true,
  });
  const emscAutoBelow = mk({
    internalId: 'qp-emsc-low',
    source: 'EMSC',
    magnitude: 3.9,
    rawStatus: 'IGC/ae',
    isInstitutionalPreliminary: true,
  });
  const gfzPrelimAbove = mk({
    internalId: 'qp-gfz-48',
    source: 'GEOFON',
    magnitude: 4.8,
    rawStatus: 'prelim',
    isInstitutionalPreliminary: true,
  });

  const pool = [quakepaOwnPrelim, usgsReviewedSmall, usgsAutoAtBoundary, emscAutoBelow, gfzPrelimAbove];

  // Enabled with M > 4.5: keeps QuakePa own prelim, reviewed USGS, and M 4.8 GEOFON prelim (strictly > 4.5)
  const resActive = filterCatalogByInstitutionalPrelimPolicy(pool, { enabled: true, minMagnitude: 4.5 });
  assert.deepEqual(
    resActive.map((e) => e.internalId),
    ['qp-live-1', 'qp-usgs-rev', 'qp-gfz-48']
  );

  // Disabled: drops ALL institutional preliminaries (even M 4.8), preserves QuakePa own + reviewed
  const resDisabled = filterCatalogByInstitutionalPrelimPolicy(pool, { enabled: false, minMagnitude: 4.5 });
  assert.deepEqual(
    resDisabled.map((e) => e.internalId),
    ['qp-live-1', 'qp-usgs-rev']
  );
});

test('testSimulationEngine generates dynamic corrections from live station count and SNR without fixed 1-to-4 cap', () => {
  const mkSta = (
    code: string,
    lat: number,
    lon: number,
    availabilityStatus: SeismicStation['availabilityStatus'] = 'transmision_confirmada'
  ): SeismicStation => ({
    id: `PA.${code}`,
    network: 'PA',
    code,
    name: `Estación ${code}`,
    latitude: lat,
    longitude: lon,
    elevationM: 50,
    institution: 'Test',
    locality: 'Panamá',
    province: 'Chiriquí',
    startDate: null,
    endDate: null,
    channels: ['HHZ'],
    sensorType: 'Banda Ancha',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: availabilityStatus === 'transmision_confirmada',
    availabilityStatus,
    lifecycleCategory:
      availabilityStatus === 'transmision_confirmada'
        ? 'tiempo_real_confirmada'
        : 'metadatos_disponibles',
    lastCheckUtc: null,
    infoSource: 'Test',
    statusReason: 'Activa',
  });

  const stations: SeismicStation[] = [
    mkSta('DAV1', 8.43, -82.43), // ~1 km
    mkSta('BOQ2', 8.78, -82.44), // ~40 km
    mkSta('VOL3', 8.79, -82.65), // ~46 km
    mkSta('SAN4', 8.11, -80.98), // ~165 km
    mkSta('AZU5', 7.82, -80.38), // ~237 km
    mkSta('BCI6', 9.16, -79.84), // ~298 km
  ];

  const baseParams: TestSimulationParams = {
    latitude: 8.42,
    longitude: -82.45,
    magnitude: 5.4,
    magnitudeType: 'ML',
    depthKm: 14,
    originTimeUtc: '2026-12-20T02:00:00.000Z',
    stationCount: 6,
    stationDistribution: 'nacional',
    observationQuality: 'media',
    receptionDelaySec: 2,
    vpKmS: 5.8,
    vsKmS: 3.35,
    initialUncertaintyKm: 18,
    observationCount: 12,
    playbackSpeed: 1,
  };

  // Scenario 1: Weak M 2.0 quake -> < 3 stations exceed SNR -> 0 epicenters, 0 corrections
  const weakTl = buildRealisticSimulationTimeline(
    { ...baseParams, magnitude: 2.0, stationCount: 6 },
    stations,
    'SIM-WEAK'
  );
  assert.ok(
    weakTl.detectingArrivals.length < 3,
    `Expected <3 detecting stations for M 2.0, got ${weakTl.detectingArrivals.length}`
  );
  assert.ok(weakTl.steps.some((s) => s.kind === 'insufficient_cluster'));
  assert.ok(
    weakTl.steps.every((s) => s.event === null),
    'Weak quake without 3 stations must never fabricate an epicenter or corrections'
  );

  // Scenario 2: Minimal 3-station M 5.4 -> NO hardcoded 4 corrections (only S-amplitude + M>=4 review = 2 total)
  const threeStaTl = buildRealisticSimulationTimeline(
    { ...baseParams, magnitude: 5.4, stationCount: 3 },
    stations,
    'SIM-3STA'
  );
  assert.equal(threeStaTl.detectingArrivals.length, 3);
  const threeRelocSteps = threeStaTl.steps.filter((s) => s.kind === 'station_relocation');
  assert.equal(threeRelocSteps.length, 0, 'With only 3 stations, zero extra station relocations exist');
  const threeFinal = threeStaTl.steps[threeStaTl.steps.length - 1];
  assert.equal(
    threeFinal.event?.corrections?.length,
    2,
    '3-station M5.4 must have 1 S-amplitude correction + 1 M>=4.0 institutional review = 2 total, never 4'
  );

  // Scenario 3: M 3.4 moderate local quake across 6 stations -> distant stations stay silent, NO M>=4.0 review
  const localModTl = buildRealisticSimulationTimeline(
    { ...baseParams, magnitude: 3.4, stationCount: 6 },
    stations,
    'SIM-M34'
  );
  assert.ok(
    localModTl.silentStations.length >= 1,
    'Distant stations must fail SNR for local M 3.4 quake'
  );
  const noReviewStep = localModTl.steps.find((s) => s.kind === 'institutional_check');
  assert.ok(noReviewStep, 'Institutional check step should execute');
  assert.equal(noReviewStep.correctionAdded, false, 'M 3.4 < 4.0 must NOT fabricate an institutional review');

  // Scenario 4: Full 6-station M 5.4 -> displaced v1 without mag/MMI, S-update, dynamic relocations, M>=4.0 review
  const fullTl = buildRealisticSimulationTimeline(baseParams, stations, 'SIM-FULL');
  assert.equal(fullTl.detectingArrivals.length, 6);

  const triggerSteps = fullTl.steps.filter((s) => s.kind === 'station_trigger');
  assert.equal(triggerSteps.length, 3);
  assert.ok(triggerSteps.every((s) => s.event === null));

  const v1Step = fullTl.steps.find((s) => s.kind === 'cluster_v1')!;
  assert.ok(v1Step.event, 'v1 cluster must create preliminary event');
  assert.equal(v1Step.event.magnitude, null);
  assert.equal(v1Step.event.mmiMap, undefined);
  assert.equal(v1Step.event.corrections?.length ?? 0, 0);
  const v1DistErr = haversineKm(
    v1Step.event.latitude,
    v1Step.event.longitude,
    baseParams.latitude,
    baseParams.longitude
  );
  assert.ok(v1DistErr > 4 && v1DistErr < 65, `Expected realistic v1 error (4..65 km), got ${v1DistErr.toFixed(2)}`);

  const sAmpStep = fullTl.steps.find((s) => s.kind === 's_amplitude_correction')!;
  assert.ok(sAmpStep.event?.magnitude !== null, 'S-amplitude step must estimate first magnitude');
  assert.equal(sAmpStep.event?.mmiMap?.length, 13);
  const firstMmiVal = sAmpStep.event?.mmiMap?.[0]?.mmi ?? 0;

  const relocSteps = fullTl.steps.filter((s) => s.kind === 'station_relocation');
  assert.ok(
    relocSteps.length === 3,
    `Expected 3 dynamic station relocations for stations #4..#6, got ${relocSteps.length}`
  );
  const lastReloc = relocSteps[relocSteps.length - 1];
  const lastRelocErr = haversineKm(
    lastReloc.event!.latitude,
    lastReloc.event!.longitude,
    baseParams.latitude,
    baseParams.longitude
  );
  assert.ok(lastRelocErr < v1DistErr, 'Dynamic station relocations must reduce epicenter error');
  assert.ok(
    (lastReloc.solution?.uncertaintyKm ?? 99) < (v1Step.solution?.uncertaintyKm ?? 0),
    'Uncertainty must tighten with more stations'
  );
  assert.notEqual(
    lastReloc.event?.mmiMap?.[0]?.mmi,
    firstMmiVal,
    'MMI estimation must update dynamically alongside relocations & magnitude/depth corrections'
  );

  const instStep = fullTl.steps.find((s) => s.kind === 'institutional_check')!;
  assert.equal(instStep.correctionAdded, true);
  assert.equal(instStep.event?.status, 'Evento revisado por fuente institucional');
  assert.equal(instStep.event?.classification, 'publicado_institucional');
  assert.equal(instStep.event?.reconciledFromId, 'sim-SIM-FULL');
  assert.ok(instStep.event?.supersededIds?.includes('sim-SIM-FULL'));
  assert.equal(instStep.event?.possibleMatches?.length, 1);
  assert.ok(instStep.event?.possibleMatches?.[0]?.source.includes('QuakePa'));
  assert.equal(instStep.event?.magnitude, baseParams.magnitude);
  assert.equal(instStep.event?.depthKm, baseParams.depthKm);
  assert.equal(instStep.event?.corrections?.length, 5, '1 S-corr + 3 station relocs + 1 M>=4.0 consolidated review = 5 dynamic corrections');
  assert.equal(instStep.event?.isSimulated, true);
});

test('SeedLinkStreamParser separates ASCII handshake lines and reassembles split 520-byte MiniSEED frames', () => {
  // Build minimal valid 512-byte MiniSEED data record (encoding 3 = 32-bit int, big endian)
  const ms = Buffer.alloc(512);
  ms.write('000001D ', 0, 'ascii');
  ms.write('BCIP BHZ00CU', 8, 'ascii');
  // BTIME: 2026, day 354, 12:00:00.0000
  ms.writeUInt16BE(2026, 20);
  ms.writeUInt16BE(354, 22);
  ms[24] = 12;
  ms[25] = 0;
  ms[26] = 0;
  ms.writeUInt16BE(0, 28);
  ms.writeUInt16BE(4, 30); // 4 samples
  ms.writeInt16BE(20, 32); // 20 Hz
  ms.writeInt16BE(1, 34);
  ms.writeUInt16BE(64, 44); // data offset 64
  ms.writeUInt16BE(48, 46); // first blockette at 48
  // Blockette 1000 at byte 48: type=1000, next=0, encoding=3 (int32), wordOrder=1 (BE), recLen=9 (512)
  ms.writeUInt16BE(1000, 48);
  ms.writeUInt16BE(0, 50);
  ms[52] = 3;
  ms[53] = 1;
  ms[54] = 9;
  ms.writeInt32BE(120, 64);
  ms.writeInt32BE(-80, 68);
  ms.writeInt32BE(410, 72);
  ms.writeInt32BE(25, 76);

  const slHeader = Buffer.from('SL00002A', 'ascii');
  const fullStream = Buffer.concat([
    Buffer.from('SeedLink v4.0 (RingServer)\r\nOK\r\nOK\r\n', 'ascii'),
    slHeader,
    ms,
  ]);

  const parser = new SeedLinkStreamParser();
  // Feed split across arbitrary TCP chunk boundaries
  const f1 = parser.push(fullStream.subarray(0, 45));
  const f2 = parser.push(fullStream.subarray(45, 290));
  const f3 = parser.push(fullStream.subarray(290));

  const allFrames = [...f1, ...f2, ...f3];
  assert.equal(parser.handshakeLines.length, 3);
  assert.equal(parser.handshakeLines[1], 'OK');
  assert.equal(allFrames.length, 1);
  assert.equal(allFrames[0].kind, 'data');
  assert.equal(allFrames[0].sequenceHex, '00002A');

  const decoded = parseMiniSeedRecords(allFrames[0].miniSeedBytes);
  assert.ok(decoded !== null, 'Extracted SeedLink MiniSEED payload must decode cleanly');
  assert.equal(decoded.station, 'BCIP');
  assert.equal(decoded.network, 'CU');
  assert.equal(decoded.sampleCount, 4);
  assert.deepEqual(decoded.samples, [120, -80, 410, 25]);
});

test('notificationPolicy blocks stale/yesterday/simulated alerts and retains qp-live preliminary events across restarts', () => {
  const nowMs = new Date('2026-12-20T17:33:00.000Z').getTime(); // 12:33 PM Panama
  const seen = new Set<string>(['new-already-seen']);

  // Yesterday's earthquake must NEVER fire an alert when opening the app today
  assert.equal(
    shouldEmitEventNotification({
      eventTimestampUtc: '2026-12-19T18:00:00.000Z',
      dedupeKey: 'new-yesterday',
      persistedSeenKeys: seen,
      nowMs,
    }),
    false
  );

  // Simulated exercise must NEVER appear in operational notifications
  assert.equal(
    shouldEmitEventNotification({
      eventTimestampUtc: '2026-12-20T17:30:00.000Z',
      dedupeKey: 'new-sim',
      persistedSeenKeys: seen,
      nowMs,
      isSimulated: true,
    }),
    false
  );

  // Previously notified real event (e.g. saved in IndexedDB) must NEVER re-notify after reopening app
  assert.equal(
    shouldEmitEventNotification({
      eventTimestampUtc: '2026-12-20T17:27:00.000Z',
      dedupeKey: 'new-already-seen',
      persistedSeenKeys: seen,
      nowMs,
    }),
    false
  );

  // Fresh real event (<90 min old) unseen -> allowed
  assert.equal(
    shouldEmitEventNotification({
      eventTimestampUtc: '2026-12-20T17:27:04.000Z',
      dedupeKey: 'new-fresh-1',
      persistedSeenKeys: seen,
      nowMs,
    }),
    true
  );

  // Retained qp-live-* event from yesterday survives server restart when missing from server catalog
  const cachedLivePrelim: SeismicEvent = {
    internalId: 'qp-live-yesterday-48',
    externalId: 'qp-live-yesterday-48',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'SeedLink MiniSEED Continuo',
    originTimeUtc: '2026-12-19T20:10:00.000Z',
    receivedTimeUtc: '2026-12-19T20:10:25.000Z',
    latitude: 7.55,
    longitude: -80.45,
    depthKm: 12,
    magnitude: 5.0,
    magnitudeType: 'ML',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 5,
    revisions: [],
  };
  const unrelatedServerEvent: SeismicEvent = {
    ...cachedLivePrelim,
    internalId: 'qp-emsc-today',
    externalId: 'emsc-today',
    source: 'EMSC',
    originTimeUtc: '2026-12-20T10:00:30.000Z',
    latitude: 8.1,
    longitude: -82.9,
    magnitude: 4.3,
    classification: 'publicado_institucional',
  };

  const mergedKeep = mergeRetainedLivePreliminaryEvents(
    [unrelatedServerEvent],
    [cachedLivePrelim],
    nowMs
  );
  assert.equal(mergedKeep.length, 2, 'Unreconciled qp-live event must remain in catalog');
  assert.ok(mergedKeep.some((e) => e.internalId === 'qp-live-yesterday-48'));

  // Once official bulletin matches & supersedes it, local prelim is replaced cleanly
  const matchingOfficial: SeismicEvent = {
    ...cachedLivePrelim,
    internalId: 'qp-usgs-official',
    externalId: 'usgs-official',
    source: 'USGS',
    originTimeUtc: '2026-12-19T20:10:03.000Z',
    magnitude: 4.8,
    magnitudeType: 'Mww',
    classification: 'publicado_institucional',
    status: 'Evento revisado por fuente institucional',
    reconciledFromId: 'qp-live-yesterday-48',
  };
  const mergedSuperseded = mergeRetainedLivePreliminaryEvents(
    [matchingOfficial],
    [cachedLivePrelim],
    nowMs
  );
  assert.equal(mergedSuperseded.length, 1);
  assert.equal(mergedSuperseded[0].internalId, 'qp-usgs-official');
});

test('PersistentSeedLinkConsumer subscribes with location+channel, decodes MiniSEED packets continuously, and triggers STA/LTA', async () => {
  function makeMiniSeed512(startMs: number, samples: number[]): Buffer {
    const rec = Buffer.alloc(512);
    rec.write('000001D ', 0, 'ascii');
    rec.write('BCIP BHZ00CU', 8, 'ascii');
    const d = new Date(startMs);
    const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
    const doy = Math.floor((startMs - yearStart) / 86_400_000) + 1;
    rec.writeUInt16BE(d.getUTCFullYear(), 20);
    rec.writeUInt16BE(doy, 22);
    rec[24] = d.getUTCHours();
    rec[25] = d.getUTCMinutes();
    rec[26] = d.getUTCSeconds();
    rec.writeUInt16BE((d.getUTCMilliseconds() * 10) % 10000, 28);
    rec.writeUInt16BE(samples.length, 30);
    rec.writeInt16BE(20, 32); // 20 Hz
    rec.writeInt16BE(1, 34);
    rec.writeUInt16BE(64, 44);
    rec.writeUInt16BE(48, 46);
    rec.writeUInt16BE(1000, 48);
    rec.writeUInt16BE(0, 50);
    rec[52] = 3; // int32
    rec[53] = 1;
    rec[54] = 9; // 512 bytes
    for (let i = 0; i < samples.length && 64 + i * 4 + 4 <= 512; i++) {
      rec.writeInt32BE(samples[i], 64 + i * 4);
    }
    return rec;
  }

  let receivedCommands = '';
  const server = net.createServer((socket) => {
    socket.on('data', (chunk) => {
      receivedCommands += chunk.toString('ascii');
      if (receivedCommands.includes('END')) {
        socket.write('SeedLink v4.0\r\nOK\r\nOK\r\nOK\r\nOK\r\nOK\r\n');
        // Send 25s of calm background (20 Hz -> 500 samples in 5s/100-sample chunks) followed by sharp P+S impulse
        const baseMs = Date.now() - 28_000;
        for (let blk = 0; blk < 6; blk++) {
          const samples: number[] = [];
          for (let i = 0; i < 100; i++) {
            const idx = blk * 100 + i;
            if (idx >= 420 && idx < 450) {
              samples.push(Math.round(Math.sin(idx * 1.4) * 25000));
            } else if (idx >= 470 && idx < 510) {
              samples.push(Math.round(Math.sin(idx * 1.2) * 55000));
            } else {
              samples.push(((idx % 5) - 2) * 12);
            }
          }
          const slHdr = Buffer.from(`SL${String(blk + 1).padStart(6, '0')}`, 'ascii');
          socket.write(Buffer.concat([slHdr, makeMiniSeed512(baseMs + blk * 5_000, samples)]));
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as net.AddressInfo;

  let detectedCount = 0;
  let pickedP = false;
  let packetsProcessed = 0;

  const consumer = new PersistentSeedLinkConsumer({
    host: '127.0.0.1',
    port: addr.port,
    stations: [
      {
        network: 'CU',
        code: 'BCIP',
        location: '00',
        channel: 'BHZ',
        latitude: 9.1665,
        longitude: -79.8373,
        scaleCountsPerMs: 2.4478e9,
      },
    ],
    onBatchProcessed: (batch) => {
      packetsProcessed = batch.telemetry.packetsReceived;
      if (batch.detections.length > 0) detectedCount += batch.detections.length;
      if (batch.picks.some((p) => p.phaseType === 'P')) pickedP = true;
    },
    onTelemetryChanged: () => {},
  });

  consumer.start();
  await new Promise((r) => setTimeout(r, 700));
  consumer.stop();
  await new Promise<void>((resolve) => server.close(() => resolve()));

  assert.ok(receivedCommands.includes('STATION BCIP CU'), 'Must subscribe with station + network');
  assert.ok(receivedCommands.includes('SELECT 00BHZ.D'), 'Must include location code + channel in SELECT');
  assert.equal(packetsProcessed, 6);
  assert.ok(detectedCount >= 1, 'Continuous MiniSEED buffer must produce real STA/LTA detection');
  assert.equal(pickedP, true, 'Continuous MiniSEED buffer must extract automatic P pick');
});

test('applyEventCorrection updates magnitudeUncertainty and preserves previous revision versions', () => {
  const initial: SeismicEvent = {
    internalId: 'qp-live-test-unc',
    externalId: 'qp-live-test-unc',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'SeedLink MiniSEED Continuo',
    originTimeUtc: '2026-12-20T17:40:00.000Z',
    receivedTimeUtc: '2026-12-20T17:40:05.000Z',
    latitude: 8.6,
    longitude: -82.4,
    depthKm: 12,
    magnitude: 3.4,
    magnitudeType: 'ML',
    magnitudeUncertainty: 0.35,
    region: 'Chiriquí, Panamá',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 3,
    uncertaintyKm: 8.4,
    participatingStations: ['PA.BRU2', 'TC.DRK0', 'TC.PIRO'],
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-20T17:40:05.000Z',
        source: 'QuakePa STA/LTA Automático',
        latitude: 8.6,
        longitude: -82.4,
        depthKm: 12,
        magnitude: 3.4,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'v1 preliminar',
        classification: 'calculado',
      },
    ],
  };

  const { updatedEvent } = applyEventCorrection(initial, {
    sourceStationOrAgency: 'Arribo real CU.BCIP',
    newMagnitude: 3.7,
    newMagnitudeUncertainty: 0.18,
    newDepthKm: 14.5,
    newLatitude: 8.63,
    newLongitude: -82.37,
    newObservationCount: 5,
    newUncertaintyKm: 4.2,
    notes: 'Relocalización con 4 estaciones',
    timestampUtc: '2026-12-20T17:40:14.000Z',
  });

  assert.equal(updatedEvent.revisions.length, 2, 'Previous v1 revision must be preserved');
  assert.equal(updatedEvent.revisions[0].magnitude, 3.4);
  assert.equal(updatedEvent.revisions[1].magnitude, 3.7);
  assert.equal(updatedEvent.uncertaintyKm, 4.2);
  assert.equal(updatedEvent.magnitudeUncertainty, 0.18);
});

test('RaspberryShakeDatacastIngestor parses RSUDP 0.5s packets, infers 100 Hz, and triggers STA/LTA + P pick', () => {
  const nativeTuple = parseRaspberryShakeDatagram(
    "{'EHZ', 1734710400.000, -10, 12, -8, 15, 22}",
    'R0B80'
  );
  assert.ok(nativeTuple, 'Should parse native RSUDP tuple format');
  assert.equal(nativeTuple.station, 'R0B80');
  assert.equal(nativeTuple.channel, 'EHZ');
  assert.equal(nativeTuple.samples.length, 5);

  const detectionsSeen: DetectionResult[] = [];
  const picksSeen: PhasePick[] = [];

  const ingestor = new RaspberryShakeDatacastIngestor({
    udpPort: 0,
    onBatchProcessed: (batch) => {
      detectionsSeen.push(...batch.detections);
      picksSeen.push(...batch.picks);
    },
    onTelemetryChanged: () => {},
  });

  // Stream 30 seconds in 0.5-second packets (50 samples per packet @ 100 Hz)
  const baseSec = Date.now() / 1000 - 32;
  for (let p = 0; p < 60; p++) {
    const startSec = baseSec + p * 0.5;
    const samples: number[] = [];
    for (let i = 0; i < 50; i++) {
      const idx = p * 50 + i;
      if (idx >= 2200 && idx < 2450) {
        samples.push(Math.round(Math.sin(idx * 0.45) * 42000));
      } else {
        samples.push(((idx % 7) - 3) * 9);
      }
    }
    const pkt = parseRaspberryShakeDatagram(
      {
        network: 'AM',
        station: 'R0B80',
        channel: 'EHZ',
        timestampSec: startSec,
        samples,
      },
      'R0B80'
    );
    assert.ok(pkt);
    ingestor.ingestPacket(pkt, '127.0.0.1', 8800);
  }

  const telemetrySnap = ingestor.getTelemetrySnapshot();
  assert.equal(telemetrySnap.length, 1);
  assert.equal(telemetrySnap[0].packetsReceived, 60);
  assert.equal(telemetrySnap[0].sampleRateHz, 100);
  assert.equal(telemetrySnap[0].protocol, 'RS DataCast UDP/HTTP');
  assert.ok(
    detectionsSeen.some((d) => d.dataSource === 'Raspberry Shake DataCast'),
    'Must emit STA/LTA detection labeled Raspberry Shake DataCast'
  );
  assert.ok(picksSeen.some((p) => p.phaseType === 'P'), 'Must extract P phase pick from 0.5s stream');
});

function baseStation(network: string, code: string, latitude: number, longitude: number): SeismicStation {
  return {
    id: `${network}.${code}`,
    network,
    code,
    name: `${network}.${code}`,
    latitude,
    longitude,
    elevationM: 50,
    institution: network,
    locality: 'Panamá',
    province: 'Panamá',
    startDate: null,
    endDate: null,
    channels: ['HHZ', 'BHZ'],
    sensorType: 'Banda Ancha',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: true,
    availabilityStatus: 'transmision_confirmada',
    lifecycleCategory: 'tiempo_real_confirmada',
    lastCheckUtc: new Date().toISOString(),
    infoSource: 'Test',
    statusReason: 'Activa',
  };
}

test('sparse 3-station shallow crustal earthquake stays depth-stabilized (avoids 38.8-64.8 km blow-up) and warns on geometry gap', () => {
  const trueLat = 7.75;
  const trueLon = -80.45; // Azuero shallow crustal ~8 km
  const trueDepth = 8.0;
  const t0Ms = Date.UTC(2026, 11, 20, 14, 0, 0);

  const sparseStations: SeismicStation[] = [
    { ...baseStation('CU', 'BCIP', 9.1665, -79.8373), elevationM: 40 },
    { ...baseStation('PA', 'BRU2', 8.794, -82.6878), elevationM: 1200 },
    { ...baseStation('AM', 'R0B80', 8.973, -79.5228), elevationM: 20 },
  ];

  // Generate travel times using the Panama gradient model + slight realistic picking noise
  const picks: PhasePick[] = [];
  const pNoise = [0.22, -0.18, 0.25];
  const sNoise = [-0.35, 0.42, -0.3];
  sparseStations.forEach((sta, idx) => {
    const dKm = haversineKm(trueLat, trueLon, sta.latitude, sta.longitude);
    const tp = predictPanamaTravelTimeSec(dKm, trueDepth, 6.0, 3.47, 'P') + pNoise[idx];
    const ts = predictPanamaTravelTimeSec(dKm, trueDepth, 6.0, 3.47, 'S') + sNoise[idx];
    picks.push({
      id: `p-${sta.id}`,
      network: sta.network,
      station: sta.code,
      channel: 'BHZ',
      phaseType: 'P',
      arrivalTimeUtc: new Date(t0Ms + tp * 1000).toISOString(),
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.25,
      snr: 12,
      method: 'STA/LTA',
      isSimulated: false,
    });
    picks.push({
      id: `s-${sta.id}`,
      network: sta.network,
      station: sta.code,
      channel: 'BHZ',
      phaseType: 'S',
      arrivalTimeUtc: new Date(t0Ms + ts * 1000).toISOString(),
      quality: 'Emergente (e)',
      uncertaintySec: 0.45,
      snr: 8,
      method: 'STA/LTA',
      isSimulated: false,
    });
  });

  const sol = locateHypocenter(picks, sparseStations, 6.0, 3.47);
  assert.ok(sol, 'Sparse 3-station P+S solution should converge');
  assert.ok(sol.depthKm <= 22, `Expected shallow cortical depth <= 22 km, got ${sol.depthKm} km`);
  assert.ok(sol.depthKm >= 3, `Expected realistic cortical depth >= 3 km, got ${sol.depthKm} km`);
  assert.ok(sol.quality === 'C' || sol.quality === 'D', `3-station solution must not claim Calidad A/B, got ${sol.quality}`);
  assert.ok((sol.azimuthalGapDeg ?? 0) > 180, 'All stations lie north of Azuero so gap must exceed 180 deg');
  assert.ok(Boolean(sol.geometryWarning), 'Must emit azimuthal quadrant warning when southern quadrants lack coverage');
});

test('progressive relocation 3 -> 5 stations escapes drifted v1 seed (64.8 km / +0.4 deg) and converges tightly', () => {
  const trueLat = 8.45;
  const trueLon = -81.15;
  const trueDepth = 9.0;
  const t0Ms = Date.UTC(2026, 11, 20, 15, 0, 0);

  const network5: SeismicStation[] = [
    baseStation('PA', 'BRU2', 8.794, -82.6878),
    baseStation('CU', 'BCIP', 9.1665, -79.8373),
    baseStation('AM', 'R038E', 7.955, -80.4137),
    baseStation('AM', 'R012A', 8.1124, -80.9765),
    baseStation('AM', 'R128C', 9.3423, -82.2541),
  ];

  const picks: PhasePick[] = [];
  for (const sta of network5) {
    const dKm = haversineKm(trueLat, trueLon, sta.latitude, sta.longitude);
    const tp = predictPanamaTravelTimeSec(dKm, trueDepth, 6.0, 3.47, 'P');
    const ts = predictPanamaTravelTimeSec(dKm, trueDepth, 6.0, 3.47, 'S');
    picks.push(
      {
        id: `p-${sta.id}`,
        network: sta.network,
        station: sta.code,
        channel: 'HHZ',
        phaseType: 'P',
        arrivalTimeUtc: new Date(t0Ms + tp * 1000).toISOString(),
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        snr: 18,
        method: 'STA/LTA',
        isSimulated: false,
      },
      {
        id: `s-${sta.id}`,
        network: sta.network,
        station: sta.code,
        channel: 'HHZ',
        phaseType: 'S',
        arrivalTimeUtc: new Date(t0Ms + ts * 1000).toISOString(),
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.35,
        snr: 14,
        method: 'STA/LTA',
        isSimulated: false,
      }
    );
  }

  // Simulate a badly drifted v1 preliminary estimate
  const badV1 = {
    version: 1,
    timestampUtc: new Date(t0Ms + 25_000).toISOString(),
    originTimeUtc: new Date(t0Ms - 6_000).toISOString(),
    latitude: trueLat + 0.42,
    longitude: trueLon - 0.38,
    depthKm: 64.8,
    stationCount: 3,
    phaseCount: 6,
    velocityModel: 'Semiespacio',
    method: 'Preliminar',
    uncertaintyKm: 28,
    rmsSec: 0.9,
    quality: 'C' as const,
    status: 'Localización hipocentral preliminar' as const,
    classification: 'calculado' as const,
    incorporatedObservations: 6,
  };

  const reloc = locateHypocenter(picks, network5, 6.0, 3.47, badV1);
  assert.ok(reloc, 'Relocation must succeed');
  const horizErrKm = haversineKm(trueLat, trueLon, reloc.latitude, reloc.longitude);
  assert.ok(horizErrKm <= 5.0, `Expected relocated epicenter within 5 km, got ${horizErrKm.toFixed(2)} km`);
  assert.ok(Math.abs(reloc.depthKm - trueDepth) <= 5.0, `Expected shallow depth ~9 km, got ${reloc.depthKm} km`);
  assert.equal(reloc.version, 2);
});

test('overfit guard prevents Kualitas A or tiny formal error when 5 stations sit on one side with near-zero RMS', () => {
  const epiLat = 7.35;
  const epiLon = -80.9; // South offshore Azuero; all 5 stations lie far north (gap > 190 deg)
  const depth = 10;
  const t0Ms = Date.UTC(2026, 11, 20, 16, 0, 0);

  const oneSidedStations: SeismicStation[] = [
    baseStation('PA', 'BRU2', 8.794, -82.6878),
    baseStation('CU', 'BCIP', 9.1665, -79.8373),
    baseStation('AM', 'R0B80', 8.973, -79.5228),
    baseStation('AM', 'R0044', 8.7297, -82.4252),
    baseStation('AM', 'R0912', 9.3592, -79.9012),
  ];

  const picks: PhasePick[] = [];
  oneSidedStations.forEach((sta, idx) => {
    const dKm = haversineKm(epiLat, epiLon, sta.latitude, sta.longitude);
    const jitter = idx % 2 === 0 ? 0.008 : -0.008; // ultra-low RMS ~0.008s
    const tp = predictPanamaTravelTimeSec(dKm, depth, 6.0, 3.47, 'P') + jitter;
    const ts = predictPanamaTravelTimeSec(dKm, depth, 6.0, 3.47, 'S') - jitter;
    picks.push(
      {
        id: `p-${sta.id}`,
        network: sta.network,
        station: sta.code,
        channel: 'BHZ',
        phaseType: 'P',
        arrivalTimeUtc: new Date(t0Ms + tp * 1000).toISOString(),
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        snr: 15,
        method: 'STA/LTA',
        isSimulated: false,
      },
      {
        id: `s-${sta.id}`,
        network: sta.network,
        station: sta.code,
        channel: 'BHZ',
        phaseType: 'S',
        arrivalTimeUtc: new Date(t0Ms + ts * 1000).toISOString(),
        quality: 'Emergente (e)',
        uncertaintySec: 0.4,
        snr: 11,
        method: 'STA/LTA',
        isSimulated: false,
      }
    );
  });

  const cov = computeAzimuthalCoverage(epiLat, epiLon, oneSidedStations, depth);
  assert.ok(cov.azimuthalGapDeg > 190, `Expected gap > 190 deg, got ${cov.azimuthalGapDeg}`);
  assert.ok(cov.quadrantsCovered <= 2, `Expected <=2 quadrants covered, got ${cov.quadrantsCovered}`);

  const sol = locateHypocenter(picks, oneSidedStations, 6.0, 3.47);
  assert.ok(sol);
  assert.notEqual(sol.quality, 'A', 'One-sided network with >180 deg gap must NEVER be graded Calidad A');
  assert.ok(sol.uncertaintyKm >= 3.5, `Must prevent overfit tiny ±km error; got ±${sol.uncertaintyKm} km`);
  assert.ok(Boolean(sol.geometryWarning), 'Must explain missing azimuthal quadrants');
});

test('runStaLtaDetector S-wave anti-coda onset walks back to S onset instead of late coda peak', () => {
  const sr = 20;
  const totalSec = 36;
  const n = sr * totalSec;
  const samples = new Array<number>(n).fill(0);
  // Calm noise -> P arrival at 15.0s -> S sharp onset at 21.0s growing into coda peak at 24.5s
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const noise = ((i % 7) - 3) * 8;
    if (t >= 15.0 && t < 21.0) {
      samples[i] = noise + Math.round(Math.sin(i * 1.1) * 320);
    } else if (t >= 21.0 && t < 23.0) {
      samples[i] = noise + Math.round(Math.sin(i * 0.9) * 1400);
    } else if (t >= 23.0 && t < 26.0) {
      // Coda maximum occurs ~3.5s AFTER S onset
      const env = t < 24.5 ? 1400 + (t - 23.0) * 1600 : 3800 - (t - 24.5) * 1400;
      samples[i] = noise + Math.round(Math.sin(i * 0.7) * env);
    } else {
      samples[i] = noise;
    }
  }

  const startUtc = '2026-12-20T12:00:00.000Z';
  const startMs = new Date(startUtc).getTime();
  const { picks } = runStaLtaDetector(samples, sr, startUtc, 'PA', 'BRU2', 'HHZ', 'SeedLink RingServer');
  const pPick = picks.find((p) => p.phaseType === 'P');
  const sPick = picks.find((p) => p.phaseType === 'S');
  assert.ok(pPick, 'Should detect P arrival');
  assert.ok(sPick, 'Should detect S arrival');

  const pOffsetSec = (new Date(pPick.arrivalTimeUtc).getTime() - startMs) / 1000;
  const sOffsetSec = (new Date(sPick.arrivalTimeUtc).getTime() - startMs) / 1000;
  assert.ok(Math.abs(pOffsetSec - 15.0) <= 1.2, `P pick near 15.0s, got ${pOffsetSec.toFixed(2)}s`);
  assert.ok(
    sOffsetSec >= 20.4 && sOffsetSec <= 23.0,
    `S onset walk-back must pick near ~21.0s onset rather than 24.5s coda peak, got ${sOffsetSec.toFixed(2)}s`
  );
});

test('Panama national + maritime boundary accepts Panama & sovereign waters while rejecting Costa Rica and Colombia mainland', () => {
  const adm1 = JSON.parse(fs.readFileSync('src/data/panama-adm1.json', 'utf8')) as {
    features: GeoFeatureLike[];
  };

  // Accepted Panama territory & sovereign Pacific / Caribbean waters
  assert.equal(isWithinPanamaNationalAndMaritime(8.98, -79.52, adm1.features), true, 'Ciudad de Panamá');
  assert.equal(isWithinPanamaNationalAndMaritime(8.43, -82.43, adm1.features), true, 'David, Chiriquí');
  assert.equal(isWithinPanamaNationalAndMaritime(9.35, -82.25, adm1.features), true, 'Bocas del Toro / Isla Colón');
  assert.equal(isWithinPanamaNationalAndMaritime(7.45, -81.78, adm1.features), true, 'Isla Coiba');
  assert.equal(isWithinPanamaNationalAndMaritime(7.65, -79.4, adm1.features), true, 'Golfo de Panamá');
  assert.equal(isWithinPanamaNationalAndMaritime(7.85, -82.1, adm1.features), true, 'Golfo de Chiriquí');
  assert.equal(isWithinPanamaNationalAndMaritime(7.15, -80.85, adm1.features), true, 'Sur de Azuero (Pacífico Panamá)');
  assert.equal(isWithinPanamaNationalAndMaritime(9.85, -79.5, adm1.features), true, 'Mar Caribe (Panamá)');

  // Rejected Costa Rica & Colombia mainland + cross-border station locations
  assert.equal(isWithinPanamaNationalAndMaritime(9.2624, -83.2454, adm1.features), false, 'TC.DRK0 Costa Rica');
  assert.equal(isWithinPanamaNationalAndMaritime(8.4109, -83.3195, adm1.features), false, 'TC.PIRO Osa CR');
  assert.equal(isWithinPanamaNationalAndMaritime(10.0021, -84.1114, adm1.features), false, 'G.HDC Heredia CR');
  assert.equal(isWithinPanamaNationalAndMaritime(10.2908, -84.9525, adm1.features), false, 'II.JTS Las Juntas CR');
  assert.equal(isWithinPanamaNationalAndMaritime(8.8572, -76.3677, adm1.features), false, 'CM.LCBC Urabá Colombia');
  assert.equal(isWithinPanamaNationalAndMaritime(7.11, -77.76, adm1.features), false, 'Juradó Colombia');
  assert.equal(isWithinPanamaNationalAndMaritime(9.65, -82.85, adm1.features), false, 'Talamanca Costa Rica');
});

test('filterVisiblePanamaStations hides cross-border SeedLink stations while keeping Panama stations visible', () => {
  const mixed: SeismicStation[] = [
    baseStation('CU', 'BCIP', 9.1665, -79.8373),
    baseStation('PA', 'BRU2', 8.794, -82.6878),
    baseStation('AM', 'R0B80', 8.973, -79.5228),
    { ...baseStation('TC', 'DRK0', 9.2624, -83.2454), province: 'Frontera Panamá - Costa Rica', isExternalReference: true },
    { ...baseStation('TC', 'PIRO', 8.4109, -83.3195), province: 'Frontera Panamá - Costa Rica', isExternalReference: true },
    { ...baseStation('CM', 'LCBC', 8.8572, -76.3677), province: 'Frontera Panamá - Colombia', isExternalReference: true },
    { ...baseStation('G', 'HDC', 10.0021, -84.1114), province: 'Frontera Panamá - Costa Rica', isExternalReference: true },
    { ...baseStation('II', 'JTS', 10.2908, -84.9525), province: 'Frontera Panamá - Costa Rica', isExternalReference: true },
  ];

  const visible = filterVisiblePanamaStations(mixed);
  assert.deepEqual(
    visible.map((s) => s.id),
    ['CU.BCIP', 'PA.BRU2', 'AM.R0B80']
  );
  assert.equal(isExternalReferenceStation(mixed[3]), true);
  assert.equal(isExternalReferenceStation(mixed[0]), false);
});

// ============================================================================
// AUDITORÍA INTEGRAL QUAKEPA 1.0.1 — ESCENARIOS CONTROLADOS A–G
// ============================================================================

function buildAuditStationsNetwork(): SeismicStation[] {
  return [
    baseStation('PA', 'BRU2', 8.794, -82.6878),
    baseStation('CU', 'BCIP', 9.1665, -79.8373),
    baseStation('PA', 'PC2', 9.035, -79.521),
    baseStation('PA', 'AGU2', 8.239, -80.549),
    baseStation('PA', 'CHTR', 7.981, -80.422),
    baseStation('PA', 'SANT', 8.111, -81.031),
  ];
}

test('Escenario A: 1 sola estación registra detección pero NO forma clúster ni evento preliminar', async () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const stations = buildAuditStationsNetwork();
  const t0Ms = Date.UTC(2026, 11, 21, 10, 0, 0);

  const det: DetectionResult = {
    id: 'esc-a-det-1',
    station: 'BCIP',
    network: 'CU',
    channel: 'BHZ',
    detectedAtUtc: new Date(t0Ms + 8_000).toISOString(),
    method: 'STA/LTA',
    parameters: 'STA=0.8s, LTA=12s',
    staLtaRatio: 7.4,
    quality: 'Alta',
    dataSource: 'SeedLink RingServer',
  };
  const pick: PhasePick = {
    id: 'esc-a-p-1',
    network: 'CU',
    station: 'BCIP',
    channel: 'BHZ',
    phaseType: 'P',
    arrivalTimeUtc: new Date(t0Ms + 8_000).toISOString(),
    quality: 'Impulsiva (i)',
    uncertaintySec: 0.25,
    snr: 14,
    method: 'STA/LTA',
    isSimulated: false,
  };

  const res = await svc.evaluateLiveSignalBatch({
    stationId: 'CU.BCIP',
    detections: [det],
    picks: [pick],
    peakVelMs: 0.00012,
    nowMs: t0Ms + 10_000,
    stationsSnapshot: stations,
  });

  assert.equal(res.newDetections.length, 1, 'La estación detectora debe quedar registrada para parpadear');
  assert.equal(res.newPicks.length, 1);
  assert.equal(res.updatedEvents.length, 0, 'Con 1 estación no debe emitirse evento preliminar');
  assert.equal(res.liveEvents.length, 0);
});

test('Escenario B: 2 estaciones incoherentes NO forman evento; 3+ estaciones coherentes sí generan evento preliminar', async () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const stations = buildAuditStationsNetwork();
  const epiLat = 8.42;
  const epiLon = -80.92;
  const depthKm = 14;
  const vp = 5.8;
  const vs = 3.5;
  const t0Ms = Date.UTC(2026, 11, 21, 10, 10, 0);

  // Batch 1 & 2: only 2 stations (AGU2, CHTR) -> below minimum 3 stations
  for (let i = 0; i < 2; i++) {
    const sta = stations[3 + i];
    const dKm = haversineKm(epiLat, epiLon, sta.latitude, sta.longitude);
    const tp = predictPanamaTravelTimeSec(dKm, depthKm, vp, vs, 'P');
    const ts = predictPanamaTravelTimeSec(dKm, depthKm, vp, vs, 'S');
    const res = await svc.evaluateLiveSignalBatch({
      stationId: sta.id,
      detections: [
        {
          id: `b-det-${i}`,
          station: sta.code,
          network: sta.network,
          channel: 'HHZ',
          detectedAtUtc: new Date(t0Ms + tp * 1000).toISOString(),
          method: 'STA/LTA',
          parameters: 'STA=0.8s, LTA=12s',
          staLtaRatio: 6.5,
          quality: 'Alta',
          dataSource: 'SeedLink RingServer',
        },
      ],
      picks: [
        {
          id: `b-p-${i}`,
          network: sta.network,
          station: sta.code,
          channel: 'HHZ',
          phaseType: 'P',
          arrivalTimeUtc: new Date(t0Ms + tp * 1000).toISOString(),
          quality: 'Impulsiva (i)',
          uncertaintySec: 0.2,
          snr: 15,
          method: 'STA/LTA',
          isSimulated: false,
        },
        {
          id: `b-s-${i}`,
          network: sta.network,
          station: sta.code,
          channel: 'HHZ',
          phaseType: 'S',
          arrivalTimeUtc: new Date(t0Ms + ts * 1000).toISOString(),
          quality: 'Emergente (e)',
          uncertaintySec: 0.35,
          snr: 10,
          method: 'STA/LTA',
          isSimulated: false,
        },
      ],
      peakVelMs: 0.00025,
      nowMs: t0Ms + Math.round((ts + 2) * 1000),
      stationsSnapshot: stations,
    });
    assert.equal(res.updatedEvents.length, 0, `Estación #${i + 1} aún no debe disparar evento (<3 estaciones)`);
  }

  // Batch 3: 3rd coherent station (SANT) -> triggers preliminary cluster event
  const sta3 = stations[5];
  const dKm3 = haversineKm(epiLat, epiLon, sta3.latitude, sta3.longitude);
  const tp3 = predictPanamaTravelTimeSec(dKm3, depthKm, vp, vs, 'P');
  const ts3 = predictPanamaTravelTimeSec(dKm3, depthKm, vp, vs, 'S');
  const res3 = await svc.evaluateLiveSignalBatch({
    stationId: sta3.id,
    detections: [
      {
        id: 'b-det-3',
        station: sta3.code,
        network: sta3.network,
        channel: 'HHZ',
        detectedAtUtc: new Date(t0Ms + tp3 * 1000).toISOString(),
        method: 'STA/LTA',
        parameters: 'STA=0.8s, LTA=12s',
        staLtaRatio: 7.2,
        quality: 'Alta',
        dataSource: 'SeedLink RingServer',
      },
    ],
    picks: [
      {
        id: 'b-p-3',
        network: sta3.network,
        station: sta3.code,
        channel: 'HHZ',
        phaseType: 'P',
        arrivalTimeUtc: new Date(t0Ms + tp3 * 1000).toISOString(),
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        snr: 16,
        method: 'STA/LTA',
        isSimulated: false,
      },
      {
        id: 'b-s-3',
        network: sta3.network,
        station: sta3.code,
        channel: 'HHZ',
        phaseType: 'S',
        arrivalTimeUtc: new Date(t0Ms + ts3 * 1000).toISOString(),
        quality: 'Emergente (e)',
        uncertaintySec: 0.35,
        snr: 11,
        method: 'STA/LTA',
        isSimulated: false,
      },
    ],
    peakVelMs: 0.00028,
    nowMs: t0Ms + Math.round((ts3 + 2) * 1000),
    stationsSnapshot: stations,
  });

  assert.equal(res3.updatedEvents.length, 1);
  assert.equal(res3.updatedEvents[0].action, 'create');
  const created = res3.updatedEvents[0].event;
  assert.equal(created.classification, 'calculado');
  assert.equal(created.participatingStations?.length, 3);
  const errKm = haversineKm(epiLat, epiLon, created.latitude, created.longitude);
  assert.ok(errKm < 15, `Epicentro preliminar debe quedar cerca (<15 km), obtenido ${errKm.toFixed(1)} km`);
});

test('Escenario C: Secuencia sísmica real simulada con onda P + S regional post-destrigue, localización y magnitud ML', () => {
  const sr = 20;
  const totalSec = 55;
  const n = sr * totalSec;
  const samples = new Array<number>(n).fill(0);

  // Quiet background -> clear P at 16s decaying by 22s -> quiet coda -> regional S packet at 34s (S-P = 18s)
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const noise = ((i * 13) % 11 - 5) * 6;
    if (t >= 16.0 && t < 20.5) {
      const env = Math.exp(-0.55 * (t - 16.0));
      samples[i] = noise + Math.round(Math.sin(i * 1.15) * 1200 * env);
    } else if (t >= 34.0 && t < 44.0) {
      const env = Math.exp(-0.28 * (t - 34.0));
      samples[i] = noise + Math.round(Math.sin(i * 0.72) * 2900 * env);
    } else {
      samples[i] = noise;
    }
  }

  const startUtc = '2026-12-21T11:00:00.000Z';
  const startMs = new Date(startUtc).getTime();
  const res = runStaLtaDetector(samples, sr, startUtc, 'PA', 'CHTR', 'HHZ', 'SeedLink RingServer');
  const pPick = res.picks.find((p) => p.phaseType === 'P');
  const sPick = res.picks.find((p) => p.phaseType === 'S');
  assert.ok(pPick, 'Debe picar onda P en sismo regional');
  assert.ok(sPick, 'Debe picar onda S regional post-destrigue (~18s después de P)');

  const pOff = (new Date(pPick.arrivalTimeUtc).getTime() - startMs) / 1000;
  const sOff = (new Date(sPick.arrivalTimeUtc).getTime() - startMs) / 1000;
  assert.ok(Math.abs(pOff - 16.0) <= 1.2, `Onda P esperada ~16s, obtenida ${pOff.toFixed(2)}s`);
  assert.ok(sOff >= 33.2 && sOff <= 36.2, `Onda S regional esperada ~34s, obtenida ${sOff.toFixed(2)}s`);

  const mag = estimateMagnitude(
    [
      { station: 'PA.CHTR', distanceKm: 130, woodAndersonMm: 14 },
      { station: 'PA.AGU2', distanceKm: 145, woodAndersonMm: 11 },
      { station: 'CU.BCIP', distanceKm: 170, woodAndersonMm: 8.5 },
    ],
    'ML',
    false
  );
  assert.ok(mag.magnitude !== null && mag.magnitude >= 3.5 && mag.magnitude <= 5.0, `ML esperado razonable, obtenido ${mag.magnitude}`);
});

test('Escenario D: Relocalización progresiva con >2 correcciones reales consecutivas (N°1, N°2, N°3+)', async () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const stations = buildAuditStationsNetwork();
  const epiLat = 8.55;
  const epiLon = -80.75;
  const depthKm = 18;
  const vp = 5.8;
  const vs = 3.5;
  const t0Ms = Date.UTC(2026, 11, 21, 12, 0, 0);

  const sendStation = async (sta: SeismicStation, idx: number, includeS: boolean, offsetSec: number) => {
    const dKm = haversineKm(epiLat, epiLon, sta.latitude, sta.longitude);
    const tp = predictPanamaTravelTimeSec(dKm, depthKm, vp, vs, 'P') + offsetSec;
    const ts = predictPanamaTravelTimeSec(dKm, depthKm, vp, vs, 'S') + offsetSec;
    const picks: PhasePick[] = [
      {
        id: `d-p-${idx}`,
        network: sta.network,
        station: sta.code,
        channel: 'HHZ',
        phaseType: 'P',
        arrivalTimeUtc: new Date(t0Ms + tp * 1000).toISOString(),
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        snr: 14,
        method: 'STA/LTA',
        isSimulated: false,
      },
    ];
    if (includeS) {
      picks.push({
        id: `d-s-${idx}`,
        network: sta.network,
        station: sta.code,
        channel: 'HHZ',
        phaseType: 'S',
        arrivalTimeUtc: new Date(t0Ms + ts * 1000).toISOString(),
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.3,
        snr: 13,
        method: 'STA/LTA',
        isSimulated: false,
      });
    }
    return svc.evaluateLiveSignalBatch({
      stationId: sta.id,
      detections: [
        {
          id: `d-det-${idx}`,
          station: sta.code,
          network: sta.network,
          channel: 'HHZ',
          detectedAtUtc: new Date(t0Ms + tp * 1000).toISOString(),
          method: 'STA/LTA',
          parameters: 'STA=0.8s, LTA=12s',
          staLtaRatio: 7.5,
          quality: 'Alta',
          dataSource: 'SeedLink RingServer',
        },
      ],
      picks,
      peakVelMs: 0.00018 * (1 + idx * 0.25),
      nowMs: t0Ms + Math.round((ts + 3) * 1000),
      stationsSnapshot: stations,
    });
  };

  // Estaciones 1, 2, 3 (sin S primero + sesgo ligero para permitir refinamiento real sucesivo) -> Evento preliminar
  await sendStation(stations[2], 1, false, 0.25);
  await sendStation(stations[3], 2, false, -0.2);
  const createRes = await sendStation(stations[4], 3, true, 0.15);
  assert.equal(createRes.updatedEvents.length, 1);
  assert.equal(createRes.updatedEvents[0].action, 'create');

  // Estación 4 -> Corrección N°1
  const corr1 = await sendStation(stations[1], 4, true, 0);
  assert.equal(corr1.updatedEvents[0]?.action, 'update');
  // Estación 5 -> Corrección N°2
  const corr2 = await sendStation(stations[5], 5, true, 0);
  assert.equal(corr2.updatedEvents[0]?.action, 'update');
  // Estación 6 -> Corrección N°3
  const corr3 = await sendStation(stations[0], 6, true, 0);
  assert.equal(corr3.updatedEvents[0]?.action, 'update');

  const finalEv = corr3.updatedEvents[0].event;
  assert.ok((finalEv.corrections?.length ?? 0) >= 3, `Esperadas >=3 relocalizaciones, obtenidas ${finalEv.corrections?.length}`);
  assert.equal(finalEv.corrections?.[0].correctionNumber, 1);
  assert.equal(finalEv.corrections?.[1].correctionNumber, 2);
  assert.equal(finalEv.corrections?.[2].correctionNumber, 3);
  assert.equal(finalEv.participatingStations?.length, 6);
});

test('Escenario E: Glitches eléctricos de 1-2 muestras y picks duplicados o incoherentes son rechazados', async () => {
  // 1) Glitch eléctrico de 2 muestras en forma de onda limpia
  const sr = 20;
  const samples = new Array<number>(sr * 30).fill(0).map((_, i) => ((i % 5) - 2) * 8);
  samples[sr * 15] = 18000;
  samples[sr * 15 + 1] = -16000;
  const glitchRes = runStaLtaDetector(
    samples,
    sr,
    '2026-12-21T13:00:00.000Z',
    'PA',
    'BRU2',
    'HHZ',
    'SeedLink RingServer'
  );
  assert.equal(glitchRes.detections.length, 0, 'Glitch impulsivo de 2 muestras no debe disparar detección STA/LTA');

  // 2) Picks duplicados exactos (mismo bucket de segundo) se descartan en backend y picks separados >180s no se asocian
  const svc = new SeismicBackendService({ persistToDisk: false });
  const stations = buildAuditStationsNetwork();
  const baseMs = Date.UTC(2026, 11, 21, 13, 5, 0);

  const dupPick: PhasePick = {
    id: 'e-dup-1',
    network: 'PA',
    station: 'BRU2',
    channel: 'HHZ',
    phaseType: 'P',
    arrivalTimeUtc: new Date(baseMs).toISOString(),
    quality: 'Impulsiva (i)',
    uncertaintySec: 0.2,
    snr: 9,
    method: 'STA/LTA',
    isSimulated: false,
  };
  const r1 = await svc.evaluateLiveSignalBatch({
    stationId: 'PA.BRU2',
    detections: [],
    picks: [dupPick],
    nowMs: baseMs + 1000,
    stationsSnapshot: stations,
  });
  const r2 = await svc.evaluateLiveSignalBatch({
    stationId: 'PA.BRU2',
    detections: [],
    picks: [{ ...dupPick, id: 'e-dup-2' }],
    nowMs: baseMs + 2000,
    stationsSnapshot: stations,
  });
  assert.equal(r1.newPicks.length, 1);
  assert.equal(r2.newPicks.length, 0, 'Pick duplicado en la misma ventana debe ignorarse');
});

test('Escenario F: Retraso o corte del flujo en estaciones transiciona estados sin inventar disponibilidad en vivo', () => {
  const batches: unknown[] = [];
  const ingestor = new RaspberryShakeDatacastIngestor({
    udpPort: 0,
    onBatchProcessed: (b) => batches.push(b),
    onTelemetryChanged: () => {},
  });

  // Paquete con timestamp envejecido 65 segundos -> debe clasificarse como 'datos_retrasados', NO 'conectada'
  const delayedPacket = {
    network: 'AM',
    station: 'R0B80',
    location: '00',
    channel: 'EHZ',
    startTimeMs: Date.now() - 65_000,
    sampleRateHz: 100,
    samples: new Array(100).fill(50),
  };
  const res = ingestor.ingestPacket(delayedPacket, '127.0.0.1', 8800);
  assert.ok(res);
  assert.equal(res.telemetry.state, 'datos_retrasados');
  assert.ok((res.telemetry.latencySec ?? 0) >= 60);
});

test('Escenario G: Compuerta de calidad estricta rechaza mala geometría/RMS y Modo Test permanece 100% aislado', async () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const stations = buildAuditStationsNetwork();
  const baseMs = Date.UTC(2026, 11, 21, 14, 0, 0);

  // Picks incompatibles causalmente (deltas de 25s entre estaciones cercanas de Panamá sin consistencia física)
  const incoherent = [
    { sta: stations[0], sec: 0 },
    { sta: stations[1], sec: 28 },
    { sta: stations[3], sec: 58 },
  ];
  for (let i = 0; i < incoherent.length; i++) {
    const { sta, sec } = incoherent[i];
    const r = await svc.evaluateLiveSignalBatch({
      stationId: sta.id,
      detections: [],
      picks: [
        {
          id: `g-bad-${i}`,
          network: sta.network,
          station: sta.code,
          channel: 'HHZ',
          phaseType: 'P',
          arrivalTimeUtc: new Date(baseMs + sec * 1000).toISOString(),
          quality: 'Emergente (e)',
          uncertaintySec: 0.4,
          snr: 6,
          method: 'STA/LTA',
          isSimulated: false,
        },
      ],
      nowMs: baseMs + (sec + 5) * 1000,
      stationsSnapshot: stations,
    });
    assert.equal(r.updatedEvents.length, 0, 'Picks físicamente incoherentes no deben forzar evento');
  }
  assert.equal(svc.rebuildCatalogNow().some((e) => e.source.includes('QuakePa SeedLink')), false);

  // Aislamiento estricto de Modo Test (nunca genera notificaciones reales ni se mezcla en catálogo)
  const simParams: TestSimulationParams = {
    magnitude: 5.4,
    magnitudeType: 'ML',
    depthKm: 15,
    latitude: 7.75,
    longitude: -80.4,
    originTimeUtc: new Date(baseMs).toISOString(),
    stationCount: 6,
    stationDistribution: 'nacional',
    observationQuality: 'alta',
    receptionDelaySec: 0,
    vpKmS: 5.8,
    vsKmS: 3.5,
    initialUncertaintyKm: 12,
    observationCount: 12,
    playbackSpeed: 1,
  };
  const timeline = buildRealisticSimulationTimeline(simParams, stations, 'SIM-AUDIT-G');
  const simEvents = timeline.steps
    .map((st) => st.event)
    .filter((ev): ev is SeismicEvent => ev !== null);
  assert.ok(simEvents.length >= 1, 'La simulación debe generar al menos un evento simulado');
  for (const simEv of simEvents) {
    assert.equal(simEv.isSimulated, true);
    assert.equal(
      shouldEmitEventNotification({
        eventTimestampUtc: simEv.originTimeUtc,
        dedupeKey: simEv.internalId,
        persistedSeenKeys: new Set(),
        nowMs: baseMs + 5000,
        isSimulated: simEv.isSimulated,
      }),
      false,
      'Eventos simulados jamás disparan notificación en vivo ni contaminan el flujo real'
    );
  }
});

// =========================================================================
// QUAKEPA 1.0.2: PRUEBAS OBLIGATORIAS A - H DE HISTORIAL GEOGRÁFICO DE RELOCALIZACIONES
// =========================================================================

function makeBaselineEventForRelocTest(overrides?: Partial<SeismicEvent>): SeismicEvent {
  const originIso = '2026-12-21T15:00:00.000Z';
  const base: SeismicEvent = {
    internalId: 'qp-reloc-test-1',
    externalId: 'qp-reloc-test-1',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'SeedLink MiniSEED Continuo',
    originTimeUtc: originIso,
    receivedTimeUtc: '2026-12-21T15:00:08.000Z',
    latitude: 8.42,
    longitude: -82.55,
    depthKm: 14,
    magnitude: 3.9,
    magnitudeType: 'ML',
    region: 'Chiriquí, Panamá',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 5,
    uncertaintyKm: 8.5,
    rmsSec: 0.35,
    quality: 'B',
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-21T15:00:08.000Z',
        source: 'QuakePa STA/LTA Automático',
        latitude: 8.42,
        longitude: -82.55,
        depthKm: 14,
        magnitude: 3.9,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'Solución preliminar inicial v1',
        classification: 'calculado',
      },
    ],
    corrections: [],
    ...overrides,
  };
  return base;
}

test('QUAKEPA 1.0.2 Prueba A y B: Evento inicial sin círculos grises y primera relocalización genera círculo 1 exacto', () => {
  const ev0 = makeBaselineEventForRelocTest();
  // Prueba A: evento inicial sin relocalizaciones -> 0 círculos grises, solo epicentro actual
  assert.equal(getRenderablePreviousRelocations(ev0).length, 0);

  // Prueba B: primera relocalización geográfica válida (>= 0.15 km)
  const { updatedEvent: ev1 } = applyEventCorrection(ev0, {
    sourceStationOrAgency: 'Arribo S + CHIRI',
    newLatitude: 8.51,
    newLongitude: -82.46,
    newDepthKm: 12.5,
    newMagnitude: 4.1,
    newQuality: 'A',
    newRmsSec: 0.28,
    newUncertaintyKm: 4.2,
    timestampUtc: '2026-12-21T15:00:22.000Z',
  });

  const circles1 = getRenderablePreviousRelocations(ev1);
  assert.equal(circles1.length, 1);
  assert.equal(circles1[0].relocationNumber, 1);
  assert.equal(circles1[0].latitude, 8.42);
  assert.equal(circles1[0].longitude, -82.55);
  assert.equal(circles1[0].validationState, 'valida');
  assert.equal(circles1[0].solutionId, 'qp-reloc-test-1:rev-1');
  assert.equal(circles1[0].nextSolutionId, 'qp-reloc-test-1:rev-2');
  // El epicentro actual conserva su nueva posición geográfica
  assert.equal(ev1.latitude, 8.51);
  assert.equal(ev1.longitude, -82.46);
});

test('QUAKEPA 1.0.2 Prueba C: Tres relocalizaciones geográficas válidas conservan posiciones exactas 1, 2, 3 y epicentro actual separado', () => {
  let ev = makeBaselineEventForRelocTest({
    latitude: 8.10,
    longitude: -81.90,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-21T15:00:05.000Z',
        source: 'Cluster v1',
        latitude: 8.10,
        longitude: -81.90,
        depthKm: 18,
        magnitude: 3.8,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'v1',
        classification: 'calculado',
      },
    ],
  });

  ev = applyEventCorrection(ev, {
    sourceStationOrAgency: 'Estación +DRK0',
    newLatitude: 8.20,
    newLongitude: -81.82,
    newDepthKm: 16,
    newMagnitude: 4.0,
    timestampUtc: '2026-12-21T15:00:18.000Z',
  }).updatedEvent;

  ev = applyEventCorrection(ev, {
    sourceStationOrAgency: 'Estación +BCIP',
    newLatitude: 8.28,
    newLongitude: -81.74,
    newDepthKm: 14.5,
    newMagnitude: 4.2,
    timestampUtc: '2026-12-21T15:00:34.000Z',
  }).updatedEvent;

  ev = applyEventCorrection(ev, {
    sourceStationOrAgency: 'Red Nacional +IGNT',
    newLatitude: 8.35,
    newLongitude: -81.66,
    newDepthKm: 13.0,
    newMagnitude: 4.3,
    timestampUtc: '2026-12-21T15:00:52.000Z',
  }).updatedEvent;

  const circles = getRenderablePreviousRelocations(ev);
  assert.equal(circles.length, 3);
  assert.deepEqual(
    circles.map((c) => c.relocationNumber),
    [1, 2, 3]
  );
  assert.deepEqual(
    circles.map((c) => [c.latitude, c.longitude]),
    [
      [8.10, -81.90],
      [8.20, -81.82],
      [8.28, -81.74],
    ]
  );
  // El epicentro actual queda intacto en la cuarta coordenada
  assert.equal(ev.latitude, 8.35);
  assert.equal(ev.longitude, -81.66);
  for (const c of circles) {
    assert.ok(haversineKm(c.latitude, c.longitude, ev.latitude, ev.longitude) >= 0.15);
  }
});

test('QUAKEPA 1.0.2 Prueba D y E: Cambio exclusivo de magnitud o profundidad NO crea círculos grises históricos', () => {
  const ev0 = makeBaselineEventForRelocTest();

  // Prueba D: Cambio exclusivo de magnitud con mismas coordenadas
  const { updatedEvent: afterMagOnly } = applyEventCorrection(ev0, {
    sourceStationOrAgency: 'Refinamiento ML onda S',
    newLatitude: ev0.latitude,
    newLongitude: ev0.longitude,
    newMagnitude: 4.4,
    timestampUtc: '2026-12-21T15:00:25.000Z',
  });
  assert.equal(afterMagOnly.magnitude, 4.4);
  assert.equal(getRenderablePreviousRelocations(afterMagOnly).length, 0);

  // Prueba E: Cambio exclusivo de profundidad con mismas coordenadas (y desplazamiento sub-umbral < 0.15 km)
  const { updatedEvent: afterDepthOnly } = applyEventCorrection(afterMagOnly, {
    sourceStationOrAgency: 'Ajuste profundidad pP',
    newLatitude: ev0.latitude + 0.0005, // ~0.055 km < 0.15 km
    newLongitude: ev0.longitude,
    newDepthKm: 24.5,
    timestampUtc: '2026-12-21T15:00:40.000Z',
  });
  assert.equal(afterDepthOnly.depthKm, 24.5);
  assert.equal(getRenderablePreviousRelocations(afterDepthOnly).length, 0);
});

test('QUAKEPA 1.0.2 Prueba F: Solución candidata descartada NO consume número ni dibuja círculo gris ni mueve el epicentro', () => {
  const ev0 = makeBaselineEventForRelocTest();

  // 1) Relocalización válida -> crea círculo 1 en (8.42, -82.55), nuevo epicentro (8.52, -82.45)
  const ev1 = applyEventCorrection(ev0, {
    sourceStationOrAgency: 'Cluster 5 est.',
    newLatitude: 8.52,
    newLongitude: -82.45,
    newQuality: 'A',
    newRmsSec: 0.25,
    newUncertaintyKm: 4.0,
    timestampUtc: '2026-12-21T15:00:20.000Z',
  }).updatedEvent;

  // 2) Solución candidata descartada por RMS excesivo (> 1.25 s) o calidad Insuficiente
  const evAfterDiscard = applyEventCorrection(ev1, {
    sourceStationOrAgency: 'Picks ruidosos',
    newLatitude: 9.25,
    newLongitude: -80.10,
    newQuality: 'Insuficiente',
    newRmsSec: 2.35,
    newUncertaintyKm: 65,
    timestampUtc: '2026-12-21T15:00:35.000Z',
  }).updatedEvent;

  assert.equal(evAfterDiscard.latitude, 8.52);
  assert.equal(evAfterDiscard.longitude, -82.45);
  const discardedRecords = (evAfterDiscard.relocationHistory || []).filter(
    (r) => r.validationState === 'descartada'
  );
  assert.equal(discardedRecords.length, 1);
  assert.equal(discardedRecords[0].relocationNumber, null);
  assert.equal(getRenderablePreviousRelocations(evAfterDiscard).length, 1);

  // 3) Siguiente relocalización válida posterior -> debe recibir número 2 (NO 3)
  const ev2 = applyEventCorrection(evAfterDiscard, {
    sourceStationOrAgency: 'Cluster consolidado 7 est.',
    newLatitude: 8.61,
    newLongitude: -82.38,
    newQuality: 'A',
    newRmsSec: 0.22,
    newUncertaintyKm: 3.1,
    timestampUtc: '2026-12-21T15:00:50.000Z',
  }).updatedEvent;

  const visibleCircles = getRenderablePreviousRelocations(ev2);
  assert.deepEqual(
    visibleCircles.map((c) => c.relocationNumber),
    [1, 2]
  );
  assert.deepEqual(
    visibleCircles.map((c) => [c.latitude, c.longitude]),
    [
      [8.42, -82.55],
      [8.52, -82.45],
    ]
  );
});

test('QUAKEPA 1.0.2 Prueba G: Persistencia íntegra tras recarga de cliente y reinicio real del servidor en disco', async () => {
  const tempCache = `/tmp/quakepa-reloc-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`;
  try {
    let ev = makeBaselineEventForRelocTest({
      internalId: 'usgs-test-persist-g',
      externalId: 'test-persist-g',
      originTimeUtc: new Date(Date.now() - 120_000).toISOString(),
    });
    ev = applyEventCorrection(ev, {
      sourceStationOrAgency: 'Rev 2',
      newLatitude: 8.49,
      newLongitude: -82.48,
      timestampUtc: '2026-12-21T15:00:20.000Z',
    }).updatedEvent;
    ev = applyEventCorrection(ev, {
      sourceStationOrAgency: 'Rev 3',
      newLatitude: 8.56,
      newLongitude: -82.40,
      timestampUtc: '2026-12-21T15:00:40.000Z',
    }).updatedEvent;
    ev = applyEventCorrection(ev, {
      sourceStationOrAgency: 'Rev 4',
      newLatitude: 8.63,
      newLongitude: -82.32,
      timestampUtc: '2026-12-21T15:01:00.000Z',
    }).updatedEvent;

    // 1) Simular persistencia y rehidratación de cliente cuando un refresco entrante trae el evento sin historial
    const incomingStripped: SeismicEvent = {
      ...ev,
      relocationHistory: undefined,
    };
    const persistedById = {
      [ev.internalId]: ev.relocationHistory || [],
    };
    const rehydratedClient = preserveRelocationHistoryOnEvents([incomingStripped], [], persistedById);
    const clientCircles = getRenderablePreviousRelocations(rehydratedClient[0]);
    assert.deepEqual(
      clientCircles.map((c) => c.relocationNumber),
      [1, 2, 3]
    );

    // 2) Simular guardado y reinicio completo del servicio backend en disco usando cacheFilePath aislado
    const svc1 = new SeismicBackendService({ persistToDisk: true, cacheFilePath: tempCache });
    (svc1 as unknown as { eventHistoryMap: Map<string, SeismicEvent>; savePersistedLiveState: () => void }).eventHistoryMap.set(ev.internalId, ev);
    (svc1 as unknown as { savePersistedLiveState: () => void }).savePersistedLiveState();
    assert.equal(fs.existsSync(tempCache), true);

    const svc2 = new SeismicBackendService({ persistToDisk: true, cacheFilePath: tempCache });
    const restoredMap = (svc2 as unknown as { eventHistoryMap: Map<string, SeismicEvent> }).eventHistoryMap;
    const restoredEv = restoredMap.get(ev.internalId);
    assert.ok(restoredEv, 'El snapshot de historial debe recuperarse tras reiniciar SeismicBackendService');
    assert.deepEqual(
      getRenderablePreviousRelocations(restoredEv).map((c) => c.relocationNumber),
      [1, 2, 3]
    );
  } finally {
    if (fs.existsSync(tempCache)) {
      fs.unlinkSync(tempCache);
    }
  }
});

test('QUAKEPA 1.0.2 Prueba H: Correcciones concurrentes/desordenadas, deduplicación, continuación 4-5 y aislamiento de simulación', () => {
  const ev0 = makeBaselineEventForRelocTest();
  // Llamada repetida / concurrente sobre la misma transición -> no duplica número
  const eval1 = evaluateRelocationTransition(ev0, {
    nextLatitude: 8.50,
    nextLongitude: -82.47,
    nextSolutionId: 'qp-reloc-test-1:rev-2',
    timestampUtc: '2026-12-21T15:00:20.000Z',
    source: 'Red Nacional',
    quality: 'B',
    rmsSec: 0.3,
    uncertaintyKm: 5,
  });
  const evWithH1: SeismicEvent = {
    ...ev0,
    relocationHistory: eval1.updatedHistory,
  };
  const evalDupSameTransition = evaluateRelocationTransition(evWithH1, {
    nextLatitude: 8.50,
    nextLongitude: -82.47,
    nextSolutionId: 'qp-reloc-test-1:rev-2',
    timestampUtc: '2026-12-21T15:00:20.500Z',
    source: 'Red Nacional',
    quality: 'B',
    rmsSec: 0.3,
    uncertaintyKm: 5,
  });
  assert.equal(evalDupSameTransition.acceptedGeographicRelocation, false);
  assert.equal(
    evalDupSameTransition.updatedHistory.filter((r) => r.validationState === 'valida').length,
    1
  );

  // Fusión desordenada de registros cronológicos (t3 llega antes que t1, más duplicado exacto) -> orden 1, 2, 3, 4, 5 intacto
  const outOfOrderMerged = mergeRelocationHistories([
    {
      relocationNumber: 3,
      latitude: 8.60,
      longitude: -82.36,
      timestampUtc: '2026-12-21T15:00:40.000Z',
      magnitude: 4.1,
      magnitudeType: 'ML',
      depthKm: 13,
      solutionId: 's3',
      validationState: 'valida',
      nextSolutionId: 's4',
    },
    {
      relocationNumber: 1,
      latitude: 8.42,
      longitude: -82.55,
      timestampUtc: '2026-12-21T15:00:10.000Z',
      magnitude: 3.9,
      magnitudeType: 'ML',
      depthKm: 14,
      solutionId: 's1',
      validationState: 'valida',
      nextSolutionId: 's2',
    },
    {
      relocationNumber: 2,
      latitude: 8.51,
      longitude: -82.45,
      timestampUtc: '2026-12-21T15:00:25.000Z',
      magnitude: 4.0,
      magnitudeType: 'ML',
      depthKm: 13.5,
      solutionId: 's2',
      validationState: 'valida',
      nextSolutionId: 's3',
    },
    // Duplicado exacto concurrente de s2
    {
      relocationNumber: 2,
      latitude: 8.5101,
      longitude: -82.4501,
      timestampUtc: '2026-12-21T15:00:26.000Z',
      magnitude: 4.0,
      magnitudeType: 'ML',
      depthKm: 13.5,
      solutionId: 's2-dup',
      validationState: 'valida',
      nextSolutionId: 's3',
    },
  ]);

  assert.deepEqual(
    normalizeRelocationHistory(outOfOrderMerged).map((r) => [r.relocationNumber, r.solutionId]),
    [
      [1, 's1'],
      [2, 's2'],
      [3, 's3'],
    ]
  );

  // Continuación con relocalizaciones 4 y 5 sobre el estado rehidratado
  let evCont = makeBaselineEventForRelocTest({
    latitude: 8.70,
    longitude: -82.25,
    relocationHistory: outOfOrderMerged,
    revisions: [
      {
        version: 4,
        timestampUtc: '2026-12-21T15:00:55.000Z',
        source: 's4',
        latitude: 8.70,
        longitude: -82.25,
        depthKm: 12,
        magnitude: 4.2,
        magnitudeType: 'ML',
        status: 'Evento relocalizado',
        notes: 'v4',
        classification: 'calculado',
      },
    ],
  });
  evCont = applyEventCorrection(evCont, {
    sourceStationOrAgency: 'Reloc 4',
    newLatitude: 8.79,
    newLongitude: -82.16,
    timestampUtc: '2026-12-21T15:01:10.000Z',
  }).updatedEvent;
  evCont = applyEventCorrection(evCont, {
    sourceStationOrAgency: 'Reloc 5',
    newLatitude: 8.88,
    newLongitude: -82.08,
    timestampUtc: '2026-12-21T15:01:28.000Z',
  }).updatedEvent;

  assert.deepEqual(
    getRenderablePreviousRelocations(evCont).map((c) => c.relocationNumber),
    [1, 2, 3, 4, 5]
  );
});

test('estaciones retrasadas (AM.* Raspberry Shake / FDSN fallback) son evaluables para parpadeo de ondas sin inventar datos en vivo', () => {
  const delayedGeophone = {
    network: 'AM',
    sensorType: 'Geófono vertical 4.5 Hz (Raspberry Shake)',
    availabilityStatus: 'retrasada' as const,
  };
  const unknownStation = {
    network: 'PA',
    sensorType: 'Trillium',
    availabilityStatus: 'desconocido' as const,
  };

  // M 4.2 a 45 km debe permitir parpadeo en estación retrasada cuando llega la onda
  const delayedDet = computeStationPhaseDetectability(delayedGeophone, 4.2, 45);
  assert.equal(delayedDet.sDetectable, true);
  assert.equal(delayedDet.pDetectable, true);
  assert.ok(delayedDet.reason.includes('retrasada'));

  // Desconocido o indisponible sigue sin parpadear por propagación de onda
  const unkDet = computeStationPhaseDetectability(unknownStation, 6.5, 25);
  assert.equal(unkDet.sDetectable, false);
  assert.equal(unkDet.pDetectable, false);

  const delayedStationFull: SeismicStation = {
    id: 'AM.R038E',
    network: 'AM',
    code: 'R038E',
    name: 'Las Tablas',
    latitude: 7.77,
    longitude: -80.28,
    elevationM: 40,
    institution: 'Raspberry Shake',
    locality: 'Las Tablas',
    province: 'Los Santos',
    startDate: '2023-01-01',
    endDate: null,
    channels: ['EHZ'],
    sensorType: 'Geophone',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: false,
    availabilityStatus: 'retrasada',
    lifecycleCategory: 'retrasada',
    lastCheckUtc: null,
    infoSource: 'Raspberry Shake FDSN',
    statusReason: 'Telemetría FDSN con ~30 min de retraso',
  };

  const lc = computeEventWaveLifecycle({
    epicenterLat: 7.7,
    epicenterLon: -80.35,
    depthKm: 12,
    stations: [delayedStationFull],
    vpKmS: 5.8,
    vsKmS: 3.5,
    magnitude: 4.2,
    elapsedSec: 5,
  });
  assert.equal(lc.detectableActiveCount, 1);
});

test('QUAKEPA 1.0.2 Pruebas A-G: Configuración Global Predeterminada, sonidos ISC, persistencia personal y migración de versiones sin sobrescribir', () => {
  // Prueba A: Usuario nuevo (almacenamiento vacío) carga la configuración oficial global de QuakePa
  const userAInit = resolveClientConfiguration({
    savedSettings: null,
    savedMeta: null,
  });
  assert.equal(userAInit.isFirstVisit, true);
  assert.equal(userAInit.settings.vpKmS, 5.8);
  assert.equal(userAInit.settings.vsKmS, 3.5);
  assert.equal(userAInit.settings.colors.epicenter, '#ef4444');
  assert.equal(userAInit.settings.colors.pWave, '#3b82f6');
  assert.equal(userAInit.settings.colors.sWave, '#ef4444');
  assert.equal(userAInit.settings.theme, 'dark');
  assert.equal(userAInit.settings.mapStyle, 'satelite');
  assert.equal(userAInit.settings.borderTheme, 'blanco');
  assert.equal(userAInit.settings.clusterMinStations, 3);
  assert.equal(userAInit.settings.soundMasterVolume, 1.0);
  assert.equal(userAInit.settings.soundMasterEnabled, true);
  assert.equal(userAInit.settings.voiceSettings.selectedVoiceId, 'gemini-charon');
  assert.equal(Object.values(userAInit.settings.mapLayers).every(Boolean), true);
  assert.equal(Object.values(userAInit.settings.enabledSources).every(Boolean), true);
  assert.equal(userAInit.meta.appliedGlobalVersion, GLOBAL_CONFIG_VERSION);
  assert.deepEqual(userAInit.meta.customizedPaths, []);

  // Prueba B: Sonidos ISC oficiales y asignaciones predeterminadas se cargan automáticamente sin editar nada
  const bundle = getOfficialGlobalConfigBundle();
  const iscAssets = getVerifiedIscSounds();
  assert.equal(iscAssets.length, 20);

  const userASoundsInit = resolveClientSoundPreferences({
    savedSoundPrefs: null,
    globalSoundDefaults: bundle.soundPreferences,
  });
  assert.equal(userASoundsInit.isFirstVisit, true);
  const hydratedSounds = applySoundPreferencesToAssets(iscAssets, userASoundsInit.soundPrefs);
  const findAssigned = (key: string) => hydratedSounds.find((s) => s.assignedTo.includes(key as never));

  assert.equal(findAssigned('mag_lt_3')?.filename, 'Shindo_2_fe953499.mp3');
  assert.equal(findAssigned('mag_3_to_3_9')?.filename, 'shindo_3_25fdb6a7.mp3');
  assert.equal(findAssigned('mag_4_to_4_9')?.filename, 'shindo_4_97085398.mp3');
  assert.equal(findAssigned('mag_5_to_5_9')?.filename, 'Shindo_5_e933983a.mp3');
  assert.equal(findAssigned('mag_gte_6')?.filename, 'shindo_6__b9570915.mp3');
  assert.equal(findAssigned('deteccion_onda_p')?.filename, 'Onda_P_c9ff8753.mp3');
  assert.equal(findAssigned('correcciones')?.filename, 'Onda_S_851e4632.mp3');
  assert.equal(findAssigned('deteccion_onda_s')?.filename, 'onda_P_y_S_detectadas__doble_check___0517235b.mp3');
  assert.equal(findAssigned('mmi_significativo')?.filename, 'Coincidencia_peligrosa___5351be8a.mp3');
  assert.equal(findAssigned('sacudida_esperada')?.filename, '2_dfe2261d.mp3');
  assert.equal(findAssigned('cluster_activacion')?.filename, 'Global_e7c6e493.mp3');
  assert.equal(findAssigned('eventos_normales')?.filename, '1_6ee5a6de.mp3');
  assert.equal(findAssigned('eventos_importantes')?.filename, 'coincidencia_riesgosa_94b0c224.mp3');

  // Pruebas C y D: Usuario A modifica preferencias personales y se conservan intactas tras recarga
  const userAPersonal = {
    ...userAInit.settings,
    soundMasterVolume: 0.35,
    mapStyle: 'negro' as const,
    theme: 'high_contrast' as const,
  };
  const userASoundPersonal = {
    ...userASoundsInit.soundPrefs,
    'isc-Onda_P_c9ff8753.mp3': {
      ...userASoundsInit.soundPrefs['isc-Onda_P_c9ff8753.mp3'],
      volume: 0.25,
      enabled: false,
    },
  };
  const customPaths = listCustomizedSettingPaths(userAPersonal, GLOBAL_DEFAULT_SETTINGS);
  assert.ok(customPaths.includes('soundMasterVolume'));
  assert.ok(customPaths.includes('mapStyle'));
  assert.ok(customPaths.includes('theme'));

  const userAReload = resolveClientConfiguration({
    savedSettings: userAPersonal,
    savedMeta: {
      appliedGlobalVersion: GLOBAL_CONFIG_VERSION,
      customizedPaths: customPaths,
      lastGlobalSyncUtc: '2026-12-21T10:00:00.000Z',
      lastPersonalChangeUtc: '2026-12-21T10:01:00.000Z',
    },
  });
  assert.equal(userAReload.isFirstVisit, false);
  assert.equal(userAReload.settings.soundMasterVolume, 0.35);
  assert.equal(userAReload.settings.mapStyle, 'negro');
  assert.equal(userAReload.settings.theme, 'high_contrast');

  // Pruebas E y F: Perfil B independiente recibe defaults globales sin contaminación del Perfil A
  const userBInit = resolveClientConfiguration({
    savedSettings: null,
    savedMeta: null,
  });
  const userBSoundsInit = resolveClientSoundPreferences({
    savedSoundPrefs: null,
    globalSoundDefaults: buildGlobalDefaultSoundPreferences(),
  });
  assert.equal(userBInit.settings.soundMasterVolume, 1.0);
  assert.equal(userBInit.settings.mapStyle, 'satelite');
  assert.equal(userBInit.settings.theme, 'dark');
  assert.equal(userBSoundsInit.soundPrefs['isc-Onda_P_c9ff8753.mp3'].enabled, true);
  assert.equal(userBSoundsInit.soundPrefs['isc-Onda_P_c9ff8753.mp3'].volume, 0.85);

  // Prueba G: Actualización futura de versión global (actual -> siguiente con clave nueva) mantiene ajustes personales de A
  const nextVersion = GLOBAL_CONFIG_VERSION + 1;
  const v2Defaults = {
    ...GLOBAL_DEFAULT_SETTINGS,
    newTelemetryOptionV2: true,
  };
  const userAMigratedV2 = resolveClientConfiguration({
    savedSettings: userAPersonal,
    savedMeta: userAReload.meta,
    globalDefaults: v2Defaults,
    globalVersion: nextVersion,
  });
  assert.equal(userAMigratedV2.migratedNewVersion, true);
  assert.equal(userAMigratedV2.meta.appliedGlobalVersion, nextVersion);
  // Clave nueva se agrega en A
  assert.equal((userAMigratedV2.settings as typeof v2Defaults).newTelemetryOptionV2, true);
  // Ajustes personales existentes de A NO se sobrescriben
  assert.equal(userAMigratedV2.settings.soundMasterVolume, 0.35);
  assert.equal(userAMigratedV2.settings.mapStyle, 'negro');
  assert.equal(userAMigratedV2.settings.theme, 'high_contrast');

  // Sonidos personales de A tampoco se sobrescriben si llega un sonido global nuevo en la versión futura
  const userASoundsV2 = resolveClientSoundPreferences({
    savedSoundPrefs: userASoundPersonal,
    globalSoundDefaults: {
      ...bundle.soundPreferences,
      'isc-nuevo-v2.mp3': {
        id: 'isc-nuevo-v2.mp3',
        enabled: true,
        volume: 0.9,
        assignedTo: ['actualizaciones'],
      },
    },
  });
  assert.equal(userASoundsV2.addedNewKeys, true);
  assert.equal(userASoundsV2.soundPrefs['isc-Onda_P_c9ff8753.mp3'].enabled, false);
  assert.equal(userASoundsV2.soundPrefs['isc-Onda_P_c9ff8753.mp3'].volume, 0.25);
  assert.equal(userASoundsV2.soundPrefs['isc-nuevo-v2.mp3'].enabled, true);

  // Usuario C nuevo con la versión futura recibe directamente dicha versión
  const userCInitV2 = resolveClientConfiguration({
    savedSettings: null,
    savedMeta: null,
    globalDefaults: v2Defaults,
    globalVersion: nextVersion,
  });
  assert.equal(userCInitV2.meta.appliedGlobalVersion, nextVersion);
  assert.equal((userCInitV2.settings as typeof v2Defaults).newTelemetryOptionV2, true);
});

test('MMI Intenso y QP Live tienen sus archivos y asignaciones predeterminadas correctas', () => {
  const bundle = getOfficialGlobalConfigBundle();
  const iscAssets = getVerifiedIscSounds();
  const hydrated = applySoundPreferencesToAssets(iscAssets, bundle.soundPreferences);

  const mmiIntensoAsset = hydrated.find((s) => s.assignedTo.includes('mmi_intenso'));
  const qpLiveAsset = hydrated.find((s) => s.assignedTo.includes('qp_live'));

  assert.ok(mmiIntensoAsset, 'Debe existir un sonido asignado a mmi_intenso');
  assert.ok(qpLiveAsset, 'Debe existir un sonido asignado a qp_live');
  assert.equal(mmiIntensoAsset.filename, 'MMI_Intenso_EPICENTRO_____V___2__278407ca.mp3');
  assert.equal(
    qpLiveAsset.filename,
    'REPRODUCCI_N_por_6_veces__1_minuto__si_el_evento_es_en_vivo_y_detectado_por_QuakePa_3__2__2__8b77d4bd.mp3'
  );

  // Verificar ShakeMap MMI >= V para MMI Intenso
  const largeEvent: SeismicEvent = {
    internalId: 'qp-large-mmi',
    externalId: 'large-1',
    source: 'USGS',
    sourceCatalog: 'USGS',
    originTimeUtc: '2026-12-21T12:00:00.000Z',
    receivedTimeUtc: '2026-12-21T12:01:00.000Z',
    latitude: 8.4,
    longitude: -82.4,
    depthKm: 10,
    magnitude: 6.8,
    magnitudeType: 'Mww',
    region: 'Chiriquí',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 100,
    revisions: [],
  };
  const zones = computePanamaShakeMap(largeEvent);
  const peakMmi = Math.max(...zones.map((z) => z.mmi));
  assert.ok(peakMmi >= 5, `Expected MMI >= 5 for M6.8 earthquake, got ${peakMmi}`);
});

test('applyTelemetryEntryToStation no inventa latencia ni deja en verde estaciones desconectadas', () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const nowIso = new Date().toISOString();
  const makeStation = (): SeismicStation => ({
    id: 'CU.BCIP',
    network: 'CU',
    code: 'BCIP',
    name: 'Barro Colorado',
    latitude: 9.1665,
    longitude: -79.8373,
    elevationM: 50,
    institution: 'USGS',
    locality: 'Barro Colorado',
    province: 'Colón',
    startDate: null,
    endDate: null,
    channels: ['BHZ'],
    sensorType: 'STS-2',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: null,
    availabilityStatus: 'desconocido',
    lifecycleCategory: 'metadatos_disponibles',
    lastCheckUtc: null,
    infoSource: 'EarthScope',
    statusReason: 'Inicial',
  });

  // 1. Desconectada con último paquete antiguo de 0.4 s -> debe ser roja (no_disponible), NO verde
  const s1 = makeStation();
  svc.applyTelemetryEntryToStation(
    s1,
    {
      stationId: 'CU.BCIP',
      network: 'CU',
      station: 'BCIP',
      location: '00',
      channel: 'BHZ',
      serverHost: 'rtserve.earthscope.org',
      port: 18000,
      state: 'desconectada',
      stateReason: 'Socket cerrado',
      connectedAtUtc: nowIso,
      lastPacketAtUtc: nowIso,
      lastSampleAtUtc: nowIso,
      latencySec: 0.4,
      packetsReceived: 10,
      samplesReceived: 1000,
      sampleRateHz: 40,
      lastSequenceHex: '000010',
      reconnectCount: 1,
      usingFdsnFallback: false,
      lastError: 'ECONNRESET',
    },
    nowIso
  );
  assert.equal(s1.availabilityStatus, 'no_disponible');
  assert.equal(s1.realtimeDataAvailable, false);

  // 2. Latencia null -> debe ser desconocido (sin inventar 0.5 ni 2.0)
  const s2 = makeStation();
  svc.applyTelemetryEntryToStation(
    s2,
    {
      stationId: 'CU.BCIP',
      network: 'CU',
      station: 'BCIP',
      location: '00',
      channel: 'BHZ',
      serverHost: 'rtserve.earthscope.org',
      port: 18000,
      state: 'conectada',
      stateReason: 'Esperando timestamp',
      connectedAtUtc: nowIso,
      lastPacketAtUtc: nowIso,
      lastSampleAtUtc: null,
      latencySec: null,
      packetsReceived: 1,
      samplesReceived: 100,
      sampleRateHz: 40,
      lastSequenceHex: null,
      reconnectCount: 0,
      usingFdsnFallback: false,
      lastError: null,
    },
    nowIso
  );
  assert.equal(s2.availabilityStatus, 'desconocido');

  // 3. Streaming <= 1.0 s -> verde; streaming > 1.0 s -> amarillo
  const s3 = makeStation();
  svc.applyTelemetryEntryToStation(
    s3,
    {
      stationId: 'CU.BCIP',
      network: 'CU',
      station: 'BCIP',
      location: '00',
      channel: 'BHZ',
      serverHost: 'rtserve.earthscope.org',
      port: 18000,
      state: 'conectada',
      stateReason: 'OK',
      connectedAtUtc: nowIso,
      lastPacketAtUtc: nowIso,
      lastSampleAtUtc: nowIso,
      latencySec: 0.9,
      packetsReceived: 5,
      samplesReceived: 500,
      sampleRateHz: 40,
      lastSequenceHex: '000005',
      reconnectCount: 0,
      usingFdsnFallback: false,
      lastError: null,
    },
    nowIso
  );
  assert.equal(s3.availabilityStatus, 'transmision_confirmada');

  const s4 = makeStation();
  svc.applyTelemetryEntryToStation(
    s4,
    {
      stationId: 'CU.BCIP',
      network: 'CU',
      station: 'BCIP',
      location: '00',
      channel: 'BHZ',
      serverHost: 'rtserve.earthscope.org',
      port: 18000,
      state: 'datos_retrasados',
      stateReason: 'OK',
      connectedAtUtc: nowIso,
      lastPacketAtUtc: nowIso,
      lastSampleAtUtc: nowIso,
      latencySec: 5.2,
      packetsReceived: 5,
      samplesReceived: 500,
      sampleRateHz: 40,
      lastSequenceHex: '000005',
      reconnectCount: 0,
      usingFdsnFallback: false,
      lastError: null,
    },
    nowIso
  );
  assert.equal(s4.availabilityStatus, 'retrasada');
});

test('SeedLink watchdog y DataCast RS actualizan latencia real > 1.0 s sin congelarla ni marcarla verde', () => {
  const sl = new PersistentSeedLinkConsumer({
    host: 'rtserve.earthscope.org',
    port: 18000,
    stations: [
      {
        network: 'CU',
        code: 'BCIP',
        location: '00',
        channel: 'BHZ',
        latitude: 9.1665,
        longitude: -79.8373,
        scaleCountsPerMs: 2.4e9,
      },
    ],
    onBatchProcessed: () => {},
    onTelemetryChanged: () => {},
  });

  // Simular socket vivo + paquete con muestra de hace 4.5 s (debe seguir datos_retrasados, NO conectada)
  const internalSl = sl as unknown as {
    socket: { destroyed: boolean; writable: boolean };
    telemetryByKey: Map<string, {
      state: string;
      latencySec: number | null;
      lastPacketAtUtc: string | null;
      lastSampleAtUtc: string | null;
      packetsReceived: number;
    }>;
  };
  internalSl.socket = { destroyed: false, writable: true };
  const tel = internalSl.telemetryByKey.get('CU.BCIP')!;
  tel.lastPacketAtUtc = new Date(Date.now() - 500).toISOString();
  tel.lastSampleAtUtc = new Date(Date.now() - 4500).toISOString();
  tel.packetsReceived = 3;
  tel.latencySec = 0.5;
  tel.state = 'conectada';

  const snap = sl.getTelemetrySnapshot();
  assert.equal(snap[0].state, 'datos_retrasados');
  assert.ok((snap[0].latencySec ?? 0) >= 4.0);

  // RS DataCast: la latencia debe recalcularse dinámicamente desde lastSampleAtUtc al consultar snapshot
  const rs = new RaspberryShakeDatacastIngestor({
    udpPort: 0,
    onBatchProcessed: () => {},
    onTelemetryChanged: () => {},
  });
  rs.ingestPacket({
    network: 'AM',
    station: 'R0B80',
    location: '00',
    channel: 'EHZ',
    startTimeMs: Date.now() - 3_000,
    sampleRateHz: 100,
    samples: new Array(100).fill(10),
  });
  const rsSnap1 = rs.getTelemetrySnapshot();
  assert.equal(rsSnap1[0].state, 'datos_retrasados');
  assert.ok((rsSnap1[0].latencySec ?? 0) >= 1.8);
});

test('evaluateLiveWaveEligibility rechaza boletines institucionales y eventos ya finalizados', () => {
  const nowMs = Date.parse('2026-12-21T16:00:00.000Z');
  const stations: SeismicStation[] = [
    {
      id: 'CU.BCIP',
      network: 'CU',
      code: 'BCIP',
      name: 'Barro Colorado',
      latitude: 9.1665,
      longitude: -79.8373,
      elevationM: 50,
      institution: 'USGS',
      locality: 'Barro Colorado',
      province: 'Colón',
      startDate: null,
      endDate: null,
      channels: ['BHZ'],
      sensorType: 'STS-2',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'metadatos_disponibles',
      lastCheckUtc: null,
      infoSource: 'EarthScope',
      statusReason: 'OK',
    },
  ];

  // 1. EMSC event only 20 seconds old must NOT be auto-played as live QuakePa wave
  const emscEvent = {
    internalId: 'qp-emsc-12345',
    originTimeUtc: new Date(nowMs - 20_000).toISOString(),
    latitude: 7.96,
    longitude: -80.43,
    depthKm: 10,
    magnitude: 4.4,
  };
  assert.equal(isQuakePaLiveEvent(emscEvent), false);
  const emscRes = evaluateLiveWaveEligibility({ event: emscEvent, stations, nowMs });
  assert.equal(emscRes.eligible, false);
  assert.equal(emscRes.reason, 'institutional_only');

  // 2. USGS/GEOFON events must also be rejected
  assert.equal(isQuakePaLiveEvent({ internalId: 'qp-usgs-abc' }), false);
  assert.equal(isQuakePaLiveEvent({ internalId: 'qp-gfz-xyz' }), false);

  // 3. QuakePa live event finished 6 minutes ago must NOT fall back to t=0.5s replay
  const oldLiveEvent = {
    internalId: 'qp-live-old',
    originTimeUtc: new Date(nowMs - 360_000).toISOString(),
    latitude: 7.96,
    longitude: -80.43,
    depthKm: 10,
    magnitude: 4.4,
  };
  assert.equal(isQuakePaLiveEvent(oldLiveEvent), true);
  const oldRes = evaluateLiveWaveEligibility({ event: oldLiveEvent, stations, nowMs });
  assert.equal(oldRes.eligible, false);
  assert.equal(oldRes.isFinished, true);
  assert.equal(oldRes.reason, 'already_finished');

  // 4. QuakePa live event 22 seconds old IS eligible and starts at exact realElapsedSec (≈22s, NOT 0.5s)
  const activeLiveEvent = {
    internalId: 'qp-live-active',
    originTimeUtc: new Date(nowMs - 22_000).toISOString(),
    latitude: 7.96,
    longitude: -80.43,
    depthKm: 10,
    magnitude: 4.4,
  };
  const activeRes = evaluateLiveWaveEligibility({ event: activeLiveEvent, stations, nowMs });
  assert.equal(activeRes.eligible, true);
  assert.equal(activeRes.reason, 'ok');
  assert.ok(activeRes.realElapsedSec >= 21.9 && activeRes.realElapsedSec <= 22.1);

  // 5. Simulated or historical events are never eligible for live auto-play
  assert.equal(isQuakePaLiveEvent({ internalId: 'qp-live-sim', isSimulated: true }), false);
  assert.equal(isQuakePaLiveEvent({ internalId: 'qp-live-hist', isHistorical: true }), false);
});

test('pickMatchingBrowserVoice resuelve voces locales del navegador pese al sufijo (Navegador)', () => {
  assert.equal(
    resolveBrowserVoiceMatchName('webspeech-Microsoft Sabina - Spanish (Mexico)', 'Microsoft Sabina - Spanish (Mexico) (Navegador)'),
    'Microsoft Sabina - Spanish (Mexico)'
  );
  assert.equal(
    resolveBrowserVoiceMatchName('', 'Google español (Navegador)'),
    'Google español'
  );

  const voices = [
    { name: 'Google US English', lang: 'en-US' },
    { name: 'Microsoft Helena - Spanish (Spain)', lang: 'es-ES' },
    { name: 'Microsoft Sabina - Spanish (Mexico)', lang: 'es-MX' },
    { name: 'Google español', lang: 'es-US' },
  ];

  // Must select the exact requested browser voice, NOT blindly pick Helena (first es-*)
  const picked = pickMatchingBrowserVoice(
    voices,
    'webspeech-Microsoft Sabina - Spanish (Mexico)',
    'Microsoft Sabina - Spanish (Mexico) (Navegador)'
  );
  assert.equal(picked?.name, 'Microsoft Sabina - Spanish (Mexico)');
  assert.equal(picked?.lang, 'es-MX');

  // Fallback prefers es-PA > es-419 > es-US > es-MX > es
  const fallback = pickMatchingBrowserVoice(voices, 'webspeech-Inexistente', 'Inexistente (Navegador)');
  assert.equal(fallback?.name, 'Google español');
});

test('MMI audio truth table (I..X) and all 7 mandatory intensity independence, hierarchy & dedupe scenarios', () => {
  const mkAsset = (id: string, key: SoundAssignmentKey, enabled = true): SoundAsset => ({
    id,
    name: id,
    filename: `${id}.mp3`,
    url: `/assets/aistudio/${id}.mp3`,
    format: 'MP3',
    sizeBytes: 2048,
    durationSec: 2,
    category: 'Intensidad',
    origin: 'ISC (Instituto de Sismología de Caimitillo)',
    enabled,
    volume: 1,
    assignedTo: [key],
  });
  const assets = [
    mkAsset('s-mmi-iv', 'mmi_significativo', true),
    mkAsset('s-mmi-v', 'mmi_intenso', true),
    mkAsset('s-pwave', 'deteccion_onda_p', true),
    mkAsset('s-shindo', 'mag_4_to_4_9', true),
  ];

  // Roman numeral, MMI-prefixed text, and numeric parsing
  assert.equal(parseMmiValue('MMI I'), 1);
  assert.equal(parseMmiValue('III'), 3);
  assert.equal(parseMmiValue('MMI IV (Ligero)'), 4);
  assert.equal(parseMmiValue('V'), 5);
  assert.equal(parseMmiValue('X'), 10);
  assert.equal(parseMmiValue(4.25), 4.25);

  // Full Truth Table: MMI I through MMI X
  const expectedTable: Array<{ roman: string; numeric: number; keys: SoundAssignmentKey[] }> = [
    { roman: 'I', numeric: 1.0, keys: [] },
    { roman: 'II', numeric: 2.0, keys: [] },
    { roman: 'III', numeric: 3.0, keys: [] },
    { roman: 'IV', numeric: 4.0, keys: ['mmi_significativo'] },
    { roman: 'V', numeric: 5.0, keys: ['mmi_significativo', 'mmi_intenso'] },
    { roman: 'VI', numeric: 6.0, keys: ['mmi_significativo', 'mmi_intenso'] },
    { roman: 'VII', numeric: 7.0, keys: ['mmi_significativo', 'mmi_intenso'] },
    { roman: 'VIII', numeric: 8.0, keys: ['mmi_significativo', 'mmi_intenso'] },
    { roman: 'IX', numeric: 9.0, keys: ['mmi_significativo', 'mmi_intenso'] },
    { roman: 'X', numeric: 10.0, keys: ['mmi_significativo', 'mmi_intenso'] },
  ];
  for (const row of expectedTable) {
    assert.deepEqual(
      resolveEventIntensitySoundKeys(row.numeric, assets),
      row.keys,
      `Numeric MMI ${row.roman} (${row.numeric}) failed truth table`
    );
    assert.deepEqual(
      resolveEventIntensitySoundKeys(row.roman, assets),
      row.keys,
      `Roman MMI ${row.roman} failed truth table`
    );
  }

  // Scenario 1: Low-magnitude shallow event with MMI IV -> triggers mmi_significativo ONLY
  const shallowM39 = {
    latitude: 8.99,
    longitude: -79.52,
    depthKm: 5,
    magnitude: 3.9,
  };
  const peakM39 = getEventPeakMmi(shallowM39);
  assert.ok(peakM39 >= 3.5 && peakM39 < 4.5, `Expected MMI IV range (3.5-4.49), got ${peakM39}`);
  assert.deepEqual(resolveEventIntensitySoundKeys(peakM39, assets), ['mmi_significativo']);
  assert.equal(resolveEventIntensitySoundKey(peakM39, assets), 'mmi_significativo');

  // Scenario 2: High-magnitude event with MMI III (deep OR USGS observed ShakeMap MMI III) -> triggers NEITHER
  const deepHighMag = {
    latitude: 8.99,
    longitude: -79.52,
    depthKm: 210,
    magnitude: 5.8,
  };
  const peakDeepM58 = getEventPeakMmi(deepHighMag);
  assert.ok(peakDeepM58 < 3.5, `Expected MMI < 3.5 for deep 210km M5.8, got ${peakDeepM58}`);
  assert.deepEqual(resolveEventIntensitySoundKeys(peakDeepM58, assets), []);

  const observedMmiIIIHighMag = {
    latitude: 7.2,
    longitude: -81.9,
    depthKm: 15,
    magnitude: 6.1,
    mmiMap: [
      {
        region: 'Chiriquí',
        province: 'Chiriquí',
        centroidLat: 8.4,
        centroidLon: -82.4,
        distanceKm: 140,
        pgaG: 0.01,
        pgvCmS: 0.8,
        mmi: 3.1,
        roman: 'III',
        perceivedLevel: 'Débil',
        color: '#06b6d4',
        source: 'usgs_shakemap' as const,
      },
    ],
  };
  assert.equal(getEventPeakMmi(observedMmiIIIHighMag), 3.1);
  assert.deepEqual(resolveEventIntensitySoundKeys(getEventPeakMmi(observedMmiIIIHighMag), assets), []);

  // Scenario 3: MMI IV event after P-wave alert -> evaluation remains strictly positive & independent
  const firedSig3 = new Set<string>();
  const firedInt3 = new Set<string>();
  const persisted3 = new Set<string>(['pwave-ev-3']);
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-3',
      peakMmi: 4.0,
      assets,
      soundMasterEnabled: true,
      muted: false,
      firedSignificativo: firedSig3,
      firedIntenso: firedInt3,
      persistedSeenKeys: persisted3,
    }),
    ['mmi_significativo']
  );

  // Scenario 4 & 5: MMI V and MMI VI events with both audio systems available -> BOTH mmi_significativo & mmi_intenso fire
  const shallowM50 = {
    latitude: 8.99,
    longitude: -79.52,
    depthKm: 8,
    magnitude: 5.0,
  };
  const peakM50 = getEventPeakMmi(shallowM50);
  assert.ok(peakM50 >= 4.5, `Expected MMI >= 4.5, got ${peakM50}`);
  assert.deepEqual(resolveEventIntensitySoundKeys(peakM50, assets), [
    'mmi_significativo',
    'mmi_intenso',
  ]);
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-mmi-vi',
      peakMmi: 6.0,
      assets,
      soundMasterEnabled: true,
      muted: false,
      firedSignificativo: new Set<string>(),
      firedIntenso: new Set<string>(),
    }),
    ['mmi_significativo', 'mmi_intenso']
  );

  // Scenario 6: Disabled sound preferences (master disabled, muted, or individual asset disabled)
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-muted',
      peakMmi: 6.0,
      assets,
      soundMasterEnabled: true,
      muted: true,
      firedSignificativo: new Set<string>(),
      firedIntenso: new Set<string>(),
    }),
    []
  );
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-master-off',
      peakMmi: 6.0,
      assets,
      soundMasterEnabled: false,
      muted: false,
      firedSignificativo: new Set<string>(),
      firedIntenso: new Set<string>(),
    }),
    []
  );
  const onlyIntensoEnabled = [
    mkAsset('s-mmi-iv', 'mmi_significativo', false),
    mkAsset('s-mmi-v', 'mmi_intenso', true),
  ];
  assert.deepEqual(resolveEventIntensitySoundKeys(4.0, onlyIntensoEnabled), []);
  assert.deepEqual(resolveEventIntensitySoundKeys(5.2, onlyIntensoEnabled), ['mmi_intenso']);

  // Scenario 7: Repeated updates of the same event do NOT duplicate playback,
  // while escalating MMI IV -> MMI V later fires ONLY the newly crossed 'mmi_intenso'
  const sigSet = new Set<string>();
  const intSet = new Set<string>();
  const persistSet = new Set<string>();
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-repeat',
      peakMmi: 4.1,
      assets,
      soundMasterEnabled: true,
      muted: false,
      firedSignificativo: sigSet,
      firedIntenso: intSet,
      persistedSeenKeys: persistSet,
    }),
    ['mmi_significativo']
  );
  // Repeated catalog refresh with same MMI IV -> no duplicate
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-repeat',
      peakMmi: 4.2,
      assets,
      soundMasterEnabled: true,
      muted: false,
      firedSignificativo: sigSet,
      firedIntenso: intSet,
      persistedSeenKeys: persistSet,
    }),
    []
  );
  // Relocation increases intensity to MMI V -> fires ONLY mmi_intenso, does not repeat mmi_significativo
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-repeat',
      peakMmi: 4.9,
      assets,
      soundMasterEnabled: true,
      muted: false,
      firedSignificativo: sigSet,
      firedIntenso: intSet,
      persistedSeenKeys: persistSet,
    }),
    ['mmi_intenso']
  );
  // Reload simulated with empty in-memory sets but persistedSeenKeys preserved -> still no duplicates
  assert.deepEqual(
    evaluateEventMmiAudioTriggers({
      eventId: 'ev-repeat',
      peakMmi: 5.5,
      assets,
      soundMasterEnabled: true,
      muted: false,
      firedSignificativo: new Set<string>(),
      firedIntenso: new Set<string>(),
      persistedSeenKeys: persistSet,
    }),
    []
  );
});

test('SoundPlayerEngine preserves overlapping MMI/P-wave/magnitude sounds via tagged channels and verifies MP3 files on disk', async () => {
  // Verify both ISC MMI MP3 files exist on disk and match assigned roles
  const verifiedSounds = getVerifiedIscSounds();
  const sigAsset = verifiedSounds.find((s) => s.assignedTo.includes('mmi_significativo'));
  const intAsset = verifiedSounds.find((s) => s.assignedTo.includes('mmi_intenso'));
  assert.ok(sigAsset, 'Debe existir sonido ISC asignado a mmi_significativo');
  assert.ok(intAsset, 'Debe existir sonido ISC asignado a mmi_intenso');
  assert.notEqual(sigAsset.id, intAsset.id, 'MMI significativo y MMI intenso deben conservar archivos distintos');
  assert.ok(fs.existsSync(new URL(`../../public${sigAsset.url}`, import.meta.url)));
  assert.ok(fs.existsSync(new URL(`../../public${intAsset.url}`, import.meta.url)));

  // Mock HTMLAudioElement to verify non-destructive concurrent playback & selective stop('qp_live')
  const createdAudios: Array<{ src: string; paused: boolean; playCount: number }> = [];
  const origAudio = (globalThis as unknown as { Audio?: unknown }).Audio;
  class MockAudio {
    public src: string;
    public volume = 1;
    public currentTime = 0;
    public paused = false;
    public playCount = 0;
    constructor(url = '') {
      this.src = url;
      createdAudios.push(this);
    }
    addEventListener() {}
    removeEventListener() {}
    async play() {
      this.paused = false;
      this.playCount++;
    }
    pause() {
      this.paused = true;
    }
  }
  (globalThis as unknown as { Audio: unknown }).Audio = MockAudio;

  try {
    soundPlayer.stop();
    const pWaveAsset: SoundAsset = { ...sigAsset, id: 'p-wave', url: '/assets/aistudio/Onda_P_c9ff8753.mp3', assignedTo: ['deteccion_onda_p'] };
    const magAsset: SoundAsset = { ...sigAsset, id: 'mag-shindo', url: '/assets/aistudio/shindo_4_97085398.mp3', assignedTo: ['mag_4_to_4_9'] };
    const qpLiveAsset: SoundAsset = { ...sigAsset, id: 'qp-live', url: '/assets/aistudio/REPRODUCCI_N_por_6_veces__1_minuto__si_el_evento_es_en_vivo_y_detectado_por_QuakePa_3__2__2__8b77d4bd.mp3', assignedTo: ['qp_live'] };

    // Play P-wave, then MMI Significativo, then MMI Intenso, then Magnitude, then QP Live -> NONE must pause earlier MMI sounds
    await soundPlayer.playAsset(pWaveAsset, 1, { stopPrevious: false, tag: 'deteccion_onda_p' });
    await soundPlayer.playAsset(sigAsset, 1, { stopPrevious: false, tag: 'mmi_significativo' });
    await soundPlayer.playAsset(intAsset, 1, { stopPrevious: false, tag: 'mmi_intenso' });
    await soundPlayer.playAsset(magAsset, 1, { stopPrevious: false, tag: 'magnitude' });
    await soundPlayer.playAsset(qpLiveAsset, 1, { stopPrevious: false, tag: 'qp_live' });

    assert.equal(createdAudios.length, 5);
    assert.equal(createdAudios.every((a) => a.playCount === 1 && !a.paused), true);

    // Stopping only 'qp_live' must leave P-wave, MMI Significativo, MMI Intenso, and Magnitude untouched
    soundPlayer.stop('qp_live');
    assert.equal(createdAudios[0].paused, false, 'P-wave must not be stopped by qp_live reset');
    assert.equal(createdAudios[1].paused, false, 'mmi_significativo must not be stopped by qp_live reset');
    assert.equal(createdAudios[2].paused, false, 'mmi_intenso must not be stopped by qp_live reset');
    assert.equal(createdAudios[3].paused, false, 'magnitude sound must not be stopped by qp_live reset');
    assert.equal(createdAudios[4].paused, true, 'qp_live should stop when tagged');
  } finally {
    soundPlayer.stop();
    if (origAudio !== undefined) {
      (globalThis as unknown as { Audio: unknown }).Audio = origAudio;
    } else {
      delete (globalThis as unknown as { Audio?: unknown }).Audio;
    }
  }
});

test('STA/LTA threshold defaults to 7.0, validates bounds, and reveals sensitivity vs false alarms tradeoff', () => {
  assert.equal(DEFAULT_LIVE_STA_LTA_THRESHOLD, 7.0);
  assert.equal(GLOBAL_DEFAULT_SETTINGS.staLtaTriggerRatio, 7.0);

  assert.deepEqual(validateStaLtaThreshold(7.0), { valid: true, value: 7 });
  assert.deepEqual(validateStaLtaThreshold('9.25'), { valid: true, value: 9.25 });
  assert.equal(validateStaLtaThreshold('abc').valid, false);
  assert.equal(validateStaLtaThreshold(1.2).valid, false);
  assert.equal(validateStaLtaThreshold(32).valid, false);
  assert.equal(validateStaLtaThreshold('').valid, false);

  // Build 80s continuous 40 Hz waveform:
  // - ambient noise ~25 counts
  // - small environmental burst around t=24s (~135 counts -> ratio ~5.2)
  // - moderate earthquake onset at t=52s (~260 counts P + ~420 counts S -> ratio ~10.2)
  const sr = 40;
  const totalSec = 80;
  const samples = new Array<number>(totalSec * sr).fill(0).map((_, idx) => {
    const t = idx / sr;
    const baseNoise = 25 * Math.sin(2 * Math.PI * 3.1 * t) + 8 * Math.cos(2 * Math.PI * 6.7 * t);
    const noiseBurst = t >= 24 && t <= 26.2 ? 128 * Math.sin(2 * Math.PI * 4.5 * t) : 0;
    const pWave = t >= 52 && t <= 62 ? 245 * Math.exp(-(t - 52) * 0.16) * Math.sin(2 * Math.PI * 3.8 * t) : 0;
    const sWave = t >= 58 && t <= 68 ? 410 * Math.exp(-(t - 58) * 0.2) * Math.sin(2 * Math.PI * 2.4 * t) : 0;
    return baseNoise + noiseBurst + pWave + sWave;
  });

  const startIso = '2026-12-22T06:00:00.000Z';
  const lowThresh = runStaLtaDetector(samples, sr, startIso, 'PA', 'BRU2', 'HHZ', 'SeedLink RingServer', {
    staSec: 1.0,
    ltaSec: 15.0,
    triggerRatio: 4.0,
    detriggerRatio: 1.8,
  });
  const defaultThresh = runStaLtaDetector(samples, sr, startIso, 'PA', 'BRU2', 'HHZ', 'SeedLink RingServer', {
    staSec: 1.0,
    ltaSec: 15.0,
    triggerRatio: 7.0,
    detriggerRatio: 1.8,
  });
  const highThresh = runStaLtaDetector(samples, sr, startIso, 'PA', 'BRU2', 'HHZ', 'SeedLink RingServer', {
    staSec: 1.0,
    ltaSec: 15.0,
    triggerRatio: 15.0,
    detriggerRatio: 1.8,
  });

  // 4.0 triggers on both environmental noise burst AND earthquake (>= 2 triggers)
  assert.ok(lowThresh.detections.length >= 2, `Expected >=2 detections at 4.0, got ${lowThresh.detections.length}`);
  // 7.0 rejects the t=24s environmental burst and isolates the true earthquake onset (~t=52s)
  assert.equal(defaultThresh.detections.length, 1);
  assert.equal(defaultThresh.detections[0].staLtaThresholdUsed, 7.0);
  const detSec = (new Date(defaultThresh.detections[0].detectedAtUtc).getTime() - new Date(startIso).getTime()) / 1000;
  assert.ok(detSec >= 51.5 && detSec <= 53.5, `Expected P onset near 52s, got ${detSec}s`);
  // 15.0 is too strict for this moderate signal, missing the event
  assert.equal(highThresh.detections.length, 0);
});

test('Causal STA/LTA optimization emits onset immediately without waiting 15-20s for coda detrigger', () => {
  const sr = 40;
  const startIso = '2026-12-22T06:10:00.000Z';
  const buildWave = (durationSec: number) =>
    new Array<number>(durationSec * sr).fill(0).map((_, idx) => {
      const t = idx / sr;
      const noise = 20 * Math.sin(2 * Math.PI * 2.9 * t) + 5 * Math.cos(2 * Math.PI * 7.1 * t);
      const quake = t >= 20 && t <= 42 ? 290 * Math.sin(2 * Math.PI * 4.2 * t) : 0;
      return noise + quake;
    });

  // Truncated at 22.0s (signal is still strongly active, 20s BEFORE detrigger at ~42s!)
  const earlyWindow = runStaLtaDetector(
    buildWave(22),
    sr,
    startIso,
    'CU',
    'BCIP',
    'BHZ',
    'SeedLink RingServer',
    { staSec: 1.0, ltaSec: 15.0, triggerRatio: 7.0, detriggerRatio: 1.8 }
  );

  // Legacy-length full 48s coda window
  const fullWindow = runStaLtaDetector(
    buildWave(48),
    sr,
    startIso,
    'CU',
    'BCIP',
    'BHZ',
    'SeedLink RingServer',
    { staSec: 1.0, ltaSec: 15.0, triggerRatio: 7.0, detriggerRatio: 1.8 }
  );

  assert.equal(earlyWindow.detections.length, 1, 'Must emit immediate causal onset inside 22s buffer without waiting for 42s detrigger');
  assert.equal(fullWindow.detections.length, 1);
  const earlyPickMs = new Date(earlyWindow.picks[0].arrivalTimeUtc).getTime();
  const fullPickMs = new Date(fullWindow.picks[0].arrivalTimeUtc).getTime();
  assert.ok(Math.abs(earlyPickMs - fullPickMs) <= 1000, 'Causal P pick time must agree with full-coda pick time');
});

test('Progressive evaluation lifecycle (1 station -> 2 stations EN EVALUACION -> 3rd validated -> 4th progressive update without duplicates) & non-retroactive policy update', async () => {
  const service = new SeismicBackendService({ persistToDisk: false });
  // Ensure default policy starts at 7.0 and clusterMinStations at 3
  service.setEnginePolicy({ staLtaTriggerRatio: 7.0, clusterMinStations: 3 });

  const testStations: SeismicStation[] = [
    {
      id: 'CU.BCIP',
      network: 'CU',
      code: 'BCIP',
      name: 'Barro Colorado',
      latitude: 9.166,
      longitude: -79.837,
      elevationM: 50,
      institution: 'USGS',
      locality: 'Gatún',
      province: 'Panamá Oeste',
      startDate: null,
      endDate: null,
      channels: ['BHZ'],
      sensorType: 'Banda Ancha',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'Test',
      statusReason: 'Test',
    },
    {
      id: 'PA.BRU2',
      network: 'PA',
      code: 'BRU2',
      name: 'Brujas',
      latitude: 8.85,
      longitude: -79.64,
      elevationM: 30,
      institution: 'UPA',
      locality: 'Veracruz',
      province: 'Panamá Oeste',
      startDate: null,
      endDate: null,
      channels: ['BHZ'],
      sensorType: 'Banda Ancha',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'Test',
      statusReason: 'Test',
    },
    {
      id: 'TC.DRK0',
      network: 'TC',
      code: 'DRK0',
      name: 'Darién Norte',
      latitude: 8.58,
      longitude: -78.18,
      elevationM: 40,
      institution: 'RSN',
      locality: 'Metetí',
      province: 'Darién',
      startDate: null,
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'Banda Ancha',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'Test',
      statusReason: 'Test',
    },
    {
      id: 'AM.R04C9',
      network: 'AM',
      code: 'R04C9',
      name: 'Santiago RS',
      latitude: 8.1,
      longitude: -80.98,
      elevationM: 80,
      institution: 'RS',
      locality: 'Santiago',
      province: 'Veraguas',
      startDate: null,
      endDate: null,
      channels: ['EHZ'],
      sensorType: 'Periodo Corto',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: null,
      infoSource: 'Test',
      statusReason: 'Test',
    },
  ];

  // True hypocenter at (8.75, -79.25), depth 12 km, t0 = nowMs - 65_000 (within 5 min pool window)
  const nowMs = Date.now();
  const originMs = nowMs - 65_000;
  const trueLat = 8.75;
  const trueLon = -79.25;
  const trueDepth = 12;

  const mkStaInputs = (sta: SeismicStation, ratio: number, includeS: boolean, offsetMs: number) => {
    const distKm = haversineKm(trueLat, trueLon, sta.latitude, sta.longitude);
    const pTravelSec = predictPanamaTravelTimeSec(distKm, trueDepth, 6.0, 3.5, 'P');
    const sTravelSec = predictPanamaTravelTimeSec(distKm, trueDepth, 6.0, 3.5, 'S');
    const pArrMs = originMs + Math.round(pTravelSec * 1000);
    const sArrMs = originMs + Math.round(sTravelSec * 1000);
    const packetArrUtc = new Date(pArrMs + 900).toISOString();
    const procStartUtc = new Date(pArrMs + 905).toISOString();
    const wallUtc = new Date(pArrMs + 920).toISOString();

    const det: DetectionResult = {
      id: `det-${sta.id}-${pArrMs}`,
      station: sta.code,
      network: sta.network,
      channel: sta.channels[0],
      detectedAtUtc: new Date(pArrMs).toISOString(),
      method: 'STA/LTA',
      parameters: 'STA=1.0s, LTA=15.0s, Umbral=7.0',
      packetArrivalUtc: packetArrUtc,
      sampleEndUtc: new Date(pArrMs + 400).toISOString(),
      processingStartUtc: procStartUtc,
      detectedAtWallUtc: wallUtc,
      staLtaRatio: ratio,
      staLtaThresholdUsed: 7.0,
      quality: 'Alta',
      dataSource: 'SeedLink RingServer',
    };
    const picks: PhasePick[] = [
      {
        id: `p-${sta.id}`,
        station: sta.code,
        network: sta.network,
        channel: sta.channels[0],
        arrivalTimeUtc: new Date(pArrMs).toISOString(),
        phaseType: 'P',
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.15,
        method: 'STA/LTA causal',
        snr: ratio,
        packetArrivalUtc: packetArrUtc,
        processingStartUtc: procStartUtc,
        detectedAtWallUtc: wallUtc,
      },
    ];
    if (includeS) {
      picks.push({
        id: `s-${sta.id}`,
        station: sta.code,
        network: sta.network,
        channel: sta.channels[0],
        arrivalTimeUtc: new Date(sArrMs).toISOString(),
        phaseType: 'S',
        quality: 'Emergente (e)',
        uncertaintySec: 0.35,
        method: 'Envolvente S',
        snr: ratio * 1.1,
        packetArrivalUtc: new Date(sArrMs + 800).toISOString(),
        processingStartUtc: new Date(sArrMs + 805).toISOString(),
        detectedAtWallUtc: new Date(sArrMs + 820).toISOString(),
      });
    }
    return { det, picks, evalNowMs: originMs + offsetMs };
  };

  // Noise rejection test: 2 stations 38s apart over 55 km must be rejected
  const badPair = evaluateTwoStationCompatibility({
    picks: [
      {
        id: 'bad-p1',
        station: 'BCIP',
        network: 'CU',
        channel: 'BHZ',
        arrivalTimeUtc: new Date(originMs).toISOString(),
        phaseType: 'P',
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        method: 'test',
        snr: 9.0,
      },
      {
        id: 'bad-p2',
        station: 'BRU2',
        network: 'PA',
        channel: 'BHZ',
        arrivalTimeUtc: new Date(originMs + 38_000).toISOString(),
        phaseType: 'P',
        quality: 'Impulsiva (i)',
        uncertaintySec: 0.2,
        method: 'test',
        snr: 9.0,
      },
    ],
    detections: [],
    stations: testStations,
    staLtaTriggerRatio: 7.0,
    nowMs,
  });
  assert.equal(badPair.compatible, false);

  // ESTADO A: 1 station alone -> recorded, no candidate, no earthquake
  const s1 = mkStaInputs(testStations[0], 11.2, false, 8_000);
  const resA = await service.evaluateLiveSignalBatch({
    stationId: testStations[0].id,
    detections: [s1.det],
    picks: s1.picks,
    peakVelMs: 0.00018,
    nowMs: s1.evalNowMs,
    stationsSnapshot: testStations,
  });
  assert.equal(resA.earlyCandidates.length, 0);
  assert.equal(resA.liveEvents.length, 0);
  assert.ok(resA.latencyMetrics?.processingLatencyMs !== null);
  assert.ok(resA.latencyMetrics?.acquisitionLatencyMs !== null);

  // ESTADO B: 2nd compatible station -> EN EVALUACIÓN candidate created, STILL 0 earthquake events!
  const s2 = mkStaInputs(testStations[1], 10.4, false, 11_000);
  const resB = await service.evaluateLiveSignalBatch({
    stationId: testStations[1].id,
    detections: [s2.det],
    picks: s2.picks,
    peakVelMs: 0.00015,
    nowMs: s2.evalNowMs,
    stationsSnapshot: testStations,
  });
  assert.equal(resB.liveEvents.length, 0, '2 stations must NOT lower confirmed minStations=3 threshold');
  assert.equal(resB.earlyCandidates.length, 1);
  assert.equal(resB.earlyCandidates[0].stage, 'en_evaluacion');
  assert.equal(resB.earlyCandidates[0].status, 'En evaluación (candidato temprano)');
  assert.equal(resB.earlyCandidates[0].stations.length, 2);

  // ESTADO C -> D: 3rd station -> promotes SAME candidate to preliminar & creates 1 live SeismicEvent
  const s3 = mkStaInputs(testStations[2], 9.1, false, 24_000);
  const resC = await service.evaluateLiveSignalBatch({
    stationId: testStations[2].id,
    detections: [s3.det],
    picks: s3.picks,
    peakVelMs: 0.00009,
    nowMs: s3.evalNowMs,
    stationsSnapshot: testStations,
  });
  assert.equal(resC.liveEvents.length, 1);
  const firstEventId = resC.liveEvents[0].internalId;
  assert.equal(resC.earlyCandidates[0].stage, 'preliminar');
  assert.equal(resC.earlyCandidates[0].linkedEventId, firstEventId);

  // Change threshold dynamically to 12.0 while event progresses (must NOT mutate old det's staLtaThresholdUsed = 7.0)
  service.setEnginePolicy({ staLtaTriggerRatio: 12.0 });

  // Progressive 4th station + S phase arrival -> updates SAME event (no duplicate!), preserves history
  const s4 = mkStaInputs(testStations[3], 13.5, true, 36_000);
  const resD = await service.evaluateLiveSignalBatch({
    stationId: testStations[3].id,
    detections: [s4.det],
    picks: s4.picks,
    peakVelMs: 0.00007,
    nowMs: s4.evalNowMs,
    stationsSnapshot: testStations,
  });
  assert.equal(resD.liveEvents.length, 1, '4th station must refine existing event without creating a duplicate');
  assert.equal(resD.liveEvents[0].internalId, firstEventId);
  assert.ok((resD.liveEvents[0].participatingStations?.length ?? 0) >= 4);
  assert.ok((resD.liveEvents[0].corrections?.length ?? 0) >= 1, 'Corrections history must be recorded');
  assert.equal(s1.det.staLtaThresholdUsed, 7.0, 'Historical detection retains original threshold 7.0');
  assert.equal(service.getEnginePolicy().staLtaTriggerRatio, 12.0);
});

test('computePipelineLatencyMetrics enforces honest UTC deltas (null stays null) and SeedLink beats FDSN polling cadence', () => {
  // When arrival/processing timestamps are missing, derived latencies MUST stay null (never invented)
  const partial = computePipelineLatencyMetrics({
    dataTimestampUtc: '2026-12-22T06:00:00.000Z',
    dataArrivalUtc: null,
    processingStartUtc: null,
    staLtaDetectionUtc: '2026-12-22T06:00:05.000Z',
  });
  assert.equal(partial.acquisitionLatencyMs, null);
  assert.equal(partial.processingLatencyMs, null);

  // Full SeedLink continuous vs FDSN periodic polling comparison
  const seedlinkLatency = computePipelineLatencyMetrics({
    dataTimestampUtc: '2026-12-22T06:00:00.000Z',
    sampleEndUtc: '2026-12-22T06:00:00.800Z',
    dataArrivalUtc: '2026-12-22T06:00:01.350Z',
    processingStartUtc: '2026-12-22T06:00:01.360Z',
    staLtaDetectionUtc: '2026-12-22T06:00:01.410Z',
    centralTransmissionUtc: '2026-12-22T06:00:01.430Z',
    candidateActivationUtc: '2026-12-22T06:00:01.460Z',
    preliminarySolutionUtc: '2026-12-22T06:00:01.520Z',
  });
  const fdsnPolledLatency = computePipelineLatencyMetrics({
    dataTimestampUtc: '2026-12-22T06:00:00.000Z',
    sampleEndUtc: '2026-12-22T06:00:00.800Z',
    dataArrivalUtc: '2026-12-22T06:00:11.800Z',
    processingStartUtc: '2026-12-22T06:00:11.810Z',
    staLtaDetectionUtc: '2026-12-22T06:00:11.870Z',
    centralTransmissionUtc: '2026-12-22T06:00:11.900Z',
    candidateActivationUtc: '2026-12-22T06:00:11.940Z',
    preliminarySolutionUtc: '2026-12-22T06:00:12.010Z',
  });

  assert.equal(seedlinkLatency.acquisitionLatencyMs, 1350);
  assert.equal(seedlinkLatency.packetTransportLatencyMs, 550);
  assert.equal(seedlinkLatency.processingLatencyMs, 50);
  assert.equal(seedlinkLatency.communicationLatencyMs, 20);
  assert.ok(
    (seedlinkLatency.totalLatencyToPreliminaryMs ?? 999999) <
      (fdsnPolledLatency.totalLatencyToPreliminaryMs ?? 0)
  );
});

test('Cluster Visual Repair (Tests 1-9): blinking stations, bright green Tetris boxes, lag tolerance, border stations, P+S clearance & audio preservation', () => {
  const nowMs = Date.UTC(2026, 11, 22, 12, 0, 0);
  const mkSta = (
    id: string,
    lat: number,
    lon: number,
    availabilityStatus: SeismicStation['availabilityStatus'] = 'transmision_confirmada',
    isExternalReference = false
  ): SeismicStation => {
    const [network, code] = id.split('.');
    return {
      id,
      network,
      code,
      name: `Estación ${id}`,
      latitude: lat,
      longitude: lon,
      elevationM: 120,
      institution: network === 'TC' ? 'OVSICORI' : 'UPA',
      locality: 'Panamá',
      province: 'Panamá',
      startDate: '2020-01-01',
      endDate: null,
      channels: ['HHZ'],
      sensorType: 'STS-2 Broadband',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: availabilityStatus !== 'no_disponible',
      availabilityStatus,
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: new Date(nowMs).toISOString(),
      infoSource: 'SeedLink',
      statusReason: 'Activa',
      isExternalReference,
    };
  };

  // Mix of Panama stations, border SeedLink reference station (TC.DRK0), delayed station, non-participating station, and offline station
  const cuBcip = mkSta('CU.BCIP', 9.16, -79.84, 'transmision_confirmada', false);
  const paBru2 = mkSta('PA.BRU2', 8.81, -82.58, 'transmision_confirmada', false);
  const tcDrk0 = mkSta('TC.DRK0', 8.68, -83.67, 'transmision_confirmada', true); // filtered out of visibleStations, present in clusterReferenceStations
  const amR9430 = mkSta('AM.R9430', 8.43, -82.43, 'retrasada', false);
  const amR1501 = mkSta('AM.R1501', 7.82, -80.42, 'transmision_confirmada', false);
  const paCalmNonPart = mkSta('PA.CALM', 9.01, -79.52, 'transmision_confirmada', false); // NOT participating
  const paOffOffline = mkSta('PA.OFF1', 8.15, -80.95, 'no_disponible', false); // Offline
  const allStations = [cuBcip, paBru2, tcDrk0, amR9430, amR1501, paCalmNonPart, paOffOffline];
  const visibleStationIds = new Set(allStations.filter((s) => !s.isExternalReference).map((s) => s.id));

  const mkDet = (id: string, lagSec: number, wallAgoSec = 2): DetectionResult => {
    const [network, station] = id.split('.');
    return {
      id: `det-${id}-${lagSec}`,
      network,
      station,
      channel: 'HHZ',
      detectedAtUtc: new Date(nowMs - lagSec * 1000).toISOString(),
      detectedAtWallUtc: new Date(nowMs - wallAgoSec * 1000).toISOString(),
      method: 'STA/LTA',
      parameters: 'STA=0.8s LTA=12s',
      staLtaRatio: 8.6,
      staLtaThresholdUsed: 7.0,
      quality: 'Alta',
      dataSource: 'SeedLink RingServer',
    };
  };

  // Test 1, 2, 3, 4: Simulated 3-station live cluster (including TC.DRK0 border station + 135s packet lag!)
  const det3 = [
    mkDet('CU.BCIP', 20, 2),
    mkDet('PA.BRU2', 135, 3), // >120s data lag, 3s wall clock arrival!
    mkDet('TC.DRK0', 18, 1),
  ];
  const state3 = resolveClusterVisualState({
    stations: allStations,
    visibleStationIds,
    detections: det3,
    earlyCandidates: [
      {
        candidateId: 'cand-sim-1',
        status: 'Clúster validado',
        stage: 'cluster_validado',
        createdAtUtc: new Date(nowMs - 20_000).toISOString(),
        updatedAtUtc: new Date(nowMs - 1000).toISOString(),
        stations: ['CU.BCIP', 'PA.BRU2', 'TC.DRK0'],
        picks: [
          { station: 'BCIP', network: 'CU', channel: 'HHZ', arrivalTimeUtc: new Date(nowMs - 20_000).toISOString(), phaseType: 'P', uncertaintySec: 0.1 },
          { station: 'BRU2', network: 'PA', channel: 'HHZ', arrivalTimeUtc: new Date(nowMs - 19_000).toISOString(), phaseType: 'P', uncertaintySec: 0.1 },
          { station: 'DRK0', network: 'TC', channel: 'HHZ', arrivalTimeUtc: new Date(nowMs - 18_000).toISOString(), phaseType: 'P', uncertaintySec: 0.2 },
        ],
        detections: det3,
        compatibilitySummary: {
          interStationDistKm: 110,
          observedDeltaSec: 12,
          maxPhysicalDeltaSec: 25,
          temporalMarginSec: 13,
          meanStaLtaRatio: 8.6,
          spPhasesCount: 3,
          clockSyncOk: true,
          notes: 'Simulación clúster 3 estaciones',
        },
        latencyMetrics: {
          dataTimestampUtc: null, dataArrivalUtc: null, processingStartUtc: null, staLtaDetectionUtc: null,
          centralTransmissionUtc: null, associationUtc: null, candidateActivationUtc: null, clusterValidationUtc: null,
          preliminarySolutionUtc: null, acquisitionLatencyMs: null, packetTransportLatencyMs: null, processingLatencyMs: null,
          communicationLatencyMs: null, associationLatencyMs: null, totalLatencyToCandidateMs: null, totalLatencyToPreliminaryMs: null,
        },
        updatesHistory: [],
      },
    ],
    clusterMinStations: 3,
    nowMs,
  });

  // Test 2: All 3 participating stations blink, including border station TC.DRK0 and lagged PA.BRU2
  assert.equal(state3.blinkingStationIds.size, 3);
  assert.ok(state3.blinkingStationIds.has('CU.BCIP'));
  assert.ok(state3.blinkingStationIds.has('PA.BRU2'));
  assert.ok(state3.blinkingStationIds.has('TC.DRK0'));
  assert.ok(state3.extraVisibleStationIds.has('TC.DRK0'), 'Border station participating in cluster renders transiently');

  // Test 4: Non-participating & offline stations do NOT blink
  assert.equal(state3.blinkingStationIds.has('PA.CALM'), false);
  assert.equal(state3.blinkingStationIds.has('PA.OFF1'), false);

  // Test 3: Corresponding green Tetris squares appear cleanly
  const cells3 = computeClusterSquareCells({
    activatedStations: state3.activatedStations,
    clusterMinStations: 3,
    pDetected: state3.pDetected,
    sDetected: state3.sDetected,
  });
  assert.equal(state3.pDetected, true);
  assert.equal(state3.sDetected, false);
  assert.equal(cells3.length, 3, 'Three separated stations generate 3 bright green Tetris squares');

  // Test 5 & 6a: Expanding to 5 stations updates both blinking and Tetris squares dynamically
  const det5 = [...det3, mkDet('AM.R9430', 12, 1), mkDet('AM.R1501', 10, 1)];
  const state5 = resolveClusterVisualState({
    stations: allStations,
    visibleStationIds,
    detections: det5,
    clusterMinStations: 3,
    nowMs,
  });
  assert.equal(state5.blinkingStationIds.size, 5);
  assert.ok(state5.blinkingStationIds.has('AM.R9430'));
  assert.ok(state5.blinkingStationIds.has('AM.R1501'));
  const cells5 = computeClusterSquareCells({
    activatedStations: state5.activatedStations,
    clusterMinStations: 3,
    pDetected: state5.pDetected,
    sDetected: state5.sDetected,
  });
  assert.ok(cells5.length > cells3.length, 'Adding distant stations expands Tetris squares');

  // Test 6b: Single close station reaching S-wave during wave playback must NOT prematurely destroy cluster boxes!
  const fakeEvent: SeismicEvent = {
    internalId: 'sim-cluster-wave-check',
    externalId: 'sim-cluster-wave-check',
    source: 'QuakePa Simulado',
    sourceCatalog: 'STA/LTA',
    originTimeUtc: new Date(nowMs - 20_000).toISOString(),
    receivedTimeUtc: new Date(nowMs - 2_000).toISOString(),
    latitude: 8.85,
    longitude: -82.55, // right next to PA.BRU2 (~5km!), ~128km from TC.DRK0, ~300km from CU.BCIP
    depthKm: 10,
    magnitude: 5.2,
    magnitudeType: 'ML',
    region: 'Chiriquí (Simulado)',
    province: 'Chiriquí',
    eventType: 'simulated_earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'simulado',
    observationCount: 3,
    isSimulated: true,
    revisions: [],
  };
  // At t = 25s: PA.BRU2, AM.R9430, TC.DRK0 have P reached; ONLY PA.BRU2 (~11km hyp => tS=3.3s) & AM.R9430 (~48km => tS=14.3s) have S reached (< 3 stations with S!)
  const stateMidWave = resolveClusterVisualState({
    stations: allStations,
    visibleStationIds,
    detections: [],
    selectedEvent: fakeEvent,
    waveElapsedSec: 25,
    waveFinished: false,
    wavePlaying: true,
    vpKmS: 5.8,
    vsKmS: 3.35,
    clusterMinStations: 3,
    nowMs,
  });
  assert.ok(stateMidWave.blinkingStationIds.size >= 3);
  assert.equal(stateMidWave.sDetected, false, '1 or 2 close stations hitting tS must NOT kill cluster squares prematurely');
  const midWaveCells = computeClusterSquareCells({
    activatedStations: stateMidWave.activatedStations,
    clusterMinStations: 3,
    pDetected: stateMidWave.pDetected,
    sDetected: stateMidWave.sDetected,
  });
  assert.ok(midWaveCells.length >= 2, 'Green squares remain visible until cluster completes S-wave');

  // At t = 95s: >= 3 stations have completed BOTH P and S -> squares disappear cleanly; at waveFinished blinking stops!
  const stateAfterClusterPS = resolveClusterVisualState({
    stations: allStations,
    visibleStationIds,
    detections: [],
    selectedEvent: fakeEvent,
    waveElapsedSec: 95,
    waveFinished: false,
    wavePlaying: true,
    vpKmS: 5.8,
    vsKmS: 3.35,
    clusterMinStations: 3,
    nowMs,
  });
  assert.equal(stateAfterClusterPS.sDetected, true);
  assert.equal(
    computeClusterSquareCells({
      activatedStations: stateAfterClusterPS.activatedStations,
      clusterMinStations: 3,
      pDetected: stateAfterClusterPS.pDetected,
      sDetected: stateAfterClusterPS.sDetected,
    }).length,
    0,
    'Cluster squares clear once >= clusterMinStations complete P+S'
  );

  const stateFinished = resolveClusterVisualState({
    stations: allStations,
    visibleStationIds,
    detections: [],
    selectedEvent: fakeEvent,
    waveElapsedSec: 120,
    waveFinished: true,
    wavePlaying: false,
    vpKmS: 5.8,
    vsKmS: 3.35,
    clusterMinStations: 3,
    nowMs,
  });
  assert.equal(stateFinished.blinkingStationIds.size, 0, 'Blinking stops cleanly when cluster/wave finishes');

  // Test 7: Periodic UI/telemetry station array refresh preserves cluster visuals without loss
  const refreshedStations = allStations.map((s) => ({ ...s, lastCheckUtc: new Date(nowMs + 3000).toISOString() }));
  const stateAfterRefresh = resolveClusterVisualState({
    stations: refreshedStations,
    visibleStationIds,
    detections: det3,
    clusterMinStations: 3,
    nowMs: nowMs + 3000,
  });
  assert.equal(stateAfterRefresh.blinkingStationIds.size, 3);
  assert.equal(
    computeClusterSquareCells({
      activatedStations: stateAfterRefresh.activatedStations,
      clusterMinStations: 3,
      pDetected: stateAfterRefresh.pDetected,
      sDetected: stateAfterRefresh.sDetected,
    }).length,
    3
  );

  // Test 8: Existing cluster_activacion audio decision remains untouched & identical
  const audioDecision = evaluateDetectionClusterAlert({
    incomingDetections: [mkDet('TC.DRK0', 2, 1)],
    recentDetections: [mkDet('CU.BCIP', 20, 2), mkDet('PA.BRU2', 15, 2)],
    clusterMinStations: 3,
    hasVisibleWavefront: false,
    nowMs,
  });
  assert.equal(audioDecision.isCluster, true);
  assert.equal(audioDecision.shouldPlayClusterSound, true);

  // Test 9: Original station coordinates remain unmodified
  assert.equal(cuBcip.latitude, 9.16);
  assert.equal(cuBcip.longitude, -79.84);
  assert.equal(tcDrk0.latitude, 8.68);
  assert.equal(tcDrk0.longitude, -83.67);
});

test('QuakePa 1.0.2 Christmas Edition: config versionada, persistencia personal, nieve fuera del mapa y respaldo seguro', () => {
  // Etiquetas exactas requeridas
  assert.equal(CHRISTMAS_EDITION_LABEL, 'QuakePa 1.0.5 Christmas Edition');
  assert.equal(CHRISTMAS_SETTING_LABEL, 'QuakePa Navideño');
  assert.equal(GLOBAL_CONFIG_VERSION, 2);
  assert.equal(GLOBAL_DEFAULT_SETTINGS.christmasEditionEnabled, true);

  // Usuario nuevo de la versión 1.0.2 inicia con QuakePa Navideño activado
  const fresh = resolveClientConfiguration({
    savedSettings: null,
    savedMeta: null,
  });
  assert.equal(fresh.isFirstVisit, true);
  assert.equal(fresh.settings.christmasEditionEnabled, true);
  assert.equal(fresh.meta.appliedGlobalVersion, 2);

  // Usuario existente de v1 con preferencias personales conserva TODO intacto y recibe solo la clave nueva
  const legacyV1User = {
    ...GLOBAL_DEFAULT_SETTINGS,
    theme: 'high_contrast' as const,
    mapStyle: 'negro' as const,
    staLtaTriggerRatio: 9.0,
    soundMasterVolume: 0.4,
  } as Record<string, unknown>;
  delete legacyV1User.christmasEditionEnabled;

  const migrated = resolveClientConfiguration({
    savedSettings: legacyV1User,
    savedMeta: {
      appliedGlobalVersion: 1,
      customizedPaths: ['theme', 'mapStyle', 'staLtaTriggerRatio', 'soundMasterVolume'],
      lastGlobalSyncUtc: '2026-12-20T00:00:00.000Z',
      lastPersonalChangeUtc: '2026-12-20T01:00:00.000Z',
    },
  });
  assert.equal(migrated.migratedNewVersion, true);
  assert.equal(migrated.settings.theme, 'high_contrast');
  assert.equal(migrated.settings.mapStyle, 'negro');
  assert.equal(migrated.settings.staLtaTriggerRatio, 9.0);
  assert.equal(migrated.settings.soundMasterVolume, 0.4);
  assert.equal(migrated.settings.christmasEditionEnabled, true);

  // Usuario que desactiva QuakePa Navideño conserva false tras recarga y futuras versiones
  const optedOut = resolveClientConfiguration({
    savedSettings: {
      ...migrated.settings,
      christmasEditionEnabled: false,
    },
    savedMeta: migrated.meta,
    globalVersion: 3,
  });
  assert.equal(optedOut.settings.christmasEditionEnabled, false);

  // Restricción estricta: nunca nieve sobre el mapa sísmico / Leaflet
  assert.equal(shouldRenderChristmasSnow({ active: true, surface: 'header' }), true);
  assert.equal(shouldRenderChristmasSnow({ active: true, surface: 'navigation' }), true);
  assert.equal(shouldRenderChristmasSnow({ active: true, surface: 'map' }), false);
  assert.equal(shouldRenderChristmasSnow({ active: true, surface: 'leaflet' }), false);
  assert.equal(shouldRenderChristmasSnow({ active: true, surface: 'operations_map' }), false);
  assert.equal(shouldRenderChristmasSnow({ active: false, surface: 'header' }), false);

  // Presupuesto liviano de animaciones para móvil y escritorio
  const desktopHeaderFlakes = getChristmasSnowflakes('header', 'desktop');
  const mobileHeaderFlakes = getChristmasSnowflakes('header', 'mobile');
  assert.ok(desktopHeaderFlakes.length <= 12);
  assert.ok(mobileHeaderFlakes.length < desktopHeaderFlakes.length);
  assert.ok(mobileHeaderFlakes.length <= 6);
  assert.ok(getChristmasLightBulbs(22).length === 22);

  // Respaldo seguro ante fallos del módulo decorativo
  assert.equal(resolveChristmasThemeActive({ enabled: true }), true);
  assert.equal(resolveChristmasThemeActive({ enabled: false }), false);
  assert.equal(resolveChristmasThemeActive({ enabled: true, hasError: true }), false);
  assert.equal(resolveChristmasThemeActive({ enabled: true, forceSimulateError: true }), false);
  assert.equal(detectChristmasFailureSimulation('?qp_christmas_fail=1'), true);
  assert.equal(detectChristmasFailureSimulation(''), false);
});

test('Progressive relocations and applyEventCorrection have NO hardcoded 2-version cap', () => {
  const mkSta = (
    idx: number,
    lat: number,
    lon: number,
    availabilityStatus: SeismicStation['availabilityStatus'] = 'desconocido',
    endDate: string | null = null
  ): SeismicStation => ({
    id: `PA.S${String(idx).padStart(2, '0')}`,
    network: 'PA',
    code: `S${String(idx).padStart(2, '0')}`,
    name: `Estación ${idx}`,
    latitude: lat,
    longitude: lon,
    elevationM: 50,
    institution: 'QuakePa Test',
    locality: 'Panamá',
    province: 'Panamá',
    startDate: '2024-01-01',
    endDate,
    channels: ['HHZ', 'HHN', 'HHE'],
    sensorType: 'Broadband',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: availabilityStatus === 'transmision_confirmada',
    availabilityStatus,
    lifecycleCategory:
      availabilityStatus === 'transmision_confirmada'
        ? 'tiempo_real_confirmada'
        : availabilityStatus === 'retrasada'
          ? 'retrasada'
          : endDate
            ? 'historica'
            : 'registrada',
    lastCheckUtc: '2026-12-22T12:00:00.000Z',
    infoSource: 'Test',
    statusReason: 'Test',
  });

  const refEvent = {
    latitude: 8.5,
    longitude: -80.2,
    depthKm: 12,
    originTimeUtc: '2026-12-22T12:00:00.000Z',
  };

  // Ring of 12 geometrically distributed stations around refEvent
  const ring12: SeismicStation[] = Array.from({ length: 12 }, (_, i) => {
    const angle = (i * 2 * Math.PI) / 12;
    const radiusDeg = 0.45 + (i % 3) * 0.25;
    return mkSta(
      i + 1,
      refEvent.latitude + Math.sin(angle) * radiusDeg,
      refEvent.longitude + Math.cos(angle) * radiusDeg,
      i < 4 ? 'transmision_confirmada' : i < 7 ? 'retrasada' : 'desconocido'
    );
  });

  // 1) <3 active stations refuses cleanly
  const r2 = runProgressiveRelocationPasses({
    refEvent,
    stations: ring12.slice(0, 2),
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  assert.equal(r2.solutions.length, 0);

  // 2) Exactly 3 active stations yields 1 version (v1)
  const r3 = runProgressiveRelocationPasses({
    refEvent,
    stations: ring12.slice(0, 3),
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  assert.equal(r3.solutions.length, 1);
  assert.equal(r3.solutions[0].version, 1);

  // 3) 8 active stations yields 6 progressive versions (v1..v6, strictly > 2)
  const r8 = runProgressiveRelocationPasses({
    refEvent,
    stations: ring12.slice(0, 8),
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  assert.equal(r8.solutions.length, 6);
  assert.deepEqual(
    r8.solutions.map((s) => s.version),
    [1, 2, 3, 4, 5, 6]
  );

  // 4) 12 active stations yields 10 progressive versions (v1..v10, no 5-station or 2-version cap)
  const r12 = runProgressiveRelocationPasses({
    refEvent,
    stations: ring12,
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  assert.equal(r12.orderedStations.length, 12);
  assert.equal(r12.onlineStationCount, 7);
  assert.equal(r12.solutions.length, 10);
  assert.deepEqual(
    r12.solutions.map((s) => s.version),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  );
  assert.equal(r12.solutions[9].stationCount, 12);

  // 5) Ended/historical stations excluded; online/delayed prioritized before metadata-only
  const endedSta = mkSta(99, 8.51, -80.21, 'desconocido', '2020-01-01');
  const metadataClose = mkSta(50, 8.505, -80.205, 'desconocido', null);
  const onlineFar = mkSta(51, 9.1, -79.6, 'transmision_confirmada', null);
  const delayedMid = mkSta(52, 8.9, -80.5, 'retrasada', null);
  const rMix = runProgressiveRelocationPasses({
    refEvent,
    stations: [endedSta, metadataClose, onlineFar, delayedMid],
    vpKmS: 5.8,
    vsKmS: 3.35,
  });
  assert.equal(rMix.orderedStations.some((s) => s.id === 'PA.S99'), false);
  assert.deepEqual(
    rMix.orderedStations.map((s) => s.id),
    ['PA.S51', 'PA.S52', 'PA.S50']
  );

  // 6) applyEventCorrection supports 15 sequential updates -> 15 corrections, 16 versions
  let ev: SeismicEvent = {
    internalId: 'qp-live-unlimited-test',
    externalId: 'qp-live-unlimited-test',
    source: 'QuakePa Detección En Vivo',
    sourceCatalog: 'STA/LTA MiniSEED Multi-Estación',
    originTimeUtc: '2026-12-22T12:00:00.000Z',
    receivedTimeUtc: '2026-12-22T12:00:05.000Z',
    latitude: 8.5,
    longitude: -80.2,
    depthKm: 10,
    magnitude: 3.5,
    magnitudeType: 'ML',
    region: 'Coclé, Panamá',
    province: 'Coclé',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 3,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-22T12:00:05.000Z',
        source: 'QuakePa STA/LTA v1',
        latitude: 8.5,
        longitude: -80.2,
        depthKm: 10,
        magnitude: 3.5,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'Solución inicial con 3 estaciones',
        classification: 'calculado',
      },
    ],
    corrections: [],
  };

  for (let i = 1; i <= 15; i++) {
    const res = applyEventCorrection(ev, {
      sourceStationOrAgency: `QuakePa STA/LTA (${3 + i} estaciones)`,
      timestampUtc: new Date(Date.parse('2026-12-22T12:00:05.000Z') + i * 2000).toISOString(),
      newLatitude: 8.5 + i * 0.005,
      newLongitude: -80.2 - i * 0.004,
      newDepthKm: 10 + i * 0.5,
      newMagnitude: 3.5 + i * 0.05,
      newRmsSec: Math.max(0.1, 0.8 - i * 0.03),
      newQuality: i >= 6 ? 'A' : 'B',
      notes: `Actualización automática ${i}`,
    });
    ev = res.updatedEvent;
  }

  assert.equal(ev.corrections?.length, 15);
  assert.equal(ev.revisions.length, 16);
  assert.deepEqual(
    ev.revisions.map((r) => r.version),
    Array.from({ length: 16 }, (_, idx) => idx + 1)
  );
  assert.deepEqual(
    ev.corrections?.map((c) => c.correctionNumber),
    Array.from({ length: 15 }, (_, idx) => idx + 1)
  );
});

test('parseCapsMetadataMessage y parseCapsBinaryFrames decodifican tramas MSEED y RAW/INT32 en Raspberry Shake CAPS', () => {
  // Handshake string non-JSON returns empty object cleanly
  assert.deepEqual(parseCapsMetadataMessage('caps 2.0 server'), {});

  const metaRes = parseCapsMetadataMessage(
    JSON.stringify({
      REQUESTS: {
        ID: 7,
        SID: 'AM.R038E.00.EHZ',
        FMT: 'MSEED',
        SFREQ: 100,
        SFREQDIV: 1,
      },
    })
  );
  assert.equal(metaRes.meta?.ID, 7);
  assert.equal(metaRes.meta?.SID, 'AM.R038E.00.EHZ');

  const eodRes = parseCapsMetadataMessage(JSON.stringify({ STATUS: { MSG: 'EOD' } }));
  assert.equal(eodRes.isEndOfData, true);

  // Build valid 512-byte MiniSEED block at 100 Hz for AM.R038E.00.EHZ
  const makeRsMiniSeed512 = (startMs: number, samples: number[]): Buffer => {
    const rec = Buffer.alloc(512);
    rec.write('000001D ', 0, 'ascii');
    rec.write('R038EEHZ00AM', 8, 'ascii');
    const d = new Date(startMs);
    const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
    const doy = Math.floor((startMs - yearStart) / 86_400_000) + 1;
    rec.writeUInt16BE(d.getUTCFullYear(), 20);
    rec.writeUInt16BE(doy, 22);
    rec[24] = d.getUTCHours();
    rec[25] = d.getUTCMinutes();
    rec[26] = d.getUTCSeconds();
    rec.writeUInt16BE((d.getUTCMilliseconds() * 10) % 10000, 28);
    rec.writeUInt16BE(samples.length, 30);
    rec.writeInt16BE(100, 32); // 100 Hz
    rec.writeInt16BE(1, 34);
    rec.writeUInt16BE(64, 44);
    rec.writeUInt16BE(48, 46);
    rec.writeUInt16BE(1000, 48);
    rec.writeUInt16BE(0, 50);
    rec[52] = 3; // int32 big-endian
    rec[53] = 1;
    rec[54] = 9; // 512 bytes
    for (let i = 0; i < samples.length && 64 + i * 4 + 4 <= 512; i++) {
      rec.writeInt32BE(samples[i], 64 + i * 4);
    }
    return rec;
  };

  const baseMs = Date.now() - 2_000;
  const mseedPayload = makeRsMiniSeed512(baseMs, [100, -250, 420, -180, 95, 310, -400, 120]);
  const capsMseedFrame = Buffer.alloc(6 + mseedPayload.length);
  capsMseedFrame.writeInt16LE(7, 0);
  capsMseedFrame.writeInt32LE(mseedPayload.length, 2);
  mseedPayload.copy(capsMseedFrame, 6);

  // Build RAW/INT32 binary frame for AM.RE9F3.00.EHZ
  const rawSamples = [15, -22, 405, -610, 290];
  const rawPayload = Buffer.alloc(12 + rawSamples.length * 4);
  const rawSec = Math.floor(baseMs / 1000);
  const rawUsec = (baseMs % 1000) * 1000;
  rawPayload.writeUInt32LE(rawSec >>> 0, 0);
  rawPayload.writeInt32LE(Math.floor(rawSec / 4294967296), 4);
  rawPayload.writeUInt32LE(rawUsec, 8);
  rawSamples.forEach((v, idx) => rawPayload.writeInt32LE(v, 12 + idx * 4));

  const capsRawFrame = Buffer.alloc(6 + rawPayload.length);
  capsRawFrame.writeInt16LE(8, 0);
  capsRawFrame.writeInt32LE(rawPayload.length, 2);
  rawPayload.copy(capsRawFrame, 6);

  const combined = Buffer.concat([capsMseedFrame, capsRawFrame]);
  const ab = combined.buffer.slice(combined.byteOffset, combined.byteOffset + combined.byteLength);

  const metaById = new Map<number, CapsRequestMeta>([
    [7, metaRes.meta!],
    [
      8,
      {
        ID: 8,
        SID: 'AM.RE9F3.00.EHZ',
        FMT: 'RAW/INT32',
        SFREQ: 100,
        SFREQDIV: 1,
      },
    ],
  ]);

  const decoded = parseCapsBinaryFrames(ab, metaById);
  assert.equal(decoded.length, 2);
  assert.equal(decoded[0].streamId, 'AM.R038E');
  assert.equal(decoded[0].sampleRate, 100);
  assert.equal(decoded[0].sampleCount, 8);
  assert.deepEqual(decoded[0].samples, [100, -250, 420, -180, 95, 310, -400, 120]);

  assert.equal(decoded[1].streamId, 'AM.RE9F3');
  assert.equal(decoded[1].channel, 'EHZ');
  assert.equal(decoded[1].sampleRate, 100);
  assert.deepEqual(decoded[1].samples, rawSamples);
});

test('RaspberryShakeCapsClient detecta STA/LTA causal en Azuero (AM.R038E) y triangula Azuero + Panamá (< 5 s)', async () => {
  const batches: Array<{
    stationId: string;
    latencySec: number | null;
    detections: DetectionResult[];
    picks: PhasePick[];
  }> = [];

  const capsClient = new RaspberryShakeCapsClient({
    stations: [
      {
        network: 'AM',
        code: 'R038E',
        location: '00',
        channel: 'EHZ',
        latitude: 7.955,
        longitude: -80.4137,
        scaleCountsPerMs: 3.6e8,
        name: 'Raspberry Shake Chitré / Azuero',
        locality: 'Chitré',
        province: 'Herrera',
      },
    ],
    staLtaTriggerRatio: 7.0,
    onBatchProcessed: (batch) => {
      batches.push({
        stationId: batch.stationId,
        latencySec: batch.telemetry.latencySec,
        detections: batch.detections,
        picks: batch.picks,
      });
    },
    onTelemetryChanged: () => {},
  });

  // Feed 23s of 100 Hz continuous CAPS packets (t=0..18s quiet background ~20 counts, t=19..23s P wave ~500 counts)
  const sr = 100;
  const startBaseMs = Date.now() - 24_000;
  for (let sec = 0; sec < 23; sec++) {
    const samples: number[] = [];
    for (let j = 0; j < sr; j++) {
      const idx = sec * sr + j;
      const t = idx / sr;
      const noise = 18 * Math.sin(2 * Math.PI * 3.1 * t) + 5 * Math.cos(2 * Math.PI * 6.3 * t);
      const quake = t >= 19 ? 540 * Math.sin(2 * Math.PI * 4.7 * (t - 19)) : 0;
      samples.push(Math.round(noise + quake));
    }
    const frameStartMs = startBaseMs + sec * 1000;
    const frameEndMs = frameStartMs + ((sr - 1) / sr) * 1000;
    capsClient.handleDecodedFrame({
      streamId: 'AM.R038E',
      network: 'AM',
      station: 'R038E',
      location: '00',
      channel: 'EHZ',
      startTimeUtc: new Date(frameStartMs).toISOString(),
      lastSampleTimeUtc: new Date(frameEndMs).toISOString(),
      sampleRate: sr,
      sampleCount: sr,
      samples,
    });
  }

  const allDets = batches.flatMap((b) => b.detections);
  const allPicks = batches.flatMap((b) => b.picks);
  assert.ok(allDets.length >= 1, 'CAPS client must emit causal STA/LTA detection for AM.R038E');
  assert.equal(allDets[0].dataSource, 'Raspberry Shake CAPS');
  assert.ok(allPicks.some((p) => p.phaseType === 'P' && p.station === 'R038E'));
  const snap = capsClient.getTelemetrySnapshot();
  assert.equal(snap[0].stationId, 'AM.R038E');
  assert.ok((snap[0].latencySec ?? 99) < 5.0, `Expected <5s live latency, got ${snap[0].latencySec}`);

  // Verify Azuero (AM.R038E + AM.RE9F3) + Panama (AM.R0B80) + Chiriqui (AM.S9BF0) triangulation
  const service = new SeismicBackendService({ persistToDisk: false });
  service.setEnginePolicy({ staLtaTriggerRatio: 7.0, clusterMinStations: 3 });

  const mkCapsSta = (id: string, lat: number, lon: number, province: string): SeismicStation => {
    const [network, code] = id.split('.');
    return {
      id,
      network,
      code,
      name: `RS ${code}`,
      latitude: lat,
      longitude: lon,
      elevationM: 50,
      institution: 'Raspberry Shake',
      locality: province,
      province,
      startDate: '2026-01-01',
      endDate: null,
      channels: ['EHZ'],
      sensorType: 'Geófono 4.5 Hz',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'retrasada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: new Date().toISOString(),
      infoSource: 'Raspberry Shake CAPS',
      statusReason: 'CAPS activo <2s',
    };
  };

  const azueroNet: SeismicStation[] = [
    mkCapsSta('AM.R038E', 7.955, -80.4137, 'Herrera'),
    mkCapsSta('AM.RE9F3', 7.6847, -80.6978, 'Los Santos'),
    mkCapsSta('AM.R0B80', 8.973, -79.5228, 'Panamá'),
    mkCapsSta('AM.S9BF0', 8.4955, -82.4096, 'Chiriquí'),
  ];

  const trueLat = 7.82;
  const trueLon = -80.52;
  const trueDepth = 12;
  const originMs = Date.now() - 45_000;

  let finalRes: Awaited<ReturnType<typeof service.evaluateLiveSignalBatch>> | null = null;
  for (const sta of azueroNet) {
    const distKm = haversineKm(trueLat, trueLon, sta.latitude, sta.longitude);
    const pSec = predictPanamaTravelTimeSec(distKm, trueDepth, 5.8, 3.5, 'P');
    const sSec = predictPanamaTravelTimeSec(distKm, trueDepth, 5.8, 3.5, 'S');
    const pMs = originMs + Math.round(pSec * 1000);
    const sMs = originMs + Math.round(sSec * 1000);
    const det: DetectionResult = {
      id: `det-azuero-${sta.id}`,
      station: sta.code,
      network: sta.network,
      channel: 'EHZ',
      detectedAtUtc: new Date(pMs).toISOString(),
      method: 'STA/LTA',
      parameters: 'STA=1.0s, LTA=15.0s, Umbral=7.0',
      packetArrivalUtc: new Date(pMs + 1_100).toISOString(),
      sampleEndUtc: new Date(pMs + 200).toISOString(),
      processingStartUtc: new Date(pMs + 1_105).toISOString(),
      detectedAtWallUtc: new Date(pMs + 1_120).toISOString(),
      staLtaRatio: 11.4,
      staLtaThresholdUsed: 7.0,
      quality: 'Alta',
      dataSource: 'Raspberry Shake CAPS',
    };
    const pPick: PhasePick = {
      id: `pick-p-${sta.id}`,
      station: sta.code,
      network: sta.network,
      channel: 'EHZ',
      arrivalTimeUtc: new Date(pMs).toISOString(),
      phaseType: 'P',
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.15,
      method: 'STA/LTA causal',
      snr: 11.4,
    };
    const sPick: PhasePick = {
      id: `pick-s-${sta.id}`,
      station: sta.code,
      network: sta.network,
      channel: 'EHZ',
      arrivalTimeUtc: new Date(sMs).toISOString(),
      phaseType: 'S',
      quality: 'Emergente (e)',
      uncertaintySec: 0.35,
      method: 'Envolvente S',
      snr: 12.1,
    };
    finalRes = await service.evaluateLiveSignalBatch({
      stationId: sta.id,
      detections: [det],
      picks: [pPick, sPick],
      peakVelMs: 0.00025,
      nowMs: Math.max(sMs + 1_200, originMs + 38_000),
      stationsSnapshot: azueroNet,
    });
  }

  assert.ok(finalRes);
  assert.equal(finalRes.liveEvents.length, 1, 'Azuero + Panama + Chiriqui CAPS picks localize 1 live earthquake');
  const locErrKm = haversineKm(trueLat, trueLon, finalRes.liveEvents[0].latitude, finalRes.liveEvents[0].longitude);
  assert.ok(locErrKm < 35, `Expected Azuero triangulation within 35km, got ${locErrKm.toFixed(1)}km`);
  assert.ok(finalRes.liveEvents[0].participatingStations?.includes('AM.R038E'));
  assert.ok(finalRes.liveEvents[0].participatingStations?.includes('AM.RE9F3'));
  assert.ok(finalRes.liveEvents[0].participatingStations?.includes('AM.R0B80'));
});

test('consolidateCatalogEvents merges mislocated 248km Chiriqui UNA/ke EMSC event into reviewed Los Santos USGS bulletin', () => {
  const usgsLosSantos: SeismicEvent = {
    internalId: 'qp-usgs-us7000u804',
    externalId: 'us7000u804',
    source: 'USGS',
    sourceCatalog: 'USGS NEIC',
    originTimeUtc: '2026-12-23T00:45:13.918Z',
    receivedTimeUtc: '2026-12-23T00:55:00.000Z',
    latitude: 7.406,
    longitude: -80.3572,
    depthKm: 10,
    magnitude: 4.7,
    magnitudeType: 'mb',
    region: '16 km SE of Pedasí, Panama',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    rawStatus: 'reviewed',
    isInstitutionalPreliminary: false,
    classification: 'publicado_institucional',
    observationCount: 38,
    officialUrl: 'https://earthquake.usgs.gov/earthquakes/eventpage/us7000u804',
    revisions: [],
  };

  const emscChiriquiGhost: SeismicEvent = {
    internalId: 'qp-emsc-20261223_0000027',
    externalId: '20261223_0000027',
    source: 'EMSC',
    sourceCatalog: 'EMSC-RTS',
    originTimeUtc: '2026-12-23T00:45:46.000Z',
    receivedTimeUtc: '2026-12-23T00:48:00.000Z',
    latitude: 8.2226,
    longitude: -82.4547,
    depthKm: 10,
    magnitude: 4.9,
    magnitudeType: 'm',
    region: 'PANAMA',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    rawStatus: 'UNA/ke',
    isInstitutionalPreliminary: false,
    classification: 'publicado_institucional',
    observationCount: null,
    officialUrl: 'https://www.seismicportal.eu/event/?id=20261223_0000027',
    revisions: [],
  };

  const emscSecondId: SeismicEvent = {
    internalId: 'qp-emsc-20261223_0000068',
    externalId: '20261223_0000068',
    source: 'EMSC',
    sourceCatalog: 'EMSC-RTS',
    originTimeUtc: '2026-12-23T00:45:13.990Z',
    receivedTimeUtc: '2026-12-23T00:50:00.000Z',
    latitude: 7.42,
    longitude: -80.38,
    depthKm: 10,
    magnitude: 4.7,
    magnitudeType: 'mb',
    region: 'PANAMA',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    rawStatus: 'GFZ/ke',
    isInstitutionalPreliminary: false,
    classification: 'publicado_institucional',
    observationCount: null,
    revisions: [],
  };

  assert.equal(isUntrustedEmscLocation(emscChiriquiGhost), true);
  assert.equal(isEmscIgcAuthority(emscChiriquiGhost), false);

  const merged = consolidateCatalogEvents([emscChiriquiGhost, emscSecondId, usgsLosSantos]);
  assert.equal(merged.length, 1, '248 km mislocated UNA/ke Chiriquí ghost must merge into USGS Los Santos even when another EMSC ID is present');
  assert.equal(merged[0].internalId, 'qp-usgs-us7000u804');
  assert.equal(merged[0].province, 'Los Santos');
  assert.equal(merged[0].supersededIds?.includes('qp-emsc-20261223_0000027'), true);
  assert.equal(merged[0].supersededIds?.includes('qp-emsc-20261223_0000068'), true);
});

test('QuakePa own epicenter supersedes untrusted non-IGC EMSC while adopting EMSC metadata, and IGC/USGS later supersedes QuakePa', () => {
  const quakepaLive: SeismicEvent = {
    internalId: 'qp-live-1766450000000',
    externalId: 'qp-live-1766450000000',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'SeedLink MiniSEED Continuo',
    originTimeUtc: '2026-12-23T00:45:16.000Z',
    receivedTimeUtc: '2026-12-23T00:45:34.000Z',
    latitude: 7.45,
    longitude: -80.4,
    depthKm: 12,
    magnitude: null,
    magnitudeType: 'ML',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 6,
    participatingStations: ['AM.R038E', 'AM.RE9F3', 'AM.R0B80'],
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-23T00:45:34.000Z',
        source: 'QuakePa CAPS En Vivo',
        latitude: 7.45,
        longitude: -80.4,
        depthKm: 12,
        magnitude: null,
        magnitudeType: 'ML',
        status: 'Localización hipocentral preliminar',
        notes: 'Solución local en Península de Azuero',
        classification: 'calculado',
      },
    ],
    corrections: [],
  };

  const untrustedEmsc: SeismicEvent = {
    internalId: 'qp-emsc-misloc-1',
    externalId: 'misloc-1',
    source: 'EMSC',
    sourceCatalog: 'EMSC-RTS',
    originTimeUtc: '2026-12-23T00:45:46.000Z',
    receivedTimeUtc: '2026-12-23T00:47:00.000Z',
    latitude: 8.2226,
    longitude: -82.4547,
    depthKm: 10,
    magnitude: 4.9,
    magnitudeType: 'm',
    region: 'PANAMA',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    rawStatus: 'UNA/ke',
    isInstitutionalPreliminary: false,
    classification: 'publicado_institucional',
    observationCount: null,
    officialUrl: 'https://www.seismicportal.eu/event/?id=misloc-1',
    revisions: [],
  };

  // Step 1: Untrusted EMSC arrives -> QuakePa keeps Azuero epicenter, drops EMSC Chiriquí ghost, adopts M 4.9
  const step1 = reconcileLiveEventsWithInstitutionalBulletins(
    [quakepaLive],
    [untrustedEmsc],
    '2026-12-23T00:47:05.000Z'
  );
  assert.equal(step1.remainingLiveEvents.length, 1);
  assert.equal(step1.updatedInstitutionalEvents.length, 0, 'Untrusted EMSC duplicate removed from catalog');
  const kept = step1.remainingLiveEvents[0];
  assert.equal(kept.latitude, 7.45);
  assert.equal(kept.longitude, -80.4);
  assert.equal(kept.province, 'Los Santos');
  assert.equal(kept.magnitude, 4.9);
  assert.equal(kept.magnitudeType, 'm');
  assert.equal(kept.officialUrl, 'https://www.seismicportal.eu/event/?id=misloc-1');
  assert.ok((kept.mmiMap?.length ?? 0) === 13);
  assert.equal(kept.mmiMap![0].province, 'Los Santos');

  // Step 1b: Idempotency check on repeated catalog polls
  const step1Repeat = reconcileLiveEventsWithInstitutionalBulletins(
    step1.remainingLiveEvents,
    [untrustedEmsc],
    '2026-12-23T00:47:15.000Z'
  );
  assert.equal(step1Repeat.remainingLiveEvents[0].revisions.length, kept.revisions.length);
  assert.equal(step1Repeat.remainingLiveEvents[0].corrections?.length, kept.corrections?.length);

  // Step 2: Authoritative IGC/ke arrives via EMSC -> replaces QuakePa location cleanly
  const igcEmsc: SeismicEvent = {
    internalId: 'qp-emsc-igc-1',
    externalId: 'igc-1',
    source: 'EMSC',
    sourceCatalog: 'EMSC-RTS',
    originTimeUtc: '2026-12-23T00:45:14.000Z',
    receivedTimeUtc: '2026-12-23T00:52:00.000Z',
    latitude: 7.41,
    longitude: -80.36,
    depthKm: 14,
    magnitude: 4.8,
    magnitudeType: 'm',
    region: 'PANAMA',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    rawStatus: 'IGC/ke',
    isInstitutionalPreliminary: false,
    classification: 'publicado_institucional',
    observationCount: 15,
    revisions: [],
  };

  assert.equal(isEmscIgcAuthority(igcEmsc), true);
  assert.equal(isUntrustedEmscLocation(igcEmsc), false);

  const step2 = reconcileLiveEventsWithInstitutionalBulletins(
    step1Repeat.remainingLiveEvents,
    [igcEmsc],
    '2026-12-23T00:52:05.000Z'
  );
  assert.equal(step2.remainingLiveEvents.length, 0, 'Authoritative IGC replaces QuakePa solution');
  assert.equal(step2.updatedInstitutionalEvents[0].latitude, 7.41);
  assert.equal(step2.updatedInstitutionalEvents[0].status, 'Evento revisado por fuente institucional');
  assert.ok(step2.updatedInstitutionalEvents[0].supersededIds?.includes('qp-emsc-misloc-1'));
});

test('runProgressiveRelocationPasses with onlyMaterialChanges skips redundant no-op versions', () => {
  const mkSta = (idx: number, lat: number, lon: number): SeismicStation => ({
    id: `PA.T${String(idx).padStart(2, '0')}`,
    network: 'PA',
    code: `T${String(idx).padStart(2, '0')}`,
    name: `Estación T${idx}`,
    latitude: lat,
    longitude: lon,
    elevationM: 50,
    institution: 'Test',
    locality: 'Los Santos',
    province: 'Los Santos',
    startDate: '2024-01-01',
    endDate: null,
    channels: ['HHZ', 'HHN', 'HHE'],
    sensorType: 'Broadband',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: idx < 5,
    availabilityStatus: idx < 5 ? 'transmision_confirmada' : 'desconocido',
    lifecycleCategory: idx < 5 ? 'tiempo_real_confirmada' : 'registrada',
    lastCheckUtc: '2026-12-23T00:00:00.000Z',
    infoSource: 'Test',
    statusReason: 'Test',
  });

  const refEvent = {
    latitude: 7.5,
    longitude: -80.4,
    depthKm: 12,
    originTimeUtc: '2026-12-23T00:45:00.000Z',
  };

  // First 5 stations well-distributed, next 20 clustered nearly identically near David/Chiriquí
  const stations: SeismicStation[] = [
    mkSta(1, 7.9, -80.4),
    mkSta(2, 7.5, -80.9),
    mkSta(3, 8.2, -79.6),
    mkSta(4, 7.2, -80.1),
    mkSta(5, 8.5, -82.4),
    ...Array.from({ length: 20 }, (_, i) => mkSta(6 + i, 8.5 + i * 0.0005, -82.4 + i * 0.0005)),
  ];

  const allPasses = runProgressiveRelocationPasses({
    refEvent,
    stations,
    vpKmS: 5.8,
    vsKmS: 3.35,
    onlyMaterialChanges: false,
  });
  const materialPasses = runProgressiveRelocationPasses({
    refEvent,
    stations,
    vpKmS: 5.8,
    vsKmS: 3.35,
    onlyMaterialChanges: true,
  });

  assert.equal(allPasses.solutions.length, 23);
  assert.ok(
    materialPasses.solutions.length < 10,
    `Expected redundant clustered passes omitted, got ${materialPasses.solutions.length}`
  );
  assert.deepEqual(
    materialPasses.solutions.map((s) => s.version),
    materialPasses.solutions.map((_, idx) => idx + 1)
  );
});

test('runStaLtaDetector safely returns empty results for invalid startTimeUtc', () => {
  const sampleRate = 20;
  const samples = new Array(sampleRate * 25).fill(0).map((_, i) => Math.sin(i * 0.5) * 20);
  const res = runStaLtaDetector(
    samples,
    sampleRate,
    'not-a-valid-date',
    'CU',
    'BCIP',
    'BHZ',
    'FDSN Dataselect (MiniSEED)'
  );
  assert.deepEqual(res.detections, []);
  assert.deepEqual(res.picks, []);
});

test('falseEventFilter discards spurious M4.65 P-only event when nearby online stations stay silent', () => {
  const originUtc = '2026-12-23T20:21:35.418Z';
  const nowMs = new Date('2026-12-23T20:29:35.418Z').getTime(); // 8 min later
  const mkOnlineSta = (
    network: string,
    code: string,
    lat: number,
    lon: number,
    latencySec = 2.0
  ): SeismicStation => ({
    id: `${network}.${code}`,
    network,
    code,
    name: `${network}.${code}`,
    latitude: lat,
    longitude: lon,
    elevationM: 50,
    institution: network,
    locality: 'Panamá',
    province: 'Panamá',
    startDate: null,
    endDate: null,
    channels: ['EHZ'],
    sensorType: network === 'CU' ? 'STS-2 Broadband' : 'Geófono 4.5 Hz',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: true,
    availabilityStatus: 'retrasada',
    lifecycleCategory: 'tiempo_real_confirmada',
    lastCheckUtc: originUtc,
    infoSource: 'Test',
    statusReason: 'OK',
    seedlink: {
      stationId: `${network}.${code}`,
      network,
      station: code,
      location: '00',
      channel: 'EHZ',
      serverHost: 'test',
      port: 18000,
      state: 'datos_retrasados',
      stateReason: 'Datos retrasados de prueba',
      connectedAtUtc: originUtc,
      lastPacketAtUtc: originUtc,
      lastSampleAtUtc: originUtc,
      latencySec,
      packetsReceived: 100,
      samplesReceived: 1000,
      sampleRateHz: 100,
      lastSequenceHex: '000001',
      reconnectCount: 0,
      usingFdsnFallback: false,
      lastError: null,
    },
  });

  const stations: SeismicStation[] = [
    mkOnlineSta('AM', 'RFA73', 8.5, -82.4),
    mkOnlineSta('AM', 'RE9F3', 7.8, -80.2),
    mkOnlineSta('AM', 'R2DC8', 8.4, -82.3),
    mkOnlineSta('AM', 'R038E', 8.0, -80.4, 2.8),
    mkOnlineSta('AM', 'R0B80', 8.98, -79.52, 1.7),
    mkOnlineSta('CU', 'BCIP', 9.16, -79.84, 8.0),
  ];

  const falseLiveEvent: SeismicEvent = {
    internalId: 'qp-live-1798057328715',
    externalId: 'qp-live-1798057328715',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'QuakePa',
    originTimeUtc: originUtc,
    receivedTimeUtc: originUtc,
    latitude: 8.2204,
    longitude: -80.8366,
    depthKm: 12,
    magnitude: 4.65,
    magnitudeType: 'ML',
    region: 'Panamá',
    province: 'Veraguas',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 3,
    revisions: [],
    rmsSec: 0.749,
    uncertaintyKm: 47.7,
    azimuthalGapDeg: 240,
    quality: 'C',
    participatingPhases: [
      { network: 'AM', station: 'RFA73', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'RE9F3', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'R2DC8', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
    ],
  };

  const res = evaluateLiveEventDiscardCandidate({
    event: falseLiveEvent,
    stations,
    nowMs,
  });
  // Automatic discard is permanently disabled: QuakePa live events must NEVER be auto-discarded
  assert.equal(res.shouldDiscard, false);
  assert.equal(res.stationCount, 3);
  assert.equal(res.sPhaseCount, 0);

  // Manual discard archive builder still works when explicitly triggered by operator
  const record = buildDiscardedEventRecord(
    falseLiveEvent,
    { ...res, ruleCode: 'manual', reason: 'Archivo manual de prueba' },
    new Date(nowMs).toISOString(),
    { discardOrigin: 'manual' }
  );
  assert.equal(record.internalId, 'qp-live-1798057328715');
  assert.equal(record.discardOrigin, 'manual');
  assert.deepEqual(filterOutDiscardedEvents([falseLiveEvent], [record.internalId]), []);
});

test('falseEventFilter protects fresh, well-constrained, and institutional events from discard', () => {
  const originUtc = '2026-12-23T20:20:00.000Z';
  const baseEvent: SeismicEvent = {
    internalId: 'qp-live-real-1',
    externalId: 'qp-live-real-1',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'QuakePa',
    originTimeUtc: originUtc,
    receivedTimeUtc: originUtc,
    latitude: 8.2,
    longitude: -80.8,
    depthKm: 12,
    magnitude: 4.6,
    magnitudeType: 'ML',
    region: 'Panamá',
    province: 'Veraguas',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 4,
    revisions: [],
    rmsSec: 0.4,
    uncertaintyKm: 12,
    azimuthalGapDeg: 110,
    quality: 'B',
    participatingPhases: [
      { network: 'AM', station: 'RFA73', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'RE9F3', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'R2DC8', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'R038E', channel: 'EHZ', phaseType: 'S', arrivalTimeUtc: originUtc, uncertaintySec: 0.3 },
    ],
  };

  // 1) >= 4 stations with S phase and quality B inside the 5-minute window for M >= 4.5
  assert.equal(
    evaluateLiveEventDiscardCandidate({
      event: baseEvent,
      stations: [],
      nowMs: new Date(originUtc).getTime() + 240_000,
    }).shouldDiscard,
    false
  );

  // 1b) Automatic discard disabled: M >= 4.5 with NO agency publication after 5 min stays protected
  const m46Timeout = evaluateLiveEventDiscardCandidate({
    event: baseEvent,
    stations: [],
    nowMs: new Date(originUtc).getTime() + 300_000,
  });
  assert.equal(m46Timeout.shouldDiscard, false);

  // 1c) M >= 4.5 past 5 min WITH an institutional correction stays protected
  const m46WithCorrection = evaluateLiveEventDiscardCandidate({
    event: {
      ...baseEvent,
      corrections: [
        {
          correctionNumber: 1,
          label: 'Corrección N°1',
          timestampUtc: '2026-12-23T20:23:00.000Z',
          sourceStationOrAgency: 'EMSC (preliminar)',
          previousMag: 4.6,
          newMag: 4.4,
          deltaMag: -0.2,
          previousDepthKm: 12,
          newDepthKm: 14,
          deltaDepthKm: 2,
          deltaEpicenterKm: 8,
          affectedZoneMmi: 'III',
          summary: 'Boletín preliminar EMSC',
        },
      ],
    },
    stations: [],
    nowMs: new Date(originUtc).getTime() + 360_000,
  });
  assert.equal(m46WithCorrection.shouldDiscard, false);
  assert.equal(m46WithCorrection.hasInstitutionalMatch, true);

  // 1d) Automatic discard disabled: M < 4.5 stays protected even after 10 min without agency
  const m42Event: SeismicEvent = { ...baseEvent, magnitude: 4.2 };
  assert.equal(
    evaluateLiveEventDiscardCandidate({
      event: m42Event,
      stations: [],
      nowMs: new Date(originUtc).getTime() + 540_000,
    }).shouldDiscard,
    false
  );
  const m42Timeout = evaluateLiveEventDiscardCandidate({
    event: m42Event,
    stations: [],
    nowMs: new Date(originUtc).getTime() + 600_000,
  });
  assert.equal(m42Timeout.shouldDiscard, false);

  // 2) Institutional USGS event
  assert.equal(
    evaluateLiveEventDiscardCandidate({
      event: {
        ...baseEvent,
        internalId: 'qp-usgs-123',
        classification: 'publicado_institucional',
        participatingPhases: [],
      },
      stations: [],
      nowMs: new Date(originUtc).getTime() + 600_000,
    }).shouldDiscard,
    false
  );

  // 3) Matching institutional bulletin in space-time window
  const lowStaLive: SeismicEvent = {
    ...baseEvent,
    quality: 'C',
    rmsSec: 0.9,
    uncertaintyKm: 40,
    azimuthalGapDeg: 230,
    participatingPhases: baseEvent.participatingPhases!.slice(0, 3),
  };
  assert.equal(
    evaluateLiveEventDiscardCandidate({
      event: lowStaLive,
      stations: [],
      institutionalEvents: [
        {
          ...lowStaLive,
          internalId: 'qp-usgs-match',
          source: 'USGS',
          classification: 'publicado_institucional',
        },
      ],
      nowMs: new Date(originUtc).getTime() + 600_000,
    }).shouldDiscard,
    false
  );

  // 4) Fresh (< 25 s) event must NOT be prematurely discarded
  assert.equal(
    evaluateLiveEventDiscardCandidate({
      event: lowStaLive,
      stations: [],
      nowMs: new Date(originUtc).getTime() + 20_000,
    }).shouldDiscard,
    false
  );
});

test('falseEventFilter enforces high RMS/uncertainty, P-only timeout, and TTL rules', () => {
  const originUtc = '2026-12-23T20:20:00.000Z';
  const originMs = new Date(originUtc).getTime();
  const baseLow: SeismicEvent = {
    internalId: 'qp-live-bad',
    externalId: 'qp-live-bad',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'QuakePa',
    originTimeUtc: originUtc,
    receivedTimeUtc: originUtc,
    latitude: 8.2,
    longitude: -80.8,
    depthKm: 12,
    magnitude: 3.3,
    magnitudeType: 'ML',
    region: 'Panamá',
    province: 'Veraguas',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 3,
    revisions: [],
    rmsSec: 0.8,
    uncertaintyKm: 35,
    azimuthalGapDeg: 220,
    quality: 'C',
    participatingPhases: [
      { network: 'AM', station: 'RFA73', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'RE9F3', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
      { network: 'AM', station: 'R2DC8', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: originUtc, uncertaintySec: 0.2 },
    ],
  };

  // Automatic discard is permanently disabled: high RMS and 10 min timeout never auto-delete
  const rmsRes = evaluateLiveEventDiscardCandidate({
    event: { ...baseLow, rmsSec: 2.05 },
    stations: [],
    nowMs: originMs + 30_000,
  });
  assert.equal(rmsRes.shouldDiscard, false);

  const pOnlyRes = evaluateLiveEventDiscardCandidate({
    event: baseLow,
    stations: [],
    nowMs: originMs + 100_000,
  });
  assert.equal(pOnlyRes.shouldDiscard, false);

  const midRes = evaluateLiveEventDiscardCandidate({
    event: baseLow,
    stations: [],
    nowMs: originMs + 200_000,
  });
  assert.equal(midRes.shouldDiscard, false);

  const timeoutRes = evaluateLiveEventDiscardCandidate({
    event: baseLow,
    stations: [],
    nowMs: originMs + 600_000,
  });
  assert.equal(timeoutRes.shouldDiscard, false);
});

test('computeWindowEnergyRatio distinguishes real seismic arrival from flat DC-offset noise', () => {
  const sr = 20;
  const startMs = new Date('2026-12-23T20:00:00.000Z').getTime();
  const timesMs: number[] = [];
  const flatValues: number[] = [];
  const quakeValues: number[] = [];

  for (let i = 0; i < sr * 45; i++) {
    timesMs.push(startMs + i * (1000 / sr));
    const noise = Math.sin(i * 1.7) * 10 + 500; // strong DC offset + low noise
    flatValues.push(noise);
    const inArrival = i >= sr * 22 && i <= sr * 32;
    quakeValues.push(inArrival ? noise + Math.sin(i * 0.9) * 55 : noise);
  }

  const targetStartMs = startMs + 21_000;
  const targetEndMs = startMs + 35_000;

  const flatCheck = computeWindowEnergyRatio(flatValues, timesMs, targetStartMs, targetEndMs, 20);
  assert.ok(flatCheck);
  assert.equal(flatCheck.hasEnergy, false);
  assert.ok(flatCheck.rmsRatio < 1.3);

  const quakeCheck = computeWindowEnergyRatio(quakeValues, timesMs, targetStartMs, targetEndMs, 20);
  assert.ok(quakeCheck);
  assert.equal(quakeCheck.hasEnergy, true);
  assert.ok(quakeCheck.rmsRatio >= 1.65);
});

test('assessNonSeismicPrePublishGate allows valid 3-station triggers and rejects excessive RMS/uncertainty', () => {
  const basePick = (sta: string, phaseType: 'P' | 'S'): PhasePick => ({
    id: `${sta}-${phaseType}`,
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    phaseType,
    arrivalTimeUtc: '2026-12-23T20:20:00.000Z',
    quality: 'Emergente (e)',
    uncertaintySec: 0.3,
    method: 'STA/LTA',
  });

  // Valid 3-station trigger -> allowed immediately
  const validTrigger = assessNonSeismicPrePublishGate({
    picks: [basePick('R1', 'P'), basePick('R2', 'P'), basePick('R3', 'P')],
    stationCount: 3,
    rmsSec: 0.9,
    uncertaintyKm: 35,
    azimuthalGapDeg: 230,
    detections: [
      { id: 'd1', detectedAtUtc: '2026-12-23T20:20:00Z', network: 'AM', station: 'R1', channel: 'EHZ', method: 'STA/LTA', parameters: '', staLtaRatio: 7.4, quality: 'Media', dataSource: 'Raspberry Shake CAPS' },
      { id: 'd2', detectedAtUtc: '2026-12-23T20:20:01Z', network: 'AM', station: 'R2', channel: 'EHZ', method: 'STA/LTA', parameters: '', staLtaRatio: 7.8, quality: 'Media', dataSource: 'Raspberry Shake CAPS' },
      { id: 'd3', detectedAtUtc: '2026-12-23T20:20:02Z', network: 'AM', station: 'R3', channel: 'EHZ', method: 'STA/LTA', parameters: '', staLtaRatio: 8.1, quality: 'Media', dataSource: 'Raspberry Shake CAPS' },
    ],
  });
  assert.equal(validTrigger.allowPublish, true);

  // Excessive RMS (>4.5 s) -> blocked
  const excessiveRms = assessNonSeismicPrePublishGate({
    picks: [basePick('R1', 'P'), basePick('R2', 'P'), basePick('R3', 'P')],
    stationCount: 3,
    rmsSec: 4.8,
    uncertaintyKm: 35,
    azimuthalGapDeg: 140,
  });
  assert.equal(excessiveRms.allowPublish, false);

  // Real detection with S phase -> allowed
  const realEvent = assessNonSeismicPrePublishGate({
    picks: [basePick('R1', 'P'), basePick('R2', 'P'), basePick('R3', 'S')],
    stationCount: 3,
    rmsSec: 0.6,
    uncertaintyKm: 18,
    azimuthalGapDeg: 120,
  });
  assert.equal(realEvent.allowPublish, true);
});

test('reconcileDiscardedWithInstitutionalBulletins flags false discards and computes honest precision metrics', () => {
  const origin1 = '2026-12-23T20:00:00.000Z';
  const origin2 = '2026-12-23T19:00:00.000Z';
  const nowMs = new Date('2026-12-23T20:45:00.000Z').getTime();

  const mkDiscarded = (id: string, originTimeUtc: string, lat: number, lon: number) => ({
    internalId: id,
    originTimeUtc,
    latitude: lat,
    longitude: lon,
    depthKm: 10,
    magnitude: 3.9,
    magnitudeType: 'ML' as const,
    province: 'Los Santos',
    region: 'Los Santos, Panamá',
    participatingStations: ['AM.R038E', 'AM.RE9F3'],
    stationCount: 2,
    phaseCount: 2,
    sPhaseCount: 0,
    rmsSec: 0.9,
    uncertaintyKm: 40,
    azimuthalGapDeg: 220,
    quality: 'C' as const,
    silentStations: [],
    discardRuleCode: 'unconfirmed_low_station_ttl' as const,
    confidence: 'media' as const,
    reason: 'Sin confirmación',
    discardedAtUtc: originTimeUtc,
    outcomeStatus: 'pendiente' as const,
  });

  // Zero adjudicated -> null precision (never fabricated)
  const emptyMetrics = computeDiscardAccuracyMetrics([mkDiscarded('d1', origin1, 7.6, -80.4)]);
  assert.equal(emptyMetrics.empiricalPrecisionPct, null);
  assert.equal(emptyMetrics.pendingEvaluation, 1);

  const instMatch: SeismicEvent = {
    internalId: 'qp-usgs-real',
    externalId: 'us123',
    source: 'USGS',
    sourceCatalog: 'USGS',
    originTimeUtc: '2026-12-23T20:00:15.000Z',
    receivedTimeUtc: '2026-12-23T20:05:00.000Z',
    latitude: 7.65,
    longitude: -80.42,
    depthKm: 12,
    magnitude: 4.1,
    magnitudeType: 'Mw',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 18,
    revisions: [],
  };

  const reconciled = reconcileDiscardedWithInstitutionalBulletins(
    [mkDiscarded('d1', origin1, 7.6, -80.4), mkDiscarded('d2', origin2, 8.8, -79.2)],
    [instMatch],
    nowMs
  );
  assert.equal(reconciled.changedCount, 2);
  assert.equal(reconciled.updated[0].outcomeStatus, 'falso_descarte');
  assert.equal(reconciled.updated[0].matchedInstitutionalSource, 'USGS');
  assert.equal(reconciled.updated[1].outcomeStatus, 'confirmado_falso_positivo');

  const metrics = computeDiscardAccuracyMetrics(reconciled.updated);
  assert.equal(metrics.confirmedFalsePositives, 1);
  assert.equal(metrics.falseDiscards, 1);
  assert.equal(metrics.empiricalPrecisionPct, 50);
});

test('mergeDiscardedIntoCatalog retains non-restored discarded events in full catalog without duplicating active ones', () => {
  const activeEv: SeismicEvent = {
    internalId: 'usgs-1',
    externalId: 'us1000test',
    source: 'USGS',
    sourceCatalog: 'USGS',
    originTimeUtc: '2026-12-23T18:00:00.000Z',
    receivedTimeUtc: '2026-12-23T18:01:00.000Z',
    latitude: 8.2,
    longitude: -82.5,
    depthKm: 15,
    magnitude: 3.9,
    magnitudeType: 'ML',
    region: 'Chiriquí, Panamá',
    province: 'Chiriquí',
    eventType: 'earthquake',
    status: 'Evento revisado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 12,
    revisions: [],
  };

  const discardedRec: DiscardedEventRecord = {
    internalId: 'qp-live-999',
    originTimeUtc: '2026-12-23T19:00:00.000Z',
    latitude: 8.22,
    longitude: -80.83,
    depthKm: 12,
    magnitude: 4.65,
    magnitudeType: 'ML',
    province: 'Veraguas',
    region: 'Veraguas, Panamá',
    participatingStations: ['AM.R2DC8'],
    stationCount: 3,
    phaseCount: 3,
    sPhaseCount: 0,
    rmsSec: 0.75,
    uncertaintyKm: 47.7,
    azimuthalGapDeg: 240,
    quality: 'C',
    silentStations: ['CU.BCIP', 'TC.DRK0'],
    discardRuleCode: 'silent_nearby_stations',
    discardOrigin: 'automatico',
    confidence: 'alta',
    reason: 'Sin confirmación en estaciones en línea.',
    discardedAtUtc: '2026-12-23T19:05:00.000Z',
    outcomeStatus: 'confirmado_falso_positivo',
    restoredAtUtc: null,
  };

  const restoredRec: DiscardedEventRecord = {
    ...discardedRec,
    internalId: 'usgs-1',
    restoredAtUtc: '2026-12-23T19:10:00.000Z',
  };

  const catalog = mergeDiscardedIntoCatalog([activeEv], [discardedRec, restoredRec]);
  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].internalId, 'qp-live-999');
  assert.equal(catalog[0].status, 'Evento descartado automáticamente');
  assert.equal(catalog[0].discardInfo?.internalId, 'qp-live-999');
  assert.equal(catalog[1].internalId, 'usgs-1');

  const opsList = filterOutDiscardedEvents(catalog, new Set(['qp-live-999']));
  assert.equal(opsList.length, 1);
  assert.equal(opsList[0].internalId, 'usgs-1');
});

test('groupInstitutionalBulletins groups same earthquake bulletins and excludes QuakePa live/simulated events', () => {
  const makeEv = (
    internalId: string,
    source: string,
    originTimeUtc: string,
    lat: number,
    lon: number,
    mag: number,
    extra: Partial<SeismicEvent> = {}
  ): SeismicEvent => ({
    internalId,
    externalId: internalId,
    source,
    sourceCatalog: source,
    originTimeUtc,
    receivedTimeUtc: originTimeUtc,
    latitude: lat,
    longitude: lon,
    depthKm: 12,
    magnitude: mag,
    magnitudeType: 'Mw',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: 15,
    revisions: [],
    ...extra,
  });

  const igc = makeEv('qp-igc-1', 'IGC-UP', '2026-12-24T00:28:52.000Z', 7.65, -80.42, 4.0);
  const usgs = makeEv('qp-usgs-1', 'USGS', '2026-12-24T00:28:55.000Z', 7.68, -80.40, 4.1);
  const emsc = makeEv('qp-emsc-1', 'EMSC', '2026-12-24T00:28:58.000Z', 7.72, -80.35, 4.4);
  const distant = makeEv('qp-usgs-2', 'USGS', '2026-12-24T02:10:00.000Z', 8.45, -82.60, 3.8, {
    province: 'Chiriquí',
    region: 'Chiriquí, Panamá',
  });
  const qpLive = makeEv('qp-live-1', 'QuakePa CAPS En Vivo', '2026-12-24T00:29:00.000Z', 7.66, -80.41, 3.9, {
    classification: 'calculado',
    status: 'Localización hipocentral preliminar',
  });
  const simulated = makeEv('sim-1', 'Simulación', '2026-12-24T00:29:00.000Z', 7.66, -80.41, 5.2, {
    isSimulated: true,
    classification: 'simulado',
  });

  assert.equal(isInstitutionalBulletin(igc), true);
  assert.equal(isInstitutionalBulletin(qpLive), false);
  assert.equal(isInstitutionalBulletin(simulated), false);

  const groups = groupInstitutionalBulletins([emsc, distant, qpLive, simulated, usgs, igc]);
  assert.equal(groups.length, 2);
  // Newest group first (Chiriquí at 02:10)
  assert.equal(groups[0].province, 'Chiriquí');
  assert.equal(groups[0].bulletins.length, 1);
  // Second group holds IGC, USGS, EMSC in authority order
  assert.equal(groups[1].bulletins.length, 3);
  assert.deepEqual(
    groups[1].bulletins.map((b) => b.source),
    ['IGC-UP', 'USGS', 'EMSC']
  );
  assert.equal(groups[1].hasRevisionSpread, true);
  assert.equal(groups[1].magnitudeSpread, 0.4);
});

test('locateHypocenter OT analysis uses uniform w_i=1.0 fallback, recovers true T0 despite reception delay, and flags <3 stations as unconfirmed', () => {
  const trueLat = 8.45;
  const trueLon = -80.15;
  const trueDepth = 12;
  const trueOriginSec = Date.parse('2026-12-24T21:00:00.000Z') / 1000;
  const vp = 5.8;
  const vs = 3.5;

  const mkSta = (code: string, lat: number, lon: number): SeismicStation => ({
    id: `PA.${code}`,
    network: 'PA',
    code,
    name: code,
    latitude: lat,
    longitude: lon,
    elevationM: 100,
    institution: 'PA',
    locality: code,
    province: 'Panamá',
    startDate: null,
    endDate: null,
    channels: ['HHZ'],
    sensorType: 'Banda Ancha',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: true,
    availabilityStatus: 'transmision_confirmada',
    lifecycleCategory: 'tiempo_real_confirmada',
    lastCheckUtc: null,
    infoSource: 'Test',
    statusReason: 'Test',
  });

  const stations = [
    mkSta('S1', 8.95, -79.75),
    mkSta('S2', 8.20, -80.65),
    mkSta('S3', 7.90, -79.85),
    mkSta('S4', 8.85, -80.55),
  ];

  const picks: PhasePick[] = [];
  for (const s of stations) {
    const dKm = haversineKm(trueLat, trueLon, s.latitude, s.longitude);
    const tP = trueOriginSec + predictPanamaTravelTimeSec(dKm, trueDepth, vp, vs, 'P');
    const tS = trueOriginSec + predictPanamaTravelTimeSec(dKm, trueDepth, vp, vs, 'S');
    // Simulate 22s QuakePa stream reception delay (must NOT pollute OT)
    const receptionIso = new Date((tP + 22) * 1000).toISOString();
    picks.push({
      id: `${s.code}-P`,
      network: 'PA',
      station: s.code,
      channel: 'HHZ',
      phaseType: 'P',
      arrivalTimeUtc: new Date(tP * 1000).toISOString(),
      packetArrivalUtc: receptionIso,
      quality: 'Estimada',
      uncertaintySec: Number.NaN, // unknown pick quality => must use w_i = 1.0
      method: 'Test',
    });
    picks.push({
      id: `${s.code}-S`,
      network: 'PA',
      station: s.code,
      channel: 'HHE',
      phaseType: 'S',
      arrivalTimeUtc: new Date(tS * 1000).toISOString(),
      packetArrivalUtc: receptionIso,
      quality: 'Estimada',
      uncertaintySec: Number.NaN,
      method: 'Test',
    });
  }

  const sol = locateHypocenter(picks, stations, vp, vs);
  assert.ok(sol !== null);
  assert.ok(sol.originTimeAnalysis);
  const ota = sol.originTimeAnalysis;
  assert.equal(ota.method, 'inversion_minimos_cuadrados');
  assert.equal(ota.confirmed, true);
  assert.equal(ota.uniformWeightsUsed, true);
  assert.ok(ota.stationResiduals.every((r) => r.weight === 1.0));
  const otErrSec = Math.abs(Date.parse(sol.originTimeUtc) / 1000 - trueOriginSec);
  assert.ok(otErrSec < 0.75, `Expected OT within 0.75 s of true origin time, got ${otErrSec.toFixed(3)} s`);
  const maxResidual = Math.max(...ota.stationResiduals.map((r) => Math.abs(r.residualSec)));
  assert.ok(maxResidual < 0.5, `Expected residuals < 0.5 s, got ${maxResidual.toFixed(3)} s`);
  assert.ok(ota.stationResiduals.every((r) => Boolean(r.packetArrivalUtc) && r.packetArrivalUtc !== r.arrivalTimeUtc));

  // Underdetermined 2-station case must NOT be marked confirmed
  const sol2Sta = locateHypocenter(picks.slice(0, 4), stations.slice(0, 2), vp, vs);
  assert.ok(sol2Sta !== null);
  assert.ok(sol2Sta.originTimeAnalysis);
  assert.equal(sol2Sta.originTimeAnalysis.confirmed, false);
  assert.equal(sol2Sta.originTimeAnalysis.method, 'promedio_ponderado');
  assert.ok(sol2Sta.originTimeAnalysis.insufficientDataReason);
});

test('new customizable EEW and Jishin Desu MP3 sounds exist on disk with empty default assignments', () => {
  const expectedFiles = [
    'EEW_Tsunami_Warning_6e20b686.mp3',
    'EEW_75cf4113.mp3',
    'Jishin_Desu_fc53874c.mp3',
  ];
  for (const filename of expectedFiles) {
    const spec = GLOBAL_ISC_SOUND_CATALOG.find((s) => s.filename === filename);
    assert.ok(spec, `Expected ${filename} in GLOBAL_ISC_SOUND_CATALOG`);
    assert.deepEqual(spec.suggestedAssignments, []);
    assert.equal(fs.existsSync(`public/assets/aistudio/${filename}`), true);
  }
});

test('deleteQuakePaEvent strictly rejects institutional IDs and missing QuakePa IDs', () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const rejectUsgs = svc.deleteQuakePaEvent('qp-usgs-us7000u7qc');
  assert.equal(rejectUsgs.ok, false);
  assert.equal(rejectUsgs.status, 403);

  const rejectEmsc = svc.deleteQuakePaEvent('qp-emsc-20261224_0000004');
  assert.equal(rejectEmsc.ok, false);
  assert.equal(rejectEmsc.status, 403);

  const missingLive = svc.deleteQuakePaEvent('qp-live-nonexistent-999');
  assert.equal(missingLive.ok, false);
  assert.equal(missingLive.status, 404);
});

test('coastal energy-confirmed gate allows energy-backed triggers and rejects high RMS', () => {
  const basePick = (sta: string): PhasePick => ({
    id: `${sta}-P`,
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    phaseType: 'P',
    arrivalTimeUtc: '2026-12-24T00:28:52.000Z',
    quality: 'Emergente (e)',
    uncertaintySec: 0.3,
    method: 'STA/LTA',
  });
  const modDet = (sta: string, ratio: number): DetectionResult => ({
    id: `d-${sta}`,
    detectedAtUtc: '2026-12-24T00:28:52.000Z',
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    method: 'STA/LTA',
    parameters: '',
    staLtaRatio: ratio,
    quality: 'Media',
    dataSource: 'Raspberry Shake CAPS',
  });

  // Coastal Azuero/Los Santos 3-station P-only event (gap 230 deg) IS allowed when nearby waveform energy confirms it
  const coastalConfirmed = assessNonSeismicPrePublishGate({
    picks: [basePick('R1'), basePick('R2'), basePick('R3')],
    stationCount: 3,
    rmsSec: 0.85,
    uncertaintyKm: 32,
    azimuthalGapDeg: 230,
    detections: [modDet('R1', 7.4), modDet('R2', 5.2), modDet('R3', 4.6)],
    stationEnergyChecks: {
      'AM.R038E': { stationId: 'AM.R038E', rmsRatio: 2.3, peakToBaselineRatio: 4.1, sampleCount: 120, hasEnergy: true },
      'AM.R0B80': { stationId: 'AM.R0B80', rmsRatio: 1.9, peakToBaselineRatio: 3.1, sampleCount: 120, hasEnergy: true },
    },
  });
  assert.equal(coastalConfirmed.allowPublish, true);

  // Coastal confirmation still rejects high RMS (>1.25 s)
  const coastalHighRms = assessNonSeismicPrePublishGate({
    picks: [basePick('R1'), basePick('R2'), basePick('R3')],
    stationCount: 3,
    rmsSec: 4.8,
    uncertaintyKm: 32,
    azimuthalGapDeg: 230,
    detections: [modDet('R1', 7.4), modDet('R2', 5.2), modDet('R3', 4.6)],
    stationEnergyChecks: {
      'AM.R038E': { stationId: 'AM.R038E', rmsRatio: 2.3, peakToBaselineRatio: 4.1, sampleCount: 120, hasEnergy: true },
    },
  });
  assert.equal(coastalHighRms.allowPublish, false);
});

test('computeLiveEventElapsedSec guarantees S and P wavefronts encompass all detecting stations instead of starting from 0 km', () => {
  const originUtc = '2026-12-24T18:00:00.000Z';
  const stations: SeismicStation[] = [
    {
      id: 'AM.RFA73',
      network: 'AM',
      code: 'RFA73',
      name: 'RFA73',
      latitude: 8.5,
      longitude: -82.4, // ~155 km
      elevationM: 50,
      institution: 'AM',
      locality: 'Chiriquí',
      province: 'Chiriquí',
      startDate: null,
      endDate: null,
      channels: ['EHZ'],
      sensorType: 'Geófono 4.5 Hz',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: originUtc,
      infoSource: 'Test',
      statusReason: 'OK',
    },
    {
      id: 'AM.RE9F3',
      network: 'AM',
      code: 'RE9F3',
      name: 'RE9F3',
      latitude: 7.8,
      longitude: -80.2, // ~90 km
      elevationM: 50,
      institution: 'AM',
      locality: 'Los Santos',
      province: 'Los Santos',
      startDate: null,
      endDate: null,
      channels: ['EHZ'],
      sensorType: 'Geófono 4.5 Hz',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: originUtc,
      infoSource: 'Test',
      statusReason: 'OK',
    },
    {
      id: 'AM.R038E',
      network: 'AM',
      code: 'R038E',
      name: 'R038E',
      latitude: 8.0,
      longitude: -80.4, // ~55 km
      elevationM: 40,
      institution: 'AM',
      locality: 'Herrera',
      province: 'Herrera',
      startDate: null,
      endDate: null,
      channels: ['EHZ'],
      sensorType: 'Geófono 4.5 Hz',
      metadataAvailable: true,
      historicalDataAvailable: true,
      realtimeDataAvailable: true,
      availabilityStatus: 'transmision_confirmada',
      lifecycleCategory: 'tiempo_real_confirmada',
      lastCheckUtc: originUtc,
      infoSource: 'Test',
      statusReason: 'OK',
    },
  ];

  const liveEvent: SeismicEvent = {
    internalId: 'qp-live-test-phys',
    externalId: 'qp-live-test-phys',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'QuakePa',
    originTimeUtc: originUtc,
    receivedTimeUtc: originUtc,
    latitude: 8.2204,
    longitude: -80.8366,
    depthKm: 12,
    magnitude: 3.8,
    magnitudeType: 'ML',
    region: 'Panamá',
    province: 'Veraguas',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar',
    classification: 'calculado',
    observationCount: 3,
    revisions: [],
    participatingPhases: [
      { network: 'AM', station: 'R038E', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: '2026-12-24T18:00:10.000Z', uncertaintySec: 0.2 },
      { network: 'AM', station: 'RE9F3', channel: 'EHZ', phaseType: 'S', arrivalTimeUtc: '2026-12-24T18:00:27.000Z', uncertaintySec: 0.2 },
      { network: 'AM', station: 'RFA73', channel: 'EHZ', phaseType: 'S', arrivalTimeUtc: '2026-12-24T18:00:46.000Z', uncertaintySec: 0.2 },
    ],
  };

  // Even if user's browser clock was just 2 seconds past origin (or clock drift):
  const artificialNowMs = new Date('2026-12-24T18:00:02.000Z').getTime();
  const elapsed = computeLiveEventElapsedSec({
    event: liveEvent,
    stations,
    nowMs: artificialNowMs,
    vpKmS: 5.8,
    vsKmS: 3.35,
  });

  // Physical lower bound: station RFA73 is ~173 km away and detected S-wave
  // Required S-travel time is >= sqrt(170^2 + 12^2) / 3.35 ~ 50 seconds
  assert.ok(elapsed >= 45, `Expected elapsedSec >= 45s to encompass RFA73 S arrival, got ${elapsed}`);

  const snap = computeWaveSnapshot(elapsed, 5.8, 3.35, 12);
  assert.ok(snap.sRadiusKm >= 150, `Expected sRadiusKm >= 150 km, got ${snap.sRadiusKm}`);
  assert.ok(snap.pRadiusKm >= 250, `Expected pRadiusKm >= 250 km, got ${snap.pRadiusKm}`);
});

test('assessNonSeismicPrePublishGate blocks secondary-only clusters and coastal P-only triggers with flat nearby energy', () => {
  const basePick = (sta: string): PhasePick => ({
    id: `${sta}-P`,
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    phaseType: 'P',
    arrivalTimeUtc: '2026-12-25T10:00:00.000Z',
    quality: 'Emergente (e)',
    uncertaintySec: 0.3,
    method: 'STA/LTA',
  });
  const modDet = (sta: string, ratio: number): DetectionResult => ({
    id: `d-${sta}`,
    detectedAtUtc: '2026-12-25T10:00:00.000Z',
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    method: 'STA/LTA',
    parameters: '',
    staLtaRatio: ratio,
    quality: 'Media',
    dataSource: 'Raspberry Shake CAPS',
  });

  // Case A: all 3 stations only reach secondary threshold (< 7.0 * 0.92 = 6.44) -> must be rejected
  const secondaryOnly = assessNonSeismicPrePublishGate({
    picks: [basePick('R1'), basePick('R2'), basePick('R3')],
    stationCount: 3,
    rmsSec: 0.45,
    uncertaintyKm: 18,
    azimuthalGapDeg: 140,
    primaryThreshold: 7.0,
    detections: [modDet('R1', 5.2), modDet('R2', 4.8), modDet('R3', 4.6)],
  });
  assert.equal(secondaryOnly.allowPublish, false);

  // Case B: sparse coastal 3-station P-only (gap 230 deg, <3 primary stations) with >=2 nearby flat-energy checks -> must be rejected
  const flatCoastal = assessNonSeismicPrePublishGate({
    picks: [basePick('R1'), basePick('R2'), basePick('R3')],
    stationCount: 3,
    rmsSec: 0.7,
    uncertaintyKm: 28,
    azimuthalGapDeg: 230,
    primaryThreshold: 7.0,
    detections: [modDet('R1', 7.4), modDet('R2', 5.2), modDet('R3', 4.6)],
    stationEnergyChecks: {
      'AM.R038E': { stationId: 'AM.R038E', rmsRatio: 1.05, peakToBaselineRatio: 1.3, sampleCount: 120, hasEnergy: false },
      'AM.R0B80': { stationId: 'AM.R0B80', rmsRatio: 0.98, peakToBaselineRatio: 1.2, sampleCount: 120, hasEnergy: false },
    },
  });
  assert.equal(flatCoastal.allowPublish, false);

  // Case C: same coastal geometry WITH an S pick must stay allowed (not blocked by P-only flat rule)
  const withS: PhasePick = { ...basePick('R1'), id: 'R1-S', phaseType: 'S', arrivalTimeUtc: '2026-12-25T10:00:08.000Z' };
  const coastalWithS = assessNonSeismicPrePublishGate({
    picks: [basePick('R1'), withS, basePick('R2'), basePick('R3')],
    stationCount: 3,
    rmsSec: 0.7,
    uncertaintyKm: 28,
    azimuthalGapDeg: 230,
    primaryThreshold: 7.0,
    detections: [modDet('R1', 7.4), modDet('R2', 5.2), modDet('R3', 4.6)],
    stationEnergyChecks: {
      'AM.R038E': { stationId: 'AM.R038E', rmsRatio: 1.05, peakToBaselineRatio: 1.3, sampleCount: 120, hasEnergy: false },
      'AM.R0B80': { stationId: 'AM.R0B80', rmsRatio: 0.98, peakToBaselineRatio: 1.2, sampleCount: 120, hasEnergy: false },
    },
  });
  assert.equal(coastalWithS.allowPublish, true);
});

test('RaspberryShakeDatacastIngestor suppresses duplicate boundary triggers and orphan stale S picks', () => {
  const ingestor = new RaspberryShakeDatacastIngestor({
    udpPort: 0,
    staLtaTriggerRatio: 7.0,
    onBatchProcessed: () => {},
    onTelemetryChanged: () => {},
  });

  const sr = 20;
  const nowMs = Date.now();
  const baseStartMs = nowMs - 80_000;
  const totalSec = 80;
  const allDetections: DetectionResult[] = [];
  const allPicks: PhasePick[] = [];

  for (let sec = 0; sec < totalSec; sec++) {
    const samples: number[] = [];
    for (let i = 0; i < sr; i++) {
      const t = sec + i / sr;
      let v = Math.sin(2 * Math.PI * 2.1 * t) * 5 + Math.cos(2 * Math.PI * 3.7 * t) * 4;
      if (t >= 20 && t <= 22.5) {
        v += Math.sin(2 * Math.PI * 4.0 * (t - 20)) * 260;
      }
      if (t >= 68 && t <= 71.5) {
        v += Math.sin(2 * Math.PI * 4.2 * (t - 68)) * 300;
      }
      samples.push(Math.round(v));
    }
    const batch = ingestor.ingestPacket({
      network: 'AM',
      station: 'R2DC8',
      location: '00',
      channel: 'EHZ',
      startTimeMs: baseStartMs + sec * 1000,
      sampleRateHz: sr,
      samples,
    });
    if (batch) {
      allDetections.push(...batch.detections);
      allPicks.push(...batch.picks);
    }
  }

  const recentDets = allDetections.filter((d) => {
    const tMs = Date.parse(d.detectedAtUtc);
    return tMs >= baseStartMs + 60_000 && tMs <= baseStartMs + 76_000;
  });
  assert.equal(recentDets.length, 1, `Expected exactly 1 deduplicated detection for the t=68s burst, got ${recentDets.length}`);

  for (const p of allPicks) {
    if (p.phaseType === 'S') {
      const ageAtEmitMs = Date.parse(p.sampleEndUtc || p.packetArrivalUtc || '') - Date.parse(p.arrivalTimeUtc);
      if (ageAtEmitMs > 40_000) {
        const pairedP = allPicks.some(
          (other) =>
            other.phaseType === 'P' &&
            Date.parse(p.arrivalTimeUtc) - Date.parse(other.arrivalTimeUtc) >= 450 &&
            Date.parse(p.arrivalTimeUtc) - Date.parse(other.arrivalTimeUtc) <= 68_000
        );
        assert.equal(pairedP, true, `Found orphan stale S pick (${Math.round(ageAtEmitMs / 1000)}s old) without paired P pick`);
      }
    }
  }
});

test('assessNonSeismicPrePublishGate blocks Huber-masked outlier residuals and single-primary weak-secondary coincidences', () => {
  const mkPick = (sta: string, phaseType: 'P' | 'S', utc: string): PhasePick => ({
    id: `${sta}-${phaseType}`,
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    phaseType,
    arrivalTimeUtc: utc,
    quality: 'Emergente (e)',
    uncertaintySec: 0.3,
    method: 'STA/LTA',
  });
  const mkDet = (sta: string, ratio: number): DetectionResult => ({
    id: `d-${sta}`,
    detectedAtUtc: '2026-12-25T19:18:00.000Z',
    network: 'AM',
    station: sta,
    channel: 'EHZ',
    method: 'STA/LTA',
    parameters: '',
    staLtaRatio: ratio,
    quality: 'Media',
    dataSource: 'Raspberry Shake CAPS',
  });

  // Replay of real false trigger qp-live-1798226291596: AM.R9B15 P residual -8.607s, weighted RMS 1.347s
  const liveReplay = assessNonSeismicPrePublishGate({
    picks: [
      mkPick('RFA73', 'P', '2026-12-25T19:17:55.309Z'),
      mkPick('RE9F3', 'P', '2026-12-25T19:18:05.349Z'),
      mkPick('R9B15', 'P', '2026-12-25T19:18:10.144Z'),
      mkPick('RFA73', 'S', '2026-12-25T19:18:10.709Z'),
    ],
    stationCount: 3,
    rmsSec: 1.347,
    uncertaintyKm: 42.2,
    azimuthalGapDeg: 171,
    primaryThreshold: 7.0,
    detections: [mkDet('RFA73', 12.87), mkDet('RE9F3', 6.32), mkDet('R9B15', 5.02)],
    stationResiduals: [
      { stationId: 'AM.RFA73', phaseType: 'P', residualSec: -0.501, distanceKm: 99.41 },
      { stationId: 'AM.RE9F3', phaseType: 'P', residualSec: 0.173, distanceKm: 154.26 },
      { stationId: 'AM.R9B15', phaseType: 'P', residualSec: -8.607, distanceKm: 236.34 },
      { stationId: 'AM.RFA73', phaseType: 'S', residualSec: 3.579, distanceKm: 99.41 },
    ],
  });
  assert.equal(liveReplay.allowPublish, false);

  // Even with low weighted RMS (Huber-masked), an -8.6s P outlier on a 3-station trigger must be blocked
  const huberMasked = assessNonSeismicPrePublishGate({
    picks: [
      mkPick('RFA73', 'P', '2026-12-25T19:17:55.309Z'),
      mkPick('RE9F3', 'P', '2026-12-25T19:18:05.349Z'),
      mkPick('R9B15', 'P', '2026-12-25T19:18:10.144Z'),
    ],
    stationCount: 3,
    rmsSec: 0.9,
    uncertaintyKm: 35,
    azimuthalGapDeg: 171,
    primaryThreshold: 7.0,
    detections: [mkDet('RFA73', 12.87), mkDet('RE9F3', 8.32), mkDet('R9B15', 7.1)],
    stationResiduals: [
      { stationId: 'AM.RFA73', phaseType: 'P', residualSec: -0.2, distanceKm: 99.41 },
      { stationId: 'AM.RE9F3', phaseType: 'P', residualSec: 0.1, distanceKm: 154.26 },
      { stationId: 'AM.R9B15', phaseType: 'P', residualSec: -8.6, distanceKm: 236.34 },
    ],
  });
  assert.equal(huberMasked.allowPublish, false);

  // Single primary + 2 weak secondary triggers with no S phase and no energy confirmation -> blocked
  const onePrimaryOnly = assessNonSeismicPrePublishGate({
    picks: [
      mkPick('RFA73', 'P', '2026-12-25T19:17:55.000Z'),
      mkPick('RE9F3', 'P', '2026-12-25T19:18:04.000Z'),
      mkPick('R9B15', 'P', '2026-12-25T19:18:12.000Z'),
    ],
    stationCount: 3,
    rmsSec: 0.55,
    uncertaintyKm: 22,
    azimuthalGapDeg: 140,
    primaryThreshold: 7.0,
    detections: [mkDet('RFA73', 11.2), mkDet('RE9F3', 4.9), mkDet('R9B15', 4.6)],
    stationResiduals: [
      { stationId: 'AM.RFA73', phaseType: 'P', residualSec: 0.2, distanceKm: 90 },
      { stationId: 'AM.RE9F3', phaseType: 'P', residualSec: -0.3, distanceKm: 140 },
      { stationId: 'AM.R9B15', phaseType: 'P', residualSec: 0.1, distanceKm: 190 },
    ],
  });
  assert.equal(onePrimaryOnly.allowPublish, false);

  // Clean 3-station trigger with tight residuals and >=2 primary triggers -> allowed
  const cleanEvent = assessNonSeismicPrePublishGate({
    picks: [
      mkPick('RFA73', 'P', '2026-12-25T19:17:55.000Z'),
      mkPick('RE9F3', 'P', '2026-12-25T19:18:04.000Z'),
      mkPick('R9B15', 'P', '2026-12-25T19:18:12.000Z'),
      mkPick('RFA73', 'S', '2026-12-25T19:18:06.000Z'),
    ],
    stationCount: 3,
    rmsSec: 0.48,
    uncertaintyKm: 21,
    azimuthalGapDeg: 140,
    primaryThreshold: 7.0,
    detections: [mkDet('RFA73', 11.2), mkDet('RE9F3', 8.1), mkDet('R9B15', 4.9)],
    stationResiduals: [
      { stationId: 'AM.RFA73', phaseType: 'P', residualSec: -0.25, distanceKm: 90 },
      { stationId: 'AM.RE9F3', phaseType: 'P', residualSec: 0.31, distanceKm: 140 },
      { stationId: 'AM.R9B15', phaseType: 'P', residualSec: -0.18, distanceKm: 190 },
      { stationId: 'AM.RFA73', phaseType: 'S', residualSec: 0.42, distanceKm: 90 },
    ],
  });
  assert.equal(cleanEvent.allowPublish, true);
});

test('runStaLtaDetector does not label a smaller P-coda bump as a false S wave', () => {
  const sr = 20;
  const totalSec = 36;
  const n = sr * totalSec;
  const samples = new Array<number>(n).fill(0);
  // Calm noise -> strong local spike (peak 2200 at t=15.3s) -> smaller follow-up bump (700 at t=17.8s)
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const noise = ((i % 5) - 2) * 5;
    if (t >= 15.0 && t < 16.0) {
      const env = Math.sin(((t - 15.0) / 1.0) * Math.PI) * 2200;
      samples[i] = noise + Math.sin(i * 1.2) * env;
    } else if (t >= 17.6 && t < 18.4) {
      samples[i] = noise + Math.sin(i * 1.0) * 700;
    } else {
      samples[i] = noise;
    }
  }
  const { picks } = runStaLtaDetector(
    samples,
    sr,
    '2026-12-25T19:00:00.000Z',
    'AM',
    'R2DC8',
    'EHZ',
    'Raspberry Shake CAPS'
  );
  assert.ok(picks.some((p) => p.phaseType === 'P'), 'Expected primary P spike detection');
  assert.equal(
    picks.filter((p) => p.phaseType === 'S').length,
    0,
    'Expected follow-up bump smaller than P-wave peak NOT to be labeled as S'
  );
});

test('bandPassFilter (1.0-8.0 Hz) attenuates ocean microseisms and >10 Hz machinery spikes while preserving 2.5 Hz body waves', () => {
  const sr = 50;
  const totalSec = 20;
  const n = sr * totalSec;
  const microseismAndDrift = new Array<number>(n);
  const machineryHighFreq = new Array<number>(n);
  const bodyWave = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    microseismAndDrift[i] = 1000 + 200 * Math.sin(2 * Math.PI * 0.25 * t);
    machineryHighFreq[i] = 200 * Math.sin(2 * Math.PI * 16.0 * t);
    bodyWave[i] = 200 * Math.sin(2 * Math.PI * 2.5 * t);
  }

  const rmsTail = (arr: number[]) => {
    const tail = arr.slice(Math.floor(n * 0.4));
    return Math.sqrt(tail.reduce((s, v) => s + v * v, 0) / tail.length);
  };

  const rDrift = rmsTail(bandPassFilter(microseismAndDrift, sr, 1.0, 8.0, 4, 2));
  const rHigh = rmsTail(bandPassFilter(machineryHighFreq, sr, 1.0, 8.0, 4, 2));
  const rBody = rmsTail(bandPassFilter(bodyWave, sr, 1.0, 8.0, 4, 2));

  assert.ok(rDrift < rBody * 0.15, `Expected 0.25 Hz drift attenuated cleanly (${rDrift.toFixed(2)} vs ${rBody.toFixed(2)})`);
  assert.ok(rHigh < rBody * 0.35, `Expected 16 Hz machinery spike attenuated (${rHigh.toFixed(2)} vs ${rBody.toFixed(2)})`);
  assert.ok(rBody > 40, `Expected 2.5 Hz regional body wave preserved (${rBody.toFixed(2)})`);
});

test('runStaLtaDetector never emits duplicate S+P picks at the exact same arrival for a second pulse after detrigger', () => {
  const sr = 20;
  const totalSec = 60;
  const n = sr * totalSec;
  const samples = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const noise = ((i % 7) - 3) * 4;
    if (t >= 18.0 && t < 19.8) {
      samples[i] = noise + Math.sin(i * 1.1) * 550;
    } else if (t >= 40.0 && t < 42.5) {
      samples[i] = noise + Math.sin(i * 0.85) * 1600;
    } else {
      samples[i] = noise;
    }
  }

  const startUtc = '2026-12-25T19:10:00.000Z';
  const startMs = new Date(startUtc).getTime();
  const { picks } = runStaLtaDetector(samples, sr, startUtc, 'AM', 'R038E', 'EHZ', 'Raspberry Shake CAPS');
  const pPicks = picks.filter((p) => p.phaseType === 'P');
  const sPicks = picks.filter((p) => p.phaseType === 'S');

  assert.equal(pPicks.length, 1, `Expected only 1 P pick on first arrival, got ${pPicks.length}`);
  assert.equal(sPicks.length, 1, `Expected 1 causal post-detrigger S pick on second arrival, got ${sPicks.length}`);
  const pSec = (new Date(pPicks[0].arrivalTimeUtc).getTime() - startMs) / 1000;
  const sSec = (new Date(sPicks[0].arrivalTimeUtc).getTime() - startMs) / 1000;
  assert.ok(sSec - pSec >= 18.0, `Expected S pick cleanly separated after P (dt=${(sSec - pSec).toFixed(2)}s)`);
});
test('inactive (no_disponible and desconocido) stations never blink or trigger clusters in real-time or simulation', () => {
  const mkTestSta = (
    code: string,
    availabilityStatus: SeismicStation['availabilityStatus'],
    lat = 8.45,
    lon = -82.42
  ): SeismicStation => ({
    id: `PA.${code}`,
    network: 'PA',
    code,
    name: `Station ${code}`,
    institution: 'Test',
    province: 'Chiriquí',
    locality: 'David',
    latitude: lat,
    longitude: lon,
    elevationM: 100,
    channels: ['HHZ'],
    sensorType: 'Broadband',
    startDate: '2020-01-01',
    endDate: null,
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable:
      availabilityStatus === 'transmision_confirmada' || availabilityStatus === 'retrasada',
    availabilityStatus,
    lifecycleCategory:
      availabilityStatus === 'transmision_confirmada'
        ? 'tiempo_real_confirmada'
        : availabilityStatus === 'retrasada'
        ? 'retrasada'
        : availabilityStatus === 'desconocido'
        ? 'metadatos_disponibles'
        : 'indisponible',
    lastCheckUtc: null,
    infoSource: 'Test',
    statusReason: 'Test',
  });

  assert.equal(isOperationalStationStatus('transmision_confirmada'), true);
  assert.equal(isOperationalStationStatus('retrasada'), true);
  assert.equal(isOperationalStationStatus('desconocido'), false);
  assert.equal(isOperationalStationStatus('no_disponible'), false);

  const act1 = mkTestSta('ACT1', 'transmision_confirmada', 8.45, -82.42);
  const del2 = mkTestSta('DEL2', 'retrasada', 8.65, -82.35);
  const del3 = mkTestSta('DEL3', 'retrasada', 8.75, -82.55);
  const unk4 = mkTestSta('UNK4', 'desconocido', 8.46, -82.44);
  const off5 = mkTestSta('OFF5', 'no_disponible', 8.47, -82.46);
  const pool = [act1, del2, del3, unk4, off5];

  const nowMs = Date.UTC(2026, 11, 25, 20, 0, 0);
  const mkDet = (sta: SeismicStation): DetectionResult => ({
    id: `det-${sta.code}`,
    detectedAtUtc: new Date(nowMs - 2000).toISOString(),
    network: sta.network,
    station: sta.code,
    channel: 'HHZ',
    method: 'STA/LTA',
    parameters: 'STA=0.8s LTA=12s',
    staLtaRatio: 8.5,
    quality: 'Alta',
    dataSource: 'SeedLink RingServer',
  });

  // Even if detections/candidates/event reference all 5 stations, ONLY active/delayed blink
  const visState = resolveClusterVisualState({
    stations: pool,
    visibleStationIds: new Set(pool.map((s) => s.id)),
    detections: pool.map(mkDet),
    earlyCandidates: [
      {
        candidateId: 'cand-mix',
        status: 'Clúster validado',
        stage: 'cluster_validado',
        createdAtUtc: new Date(nowMs - 5000).toISOString(),
        updatedAtUtc: new Date(nowMs - 1000).toISOString(),
        stations: pool.map((s) => s.id),
        picks: pool.map((s) => ({
          station: s.code,
          network: s.network,
          channel: 'HHZ',
          arrivalTimeUtc: new Date(nowMs - 2000).toISOString(),
          phaseType: 'P' as const,
          uncertaintySec: 0.1,
        })),
        detections: pool.map(mkDet),
        compatibilitySummary: {
          interStationDistKm: 50,
          observedDeltaSec: 5,
          maxPhysicalDeltaSec: 15,
          temporalMarginSec: 10,
          meanStaLtaRatio: 8.5,
          spPhasesCount: 5,
          clockSyncOk: true,
          notes: 'Test mixed cluster',
        },
        latencyMetrics: {
          dataTimestampUtc: null,
          dataArrivalUtc: null,
          processingStartUtc: null,
          staLtaDetectionUtc: null,
          centralTransmissionUtc: null,
          associationUtc: null,
          candidateActivationUtc: null,
          clusterValidationUtc: null,
          preliminarySolutionUtc: null,
          acquisitionLatencyMs: null,
          packetTransportLatencyMs: null,
          processingLatencyMs: null,
          communicationLatencyMs: null,
          associationLatencyMs: null,
          totalLatencyToCandidateMs: null,
          totalLatencyToPreliminaryMs: null,
        },
        updatesHistory: [],
      },
    ],
    waveElapsedSec: 20,
    waveFinished: false,
    wavePlaying: true,
    clusterMinStations: 3,
    nowMs,
  });

  assert.equal(visState.blinkingStationIds.has('PA.ACT1'), true);
  assert.equal(visState.blinkingStationIds.has('PA.DEL2'), true);
  assert.equal(visState.blinkingStationIds.has('PA.DEL3'), true);
  assert.equal(visState.blinkingStationIds.has('PA.UNK4'), false, 'desconocido station must never blink');
  assert.equal(visState.blinkingStationIds.has('PA.OFF5'), false, 'no_disponible station must never blink');

  // Simulation station selection when 0 transmision_confirmada stations exist must use delayed stations, NEVER offline/unknown
  const delayedAndOffline = [del2, del3, unk4, off5];
  const simSelected = selectSimulationStations(delayedAndOffline, {
    latitude: 8.42,
    longitude: -82.45,
    stationCount: 6,
    stationDistribution: 'nacional',
  });
  assert.deepEqual(
    simSelected.map((s) => s.id),
    ['PA.DEL2', 'PA.DEL3']
  );

  // When 0 operational stations exist at all, simulation selects [] instead of faking triggers on inactive stations
  const onlyInactive = [unk4, off5];
  assert.deepEqual(
    selectSimulationStations(onlyInactive, {
      latitude: 8.42,
      longitude: -82.45,
      stationCount: 6,
      stationDistribution: 'nacional',
    }),
    []
  );

  const inactiveTl = buildRealisticSimulationTimeline(
    {
      latitude: 8.42,
      longitude: -82.45,
      magnitude: 6.2,
      magnitudeType: 'ML',
      depthKm: 14,
      originTimeUtc: new Date(nowMs).toISOString(),
      stationCount: 6,
      stationDistribution: 'nacional',
      observationQuality: 'alta',
      receptionDelaySec: 1,
      vpKmS: 5.8,
      vsKmS: 3.35,
      initialUncertaintyKm: 18,
      observationCount: 12,
      playbackSpeed: 1,
    },
    onlyInactive,
    'SIM-INACTIVE-ONLY'
  );
  assert.equal(inactiveTl.detectingArrivals.length, 0);
  assert.equal(inactiveTl.steps.every((s) => s.activeDetections.length === 0), true);
});

test('filterCatalogByInstitutionalPrelimPolicy keeps human-confirmed UNA/ke M4.2 while still filtering auto ae <= 4.5', () => {
  const mk = (overrides: Partial<SeismicEvent>): SeismicEvent => ({
    internalId: 'id',
    externalId: 'ext',
    source: 'EMSC',
    sourceCatalog: 'EMSC-RTS',
    originTimeUtc: '2026-12-25T23:25:36.000Z',
    receivedTimeUtc: '2026-12-25T23:40:00.000Z',
    latitude: 6.8958,
    longitude: -80.9517,
    depthKm: 22,
    magnitude: 4.2,
    magnitudeType: 'm',
    region: 'SOUTH OF PANAMA',
    province: 'Territorio Nacional / Zona Limítrofe',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    classification: 'publicado_institucional',
    observationCount: null,
    revisions: [],
    ...overrides,
  });

  const confirmedKe = mk({
    internalId: 'qp-emsc-20261225_0000341',
    rawStatus: 'UNA/ke',
    isInstitutionalPreliminary: false,
  });
  const autoAe = mk({
    internalId: 'qp-emsc-auto-42',
    rawStatus: 'EMSC/ae',
    isInstitutionalPreliminary: true,
  });

  const filtered = filterCatalogByInstitutionalPrelimPolicy([confirmedKe, autoAe], {
    enabled: true,
    minMagnitude: 4.5,
  });
  assert.deepEqual(
    filtered.map((e) => e.internalId),
    ['qp-emsc-20261225_0000341']
  );
});

test('runStaLtaDetector triggers regional 2 Hz body waves despite high-frequency ambient chatter and avoids false S on P crests', () => {
  const sr = 100;
  const totalSec = 50;
  const n = sr * totalSec;
  const samples = new Array<number>(n).fill(0);

  // High-frequency 28 Hz chatter (high sample-to-sample derivative) + sustained 2.2 Hz regional P packet at t=25..29s peaking ~2.5s in
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const highFreqChatter = 800 * Math.sin(2 * Math.PI * 28 * t) + 350 * Math.cos(2 * Math.PI * 37 * t);
    let pPacket = 0;
    if (t >= 25.0 && t < 31.5) {
      const dt = t - 25.0;
      const env = dt < 2.4 ? 0.55 + (dt / 2.4) * 0.45 : Math.exp(-0.55 * (dt - 2.4));
      pPacket = 4200 * env * Math.sin(2 * Math.PI * 2.2 * dt);
    }
    samples[i] = 8100 + highFreqChatter + pPacket;
  }

  const res = runStaLtaDetector(
    samples,
    sr,
    '2026-12-25T23:25:30.000Z',
    'AM',
    'S9BF0',
    'EHZ',
    'Raspberry Shake CAPS',
    { staSec: 1.0, ltaSec: 15.0, triggerRatio: 7.0, detriggerRatio: 1.8 }
  );

  assert.equal(res.detections.length, 1, 'Expected sustained 2.2 Hz regional P packet to pass sustained waveform check');
  assert.equal(res.picks.filter((p) => p.phaseType === 'P').length, 1);
  assert.equal(
    res.picks.filter((p) => p.phaseType === 'S').length,
    0,
    'Expected gradual P-wave envelope crest 1.7-2.7s after onset NOT to be mislabeled as an S wave'
  );
});

test('pruneIncompatibleSPicks isolates coherent 5-station Azuero offshore P cluster and drops outlier coda-as-S picks before publishing', async () => {
  const stations: SeismicStation[] = [
    baseStation('AM', 'RE9F3', 7.6847, -80.6978),
    baseStation('AM', 'R038E', 7.955, -80.4137),
    baseStation('AM', 'RFA73', 8.5315, -82.4444),
    baseStation('AM', 'S9BF0', 8.4955, -82.4096),
    baseStation('CU', 'BCIP', 9.1665, -79.8373),
    baseStation('AM', 'R9B15', 9.0541, -79.4405),
  ];

  const epiLat = 6.95;
  const epiLon = -80.95;
  const depthKm = 20;
  const vp = 5.8;
  const vs = 3.5;
  const t0Ms = Date.UTC(2026, 11, 25, 23, 25, 36);

  const picks: PhasePick[] = [];
  const detections: DetectionResult[] = [];
  stations.forEach((sta, idx) => {
    const dKm = haversineKm(epiLat, epiLon, sta.latitude, sta.longitude);
    const tp = predictPanamaTravelTimeSec(dKm, depthKm, vp, vs, 'P');
    picks.push({
      id: `az-p-${idx}`,
      network: sta.network,
      station: sta.code,
      channel: sta.code === 'BCIP' ? 'BHZ' : 'EHZ',
      phaseType: 'P',
      arrivalTimeUtc: new Date(t0Ms + tp * 1000).toISOString(),
      quality: 'Impulsiva (i)',
      uncertaintySec: 0.15,
      snr: 18 - idx,
      method: 'STA/LTA',
      isSimulated: false,
    });
    detections.push({
      id: `az-det-${idx}`,
      network: sta.network,
      station: sta.code,
      channel: sta.code === 'BCIP' ? 'BHZ' : 'EHZ',
      detectedAtUtc: new Date(t0Ms + tp * 1000).toISOString(),
      method: 'STA/LTA',
      parameters: 'STA=1s, LTA=15s, Umbral=7',
      staLtaRatio: 25,
      quality: 'Alta',
      dataSource: 'Raspberry Shake CAPS',
    });
    // Inject bogus P-coda-as-S picks 1.8s after P on RFA73 & BCIP (-18s S error!)
    if (sta.code === 'RFA73' || sta.code === 'BCIP') {
      picks.push({
        id: `az-bad-s-${idx}`,
        network: sta.network,
        station: sta.code,
        channel: sta.code === 'BCIP' ? 'BHZ' : 'EHZ',
        phaseType: 'S',
        arrivalTimeUtc: new Date(t0Ms + (tp + 1.8) * 1000).toISOString(),
        quality: 'Emergente (e)',
        uncertaintySec: 0.5,
        snr: 10,
        method: 'STA/LTA',
        isSimulated: false,
      });
    }
  });

  const pruned = pruneIncompatibleSPicks(picks, stations, vp, vs);
  assert.equal(pruned.removedSPicks.length, 2, 'Expected both -18s bogus coda S picks to be pruned');
  assert.equal(pruned.prunedPicks.length, 6);

  const svc = new SeismicBackendService({ persistToDisk: false });
  const batchRes = await svc.evaluateLiveSignalBatch({
    stationId: 'AM.RE9F3',
    detections,
    picks,
    peakVelMs: 0.0004,
    nowMs: t0Ms + 50_000,
    stationsSnapshot: stations,
  });
  assert.equal(batchRes.updatedEvents.length, 1, 'Expected offshore Azuero cluster with bogus S outliers to still publish cleanly');
  const published = batchRes.updatedEvents[0].event;
  assert.equal(published.participatingStations?.length, 6);
  assert.ok((published.rmsSec ?? 99) < 1.2, `Expected tight RMS after S pruning, got ${published.rmsSec}`);
});

test('sliding ring buffer never re-emits a prior S pick as a duplicate P pick on later segments', () => {
  const sr = 20;
  const totalSec = 100;
  const n = sr * totalSec;
  const samples = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const noise = ((i % 7) - 3) * 5;
    if (t >= 20.0 && t < 22.0) {
      samples[i] = noise + Math.sin(i * 1.1) * 700;
    } else if (t >= 60.0 && t < 63.0) {
      samples[i] = noise + Math.sin(i * 0.9) * 1900;
    } else {
      samples[i] = noise;
    }
  }

  const ingestor = new RaspberryShakeDatacastIngestor({
    staLtaTriggerRatio: 7.0,
    onBatchProcessed: () => {},
    onTelemetryChanged: () => {},
  });
  const baseMs = Date.UTC(2026, 11, 25, 23, 50, 0);
  const allPicks: PhasePick[] = [];
  for (let sec = 0; sec < totalSec; sec++) {
    const batch = ingestor.ingestPacket({
      network: 'AM',
      station: 'RFA73',
      location: '00',
      channel: 'EHZ',
      startTimeMs: baseMs + sec * 1000,
      sampleRateHz: sr,
      samples: samples.slice(sec * sr, (sec + 1) * sr),
    });
    if (batch) allPicks.push(...batch.picks);
  }

  const pAt60 = allPicks.filter((p) => {
    const off = (Date.parse(p.arrivalTimeUtc) - baseMs) / 1000;
    return Math.abs(off - 60.0) <= 5.0;
  });
  assert.equal(pAt60.some((p) => p.phaseType === 'S'), true, 'Expected S emission around t=60s');
  assert.equal(
    pAt60.some((p) => p.phaseType === 'P'),
    false,
    'Must NOT re-emit the t=60s S arrival as a duplicate P when t=20s slides past LTA warmup'
  );
});

test('collectInstitutionalBulletins retains both preliminary (<=4.5) and reviewed multi-agency bulletins without consolidation loss', () => {
  const mkInst = (
    id: string,
    source: string,
    mag: number,
    isPrelim: boolean,
    rawStatus: string,
    originTimeUtc: string
  ): SeismicEvent => ({
    internalId: id,
    externalId: id,
    source,
    sourceCatalog: source,
    originTimeUtc,
    receivedTimeUtc: originTimeUtc,
    latitude: 7.55,
    longitude: -80.42,
    depthKm: 18,
    magnitude: mag,
    magnitudeType: 'Mw',
    region: 'Los Santos, Panamá',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: isPrelim
      ? 'Evento publicado por fuente institucional'
      : 'Evento revisado por fuente institucional',
    rawStatus,
    isInstitutionalPreliminary: isPrelim,
    classification: 'publicado_institucional',
    observationCount: 14,
    revisions: [
      {
        version: 1,
        timestampUtc: originTimeUtc,
        source,
        latitude: 7.55,
        longitude: -80.42,
        depthKm: 18,
        magnitude: mag,
        magnitudeType: 'Mw',
        status: isPrelim
          ? 'Evento publicado por fuente institucional'
          : 'Evento revisado por fuente institucional',
        notes: isPrelim ? `Estado original: ${rawStatus}` : 'Revisado',
        classification: 'publicado_institucional',
      },
    ],
  });

  const usgsReviewed = mkInst('qp-usgs-u1', 'USGS', 4.7, false, 'reviewed', '2026-12-25T10:00:00.000Z');
  const emscPrelimSmall = mkInst('qp-emsc-e1', 'EMSC', 3.9, true, 'EMSC/ae', '2026-12-25T11:00:00.000Z');
  const emscMatchSameQuake = mkInst('qp-emsc-e2', 'EMSC', 4.9, false, 'IGC/ke', '2026-12-25T10:00:03.000Z');
  const usgsPrelimSameQuake = mkInst('qp-usgs-u2', 'USGS', 4.1, true, 'automatic', '2026-12-25T12:00:00.000Z');
  const qpLive: SeismicEvent = {
    ...usgsPrelimSameQuake,
    internalId: 'qp-live-999',
    source: 'QuakePa SeedLink En Vivo',
    classification: 'calculado',
    status: 'Localización hipocentral preliminar',
    isInstitutionalPreliminary: undefined,
  };

  assert.equal(isInstitutionalBulletinPreliminary(usgsReviewed), false);
  assert.equal(isInstitutionalBulletinPreliminary(emscPrelimSmall), true);
  assert.equal(isInstitutionalBulletinPreliminary(usgsPrelimSameQuake), true);

  const collected = collectInstitutionalBulletins([
    [usgsReviewed, usgsPrelimSameQuake],
    [emscPrelimSmall, emscMatchSameQuake],
    [qpLive],
  ]);

  assert.equal(collected.length, 4, 'All 4 institutional bulletins (prelim + reviewed + secondary) must be kept');
  assert.equal(collected.some((e) => e.internalId === 'qp-live-999'), false);

  const groups = groupInstitutionalBulletins(collected);
  assert.equal(groups.length, 3);
  const sharedGroup = groups.find((g) => g.bulletins.some((b) => b.internalId === 'qp-usgs-u1'));
  assert.ok(sharedGroup);
  assert.equal(sharedGroup.bulletins.length, 2, 'Shared earthquake group must keep both USGS and EMSC bulletins');
});

test('mergeInstitutionalBulletinWithPrevious preserves preliminary v1 alongside reviewed v2 revisions', () => {
  const prelimV1: SeismicEvent = {
    internalId: 'qp-usgs-us7000rev',
    externalId: 'us7000rev',
    source: 'USGS',
    sourceCatalog: 'USGS NEIC',
    originTimeUtc: '2026-12-25T15:00:00.000Z',
    receivedTimeUtc: '2026-12-25T15:00:30.000Z',
    publishedTimeUtc: '2026-12-25T15:00:30.000Z',
    latitude: 7.4,
    longitude: -80.5,
    depthKm: 10,
    magnitude: 4.3,
    magnitudeType: 'mb',
    region: 'South of Panama',
    province: 'Los Santos',
    eventType: 'earthquake',
    status: 'Evento publicado por fuente institucional',
    rawStatus: 'automatic',
    isInstitutionalPreliminary: true,
    classification: 'publicado_institucional',
    observationCount: 9,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-25T15:00:30.000Z',
        source: 'USGS NEIC',
        latitude: 7.4,
        longitude: -80.5,
        depthKm: 10,
        magnitude: 4.3,
        magnitudeType: 'mb',
        status: 'Evento publicado por fuente institucional',
        notes: 'Estado original USGS: automatic',
        classification: 'publicado_institucional',
      },
    ],
  };

  const reviewedV2: SeismicEvent = {
    ...prelimV1,
    publishedTimeUtc: '2026-12-25T15:12:00.000Z',
    latitude: 7.38,
    longitude: -80.48,
    depthKm: 16,
    magnitude: 4.1,
    magnitudeType: 'Mw',
    status: 'Evento revisado por fuente institucional',
    rawStatus: 'reviewed',
    isInstitutionalPreliminary: false,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-25T15:12:00.000Z',
        source: 'USGS NEIC',
        latitude: 7.38,
        longitude: -80.48,
        depthKm: 16,
        magnitude: 4.1,
        magnitudeType: 'Mw',
        status: 'Evento revisado por fuente institucional',
        notes: 'Estado original USGS: reviewed',
        classification: 'publicado_institucional',
      },
    ],
  };

  const merged = mergeInstitutionalBulletinWithPrevious(prelimV1, reviewedV2);
  assert.equal(merged.isInstitutionalPreliminary, false);
  assert.equal(merged.revisions.length, 2, 'Must preserve both preliminary v1 and reviewed v2');
  assert.equal(merged.revisions[0].magnitude, 4.3);
  assert.equal(merged.revisions[1].magnitude, 4.1);
});

test('GlobalQuake BetterAnalysis detects real P-wave onset with valid QuakePa types and ignores flat noise', () => {
  const sr = 20;
  const totalSec = 45;
  const startUtc = '2026-12-26T03:15:00.000Z';
  const noise: number[] = [];
  const quake: number[] = [];

  for (let i = 0; i < sr * totalSec; i++) {
    const t = i / sr;
    const bg = Math.sin(t * 2 * Math.PI * 3.1) * 12 + Math.sin(t * 2 * Math.PI * 2.4) * 8 + 400;
    noise.push(bg);
    if (t >= 26 && t < 31) {
      quake.push(bg + Math.sin((t - 26) * 2 * Math.PI * 3.3) * 280 * Math.exp(-(t - 26) * 0.4));
    } else if (t >= 31 && t < 41) {
      quake.push(bg + Math.sin((t - 31) * 2 * Math.PI * 2.7) * 520 * Math.exp(-(t - 31) * 0.28));
    } else {
      quake.push(bg);
    }
  }

  const quietRes = runBetterAnalysisDetector(noise, sr, startUtc, 'AM', 'RFA73', 'EHZ', 'SeedLink RingServer');
  assert.equal(quietRes.detections.length, 0);

  const quakeRes = runBetterAnalysisDetector(quake, sr, startUtc, 'AM', 'RFA73', 'EHZ', 'SeedLink RingServer');
  assert.ok(quakeRes.detections.length >= 1, 'Expected BetterAnalysis to trigger on P+S waveform');
  const det = quakeRes.detections[0];
  assert.equal(det.method, 'STA/LTA');
  assert.ok(['Alta', 'Media', 'Baja'].includes(det.quality));
  const pPick = quakeRes.picks.find((p) => p.phaseType === 'P');
  assert.ok(pPick, 'Expected P pick');
  assert.ok(['Impulsiva (i)', 'Emergente (e)', 'Estimada'].includes(pPick.quality));
  const pOffsetSec = (new Date(pPick.arrivalTimeUtc).getTime() - new Date(startUtc).getTime()) / 1000;
  assert.ok(pOffsetSec >= 24 && pOffsetSec <= 28, `P onset should refine near 26s, got ${pOffsetSec.toFixed(2)}s`);
});

test('GlobalQuake ClusterAnalysis groups compatible stations via BFS and rejects incompatible outlier picks', () => {
  const mkSta = (code: string, lat: number, lon: number): SeismicStation => ({
    id: `AM.${code}`,
    network: 'AM',
    code,
    name: code,
    latitude: lat,
    longitude: lon,
    elevationM: 50,
    institution: 'AM',
    locality: code,
    province: 'Veraguas',
    startDate: null,
    endDate: null,
    channels: ['EHZ'],
    sensorType: 'Geófono',
    metadataAvailable: true,
    historicalDataAvailable: true,
    realtimeDataAvailable: true,
    availabilityStatus: 'transmision_confirmada',
    lifecycleCategory: 'tiempo_real_confirmada',
    lastCheckUtc: '2026-12-26T03:15:26.000Z',
    infoSource: 'Test',
    statusReason: 'OK',
  });

  const stations = [
    mkSta('S1', 7.8, -80.9),
    mkSta('S2', 8.1, -80.7),
    mkSta('S3', 7.9, -80.3),
    mkSta('S4', 8.5, -79.8),
  ];
  const baseMs = new Date('2026-12-26T03:15:26.000Z').getTime();
  const picks: PhasePick[] = [
    { id: 'p1', network: 'AM', station: 'S1', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: new Date(baseMs + 3000).toISOString(), quality: 'Impulsiva (i)', uncertaintySec: 0.25, method: 'GQ', snr: 12 },
    { id: 'p2', network: 'AM', station: 'S2', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: new Date(baseMs + 8000).toISOString(), quality: 'Impulsiva (i)', uncertaintySec: 0.25, method: 'GQ', snr: 11 },
    { id: 'p3', network: 'AM', station: 'S3', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: new Date(baseMs + 11500).toISOString(), quality: 'Emergente (e)', uncertaintySec: 0.45, method: 'GQ', snr: 9 },
    // Unrelated late spike at S4 (45s too late)
    { id: 'p4', network: 'AM', station: 'S4', channel: 'EHZ', phaseType: 'P', arrivalTimeUtc: new Date(baseMs + 65000).toISOString(), quality: 'Estimada', uncertaintySec: 0.75, method: 'GQ', snr: 5 },
  ];

  const clusters = createNewClustersGQ(picks, stations, { clusterMinSize: 3 });
  assert.equal(clusters.length, 1);
  assert.deepEqual(clusters[0].stations, ['AM.S1', 'AM.S2', 'AM.S3']);
  assert.equal(clusters[0].pPicks.length, 3);
});

test('GlobalQuake EarthquakeAnalysis (findHypocenter & analyseHypocenter) recovers epicenter and resists outlier pick via median T0', () => {
  const trueLat = 7.67;
  const trueLon = -80.99;
  const trueDepth = 10;
  const trueOriginMs = new Date('2026-12-26T03:15:26.000Z').getTime();
  const vp = 5.8;
  const vs = 3.5;

  const staCoords = [
    { id: 'AM.A', lat: 8.15, lon: -80.95, elev: 120 },
    { id: 'AM.B', lat: 7.95, lon: -80.42, elev: 60 },
    { id: 'AM.C', lat: 8.42, lon: -81.45, elev: 300 },
    { id: 'AM.D', lat: 8.40, lon: -80.60, elev: 20 },
    { id: 'AM.E', lat: 8.85, lon: -79.85, elev: 40 },
    { id: 'AM.F', lat: 8.20, lon: -82.10, elev: 80 },
  ];

  const events: GQExactPickedEvent[] = [];
  for (const s of staCoords) {
    const dKm = haversineKm(trueLat, trueLon, s.lat, s.lon);
    const hypoKm = Math.sqrt(dKm * dKm + trueDepth * trueDepth);
    const pTt =
      (dKm <= 115
        ? hypoKm / vp
        : Math.min(hypoKm / vp, 115 / vp + (dKm - 115) / Math.max(7.6, vp * 1.28))) +
      s.elev / 6000;
    events.push({
      stationId: s.id,
      phaseType: 'P',
      arrivalMs: trueOriginMs + pTt * 1000,
      lat: s.lat,
      lon: s.lon,
      elevationM: s.elev,
      angleDeg: 0,
      distKm: dKm,
      maxRatio: 15,
    });
    // Add S picks for first 3 stations to constrain depth
    if (['AM.A', 'AM.B', 'AM.C'].includes(s.id)) {
      const sTt = hypoKm / (dKm > 120 ? vs * 1.03 : vs) + s.elev / 6000;
      events.push({
        stationId: s.id,
        phaseType: 'S',
        arrivalMs: trueOriginMs + sTt * 1000,
        lat: s.lat,
        lon: s.lon,
        elevationM: s.elev,
        angleDeg: 0,
        distKm: dKm,
        maxRatio: 18,
      });
    }
  }

  // Verify analyseHypocenterGQ scores true hypocenter with ~0 error
  const trueEval = analyseHypocenterGQ(trueLat, trueLon, trueDepth, events, { vpKmS: vp, vsKmS: vs });
  assert.ok(trueEval.rmsSec < 0.05, `Expected near-zero RMS at true hypocenter, got ${trueEval.rmsSec}`);
  assert.equal(trueEval.correctStations, events.length);

  // Add one corrupted outlier arrival (+15s) to prove median origin time robustness
  const withOutlier: GQExactPickedEvent[] = [
    ...events,
    {
      stationId: 'AM.OUTLIER',
      phaseType: 'P',
      arrivalMs: trueOriginMs + 45_000,
      lat: 8.6,
      lon: -80.1,
      elevationM: 0,
      angleDeg: 0,
      distKm: haversineKm(trueLat, trueLon, 8.6, -80.1),
      maxRatio: 8,
    },
  ];
  const outlierEval = analyseHypocenterGQ(trueLat, trueLon, trueDepth, withOutlier, { vpKmS: vp, vsKmS: vs });
  assert.ok(Math.abs(outlierEval.originMs - trueOriginMs) < 500, 'Median origin time must ignore +15s outlier');

  const loc = findHypocenterGQ(events, 8.2, -80.5, { vpKmS: vp, vsKmS: vs, maxDepthKm: 100 });
  assert.ok(loc.best, 'Expected hypocenter solution');
  const errKm = haversineKm(trueLat, trueLon, loc.best.lat, loc.best.lon);
  assert.ok(errKm < 6.0, `Expected epicenter error < 6 km, got ${errKm.toFixed(2)} km`);
});

test('GlobalQuake sensitivity normalization and stationDisabled gate in BetterAnalysis', () => {
  assert.equal(isSensitivityValidGQ(3.9965e8), true);
  assert.equal(isSensitivityValidGQ(0), false);
  assert.equal(isSensitivityValidGQ(5), false);
  assert.deepEqual(normalizeSensitivityGQ(-1), { effectiveSensitivity: 1e9, usingRatio: true });
  assert.deepEqual(normalizeSensitivityGQ(2.5e8), { effectiveSensitivity: 2.5e8, usingRatio: false });

  const sr = 50;
  const totalSec = 70;
  const n = sr * totalSec;
  const samples = Array.from({ length: n }, (_, i) => {
    const t = i / sr;
    const noise = Math.sin(t * 2 * Math.PI * 1.1) * 8 + Math.cos(t * 2 * Math.PI * 2.8) * 5;
    if (t >= 35 && t <= 42) {
      return noise + Math.sin((t - 35) * 2 * Math.PI * 3.1) * 1800 * Math.exp(-(t - 35) * 0.5);
    }
    return noise;
  });
  const startUtc = '2026-02-25T15:15:00.000Z';

  const resDisabled = runBetterAnalysisDetector(samples, sr, startUtc, 'AM', 'RFA73', 'EHZ', 'Raspberry Shake CAPS', {
    stationDisabled: true,
    sensitivityCountsPerMs: 4e8,
  });
  assert.equal(resDisabled.detections.length, 0, 'Disabled station must suppress event picking');

  const resHighSens = runBetterAnalysisDetector(samples, sr, startUtc, 'AM', 'RFA73', 'EHZ', 'Raspberry Shake CAPS', {
    sensitivityCountsPerMs: 2e9,
  });
  const resLowSens = runBetterAnalysisDetector(samples, sr, startUtc, 'AM', 'RFA73', 'EHZ', 'Raspberry Shake CAPS', {
    sensitivityCountsPerMs: 4e8,
  });
  assert.ok(resHighSens.events.length >= 1 && resLowSens.events.length >= 1);
  assert.equal(resHighSens.events[0].usingRatio, false);
  const ratioVel = resLowSens.events[0].peakVelocity / Math.max(1e-9, resHighSens.events[0].peakVelocity);
  assert.ok(Math.abs(ratioVel - 5.0) < 0.05, `Expected 5x normalized velocity scaling, got ${ratioVel.toFixed(3)}`);
});

test('GlobalQuake station noise guard suppresses isolated chattering sensors but preserves real swarms', () => {
  const nowMs = new Date('2026-02-25T15:20:00.000Z').getTime();
  const makeDet = (net: string, sta: string, offsetMs: number, ratio: number) => ({
    id: `d-${net}.${sta}-${offsetMs}`,
    detectedAtUtc: new Date(nowMs + offsetMs).toISOString(),
    network: net,
    station: sta,
    channel: 'EHZ',
    method: 'STA/LTA' as const,
    parameters: 'test',
    staLtaRatio: ratio,
    staLtaThresholdUsed: 7.0,
    quality: 'Baja' as const,
    dataSource: 'Raspberry Shake CAPS' as const,
  });

  // Isolated noisy sensor: 6 weak triggers in 2 minutes, no neighbor triggers
  const isolatedNoise = [
    makeDet('AM', 'NOISE1', -100_000, 7.2),
    makeDet('AM', 'NOISE1', -80_000, 8.1),
    makeDet('AM', 'NOISE1', -60_000, 7.5),
    makeDet('AM', 'NOISE1', -40_000, 9.0),
    makeDet('AM', 'NOISE1', -20_000, 8.3),
    makeDet('AM', 'NOISE1', -5_000, 7.9),
  ];
  const noiseCheck = evaluateStationNoiseFilterGQ('AM.NOISE1', isolatedNoise, nowMs);
  assert.equal(noiseCheck.disabled, true);
  assert.equal(noiseCheck.corroboratedByNeighbors, false);

  // Same station during a real swarm corroborated by >= 2 neighbor stations
  const swarmDets = [
    ...isolatedNoise,
    makeDet('AM', 'RE9F3', -18_000, 18.0),
    makeDet('AM', 'R038E', -16_000, 15.2),
  ];
  const swarmCheck = evaluateStationNoiseFilterGQ('AM.NOISE1', swarmDets, nowMs);
  assert.equal(swarmCheck.disabled, false);
  assert.equal(swarmCheck.corroboratedByNeighbors, true);

  // Strong real peak (>= 25) must never be silenced
  const strongSpike = [...isolatedNoise.slice(0, 5), makeDet('AM', 'NOISE1', -5_000, 34.0)];
  assert.equal(evaluateStationNoiseFilterGQ('AM.NOISE1', strongSpike, nowMs).disabled, false);
});

test('GlobalQuake MIN_RATIO, ClusterLevel, deltaP, Quadrants, ObviousArrivals, QualityClass, and unified pre-publish gate', () => {
  // MIN_RATIO (Panama regional floor: 10.0, GlobalQuake global constant: 16.0)
  assert.equal(checkClusterMinRatioGQ([7.4, 8.1, 9.4]).ok, false);
  assert.equal(checkClusterMinRatioGQ([7.4, 11.2, 9.1]).ok, true);

  // ClusterLevel exact Java thresholds
  const lvl1Events = Array.from({ length: 7 }, (_, i) => ({
    lat: 8.0 + i * 0.2,
    lon: -80.0 - i * 0.2,
    maxRatio: 80,
  }));
  assert.equal(computeClusterLevelGQ(lvl1Events, 8.0, -80.0).level, 1);

  // deltaP simultaneous GPS/electrical glitch vs real wave propagation
  assert.equal(checkDeltaPGQ([1000, 1015, 1030], 90).ok, false);
  assert.equal(checkDeltaPGQ([1000, 5200, 9800], 90).ok, true);

  // Quadrants
  const qGood = checkQuadrantsGQ(8.0, -80.5, [
    { lat: 8.6, lon: -80.5 },
    { lat: 7.7, lon: -80.7 },
    { lat: 8.5, lon: -82.4 },
    { lat: 8.9, lon: -79.5 },
  ]);
  assert.ok(qGood.score >= 2.0);

  // QualityClass S–D
  const qS = computeQualityGQ({ errOriginSec: 0.4, errDepthKm: 3.0, errNSKm: 2.0, errEWKm: 2.0, stations: 14, correctnessPct: 95 });
  assert.equal(qS.summary, QualityClassGQ.S);
  const qD = computeQualityGQ({ errOriginSec: 0.6, errDepthKm: 5.0, errNSKm: 4.0, errEWKm: 4.0, stations: 3, correctnessPct: 100 });
  assert.equal(qD.summary, QualityClassGQ.D); // GlobalQuake caps stations < 6 as class D

  // ObviousArrivals: strong M 4.8 fake quake with 0/4 online nearby stations responding
  const originMs = new Date('2026-02-25T15:15:26.000Z').getTime();
  assert.ok(getIntensityGQ(4.8, 30) > 256);
  const onlineStations = [
    { id: 'AM.R038E', lat: 7.955, lon: -80.4137 },
    { id: 'AM.RE9F3', lat: 7.6847, lon: -80.6978 },
    { id: 'AM.R0B80', lat: 8.973, lon: -79.5228 },
    { id: 'AM.R9B15', lat: 9.0541, lon: -79.4405 },
    { id: 'AM.SA041', lat: 8.8739, lon: -79.7839 },
  ];
  const emptyTriggered = new Map<string, number[]>();
  const obvEmpty = calculateObviousArrivalsGQ({
    lat: 8.3,
    lon: -80.1,
    depthKm: 10,
    originMs,
    magnitude: 4.8,
    onlineStations,
    triggeredStationTimesMs: emptyTriggered,
  });
  assert.ok(obvEmpty.total >= 3 && obvEmpty.pct === 0);

  const blockedObvious = evaluatePrePublishQualityGQ({
    lat: 8.3,
    lon: -80.1,
    depthKm: 10,
    originMs,
    magnitude: 4.8,
    rmsSec: 0.4,
    uncertaintyKm: 15,
    stationCount: 3,
    correctStations: 3,
    rootLat: 8.3,
    rootLon: -80.1,
    participatingStations: [
      { id: 'AM.S9BF0', lat: 8.4955, lon: -82.4096, pArrivalMs: originMs + 35_000, maxRatio: 18 },
      { id: 'AM.RFA73', lat: 8.5315, lon: -82.4444, pArrivalMs: originMs + 37_000, maxRatio: 15 },
      { id: 'AM.R2DC8', lat: 8.6757, lon: -82.4857, pArrivalMs: originMs + 39_500, maxRatio: 13 },
    ],
    onlineStations,
    triggeredStationTimesMs: emptyTriggered,
  });
  assert.equal(blockedObvious.allowPublish, false);
  assert.equal(blockedObvious.condition, HypocenterConditionGQ.NOT_ENOUGH_CORRECT_STATIONS);

  // Real Panama M 3.7 Veraguas-like event on 3–4 stations MUST pass cleanly!
  const realTriggered = new Map<string, number[]>([
    ['AM.RE9F3', [originMs + 5_600]],
    ['AM.R038E', [originMs + 12_200]],
    ['AM.RFA73', [originMs + 28_000]],
  ]);
  const realGate = evaluatePrePublishQualityGQ({
    lat: 7.67283,
    lon: -80.99081,
    depthKm: 5,
    originMs,
    magnitude: 3.7,
    rmsSec: 0.45,
    uncertaintyKm: 18,
    stationCount: 3,
    correctStations: 3,
    rootLat: 8.05,
    rootLon: -81.18,
    participatingStations: [
      { id: 'AM.RE9F3', lat: 7.6847, lon: -80.6978, pArrivalMs: originMs + 5_600, maxRatio: 24.5 },
      { id: 'AM.R038E', lat: 7.955, lon: -80.4137, pArrivalMs: originMs + 12_200, maxRatio: 14.8 },
      { id: 'AM.RFA73', lat: 8.5315, lon: -82.4444, pArrivalMs: originMs + 28_000, maxRatio: 11.2 },
    ],
    onlineStations,
    triggeredStationTimesMs: realTriggered,
  });
  assert.equal(realGate.allowPublish, true, `Expected real M 3.7 Panama event to pass, blocked by: ${realGate.reasons.join(' | ')}`);
  assert.equal(realGate.condition, HypocenterConditionGQ.OK);
});

test('applyEventCorrection returns accepted: false and preserves accepted originTimeUtc when relocation is rejected', () => {
  const baseEv = {
    internalId: 'qp-live-test-sync',
    externalId: 'qp-live-test-sync',
    source: 'QuakePa SeedLink En Vivo',
    sourceCatalog: 'SeedLink MiniSEED Continuo',
    originTimeUtc: '2026-12-26T23:53:17.979Z',
    receivedTimeUtc: '2026-12-26T23:54:20.000Z',
    latitude: 7.0,
    longitude: -76.8,
    depthKm: 12,
    magnitude: 4.0,
    magnitudeType: 'ML' as const,
    region: 'Darién, Panamá',
    province: 'Darién',
    eventType: 'earthquake',
    status: 'Localización hipocentral preliminar' as const,
    classification: 'calculado' as const,
    quality: 'C' as const,
    observationCount: 3,
    rmsSec: 0.6,
    uncertaintyKm: 40,
    revisions: [
      {
        version: 1,
        timestampUtc: '2026-12-26T23:54:20.000Z',
        source: 'QuakePa',
        latitude: 7.0,
        longitude: -76.8,
        depthKm: 12,
        magnitude: 4.0,
        magnitudeType: 'ML' as const,
        status: 'Localización hipocentral preliminar' as const,
        notes: 'v1',
        classification: 'calculado' as const,
      },
    ],
  };

  const rejected = applyEventCorrection(baseEv, {
    sourceStationOrAgency: 'Arribo AM.TEST',
    newLatitude: 7.5,
    newLongitude: -77.2,
    newOriginTimeUtc: '2026-12-26T23:53:31.849Z',
    forceDiscardReason: 'Error excesivo de prueba',
  });
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.updatedEvent.originTimeUtc, '2026-12-26T23:53:17.979Z');
});

test('GlobalQuake S-wave/coda guard (ClusterAnalysis.couldBeSArrival) suppresses ghost cluster picks while keeping new P arrivals', () => {
  const originMs = Date.UTC(2026, 11, 26, 12, 0, 0);
  const existingEv = {
    internalId: 'qp-live-origin',
    latitude: 8.0,
    longitude: -80.9,
    depthKm: 10,
    originTimeMs: originMs,
    magnitude: 3.7,
  };
  const stations = [
    { id: 'AM.R038E', latitude: 7.955, longitude: -80.4137, elevationM: 40 }, // ~54 km
    { id: 'AM.RFA73', latitude: 8.5315, longitude: -82.4444, elevationM: 200 }, // ~180 km
  ];
  // Predicted S arrival at ~54 km (depth 10, vs 3.5) ≈ sqrt(54^2+10^2)/3.5 ≈ 15.7s
  const sPickMs = originMs + 16_000;
  const sCheck = couldBeSArrivalGQ({
    stationLat: stations[0].latitude,
    stationLon: stations[0].longitude,
    stationElevationM: stations[0].elevationM,
    pickTimeMs: sPickMs,
    event: existingEv,
    vpKmS: 5.8,
    vsKmS: 3.5,
  });
  assert.equal(sCheck.isSWaveOrCoda, true);

  // Predicted P arrival at ~54 km ≈ 9.5s must NOT be flagged as S-wave
  const pCheck = couldBeSArrivalGQ({
    stationLat: stations[0].latitude,
    stationLon: stations[0].longitude,
    stationElevationM: stations[0].elevationM,
    pickTimeMs: originMs + 9_500,
    event: existingEv,
    vpKmS: 5.8,
    vsKmS: 3.5,
  });
  assert.equal(pCheck.isSWaveOrCoda, false);

  const filtered = filterOutSWavePicksGQ(
    [
      { network: 'AM', station: 'R038E', phaseType: 'P', arrivalTimeUtc: new Date(sPickMs).toISOString() },
      { network: 'AM', station: 'RFA73', phaseType: 'P', arrivalTimeUtc: new Date(originMs + 120_000).toISOString() },
    ],
    stations,
    [existingEv],
    { vpKmS: 5.8, vsKmS: 3.5, nowMs: originMs + 130_000 }
  );
  assert.equal(filtered.suppressedSWaveCount, 1);
  assert.equal(filtered.cleanPicks.length, 1);
  assert.equal(filtered.cleanPicks[0].station, 'RFA73');
});

test('GlobalQuake correctnessPct (1800ms), IQR deltaP, and adaptive P-only MIN_RATIO reject false clusters', () => {
  const originMs = Date.UTC(2026, 11, 26, 12, 0, 0);
  const correctness = computeStationCorrectnessGQ([
    { stationId: 'AM.A', absResidualMs: 420 },
    { stationId: 'AM.B', absResidualMs: 2450 },
    { stationId: 'AM.C', absResidualMs: 3100 },
  ]);
  assert.equal(correctness.correctStations, 1);
  assert.equal(correctness.correctnessPct, 33.3);
  assert.deepEqual(correctness.outlierStationIds, ['AM.B', 'AM.C']);

  // IQR deltaP strict GlobalQuake formula for >= 4 stations
  const badIqr = checkDeltaPGQ([originMs, originMs + 100, originMs + 150, originMs + 200], 100);
  assert.equal(badIqr.ok, false);
  const goodIqr = checkDeltaPGQ([originMs, originMs + 1000, originMs + 2800, originMs + 4200], 100);
  assert.equal(goodIqr.ok, true);

  // Unified gate rejects 3-station P-only cluster with poor correctness and ratio < 11.0
  const rejected = evaluatePrePublishQualityGQ({
    lat: 8.2,
    lon: -80.5,
    depthKm: 12,
    originMs,
    magnitude: 3.4,
    rmsSec: 0.9,
    uncertaintyKm: 55,
    stationCount: 3,
    correctStations: 3,
    rootLat: 8.2,
    rootLon: -80.5,
    sPhaseCount: 0,
    pResidualsMs: [
      { stationId: 'AM.A', absResidualMs: 500 },
      { stationId: 'AM.B', absResidualMs: 2500 },
      { stationId: 'AM.C', absResidualMs: 2900 },
    ],
    participatingStations: [
      { id: 'AM.A', lat: 8.0, lon: -80.4, pArrivalMs: originMs + 5000, maxRatio: 10.4 },
      { id: 'AM.B', lat: 8.4, lon: -80.0, pArrivalMs: originMs + 12000, maxRatio: 9.8 },
      { id: 'AM.C', lat: 8.8, lon: -81.2, pArrivalMs: originMs + 18000, maxRatio: 8.9 },
    ],
    onlineStations: [],
    triggeredStationTimesMs: new Map(),
  });
  assert.equal(rejected.allowPublish, false);
  assert.equal(rejected.correctnessPct, 33.3);
  assert.ok(rejected.reasons.some((r) => r.includes('MIN_RATIO')));
  assert.ok(rejected.reasons.some((r) => r.includes('Consistencia de estaciones')));
});

test('GlobalQuake checkGapResetGQ triggers reset only when gap exceeds GAP_THRESHOLD', () => {
  assert.equal(checkGapResetGQ(100_000, 105_000).shouldReset, false);
  assert.equal(checkGapResetGQ(100_000, 120_000).shouldReset, true);
  assert.equal(checkGapResetGQ(0, 120_000).shouldReset, false);
});

test('classifyMaritimeOrBorderZone correctly identifies Azuero Peninsula and surrounding maritime zones', () => {
  // Southern Azuero / Tonosí / Pedasí / Punta Mala offshore
  assert.equal(classifyMaritimeOrBorderZone(7.35, -80.64), 'Sur de Azuero (Península de Azuero)');
  assert.equal(classifyMaritimeOrBorderZone(7.20, -80.20), 'Sur de Azuero (Península de Azuero)');
  assert.equal(classifyMaritimeOrBorderZone(7.45, -80.00), 'Sur de Azuero (Península de Azuero)');

  // Bahía de Parita (Herrera / Los Santos coastal shelf)
  assert.equal(classifyMaritimeOrBorderZone(8.05, -80.40), 'Bahía de Parita (Península de Azuero)');

  // Golfo de Montijo / Coiba
  assert.equal(classifyMaritimeOrBorderZone(7.50, -81.50), 'Golfo de Montijo / Isla Coiba');

  // Golfo de Panamá (Las Perlas / central)
  assert.equal(classifyMaritimeOrBorderZone(8.20, -79.50), 'Golfo de Panamá');
});

test('manual station hiding normalizes IDs, suppresses hidden picks/detections/peaks, and restores cleanly on unhide', async () => {
  const svc = new SeismicBackendService({ persistToDisk: false });
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Hide using lowercase/whitespace full ID and bare station code
  const saved = svc.setHiddenStationIds(['  am.r038e  ', 'R0B80', 'invalid id!']);
  assert.deepEqual(saved, ['AM.R038E', 'R0B80']);
  assert.equal(svc.isStationHidden('AM', 'R038E'), true);
  assert.equal(svc.isStationHidden('am', 'r038e'), true);
  assert.equal(svc.isStationHidden('AM', 'R0B80'), true);
  assert.equal(svc.isStationHidden('PA', 'R0B80'), true);
  assert.equal(svc.isStationHidden('AM', 'RE9F3'), false);

  const detHidden: DetectionResult = {
    id: 'det-hidden-1',
    detectedAtUtc: nowIso,
    network: 'AM',
    station: 'R038E',
    channel: 'EHZ',
    method: 'STA/LTA',
    parameters: '1.0/15.0',
    staLtaRatio: 12.0,
    quality: 'Alta',
    dataSource: 'Raspberry Shake CAPS',
  };
  const pickHidden: PhasePick = {
    id: 'pick-hidden-1',
    network: 'AM',
    station: 'R038E',
    channel: 'EHZ',
    phaseType: 'P',
    arrivalTimeUtc: nowIso,
    quality: 'Impulsiva (i)',
    uncertaintySec: 0.1,
    method: 'STA/LTA',
  };
  const resHidden = await svc.evaluateLiveSignalBatch({
    stationId: 'AM.R038E',
    detections: [detHidden],
    picks: [pickHidden],
    peakVelMs: 0.002,
    peakWoodAndersonMm: 5.0,
    nowMs,
  });
  assert.equal(resHidden.newDetections.length, 0);
  assert.equal(resHidden.newPicks.length, 0);

  // Bare-code hidden station should also be suppressed
  const resBareHidden = await svc.evaluateLiveSignalBatch({
    stationId: 'AM.R0B80',
    detections: [{ ...detHidden, id: 'det-hidden-2', station: 'R0B80' }],
    picks: [{ ...pickHidden, id: 'pick-hidden-2', station: 'R0B80' }],
    nowMs,
  });
  assert.equal(resBareHidden.newDetections.length, 0);
  assert.equal(resBareHidden.newPicks.length, 0);

  // Non-hidden station should still be ingested
  const resVisible = await svc.evaluateLiveSignalBatch({
    stationId: 'AM.RE9F3',
    detections: [{ ...detHidden, id: 'det-vis-1', station: 'RE9F3' }],
    picks: [{ ...pickHidden, id: 'pick-vis-1', station: 'RE9F3' }],
    nowMs,
  });
  assert.equal(resVisible.newDetections.length, 1);
  assert.equal(resVisible.newPicks.length, 1);

  // Reactivating all stations allows AM.R038E to ingest again
  const cleared = svc.setHiddenStationIds([]);
  assert.deepEqual(cleared, []);
  assert.equal(svc.isStationHidden('AM', 'R038E'), false);
  const resUnhidden = await svc.evaluateLiveSignalBatch({
    stationId: 'AM.R038E',
    detections: [{ ...detHidden, id: 'det-unhidden-1', detectedAtUtc: new Date(nowMs + 10_000).toISOString() }],
    picks: [{ ...pickHidden, id: 'pick-unhidden-1', arrivalTimeUtc: new Date(nowMs + 10_000).toISOString() }],
    nowMs: nowMs + 10_000,
  });
  assert.equal(resUnhidden.newDetections.length, 1);
  assert.equal(resUnhidden.newPicks.length, 1);
});
