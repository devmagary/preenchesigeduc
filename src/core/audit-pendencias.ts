import { cleanDisplayName, normalizeName } from './normalize';
import { exportToCsv, exportToXlsxBuffer, type ExportSheetSpec } from './spreadsheet';

export type AuditUnitChoice = 'active' | '1' | '2' | '3' | 'all';

export interface AuditActivitySnapshot {
  idAvaliacao: string;
  nome: string;
  valorMax: number;
  disabled: boolean;
}

export interface AuditNotasStudentSnapshot {
  nome: string;
  notasAtividades: Record<string, string>;
  disabledMap: Record<string, boolean>;
}

export interface AuditNotasUnitSnapshot {
  unidade: string;
  atividades: AuditActivitySnapshot[];
  alunos: AuditNotasStudentSnapshot[];
}

export interface AuditFvStudentSnapshot {
  nome: string;
  checkedMap: Record<string, boolean>;
  disabledMap?: Record<string, boolean>;
}

export interface AuditFvUnitSnapshot {
  unidade: string;
  atividades: AuditActivitySnapshot[];
  alunos: AuditFvStudentSnapshot[];
}

export interface AuditTurmaMeta {
  idTurmaComponente: string;
  turma: string;
  escola: string;
  componente: string;
  modalidade: string;
  turno: string;
  curso: string;
}

export interface AuditPendingCell {
  turma: string;
  componente: string;
  modalidade: string;
  turno: string;
  unidade: string;
  estudante: string;
  atividadeId: string;
  atividadeNome: string;
  valorMax: number;
  temNota: false;
  temFv: false;
}

export interface AuditUnitResult {
  unidade: string;
  atividadesEditaveis: number;
  celulasEditaveisAvaliadas: number;
  celulasEmBrancoNotas: number;
  fvMarcadosEmBrancoNotas: number;
  fvNaoMarcadosTotal: number;
  pendenciasReais: number;
  fvNaoEncontrado: boolean;
  warnings: string[];
  itensPendentes: AuditPendingCell[];
}

export interface AuditTurmaResult {
  idTurmaComponente: string;
  turma: string;
  escola: string;
  componente: string;
  modalidade: string;
  turno: string;
  curso: string;
  totalEstudantes: number;
  totalCelulasEditaveis: number;
  totalEmBrancoNotas: number;
  totalFvMarcadosCobertos: number;
  totalFvNaoMarcados: number;
  totalPendenciasReais: number;
  status: 'ok' | 'pendente' | 'aviso';
  warnings: string[];
  unidades: AuditUnitResult[];
}

export interface AuditBatchSummary {
  totalTurmas: number;
  turmasOk: number;
  turmasPendentes: number;
  turmasAviso: number;
  totalCelulasEditaveis: number;
  totalEmBrancoNotas: number;
  totalFvMarcadosCobertos: number;
  totalFvNaoMarcados: number;
  totalPendenciasReais: number;
}

export function isResultadoFinalUnitLabel(label: string): boolean {
  return /res\.?\s*final|resultado\s*final/i.test(String(label ?? ''));
}

function isFvCellToken(rawValue: string): boolean {
  return /^(?:fv|nf|n[aã]o\s*fez|n[aã]o\s*realiz\w*)$/i.test(String(rawValue ?? '').trim());
}

function extractUnitNumber(label: string): string | null {
  const m = String(label ?? '').match(/(?:^|\b)(\d+)(?:[ªaºo]|\b)/i);
  return m?.[1] ?? null;
}

/**
 * Seleciona quais unidades regulares devem ser auditadas conforme escolha do docente.
 * A aba "Res. Final" nunca entra na auditoria de atividades × FV.
 */
