// Modelo do controle (C1): ids, esquema e validacao de cliente. Fixtures sinteticas (repo publico).
import { describe, expect, it } from 'vitest'
import {
  CONTROL_FIELDS,
  CONTROL_KINDS,
  CONTROL_REQUIRED_FIELDS,
  CONTROL_STATUSES,
  buildControlId,
  buildHistoricControlId,
  createEmptyControl,
  buildPrevisionControlId,
  isHistoricControlId,
  isPrevisionControl,
  isPrevisionControlId,
  validateControlDraft,
  validateDraft,
} from '../../src/features/controle/controlModel.js'
import { processCategoryOptions } from '../../src/features/processes/processCategories.js'

const linked = (overrides = {}) => ({
  ...createEmptyControl({ processId: 'proc-abc-1', processRef: 'ACME TESTE 002-26', kind: 'FCL' }),
  ...overrides,
})

describe('constantes do esquema', () => {
  it('tem 26 chaves top-level e 13 obrigatorias, todas contidas nas 26', () => {
    expect(CONTROL_FIELDS).toHaveLength(26)
    expect(new Set(CONTROL_FIELDS).size).toBe(26)
    expect(CONTROL_REQUIRED_FIELDS).toHaveLength(13)
    for (const key of CONTROL_REQUIRED_FIELDS) expect(CONTROL_FIELDS).toContain(key)
  })

  it('kinds sao os mesmos de processCategoryOptions e status sao 4', () => {
    expect([...CONTROL_KINDS].sort()).toEqual([...processCategoryOptions].sort())
    expect(CONTROL_STATUSES).toEqual(['andamento', 'concluido', 'historico', 'previsao'])
  })
})

describe('ids', () => {
  it('buildControlId usa o id do processo', () => {
    expect(buildControlId('proc-abc-1')).toBe('proc-abc-1')
    expect(buildControlId('  proc-1 ')).toBe('proc-1')
    expect(buildControlId('')).toBeNull()
    expect(buildControlId(null)).toBeNull()
  })

  it('buildHistoricControlId gera hist-<slug> compativel com a regex das rules', () => {
    expect(buildHistoricControlId('SYN-001-26')).toBe('hist-syn-001-26')
    expect(buildHistoricControlId('CON SYN 001-26')).toBe('hist-con-syn-001-26')
    expect(buildHistoricControlId('Ação Química #1')).toBe('hist-acao-quimica-1')
    expect(buildHistoricControlId('')).toBeNull()
    expect(buildHistoricControlId('###')).toBeNull()
    const long = buildHistoricControlId('a'.repeat(300))
    expect(long).toMatch(/^hist-[a-z0-9-]{1,120}$/)
    expect(isHistoricControlId(long)).toBe(true)
    expect(isHistoricControlId('proc-1')).toBe(false)
  })
})

