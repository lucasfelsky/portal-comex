// Mapeamento puro Next Shipping -> processo. Dados 100% sinteticos (repo publico: nada de embarque real).
import { describe, expect, it } from 'vitest'

import {
  buildProcessPatch,
  buildProposalSignature,
  buildShipmentSnapshot,
  describeChanges,
  normalizeImo,
  resolveShipmentKey,
  toDateKey,
} from '../../functions/src/nextShipping/nextShippingMapping.js'

const SHIPMENT = {
  id: 9001,
  numeroProcesso: 1234,
  produto: 'SIE',
  dsStatus: 'Em trânsito',
  etd: '2099-01-10T00:00:00',
  eta: '2099-02-05T00:00:00',
  rta: '2099-02-06T00:00:00',
  navio: { nome: ' MV  TESTE ', imo: 'IMO 9074729' },
  viagem: '012E',
  getHouse: 'HOUSE-TESTE-1',
  getMaster: 'MASTER-TESTE-1',
  processoTransbordos: [
    { numeroSequencia: 2, dataSaida: '2099-01-30T00:00:00' },
    { numeroSequencia: 1, dataSaida: '2099-01-20T00:00:00' },
  ],
  processoContainerIdentificacao: [{ numeroContainer: 'TEST1234567' }, { numeroContainer: '' }],
  followUpDescriptionLog: [
    { description: 'antigo', date: '2099-01-01T10:00:00' },
    { description: 'mais novo', date: '2099-01-05T10:00:00' },
  ],
  confirmacaoAtracacao: '2099-02-04T08:00:00',
}

describe('toDateKey', () => {
  it('sem fuso pega a data como veio', () => {
    expect(toDateKey('2099-01-10T23:30:00')).toBe('2099-01-10')
    expect(toDateKey('2099-01-10')).toBe('2099-01-10')
  })

  it('com fuso converte para Brasilia (UTC-3), sem toISOString local', () => {
    expect(toDateKey('2099-01-10T02:00:00Z')).toBe('2099-01-09')
    expect(toDateKey('2099-01-10T12:00:00Z')).toBe('2099-01-10')
    expect(toDateKey('2099-01-10T02:00:00+00:00')).toBe('2099-01-09')
  })

  it('invalido ou vazio vira vazio', () => {
    for (const value of ['', null, undefined, 'abc', '2099-13-40', '2099-02-30T00:00:00']) {
      expect(toDateKey(value)).toBe('')
    }
  })
})

describe('normalizeImo', () => {
  it('aceita IMO com digito verificador, mesmo com prefixo', () => {
    expect(normalizeImo('9074729')).toBe('9074729')
    expect(normalizeImo('IMO 9074729')).toBe('9074729')
  })

  it('rejeita tamanho errado e digito verificador errado', () => {
    expect(normalizeImo('9074728')).toBe('')
    expect(normalizeImo('123')).toBe('')
    expect(normalizeImo('')).toBe('')
  })
})

describe('resolveShipmentKey', () => {
  it('maritimo usa house BL e cai para master', () => {
    expect(resolveShipmentKey({ category: 'FCL', houseBl: ' H1 ', masterBl: 'M1' })).toBe('H1')
    expect(resolveShipmentKey({ category: 'LCL', houseBl: '', masterBl: 'M1' })).toBe('M1')
  })

  it('aereo usa HAWB e cai para MAWB', () => {
    expect(resolveShipmentKey({ category: 'AEREO', hawb: 'HA1', mawb: 'MA1', houseBl: 'X' })).toBe('HA1')
    expect(resolveShipmentKey({ category: 'AEREO', hawb: '', mawb: 'MA1' })).toBe('MA1')
  })

  it('sem chave devolve vazio', () => {
    expect(resolveShipmentKey({ category: 'FCL' })).toBe('')
    expect(resolveShipmentKey(null)).toBe('')
  })
})

