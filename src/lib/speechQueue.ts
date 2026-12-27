import type {
  AnnouncementEventType,
  PriorityLevel,
  VoiceAnnouncementItem,
  VoiceProfile,
} from '../types/seismic';

export interface SpeechQueueConfig {
  enabled: boolean;
  voice: VoiceProfile | null;
  style: string;
  model: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
  volume: number;
  rate: number;
  pitch: number;
  minIntervalSec: number;
  repeatCount: number;
  interruptLowerPriority: boolean;
}

type QueueListener = (snapshot: {
  queue: VoiceAnnouncementItem[];
  history: VoiceAnnouncementItem[];
  speaking: VoiceAnnouncementItem | null;
  autoplayBlocked: boolean;
  lastTtsNotice: string | null;
}) => void;

export function sanitizeTextForSpeech(text: string): string {
  let s = text;

  // Symbols and punctuation
  s = s.replace(/→|->/g, ' a ');
  s = s.replace(/Δ/g, 'variación de ');
  s = s.replace(/·/g, ', ');
  s = s.replace(/\+/g, 'más ');

  // English pronunciation of QuakePa ("Cueic-Pa", avoids Spanish "cuake")
  s = s.replace(/\bQuakePa\b/gi, 'Cueic-Pa');
  s = s.replace(/\bQuakeFAST\b/gi, 'Cueic-Fast');
  s = s.replace(/\bQuake\b/gi, 'Cueic');

  // Roman numerals MMI (prevent spelling out M-M-I or Roman letters)
  s = s.replace(/\bMMI\s+VIII\b/gi, 'intensidad ocho');
  s = s.replace(/\bMMI\s+VII\b/gi, 'intensidad siete');
  s = s.replace(/\bMMI\s+VI\b/gi, 'intensidad seis');
  s = s.replace(/\bMMI\s+IV\b/gi, 'intensidad cuatro');
  s = s.replace(/\bMMI\s+IX\b/gi, 'intensidad nueve');
  s = s.replace(/\bMMI\s+III\b/gi, 'intensidad tres');
  s = s.replace(/\bMMI\s+II\b/gi, 'intensidad dos');
  s = s.replace(/\bMMI\s+V\b/gi, 'intensidad cinco');
  s = s.replace(/\bMMI\s+X\b/gi, 'intensidad diez');
  s = s.replace(/\bMMI\s+I\b/gi, 'intensidad uno');

  // Abbreviations for depth
  s = s.replace(/\bProf\.?\s*[:=]?\s*/gi, 'profundidad ');

  // Magnitude before number: "M 6.2", "M: 6.2", "M=6.2", "M6.2", "Mag 6.2", "Mag. 6.2"
  s = s.replace(/\b(Mag|Magnitud)\.?\s*[:=]?\s*([0-9]+([.,][0-9]+)?)\b/gi, 'magnitud $2');
  s = s.replace(/\bM\s*[:=]?\s*([0-9]+([.,][0-9]+)?)\b/gi, 'magnitud $1');
  s = s.replace(/\bM([0-9]+\.[0-9]+|[0-9]+)\b/g, 'magnitud $1');

  // Strip redundant magnitude unit abbreviations after "magnitud [num]"
  // e.g., "magnitud 6.2 m", "magnitud 6.2 M", "magnitud 6.2 Mw" -> "magnitud 6.2"
  // (Prevents Spanish TTS from reading the trailing 'm' or 'M' as "metros"!)
  s = s.replace(/\b(magnitud\s+[0-9]+([.,][0-9]+)?)\s*(Mw|Mww|ML|mb|Ms|md|m|M)\b/gi, '$1');

  // Suffix magnitudes when not preceded by "magnitud"
  s = s.replace(/\b([0-9]+([.,][0-9]+)?)\s*(Mw|Mww)\b/gi, 'magnitud de momento $1');
  s = s.replace(/\b([0-9]+([.,][0-9]+)?)\s*ML\b/gi, 'magnitud local $1');
  s = s.replace(/\b([0-9]+([.,][0-9]+)?)\s*mb\b/gi, 'magnitud $1');
  s = s.replace(/\b([0-9]+([.,][0-9]+)?)\s*Ms\b/gi, 'magnitud superficial $1');

  // If "magnitud [num] m" somehow remains, strip the trailing m/M
  s = s.replace(/(\bmagnitud\s+[0-9]+([.,][0-9]+)?)\s+[mM]\b/gi, '$1');

  // Units of distance and time
  s = s.replace(/\bkm\/s\b/gi, 'kilómetros por segundo');
  s = s.replace(/\bkm\b/gi, 'kilómetros');
  s = s.replace(/(\d+)\s*(seg|segs)\b/gi, '$1 segundos');
  s = s.replace(/(\d+)\s*s\b/gi, '$1 segundos');

  // Ensure "Onda P" and "Onda S" are crystal clear and intact
  // (Notice: we do not touch \bs\b in isolation, only (\d+)\s*s)

  // Station codes and abbreviations:
  // Prevents Spanish TTS normalizers from reading "AM." as "a. m." and "DC" (e.g. in station R2DC8 or HDC) as "después de Cristo"!
  s = s.replace(/\bAM\.([A-Z0-9]+)\b/gi, 'estación $1');
  s = s.replace(/([A-Z0-9]+)DC([A-Z0-9]*)/gi, '$1 de ce $2');
  s = s.replace(/([A-Z0-9]*)DC([A-Z0-9]+)/gi, '$1 de ce $2');
  s = s.replace(/(?:\b[dD]\.[cC]\.|\b[dD]\.[cC]\b|\bDC\b)/g, 'de ce');

  // Collapse double spaces
  s = s.replace(/\s{2,}/g, ' ').trim();
  return s;
}

