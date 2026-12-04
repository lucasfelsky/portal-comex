// Conferência no tablet de toque (Galaxy Tab A8): harness de capturas e das asserções de layout em 800x1280 (retrato) e 1280x800
// (paisagem), mais a regressão do celular (375x812) e do computador (1440x900, sem toque). Dados 100% inventados (seed do
// mock v5 de conferencia-item.shared.mjs); nenhum dado real.
//
// So roda com CONF_SHOTS=1 E CONF_FATIA=tablet (o job `e2e` do CI nao define as variaveis, entao tudo abaixo e `skip`).
//   CONF_AUTH_HOST / CONF_FIRESTORE_HOST  (opcionais) hosts dos emuladores quando as portas padrao ja estao em uso
// Comando (PowerShell, um por linha, na raiz; precisa de JDK 21 como o `npm run test:e2e`):
//   $env:CONF_SHOTS='1'
//   $env:CONF_FATIA='tablet'
//   node scripts/with-jdk.mjs node node_modules/firebase-tools/lib/bin/firebase.js emulators:exec --only auth,firestore,storage --project demo-sqcomex "npx playwright test conferencia-tablet"
//
// Saida (fora do git): .agent-tmp/conf-tablet-shots/<largura>x<altura>-<claro|escuro>-<estado>.png
// Contexto proprio por tamanho: o `newContext` compartilhado nao liga toque nem `isMobile`, entao `pointer: coarse` nao casaria.
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import {
  E2E_USERS,
  EMPTY_CONFERENCE,
  FCL,
  LOGISTICA,
  MANY,
  SESSIONS,
  THEMES,
  captureSession,
  openConference,
  openItemRow,
  openPage,
  putDoc,
  seedBase,
  waitConferenceReady,
} from './conferencia-item.shared.mjs'

const FATIA = String(process.env.CONF_FATIA ?? '').toLowerCase()
test.skip(!process.env.CONF_SHOTS || FATIA !== 'tablet', 'defina CONF_SHOTS=1 e CONF_FATIA=tablet para gerar as capturas do tablet')

const OUT_DIR = path.resolve(process.cwd(), '.agent-tmp', 'conf-tablet-shots')
const PORTRAIT = { width: 800, height: 1280 }
const LANDSCAPE = { width: 1280, height: 800 }
const PHONE = { width: 375, height: 812 }
const DESKTOP_SIZE = { width: 1440, height: 900 }
const TABLETS = [PORTRAIT, LANDSCAPE]
const THEME_LABEL = { light: 'claro', dark: 'escuro' }
// PNG de 1x1 gerado em memoria (foto sintetica do teste do visualizador).
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const NOTICE_TEXT = 'A aba Conferência é para celular e tablet.'
const FINDINGS = []

// Testes independentes (um achado nao derruba os demais): o seed e idempotente e roda de novo se o worker reiniciar.
test.describe.configure({ mode: 'default' })

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000) // o Vite compila a página na primeira abertura (dois logins)
  fs.mkdirSync(OUT_DIR, { recursive: true })
  await seedBase()
  for (const id of [FCL, MANY]) await putDoc(`processes/${id}/cargoReport/conference`, EMPTY_CONFERENCE)
  SESSIONS.logistica = await captureSession(browser, LOGISTICA)
  SESSIONS.admin = await captureSession(browser, E2E_USERS.admin)
})

test.afterAll(() => {
  if (FINDINGS.length === 0) return
  console.log(`\nACHADOS (verificação, sem correção neste plano):\n${FINDINGS.map((item) => `- ${item}`).join('\n')}`)
})

// ---------- infraestrutura ----------

async function makeContext(browser, size, theme, who = 'logistica') {
  const touch = size !== DESKTOP_SIZE
  const context = await browser.newContext({
    viewport: size,
    storageState: SESSIONS[who],
    timezoneId: 'America/Sao_Paulo',
    locale: 'pt-BR',
    reducedMotion: 'reduce',
    ...(touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: size === PHONE ? 3 : 1.5 } : { deviceScaleFactor: 1 }),
  })
  await context.addInitScript((value) => {
    try {
      window.localStorage.setItem('pc-theme', value)
    } catch {
      /* ignora */
    }
  }, theme)
  return context
}