export function selectAuditUnits<T extends { unidade: string; atividades: AuditActivitySnapshot[]; alunos?: Array<{ notasAtividades?: Record<string, string> }> }>(
  units: T[],
  choice: AuditUnitChoice,
  activeLabel: string
): T[] {
  const regular = units.filter((u) => !isResultadoFinalUnitLabel(u.unidade));
  if (regular.length === 0) return [];

  if (choice === 'all') {
    const withAtivs = regular.filter((u) => u.atividades.length > 0);
    return withAtivs.length > 0 ? withAtivs : regular;
  }

  if (choice === 'active') {
    const withOpen = regular.filter((u) => u.atividades.some((a) => !a.disabled));
    if (withOpen.length > 0) return [withOpen[withOpen.length - 1]];

    const withAtivs = regular.filter((u) => u.atividades.length > 0);
    if (withAtivs.length > 0) return [withAtivs[withAtivs.length - 1]];

    const activeMatch = regular.find((u) => normalizeName(u.unidade) === normalizeName(activeLabel));
    return [activeMatch ?? regular[0]];
  }

  const byNum = regular.find((u) => extractUnitNumber(u.unidade) === choice);
  if (byNum) return [byNum];
  const idx = Number(choice) - 1;
  if (idx >= 0 && idx < regular.length) return [regular[idx]];
  return [regular[0]];
}

function findMatchingFvUnit(
  notasUnitLabel: string,
  fvUnits: AuditFvUnitSnapshot[]
): AuditFvUnitSnapshot | null {
  const targetNorm = normalizeName(notasUnitLabel);
  const exact = fvUnits.find((u) => normalizeName(u.unidade) === targetNorm);
  if (exact) return exact;

  const num = extractUnitNumber(notasUnitLabel);
  if (num) {
    const byNum = fvUnits.find((u) => extractUnitNumber(u.unidade) === num);
    if (byNum) return byNum;
  }
  return null;
}

