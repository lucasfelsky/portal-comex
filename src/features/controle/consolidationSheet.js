// Planilha do DBCorp anexada no modal "Novo controle" (Consolidada). Lida SÓ no navegador: nada vai ao Firestore. As
// linhas normalizadas (sem coluna financeira: o leitor do ERP já as descarta) ficam numa variável de MÓDULO, só na sessão
// do navegador, para o cartão "Consolidada" mostrar "N disponíveis" e para reabrir o modal sem reanexar o arquivo.
// O cache NÃO sobrevive à sessão: o AuthContext chama `clearConsolidationSheetCache` no logout.
// O leitor, o normalizador e o `xlsx` entram por `import()` dinâmico: este módulo é importado pelo AuthContext (só para
// limpar o cache) e não pode puxar nada para o bundle inicial.

const MAX_ROWS = 5000

let cachedSheet = null

// -> { fileName, rowCount, rows } | null
export function getCachedConsolidationSheet() {
  return cachedSheet
}

export function clearConsolidationSheetCache() {
  cachedSheet = null
}

// Lê o .xlsx (até 10 MB e 5.000 linhas, limites do leitor), normaliza e guarda na sessão. Falha (arquivo inválido, grande
// demais, coluna de data irreconhecível) lança Error com texto em português e NÃO troca a planilha anterior.
// -> { fileName, rowCount, rows }
export async function readConsolidationSheet(file) {
  const [{ readDbcorpWorkbook }, { normalizeErpItemRows }] = await Promise.all([
    import('../erp/readDbcorpWorkbook'),
    import('../erp/erpItemRow'),
  ])
  const loaded = await readDbcorpWorkbook(file, { maxRows: MAX_ROWS })
  const normalized = normalizeErpItemRows(loaded.rows, { source: 'dbcorp-xlsx' })
  if (normalized.blocking) throw new Error(normalized.blocking.message)
  cachedSheet = {
    fileName: String(loaded.meta?.fileName || file?.name || ''),
    rowCount: Number.isFinite(loaded.meta?.rowCount) ? loaded.meta.rowCount : loaded.rows.length,
    rows: normalized.rows,
  }
  return cachedSheet
}
