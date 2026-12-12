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

/**
 * Extrai mensagens explícitas de erro ou sucesso renderizadas pelo SIGEduc após gravação de frequência.
 * Evita falsos positivos sobre textos estáticos da tela (como `.descricaoOperacao`).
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

  const errorSelectors = [
    '#painel-erros li',
    '#painel-erros p',
    '#painelErrosAjax li',
    '#painelErrosAjax p',
    '#painelErrosAjax',
    'ul.erros li',
    '.erros li',
    '.msgErro',
    '.rich-messages-label',
  ];

  for (const sel of errorSelectors) {
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      // Se for #painelErrosAjax e contiver filhos li/p, preferir os filhos para evitar concatenação duplicada
      if (sel === '#painelErrosAjax' && el.querySelector('li, p')) continue;
      // Ignorar alertas de erro ocultos via CSS inline
      const styleAttr = (el.getAttribute('style') ?? '').toLowerCase();
      if (styleAttr.includes('display:none') || styleAttr.includes('display: none')) continue;
      pushUnique(errors, seenErr, el.textContent);
    }
  }

  const successSelectors = ['.msgSucesso', 'ul.info li', '.info li', '.sucesso'];
  for (const sel of successSelectors) {
    for (const el of Array.from(doc.querySelectorAll(sel))) {
      const styleAttr = (el.getAttribute('style') ?? '').toLowerCase();
      if (styleAttr.includes('display:none') || styleAttr.includes('display: none')) continue;
      pushUnique(successes, seenOk, el.textContent);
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