function buildUniqueStudentIndex<T extends { nome: string }>(
  students: T[]
): { byNorm: Map<string, T>; duplicates: Set<string> } {
  const counts = new Map<string, number>();
  for (const st of students) {
    const norm = normalizeName(st.nome);
    if (!norm) continue;
    counts.set(norm, (counts.get(norm) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  const byNorm = new Map<string, T>();
  for (const st of students) {
    const norm = normalizeName(st.nome);
    if (!norm) continue;
    if ((counts.get(norm) ?? 0) > 1) {
      duplicates.add(norm);
    } else {
      byNorm.set(norm, st);
    }
  }
  return { byNorm, duplicates };
}

function resolveFvActivityId(
  av: AuditActivitySnapshot,
  fvUnit: AuditFvUnitSnapshot | null,
  fvNameCounts: Map<string, number>
): string | null {
  if (!fvUnit) return null;
  if (fvUnit.atividades.some((fa) => fa.idAvaliacao === av.idAvaliacao)) {
    return av.idAvaliacao;
  }
  // Verificar se o ID aparece diretamente nos checkboxes mesmo sem header mapeado
  if (fvUnit.alunos.some((st) => Object.prototype.hasOwnProperty.call(st.checkedMap, av.idAvaliacao))) {
    return av.idAvaliacao;
  }
  const normAv = normalizeName(av.nome);
  if (normAv && fvNameCounts.get(normAv) === 1) {
    const matched = fvUnit.atividades.find((fa) => normalizeName(fa.nome) === normAv);
    if (matched) return matched.idAvaliacao;
  }
  return null;
}

/**
 * Cruza Notas × FV (Verificar Avaliações não realizadas) para uma turma usando correspondência
 * estritamente exata por normalizeName() e ID/nome exato da atividade.
 */
export function auditTurmaNotasVsFv(
  meta: AuditTurmaMeta,
  notasUnits: AuditNotasUnitSnapshot[],
  fvUnits: AuditFvUnitSnapshot[],
  extraWarnings: string[] = []
): AuditTurmaResult {
  const turmaWarnings = [...extraWarnings];
  const regularNotas = notasUnits.filter((u) => !isResultadoFinalUnitLabel(u.unidade));
  const unitResults: AuditUnitResult[] = [];
  let maxStudents = 0;

  if (regularNotas.length === 0) {
    turmaWarnings.push('Nenhuma unidade regular de notas disponível para auditoria nesta turma.');
  }

  for (const nUnit of regularNotas) {
    if (nUnit.alunos.length > maxStudents) maxStudents = nUnit.alunos.length;

    const unitWarnings: string[] = [];
    const fvUnit = findMatchingFvUnit(nUnit.unidade, fvUnits);
    const fvHasData = Boolean(fvUnit && (fvUnit.atividades.length > 0 || fvUnit.alunos.length > 0));
    const fvNaoEncontrado = !fvHasData;

    const allActivities = nUnit.atividades;
    const hasAnyEditableInNotas = allActivities.some((av) => !av.disabled);
    const hasAnyCheckboxInFv = Boolean(
      fvUnit?.alunos.some((st) => Object.keys(st.checkedMap).length > 0)
    );

    if (allActivities.length === 0 || (!hasAnyEditableInNotas && !hasAnyCheckboxInFv)) {
      unitResults.push({
        unidade: nUnit.unidade,
        atividadesEditaveis: 0,
        celulasEditaveisAvaliadas: 0,
        celulasEmBrancoNotas: 0,
        fvMarcadosEmBrancoNotas: 0,
        fvNaoMarcadosTotal: 0,
        pendenciasReais: 0,
        fvNaoEncontrado: false,
        warnings: [],
        itensPendentes: [],
      });
      continue;
    }

    if (fvNaoEncontrado) {
      unitWarnings.push(
        `${nUnit.unidade}: aba correspondente em "Verificar Avaliações não realizadas (FV)" não encontrada; células em branco foram contabilizadas sem cruzamento de FV.`
      );
    }

    const notasIdx = buildUniqueStudentIndex(nUnit.alunos);
    const fvIdx = fvHasData && fvUnit
      ? buildUniqueStudentIndex(fvUnit.alunos)
      : { byNorm: new Map<string, AuditFvStudentSnapshot>(), duplicates: new Set<string>() };

    if (notasIdx.duplicates.size > 0) {
      unitWarnings.push(
        `${nUnit.unidade}: ${notasIdx.duplicates.size} homônimo(s) em Notas ignorado(s) para evitar atribuição incorreta.`
      );
    }
    if (fvIdx.duplicates.size > 0) {
      unitWarnings.push(
        `${nUnit.unidade}: ${fvIdx.duplicates.size} homônimo(s) em FV ignorado(s) para evitar cruzamento ambíguo.`
      );
    }

    const fvNameCounts = new Map<string, number>();
    if (fvHasData && fvUnit) {
      for (const fa of fvUnit.atividades) {
        const nm = normalizeName(fa.nome);
        if (nm) fvNameCounts.set(nm, (fvNameCounts.get(nm) ?? 0) + 1);
      }
    }

    const activityFvIdMap = new Map<string, string | null>();
    const auditableActivities = allActivities.filter((av) => {
      const fvAvId = fvHasData ? resolveFvActivityId(av, fvUnit, fvNameCounts) : null;
      activityFvIdMap.set(av.idAvaliacao, fvAvId);
      const hasFvForAv = Boolean(
        fvAvId && fvUnit?.alunos.some((st) => Object.prototype.hasOwnProperty.call(st.checkedMap, fvAvId))
      );
      if (fvHasData && !av.disabled && !fvAvId) {
        unitWarnings.push(`${nUnit.unidade}: atividade "${av.nome}" não encontrada na tela de FV.`);
      }
      return !av.disabled || hasFvForAv;
    });

    let celulasEditaveisAvaliadas = 0;
    let celulasEmBrancoNotas = 0;
    let fvMarcadosEmBrancoNotas = 0;
    let fvNaoMarcadosTotal = 0;
    let pendenciasReais = 0;
    let missingFvStudents = 0;
    const itensPendentes: AuditPendingCell[] = [];

    for (const st of nUnit.alunos) {
      const normName = normalizeName(st.nome);
      if (!normName || notasIdx.duplicates.has(normName)) continue;

      const fvAmbiguous = fvIdx.duplicates.has(normName);
      const fvStudent = fvAmbiguous ? undefined : fvIdx.byNorm.get(normName);
      if (fvHasData && !fvAmbiguous && !fvStudent) {
        missingFvStudents += 1;
      }

      const displayStudent = cleanDisplayName(st.nome);

      for (const av of auditableActivities) {
        const notasDisabled = av.disabled || Boolean(st.disabledMap[av.idAvaliacao]);
        const fvAvId = activityFvIdMap.get(av.idAvaliacao) ?? null;
        const hasFvCheckbox = Boolean(
          fvStudent && fvAvId && Object.prototype.hasOwnProperty.call(fvStudent.checkedMap, fvAvId)
        );
        const fvDisabled = Boolean(fvStudent && fvAvId && fvStudent.disabledMap?.[fvAvId]);

        // No SIGEduc real, unidades já encerradas em Lançar Resultados (notasDisabled=true) podem continuar
        // com checkboxes editáveis abertos em Verificar Avaliações não realizadas (FV).
        const cellAuditable = !notasDisabled || (hasFvCheckbox && !fvDisabled);
        if (!cellAuditable) continue;

        celulasEditaveisAvaliadas += 1;

        const rawGrade = String(st.notasAtividades[av.idAvaliacao] ?? '').trim();
        const isFvInNotas = isFvCellToken(rawGrade);
        const hasNumericGrade = rawGrade !== '' && !isFvInNotas;

        const fvChecked = hasFvCheckbox
          ? Boolean(fvStudent!.checkedMap[fvAvId!])
          : isFvInNotas;

        if (hasFvCheckbox && !fvChecked) {
          fvNaoMarcadosTotal += 1;
        } else if (!fvHasData && !fvChecked) {
          fvNaoMarcadosTotal += 1;
        }

        if (!hasNumericGrade) {
          celulasEmBrancoNotas += 1;
          if (fvChecked) {
            fvMarcadosEmBrancoNotas += 1;
          } else {
            pendenciasReais += 1;
            itensPendentes.push({
              turma: meta.turma,
              componente: meta.componente,
              modalidade: meta.modalidade,
              turno: meta.turno,
              unidade: nUnit.unidade,
              estudante: displayStudent,
              atividadeId: av.idAvaliacao,
              atividadeNome: av.nome,
              valorMax: av.valorMax,
              temNota: false,
              temFv: false,
            });
          }
        }
      }
    }

    if (missingFvStudents > 0) {
      unitWarnings.push(
        `${nUnit.unidade}: ${missingFvStudents} estudante(s) de Notas não localizado(s) exatamente em FV.`
      );
    }

    turmaWarnings.push(...unitWarnings);
    unitResults.push({
      unidade: nUnit.unidade,
      atividadesEditaveis: auditableActivities.length,
      celulasEditaveisAvaliadas,
      celulasEmBrancoNotas,
      fvMarcadosEmBrancoNotas,
      fvNaoMarcadosTotal,
      pendenciasReais,
      fvNaoEncontrado,
      warnings: unitWarnings,
      itensPendentes,
    });
  }

  const totalCelulasEditaveis = unitResults.reduce((s, u) => s + u.celulasEditaveisAvaliadas, 0);
  const totalEmBrancoNotas = unitResults.reduce((s, u) => s + u.celulasEmBrancoNotas, 0);
  const totalFvMarcadosCobertos = unitResults.reduce((s, u) => s + u.fvMarcadosEmBrancoNotas, 0);
  const totalFvNaoMarcados = unitResults.reduce((s, u) => s + u.fvNaoMarcadosTotal, 0);
  const totalPendenciasReais = unitResults.reduce((s, u) => s + u.pendenciasReais, 0);

  const status: 'ok' | 'pendente' | 'aviso' =
    totalPendenciasReais > 0 ? 'pendente' : turmaWarnings.length > 0 ? 'aviso' : 'ok';

  return {
    idTurmaComponente: meta.idTurmaComponente,
    turma: meta.turma,
    escola: meta.escola,
    componente: meta.componente,
    modalidade: meta.modalidade,
    turno: meta.turno,
    curso: meta.curso,
    totalEstudantes: maxStudents,
    totalCelulasEditaveis,
    totalEmBrancoNotas,
    totalFvMarcadosCobertos,
    totalFvNaoMarcados,
    totalPendenciasReais,
    status,
    warnings: turmaWarnings,
    unidades: unitResults,
  };
}

export function summarizeAuditBatch(results: AuditTurmaResult[]): AuditBatchSummary {
  return results.reduce<AuditBatchSummary>(
    (acc, r) => {
      acc.totalTurmas += 1;
      if (r.status === 'ok') acc.turmasOk += 1;
      else if (r.status === 'pendente') acc.turmasPendentes += 1;
      else acc.turmasAviso += 1;
      acc.totalCelulasEditaveis += r.totalCelulasEditaveis;
      acc.totalEmBrancoNotas += r.totalEmBrancoNotas;
      acc.totalFvMarcadosCobertos += r.totalFvMarcadosCobertos;
      acc.totalFvNaoMarcados += r.totalFvNaoMarcados;
      acc.totalPendenciasReais += r.totalPendenciasReais;
      return acc;
    },
    {
      totalTurmas: 0,
      turmasOk: 0,
      turmasPendentes: 0,
      turmasAviso: 0,
      totalCelulasEditaveis: 0,
      totalEmBrancoNotas: 0,
      totalFvMarcadosCobertos: 0,
      totalFvNaoMarcados: 0,
      totalPendenciasReais: 0,
    }
  );
}

export function buildAuditExportSheets(results: AuditTurmaResult[]): ExportSheetSpec[] {
  const resumoHeaders = [
    'Turma',
    'Modalidade',
    'Turno',
    'Componente',
    'Unidade',
    'Status',
    'Pendências Reais (Sem Nota e Sem FV)',
    'Em Branco em Notas',
    'Cobertas por FV',
    'FV Não Marcados',
    'Células Editáveis',
    'Observações / Avisos',
  ];

  const resumoRows: Array<Array<string | number>> = [];
  const detalheRows: Array<Array<string | number>> = [];

  for (const r of results) {
    if (r.unidades.length === 0) {
      resumoRows.push([
        r.turma,
        r.modalidade,
        r.turno,
        r.componente,
        '—',
        r.status === 'ok' ? 'OK' : r.status === 'pendente' ? 'Pendente' : 'Aviso',
        r.totalPendenciasReais,
        r.totalEmBrancoNotas,
        r.totalFvMarcadosCobertos,
        r.totalFvNaoMarcados,
        r.totalCelulasEditaveis,
        r.warnings.join(' | '),
      ]);
      continue;
    }

    for (const u of r.unidades) {
      const unitStatus =
        u.pendenciasReais > 0
          ? `${u.pendenciasReais} pendência(s)`
          : u.warnings.length > 0
            ? 'Aviso'
            : 'OK';
      resumoRows.push([
        r.turma,
        r.modalidade,
        r.turno,
        r.componente,
        u.unidade,
        unitStatus,
        u.pendenciasReais,
        u.celulasEmBrancoNotas,
        u.fvMarcadosEmBrancoNotas,
        u.fvNaoMarcadosTotal,
        u.celulasEditaveisAvaliadas,
        u.warnings.join(' | '),
      ]);

      for (const item of u.itensPendentes) {
        detalheRows.push([
          item.turma,
          item.componente,
          item.modalidade,
          item.turno,
          item.unidade,
          item.estudante,
          item.atividadeNome,
          item.valorMax.toFixed(1),
          'Sem Nota e Sem FV',
        ]);
      }
    }
  }

  const summary = summarizeAuditBatch(results);
  resumoRows.push([
    'TOTAL GERAL',
    '',
    '',
    `${summary.totalTurmas} turma(s)`,
    '',
    summary.totalPendenciasReais > 0 ? `${summary.totalPendenciasReais} pendência(s)` : 'OK',
    summary.totalPendenciasReais,
    summary.totalEmBrancoNotas,
    summary.totalFvMarcadosCobertos,
    summary.totalFvNaoMarcados,
    summary.totalCelulasEditaveis,
    '',
  ]);

  const detalheHeaders = [
    'Turma',
    'Componente',
    'Modalidade',
    'Turno',
    'Unidade',
    'Estudante',
    'Atividade',
    'Valor Máx.',
    'Situação',
  ];

  if (detalheRows.length === 0) {
    detalheRows.push(['—', '—', '—', '—', '—', 'Nenhuma pendência real encontrada', '—', '', 'OK']);
  }

  return [
    { name: 'Resumo Pendências', headers: resumoHeaders, rows: resumoRows },
    { name: 'Detalhamento', headers: detalheHeaders, rows: detalheRows },
  ];
}

export function exportAuditToXlsxBuffer(results: AuditTurmaResult[]): Uint8Array {
  return exportToXlsxBuffer(buildAuditExportSheets(results));
}

export function exportAuditToCsv(results: AuditTurmaResult[]): string {
  const sheets = buildAuditExportSheets(results);
  const summary = summarizeAuditBatch(results);
  if (summary.totalPendenciasReais > 0) {
    return exportToCsv(sheets[1].headers, sheets[1].rows, ';');
  }
  return exportToCsv(sheets[0].headers, sheets[0].rows, ';');
}
