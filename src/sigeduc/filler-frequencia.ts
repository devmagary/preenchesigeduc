import {
  parseAttendanceCell,
  parseDateHeader,
  sanitizeObservation,
  toSigeducCheckboxes,
  type ParsedDateInfo,
} from '../core/attendance';
import { matchStudentsExact, type SheetRowRef, type StudentMatchResult } from '../core/normalize';
import { detectSigeducScreen } from './detector';
import {
  scrapeLancarFrequencia,
  type ScrapedAlunoFrequencia,
  type ScrapedCalendarDate,
  type ScrapedFrequenciaScreen,
} from './scraper';

export interface AttendanceDateResult {
  dateDisplay: string;
  status: 'filled' | 'date_unavailable' | 'session_expired' | 'cancelled' | 'error';
  matchedCount: number;
  absentStudentsCount: number;
  presentStudentsCount: number;
  invalidCount: number;
  invalidDetails: Array<{ studentName: string; dateDisplay: string; rawValue: string; reason: string }>;
  autoSaved: boolean;
  warnings: string[];
  errors: string[];
  notFoundInPage: string[];
  notInSheet: string[];
  duplicates: string[];
}

export interface AttendanceFillReport {
  startedAt: string;
  finishedAt: string;
  cancelled: boolean;
  datesProcessed: AttendanceDateResult[];
}

export interface AttendanceFillPreview {
  dateColumns: Array<{ sheetColumn: string; parsedDate: ParsedDateInfo | null; availableInCalendar: boolean }>;
  match: StudentMatchResult;
}

export function buildAttendancePreview(
  sheetRows: Array<Record<string, string>>,
  nameColumn: string,
  matriculaColumn: string | null,
  selectedDateColumns: string[],
  screenData: ScrapedFrequenciaScreen
): AttendanceFillPreview {
  const sheetRefs: SheetRowRef[] = sheetRows.map((r, idx) => ({
    rowIndex: idx,
    rawName: r[nameColumn] ?? '',
    rawMatricula: matriculaColumn ? r[matriculaColumn] ?? '' : undefined,
  }));
  const pageRefs = screenData.alunos.map((st) => ({
    index: st.index,
    rawName: st.nome,
    rawMatricula: st.matricula,
  }));

  const match = matchStudentsExact(sheetRefs, pageRefs);
  const availSet = new Set(screenData.datasDisponiveis.map((d) => d.display));
  if (screenData.dataAberta) availSet.add(screenData.dataAberta);

  const dateColumns = selectedDateColumns.map((col) => {
    const parsedDate = parseDateHeader(col);
    return {
      sheetColumn: col,
      parsedDate,
      availableInCalendar: parsedDate ? availSet.has(parsedDate.display) : false,
    };
  });

  return { dateColumns, match };
}

export function findCalendarDateLink(doc: Document, calEntry: ScrapedCalendarDate): HTMLElement | null {
  if (calEntry.linkId) {
    const byId = doc.getElementById(calEntry.linkId);
    if (byId) return byId;
  }
  const calForm = doc.querySelector('#formCalendarios');
  if (!calForm) return null;
  const diaRe = new RegExp(`'dia'\\s*:\\s*${calEntry.day}\\b`);
  const mesRe = new RegExp(`'mes'\\s*:\\s*${calEntry.monthZeroBased}\\b`);
  const anoRe = new RegExp(`'ano'\\s*:\\s*${calEntry.year}\\b`);
  for (const a of Array.from(calForm.querySelectorAll('a[onclick]'))) {
    const onclick = a.getAttribute('onclick') ?? '';
    if (diaRe.test(onclick) && mesRe.test(onclick) && anoRe.test(onclick)) {
      return a as HTMLElement;
    }
  }
  return null;
}

function findFrequenciaTableRow(doc: Document, rowIndex: number): HTMLTableRowElement | null {
  for (const tbl of Array.from(doc.querySelectorAll('table'))) {
    const cap = tbl.querySelector('caption')?.textContent ?? '';
    if (cap.includes('Lista de Frequência')) {
      const rows = Array.from(tbl.querySelectorAll('tbody tr'));
      return (rows[rowIndex] as HTMLTableRowElement | undefined) ?? null;
    }
  }
  return null;
}

/**
 * Localiza o checkbox de falta do estudante/horário no DOM do SIGEduc.
 * No SIGEduc real, os checkboxes da frequência frequentemente NÃO possuem atributo `id`,
 * apenas `name="formFrequencia:...:<idx>:..."`. Por isso tentamos `id`, depois `name` e,
 * por fim, fallback estrutural pela linha da tabela.
 */
