import type useI18n from '@renderer/models/useI18n'

type Lang = ReturnType<typeof useI18n>['lang']

const secondsUnit = { seconds: 1, singular: 'second', plural: 'seconds' } as const

export const refreshIntervalUnits = [
  { seconds: 86400, singular: 'day', plural: 'days' },
  { seconds: 3600, singular: 'hour', plural: 'hours' },
  { seconds: 60, singular: 'minute', plural: 'minutes' },
  secondsUnit,
] as const

export const getRefreshIntervalUnit = (seconds: number) =>
  refreshIntervalUnits.find((unit) => seconds % unit.seconds === 0) ?? secondsUnit

export const formatInterval = (seconds: number, lang: Lang): string => {
  if (!Number.isInteger(seconds) || seconds <= 0) return lang.never
  const unit = getRefreshIntervalUnit(seconds)
  const amount = seconds / unit.seconds
  return `${amount} ${lang[amount === 1 ? unit.singular : unit.plural]}`
}