async function withPage(browser, size, theme, run, who = 'logistica') {
  const context = await makeContext(browser, size, theme, who)
  try {
    const page = await openPage(context)
    page.setDefaultTimeout(15_000) // um seletor errado falha em segundos, não consome o tempo do teste
    await run(page)
  } finally {
    await context.close()
  }
}

async function shot(page, state, theme) {
  const size = page.viewportSize()
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT_DIR, `${size.width}x${size.height}-${THEME_LABEL[theme]}-${state}.png`), animations: 'disabled' })
}

// Sem toque emulado a captura nao vale: o spec falha com mensagem clara.
async function expectCoarse(page) {
  const coarse = await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)
  expect(coarse, 'emulação inválida: (pointer: coarse) não casou; as capturas de tablet não valem').toBe(true)
}

async function expectNoHorizontalScroll(page, label) {
  const sizes = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
  expect(sizes.scroll, `${label}: rolagem horizontal do documento`).toBeLessThanOrEqual(sizes.inner)
}

// Todo button/input visível em .ccf-page e .ccf-actionbar com caixa >= 48x48. Exceção explícita: o "limpar" da busca (44x44).
async function expectTargets(page, label) {
  const bad = await page.evaluate(() => {
    const visible = (node) => {
      const rect = node.getBoundingClientRect()
      const style = getComputedStyle(node)
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    }
    const nodes = [...document.querySelectorAll('.ccf-page, .ccf-actionbar')].flatMap((root) => [...root.querySelectorAll('button, input')])
    return nodes
      .filter(visible)
      .filter((node) => !node.classList.contains('ccf-sbar__x')) // exceção: "limpar" da busca fica em 44 px
      .filter((node) => !node.closest('.ccf-pal__num') && !node.closest('.ccf-cnum')) // o contador mede a célula
      .map((node) => {
        const target = node.matches('input[type="checkbox"], input[type="radio"]') ? (node.closest('label') ?? node) : node
        const rect = target.getBoundingClientRect()
        return { text: (node.getAttribute('aria-label') || node.textContent || node.className).trim().slice(0, 40), w: Math.round(rect.width), h: Math.round(rect.height) }
      })
      .filter((item) => item.w < 48 || item.h < 48)
  })
  expect(bad, `${label}: alvos menores que 48x48`).toEqual([])
}

// A barra de ações inteira dentro da janela e nada (sidebar) cobrindo o centro de cada botão dela.
async function expectActionbarClear(page, label) {
  const bar = page.locator('.ccf-actionbar')
  await expect(bar, `${label}: barra de ações`).toBeVisible()
  const result = await page.evaluate(() => {
    const barNode = document.querySelector('.ccf-actionbar')
    const rect = barNode.getBoundingClientRect()
    const buttons = [...barNode.querySelectorAll('button')].map((button) => {
      const box = button.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return { text: button.textContent.trim().slice(0, 30), own: hit === button || button.contains(hit) }
    })
    const sidebar = document.querySelector('.sidebar')
    const sidebarRight = sidebar && sidebar.getBoundingClientRect().width > 0 ? sidebar.getBoundingClientRect().right : null
    return { left: rect.left, right: rect.right, bottom: rect.bottom, innerWidth: window.innerWidth, innerHeight: window.innerHeight, sidebarRight, buttons }
  })
  expect(result.left, `${label}: barra dentro da janela (esquerda)`).toBeGreaterThanOrEqual(0)
  expect(result.right, `${label}: barra dentro da janela (direita)`).toBeLessThanOrEqual(result.innerWidth + 0.5)
  expect(result.bottom, `${label}: barra inteira dentro de innerHeight`).toBeLessThanOrEqual(result.innerHeight + 0.5)
  expect(result.buttons.length, `${label}: a barra tem botões`).toBeGreaterThan(0)
  // Paisagem larga: a barra começa exatamente onde a sidebar fixa termina (sem cobrir e sem folga).
  if (result.innerWidth >= 1041 && result.sidebarRight !== null) {
    expect(result.left, `${label}: barra começa na borda da sidebar (${result.left}px x ${result.sidebarRight}px)`).toBeGreaterThanOrEqual(result.sidebarRight - 0.5)
    expect(result.left - result.sidebarRight, `${label}: folga entre a sidebar e a barra`).toBeLessThanOrEqual(1)
  }
  for (const button of result.buttons) expect(button.own, `${label}: "${button.text}" coberto por outro elemento`).toBe(true)
}

