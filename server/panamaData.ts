import fs from 'node:fs';
import path from 'node:path';
import { GLOBAL_ISC_SOUND_CATALOG } from '../src/lib/globalConfig.ts';
import type { NetworkRegistryEntry, SoundAsset } from '../src/types/seismic.ts';

export const PANAMA_NETWORK_REGISTRY: NetworkRegistryEntry[] = [
  {
    code: 'RP',
    name: 'Universidad de Panama Seismic Network',
    institution: 'Instituto de Geociencias de la Universidad de Panamá (IGC-UP)',
    doi: null,
    startDate: '2002-01-01',
    endDate: null,
    fdsnStationUrl: null,
    dataselectUrl: null,
    seedlinkHost: null,
    publicCoordinatesAvailable: false,
    notes:
      'Red sismológica nacional oficial registrada en FDSN (código RP). No expone metadatos ni formas de onda públicas abiertas en EarthScope FDSN; sus estaciones no se inventan ni se extrapolan.',
  },
  {
    code: 'PA',
    name: 'ChiriNet (Red Sísmica Volcán Barú)',
    institution: 'Red Sísmica Volcán Barú / OSOP',
    doi: '10.7914/SN/PA',
    startDate: '2000-01-01',
    endDate: null,
    fdsnStationUrl: 'https://service.earthscope.org/fdsnws/station/1/query?network=PA',
    dataselectUrl: 'https://service.earthscope.org/fdsnws/dataselect/1/query',
    seedlinkHost: 'rtserve.earthscope.org:18000',
    publicCoordinatesAvailable: true,
    notes:
      'Red sísmica en Chiriquí (Volcán Barú). La estación PA.BRU2 tiene metadatos FDSN Station públicos en EarthScope y registro en RingServer.',
  },
  {
    code: 'PC',
    name: 'Panama Canal Network',
    institution: 'Autoridad del Canal de Panamá (ACP)',
    doi: null,
    startDate: '2004-01-01',
    endDate: null,
    fdsnStationUrl: null,
    dataselectUrl: null,
    seedlinkHost: null,
    publicCoordinatesAvailable: false,
    notes:
      'Red sismológica de la Autoridad del Canal de Panamá registrada en FDSN (código PC). Datos y coordenadas de uso institucional restringido.',
  },
  {
    code: 'P0',
    name: 'Red Acelerográfica de Panamá (RAP)',
    institution: 'Universidad Católica Santa María La Antigua (USMA)',
    doi: '10.7914/x7xf-jb43',
    startDate: '2024-01-01',
    endDate: null,
    fdsnStationUrl: null,
    dataselectUrl: null,
    seedlinkHost: null,
    publicCoordinatesAvailable: false,
    notes:
      'Red acelerográfica nacional registrada en FDSN en 2024 (código P0, DOI 10.7914/x7xf-jb43). Pendiente de exposición pública abierta vía FDSN Station.',
  },
  {
    code: 'VP',
    name: 'Programa de Instrumentación Sísmica (PINS)',
    institution: 'Universidad Tecnológica de Panamá (UTP)',
    doi: '10.7914/nmxx-py59',
    startDate: '2022-01-01',
    endDate: null,
    fdsnStationUrl: null,
    dataselectUrl: null,
    seedlinkHost: null,
    publicCoordinatesAvailable: false,
    notes:
      'Red acelerográfica PINS de la UTP registrada en FDSN desde 2022 (código VP, DOI 10.7914/nmxx-py59). Metadatos de estaciones no publicados en EarthScope.',
  },
  {
    code: 'CU',
    name: 'Caribbean Network (USGS)',
    institution: 'U.S. Geological Survey / Albuquerque Seismological Laboratory',
    doi: '10.7914/SN/CU',
    startDate: '2006-09-06',
    endDate: null,
    fdsnStationUrl: 'https://service.earthscope.org/fdsnws/station/1/query?network=CU&station=BCIP',
    dataselectUrl: 'https://service.earthscope.org/fdsnws/dataselect/1/query',
    seedlinkHost: 'rtserve.earthscope.org:18000',
    publicCoordinatesAvailable: true,
    notes:
      'Incluye la estación permanente CU.BCIP (Isla Barro Colorado, Panamá) con metadatos FDSN Station, datos MiniSEED vía FDSN Dataselect y flujo SeedLink en EarthScope.',
  },
  {
    code: 'AM',
    name: 'Raspberry Shake Citizen Science Network',
    institution: 'Raspberry Shake / Comunidad Sismológica en Panamá',
    doi: '10.7914/SN/AM',
    startDate: '2016-01-01',
    endDate: null,
    fdsnStationUrl: 'https://data.raspberryshake.org/fdsnws/station/1/query',
    dataselectUrl: 'https://data.raspberryshake.org/fdsnws/dataselect/1/query',
    seedlinkHost: null,
    publicCoordinatesAvailable: true,
    notes:
      'Estaciones ciudadanas y académicas activas en Panamá (Chiriquí, Panamá, Los Santos, Bocas del Toro, Veraguas) servidas por FDSN Station de Raspberry Shake.',
  },
  {
    code: 'XV',
    name: 'Seismic Monitoring of Gatun Dam, Panama Canal (1997-1998)',
    institution: 'PASSCAL / EarthScope Historical Archive',
    doi: '10.7914/SN/XV_1997',
    startDate: '1997-01-01',
    endDate: '1998-12-31',
    fdsnStationUrl: 'https://service.earthscope.org/fdsnws/station/1/query?network=XV',
    dataselectUrl: 'https://service.earthscope.org/fdsnws/dataselect/1/query',
    seedlinkHost: null,
    publicCoordinatesAvailable: true,
    notes:
      'Despliegue histórico temporal finalizado en diciembre de 1998 alrededor de la Represa de Gatún (15 estaciones con metadatos y archivo histórico en EarthScope).',
  },
];

export function getVerifiedIscSounds(): SoundAsset[] {
  const baseDir = path.resolve(process.cwd(), 'public', 'assets', 'aistudio');
  const results: SoundAsset[] = [];

  for (const spec of GLOBAL_ISC_SOUND_CATALOG) {
    const filePath = path.join(baseDir, spec.filename);
    if (!fs.existsSync(filePath)) continue;
    const stats = fs.statSync(filePath);
    results.push({
      id: `isc-${spec.filename}`,
      name: spec.name,
      filename: spec.filename,
      url: `/assets/aistudio/${spec.filename}`,
      format: 'MP3',
      sizeBytes: stats.size,
      durationSec: null,
      category: spec.category,
      origin: 'ISC (Instituto de Sismología de Caimitillo)',
      enabled: spec.enabled,
      volume: spec.volume,
      assignedTo: [...spec.suggestedAssignments],
    });
  }

  return results;
}