export function resolveBrowserVoiceMatchName(
  voiceId?: string | null,
  displayName?: string | null
): string {
  if (voiceId && voiceId.startsWith('webspeech-')) {
    return voiceId.slice('webspeech-'.length);
  }
  return (displayName || '').replace(/\s*\(Navegador\)$/i, '').trim();
}

export function pickMatchingBrowserVoice<T extends { name: string; lang: string }>(
  voices: T[],
  voiceId?: string | null,
  displayName?: string | null
): T | undefined {
  const nativeName = resolveBrowserVoiceMatchName(voiceId, displayName);
  const nativeLower = nativeName.toLowerCase();
  return (
    (nativeName && voices.find((v) => v.name === nativeName)) ||
    (nativeLower && voices.find((v) => v.name.toLowerCase() === nativeLower)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('es-pa')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('es-419')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('es-us')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('es-mx')) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('es'))
  );
}

export class SpanishSpeechQueue {
  private queue: VoiceAnnouncementItem[] = [];
  private history: VoiceAnnouncementItem[] = [];
  private speaking: VoiceAnnouncementItem | null = null;
  private activeAudio: HTMLAudioElement | null = null;
  private lastSpokenAtMs = 0;
  private recentDedupeKeys = new Map<string, number>();
  private manualBypassIds = new Set<string>();
  private audioUnlocked = false;
  private listeners = new Set<QueueListener>();
  public autoplayBlocked = false;
  private lastTtsNotice: string | null = null;
  private blockedByAutoplayItem: VoiceAnnouncementItem | null = null;
  private config: SpeechQueueConfig = {
    enabled: true,
    voice: null,
    style: 'Institucional',
    model: 'gemini-3.8-flash-lite-tts',
    volume: 0.9,
    rate: 1.0,
    pitch: 1.0,
    minIntervalSec: 4,
    repeatCount: 1,
    interruptLowerPriority: true,
  };

