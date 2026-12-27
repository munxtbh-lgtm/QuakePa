const PANAMA_TZ = 'America/Panama';

function normalizeAmPm(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/a\.\s*m\./gi, 'a.m.')
    .replace(/p\.\s*m\./gi, 'p.m.');
}

export function formatTimeInZone(isoOrMs: string | number | Date, timeZone: string): string {
  const date = isoOrMs instanceof Date ? isoOrMs : new Date(isoOrMs);
  if (Number.isNaN(date.getTime())) return '—';
  return normalizeAmPm(
    new Intl.DateTimeFormat('es-PA', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(date)
  );
}

export function formatDateInZone(isoOrMs: string | number | Date, timeZone: string): string {
  const date = isoOrMs instanceof Date ? isoOrMs : new Date(isoOrMs);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('es-PA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function formatDateTimeInZone(isoOrMs: string | number | Date, timeZone: string): string {
  const date = isoOrMs instanceof Date ? isoOrMs : new Date(isoOrMs);
  if (Number.isNaN(date.getTime())) return '—';
  return normalizeAmPm(
    new Intl.DateTimeFormat('es-PA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(date)
  );
}

export function formatPanamaTime(isoOrMs: string | number | Date): string {
  return formatTimeInZone(isoOrMs, PANAMA_TZ);
}

export function formatPanamaDate(isoOrMs: string | number | Date): string {
  return formatDateInZone(isoOrMs, PANAMA_TZ);
}

export function formatUtcTime(isoOrMs: string | number | Date): string {
  return formatTimeInZone(isoOrMs, 'UTC');
}

export function formatPanamaDateTime(isoOrMs: string | number | Date): string {
  return formatDateTimeInZone(isoOrMs, PANAMA_TZ);
}

export function formatUtcDateTime(isoOrMs: string | number | Date): string {
  return formatDateTimeInZone(isoOrMs, 'UTC');
}

export function formatRelativeSpanish(isoString: string, nowMs: number = Date.now()): string {
  const t = new Date(isoString).getTime();
  if (Number.isNaN(t)) return 'Fecha desconocida';
  const diffSec = Math.round((nowMs - t) / 1000);
  if (diffSec < 0) return 'En curso';
  if (diffSec < 60) return `Hace ${diffSec} s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Hace ${diffHr} h`;
  const diffDays = Math.floor(diffHr / 24);
  return `Hace ${diffDays} d`;
}