export function findAttendanceCheckboxForSlot(
  doc: Document,
  pageStudent: ScrapedAlunoFrequencia,
  slotIdx: number
): HTMLInputElement | null {
  const cbId = pageStudent.checkboxIds[slotIdx];
  if (cbId) {
    const byId = doc.getElementById(cbId) as HTMLInputElement | null;
    if (byId) return byId;
  }

  const cbName = pageStudent.checkboxNames?.[slotIdx];
  if (cbName) {
    const scope = doc.querySelector('#formFrequencia') ?? doc;
    for (const el of Array.from(scope.querySelectorAll('input[type="checkbox"]'))) {
      const inp = el as HTMLInputElement;
      if (inp.name === cbName) return inp;
    }
  }

  const tr = findFrequenciaTableRow(doc, pageStudent.index);
  if (tr) {
    const cbs = Array.from(tr.querySelectorAll('input[type="checkbox"]')) as HTMLInputElement[];
    return cbs[slotIdx] ?? null;
  }

  return null;
}

function findObservationTextarea(doc: Document, pageStudent: ScrapedAlunoFrequencia): HTMLTextAreaElement | null {
  if (pageStudent.observacaoInputId) {
    const byId = doc.getElementById(pageStudent.observacaoInputId) as HTMLTextAreaElement | null;
    if (byId) return byId;
  }
  if (pageStudent.observacaoInputName) {
    const scope = doc.querySelector('#formFrequencia') ?? doc;
    for (const el of Array.from(scope.querySelectorAll('textarea'))) {
      const ta = el as HTMLTextAreaElement;
      if (ta.name === pageStudent.observacaoInputName) return ta;
    }
  }
  const tr = findFrequenciaTableRow(doc, pageStudent.index);
  return (tr?.querySelector('textarea') as HTMLTextAreaElement | null) ?? null;
}

export function waitForCalendarDateLoad(
  doc: Document,
  expectedDisplay: string,
  timeoutMs = 8000
): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now();
    let xhrDone = false;

    const onXhrEnd = () => {
      xhrDone = true;
    };
    window.addEventListener('preenche-sigeduc:xhr-end', onXhrEnd);

    const check = () => {
      const current = scrapeLancarFrequencia(doc);
      const hasRowsOrSettled = current.alunos.length > 0 || (xhrDone && Date.now() - start > 150);
      if (current.dataAberta === expectedDisplay && hasRowsOrSettled && (xhrDone || Date.now() - start > 50)) {
        window.removeEventListener('preenche-sigeduc:xhr-end', onXhrEnd);
        resolve(true);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        window.removeEventListener('preenche-sigeduc:xhr-end', onXhrEnd);
        resolve(current.dataAberta === expectedDisplay);
        return;
      }
      setTimeout(check, 40);
    };
    setTimeout(check, 30);
  });
}

export function waitForPageBridgeReady(doc: Document, timeoutMs = 600): Promise<void> {
  if (doc.documentElement?.dataset?.preencheBridgeReady === '1') {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      if (doc.documentElement?.dataset?.preencheBridgeReady === '1' || Date.now() - start >= timeoutMs) {
        resolve();
        return;
      }
      setTimeout(tick, 25);
    };
    setTimeout(tick, 25);
  });
}

export async function triggerFrequenciaAutoSave(
  doc: Document,
  autoSavePassword: string,
  options: { waitReloadMs?: number } = {}
): Promise<{ clicked: boolean; unloading: boolean; warning?: string }> {
  const pwdInput = doc.getElementById('formFrequencia:senha') as HTMLInputElement | null;
  const btnGravar = doc.getElementById('formFrequencia:botaoGravarFreq') as HTMLElement | null;
  if (!pwdInput || !btnGravar) {
    return {
      clicked: false,
      unloading: false,
      warning: 'Botão Gravar Frequências ou campo de senha não encontrado.',
    };
  }

  await waitForPageBridgeReady(doc, 600);

  let unloading = false;
  const onBeforeUnload = () => {
    unloading = true;
  };
  window.addEventListener('beforeunload', onBeforeUnload, { once: true });

  pwdInput.value = autoSavePassword;
  pwdInput.dispatchEvent(new Event('input', { bubbles: true }));
  pwdInput.dispatchEvent(new Event('change', { bubbles: true }));

  window.dispatchEvent(new CustomEvent('preenche-sigeduc:arm-confirm', { detail: { ttlMs: 5000 } }));
  btnGravar.click();

  const waitMs = options.waitReloadMs ?? 900;
  const start = Date.now();
  while (!unloading && Date.now() - start < waitMs) {
    await new Promise((r) => setTimeout(r, 40));
  }

  window.removeEventListener('beforeunload', onBeforeUnload);
  if (!unloading) {
    window.dispatchEvent(new CustomEvent('preenche-sigeduc:disarm-confirm'));
  }

  return { clicked: true, unloading };
}

