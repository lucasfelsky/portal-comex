// Helper de plural e os textos de contagem do Controle (polimento C7): "1 PO · 1 item", "1 dia", "1 data confirmada em 1 processo".
import { describe, expect, it } from 'vitest'
import { plural, pluralWord } from '../../src/features/controle/plural'

describe('plural', () => {
  it('1 é singular; 0, 2 e maiores são plural', () => {
    expect(plural(1, 'PO', 'POs')).toBe('1 PO')
    expect(plural(0, 'PO', 'POs')).toBe('0 POs')
    expect(plural(2, 'item', 'itens')).toBe('2 itens')
    expect(plural(1, 'item', 'itens')).toBe('1 item')
    expect(plural(1, 'contêiner', 'contêineres')).toBe('1 contêiner')
  })

  it('sem o plural acrescenta "s"; 1,5 e -1 saem no plural', () => {
    expect(plural(2, 'aba')).toBe('2 abas')
    expect(plural(1, 'aba')).toBe('1 aba')
    expect(plural(1.5, 'dia', 'dias')).toBe('1.5 dias')
    expect(plural(-1, 'dia', 'dias')).toBe('-1 dias')
  })

  it('pluralWord devolve só a palavra', () => {
    expect(pluralWord(1, 'vencido', 'vencidos')).toBe('vencido')
    expect(pluralWord(3, 'vencido', 'vencidos')).toBe('vencidos')
    expect(pluralWord(0, 'lavação', 'lavações')).toBe('lavações')
  })
})
