import { GoogleGenAI } from '@google/genai';
import { classifyGeminiQuota, getHttpStatus, getProviderErrorDetails, isGeminiNetworkError } from './gemini-errors.js';

export const AI_REQUEST_TIMEOUT_MS = 90_000;

export function geminiConfig(env = process.env) {
  const model = (value, defaultModel) => value?.trim().replace(/^models\//, '') || defaultModel;
  const primaryModel = model(env.GEMINI_PRIMARY_MODEL || env.PRIMARY_GEMINI_MODEL || env.GEMINI_MODEL, 'gemini-3.5-flash-lite');
  const fallbackModel = model(env.GEMINI_FALLBACK_MODEL || env.FALLBACK_GEMINI_MODEL, 'gemini-3.1-flash-lite');
  const timeout = value => {
    const ms = Number(value);
    // Two sequential model attempts must fit inside the shared 90 second
    // request deadline, with room for queueing and response handling.
    return Number.isSafeInteger(ms) && ms > 0 ? Math.min(ms, 40_000) : 40_000;
  };
  return {
    primaryModel, fallbackModel,
    fallbackEnabled: primaryModel !== fallbackModel && (env.GEMINI_FALLBACK_ENABLED || 'true').trim().toLowerCase() === 'true',
    primaryTimeoutMs: timeout(env.GEMINI_PRIMARY_TIMEOUT_MS),
    fallbackTimeoutMs: timeout(env.GEMINI_FALLBACK_TIMEOUT_MS)
  };
}

const sdkRetries = { attempts: 1 };
export function createGeminiClient(apiKey, baseUrl) {
  return new GoogleGenAI({
    apiKey,
    httpOptions: { retryOptions: sdkRetries, ...(baseUrl ? { baseUrl } : {}) }
  });
}

export function aiTimeout(message = 'The AI request timed out.') {
  return Object.assign(new Error(message), { status: 504, geminiTimeout: true });
}

export function aiDeadline(parent, milliseconds = AI_REQUEST_TIMEOUT_MS, reason = aiTimeout()) {
  const expiresAt = Date.now() + milliseconds;
  const controller = new AbortController();
  const cancel = () => controller.abort(parent.reason);
  if (parent?.aborted) cancel();
  else parent?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(reason), milliseconds);
  return {
    signal: controller.signal,
    expiresAt,
    close() {
      clearTimeout(timer);
      parent?.removeEventListener('abort', cancel);
    }
  };
}

// Enforce the deadline even if a transport fails to settle after aborting.
export async function untilAborted(signal, operation) {
  signal.throwIfAborted();
  let cancel;
  const aborted = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([aborted, operation()]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function fallbackReason(error) {
  if (error.geminiNotConfigured || error.appBudgetExceeded || error.geminiQueueTimeout || error.geminiBlocked) return null;
  const status = getHttpStatus(error);
  const provider = getProviderErrorDetails(error);
  const message = provider.message || error.message || '';
  if (status === 429) return 'rate-limit';
  if (status === 408 || status === 504 || error.name === 'TimeoutError') return 'timeout';
  if (status === 404 || (status === 400 && /model.*(?:not (?:found|available)|does not exist|retired)/i.test(message))) return 'model-unavailable';
  if (status >= 500 && ![501, 505, 506, 510, 511].includes(status)) return 'provider-unavailable';
  if (isGeminiNetworkError(error)) return 'network';
  return null;
}

const blockedReasons = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'MODEL_ARMOR']);

export function createGeminiRouter({
  client, config, schedule, onStart, onSuccess, onFailure,
  log = (event, fields) => console.info(JSON.stringify({ event, ...fields }))
}) {
  return async function generate(request, { abortSignal, stage, onAttempt, onFallback } = {}) {
    const started = Date.now();
    const promptChars = (request.contents || []).flatMap(content => content.parts || [])
      .reduce((size, part) => size + String(part.text || '').length, 0);
    const deadline = aiDeadline(abortSignal);
    let model = config.primaryModel;
    let switchedFor = null;
    let primaryError;
    try {
      if (!client) throw Object.assign(new Error('Gemini is not configured.'), { status: 503, geminiNotConfigured: true });
      for (const [requestedModel, timeoutMs] of [[config.primaryModel, config.primaryTimeoutMs], [config.fallbackModel, config.fallbackTimeoutMs]]) {
        model = requestedModel;
        deadline.signal.throwIfAborted();
        try {
          const response = await schedule(async () => {
            deadline.signal.throwIfAborted();
            onStart?.(request, model);
            const attempt = aiDeadline(deadline.signal, timeoutMs, aiTimeout('Gemini generation timed out.'));
            try {
              onAttempt?.(model);
              return await untilAborted(attempt.signal, () => client.models.generateContent({
                ...request,
                model,
                config: { ...request.config, abortSignal: attempt.signal, httpOptions: { timeout: timeoutMs, retryOptions: sdkRetries } }
              }));
            } finally {
              attempt.close();
            }
          }, deadline.signal);
          const finish = response.candidates?.[0]?.finishReason;
          if (response.promptFeedback?.blockReason || blockedReasons.has(finish)) {
            throw Object.assign(new Error('Gemini blocked this request.'), { status: 422, geminiBlocked: true });
          }
          if (!response.text?.trim()) throw Object.assign(new Error('Gemini returned an empty response.'), { status: 502 });
          onSuccess?.(response, model);
          const usage = response.usageMetadata;
          log('gemini.generation', {
            requestedModel: config.primaryModel, actualModel: model, providerModelVersion: response.modelVersion ?? null,
            fallbackActivated: Boolean(switchedFor), fallbackReason: switchedFor, durationMs: Date.now() - started,
            tokenUsage: usage ? { input: usage.promptTokenCount, output: usage.candidatesTokenCount, total: usage.totalTokenCount } : null,
            promptChars, estimatedInputTokens: Math.ceil(promptChars / 4), success: true, stage
          });
          return { text: response.text, model };
        } catch (error) {
          onFailure?.(error);
          if (primaryError) {
            if ([primaryError, error].every(failure => classifyGeminiQuota(getProviderErrorDetails(failure)) === 'model-daily')) {
              error.geminiBothModelQuotasExhausted = true;
            }
            throw error;
          }
          const reason = fallbackReason(error);
          if (!config.fallbackEnabled || !reason || deadline.signal.aborted) throw error;
          primaryError = error;
          switchedFor = reason;
          onFallback?.(reason);
        }
      }
    } catch (error) {
      log('gemini.generation', {
        requestedModel: config.primaryModel, actualModel: null, lastAttemptedModel: model,
        fallbackActivated: Boolean(switchedFor), fallbackReason: switchedFor, durationMs: Date.now() - started,
        tokenUsage: null, success: false, status: getHttpStatus(error) || null, stage,
        promptChars, estimatedInputTokens: Math.ceil(promptChars / 4)
      });
      throw error;
    } finally {
      deadline.close();
    }
  };
}
