// Testes REAIS das firestore.rules da aba Controle (C1): `controlTariffs` e `controls`, so admin.
// Mesmo setup de rules.emulator.test.js (@firebase/rules-unit-testing contra o emulador Firestore).
// Como rodar (precisa de JDK 11+): npm run test:rules (o nome contem "emulator").
// Sem FIRESTORE_EMULATOR_HOST o describe inteiro e' pulado, e `npm test` continua verde sem Java.
// Fixtures sinteticas: nenhum dado real (repo publico).

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, runTransaction, serverTimestamp, setDoc, Timestamp, where, writeBatch } from 'firebase/firestore'

// A transação do vínculo roda com a função REAL do repositório (`linkPrevisionToProcess`) contra as rules: o repositório lê
// `firebase/firestore/lite` e `lib/firebase`, aqui trocados pelo SDK completo (mesma API) e pelo Firestore autenticado do emulador.
const live = vi.hoisted(() => ({ db: null, uid: null }))
vi.mock('../../src/lib/firebase', () => ({
  isFirebaseConfigured: true,
  get firestore() {
    return live.db
  },
  auth: {
    get currentUser() {
      return live.uid ? { uid: live.uid } : null
    },
  },
}))
vi.mock('firebase/firestore/lite', async () => import('firebase/firestore'))
vi.mock('../../src/services/auditRepository', () => ({ createAuditEvent: async () => {} }))
vi.mock('../../src/services/exchangeRatesRepository', () => ({ getDailyPtaxRates: async () => ({}) }))

import { buildLinkedFromPrevision } from '../../src/features/controle/controlLink'
import { CONTROL_ALREADY_EXISTS_CODE, CONTROL_REVISION_CONFLICT_CODE, linkPrevisionToProcess } from '../../src/services/controlsRepository'

const HERE = dirname(fileURLToPath(import.meta.url))
const RULES_PATH = join(HERE, '..', '..', 'firestore.rules')

const EMULATOR_UP = Boolean(process.env.FIRESTORE_EMULATOR_HOST)
const describeEmulator = EMULATOR_UP ? describe : describe.skip

const ADMIN_UID = 'admin-1'

// Valores SINTETICOS (repo publico): nenhum valor comercial real de tarifa.
const NVT_VALUES = {
  storagePctCif: 1.5,
  minimumBrl: 101,
  storageInsurancePctCif: 1.5,
  storageInsuranceMinBrl: 102,
  primaryZoneBrl: 103,
  adminFeePerHblBrl: 104,
  weighingInOutPerHblBrl: 105,
  lclLoadingPerHblBrl: 106,
  emptyReturnWashPerHblBrl: 107,
  pickingPerPalletBrl: 108,
  washingPerHblBrl: 109,
  imoFactor: 2,
}

const ITAPOA_VALUES = { storagePctCif: 1.5, minimumBrl: 101, containerPickupBrl: 102, weighingBrl: 103 }

// Tarifa valida (itapoa_2026-07-01). `overrides` sobrescreve qualquer chave.
const tariffDoc = (overrides = {}) => ({
  schemaVersion: 1,
  revision: 1,
  table: 'itapoa',
  validFrom: '2026-07-01',
  values: { ...ITAPOA_VALUES },
  updatedAt: serverTimestamp(),
  updatedById: ADMIN_UID,
  updatedByName: 'Admin',
  ...overrides,
})

// Controle vinculado valido (id = processId). Sintetico.
const controlDoc = (overrides = {}) => ({
  schemaVersion: 1,
  revision: 1,
  processId: 'proc-1',
  processRef: 'ACME TESTE 002-26',
  status: 'andamento',
  kind: 'FCL',
  items: [],
  source: 'portal',
  createdAt: serverTimestamp(),
  createdById: ADMIN_UID,
  updatedAt: serverTimestamp(),
  updatedById: ADMIN_UID,
  updatedByName: 'Admin',
  ...overrides,
})

// Preco do FUP valido (id ped-<pedido>). Sintetico: PEDIDO 9000-9999, PO e nomes gregos, valores redondos.
const FUP_LINE = {
  po: 'ALFA SEA 901-26',
  sqCode: 'SQ-0001',
  name: 'RESINA OMEGA',
  itemId: 'ITEM-1',
  poDate: '2026-01-01',
  ncm: '29161290',
  ipiPct: 5,
  iiPct: 10,
  currency: 'USD',
  priceFob: 2.5,
  priceCfr: null,
  ptaxDi: 5.1,
  rowNumber: 2,
}
const fupDoc = (overrides = {}) => ({
  schemaVersion: 1,
  revision: 1,
  pedido: '9001',
  lines: [{ ...FUP_LINE }],
  importId: 'ABCDEFGHIJ0123456789',
  fileName: 'fup-sintetico.xlsx',
  importedAt: serverTimestamp(),
  importedById: ADMIN_UID,
  importedByName: 'Admin',
  ...overrides,
})

// Lavagem de conteiner valida (C5). Sintetico: conteiner ALFU9000001, processo "TESTE FCL 001-26", valores redondos.
// Por padrao e' manual (id man-<20>); `autoWash` e `histWash` trazem os outros 2 tipos de id.
const MAN_ID = 'man-ABCDEFGHIJ0123456789'
const AUTO_ID = 'proc-1__ALFU9000001'
const HIST_ID = 'hist-alfu9000001-20260105'
const washDoc = (overrides = {}) => ({
  schemaVersion: 1,
  revision: 1,
  origin: 'manual',
  processRef: 'TESTE FCL 001-26',
  unit: 'ALFU9000001',
  status: 'devolucao-pendente',
  createdAt: serverTimestamp(),
  createdById: ADMIN_UID,
  updatedAt: serverTimestamp(),
  updatedById: ADMIN_UID,
  updatedByName: 'Admin',
  ...overrides,
})
const autoWash = (overrides = {}) => washDoc({ origin: 'auto', processId: 'proc-1', containerId: 'ALFU9000001', returnedAt: '2026-01-05', ...overrides })
const histWash = (overrides = {}) => washDoc({ origin: 'planilha', returnedAt: '2026-01-05', amountBrl: 1500, ...overrides })

// Registro do historico (C9) valido: id = <controlId>__r<revision>. Sintetico.
const historyDoc = (overrides = {}) => ({
  schemaVersion: 1,
  controlId: 'proc-1',
  revision: 2,
  kind: 'valores',
  auto: false,
  summary: 'Preco do item SQ-0001 alterado',
  changes: [{ field: 'items.a.priceUsd', label: 'SQ-0001 · preco', before: 'US$ 3,05', after: 'US$ 3,12' }],
  truncated: false,
  actorId: ADMIN_UID,
  actorName: 'Admin',
  at: serverTimestamp(),
  ...overrides,
})

