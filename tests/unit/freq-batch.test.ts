import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { parseWorkbookBuffer } from '../../src/core/spreadsheet';
import {
  buildFreqReportFromState,
  compactAttendanceRows,
  extractSigeducFrequenciaFeedback,
  isFreqBatchActivePhase,
  type FreqBatchState,
} from '../../src/sigeduc/freq-batch';

describe('freq-batch state helpers & Excel M/D/YYYY headers', () => {
  it('compacta apenas as colunas utilizadas pelo lote de frequência (zero dados supérfluos)', () => {
    const rows = [
      {
        Matricula: '2026001',
        Nome: 'ADSON DA SILVA BORGES',
        '14/10/2026': 'P',
        '21/10/2026': 'F',
        ColunaExtra: 'ignorar',
        Observacao: 'Atestado',
      },
    ];
    const compacted = compactAttendanceRows(rows, 'Nome', 'Matricula', 'Observacao', ['14/10/2026', '21/10/2026']);
    expect(compacted).toEqual([
      {
        Nome: 'ADSON DA SILVA BORGES',
        Matricula: '2026001',
        Observacao: 'Atestado',
        '14/10/2026': 'P',
        '21/10/2026': 'F',
      },
    ]);
    expect(compacted[0]).not.toHaveProperty('ColunaExtra');
  });

  it('classifica corretamente fases ativas vs finalizadas da máquina de estados de frequência', () => {
    expect(isFreqBatchActivePhase('running')).toBe(true);
    expect(isFreqBatchActivePhase('awaiting_reload_after_save')).toBe(true);
    expect(isFreqBatchActivePhase('awaiting_manual_save')).toBe(true);
    expect(isFreqBatchActivePhase('paused_secret_expired')).toBe(true);
    expect(isFreqBatchActivePhase('completed')).toBe(false);
    expect(isFreqBatchActivePhase('cancelled')).toBe(false);
    expect(isFreqBatchActivePhase('error')).toBe(false);
  });

  it('monta AttendanceFillReport fiel a partir do FreqBatchState', () => {
    const state: FreqBatchState = {
      version: 1,
      turma: 'ADMVES1SA',
      componente: 'EDUCACAO DIGITAL',
      mode: 'auto',
      phase: 'completed',
      sheetRows: [],
      nameColumn: 'Nome',
      matriculaColumn: null,
      observationColumn: null,
      dateColumns: ['14/10/2026', '21/10/2026'],
      emptyMeansPresent: true,
      currentIndex: 2,
      pendingResult: null,
      datesProcessed: [
        {
          dateDisplay: '14/10/2026',
          status: 'filled',
          matchedCount: 35,
          absentStudentsCount: 8,
          presentStudentsCount: 27,
          invalidCount: 0,
          invalidDetails: [],
          autoSaved: true,
          warnings: [],
          errors: [],
          notFoundInPage: [],
          notInSheet: [],
          duplicates: [],
        },
      ],
      startedAt: '2026-12-12T09:00:00.000Z',
      startedAtMs: Date.now(),
      finishedAt: '2026-12-12T09:00:10.000Z',
    };
    const report = buildFreqReportFromState(state);
    expect(report.cancelled).toBe(false);
    expect(report.datesProcessed).toHaveLength(1);
    expect(report.datesProcessed[0].autoSaved).toBe(true);
  });

  it('detecta mensagens reais de erro e sucesso do SIGEduc sem falsos positivos', () => {
    const makeFakeDoc = (map: Record<string, Array<{ text: string; style?: string; hasChild?: boolean }>>) =>
      ({
        querySelectorAll: (sel: string) =>
          (map[sel] ?? []).map((item) => ({
            textContent: item.text,
            getAttribute: (name: string) => (name === 'style' ? item.style ?? '' : ''),
            querySelector: () => (item.hasChild ? {} : null),
          })),
      }) as unknown as Document;

    const clean = extractSigeducFrequenciaFeedback(makeFakeDoc({}));
    expect(clean.errors).toEqual([]);
    expect(clean.successes).toEqual([]);

    const wrongPwd = extractSigeducFrequenciaFeedback(
      makeFakeDoc({
        '#painel-erros li': [{ text: 'A senha informada não confere.' }],
        '#painelErrosAjax': [{ text: 'Oculto', style: 'display:none' }],
      })
    );
    expect(wrongPwd.errors).toEqual(['A senha informada não confere.']);

    const savedOk = extractSigeducFrequenciaFeedback(
      makeFakeDoc({
        '.msgSucesso': [{ text: 'Frequências gravadas com sucesso!' }],
      })
    );
    expect(savedOk.errors).toEqual([]);
    expect(savedOk.successes).toEqual(['Frequências gravadas com sucesso!']);
  });

  it('lê corretamente planilha .xlsx com cabeçalhos de data formatados em M/D/YYYY como DD/MM/AAAA', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Matrícula', 'Nome', 46309, 46316, 46358, 'Observação'],
      ['202631015617', 'ADSON DA SILVA BORGES', 'P', 'F', 'P', ''],
    ]);
    ws['C1'] = { t: 'n', v: 46309, z: 'm/d/yyyy' }; // 14/10/2026
    ws['D1'] = { t: 'n', v: 46316, z: 'm/d/yyyy' }; // 21/10/2026
    ws['E1'] = { t: 'n', v: 46358, z: 'm/d/yyyy' }; // 02/12/2026
    XLSX.utils.book_append_sheet(wb, ws, 'Modelo Frequência');
    const out = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = parseWorkbookBuffer(out, 'modelo_real.xlsx');
    const headers = parsed.sheets[0].blocks[0].headers;
    expect(headers).toEqual(['Matrícula', 'Nome', '14/10/2026', '21/10/2026', '02/12/2026', 'Observação']);
  });
});
