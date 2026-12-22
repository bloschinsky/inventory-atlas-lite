import fs from 'node:fs';
import { expect, test } from './fixtures.js';
import { createCategory, createItem, unique } from './helpers.js';
import { demoURL } from './environment.js';

/*
  Saved report presets (#131): Settings → General → Report Presets, and applying, saving, and updating
  them in the Report Generator, for an administrator, a viewer, a phone, and the demo.
*/
const signedOut = { cookies: [], origins: [] };
const settings = page => page.getByRole('dialog', { name: 'Settings' });
const row = (page, name) => settings(page).getByRole('listitem').filter({ has: page.getByText(name, { exact: true }) });
const preview = dialog => dialog.getByTestId('report-preview');

const listPresets = async request => (await request.get('/api/report-presets')).json();
// Presets are shared by the whole installation, so every test starts from none.
test.beforeEach(async ({ request }) => {
  for (const { id, revision } of (await listPresets(request)).presets) await request.delete(`/api/report-presets/${id}?revision=${revision}`);
});
async function savePreset(request, data) {
  const response = await request.post('/api/report-presets', { data });
  expect(response.ok(), await response.text()).toBeTruthy();
  return response.json();
}
const refOf = async (request, category) => (await listPresets(request)).customFields.find(field => field.categoryId === category.id).ref;