describe('Previsão: id, status e item do DBCorp', () => {
  const previsao = (overrides = {}) => ({
    ...createEmptyControl({ processRef: 'CON CN 901-26', kind: 'CONSOLIDADO', sheetName: 'CON CN 901-26', source: 'portal' }),
    status: 'previsao',
    ...overrides,
  })

  it('buildPrevisionControlId gera prev-<slug> compativel com a regex das rules, com o mesmo slug do histórico', () => {
    expect(buildPrevisionControlId('CON CN 901-26')).toBe('prev-con-cn-901-26')
    expect(buildPrevisionControlId('Ação Química #1')).toBe('prev-acao-quimica-1')
    expect(buildPrevisionControlId('')).toBeNull()
    expect(buildPrevisionControlId('###')).toBeNull()
    expect(buildPrevisionControlId(null)).toBeNull()
    const long = buildPrevisionControlId('a'.repeat(300))
    expect(long).toMatch(/^prev-[a-z0-9-]{1,120}$/)
    expect(isPrevisionControlId(long)).toBe(true)
    expect(buildPrevisionControlId('SYN-001-26')?.slice(5)).toBe(buildHistoricControlId('SYN-001-26')?.slice(5))
  })

  it('isPrevisionControlId só aceita o padrão prev-', () => {
    expect(isPrevisionControlId('prev-con-cn-901-26')).toBe(true)
    expect(isPrevisionControlId('prev-ABC')).toBe(false)
    expect(isPrevisionControlId('prev-')).toBe(false)
    expect(isPrevisionControlId('hist-con-cn-901-26')).toBe(false)
    expect(isPrevisionControlId('proc-1')).toBe(false)
    expect(isPrevisionControlId(null)).toBe(false)
  })

  it('isPrevisionControl = status previsao e sem processo', () => {
    expect(isPrevisionControl(previsao())).toBe(true)
    expect(isPrevisionControl({ status: 'previsao', processId: null })).toBe(true)
    expect(isPrevisionControl({ status: 'previsao', processId: 'proc-1' })).toBe(false)
    expect(isPrevisionControl({ status: 'historico', processId: null })).toBe(false)
    expect(isPrevisionControl(null)).toBe(false)
  })

  it('previsão consolidada sem processo é válida', () => {
    expect(validateControlDraft(previsao())).toEqual({ valid: true, errors: [] })
  })

  it('previsão só vale para CONSOLIDADO e nunca com processId', () => {
    for (const kind of ['FCL', 'LCL', 'AEREO']) {
      expect(validateControlDraft(previsao({ kind })).valid, kind).toBe(false)
    }
    expect(validateControlDraft(previsao({ processId: 'proc-1' })).valid).toBe(false)
    expect(validateControlDraft(previsao({ status: 'andamento' })).valid).toBe(false)
  })

  it('histórico continua valendo para qualquer tipo', () => {
    expect(validateControlDraft(previsao({ status: 'historico', kind: 'FCL' })).valid).toBe(true)
  })

  it('item dbcorp com fornecedor (até 80) é válido; fornecedor maior é recusado', () => {
    const item = { id: 'd-1', order: 0, po: 'ALFA SEA 901-26', orderNumber: '9001', description: 'RESINA OMEGA', qtyKg: 1000, supplier: 'ALFA', source: 'dbcorp' }
    expect(validateControlDraft(previsao({ items: [item] })).valid).toBe(true)
    expect(validateControlDraft(previsao({ items: [{ ...item, supplier: 'x'.repeat(80) }] })).valid).toBe(true)
    expect(validateControlDraft(previsao({ items: [{ ...item, supplier: 'x'.repeat(81) }] })).valid).toBe(false)
    expect(validateControlDraft(previsao({ items: [{ ...item, supplier: 5 }] })).valid).toBe(false)
  })
})

describe('createEmptyControl', () => {
  it('vinculado: andamento, origem portal, sem campos de autoria', () => {
    const control = createEmptyControl({ processId: 'p1', processRef: ' ACME SEA 002-26 ', kind: 'LCL' })
    expect(control).toEqual({
      schemaVersion: 1,
      processId: 'p1',
      processRef: 'ACME SEA 002-26',
      status: 'andamento',
      kind: 'LCL',
      items: [],
      source: 'portal',
    })
    expect(validateControlDraft(control).valid).toBe(true)
  })

  it('historico: sem processo, status historico, origem planilha e nome da aba', () => {
    const control = createEmptyControl({ processRef: 'ACME SEA 003-26', sheetName: 'SYN-003-26' })
    expect(control.processId).toBeNull()
    expect(control.status).toBe('historico')
    expect(control.source).toBe('planilha')
    expect(control.sheetName).toBe('SYN-003-26')
    expect(validateControlDraft(control).valid).toBe(true)
  })
})

