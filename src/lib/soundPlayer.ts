import type { SeismicEvent, SoundAsset, SoundAssignmentKey } from '../types/seismic.ts';
import { computePanamaShakeMap, estimatePointMmi } from './shakeMapMmi.ts';

export function getMagnitudeSoundKey(mag: number): SoundAssignmentKey {
  if (mag < 3.0) return 'mag_lt_3';
  if (mag < 4.0) return 'mag_3_to_3_9';
  if (mag < 5.0) return 'mag_4_to_4_9';
  if (mag < 6.0) return 'mag_5_to_5_9';
  return 'mag_gte_6';
}

const ROMAN_MMI_VALUES: Record<string, number> = {
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  VII: 7,
  VIII: 8,
  IX: 9,
  X: 10,
  XI: 11,
  XII: 12,
};

/**
 * Parses numeric, Roman numeral ('IV', 'MMI V', etc.), or text MMI representations
 * into numeric MMI intensity without altering the ShakeMap calculation model.
 */
export function parseMmiValue(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const withoutPrefix = trimmed.replace(/^MMI\s*/i, '').trim();
  const romanMatch = withoutPrefix.match(/^(XII|XI|IX|VIII|VII|VI|IV|V|III|II|I|X)\b/i);
  if (romanMatch) {
    const val = ROMAN_MMI_VALUES[romanMatch[1].toUpperCase()];
    if (val !== undefined) return val;
  }

  const numericMatch = withoutPrefix.match(/-?\d+(?:\.\d+)?/);
  if (numericMatch) {
    const num = Number(numericMatch[0]);
    if (Number.isFinite(num)) return num;
  }
  return null;
}

/**
 * Computes the highest estimated MMI intensity for an event across ShakeMap province zones
 * and directly at the epicenter (distanceKm = 0) so shallow local events report true peak MMI.
 * Preserves observed USGS ShakeMap intensities without overwriting them with magnitude heuristics.
 */
export function getEventPeakMmi(
  ev: Pick<SeismicEvent, 'latitude' | 'longitude' | 'depthKm' | 'magnitude' | 'mmiMap'>
): number {
  const zones =
    ev.mmiMap && ev.mmiMap.length > 0
      ? ev.mmiMap
      : ev.magnitude !== null
      ? computePanamaShakeMap(ev)
      : [];

  let zonePeak = 0;
  for (const z of zones) {
    const parsedNum = parseMmiValue(z.mmi);
    const parsedRoman = parseMmiValue(z.roman);
    const candidate = parsedNum ?? parsedRoman ?? 0;
    if (Number.isFinite(candidate) && candidate > zonePeak) {
      zonePeak = candidate;
    }
  }

  const hasObservedShakeMap =
    Array.isArray(ev.mmiMap) &&
    ev.mmiMap.length > 0 &&
    ev.mmiMap.some((z) => z.source === 'usgs_shakemap');

  const epicenterMmi =
    !hasObservedShakeMap && ev.magnitude !== null
      ? estimatePointMmi({
          magnitude: ev.magnitude,
          depthKm: ev.depthKm ?? 10,
          epicentralDistanceKm: 0,
        }).mmi
      : 0;

  return Number(Math.max(zonePeak, epicenterMmi).toFixed(2));
}

/**
 * Resolves ALL independent MMI intensity sound categories strictly from real MMI intensity
 * (never ML/Mw magnitude, magnitude thresholds, P-wave or Shindo sounds):
 * - MMI I..III (peakMmi < 3.5): []
 * - MMI IV (3.5 <= peakMmi < 4.5): ['mmi_significativo']
 * - MMI V..X+ (peakMmi >= 4.5): ['mmi_significativo', 'mmi_intenso'] (both active independently)
 */
export function resolveEventIntensitySoundKeys(
  peakMmi: number | string,
  assets: SoundAsset[]
): SoundAssignmentKey[] {
  const numericMmi = parseMmiValue(peakMmi);
  if (numericMmi === null || !Number.isFinite(numericMmi) || numericMmi < 3.5) {
    return [];
  }
  const hasEnabled = (key: SoundAssignmentKey) =>
    assets.some((a) => a.enabled && a.assignedTo.includes(key));

  const keys: SoundAssignmentKey[] = [];
  if (numericMmi >= 3.5 && hasEnabled('mmi_significativo')) {
    keys.push('mmi_significativo');
  }
  if (numericMmi >= 4.5 && hasEnabled('mmi_intenso')) {
    keys.push('mmi_intenso');
  }
  return keys;
}

/**
 * Legacy single-key helper retained for compatibility: prioritizes 'mmi_intenso' at V+
 * and 'mmi_significativo' at IV+. New callers should use resolveEventIntensitySoundKeys.
 */
export function resolveEventIntensitySoundKey(
  peakMmi: number,
  assets: SoundAsset[]
): SoundAssignmentKey | null {
  const keys = resolveEventIntensitySoundKeys(peakMmi, assets);
  if (keys.includes('mmi_intenso')) return 'mmi_intenso';
  if (keys.includes('mmi_significativo')) return 'mmi_significativo';
  return null;
}

