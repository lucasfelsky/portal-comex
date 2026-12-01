// Icones SVG inline (Sprint 11 / polish). Inspirado em Heroicons outline.
// Stroke 1.75, viewBox 24x24, currentColor para herdar cor do contexto.
//
// Por que SVG inline e nao <img>?
// - Cor herda de currentColor (combina com estados active/hover)
// - Sem requests extras de rede
// - Sem dependencia externa (sem lucide-react, sem @heroicons)
// - Tree-shake friendly: so' os icones usados sao incluidos no bundle
//
// API:
//   <Icon name="dashboard" />
//   <Icon name="dashboard" size={20} />

const ICONS = {
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01A1.7 1.7 0 0 0 10 4.09V4a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01c.26.63.87 1.04 1.56 1.04H21a2 2 0 1 1 0 4h-.09c-.69 0-1.3.41-1.51 1.03Z" />
    </>
  ),
  dashboard: (
    <>
      <rect x="3" y="3" width="7" height="9" rx="1.5" />
      <rect x="14" y="3" width="7" height="5" rx="1.5" />
      <rect x="14" y="12" width="7" height="9" rx="1.5" />
      <rect x="3" y="16" width="7" height="5" rx="1.5" />
    </>
  ),
  news: (
    <>
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h13A2.5 2.5 0 0 1 21 7.5v9A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z" />
      <path d="M3 8.5h18" />
      <path d="M7 12h6" />
      <path d="M7 15.5h4" />
    </>
  ),
  arrivals: (
    <>
      <path d="M3 17h13V7H3v10Z" />
      <path d="M16 11h4l1 3v3h-5" />
      <circle cx="6.5" cy="18.5" r="1.5" />
      <circle cx="18.5" cy="18.5" r="1.5" />
    </>
  ),
  admin: (
    <>
      <path d="M12 3.5 4.5 6.5v5.5c0 4 3.2 7.4 7.5 8.5 4.3-1.1 7.5-4.5 7.5-8.5v-5.5L12 3.5Z" />
      <path d="M9 12.2 11 14.2 15.2 9.8" />
    </>
  ),
  bell: (
    <>
      <path d="M6 8a6 6 0 0 1 12 0c0 5 1.5 6 1.5 6H4.5S6 13 6 8Z" />
      <path d="M10 17.5a2 2 0 0 0 4 0" />
    </>
  ),
  check: (
    <path d="M5 12.5 10 17.5 19 7.5" />
  ),
  // F16.8: ação de swipe "favoritar" (Chegadas).
  star: (
    <path d="m12 3 2.7 5.6 6.1.9-4.4 4.4 1 6.1L12 17l-5.4 3 1-6.1-4.4-4.4 6.1-.9Z" />
  ),
  'star-filled': (
    <path d="m12 3 2.7 5.6 6.1.9-4.4 4.4 1 6.1L12 17l-5.4 3 1-6.1-4.4-4.4 6.1-.9Z" fill="currentColor" />
  ),
  // F16.8: ações de swipe "arquivar" / "restaurar" (Chegadas, admin).
  archive: (
    <>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V8" />
      <path d="M10 12.5h4" />
    </>
  ),
  restore: (
    <>
      <path d="M3.5 9a8.5 8.5 0 1 1 1.1 6.6" />
      <path d="M3.5 4v5h5" />
    </>
  ),
  external: (
    <>
      <path d="M14 4.5h5.5V10" />
      <path d="M19 5l-9 9" />
      <path d="M19 14v5.5H4.5V5H10" />
    </>
  ),
  logout: (
    <>
      <path d="M9 5H5.5A1.5 1.5 0 0 0 4 6.5v11A1.5 1.5 0 0 0 5.5 19H9" />
      <path d="M16 16l4-4-4-4" />
      <path d="M20 12H10" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4l10-10-4-4L4 16v4Z" />
      <path d="M14 6l4 4" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15" />
      <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7" />
      <path d="M6 7l1 12.5A1.5 1.5 0 0 0 8.5 21h7a1.5 1.5 0 0 0 1.5-1.5L18 7" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </>
  ),
  // UX-6b-2 (D-2): cadeado do botao "Remover" travado (contêiner com coleta
  // agendada). Mesmo estilo do trash (stroke, sem preenchimento).
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  plus: (
    <>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11" />
      <path d="m7 11 5 5 5-5" />
      <path d="M5 20h14" />
    </>
  ),
  // F16.2: tab bar nova (Início / Menu).
  house: (
    <>
      <path d="m3.5 10.5 8.5-7 8.5 7" />
      <path d="M5.5 9v10.5h13V9" />
    </>
  ),
  person: (
    <>
      <circle cx="12" cy="8.4" r="3.6" />
      <path d="M4.8 20c.9-3.6 3.7-5.4 7.2-5.4s6.3 1.8 7.2 5.4" />
    </>
  ),
  // F15.2: categorias de processo na lista mobile (marítimo/aéreo).
  ship: (
    <>
      <path d="M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1s1.2 1 2.5 1c2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1" />
      <path d="M19.38 20A11.6 11.6 0 0 0 21 14l-9-4-9 4c0 2.9.94 5.34 2.81 7.76" />
      <path d="M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6" />
      <path d="M12 10v4" />
      <path d="M12 2v3" />
    </>
  ),
  plane: (
    <>
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </>
  ),
  // Marcas de carga do remake mobile (glifos do mock-up): inflamavel, perigosa, volume.
  flame: <path d="M12 3c1 3.2 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3.2 2-4.2.5 1.6 1.5 2.2 2 2.2 0-3-1-5 1-8z" />,
  hazard: (
    <>
      <path d="M12 2.5l9.5 9.5-9.5 9.5L2.5 12z" />
      <path d="M12 8v5M12 16v.1" />
    </>
  ),
  box: (
    <>
      <path d="M3 7l9-4 9 4v10l-9 4-9-4z" />
      <path d="M3 7l9 4 9-4M12 11v10" />
    </>
  ),
  // Porto do card de Chegadas no mobile (glifo do mock-up).
  anchor: (
    <>
      <circle cx="12" cy="5" r="2" />
      <path d="M12 7v14M5 12H3a9 9 0 0 0 18 0h-2M8 11h8" />
    </>
  ),
  chevron: <path d="m9 6 6 6-6 6" />,
  'chevron-left': <path d="m15 6-6 6 6 6" />,
  'chevron-right': <path d="m9 6 6 6-6 6" />,
  dollar: (
    <>
      <path d="M12 3v18" />
      <path d="M16 7.5C16 6 14.5 5 12 5s-4 1-4 2.5S9.5 10 12 10s4 1 4 2.5S14.5 15 12 15s-4-1-4-2.5" />
    </>
  ),
  trend: (
    <>
      <path d="m4 16 5-5 4 4 7-8" />
      <path d="M20 7h-4" />
      <path d="M20 7v4" />
    </>
  ),
  sparkle: (
    <>
      <path d="M12 4v3" />
      <path d="M12 17v3" />
      <path d="M4 12h3" />
      <path d="M17 12h3" />
      <path d="m6.3 6.3 2.1 2.1" />
      <path d="m15.6 15.6 2.1 2.1" />
      <path d="m6.3 17.7 2.1-2.1" />
      <path d="m15.6 8.4 2.1-2.1" />
    </>
  ),
  inbox: (
    <>
      <path d="M3 13.5 5.5 5.5A1.5 1.5 0 0 1 7 4.5h10a1.5 1.5 0 0 1 1.5 1L21 13.5" />
      <path d="M3 13.5V19a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 19v-5.5h-5l-1 2h-4l-1-2H3Z" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.4 9.2a2.6 2.6 0 0 1 5.2.3c0 1.7-2.6 2.2-2.6 3.7" />
      <path d="M12 17h.01" />
    </>
  ),
  // C17 (toggle de tema): sol = claro, lua = escuro, circulo meio
  // preenchido = automatico (segue o sistema).
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.9 4.9 1.4 1.4" />
      <path d="m17.7 17.7 1.4 1.4" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m4.9 19.1 1.4-1.4" />
      <path d="m17.7 6.3 1.4-1.4" />
    </>
  ),
  moon: <path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z" />,
  'theme-auto': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 1 0 18Z" fill="currentColor" stroke="none" />
    </>
  ),
  // F18b-2 (E10): icones novos da aba "Documentos" redesenhada.
  upload: (
    <>
      <path d="M12 15V4" />
      <path d="m7 9 5-5 5 5" />
      <path d="M5 20h14" />
    </>
  ),
  refresh: (
    <>
      <path d="M4 4v5h5" />
      <path d="M20 20v-5h-5" />
      <path d="M5.5 9a7 7 0 0 1 12.3-3.2L20 8" />
      <path d="M18.5 15a7 7 0 0 1-12.3 3.2L4 16" />
    </>
  ),
  file: (
    <>
      <path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5A1.5 1.5 0 0 1 7 3.5Z" />
      <path d="M14 3.5V7a1 1 0 0 0 1 1h3.5" />
    </>
  ),
  flask: (
    <>
      <path d="M9.5 3.5h5" />
      <path d="M10.5 3.5v5.8L5.8 17a2 2 0 0 0 1.7 3h9a2 2 0 0 0 1.7-3l-4.7-7.7V3.5" />
      <path d="M8.2 14.5h7.6" />
    </>
  ),
  container: (
    <>
      <rect x="3.5" y="6" width="17" height="12" rx="1" />
      <path d="M8 6v12" />
      <path d="M16 6v12" />
      <path d="M3.5 12h17" />
    </>
  ),
  alert: (
    <>
      <path d="M12 3.5 21 19.5H3Z" />
      <path d="M12 10v4" />
      <path d="M12 16.8h.01" />
    </>
  ),
  history: (
    <>
      <circle cx="12" cy="13" r="8" />
      <path d="M12 9v4l3 2" />
      <path d="M8 3.5 5 5.8" />
      <path d="M16 3.5l3 2.3" />
    </>
  ),
  // Refino visual F2 (shell): glifos EXATOS dos mock-ups (Sidebar/Topbar/
  // Flutuantes .dc.html), em nomes novos para nao alterar os icones que o
  // resto do app (e o mobile) ja usa. O mock desenha com stroke 1.9: quem
  // consome passa strokeWidth={1.9}.
  'nav-dashboard': <path d="M3 4h7v8H3zM14 4h7v5h-7zM14 13h7v7h-7zM3 16h7v4H3z" />,
  'nav-arrivals': <path d="M3 17h18l-2 3H5zM5 17V9h14v8M9 9V5h6v4" />,
  'nav-news': <path d="M4 5h12v14H6a2 2 0 0 1-2-2zM16 9h4v8a2 2 0 0 1-2 2M8 9h4M8 13h4" />,
  'nav-admin': <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4" />,
  'bell-ring': <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10 21h4" />,
  // Nao perturbe (gaveta): sino cortado, mesmo corpo do 'bell-ring' + traco diagonal.
  'bell-off': <path d="M6 8a6 6 0 0 1 9-5.2M18 8c0 4 1.2 6 2 7.4M3 17s3-2 3-9M10 21h4M3 3l18 18" />,
  'search-field': (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
  'arrow-up-right': <path d="M7 17 17 7M8 7h9v9" />,
  'file-plus': <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M12 12v6M9 15h6" />,
  'logout-door': <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />,
  'theme-half': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  'chevron-down': <path d="m6 9 6 6 6-6" />,
  message: <path d="M21 12a8 8 0 0 1-11.8 7L3 21l2-6.2A8 8 0 1 1 21 12z" />,
  truck: <path d="M3 6h11v10H3zM14 10h4l3 3v3h-7M7 19a2 2 0 1 0 0-.1M17 19a2 2 0 1 0 0-.1" />,
  'alert-triangle': <path d="M12 3 2 20h20zM12 10v4M12 17h.01" />,
  doc: <path d="M14 3H6v18h12V7zM14 3v4h4M9 13h6M9 17h6" />,
  image: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 15 5-5 4 4 3-3 6 6" />
    </>
  ),
  // Refino F5a (Notificacoes.dc.html / Noticias.dc.html / AcessoEstados / Login /
  // AdminBarra / Processo): glifos exatos dos mock-ups.
  // Silenciar (pagina de notificacoes): sino cortado do mock (o 'bell-off' da F2
  // e' o da gaveta mobile).
  'bell-slash': <path d="M6 8a6 6 0 0 1 9.3-5M18 8c0 7 3 9 3 9H7M10 21h4M3 3l18 18" />,
  sliders: (
    <>
      <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
      <circle cx="16" cy="6" r="2" />
      <circle cx="10" cy="12" r="2" />
      <circle cx="18" cy="18" r="2" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3 7 9 6 9-6" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  // O mock so traz o olho aberto ("Mostrar senha"); o riscado e' o mesmo olho + diagonal.
  'eye-off': (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      <path d="M3 3l18 18" />
    </>
  ),
  more: (
    <>
      <circle cx="5" cy="12" r="1.8" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
      <circle cx="19" cy="12" r="1.8" fill="currentColor" stroke="none" />
    </>
  ),
  // Menu de linha do Relatorio de Carga (S9): duplicar, dividir em lotes, subir, descer, mover de PO.
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V6a2 2 0 0 1 2-2h9" />
    </>
  ),
  split: <path d="M12 3v7M12 10 5 21M12 10l7 11" />,
  'arrow-up': <path d="m6 15 6-6 6 6" />,
  'arrow-down': <path d="m6 9 6 6 6-6" />,
  move: <path d="M5 9h14M5 15h14" />,
  robot: (
    <>
      <rect x="4" y="7" width="16" height="12" rx="3" />
      <path d="M12 3v4M9 12h.01M15 12h.01M9 16h6" />
    </>
  ),
  // S9-F: aba Conferência. Prancheta com check, fechada (corpo + presilha + visto) e centrada na grade de 24: o glifo antigo
  // (visto solto + 4 traços) ficava desbalanceado e o selo do contador cobria a ponta do visto.
  'clipboard-check': (
    <>
      <rect x="8.5" y="2.5" width="7" height="3.5" rx="1" />
      <path d="M15.5 4.5H18a2 2 0 0 1 2 2V19a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2h2.5" />
      <path d="m8.8 13.4 2.4 2.4 4-4.4" />
    </>
  ),
  // S10-J1b: fotos de avaria por item (traços do mock aprovado).
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  paperclip: <path d="M20 11l-8 8a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8" />,
  // Conferência por item (Fatia B): pallet parcial (traço do mock v5).
  pallet: <path d="M3 17h18v3H3zM5 17v-4h14v4M8 13V8h8v5" />,
  // Conferência por item (Fatia C): "Iniciar agora" e "Finalizar agora" da descarga por unidade (traço do mock v5).
  play: <path d="M8 5v14l11-7z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  print: (
    <>
      <path d="M7 9V4h10v5" />
      <rect x="5" y="9" width="14" height="8" rx="2" />
      <path d="M8 14h8v6H8z" />
    </>
  ),
  // C2 do Controle: livro-caixa do mock-up v6 (ICON.ledger).
  ledger: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 7h8M8 11h2M12 11h2M8 15h2M12 15h2M16 11v4" />
    </>
  ),
  // C5 do Controle: gota da lavagem de contêiner (ICON.drop do mock-up v6).
  drop: <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" />,
  // C9 do Controle: seta "antes → depois" do Histórico (ICON.arrow do mock-up v8).
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  // C8 do Controle: barras de Análises (ICON.chart do mock-up v8).
  chart: <path d="M4 20V11M10 20V5M16 20v-6M22 20H2" />,
  // C3 do Controle: vínculo e sincronia do mock-up v6 (ICON.link e ICON.sync).
  link: (
    <>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </>
  ),
  sync: (
    <>
      <path d="M20 11a8 8 0 0 0-14-4M4 5v4h4" />
      <path d="M4 13a8 8 0 0 0 14 4M20 19v-4h-4" />
    </>
  ),
  // Previsão do Controle (mock-up "novo controle por modalidade"): aviso, consolidada (camadas) e carga fracionada.
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8v.01" />
    </>
  ),
  layers: <path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5" />,
  cargoLcl: (
    <>
      <rect x="3" y="7" width="18" height="11" rx="1.5" />
      <path d="M9 7v11M15 7v11M3 12h18" />
    </>
  ),
}

export default function Icon({ name, size = 18, className = '', strokeWidth = 1.75, ...rest }) {
  const path = ICONS[name]
  if (!path) return null
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      {...rest}
    >
      {path}
    </svg>
  )
}
