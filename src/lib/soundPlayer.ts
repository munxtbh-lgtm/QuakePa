import type { SoundAsset, SoundAssignmentKey } from '../types/seismic';

export function getMagnitudeSoundKey(mag: number): SoundAssignmentKey {
  if (mag < 3.0) return 'mag_lt_3';
  if (mag < 4.0) return 'mag_3_to_3_9';
  if (mag < 5.0) return 'mag_4_to_4_9';
  if (mag < 6.0) return 'mag_5_to_5_9';
  return 'mag_gte_6';
}

export interface SoundPlaybackResult {
  ok: boolean;
  blockedByAutoplay?: boolean;
  error?: string;
}

export interface PlayAssetOptions {
  stopPrevious?: boolean;
}

class SoundPlayerEngine {
  private currentAudio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private decodedCache = new Map<string, AudioBuffer>();
  private activeSources = new Set<AudioBufferSourceNode>();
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

  stop(): void {
    if (this.currentAudio) {
      this.currentAudio.pause();
      this.currentAudio.currentTime = 0;
      this.currentAudio = null;
    }
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // already ended
      }
    }
    this.activeSources.clear();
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
    const targetVolume = Math.max(0, Math.min(1, asset.volume * masterVolume));

    if (stopPrevious) {
      this.stop();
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
            this.activeSources.add(source);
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
      this.currentAudio = audio;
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
    const matching = assets.find((a) => a.enabled && a.assignedTo.includes(assignment));
    if (!matching) {
      return {
        playedAsset: null,
        result: { ok: false, error: `Sin sonido asignado a "${assignment}".` },
      };
    }
    const result = await this.playAsset(matching, masterVolume, opts);
    return { playedAsset: matching, result };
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