async function openListEntry(page, index = 0) {
  await page.locator('.ccf-entry').nth(index).click()
  await waitConferenceReady(page)
}

async function waitList(page) {
  await page.goto('/conferencia')
  await expect(page.getByText(/itens conferidos/).first()).toBeVisible({ timeout: 20_000 })
  await page.waitForTimeout(300)
}

async function scrollTo(page, y) {
  await page.evaluate((value) => {
    const main = document.querySelector('.main-content')
    const scroller = getComputedStyle(main).overflowY === 'auto' ? main : document.scrollingElement
    scroller.scrollTop = value
  }, y)
  await page.waitForTimeout(400)
}

// Borda de baixo da barra superior e topo da busca colada: nada de cartão pode aparecer entre as duas.
async function measureSticky(page) {
  return page.evaluate(() => {
    const topbar = document.querySelector('.topbar')
    const wrap = document.querySelector('.ccf-searchwrap')
    const list = document.querySelector('.ccf-split__list')
    const main = document.querySelector('.main-content')
    const scrollerIsMain = getComputedStyle(main).overflowY === 'auto'
    const scroller = scrollerIsMain ? main : document.scrollingElement
    const topbarBottom = topbar.getBoundingClientRect().bottom
    const rect = wrap.getBoundingClientRect()
    // Três pontos DENTRO da largura da busca (no retrato ela vai de borda a borda; na paisagem larga cobre a coluna do detalhe).
    const xs = [rect.left + 4, rect.left + rect.width / 2, rect.right - 4].map((x) => Math.min(Math.max(x, 0), window.innerWidth - 1))
    const screenRect = document.querySelector('.ccf-screen').getBoundingClientRect()
    const owner = (x, y) => document.elementsFromPoint(x, y)[0]
    return {
      scroller: scrollerIsMain ? 'main-content' : 'página',
      scrollTop: scroller.scrollTop,
      max: scroller.scrollHeight - scroller.clientHeight,
      topbarBottom,
      top: rect.top,
      left: rect.left,
      right: rect.right,
      screenLeft: screenRect.left,
      screenRight: screenRect.right,
      innerWidth: window.innerWidth,
      listTop: list ? list.getBoundingClientRect().top : null,
      hitsBelowTopbar: xs.map((x) => Boolean(owner(x, topbarBottom + 1)?.closest('.ccf-searchwrap'))),
      owners: xs.map((x) => owner(x, topbarBottom + 1)?.className ?? null),
    }
  })
}

async function expectStickyBelowTopbar(page, label) {
  await scrollTo(page, 0)
  const first = await measureSticky(page)
  expect(first.max, `${label}: a lista de 16 itens precisa rolar`).toBeGreaterThan(300)
  console.log(`[sticky] ${label}: rolagem em ${first.scroller}; borda de baixo da barra superior = ${first.topbarBottom}px`)
  for (const y of [350, 600, first.max]) {
    await scrollTo(page, y)
    const m = await measureSticky(page)
    const at = `${label} @${y}`
    expect(Math.abs(m.top - m.topbarBottom), `${at}: busca colada a ${m.top}px x barra superior em ${m.topbarBottom}px`).toBeLessThanOrEqual(1)
    expect(m.hitsBelowTopbar, `${at}: o que está logo abaixo da barra superior (${m.owners.join(' | ')})`).toEqual([true, true, true])
    // O fundo opaco cobre a largura do conteúdo (nenhum cartão aparece pelas laterais da busca).
    expect(m.left, `${at}: busca cobre o conteúdo (esquerda)`).toBeLessThanOrEqual(m.screenLeft + 0.5)
    expect(m.right, `${at}: busca cobre o conteúdo (direita)`).toBeGreaterThanOrEqual(m.screenRight - 0.5)
  }
  await scrollTo(page, 0)
}

// ---------- tablet: retrato e paisagem ----------

