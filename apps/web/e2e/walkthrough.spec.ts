/**
 * The walk-through, in a real browser, against a throwaway API.
 *
 * One donation, end to end, through the screens a blood bank uses — each act
 * made by the role that may make it, switched on the DEV IDENTITY band, so
 * the separation of duties the API enforces is exercised rather than
 * bypassed:
 *
 *   register a donor · screen · collect       (blood bank officer)
 *   record the panel                          (laboratory scientist)
 *   verify the panel                          (administrator — a second person, SOD-1)
 *   prepare · print and scan the label        (laboratory scientist)
 *   release                                   (quality officer — a third person, SOD-3)
 *   an out-of-range reading, then back in     (inventory officer)
 *   disposition the exposed unit, close it    (quality officer)
 *   count the fridge it sits in               (inventory officer)
 *   reconcile the count                       (quality officer — did not count, SOD-10)
 *
 * The decisions are the API's; this test asserts that the screens carry a
 * person through them, and that each refusal-free step lands where it should.
 * The violation attempts live where the rules are decided: apps/api/tests and
 * `npm run db:verify`.
 */

import { expect, test, type Locator, type Page } from '@playwright/test';

const ROLE_COOKIE = 'haemos_dev_role';

type Role = 'bb_admin' | 'quality_officer' | 'lab_scientist' | 'bb_officer' | 'inventory_officer';

/** Switch identity on the band — the same control a developer uses. */
async function actAs(page: Page, role: Role): Promise<void> {
  const band = page.locator('#dev-role');
  if ((await band.inputValue()) !== role) {
    await band.selectOption(role);
    await expect
      .poll(async () => (await page.context().cookies()).find((c) => c.name === ROLE_COOKIE)?.value)
      .toBe(role);
  }
  await page.reload();
  await settle(page);
}

/**
 * Dev mode compiles on first visit and hydrates after; act only once it has.
 * URLs are awaited with toHaveURL, not waitForURL: a server action's redirect
 * is a soft navigation, and waitForURL can wait for a load event that never fires.
 */
async function settle(page: Page): Promise<void> {
  await expect(page.getByRole('main')).toHaveAttribute('data-interactive', 'true');
}

async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await settle(page);
}

/** The form whose submit button carries this name. */
function formWith(scope: Page, button: string | RegExp): Locator {
  return scope.locator('form').filter({ has: scope.getByRole('button', { name: button }) });
}

function badge(page: Page, text: string | RegExp): Locator {
  return page.locator('[data-slot="state-badge"]', { hasText: text }).first();
}

