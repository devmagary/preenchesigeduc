/**
 * Cliente para o cofre RAM-only do background script.
 * Mantém fallback em memória da instância atual quando executado fora de extensão (testes unitários).
 * NUNCA persiste senha em storage, cookies ou logs.
 */

let localFallbackRamSecret = '';

interface ExtRuntimeSendLike {
  runtime?: {
    sendMessage?: (msg: unknown, cb?: (res: unknown) => void) => Promise<unknown> | void;
    lastError?: { message?: string };
  };
}

function getRuntimeApi(): ExtRuntimeSendLike['runtime'] | null {
  const g = globalThis as unknown as { chrome?: ExtRuntimeSendLike; browser?: ExtRuntimeSendLike };
  if (g.chrome?.runtime?.sendMessage) return g.chrome.runtime;
  if (g.browser?.runtime?.sendMessage) return g.browser.runtime;
  return null;
}

function sendRuntimeMessage(payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const runtime = getRuntimeApi();
  if (!runtime?.sendMessage) return Promise.resolve(null);

  return new Promise((resolve) => {
    try {
      const maybePromise = runtime.sendMessage?.(payload, (res: unknown) => {
        if (runtime.lastError) {
          resolve(null);
          return;
        }
        resolve((res as Record<string, unknown>) ?? null);
      });
      if (maybePromise && typeof (maybePromise as Promise<unknown>).then === 'function') {
        (maybePromise as Promise<unknown>)
          .then((res) => resolve((res as Record<string, unknown>) ?? null))
          .catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

export async function setFreqRamSecret(secret: string, ttlMs = 180_000): Promise<boolean> {
  localFallbackRamSecret = secret;
  const res = await sendRuntimeMessage({
    type: 'PREENCHE_FREQ_SECRET_SET',
    secret,
    ttlMs,
  });
  return Boolean(res?.ok) || Boolean(secret);
}

export async function getFreqRamSecret(): Promise<string | null> {
  const res = await sendRuntimeMessage({ type: 'PREENCHE_FREQ_SECRET_GET' });
  if (res && typeof res.secret === 'string' && res.secret.length > 0) {
    return res.secret;
  }
  return localFallbackRamSecret || null;
}

export async function clearFreqRamSecret(): Promise<void> {
  localFallbackRamSecret = '';
  await sendRuntimeMessage({ type: 'PREENCHE_FREQ_SECRET_CLEAR' });
}