for (const size of TABLETS) {
  const name = `${size.width}x${size.height}`
  const landscape = size === LANDSCAPE

  for (const theme of THEMES) {
    test(`tablet ${name} (${theme}): lista, processo, item, Recebimento e menu`, async ({ browser }) => {
      test.setTimeout(240_000)
      await withPage(browser, size, theme, async (page) => {
        await waitList(page)
        await expectCoarse(page)
        await expect(page.getByText(NOTICE_TEXT)).toHaveCount(0)
        await expect(page.locator('body')).toHaveClass(/ccf-tablet/)
        await expectNoHorizontalScroll(page, `${name} lista`)
        await expectTargets(page, `${name} lista`)
        await shot(page, 'lista', theme)

        // Processo aberto a partir da lista.
        await openListEntry(page)
        await expectNoHorizontalScroll(page, `${name} processo`)
        await expectTargets(page, `${name} processo`)
        await expectActionbarClear(page, `${name} processo`)
        if (landscape) {
          const boxes = await page.evaluate(() => {
            const list = document.querySelector('.ccf-split__list').getBoundingClientRect()
            const detail = document.querySelector('.ccf-split__detail').getBoundingClientRect()
            return { listRight: list.right, detailLeft: detail.left, listWidth: list.width, detailWidth: detail.width }
          })
          expect(boxes.listWidth, `${name}: lista visível`).toBeGreaterThan(0)
          expect(boxes.detailWidth, `${name}: detalhe visível`).toBeGreaterThan(0)
          expect(boxes.listRight, `${name}: lista | detalhe lado a lado`).toBeLessThanOrEqual(boxes.detailLeft)
        } else {
          await expect(page.locator('.ccf-split__list'), `${name}: lista escondida com processo aberto`).toBeHidden()
          const pageWidth = await page.locator('.ccf-page').evaluate((node) => node.getBoundingClientRect().width)
          expect(pageWidth, `${name}: .ccf-page <= 720`).toBeLessThanOrEqual(720)
        }
        await shot(page, 'processo', theme)

        // Item: tela do item e Recebimento.
        await openItemRow(page, 'BA5012')
        await expectNoHorizontalScroll(page, `${name} item`)
        await expectTargets(page, `${name} item`)
        await expectActionbarClear(page, `${name} item`)
        await shot(page, 'item', theme)
        await page.getByRole('button', { name: 'Voltar aos itens' }).first().click()
        await page.getByRole('tab', { name: 'Recebimento' }).click()
        await page.waitForTimeout(400)
        await expectNoHorizontalScroll(page, `${name} Recebimento`)
        await expectTargets(page, `${name} Recebimento`)
        await expectActionbarClear(page, `${name} Recebimento`)
        await shot(page, 'recebimento', theme)
      })
    })

    test(`tablet ${name} (${theme}): menu lateral com "Conferência"`, async ({ browser }) => {
      await withPage(browser, size, theme, async (page) => {
        await waitList(page)
        if (landscape) {
          await expect(page.locator('nav#primary-navigation').getByRole('link', { name: /Conferência/ })).toBeVisible()
        } else {
          await page.getByRole('button', { name: 'Abrir menu' }).click()
          await expect(page.locator('nav#primary-navigation').getByRole('link', { name: /Conferência/ })).toBeVisible()
        }
        await shot(page, 'menu', theme)
      })
    })
  }

  test(`tablet ${name}: troca de processo pela lista (paisagem) / lista escondida (retrato)`, async ({ browser }) => {
    await withPage(browser, size, 'light', async (page) => {
      await waitList(page)
      await openListEntry(page, 0)
      if (!landscape) {
        await expect(page.locator('.ccf-split__list')).toBeHidden()
        return
      }
      const before = new URL(page.url()).searchParams.get('processo')
      await page.locator('.ccf-entry').nth(1).click()
      await expect.poll(() => new URL(page.url()).searchParams.get('processo')).not.toBe(before)
      await waitConferenceReady(page)
      await expect(page.locator('.ccf-entry[aria-current="true"]')).toHaveCount(1)
    })
  })

  test(`tablet ${name}: busca colada logo abaixo da barra superior`, async ({ browser }) => {
    test.setTimeout(240_000)
    await withPage(browser, size, 'light', async (page) => {
      await openConference(page, MANY)
      await expectSticky(page, `${name}`, landscape)
    })
  })

  test(`tablet ${name}: folha "Pallet parcial" (diálogo centralizado, não é bottom-sheet)`, async ({ browser }) => {
    await withPage(browser, size, 'light', async (page) => {
      await openConference(page, FCL)
      await openItemRow(page, 'BA5012')
      await page.getByRole('button', { name: 'Pallet parcial' }).first().click()
      const dialog = page.getByRole('dialog', { name: 'Pallet parcial' })
      await expect(dialog).toBeVisible()
      await page.waitForTimeout(300)
      const box = await dialog.boundingBox()
      expect(box.width, `${name}: largura da folha`).toBeGreaterThanOrEqual(420)
      expect(box.width, `${name}: largura da folha`).toBeLessThanOrEqual(600)
      expect(box.x, `${name}: folha dentro do viewport (esquerda)`).toBeGreaterThanOrEqual(0)
      expect(box.y, `${name}: folha dentro do viewport (topo)`).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, `${name}: folha dentro do viewport (direita)`).toBeLessThanOrEqual(size.width)
      expect(box.y + box.height, `${name}: folha dentro do viewport (base)`).toBeLessThanOrEqual(size.height)
      await expect(page.locator('.modal__sheet-handle')).toHaveCount(0)
      await shot(page, 'folha-pallet-parcial', 'light')
    })
  })

  test(`tablet ${name}: visualizador de fotos`, async ({ browser }) => {
    await withPage(browser, size, 'light', async (page) => {
      await openConference(page, FCL)
      await openItemRow(page, 'BA5012')
      await page.locator('.ccf-lot').first().locator('summary').click()
      await page.getByLabel(/Arquivos de foto do/).first().setInputFiles({ name: 'demo.png', mimeType: 'image/png', buffer: PNG_1X1 })
      const thumb = page.locator('.ccf-photos__open').first()
      await expect(thumb).toBeVisible({ timeout: 20_000 })
      await thumb.click()
      const viewer = page.getByRole('dialog', { name: 'Foto da avaria' })
      await expect(viewer).toBeVisible()
      await expect(viewer.locator('.cph-viewer__img')).toBeVisible()
      await page.waitForTimeout(300)
      const box = await viewer.boundingBox()
      expect(box.width, `${name}: visualizador cabe na largura`).toBeLessThanOrEqual(size.width)
      expect(box.height, `${name}: visualizador cabe na altura`).toBeLessThanOrEqual(size.height)
      const small = await viewer.evaluate((node) =>
        [...node.querySelectorAll('button')]
          .filter((button) => button.getBoundingClientRect().width > 0)
          .map((button) => ({ text: button.textContent.trim().slice(0, 30), w: Math.round(button.getBoundingClientRect().width), h: Math.round(button.getBoundingClientRect().height) }))
          .filter((item) => item.w < 48 || item.h < 48)
      )
      expect(small, `${name}: botões do visualizador < 48 px`).toEqual([])
      await shot(page, 'visualizador-foto', 'light')
    })
  })
}

