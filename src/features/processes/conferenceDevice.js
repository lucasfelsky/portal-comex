// Aba Conferência: qual aparelho está na tela. Módulo puro (constantes e decisão), sem React.
// - celular: até 720 px (a barra de baixo existe);
// - tablet de toque: 721 a 1366 px com `pointer: coarse` (Galaxy Tab em retrato e paisagem);
// - computador com mouse (qualquer largura > 720 px) não entra: vê o aviso "Ir para Chegadas".
// A paisagem larga (>= 1041 px, onde a sidebar fixa do desktop aparece) ganha o master-detail.

export const CONFERENCE_PHONE_QUERY = '(max-width: 720px)'
export const CONFERENCE_TABLET_QUERY = '(min-width: 721px) and (max-width: 1366px) and (pointer: coarse)'
export const CONFERENCE_WIDE_QUERY = '(min-width: 1041px)'

// Classes ligadas no <body> pelos hooks da conferência no tablet (o CSS está em src/conference-tablet.css).
export const CONFERENCE_BODY_TABLET_CLASS = 'ccf-tablet'
export const CONFERENCE_BODY_TABLET_WIDE_CLASS = 'ccf-tablet-wide'
export const CONFERENCE_BODY_KEYBOARD_CLASS = 'ccf-kbd-open'

// Celular vence o tablet (as duas faixas não se sobrepõem na prática; a regra só deixa isso explícito).
export function resolveConferenceDevice({ isPhone, isTablet }) {
  if (isPhone) return 'phone'
  if (isTablet) return 'tablet'
  return null
}