export interface EvaluateMmiTriggerInput {
  eventId: string;
  peakMmi: number | string;
  assets: SoundAsset[];
  soundMasterEnabled: boolean;
  muted: boolean;
  firedSignificativo: Set<string>;
  firedIntenso: Set<string>;
  persistedSeenKeys?: Set<string>;
}

/**
 * Evaluates which MMI audio alerts should fire right now for a given event,
 * enforcing strict independence between MMI Significativo (>= IV) and MMI Intenso (>= V),
 * deduplicating across repeated refreshes, and honoring sound preferences.
 */
export function evaluateEventMmiAudioTriggers(
  input: EvaluateMmiTriggerInput
): SoundAssignmentKey[] {
  const {
    eventId,
    peakMmi,
    assets,
    soundMasterEnabled,
    muted,
    firedSignificativo,
    firedIntenso,
    persistedSeenKeys,
  } = input;

  if (muted || !soundMasterEnabled) {
    return [];
  }

  const candidateKeys = resolveEventIntensitySoundKeys(peakMmi, assets);
  if (candidateKeys.length === 0) return [];

  const toTrigger: SoundAssignmentKey[] = [];
  const sigPersistKey = `mmi4-${eventId}`;
  const intPersistKey = `mmi5-${eventId}`;

  if (
    candidateKeys.includes('mmi_significativo') &&
    !firedSignificativo.has(eventId) &&
    !persistedSeenKeys?.has(sigPersistKey)
  ) {
    firedSignificativo.add(eventId);
    persistedSeenKeys?.add(sigPersistKey);
    toTrigger.push('mmi_significativo');
  }

  if (
    candidateKeys.includes('mmi_intenso') &&
    !firedIntenso.has(eventId) &&
    !persistedSeenKeys?.has(intPersistKey)
  ) {
    firedIntenso.add(eventId);
    persistedSeenKeys?.add(intPersistKey);
    toTrigger.push('mmi_intenso');
  }

  return toTrigger;
}

export interface SoundPlaybackResult {
  ok: boolean;
  blockedByAutoplay?: boolean;
  error?: string;
}

export interface PlayAssetOptions {
  stopPrevious?: boolean;
  tag?: string;
}

class SoundPlayerEngine {
  private audioCtx: AudioContext | null = null;
  private decodedCache = new Map<string, AudioBuffer>();
  private activeSources = new Map<AudioBufferSourceNode, string | undefined>();
  private activeHtmlAudios = new Map<HTMLAudioElement, string | undefined>();
  public autoplayBlocked = false;
  public unlocked = false;

