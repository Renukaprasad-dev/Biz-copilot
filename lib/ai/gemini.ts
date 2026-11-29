import { GoogleGenAI, type Part } from '@google/genai';
import { z } from 'zod';

/**
 * Server-only assertion to prevent accidental bundling in client components.
 */
function assertServerOnly(): void {
  if (typeof window !== 'undefined') {
    throw new Error('Gemini AI client must only be invoked in server environments (API routes).');
  }
}

/**
 * Typed error when GEMINI_API_KEY is not configured.
 */
export class GeminiKeyMissingError extends Error {
  readonly code = 'KEY_MISSING' as const;
  constructor(message: string = 'GEMINI_API_KEY is not configured') {
    super(message);
    this.name = 'GeminiKeyMissingError';
  }
}

/**
 * Typed error when Gemini free tier or project quota is exceeded.
 */
export class GeminiQuotaExceededError extends Error {
  readonly code = 'QUOTA_EXCEEDED' as const;
  constructor(message: string = 'Gemini API quota exceeded or rate limited') {
    super(message);
    this.name = 'GeminiQuotaExceededError';
  }
}

/**
 * Check if an error represents quota exhaustion or rate limits.
 */
export function isQuotaExceededError(err: unknown): boolean {
  if (err instanceof GeminiQuotaExceededError) return true;
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; code?: number })?.status || (err as { status?: number; code?: number })?.code;
  return (
    status === 429 ||
    /429|RESOURCE_EXHAUSTED|quota|rate limit|too many requests/i.test(msg)
  );
}

/**
 * Check if an error is transient and retryable (429 or 503).
 */
export function isRetryableError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number; code?: number })?.status || (err as { status?: number; code?: number })?.code;
  return (
    status === 429 ||
    status === 503 ||
    /429|503|RESOURCE_EXHAUSTED|UNAVAILABLE|overloaded|service unavailable/i.test(msg)
  );
}

/**
 * Known fallback models in preference order if the configured model is unavailable (e.g. 404 or 503).
 * Verified against Google ModelService.ListModels.
 */
export const FALLBACK_MODELS = [
  'gemini-flash-latest',
  'gemini-3.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-2.5-flash',
];

/**
 * Returns the configured Gemini model name.
 * Uses process.env.GEMINI_MODEL if specified; otherwise defaults to gemini-flash-latest
 * (Google canonical alias pointing to the latest stable Flash model).
 */
export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL || 'gemini-flash-latest';
}

/**
 * Check if an error indicates that the requested model is unavailable, not found, deprecated, or overloaded.
 */
export function isModelUnavailableError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  const status =
    (err as { status?: number; code?: number })?.status ||
    (err as { status?: number; code?: number })?.code;
  return (
    status === 404 ||
    status === 503 ||
    /404|503|NOT_FOUND|UNAVAILABLE|no longer available|is not found|unsupported model|not supported|high demand|overloaded/i.test(msg)
  );
}

/**
 * Extract a recommended model from an error message if suggested by Google Gemini API.
 * e.g. "Please update your code to use models/gemini-3.8-flash for the latest features..."
 */
export function extractRecommendedModel(err: unknown): string | null {
  if (!err) return null;
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/use\s+(?:models\/)?([a-zA-Z0-9.\-_]+)\s+for/i);
  return match ? match[1] : null;
}

/**
 * Sanitize error message to ensure no API keys or credentials can be leaked.
 */
export function sanitizeErrorMessage(err: unknown): string {
  if (!err) return 'Unknown error';
  let msg = err instanceof Error ? err.message : String(err);
  msg = msg.replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_KEY]');
  msg = msg.replace(/key=[^&\s]+/gi, 'key=[REDACTED]');
  msg = msg.replace(/bearer\s+[a-zA-Z0-9.\-_]+/gi, 'Bearer [REDACTED]');
  return msg;
}

/**
 * Helper to execute a model operation with automatic multi-model fallback if 404/503/unavailable.
 */
async function executeWithModelFallback<T>(
  preferredModel: string,
  operation: (model: string) => Promise<T>
): Promise<T> {
  const modelsToTry = [
    preferredModel,
    ...FALLBACK_MODELS.filter((m) => m !== preferredModel),
  ];

  let lastError: unknown;
  for (let i = 0; i < modelsToTry.length; i++) {
    const currentModel = modelsToTry[i];
    try {
      return await operation(currentModel);
    } catch (err) {
      lastError = err;
      if (isModelUnavailableError(err) || isRetryableError(err)) {
        const recommended = extractRecommendedModel(err);
        if (recommended && recommended !== currentModel) {
          const existingIdx = modelsToTry.indexOf(recommended);
          if (existingIdx > i) {
            modelsToTry.splice(existingIdx, 1);
          }
          modelsToTry.splice(i + 1, 0, recommended);
        }

        if (i < modelsToTry.length - 1) {
          console.warn(
            `[Gemini] Model "${currentModel}" unavailable/overloaded (${sanitizeErrorMessage(err)}). Retrying with candidate "${modelsToTry[i + 1]}".`
          );
          continue;
        }
      }
      throw err;
    }
  }

  throw lastError;
}

