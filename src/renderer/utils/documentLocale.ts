import type { LocaleName } from '@common/i18n'

const rtlLocales = new Set<LocaleName>(['ar'])

const langTags: Partial<Record<LocaleName, string>> = {
  zh_hant: 'zh-Hant',
  'zh-TW': 'zh-Hant',
}

/** Windows that are not mirrored yet. The find window keeps an LTR layout for now. */
const ltrOnlyRoutes = new Set(['/find'])

/** True when the hash route (for example `#/find`) belongs to a window that stays LTR. */
export function isLtrOnlyRoute(hash: string): boolean {
  const path = hash.replace(/^#/, '').split('?')[0]
  return ltrOnlyRoutes.has(path)
}

/**
 * Sets <html lang> and <html dir> so the layout and text follow the UI language.
 * Windows that are not mirrored yet (the find window) pass `ltrOnly` to keep `dir` LTR.
 */
export function applyDocumentLocale(
  locale: LocaleName,
  doc: Document = document,
  options: { ltrOnly?: boolean } = {},
): void {
  const root = doc.documentElement
  root.lang = langTags[locale] ?? locale
  root.dir = !options.ltrOnly && rtlLocales.has(locale) ? 'rtl' : 'ltr'
}
