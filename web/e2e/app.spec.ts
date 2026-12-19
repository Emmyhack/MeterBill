import { expect, test } from '@playwright/test'
test('sample calculation persists and exports a PNG', async ({page}) => {
  await page.goto('/'); page.on('dialog', dialog=>dialog.accept())
  await page.getByRole('button',{name:'Load sample data'}).click()
  await expect(page.getByText('62.3 kWh')).toBeVisible()
  await expect(page.getByText('₦14,158.92').first()).toBeVisible()
  await page.getByLabel('Cost per Unit (₦/kWh)').fill('250.00')
  await expect(page.getByText('₦15,575.00').first()).toBeVisible()
  const download = page.waitForEvent('download')
  await page.getByRole('button',{name:'Download PNG'}).click()
  const file = await download; expect(file.suggestedFilename()).toMatch(/^light-bill-.*\.png$/)
  const path = await file.path(); expect(path).toBeTruthy()
  await page.reload(); await expect(page.getByLabel('Cost per Unit (₦/kWh)')).toHaveValue('250.00')
})

test('invalid bills cannot be shared or printed', async ({ page }) => {
  await page.goto('/')
  await page.evaluate(() => {
    window.print = () => { throw new Error('Invalid bill reached window.print') }
  })

  for (const name of ['Export Image', 'Download PNG', 'Print', 'Copy summary']) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.getByText('Fix the validation errors before sharing this bill.')).toBeVisible()
  }

  page.on('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Load sample data' }).click()
  await expect(page.getByText(/Last saved locally at/)).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.export-bill')).toBeVisible()
  await page.emulateMedia({ media: 'screen' })
  await page.getByRole('textbox', { name: 'Unit 1 name', exact: true }).fill(' ')
  await expect(page.getByText('Unit 1 needs a name')).toBeVisible()
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.export-bill')).toHaveCount(0)
  await expect(page.getByText('Fix the validation errors before printing this bill.')).toBeVisible()
})

test('selected charges and readings survive rollover in local bill history', async ({ page }) => {
  await page.goto('/')
  page.on('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Load sample data' }).click()
  await page.getByRole('button', { name: 'Add charge' }).click()
  const units = page.getByRole('group', { name: 'Units included in Service charge' })
  await units.getByRole('checkbox', { name: 'Shop 1', exact: true }).uncheck()
  await expect(page.getByRole('row').filter({ has: page.getByRole('textbox', { name: 'Unit 1 name', exact: true }) })
    .locator('[data-label="Extras"]')).toHaveText('₦0.00')
  await expect(page.getByRole('row').filter({ has: page.getByRole('textbox', { name: 'Unit 2 name', exact: true }) })
    .locator('[data-label="Extras"]')).toHaveText('₦142.86')
  await page.getByRole('textbox', { name: 'Shop 1 amount paid' }).fill('500')
  await page.getByRole('button', { name: 'Start next month' }).click()
  await expect(page.getByLabel('Billing period')).toHaveValue('December 2026')
  await expect(page.getByRole('textbox', { name: 'Shop 1 old reading' })).toHaveValue('18.4')
  await expect(page.getByRole('textbox', { name: 'Shop 1 new reading' })).toBeEmpty()
  await expect(page.getByRole('textbox', { name: 'Shop 1 amount paid' })).toBeEmpty()
  await expect(page.getByText('No custom charges.', { exact: false })).toBeVisible()

  await page.reload()
  await page.getByRole('listitem').filter({ hasText: 'November 2026 Electricity Bill' })
    .getByRole('button', { name: 'Open' }).click()
  await expect(page.getByRole('textbox', { name: 'Shop 1 amount paid' })).toHaveValue('500')
  await expect(units.getByRole('checkbox', { name: 'Shop 1', exact: true })).not.toBeChecked()
  await expect(page.getByRole('listitem').filter({ hasText: 'December 2026 Electricity Bill' })).toBeVisible()
})

test('imports pasted text and uploaded CSV files into the bill', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await page.getByLabel('Text to import').fill('November 2026\nRate: 250\nShop 1: new 18.4, old 11.9, paid 1000\nRepair 2500 for Shop 1')
  await expect(page.locator('.import-units')).toContainText('Updates existing')
  await page.getByRole('button', { name: 'Fill current bill' }).click()
  await expect(page.getByText('Imported 1 unit and 1 charge.')).toBeVisible()
  await expect(page.getByLabel('Cost per Unit (₦/kWh)')).toHaveValue('250')
  await expect(page.getByLabel('Shop 1 new reading')).toHaveValue('18.4')
  await expect(page.getByLabel('Shop 1 amount paid')).toHaveValue('1000')
  await expect(page.locator('.charge-card select').first()).toHaveValue('single_unit')

  page.on('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Import text or file' }).click()
  await page.locator('.import-file input[type=file]').setInputFiles({ name: 'readings.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Tenant,Old,New\nFlat A,10,20\nFlat B,5,9\n') })
  await expect(page.getByText('Loaded readings.csv')).toBeVisible()
  await page.getByRole('button', { name: 'Replace bill with these units' }).click()
  await expect(page.getByRole('textbox', { name: 'Unit 1 name', exact: true })).toHaveValue('Flat A')
  await expect(page.getByRole('textbox', { name: 'Unit 3 name', exact: true })).toHaveCount(0)
  await expect(page.getByText('14 kWh')).toBeVisible()
})
