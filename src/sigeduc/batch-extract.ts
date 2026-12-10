import {
  type AuditFvUnitSnapshot,
  type AuditNotasUnitSnapshot,
  type AuditTurmaMeta,
  type AuditTurmaResult,
  type AuditUnitChoice,
} from '../core/audit-pendencias';
import { parseTurmaIdentity, type CetepStudentRow, type CetepTurmaData } from '../core/cetep';
import { cleanDisplayName, normalizeName } from '../core/normalize';
import {
  scrapeLancarFrequencia,
  type ScrapedNaoRealizadasScreen,
  type ScrapedNotasScreen,
  type ScrapedTurma,
} from './scraper';

export const BATCH_EXTRACT_STORAGE_KEY = 'preenche_sigeduc_batch_extract_v1';
export const BATCH_AUDIT_STORAGE_KEY = 'preenche_sigeduc_batch_audit_v1';

export type BatchUnitChoice = 'active' | '1' | '2' | '3' | 'final';
export type BatchPhase =
  | 'going_notas'
  | 'collecting_notas'
  | 'going_freq'
  | 'collecting_freq'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface BatchExtractOptions {
  unitMedio: BatchUnitChoice;
  unitTecnico: BatchUnitChoice;
  turmaUnitOverrides: Record<string, BatchUnitChoice>;
  includeMatricula: boolean;
  mode: 'multi_sheet' | 'single_sheet';
  minPassingGrade: number;
}

export function resolveTurmaUnitChoice(
  turma: ScrapedTurma,
  turmaKey: string,
  options: BatchExtractOptions
): BatchUnitChoice {
  const override = options.turmaUnitOverrides?.[turmaKey];
  if (override) return override;

  const idInfo = parseTurmaIdentity({
    turma: turma.turma,
    ofertaEnsino: turma.ofertaEnsino,
    serie: turma.serie,
    componente: turma.componente,
  });
  if (idInfo.modalidade === 'Técnico' || /semestr/i.test(turma.periodicidade ?? '')) {
    return options.unitTecnico;
  }
  return options.unitMedio;
}

export interface BatchExtractState {
  queue: ScrapedTurma[];
  currentIndex: number;
  phase: BatchPhase;
  options: BatchExtractOptions;
  results: CetepTurmaData[];
  warnings: string[];
  errors: string[];
  autoDownloaded: boolean;
  resultShown?: boolean;
  startedAt: number;
  docente: string;
}

export function isBatchExtractActivePhase(phase: BatchPhase): boolean {
  return (
    phase === 'going_notas' ||
    phase === 'collecting_notas' ||
    phase === 'going_freq' ||
    phase === 'collecting_freq'
  );
}

export function isScreenExpectedForBatchExtractPhase(phase: BatchPhase, screen: string): boolean {
  if (phase === 'going_notas' || phase === 'going_freq') return screen === 'portal_docente';
  if (phase === 'collecting_notas') return screen === 'lancar_notas';
  if (phase === 'collecting_freq') return screen === 'lancar_frequencia';
  return false;
}

