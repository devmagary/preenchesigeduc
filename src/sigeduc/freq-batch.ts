import type { AttendanceDateResult, AttendanceFillReport } from './filler-frequencia';

export const FREQ_BATCH_STORAGE_KEY = 'preenche_sigeduc_freq_batch_v1';
const FREQ_BATCH_TTL_MS = 30 * 60 * 1000; // 30 minutos

export type FreqBatchPhase =
  | 'running'
  | 'awaiting_reload_after_save'
  | 'awaiting_manual_save'
  | 'paused_secret_expired'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface FreqBatchState {
  version: 1;
  turma: string;
  componente: string;
  mode: 'auto' | 'assisted';
  phase: FreqBatchPhase;
  sheetRows: Array<Record<string, string>>;
  nameColumn: string;
  matriculaColumn: string | null;
  observationColumn: string | null;
  dateColumns: string[];
  emptyMeansPresent: boolean;
  currentIndex: number;
  pendingResult: AttendanceDateResult | null;
  datesProcessed: AttendanceDateResult[];
  startedAt: string;
  startedAtMs: number;
  finishedAt?: string;
  errorMessage?: string;
  resultShown?: boolean;
}

export function isFreqBatchActivePhase(phase: FreqBatchPhase): boolean {
  return (
    phase === 'running' ||
    phase === 'awaiting_reload_after_save' ||
    phase === 'awaiting_manual_save' ||
    phase === 'paused_secret_expired'
  );
}

export function compactAttendanceRows(
  rows: Array<Record<string, string>>,
  nameColumn: string,
  matriculaColumn: string | null,
  observationColumn: string | null,
  dateColumns: string[]
): Array<Record<string, string>> {
  const keepCols = new Set<string>([nameColumn, ...dateColumns]);
  if (matriculaColumn) keepCols.add(matriculaColumn);
  if (observationColumn) keepCols.add(observationColumn);

  const cols = Array.from(keepCols);
  return rows.map((row) => {
    const out: Record<string, string> = {};
    for (const c of cols) {
      if (row[c] !== undefined && row[c] !== '') {
        out[c] = row[c];
      }
    }
    return out;
  });
}

export function buildFreqReportFromState(state: FreqBatchState): AttendanceFillReport {
  return {
    startedAt: state.startedAt,
    finishedAt: state.finishedAt ?? new Date().toISOString(),
    cancelled: state.phase === 'cancelled',
    datesProcessed: state.datesProcessed.slice(),
  };
}

export interface SigeducFrequenciaFeedback {
  errors: string[];
  successes: string[];
}

const SUCCESS_MESSAGE_RE =
  /cadastrad[oa](?:\(a\))?\s+com\s+sucesso|gravad[oa]s?\s+com\s+sucesso|atualizad[oa]s?\s+com\s+sucesso|opera[çc][ãa]o\s+realizada\s+com\s+sucesso/i;

function isElementHiddenInline(el: Element): boolean {
  let cur: Element | null = el;
  while (cur) {
    const styleAttr = (cur.getAttribute?.('style') ?? '').toLowerCase();
    if (styleAttr.includes('display:none') || styleAttr.includes('display: none')) {
      return true;
    }
    cur = cur.parentElement ?? null;
  }
  return false;
}

/**
 * Extrai texto visível de um elemento ignorando tags <script> e <style>
 * (no SIGEduc, #painel-erros / #painelErrosAjax embutem <script>function fecharPainelErros()</script> e <style>).
 */
function extractVisibleTextWithoutScripts(el: Element): string {
  const childNodes = (el as { childNodes?: ArrayLike<Node> }).childNodes;
  if (!childNodes || childNodes.length === 0) {
    return String(el.textContent ?? '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const parts: string[] = [];
  const walk = (node: Node) => {
    // 3 = TEXT_NODE, 1 = ELEMENT_NODE
    if (node.nodeType === 3) {
      if (node.nodeValue) parts.push(node.nodeValue);
      return;
    }
    if (node.nodeType === 1) {
      const tag = String((node as Element).tagName ?? '').toUpperCase();
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      const children = node.childNodes;
      if (children) {
        for (let i = 0; i < children.length; i++) {
          walk(children[i]);
        }
      }
    }
  };
  walk(el);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/**
 * Extrai mensagens explícitas de erro ou sucesso renderizadas pelo SIGEduc após gravação de frequência.
 *
 * No SIGEduc/SIGAA, o container `#painel-erros` (e `#painelErrosAjax`) é genérico:
 * - Erros reais ficam em `ul.erros li` / `.erros li` / `.msgErro`
 * - Sucessos ficam em `ul.info li` (mesmo dentro de `#painel-erros`!) / `.msgSucesso`
 * - Também embute tags `<script>` e `<style>` que precisam ser ignoradas.
 */
export function extractSigeducFrequenciaFeedback(doc: Document): SigeducFrequenciaFeedback {
  const errors: string[] = [];
  const successes: string[] = [];
  const seenErr = new Set<string>();
  const seenOk = new Set<string>();

  const pushUnique = (target: string[], seen: Set<string>, raw: string | null | undefined) => {
    const txt = String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!txt || txt.length < 3 || seen.has(txt)) return;
    seen.add(txt);
    target.push(txt);
  };

  const successSelectors = ['ul.info li', '.info li', '.msgSucesso', '.sucesso'];
  for (const sel of successSelectors) {
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      if (isElementHiddenInline(el)) continue;
      pushUnique(successes, seenOk, extractVisibleTextWithoutScripts(el));
    }
  }

  const errorSelectors = ['ul.erros li', '.erros li', '.msgErro', '.rich-messages-label.erro', '.rich-messages-label.error'];
  for (const sel of errorSelectors) {
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      if (isElementHiddenInline(el)) continue;
      if (el.closest?.('ul.info, .info, .msgSucesso, .sucesso')) continue;
      const txt = extractVisibleTextWithoutScripts(el);
      if (!txt) continue;
      if (SUCCESS_MESSAGE_RE.test(txt)) {
        pushUnique(successes, seenOk, txt);
      } else {
        pushUnique(errors, seenErr, txt);
      }
    }
  }

  return { errors, successes };
}

export function saveFreqBatchState(state: FreqBatchState): void {
  try {
    window.sessionStorage.setItem(FREQ_BATCH_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // sessionStorage indisponível ou cheio
  }
}

export function loadFreqBatchState(): FreqBatchState | null {
  try {
    const raw = window.sessionStorage.getItem(FREQ_BATCH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FreqBatchState;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.dateColumns)) {
      return null;
    }
    if (Date.now() - parsed.startedAtMs > FREQ_BATCH_TTL_MS) {
      clearFreqBatchState();
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearFreqBatchState(): void {
  try {
    window.sessionStorage.removeItem(FREQ_BATCH_STORAGE_KEY);
  } catch {
    // noop
  }
}
