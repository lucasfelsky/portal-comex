export const processCategoryOptions = ['FCL', 'LCL', 'AEREO', 'CONSOLIDADO']

export function isMaritimeCategory(category) {
  return category === 'FCL' || category === 'LCL' || category === 'CONSOLIDADO'
}

export function isAirCategory(category) {
  return category === 'AEREO'
}

export function isRestrictedCategory(category) {
  return category === 'FCL' || category === 'LCL' || category === 'AEREO'
}

function normalizePortText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
}

// LCL que atraca em um porto diferente do destino final e segue por DTA.
// Gatilho: categoria LCL + berthPort preenchido + berthPort != destination
// (texto normalizado: sem acento, trim, minusculas).
export function isLclDtaTransit(process) {
  if (!process || typeof process !== 'object') return false
  if (process.category !== 'LCL') return false
  const berthPort = normalizePortText(process.berthPort)
  if (!berthPort) return false
  return berthPort !== normalizePortText(process.destination)
}

export function shouldShowContainerQuantity(category) {
  return category !== 'AEREO' && category !== 'LCL'
}