/**
 * Server-only helper that creates the GoogleGenAI client from env vars.
 */
export function getGeminiClient(): GoogleGenAI {
  assertServerOnly();
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new GeminiKeyMissingError('GEMINI_API_KEY is not configured in environment variables');
  }
  return new GoogleGenAI({ apiKey });
}

export type PromptContent = string | Part | (string | Part)[];

export interface GeminiOptions {
  model?: string;
  systemInstruction?: string;
  temperature?: number;
  timeoutMs?: number;
  abortSignal?: AbortSignal;
}

/**
 * Clean markdown JSON code fences if returned by the model.
 */
export function cleanJsonText(text: string): string {
  let cleaned = text.trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.slice(7);
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.slice(3);
  }
  if (cleaned.endsWith('```')) {
    cleaned = cleaned.slice(0, -3);
  }
  return cleaned.trim();
}

/**
 * Retry helper executing a single retry on 429/503 with backoff.
 */
async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isRetryableError(err)) {
      // 1 retry with exponential backoff (1200ms)
      await new Promise((resolve) => setTimeout(resolve, 1200));
      try {
        return await fn();
      } catch (retryErr) {
        if (isQuotaExceededError(retryErr)) {
          throw new GeminiQuotaExceededError('Gemini API quota exceeded or rate limited');
        }
        throw retryErr;
      }
    }
    throw err;
  }
}

/**
 * Generate text using the official Gemini SDK.
 */
export async function generateText(
  prompt: PromptContent,
  options?: GeminiOptions
): Promise<string> {
  assertServerOnly();
  const client = getGeminiClient();
  const initialModel = options?.model || getGeminiModel();

  const timeoutMs = options?.timeoutMs || 50000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const signal = options?.abortSignal
    ? anySignal([options.abortSignal, controller.signal])
    : controller.signal;

  try {
    const response = await executeWithModelFallback(initialModel, async (modelToUse) => {
      return await withRetry(async () => {
        return await client.models.generateContent({
          model: modelToUse,
          contents: prompt,
          config: {
            systemInstruction: options?.systemInstruction,
            temperature: options?.temperature ?? 0.2,
            thinkingConfig: { thinkingBudget: 0 },
            abortSignal: signal,
          },
        });
      });
    });

    return response.text || '';
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new GeminiQuotaExceededError('Gemini API quota exceeded');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Generate structured JSON using Gemini's structured JSON output and validate with Zod.
 */
export async function generateJson<T>(
  prompt: PromptContent,
  schema: z.ZodType<T>,
  options?: GeminiOptions
): Promise<T> {
  assertServerOnly();
  const client = getGeminiClient();
  const initialModel = options?.model || getGeminiModel();

  const jsonSchema = z.toJSONSchema(schema);
  const timeoutMs = options?.timeoutMs || 50000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const signal = options?.abortSignal
    ? anySignal([options.abortSignal, controller.signal])
    : controller.signal;

  try {
    const response = await executeWithModelFallback(initialModel, async (modelToUse) => {
      return await withRetry(async () => {
        return await client.models.generateContent({
          model: modelToUse,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseJsonSchema: jsonSchema,
            systemInstruction: options?.systemInstruction,
            temperature: options?.temperature ?? 0.1,
            abortSignal: signal,
          },
        });
      });
    });

    const rawText = response.text || '';
    const cleaned = cleanJsonText(rawText);
    const parsed = JSON.parse(cleaned);
    return schema.parse(parsed);
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new GeminiQuotaExceededError('Gemini API quota exceeded');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Stream text chunks from Gemini.
 */
export async function* generateTextStream(
  prompt: PromptContent,
  options?: GeminiOptions
): AsyncGenerator<string, void, unknown> {
  assertServerOnly();
  const client = getGeminiClient();
  const initialModel = options?.model || getGeminiModel();

  const timeoutMs = options?.timeoutMs || 50000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const signal = options?.abortSignal
    ? anySignal([options.abortSignal, controller.signal])
    : controller.signal;

  try {
    const stream = await executeWithModelFallback(initialModel, async (modelToUse) => {
      return await withRetry(async () => {
        return await client.models.generateContentStream({
          model: modelToUse,
          contents: prompt,
          config: {
            systemInstruction: options?.systemInstruction,
            temperature: options?.temperature ?? 0.2,
            thinkingConfig: { thinkingBudget: 0 },
            abortSignal: signal,
          },
        });
      });
    });

    for await (const chunk of stream) {
      if (chunk.text) {
        yield chunk.text;
      }
    }
  } catch (err) {
    if (isQuotaExceededError(err)) {
      throw new GeminiQuotaExceededError('Gemini API quota exceeded');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Combine multiple AbortSignals safely.
 */
function anySignal(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort();
      return controller.signal;
    }
    signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  return controller.signal;
}