describe('buildProcessPatch', () => {
  const FCL = { category: 'FCL', etd: '2099-01-01', eta: '2099-02-01', vesselName: 'OUTRO', vesselImo: '', voyage: '', transshipment: false }

  it('a Next vence nas datas e no navio (so campos que diferem)', () => {
    const { patch, changes } = buildProcessPatch(SHIPMENT, FCL)
    expect(patch).toEqual({
      etd: '2099-01-10',
      eta: '2099-02-05',
      etaOriginal: '2099-02-01',
      vesselName: 'MV TESTE',
      vesselImo: '9074729',
      voyage: '012E',
    })
    expect(changes.map((change) => change.field)).toEqual(['etd', 'eta', 'vesselName', 'vesselImo', 'voyage'])
    expect(changes[0]).toEqual({ field: 'etd', from: '2099-01-01', to: '2099-01-10' })
  })

  it('nao grava o que ja e igual', () => {
    const same = { ...FCL, etd: '2099-01-10', eta: '2099-02-05', vesselName: 'MV TESTE', vesselImo: '9074729', voyage: '012E' }
    expect(buildProcessPatch(SHIPMENT, same)).toEqual({ patch: {}, changes: [] })
  })

  it('vazio da Next nunca apaga o dado do Portal', () => {
    const { patch } = buildProcessPatch({ id: 1, etd: '', eta: null, navio: { nome: '', imo: 'zzz' }, viagem: '' }, FCL)
    expect(patch).toEqual({})
  })

  it('transbordo so entra quando o processo ja marca transbordo, usando a menor sequencia com data', () => {
    expect(buildProcessPatch(SHIPMENT, FCL).patch.transshipmentEtd).toBeUndefined()
    const { patch } = buildProcessPatch(SHIPMENT, { ...FCL, transshipment: true })
    expect(patch.transshipmentEtd).toBe('2099-01-20')
  })

  it('aereo so recebe datas (nada de navio/viagem)', () => {
    const { patch } = buildProcessPatch(SHIPMENT, { category: 'AEREO', etd: '', eta: '' })
    expect(patch).toEqual({ etd: '2099-01-10', eta: '2099-02-05' })
  })

  it('guarda o ETA anterior em etaOriginal so quando ainda nao existe', () => {
    expect(buildProcessPatch(SHIPMENT, FCL).patch.etaOriginal).toBe('2099-02-01')
    expect(buildProcessPatch(SHIPMENT, { ...FCL, etaOriginal: '2098-12-01' }).patch.etaOriginal).toBeUndefined()
    expect(buildProcessPatch(SHIPMENT, { ...FCL, eta: '' }).patch.etaOriginal).toBeUndefined()
    expect(buildProcessPatch({ ...SHIPMENT, eta: null }, FCL).patch.etaOriginal).toBeUndefined()
  })

  it('nunca propoe campos fora da lista (berthedAt, containers...)', () => {
    const { patch } = buildProcessPatch(SHIPMENT, FCL)
    const allowed = ['etd', 'eta', 'etaOriginal', 'vesselName', 'vesselImo', 'voyage', 'transshipmentEtd']
    expect(Object.keys(patch).every((field) => allowed.includes(field))).toBe(true)
  })
})

describe('buildShipmentSnapshot', () => {
  it('traz status, ultimo FUP, containers e datas; descarta vazios', () => {
    const snapshot = buildShipmentSnapshot(SHIPMENT)
    expect(snapshot).toMatchObject({
      shipmentId: 9001,
      status: 'Em trânsito',
      vesselName: 'MV TESTE',
      vesselImo: '9074729',
      lastFup: 'mais novo',
      containers: ['TEST1234567'],
    })
    expect(snapshot.dates).toMatchObject({ etd: '2099-01-10', eta: '2099-02-05', rta: '2099-02-06', confirmacaoAtracacao: '2099-02-04' })
    expect(snapshot.dates.rtd).toBeUndefined()
  })

  it('nao carrega contatos, faturas nem dados de cliente', () => {
    const snapshot = buildShipmentSnapshot({ ...SHIPMENT, faturas: [{ numeroFatura: 1 }], processoContato: [{ nome: 'x' }], cliente: { cnpj: '1' } })
    const serialized = JSON.stringify(snapshot)
    expect(serialized).not.toContain('numeroFatura')
    expect(serialized).not.toContain('cnpj')
    expect(serialized).not.toContain('processoContato')
  })

  it('shipment vazio nao quebra', () => {
    expect(buildShipmentSnapshot({})).toMatchObject({ shipmentId: null, containers: [], dates: {}, lastFup: '' })
  })
})

describe('proposta: assinatura e descricao', () => {
  const changes = [
    { field: 'eta', from: '2099-02-01', to: '2099-02-05' },
    { field: 'vesselName', from: '', to: 'MV TESTE' },
  ]

  it('assinatura e estavel (independe da ordem) e muda quando qualquer valor muda', () => {
    const base = buildProposalSignature({}, changes)
    expect(buildProposalSignature({}, [...changes].reverse())).toBe(base)
    expect(buildProposalSignature({}, [{ ...changes[0], to: '2099-02-06' }, changes[1]])).not.toBe(base)
    expect(buildProposalSignature({}, [changes[0]])).not.toBe(base)
  })

  it('assinatura inclui campos extras do patch (etaOriginal)', () => {
    const withExtra = buildProposalSignature({ eta: '2099-02-05', etaOriginal: '2099-02-01' }, [changes[0]])
    const without = buildProposalSignature({ eta: '2099-02-05' }, [changes[0]])
    expect(withExtra).not.toBe(without)
    expect(withExtra).toContain('etaOriginal=2099-02-01')
  })

  it('descreve em pt-BR com datas dd/mm/aaaa e traço para vazio', () => {
    expect(describeChanges(changes)).toEqual(['ETA: 01/02/2099 → 05/02/2099', 'Navio: — → MV TESTE'])
    expect(describeChanges(null)).toEqual([])
  })

  it('rodadas iguais geram a mesma assinatura', () => {
    const process = { id: 'p', category: 'FCL', houseBl: 'H-1', etd: '', eta: '' }
    const first = buildProcessPatch(SHIPMENT, process)
    const second = buildProcessPatch(SHIPMENT, process)
    expect(buildProposalSignature(first.patch, first.changes)).toBe(buildProposalSignature(second.patch, second.changes))
  })
})
