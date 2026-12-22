;(() => {
  const clone = (value) => JSON.parse(JSON.stringify(value))
  const contentStartMarker = '# --- SWITCHHOSTS_CONTENT_START ---'
  const contentEndMarker = '# --- SWITCHHOSTS_CONTENT_END ---'

  const normalizeLineEndings = (value) => value.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

  const flatten = (items) =>
    items.flatMap((item) => [item, ...flatten(Array.isArray(item.children) ? item.children : [])])

  const removeByIds = (items, ids, parentId = null, removed = []) => {
    const next = []

    for (const item of items) {
      if (ids.includes(item.id)) {
        removed.push({ data: clone(item), add_time_ms: Date.now(), parent_id: parentId })
        continue
      }

      const copy = clone(item)
      if (Array.isArray(copy.children)) {
        copy.children = removeByIds(copy.children, ids, copy.id, removed)
      }
      next.push(copy)
    }

    return next
  }

  const configs = {
    left_panel_show: true,
    left_panel_width: 270,
    right_panel_show: false,
    right_panel_width: 240,
    use_system_window_frame: false,
    write_mode: 'append',
    history_limit: 50,
    history_enabled: true,
    locale: 'en',
    theme: 'light',
    choice_mode: 2,
    show_title_on_tray: false,
    launch_at_login: false,
    hide_at_launch: false,
    send_usage_data: false,
    cmd_after_hosts_apply: '',
    remove_duplicate_records: false,
    hide_dock_icon: false,
    use_proxy: false,
    proxy_protocol: 'http',
    proxy_host: '',
    proxy_port: 0,
    refresh_remote_hosts_on_startup: false,
    http_api_on: false,
    http_api_only_local: true,
    http_api_port: 50761,
    tray_mini_window: true,
    multi_chose_folder_switch_all: false,
    auto_check_update: true,
    find_is_regexp: false,
    find_is_ignore_case: false,
    find_result_column_widths: [],
    env: 'DEV',
  }

  const state = {
    configs,
    httpApiError: null,
    nextHttpApiError: null,
    applicationRecovery: null,
    applicationGeneration: 0,
    nextSaveError: false,
    nextRestoreFailure: null,
    list: [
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
      {
        id: 'remote-blocklist',
        title: 'Remote Blocklist',
        type: 'remote',
        url: 'https://example.test/hosts',
        refresh_interval: 3600,
        last_refresh: '2026-05-08 10:00:00',
        last_refresh_ms: 1778196000000,
        on: false,
      },
      {
        id: 'group-work',
        title: 'Work Stack',
        type: 'group',
        include: ['local-api', 'remote-blocklist'],
        on: false,
      },
      {
        id: 'folder-single',
        title: 'Single Choice Folder',
        type: 'folder',
        folder_mode: 1,
        on: false,
        children: [
          {
            id: 'folder-single-alpha',
            title: 'Single Alpha',
            type: 'local',
            on: false,
          },
          {
            id: 'folder-single-beta',
            title: 'Single Beta',
            type: 'local',
            on: false,
          },
        ],
      },
      {
        id: 'folder-multiple',
        title: 'Multiple Choice Folder',
        type: 'folder',
        folder_mode: 2,
        on: false,
        children: [
          {
            id: 'folder-multiple-alpha',
            title: 'Multiple Alpha',
            type: 'local',
            on: false,
          },
          {
            id: 'folder-multiple-beta',
            title: 'Multiple Beta',
            type: 'local',
            on: false,
          },
        ],
      },
    ],
    trashcan: [],
    contents: {
      'local-dev': '127.0.0.1 dev.local\n::1 dev.local\n',
      'local-api': '10.0.0.8 api.local\n# 10.0.0.9 api-shadow.local\n',
      'remote-blocklist': '0.0.0.0 ads.example.test\n',
      'folder-single-alpha': '192.168.10.10 single-alpha.local\n',
      'folder-single-beta': '192.168.10.11 single-beta.local\n',
      'folder-multiple-alpha': '192.168.20.10 multiple-alpha.local\n',
      'folder-multiple-beta': '192.168.20.11 multiple-beta.local\n',
    },
    systemHosts: '127.0.0.1 localhost\n255.255.255.255 broadcasthost\n',
    systemPath: '/etc/hosts',
    dataDir: '/Users/e2e/.SwitchHosts',
    history: [
      {
        id: 'history-1',
        content: '127.0.0.1 localhost\n',
        add_time_ms: 1778191200000,
      },
      {
        id: 'history-2',
        content: '127.0.0.1 localhost\n10.0.0.8 api.local\n',
        add_time_ms: 1778194800000,
      },
    ],
    calls: [],
    nextApplyResult: null,
    nextRefreshResult: null,
    nextDomainRefreshFailures: {},
    nextCheckUpdateResult: { has_update: false },
    nextCheckUpdateDelayMs: 0,
  }

  const searchParams = new URLSearchParams(window.location.search)
  if (searchParams.has('e2eNarrowSidebar')) configs.left_panel_width = 100
  if (searchParams.has('e2eNoRemote')) {
    state.list = state.list.filter((item) => item.type !== 'remote')
  }
  if (searchParams.has('e2eNestedRemote')) {
    state.list.find((item) => item.type === 'folder').children.push({
      id: 'nested-dns',
      type: 'remote',
      source: 'domain',
      domains: ['nested.test'],
      title: 'Nested DNS',
      on: false,
    })
  }
  if (searchParams.get('e2eLegacyInterval') === 'true') {
    state.list.find((item) => item.id === 'remote-blocklist').refresh_interval = 90
  }
  if (searchParams.get('e2eHttpApiStartupFailure') === 'true') {
    configs.http_api_on = true
    state.httpApiError = { code: 'permission_denied', port: 50761, reason: 'Access denied' }
  }

  if (searchParams.get('e2eWriteMode') === 'null') {
    state.configs.write_mode = null
  }

  if (searchParams.get('e2eAutoCheckUpdate') === 'false') {
    state.configs.auto_check_update = false
  }

  if (searchParams.get('e2eLegacyDomain') === 'true') {
    state.list.push({
      id: 'legacy-domain',
      title: 'Legacy Domain',
      type: 'remote',
      source: 'domain',
      url: 'github.com',
      refresh_interval: 0,
      on: false,
    })
    state.contents['legacy-domain'] = '203.0.113.10 github.com\n'
  }

  if (searchParams.get('e2eMalformedDomain') === 'true') {
    state.list.push({
      id: 'malformed-domain',
      title: 'Imported Domains',
      type: 'remote',
      source: 'domain',
      domains: ['github.com', 'bad domain'],
      last_attempt: { invalid: true },
      refresh_interval: 0,
      on: false,
    })
    state.contents['malformed-domain'] = '198.51.100.10 github.com\n'
  }

  if (searchParams.get('e2eUpdateAvailable') === 'true') {
    state.nextCheckUpdateResult = {
      has_update: true,
      version: '5.0.1',
      releaseNotes: 'Mock release notes',
    }
  }

  const deleteContentsForItem = (item) => {
    for (const entry of flatten([item])) {
      delete state.contents[entry.id]
    }
  }

  const callbacks = new Map()
  const listeners = new Map()
  let nextCallbackId = 1
  let nextEventId = 1

  const getListeners = (event) => {
    if (!listeners.has(event)) {
      listeners.set(event, new Map())
    }
    return listeners.get(event)
  }

  const dispatchEvent = (event, payload) => {
    for (const [eventId, callbackId] of getListeners(event)) {
      const callback = callbacks.get(callbackId)
      if (callback) callback({ event, id: eventId, payload })
    }
  }

  const selectedSources = (items, targetId) => {
    const nodes = flatten(items)
    const byId = new Map(nodes.map((node) => [node.id, node]))
    const visited = new Set()
    const sources = []
    const visit = (id) => {
      if (visited.has(id)) return
      visited.add(id)
      const item = byId.get(id)
      if (!item || item.is_sys || id === '0') return
      if (item.type === 'group') (item.include || []).forEach(visit)
      else if (!item.type || ['local', 'remote'].includes(item.type)) sources.push(id)
    }
    if (targetId) visit(targetId)
    else nodes.filter((item) => item.on).forEach((item) => visit(item.id))
    return sources
  }
  const aggregateContent = (items, targetId) =>
    selectedSources(items, targetId)
      .map((id) => state.contents[id] || '')
      .filter(Boolean)
      .join('\n\n')

  // Simulate the backend's content-commit side effect. Events only update UI.
  const pendingContentIds = new Set()
  const drainContentChanges = (all = false, afterApply = false) => {
    if (state.applicationRecovery) return
    const selected = selectedSources(state.list)
    const relevant = all || selected.some((id) => pendingContentIds.has(id))
    pendingContentIds.clear()
    if (!selected.length && !afterApply) return
    if (!relevant) return
    const content = aggregateContent(state.list)
    state.applicationGeneration++
    state.systemHosts =
      state.configs.write_mode === 'append'
        ? makeAppendContent(state.systemHosts, content)
        : normalizeLineEndings(content)
    dispatchEvent('system_hosts_updated', { _args: [] })
  }
  const syncChangedContent = (id) => {
    pendingContentIds.add(id)
    drainContentChanges()
  }

  // Mirrors `make_append_content` in src-tauri/src/hosts_apply/write.rs:
  // the managed section sits between the START/END markers; content after
  // END (added by other tools) is preserved. A section without END (legacy
  // format) owns everything from START to EOF and gains END on rewrite.
  // Markers only count on their own line; an empty anchor is kept when a
  // tail exists so the section's position stays stable.
  const isMarkerLine = (line) => {
    const trimmed = line.trim()
    return trimmed === contentStartMarker || trimmed === contentEndMarker
  }

  const makeAppendContent = (previousContent, nextContent) => {
    const previousLf = normalizeLineEndings(previousContent)
    const nextLf = normalizeLineEndings(nextContent)

    let head = previousLf
    let tail = ''
    const previousLines = previousLf.split('\n')
    const startIndex = previousLines.findIndex((line) => line.trim() === contentStartMarker)
    if (startIndex >= 0) {
      head = previousLines.slice(0, startIndex).join('\n')
      const endOffset = previousLines
        .slice(startIndex + 1)
        .findIndex((line) => line.trim() === contentEndMarker)
      tail = endOffset >= 0 ? previousLines.slice(startIndex + 1 + endOffset + 1).join('\n') : ''
    }
    head = head.trimEnd()
    tail = tail.trim()

    const content = nextLf
      .split('\n')
      .filter((line) => !isMarkerLine(line))
      .join('\n')
      .trim()

    const parts = []
    if (head) parts.push(head)
    if (content) parts.push(`${contentStartMarker}\n\n${content}\n\n${contentEndMarker}`)
    else if (tail) parts.push(`${contentStartMarker}\n\n${contentEndMarker}`)
    if (tail) parts.push(tail)

    return `${parts.join('\n\n')}\n`
  }

  const refreshRemote = (id) => {
    if (state.nextRefreshResult) {
      const result = state.nextRefreshResult
      state.nextRefreshResult = null
      return clone(result)
    }
    const item = flatten(state.list).find((item) => item.id === id)
    if (!item || item.type !== 'remote') {
      return { success: false, message: 'Remote hosts entry not found' }
    }

    if (item.source === 'domain') {
      const domains = Array.isArray(item.domains) ? item.domains : item.url ? [item.url] : []
      const previous = item.domain_results || []
      const failures = state.nextDomainRefreshFailures
      state.nextDomainRefreshFailures = {}
      item.last_attempt = '2026-05-08 12:00:00'
      item.last_attempt_ms = 1778203200000
      item.domain_results = domains.map((domain, index) => {
        const cached = previous.find((result) => result.domain === domain)
        if (Object.prototype.hasOwnProperty.call(failures, domain)) {
          return {
            domain,
            ips: cached?.ips || [],
            status: cached?.ips?.length ? 'stale' : 'failed',
            ...(cached?.last_success ? { last_success: cached.last_success } : {}),
            ...(cached?.last_success_ms ? { last_success_ms: cached.last_success_ms } : {}),
            error: failures[domain],
          }
        }
        return {
          domain,
          ips: [`203.0.113.${index + 10}`, `203.0.113.${index + 110}`],
          status: 'resolved',
          last_success: item.last_attempt,
          last_success_ms: item.last_attempt_ms,
        }
      })
      const resolved = item.domain_results.filter((result) => result.status === 'resolved').length
      item.domain_refresh_status =
        resolved === domains.length ? 'complete' : resolved ? 'partial' : 'failed'
      if (resolved) {
        item.last_refresh = item.last_attempt
        item.last_refresh_ms = item.last_attempt_ms
      }
      state.contents[id] = item.domain_results
        .flatMap((result) =>
          result.ips.map((ip, index) => `${index ? '# ' : ''}${ip} ${result.domain}`),
        )
        .join('\n')
      if (state.contents[id]) state.contents[id] += '\n'
      syncChangedContent(id)
      dispatchEvent('hosts_content_changed', { _args: [id] })
      dispatchEvent('hosts_refreshed', { _args: [clone(item)] })
      return {
        success: item.domain_refresh_status === 'complete',
        changed: true,
        ...(item.domain_refresh_status !== 'complete'
          ? {
              code: `domain_${item.domain_refresh_status}`,
              message: 'Some domains could not be resolved',
            }
          : {}),
        data: clone(item),
      }
    }

    item.last_refresh = '2026-05-08 12:00:00'
    item.last_refresh_ms = 1778203200000
    dispatchEvent('hosts_refreshed', { _args: [clone(item)] })

    return {
      success: true,
      changed: false,
      data: {
        last_refresh: item.last_refresh,
        last_refresh_ms: item.last_refresh_ms,
      },
    }
  }

  let pendingImport = null
  let importSnapshot = ''
  let importCounter = 0
  const snapshotImport = () => JSON.stringify([state.list, state.contents])
  const prepareImport = (name, list, contents) => {
    pendingImport = {
      id: `preview-${++importCounter}`,
      name,
      list,
      contents,
      existing_list: clone(state.list),
      same_title: [],
      same_content: [],
    }
    importSnapshot = snapshotImport()
    return clone(pendingImport)
  }

  let pendingHttpApiSave = null
  let releaseHttpApiSave = null

  window.__SWITCHHOSTS_E2E__ = {
    state,
    holdNextHttpApiSave: () => {
      pendingHttpApiSave = new Promise((resolve) => {
        releaseHttpApiSave = resolve
      })
    },
    releaseHttpApiSave: () => {
      releaseHttpApiSave?.()
      releaseHttpApiSave = null
    },
    failNextHttpApiSave: (code) => {
      state.nextHttpApiError = code
    },
    getState: () => clone(state),
    seedEmptySelectionRecovery: () => {
      for (const item of flatten(state.list)) item.on = false
      state.applicationRecovery = { status: 'unknown' }
      state.applicationGeneration++
      dispatchEvent('tray_list_updated', { _args: [] })
    },
    getCalls: () => clone(state.calls),
    seedHistory: (count) => {
      state.history = Array.from({ length: count }, (_, index) => ({
        id: `seed-${index}`,
        content: `127.0.0.1 host-${index}.local\n`,
        add_time_ms: 1778196000000 + index * 60000,
      }))
    },
    failNextHistoryOperation: (command) => {
      state.nextHistoryError = command
    },
    clearCalls: () => {
      state.calls.length = 0
    },
    failNextSaveAndRestore: (failure = 'cancelled') => {
      state.nextSaveError = true
      state.storageReadOnly = true
      state.nextRestoreFailure = failure
    },
    failNextApply: (result = {}) => {
      state.nextApplyResult = {
        success: false,
        code: 'fail',
        message: 'Apply failed in e2e mock',
        ...result,
      }
    },
    failNextRefresh: (result = {}) => {
      state.nextRefreshResult = {
        success: false,
        code: 'refresh_fail',
        message: 'Refresh failed in e2e mock',
        ...result,
      }
    },
    setNextDomainRefreshFailures: (failures = {}) => {
      state.nextDomainRefreshFailures = clone(failures)
    },
    editDuringImport: () => {
      state.contents['local-dev'] += '# concurrent edit\n'
    },
    failNextImportOperation: (command) => {
      state.nextImportOperationFailure = command
    },
    delayNextImport: (ms = 300) => {
      state.nextImportDelayMs = ms
    },
    failNextImport: (result = 'mock_import_error') => {
      state.nextImportResult = result
    },
    delayNextImportFromUrl: (ms = 300) => {
      state.nextImportFromUrlDelayMs = ms
    },
    failNextImportFromUrl: (result = 'mock_import_url_error') => {
      state.nextImportFromUrlResult = result
    },
    delayNextCheckUpdate: (ms = 300) => {
      state.nextCheckUpdateDelayMs = ms
    },
    setNextCheckUpdateResult: (result = { has_update: false }) => {
      state.nextCheckUpdateResult = result
    },
    toggleComment: () => dispatchEvent('toggle_comment', { _args: [] }),
    emitNextUpdateAvailable: () => {
      if (state.nextCheckUpdateResult?.has_update) {
        dispatchEvent('new_version', { _args: [clone(state.nextCheckUpdateResult)] })
      }
    },
  }

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(event, eventId) {
      getListeners(event).delete(eventId)
    },
  }

  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main' },
    },
    transformCallback(callback, once = false) {
      const callbackId = nextCallbackId++
      callbacks.set(callbackId, (...args) => {
        if (once) callbacks.delete(callbackId)
        return callback(...args)
      })
      return callbackId
    },
    unregisterCallback(callbackId) {
      callbacks.delete(callbackId)
    },
    convertFileSrc(filePath) {
      return `asset://${filePath}`
    },
    async invoke(cmd, args = {}) {
      state.calls.push({ cmd, args: clone(args) })

      if (state.nextImportOperationFailure === cmd) {
        delete state.nextImportOperationFailure
        throw {
          kind: 'storage',
          detail: { kind: 'io', path: 'manifest.json', reason: 'Temporary storage failure' },
        }
      }

      if (cmd === 'plugin:event|listen') {
        const eventId = `event-${nextEventId++}`
        getListeners(args.event).set(eventId, args.handler)
        return eventId
      }

      if (cmd === 'plugin:event|unlisten') {
        getListeners(args.event).delete(args.eventId)
        return null
      }

      if (cmd === 'plugin:event|emit') {
        dispatchEvent(args.event, args.payload)
        return null
      }

      if (cmd.startsWith('plugin:window|')) {
        return true
      }

      const params = Array.isArray(args.args) ? args.args : []

      if (state.nextHistoryError === cmd) {
        state.nextHistoryError = null
        throw new Error('History disk error')
      }
      switch (cmd) {
        case 'config_all':
          return clone(state.configs)
        case 'http_api_status':
          return {
            running: state.configs.http_api_on && !state.httpApiError,
            address:
              state.configs.http_api_on && !state.httpApiError
                ? `http://${state.configs.http_api_only_local ? '127.0.0.1' : '0.0.0.0'}:${state.configs.http_api_port}`
                : null,
            error: state.httpApiError,
          }
        case 'config_update':
          if (
            pendingHttpApiSave &&
            Object.keys(params[0] || {}).some((key) => key.startsWith('http_api_'))
          ) {
            const pending = pendingHttpApiSave
            pendingHttpApiSave = null
            await pending
          }
          if (
            state.nextHttpApiError &&
            Object.keys(params[0] || {}).some((key) => key.startsWith('http_api_'))
          ) {
            const code = state.nextHttpApiError
            state.nextHttpApiError = null
            throw {
              kind: 'http_api',
              code,
              port: params[0].http_api_port || state.configs.http_api_port,
              reason: 'Mock API error',
            }
          }
          if (Object.keys(params[0] || {}).some((key) => key.startsWith('http_api_')))
            state.httpApiError = null
          Object.assign(state.configs, params[0] || {})
          return null
        case 'get_basic_data':
          return {
            can_prune_drafts: true,
            list: clone(state.list),
            trashcan: clone(state.trashcan),
            version: '5.0.0-beta.22',
            application_recovery: clone(state.applicationRecovery),
          }
        case 'request_hosts_recovery':
          state.recoveryRequested = !!state.applicationRecovery
          dispatchEvent('reapply_saved_hosts', { _args: [] })
          return null
        case 'take_hosts_recovery_request': {
          const requested = !!state.recoveryRequested && !!state.applicationRecovery
          state.recoveryRequested = false
          return requested
        }
        case 'get_application_recovery':
          return clone(state.applicationRecovery)
        case 'finish_hosts_application': {
          if (params[3] !== state.applicationGeneration) {
            return {
              confirmed: false,
              superseded: true,
              application_recovery: clone(state.applicationRecovery),
            }
          }
          state.applicationGeneration++
          const confirmed = state.systemHosts === params[0]
          state.applicationRecovery = confirmed ? null : { status: 'unknown' }
          if (confirmed) drainContentChanges(true, params[1] !== false)
          dispatchEvent('tray_list_updated', { _args: [] })
          return { confirmed, application_recovery: clone(state.applicationRecovery) }
        }
        case 'restore_system_hosts': {
          if (params[4] !== state.applicationGeneration) {
            return {
              success: false,
              superseded: true,
              application_recovery: clone(state.applicationRecovery),
            }
          }
          const failure = state.nextRestoreFailure
          state.nextRestoreFailure = null
          if (failure === 'transport') throw new Error('restore request did not reach backend')
          state.applicationGeneration++
          if (failure === 'content_changed') state.systemHosts = '10.9.9.9 external.test\n'
          if (failure || state.systemHosts !== params[1]) {
            state.applicationRecovery =
              state.systemHosts === params[1]
                ? { status: 'applied', list: clone(params[2]) }
                : { status: 'unknown' }
            dispatchEvent('tray_list_updated', { _args: [] })
            return {
              success: false,
              code: failure || 'content_changed',
              application_recovery: clone(state.applicationRecovery),
            }
          }
          state.systemHosts = params[0]
          state.applicationRecovery = state.beforeApplyRecovery ?? null
          state.beforeApplyRecovery = null
          drainContentChanges()
          dispatchEvent('tray_list_updated', { _args: [] })
          return { success: true, application_recovery: clone(state.applicationRecovery) }
        }
        case 'get_list':
          return clone(state.list)
        case 'set_list':
          if (params.length > 2 && (!Number.isInteger(params[2]) || params[2] < 0)) {
            throw { kind: 'invalid_config_value', key: 'set_list.args[2]' }
          }
          if (params[2] !== undefined && params[2] !== state.applicationGeneration)
            throw { kind: 'conflict' }
          if (
            JSON.stringify(params[0]) === JSON.stringify(state.list) &&
            !Object.keys(params[3] || {}).length
          )
            return true
          if (state.storageReadOnly) throw new Error('storage is read-only')
          if (state.nextSaveError) {
            state.nextSaveError = false
            throw new Error('disk full')
          }
          for (const [id, draft] of Object.entries(params[3] || {})) {
            const current = state.contents[id] || ''
            if (current !== draft.base_content && current !== draft.content)
              throw { kind: 'conflict' }
          }
          for (const [id, draft] of Object.entries(params[3] || {}))
            state.contents[id] = draft.content
          state.list = clone(params[0] || [])
          for (const item of flatten(state.list)) {
            if (!state.contents[item.id]) state.contents[item.id] = ''
          }
          return true
        case 'move_many_to_trashcan': {
          const removed = []
          state.list = removeByIds(state.list, params[0] || [], null, removed)
          state.trashcan.push(...removed)
          return true
        }
        case 'delete_item_from_trashcan': {
          const idx = state.trashcan.findIndex((item) => item.data.id === params[0])
          if (idx < 0) return false
          const [item] = state.trashcan.splice(idx, 1)
          deleteContentsForItem(item.data)
          return true
        }
        case 'clear_trashcan':
          for (const item of state.trashcan) {
            deleteContentsForItem(item.data)
          }
          state.trashcan = []
          return null
        case 'restore_item_from_trashcan': {
          const idx = state.trashcan.findIndex((item) => item.data.id === params[0])
          if (idx < 0) return false
          const [item] = state.trashcan.splice(idx, 1)
          state.list.push(item.data)
          return true
        }
        case 'get_system_hosts':
          return state.systemHosts
        case 'get_path_of_system_hosts':
          return state.systemPath
        case 'get_data_dir':
          return state.dataDir
        case 'get_hosts_content':
          return flatten(state.list).find((item) => item.id === params[0])?.type === 'group'
            ? aggregateContent(state.list, params[0])
            : state.contents[params[0]] || ''
        case 'set_hosts_content':
          state.contents[params[0]] = params[1] || ''
          dispatchEvent('hosts_content_changed', { _args: [params[0]] })
          syncChangedContent(params[0])
          return true
        case 'get_content_of_list': {
          const originals = state.contents
          try {
            const overlay = { ...originals }
            for (const [id, draft] of Object.entries(params[1] || {})) {
              if (
                (originals[id] || '') !== draft.base_content &&
                (originals[id] || '') !== draft.content
              )
                throw { kind: 'conflict' }
              overlay[id] = draft.content
            }
            state.contents = overlay
            return aggregateContent(params[0] || state.list)
          } finally {
            state.contents = originals
          }
        }
        case 'apply_hosts_selection': {
          const oldContent = state.systemHosts
          if (
            params[1]?.saved_list &&
            (selectedSources(state.list).length === 0 ||
              (params[1].draft_ids &&
                !selectedSources(state.list).some((id) => params[1].draft_ids.includes(id))))
          ) {
            return {
              success: true,
              old_content: oldContent,
              new_content: oldContent,
              preserved: true,
              old_content_bytes: Array.from(new TextEncoder().encode(oldContent)),
              generation: state.applicationGeneration,
            }
          }
          state.beforeApplyRecovery = clone(state.applicationRecovery)
          state.applicationGeneration++
          state.applicationRecovery = { status: 'unknown' }
          dispatchEvent('tray_list_updated', { _args: [] })
          if (state.nextApplyResult) {
            const result = state.nextApplyResult
            state.nextApplyResult = null
            state.applicationRecovery = state.beforeApplyRecovery
            state.beforeApplyRecovery = null
            dispatchEvent('tray_list_updated', { _args: [] })
            return clone(result)
          }
          state.systemHosts =
            state.configs.write_mode === 'append'
              ? makeAppendContent(state.systemHosts, params[0] || '')
              : normalizeLineEndings(params[0] || '')
          if (state.configs.history_enabled && oldContent !== state.systemHosts) {
            for (const content of [oldContent, state.systemHosts]) {
              if (state.history.at(-1)?.content === content) continue
              state.history.push({
                id: `history-${Date.now()}-${state.history.length}`,
                content,
                add_time_ms: Date.now(),
              })
            }
            if (state.configs.history_limit > 0)
              state.history = state.history.slice(-state.configs.history_limit)
          }
          return {
            success: true,
            old_content: oldContent,
            new_content: state.systemHosts,
            generation: state.applicationGeneration,
          }
        }
        case 'get_apply_history':
          return clone(state.history)
        case 'clear_apply_history':
          state.history = []
          return null
        case 'update_apply_history_limit': {
          const { limit, confirmation } = params[0]
          const deleteCount = limit === 0 ? 0 : Math.max(0, state.history.length - limit)
          const confirmed =
            confirmation?.previous_limit === state.configs.history_limit &&
            confirmation?.delete_count === deleteCount
          const result = {
            confirmation_required: deleteCount > 0 && !confirmed,
            previous_limit: state.configs.history_limit,
            limit,
            delete_count: deleteCount,
            retained_count: state.history.length - deleteCount,
          }
          if (!result.confirmation_required) {
            state.configs.history_limit = limit
            state.history = state.history.slice(deleteCount)
          }
          return result
        }
        case 'delete_apply_history_item':
          state.history = state.history.filter((item) => item.id !== params[0])
          return true
        case 'refresh_all_remote_hosts':
          return flatten(state.list)
            .filter((entry) => entry.type === 'remote')
            .map(({ id }) => ({ id, ...refreshRemote(id) }))
        case 'refresh_remote_hosts':
          return refreshRemote(params[0])
        case 'get_data_dir_status':
          return { recovery: null, default_dir: '/Users/e2e/.SwitchHosts' }
        case 'export_data':
          return '/Users/e2e/exports/switchhosts_20260509_121436.789.json'
        case 'import_data': {
          if (state.nextImportDelayMs) {
            const ms = state.nextImportDelayMs
            state.nextImportDelayMs = 0
            await delay(ms)
          }
          if (Object.prototype.hasOwnProperty.call(state, 'nextImportResult')) {
            const result = state.nextImportResult
            delete state.nextImportResult
            if (result === null) return null
            throw result
          }
          return prepareImport(
            'switchhosts_backup',
            [
              { id: 'imported-local', title: 'Imported Backup', type: 'local', on: false },
              {
                id: 'imported-folder',
                title: 'Imported Folder',
                type: 'folder',
                on: false,
                children: [
                  {
                    id: 'imported-folder-child',
                    title: 'Imported Folder Child',
                    type: 'local',
                    on: false,
                  },
                  {
                    id: 'imported-nested',
                    title: 'Nested Folder',
                    type: 'folder',
                    on: false,
                    children: [
                      { id: 'imported-a', title: 'Nested A', type: 'local', on: false },
                      { id: 'imported-b', title: 'Nested B', type: 'local', on: false },
                    ],
                  },
                  {
                    id: 'imported-empty',
                    title: 'Empty Folder',
                    type: 'folder',
                    on: false,
                    children: [],
                  },
                ],
              },
              {
                id: 'imported-group',
                title: 'Imported Group',
                type: 'group',
                include: ['imported-local'],
                on: false,
              },
            ],
            {
              'imported-local':
                '# Imported hosts\n::1 localhost ; alias # loopback\n' +
                '172.16.0.10 imported-backup.local\n'.repeat(80),
              'imported-folder-child': '172.16.0.11 imported-child.local\n',
              'imported-a': '127.0.0.1 nested-a.local\n',
              'imported-b': '127.0.0.1 nested-b.local\n',
            },
          )
        }
        case 'import_data_from_url': {
          if (state.nextImportFromUrlDelayMs) {
            const ms = state.nextImportFromUrlDelayMs
            state.nextImportFromUrlDelayMs = 0
            await delay(ms)
          }
          if (Object.prototype.hasOwnProperty.call(state, 'nextImportFromUrlResult')) {
            const result = state.nextImportFromUrlResult
            delete state.nextImportFromUrlResult
            throw result
          }
          return prepareImport(
            'swh_data',
            [
              {
                id: 'imported-url',
                title: 'Imported From URL',
                type: 'remote',
                url: params[0],
                refresh_interval: 0,
                on: false,
              },
              { id: 'imported-url-local', title: 'Imported URL Local', type: 'local', on: false },
            ],
            {
              'imported-url': '172.16.0.20 imported-url.local\n',
              'imported-url-local': '172.16.0.21 imported-url-local.local\n',
            },
          )
        }
        case 'discard_import':
          if (pendingImport?.id === params[0]) pendingImport = null
          return null
        case 'rebase_import':
          if (pendingImport?.id !== params[0]) throw { kind: 'expired' }
          pendingImport.existing_list = clone(state.list)
          importSnapshot = snapshotImport()
          return clone(pendingImport)
        case 'commit_import': {
          const request = params[0]
          if (pendingImport?.id !== request.id) throw { kind: 'expired' }
          if (snapshotImport() !== importSnapshot) throw { kind: 'changed' }
          if (request.mode === 'replace' && !request.confirmed)
            throw { kind: 'invalid', detail: 'confirmation_required' }
          const selected = new Set(request.selected)
          const prune = (items, parentSelected = false) =>
            items.flatMap((item) => {
              const include = parentSelected || request.mode === 'replace' || selected.has(item.id)
              const children = prune(item.children || [], include)
              return include || children.length
                ? [{ ...item, ...(item.children ? { children } : {}) }]
                : []
            })
          let imported = prune(pendingImport.list)
          const mapping = new Map(
            flatten(imported).map((item) => [item.id, `copy-${++importCounter}`]),
          )
          for (const item of flatten(imported)) {
            const content = pendingImport.contents[item.id]
            item.id = mapping.get(item.id)
            item.on = false
            if (item.include) item.include = item.include.map((id) => mapping.get(id))
            if (content !== undefined) state.contents[item.id] = content
          }
          if (request.mode === 'append' && request.folder_name)
            imported = [
              {
                id: `copy-${++importCounter}`,
                title: request.folder_name,
                type: 'folder',
                on: false,
                children: imported,
              },
            ]
          state.list = request.mode === 'append' ? [...state.list, ...imported] : imported
          pendingImport = null
          return { imported: flatten(imported).filter((node) => node.type !== 'folder').length }
        }
        case 'update_tray_title':
        case 'find_set_window_title':
        case 'dark_mode_toggle':
        case 'hide_main_window':
        case 'quit_app':
        case 'open_url':
        case 'show_item_in_folder':
        case 'popup_menu':
          return true
        case 'check_update':
          if (state.nextCheckUpdateDelayMs) {
            const ms = state.nextCheckUpdateDelayMs
            state.nextCheckUpdateDelayMs = 0
            await delay(ms)
          }
          if (state.nextCheckUpdateResult instanceof Error) {
            const error = state.nextCheckUpdateResult
            state.nextCheckUpdateResult = { has_update: false }
            throw error
          }
          if (state.nextCheckUpdateResult?.has_update) {
            dispatchEvent('new_version', { _args: [clone(state.nextCheckUpdateResult)] })
          }
          return clone(state.nextCheckUpdateResult)
        case 'download_update':
          dispatchEvent('update_download_progress', {
            _args: [{ percent: 100, transferred: 1, total: 1, bytesPerSecond: 0 }],
          })
          dispatchEvent('update_downloaded', {
            _args: [
              clone(
                state.nextCheckUpdateResult?.has_update
                  ? state.nextCheckUpdateResult
                  : {
                      version: '5.0.1',
                      releaseNotes: 'Mock release notes',
                    },
              ),
            ],
          })
          return null
        case 'install_update':
          return null
        default:
          throw new Error(`Unhandled Tauri mock command: ${cmd}`)
      }
    },
  }
})()