  subscribe(listener: QueueListener): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot() {
    return {
      queue: [...this.queue],
      history: [...this.history],
      speaking: this.speaking,
      autoplayBlocked: this.autoplayBlocked,
      lastTtsNotice: this.lastTtsNotice,
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const l of this.listeners) l(snap);
  }

  updateConfig(partial: Partial<SpeechQueueConfig>): void {
    this.config = { ...this.config, ...partial };
  }

  async unlockAudio(): Promise<boolean> {
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
        }
        window.speechSynthesis.getVoices();
      }
      if (!this.audioUnlocked) {
        const ctx = new AudioContext();
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        this.audioUnlocked = ctx.state === 'running';
        await ctx.close();
      }
      this.autoplayBlocked = false;
      if (this.blockedByAutoplayItem) {
        const retryItem = { ...this.blockedByAutoplayItem, status: 'en_cola' as const, errorMessage: undefined };
        this.blockedByAutoplayItem = null;
        this.queue.unshift(retryItem);
      }
      this.emit();
      void this.processNext();
      return this.audioUnlocked;
    } catch {
      return false;
    }
  }

  enqueue(params: {
    eventType: AnnouncementEventType;
    priority: PriorityLevel;
    text: string;
    dedupeKey: string;
    isSimulated?: boolean;
    bypassRateLimit?: boolean;
  }): VoiceAnnouncementItem {
    const nowMs = Date.now();
    const lastKeyMs = this.recentDedupeKeys.get(params.dedupeKey);
    const voiceId = this.config.voice?.id || 'none';

    const item: VoiceAnnouncementItem = {
      id: `tts-${nowMs}-${Math.random().toString(36).slice(2, 7)}`,
      dedupeKey: params.dedupeKey,
      eventType: params.eventType,
      priority: params.priority,
      text: params.text,
      timestampUtc: new Date(nowMs).toISOString(),
      status: 'en_cola',
      voiceId,
      isSimulated: params.isSimulated,
    };

    if (!this.config.enabled && !params.bypassRateLimit) {
      item.status = 'omitido';
      item.errorMessage = 'Locución por voz desactivada.';
      this.history = [item, ...this.history].slice(0, 120);
      this.emit();
      return item;
    }

    if (!params.bypassRateLimit && lastKeyMs && nowMs - lastKeyMs < 45_000) {
      item.status = 'omitido';
      item.errorMessage = 'Anuncio duplicado suprimido por ventana antirrepetición.';
      this.history = [item, ...this.history].slice(0, 120);
      this.emit();
      return item;
    }

    this.recentDedupeKeys.set(params.dedupeKey, nowMs);

    if (params.bypassRateLimit) {
      this.manualBypassIds.add(item.id);
      this.queue = [];
      if (this.speaking) {
        this.stopCurrentPlayback(true);
      }
      this.queue.unshift(item);
      this.emit();
      void this.processNext();
      return item;
    }

    if (params.priority <= 2) {
      this.queue = this.queue.filter((q) => q.priority <= 2);
      if (this.config.interruptLowerPriority && this.speaking && this.speaking.priority > 2) {
        this.stopCurrentPlayback(true);
      }
    }

    if (this.queue.length >= 4) {
      this.queue = this.queue.slice(0, 3);
    }

    this.queue.push(item);
    this.queue.sort((a, b) => a.priority - b.priority);
    this.emit();
    void this.processNext();
    return item;
  }

  cancelPending(): void {
    const cancelled = this.queue.map((q) => ({ ...q, status: 'cancelado' as const }));
    this.queue = [];
    this.history = [...cancelled, ...this.history].slice(0, 120);
    this.stopCurrentPlayback(true);
    this.emit();
  }

  private stopCurrentPlayback(markCancelled: boolean): void {
    if (this.activeAudio) {
      this.activeAudio.pause();
      this.activeAudio = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (this.speaking && markCancelled) {
      const stopped = { ...this.speaking, status: 'cancelado' as const };
      this.history = [stopped, ...this.history].slice(0, 120);
      this.speaking = null;
    }
  }

  private async processNext(): Promise<void> {
    if (this.speaking || this.queue.length === 0) return;

    const head = this.queue[0];
    const isManualBypass = this.manualBypassIds.has(head.id);
    const nowMs = Date.now();
    const waitMs = this.config.minIntervalSec * 1000 - (nowMs - this.lastSpokenAtMs);
    if (!isManualBypass && waitMs > 0 && this.lastSpokenAtMs > 0) {
      setTimeout(() => void this.processNext(), Math.min(waitMs, 5000));
      return;
    }

    const next = this.queue.shift()!;
    this.manualBypassIds.delete(next.id);
    next.status = 'reproduciendo';
    this.speaking = next;
    this.emit();

    try {
      const repeats = Math.max(1, Math.min(3, this.config.repeatCount));
      for (let r = 0; r < repeats; r++) {
        if (this.speaking?.id !== next.id) return;
        await this.speakOnce(next);
      }
      if (this.speaking?.id === next.id) {
        next.status = 'completado';
        this.lastSpokenAtMs = Date.now();
        this.history = [next, ...this.history].slice(0, 120);
        this.speaking = null;
        this.emit();
      }
    } catch (err) {
      if (this.speaking?.id === next.id) {
        next.status = 'error';
        next.errorMessage = err instanceof Error ? err.message : 'Error de reproducción de voz';
        if (this.autoplayBlocked) {
          this.blockedByAutoplayItem = { ...next };
        }
        this.history = [next, ...this.history].slice(0, 120);
        this.speaking = null;
        this.emit();
      }
    }

    if (this.queue.length > 0) {
      void this.processNext();
    }
  }

  private async speakOnce(item: VoiceAnnouncementItem): Promise<void> {
    const voice = this.config.voice;
    const spokenText = sanitizeTextForSpeech(item.text);
    const canTryGemini =
      (!voice && typeof navigator !== 'undefined' && navigator.onLine !== false) ||
      Boolean(voice && voice.provider === 'gemini_tts' && voice.available && voice.enabled);

    if (canTryGemini) {
      try {
        const resp = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: spokenText,
            voiceName: voice?.geminiVoiceName || 'Charon',
            style: this.config.style,
            model: this.config.model,
          }),
        });
        const json = (await resp.json()) as {
          audioBase64?: string;
          mimeType?: string;
          error?: string;
          model?: string;
          fallbackFromModel?: string;
        };
        if (!resp.ok || !json.audioBase64) {
          throw new Error(json.error || `Error Gemini TTS (HTTP ${resp.status})`);
        }

        this.lastTtsNotice = json.fallbackFromModel
          ? `Modelo ${json.fallbackFromModel} alcanzó su límite diario; se usó ${json.model || 'gemini-3.8-flash-tts'} automáticamente con la voz ${voice?.geminiVoiceName || 'Charon'}.`
          : null;
        item.providerUsed = 'gemini_tts';
        await this.playBase64Audio(json.audioBase64, json.mimeType || 'audio/wav');
        return;
      } catch (err) {
        if (this.autoplayBlocked) {
          throw err;
        }
        const errMsg = err instanceof Error ? err.message : 'Error consultando Gemini TTS';
        const isQuota = /429|rate limit|quota|resource_exhausted/i.test(errMsg);
        this.lastTtsNotice = isQuota
          ? `Cuota diaria de Gemini TTS agotada (${voice?.name || 'Charon'}). Se usó voz local del navegador como respaldo temporal.`
          : `No se pudo usar Gemini TTS (${errMsg}). Se usó voz local del navegador como respaldo.`;
        item.errorMessage = isQuota ? 'Cuota Gemini 429; respaldo del navegador' : 'Respaldo del navegador';
        // Fall through cleanly to local browser Web Speech Spanish voice if available
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          item.providerUsed = 'web_speech';
          await this.speakWithWebSpeech(spokenText, voice?.id || '', voice?.name || '');
          return;
        }
        throw err;
      }
    }

    // Browser Web Speech API Spanish voice if explicitly chosen or fallback
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      this.lastTtsNotice = null;
      item.providerUsed = 'web_speech';
      await this.speakWithWebSpeech(spokenText, voice?.id || '', voice?.name || '');
      return;
    }

    throw new Error(
      voice?.unavailableReason ||
        'No hay una voz habilitada y disponible para reproducir el anuncio.'
    );
  }

  private playBase64Audio(base64: string, mimeType: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const audio = new Audio(`data:${mimeType};base64,${base64}`);
      audio.volume = Math.max(0, Math.min(1, this.config.volume));
      audio.playbackRate = Math.max(0.6, Math.min(1.6, this.config.rate));
      this.activeAudio = audio;

      audio.onended = () => {
        this.activeAudio = null;
        this.autoplayBlocked = false;
        resolve();
      };
      audio.onerror = () => {
        this.activeAudio = null;
        reject(new Error('Fallo al decodificar el audio WAV de voz.'));
      };
      audio.play().catch((err) => {
        this.activeAudio = null;
        if (err instanceof DOMException && err.name === 'NotAllowedError') {
          this.autoplayBlocked = true;
          reject(
            new Error(
              'Audio bloqueado por el navegador. Presiona "Habilitar Audio" en la barra superior.'
            )
          );
        } else {
          reject(err);
        }
      });
    });
  }

  private speakWithWebSpeech(text: string, voiceId: string, voiceName: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const startSpeech = () => {
        const voices = window.speechSynthesis.getVoices() || [];
        const match = pickMatchingBrowserVoice(voices, voiceId, voiceName);
        if (!match && voices.length === 0) {
          reject(
            new Error(
              'Este navegador no reporta voces locales instaladas para síntesis Web Speech.'
            )
          );
          return;
        }

        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = match?.lang || 'es-ES';
        utter.volume = Math.max(0, Math.min(1, this.config.volume));
        utter.rate = Math.max(0.6, Math.min(1.6, this.config.rate));
        utter.pitch = Math.max(0.5, Math.min(1.5, this.config.pitch));
        if (match) utter.voice = match;

        let settled = false;
        const safetyTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            resolve();
          }
        }, Math.max(12_000, text.length * 140));

        utter.onend = () => {
          clearTimeout(safetyTimer);
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        utter.onerror = (e) => {
          clearTimeout(safetyTimer);
          if (!settled) {
            settled = true;
            if (e.error === 'not-allowed') {
              this.autoplayBlocked = true;
              reject(
                new Error(
                  'Voz del navegador bloqueada por política de autoplay. Haz clic en "Habilitar Audio".'
                )
              );
              return;
            }
            if (e.error === 'canceled' || e.error === 'interrupted') {
              resolve();
              return;
            }
            reject(new Error(`Síntesis del navegador falló: ${e.error}`));
          }
        };

        try {
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
          window.speechSynthesis.speak(utter);
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
        } catch (err) {
          clearTimeout(safetyTimer);
          if (!settled) {
            settled = true;
            reject(
              err instanceof Error
                ? err
                : new Error('No se pudo iniciar la síntesis de voz del navegador.')
            );
          }
        }
      };

      const existing = window.speechSynthesis.getVoices() || [];
      if (existing.length > 0) {
        startSpeech();
        return;
      }

      let started = false;
      const timer = setTimeout(() => {
        if (!started) {
          started = true;
          startSpeech();
        }
      }, 600);
      window.speechSynthesis.addEventListener?.(
        'voiceschanged',
        () => {
          if (!started) {
            started = true;
            clearTimeout(timer);
            startSpeech();
          }
        },
        { once: true }
      );
    });
  }
}

export const speechQueue = new SpanishSpeechQueue();
