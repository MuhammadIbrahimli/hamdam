import { createOpenAI } from '@ai-sdk/openai';
import { transcribe } from 'ai';
import { config } from '../config.ts';
import { parseModelSpec } from '../ai/model.ts';

export type Transcriber = (audio: Buffer, mediaType: string) => Promise<string>;

let override: Transcriber | undefined;

/** Tests plug in a fake speech-to-text here. */
export function useTranscriber(next: Transcriber | undefined): void {
  override = next;
}

/** True when voice messages can be turned into text with the keys in .env. */
export function voiceReady(): boolean {
  if (override) return true;
  try {
    return parseModelSpec(config.HAMDAM_VOICE_MODEL).provider === 'openai' && !!config.OPENAI_API_KEY;
  } catch {
    return false;
  }
}

/** Turns a voice message into text. */
export async function speechToText(audio: Buffer, mediaType: string): Promise<string> {
  if (override) return override(audio, mediaType);
  const spec = parseModelSpec(config.HAMDAM_VOICE_MODEL);
  if (spec.provider !== 'openai') throw new Error('Voice works with an OpenAI model for now.');
  const openai = createOpenAI({ apiKey: config.OPENAI_API_KEY });
  const result = await transcribe({ model: openai.transcription(spec.id), audio });
  return result.text.trim();
}
