import type { IHostsListObject, IOperationResult } from '@common/data'
import { getDomainResults } from '@common/dns'
import {
  dismissRefreshFailure,
  showRefreshFailure,
} from '@renderer/components/RefreshFailureNotice'
import { actions } from '@renderer/core/agent'
import { getErrorMessage, showSuccessNotification } from '@renderer/core/notify'
import { atom, useAtomValue, useStore } from 'jotai'
import useI18n from './useI18n'

type RefreshResult = IOperationResult & { changed?: boolean }
type RefreshJob = { id: string | null }
const jobsAtom = atom<RefreshJob[]>([])

interface RefreshOptions {
  domain?: boolean
  afterSave?: boolean
  onData?: (item: IHostsListObject) => void
}

export default function useRemoteRefresh(id?: string) {
  const { lang, i18n } = useI18n()
  const store = useStore()
  const jobs = useAtomValue(jobsAtom)
  const refreshingAll = jobs.some((job) => job.id === null)
  const refreshing = jobs.some((job) => job.id === id)

  // Check the live store even for callbacks held by an already open native menu.
  // A saved DNS edit needs its own lookup even if the old target is still busy.
  const run = async (
    entry: IHostsListObject | null,
    task: () => Promise<void>,
    afterSave = false,
  ) => {
    const target = entry?.id ?? null
    const busy = store
      .get(jobsAtom)
      .some((job) => target === null || job.id === null || job.id === target)
    if (busy && !afterSave) return
    const job = { id: target }
    store.set(jobsAtom, (pending) => [...pending, job])
    try {
      dismissRefreshFailure(target)
      await task()
    } catch (error) {
      showRefreshFailure(target, [
        {
          name: entry ? entry.title || lang.untitled : `${lang.remote} Hosts`,
          message: getErrorMessage(error, lang.unknown_error),
        },
      ])
    } finally {
      store.set(jobsAtom, (pending) => pending.filter((entry) => entry !== job))
    }
  }

  const refreshOne = (entry: IHostsListObject, options: RefreshOptions = {}) =>
    run(
      entry,
      async () => {
        const result: RefreshResult = await actions.refreshHosts(entry.id)
        if (result.data) options.onData?.(result.data)
        const title = options.domain ? lang.domain_results : lang.refresh
        const status = options.domain && result.data?.domain_refresh_status
        if (!result.success || status === 'partial' || status === 'failed') {
          showRefreshFailure(entry.id, [
            {
              name: result.data?.title || entry.title || lang.untitled,
              code: result.code ?? (status ? `domain_${status}` : undefined),
              message: result.message,
            },
          ])
          return
        }
        const results = options.domain && result.data ? getDomainResults(result.data) : []
        let message = lang.success
        if (results?.length) {
          message = i18n.trans(
            'domain_result_summary',
            ['resolved', 'stale', 'failed'].map((state) =>
              String(results.filter((item) => item.status === state).length),
            ),
          )
        } else if (result.changed !== undefined) {
          message = result.changed ? lang.refresh_updated : lang.refresh_unchanged
        }
        showSuccessNotification({ title, message })
      },
      options.afterSave,
    )

  const refreshAll = (entries: IHostsListObject[]) =>
    run(null, async () => {
      const results: (RefreshResult & { id: string })[] = await actions.refreshAllRemoteHosts()
      const failures = results.filter((r) => !r.success)
      const updated = results.filter((r) => r.success && r.changed).length
      const unchanged = results.length - failures.length - updated
      if (!failures.length) {
        const message = i18n.trans(
          'refresh_summary',
          [results.length, updated, unchanged, 0].map(String),
        )
        showSuccessNotification({ title: lang.refresh_all, message })
        return
      }
      const names = new Map(entries.map(({ id, title }) => [id, title]))
      showRefreshFailure(
        null,
        failures.map(({ id, code, message }) => ({
          name: names.get(id) || lang.untitled,
          code,
          message,
        })),
        { total: results.length, updated, unchanged },
      )
    })

  return { refreshOne, refreshAll, refreshing, refreshingAll, busy: jobs.length > 0 }
}
