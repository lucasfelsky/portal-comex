// Quais processos a integracao Next Shipping atende: so' os cujo agente de carga (`forwarderName`, texto livre) e' a Next.
// Espelho de conteudo IDENTICO: `src/features/processes/nextShippingEligibility.js` (o deploy empacota so' `functions/`,
// entao o front nao importa de la'); `tests/unit/nextShippingEligibility.test.js` compara os dois arquivos.
// ZERO imports: modulo puro, sem SDK e sem rede.
//
// Regra: o nome do agente, sem acento/caixa, tem a palavra inteira "next" ("NEXT", "Next Shipping", "NEXT SHIPPING LTDA").
// Palavras que apenas comecam com "next" (ex.: "Nextel") nao casam.

function normalizeComparable(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
}

export function isNextShippingForwarder(process) {
  const words = normalizeComparable(process?.forwarderName).split(/[^a-z0-9]+/)
  return words.includes('next')
}
