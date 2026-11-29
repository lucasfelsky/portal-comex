// Contagem com singular/plural correto em pt-BR (texto de tela do Controle). Módulo puro.
//   plural(1, 'PO', 'POs')            -> '1 PO'
//   plural(0, 'item', 'itens')        -> '0 itens'     (zero é plural, como no resto do app)
//   plural(2, 'contêiner')            -> '2 contêineres' só se o plural for passado; sem ele acrescenta "s"
// Só o número 1 (inteiro) é singular: 1,5 e -1 saem no plural.
export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

// Só a palavra (para quando o número vem formatado por fora).
export function pluralWord(count, one, many = `${one}s`) {
  return count === 1 ? one : many
}