describe('validateControlDraft', () => {
  it('aceita um controle completo e valido', () => {
    const control = linked({
      incoterm: 'FOB',
      pod: 'ITAPOA',
      dangerousGoods: true,
      ptax: { rate: 5.8, quotedAt: '2026-11-26', source: 'bcb', marginPct: 5 },
      insurance: { mode: 'auto', valueUsd: 12.5 },
      deadlines: { blApproval: { doneAt: '2026-11-20' }, invPck: { notApplicable: true }, notes: 'Obs' },
      items: [
        { id: 'i1', order: 0, po: 'PO-1', sqCode: 'SQ-1', description: 'Item', ncm: '2905.11.00', ipiPct: 5, iiPct: 10, qtyKg: 1000, priceUsd: 2.5 },
      ],
      packingList: [{ id: 'l1', po: 'PO-1', netKg: 900, grossKg: 1000, pkgs: 40, plt: 2, cbm: 3.2 }],
      operationalCosts: [{ key: 'thc', currency: 'USD', value: 100, override: false }],
      notes: 'ok',
    })
    expect(validateControlDraft(control)).toEqual({ valid: true, errors: [] })
  })

  it('rejeita campo desconhecido e ausencia de obrigatorios', () => {
    expect(validateControlDraft({ ...linked(), sobra: 1 }).errors.join(' ')).toMatch(/sobra/)
    const semItems = linked()
    delete semItems.items
    expect(validateControlDraft(semItems).errors.join(' ')).toMatch(/items/)
    expect(validateControlDraft(null).valid).toBe(false)
  })

  it('processId e status precisam ser coerentes (historico <=> sem processo)', () => {
    expect(validateControlDraft(linked({ status: 'historico' })).valid).toBe(false)
    expect(validateControlDraft(linked({ processId: null, status: 'andamento' })).valid).toBe(false)
    expect(validateControlDraft(linked({ processId: null, status: 'historico' })).valid).toBe(true)
    expect(validateControlDraft(linked({ processId: 5 })).valid).toBe(false)
  })

  it('valida processRef, kind, source, incoterm e tamanhos', () => {
    expect(validateControlDraft(linked({ processRef: '' })).valid).toBe(false)
    expect(validateControlDraft(linked({ processRef: 'x'.repeat(121) })).valid).toBe(false)
    expect(validateControlDraft(linked({ kind: 'RODOVIARIO' })).valid).toBe(false)
    expect(validateControlDraft(linked({ source: 'api' })).valid).toBe(false)
    expect(validateControlDraft(linked({ incoterm: 'fob' })).valid).toBe(false)
    expect(validateControlDraft(linked({ pod: 'x'.repeat(61) })).valid).toBe(false)
    expect(validateControlDraft(linked({ notes: 'x'.repeat(2001) })).valid).toBe(false)
    expect(validateControlDraft(linked({ sheetName: 'x'.repeat(41) })).valid).toBe(false)
  })

  it('C5.4b (sem sobrescrita): base, dueDate, overridden e source são recusados em deadlines', () => {
    for (const deadlines of [
      { base: { etd: { date: '2026-12-01', source: 'manual' } } },
      { blApproval: { dueDate: '2026-12-01' } },
      { blApproval: { overridden: true } },
      { blApproval: { source: 'manual' } },
      { blApproval: { doneAt: '2026-11-20', dueDate: '2026-12-01', overridden: true, source: 'planilha' } },
    ]) {
      expect(validateControlDraft(linked({ deadlines })).valid, JSON.stringify(deadlines)).toBe(false)
    }
    expect(validateControlDraft(linked({ deadlines: { blApproval: { doneAt: '2026-11-20', notApplicable: false } } })).valid).toBe(true)
  })

  it('C5.4b: deadlines.notes aceita texto de até 500 caracteres e recusa 501, número e lista', () => {
    expect(validateControlDraft(linked({ deadlines: { notes: 'x'.repeat(500) } })).valid).toBe(true)
    expect(validateControlDraft(linked({ deadlines: { notes: 'x'.repeat(501) } })).valid).toBe(false)
    expect(validateControlDraft(linked({ deadlines: { notes: 5 } })).valid).toBe(false)
    expect(validateControlDraft(linked({ deadlines: { notes: ['a'] } })).valid).toBe(false)
  })

  it('valida os mapas ptax, insurance, deadlines e tariffs', () => {
    expect(validateControlDraft(linked({ ptax: { rate: 5, extra: 1 } })).valid).toBe(false)
    expect(validateControlDraft(linked({ ptax: { source: 'x' } })).valid).toBe(false)
    expect(validateControlDraft(linked({ insurance: { mode: 'tabela' } })).valid).toBe(false)
    expect(validateControlDraft(linked({ insurance: { mode: 'manual', valueUsd: 1, extra: 1 } })).valid).toBe(false)
    expect(validateControlDraft(linked({ insurance: { mode: 'manual', valueUsd: 80 } })).valid).toBe(true)
    expect(validateControlDraft(linked({ deadlines: { outro: {} } })).valid).toBe(false)
    const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`t${i}`, {}]))
    expect(validateControlDraft(linked({ tariffs: many })).valid).toBe(false)
  })

  it('valida os elementos 2..N das listas (as rules nao iteram)', () => {
    const goodItem = { id: 'i1', order: 0, qtyKg: 1, priceUsd: 1 }
    expect(validateControlDraft(linked({ items: [goodItem, { id: 'i2', order: 1, qtyKg: -1 }] })).valid).toBe(false)
    expect(validateControlDraft(linked({ items: [goodItem, { order: 1 }] })).valid).toBe(false)
    expect(validateControlDraft(linked({ items: [goodItem, { id: 'i2', order: 1, ipiPct: 101 }] })).valid).toBe(false)
    expect(validateControlDraft(linked({ items: Array.from({ length: 501 }, (_, i) => ({ id: `i${i}`, order: i })) })).valid).toBe(false)
    expect(validateControlDraft(linked({ packingList: [{ id: 'l1' }, { id: 'l2', netKg: -2 }] })).valid).toBe(false)
    expect(validateControlDraft(linked({ packingList: Array.from({ length: 201 }, (_, i) => ({ id: `l${i}` })) })).valid).toBe(false)
    expect(
      validateControlDraft(linked({ operationalCosts: [{ key: 'a', currency: 'USD' }, { key: 'b', currency: 'EUR' }] })).valid
    ).toBe(false)
    expect(
      validateControlDraft(linked({ operationalCosts: Array.from({ length: 41 }, (_, i) => ({ key: `k${i}`, currency: 'BRL' })) })).valid
    ).toBe(false)
  })
})

