import type { MagnitudeType } from '../types/seismic.ts';

/**
 * Formats earthquake magnitudes consistently with uppercase "M" BEFORE the number (e.g. "M 4.2"),
 * never trailing lowercase "m" so it is never confused with or read as "metros".
 */
export function formatMagnitude(
  magnitude: number | null | undefined,
  magnitudeType?: MagnitudeType,
  options?: { includeScale?: boolean }
): string {
  if (magnitude === null || magnitude === undefined || !Number.isFinite(magnitude)) {
    return 'M —';
  }
  const base = `M ${magnitude.toFixed(1)}`;
  if (
    options?.includeScale &&
    magnitudeType &&
    magnitudeType !== 'desconocido' &&
    magnitudeType.toLowerCase() !== 'm'
  ) {
    return `${base} (${magnitudeType})`;
  }
  return base;
}
