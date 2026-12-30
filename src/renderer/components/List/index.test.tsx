// @vitest-environment jsdom

import events from '@common/events'
import { findItemById } from '@common/hostsFn'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handler = (...args: any[]) => unknown

const mocks = vi.hoisted(() => ({
  actions: {
    getContentOfList: vi.fn(),
    getList: vi.fn(),
    setSystemHosts: vi.fn(),
    moveManyToTrashcan: vi.fn(),
  },
  treeOnChange: null as any,
  broadcast: vi.fn(),
  handlers: new Map<string, Handler[]>(),
  hostsList: [
    {
      id: 'local-dev',
      title: 'Development',
      type: 'local',
      on: false,
    },
    {
      id: 'local-api',
      title: 'API Override',
      type: 'local',
      on: true,
    },
  ],
  hostsData: null as any,
  configs: {
    choice_mode: 2,
    multi_chose_folder_switch_all: false,
    write_mode: 'append',
  },
  loadHostsData: vi.fn(),
  setCurrentHosts: vi.fn(),
  setList: vi.fn(),
  applyList: vi.fn(),
  reapplySavedList: vi.fn(),
  applicationRecovery: null as any,
  currentHosts: null as any,
  showErrorNotification: vi.fn(),
}))

vi.mock('@renderer/components/Tree', async () => {
  const React = await import('react')

  return {
    Tree: ({ data, onChange }: any) => {
      mocks.treeOnChange = onChange
      return React.createElement(
        'div',
        { 'data-testid': 'tree' },
        data.map((item: any) => React.createElement('div', { key: item.id }, item.title)),
      )
    },
  }
})

vi.mock('@renderer/components/ItemIcon', () => ({
  default: () => null,
}))

vi.mock('./ListItem', () => ({
  default: () => null,
}))

vi.mock('@renderer/core/agent', () => ({
  actions: mocks.actions,
  agent: {
    broadcast: mocks.broadcast,
    platform: 'darwin',
  },
}))

vi.mock('@renderer/core/notify', () => ({
  showErrorNotification: mocks.showErrorNotification,
  getErrorMessage: (error: any, fallback: string) => error.reason || error.message || fallback,
}))

vi.mock('@renderer/core/useOnBroadcast', () => ({
  default: (channel: string, handler: Handler) => {
    const handlers = mocks.handlers.get(channel) ?? []
    handlers.push(handler)
    mocks.handlers.set(channel, handlers)
  },
}))

vi.mock('@renderer/models/useConfigs', () => ({
  default: () => ({
    configs: mocks.configs,
  }),
}))

vi.mock('@renderer/models/useHostsData', () => ({
  default: () => ({
    hostsData: mocks.hostsData,
    loadHostsData: mocks.loadHostsData,
    setList: mocks.setList,
    applyList: mocks.applyList,
    reapplySavedList: mocks.reapplySavedList,
    applicationRecovery: mocks.applicationRecovery,
    currentHosts: mocks.currentHosts,
    setCurrentHosts: mocks.setCurrentHosts,
  }),
}))

vi.mock('@renderer/models/useI18n', () => ({
  default: () => ({
    lang: {
      fail: 'Fail',
      items: 'items',
      no_access_to_hosts: 'No access to hosts',
      success: 'Success',
      system_hosts: 'System Hosts',
      untitled: 'Untitled',
    },
  }),
}))

import List from './index'

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, reject, resolve }
}

function latestHandler(channel: string): Handler {
  const handlers = mocks.handlers.get(channel) ?? []
  expect(handlers.length).toBeGreaterThan(0)
  return handlers[handlers.length - 1]
}