  private getOrCreateContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.audioCtx) return this.audioCtx;
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      this.audioCtx = new Ctor();
      return this.audioCtx;
    } catch {
      return null;
    }
  }

  /**
   * Must be called inside a user gesture (pointerdown/click) so delayed
   * simulation steps, wave arrivals, and SSE alerts can play without
   * browser autoplay blocking.
   */
  async unlock(): Promise<boolean> {
    const ctx = this.getOrCreateContext();
    if (!ctx) return false;
    if (this.unlocked && ctx.state === 'running') return true;
    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const buffer = ctx.createBuffer(1, 1, 22050);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start(0);
      this.unlocked = ctx.state === 'running';
      if (this.unlocked) {
        this.autoplayBlocked = false;
      }
      return this.unlocked;
    } catch {
      return false;
    }
  }

  /**
   * Stops active audio sources. When `tag` is provided, stops ONLY playback
   * belonging to that channel (e.g. 'qp_live') without interrupting MMI or P-wave alerts.
   */
  stop(tag?: string): void {
    for (const [audio, entryTag] of Array.from(this.activeHtmlAudios.entries())) {
      if (tag && entryTag !== tag) continue;
      try {
        audio.pause();
        audio.currentTime = 0;
      } catch {
        // ignore cleanup error
      }
      this.activeHtmlAudios.delete(audio);
    }
    for (const [src, entryTag] of Array.from(this.activeSources.entries())) {
      if (tag && entryTag !== tag) continue;
      try {
        src.stop();
      } catch {
        // already ended
      }
      this.activeSources.delete(src);
    }
  }

  async probeDuration(url: string): Promise<number | null> {
    return new Promise((resolve) => {
      const audio = new Audio();
      audio.preload = 'metadata';
      const cleanup = () => {
        audio.removeEventListener('loadedmetadata', onLoaded);
        audio.removeEventListener('error', onErr);
      };
      const onLoaded = () => {
        const dur = Number.isFinite(audio.duration) ? Number(audio.duration.toFixed(2)) : null;
        cleanup();
        resolve(dur);
      };
      const onErr = () => {
        cleanup();
        resolve(null);
      };
      audio.addEventListener('loadedmetadata', onLoaded);
      audio.addEventListener('error', onErr);
      audio.src = url;
    });
  }

  private async loadDecodedBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    const cached = this.decodedCache.get(url);
    if (cached) return cached;
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const arr = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      this.decodedCache.set(url, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  async playAsset(
    asset: SoundAsset,
    masterVolume: number = 1.0,
    opts: PlayAssetOptions = {}
  ): Promise<SoundPlaybackResult> {
    if (!asset.enabled) {
      return { ok: false, error: 'Sonido desactivado en biblioteca.' };
    }
    const stopPrevious = opts.stopPrevious ?? true;
    const tag = opts.tag;
    const targetVolume = Math.max(0, Math.min(1, asset.volume * masterVolume));

    if (stopPrevious) {
      this.stop(tag);
    }

    // Prefer unlocked Web Audio API so delayed callbacks (setTimeout / SSE / waves)
    // never trip iframe/autoplay gesture expiration.
    const ctx = this.getOrCreateContext();
    if (ctx) {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        if (ctx.state === 'running') {
          const decoded = await this.loadDecodedBuffer(ctx, asset.url);
          if (decoded) {
            const source = ctx.createBufferSource();
            const gain = ctx.createGain();
            source.buffer = decoded;
            gain.gain.value = targetVolume;
            source.connect(gain);
            gain.connect(ctx.destination);
            this.activeSources.set(source, tag);
            source.onended = () => {
              this.activeSources.delete(source);
            };
            source.start(0);
            this.unlocked = true;
            this.autoplayBlocked = false;
            return { ok: true };
          }
        }
      } catch {
        // Fall through to HTMLAudioElement fallback
      }
    }

    try {
      const audio = new Audio(asset.url);
      audio.volume = targetVolume;
      this.activeHtmlAudios.set(audio, tag);
      audio.addEventListener(
        'ended',
        () => {
          this.activeHtmlAudios.delete(audio);
        },
        { once: true }
      );
      await audio.play();
      this.autoplayBlocked = false;
      return { ok: true };
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError') {
        this.autoplayBlocked = true;
        return {
          ok: false,
          blockedByAutoplay: true,
          error: 'El navegador bloqueó la reproducción automática hasta que interactúes con la página.',
        };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Error al reproducir archivo de audio.',
      };
    }
  }

  async playForAssignment(
    assets: SoundAsset[],
    assignment: SoundAssignmentKey,
    masterEnabled: boolean,
    masterVolume: number,
    opts: PlayAssetOptions = {}
  ): Promise<{ playedAsset: SoundAsset | null; result: SoundPlaybackResult }> {
    if (!masterEnabled) {
      return { playedAsset: null, result: { ok: false, error: 'Audio maestro silenciado.' } };
    }
    const matches = assets.filter((a) => a.enabled && a.assignedTo.includes(assignment));
    if (matches.length === 0) {
      return {
        playedAsset: null,
        result: { ok: false, error: `Sin sonido asignado a "${assignment}".` },
      };
    }
    // Play all enabled assets assigned to this category (e.g. default + custom sounds)
    // while keeping the first result for backwards-compatible caller reporting.
    const results = await Promise.all(
      matches.map((asset, idx) =>
        this.playAsset(asset, masterVolume, {
          ...opts,
          stopPrevious: idx === 0 ? opts.stopPrevious : false,
        })
      )
    );
    const firstOkIdx = results.findIndex((r) => r.ok);
    const chosenIdx = firstOkIdx >= 0 ? firstOkIdx : 0;
    const anyBlockedByAutoplay = results.some((r) => r.blockedByAutoplay);
    const primaryResult = anyBlockedByAutoplay && !results[chosenIdx].blockedByAutoplay
      ? { ...results[chosenIdx], blockedByAutoplay: true }
      : results[chosenIdx];
    return { playedAsset: matches[chosenIdx], result: primaryResult };
  }

  async playFirstMatchingAssignment(
    assets: SoundAsset[],
    assignments: Array<SoundAssignmentKey | null | undefined>,
    masterEnabled: boolean,
    masterVolume: number,
    opts: PlayAssetOptions = {}
  ): Promise<{
    playedAsset: SoundAsset | null;
    matchedKey: SoundAssignmentKey | null;
    result: SoundPlaybackResult;
  }> {
    if (!masterEnabled) {
      return {
        playedAsset: null,
        matchedKey: null,
        result: { ok: false, error: 'Audio maestro silenciado o desactivado.' },
      };
    }
    for (const key of assignments) {
      if (!key) continue;
      const matching = assets.find((a) => a.enabled && a.assignedTo.includes(key));
      if (matching) {
        const result = await this.playAsset(matching, masterVolume, opts);
        return { playedAsset: matching, matchedKey: key, result };
      }
    }
    return {
      playedAsset: null,
      matchedKey: null,
      result: { ok: false, error: 'Ninguna de las categorías solicitadas tiene un sonido asignado y activo.' },
    };
  }
}

export const soundPlayer = new SoundPlayerEngine();