export function saveBatchExtractState(state: BatchExtractState | null): void {
  try {
    if (!state) {
      window.sessionStorage.removeItem(BATCH_EXTRACT_STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(BATCH_EXTRACT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // sessionStorage indisponível
  }
}

export function loadBatchExtractState(): BatchExtractState | null {
  try {
    const raw = window.sessionStorage.getItem(BATCH_EXTRACT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BatchExtractState;
    if (!parsed || !Array.isArray(parsed.queue) || parsed.queue.length === 0) return null;
    // Expirar máquina de estado após 60 minutos
    if (Date.now() - (parsed.startedAt ?? 0) > 60 * 60 * 1000) {
      window.sessionStorage.removeItem(BATCH_EXTRACT_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearBatchExtractState(): void {
  try {
    window.sessionStorage.removeItem(BATCH_EXTRACT_STORAGE_KEY);
  } catch {
    // noop
  }
}

function parseNumericGrade(raw: string | undefined): number | null {
  const txt = String(raw ?? '').replace(/%/g, '').trim();
  if (!txt) return null;
  const num = Number(txt.replace(',', '.'));
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
}

export function scrapedNotasToCetepTurma(
  scr: ScrapedNotasScreen,
  portalMeta?: Partial<ScrapedTurma>,
  docente = ''
): CetepTurmaData {
  const identity = parseTurmaIdentity({
    turma: portalMeta?.turma,
    ofertaEnsino: portalMeta?.ofertaEnsino,
    serie: portalMeta?.serie,
    componente: portalMeta?.componente || scr.componente,
    fullTurmaHeader: scr.turma,
  });

  const alunos: CetepStudentRow[] = scr.alunos.map((st, idx) => {
    const notas: Record<string, number | null> = {};
    const textValues: Record<string, string> = {};
    for (const av of scr.atividades) {
      const rawCell = st.notasAtividades[av.idAvaliacao];
      if (av.colType === 'text') {
        textValues[av.idAvaliacao] = String(rawCell ?? '').trim();
      } else {
        notas[av.idAvaliacao] = parseNumericGrade(rawCell);
      }
    }
    return {
      numero: idx + 1,
      nome: cleanDisplayName(st.nome),
      matricula: '',
      notas,
      ...(Object.keys(textValues).length > 0 ? { textValues } : {}),
      notaUnidadeFallback: parseNumericGrade(st.notaUnidade),
      observacoes: scr.isResultadoFinal
        ? ''
        : st.recUnidade.trim()
          ? `Rec. Unidade: ${st.recUnidade.trim()}`
          : '',
    };
  });

  return {
    idTurmaComponente: portalMeta?.idTurmaComponente ?? '',
    escola: scr.escola || portalMeta?.escola || '',
    docente,
    ano: portalMeta?.ano || String(new Date().getFullYear()),
    unidade: scr.unidadeAtiva || '1ª Unidade',
    ...(scr.isResultadoFinal ? { isResultadoFinal: true } : {}),
    identity,
    atividades: scr.atividades.map((a) => ({
      idAvaliacao: a.idAvaliacao,
      nome: a.nome,
      valorMax: a.valorMax,
      ...(a.colType ? { colType: a.colType } : {}),
    })),
    alunos,
  };
}

/**
 * Localiza na tabela do Portal Docente o link JSF de Lançar Resultados ou Lançar Frequência
 * correspondente à turma informada.
 */
export function findPortalActionLink(
  doc: Document,
  turma: ScrapedTurma,
  action: 'notas' | 'frequencia'
): HTMLAnchorElement | null {
  const table = doc.querySelector('table[id$="turmasProfessorTable"]');
  if (!table) return null;

  const rows = Array.from(table.querySelectorAll('tbody tr.linhaPar, tbody tr.linhaImpar'));
  let targetRow: Element | null = null;

  if (turma.idTurmaComponente) {
    targetRow =
      rows.find((row) =>
        Boolean(row.querySelector(`a[onclick*="'idTurmaComponente':'${turma.idTurmaComponente}'"]`))
      ) ?? null;
  }

  if (!targetRow) {
    const targetCod = normalizeName(turma.turma);
    const targetComp = normalizeName(turma.componente);
    targetRow =
      rows.find((row) => {
        const tds = Array.from(row.querySelectorAll('td'));
        if (tds.length < 7) return false;
        return normalizeName(tds[0].textContent ?? '') === targetCod && normalizeName(tds[6].textContent ?? '') === targetComp;
      }) ?? null;
  }

  if (!targetRow) return null;

  const links = Array.from(targetRow.querySelectorAll('a')) as HTMLAnchorElement[];
  if (action === 'notas') {
    return (
      links.find(
        (a) =>
          (a.getAttribute('href') ?? '').includes('lancar_notas') ||
          /resultados|notas/i.test(a.title || a.querySelector('img')?.getAttribute('alt') || a.querySelector('img')?.getAttribute('title') || '') ||
          (a.querySelector('img')?.getAttribute('src') ?? '').includes('notas_lancar')
      ) ??
      links[0] ??
      null
    );
  }

  return (
    links.find(
      (a) =>
        (a.getAttribute('href') ?? '').includes('frequencia_aluno') ||
        /frequ[êe]ncia/i.test(a.title || a.querySelector('img')?.getAttribute('alt') || a.querySelector('img')?.getAttribute('title') || '') ||
        (a.querySelector('img')?.getAttribute('src') ?? '').includes('frequencia_lancar')
    ) ??
    links[1] ??
    null
  );
}

/**
 * Navega de volta ao Portal do Docente a partir de Lançar Notas ou Frequência.
 */
export function navigateBackToPortal(doc: Document): void {
  const portalLink = doc.querySelector(
    'a[href*="verPortalDocente.do"], a[href*="/portais/docente/docente.jsf"]'
  ) as HTMLAnchorElement | null;
  if (portalLink) {
    portalLink.click();
    return;
  }
  window.location.href = '/sigeduc/verPortalDocente.do';
}

/**
 * Lê as matrículas dos estudantes na tela de Frequência; caso nenhum dia esteja aberto ainda,
 * clica na primeira data letiva do calendário e aguarda a tabela carregar via AJAX.
 */
export async function collectMatriculasFromFrequencia(doc: Document, timeoutMs = 8000): Promise<Map<string, string>> {
  let scr = scrapeLancarFrequencia(doc);
  if (scr.alunos.length === 0 && scr.datasDisponiveis.length > 0) {
    const firstDate = scr.datasDisponiveis[0];
    const link = doc.getElementById(firstDate.linkId) as HTMLElement | null;
    if (link) {
      link.click();
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 150));
        scr = scrapeLancarFrequencia(doc);
        if (scr.alunos.length > 0) break;
      }
    }
  }

  const map = new Map<string, string>();
  for (const st of scr.alunos) {
    const norm = normalizeName(st.nome);
    if (norm && st.matricula) {
      map.set(norm, st.matricula.trim());
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Auditoria em Lote de Pendências (Notas × FV)
// ---------------------------------------------------------------------------

export type BatchAuditPhase =
  | 'going_notas'
  | 'collecting_notas'
  | 'going_fv_menu'
  | 'selecting_fv_turma'
  | 'collecting_fv'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface BatchAuditOptions {
  unitMedio: AuditUnitChoice;
  unitTecnico: AuditUnitChoice;
  turmaUnitOverrides: Record<string, AuditUnitChoice>;
}

export interface BatchAuditState {
  queue: ScrapedTurma[];
  currentIndex: number;
  phase: BatchAuditPhase;
  options: BatchAuditOptions;
  notasByKey: Record<string, AuditNotasUnitSnapshot[]>;
  metaByKey: Record<string, AuditTurmaMeta>;
  results: AuditTurmaResult[];
  warnings: string[];
  errors: string[];
  buscaSubmittedForIndex: number;
  resultShown?: boolean;
  startedAt: number;
  docente: string;
}

export function isBatchAuditActivePhase(phase: BatchAuditPhase): boolean {
  return (
    phase === 'going_notas' ||
    phase === 'collecting_notas' ||
    phase === 'going_fv_menu' ||
    phase === 'selecting_fv_turma' ||
    phase === 'collecting_fv'
  );
}

export function isScreenExpectedForBatchAuditPhase(phase: BatchAuditPhase, screen: string): boolean {
  if (phase === 'going_notas' || phase === 'going_fv_menu') return screen === 'portal_docente';
  if (phase === 'collecting_notas') return screen === 'lancar_notas';
  if (phase === 'selecting_fv_turma') return screen === 'busca_turma';
  if (phase === 'collecting_fv') return screen === 'avaliacoes_nao_realizadas';
  return false;
}

export function resolveAuditTurmaUnitChoice(
  turma: ScrapedTurma,
  turmaKey: string,
  options: BatchAuditOptions
): AuditUnitChoice {
  const override = options.turmaUnitOverrides?.[turmaKey];
  if (override) return override;

  const idInfo = parseTurmaIdentity({
    turma: turma.turma,
    ofertaEnsino: turma.ofertaEnsino,
    serie: turma.serie,
    componente: turma.componente,
  });
  if (idInfo.modalidade === 'Técnico' || /semestr/i.test(turma.periodicidade ?? '')) {
    return options.unitTecnico;
  }
  return options.unitMedio;
}

export function saveBatchAuditState(state: BatchAuditState | null): void {
  try {
    if (!state) {
      window.sessionStorage.removeItem(BATCH_AUDIT_STORAGE_KEY);
      return;
    }
    window.sessionStorage.setItem(BATCH_AUDIT_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // sessionStorage indisponível
  }
}

export function loadBatchAuditState(): BatchAuditState | null {
  try {
    const raw = window.sessionStorage.getItem(BATCH_AUDIT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as BatchAuditState;
    if (!parsed || !Array.isArray(parsed.queue) || parsed.queue.length === 0) return null;
    if (Date.now() - (parsed.startedAt ?? 0) > 60 * 60 * 1000) {
      window.sessionStorage.removeItem(BATCH_AUDIT_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearBatchAuditState(): void {
  try {
    window.sessionStorage.removeItem(BATCH_AUDIT_STORAGE_KEY);
  } catch {
    // noop
  }
}

export function turmaToAuditMeta(
  turma: ScrapedTurma,
  scr?: Partial<ScrapedNotasScreen>
): AuditTurmaMeta {
  const identity = parseTurmaIdentity({
    turma: turma.turma,
    ofertaEnsino: turma.ofertaEnsino,
    serie: turma.serie,
    componente: turma.componente || scr?.componente,
    fullTurmaHeader: scr?.turma,
  });
  return {
    idTurmaComponente: turma.idTurmaComponente,
    turma: turma.turma || identity.codigo,
    escola: scr?.escola || turma.escola || '',
    componente: turma.componente || scr?.componente || '',
    modalidade: identity.modalidade,
    turno: identity.turno,
    curso: identity.curso,
  };
}

export function scrapedNotasToAuditSnapshot(scr: ScrapedNotasScreen): AuditNotasUnitSnapshot {
  return {
    unidade: scr.unidadeAtiva || '1ª Unidade',
    atividades: scr.atividades.map((a) => ({
      idAvaliacao: a.idAvaliacao,
      nome: a.nome,
      valorMax: a.valorMax,
      disabled: a.disabled,
    })),
    alunos: scr.alunos.map((st) => ({
      nome: cleanDisplayName(st.nome),
      notasAtividades: { ...st.notasAtividades },
      disabledMap: { ...st.disabledMap },
    })),
  };
}

export function scrapedFvToAuditSnapshot(scr: ScrapedNaoRealizadasScreen): AuditFvUnitSnapshot {
  return {
    unidade: scr.unidadeAtiva || '1ª Unidade',
    atividades: scr.atividades.map((a) => ({
      idAvaliacao: a.idAvaliacao,
      nome: a.nome,
      valorMax: a.valorMax,
      disabled: a.disabled,
    })),
    alunos: scr.alunos.map((st) => ({
      nome: cleanDisplayName(st.nome),
      checkedMap: { ...st.checkedMap },
      ...(st.disabledMap ? { disabledMap: { ...st.disabledMap } } : {}),
    })),
  };
}

/**
 * Verifica se há link direto na linha da turma no Portal Docente para Avaliações Não Realizadas (FV).
 */
export function findPortalFvDirectLink(doc: Document, turma: ScrapedTurma): HTMLAnchorElement | null {
  const table = doc.querySelector('table[id$="turmasProfessorTable"]');
  if (!table) return null;
  const rows = Array.from(table.querySelectorAll('tbody tr.linhaPar, tbody tr.linhaImpar'));
  let targetRow: Element | null = null;

  if (turma.idTurmaComponente) {
    targetRow =
      rows.find((row) =>
        Boolean(row.querySelector(`a[onclick*="'idTurmaComponente':'${turma.idTurmaComponente}'"]`))
      ) ?? null;
  }
  if (!targetRow) {
    const targetCod = normalizeName(turma.turma);
    const targetComp = normalizeName(turma.componente);
    targetRow =
      rows.find((row) => {
        const tds = Array.from(row.querySelectorAll('td'));
        if (tds.length < 7) return false;
        return normalizeName(tds[0].textContent ?? '') === targetCod && normalizeName(tds[6].textContent ?? '') === targetComp;
      }) ?? null;
  }
  if (!targetRow) return null;

  const links = Array.from(targetRow.querySelectorAll('a')) as HTMLAnchorElement[];
  return (
    links.find((a) => (a.getAttribute('href') ?? '').includes('form_estudantes_realizacoes_avaliacoes')) ?? null
  );
}

/**
 * Aciona o menu do SIGEduc "Notas -> Verificar Avaliações não realizadas" (JSCookMenu ou link direto)
 * preservando javax.faces.ViewState e DOUBLE_CHECK_TOKEN.
 */
export function triggerPortalFvMenu(doc: Document): boolean {
  const targetMethod = 'buscaTurmaComponenteMBean.iniciarBuscaTurmaInformarAvaliacoesNaoRealizadas';

  // 1. Item renderizado nativamente pelo Tomahawk JSCookMenu no SIGEduc-BA real (cmItemMouseUp)
  const menuItems = Array.from(doc.querySelectorAll('td.ThemeOfficeMenuItemText, tr[onmouseup*="cmItemMouseUp"]'));
  const fvItem = menuItems.find((el) =>
    /verificar\s+avalia[cç][oõ]es\s+n[aã]o\s+realizadas/i.test(el.textContent ?? '')
  ) as HTMLElement | undefined;
  if (fvItem) {
    const evtInit: MouseEventInit = { bubbles: true, cancelable: true, button: 0 };
    // Disparar mouseover no item pai "Notas" primeiro para o JSCookMenu inicializar o submenu
    const notasParent = Array.from(doc.querySelectorAll('td.ThemeOfficeMainItem')).find((td) =>
      /\bnotas\b/i.test(td.textContent ?? '')
    ) as HTMLElement | undefined;
    if (notasParent) {
      notasParent.dispatchEvent(new MouseEvent('mouseover', evtInit));
    }
    const targetRow = (fvItem.closest('tr') ?? fvItem) as HTMLElement;
    targetRow.dispatchEvent(new MouseEvent('mouseover', evtInit));
    targetRow.dispatchEvent(new MouseEvent('mousedown', evtInit));
    targetRow.dispatchEvent(new MouseEvent('mouseup', evtInit));
    return true;
  }

  // 2. Link direto ou onclick explícito (ex.: link de menu simples)
  const directLink = Array.from(doc.querySelectorAll('a')).find((a) => {
    const onclick = a.getAttribute('onclick') ?? '';
    const href = a.getAttribute('href') ?? '';
    return onclick.includes(targetMethod) || href.includes('buscaPadrao/busca.jsf');
  }) as HTMLAnchorElement | undefined;
  if (directLink) {
    directLink.click();
    return true;
  }

  // 3. Fallback via formulário Tomahawk JSCookMenu (input[name="jscook_action"] + script)
  const jscookInput = doc.querySelector('input[name="jscook_action"]') as HTMLInputElement | null;
  const menuForm = jscookInput?.closest('form') as HTMLFormElement | null;
  if (jscookInput && menuForm) {
    let actionToken = `A]#{${targetMethod}}`;
    const tokenRegex = new RegExp(
      `['"]([^'"]*A\\]#\\{${targetMethod.replace('.', '\\.')}\\})['"]`
    );
    for (const sc of Array.from(doc.querySelectorAll('script'))) {
      const m = (sc.textContent ?? '').match(tokenRegex);
      if (m?.[1]) {
        actionToken = m[1];
        break;
      }
    }
    jscookInput.value = actionToken;
    menuForm.submit();
    return true;
  }

  return false;
}

/**
 * Localiza na tela compartilhada Consulta de Turma (buscaPadrao/busca.jsf) o botão/link da turma alvo.
 */
export function findBuscaTurmaActionLink(doc: Document, turma: ScrapedTurma): HTMLElement | null {
  const tables = [
    ...Array.from(doc.querySelectorAll('table.listagem')),
    ...Array.from(doc.querySelectorAll('form#formAjustesTurma table')),
    ...Array.from(doc.querySelectorAll('table')),
  ];
  const seen = new Set<Element>();
  const rows: Element[] = [];
  for (const tbl of tables) {
    if (seen.has(tbl)) continue;
    seen.add(tbl);
    rows.push(...Array.from(tbl.querySelectorAll('tbody tr')));
  }

  let targetRow: Element | null = null;
  if (turma.idTurmaComponente) {
    const id = turma.idTurmaComponente;
    targetRow =
      rows.find((row) =>
        Boolean(
          row.querySelector(
            `a[onclick*="'idTurmaComponente':'${id}'"], a[onclick*="'idTurmaComp':'${id}'"], a[href*="turma=${id}"], a[href*="idTurmaComponente=${id}"]`
          )
        )
      ) ?? null;
  }

  if (!targetRow) {
    const targetCod = normalizeName(turma.turma);
    const targetComp = normalizeName(turma.componente);
    targetRow =
      rows.find((row) => {
        const normRow = normalizeName(row.textContent ?? '');
        if (!normRow) return false;
        const hasCod = targetCod ? normRow.includes(targetCod) : false;
        const hasComp = targetComp ? normRow.includes(targetComp) : true;
        return hasCod && hasComp;
      }) ?? null;
  }

  if (!targetRow) return null;

  const links = Array.from(targetRow.querySelectorAll('a')) as HTMLAnchorElement[];
  const preferred =
    links.find((a) => (a.getAttribute('href') ?? '').includes('form_estudantes_realizacoes_avaliacoes')) ??
    links.find((a) => (a.getAttribute('onclick') ?? '').includes('jsfcljs')) ??
    links[links.length - 1];
  if (preferred) return preferred;

  const submitBtn = targetRow.querySelector('input[type="image"], input[type="submit"], button') as HTMLElement | null;
  return submitBtn;
}

export function findBuscaTurmaSubmitButton(doc: Document): HTMLElement | null {
  return (
    (doc.getElementById('formAjustesTurma:btConfirmarAjustes') as HTMLElement | null) ??
    (doc.querySelector(
      'form#formAjustesTurma input[type="submit"], form#formAjustesTurma button[type="submit"], input[value="Buscar"]'
    ) as HTMLElement | null)
  );
}
