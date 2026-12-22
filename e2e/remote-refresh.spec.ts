import type { Page } from '@playwright/test'
import {
  clearMockCalls,
  expect,
  getMockCalls,
  getMockState,
  gotoApp,
  showRightPanel,
  test,
} from './support/test'

const all = (page: Page) => page.getByRole('button', { name: 'Refresh all remote hosts' })
const row = (page: Page) => page.locator('[data-id="remote-blocklist"]')
const single = (page: Page) => row(page).getByRole('button', { name: 'Refresh Remote Blocklist' })

async function holdRefresh(page: Page) {
  await page.evaluate(() => {
    const internals = (window as any).__TAURI_INTERNALS__
    const invoke = internals.invoke
    const gate = new Promise<void>((resolve) => {
      internals.finishRefresh = resolve
    })
    internals.invoke = async (command: string, ...args: unknown[]) => {
      if (command === 'refresh_remote_hosts' || command === 'refresh_all_remote_hosts') await gate
      return invoke(command, ...args)
    }
  })
}
const release = (page: Page) =>
  page.evaluate(() => (window as any).__TAURI_INTERNALS__.finishRefresh())

test('hides refresh all without remote entries and finds nested ones', async ({ page }) => {
  await gotoApp(page, '/?e2eNoRemote')
  await expect(page.locator('[data-id="local-api"]')).toBeVisible()
  await expect(all(page)).toHaveCount(0)
  await gotoApp(page, '/?e2eNoRemote&e2eNestedRemote')
  await expect(all(page)).toBeVisible()
  await all(page).click()
  await expect(page.getByText('Total 1 · Updated 1 · Unchanged 0 · Failed 0')).toBeVisible()
})

test('refreshes all entries in one batch, blocks manual overlap and updates details', async ({
  page,
}) => {
  await gotoApp(page, '/?e2eNestedRemote')
  await row(page).click()
  await showRightPanel(page)
  const details = page.getByRole('button', { name: 'Refresh', exact: true })
  await holdRefresh(page)
  await clearMockCalls(page)
  await all(page).click()
  await expect(all(page)).toBeDisabled()
  await expect(details).toBeDisabled()
  await row(page).hover()
  await expect(single(page)).toBeDisabled()
  await release(page)
  await expect(page.getByText('Total 2 · Updated 1 · Unchanged 1 · Failed 0')).toBeVisible()
  await expect(page.getByText('2026-05-08 12:00:00')).toBeVisible()
  await expect(details).toBeEnabled()
  await expect(all(page)).toBeEnabled()
  expect(
    (await getMockCalls(page)).filter((c) => c.cmd.startsWith('refresh_')).map((c) => c.cmd),
  ).toEqual(['refresh_all_remote_hosts'])
  await expect(row(page).getByRole('switch')).toHaveAttribute('aria-checked', 'false')
})

test('refreshes an unselected row and the batch without applying a local draft', async ({
  page,
}) => {
  await page.locator('[data-id="local-api"]').click()
  const editor = page.locator('.cm-content')
  await expect(editor).toContainText('api.local')
  await editor.click()
  await page.keyboard.type('draft.test')
  await clearMockCalls(page)
  await expect(single(page)).toHaveCSS('opacity', '0')
  await row(page).hover()
  await expect(single(page)).toHaveCSS('opacity', '1')
  await single(page).click()
  await expect(page.getByText('No changes', { exact: true })).toBeVisible()
  await expect(row(page)).toHaveAttribute('data-selected', '0')
  await expect(editor).toContainText('draft.test')
  await editor.click()
  await all(page).click()
  await expect(page.getByText('Total 1 · Updated 0 · Unchanged 1 · Failed 0')).toBeVisible()
  await expect(editor).toContainText('draft.test')
  expect((await getMockState(page)).contents['local-api']).not.toContain('draft.test')
  expect((await getMockCalls(page)).filter((c) => c.cmd === 'apply_hosts_selection')).toHaveLength(
    0,
  )
})