test('a donation from donor to released stock, an excursion, and a count', async ({ page }) => {
  // -------------------------------------------------------------------------
  // Donor, screening, collection — the blood bank officer at the chair
  // -------------------------------------------------------------------------
  await visit(page, '/donors');
  await actAs(page, 'bb_officer');

  await page.locator('summary', { hasText: 'Register a donor' }).click();
  const register = formWith(page, 'Register donor');
  await register.getByLabel('Given name').fill('Walk');
  await register.getByLabel('Family name').fill('Through');
  await register.getByLabel('Date of birth').fill('1986-04-12');
  await register.getByLabel('Sex at birth').selectOption('female');
  await register.getByLabel('National ID').fill(`E2E-${String(Date.now())}`);
  await register.getByLabel('Consent form signed').fill('CF-2026-1');
  await register.getByRole('checkbox').check();
  await register.getByRole('button', { name: 'Register donor' }).click();
  await expect(page).toHaveURL(/\/donors\/[A-Z0-9]+-D-\d+$/, { timeout: 180_000 });
  await settle(page);
  await expect(badge(page, 'Consent CF-2026-1')).toBeVisible();

  await page.locator('summary', { hasText: 'Record a screening' }).click();
  const screening = formWith(page, 'Record screening');
  await screening.getByLabel('Hb (g/dL)').fill('14.1');
  await screening.getByLabel('Weight (kg)').fill('68');
  await screening.getByLabel('Your decision').selectOption('yes');
  await screening.getByRole('button', { name: 'Record screening' }).click();
  await expect(screening.getByRole('status')).toContainText('passed');

  await page.locator('summary', { hasText: 'Record a donation' }).click();
  const donate = formWith(page, /Start collection/);
  await expect(donate.getByLabel('Screening')).toBeVisible();
  await donate.getByRole('button', { name: /Start collection/ }).click();
  await expect(page).toHaveURL(/\/donations\/K0001/, { timeout: 180_000 });
  await settle(page);

  const complete = formWith(page, 'Complete collection');
  await complete.getByLabel('Volume collected (mL)').fill('450');
  await complete.getByRole('button', { name: 'Complete collection' }).click();
  await expect(page.getByRole('button', { name: 'Complete collection' })).toHaveCount(0);

  // -------------------------------------------------------------------------
  // The panel: recorded by one scientist, verified by another person (SOD-1)
  // -------------------------------------------------------------------------
  await actAs(page, 'lab_scientist');
  const panel = page.locator('section', {
    has: page.getByRole('heading', { name: 'Test panel', exact: true }),
  });
  const toRecord = panel.locator('summary', { hasText: /^\s*Record / });
  for (let remaining = await toRecord.count(); remaining > 0; remaining -= 1) {
    const summary = toRecord.first();
    await summary.click();
    const form = summary.locator('xpath=..');
    const forward = form.locator('select[name="forwardAbo"]');
    if ((await forward.count()) > 0) {
      await forward.selectOption('A');
      await form.locator('select[name="reverseAbo"]').selectOption('A');
      await form.locator('select[name="rhD"]').selectOption('positive');
    } else {
      await form.locator('select[name="outcome"]').selectOption('non_reactive');
    }
    await form.getByRole('button', { name: 'Record result' }).click();
    await expect(toRecord).toHaveCount(remaining - 1);
    // The save re-renders the panel; the next row is acted on once that settles.
    await settle(page);
  }

  // The scientist is not offered verification of their own results.
  await expect(panel.getByRole('button', { name: 'Verify', exact: true })).toHaveCount(0);

  await actAs(page, 'bb_admin');
  const verify = panel.getByRole('button', { name: 'Verify', exact: true });
  for (let remaining = await verify.count(); remaining > 0; remaining -= 1) {
    await verify.first().click();
    await expect(verify).toHaveCount(remaining - 1);
    await settle(page);
  }
  await expect(badge(page, 'Panel complete and passed')).toBeVisible();

  // -------------------------------------------------------------------------
  // Components, and the label printed and scanned back
  // -------------------------------------------------------------------------
  await actAs(page, 'lab_scientist');
  await page.locator('summary', { hasText: 'Prepare components' }).click();
  const prepare = formWith(page, 'Prepare into quarantine');
  await prepare.locator('select[name="productCode"]').first().selectOption('RBCLR');
  await prepare
    .locator('select[name="locationId"]')
    .first()
    .selectOption({ label: 'Quarantine fridge (2 to 6 °C)' });
  await prepare.getByRole('button', { name: 'Prepare into quarantine' }).click();

  const unitLink = page.getByRole('link', { name: /-RBCLR$/ }).first();
  await expect(unitLink).toBeVisible();
  const unitNumber = (await unitLink.textContent())?.trim() ?? '';
  expect(unitNumber).toMatch(/^K0001\d{8}[0-9A-Z*]-RBCLR$/);

  // The forward trace reaches the new bag.
  const trace = page.getByRole('list', { name: 'Components' });
  await expect(trace).toContainText(unitNumber);

  await unitLink.click();
  await expect(page).toHaveURL(new RegExp(`/inventory/${unitNumber.replace('*', '\\*')}$`), {
    timeout: 180_000,
  });
  await settle(page);

  await page.getByRole('button', { name: 'Print label' }).click();
  const scanBack = formWith(page, 'Verify label');
  await scanBack.getByLabel('Scan the label on the bag').fill(unitNumber);
  await scanBack.getByRole('button', { name: 'Verify label' }).click();
  await expect(
    page
      .getByRole('region', { name: 'Label' })
      .locator('[data-slot="state-badge"]')
      .filter({ hasText: /Verified \d/ }),
  ).toBeVisible();

  // -------------------------------------------------------------------------
  // Release, by a third person who neither tested nor prepared it (SOD-3)
  // -------------------------------------------------------------------------
  await actAs(page, 'quality_officer');
  const release = formWith(page, 'Release into stock');
  await release
    .getByLabel('Move to (an issuing store)')
    .selectOption({ label: 'Issue fridge 1 (2 to 6 °C)' });
  await release.getByRole('button', { name: 'Release into stock' }).click();
  await expect(page.getByRole('button', { name: 'Release into stock' })).toHaveCount(0);
  await expect(badge(page, 'Available')).toBeVisible();

  // -------------------------------------------------------------------------
  // Cold chain: the fridge goes out of range, then comes back
  // -------------------------------------------------------------------------
  await visit(page, '/cold-chain');
  await actAs(page, 'inventory_officer');
  const fridge = page
    .getByRole('heading', { name: 'Issue fridge 1', exact: true })
    .locator(
      'xpath=ancestor::div[.//summary[contains(normalize-space(.), "Record a reading")]][1]',
    );
  await fridge.locator('summary', { hasText: 'Record a reading' }).click();
  const reading = fridge
    .locator('form')
    .filter({ has: page.getByRole('button', { name: 'Record reading' }) });
  await reading.getByLabel('Temperature (°C)').fill('9.5');
  await reading.getByRole('button', { name: 'Record reading' }).click();
  const opened = reading.getByRole('status');
  await expect(opened).toContainText(
    /Out of range: excursion EXC-\d{4}-\d+ opened, 1 unit\(s\) held/,
  );
  const excursion = /EXC-\d{4}-\d+/.exec((await opened.textContent()) ?? '')?.[0] ?? '';

  await reading.getByLabel('Temperature (°C)').fill('4.2');
  await reading.getByRole('button', { name: 'Record reading' }).click();
  await expect(reading.getByRole('status')).toContainText('Back in range');

  // -------------------------------------------------------------------------
  // The exposed unit is decided by a person, then the excursion is closed
  // -------------------------------------------------------------------------
  await actAs(page, 'quality_officer');
  await page.getByRole('link', { name: excursion }).first().click();
  await expect(page).toHaveURL(/\/cold-chain\/excursions\//, { timeout: 180_000 });
  await settle(page);

  const decide = formWith(page, 'Record disposition');
  await decide.getByLabel('Decision', { exact: true }).selectOption('retained');
  await decide
    .getByLabel('Basis for the decision')
    .fill('Peak 9.5 °C for minutes, within the red cell tolerance');
  await decide.getByRole('button', { name: 'Record disposition' }).click();
  await expect(page.getByRole('button', { name: 'Record disposition' })).toHaveCount(0);

  const close = formWith(page, 'Close excursion');
  await close.getByLabel('Root cause').fill('Door left ajar during restocking');
  await close.getByLabel('Corrective action').fill('Door alarm re-enabled; staff briefed');
  await close.getByRole('button', { name: 'Close excursion' }).click();
  await expect(page.getByRole('button', { name: 'Close excursion' })).toHaveCount(0);

  // -------------------------------------------------------------------------
  // A stock count of the fridge, reconciled by someone who did not count
  // -------------------------------------------------------------------------
  await visit(page, '/inventory/counts');
  await actAs(page, 'inventory_officer');
  const start = formWith(page, 'Start count');
  const area = start.getByLabel('What to count');
  const fridgeOption = await area
    .locator('option', { hasText: 'Issue fridge 1' })
    .getAttribute('value');
  await area.selectOption(fridgeOption ?? '');
  await start.getByRole('button', { name: 'Start count' }).click();
  await expect(page).toHaveURL(/\/inventory\/counts\/SC-\d{4}-\d+$/, { timeout: 180_000 });
  await settle(page);

  const scan = page.getByLabel('Scan a bag');
  await scan.fill(unitNumber);
  await scan.press('Enter');
  await expect(badge(page, 'Where the record says')).toBeVisible();
  await expect(scan).toHaveValue('');

  await formWith(page, 'Complete count').getByRole('button', { name: 'Complete count' }).click();
  await expect(badge(page, 'Awaiting reconciliation')).toBeVisible();

  await actAs(page, 'quality_officer');
  const reconcile = formWith(page, /^Reconcile SC-/);
  await reconcile
    .getByLabel('Reconciliation note')
    .fill('Clean count of issue fridge 1; nothing to resolve');
  await reconcile.getByRole('button', { name: /^Reconcile SC-/ }).click();
  await expect(badge(page, 'Reconciled')).toBeVisible();
  await actAs(page, 'inventory_officer');
  await visit(page, '/inventory?status=available');
  await expect(page.getByRole('main')).toContainText(unitNumber);
  await visit(page, '/');
  await expect(page.getByRole('main')).toContainText(/Units available\s*1/);
  await visit(page, '/planning');
  await expect(page.getByRole('main')).toContainText(/Available now\s*1/);
  const file = page.waitForEvent('download');
  await page.getByText('Export JSON report').click();
  const contents = await (await file).createReadStream();
  let json = '';
  for await (const chunk of contents) json += String(chunk);
  expect(JSON.parse(json)).toMatchObject({ usable: 1, recordedAvailable: 1, variance: 0 });
  await page.screenshot({ path: 'test-results/planning.png' });
});