describe('List tray synchronization', () => {
  afterEach(() => {
    cleanup()
  })

  beforeEach(() => {
    mocks.actions.moveManyToTrashcan.mockReset()
    mocks.actions.getContentOfList.mockReset()
    mocks.actions.getList.mockReset()
    mocks.actions.setSystemHosts.mockReset()
    mocks.broadcast.mockReset()
    mocks.handlers.clear()
    mocks.loadHostsData.mockReset()
    mocks.setCurrentHosts.mockReset()
    mocks.setList.mockReset()
    mocks.applyList.mockReset().mockResolvedValue(true)
    mocks.reapplySavedList.mockReset().mockResolvedValue(true)
    mocks.applicationRecovery = null
    mocks.currentHosts = null
    mocks.showErrorNotification.mockReset()

    mocks.actions.getContentOfList.mockResolvedValue('10.0.0.8 api.local\n')
    mocks.actions.setSystemHosts.mockResolvedValue({ success: true })
    mocks.broadcast.mockResolvedValue(undefined)
    mocks.hostsData = {
      list: mocks.hostsList,
      trashcan: [],
      version: 'test',
    }
    mocks.actions.getList.mockResolvedValue(mocks.hostsList)
    mocks.loadHostsData.mockResolvedValue(undefined)
  })

  it('waits for application and passes a latest-list updater for toggles', async () => {
    const pending = deferred<boolean>()
    mocks.applyList.mockReturnValue(pending.promise)
    render(<List />)
    let toggle!: Promise<unknown>
    await act(async () => {
      toggle = Promise.resolve(latestHandler(events.toggle_item)('local-dev', true))
    })
    expect(mocks.broadcast).not.toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', true)
    const latest = [...mocks.hostsList, { id: 'new', title: 'Added elsewhere', on: true }]
    const updated = mocks.applyList.mock.calls[0][0](latest)
    expect(updated.find((item: any) => item.id === 'local-dev').on).toBe(true)
    expect(updated.find((item: any) => item.id === 'new')).toEqual(latest[2])
    await act(async () => {
      pending.resolve(true)
      await toggle
    })
    expect(mocks.broadcast).toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', true)
  })

  it('reverts the optimistic switch only when application reports a reverted or failed write', async () => {
    mocks.applyList.mockResolvedValue(false)
    render(<List />)
    await act(async () => {
      await latestHandler(events.toggle_item)('local-dev', true)
    })
    expect(mocks.broadcast).toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', false)
  })

  it('does not broadcast a known switch state when the application result is unknown', async () => {
    mocks.applyList.mockResolvedValue(null)
    render(<List />)
    await act(async () => {
      await latestHandler(events.toggle_item)('local-dev', true)
    })
    expect(mocks.broadcast).not.toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', true)
    expect(mocks.broadcast).not.toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', false)
  })

  it('does not invert a newer switch state after its own application was superseded', async () => {
    const pending = deferred<string>()
    mocks.applyList.mockReturnValue(pending.promise)
    const view = render(<List />)
    let toggle!: Promise<unknown>
    await act(async () => {
      toggle = Promise.resolve(latestHandler(events.toggle_item)('local-dev', true))
    })
    mocks.hostsData = {
      ...mocks.hostsData,
      list: mocks.hostsList.map((item) => ({ ...item, on: true })),
    }
    view.rerender(<List />)
    await act(async () => {
      pending.resolve('superseded')
      await toggle
    })
    expect(mocks.broadcast).not.toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', false)
    expect(mocks.broadcast).not.toHaveBeenCalledWith(events.set_hosts_on_status, 'local-dev', true)
  })

  it('reports move failures without reloading or changing selection', async () => {
    mocks.actions.moveManyToTrashcan.mockRejectedValue({ reason: 'Corrupt trashcan' })
    render(<List />)
    await act(async () => {
      await latestHandler(events.move_to_trashcan)(['local-dev'])
    })
    expect(mocks.showErrorNotification).toHaveBeenCalledWith({
      title: 'Fail',
      message: 'Corrupt trashcan',
    })
    expect(mocks.loadHostsData).not.toHaveBeenCalled()
    expect(mocks.setCurrentHosts).not.toHaveBeenCalled()
  })

  it.each([
    ['the folder', 'folder'],
    ['an entry inside it', 'child-b'],
    ['an entry in a nested folder', 'grandchild'],
  ])('selects the entry after a trashed folder while viewing %s', async (_, currentId) => {
    const next = { id: 'next', title: 'Next', type: 'local' }
    const list = [
      { id: 'previous', title: 'Previous', type: 'local' },
      {
        id: 'folder',
        title: 'Folder',
        type: 'folder',
        children: [
          {
            id: 'nested',
            title: 'Nested',
            type: 'folder',
            children: [{ id: 'grandchild', title: 'Grandchild', type: 'local' }],
          },
          { id: 'child-b', title: 'Child B', type: 'local' },
        ],
      },
      next,
    ]
    mocks.hostsData = { ...mocks.hostsData, list }
    mocks.currentHosts = findItemById(list as any, currentId)
    render(<List />)
    await act(async () => {
      await latestHandler(events.move_to_trashcan)(['folder'])
    })
    expect(mocks.setCurrentHosts).toHaveBeenCalledTimes(1)
    expect(mocks.setCurrentHosts).toHaveBeenCalledWith(next)
  })

  it('keeps the current entry when an unrelated folder is trashed', async () => {
    const current = { id: 'current', title: 'Current', type: 'local' }
    mocks.hostsData = {
      ...mocks.hostsData,
      list: [
        current,
        {
          id: 'folder',
          title: 'Folder',
          type: 'folder',
          children: [{ id: 'child', title: 'Child', type: 'local' }],
        },
      ],
    }
    mocks.currentHosts = current
    render(<List />)
    await act(async () => {
      await latestHandler(events.move_to_trashcan)(['folder'])
    })
    expect(mocks.setCurrentHosts).not.toHaveBeenCalled()
  })

  it('restores the displayed tree when a drag cannot be persisted', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.setList.mockRejectedValue(new Error('disk full'))
    const view = render(<List />)
    await act(async () => {
      mocks.treeOnChange([...mocks.hostsList].reverse())
    })
    await waitFor(() => {
      expect(view.getByTestId('tree').textContent).toBe('System HostsDevelopmentAPI Override')
    })
    spy.mockRestore()
  })

  it.each([events.hosts_content_changed, events.hosts_content_changed_batch])(
    'reloads UI data without applying a second time on %s',
    async (event) => {
      render(<List />)
      await act(async () => {
        await latestHandler(event)(
          event === events.hosts_content_changed ? 'local-api' : ['local-api'],
        )
      })
      expect(mocks.loadHostsData).toHaveBeenCalledTimes(1)
      expect(mocks.applyList).not.toHaveBeenCalled()
      expect(mocks.actions.setSystemHosts).not.toHaveBeenCalled()
    },
  )
})