// ---- C3: draft.bl*, processItemId, source do item e CONTROL_SYNC_FIELDS ----
import { CONTROL_EDIT_FIELDS, CONTROL_ITEM_MANUAL_FIELDS, CONTROL_ITEM_SOURCES, CONTROL_PRICE_SOURCES, CONTROL_SYNC_FIELDS } from '../../src/features/controle/controlModel.js'

describe('C3: campos novos do modelo', () => {
  it('draft.bl* aceitas (numero >= 0) e negativas ou texto recusadas', () => {
    const ok = linked({ draft: { blGrossKg: 100.5, blNetKg: 90, blPkgs: 5, blCbm: 1.234 } })
    expect(validateControlDraft(ok)).toEqual({ valid: true, errors: [] })
    for (const key of ['blGrossKg', 'blNetKg', 'blPkgs', 'blCbm']) {
      expect(validateControlDraft(linked({ draft: { [key]: -1 } })).valid, key).toBe(false)
      expect(validateControlDraft(linked({ draft: { [key]: '10' } })).valid, key).toBe(false)
    }
  })

  it('processItemId opcional (ate 128) e source do item dentro da lista', () => {
    const item = { id: 'c-1', order: 0, qtyKg: 1, source: 'chegadas', processItemId: 'abc' }
    expect(validateControlDraft(linked({ items: [item] })).valid).toBe(true)
    expect(validateControlDraft(linked({ items: [{ ...item, processItemId: 'x'.repeat(129) }] })).valid).toBe(false)
    expect(validateControlDraft(linked({ items: [{ ...item, source: 'fup' }] })).valid).toBe(false)
    expect(CONTROL_ITEM_SOURCES).toEqual(['planilha', 'chegadas', 'manual', 'dbcorp'])
  })

  it('item de Chegadas sem preco, NCM, II e IPI e valido', () => {
    expect(validateControlDraft(linked({ items: [{ id: 'c-1', order: 0, qtyKg: 10, po: 'PO-1', description: 'PROD A', source: 'chegadas' }] })).valid).toBe(true)
  })

  it('CONTROL_SYNC_FIELDS sao chaves top-level do controle', () => {
    for (const key of CONTROL_SYNC_FIELDS) expect(CONTROL_FIELDS).toContain(key)
    expect(CONTROL_SYNC_FIELDS).toEqual(expect.arrayContaining(['draft', 'items', 'packingList', 'tariffs', 'incoterm', 'pod']))
  })
})

describe('C3b: edição de valores', () => {
  it('item manual é válido e origem desconhecida continua inválida', () => {
    const item = { id: 'm-1', order: 0, source: 'manual', description: 'PROD M', qtyKg: 500, priceUsd: 4 }
    expect(validateControlDraft(linked({ items: [item] })).valid).toBe(true)
    expect(validateControlDraft(linked({ items: [{ ...item, source: 'digitado' }] })).valid).toBe(false)
  })

  it('seguro negociado exige valueUsd finito e maior ou igual a zero', () => {
    expect(validateControlDraft(linked({ insurance: { mode: 'manual' } })).valid).toBe(false)
    expect(validateControlDraft(linked({ insurance: { mode: 'manual', valueUsd: -1 } })).valid).toBe(false)
    expect(validateControlDraft(linked({ insurance: { mode: 'manual', valueUsd: Number.NaN } })).valid).toBe(false)
    expect(validateControlDraft(linked({ insurance: { mode: 'manual', valueUsd: 0 } })).valid).toBe(true)
    expect(validateControlDraft(linked({ insurance: { mode: 'manual', valueUsd: 40 } })).valid).toBe(true)
    expect(validateControlDraft(linked({ insurance: { mode: 'auto' } })).valid).toBe(true)
  })

  it('CONTROL_EDIT_FIELDS são chaves top-level do controle e não incluem autoria nem packingList', () => {
    expect(CONTROL_EDIT_FIELDS).toEqual(['items', 'draft', 'operationalCosts', 'insurance', 'tariffs'])
    for (const key of CONTROL_EDIT_FIELDS) expect(CONTROL_FIELDS).toContain(key)
    expect(CONTROL_EDIT_FIELDS).not.toContain('packingList')
  })
})

