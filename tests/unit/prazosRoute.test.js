// Ponte para /prazos (C5.5): a constante REAL fica ligada (os testes das abas mockam o valor, então só este prova o padrão).
import { describe, expect, it } from 'vitest'
import { PRAZOS_PAGE_READY, PRAZOS_ROUTE, prazosLinkState } from '../../src/features/controle/prazosRoute'

describe('prazosRoute', () => {
  it('a rota /prazos existe: "Abrir Prazos" fica ligado (PRAZOS_PAGE_READY === true)', () => {
    expect(PRAZOS_PAGE_READY).toBe(true)
    expect(PRAZOS_ROUTE).toBe('/prazos')
  })

  it('o state leva o focusControlId', () => {
    expect(prazosLinkState('proc-1')).toEqual({ focusControlId: 'proc-1' })
  })
})