test('shares pending refresh across row, details, editor and menu', async ({ page }) => {
  await row(page).click()
  await showRightPanel(page)
  await holdRefresh(page)
  await row(page).hover()
  await single(page).click()
  await page.mouse.move(500, 400)
  await expect(single(page)).toHaveCSS('opacity', '1')
  await expect(single(page)).toBeDisabled()
  await expect(all(page)).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeDisabled()
  await row(page).click({ button: 'right' })
  const menus = (await getMockCalls(page)).filter((c) => c.cmd === 'popup_menu')
  expect(menus.at(-1)?.args?.args?.[0]).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ label: 'Refresh', enabled: false })]),
  })
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const button = page.getByRole('dialog').getByRole('button', { name: 'Refresh', exact: true })
  await expect(button).toBeDisabled()
  await release(page)
  await expect(button).toBeEnabled()
})

test('reports partial failures and distinguishes system write errors', async ({ page }) => {
  await gotoApp(page, '/?e2eNestedRemote')
  await page.evaluate(() => window.__SWITCHHOSTS_E2E__.failNextRefresh({ message: 'Timed out' }))
  await all(page).click()
  const notice = page.getByRole('alert').filter({ hasText: 'Failed remote refreshes: 1' })
  await expect(notice).toContainText('Total 2 · Updated 1 · Unchanged 0')
  await expect(notice.locator('[data-partial=true]')).toBeVisible()
  await notice.getByRole('button', { name: /Remote Blocklist.*Connection timed out/ }).click()
  await expect(notice.getByText('Timed out', { exact: true })).toBeVisible()
  await notice.getByRole('button', { name: 'Close' }).click()
  await expect(notice).toHaveCount(0)
  await page.evaluate(() => window.__SWITCHHOSTS_E2E__.failNextRefresh({ code: 'apply_failed' }))
  await single(page).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('Refreshed, but failed to apply system hosts.')).toBeVisible()
  await expect(all(page)).toBeEnabled()
})

test('keeps refresh and the switch accessible at minimum sidebar width', async ({ page }) => {
  await gotoApp(page, '/?e2eNarrowSidebar')
  await row(page).click()
  await expect(page.getByTestId('left-panel')).toHaveCSS('width', '100px')
  await row(page).hover()
  await single(page).click({ trial: true })
  await row(page).getByRole('switch').click({ trial: true })
})

test('keeps file errors compact, copies full details and pauses dismissal while expanded', async ({
  page,
}) => {
  await page.clock.install()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          ;(window as any).copiedDetails = value
        },
      },
    })
    window.__SWITCHHOSTS_E2E__.failNextRefresh({
      code: 'fetch_failed',
      message:
        'file:///tmp/test%20file.hosts: read /tmp/test file.hosts: No such file or directory (os error 2)',
    })
  })
  await row(page).hover()
  await single(page).click()
  const notice = page.getByRole('alert').filter({ hasText: 'Failed to refresh Remote Blocklist' })
  await expect(notice).toContainText('File not found: test file.hosts')
  await expect(notice).not.toContainText('/tmp/')
  const toggle = notice.getByRole('button', { name: 'View details' })
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(notice).toContainText('Check if the file was moved or deleted.')
  await notice.getByRole('button', { name: 'Copy details' }).click()
  await expect(notice.getByText('Copied')).toBeVisible()
  expect(await page.evaluate(() => (window as any).copiedDetails)).toBe(
    'Remote Blocklist\nFile not found: test file.hosts\n/tmp/test file.hosts\nNo such file or directory (os error 2)',
  )
  await page.mouse.move(10, 10)
  await page.clock.fastForward(8000)
  await expect(notice).toBeVisible()
  await toggle.click()
  await page.mouse.move(10, 10)
  await page.clock.fastForward(8000)
  await expect(notice).toHaveCount(0)
})

test('all failures use an error icon and scroll after five rows', async ({ page }) => {
  await page.evaluate(() => {
    const internals = (window as any).__TAURI_INTERNALS__
    const invoke = internals.invoke
    internals.invoke = async (command: string, ...args: unknown[]) => {
      if (command === 'refresh_all_remote_hosts')
        return Array.from({ length: 7 }, (_, i) => ({
          id: i ? 'entry-' + i : 'remote-blocklist',
          success: false,
          code: 'fetch_failed',
          message: 'HTTP ' + (400 + i),
        }))
      return invoke(command, ...args)
    }
  })
  await all(page).click()
  const notice = page.getByRole('alert').filter({ hasText: 'Failed remote refreshes: 7' })
  await expect(notice.locator('[data-partial=false]')).toBeVisible()
  const rows = notice.getByRole('button', { name: /HTTP/ })
  await expect(rows).toHaveCount(7)
  await expect(rows.nth(4)).toBeInViewport({ ratio: 1 })
  await expect(rows.nth(5)).not.toBeInViewport()
  await rows.last().click()
  await expect(notice.getByRole('button', { name: 'Copy details' })).toBeVisible()
})

