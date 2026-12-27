import { GoogleGenAI } from '@google/genai';
import type { VoiceProfile } from '../src/types/seismic.ts';

// Dedicated module-scope audioAi client using v1beta as required by Gemini 3.8 TTS models
const audioAi = process.env.GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string; createdAt: number }>();
const MAX_CACHE_ITEMS = 40;

export function getAvailableGeminiVoices(): VoiceProfile[] {
  const hasKey = Boolean(process.env.GEMINI_API_KEY);
  const unavailableReason = hasKey
    ? undefined
    : 'Clave GEMINI_API_KEY no configurada en el servidor';

  return [
    {
      id: 'gemini-kore',
      name: 'Kore (Gemini TTS)',
      provider: 'gemini_tts',
      geminiVoiceName: 'Kore',
      language: 'es-PA / es-419',
      description: 'Voz femenina clara y articulada, adecuada para boletines informativos y locución operacional en español.',
      styles: ['Institucional', 'Informativa', 'Calmante', 'Operadora', 'Técnica', 'Femenina'],
      available: hasKey,
      unavailableReason,
      enabled: true,
    },
    {
      id: 'gemini-charon',
      name: 'Charon (Gemini TTS)',
      provider: 'gemini_tts',
      geminiVoiceName: 'Charon',
      language: 'es-PA / es-419',
      description: 'Voz masculina grave y sobria, ideal para reportes técnicos, actualizaciones hipocentrales y avisos firmes.',
      styles: ['Firme', 'Técnica', 'Institucional', 'Operadora', 'Alerta', 'Masculina'],
      available: hasKey,
      unavailableReason,
      enabled: true,
    },
    {
      id: 'gemini-fenrir',
      name: 'Fenrir (Gemini TTS)',
      provider: 'gemini_tts',
      geminiVoiceName: 'Fenrir',
      language: 'es-PA / es-419',
      description: 'Voz masculina con proyección enérgica para notificaciones prioritarias y eventos relevantes.',
      styles: ['Alerta', 'Firme', 'Operadora', 'Informativa', 'Masculina'],
      available: hasKey,
      unavailableReason,
      enabled: true,
    },
    {
      id: 'gemini-zephyr',
      name: 'Zephyr (Gemini TTS)',
      provider: 'gemini_tts',
      geminiVoiceName: 'Zephyr',
      language: 'es-PA / es-419',
      description: 'Voz neutra y serena orientada a mensajes continuos sin fatiga auditiva.',
      styles: ['Neutra', 'Calmante', 'Informativa', 'Técnica'],
      available: hasKey,
      unavailableReason,
      enabled: true,
    },
    {
      id: 'gemini-puck',
      name: 'Puck (Gemini TTS)',
      provider: 'gemini_tts',
      geminiVoiceName: 'Puck',
      language: 'es-PA / es-419',
      description: 'Voz ágil para avisos breves de estado del sistema y pruebas operativas.',
      styles: ['Informativa', 'Operadora', 'Neutra'],
      available: hasKey,
      unavailableReason,
      enabled: true,
    },
  ];
}

export async function synthesizeSpanishAnnouncement(params: {
  text: string;
  voiceName: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
  style: string;
  model?: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts';
}): Promise<{
  audioBase64: string;
  mimeType: string;
  cached: boolean;
  model: string;
  fallbackFromModel?: string;
}> {
  if (!audioAi) {
    throw new Error('GEMINI_API_KEY no está configurada en el entorno del servidor.');
  }

  const primaryModel = params.model || 'gemini-3.8-flash-lite-tts';
  const fallbackModel =
    primaryModel === 'gemini-3.8-flash-lite-tts'
      ? 'gemini-3.8-flash-tts'
      : 'gemini-3.8-flash-lite-tts';

  const makeCacheKey = (m: string) => `${m}|${params.voiceName}|${params.style}|${params.text}`;
  const cachedPrimary = ttsAudioCache.get(makeCacheKey(primaryModel));
  if (cachedPrimary) {
    return {
      audioBase64: cachedPrimary.audioBase64,
      mimeType: cachedPrimary.mimeType,
      cached: true,
      model: primaryModel,
    };
  }

  const stylePrompt =
    `Locutor profesional de centro de monitoreo sísmico en Panamá (${params.style}). ` +
    `Habla en español latinoamericano claro, sobrio y natural, pronunciando con precisión topónimos panameños como Chiriquí, Darién, Azuero, Veraguas, Coclé, Colón, Bocas del Toro, Ngäbe-Buglé, Guna Yala y Tonosí. ` +
    `Pronuncia siempre con precisión la palabra 'magnitud' ante escalas sísmicas (por ejemplo 'magnitud 6.2') y jamás la palabra 'metros'. Pronuncia las ondas sísmicas como 'Onda P' y 'Onda S'.`;

  const requestWithModel = async (targetModel: 'gemini-3.8-flash-lite-tts' | 'gemini-3.8-flash-tts') => {
    const cachedTarget = ttsAudioCache.get(makeCacheKey(targetModel));
    if (cachedTarget) {
      return {
        audioBase64: cachedTarget.audioBase64,
        mimeType: cachedTarget.mimeType,
        cached: true,
        model: targetModel,
      };
    }

    const interaction = await audioAi.interactions.create({
      model: targetModel,
      input: [
        {
          type: 'text',
          text: params.text,
          annotations: [
            {
              type: 'speech_metadata',
              style: stylePrompt,
            },
          ],
        },
      ],
      response_format: { type: 'audio' },
      generation_config: {
        speech_config: [
          {
            language: 'es-US',
            voice: params.voiceName,
          },
        ],
      },
      store: false,
    });

    const audio = interaction.output_audio;
    if (!audio?.data) {
      throw new Error('El servicio de voz Gemini TTS no devolvió datos de audio.');
    }

    const mimeType = audio.mime_type || 'audio/wav';
    if (ttsAudioCache.size >= MAX_CACHE_ITEMS) {
      const oldestKey = ttsAudioCache.keys().next().value;
      if (oldestKey) ttsAudioCache.delete(oldestKey);
    }
    ttsAudioCache.set(makeCacheKey(targetModel), {
      audioBase64: audio.data,
      mimeType,
      createdAt: Date.now(),
    });

    return {
      audioBase64: audio.data,
      mimeType,
      cached: false,
      model: targetModel,
    };
  };

  try {
    return await requestWithModel(primaryModel);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isQuotaOrRateLimit = /429|rate limit|quota|resource_exhausted/i.test(msg);
    if (!isQuotaOrRateLimit) throw err;

    const fallbackResult = await requestWithModel(fallbackModel);
    return {
      ...fallbackResult,
      fallbackFromModel: primaryModel,
    };
  }
}
