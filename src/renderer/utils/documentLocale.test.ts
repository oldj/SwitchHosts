import { describe, expect, it } from 'vitest'
import { applyDocumentLocale } from './documentLocale'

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
})
