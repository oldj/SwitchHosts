import type { Page } from '@playwright/test'
import {
  expect,
  firstInvokeArg,
  getMockCalls,
  getMockState,
  showRightPanel,
  test,
} from './support/test'

async function openArabicPreferences(page: Page) {
  await page.getByLabel('Settings', { exact: true }).click()
  await page.getByText('Preferences', { exact: true }).click()
  const preferences = page.getByRole('dialog')
  await preferences.getByRole('combobox').click()
  await page.getByRole('option', { name: 'العربية', exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  return preferences
}

test('shows all languages and saves each newly supported language', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 752 })
  await page.getByLabel('Settings', { exact: true }).click()
  await page.getByText('Preferences', { exact: true }).click()
  const preferences = page.getByRole('dialog')
  const languageSelect = preferences.getByRole('combobox')
  await languageSelect.click()

  const options = page.getByRole('option')
  await expect(options).toHaveCount(17)
  for (const option of await options.all()) {
    await expect(option).toBeInViewport({ ratio: 1 })
  }

  for (const [locale, name, general] of [
    ['es', 'Español', 'General'],
    ['it', 'Italiano', 'Generali'],
    ['nl', 'Nederlands', 'Algemeen'],
    ['pt', 'Português', 'Geral'],
    ['vi', 'Tiếng Việt', 'Chung'],
    ['ru', 'Русский', 'Общие'],
    ['th', 'ไทย', 'ทั่วไป'],
    ['ar', 'العربية', 'عام'],
  ]) {
    await page.getByRole('option', { name, exact: true }).click()
    await expect(languageSelect).toHaveValue(name)
    await expect(preferences.getByRole('tab', { name: general, exact: true })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr')
    await expect.poll(async () => (await getMockState(page)).configs).toMatchObject({ locale })
    await languageSelect.click()
    await expect(page.getByRole('option', { name, exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
  }

  await page.getByRole('option', { name: 'English', exact: true }).click()
  await expect(preferences.getByRole('tab', { name: 'General', exact: true })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
})

test('tab navigation follows the visible direction when switching languages', async ({ page }) => {
  const preferences = await openArabicPreferences(page)
  const tab = (name: string) => preferences.getByRole('tab', { name, exact: true })
  await tab('عام').press('ArrowLeft')
  await expect(tab('الأوامر')).toBeFocused()
  await tab('الأوامر').press('ArrowRight')
  await expect(tab('عام')).toBeFocused()

  await preferences.getByRole('combobox').click()
  await page.getByRole('option', { name: 'English', exact: true }).click()
  await tab('General').press('ArrowRight')
  await expect(tab('Commands')).toBeFocused()
})

test('Arabic keeps file paths left-to-right and opens the original paths', async ({ page }) => {
  await showRightPanel(page)
  const preferences = await openArabicPreferences(page)
  await preferences.getByRole('tab', { name: 'متقدم' }).click()
  await expect(page.getByTestId('right-panel').getByText('/etc/hosts')).toHaveCSS(
    'direction',
    'ltr',
  )
  const paths = ['/etc/hosts', '/Users/e2e/.SwitchHosts']
  for (const path of paths) {
    const text = preferences.getByText(path, { exact: true })
    await expect(text).toHaveCSS('direction', 'ltr')
    await text.click()
  }
  await expect
    .poll(async () => {
      const calls = await getMockCalls(page)
      return calls.filter((call) => call.cmd === 'show_item_in_folder').map(firstInvokeArg)
    })
    .toEqual(paths)
})