// A category with one Shelf field and `count` items.
async function seed(request, prefix, count = 2) {
  const category = await createCategory(request, unique(`${prefix} category`));
  const field = await (await request.post(`/api/categories/${category.id}/fields`, { data: { name: 'Shelf', type: 'text' } })).json();
  const names = Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`);
  for (const [index, name] of names.entries()) {
    await createItem(request, { name, category_id: category.id, serial_number: `SN-${index + 1}`, field_values: { [field.id]: `S${index + 1}` } });
  }
  return { category, field, names };
}
async function openReport(page, category) {
  await page.goto(`/items?categoryId=${category.id}`);
  await page.mouse.move(600, 400);
  await page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Report Generator' });
  await expect(dialog.getByLabel('Report title')).toBeVisible();
  return dialog;
}

test('an administrator creates, renames, duplicates, and deletes presets in Settings', async ({ page, request }) => {
  const { category } = await seed(request, unique('Pst'));
  await page.goto('/settings/report-presets');
  await expect(settings(page).getByText('No saved presets yet.')).toBeVisible();
  // The system configurations can only be duplicated.
  await expect(row(page, 'Quick List').getByRole('button')).toHaveText(['Duplicate']);
  await settings(page).getByRole('button', { name: 'Duplicate Standard Report' }).click();
  const name = settings(page).getByLabel('Preset name');
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('Standard Report (copy)');
  await name.fill('Shelves');
  await settings(page).getByLabel('Default report title').fill('Shelf list');
  await settings(page).getByLabel('Format').selectOption('md');
  await settings(page).getByLabel('Number the records').check();
  await settings(page).getByRole('group', { name: category.name }).getByLabel(/^Shelf/).check();
  await settings(page).getByRole('button', { name: 'Move Shelf up' }).click();
  await expect(settings(page).getByRole('button', { name: 'Move Shelf up' })).toBeFocused();

  // Leaving with unsaved changes asks first.
  page.once('dialog', dialog => dialog.dismiss());
  await settings(page).getByRole('button', { name: 'Close settings' }).click();
  await expect(name).toHaveValue('Shelves');
  await settings(page).getByRole('button', { name: 'Save preset' }).click();
  await expect(settings(page).getByRole('status')).toHaveText('Preset “Shelves” saved.');
  await expect(row(page, 'Shelves')).toContainText('Markdown (.md) · Table · 5 fields');

  await settings(page).getByRole('button', { name: 'Duplicate Shelves' }).click();
  await name.fill('shelves');
  await settings(page).getByRole('button', { name: 'Save preset' }).click();
  await expect(settings(page).getByRole('alert')).toHaveText('A report preset named shelves already exists.');
  await name.fill('Second');
  await settings(page).getByRole('button', { name: 'Save preset' }).click();
  await settings(page).getByRole('button', { name: 'Edit Second' }).click();
  await expect(settings(page).getByLabel('Default report title')).toHaveValue('Shelf list');
  await name.fill('Renamed');
  await settings(page).getByRole('button', { name: 'Save preset' }).click();
  await expect(row(page, 'Renamed')).toBeVisible();
  await expect(row(page, 'Second')).toHaveCount(0);

  page.once('dialog', dialog => dialog.accept());
  await settings(page).getByRole('button', { name: 'Delete Renamed' }).click();
  await expect(settings(page).getByRole('status')).toHaveText('Preset “Renamed” deleted.');
  await page.reload();
  await expect(row(page, 'Shelves')).toBeVisible();
  await expect(row(page, 'Renamed')).toHaveCount(0);
  const [stored] = (await listPresets(request)).presets;
  expect(stored.fields.map(field => field.name ?? field.ref)).toEqual(['core:name', 'core:category', 'core:condition', 'Shelf', 'core:isNew']);
});

test('a preset saved in the report is applied by a viewer on another device over their own search, and never exports by itself', async ({ page, browser, request, baseURL }) => {
  const prefix = unique('Pvw');
  const { category, names } = await seed(request, prefix);
  const dialog = await openReport(page, category);
  await expect(dialog.getByLabel('Saved preset')).toBeDisabled();
  await dialog.getByText('Custom', { exact: true }).click();
  await dialog.getByLabel(/^Shelf/).check();
  await dialog.getByLabel(/^Serial Number/).check();
  await dialog.getByLabel('Layout').selectOption('records');
  await dialog.getByLabel('Report title').fill('Insurance list');
  await dialog.getByRole('button', { name: 'Save as preset…' }).click();
  // Escape leaves the name field, not the report.
  await expect(dialog.getByLabel('Preset name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('button', { name: 'Save as preset…' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Save as preset…' }).click();
  await dialog.getByLabel('Preset name').fill('Insurance');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Preset “Insurance” saved.')).toBeVisible();
  // Saving changed no inventory data, so the report is still current.
  await expect(preview(dialog)).toContainText('Insurance list');

  await dialog.getByLabel('Number the records').check();
  await dialog.getByRole('button', { name: 'Update “Insurance”' }).click();
  await expect(dialog.getByText('Preset “Insurance” updated.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Update “Insurance”' })).toHaveCount(0);

  const viewer = { username: `viewer-${Date.now().toString(36)}`, password: 'viewer-e2e-password' };
  expect((await request.post('/api/security/users', { data: { ...viewer, role: 'viewer' } })).ok()).toBeTruthy();
  const context = await browser.newContext({ storageState: signedOut, baseURL });
  try {
    const other = await context.newPage();
    await other.goto(`/items?categoryId=${category.id}`);
    await other.getByLabel('Username').fill(viewer.username);
    await other.getByLabel('Password', { exact: true }).fill(viewer.password);
    await other.getByRole('button', { name: 'Sign in' }).click();
    await other.mouse.move(600, 400);
    await expect(other.getByRole('link', { name: names[0], exact: true })).toBeVisible();
    await other.getByLabel('Search').fill(names[1]);
    const downloads = [];
    other.on('download', file => downloads.push(file));
    await other.getByRole('button', { name: 'Report', exact: true }).click();
    const report = other.getByRole('dialog', { name: 'Report Generator' });
    await report.getByLabel('Saved preset').selectOption('Insurance');
    await expect(report.getByLabel('Report title')).toHaveValue('Insurance list');
    await expect(report.getByLabel('Layout')).toHaveValue('records');
    await expect(report.getByLabel('Number the records')).toBeChecked();
    // The sensitive field is announced before anything can be copied, and the search still applies.
    await expect(report.getByRole('status').filter({ hasText: 'may be private' })).toContainText('Serial Number');
    await expect(preview(report)).toContainText('SN-2');
    await expect(preview(report)).toContainText('S2');
    await expect(preview(report)).not.toContainText(names[0]);
    expect(downloads).toEqual([]);
    // A viewer changes the report at will, but not the preset.
    await report.getByLabel('Layout').selectOption('list');
    await expect(report.getByText('Changed since “Insurance” was applied')).toBeVisible();
    await expect(report.getByRole('button', { name: /^Update|^Save as/ })).toHaveCount(0);
    await report.getByRole('button', { name: 'Apply it again' }).click();
    await expect(report.getByLabel('Layout')).toHaveValue('records');
    const started = other.waitForEvent('download');
    await report.getByRole('button', { name: 'Download .txt' }).click();
    expect(fs.readFileSync(await (await started).path(), 'utf8')).toContain('SN-2');
    await other.goto('/settings/report-presets');
    await expect(other).toHaveURL('/settings/interface');
    await expect(settings(other).getByRole('link', { name: 'Report Presets' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('fields the matching items do not have, and deleted ones, are named, skipped, and kept until removed', async ({ page, request }) => {
  const prefix = unique('Pms');
  const first = await seed(request, prefix);
  const second = await seed(request, unique('Pmo'));
  const doomed = await seed(request, unique('Pmd'));
  const refs = [await refOf(request, first.category), await refOf(request, second.category), await refOf(request, doomed.category)];
  await savePreset(request, { name: 'Mixed', fields: ['core:name', refs[1], refs[2], refs[0]] });
  expect((await request.delete(`/api/fields/${doomed.field.id}?confirm=true`)).ok()).toBeTruthy();
  // A new field with the same name and type is not the deleted one.
  await request.post(`/api/categories/${doomed.category.id}/fields`, { data: { name: 'Shelf', type: 'text' } });

  const dialog = await openReport(page, first.category);
  await dialog.getByLabel('Saved preset').selectOption('Mixed');
  const warning = dialog.getByTestId('report-unavailable');
  await expect(warning).toContainText('Left out of this report');
  await expect(dialog.getByText('Skipped', { exact: true })).toHaveCount(2);
  await expect(dialog.getByText('This field was deleted or belongs to another database.', { exact: false })).toHaveCount(1);
  await expect(preview(dialog)).toContainText('S1');
  await expect(preview(dialog)).toContainText(first.names[0]);
  // Skipping changes nothing in the preset; removing does, and only on request.
  await expect(dialog.getByRole('button', { name: 'Update “Mixed”' })).toHaveCount(0);
  await warning.getByRole('button', { name: 'Remove them from the selection' }).click();
  await expect(warning).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Update “Mixed”' }).click();
  await expect(dialog.getByText('Preset “Mixed” updated.')).toBeVisible();
  expect((await listPresets(request)).presets[0].fields.map(field => field.ref)).toEqual(['core:name', refs[0]]);
});

test('a change someone else made is never overwritten unseen, in Settings and in the report', async ({ page, request }) => {
  const { category } = await seed(request, unique('Pcf'));
  const preset = await savePreset(request, { name: 'Contested', fields: ['core:name'] });
  const change = async (revision, title) => expect((await request.put(`/api/report-presets/${preset.id}`, {
    data: { revision, name: 'Contested', title, fields: ['core:name'] }
  })).ok()).toBeTruthy();

  await page.goto('/settings/report-presets');
  await settings(page).getByRole('button', { name: 'Edit Contested' }).click();
  const title = settings(page).getByLabel('Default report title');
  await title.fill('Mine');
  await change(1, 'Theirs');
  await settings(page).getByRole('button', { name: 'Save preset' }).click();
  await expect(settings(page).getByRole('alert')).toContainText('Someone else changed this preset');
  await expect(title).toHaveValue('Mine');
  await settings(page).getByRole('button', { name: 'Load the latest version' }).click();
  await expect(title).toHaveValue('Theirs');
  await settings(page).getByRole('button', { name: 'Cancel' }).click();

  const dialog = await openReport(page, category);
  await dialog.getByLabel('Saved preset').selectOption('Contested');
  await dialog.getByLabel('Report title').fill('From the report');
  await change(2, 'Theirs again');
  await dialog.getByRole('button', { name: 'Update “Contested”' }).click();
  await expect(dialog.getByRole('alert')).toContainText('nothing was saved');
  expect((await listPresets(request)).presets[0].title).toBe('Theirs again');
  await expect(dialog.getByLabel('Report title')).toHaveValue('From the report');
  await dialog.getByRole('button', { name: 'Update “Contested”' }).click();
  await expect(dialog.getByText('Preset “Contested” updated.')).toBeVisible();
  expect((await listPresets(request)).presets[0].title).toBe('From the report');
});

test('Refresh between someone else\'s change and Update does not let Update replace it unseen', async ({ page, request }) => {
  const { category } = await seed(request, unique('Prf'));
  const preset = await savePreset(request, { name: 'Refreshed', title: 'First', fields: ['core:name', 'core:category'] });
  const dialog = await openReport(page, category);
  await dialog.getByLabel('Saved preset').selectOption('Refreshed');
  await expect(preview(dialog)).toContainText('First');
  const theirs = async (revision, title) => expect((await request.put(`/api/report-presets/${preset.id}`, {
    data: { revision, name: 'Refreshed', title, fields: ['core:category', 'core:name'] }
  })).ok()).toBeTruthy();
  const refresh = async () => {
    const read = page.waitForResponse(response => response.url().endsWith('/api/report-presets') && response.request().method() === 'GET');
    await dialog.getByRole('button', { name: 'Refresh', exact: true }).click();
    await (await read).finished();
  };

  // Nothing was changed here, so a newer version is announced as such and not as a local change.
  await theirs(1, 'Theirs');
  await refresh();
  await expect(dialog.getByText('“Refreshed” has a newer version than the one applied here')).toBeVisible();
  await expect(dialog.getByText('Changed since')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Update “Refreshed”' })).toHaveCount(0);
  await expect(dialog.getByLabel('Report title')).toHaveValue('First');

  await dialog.getByLabel('Report title').fill('Mine');
  await dialog.getByRole('button', { name: 'Update “Refreshed”' }).click();
  await expect(dialog.getByRole('alert')).toContainText('nothing was saved');
  const [kept] = (await listPresets(request)).presets;
  expect([kept.revision, kept.title, kept.fields.map(field => field.ref)]).toEqual([2, 'Theirs', ['core:category', 'core:name']]);

  // Applying it again takes over their version, and an update made from it is accepted.
  await dialog.getByRole('button', { name: 'Apply it again' }).click();
  await expect(dialog.getByLabel('Report title')).toHaveValue('Theirs');
  await dialog.getByLabel('Report title').fill('Agreed');
  await dialog.getByRole('button', { name: 'Update “Refreshed”' }).click();
  await expect(dialog.getByText('Preset “Refreshed” updated.')).toBeVisible();
  expect((await listPresets(request)).presets[0].title).toBe('Agreed');
});

test('presets that cannot be read offer Retry, and the report works without them', async ({ page, request }) => {
  const { category, names } = await seed(request, unique('Prt'));
  await savePreset(request, { name: 'Later', fields: ['core:name'] });
  await page.route('**/api/report-presets', route => route.fulfill({ status: 500, json: { error: { code: 'REPORT_PRESETS_UNREADABLE', params: {} } } }), { times: 1 });
  const dialog = await openReport(page, category);
  await expect(dialog.getByRole('alert')).toContainText('The saved presets could not be loaded');
  await expect(preview(dialog)).toContainText(names[0]);
  await dialog.getByRole('alert').getByRole('button', { name: 'Retry' }).click();
  await dialog.getByLabel('Saved preset').selectOption('Later');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('on a Ukrainian phone the preset editor fits the screen', async ({ page, request }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.addInitScript(() => localStorage.setItem('inventory-atlas.locale', 'uk'));
  await savePreset(request, { name: 'Дуже довга назва збереженого пресета для страхової компанії', fields: ['core:name'] });
  await page.goto('/settings/report-presets');
  const dialog = page.getByRole('dialog', { name: 'Налаштування' });
  await expect(dialog.getByText('Вбудований', { exact: true })).toHaveCount(2);
  const fits = () => dialog.locator('.app-settings-pane').evaluate(pane => pane.scrollWidth <= pane.clientWidth);
  expect(await fits()).toBe(true);
  await dialog.getByRole('button', { name: /^Редагувати/ }).click();
  await dialog.getByLabel('Назва пресета').fill('Страховка');
  expect(await fits()).toBe(true);
  await dialog.getByRole('button', { name: 'Зберегти пресет' }).click();
  await expect(dialog.getByText('Пресет «Страховка» оновлено.')).toBeVisible();
});

test('the public demo keeps presets in the browser until it is reloaded', async ({ page }) => {
  const requests = [];
  page.on('request', sent => requests.push(sent.url()));
  await page.goto(`${demoURL}#/items`);
  await page.mouse.move(600, 400);
  await page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Report Generator' });
  await dialog.getByLabel('Layout').selectOption('list');
  await dialog.getByRole('button', { name: 'Save as preset…' }).click();
  await dialog.getByLabel('Preset name').fill('Demo list');
  await dialog.getByRole('button', { name: 'Save preset' }).click();
  await expect(dialog.getByText('Preset “Demo list” saved.')).toBeVisible();
  await page.goto(`${demoURL}#/settings/report-presets`);
  await expect(row(page, 'Demo list')).toBeVisible();
  await page.reload();
  await expect(settings(page).getByText('No saved presets yet.')).toBeVisible();
  expect(requests.some(url => url.includes('/api/'))).toBe(false);
});
