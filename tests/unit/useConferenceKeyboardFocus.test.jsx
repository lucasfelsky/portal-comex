// Tablet da Conferência: teclado virtual (visualViewport falso) liga ccf-kbd-open e centraliza o campo focado.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import useConferenceKeyboardFocus from '../../src/features/processes/useConferenceKeyboardFocus'

function Probe({ enabled = true, withScope = true, tag = 'input' }) {
  useConferenceKeyboardFocus(enabled)
  const Field = tag
  return withScope ? (
    <div className="ccf-page">
      <Field data-testid="field" />
    </div>
  ) : (
    <Field data-testid="field" />
  )
}

function makeViewport(height) {
  const viewport = new EventTarget()
  viewport.height = height
  return viewport
}

function setHeight(viewport, height) {
  viewport.height = height
  act(() => {
    viewport.dispatchEvent(new Event('resize'))
  })
}

const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')
let scrollSpy

beforeEach(() => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 1280 })
  scrollSpy = vi.fn()
  Element.prototype.scrollIntoView = scrollSpy
})

afterEach(() => {
  if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport)
  else delete window.visualViewport
  document.body.className = ''
})

describe('useConferenceKeyboardFocus', () => {
  it('altura visível cai abaixo de 75%: liga ccf-kbd-open e centraliza o campo focado; ao voltar desliga', () => {
    const viewport = makeViewport(1280)
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    const { getByTestId } = render(<Probe />)
    getByTestId('field').focus()

    setHeight(viewport, 600)
    expect(document.body).toHaveClass('ccf-kbd-open')
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' })

    scrollSpy.mockClear()
    setHeight(viewport, 1280)
    expect(document.body).not.toHaveClass('ccf-kbd-open')
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('campo da folha (.ccf-psheet) e select também são centralizados', () => {
    const viewport = makeViewport(1280)
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    const { getByTestId } = render(
      <div className="ccf-psheet">
        <select data-testid="sel" />
        <Probe withScope={false} />
      </div>
    )
    getByTestId('sel').focus()
    setHeight(viewport, 600)
    expect(scrollSpy).toHaveBeenCalledWith({ block: 'center' })
  })

  it('campo fora de .ccf-page / .ccf-psheet: liga a classe mas não rola', () => {
    const viewport = makeViewport(1280)
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    const { getByTestId } = render(<Probe withScope={false} />)
    getByTestId('field').focus()
    setHeight(viewport, 600)
    expect(document.body).toHaveClass('ccf-kbd-open')
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('elemento focado que não é campo (botão): não rola', () => {
    const viewport = makeViewport(1280)
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    const { getByTestId } = render(<Probe tag="button" />)
    getByTestId('field').focus()
    setHeight(viewport, 600)
    expect(scrollSpy).not.toHaveBeenCalled()
  })

  it('enabled=false: não ouve nem liga nada', () => {
    const viewport = makeViewport(1280)
    const add = vi.spyOn(viewport, 'addEventListener')
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    render(<Probe enabled={false} />)
    expect(add).not.toHaveBeenCalled()
    setHeight(viewport, 600)
    expect(document.body).not.toHaveClass('ccf-kbd-open')
  })

  it('sem visualViewport: não lança', () => {
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined })
    expect(() => render(<Probe />)).not.toThrow()
    expect(document.body).not.toHaveClass('ccf-kbd-open')
  })

  it('unmount remove a classe e o listener', () => {
    const viewport = makeViewport(1280)
    const remove = vi.spyOn(viewport, 'removeEventListener')
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
    const { unmount } = render(<Probe />)
    setHeight(viewport, 600)
    expect(document.body).toHaveClass('ccf-kbd-open')
    unmount()
    expect(document.body).not.toHaveClass('ccf-kbd-open')
    expect(remove).toHaveBeenCalledWith('resize', expect.any(Function))
  })
})