describe('C4: priceSource do item', () => {
  const item = { id: 'c-1', order: 0, source: 'chegadas', qtyKg: 10, priceUsd: 2 }

  it('aceita planilha, fup e manual; chave ausente continua válida', () => {
    expect(CONTROL_PRICE_SOURCES).toEqual(['planilha', 'fup', 'manual'])
    for (const priceSource of CONTROL_PRICE_SOURCES) {
      expect(validateControlDraft(linked({ items: [{ ...item, priceSource }] })).valid, priceSource).toBe(true)
    }
    expect(validateControlDraft(linked({ items: [item] })).valid).toBe(true)
    expect(validateControlDraft(linked({ items: [{ ...item, priceSource: null }] })).valid).toBe(true)
  })

  it('origem desconhecida é inválida e priceSource NÃO é chave top-level', () => {
    expect(validateControlDraft(linked({ items: [{ ...item, priceSource: 'dbcorp' }] })).valid).toBe(false)
    expect(validateControlDraft(linked({ priceSource: 'fup' })).valid).toBe(false)
    expect(CONTROL_FIELDS).not.toContain('priceSource')
  })
})

describe('C7: draft.blConfirmedAt e o registro automático em validateDraft/validateDeadlines', () => {
  it('blConfirmedAt aceita data AAAA-MM-DD e recusa outro formato', () => {
    expect(validateDraft({ blConfirmedAt: '2026-11-20' }).valid).toBe(true)
    expect(validateDraft({ blConfirmedAt: '20/11/2026' }).valid).toBe(false)
    expect(validateDraft({ blConfirmedAt: 20261120 }).valid).toBe(false)
  })

  it('o controle com blConfirmedAt e prazos automáticos continua válido de ponta a ponta', () => {
    const control = linked({
      draft: { etd: '2026-12-10', blConfirmedAt: '2026-11-20' },
      deadlines: { blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } }, invPck: { autoDismissed: true } },
    })
    expect(validateControlDraft(control).valid).toBe(true)
  })
})

describe('G1: manualFields do item (campo de origem digitado à mão)', () => {
  const item = { id: 'c-1', order: 0, source: 'chegadas', processItemId: 'pi-1', po: 'PO-SYN-1', description: 'Item A', qtyKg: 10 }
  const check = (manualFields) => validateControlDraft(linked({ items: [{ ...item, manualFields }] }))

  it('CONTROL_ITEM_MANUAL_FIELDS são os 4 campos de origem editáveis, na ordem do modelo', () => {
    expect(CONTROL_ITEM_MANUAL_FIELDS).toEqual(['po', 'sqCode', 'description', 'qtyKg'])
  })

  it('chave ausente, null e lista válida (de 1 a 4 campos) são aceitas', () => {
    expect(validateControlDraft(linked({ items: [item] })).valid).toBe(true)
    expect(check(null).valid).toBe(true)
    expect(check(['qtyKg']).valid).toBe(true)
    expect(check(['po', 'sqCode', 'description', 'qtyKg']).valid).toBe(true)
    expect(check([]).valid).toBe(true)
  })

  it('campo desconhecido, repetido, mais de 4 e valor que não é lista são recusados com a mensagem do campo', () => {
    for (const bad of [['priceUsd'], ['qtyKg', 'qtyKg'], ['po', 'sqCode', 'description', 'qtyKg', 'po'], 'qtyKg', { 0: 'po' }, [1], [null], true]) {
      expect(check(bad), JSON.stringify(bad)).toEqual({ valid: false, errors: ['items[0]: manualFields inválido.'] })
    }
  })

  it('o campo fica dentro do elemento do item: não vira chave do controle', () => {
    expect(CONTROL_FIELDS).not.toContain('manualFields')
    expect(validateControlDraft(linked({ manualFields: ['po'] })).valid).toBe(false)
  })
})
