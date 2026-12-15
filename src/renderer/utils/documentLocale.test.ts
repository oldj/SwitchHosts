import { describe, expect, it } from 'vitest'
import { applyDocumentLocale, isLtrOnlyRoute } from './documentLocale'

const fakeDocument = () => {
  const documentElement = { lang: '', dir: '' }
  return { doc: { documentElement } as unknown as Document, documentElement }
}

describe('applyDocumentLocale', () => {
  it('sets right-to-left direction for Arabic and left-to-right for other languages', () => {
    const { doc, documentElement } = fakeDocument()
    applyDocumentLocale('ar', doc)
    expect(documentElement.lang).toBe('ar')
    expect(documentElement.dir).toBe('rtl')

    applyDocumentLocale('en', doc)
    expect(documentElement.lang).toBe('en')
    expect(documentElement.dir).toBe('ltr')
  })

  it('uses a valid BCP 47 tag for Traditional Chinese', () => {
    const { doc, documentElement } = fakeDocument()
    applyDocumentLocale('zh_hant', doc)
    expect(documentElement.lang).toBe('zh-Hant')
    expect(documentElement.dir).toBe('ltr')
  })

  it('keeps left-to-right direction when the window is not mirrored yet', () => {
    const { doc, documentElement } = fakeDocument()
    applyDocumentLocale('ar', doc, { ltrOnly: true })
    expect(documentElement.lang).toBe('ar')
    expect(documentElement.dir).toBe('ltr')
  })

  it('keeps only the find window route LTR', () => {
    expect(isLtrOnlyRoute('#/find')).toBe(true)
    expect(isLtrOnlyRoute('#/find?q=1')).toBe(true)
    expect(isLtrOnlyRoute('#/')).toBe(false)
    expect(isLtrOnlyRoute('')).toBe(false)
    expect(isLtrOnlyRoute('#/tray')).toBe(false)
    expect(isLtrOnlyRoute('#/find-more')).toBe(false)
  })
})