describeEmulator('firestore.rules: Controle (emulador)', () => {
  let testEnv

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-sqcomex',
      firestore: { rules: readFileSync(RULES_PATH, 'utf8') },
    })
  })

  afterAll(async () => {
    if (testEnv) await testEnv.cleanup()
  })

  beforeEach(async () => {
    if (testEnv) await testEnv.clearFirestore()
  })

  const ctx = (uid, claims) => testEnv.authenticatedContext(uid, claims).firestore()
  const admin = (uid = ADMIN_UID, overrides = {}) =>
    ctx(uid, { email: 'admin@sqquimica.com', role: 'admin', status: 'Ativo', name: 'Admin', ...overrides })

  const seed = (fn) => testEnv.withSecurityRulesDisabled((context) => fn(context.firestore()))

  // Doc gravado direto (sem rules), com timestamps fixos, para os testes de leitura e de update.
  const seedTariff = () =>
    seed((db) =>
      setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), {
        ...tariffDoc(),
        updatedAt: Timestamp.fromDate(new Date(2026, 10, 1)),
      })
    )
  const seedControl = (id = 'proc-1', overrides = {}) =>
    seed((db) =>
      setDoc(doc(db, `controls/${id}`), {
        ...controlDoc(),
        createdAt: Timestamp.fromDate(new Date(2026, 10, 1)),
        updatedAt: Timestamp.fromDate(new Date(2026, 10, 1)),
        ...overrides,
      })
    )

  // ----------------------------------------------------------------
  describe('perfis sem acesso (get, list e create negados nas 2 colecoes)', () => {
    const denied = [
      ['user', { email: 'user@sqquimica.com', role: 'user', status: 'Ativo' }],
      ['logistica', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' }],
      ['tecnico', { email: 'tec@sqquimica.com', role: 'tecnico', status: 'Ativo' }],
      ['faturamento', { email: 'fat@sqquimica.com', role: 'faturamento', status: 'Ativo' }],
      ['compras', { email: 'compras@sqquimica.com', role: 'compras', status: 'Ativo' }],
      ['viewer', { email: 'viewer@sqquimica.com', role: 'viewer', status: 'Ativo' }],
      ['admin Pendente', { email: 'admin@sqquimica.com', role: 'admin', status: 'Pendente' }],
      ['admin Bloqueado', { email: 'admin@sqquimica.com', role: 'admin', status: 'Bloqueado' }],
      ['admin com e-mail fora de @sqquimica.com', { email: 'admin@gmail.com', role: 'admin', status: 'Ativo' }],
      ['sem claims de role/status', { email: 'sem@sqquimica.com' }],
    ]

    for (const [label, claims] of denied) {
      it(`${label}: nao le, nao lista e nao cria`, async () => {
        await seedTariff()
        await seedControl()
        const db = ctx('intruso-1', claims)

        await assertFails(getDoc(doc(db, 'controlTariffs/itapoa_2026-07-01')))
        await assertFails(getDoc(doc(db, 'controls/proc-1')))
        await assertFails(getDocs(collection(db, 'controlTariffs')))
        await assertFails(getDocs(collection(db, 'controls')))
        await assertFails(
          setDoc(doc(db, 'controlTariffs/itapoa_2026-08-01'), tariffDoc({ validFrom: '2026-08-01', updatedById: 'intruso-1' }))
        )
        await assertFails(
          setDoc(doc(db, 'controls/proc-2'), controlDoc({ processId: 'proc-2', createdById: 'intruso-1', updatedById: 'intruso-1' }))
        )
      })
    }

    it('anonimo nao le nem grava', async () => {
      const db = testEnv.unauthenticatedContext().firestore()
      await assertFails(getDoc(doc(db, 'controlTariffs/itapoa_2026-07-01')))
      await assertFails(getDocs(collection(db, 'controls')))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
    })
  })

  // ----------------------------------------------------------------
  describe('controlTariffs (admin Ativo @sqquimica.com)', () => {
    it('cria, le e lista uma vigencia valida', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc()))
      await assertSucceeds(getDoc(doc(db, 'controlTariffs/itapoa_2026-07-01')))
      await assertSucceeds(getDocs(collection(db, 'controlTariffs')))
    })

    it('cria uma tarifa de cada uma das 7 tabelas com as chaves exatas', async () => {
      const db = admin()
      const cases = [
        ['cambio', { ptaxMarginPct: 10 }],
        ['tributos', { pisPct: 1.5, cofinsPct: 1.5, afrmmPct: 1.5, ceFeeBrl: 103, insurancePct: 1.5, iofPct: 1.5 }],
        ['itapoa', ITAPOA_VALUES],
        ['itapoaDg', { storagePctCif: 2.5, minimumBrl: 201, containerPickupBrl: 202, weighingBrl: 203 }],
        ['nvtBarraDoRio', NVT_VALUES],
        ['nvtPoly', { ...NVT_VALUES, minimumBrl: 201, storageInsuranceMinBrl: 202 }],
        ['despachante', { brokerFeeBrl: 100, siscomexMinBrl: 101 }],
      ]
      for (const [table, values] of cases) {
        await assertSucceeds(
          setDoc(doc(db, `controlTariffs/${table}_2026-07-01`), tariffDoc({ table, values }))
        )
      }
    })

    it('aceita note de ate 200 caracteres e nega acima', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ note: 'x'.repeat(200) })))
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-08-01'), tariffDoc({ validFrom: '2026-08-01', note: 'x'.repeat(201) })))
    })

    it('nega id diferente de table_validFrom', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-08-01'), tariffDoc()))
      await assertFails(setDoc(doc(db, 'controlTariffs/qualquer-id'), tariffDoc()))
    })

    it('nega tabela desconhecida e validFrom fora do formato', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlTariffs/xpto_2026-07-01'), tariffDoc({ table: 'xpto' })))
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-7-1'), tariffDoc({ validFrom: '2026-7-1' })))
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_01-07-2026'), tariffDoc({ validFrom: '01-07-2026' })))
    })

    it('nega chave a mais ou a menos em values', async () => {
      const db = admin()
      await assertFails(
        setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ values: { ...ITAPOA_VALUES, sobra: 1 } }))
      )
      const semPesagem = { ...ITAPOA_VALUES }
      delete semPesagem.weighingBrl
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ values: semPesagem })))
      // Chaves de outra tabela no mesmo table.
      await assertFails(
        setDoc(doc(db, 'controlTariffs/cambio_2026-07-01'), tariffDoc({ table: 'cambio', values: ITAPOA_VALUES }))
      )
      // NVT sem o fator IMO.
      const semImo = { ...NVT_VALUES }
      delete semImo.imoFactor
      await assertFails(
        setDoc(doc(db, 'controlTariffs/nvtPoly_2026-07-01'), tariffDoc({ table: 'nvtPoly', values: semImo }))
      )
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ values: 'texto' })))
    })

    it('nega chave top-level fora do hasOnly e schemaVersion errada', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ extra: true })))
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ schemaVersion: 2 })))
    })

    it('revision: 1 na criacao e +1 a cada update; qualquer outra e negada', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ revision: 2 })))
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ revision: 'um' })))
      await assertSucceeds(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc()))
      // Update com a mesma revision (defasada) ou pulando uma: negado.
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ revision: 1 })))
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ revision: 3 })))
      await assertSucceeds(
        setDoc(
          doc(db, 'controlTariffs/itapoa_2026-07-01'),
          tariffDoc({ revision: 2, values: { ...ITAPOA_VALUES, minimumBrl: 300 } })
        )
      )
    })

    it('updatedById de outro uid e updatedAt que nao e request.time sao negados', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ updatedById: 'outro-uid' })))
      await assertFails(
        setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ updatedAt: Timestamp.fromDate(new Date(2020, 0, 1)) }))
      )
      await assertFails(setDoc(doc(db, 'controlTariffs/itapoa_2026-07-01'), tariffDoc({ updatedByName: 'x'.repeat(121) })))
    })

    it('delete negado, ate para admin', async () => {
      await seedTariff()
      await assertFails(deleteDoc(doc(admin(), 'controlTariffs/itapoa_2026-07-01')))
    })
  })

  // ----------------------------------------------------------------
  describe('controls (admin Ativo @sqquimica.com)', () => {
    it('cria, le e lista um controle vinculado valido', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
      await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))
      await assertSucceeds(getDocs(collection(db, 'controls')))
    })

    it('aceita os campos opcionais validos (ptax, tariffs, seguro, incoterm, listas)', async () => {
      await assertSucceeds(
        setDoc(
          doc(admin(), 'controls/proc-1'),
          controlDoc({
            sheetName: 'SYN-001-26',
            dangerousGoods: true,
            incoterm: 'FOB',
            pod: 'ITAPOA',
            ptax: { rate: 5.8, quotedAt: '2026-11-26', source: 'bcb', marginPct: 10 },
            tariffs: { itapoa: { tariffId: 'itapoa_2026-07-01', values: ITAPOA_VALUES } },
            insurance: { mode: 'manual', valueUsd: 80 },
            items: [{ id: 'i1', order: 0, po: 'PO-1' }],
            packingList: [{ id: 'l1', po: 'PO-1', netKg: 100 }],
            operationalCosts: [{ key: 'thc', currency: 'USD', value: 10, override: false }],
            deadlines: { blApproval: { dueDate: '2026-12-01', overridden: false, doneAt: null } },
            notes: 'obs',
          })
        )
      )
    })

    it('nega processId diferente do id do documento', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ processId: 'proc-2' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ processId: 123 })))
    })

    it('nega chave fora do hasOnly e campo obrigatorio ausente', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ extra: 'x' })))
      const semItems = controlDoc()
      delete semItems.items
      await assertFails(setDoc(doc(db, 'controls/proc-1'), semItems))
    })

    it('nega kind, status, source, incoterm e insurance.mode invalidos', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ kind: 'RODOVIARIO' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ status: 'cancelado' })))
      // Vinculado nao pode ser "historico".
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ status: 'historico' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ source: 'api' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ incoterm: 'fob' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ insurance: { mode: 'tabela', valueUsd: 1 } })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ ptax: { rate: 5, outra: 1 } })))
    })

    it('nega processRef vazio ou com mais de 120 caracteres e listas acima dos tetos', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ processRef: '' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ processRef: 'x'.repeat(121) })))
      await assertFails(
        setDoc(doc(db, 'controls/proc-1'), controlDoc({ items: Array.from({ length: 501 }, (_, i) => ({ id: `i${i}` })) }))
      )
      await assertFails(
        setDoc(doc(db, 'controls/proc-1'), controlDoc({ packingList: Array.from({ length: 201 }, (_, i) => ({ id: `l${i}` })) }))
      )
      await assertFails(
        setDoc(
          doc(db, 'controls/proc-1'),
          controlDoc({ operationalCosts: Array.from({ length: 41 }, (_, i) => ({ key: `k${i}` })) })
        )
      )
    })

    it('autoria: createdById e updatedById de outro uid, e timestamps que nao sao request.time, sao negados', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ createdById: 'outro' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ updatedById: 'outro' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ createdAt: Timestamp.fromDate(new Date(2020, 0, 1)) })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ revision: 2 })))
    })

    it('updatedAt diferente de request.time e negado na criacao e no update', async () => {
      const db = admin()
      const wrong = Timestamp.fromDate(new Date(2020, 0, 1))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ updatedAt: wrong })))

      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      // Update valido em tudo, exceto o updatedAt (que nao e request.time).
      await assertFails(
        setDoc(doc(db, 'controls/proc-1'), { ...current, revision: 2, notes: 'editado', updatedAt: wrong })
      )
      await assertSucceeds(
        setDoc(doc(db, 'controls/proc-1'), { ...current, revision: 2, notes: 'editado', updatedAt: serverTimestamp() })
      )
    })

    it('updatedByName: ate 120 caracteres aceito, 121 negado (criacao e update)', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controls/proc-1'), controlDoc({ updatedByName: 'x'.repeat(121) })))
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc({ updatedByName: 'x'.repeat(120) })))
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      await assertFails(
        setDoc(doc(db, 'controls/proc-1'), {
          ...current,
          revision: 2,
          updatedAt: serverTimestamp(),
          updatedByName: 'x'.repeat(121),
        })
      )
    })

    it('limites de tariffs (10 tabelas), notes (2000), sheetName (40) e tipo de dangerousGoods', async () => {
      const db = admin()
      const tariffs = (count) =>
        Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${i}`, { tariffId: `t${i}`, values: {} }]))

      await assertSucceeds(setDoc(doc(db, 'controls/proc-t10'), controlDoc({ processId: 'proc-t10', tariffs: tariffs(10) })))
      await assertFails(setDoc(doc(db, 'controls/proc-t11'), controlDoc({ processId: 'proc-t11', tariffs: tariffs(11) })))
      await assertFails(setDoc(doc(db, 'controls/proc-t12'), controlDoc({ processId: 'proc-t12', tariffs: 'texto' })))

      await assertSucceeds(setDoc(doc(db, 'controls/proc-n1'), controlDoc({ processId: 'proc-n1', notes: 'x'.repeat(2000) })))
      await assertFails(setDoc(doc(db, 'controls/proc-n2'), controlDoc({ processId: 'proc-n2', notes: 'x'.repeat(2001) })))

      await assertSucceeds(setDoc(doc(db, 'controls/proc-s1'), controlDoc({ processId: 'proc-s1', sheetName: 'x'.repeat(40) })))
      await assertFails(setDoc(doc(db, 'controls/proc-s2'), controlDoc({ processId: 'proc-s2', sheetName: 'x'.repeat(41) })))

      await assertSucceeds(setDoc(doc(db, 'controls/proc-d1'), controlDoc({ processId: 'proc-d1', dangerousGoods: false })))
      await assertFails(setDoc(doc(db, 'controls/proc-d2'), controlDoc({ processId: 'proc-d2', dangerousGoods: 'sim' })))
      await assertFails(setDoc(doc(db, 'controls/proc-d3'), controlDoc({ processId: 'proc-d3', dangerousGoods: 1 })))
    })

    it('historico: cria com id hist-<slug> e processId null; id fora do padrao e negado', async () => {
      const db = admin()
      const historic = controlDoc({ processId: null, status: 'historico', source: 'planilha', sheetName: 'SYN-001-26' })
      await assertSucceeds(setDoc(doc(db, 'controls/hist-syn-001-26'), historic))
      await assertFails(setDoc(doc(db, 'controls/syn-001-26'), historic))
      await assertFails(setDoc(doc(db, 'controls/hist-SYN-001-26'), historic))
      // processId null com status de controle vinculado: negado.
      await assertFails(setDoc(doc(db, 'controls/hist-outro'), controlDoc({ processId: null, status: 'andamento' })))
    })

    it('historico criado nao aceita update (somente leitura)', async () => {
      const db = admin()
      const historic = controlDoc({ processId: null, status: 'historico', source: 'planilha' })
      await assertSucceeds(setDoc(doc(db, 'controls/hist-syn-001-26'), historic))
      const snapshot = await assertSucceeds(getDoc(doc(db, 'controls/hist-syn-001-26')))
      await assertFails(
        setDoc(doc(db, 'controls/hist-syn-001-26'), {
          ...snapshot.data(),
          revision: 2,
          notes: 'tentativa',
          updatedAt: serverTimestamp(),
        })
      )
    })

    it('update valido do vinculado: revision +1, createdAt/createdById/processId/source preservados', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()

      const next = (overrides = {}) => ({
        ...current,
        revision: 2,
        notes: 'editado',
        updatedAt: serverTimestamp(),
        ...overrides,
      })

      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), next()))
      // Revision defasada ou pulando: negada.
      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ revision: 2 })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ revision: 5 })))
    })

    it('update nega troca de createdAt, createdById, processId e source', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      const next = (overrides) => ({ ...current, revision: 2, updatedAt: serverTimestamp(), ...overrides })

      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ createdAt: Timestamp.fromDate(new Date(2020, 0, 1)) })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ createdById: 'outro-uid' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ processId: 'proc-9' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ source: 'planilha' })))
      await assertFails(setDoc(doc(db, 'controls/proc-1'), next({ extra: 1 })))
    })

    it('C5.4: o mapa deadlines com base, source, notApplicable e conclusoes passa nas rules (so a chave de topo e conferida) e some quando removido', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      const deadlines = {
        base: { etd: { date: '2026-12-20', source: 'manual' }, eta: { date: '2027-01-10', source: 'planilha' } },
        blApproval: { doneAt: '2026-11-28' },
        invPck: { dueDate: '2026-12-30', overridden: true, source: 'planilha' },
        insuranceDocs: { notApplicable: true },
      }
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), { ...current, revision: 2, updatedAt: serverTimestamp(), deadlines }))
      const withDeadlines = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      expect(withDeadlines.deadlines.base.etd).toEqual({ date: '2026-12-20', source: 'manual' })
      // revisao +1 e chave removida (o cliente remove a chave quando o mapa fica vazio)
      const { deadlines: removed, ...without } = withDeadlines
      expect(removed).toBeDefined()
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), { ...without, revision: 3, updatedAt: serverTimestamp() }))
      expect('deadlines' in (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()).toBe(false)
    })

    it('C7: deadlines com auto/dateFixed/autoDismissed e draft.blConfirmedAt passam nas rules (conteudo dos maps nao e conferido ali; nenhuma mudanca de rules)', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), controlDoc()))
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      const deadlines = {
        blApproval: { doneAt: '2026-11-20', auto: { event: 'draftConfirmed', eventDate: '2026-11-20' } },
        invPck: { doneAt: '2026-11-15', auto: { event: 'invPckAttached', eventDate: '2026-11-12' }, dateFixed: true },
        cargoReport: { autoDismissed: true },
      }
      const draft = { ...(current.draft ?? {}), blConfirmedAt: '2026-11-20' }
      await assertSucceeds(setDoc(doc(db, 'controls/proc-1'), { ...current, revision: 2, updatedAt: serverTimestamp(), draft, deadlines }))
      const saved = (await assertSucceeds(getDoc(doc(db, 'controls/proc-1')))).data()
      expect(saved.deadlines).toEqual(deadlines)
      expect(saved.draft.blConfirmedAt).toBe('2026-11-20')
      // A trava de revisao continua valendo: repetir a mesma revisao falha.
      await assertFails(setDoc(doc(db, 'controls/proc-1'), { ...saved, revision: 2, updatedAt: serverTimestamp() }))
    })

    it('historico gravado direto (sem rules) tambem nao aceita update', async () => {
      await seedControl('hist-antigo', { processId: null, status: 'historico', source: 'planilha' })
      const db = admin()
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/hist-antigo')))).data()
      await assertFails(
        setDoc(doc(db, 'controls/hist-antigo'), { ...current, revision: 2, updatedAt: serverTimestamp(), notes: 'x' })
      )
    })

    it('delete negado, ate para admin', async () => {
      await seedControl()
      await assertFails(deleteDoc(doc(admin(), 'controls/proc-1')))
    })
  })
  // ----------------------------------------------------------------
  describe('controls: previsão sem processo (prev-<slug>, status previsao, so CONSOLIDADO, editavel)', () => {
    const PREV_ID = 'prev-con-cn-901-26'
    const prevDoc = (overrides = {}) =>
      controlDoc({
        processId: null,
        processRef: 'CON CN 901-26',
        sheetName: 'CON CN 901-26',
        status: 'previsao',
        kind: 'CONSOLIDADO',
        incoterm: 'FOB',
        items: [{ id: 'd-1', order: 0, po: 'ALFA SEA 901-26', orderNumber: '9001', description: 'RESINA OMEGA', qtyKg: 1000, supplier: 'ALFA', source: 'dbcorp' }],
        ...overrides,
      })
    const seedPrev = (overrides = {}) => seedControl(PREV_ID, prevDoc(overrides))
    const prevRef = (db, id = PREV_ID) => doc(db, `controls/${id}`)
    const histRef = (db, id) => doc(db, `controlHistory/${id}`)
    const currentPrev = async (db, id = PREV_ID) => (await assertSucceeds(getDoc(prevRef(db, id)))).data()
    // Leitura do doc semeado sem passar pelas rules (o `seed` acima nao devolve valor).
    const seededPrev = async () => {
      let data
      await testEnv.withSecurityRulesDisabled(async (context) => {
        data = (await getDoc(prevRef(context.firestore()))).data()
      })
      return data
    }
    const nextOf = (current, overrides = {}) => ({ ...current, revision: current.revision + 1, updatedAt: serverTimestamp(), ...overrides })
    const prevHistory = (overrides = {}) =>
      historyDoc({ controlId: PREV_ID, revision: 1, kind: 'criacao', event: 'previsao', changes: [], summary: 'Previsão criada a partir dos pedidos do DBCorp', ...overrides })

    it('admin cria, le e lista a previsão', async () => {
      const db = admin()
      await assertSucceeds(setDoc(prevRef(db), prevDoc()))
      const saved = await currentPrev(db)
      expect(saved).toMatchObject({ processId: null, status: 'previsao', kind: 'CONSOLIDADO', revision: 1 })
      const listed = await assertSucceeds(getDocs(collection(db, 'controls')))
      expect(listed.docs.map((item) => item.id)).toEqual([PREV_ID])
    })

    it('criacao com o registro r1 no mesmo lote passa', async () => {
      const db = admin()
      const batch = writeBatch(db)
      batch.set(prevRef(db), prevDoc())
      batch.set(histRef(db, `${PREV_ID}__r1`), prevHistory())
      await assertSucceeds(batch.commit())
    })

    it('update com revision + 1 passa e com revisao errada e negado; o doc segue sem processo', async () => {
      await seedPrev()
      const db = admin()
      const current = await currentPrev(db)
      await assertFails(setDoc(prevRef(db), nextOf(current, { revision: 5, notes: 'editado' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { revision: 1, notes: 'editado' })))
      await assertSucceeds(setDoc(prevRef(db), nextOf(current, { notes: 'editado' })))
      expect(await currentPrev(db)).toMatchObject({ revision: 2, processId: null, status: 'previsao', notes: 'editado' })
    })

    it('update nega processId string, troca de status, de source e de kind', async () => {
      await seedPrev()
      const db = admin()
      const current = await currentPrev(db)
      await assertFails(setDoc(prevRef(db), nextOf(current, { processId: PREV_ID, status: 'andamento' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { processId: PREV_ID })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { status: 'andamento' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { status: 'concluido' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { status: 'historico' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { source: 'planilha' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { kind: 'FCL' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { kind: 'LCL' })))
      await assertFails(setDoc(prevRef(db), nextOf(current, { extra: 1 })))
    })

    it('criacao nega kind diferente de CONSOLIDADO, processId string, status historico e id fora do padrao prev-', async () => {
      const db = admin()
      await assertFails(setDoc(prevRef(db), prevDoc({ kind: 'FCL' })))
      await assertFails(setDoc(prevRef(db), prevDoc({ kind: 'AEREO' })))
      await assertFails(setDoc(prevRef(db), prevDoc({ processId: PREV_ID })))
      await assertFails(setDoc(prevRef(db), prevDoc({ status: 'historico' })))
      await assertFails(setDoc(prevRef(db, 'hist-con-cn-901-26'), prevDoc()))
      await assertFails(setDoc(prevRef(db, 'prev-ABC'), prevDoc()))
      await assertFails(setDoc(prevRef(db, 'prev-'), prevDoc()))
      await assertFails(setDoc(prevRef(db, 'con-cn-901-26'), prevDoc()))
      await assertFails(setDoc(prevRef(db, 'proc-1'), prevDoc()))
    })

    it('sem processo, id prev- so aceita status previsao (andamento e concluido sem processo sao negados)', async () => {
      const db = admin()
      await assertFails(setDoc(prevRef(db), prevDoc({ processId: null, status: 'andamento' })))
      await assertFails(setDoc(prevRef(db), prevDoc({ processId: null, status: 'concluido' })))
    })

    it('hist- com status previsao e negado', async () => {
      const db = admin()
      await assertFails(setDoc(prevRef(db, 'hist-con-cn-901-26'), prevDoc({ source: 'planilha' })))
    })

    it('delete negado, ate para admin', async () => {
      await seedPrev()
      await assertFails(deleteDoc(prevRef(admin())))
    })

    it('historico continua sem update', async () => {
      await seedControl('hist-antigo', { processId: null, status: 'historico', source: 'planilha' })
      const db = admin()
      const current = (await assertSucceeds(getDoc(doc(db, 'controls/hist-antigo')))).data()
      await assertFails(setDoc(doc(db, 'controls/hist-antigo'), nextOf(current, { notes: 'x' })))
    })

    it('lote previsao r2 + controlHistory r2 passa; o registro sem o controle gravado junto e negado', async () => {
      await seedPrev()
      const db = admin()
      const current = await currentPrev(db)
      await assertFails(setDoc(histRef(db, `${PREV_ID}__r2`), historyDoc({ controlId: PREV_ID, revision: 2 })))
      const batch = writeBatch(db)
      batch.set(prevRef(db), nextOf(current, { notes: 'editado' }))
      batch.set(histRef(db, `${PREV_ID}__r2`), historyDoc({ controlId: PREV_ID, revision: 2 }))
      await assertSucceeds(batch.commit())
    })

    it('transacao do vinculo: cria controls/<processId> r1 + regrava a previsão r+1 + 2 registros', async () => {
      await seedPrev()
      const db = admin()
      await assertSucceeds(
        runTransaction(db, async (transaction) => {
          const snapshot = await transaction.get(prevRef(db))
          const previsao = snapshot.data()
          transaction.set(prevRef(db, 'proc-9'), controlDoc({ processId: 'proc-9', processRef: 'CON CN 901-26', kind: 'CONSOLIDADO', items: previsao.items }))
          transaction.set(histRef(db, 'proc-9__r1'), historyDoc({ controlId: 'proc-9', revision: 1, kind: 'criacao', event: 'vinculoPrevisao', changes: [], summary: 'Controle criado a partir da previsão (pedidos do DBCorp)' }))
          transaction.set(prevRef(db), nextOf(previsao))
          transaction.set(histRef(db, `${PREV_ID}__r2`), historyDoc({ controlId: PREV_ID, revision: 2, kind: 'vinculo', event: 'previsaoVinculada', changes: [], summary: 'Previsão vinculada ao processo de Chegadas' }))
        })
      )
      expect((await currentPrev(db, 'proc-9')).revision).toBe(1)
      expect((await currentPrev(db)).revision).toBe(2)
    })

    // Função REAL do repositório (transação do vínculo) contra as rules: o controle do processo e a Previsão regravada passam em
    // `isValidControl` e os 2 registros passam no `getAfter` do histórico.
    describe('linkPrevisionToProcess (repositório real)', () => {
      const CON_PROCESS = {
        id: 'proc-9',
        name: 'CON CN 901-26',
        processNumber: 'CON CN 901-26',
        category: 'CONSOLIDADO',
        etd: '2026-12-20',
        eta: '2027-01-30',
        items: [{ id: 'pi-1', commercialName: 'RESINA OMEGA', quantity: 1000, poNumber: 'ALFA SEA 901-26' }],
      }
      const link = (overrides = {}) =>
        linkPrevisionToProcess(
          {
            previsionId: PREV_ID,
            expectedRevision: 1,
            process: CON_PROCESS,
            buildLinked: (data) => buildLinkedFromPrevision(data, CON_PROCESS, { tariffDocs: [], todayKey: '2026-11-30' }),
            ...overrides,
          },
          { name: 'Admin' }
        )
      const as = (db) => {
        live.db = db
        live.uid = ADMIN_UID
      }

      it('vincula: cria controls/<processId> r1 + regrava a previsão r2, com os 2 registros do histórico', async () => {
        await seedPrev()
        const db = admin()
        as(db)
        await expect(link()).resolves.toEqual({ id: 'proc-9', revision: 1 })

        const linked = await currentPrev(db, 'proc-9')
        expect(linked).toMatchObject({ processId: 'proc-9', status: 'andamento', kind: 'CONSOLIDADO', source: 'portal', revision: 1, sheetName: 'CON CN 901-26' })
        expect(linked.draft).toMatchObject({ etd: '2026-12-20', eta: '2027-01-30' })
        expect(linked.items[0]).toMatchObject({ source: 'chegadas', processItemId: 'pi-1', qtyKg: 1000 })
        const prevision = await currentPrev(db)
        expect(prevision).toMatchObject({ processId: null, status: 'previsao', kind: 'CONSOLIDADO', revision: 2, items: [expect.objectContaining({ source: 'dbcorp' })] })

        const created = (await assertSucceeds(getDoc(histRef(db, 'proc-9__r1')))).data()
        expect(created).toMatchObject({ controlId: 'proc-9', revision: 1, kind: 'criacao', event: 'vinculoPrevisao', actorId: ADMIN_UID })
        const regrown = (await assertSucceeds(getDoc(histRef(db, `${PREV_ID}__r2`)))).data()
        expect(regrown).toMatchObject({ controlId: PREV_ID, revision: 2, kind: 'vinculo', event: 'previsaoVinculada', summary: 'Previsão vinculada ao processo de Chegadas' })
      })

      it('revisão defasada e processo que já tem controle recusam sem gravar nada', async () => {
        await seedPrev()
        const db = admin()
        as(db)
        await expect(link({ expectedRevision: 7 })).rejects.toMatchObject({ code: CONTROL_REVISION_CONFLICT_CODE })
        expect((await currentPrev(db)).revision).toBe(1)
        await seedControl('proc-9', { processRef: 'CON CN 901-26', kind: 'CONSOLIDADO' })
        await expect(link()).rejects.toMatchObject({ code: CONTROL_ALREADY_EXISTS_CODE })
        expect((await currentPrev(db)).revision).toBe(1)
      })

      it('perfil sem acesso não vincula (as rules negam a transação)', async () => {
        await seedPrev()
        const db = admin('user-1', { role: 'user', email: 'user@sqquimica.com' })
        as(db)
        await expect(link()).rejects.toBeTruthy()
        await testEnv.withSecurityRulesDisabled(async (context) => {
          const plain = context.firestore() // uma instância por contexto (o SDK recusa configurar a mesma duas vezes)
          expect((await getDoc(doc(plain, 'controls/proc-9'))).exists()).toBe(false)
          expect((await getDoc(prevRef(plain))).data().revision).toBe(1)
        })
      })
    })

    describe('perfis sem acesso: get, list, create e update negados', () => {
      const profiles = [
        ['user', { email: 'user@sqquimica.com', role: 'user', status: 'Ativo' }],
        ['logistica', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' }],
        ['compras', { email: 'compras@sqquimica.com', role: 'compras', status: 'Ativo' }],
        ['viewer', { email: 'viewer@sqquimica.com', role: 'viewer', status: 'Ativo' }],
        ['admin Pendente', { email: 'admin@sqquimica.com', role: 'admin', status: 'Pendente' }],
        ['sem claims de role/status', { email: 'sem@sqquimica.com' }],
      ]
      for (const [label, claims] of profiles) {
        it(`${label}`, async () => {
          await seedPrev()
          const db = ctx('intruso-1', claims)
          await assertFails(getDoc(prevRef(db)))
          await assertFails(getDocs(collection(db, 'controls')))
          await assertFails(setDoc(prevRef(db, 'prev-outra'), prevDoc({ createdById: 'intruso-1', updatedById: 'intruso-1' })))
          const seeded = await seededPrev()
          await assertFails(setDoc(prevRef(db), { ...seeded, revision: 2, updatedAt: serverTimestamp(), updatedById: 'intruso-1' }))
        })
      }

      it('anonimo nao le nem grava', async () => {
        await seedPrev()
        const db = testEnv.unauthenticatedContext().firestore()
        await assertFails(getDoc(prevRef(db)))
        await assertFails(getDocs(collection(db, 'controls')))
        await assertFails(setDoc(prevRef(db, 'prev-outra'), prevDoc()))
        const seeded = await seededPrev()
        await assertFails(setDoc(prevRef(db), { ...seeded, revision: 2, updatedAt: serverTimestamp() }))
      })
    })
  })

  // ----------------------------------------------------------------
  describe('controlFupPrices (C4: precos do FUP por pedido, excecao D-2)', () => {
    const seedFup = (id = 'ped-9001', overrides = {}) =>
      seed((db) =>
        setDoc(doc(db, `controlFupPrices/${id}`), {
          ...fupDoc(),
          importedAt: Timestamp.fromDate(new Date(2026, 10, 1)),
          ...overrides,
        })
      )

    const denied = [
      ['user', { email: 'user@sqquimica.com', role: 'user', status: 'Ativo' }],
      ['logistica', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' }],
      ['tecnico', { email: 'tec@sqquimica.com', role: 'tecnico', status: 'Ativo' }],
      ['faturamento', { email: 'fat@sqquimica.com', role: 'faturamento', status: 'Ativo' }],
      ['compras', { email: 'compras@sqquimica.com', role: 'compras', status: 'Ativo' }],
      ['viewer', { email: 'viewer@sqquimica.com', role: 'viewer', status: 'Ativo' }],
      ['admin Pendente', { email: 'admin@sqquimica.com', role: 'admin', status: 'Pendente' }],
      ['admin Bloqueado', { email: 'admin@sqquimica.com', role: 'admin', status: 'Bloqueado' }],
      ['admin com e-mail fora de @sqquimica.com', { email: 'admin@gmail.com', role: 'admin', status: 'Ativo' }],
      ['sem claims de role/status', { email: 'sem@sqquimica.com' }],
    ]

    for (const [label, claims] of denied) {
      it(`${label}: nao le, nao lista, nao cria e nao atualiza`, async () => {
        await seedFup()
        const db = ctx('intruso-1', claims)
        await assertFails(getDoc(doc(db, 'controlFupPrices/ped-9001')))
        await assertFails(getDocs(collection(db, 'controlFupPrices')))
        await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9002'), fupDoc({ pedido: '9002', importedById: 'intruso-1' })))
        await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 2, importedById: 'intruso-1' })))
      })
    }

    it('anonimo nao le nem grava', async () => {
      const db = testEnv.unauthenticatedContext().firestore()
      await assertFails(getDoc(doc(db, 'controlFupPrices/ped-9001')))
      await assertFails(getDocs(collection(db, 'controlFupPrices')))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc()))
    })

    it('admin cria, le e lista um preco valido (linhas com null em PREÇO CFR)', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc()))
      const snapshot = await assertSucceeds(getDoc(doc(db, 'controlFupPrices/ped-9001')))
      expect(snapshot.data().lines[0].priceFob).toBe(2.5)
      await assertSucceeds(getDocs(collection(db, 'controlFupPrices')))
    })

    it('aceita de 1 a 100 linhas e nega 0 e 101', async () => {
      const db = admin()
      const many = (count) => Array.from({ length: count }, (_, position) => ({ ...FUP_LINE, itemId: `ITEM-${position}`, rowNumber: position + 2 }))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ lines: many(1) })))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9002'), fupDoc({ pedido: '9002', lines: many(100) })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9003'), fupDoc({ pedido: '9003', lines: [] })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9004'), fupDoc({ pedido: '9004', lines: many(101) })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9005'), fupDoc({ pedido: '9005', lines: 'texto' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9006'), fupDoc({ pedido: '9006', lines: { 0: FUP_LINE } })))
    })

    it('nega id fora do padrao ped-<digitos> e pedido diferente do sufixo', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/qualquer-id'), fupDoc()))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-'), fupDoc({ pedido: '' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-abc'), fupDoc({ pedido: 'abc' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-1234567890123'), fupDoc({ pedido: '1234567890123' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/PED-9001'), fupDoc()))
      // pedido no corpo diferente do id, e pedido que nao e texto
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ pedido: '9002' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ pedido: 9001 })))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-123456789012'), fupDoc({ pedido: '123456789012' })))
    })

    it('nega chave a mais e cada uma das 9 chaves a menos', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ extra: true })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ priceFob: 2.5 })))
      for (const key of ['schemaVersion', 'revision', 'pedido', 'lines', 'importId', 'fileName', 'importedAt', 'importedById', 'importedByName']) {
        const doc9 = fupDoc()
        delete doc9[key]
        await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), doc9))
      }
    })

    it('nega schemaVersion diferente de 1', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ schemaVersion: 2 })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ schemaVersion: '1' })))
    })

    it('revision: 1 na criacao e +1 a cada update; qualquer outra e negada', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 2 })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 0 })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: '1' })))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc()))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 2, importId: 'ZYXWVUTSRQ9876543210' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 2 })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 5 })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 1 })))
    })

    it('update de doc existente (gravado direto) com +1 passa e sem +1 nao', async () => {
      await seedFup('ped-9001', { revision: 3 })
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 3 })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 5 })))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ revision: 4 })))
    })

    it('autoria: importedAt exige request.time, importedById exige o proprio uid e o nome tem ate 120', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ importedAt: Timestamp.fromDate(new Date(2020, 0, 1)) })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ importedAt: '2026-11-01' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ importedById: 'outro-uid' })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ importedByName: 'x'.repeat(121) })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ importedByName: 7 })))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ importedByName: 'x'.repeat(120) })))
    })

    it('fileName ate 255 (256 nega) e importId com exatamente 20 caracteres alfanumericos', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ fileName: 'x'.repeat(256) })))
      await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ fileName: 123 })))
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9001'), fupDoc({ fileName: 'x'.repeat(255) })))
      for (const importId of ['ABCDEFGHIJ012345678', 'ABCDEFGHIJ01234567890', 'ABCDEFGHIJ0123456-89', '', 'ABCDEFGHIJ0123456 89', 123456789012]) {
        await assertFails(setDoc(doc(db, 'controlFupPrices/ped-9002'), fupDoc({ pedido: '9002', importId })))
      }
      await assertSucceeds(setDoc(doc(db, 'controlFupPrices/ped-9002'), fupDoc({ pedido: '9002', importId: 'abcdefghij0123456789' })))
    })

    it('delete negado, ate para admin', async () => {
      await seedFup()
      await assertFails(deleteDoc(doc(admin(), 'controlFupPrices/ped-9001')))
    })

    it('a colecao nao vaza para as colecoes do ERP nem para o doc do controle (so admin le o preco)', async () => {
      await seedFup()
      const db = ctx('logistica-1', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' })
      await assertFails(getDoc(doc(db, 'controlFupPrices/ped-9001')))
      await assertFails(getDoc(doc(db, 'erpSnapshots/ped-9001')))
    })
  })
  // ----------------------------------------------------------------
  describe('controlWashes (C5: lavagens de conteiner, so admin)', () => {
    const OLD = { createdAt: Timestamp.fromDate(new Date(2026, 10, 1)) }
    const seedWash = (id = MAN_ID, overrides = {}) =>
      seed((db) =>
        setDoc(doc(db, `controlWashes/${id}`), {
          ...washDoc(),
          createdAt: Timestamp.fromDate(new Date(2026, 10, 1)),
          updatedAt: Timestamp.fromDate(new Date(2026, 10, 1)),
          ...overrides,
        })
      )
    const seedAuto = () => seedWash(AUTO_ID, { ...autoWash(), ...OLD, updatedAt: OLD.createdAt })
    const wash = (id) => doc(admin(), `controlWashes/${id}`)

    const denied = [
      ['user', { email: 'user@sqquimica.com', role: 'user', status: 'Ativo' }],
      ['logistica', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' }],
      ['tecnico', { email: 'tec@sqquimica.com', role: 'tecnico', status: 'Ativo' }],
      ['faturamento', { email: 'fat@sqquimica.com', role: 'faturamento', status: 'Ativo' }],
      ['compras', { email: 'compras@sqquimica.com', role: 'compras', status: 'Ativo' }],
      ['viewer', { email: 'viewer@sqquimica.com', role: 'viewer', status: 'Ativo' }],
      ['admin Pendente', { email: 'admin@sqquimica.com', role: 'admin', status: 'Pendente' }],
      ['admin Bloqueado', { email: 'admin@sqquimica.com', role: 'admin', status: 'Bloqueado' }],
      ['admin com e-mail fora de @sqquimica.com', { email: 'admin@gmail.com', role: 'admin', status: 'Ativo' }],
      ['sem claims de role/status', { email: 'sem@sqquimica.com' }],
    ]

    for (const [label, claims] of denied) {
      it(`${label}: nao le, nao lista, nao cria e nao atualiza`, async () => {
        await seedWash()
        const db = ctx('intruso-1', claims)
        await assertFails(getDoc(doc(db, `controlWashes/${MAN_ID}`)))
        await assertFails(getDocs(collection(db, 'controlWashes')))
        await assertFails(setDoc(doc(db, 'controlWashes/man-ZYXWVUTSRQ9876543210'), washDoc({ createdById: 'intruso-1', updatedById: 'intruso-1' })))
        await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ revision: 2, ...OLD, updatedById: 'intruso-1' })))
      })
    }

    it('anonimo nao le nem grava', async () => {
      const db = testEnv.unauthenticatedContext().firestore()
      await assertFails(getDoc(doc(db, `controlWashes/${MAN_ID}`)))
      await assertFails(getDocs(collection(db, 'controlWashes')))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc()))
    })

    it('admin Ativo cria os 3 tipos de id, le e lista', async () => {
      const db = admin()
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc()))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${AUTO_ID}`), autoWash()))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${HIST_ID}`), histWash()))
      const snapshot = await assertSucceeds(getDoc(doc(db, `controlWashes/${HIST_ID}`)))
      expect(snapshot.data().amountBrl).toBe(1500)
      const list = await assertSucceeds(getDocs(collection(db, 'controlWashes')))
      expect(list.size).toBe(3)
    })

    it('admin atualiza com revision +1 mantendo origem, processo e conteiner', async () => {
      await seedAuto()
      await assertSucceeds(setDoc(wash(AUTO_ID), autoWash({ revision: 2, ...OLD, status: 'pago', amountBrl: 2000, paidAt: '2026-02-10', notes: 'Pago.' })))
    })

    it('id auto diferente de processId__containerId e negado (e id fora dos 3 padroes tambem)', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlWashes/proc-1__OUTRO'), autoWash()))
      await assertFails(setDoc(doc(db, 'controlWashes/proc-2__ALFU9000001'), autoWash()))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), autoWash()))
      await assertFails(setDoc(doc(db, `controlWashes/${AUTO_ID}`), autoWash({ processId: 7 })))
      const withoutContainer = autoWash()
      delete withoutContainer.containerId
      await assertFails(setDoc(doc(db, `controlWashes/${AUTO_ID}`), withoutContainer))
      await assertFails(setDoc(doc(db, 'controlWashes/qualquer-id'), washDoc()))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${AUTO_ID}`), autoWash()))
    })

    it('hist- exige minusculas, digitos e hifen (1 a 80); man- exige 20 alfanumericos; id e origem combinam', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, 'controlWashes/hist-ALFU9000001-20260105'), histWash()))
      await assertFails(setDoc(doc(db, 'controlWashes/hist-'), histWash()))
      await assertFails(setDoc(doc(db, `controlWashes/hist-${'a'.repeat(81)}`), histWash()))
      await assertFails(setDoc(doc(db, 'controlWashes/hist-abc_def'), histWash()))
      await assertSucceeds(setDoc(doc(db, `controlWashes/hist-${'a'.repeat(80)}`), histWash()))
      await assertFails(setDoc(doc(db, 'controlWashes/man-ABCDEFGHIJ012345678'), washDoc()))
      await assertFails(setDoc(doc(db, 'controlWashes/man-ABCDEFGHIJ01234567890'), washDoc()))
      await assertFails(setDoc(doc(db, 'controlWashes/man-ABCDEFGHIJ0123456-89'), washDoc()))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), histWash()))
      await assertFails(setDoc(doc(db, `controlWashes/${HIST_ID}`), washDoc()))
    })

    it('origin desconhecida e negada; trocar a origem no update tambem', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ origin: 'importada' })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ origin: 'AUTO' })))
      await seedAuto()
      await assertFails(setDoc(wash(AUTO_ID), autoWash({ revision: 2, ...OLD, origin: 'planilha' })))
      await seedWash(HIST_ID, { origin: 'planilha' })
      await assertFails(setDoc(wash(HIST_ID), washDoc({ revision: 2, ...OLD, origin: 'manual' })))
      await assertSucceeds(setDoc(wash(HIST_ID), histWash({ revision: 2, ...OLD })))
    })

    it('processId e containerId sao imutaveis no update (e nao podem sumir)', async () => {
      await seedAuto()
      await assertFails(setDoc(wash(AUTO_ID), autoWash({ revision: 2, ...OLD, processId: 'proc-9' })))
      await assertFails(setDoc(wash(AUTO_ID), autoWash({ revision: 2, ...OLD, containerId: 'OUTRO' })))
      const withoutIds = autoWash({ revision: 2, ...OLD })
      delete withoutIds.processId
      await assertFails(setDoc(wash(AUTO_ID), withoutIds))
      await seedWash(HIST_ID, { origin: 'planilha' })
      await assertFails(setDoc(wash(HIST_ID), histWash({ revision: 2, ...OLD, processId: 'proc-9' })))
      // planilha sem processId/containerId no doc original: nao ganha nenhum dos dois no update
      await assertFails(setDoc(wash(HIST_ID), histWash({ revision: 2, ...OLD, containerId: 'ALFU9000009' })))
      await assertSucceeds(setDoc(wash(AUTO_ID), autoWash({ revision: 2, ...OLD })))
    })

    it('status fora da lista e negado; os 8 validos passam', async () => {
      const db = admin()
      for (const status of ['pendente', 'PAGO', '', 7, null]) {
        await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ status })))
      }
      const valid = ['devolucao-pendente', 'isencao-solicitada', 'termo-enviado', 'nf-recebida', 'enviado-pagamento', 'pago', 'isento', 'sem-lavacao']
      for (const [position, status] of valid.entries()) {
        await assertSucceeds(setDoc(doc(db, `controlWashes/man-ABCDEFGHIJ012345678${position}`), washDoc({ status })))
      }
    })

    it('amountBrl: de 0 a 1.000.000; negativo, acima e nao numero sao negados', async () => {
      const db = admin()
      for (const amountBrl of [-0.01, 1000000.01, '1500', null, true]) {
        await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ amountBrl })))
      }
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ amountBrl: 0 })))
      await assertSucceeds(setDoc(doc(db, 'controlWashes/man-ZYXWVUTSRQ9876543210'), washDoc({ amountBrl: 1000000 })))
    })

    it('returnedAt e paidAt seguem AAAA-MM-DD; texto livre e outros tipos sao negados', async () => {
      const db = admin()
      for (const field of ['returnedAt', 'paidAt']) {
        for (const value of ['05/01/2026', '2026-1-5', '1999-01-01', '2100-01-01', '2026-13-01', '2026-00-10', '2026-01-32', '2026-01-00', '2026-01-45', '2026-01-05T00:00:00', 20260105, null]) {
          await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ [field]: value })))
        }
      }
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ returnedAt: '2026-01-05', paidAt: '2026-02-10' })))
    })

    it('notes ate 500 (501 nega); processRef ate 120; unit de 1 a 20; processId ate 128; containerId ate 64', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ notes: 'x'.repeat(501) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ notes: 5 })))
      await assertSucceeds(setDoc(doc(db, 'controlWashes/man-AAAAAAAAAAAAAAAAAAA1'), washDoc({ notes: 'x'.repeat(500) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ processRef: 'x'.repeat(121) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ processRef: 7 })))
      await assertSucceeds(setDoc(doc(db, 'controlWashes/man-AAAAAAAAAAAAAAAAAAA2'), washDoc({ processRef: 'x'.repeat(120) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ unit: 'x'.repeat(21) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ unit: '' })))
      await assertSucceeds(setDoc(doc(db, 'controlWashes/man-AAAAAAAAAAAAAAAAAAA3'), washDoc({ unit: 'x'.repeat(20) })))
      await assertFails(setDoc(doc(db, `controlWashes/${HIST_ID}`), histWash({ processId: 'x'.repeat(129) })))
      await assertFails(setDoc(doc(db, `controlWashes/${HIST_ID}`), histWash({ containerId: 'x'.repeat(65) })))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${HIST_ID}`), histWash({ processId: 'x'.repeat(128), containerId: 'x'.repeat(64) })))
    })

    it('id auto acima de 200 caracteres e negado (processId 128 + __ + containerId 64 = 194 passa)', async () => {
      const db = admin()
      const processId = 'p'.repeat(128)
      const containerId = 'c'.repeat(64)
      await assertSucceeds(setDoc(doc(db, `controlWashes/${processId}__${containerId}`), autoWash({ processId, containerId })))
      await assertFails(setDoc(doc(db, `controlWashes/${processId}x__${containerId}`), autoWash({ processId: `${processId}x`, containerId })))
    })

    it('processRef lista ou mapa e negado (o teto de size() sozinho aceitaria os dois)', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ processRef: ['TESTE FCL 001-26'] })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ processRef: { a: 'TESTE FCL 001-26' } })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ processRef: null })))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ processRef: '' })))
    })

    // O SDK web grava 1.0 como inteiro; para mandar um double de verdade o teste usa o REST do emulador (token sem
    // assinatura, aceito pelo emulador), com request.time por `updateTransforms`.
    it('revision double (1.0) e negada na criacao; o mesmo valor como inteiro passa', async () => {
      const host = `http://${process.env.FIRESTORE_EMULATOR_HOST}`
      const docs = 'projects/demo-sqcomex/databases/(default)/documents'
      const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const token = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({
        user_id: ADMIN_UID,
        sub: ADMIN_UID,
        firebase: { sign_in_provider: 'custom' },
        email: 'admin@sqquimica.com',
        role: 'admin',
        status: 'Ativo',
      })}.`
      const create = async (id, revision) => {
        const fields = {
          schemaVersion: { integerValue: '1' },
          revision,
          origin: { stringValue: 'manual' },
          processRef: { stringValue: 'TESTE FCL 001-26' },
          unit: { stringValue: 'ALFU9000001' },
          status: { stringValue: 'devolucao-pendente' },
          createdById: { stringValue: ADMIN_UID },
          updatedById: { stringValue: ADMIN_UID },
          updatedByName: { stringValue: 'Admin' },
        }
        const response = await fetch(`${host}/v1/${docs}:commit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            writes: [
              {
                update: { name: `${docs}/controlWashes/${id}`, fields },
                updateTransforms: [
                  { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
                  { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
                ],
                currentDocument: { exists: false },
              },
            ],
          }),
        })
        return response.status
      }
      expect(await create(MAN_ID, { doubleValue: 1 })).toBe(403)
      expect(await create(MAN_ID, { integerValue: '1' })).toBe(200)
    })

    it('returnRemoved aceita so booleano', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ returnRemoved: 'true' })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ returnRemoved: 1 })))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ returnRemoved: true })))
    })

    it('chave a mais e cada uma das 11 obrigatorias ausente sao negadas', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ extra: true })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ priceFob: 2.5 })))
      const required = ['schemaVersion', 'revision', 'origin', 'processRef', 'unit', 'status', 'createdAt', 'createdById', 'updatedAt', 'updatedById', 'updatedByName']
      expect(required).toHaveLength(11)
      for (const key of required) {
        const incomplete = washDoc()
        delete incomplete[key]
        await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), incomplete))
      }
      // as opcionais podem faltar
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc()))
    })

    it('schemaVersion diferente de 1 e negada', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ schemaVersion: 2 })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ schemaVersion: '1' })))
    })

    it('revision: 1 na criacao e +1 a cada update; qualquer outra e negada', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ revision: 2 })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ revision: 0 })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ revision: '1' })))
      await seedWash(MAN_ID, { revision: 3 })
      await assertFails(setDoc(wash(MAN_ID), washDoc({ revision: 3, ...OLD })))
      await assertFails(setDoc(wash(MAN_ID), washDoc({ revision: 5, ...OLD })))
      await assertSucceeds(setDoc(wash(MAN_ID), washDoc({ revision: 4, ...OLD })))
    })

    it('autoria: createdAt e updatedAt exigem request.time; createdAt e createdById sao imutaveis; uid e nomes', async () => {
      const db = admin()
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ createdAt: Timestamp.fromDate(new Date(2020, 0, 1)) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ updatedAt: Timestamp.fromDate(new Date(2020, 0, 1)) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ updatedAt: '2026-11-01' })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ createdById: 'outro-uid' })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ updatedById: 'outro-uid' })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ updatedByName: 'x'.repeat(121) })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ updatedByName: 7 })))
      await assertFails(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ createdByName: 'x'.repeat(121) })))
      await assertSucceeds(setDoc(doc(db, `controlWashes/${MAN_ID}`), washDoc({ updatedByName: 'x'.repeat(120), createdByName: 'Admin' })))
      // update: createdAt nao pode ser regravado (nem com request.time, nem com outra data)
      await assertFails(setDoc(wash(MAN_ID), washDoc({ revision: 2, createdAt: serverTimestamp() })))
      await assertFails(setDoc(wash(MAN_ID), washDoc({ revision: 2, createdAt: Timestamp.fromDate(new Date(2020, 0, 1)) })))
    })

    it('update com createdById trocado e negado (outro admin nao reescreve a autoria)', async () => {
      await seedWash(MAN_ID, { createdById: 'admin-original' })
      await assertFails(setDoc(wash(MAN_ID), washDoc({ revision: 2, ...OLD, createdById: ADMIN_UID })))
      await assertSucceeds(setDoc(wash(MAN_ID), washDoc({ revision: 2, ...OLD, createdById: 'admin-original' })))
    })

    it('delete: admin Ativo apaga lavacao de qualquer origem (manual e automatica); sem o documento, o delete e no-op', async () => {
      await seedWash()
      await assertSucceeds(deleteDoc(wash(MAN_ID)))
      await assertSucceeds(getDoc(wash(MAN_ID)).then((snap) => expect(snap.exists()).toBe(false)))
      await seedAuto()
      await assertSucceeds(deleteDoc(wash(AUTO_ID)))
    })

    for (const [label, claims] of denied) {
      it(`delete negado para ${label}`, async () => {
        await seedWash()
        await assertFails(deleteDoc(doc(ctx('intruso-1', claims), `controlWashes/${MAN_ID}`)))
      })
    }

    it('delete negado para anonimo', async () => {
      await seedWash()
      await assertFails(deleteDoc(doc(testEnv.unauthenticatedContext().firestore(), `controlWashes/${MAN_ID}`)))
    })

    it('a colecao nao vaza: perfil logistica nao le a lavagem nem o controle', async () => {
      await seedWash()
      const db = ctx('logistica-1', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' })
      await assertFails(getDoc(doc(db, `controlWashes/${MAN_ID}`)))
      await assertFails(getDoc(doc(db, 'controls/proc-1')))
    })
  })
  // ----------------------------------------------------------------
  // C9: controlHistory (so admin, so acrescimo). O registro e' gravado na MESMA operacao do controle; getAfter confere a revisao.
  describe('controlHistory (C9)', () => {
    const hist = (db, id) => doc(db, `controlHistory/${id}`)
    const control = (db, id = 'proc-1') => doc(db, `controls/${id}`)
    const currentOf = async (db, id = 'proc-1') => (await getDoc(control(db, id))).data()
    // Escrita do controle na revisao `revision` + o registro, no mesmo lote.
    const writeBoth = async (db, { revision = 2, history = {}, id = `proc-1__r${revision}`, controlRevision = revision } = {}) => {
      const current = await currentOf(db)
      const batch = writeBatch(db)
      batch.set(control(db), { ...current, revision: controlRevision, updatedAt: serverTimestamp() })
      batch.set(hist(db, id), historyDoc({ revision, ...history }))
      return batch.commit()
    }

    it('admin grava o controle e o registro no mesmo lote, e le, consulta por controlId e lista', async () => {
      await seedControl()
      const db = admin()
      await assertSucceeds(writeBoth(db))
      const saved = (await assertSucceeds(getDoc(hist(db, 'proc-1__r2')))).data()
      expect(saved).toMatchObject({ controlId: 'proc-1', revision: 2, kind: 'valores', auto: false })
      const found = await assertSucceeds(getDocs(query(collection(db, 'controlHistory'), where('controlId', '==', 'proc-1'))))
      expect(found.docs.map((item) => item.id)).toEqual(['proc-1__r2'])
      await assertSucceeds(getDocs(collection(db, 'controlHistory')))
    })

    it('criacao (r1): controle novo e registro r1 no mesmo lote passam', async () => {
      const db = admin()
      const batch = writeBatch(db)
      batch.set(control(db, 'proc-9'), controlDoc({ processId: 'proc-9' }))
      batch.set(hist(db, 'proc-9__r1'), historyDoc({ controlId: 'proc-9', revision: 1, kind: 'criacao', changes: [], summary: 'Controle criado a partir do processo em Chegadas' }))
      await assertSucceeds(batch.commit())
    })

    it('a transacao (caminho real do cliente: get + set do controle + set do registro) passa', async () => {
      await seedControl()
      const db = admin()
      await assertSucceeds(
        runTransaction(db, async (transaction) => {
          const snapshot = await transaction.get(control(db))
          transaction.set(control(db), { ...snapshot.data(), revision: 2, updatedAt: serverTimestamp() })
          transaction.set(hist(db, 'proc-1__r2'), historyDoc())
        })
      )
    })

    it('PONTO OBRIGATORIO: o registro SEM a gravacao do controle na mesma operacao e negado (controle ainda na revisao 1)', async () => {
      await seedControl()
      await assertFails(setDoc(hist(admin(), 'proc-1__r2'), historyDoc()))
    })

    it('revisao do registro diferente da do controle gravado junto e negada', async () => {
      await seedControl()
      await assertFails(writeBoth(admin(), { revision: 2, controlRevision: 3 }))
    })

    // Rodada 2: o getAfter tem que comparar com IGUALDADE. Aqui o controle grava a revisao 2 (valida para as rules de controls) e so o
    // registro destoa: com `>=` no lugar de `==`, o registro de revisao menor passaria.
    it('registro de revisao MENOR que a do controle gravado junto e negado (controle r2, registro r1)', async () => {
      await seedControl()
      await assertFails(writeBoth(admin(), { revision: 1, controlRevision: 2 }))
    })

    it('registro de revisao MAIOR que a do controle gravado junto e negado (controle r2, registro r3)', async () => {
      await seedControl()
      await assertFails(writeBoth(admin(), { revision: 3, controlRevision: 2 }))
    })

    it('controle gravado junto na revisao N e registro rN passam (a igualdade exata e a unica que vale)', async () => {
      await seedControl()
      await assertSucceeds(writeBoth(admin(), { revision: 2, controlRevision: 2 }))
    })

    it('controle inexistente: registro negado (getAfter sem documento)', async () => {
      await assertFails(setDoc(hist(admin(), 'proc-404__r1'), historyDoc({ controlId: 'proc-404', revision: 1 })))
    })

    it('LIMITE DOCUMENTADO: registro de uma revisao que o controle JA tem passa (repara um registro que faltou; nunca cria revisao inexistente)', async () => {
      await seedControl('proc-1', { revision: 5 })
      await assertSucceeds(setDoc(hist(admin(), 'proc-1__r5'), historyDoc({ revision: 5 })))
      await assertFails(setDoc(hist(admin(), 'proc-1__r6'), historyDoc({ revision: 6 })))
    })

    it('o controle sozinho continua passando nas rules (a garantia "toda gravacao tem registro" e do cliente: unico caminho = controlsRepository)', async () => {
      await seedControl()
      const db = admin()
      const current = await currentOf(db)
      await assertSucceeds(setDoc(control(db), { ...current, revision: 2, updatedAt: serverTimestamp() }))
    })

    describe('mutantes negados (cada um com o controle gravado junto, para o unico defeito ser o do registro)', () => {
      const denied = [
        ['id diferente de controlId__r<revisao>', { id: 'proc-1__r9' }],
        ['id sem o prefixo do controle', { id: 'outro__r2' }],
        ['revisao com 0 ou nao inteira', { history: { revision: 1.5 }, id: 'proc-1__r1.5', controlRevision: 2 }],
        ['kind desconhecido', { history: { kind: 'outro' } }],
        ['changes com 31 itens', { history: { changes: Array.from({ length: 31 }, () => ({ field: 'f', label: 'l', before: 'a', after: 'b' })) } }],
        ['summary vazio', { history: { summary: '' } }],
        ['summary com 301 caracteres', { history: { summary: 'x'.repeat(301) } }],
        ['actorId de outro uid', { history: { actorId: 'outro-uid' } }],
        ['at diferente de request.time', { history: { at: Timestamp.fromDate(new Date(2020, 0, 1)) } }],
        ['chave a mais', { history: { extra: 1 } }],
        ['event com 41 caracteres', { history: { event: 'e'.repeat(41) } }],
        ['actorName com 121 caracteres', { history: { actorName: 'n'.repeat(121) } }],
        ['auto que nao e booleano', { history: { auto: 'sim' } }],
        ['truncated que nao e booleano', { history: { truncated: 1 } }],
        ['changes que nao e lista', { history: { changes: 'lixo' } }],
        ['schemaVersion 2', { history: { schemaVersion: 2 } }],
        ['controlId diferente do controle gravado junto', { history: { controlId: 'proc-2' }, id: 'proc-2__r2' }],
      ]
      for (const [label, options] of denied) {
        it(`${label}`, async () => {
          await seedControl()
          await assertFails(writeBoth(admin(), options))
        })
      }

      for (const key of ['schemaVersion', 'controlId', 'revision', 'kind', 'auto', 'summary', 'changes', 'truncated', 'actorId', 'at']) {
        it(`chave obrigatoria ausente: ${key}`, async () => {
          await seedControl()
          const db = admin()
          const current = await currentOf(db)
          const batch = writeBatch(db)
          batch.set(control(db), { ...current, revision: 2, updatedAt: serverTimestamp() })
          const { [key]: omitted, ...rest } = historyDoc()
          void omitted
          batch.set(hist(db, 'proc-1__r2'), rest)
          await assertFails(batch.commit())
        })
      }

      it('event e actorName sao opcionais: sem eles passa, com eles (<= 40 e <= 120) tambem', async () => {
        await seedControl()
        const db = admin()
        const current = await currentOf(db)
        const batch = writeBatch(db)
        batch.set(control(db), { ...current, revision: 2, updatedAt: serverTimestamp() })
        const { actorName: omitted, ...rest } = historyDoc({ event: 'cargoReportSent', auto: true })
        void omitted
        batch.set(hist(db, 'proc-1__r2'), rest)
        await assertSucceeds(batch.commit())
      })

      it('30 linhas de changes e summary de 300 caracteres passam (os tetos exatos)', async () => {
        await seedControl()
        await assertSucceeds(
          writeBoth(admin(), { history: { summary: 'x'.repeat(300), changes: Array.from({ length: 30 }, () => ({ field: 'f', label: 'l', before: 'a', after: 'b' })) } })
        )
      })
    })

    it('update e delete negados (so acrescimo), ate para o admin e para o mesmo registro', async () => {
      await seedControl()
      const db = admin()
      await assertSucceeds(writeBoth(db))
      await assertFails(setDoc(hist(db, 'proc-1__r2'), historyDoc({ summary: 'editado' })))
      await assertFails(deleteDoc(hist(db, 'proc-1__r2')))
      await seed((raw) => setDoc(hist(raw, 'proc-1__r3'), { ...historyDoc({ revision: 3 }), at: Timestamp.fromDate(new Date(2026, 10, 2)) }))
      await assertFails(setDoc(hist(db, 'proc-1__r3'), historyDoc({ revision: 3 })))
      await assertFails(deleteDoc(hist(db, 'proc-1__r3')))
    })

    it('lote de importacao: 10 controles + 10 registros (20 acessos getAfter nao passam de 10) passa', async () => {
      const db = admin()
      const batch = writeBatch(db)
      for (let index = 0; index < 10; index += 1) {
        const id = `proc-${index}`
        batch.set(control(db, id), controlDoc({ processId: id }))
        batch.set(hist(db, `${id}__r1`), historyDoc({ controlId: id, revision: 1, kind: 'importacao', auto: true, changes: [], summary: 'Criado pela importacao da planilha' }))
      }
      await assertSucceeds(batch.commit())
    })

    describe('perfis sem acesso: get, list e create negados', () => {
      const profiles = [
        ['user', { email: 'user@sqquimica.com', role: 'user', status: 'Ativo' }],
        ['logistica', { email: 'log@sqquimica.com', role: 'logistica', status: 'Ativo' }],
        ['tecnico', { email: 'tec@sqquimica.com', role: 'tecnico', status: 'Ativo' }],
        ['faturamento', { email: 'fat@sqquimica.com', role: 'faturamento', status: 'Ativo' }],
        ['compras', { email: 'compras@sqquimica.com', role: 'compras', status: 'Ativo' }],
        ['viewer', { email: 'viewer@sqquimica.com', role: 'viewer', status: 'Ativo' }],
        ['admin Pendente', { email: 'admin@sqquimica.com', role: 'admin', status: 'Pendente' }],
        ['admin com e-mail fora de @sqquimica.com', { email: 'admin@gmail.com', role: 'admin', status: 'Ativo' }],
        ['sem claims', { email: 'sem@sqquimica.com' }],
      ]
      for (const [label, claims] of profiles) {
        it(`${label}`, async () => {
          await seedControl()
          await seed((raw) => setDoc(hist(raw, 'proc-1__r2'), { ...historyDoc(), at: Timestamp.fromDate(new Date(2026, 10, 2)) }))
          const db = ctx('intruso-1', claims)
          await assertFails(getDoc(hist(db, 'proc-1__r2')))
          await assertFails(getDocs(collection(db, 'controlHistory')))
          await assertFails(getDocs(query(collection(db, 'controlHistory'), where('controlId', '==', 'proc-1'))))
          const batch = writeBatch(db)
          batch.set(control(db), controlDoc({ revision: 2 }))
          batch.set(hist(db, 'proc-1__r3'), historyDoc({ revision: 3, actorId: 'intruso-1' }))
          await assertFails(batch.commit())
          // Registro SOZINHO de uma revisao que o controle ja tem (getAfter passaria): so o perfil barra.
          await assertFails(setDoc(hist(db, 'proc-1__r1'), historyDoc({ revision: 1, actorId: 'intruso-1' })))
        })
      }

      it('anonimo nao le nem grava', async () => {
        await seedControl()
        const db = testEnv.unauthenticatedContext().firestore()
        await assertFails(getDoc(hist(db, 'proc-1__r2')))
        await assertFails(getDocs(collection(db, 'controlHistory')))
        await assertFails(setDoc(hist(db, 'proc-1__r1'), historyDoc({ revision: 1 })))
      })
    })
  })
})
