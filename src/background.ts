/**
 * Service Worker / Background Script minimalista do Preenche SIGEduc.
 *
 * ÚNICA responsabilidade: manter a senha opcional de auto-gravação de Frequência
 * EXCLUSIVAMENTE em memória RAM durante recarregamentos de página (POST JSF)
 * dentro de um lote de múltiplas datas na mesma aba do SIGEduc.
 *
 * Garantias de privacidade:
 * - ZERO escrita em chrome.storage, localStorage, sessionStorage, IndexedDB, cookies ou logs.
 * - Escopo estrito por tabId e origin permitida (SIGEduc-BA ou 127.0.0.1 em build E2E).
 * - Expiração automática por TTL curto + limpeza imediata ao concluir, cancelar, fechar aba ou sair da origem.
 */

interface RamSecretEntry {
  origin: string;
  secret: string;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_TTL_MS = 180_000; // 3 minutos
const MIN_TTL_MS = 10_000;
const MAX_TTL_MS = 300_000;

const secretsByTab = new Map<number, RamSecretEntry>();

function extractAllowedOrigin(urlStr?: string): string | null {
  if (!urlStr) return null;
  try {
    const parsed = new URL(urlStr);
    if (parsed.origin === 'https://sigeduc.educacao.ba.gov.br') {
      return parsed.origin;
    }
    if (parsed.hostname === '127.0.0.1' && parsed.protocol === 'http:') {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

function clearTabSecret(tabId: number): void {
  const existing = secretsByTab.get(tabId);
  if (!existing) return;
  clearTimeout(existing.timer);
  existing.secret = '';
  secretsByTab.delete(tabId);
}

function setTabSecret(tabId: number, origin: string, secret: string, requestedTtlMs?: number): void {
  clearTabSecret(tabId);
  if (!secret) return;
  const ttlMs = Math.min(Math.max(Number(requestedTtlMs) || DEFAULT_TTL_MS, MIN_TTL_MS), MAX_TTL_MS);
  const expiresAt = Date.now() + ttlMs;
  const timer = setTimeout(() => {
    clearTabSecret(tabId);
  }, ttlMs);
  secretsByTab.set(tabId, { origin, secret, expiresAt, timer });
}

function getTabSecret(tabId: number, origin: string): string | null {
  const entry = secretsByTab.get(tabId);
  if (!entry) return null;
  if (entry.origin !== origin || Date.now() > entry.expiresAt) {
    clearTabSecret(tabId);
    return null;
  }
  // Renovar TTL enquanto o lote continua ativo na mesma aba e origem
  clearTimeout(entry.timer);
  entry.expiresAt = Date.now() + DEFAULT_TTL_MS;
  entry.timer = setTimeout(() => {
    clearTabSecret(tabId);
  }, DEFAULT_TTL_MS);
  return entry.secret;
}

interface ExtRuntimeLike {
  runtime?: {
    onMessage?: {
      addListener: (
        fn: (
          msg: unknown,
          sender: { tab?: { id?: number }; url?: string },
          sendResponse: (res?: unknown) => void
        ) => boolean | void
      ) => void;
    };
  };
  tabs?: {
    onRemoved?: {
      addListener: (fn: (tabId: number) => void) => void;
    };
  };
}

const g = globalThis as unknown as { chrome?: ExtRuntimeLike; browser?: ExtRuntimeLike };
const api = g.chrome?.runtime ? g.chrome : g.browser;

api?.runtime?.onMessage?.addListener((msg, sender, sendResponse) => {
  const payload = msg as { type?: string; secret?: unknown; ttlMs?: number } | null;
  if (!payload?.type || !payload.type.startsWith('PREENCHE_FREQ_SECRET_')) {
    return false;
  }

  const tabId = sender?.tab?.id;
  const origin = extractAllowedOrigin(sender?.url);
  if (typeof tabId !== 'number' || !origin) {
    sendResponse({ ok: false, secret: null });
    return true;
  }

  if (payload.type === 'PREENCHE_FREQ_SECRET_SET') {
    const secret = typeof payload.secret === 'string' ? payload.secret : '';
    setTabSecret(tabId, origin, secret, payload.ttlMs);
    sendResponse({ ok: true });
    return true;
  }

  if (payload.type === 'PREENCHE_FREQ_SECRET_GET') {
    const secret = getTabSecret(tabId, origin);
    sendResponse({ ok: Boolean(secret), secret });
    return true;
  }

  if (payload.type === 'PREENCHE_FREQ_SECRET_CLEAR') {
    clearTabSecret(tabId);
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

try {
  api?.tabs?.onRemoved?.addListener((tabId) => {
    clearTabSecret(tabId);
  });
} catch {
  // noop se API tabs não estiver exposta no contexto
}
