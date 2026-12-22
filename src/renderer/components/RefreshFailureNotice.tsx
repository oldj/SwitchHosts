import type { IOperationResult } from '@common/data'
import { useClipboard } from '@mantine/hooks'
import { notifications, notificationsStore } from '@mantine/notifications'
import { describeRefreshFailure } from '@renderer/core/refreshFailure'
import useI18n from '@renderer/models/useI18n'
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconFile,
  IconWorld,
  IconX,
} from '@tabler/icons-react'
import { useState } from 'react'
import styles from './RefreshFailureNotice.module.scss'

type Failure = Pick<IOperationResult, 'code' | 'message'> & { name: string }
type Batch = { total: number; updated: number; unchanged: number }
const autoClose = 6000

function revealDetails(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: 'nearest' })
}

function Details({ failure, id }: { failure: Failure; id: string }) {
  const { lang } = useI18n()
  const { reason, hint, detail } = describeRefreshFailure(failure, lang)
  const { copy, copied, error } = useClipboard()
  const CopyIcon = copied ? IconCheck : IconCopy
  return (
    <div ref={revealDetails} id={id} className={styles.details}>
      <div className={styles.actions}>
        <span>{hint || reason}</span>
        <button
          type="button"
          className={styles.link}
          onClick={() =>
            copy([failure.name, reason, ...(detail === reason ? [] : [detail])].join('\n'))
          }
        >
          <CopyIcon size={14} />
          {copied ? lang.refresh_copied : lang.refresh_copy}
        </button>
      </div>
      {error && <span role="status">{lang.fail}</span>}
      {detail !== reason && <pre dir="auto">{detail}</pre>}
    </div>
  )
}

function RefreshFailureNotice({
  id,
  failures,
  batch,
}: {
  id: string
  failures: Failure[]
  batch?: Batch
}) {
  const { lang, i18n } = useI18n()
  const [expanded, setExpanded] = useState<number | null>(null)
  const partial = batch && failures.length < batch.total
  const StatusIcon = partial ? IconAlertTriangle : IconAlertCircle
  const title = batch
    ? i18n.trans('refresh_fail_count', [String(failures.length)])
    : lang.refresh_fail_single.replace('{0}', () => failures[0].name)
  const singleReason = batch ? undefined : describeRefreshFailure(failures[0], lang).reason
  const detailId = id + '-detail'
  const toggle = (index: number) => {
    const next = index === expanded ? null : index
    setExpanded(next)
    notifications.update({ id, message: null, autoClose: next === null ? autoClose : false })
  }
  const disclosure = (index: number) => ({
    'aria-expanded': expanded === index,
    'aria-controls': expanded === index ? detailId : undefined,
    onClick: () => toggle(index),
  })
  return (
    <div className={styles.notice} data-draft-action="preserve">
      <div className={styles.header}>
        <span className={styles.icon} data-partial={!!partial}>
          <StatusIcon size={20} />
        </span>
        <div className={styles.heading}>
          <div className={styles.title} title={title}>
            {title}
          </div>
          <div className={styles.subtitle}>
            {batch ? (
              i18n.trans(
                'refresh_fail_summary',
                [batch.total, batch.updated, batch.unchanged].map(String),
              )
            ) : (
              <>
                <span title={singleReason}>{singleReason}</span>
                <button type="button" className={styles.link} {...disclosure(0)}>
                  {lang.refresh_details}
                  <IconChevronDown size={14} />
                </button>
              </>
            )}
          </div>
        </div>
        <button
          type="button"
          className={styles.close}
          aria-label={lang.close}
          onClick={() => notifications.hide(id)}
        >
          <IconX size={16} />
        </button>
      </div>
      {batch ? (
        <div className={styles.list} data-expanded={expanded !== null}>
          {failures.map((failure, index) => {
            const { file, reason } = describeRefreshFailure(failure, lang)
            const SourceIcon = file ? IconFile : IconWorld
            return (
              <div key={index}>
                <button type="button" className={styles.row} {...disclosure(index)}>
                  <SourceIcon size={16} />
                  <span className={styles.name} title={failure.name}>
                    {failure.name}
                  </span>
                  <span className={styles.reason} title={reason}>
                    {reason}
                  </span>
                  <IconChevronDown size={14} />
                </button>
                {expanded === index && <Details failure={failure} id={detailId} />}
              </div>
            )
          })}
        </div>
      ) : (
        expanded !== null && <Details failure={failures[0]} id={detailId} />
      )}
    </div>
  )
}

// Single refreshes can run concurrently. Retire only the previous result for
// this entry (or the previous batch), including notices still in the queue.
export function dismissRefreshFailure(target: string | null) {
  const { notifications: visible, queue } = notificationsStore.getState()
  for (const item of [...visible, ...queue]) {
    if (item.id && item['data-refresh-target'] === target) notifications.hide(item.id)
  }
}

export function showRefreshFailure(target: string | null, failures: Failure[], batch?: Batch) {
  notifications.show({
    'data-refresh-target': target,
    message: null,
    autoClose,
    allowClose: false,
    renderNotification: ({ id }) => (
      <RefreshFailureNotice id={id!} failures={failures} batch={batch} />
    ),
  })
}
