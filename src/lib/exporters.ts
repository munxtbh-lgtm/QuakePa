import type { ActivityLogEntry, SeismicEvent, SeismicStation } from '../types/seismic.ts';
import { formatPanamaDateTime } from './timePanama.ts';

function csvEscape(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportEventsToCsv(events: SeismicEvent[]): string {
  const headers = [
    'ID Interno',
    'ID Externo',
    'Fecha/Hora Nacional Panamá',
    'Magnitud',
    'Tipo Magnitud',
    'Profundidad (km)',
    'Latitud',
    'Longitud',
    'Provincia / Zona',
    'Región',
    'Fuente',
    'Estado de Revisión',
    'Clasificación de Dato',
    'Simulado',
  ];

  const rows = events.map((ev) => [
    csvEscape(ev.internalId),
    csvEscape(ev.externalId),
    csvEscape(formatPanamaDateTime(ev.originTimeUtc)),
    csvEscape(ev.magnitude !== null ? ev.magnitude.toFixed(1) : 'Desconocida'),
    csvEscape(ev.magnitudeType),
    csvEscape(ev.depthKm !== null ? ev.depthKm.toFixed(1) : 'Desconocida'),
    csvEscape(ev.latitude.toFixed(4)),
    csvEscape(ev.longitude.toFixed(4)),
    csvEscape(ev.province),
    csvEscape(ev.region),
    csvEscape(ev.source),
    csvEscape(ev.status),
    csvEscape(ev.classification),
    csvEscape(ev.isSimulated ? 'Sí' : 'No'),
  ]);

  return '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

export function exportEventsToJson(events: SeismicEvent[]): string {
  return JSON.stringify(
    {
      platform: 'QuakePa',
      author: 'Isaac Vigil',
      exportedAtUtc: new Date().toISOString(),
      disclaimer:
        'Plataforma independiente de monitoreo y análisis sísmico de Panamá. Los tipos de magnitud y estados de revisión se conservan según su fuente original.',
      count: events.length,
      events,
    },
    null,
    2
  );
}

export function exportStationsToCsv(stations: SeismicStation[]): string {
  const headers = [
    'Red',
    'Código',
    'Nombre',
    'Latitud',
    'Longitud',
    'Elevación (m)',
    'Institución',
    'Provincia',
    'Canales',
    'Sensor',
    'Estado Disponibilidad',
    'Fuente Metadatos',
  ];
  const rows = stations.map((s) => [
    csvEscape(s.network),
    csvEscape(s.code),
    csvEscape(s.name),
    csvEscape(s.latitude.toFixed(5)),
    csvEscape(s.longitude.toFixed(5)),
    csvEscape(s.elevationM ?? 'Desconocida'),
    csvEscape(s.institution),
    csvEscape(s.province),
    csvEscape(s.channels.join(' ')),
    csvEscape(s.sensorType || 'Desconocido'),
    csvEscape(s.availabilityStatus),
    csvEscape(s.infoSource),
  ]);
  return '\uFEFF' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

export function exportActivityToJson(logs: ActivityLogEntry[]): string {
  return JSON.stringify(
    {
      platform: 'QuakePa',
      author: 'Isaac Vigil',
      exportedAtUtc: new Date().toISOString(),
      totalEntries: logs.length,
      logs,
    },
    null,
    2
  );
}
