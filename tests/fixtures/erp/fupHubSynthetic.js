// Fixtures SINTETICAS da leitura da FUP pelo ADMB Hub (views `comex.vw_fup*`). Nenhum dado real:
// fornecedores gregos fictícios, pedidos 900001+, ids 990001+, NFs 700001+. NUNCA usar pedido, id, NF, navio ou
// quantidade de producao aqui (o repositorio e' publico).
//
// As linhas saem no formato que o SELECT de `fupHubMapping.js` entrega ao driver: datas e timestamps ja em texto
// (`::text`), `bigint`/`numeric` como STRING (como o `pg` devolve), `int` como number.
//
// Colunas financeiras e `ped_*` saem com SENTINELAS: se qualquer saida do operacional contiver uma delas,
// o teste reprova.

export const HUB_FINANCIAL_SENTINELS = Object.freeze({
  text: 'FIN-SENTINEL-HUB-5519',
  numeric: '987654.3210',
  date: '2099-12-31',
})

// Rodada sintetica da carga: `dados_carga_gateway_fim` em Brasilia (sem fuso).
export const HUB_SYNTHETIC_AS_OF = '2099-01-15 08:57:03'

let sequence = 0

// Linha crua da `vw_fup` (55 colunas; `payment_term` saiu da view e vive so' em `vw_fup_financeiro`). Padrao: item embarcado, com NF multipla e acentos.
export function makeHubOperationalRaw(overrides = {}) {
  sequence += 1
  const id = 990000 + sequence
  return {
    item_ped_cp_id: String(id),
    pedido: String(900000 + sequence),
    data_po: '2098-11-03',
    ped_status: 1,
    status_nf: 'Recebido Parcial',
    po: `ALFA SEA 9${String(sequence).padStart(2, '0')}-99`,
    exportador: 'ALFA CHEM',
    exportador_razao: 'ALFA CHEMICALS FICTICIA LTDA',
    cod_sq: `SQ-${id}`,
    nome_comercial: 'Ácido Cítrico Sintético',
    ncm: '29181400',
    ipi_ncm: '9.7500',
    ipi_item: '3.2500',
    ii: '14.3000',
    qtd: '1250.500',
    moeda: HUB_FINANCIAL_SENTINELS.text,
    moeda_nome: HUB_FINANCIAL_SENTINELS.text,
    ref_fornecedor: `REF-${id}`,
    exc_ipi: '',
    invoice: `INV-${id}`,
    tracking: '',
    navio: 'OMEGA STAR/V.123',
    etd: '04/12/2098 00:00:00',
    etd_data: '2098-12-04',
    etd_12: '04/12/2098',
    eta: '20/01/2099 00:00:00',
    eta_data: '2099-01-20',
    bl: `BL${id}`,
    ref_embarque: 'FCL - CFR HAMBURG',
    prontidao: 'ASAP',
    pol: 'São Paulo',
    pod: 'Itajaí',
    di_num: `99/${String(id).slice(-6)}-0`,
    di_qtd: 1,
    di_emissao: '2099-01-22',
    di_cotacao: '2099-01-21',
    nf_num: '700001 / 700002',
    nf_qtd: 2,
    nf_emissao: '2099-01-25',
    eta_final: '2099-01-27',
    nf_num_pedido: '700001',
    nf_qtd_pedido: 2,
    nf_por_item: false,
    ped_data_hora_aprov1: '2098-11-03 10:00:00',
    ped_data_hora_aprov2: '2098-11-03 10:30:00',
    ped_data_hora_incl: '2098-11-02 09:00:00',
    ped_data_hora_reaprov1: '',
    ped_data_hora_reaprov2: '',
    ped_data_hora_ult_alt: '2098-12-01 16:20:45',
    ped_stac_data_hora_ult_alt: '2098-12-01 16:20:45',
    ped_usuario_ult_alt_id: 99,
    carga_gateway_inicio: '2099-01-15 08:40:00',
    carga_gateway_fim: HUB_SYNTHETIC_AS_OF,
    alterado_em: '2099-01-15 11:57:03+00',
    atualizado_em: '2099-01-15 11:57:03+00',
    ...overrides,
  }
}

// Linha crua da `vw_fup_financeiro` (19 colunas), valores todos sinteticos.
export function makeHubFinanceRaw(overrides = {}) {
  return {
    item_ped_cp_id: '990001',
    pedido: '900001',
    moeda: 'U$',
    qtd: '1250.500',
    preco_fob: '1.2345000000',
    item_frete: '0.1000000000',
    adi_frete: '0.98',
    adi_frete_bruto: '0.9750',
    preco_cfr: '2.21',
    total: '1543.7452',
    ptax: '5.1234',
    payment_term: '30/60 DDL',
    pagto_dias_maior: 60,
    pagto_parcelas: 2,
    pagto_dias_soma: 90,
    pagto_dias_lista: '30/60',
    vencimento_soma: '2099-03-05',
    vencimento_ultima_parcela: '2099-02-03',
    carga_gateway_fim: HUB_SYNTHETIC_AS_OF,
    ...overrides,
  }
}

// Linha crua da `vw_fup_sync` (1 linha). Os `timestamptz` ja saem convertidos para Brasilia pelo SELECT.
export function makeHubSyncRaw(overrides = {}) {
  return {
    ultima_rodada_em: '2099-01-15 08:05:12.345678',
    ultima_rodada_status: 'ok',
    ultima_rodada_motivo: '',
    dados_carga_gateway_inicio: '2099-01-15 08:40:00.123',
    dados_carga_gateway_fim: HUB_SYNTHETIC_AS_OF,
    dados_sincronizados_em: '2099-01-15 08:58:30.5',
    linhas_lidas: 12,
    novos: 1,
    alterados: 2,
    inativados: 0,
    itens_ativos: '12',
    ...overrides,
  }
}

// Linha crua da consulta de impressao digital (1 linha): contagem como texto e md5 FICTICIOS (nao sao hash de dado real).
export function makeHubFingerprintRaw(overrides = {}) {
  return {
    op_count: '12',
    op_hash: '0'.repeat(32),
    fin_count: '12',
    fin_hash: '1'.repeat(32),
    ...overrides,
  }
}

// Nomes das 55 colunas da `vw_fup` e das 19 de `vw_fup_financeiro` na fixture (para a checagem de colunas).
export const HUB_OPERATIONAL_FIELDS = Object.keys(makeHubOperationalRaw())
export const HUB_FINANCE_FIELDS = Object.keys(makeHubFinanceRaw())
export const HUB_SYNC_FIELDS = Object.keys(makeHubSyncRaw())
export const HUB_FINGERPRINT_FIELDS = Object.keys(makeHubFingerprintRaw())
