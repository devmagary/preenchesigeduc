// @vitest-environment jsdom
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
import {
  buildExportBundle,
  isCalendarDateFilled,
  resolveFrequenciaExportDates,
  type ScrapedFrequenciaScreen,
} from '../../src/sigeduc/scraper';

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

  it('detecta mensagens reais de erro e sucesso do SIGEduc ignorando ul.info, <script> e <style> dentro de #painel-erros', () => {
    const parseDoc = (html: string) => new DOMParser().parseFromString(html, 'text/html');

    const cleanDoc = parseDoc(`<body><span id="painelErrosAjax"></span></body>`);
    expect(extractSigeducFrequenciaFeedback(cleanDoc)).toEqual({
      errors: [],
      successes: [],
    });

    // Caso real do SIGEduc: #painel-erros exibe ul.info de sucesso + <script> fecharPainelErros + <style> .orientacoes
    const realSuccessDoc = parseDoc(`
      <body>
        <span id="painelErrosAjax">
          <div id="painel-erros">
            <ul class="info"><li>Frequência cadastrado(a) com sucesso!</li></ul>
            <script>function fecharPainelErros() { var iterator = document.evaluate("//div[@id='painel-erros']", document, null, XPathResult.UNORDERED_NODE_ITERATOR_TYPE, null); }</script>
            <style>.orientacoes{ z-index: 999999; border: 1px solid gray; }</style>
          </div>
        </span>
      </body>
    `);
    const okRes = extractSigeducFrequenciaFeedback(realSuccessDoc);
    expect(okRes.errors).toEqual([]);
    expect(okRes.successes).toEqual(['Frequência cadastrado(a) com sucesso!']);

    // Erro real de senha em ul.erros (e erro oculto ignorado)
    const wrongPwdDoc = parseDoc(`
      <body>
        <div id="painel-erros">
          <ul class="erros"><li>A senha informada não confere.</li></ul>
          <script>function fecharPainelErros() {}</script>
          <style>.orientacoes{ z-index: 999999; }</style>
        </div>
        <div style="display: none"><ul class="erros"><li>Erro oculto</li></ul></div>
      </body>
    `);
    const errRes = extractSigeducFrequenciaFeedback(wrongPwdDoc);
    expect(errRes.errors).toEqual(['A senha informada não confere.']);
    expect(errRes.successes).toEqual([]);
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

  it('filtra datas não preenchidas, todas válidas ou personalizadas ao exportar modelo de frequência', () => {
    expect(isCalendarDateFilled({ status: 'lancada' })).toBe(true);
    expect(isCalendarDateFilled({ status: 'presenca_lancada' })).toBe(true);
    expect(isCalendarDateFilled({ status: 'Lançada' })).toBe(true);
    expect(isCalendarDateFilled({ status: 'letivo' })).toBe(false);
    expect(isCalendarDateFilled({ status: 'reposicao' })).toBe(false);
    expect(isCalendarDateFilled({ status: '' })).toBe(false);

    const mockFreqScreen: ScrapedFrequenciaScreen = {
      kind: 'lancar_frequencia',
      escola: 'CETEP',
      turma: 'ADMVES1SA',
      componente: 'EDUCACAO DIGITAL',
      horarios: '45T1',
      dataAberta: '14/10/2026',
      slotHeaders: ['1° horário'],
      datasDisponiveis: [
        { linkId: 'c1', day: 7, monthZeroBased: 9, year: 2026, diaSemana: 4, display: '07/10/2026', status: 'lancada' },
        { linkId: 'c2', day: 14, monthZeroBased: 9, year: 2026, diaSemana: 4, display: '14/10/2026', status: 'letivo' },
        { linkId: 'c3', day: 21, monthZeroBased: 9, year: 2026, diaSemana: 4, display: '21/10/2026', status: 'letivo' },
        { linkId: 'c4', day: 11, monthZeroBased: 10, year: 2026, diaSemana: 4, display: '11/11/2026', status: 'lancada' },
        { linkId: 'c5', day: 2, monthZeroBased: 11, year: 2026, diaSemana: 4, display: '02/12/2026', status: 'letivo' },
      ],
      alunos: [
        {
          index: 0,
          matricula: '2026001',
          nome: 'ADSON DA SILVA BORGES',
          observacao: '',
          observacaoInputId: null,
          faltasPorHorario: [false],
          checkboxIds: [],
          checkboxNames: [],
        },
      ],
    };

    // Padrão: apenas não preenchidas
    const unfilledBundle = buildExportBundle(mockFreqScreen);
    expect(unfilledBundle.headers).toEqual(['Matrícula', 'Nome', '14/10/2026', '21/10/2026', '02/12/2026', 'Observação']);

    // Todas as datas válidas
    const allBundle = buildExportBundle(mockFreqScreen, { freqDatePreset: 'all' });
    expect(allBundle.headers).toEqual([
      'Matrícula',
      'Nome',
      '07/10/2026',
      '14/10/2026',
      '21/10/2026',
      '11/11/2026',
      '02/12/2026',
      'Observação',
    ]);

    // Escolha personalizada (mantém ordem cronológica do calendário)
    const customBundle = buildExportBundle(mockFreqScreen, {
      freqDatePreset: 'custom',
      freqSelectedDates: ['02/12/2026', '07/10/2026'],
    });
    expect(customBundle.headers).toEqual(['Matrícula', 'Nome', '07/10/2026', '02/12/2026', 'Observação']);

    // Fallback seguro quando 100% das datas já foram lançadas
    const allFilledScreen: ScrapedFrequenciaScreen = {
      ...mockFreqScreen,
      datasDisponiveis: mockFreqScreen.datasDisponiveis.map((d) => ({ ...d, status: 'lancada' })),
    };
    expect(resolveFrequenciaExportDates(allFilledScreen, { freqDatePreset: 'unfilled' })).toEqual([
      '07/10/2026',
      '14/10/2026',
      '21/10/2026',
      '11/11/2026',
      '02/12/2026',
    ]);
  });
});