test('keeps long Windows file names in the details without widening the notice', async ({
  page,
}) => {
  const name = 'x'.repeat(160) + '.hosts'
  const path = 'C:\\Users\\test\\' + name
  await page.evaluate(
    (path) =>
      window.__SWITCHHOSTS_E2E__.failNextRefresh({
        code: 'fetch_failed',
        message:
          'file:///' +
          path +
          ': read ' +
          path +
          ': The system cannot find the file specified. (os error 2)',
      }),
    path,
  )
  await row(page).hover()
  await single(page).click()
  const notice = page.getByRole('alert').filter({ hasText: 'Failed to refresh Remote Blocklist' })
  await expect(notice).toContainText('File not found: ' + name)
  const toggle = notice.getByRole('button', { name: 'View details' })
  await expect(toggle).toBeInViewport({ ratio: 1 })
  await toggle.click()
  await expect(notice.locator('pre')).toContainText(path)
  expect(await notice.locator('pre').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('keeps sidebar controls reachable in short windows', async ({ page }) => {
  const settings = page.getByRole('button', { name: 'Settings', exact: true })
  await page.setViewportSize({ width: 720, height: 260 })
  await expect(settings).toBeInViewport({ ratio: 1 })
  await page.setViewportSize({ width: 300, height: 200 })
  for (const button of [
    all(page),
    page.getByRole('button', { name: 'Trashcan', exact: true }),
    settings,
  ]) {
    await button.scrollIntoViewIfNeeded()
    await button.click({ trial: true, timeout: 2500 })
    await expect(button).toBeInViewport({ ratio: 1 })
  }
})

test('retries replace expanded batch failures and clear them on success', async ({ page }) => {
  await gotoApp(page, '/?e2eNestedRemote')
  const notices = page.getByRole('alert').filter({ hasText: 'Failed remote refreshes' })
  for (const message of ['HTTP 404', 'HTTP 503']) {
    await page.evaluate(
      (message) => window.__SWITCHHOSTS_E2E__.failNextRefresh({ message }),
      message,
    )
    await all(page).click()
    const item = notices.getByRole('button', { name: new RegExp(message) })
    await expect(item).toBeVisible()
    await expect(notices).toHaveCount(1)
    await expect(item).toHaveAttribute('aria-expanded', 'false')
    await item.click()
    await expect(notices.getByRole('button', { name: 'Copy details' })).toBeInViewport()
  }
  await all(page).click()
  await expect(page.getByText(/Total 2 .*Failed 0/)).toBeVisible()
  await expect(notices).toHaveCount(0)
})

test('expanded errors leave room for other refresh results and scroll in a short window', async ({
  page,
}) => {
  await gotoApp(page, '/?e2eNestedRemote')
  await page.evaluate(() =>
    window.__SWITCHHOSTS_E2E__.failNextRefresh({
      message: 'The request timed out. Check your network connection and try again.',
    }),
  )
  await all(page).click()
  const batch = page.getByRole('alert').filter({ hasText: 'Failed remote refreshes' })
  await batch.getByRole('button', { name: /Connection timed out/ }).click()
  await expect(batch.getByRole('button', { name: 'Copy details' })).toBeVisible()
  await page.evaluate(() => window.__SWITCHHOSTS_E2E__.failNextRefresh({ message: 'HTTP 404' }))
  await row(page).hover()
  await single(page).click()
  const latest = page.getByRole('alert').filter({ hasText: 'Failed to refresh Remote Blocklist' })
  await expect(latest).toBeVisible()
  await expect
    .poll(() => batch.evaluate((el) => el.clientHeight >= el.firstElementChild!.clientHeight))
    .toBe(true)
  await page.setViewportSize({ width: 560, height: 230 })
  await latest.getByRole('button', { name: 'View details' }).click({ timeout: 3000 })
  await latest.getByRole('button', { name: 'Copy details' }).click({ trial: true, timeout: 3000 })
  await latest.getByRole('button', { name: 'Close' }).click({ timeout: 3000 })
  await batch.getByRole('button', { name: 'Close' }).click({ timeout: 3000 })
})