export async function fillSingleLoadedDate(options: {
  doc: Document;
  sheetRows: Array<Record<string, string>>;
  nameColumn: string;
  matriculaColumn: string | null;
  observationColumn: string | null;
  dateColumn: string;
  emptyMeansPresent: boolean;
  autoSavePassword: string | null; // Somente RAM!
}): Promise<AttendanceDateResult> {
  const {
    doc,
    sheetRows,
    nameColumn,
    matriculaColumn,
    observationColumn,
    dateColumn,
    emptyMeansPresent,
    autoSavePassword,
  } = options;

  const screenData = scrapeLancarFrequencia(doc);
  const dateDisplay = screenData.dataAberta ?? dateColumn;

  const sheetRefs: SheetRowRef[] = sheetRows.map((r, idx) => ({
    rowIndex: idx,
    rawName: r[nameColumn] ?? '',
    rawMatricula: matriculaColumn ? r[matriculaColumn] ?? '' : undefined,
  }));
  const pageRefs = screenData.alunos.map((st) => ({
    index: st.index,
    rawName: st.nome,
    rawMatricula: st.matricula,
  }));
  const match = matchStudentsExact(sheetRefs, pageRefs);
  const pageByIdx = new Map(screenData.alunos.map((a) => [a.index, a]));

  const warnings: string[] = [];
  const errors: string[] = [];
  const invalidDetails: Array<{ studentName: string; dateDisplay: string; rawValue: string; reason: string }> = [];
  let absentStudentsCount = 0;
  let presentStudentsCount = 0;

  for (const pair of match.matched) {
    const row = sheetRows[pair.sheetRow.rowIndex];
    const pageStudent = pageByIdx.get(pair.pageStudent.index);
    if (!pageStudent) continue;

    const rawVal = row[dateColumn];
    const parsed = parseAttendanceCell(rawVal, { emptyMeansPresent });
    if (!parsed.ok) {
      warnings.push(`${pageStudent.nome}: ${parsed.reason}`);
      invalidDetails.push({
        studentName: pageStudent.nome,
        dateDisplay,
        rawValue: String(rawVal ?? ''),
        reason: parsed.reason,
      });
      continue;
    }
    if (parsed.status === 'skip') continue;

    const slotCount = Math.max(1, pageStudent.checkboxIds.length, pageStudent.checkboxNames?.length ?? 0);
    const { checkboxes, warning } = toSigeducCheckboxes(parsed, slotCount);
    if (warning) warnings.push(`${pageStudent.nome}: ${warning}`);

    let hasAbsence = false;
    checkboxes.forEach((shouldCheck, slotIdx) => {
      const cb = findAttendanceCheckboxForSlot(doc, pageStudent, slotIdx);
      if (!cb) return;
      if (cb.checked !== shouldCheck) {
        cb.checked = shouldCheck;
        cb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (shouldCheck) hasAbsence = true;
    });

    if (hasAbsence) absentStudentsCount++;
    else presentStudentsCount++;

    if (observationColumn) {
      const obsRaw = row[observationColumn] ?? '';
      const obsClean = sanitizeObservation(obsRaw);
      const ta = findObservationTextarea(doc, pageStudent);
      if (ta && obsClean) {
        ta.value = obsClean;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }

  let autoSaved = false;
  if (autoSavePassword !== null && autoSavePassword.length > 0) {
    const saveRes = await triggerFrequenciaAutoSave(doc, autoSavePassword, { waitReloadMs: 200 });
    if (saveRes.clicked) {
      autoSaved = true;
    } else if (saveRes.warning) {
      warnings.push(saveRes.warning);
    }
  }

  return {
    dateDisplay,
    status: 'filled',
    matchedCount: match.matched.length,
    absentStudentsCount,
    presentStudentsCount,
    invalidCount: invalidDetails.length,
    invalidDetails,
    autoSaved,
    warnings,
    errors,
    notFoundInPage: match.notFoundInPage.map((x) => x.sheetRow.rawName),
    notInSheet: match.notInSheet.map((x) => x.pageStudent.rawName),
    duplicates: match.duplicates.map((d) => `${d.normalizedName} (${d.reason})`),
  };
}

export interface RunMultiDateAttendanceOptions {
  doc: Document;
  sheetRows: Array<Record<string, string>>;
  nameColumn: string;
  matriculaColumn: string | null;
  observationColumn: string | null;
  dateColumns: string[];
  emptyMeansPresent: boolean;
  assistedStepByStep: boolean;
  autoSavePassword: string | null;
  signal: AbortSignal;
  waitForNextStep?: (completedDate: AttendanceDateResult, nextDateLabel: string) => Promise<'continue' | 'cancel'>;
  onProgress: (done: number, total: number, currentDate: string) => void;
}

export async function executeMultiDateAttendance(
  options: RunMultiDateAttendanceOptions
): Promise<AttendanceFillReport> {
  const {
    doc,
    sheetRows,
    nameColumn,
    matriculaColumn,
    observationColumn,
    dateColumns,
    emptyMeansPresent,
    assistedStepByStep,
    autoSavePassword,
    signal,
    waitForNextStep,
    onProgress,
  } = options;

  const startedAt = new Date().toISOString();
  const datesProcessed: AttendanceDateResult[] = [];
  let cancelled = false;

  for (let i = 0; i < dateColumns.length; i++) {
    if (signal.aborted) {
      cancelled = true;
      break;
    }

    const det = detectSigeducScreen(doc, window.location.href);
    if (det.sessionExpired) {
      datesProcessed.push({
        dateDisplay: dateColumns[i],
        status: 'session_expired',
        matchedCount: 0,
        absentStudentsCount: 0,
        presentStudentsCount: 0,
        invalidCount: 0,
        invalidDetails: [],
        autoSaved: false,
        warnings: [],
        errors: ['Sessão expirada. Faça login novamente.'],
        notFoundInPage: [],
        notInSheet: [],
        duplicates: [],
      });
      break;
    }

    const col = dateColumns[i];
    const parsedDate = parseDateHeader(col);
    const screenBefore = scrapeLancarFrequencia(doc);

    if (parsedDate && screenBefore.dataAberta !== parsedDate.display) {
      const calEntry = screenBefore.datasDisponiveis.find((d) => d.display === parsedDate.display);
      if (!calEntry) {
        datesProcessed.push({
          dateDisplay: parsedDate.display,
          status: 'date_unavailable',
          matchedCount: 0,
          absentStudentsCount: 0,
          presentStudentsCount: 0,
          invalidCount: 0,
          invalidDetails: [],
          autoSaved: false,
          warnings: [`Data ${parsedDate.display} indisponível ou sem aula no calendário da turma.`],
          errors: [],
          notFoundInPage: [],
          notInSheet: [],
          duplicates: [],
        });
        onProgress(i + 1, dateColumns.length, parsedDate.display);
        continue;
      }

      const link = findCalendarDateLink(doc, calEntry);
      if (!link) {
        datesProcessed.push({
          dateDisplay: parsedDate.display,
          status: 'date_unavailable',
          matchedCount: 0,
          absentStudentsCount: 0,
          presentStudentsCount: 0,
          invalidCount: 0,
          invalidDetails: [],
          autoSaved: false,
          warnings: [`Link do calendário não encontrado para ${parsedDate.display}.`],
          errors: [],
          notFoundInPage: [],
          notInSheet: [],
          duplicates: [],
        });
        continue;
      }

      link.click();
      const loaded = await waitForCalendarDateLoad(doc, parsedDate.display, 8000);
      if (!loaded) {
        datesProcessed.push({
          dateDisplay: parsedDate.display,
          status: 'error',
          matchedCount: 0,
          absentStudentsCount: 0,
          presentStudentsCount: 0,
          invalidCount: 0,
          invalidDetails: [],
          autoSaved: false,
          warnings: [],
          errors: [`Timeout ao carregar a lista de frequência de ${parsedDate.display}.`],
          notFoundInPage: [],
          notInSheet: [],
          duplicates: [],
        });
        continue;
      }
    }

    const res = await fillSingleLoadedDate({
      doc,
      sheetRows,
      nameColumn,
      matriculaColumn,
      observationColumn,
      dateColumn: col,
      emptyMeansPresent,
      autoSavePassword: assistedStepByStep ? null : autoSavePassword,
    });
    datesProcessed.push(res);
    onProgress(i + 1, dateColumns.length, res.dateDisplay);

    if (assistedStepByStep && i < dateColumns.length - 1 && waitForNextStep) {
      const nextParsed = parseDateHeader(dateColumns[i + 1]);
      const action = await waitForNextStep(res, nextParsed?.display ?? dateColumns[i + 1]);
      if (action === 'cancel') {
        cancelled = true;
        break;
      }
    }
  }

  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    cancelled,
    datesProcessed,
  };
}