// Busca colada: no retrato a página rola (barra superior de 64 px); na paisagem rola o .main-content (barra superior do desktop).
async function expectSticky(page, label, landscape) {
  await expectStickyBelowTopbar(page, label)
  if (landscape) {
    // A lista da esquerda também cola logo abaixo da barra superior.
    await scrollTo(page, 400)
    const m = await measureSticky(page)
    expect(Math.abs(m.listTop - m.topbarBottom), `${label}: lista colada a ${m.listTop}px x barra superior em ${m.topbarBottom}px`).toBeLessThanOrEqual(1)
  }
}

// ---------- rotação ----------

test('rotação no tablet: o digitado e a folha aberta sobrevivem a girar (800x1280 <-> 1280x800)', async ({ browser }) => {
  test.setTimeout(240_000)
  await withPage(browser, PORTRAIT, 'light', async (page) => {
    await openConference(page, FCL)
    await openItemRow(page, 'BA5012')
    await page.getByRole('button', { name: /Adicionar um pallet à contagem do/ }).first().click()
    const counter = page.locator('.ccf-pal__num b').first()
    const typed = (await counter.textContent()).trim()
    expect(typed, 'contador depois do toque em +').not.toBe('0')
    const save = page.getByRole('button', { name: 'Salvar' })
    await expect(save).toBeEnabled()

    await page.setViewportSize(LANDSCAPE)
    await page.waitForTimeout(500)
    await expect(page.locator('.ccf-pal__num b').first()).toHaveText(typed)
    await expect(save).toBeEnabled()
    await expect(page.locator('.ccf-page--wide')).toHaveCount(1)
    await shot(page, 'girado-paisagem', 'light')

    await page.setViewportSize(PORTRAIT)
    await page.waitForTimeout(500)
    await expect(page.locator('.ccf-pal__num b').first()).toHaveText(typed)
    await expect(save).toBeEnabled()
    await expect(page.locator('.ccf-page--wide')).toHaveCount(0)

    // Folha "Pallet parcial" aberta: girar não fecha.
    await page.getByRole('button', { name: 'Pallet parcial' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Pallet parcial' })
    await expect(dialog).toBeVisible()
    await page.setViewportSize(LANDSCAPE)
    await page.waitForTimeout(500)
    await expect(dialog).toBeVisible()
    await page.setViewportSize(PORTRAIT)
    await page.waitForTimeout(500)
    await expect(dialog).toBeVisible()
  })
})

// ---------- celular (regressão) ----------

for (const theme of THEMES) {
  test(`celular 375x812 (${theme}): igual ao de antes (sem classes de tablet)`, async ({ browser }) => {
    test.setTimeout(180_000)
    await withPage(browser, PHONE, theme, async (page) => {
      await waitList(page)
      await expect(page.locator('body')).not.toHaveClass(/ccf-tablet/)
      await expect(page.locator('.ccf-page--tablet')).toHaveCount(0)
      await expect(page.locator('.mobile-bottom-nav')).toBeVisible()
      await expectNoHorizontalScroll(page, '375 lista')
      await shot(page, 'lista', theme)
      await openConference(page, FCL)
      await expect(page.locator('.ccf-actionbar')).toHaveClass(/ccf-actionbar--above-nav/)
      await expectNoHorizontalScroll(page, '375 processo')
      await shot(page, 'processo', theme)
      await openItemRow(page, 'BA5012')
      await expectNoHorizontalScroll(page, '375 item')
      await shot(page, 'item', theme)
    })
  })
}

// ---------- computador sem toque (regressão) ----------

test('computador 1440x900 sem toque: aviso, sem "Conferência" no menu lateral e /processos', async ({ browser }) => {
  test.setTimeout(120_000)
  await withPage(browser, DESKTOP_SIZE, 'light', async (page) => {
    await page.goto('/conferencia')
    await expect(page.getByText(NOTICE_TEXT)).toBeVisible({ timeout: 20_000 })
    await expect(page.getByRole('button', { name: 'Ir para Chegadas' })).toBeVisible()
    await expect(page.locator('nav#primary-navigation').getByRole('link', { name: /Conferência/ })).toHaveCount(0)
    await expect(page.locator('body')).not.toHaveClass(/ccf-tablet/)
    await shot(page, 'conferencia-aviso', 'light')
    await page.goto('/processos')
    await expect(page.locator('.main-content')).toBeVisible({ timeout: 20_000 })
    await page.waitForTimeout(2_000)
    await shot(page, 'processos', 'light')
  })
})

// ---------- verificação (só captura; achado vira follow-up, não correção) ----------

for (const size of TABLETS) {
  test(`verificação ${size.width}x${size.height} com toque: Dashboard, Chegadas e Relatório de Carga`, async ({ browser }) => {
    test.setTimeout(240_000)
    await withPage(
      browser,
      size,
      'light',
      async (page) => {
        const label = `${size.width}x${size.height}`
        const check = async (state) => {
          const sizes = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }))
          if (sizes.scroll > sizes.inner) FINDINGS.push(`${label} ${state}: rolagem horizontal do documento (${sizes.scroll} > ${sizes.inner})`)
          await shot(page, state, 'light')
        }
        await page.goto('/')
        await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible({ timeout: 20_000 })
        await page.waitForTimeout(600)
        await check('verif-dashboard')
        await page.goto('/processos')
        await page.waitForTimeout(1_000)
        await check('verif-chegadas')
        await page.goto(`/processos?processo=${FCL}&aba=documents`)
        await page.waitForTimeout(1_000)
        const open = page.getByRole('button', { name: 'Preencher no Portal' })
        if (await open.isVisible().catch(() => false)) {
          await open.click()
          await expect(page.getByRole('heading', { name: /RELATÓRIO DE CARGA/ })).toBeVisible({ timeout: 15_000 })
          await page.waitForTimeout(600)
        } else {
          FINDINGS.push(`${label}: botão "Preencher no Portal" não apareceu em Documentos (captura mostra o que apareceu)`)
        }
        await check('verif-relatorio-carga')
      },
      'admin'
    )
  })
}
