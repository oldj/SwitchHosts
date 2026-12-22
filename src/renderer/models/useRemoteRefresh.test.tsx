// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import useRemoteRefresh from './useRemoteRefresh'

const mocks = vi.hoisted(() => ({
  refreshHosts: vi.fn(),
  refreshAllRemoteHosts: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@renderer/core/agent', () => ({ actions: mocks }))
vi.mock('@renderer/core/notify', () => ({
  showSuccessNotification: mocks.success,
  getErrorMessage: (error: Error) => error.message,
}))
vi.mock('@renderer/components/RefreshFailureNotice', () => ({
  dismissRefreshFailure: vi.fn(),
  showRefreshFailure: mocks.error,
}))
vi.mock('./useI18n', async () => {
  const { I18N } = await import('@common/i18n')
  const i18n = new I18N('en')
  return { default: () => ({ lang: i18n.lang, i18n }) }
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

const entries = [
  { id: 'a', title: 'Blocklist' },
  { id: 'b', title: 'Team' },
]

it('rejects duplicate calls from stale menu callbacks and unlocks after rejection', async () => {
  const { result } = renderHook(() => useRemoteRefresh('a'))
  const { refreshOne, refreshAll } = result.current
  mocks.refreshHosts.mockRejectedValueOnce(new Error('Offline'))
  await act(async () => {
    await Promise.all([refreshOne(entries[0]), refreshOne(entries[0]), refreshAll(entries)])
  })
  expect(mocks.refreshHosts).toHaveBeenCalledTimes(1)
  expect(mocks.refreshAllRemoteHosts).not.toHaveBeenCalled()
  expect(mocks.error).toHaveBeenCalledWith('a', [{ name: 'Blocklist', message: 'Offline' }])
  expect(result.current.busy).toBe(false)
  mocks.refreshHosts.mockResolvedValueOnce({ success: true, changed: true })
  await act(async () => refreshOne(entries[0]))
  expect(mocks.success).toHaveBeenCalledWith({ title: 'Refresh', message: 'Updated' })
})

it('reports a batch read error and permits retry with a single summary for mixed failures', async () => {
  const { result } = renderHook(() => useRemoteRefresh())
  mocks.refreshAllRemoteHosts.mockRejectedValueOnce(new Error('Cannot read manifest'))
  await act(async () => result.current.refreshAll(entries))
  expect(mocks.error).toHaveBeenCalledWith(null, [
    { name: 'Remote Hosts', message: 'Cannot read manifest' },
  ])
  expect(result.current.busy).toBe(false)
  mocks.refreshAllRemoteHosts.mockResolvedValueOnce([
    { id: 'a', success: false, code: 'domain_partial', changed: true },
    { id: 'b', success: false, code: 'apply_failed', changed: true },
  ])
  await act(async () => result.current.refreshAll(entries))
  expect(mocks.error).toHaveBeenCalledTimes(2)
  expect(mocks.error).toHaveBeenLastCalledWith(
    null,
    [
      { name: 'Blocklist', code: 'domain_partial' },
      { name: 'Team', code: 'apply_failed' },
    ],
    { total: 2, updated: 0, unchanged: 0 },
  )
  expect(mocks.success).not.toHaveBeenCalled()
})
