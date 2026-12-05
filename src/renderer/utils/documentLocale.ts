import type { LocaleName } from '@common/i18n'

const rtlLocales = new Set<LocaleName>(['ar'])

const langTags: Partial<Record<LocaleName, string>> = {
  zh_hant: 'zh-Hant',
  'zh-TW': 'zh-Hant',
}

/** Sets <html lang> and <html dir> so the layout and text follow the UI language. */
export function applyDocumentLocale(locale: LocaleName, doc: Document = document): void {
  const root = doc.documentElement
  root.lang = langTags[locale] ?? locale
  root.dir = rtlLocales.has(locale) ? 'rtl' : 'ltr'
}
