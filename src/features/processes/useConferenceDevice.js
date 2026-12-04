import { useEffect, useState } from 'react'
import useMediaQuery from '../../hooks/useMediaQuery'
import {
  CONFERENCE_BODY_TABLET_CLASS,
  CONFERENCE_BODY_TABLET_WIDE_CLASS,
  CONFERENCE_PHONE_QUERY,
  CONFERENCE_TABLET_QUERY,
  CONFERENCE_WIDE_QUERY,
  resolveConferenceDevice,
} from './conferenceDevice'

// Aparelho da aba Conferência, travado na montagem da página: girar o celular ou o tablet no meio da conferência não
// desmonta a tela nem perde o que foi digitado (só as classes de CSS acompanham a largura atual).
// Devolve `deviceAtEntry` ('phone' | 'tablet' | null, fixo), `isPhoneNow` (<= 720 px agora) e `isWide` (>= 1041 px agora).
// Só no tablet liga `ccf-tablet` (e `ccf-tablet-wide` na paisagem larga) no <body>; o cleanup desliga no unmount.
export default function useConferenceDevice() {
  const isPhoneNow = useMediaQuery(CONFERENCE_PHONE_QUERY)
  const isTabletNow = useMediaQuery(CONFERENCE_TABLET_QUERY)
  const isWide = useMediaQuery(CONFERENCE_WIDE_QUERY)
  const [deviceAtEntry] = useState(() => resolveConferenceDevice({ isPhone: isPhoneNow, isTablet: isTabletNow }))
  const isTablet = deviceAtEntry === 'tablet'

  useEffect(() => {
    if (!isTablet) return undefined
    document.body.classList.add(CONFERENCE_BODY_TABLET_CLASS)
    return () => document.body.classList.remove(CONFERENCE_BODY_TABLET_CLASS)
  }, [isTablet])

  useEffect(() => {
    if (!isTablet || !isWide) return undefined
    document.body.classList.add(CONFERENCE_BODY_TABLET_WIDE_CLASS)
    return () => document.body.classList.remove(CONFERENCE_BODY_TABLET_WIDE_CLASS)
  }, [isTablet, isWide])

  return { deviceAtEntry, isPhoneNow, isWide }
}
