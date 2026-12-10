import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  auditTurmaNotasVsFv,
  exportAuditToCsv,
  exportAuditToXlsxBuffer,
  selectAuditUnits,
  summarizeAuditBatch,
  type AuditFvUnitSnapshot,
  type AuditNotasUnitSnapshot,
  type AuditTurmaMeta,
} from '../../src/core/audit-pendencias';
import {
  isBatchAuditActivePhase,
  isBatchExtractActivePhase,
  isScreenExpectedForBatchAuditPhase,
  isScreenExpectedForBatchExtractPhase,
} from '../../src/sigeduc/batch-extract';

const baseMeta: AuditTurmaMeta = {
  idTurmaComponente: '900002',
  turma: 'TURMA-SEM-M1',
  escola: 'ESCOLA MODELO ESTADUAL',
  componente: 'INFORMÁTICA APLICADA',
  modalidade: 'Técnico',
  turno: 'Noturno',
  curso: 'Administração',
};

describe('Auditoria de Pendências Notas × FV (P1 #8)', () => {
  it('selectAuditUnits filtra Res. Final e seleciona ativa, específica ou todas as unidades', () => {
    const units: AuditNotasUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        atividades: [{ idAvaliacao: '1', nome: 'Prova 1', valorMax: 10, disabled: true }],
        alunos: [],
      },
      {
        unidade: '2ª Unidade',
        atividades: [{ idAvaliacao: '2', nome: 'Projeto', valorMax: 10, disabled: false }],
        alunos: [],
      },
      {
        unidade: 'Res. Final',
        atividades: [{ idAvaliacao: 'rf_media_final', nome: 'Média Final', valorMax: 10, disabled: true }],
        alunos: [],
      },
    ];

    expect(selectAuditUnits(units, 'active', '1ª Unidade').map((u) => u.unidade)).toEqual(['2ª Unidade']);
    expect(selectAuditUnits(units, '1', '1ª Unidade').map((u) => u.unidade)).toEqual(['1ª Unidade']);
    expect(selectAuditUnits(units, 'all', '1ª Unidade').map((u) => u.unidade)).toEqual(['1ª Unidade', '2ª Unidade']);
  });

  it('cruza Notas × FV com correspondência estritamente exata e evita falsos positivos quando FV está marcado', () => {
    const notas: AuditNotasUnitSnapshot[] = [
      {
        unidade: '2ª Unidade',
        atividades: [
          { idAvaliacao: '9201', nome: 'Projeto Final', valorMax: 5.0, disabled: false },
          { idAvaliacao: '9202', nome: 'Prova Semestral', valorMax: 5.0, disabled: false },
        ],
        alunos: [
          // Nota 0,0 é nota lançada (NÃO é pendência!)
          { nome: 'ANA CLARA FERREIRA', notasAtividades: { '9201': '0,0', '9202': '4.0' }, disabledMap: {} },
          // Em branco em 9201 mas FV marcado (coberta por FV -> NÃO é pendência!), nota normal em 9202
          { nome: 'GABRIELA NASCIMENTO ROCHA \uF193', notasAtividades: { '9201': '', '9202': '3.5' }, disabledMap: {} },
          // Em branco em 9201 e 9202 sem FV -> 2 pendências reais!
          { nome: 'ENZO FIGUEIREDO SALLES', notasAtividades: { '9201': '', '9202': '' }, disabledMap: {} },
        ],
      },
    ];

    const fv: AuditFvUnitSnapshot[] = [
      {
        unidade: '2ª Unidade',
        atividades: [
          { idAvaliacao: '9201', nome: 'Projeto Final', valorMax: 5.0, disabled: false },
          { idAvaliacao: '9202', nome: 'Prova Semestral', valorMax: 5.0, disabled: false },
        ],
        alunos: [
          { nome: 'ANA CLARA FERREIRA', checkedMap: { '9201': false, '9202': false } },
          { nome: 'GABRIELA NASCIMENTO ROCHA', checkedMap: { '9201': true, '9202': false } },
          { nome: 'ENZO FIGUEIREDO SALLES', checkedMap: { '9201': false, '9202': false } },
        ],
      },
    ];

    const res = auditTurmaNotasVsFv(baseMeta, notas, fv);
    expect(res.status).toBe('pendente');
    expect(res.totalCelulasEditaveis).toBe(6);
    expect(res.totalEmBrancoNotas).toBe(3);
    expect(res.totalFvMarcadosCobertos).toBe(1);
    expect(res.totalFvNaoMarcados).toBe(5);
    expect(res.totalPendenciasReais).toBe(2);
    expect(res.warnings).toEqual([]);
    expect(res.unidades[0].itensPendentes.map((i) => `${i.estudante}:${i.atividadeNome}`)).toEqual([
      'ENZO FIGUEIREDO SALLES:Projeto Final',
      'ENZO FIGUEIREDO SALLES:Prova Semestral',
    ]);
  });

  it('detecta pendência real em unidade encerrada (disabled em Lançar Resultados) quando há checkbox FV desmarcado e trata value="FV"', () => {
    // Espelha o cenário real do SIGEduc-BA (ex.: 1ª Unidade fechada com inputs disabled=true,
    // alunos com nota mostrando [?] em FV, 2 atividades com value="FV" + checked=true e 1 atividade vazia + checked=false).
    const notas: AuditNotasUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        atividades: [
          { idAvaliacao: '5730400', nome: 'Atividades em sala', valorMax: 3.0, disabled: true },
          { idAvaliacao: '5730401', nome: 'TESTE', valorMax: 3.0, disabled: true },
          { idAvaliacao: '5730402', nome: 'SIMULADO', valorMax: 4.0, disabled: true },
        ],
        alunos: [
          {
            nome: 'ADSON DA SILVA BORGES',
            notasAtividades: { '5730400': '3.0', '5730401': '2.5', '5730402': '3.5' },
            disabledMap: { '5730400': true, '5730401': true, '5730402': true },
          },
          {
            nome: 'ANNA SOPHIA DOS SANTOS DE JESUS',
            notasAtividades: { '5730400': 'FV', '5730401': 'FV', '5730402': '' },
            disabledMap: { '5730400': true, '5730401': true, '5730402': true },
          },
        ],
      },
    ];

    const fv: AuditFvUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        atividades: [
          { idAvaliacao: '5730400', nome: 'Atividades em sala', valorMax: 3.0, disabled: false },
          { idAvaliacao: '5730401', nome: 'TESTE', valorMax: 3.0, disabled: false },
          { idAvaliacao: '5730402', nome: 'SIMULADO', valorMax: 4.0, disabled: false },
        ],
        alunos: [
          // ADSON tem [?] em todas as colunas -> checkedMap vazio (nenhum checkbox!)
          { nome: 'ADSON DA SILVA BORGES', checkedMap: {} },
          // ANNA SOPHIA tem 2 marcados e SIMULADO desmarcado!
          {
            nome: 'ANNA SOPHIA DOS SANTOS DE JESUS',
            checkedMap: { '5730400': true, '5730401': true, '5730402': false },
            disabledMap: { '5730400': false, '5730401': false, '5730402': false },
          },
        ],
      },
    ];

    const res = auditTurmaNotasVsFv(baseMeta, notas, fv);
    expect(res.status).toBe('pendente');
    expect(res.totalEmBrancoNotas).toBe(3);
    expect(res.totalFvMarcadosCobertos).toBe(2);
    expect(res.totalFvNaoMarcados).toBe(1);
    expect(res.totalPendenciasReais).toBe(1);
    expect(res.unidades[0].itensPendentes.map((i) => `${i.estudante}:${i.atividadeNome}`)).toEqual([
      'ANNA SOPHIA DOS SANTOS DE JESUS:SIMULADO',
    ]);
  });

  it('ignora atividades ou células desabilitadas e bloqueia homônimos sem atribuição ambígua', () => {
    const notas: AuditNotasUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        atividades: [
          { idAvaliacao: '101', nome: 'Avaliação Fechada', valorMax: 5.0, disabled: true },
          { idAvaliacao: '102', nome: 'Avaliação Aberta', valorMax: 5.0, disabled: false },
        ],
        alunos: [
          { nome: 'JOÃO SILVA', notasAtividades: { '101': '', '102': '' }, disabledMap: {} },
          { nome: 'JOAO SILVA', notasAtividades: { '101': '', '102': '' }, disabledMap: {} },
          { nome: 'MARIA SOUZA', notasAtividades: { '101': '', '102': '' }, disabledMap: { '102': true } },
        ],
      },
    ];

    const fv: AuditFvUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        atividades: [{ idAvaliacao: '102', nome: 'Avaliação Aberta', valorMax: 5.0, disabled: false }],
        alunos: [{ nome: 'MARIA SOUZA', checkedMap: { '102': false }, disabledMap: { '102': true } }],
      },
    ];

    const res = auditTurmaNotasVsFv(baseMeta, notas, fv);
    expect(res.totalCelulasEditaveis).toBe(0);
    expect(res.totalPendenciasReais).toBe(0);
    expect(res.status).toBe('aviso');
    expect(res.warnings.some((w) => /hom[ôo]nimo/i.test(w))).toBe(true);
  });

  it('sinaliza aviso quando aba de FV não existe e faz fallback por nome exato da atividade', () => {
    const notas: AuditNotasUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        atividades: [{ idAvaliacao: 'a1', nome: 'Seminário', valorMax: 4.0, disabled: false }],
        alunos: [{ nome: 'CARLA MENDES', notasAtividades: { a1: '' }, disabledMap: {} }],
      },
      {
        unidade: '2ª Unidade',
        atividades: [{ idAvaliacao: 'b1', nome: 'Prova', valorMax: 6.0, disabled: false }],
        alunos: [{ nome: 'CARLA MENDES', notasAtividades: { b1: '' }, disabledMap: {} }],
      },
    ];

    const fv: AuditFvUnitSnapshot[] = [
      {
        unidade: '1ª Unidade',
        // ID diferente, mesmo nome único
        atividades: [{ idAvaliacao: 'fv_alt_1', nome: 'Seminário', valorMax: 4.0, disabled: false }],
        alunos: [{ nome: 'CARLA MENDES', checkedMap: { fv_alt_1: true } }],
      },
    ];

    const res = auditTurmaNotasVsFv(baseMeta, notas, fv);
    expect(res.unidades[0].pendenciasReais).toBe(0);
    expect(res.unidades[0].fvMarcadosEmBrancoNotas).toBe(1);
    expect(res.unidades[1].fvNaoEncontrado).toBe(true);
    expect(res.unidades[1].pendenciasReais).toBe(1);
    expect(res.warnings.some((w) => w.includes('2ª Unidade'))).toBe(true);
  });

  it('exporta relatório em .xlsx (Resumo + Detalhamento) e .csv com resumo agregado correto', () => {
    const rOk = auditTurmaNotasVsFv(
      { ...baseMeta, turma: 'TURMA-OK' },
      [
        {
          unidade: '1ª Unidade',
          atividades: [{ idAvaliacao: '1', nome: 'Prova', valorMax: 10, disabled: false }],
          alunos: [{ nome: 'ALUNO A', notasAtividades: { '1': '8.0' }, disabledMap: {} }],
        },
      ],
      [
        {
          unidade: '1ª Unidade',
          atividades: [{ idAvaliacao: '1', nome: 'Prova', valorMax: 10, disabled: false }],
          alunos: [{ nome: 'ALUNO A', checkedMap: { '1': false } }],
        },
      ]
    );

    const rPend = auditTurmaNotasVsFv(
      baseMeta,
      [
        {
          unidade: '2ª Unidade',
          atividades: [{ idAvaliacao: '2', nome: 'Projeto', valorMax: 5, disabled: false }],
          alunos: [{ nome: 'ALUNO B', notasAtividades: { '2': '' }, disabledMap: {} }],
        },
      ],
      [
        {
          unidade: '2ª Unidade',
          atividades: [{ idAvaliacao: '2', nome: 'Projeto', valorMax: 5, disabled: false }],
          alunos: [{ nome: 'ALUNO B', checkedMap: { '2': false } }],
        },
      ]
    );

    const summary = summarizeAuditBatch([rOk, rPend]);
    expect(summary.totalTurmas).toBe(2);
    expect(summary.turmasOk).toBe(1);
    expect(summary.turmasPendentes).toBe(1);
    expect(summary.totalPendenciasReais).toBe(1);

    const xlsxBuf = exportAuditToXlsxBuffer([rOk, rPend]);
    const wb = XLSX.read(xlsxBuf);
    expect(wb.SheetNames).toEqual(['Resumo Pendências', 'Detalhamento']);
    const resumoRows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets['Resumo Pendências'], { header: 1 });
    expect(resumoRows.some((r) => r[0] === 'TOTAL GERAL' && r[6] === 1)).toBe(true);

    const detRows = XLSX.utils.sheet_to_json<Array<string | number>>(wb.Sheets['Detalhamento'], { header: 1 });
    expect(detRows[1][5]).toBe('ALUNO B');
    expect(detRows[1][6]).toBe('Projeto');

    const csvPend = exportAuditToCsv([rOk, rPend]);
    expect(csvPend).toContain('ALUNO B');
    expect(csvPend).toContain('Sem Nota e Sem FV');

    const csvOkOnly = exportAuditToCsv([rOk]);
    expect(csvOkOnly).toContain('TURMA-OK');
    expect(csvOkOnly).toContain('TOTAL GERAL');
  });

  it('valida telas esperadas por fase ativa para evitar reabertura indevida ao navegar manualmente', () => {
    expect(isBatchAuditActivePhase('collecting_fv')).toBe(true);
    expect(isBatchAuditActivePhase('completed')).toBe(false);
    expect(isBatchAuditActivePhase('cancelled')).toBe(false);
    expect(isScreenExpectedForBatchAuditPhase('selecting_fv_turma', 'busca_turma')).toBe(true);
    expect(isScreenExpectedForBatchAuditPhase('selecting_fv_turma', 'avaliacoes_nao_realizadas')).toBe(false);
    expect(isScreenExpectedForBatchAuditPhase('collecting_fv', 'avaliacoes_nao_realizadas')).toBe(true);
    expect(isScreenExpectedForBatchAuditPhase('collecting_fv', 'lancar_notas')).toBe(false);

    expect(isBatchExtractActivePhase('collecting_notas')).toBe(true);
    expect(isBatchExtractActivePhase('completed')).toBe(false);
    expect(isScreenExpectedForBatchExtractPhase('collecting_notas', 'lancar_notas')).toBe(true);
    expect(isScreenExpectedForBatchExtractPhase('collecting_notas', 'portal_docente')).toBe(false);
    expect(isScreenExpectedForBatchExtractPhase('collecting_freq', 'lancar_frequencia')).toBe(true);
  });
});
