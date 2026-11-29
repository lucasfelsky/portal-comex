// Ponte para a sub-aba Chegadas › Prazos (rota `/prazos`, C5.5, criada no App.jsx). `PRAZOS_PAGE_READY` liga os botões "Abrir Prazos"
// (aba do controle e aba do processo); com a rota criada fica true.
export const PRAZOS_ROUTE = '/prazos'
export const PRAZOS_PAGE_READY = true

// `state` do `navigate`/`<Link>`: a sub-aba prefiltra pelo processo e rola até o cartão dele.
export const prazosLinkState = (controlId) => ({ focusControlId: controlId })
