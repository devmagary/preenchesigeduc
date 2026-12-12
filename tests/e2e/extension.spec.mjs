import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import * as XLSX from 'xlsx';
import { FICTIONAL_STUDENTS } from '../../trabalho/generate-fixtures.mjs';
import { startMockServer } from '../../trabalho/mock-server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..', '..');
const chromePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const extE2eDir = path.join(rootDir, 'trabalho', 'dist-e2e');
const evidenciasDir = path.join(rootDir, 'trabalho', 'evidencias');

fs.mkdirSync(evidenciasDir, { recursive: true });

async function openPanel(page) {
  await page.waitForSelector('#preenche-sigeduc-host', { state: 'attached', timeout: 10000 });
  await page.evaluate(() => {
    const host = document.getElementById('preenche-sigeduc-host');
    host.shadowRoot.getElementById('ps-fab-btn').click();
  });
  await page.waitForFunction(() => {
    const host = document.getElementById('preenche-sigeduc-host');
    return host?.shadowRoot?.getElementById('ps-drawer')?.classList.contains('open');
  });
}

async function captureDownload(page, triggerFn, outPath) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    triggerFn(),
  ]);
  await download.saveAs(outPath);
}

async function runTests() {
  const srv = await startMockServer({ ajaxDelayMs: 25 });
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preenche-e2e-'));
  let context;

  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      executablePath: chromePath,
      headless: false,
      ignoreDefaultArgs: ['--disable-extensions'],
      viewport: { width: 1280, height: 720 },
      acceptDownloads: true,
      args: [
        '--headless=new',
        '--enable-unsafe-extension-debugging',
        '--no-sandbox',
      ],
    });
    const bCdp = await context.browser().newBrowserCDPSession();
    await bCdp.send('Extensions.loadUnpacked', { path: extE2eDir });

    const page = await context.newPage();

    // 1. Scraping nas 4 telas + downloads (.xlsx, .csv, .json)
    console.log('[E2E] 1. Testando Scraping nas 4 telas...');
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await openPanel(page);
    await page.screenshot({ path: path.join(evidenciasDir, 'scraping_turmas_desktop.png') });

    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-xlsx').click()),
      path.join(evidenciasDir, 'export_turmas.xlsx')
    );
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-csv').click()),
      path.join(evidenciasDir, 'export_turmas.csv')
    );
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-json').click()),
      path.join(evidenciasDir, 'export_turmas.json')
    );

    const turmasWb = XLSX.read(fs.readFileSync(path.join(evidenciasDir, 'export_turmas.xlsx')));
    assert.equal(turmasWb.SheetNames[0], 'Turmas');
    const turmasJson = JSON.parse(fs.readFileSync(path.join(evidenciasDir, 'export_turmas.json'), 'utf8'));
    assert.equal(turmasJson.turmas.length, 2);

    // Gerenciar Avaliações scraping
    await page.goto(`${srv.baseUrl}/sigeduc/ensino/grupo_avaliacao_unidade/lista.jsf`);
    await openPanel(page);
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-json').click()),
      path.join(evidenciasDir, 'export_avaliacoes.json')
    );
    const avJson = JSON.parse(fs.readFileSync(path.join(evidenciasDir, 'export_avaliacoes.json'), 'utf8'));
    assert.equal(avJson.avaliacoes.length, 7);

    // Notas Semestral scraping check
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf?tipo=semestral`);
    await openPanel(page);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.querySelector('[data-tab="extrair"]').click();
    });
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-xlsx').click()),
      path.join(evidenciasDir, 'modelo_notas_semestral.xlsx')
    );

    // 1B. P2.4: Exportação Modelo Consolidado Padrão CETEP em turma individual (Semestral)
    console.log('[E2E] 1B. Testando Exportação CETEP em turma individual (Semestral)...');
    const cetepSinglePath = path.join(userDataDir, 'cetep_semestral.xlsx');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-cetep-dl-single').click()),
      cetepSinglePath
    );
    const cetepSingleWb = XLSX.read(fs.readFileSync(cetepSinglePath));
    assert.equal(cetepSingleWb.SheetNames[0], 'Painel Consolidado');
    assert.equal(cetepSingleWb.SheetNames.length, 2);
    const singlePanelRows = XLSX.utils.sheet_to_json(cetepSingleWb.Sheets['Painel Consolidado'], { header: 1 });
    const singleTurmaRow = singlePanelRows.find((r) => String(r[0] ?? '').includes('TURMA-SEM-M1'));
    assert.ok(singleTurmaRow);
    assert.equal(singleTurmaRow[1], 'Técnico');
    assert.equal(singleTurmaRow[2], '1ª Unidade');
    const singleTotalRow = singlePanelRows.find((r) => r[0] === 'TOTAL GERAL');
    assert.ok(singleTotalRow);
    assert.equal(singleTotalRow[1], 'Técnico');
    assert.equal(singleTotalRow[2], '—');
    assert.equal(singleTotalRow[3], 45);
    assert.equal(singleTotalRow[5], 30);
    assert.equal(singleTotalRow[6], 10);
    assert.equal(singleTotalRow[7], 5);

    // 2. Preenchimento de Notas Anual (com casos de borda: divergentes, nota > máximo, conflito Rec. na U2, campos disabled na U1, e preenchimento completo na U3)
    console.log('[E2E] 2. Testando Preenchimento de Notas (45x4 + casos de borda)...');
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await openPanel(page);

    const mixedRows = [
      ['Nome', 'Participação', 'Atividade Prática', 'Seminário', 'Avaliação Escrita'],
      ...FICTIONAL_STUDENTS.map((st, idx) => {
        if (idx === 0) return [st.nome, '2,0', '2,5', '1,8', '3,0'];
        if (idx === 1) return [st.nome, '2,5', '3,0', '2,0', '3,0']; // Participação 2.5 > max 2.0 (inválido!)
        return [st.nome, '1.8', '2.4', '1.6', '2.5'];
      }),
      ['ANA CLARA FERREIRO', '2,0', '3,0', '2,0', '3,0'], // divergente typo
      ['ALUNO FORA DA TURMA', '1,0', '1,0', '1,0', '1,0'],
    ];
    const mixedWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(mixedWb, XLSX.utils.aoa_to_sheet(mixedRows), 'Notas');
    const mixedXlsxPath = path.join(userDataDir, 'notas_mistas.xlsx');
    XLSX.writeFile(mixedWb, mixedXlsxPath);

    await page.locator('#preenche-sigeduc-host >> #ps-notas-file').setInputFiles(mixedXlsxPath);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-run')));

    // P1.2: Validar que <details> Mapeamento permanece aberto ao alterar seletores
    const mapWasOpen = await page.evaluate(() =>
      Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-map-details')?.hasAttribute('open'))
    );
    assert.equal(mapWasOpen, true, 'Detalhes de mapeamento deve iniciar aberto');
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const sel = sr.querySelector('.ps-notas-av-map');
      const prev = sel.value;
      sel.value = '';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const selAfter = sr.querySelector('.ps-notas-av-map');
      selAfter.value = prev;
      selAfter.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const mapStayedOpen = await page.evaluate(() =>
      Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-map-details')?.hasAttribute('open'))
    );
    assert.equal(mapStayedOpen, true, 'P1.2: Mapeamento deve permanecer aberto apos re-render');

    await page.screenshot({ path: path.join(evidenciasDir, 'notas_previa_desktop.png') });

    await fetch(`${srv.baseUrl}/__reset`);
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-run').click();
    });
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-report')), null, { timeout: 60000 });
    await page.screenshot({ path: path.join(evidenciasDir, 'notas_relatorio_desktop.png') });

    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-dl-report').click()),
      path.join(evidenciasDir, 'relatorio_execucao_notas_completo.json')
    );

    const notasReport = JSON.parse(fs.readFileSync(path.join(evidenciasDir, 'relatorio_execucao_notas_completo.json'), 'utf8'));
    // 45 * 4 = 180 total slots, menos 1 inválido (idx 1 Participação 2.5 > 2.0) = 179 preenchidos!
    assert.equal(notasReport.filledCount, 179);
    assert.equal(notasReport.ajaxCompletedCount, 179);
    assert.equal(notasReport.invalidCount, 1);
    assert.equal(notasReport.invalidDetails.length, 1);
    assert.equal(notasReport.invalidDetails[0].studentName, 'BRUNO HENRIQUE SOUZA');
    assert.deepEqual(notasReport.notFoundInPage, ['ANA CLARA FERREIRO', 'ALUNO FORA DA TURMA']);

    const mAfterNotas = await (await fetch(`${srv.baseUrl}/__metrics`)).json();
    assert.equal(mAfterNotas.notasAjaxCount, 179);

    // Testar campos disabled na 1ª Unidade + conflito Rec. na 2ª Unidade (troca para aba 2ª Unidade)
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-close-btn').click();
    });
    await page.click('a[href="#formulario:tab1j_id_1"]');
    await openPanel(page);
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.querySelector('[data-tab="notas"]').click();
    });
    const recRows = [['Nome', 'Participação'], ['ANA CLARA FERREIRA', '1.5'], ['BRUNO HENRIQUE SOUZA', '1.5']];
    const recWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(recWb, XLSX.utils.aoa_to_sheet(recRows), 'U2');
    const recPath = path.join(userDataDir, 'u2_disabled.xlsx');
    XLSX.writeFile(recWb, recPath);
    await page.locator('#preenche-sigeduc-host >> #ps-notas-file').setInputFiles(recPath);
    await page.waitForFunction(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      return sr?.textContent?.includes('(2 linhas)');
    });
    const u2Stats = await page.evaluate(() =>
      Array.from(document.getElementById('preenche-sigeduc-host').shadowRoot.querySelectorAll('.ps-stat strong')).map((e) => Number(e.textContent))
    );
    // 0 prontas, 2 bloqueadas (disabled)
    assert.equal(u2Stats[1], 0);
    assert.equal(u2Stats[3], 2);

    // 2B. P1.1: Handoff de Avaliações Não Realizadas (0,0 vs vazio / NF / Não Fez + auto-aceite #confirmationDialog no Modo Assistido)
    console.log('[E2E] 2B. Testando Avaliações Não Realizadas (0,0 vs NF / Não Fez / vazio + handoff)...');
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await openPanel(page);
    const nrRows = [
      ['Nome', 'Participação', 'Atividade Prática', 'Seminário', 'Avaliação Escrita'],
      [FICTIONAL_STUDENTS[0].nome, '0,0', '2,5', '1,8', '3,0'], // 0,0 é nota real, NAO NR!
      [FICTIONAL_STUDENTS[1].nome, '1,5', '2,0', '1,5', '2,5'],
      [FICTIONAL_STUDENTS[2].nome, 'NF', '2,5', '1,5', '2,0'], // NF -> NR
      [FICTIONAL_STUDENTS[3].nome, 'Não Fez', '2,5', '1,5', '2,0'], // Não Fez -> NR
      [FICTIONAL_STUDENTS[4].nome, '', '2,5', '1,5', '2,0'], // vazio -> NR
    ];
    const nrWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(nrWb, XLSX.utils.aoa_to_sheet(nrRows), 'NR');
    const nrXlsxPath = path.join(userDataDir, 'notas_nao_realizadas.xlsx');
    XLSX.writeFile(nrWb, nrXlsxPath);

    await page.locator('#preenche-sigeduc-host >> #ps-notas-file').setInputFiles(nrXlsxPath);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-run')));

    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-run').click();
    });
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-report')), null, { timeout: 30000 });

    const preConfirmCheck = await page.evaluate(() => ({
      st0Val: document.getElementById('formulario:resultj_id_2:0:av__8001').value,
      st2Val: document.getElementById('formulario:resultj_id_2:2:av__8001').value,
      st3Val: document.getElementById('formulario:resultj_id_2:3:av__8001').value,
      st4Val: document.getElementById('formulario:resultj_id_2:4:av__8001').value,
      hasPendingQueue: Boolean(window.sessionStorage.getItem('preenche_sigeduc_pending_nr')),
    }));
    assert.equal(preConfirmCheck.st0Val, '0.0', 'Nota 0,0 deve ser digitada como 0.0');
    assert.equal(preConfirmCheck.st2Val, '');
    assert.equal(preConfirmCheck.st3Val, '');
    assert.equal(preConfirmCheck.st4Val, '');
    assert.equal(preConfirmCheck.hasPendingQueue, true, 'Fila NR deve estar salva no sessionStorage');

    // Simular professor clicando Gravar + digitando senha no Modo Assistido
    await Promise.all([
      page.waitForURL('**/form_estudantes_realizacoes_avaliacoes_unidade.jsf', { timeout: 15000 }),
      page.evaluate(() => {
        document.getElementById('formulario:btnAbrirConfirmacaoSenha').click();
        const pwd = document.getElementById('formulario:senha');
        pwd.value = 'SenhaDocente123';
        document.getElementById('formulario:confirmarGravacaoNotas').click();
      }),
    ]);

    // Aguardar painel abrir automaticamente e marcar os checkboxes na tela de Não Realizadas
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host')?.shadowRoot?.getElementById('ps-nr-report')), null, { timeout: 15000 });
    const nrState = await page.evaluate(() => ({
      drawerOpen: document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-drawer').classList.contains('open'),
      reportText: document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-nr-report').textContent,
      cb0: document.getElementById('formulario:resultj_id_2:0:av__8001').checked,
      cb1: document.getElementById('formulario:resultj_id_2:1:av__8001').checked,
      cb2: document.getElementById('formulario:resultj_id_2:2:av__8001').checked,
      cb3: document.getElementById('formulario:resultj_id_2:3:av__8001').checked,
      cb4: document.getElementById('formulario:resultj_id_2:4:av__8001').checked,
      queueCleared: !window.sessionStorage.getItem('preenche_sigeduc_pending_nr'),
    }));
    assert.equal(nrState.drawerOpen, true);
    assert.equal(nrState.cb0, false, '0,0 NAO pode ser marcado como Nao Realizada');
    assert.equal(nrState.cb1, false);
    assert.equal(nrState.cb2, true, 'NF deve marcar checkbox Nao Realizada');
    assert.equal(nrState.cb3, true, 'Nao Fez deve marcar checkbox Nao Realizada');
    assert.equal(nrState.cb4, true, 'Celula vazia deve marcar checkbox Nao Realizada');
    assert.equal(nrState.queueCleared, true);
    fs.writeFileSync(
      path.join(evidenciasDir, 'relatorio_nao_realizadas.json'),
      JSON.stringify(
        {
          unidade: '3ª Unidade',
          atividade: 'Participação (id 8001, Valor: 2.0)',
          entradasPlanilha: nrRows.slice(1).map((r) => ({ estudante: r[0], valorParticipacao: r[1] })),
          resultadosCheckboxesSigeduc: {
            ANA_CLARA_FERREIRA_0_0: nrState.cb0,
            BRUNO_HENRIQUE_SOUZA_1_5: nrState.cb1,
            CARLA_MENDES_OLIVEIRA_NF: nrState.cb2,
            DANIEL_COSTA_ALMEIDA_NAO_FEZ: nrState.cb3,
            EDUARDA_RIBEIRO_SANTOS_VAZIO: nrState.cb4,
          },
          filaSessionStorageLimpa: nrState.queueCleared,
        },
        null,
        2
      ),
      'utf8'
    );
    await page.screenshot({ path: path.join(evidenciasDir, 'nao_realizadas_desktop.png') });

    // 2C. P1.3: Seleção automática de Aba + Bloco em Planilha Consolidada (múltiplas abas e múltiplas turmas na mesma aba)
    console.log('[E2E] 2C. Testando Planilha Consolidada / Multi-aba (P1.3)...');
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await openPanel(page);

    const multiWb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      multiWb,
      XLSX.utils.aoa_to_sheet([
        ['Painel Resumo Escolar'],
        ['Escola', 'Média Geral'],
        ['ESCOLA MODELO ESTADUAL', '7.9'],
      ]),
      'Resumo'
    );
    XLSX.utils.book_append_sheet(
      multiWb,
      XLSX.utils.aoa_to_sheet([
        ['Nº', 'Nome do Aluno', 'Participação', 'Atividade Prática', 'Seminário', 'Avaliação Escrita'],
        ['1', 'OUTRO ESTUDANTE A', '2,0', '2,5', '1,8', '3,0'],
        ['2', 'OUTRO ESTUDANTE B', '1,5', '2,0', '1,5', '2,5'],
      ]),
      'Turma Outra'
    );
    XLSX.utils.book_append_sheet(
      multiWb,
      XLSX.utils.aoa_to_sheet([
        ['RELATÓRIO CONSOLIDADO DE AVALIAÇÕES — 3ª UNIDADE'],
        ['Nome da Escola', 'Total Turmas'],
        ['ESCOLA MODELO ESTADUAL', '2'],
        [],
        ['TURMA OUTRA'],
        ['Nº', 'Nome do Aluno', 'Participação', 'Atividade Prática', 'Seminário', 'Avaliação Escrita'],
        ['1', 'FULANO OUTRA TURMA 1', '1,5', '2,0', '1,0', '2,0'],
        ['2', 'BELTRANO OUTRA TURMA 2', '1,8', '2,2', '1,5', '2,5'],
        [],
        ['TURMA-ANUAL-1A'],
        ['Nº', 'Nome do Aluno', 'Participação', 'Atividade Prática', 'Seminário', 'Avaliação Escrita'],
        ...FICTIONAL_STUDENTS.slice(0, 5).map((st, idx) => [String(idx + 1), st.nome, '1,8', '2,5', '1,7', '2,8']),
      ]),
      'Consolidado'
    );
    const multiXlsxPath = path.join(userDataDir, 'notas_multi_aba_consolidado.xlsx');
    XLSX.writeFile(multiWb, multiXlsxPath);

    await page.locator('#preenche-sigeduc-host >> #ps-notas-file').setInputFiles(multiXlsxPath);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-sheet-select')));

    const multiAutoState = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const sheetSel = sr.getElementById('ps-notas-sheet-select');
      const blockSel = sr.getElementById('ps-notas-block-select');
      const matched = Number(sr.querySelector('.ps-stat[data-stat="matched"] strong')?.textContent ?? 0);
      const mapOpen = Boolean(sr.getElementById('ps-notas-map-details')?.hasAttribute('open'));
      return {
        sheetValue: sheetSel?.value,
        blockValue: blockSel?.value,
        blockText: blockSel?.options[blockSel.selectedIndex]?.text ?? '',
        matched,
        mapOpen,
      };
    });
    assert.equal(multiAutoState.sheetValue, '2', 'Deve selecionar automaticamente a aba Consolidado');
    assert.equal(multiAutoState.blockValue, 'block_1', 'Deve selecionar automaticamente o bloco TURMA-ANUAL-1A');
    assert.ok(multiAutoState.blockText.includes('TURMA-ANUAL-1A'));
    assert.equal(multiAutoState.matched, 5);
    assert.equal(multiAutoState.mapOpen, true);

    await page.screenshot({ path: path.join(evidenciasDir, 'notas_multi_aba_desktop.png') });

    // Alternar para "__all__" e voltar para o bloco da turma
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const blockSel = sr.getElementById('ps-notas-block-select');
      blockSel.value = '__all__';
      blockSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const combinedStats = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      return {
        matched: Number(sr.querySelector('.ps-stat[data-stat="matched"] strong')?.textContent ?? 0),
        issues: Number(sr.querySelector('.ps-stat[data-stat="issues"] strong')?.textContent ?? 0),
      };
    });
    assert.equal(combinedStats.matched, 5);
    assert.equal(combinedStats.issues, 2, 'Bloco combinado inclui 2 alunos da TURMA OUTRA como não encontrados');

    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const blockSel = sr.getElementById('ps-notas-block-select');
      blockSel.value = 'block_1';
      blockSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const backStats = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      return Number(sr.querySelector('.ps-stat[data-stat="issues"] strong')?.textContent ?? 0);
    });
    assert.equal(backStats, 0);

    // 3. Frequência: colagem Ctrl+V liberada no Shadow DOM + data única + lote de 3 datas seguidas + auto-gravação com memória zerada
    console.log('[E2E] 3. Testando Frequência (Ctrl+V isolado, lote 3 datas, lógica invertida, RAM password)...');
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/frequencia_aluno/form.jsf`);
    await openPanel(page);

    // Exportar modelo de frequência para evidência — validar preset padrão "Apenas não preenchidas", "Todas" e "Personalizada"
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.querySelector('[data-tab="extrair"]').click();
    });
    const expFreqDefaults = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const preset = sr.getElementById('ps-exp-freq-preset')?.value ?? '';
      const ths = Array.from(sr.querySelectorAll('.ps-table thead th')).map((th) => th.textContent.trim());
      return { preset, ths };
    });
    assert.equal(expFreqDefaults.preset, 'unfilled', 'Modelo de frequência deve abrir por padrão em Apenas não preenchidas');
    assert.deepEqual(
      expFreqDefaults.ths,
      ['Matrícula', 'Nome', '12/08/2026', '19/08/2026', 'Observação'],
      'Preset não preenchidas deve excluir 05/08/2026 (lançada) e manter 12/08 e 19/08'
    );

    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-xlsx').click()),
      path.join(evidenciasDir, 'modelo_frequencia.xlsx')
    );

    // Alternar para "Todas as datas válidas" e validar inclusão de 05/08/2026
    const expFreqAllThs = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const sel = sr.getElementById('ps-exp-freq-preset');
      sel.value = 'all';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return Array.from(sr.querySelectorAll('.ps-table thead th')).map((th) => th.textContent.trim());
    });
    assert.deepEqual(
      expFreqAllThs,
      ['Matrícula', 'Nome', '05/08/2026', '12/08/2026', '19/08/2026', 'Observação'],
      'Preset Todas deve incluir todas as datas letivas válidas da turma'
    );

    // Alternar para escolha manual e selecionar apenas 05/08 e 19/08
    const expFreqCustomThs = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const sel = sr.getElementById('ps-exp-freq-preset');
      sel.value = 'custom';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const cb05 = sr.querySelector('.ps-exp-freq-date-cb[value="05/08/2026"]');
      if (cb05 && !cb05.checked) {
        cb05.checked = true;
        cb05.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const cb12 = sr.querySelector('.ps-exp-freq-date-cb[value="12/08/2026"]');
      if (cb12 && cb12.checked) {
        cb12.checked = false;
        cb12.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return Array.from(sr.querySelectorAll('.ps-table thead th')).map((th) => th.textContent.trim());
    });
    assert.deepEqual(
      expFreqCustomThs,
      ['Matrícula', 'Nome', '05/08/2026', '19/08/2026', 'Observação'],
      'Escolha manual deve refletir exatamente as datas marcadas na prévia e na exportação'
    );

    // Voltar para aba Frequência e testar colagem Ctrl+V mesmo com bloqueio no document
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.querySelector('[data-tab="frequencia"]').click();
    });

    const pastedTsv = [
      'Nome\t05/08/2026\t12/08/2026\t19/08/2026\t25/08/2026\tObservação',
      'ANA CLARA FERREIRA\tF\t2\tP\tF\tFaltou por atestado',
      'BRUNO HENRIQUE SOUZA\tP\t1\tF\tP\t',
      'GABRIELA NASCIMENTO ROCHA\tF\tF\tP\tP\t',
    ].join('\n');

    await page.evaluate((txt) => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const ta = sr.getElementById('ps-freq-paste');
      ta.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', txt);
      const pasteEvent = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
      ta.dispatchEvent(pasteEvent);
      if (!ta.value) ta.value = txt;
    }, pastedTsv);

    const blockedCount = await page.evaluate(() => window.__sigeducPasteBlockedCount);
    assert.equal(blockedCount, 0, 'SIGEduc não deve interceptar paste dentro do Shadow DOM');

    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-parse-paste').click();
    });
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run')));

    // Por padrão, apenas as 3 datas disponíveis no calendário vêm pré-selecionadas (25/08/2026 Indisponível fica desmarcada)
    const initialRunText = await page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run').textContent.trim());
    assert.equal(initialRunText, 'Preencher Frequência (3 data(s))');

    // CR-003: Executar primeiro o dia único 05/08/2026 no Modo Assistido para validar marcação real e capturar evidência pós-execução
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      for (const dt of ['12/08/2026', '19/08/2026']) {
        const cb = sr.querySelector(`.ps-freq-date-cb[value="${dt}"]`);
        if (cb && cb.checked) {
          cb.checked = false;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });
    const singleRunText = await page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run').textContent.trim());
    assert.equal(singleRunText, 'Preencher Frequência (1 data(s))');

    await fetch(`${srv.baseUrl}/__reset`);
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run').click();
    });
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-report')), null, { timeout: 15000 });

    const singleDayChecks = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const summaryCell = sr.querySelector('#ps-freq-report tbody tr td:nth-child(3)')?.textContent?.trim() ?? '';
      const rows = Array.from(document.querySelectorAll('#freqTbody tr'));
      return {
        summaryCell,
        anaFalta: Boolean(rows[0]?.querySelector('input[type="checkbox"]')?.checked),
        brunoFalta: Boolean(rows[1]?.querySelector('input[type="checkbox"]')?.checked),
        gabrielaFalta: Boolean(rows[6]?.querySelector('input[type="checkbox"]')?.checked),
      };
    });
    assert.equal(singleDayChecks.anaFalta, true, 'CR-003: ANA CLARA (F) deve marcar checkbox FALTA em 05/08');
    assert.equal(singleDayChecks.brunoFalta, false, 'CR-003: BRUNO (P) deve ficar desmarcado em 05/08');
    assert.equal(singleDayChecks.gabrielaFalta, true, 'CR-003: GABRIELA (F) deve marcar checkbox FALTA em 05/08');
    assert.ok(singleDayChecks.summaryCell.includes('(42 ausentes)'), `CR-004: célula Resumo deve explicitar ausentes na planilha (${singleDayChecks.summaryCell})`);
    await page.screenshot({ path: path.join(evidenciasDir, 'frequencia_dia_unico_desktop.png') });

    // Re-marcar 12/08, 19/08 e 25/08/2026 para validar o lote multi-datas + data indisponível
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      for (const dt of ['12/08/2026', '19/08/2026', '25/08/2026']) {
        const cb = sr.querySelector(`.ps-freq-date-cb[value="${dt}"]`);
        if (cb && !cb.checked) {
          cb.checked = true;
          cb.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });

    // Ativar Auto-gravar lote na sessão para percorrer 05/08, 12/08 (2 slots!), 19/08 e 25/08 (indisponível)
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const cb = sr.getElementById('ps-freq-autosave');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      const pwd = sr.getElementById('ps-freq-pwd');
      pwd.value = 'SenhaTeste123';
      pwd.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await fetch(`${srv.baseUrl}/__reset`);
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run').click();
    });

    // Aguardar conclusão do lote multi-datas atravessando 3 recarregamentos completos (full POST JSF)!
    const waitFreqDeadline = Date.now() + 30000;
    let freqDone = false;
    while (Date.now() < waitFreqDeadline) {
      try {
        const count = await page.evaluate(() => {
          const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
          return sr?.querySelectorAll('#ps-freq-report tbody tr')?.length ?? 0;
        });
        if (count === 4) {
          freqDone = true;
          break;
        }
      } catch {
        // Página em transição de reload pós-POST; continuar aguardando
      }
      await page.waitForTimeout(150);
    }
    assert.equal(freqDone, true, 'Lote multi-datas deve concluir todas as 4 datas após os recarregamentos de Gravar Frequências');
    await page.screenshot({ path: path.join(evidenciasDir, 'frequencia_multiplas_datas_desktop.png') });

    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-dl-report').click()),
      path.join(evidenciasDir, 'relatorio_execucao_frequencia.json')
    );

    const freqReport = JSON.parse(fs.readFileSync(path.join(evidenciasDir, 'relatorio_execucao_frequencia.json'), 'utf8'));
    assert.equal(freqReport.datesProcessed.length, 4);
    assert.equal(freqReport.datesProcessed[0].status, 'filled'); // 05/08
    assert.equal(freqReport.datesProcessed[1].status, 'filled'); // 12/08
    assert.equal(freqReport.datesProcessed[2].status, 'filled'); // 19/08
    assert.equal(freqReport.datesProcessed[3].status, 'date_unavailable'); // 25/08

    // Confirmar no servidor mock que TODAS as 3 datas válidas foram submetidas via POST real com os checkboxes corretos (incluindo checkboxes sem id, apenas name!)
    const freqServerMetrics = await (await fetch(`${srv.baseUrl}/__metrics`)).json();
    assert.equal(freqServerMetrics.freqSavedCount, 3, 'Todas as 3 datas válidas devem ter disparado gravação real via POST');
    assert.equal(freqServerMetrics.freqSavedEvents[0].dateDisplay, '05/08/2026');
    assert.equal(freqServerMetrics.freqSavedEvents[0].checkedNames.includes('formFrequencia:rows:0:slot0'), true, '05/08: Ana=F');
    assert.equal(freqServerMetrics.freqSavedEvents[0].checkedNames.includes('formFrequencia:rows:1:slot0'), false, '05/08: Bruno=P');
    assert.equal(freqServerMetrics.freqSavedEvents[0].checkedNames.includes('formFrequencia:rows:6:slot0'), true, '05/08: Gabriela=F');
    assert.equal(freqServerMetrics.freqSavedEvents[1].dateDisplay, '12/08/2026');
    assert.equal(freqServerMetrics.freqSavedEvents[1].checkedNames.includes('formFrequencia:rows:0:slot0'), true, '12/08: Ana=2 slot0 (checkbox sem id)');
    assert.equal(freqServerMetrics.freqSavedEvents[1].checkedNames.includes('formFrequencia:rows:0:slot1'), true, '12/08: Ana=2 slot1 (checkbox sem id)');
    assert.equal(freqServerMetrics.freqSavedEvents[1].checkedNames.includes('formFrequencia:rows:1:slot0'), false, '12/08: Bruno=1 (presente) slot0');
    assert.equal(freqServerMetrics.freqSavedEvents[1].checkedNames.includes('formFrequencia:rows:6:slot0'), true, '12/08: Gabriela=F slot0 (checkbox sem id)');
    assert.equal(freqServerMetrics.freqSavedEvents[1].checkedNames.includes('formFrequencia:rows:6:slot1'), true, '12/08: Gabriela=F slot1 (checkbox sem id)');
    assert.equal(freqServerMetrics.freqSavedEvents[2].dateDisplay, '19/08/2026');
    assert.equal(freqServerMetrics.freqSavedEvents[2].checkedNames.includes('formFrequencia:rows:1:slot0'), true, '19/08: Bruno=F (checkbox sem id)');
    assert.equal(freqServerMetrics.freqSavedEvents[2].checkedNames.includes('formFrequencia:rows:0:slot0'), false, '19/08: Ana=P');
    assert.equal(freqServerMetrics.freqSavedEvents[2].checkedNames.includes('formFrequencia:rows:6:slot0'), false, '19/08: Gabriela=P');

    // Confirmar nenhuma senha persistida em storage
    const storageCheck = await page.evaluate(() => ({
      ls: JSON.stringify(window.localStorage),
      ss: JSON.stringify(window.sessionStorage),
    }));
    assert.equal(storageCheck.ls.includes('SenhaTeste123'), false);
    assert.equal(storageCheck.ss.includes('SenhaTeste123'), false);

    // Regressão anti-reabertura: após concluir o lote de frequência, trocar de página NÃO deve reabrir o painel sozinho
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await page.waitForSelector('#preenche-sigeduc-host', { state: 'attached', timeout: 10000 });
    await page.waitForTimeout(250);
    const freqDrawerClosedOnPortal = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      return !sr?.getElementById('ps-drawer')?.classList.contains('open');
    });
    assert.equal(freqDrawerClosedOnPortal, true, 'Após concluir lote de frequência, painel não deve abrir sozinho no Portal Docente');

    // Testar interrupção imediata quando SIGEduc retorna erro de senha após reload (não insistir nas próximas datas!)
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/frequencia_aluno/form.jsf`);
    await openPanel(page);
    await page.evaluate((txt) => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const details = sr.getElementById('ps-freq-import-details');
      if (details) details.open = true;
      sr.getElementById('ps-freq-paste').value = txt;
      sr.getElementById('ps-freq-parse-paste').click();
    }, pastedTsv);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-autosave')));
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const cb = sr.getElementById('ps-freq-autosave');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      const pwd = sr.getElementById('ps-freq-pwd');
      pwd.value = 'ERRADA';
      pwd.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await fetch(`${srv.baseUrl}/__reset`);
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run').click();
    });
    const waitErrDeadline = Date.now() + 15000;
    let errReportText = '';
    while (Date.now() < waitErrDeadline) {
      try {
        const txt = await page.evaluate(() => {
          const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
          return sr?.getElementById('ps-freq-report')?.textContent ?? '';
        });
        if (txt.includes('A senha informada não confere')) {
          errReportText = txt;
          break;
        }
      } catch {
        // aguardando reload pós-POST
      }
      await page.waitForTimeout(150);
    }
    assert.ok(errReportText.includes('A senha informada não confere'), 'Lote com senha errada deve parar no 1º reload exibindo erro do SIGEduc');
    const errMetrics = await (await fetch(`${srv.baseUrl}/__metrics`)).json();
    assert.equal(errMetrics.freqSavedCount, 0, 'Com senha incorreta, nenhuma gravação deve ser contabilizada');

    // 3B. P2.4 & P2.5: Extração em Lote de Todas as Turmas (Portal Docente) + Planilha Consolidada Padrão CETEP
    console.log('[E2E] 3B. Testando Extração em Lote (Ensino Médio 1ª Un. + Técnico 2ª Un.) + CETEP (.xlsx)...');
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await openPanel(page);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const medioSel = sr.getElementById('ps-batch-unit-medio');
      medioSel.value = '1';
      medioSel.dispatchEvent(new Event('change', { bubbles: true }));
      const tecSel = sr.getElementById('ps-batch-unit-tecnico');
      tecSel.value = '2';
      tecSel.dispatchEvent(new Event('change', { bubbles: true }));
      const matCb = sr.getElementById('ps-batch-include-mat');
      matCb.checked = true;
      matCb.dispatchEvent(new Event('change', { bubbles: true }));
      sr.getElementById('ps-batch-start').click();
    });

    await page.waitForFunction(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      const raw = window.sessionStorage.getItem('preenche_sigeduc_batch_extract_v1');
      if (!sr || !raw) return false;
      try {
        const st = JSON.parse(raw);
        return Boolean(sr.getElementById('ps-batch-summary')) && st.phase === 'completed' && st.autoDownloaded === true;
      } catch {
        return false;
      }
    }, null, { timeout: 45000 });

    await page.screenshot({ path: path.join(evidenciasDir, 'extracao_lote_cetep_desktop.png') });

    const loteCetepPath = path.join(evidenciasDir, 'consolidado_cetep_lote.xlsx');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-dl-cetep').click()),
      loteCetepPath
    );

    const loteWb = XLSX.read(fs.readFileSync(loteCetepPath));
    assert.equal(loteWb.SheetNames[0], 'Painel Consolidado');
    assert.equal(loteWb.SheetNames.length, 3);
    assert.ok(loteWb.SheetNames[1].includes('1U'), 'Aba do Ensino Médio deve indicar 1U');
    assert.ok(loteWb.SheetNames[2].includes('2U'), 'Aba do Técnico deve indicar 2U');

    const lotePanel = XLSX.utils.sheet_to_json(loteWb.Sheets['Painel Consolidado'], { header: 1 });
    const subMedio = lotePanel.find((r) => r[0] === 'SUBTOTAL — ENSINO MÉDIO');
    const subTec = lotePanel.find((r) => r[0] === 'SUBTOTAL — TÉCNICO');
    assert.ok(subMedio && subTec);
    assert.equal(subMedio[2], '1ª Unidade');
    assert.equal(subMedio[5], 30);
    assert.equal(subTec[2], '2ª Unidade');
    assert.equal(subTec[5], 35);

    const loteTotal = lotePanel.find((r) => r[0] === 'TOTAL GERAL');
    assert.ok(loteTotal);
    assert.equal(loteTotal[3], 90); // 45 + 45 alunos
    assert.equal(loteTotal[4], 7.25); // média (7.0 + 7.5) / 2 = 7.25
    assert.equal(loteTotal[5], 65); // 30 + 35 aprovados
    assert.equal(loteTotal[6], 15); // 10 + 5 recuperação
    assert.equal(loteTotal[7], 10); // 5 + 5 sem nota

    const t1Rows = XLSX.utils.sheet_to_json(loteWb.Sheets[loteWb.SheetNames[1]], { header: 1 });
    assert.equal(t1Rows[4][1], 'ANA CLARA FERREIRA');
    assert.equal(t1Rows[4][2], '202690010001', 'Matrícula deve ser coletada automaticamente via tela de Frequência');
    assert.ok(t1Rows.some((r) => r[1] === 'MÉDIA DA TURMA'));
    assert.equal(
      loteWb.Sheets['Painel Consolidado']['A6']?.l?.Target,
      `#'${loteWb.SheetNames[1]}'!A1`,
      'Painel Consolidado deve ter hiperlink clicável para a aba da turma'
    );
    assert.equal(
      loteWb.Sheets[loteWb.SheetNames[1]]['A3']?.l?.Target,
      "#'Painel Consolidado'!A1",
      'Aba da turma deve ter hiperlink ← Voltar ao Painel'
    );

    // Também validar download em Aba Única Consolidada
    const singleCetepPath = path.join(userDataDir, 'consolidado_cetep_aba_unica.xlsx');
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const modeSel = sr.getElementById('ps-cetep-mode');
      modeSel.value = 'single_sheet';
      modeSel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-dl-cetep').click()),
      singleCetepPath
    );
    const singleLoteWb = XLSX.read(fs.readFileSync(singleCetepPath));
    assert.deepEqual(singleLoteWb.SheetNames, ['Consolidado CETEP']);
    assert.match(
      singleLoteWb.Sheets['Consolidado CETEP']['A6']?.l?.Target ?? '',
      /^#'Consolidado CETEP'!A\d+$/,
      'Modo aba única deve incluir hiperlink interno para o bloco da turma'
    );

    // Limpar estado batch da sessionStorage antes do teste P0 #1 (Ativa / mais recente + Matrícula)
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-reset').click();
    });

    // 3C. P0 #1: Extração em Lote mantendo "Ativa / mais recente" + Incluir Matrícula
    console.log('[E2E] 3C. Testando P0 #1 (Ativa / mais recente + Incluir Matrícula)...');
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await openPanel(page);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const medioSel = sr.getElementById('ps-batch-unit-medio');
      const tecSel = sr.getElementById('ps-batch-unit-tecnico');
      const matCb = sr.getElementById('ps-batch-include-mat');
      // Garantir que ambos estejam em 'active' (padrão) e marcar puxar matrículas
      medioSel.value = 'active';
      medioSel.dispatchEvent(new Event('change', { bubbles: true }));
      tecSel.value = 'active';
      tecSel.dispatchEvent(new Event('change', { bubbles: true }));
      matCb.checked = true;
      matCb.dispatchEvent(new Event('change', { bubbles: true }));
      sr.getElementById('ps-batch-start').click();
    });

    await page.waitForFunction(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      const raw = window.sessionStorage.getItem('preenche_sigeduc_batch_extract_v1');
      if (!sr || !raw) return false;
      try {
        const st = JSON.parse(raw);
        return Boolean(sr.getElementById('ps-batch-summary')) && st.phase === 'completed' && st.autoDownloaded === true;
      } catch {
        return false;
      }
    }, null, { timeout: 45000 });

    const activeMatPath = path.join(evidenciasDir, 'consolidado_cetep_ativo_mat.xlsx');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-dl-cetep').click()),
      activeMatPath
    );
    const activeMatWb = XLSX.read(fs.readFileSync(activeMatPath));
    const activePanel = XLSX.utils.sheet_to_json(activeMatWb.Sheets['Painel Consolidado'], { header: 1 });
    const activeSubMedio = activePanel.find((r) => r[0] === 'SUBTOTAL — ENSINO MÉDIO');
    const activeSubTec = activePanel.find((r) => r[0] === 'SUBTOTAL — TÉCNICO');
    assert.ok(activeSubMedio && activeSubTec);
    assert.equal(activeSubMedio[2], '3ª Unidade', 'Modo Ativa/mais recente com matrícula deve escolher 3ª Unidade aberta no Médio');
    assert.equal(activeSubTec[2], '2ª Unidade', 'Modo Ativa/mais recente com matrícula deve escolher 2ª Unidade aberta no Técnico (não travar na 1ª aba)');
    const activeTecRows = XLSX.utils.sheet_to_json(activeMatWb.Sheets[activeMatWb.SheetNames[2]], { header: 1 });
    assert.equal(activeTecRows[4][2], '202690010001', 'Matrícula deve acompanhar a unidade correta');

    // Limpar estado batch da sessionStorage e testar P1 #4 (Cards de turma com nomes longos sem estouro/sobreposição)
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-reset').click();
    });

    console.log('[E2E] 3D. Testando P1 #4 (Cards de turma com muitos itens e nomes longos sem sobreposição)...');
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await page.evaluate(() => {
      const tbody = document.querySelector('#formTurmas\\:turmasProfessorTable tbody');
      const baseRow = tbody.querySelector('tr.linhaPar');
      for (let i = 0; i < 6; i++) {
        const clone = baseRow.cloneNode(true);
        const tds = clone.querySelectorAll('td');
        tds[0].textContent = `TURMA-LONGA-${i + 1}-NOTURNO`;
        tds[3].textContent = 'TÉCNICO EM DESENVOLVIMENTO DE SISTEMAS INTEGRADO AO ENSINO MÉDIO PROFISSIONALIZANTE ESTENDIDO';
        tds[6].textContent = `GOVERNANÇA DE TECNOLOGIA DA INFORMAÇÃO, SEGURANÇA CIBERNÉTICA E ARQUITETURA DE SISTEMAS DISTRIBUÍDOS ${i + 1}`;
        tds[7].textContent = String(32 + i);
        const link = clone.querySelector('a[onclick]');
        if (link) link.setAttribute('onclick', `/* 'idTurmaComponente':'99000${i + 1}' */ return true;`);
        tbody.appendChild(clone);
      }
    });
    await openPanel(page);
    const turmaCardsCheck = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const list = sr.getElementById('ps-batch-turma-list');
      const cards = Array.from(sr.querySelectorAll('.ps-turma-card'));
      const cardMetrics = cards.map((card) => {
        const r = card.getBoundingClientRect();
        const info = card.querySelector('.ps-turma-info')?.getBoundingClientRect();
        const sel = card.querySelector('.ps-batch-turma-unit')?.getBoundingClientRect();
        return {
          top: r.top,
          bottom: r.bottom,
          height: r.height,
          infoBottomOverflow: info ? info.bottom - r.bottom : 0,
          selRightOverflow: sel ? sel.right - r.right : 0,
        };
      });
      let maxPairOverlap = 0;
      for (let i = 0; i + 1 < cardMetrics.length; i++) {
        const overlap = cardMetrics[i].bottom - cardMetrics[i + 1].top;
        if (overlap > maxPairOverlap) maxPairOverlap = overlap;
      }
      return {
        count: cards.length,
        listScrollable: list.scrollHeight > list.clientHeight,
        listOverflowX: list.scrollWidth > list.clientWidth + 2,
        maxInfoBottomOverflow: Math.max(...cardMetrics.map((m) => m.infoBottomOverflow)),
        maxSelRightOverflow: Math.max(...cardMetrics.map((m) => m.selRightOverflow)),
        maxPairOverlap,
      };
    });
    assert.equal(turmaCardsCheck.count, 8);
    assert.equal(turmaCardsCheck.listScrollable, true, 'Lista com 8 turmas longas deve ter rolagem interna');
    assert.equal(turmaCardsCheck.listOverflowX, false, 'Cards de turma não devem vazar horizontalmente');
    assert.ok(turmaCardsCheck.maxInfoBottomOverflow <= 1.5, `Texto do card não pode vazar da borda inferior (overflow=${turmaCardsCheck.maxInfoBottomOverflow})`);
    assert.ok(turmaCardsCheck.maxSelRightOverflow <= 1.5, `Seletor de unidade deve caber dentro do card (overflow=${turmaCardsCheck.maxSelRightOverflow})`);
    assert.ok(turmaCardsCheck.maxPairOverlap <= 1, `Cards adjacentes não podem se sobrepor (overlap=${turmaCardsCheck.maxPairOverlap})`);

    // CR-009: rolar a lista interna para exibir integralmente a primeira turma de nome longo e validar visibilidade completa
    const longCardVisible = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      const list = sr?.getElementById('ps-batch-turma-list');
      const cards = Array.from(sr?.querySelectorAll('.ps-turma-card') ?? []);
      list?.scrollIntoView({ block: 'center', behavior: 'instant' });
      cards[2]?.scrollIntoView({ block: 'center', behavior: 'instant' });
      const lr = list.getBoundingClientRect();
      const cr = cards[2].getBoundingClientRect();
      const mr = cards[2].querySelector('.ps-turma-meta')?.getBoundingClientRect();
      return {
        cardTopOk: cr.top >= lr.top - 1,
        cardBottomOk: cr.bottom <= lr.bottom + 1,
        metaInsideCard: mr ? mr.bottom <= cr.bottom + 1 : false,
      };
    });
    assert.equal(longCardVisible.cardTopOk && longCardVisible.cardBottomOk && longCardVisible.metaInsideCard, true, 'CR-009: TURMA-LONGA-1-NOTURNO deve ficar integralmente visível sem corte na lista rolável');

    // CR-005: confirmar que fechar e reabrir o painel libera e restaura a tabela do SIGEduc sem perder estado
    const toggleCheck = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.getElementById('ps-close-btn').click();
      const closedOk = !sr.getElementById('ps-drawer')?.classList.contains('open');
      sr.getElementById('ps-fab-btn').click();
      const reopenedOk =
        Boolean(sr.getElementById('ps-drawer')?.classList.contains('open')) &&
        sr.querySelectorAll('.ps-turma-card').length === 8;
      return { closedOk, reopenedOk };
    });
    assert.equal(toggleCheck.closedOk && toggleCheck.reopenedOk, true, 'CR-005: fechar e reabrir gaveta lateral deve preservar lista de turmas');
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      const list = sr?.getElementById('ps-batch-turma-list');
      const cards = Array.from(sr?.querySelectorAll('.ps-turma-card') ?? []);
      list?.scrollIntoView({ block: 'center', behavior: 'instant' });
      cards[2]?.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    await page.screenshot({ path: path.join(evidenciasDir, 'cards_turmas_longos_desktop.png') });

    // 3E. P0 #2: Extração individual e em lote da aba "Res. Final" (Resultado Final)
    console.log('[E2E] 3E. Testando P0 #2 (Extração individual e em lote da aba Res. Final)...');
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll('#formulario\\:tabViewId .ui-tabs-nav a'));
      const rfLink = links.find((a) => /res\.?\s*final/i.test(a.textContent || ''));
      rfLink?.click();
    });
    await openPanel(page);
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.querySelector('[data-tab="extrair"]').click();
    });
    const singleRfPath = path.join(os.tmpdir(), 'resultado_final_single_e2e.xlsx');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-exp-xlsx').click()),
      singleRfPath
    );
    const singleRfWb = XLSX.read(fs.readFileSync(singleRfPath));
    assert.equal(singleRfWb.SheetNames[0], 'Resultado Final');
    const singleRfRows = XLSX.utils.sheet_to_json(singleRfWb.Sheets['Resultado Final'], { header: 1 });
    assert.deepEqual(singleRfRows[0], [
      'Nome',
      '1ª Un.',
      '2ª Un.',
      '3ª Un.',
      'Média Anual',
      'Rec. Final',
      'Média Final',
      'Total de Faltas',
      '%Frequência Componente',
      'Res. Parcial Componente',
    ]);
    assert.equal(singleRfRows[1][1], '8.0');
    assert.equal(singleRfRows[31][5], '6.5');
    assert.equal(singleRfRows[31][6], '5.3');
    assert.equal(singleRfRows[31][9], 'APROVADO');

    // Extração em Lote configurada para Res. Final nas duas modalidades
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await openPanel(page);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const resetBtn = sr.getElementById('ps-batch-reset');
      if (resetBtn) resetBtn.click();
    });
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const medioSel = sr.getElementById('ps-batch-unit-medio');
      const tecSel = sr.getElementById('ps-batch-unit-tecnico');
      const matCb = sr.getElementById('ps-batch-include-mat');
      medioSel.value = 'final';
      medioSel.dispatchEvent(new Event('change', { bubbles: true }));
      tecSel.value = 'final';
      tecSel.dispatchEvent(new Event('change', { bubbles: true }));
      if (matCb.checked) {
        matCb.checked = false;
        matCb.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sr.getElementById('ps-batch-start').click();
    });

    await page.waitForFunction(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      const raw = window.sessionStorage.getItem('preenche_sigeduc_batch_extract_v1');
      if (!sr || !raw) return false;
      try {
        const st = JSON.parse(raw);
        return Boolean(sr.getElementById('ps-batch-summary')) && st.phase === 'completed' && st.autoDownloaded === true;
      } catch {
        return false;
      }
    }, null, { timeout: 45000 });

    const batchRfPath = path.join(evidenciasDir, 'consolidado_cetep_res_final.xlsx');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-dl-cetep').click()),
      batchRfPath
    );
    const batchRfWb = XLSX.read(fs.readFileSync(batchRfPath));
    assert.ok(batchRfWb.SheetNames[1].includes('RF'), 'Aba de turma em Res. Final deve conter sufixo RF');
    const batchRfPanel = XLSX.utils.sheet_to_json(batchRfWb.Sheets['Painel Consolidado'], { header: 1 });
    const rfTotalRow = batchRfPanel.find((r) => r[0] === 'TOTAL GERAL');
    assert.ok(rfTotalRow, 'Painel Res. Final deve conter TOTAL GERAL');
    assert.equal(rfTotalRow[5], 70, 'Total geral de aprovados em Res. Final deve ser 70 (35 por turma)');
    assert.equal(rfTotalRow[6], 10, 'Total geral em recuperação em Res. Final deve ser 10 (5 por turma)');

    const rfTurmaSheet = batchRfWb.Sheets[batchRfWb.SheetNames[1]];
    const rfTurmaRows = XLSX.utils.sheet_to_json(rfTurmaSheet, { header: 1 });
    const rfHeaders = rfTurmaRows[3].map((v) => String(v));
    assert.equal(rfHeaders.includes('Avaliação 1 (10.0)'), false, 'Res. Final não deve gerar coluna fallback Avaliação 1 (10.0)');
    assert.equal(rfHeaders.includes('Res. Parcial Componente'), true);
    const ngIdx = rfHeaders.indexOf('Nota Geral');
    assert.equal(rfTurmaRows[39][ngIdx], 4, 'Quando Média Final estiver vazia, Nota Geral deve usar Média Anual (4.0)');

    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-batch-reset').click();
    });

    // 3F. P1 #8: Auditoria em Lote de Pendências Notas × FV (Portal Docente -> Notas -> JSCookMenu -> busca.jsf -> FV)
    console.log('[E2E] 3F. Testando P1 #8 (Auditoria em Lote de Pendências Notas × FV)...');
    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await openPanel(page);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.getElementById('ps-portal-mode-audit').click();
    });
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const medioSel = sr.getElementById('ps-audit-unit-medio');
      const tecSel = sr.getElementById('ps-audit-unit-tecnico');
      medioSel.value = '1'; // 1ª Unidade (fechada/disabled em Notas, mas com checkboxes FV abertos -> 15 em branco, 14 cobertas por FV, 1 pendência real: ENZO/Simulado!)
      medioSel.dispatchEvent(new Event('change', { bubbles: true }));
      tecSel.value = 'all'; // Todas as unidades (1ª Un: 15 em branco cobertas por FV = 0 pend.; 2ª Un: 10 em branco, 6 cobertas por FV, 4 pendências reais)
      tecSel.dispatchEvent(new Event('change', { bubbles: true }));
      sr.getElementById('ps-audit-start').click();
    });

    await page.waitForFunction(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      const raw = window.sessionStorage.getItem('preenche_sigeduc_batch_audit_v1');
      if (!sr || !raw) return false;
      try {
        const st = JSON.parse(raw);
        return Boolean(sr.getElementById('ps-audit-summary')) && st.phase === 'completed';
      } catch {
        return false;
      }
    }, null, { timeout: 45000 });

    const auditDom = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const kpi = (k) => Number(sr.querySelector(`.ps-audit-kpi[data-audit-kpi="${k}"] strong`)?.textContent ?? -1);
      const turmaCards = Array.from(sr.querySelectorAll('.ps-audit-turma')).map((det) => ({
        title: det.querySelector('.ps-audit-turma-title strong')?.textContent?.trim() ?? '',
        pill: det.querySelector('summary .ps-pill')?.textContent?.trim() ?? '',
        open: det.hasAttribute('open'),
        text: det.textContent ?? '',
      }));
      return {
        summaryText: sr.getElementById('ps-audit-summary')?.textContent?.trim() ?? '',
        pendencias: kpi('pendencias'),
        brancoNotas: kpi('branco_notas'),
        cobertasFv: kpi('cobertas_fv'),
        fvNaoMarcados: kpi('fv_nao_marcados'),
        turmaCards,
      };
    });
    assert.equal(auditDom.pendencias, 5, `Deve apontar exatamente 5 pendências reais (1 na 1ª Un fechada do Médio + 4 na 2ª Un do Técnico; obtido: ${auditDom.pendencias})`);
    assert.equal(auditDom.brancoNotas, 40, 'Deve totalizar 40 células sem nota numérica (15 na 1ª Un do Médio + 15 na 1ª Un + 10 na 2ª Un do Técnico)');
    assert.equal(auditDom.cobertasFv, 35, 'Deve totalizar 35 células cobertas por FV (14 + 15 + 6)');
    assert.equal(auditDom.fvNaoMarcados, 5, 'Com ícones [?] para notas lançadas, deve contar exatamente 5 checkboxes FV desmarcados');
    assert.equal(auditDom.turmaCards.length, 2);
    assert.equal(auditDom.turmaCards[0].title, 'TURMA-ANUAL-1A');
    assert.equal(auditDom.turmaCards[0].pill, '1 pendência(s)');
    assert.equal(auditDom.turmaCards[0].open, true);
    assert.ok(auditDom.turmaCards[0].text.includes('ENZO FIGUEIREDO SALLES'));
    assert.ok(auditDom.turmaCards[0].text.includes('Simulado'));
    assert.equal(auditDom.turmaCards[1].title, 'TURMA-SEM-M1');
    assert.equal(auditDom.turmaCards[1].pill, '4 pendência(s)');
    assert.equal(auditDom.turmaCards[1].open, true);
    assert.ok(auditDom.turmaCards[1].text.includes('DÉBORA ANTUNES LEITE'));
    assert.ok(auditDom.turmaCards[1].text.includes('ENZO FIGUEIREDO SALLES'));
    assert.ok(auditDom.turmaCards[1].text.includes('Projeto Final'));
    assert.ok(auditDom.turmaCards[1].text.includes('Prova Semestral'));

    const auditLayoutDesktop = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const body = sr.getElementById('ps-body');
      const cards = Array.from(sr.querySelectorAll('.ps-audit-turma'));
      const maxTitleClip = Math.max(
        ...cards.map((c) => {
          const cr = c.getBoundingClientRect();
          const tr = c.querySelector('.ps-audit-turma-title')?.getBoundingClientRect();
          return tr ? tr.bottom - cr.bottom : 0;
        })
      );
      const pendingRowsCount = sr.querySelectorAll('.ps-audit-pending-wrap tbody tr').length;
      const tableWraps = Array.from(sr.querySelectorAll('.ps-audit-pending-wrap'));
      const tableClipped = tableWraps.some((w) => w.scrollHeight > w.clientHeight + 2);
      return {
        bodyOverflowX: body.scrollWidth > body.clientWidth + 1,
        maxTitleClip,
        pendingRowsCount,
        tableClipped,
      };
    });
    assert.equal(auditLayoutDesktop.bodyOverflowX, false, 'Resumo de auditoria no desktop não pode ter overflow horizontal');
    assert.ok(auditLayoutDesktop.maxTitleClip <= 1, `Título dos cards de auditoria não pode sofrer clipping (clip=${auditLayoutDesktop.maxTitleClip})`);
    assert.equal(auditLayoutDesktop.pendingRowsCount, 5, 'Todas as 5 linhas pendentes devem estar renderizadas nas tabelas');
    assert.equal(auditLayoutDesktop.tableClipped, false, 'As linhas pendentes devem caber sem clipping nas tabelas');

    // Rolar suavemente no desktop para enquadrar as pendências e os botões de exportação + Nova Auditoria
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.getElementById('ps-audit-reset')?.scrollIntoView({ block: 'end', behavior: 'instant' });
    });
    await page.screenshot({ path: path.join(evidenciasDir, 'auditoria_pendencias_desktop.png') });

    const auditXlsxPath = path.join(evidenciasDir, 'auditoria_pendencias_notas_fv.xlsx');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-audit-dl-xlsx').click()),
      auditXlsxPath
    );
    const auditWb = XLSX.read(fs.readFileSync(auditXlsxPath));
    assert.deepEqual(auditWb.SheetNames, ['Resumo Pendências', 'Detalhamento']);
    const auditResumoRows = XLSX.utils.sheet_to_json(auditWb.Sheets['Resumo Pendências'], { header: 1 });
    const auditTotalRow = auditResumoRows.find((r) => r[0] === 'TOTAL GERAL');
    assert.ok(auditTotalRow, 'Aba Resumo Pendências deve conter TOTAL GERAL');
    assert.equal(auditTotalRow[6], 5);
    assert.equal(auditTotalRow[7], 40);
    assert.equal(auditTotalRow[8], 35);
    const auditDetRows = XLSX.utils.sheet_to_json(auditWb.Sheets['Detalhamento'], { header: 1 });
    assert.equal(auditDetRows.length, 6, 'Detalhamento deve conter cabeçalho + 5 linhas pendentes');
    assert.ok(auditDetRows.some((r) => r[0] === 'TURMA-ANUAL-1A' && r[5] === 'ENZO FIGUEIREDO SALLES' && r[6] === 'Simulado'));
    assert.ok(auditDetRows.some((r) => r[5] === 'DÉBORA ANTUNES LEITE' && r[6] === 'Projeto Final'));
    assert.ok(auditDetRows.some((r) => r[5] === 'ENZO FIGUEIREDO SALLES' && r[6] === 'Prova Semestral'));

    const auditCsvPath = path.join(evidenciasDir, 'auditoria_pendencias_notas_fv.csv');
    await captureDownload(
      page,
      () => page.evaluate(() => document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-audit-dl-csv').click()),
      auditCsvPath
    );
    const auditCsvText = fs.readFileSync(auditCsvPath, 'utf8');
    assert.ok(auditCsvText.includes('DÉBORA ANTUNES LEITE'));
    assert.ok(auditCsvText.includes('ENZO FIGUEIREDO SALLES'));
    assert.ok(auditCsvText.includes('Sem Nota e Sem FV'));

    // Capturar evidência mobile (390x844) do resumo de auditoria sem overflow horizontal nem barra externa
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.getElementById('ps-body').scrollTop = 0;
    });
    const auditMobileLayout = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const body = sr.getElementById('ps-body');
      const card = sr.getElementById('ps-audit-card');
      const resetBtn = sr.getElementById('ps-audit-reset');
      const resetRect = resetBtn?.getBoundingClientRect();
      return {
        bodyOverflowX: body.scrollWidth > body.clientWidth + 1,
        hasOuterVScroll: window.innerWidth - document.documentElement.clientWidth > 0,
        hasOuterHScroll: window.innerHeight - document.documentElement.clientHeight > 0,
        cardVisible: Boolean(card),
        resetVisibleBottom: resetRect ? resetRect.bottom <= window.innerHeight + 1 : false,
      };
    });
    assert.equal(auditMobileLayout.cardVisible, true);
    assert.equal(auditMobileLayout.bodyOverflowX, false, 'Resumo de auditoria no mobile não pode ter overflow horizontal');
    assert.equal(auditMobileLayout.hasOuterVScroll, false, 'Não deve haver barra vertical externa no mobile');
    assert.equal(auditMobileLayout.hasOuterHScroll, false, 'Não deve haver barra horizontal externa no mobile');
    await page.screenshot({ path: path.join(evidenciasDir, 'auditoria_pendencias_mobile.png') });

    // Regressão: após a auditoria concluída já exibida, trocar de página NÃO deve reabrir o painel sozinho
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_realizacoes_avaliacoes_unidade.jsf`);
    await page.waitForSelector('#preenche-sigeduc-host', { state: 'attached' });
    const drawerAfterFvNav = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      return Boolean(sr?.getElementById('ps-drawer')?.classList.contains('open'));
    });
    assert.equal(drawerAfterFvNav, false, 'Painel não deve abrir sozinho ao navegar para FV após auditoria concluída');

    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await page.waitForSelector('#preenche-sigeduc-host', { state: 'attached' });
    const drawerAfterNotasNav = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      return {
        isOpen: Boolean(sr?.getElementById('ps-drawer')?.classList.contains('open')),
        activeTab: sr?.querySelector('.ps-tab.active')?.getAttribute('data-tab') ?? '',
      };
    });
    assert.equal(drawerAfterNotasNav.isOpen, false, 'Painel não deve abrir sozinho ao navegar para Notas após auditoria concluída');
    assert.equal(drawerAfterNotasNav.activeTab, 'notas', 'Aba padrão em Lançar Resultados deve continuar sendo Notas');

    await page.goto(`${srv.baseUrl}/sigeduc/portais/docente/docente.jsf`);
    await page.waitForSelector('#preenche-sigeduc-host', { state: 'attached' });
    const drawerBackPortal = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host')?.shadowRoot;
      return Boolean(sr?.getElementById('ps-drawer')?.classList.contains('open'));
    });
    assert.equal(drawerBackPortal, false, 'Painel não deve reabrir sozinho ao voltar ao Portal Docente após já ter exibido o relatório');

    // Reabrir manualmente no Portal Docente deve preservar o relatório até clicar em Nova Auditoria
    await openPanel(page);
    const hasPreservedSummary = await page.evaluate(() =>
      Boolean(document.getElementById('preenche-sigeduc-host')?.shadowRoot?.getElementById('ps-audit-summary'))
    );
    assert.equal(hasPreservedSummary, true, 'Relatório da auditoria deve continuar disponível ao reabrir o painel manualmente no Portal Docente');

    // Limpar estado da auditoria antes do próximo cenário
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-audit-reset').click();
    });

    // 4. Mobile Android viewport (390x844) verificando responsividade e ausência de overflow horizontal
    console.log('[E2E] 4. Testando Viewport Mobile Android (390x844)...');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await openPanel(page);
    await page.locator('#preenche-sigeduc-host >> #ps-notas-file').setInputFiles(mixedXlsxPath);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-run')));

    const mobileLayout = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const drawer = sr.getElementById('ps-drawer');
      const body = sr.getElementById('ps-body');
      const rect = drawer.getBoundingClientRect();
      return {
        drawerWidth: rect.width,
        viewportWidth: window.innerWidth,
        bodyOverflowX: body.scrollWidth > body.clientWidth + 1,
        hasOuterVScroll: window.innerWidth - document.documentElement.clientWidth > 0,
        hasOuterHScroll: window.innerHeight - document.documentElement.clientHeight > 0,
      };
    });
    assert.ok(mobileLayout.drawerWidth <= 391);
    assert.equal(mobileLayout.bodyOverflowX, false, 'Painel mobile não pode ter overflow horizontal');
    assert.equal(mobileLayout.hasOuterVScroll, false, 'Não deve haver barra vertical externa no mobile');
    assert.equal(mobileLayout.hasOuterHScroll, false, 'Não deve haver barra horizontal externa no mobile');
    await page.screenshot({ path: path.join(evidenciasDir, 'notas_previa_mobile.png') });

    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.querySelector('[data-tab="extrair"]').click();
    });
    const cetepMobileVisible = await page.evaluate(() => {
      const btn = document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-cetep-dl-single');
      const rect = btn.getBoundingClientRect();
      return { bottom: rect.bottom, viewportHeight: window.innerHeight };
    });
    assert.ok(
      cetepMobileVisible.bottom <= cetepMobileVisible.viewportHeight,
      `Botão CETEP no mobile deve caber acima da dobra (${cetepMobileVisible.bottom} <= ${cetepMobileVisible.viewportHeight})`
    );
    await page.screenshot({ path: path.join(evidenciasDir, 'scraping_notas_mobile.png') });

    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/frequencia_aluno/form.jsf`);
    await openPanel(page);
    await page.evaluate((txt) => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.getElementById('ps-freq-paste').value = txt;
      sr.getElementById('ps-freq-parse-paste').click();
    }, pastedTsv);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-freq-run')));
    await page.screenshot({ path: path.join(evidenciasDir, 'frequencia_mobile.png') });

    // 5. P2.1 & P2.2: Escala de Fonte (100% -> 112% -> 125%) + Dark Mode persistentes no header (mobile 390x844)
    console.log('[E2E] 5. Testando Escala de Fonte (125%) e Modo Escuro no header (mobile 390x844)...');
    await page.goto(`${srv.baseUrl}/sigeduc/diario_classe/lancar_notas/form_estudantes_notas_avaliacoes_unidade.jsf`);
    await openPanel(page);
    await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      sr.getElementById('ps-font-btn').click(); // 100 -> 112
      sr.getElementById('ps-font-btn').click(); // 112 -> 125
      sr.getElementById('ps-theme-btn').click(); // light -> dark
    });
    const prefsApplied = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const drawer = sr.getElementById('ps-drawer');
      return {
        isDark: drawer.classList.contains('ps-dark'),
        is125: drawer.classList.contains('ps-scale-125'),
        lsTheme: window.localStorage.getItem('preenche_sigeduc_theme'),
        lsScale: window.localStorage.getItem('preenche_sigeduc_font_scale'),
      };
    });
    assert.equal(prefsApplied.isDark, true);
    assert.equal(prefsApplied.is125, true);
    assert.equal(prefsApplied.lsTheme, 'dark');
    assert.equal(prefsApplied.lsScale, '125');

    // Recarregar para confirmar persistência + carregar planilha com tema escuro + 125% sem overflow
    await page.reload();
    await openPanel(page);
    await page.locator('#preenche-sigeduc-host >> #ps-notas-file').setInputFiles(mixedXlsxPath);
    await page.waitForFunction(() => Boolean(document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-notas-run')));
    const darkMobileLayout = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const drawer = sr.getElementById('ps-drawer');
      const body = sr.getElementById('ps-body');
      return {
        isDark: drawer.classList.contains('ps-dark'),
        is125: drawer.classList.contains('ps-scale-125'),
        bodyOverflowX: body.scrollWidth > body.clientWidth + 1,
        hasOuterVScroll: window.innerWidth - document.documentElement.clientWidth > 0,
        hasOuterHScroll: window.innerHeight - document.documentElement.clientHeight > 0,
      };
    });
    assert.equal(darkMobileLayout.isDark, true);
    assert.equal(darkMobileLayout.is125, true);
    assert.equal(darkMobileLayout.bodyOverflowX, false);
    assert.equal(darkMobileLayout.hasOuterVScroll, false);
    assert.equal(darkMobileLayout.hasOuterHScroll, false);
    await page.screenshot({ path: path.join(evidenciasDir, 'notas_dark_mode_mobile.png') });

    // 5B. P2 #8: Botão Sobre / Aviso Legal e Privacidade no cabeçalho (mobile 390x844 com 125% + Dark Mode)
    console.log('[E2E] 5B. Testando P2 #8 (Seção Sobre / Aviso Legal e Privacidade no mobile 390x844)...');
    const headerButtonsCheck = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const ids = ['ps-about-btn', 'ps-font-btn', 'ps-theme-btn', 'ps-close-btn'];
      const rects = ids.map((id) => {
        const el = sr.getElementById(id);
        const r = el.getBoundingClientRect();
        return { id, left: r.left, right: r.right, width: r.width, height: r.height };
      });
      let maxOverlap = 0;
      for (let i = 0; i + 1 < rects.length; i++) {
        const ov = rects[i].right - rects[i + 1].left;
        if (ov > maxOverlap) maxOverlap = ov;
      }
      return {
        rects,
        minW: Math.min(...rects.map((r) => r.width)),
        minH: Math.min(...rects.map((r) => r.height)),
        maxRight: Math.max(...rects.map((r) => r.right)),
        viewportWidth: window.innerWidth,
        maxOverlap,
      };
    });
    assert.ok(headerButtonsCheck.minW >= 43.5 && headerButtonsCheck.minH >= 43.5, 'Botões do cabeçalho mobile devem manter alvo >= 44x44 px');
    assert.ok(headerButtonsCheck.maxRight <= headerButtonsCheck.viewportWidth + 1, 'Botões do cabeçalho não podem estourar viewport 390px');
    assert.ok(headerButtonsCheck.maxOverlap <= 1, 'Botões do cabeçalho não podem se sobrepor');

    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-about-btn').click();
    });
    const aboutCheck = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      const view = sr.getElementById('ps-about-view');
      const body = sr.getElementById('ps-body');
      const links = Array.from(view?.querySelectorAll('a.ps-about-link') ?? []).map((a) => a.getAttribute('href'));
      return {
        hasView: Boolean(view),
        text: view?.textContent ?? '',
        links,
        bodyOverflowX: body.scrollWidth > body.clientWidth + 1,
      };
    });
    assert.equal(aboutCheck.hasView, true, 'Tela Sobre deve abrir ao clicar no botão i');
    assert.equal(aboutCheck.bodyOverflowX, false, 'Tela Sobre não pode gerar overflow horizontal no mobile');
    assert.match(aboutCheck.text, /SEC-BA/);
    assert.match(aboutCheck.text, /100% local/i);
    assert.match(aboutCheck.text, /responsabilidade exclusiva do docente/i);
    assert.match(aboutCheck.text, /v\d+\.\d+\.\d+/);
    assert.equal(aboutCheck.links.includes('https://devmagary.github.io/preenchesigeduc/privacidade.html'), true);
    assert.equal(aboutCheck.links.includes('https://github.com/devmagary/preenchesigeduc'), true);
    assert.equal(aboutCheck.links.includes('https://is.gd/sigeduc'), true);
    await page.screenshot({ path: path.join(evidenciasDir, 'sobre_privacidade_mobile.png') });

    // Confirmar que Voltar fecha Sobre e preserva o estado da aba Notas
    await page.evaluate(() => {
      document.getElementById('preenche-sigeduc-host').shadowRoot.getElementById('ps-about-back').click();
    });
    const backRestored = await page.evaluate(() => {
      const sr = document.getElementById('preenche-sigeduc-host').shadowRoot;
      return !sr.getElementById('ps-about-view') && Boolean(sr.getElementById('ps-notas-run'));
    });
    assert.equal(backRestored, true, 'Botão Voltar da tela Sobre deve restaurar a aba Notas com planilha carregada');

    console.log('[E2E] Todos os cenários E2E passaram com sucesso!');
  } finally {
    if (context) await context.close();
    await srv.close();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // ignore transient Windows file lock on temp profile cleanup
    }
  }
}

await runTests();
