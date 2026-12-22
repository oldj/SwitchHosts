import {
  chooseSelectOption,
  clearMockCalls,
  expect,
  getMockCalls,
  getMockState,
  gotoApp,
  selectAllModifier,
  setListPayloads,
  showRightPanel,
  test,
} from './support/test'
import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

async function startDomainEntry(page: Page, title: string) {
  await page.getByLabel('Add').click()
  const drawer = page.getByRole('dialog')
  await drawer.getByText('Remote', { exact: true }).click()
  await drawer.getByLabel('Hosts Title', { exact: true }).fill(title)
  await drawer.getByText('Domain', { exact: true }).click()
  return drawer
}

async function editEntry(page: Page, title: string) {
  await page.locator('[data-id]').filter({ hasText: title }).click()
  await showRightPanel(page)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  return page.getByRole('dialog')
}

test.describe('remote hosts', () => {
  test('opts one subscription into ignoring certificate errors and restores verification', async ({
    page,
  }) => {
    let drawer = await editEntry(page, 'Remote Blocklist')
    const settings = () =>
      drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true })
    const checkbox = () =>
      drawer.getByRole('checkbox', { name: 'Ignore certificate errors (insecure)', exact: true })
    await expect(settings()).toHaveAttribute('aria-expanded', 'false')
    await settings().click()
    await expect(checkbox()).not.toBeChecked()
    await checkbox().check()
    await expect(drawer.getByText(/This allows man-in-the-middle attacks/)).toBeVisible()
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).toBeDisabled()
    await expect(
      drawer.getByRole('button', { name: 'Save to refresh', exact: true }),
    ).toBeDisabled()
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await getMockState(page)).list.find((item) => item.id === 'remote-blocklist')
            ?.ignore_certificate_errors,
      )
      .toBe(true)
    expect(
      (await getMockState(page)).list
        .filter((item) => item.id !== 'remote-blocklist')
        .every((item) => item.ignore_certificate_errors !== true),
    ).toBe(true)
    drawer = await editEntry(page, 'Remote Blocklist')
    await expect(settings()).toHaveAttribute('aria-expanded', 'false')
    await settings().click()
    await expect(checkbox()).toBeChecked()
    await checkbox().uncheck()
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).toBeEnabled()
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect
      .poll(
        async () =>
          (await getMockState(page)).list.find((item) => item.id === 'remote-blocklist')
            ?.ignore_certificate_errors,
      )
      .toBe(false)
  })

  test('persists custom CA certificates on one subscription and lets the user clear them', async ({
    page,
  }) => {
    const certificate = readFileSync('src-tauri/src/http/fixtures/ca.pem', 'utf8').trim()
    await page.getByLabel('Add').click()
    let drawer = page.getByRole('dialog')
    await drawer.getByText('Remote', { exact: true }).click()
    await drawer.getByLabel('Hosts Title', { exact: true }).fill('Private CA hosts')
    await drawer.getByLabel('URL', { exact: true }).fill('https://private.test/hosts')
    await expect(
      drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false')
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).not.toBeVisible()
    await drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }).click()
    await drawer
      .getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true })
      .fill(certificate)
    await drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }).click()
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).not.toBeVisible()
    await drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }).click()
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).toHaveValue(certificate)
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        return state.list.find((item) => item.title === 'Private CA hosts')?.custom_ca_pem
      })
      .toBe(certificate)
    drawer = await editEntry(page, 'Private CA hosts')
    await expect(
      drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false')
    await drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }).click()
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).toHaveValue(certificate)
    await expect(drawer.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled()
    await drawer
      .getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true })
      .fill('private key')
    await expect(
      drawer.getByRole('button', { name: 'Save to refresh', exact: true }),
    ).toBeDisabled()
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(
      drawer.getByText('Enter PEM-encoded public certificates only, without private keys.'),
    ).toBeVisible()
    await drawer
      .getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true })
      .fill('')
    await expect(
      drawer.getByRole('button', { name: 'Save to refresh', exact: true }),
    ).toBeDisabled()
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        return state.list.find((item) => item.title === 'Private CA hosts')?.custom_ca_pem
      })
      .toBe('')
    drawer = await editEntry(page, 'Private CA hosts')
    await expect(
      drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }),
    ).toHaveAttribute('aria-expanded', 'false')
    await drawer.getByRole('button', { name: 'HTTPS certificate settings', exact: true }).click()
    await expect(
      drawer.getByRole('textbox', { name: 'Custom CA certificates (optional)', exact: true }),
    ).toHaveValue('')
    await expect(drawer.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled()
    const state = await getMockState(page)
    expect(state.list.find((item) => item.id === 'remote-blocklist')?.custom_ca_pem).toBeUndefined()
  })

  test('refreshes a remote hosts entry and updates its details', async ({ page }) => {
    await page.locator('[data-id="remote-blocklist"]').click()
    await showRightPanel(page)
    await expect(page.getByText('2026-05-08 10:00:00')).toBeVisible()

    await page.getByRole('button', { name: 'Refresh', exact: true }).click()

    await expect(page.getByText('2026-05-08 12:00:00')).toBeVisible()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        return state.list.find((item) => item.id === 'remote-blocklist')?.last_refresh
      })
      .toBe('2026-05-08 12:00:00')

    const calls = await getMockCalls(page)
    expect(calls.some((call) => call.cmd === 'refresh_remote_hosts')).toBe(true)
  })

  test('creates and edits a remote hosts entry', async ({ page }) => {
    await clearMockCalls(page)

    await page.getByLabel('Add').click()
    let drawer = page.getByRole('dialog')
    await expect(drawer.getByText('Add Hosts Entry')).toBeVisible()

    await drawer.getByText('Remote', { exact: true }).click()
    await drawer.getByLabel('Hosts Title', { exact: true }).fill('QA Remote')
    await drawer.getByLabel('URL', { exact: true }).fill('https://example.test/qa.hosts')
    await chooseSelectOption(page, drawer, 'Auto Refresh', '1 hour')
    await drawer.getByRole('button', { name: 'OK' }).click()

    const row = page.locator('[data-id]').filter({ hasText: 'QA Remote' })
    await expect(row).toBeVisible()
    await row.click()
    await showRightPanel(page)
    await expect(page.getByText('https://example.test/qa.hosts')).toBeVisible()
    await expect(page.locator('#root').getByText('1 hour', { exact: true })).toBeVisible()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        const remote = state.list.find((item) => item.title === 'QA Remote')
        return {
          type: remote?.type,
          url: remote?.url,
          refreshInterval: remote?.refresh_interval,
        }
      })
      .toEqual({
        type: 'remote',
        url: 'https://example.test/qa.hosts',
        refreshInterval: 3600,
      })

    await page.getByRole('button', { name: 'Edit' }).click()
    drawer = page.getByRole('dialog')
    await expect(drawer.getByText('Edit Hosts')).toBeVisible()
    await drawer.getByLabel('Hosts Title', { exact: true }).fill('QA Remote Edited')
    await drawer.getByLabel('URL', { exact: true }).fill('https://example.test/qa-edited.hosts')
    await chooseSelectOption(page, drawer, 'Auto Refresh', '1 day')
    await drawer.getByRole('button', { name: 'OK' }).click()

    await expect(row).toContainText('QA Remote Edited')
    await expect(page.getByText('https://example.test/qa-edited.hosts')).toBeVisible()
    await expect(page.locator('#root').getByText('1 day', { exact: true })).toBeVisible()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        const remote = state.list.find((item) => item.title === 'QA Remote Edited')
        return {
          type: remote?.type,
          url: remote?.url,
          refreshInterval: remote?.refresh_interval,
        }
      })
      .toEqual({
        type: 'remote',
        url: 'https://example.test/qa-edited.hosts',
        refreshInterval: 86400,
      })

    const latestSetList = setListPayloads(await getMockCalls(page)).at(-1)
    expect(
      latestSetList?.some(
        (item) =>
          item.title === 'QA Remote Edited' &&
          item.type === 'remote' &&
          item.url === 'https://example.test/qa-edited.hosts' &&
          item.refresh_interval === 86400,
      ),
    ).toBe(true)
  })

  test('saves and reopens custom subscription intervals and can turn them off', async ({
    page,
  }) => {
    let drawer = await editEntry(page, 'Remote Blocklist')
    const savedInterval = async () =>
      (await getMockState(page)).list.find((item) => item.id === 'remote-blocklist')
        ?.refresh_interval

    await chooseSelectOption(page, drawer, 'Auto Refresh', 'Custom')
    await drawer.getByLabel('Interval', { exact: true }).fill('5')
    await chooseSelectOption(page, drawer, 'Unit', 'days')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect.poll(savedInterval).toBe(5 * 86400)
    await expect(page.getByTestId('right-panel').getByText('5 days', { exact: true })).toBeVisible()

    drawer = await editEntry(page, 'Remote Blocklist')
    await expect(drawer.getByLabel('Auto Refresh', { exact: true })).toHaveValue('Custom')
    await expect(drawer.getByLabel('Interval', { exact: true })).toHaveValue('5')
    await expect(drawer.getByLabel('Unit', { exact: true })).toHaveValue('days')
    await drawer.getByLabel('Interval', { exact: true }).fill('１５')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect.poll(savedInterval).toBe(15 * 86400)

    drawer = await editEntry(page, 'Remote Blocklist')
    await expect(drawer.getByLabel('Interval', { exact: true })).toHaveValue('15')
    await drawer.getByLabel('Interval', { exact: true }).fill('2')
    await chooseSelectOption(page, drawer, 'Unit', 'hours')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect.poll(savedInterval).toBe(2 * 3600)

    drawer = await editEntry(page, 'Remote Blocklist')
    await chooseSelectOption(page, drawer, 'Auto Refresh', 'Never')
    await expect(drawer.getByLabel('Interval', { exact: true })).not.toBeVisible()
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect.poll(savedInterval).toBe(0)

    drawer = await editEntry(page, 'Remote Blocklist')
    await expect(drawer.getByLabel('Auto Refresh', { exact: true })).toHaveValue('Never')
  })

  test('rejects invalid custom intervals and saves an exact interval for a domain source', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 480 })
    const drawer = await startDomainEntry(page, 'Custom DNS interval')
    await drawer.getByRole('textbox', { name: 'Domain list', exact: true }).fill('example.test')
    await chooseSelectOption(page, drawer, 'Auto Refresh', 'Custom')
    const amount = drawer.getByRole('textbox', { name: 'Interval', exact: true })
    const savedInterval = async () =>
      (await getMockState(page)).list.find((item) => item.title === 'Custom DNS interval')
        ?.refresh_interval

    await drawer.getByLabel('Hosts Title', { exact: true }).press('Enter')
    await expect(amount).toBeFocused()
    const error = drawer.getByRole('alert').filter({ hasText: /^Enter a whole number from 1 to / })
    await expect(error).toBeInViewport()
    expect(await savedInterval()).toBeUndefined()

    for (const invalid of ['0', '-1', '1.5', '1e2', String(Number.MAX_SAFE_INTEGER)]) {
      await amount.fill(invalid)
      await amount.press('Enter')
      await expect(amount).toHaveAttribute('aria-invalid', 'true')
      await expect(error).toBeVisible()
      await expect(amount).toHaveValue(invalid)
      expect(await savedInterval()).toBeUndefined()
    }

    await amount.fill('90')
    await amount.press('Enter')
    await expect.poll(savedInterval).toBe(90 * 60)

    const reopened = await editEntry(page, 'Custom DNS interval')
    await expect(reopened.getByLabel('Interval', { exact: true })).toHaveValue('90')
    await expect(reopened.getByLabel('Unit', { exact: true })).toHaveValue('minutes')
    await reopened.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(
      page.getByTestId('right-panel').getByText('90 minutes', { exact: true }),
    ).toBeVisible()
  })

  test('preserves an exact seconds interval when editing another field', async ({ page }) => {
    await gotoApp(page, '/?e2eLegacyInterval=true')
    const drawer = await editEntry(page, 'Remote Blocklist')
    await expect(drawer.getByLabel('Auto Refresh', { exact: true })).toHaveValue('90 seconds')
    await expect(drawer.getByLabel('Interval', { exact: true })).not.toBeVisible()
    await drawer.getByLabel('Hosts Title', { exact: true }).fill('Renamed subscription')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        const remote = state.list.find((item) => item.title === 'Renamed subscription')
        return remote?.refresh_interval
      })
      .toBe(90)

    const reopened = await editEntry(page, 'Renamed subscription')
    await chooseSelectOption(page, reopened, 'Auto Refresh', 'Custom')
    await expect(reopened.getByLabel('Interval', { exact: true })).toHaveValue('')
    await reopened.getByLabel('Unit', { exact: true }).click()
    await expect(page.getByRole('option')).toHaveText(['minutes', 'hours', 'days'])
  })

  test('keeps remote refresh metadata unchanged when refresh fails', async ({ page }) => {
    await clearMockCalls(page)
    await page.evaluate(() => {
      window.__SWITCHHOSTS_E2E__.failNextRefresh({
        code: 'network',
        message: 'Network unavailable',
      })
    })

    await page.locator('[data-id="remote-blocklist"]').click()
    await showRightPanel(page)
    await expect(page.getByText('2026-05-08 10:00:00')).toBeVisible()
    await page.getByRole('button', { name: 'Refresh', exact: true }).click()

    await expect(page.getByText('2026-05-08 10:00:00')).toBeVisible()
    await expect(page.getByText('2026-05-08 12:00:00')).toHaveCount(0)
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        const remote = state.list.find((item) => item.id === 'remote-blocklist')
        return {
          lastRefresh: remote?.last_refresh,
          lastRefreshMs: remote?.last_refresh_ms,
        }
      })
      .toEqual({
        lastRefresh: '2026-05-08 10:00:00',
        lastRefreshMs: 1778196000000,
      })

    const calls = await getMockCalls(page)
    expect(calls.some((call) => call.cmd === 'refresh_remote_hosts')).toBe(true)
  })

  test('pastes a domain list, normalizes URLs, and resolves each unique domain', async ({
    page,
  }) => {
    await clearMockCalls(page)
    const drawer = await startDomainEntry(page, 'Batch Domains')
    const input = drawer.getByRole('textbox', { name: 'Domain list', exact: true })
    await input.fill(
      'https://GitHub.com/features\napi.github.com\n\nGITHUB.COM\nhttps://example.org/docs',
    )
    await input.press(`${selectAllModifier}+Enter`)

    await expect(drawer).not.toBeVisible()
    await expect
      .poll(async () => {
        const entry = (await getMockState(page)).list.find((item) => item.title === 'Batch Domains')
        return {
          source: entry?.source,
          domains: entry?.domains,
          status: entry?.domain_refresh_status,
          results: entry?.domain_results?.map((result) => result.domain),
        }
      })
      .toEqual({
        source: 'domain',
        domains: ['github.com', 'api.github.com', 'example.org'],
        status: 'complete',
        results: ['github.com', 'api.github.com', 'example.org'],
      })
    const state = await getMockState(page)
    const entry = state.list.find((item) => item.title === 'Batch Domains')!
    expect(state.contents[entry.id]).toContain('203.0.113.10 github.com')
    expect(state.contents[entry.id]).toContain('# 203.0.113.110 github.com')
    expect(
      (await getMockCalls(page)).filter((call) => call.cmd === 'refresh_remote_hosts'),
    ).toHaveLength(1)

    // Creation selects the entry itself. Its automatic refresh can finish
    // before that selection, so details must catch up without a second click.
    await showRightPanel(page)
    const rightPanel = page.getByTestId('right-panel')
    await expect(
      rightPanel.getByText('3 updated · 0 using previous IPs · 0 unresolved'),
    ).toBeVisible()
    await expect(rightPanel.getByText('2026-05-08 12:00:00', { exact: true }).first()).toBeVisible()
  })

  test('keeps Enter as a newline and blocks saving an invalid domain line', async ({ page }) => {
    const drawer = await startDomainEntry(page, 'Invalid Domains')
    const input = drawer.getByRole('textbox', { name: 'Domain list', exact: true })
    await clearMockCalls(page)
    await input.fill('github.com')
    await input.press('End')
    await input.press('Enter')
    await input.pressSequentially('not a domain')
    await expect(input).toHaveValue('github.com\nnot a domain')
    await expect(drawer).toBeVisible()
    expect(setListPayloads(await getMockCalls(page))).toHaveLength(0)

    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(drawer).toBeVisible()
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveValue('github.com\nnot a domain')
    expect((await getMockState(page)).list.some((item) => item.title === 'Invalid Domains')).toBe(
      false,
    )
    expect((await getMockCalls(page)).some((call) => call.cmd === 'refresh_remote_hosts')).toBe(
      false,
    )
  })

  test('blocks more than 100 unique domains and saves the boundary without truncation', async ({
    page,
  }) => {
    const drawer = await startDomainEntry(page, 'Domain Limit')
    const input = drawer.getByRole('textbox', { name: 'Domain list', exact: true })
    const domains = Array.from({ length: 101 }, (_, index) => `domain${index}.test`)
    await clearMockCalls(page)
    await input.fill(domains.join('\n'))
    await input.press(`${selectAllModifier}+Enter`)
    await expect(drawer).toBeVisible()
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    await expect(input).toHaveValue(domains.join('\n'))
    expect(setListPayloads(await getMockCalls(page))).toHaveLength(0)
    expect((await getMockCalls(page)).some((call) => call.cmd === 'refresh_remote_hosts')).toBe(
      false,
    )

    const allowedDomains = domains.slice(0, 100)
    await input.fill([...allowedDomains, 'DOMAIN0.TEST', 'https://domain1.test/path'].join('\n'))
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(drawer).not.toBeVisible()
    await expect
      .poll(async () => {
        const entry = (await getMockState(page)).list.find((item) => item.title === 'Domain Limit')
        return entry?.domains
      })
      .toEqual(allowedDomains)
  })

  test('disables refresh while domain edits are unsaved', async ({ page }) => {
    let drawer = await startDomainEntry(page, 'Editable Domains')
    await drawer
      .getByRole('textbox', { name: 'Domain list', exact: true })
      .fill('github.com\napi.github.com')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(drawer).not.toBeVisible()

    drawer = await editEntry(page, 'Editable Domains')
    await expect(drawer.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled()
    await clearMockCalls(page)
    await drawer
      .getByRole('textbox', { name: 'Domain list', exact: true })
      .fill('github.com\ndocs.example.org')
    await expect(
      drawer.getByRole('button', { name: 'Save to resolve', exact: true }),
    ).toBeDisabled()
    await drawer.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(
      (await getMockState(page)).list.find((item) => item.title === 'Editable Domains')?.domains,
    ).toEqual(['github.com', 'api.github.com'])
    expect((await getMockCalls(page)).some((call) => call.cmd === 'refresh_remote_hosts')).toBe(
      false,
    )
  })

  test('shows partial results, keeps cached IPs, and removes deleted domains', async ({ page }) => {
    let drawer = await startDomainEntry(page, 'Partial Domains')
    await drawer
      .getByRole('textbox', { name: 'Domain list', exact: true })
      .fill('github.com\napi.github.com')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(drawer).not.toBeVisible()

    drawer = await editEntry(page, 'Partial Domains')
    await drawer
      .getByRole('textbox', { name: 'Domain list', exact: true })
      .fill('github.com\nunavailable.example.org\ndocs.example.org')
    await page.evaluate(() =>
      window.__SWITCHHOSTS_E2E__.setNextDomainRefreshFailures({
        'github.com': 'DNS request timed out',
        'unavailable.example.org': 'No A records found',
      }),
    )
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect(drawer).not.toBeVisible()
    await expect
      .poll(async () => {
        const entry = (await getMockState(page)).list.find(
          (item) => item.title === 'Partial Domains',
        )
        return entry?.domain_results?.map((result) => [result.domain, result.status])
      })
      .toEqual([
        ['github.com', 'stale'],
        ['unavailable.example.org', 'failed'],
        ['docs.example.org', 'resolved'],
      ])

    const state = await getMockState(page)
    const entry = state.list.find((item) => item.title === 'Partial Domains')!
    expect(entry.domain_refresh_status).toBe('partial')
    expect(state.contents[entry.id]).toContain('203.0.113.10 github.com')
    expect(state.contents[entry.id]).not.toContain('api.github.com')
    expect(state.contents[entry.id]).not.toContain('unavailable.example.org')

    drawer = await editEntry(page, 'Partial Domains')
    const details = drawer.locator('details')
    await expect(details).not.toHaveAttribute('open')
    await expect(drawer.getByText('1 updated · 1 using previous IPs · 1 unresolved')).toBeVisible()
    await details.locator('summary').click()
    await expect(details.getByText('github.com', { exact: true })).toBeVisible()
    await expect(details.getByText('DNS request timed out', { exact: true })).toBeVisible()
    await expect(details.getByText('No A records found', { exact: true })).toBeVisible()
  })

  test('loads and migrates a legacy single-domain entry', async ({ page }) => {
    await gotoApp(page, '/?e2eLegacyDomain=true')
    const drawer = await editEntry(page, 'Legacy Domain')
    const input = drawer.getByRole('textbox', { name: 'Domain list', exact: true })
    await expect(input).toHaveValue('github.com')
    await input.fill('github.com\napi.github.com')
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()
    await expect
      .poll(async () => {
        const entry = (await getMockState(page)).list.find((item) => item.id === 'legacy-domain')
        return { domains: entry?.domains, status: entry?.domain_refresh_status }
      })
      .toEqual({ domains: ['github.com', 'api.github.com'], status: 'complete' })
  })

  test('repairs an imported domain list and regenerates its content on save', async ({ page }) => {
    await gotoApp(page, '/?e2eMalformedDomain=true')
    const drawer = await editEntry(page, 'Imported Domains')
    const input = drawer.getByRole('textbox', { name: 'Domain list', exact: true })
    await expect(input).toHaveValue('github.com\nbad domain')
    await clearMockCalls(page)
    await input.fill('github.com')
    await expect(
      drawer.getByRole('button', { name: 'Save to resolve', exact: true }),
    ).toBeDisabled()
    await drawer.getByRole('button', { name: 'OK', exact: true }).click()

    await expect(drawer).not.toBeVisible()
    await expect
      .poll(async () => {
        const state = await getMockState(page)
        const entry = state.list.find((item) => item.id === 'malformed-domain')
        return {
          domains: entry?.domains,
          status: entry?.domain_refresh_status,
          content: state.contents['malformed-domain'],
        }
      })
      .toEqual({
        domains: ['github.com'],
        status: 'complete',
        content: '203.0.113.10 github.com\n# 203.0.113.110 github.com\n',
      })
    expect(
      (await getMockCalls(page)).filter((call) => call.cmd === 'refresh_remote_hosts'),
    ).toHaveLength(1)
    await expect(
      page.getByTestId('right-panel').getByText('1 updated · 0 using previous IPs · 0 unresolved'),
    ).toBeVisible()
  })
})
