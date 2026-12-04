// Aba Conferência no tablet: lógica de faixa (celular / tablet de toque / computador), trava na entrada e classes do body.
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  CONFERENCE_PHONE_QUERY,
  CONFERENCE_TABLET_QUERY,
  CONFERENCE_WIDE_QUERY,
  resolveConferenceDevice,
} from '../../src/features/processes/conferenceDevice'
import useConferenceDevice from '../../src/features/processes/useConferenceDevice'

const originalMatchMedia = window.matchMedia

// matchMedia controlável que entende min-width, max-width e pointer; `set` avisa quem ouve (girar o aparelho).
function stubDevice({ width, pointer = 'fine' }) {
  const state = { width, pointer }
  const subscribers = new Set()
  const matchesFor = (query) => {
    const min = /min-width:\s*(\d+)px/.exec(query)
    const max = /max-width:\s*(\d+)px/.exec(query)
    const pointerMatch = /pointer:\s*(\w+)/.exec(query)
    if (min && state.width < Number(min[1])) return false
    if (max && state.width > Number(max[1])) return false
    if (pointerMatch && state.pointer !== pointerMatch[1]) return false
    return Boolean(min || max || pointerMatch)
  }
  window.matchMedia = (query) => ({
    get matches() {
      return matchesFor(query)
    },
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: (type, handler) => {
      if (type === 'change') subscribers.add({ query, handler })
    },
    removeEventListener: (type, handler) => {
      for (const item of [...subscribers]) if (item.handler === handler) subscribers.delete(item)
    },
    dispatchEvent: () => false,
  })
  return {
    set(next) {
      Object.assign(state, next)
      act(() => {
        subscribers.forEach(({ query, handler }) => handler({ matches: matchesFor(query), media: query }))
      })
    },
  }
}

afterEach(() => {
  window.matchMedia = originalMatchMedia
  document.body.className = ''
})

describe('resolveConferenceDevice', () => {
  it.each([
    [{ isPhone: true, isTablet: true }, 'phone'],
    [{ isPhone: true, isTablet: false }, 'phone'],
    [{ isPhone: false, isTablet: true }, 'tablet'],
    [{ isPhone: false, isTablet: false }, null],
  ])('%j -> %s', (input, expected) => {
    expect(resolveConferenceDevice(input)).toBe(expected)
  })

  it('as queries são exatamente as faixas combinadas (720 / 721 / 1041 / 1366 / coarse)', () => {
    expect(CONFERENCE_PHONE_QUERY).toBe('(max-width: 720px)')
    expect(CONFERENCE_TABLET_QUERY).toBe('(min-width: 721px) and (max-width: 1366px) and (pointer: coarse)')
    expect(CONFERENCE_WIDE_QUERY).toBe('(min-width: 1041px)')
  })
})

describe('useConferenceDevice: faixa', () => {
  it('800 px com toque: tablet em retrato', () => {
    stubDevice({ width: 800, pointer: 'coarse' })
    const { result } = renderHook(() => useConferenceDevice())
    expect(result.current).toEqual({ deviceAtEntry: 'tablet', isPhoneNow: false, isWide: false })
  })

  it('1280 px com toque: tablet em paisagem larga', () => {
    stubDevice({ width: 1280, pointer: 'coarse' })
    const { result } = renderHook(() => useConferenceDevice())
    expect(result.current).toEqual({ deviceAtEntry: 'tablet', isPhoneNow: false, isWide: true })
  })

  it('375 px: celular', () => {
    stubDevice({ width: 375, pointer: 'coarse' })
    const { result } = renderHook(() => useConferenceDevice())
    expect(result.current.deviceAtEntry).toBe('phone')
    expect(result.current.isPhoneNow).toBe(true)
  })

  it.each([1440, 1024])('%i px com mouse: computador (null)', (width) => {
    stubDevice({ width, pointer: 'fine' })
    const { result } = renderHook(() => useConferenceDevice())
    expect(result.current.deviceAtEntry).toBeNull()
  })

  it('1400 px com toque (acima de 1366): computador (null)', () => {
    stubDevice({ width: 1400, pointer: 'coarse' })
    const { result } = renderHook(() => useConferenceDevice())
    expect(result.current.deviceAtEntry).toBeNull()
  })
})

describe('useConferenceDevice: trava na entrada', () => {
  it('monta a 800 com toque e gira para 1280: continua tablet, isWide acompanha', () => {
    const device = stubDevice({ width: 800, pointer: 'coarse' })
    const { result } = renderHook(() => useConferenceDevice())
    expect(result.current.isWide).toBe(false)
    device.set({ width: 1280 })
    expect(result.current.deviceAtEntry).toBe('tablet')
    expect(result.current.isWide).toBe(true)
    device.set({ width: 800 })
    expect(result.current.deviceAtEntry).toBe('tablet')
    expect(result.current.isWide).toBe(false)
  })

  it('monta a 1440 com mouse e "redimensiona" para 800 com toque: continua null', () => {
    const device = stubDevice({ width: 1440, pointer: 'fine' })
    const { result } = renderHook(() => useConferenceDevice())
    device.set({ width: 800, pointer: 'coarse' })
    expect(result.current.deviceAtEntry).toBeNull()
  })
})

describe('useConferenceDevice: classes do body', () => {
  it('tablet liga ccf-tablet; ccf-tablet-wide acompanha isWide; as duas saem no unmount', () => {
    const device = stubDevice({ width: 800, pointer: 'coarse' })
    const { unmount } = renderHook(() => useConferenceDevice())
    expect(document.body).toHaveClass('ccf-tablet')
    expect(document.body).not.toHaveClass('ccf-tablet-wide')
    device.set({ width: 1280 })
    expect(document.body).toHaveClass('ccf-tablet-wide')
    device.set({ width: 800 })
    expect(document.body).not.toHaveClass('ccf-tablet-wide')
    device.set({ width: 1280 })
    expect(document.body).toHaveClass('ccf-tablet-wide')
    unmount()
    expect(document.body).not.toHaveClass('ccf-tablet')
    expect(document.body).not.toHaveClass('ccf-tablet-wide')
  })

  it('celular e computador: nenhuma classe é ligada', () => {
    stubDevice({ width: 375, pointer: 'coarse' })
    const phone = renderHook(() => useConferenceDevice())
    expect(document.body.className).toBe('')
    phone.unmount()
    stubDevice({ width: 1440, pointer: 'fine' })
    renderHook(() => useConferenceDevice())
    expect(document.body.className).toBe('')
  })
})
