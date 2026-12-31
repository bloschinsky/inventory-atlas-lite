import { expect, test } from './fixtures.js';
import { createCategory, createItem, unique } from './helpers.js';

const phone = { width: 390, height: 844 };
const signedOut = { cookies: [], origins: [] };

// Items that share one unique token, so a picker search shows exactly this test's records.
async function setup(request, prefix) {
  const token = unique(prefix);
  const cameras = await createCategory(request, unique('Relation cameras'));
  const lighting = await createCategory(request, unique('Relation lighting'));
  const create = (name, attributes = {}) => createItem(request, { name: `${token} ${name}`, category_id: cameras.id, ...attributes });
  return { token, cameras, lighting, create };
}

const relate = async (request, item, others) => {
  const response = await request.post(`/api/items/${item.id}/relations`, { data: { item_ids: others.map(other => other.uuid) } });
  expect(response.ok(), `relating ${item.name} returned ${response.status()}`).toBeTruthy();
};

const card = page => page.getByRole('region', { name: /^Related items/ });

async function openItem(page, item) {
  await page.goto(`/items/${item.id}`);
  await page.mouse.move(600, 400);
  await expect(page.getByRole('heading', { level: 1, name: item.name })).toBeVisible();
}

test('relates items across categories from the picker, shows them on both sides, and unlinks without touching either item', async ({ page, request }) => {
  const { token, lighting, create } = await setup(request, 'Relate');
  const camera = await create('Nikon D750', { location: unique('Shelf') });
  const flash = await create('Yongnuo flash', { category_id: lighting.id, location: 'Desk' });
  const batteryA = await create('Battery', { location: 'Drawer', serial_number: 'BAT-A' });
  await create('Battery', { category_id: lighting.id, location: 'Garage' });

  await openItem(page, flash);
  await expect(card(page)).toContainText('No related items yet.');
  await card(page).getByRole('button', { name: 'Add relation' }).click();
  const dialog = page.getByRole('dialog', { name: `Add related items to “${flash.name}”` });
  await expect(dialog.getByLabel('Search items')).toBeFocused();
  await dialog.getByLabel('Search items').fill(token);
  // The item itself is never offered; same names are told apart by category, location, and serial number.
  await expect(dialog.getByRole('checkbox')).toHaveCount(3);
  await expect(dialog.getByRole('checkbox', { name: flash.name })).toHaveCount(0);
  const batteries = dialog.locator('label').filter({ hasText: batteryA.name });
  await expect(batteries).toHaveCount(2);
  await expect(batteries.filter({ hasText: 'S/N BAT-A' })).toContainText('Drawer');
  await expect(batteries.filter({ hasText: 'Garage' })).toContainText(lighting.name);

  await dialog.getByRole('checkbox', { name: camera.name }).check();
  await batteries.filter({ hasText: 'S/N BAT-A' }).getByRole('checkbox').check();
  await expect(dialog.getByText('2 items selected')).toBeVisible();
  await dialog.getByRole('button', { name: 'Review 2 items' }).click();
  // Nothing is saved before the review is confirmed.
  await expect(dialog.getByRole('heading', { name: 'Confirm the new relations' })).toBeFocused();
  await expect(dialog.getByRole('listitem')).toHaveCount(2);
  expect((await (await request.get(`/api/items/${flash.id}/relations`)).json()).total).toBe(0);
  await dialog.getByRole('button', { name: 'Add 2 relations' }).click();

  await expect(dialog).toBeHidden();
  await expect(card(page).getByRole('status')).toHaveText('2 relations added.');
  await expect(card(page).getByRole('heading')).toContainText('2');
  await expect(card(page).getByRole('link', { name: camera.name })).toBeVisible();
  await expect(card(page).getByRole('listitem').filter({ hasText: batteryA.name })).toContainText('Drawer');

  // The other side shows the relation too, and its picker no longer offers the linked flash.
  await card(page).getByRole('link', { name: camera.name }).click();
  await expect(page.getByRole('heading', { level: 1, name: camera.name })).toBeVisible();
  await expect(card(page).getByRole('link', { name: flash.name })).toBeVisible();
  await card(page).getByRole('button', { name: 'Add relation' }).click();
  const picker = page.getByRole('dialog', { name: `Add related items to “${camera.name}”` });
  await picker.getByLabel('Search items').fill(token);
  await expect(picker.getByRole('checkbox')).toHaveCount(2);
  await expect(picker.getByRole('checkbox', { name: flash.name })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();

  const before = await (await request.get(`/api/items/${flash.id}`)).json();
  await card(page).getByRole('button', { name: `Remove the relation to ${flash.name}` }).click();
  await expect(card(page).getByRole('status')).toHaveText(`The relation to “${flash.name}” was removed. Both items are unchanged.`);
  await expect(card(page)).toContainText('No related items yet.');
  const after = await (await request.get(`/api/items/${flash.id}`)).json();
  expect([after.updated_at, after.location, after.related_count]).toEqual([before.updated_at, before.location, 1]);
  await openItem(page, flash);
  await expect(card(page).getByRole('link', { name: camera.name })).toHaveCount(0);
  await expect(card(page).getByRole('listitem')).toHaveCount(1);
});

test('shows retired related items with their status and pages a long list with Load more', async ({ page, request }) => {
  const { create } = await setup(request, 'Paged');
  const hub = await create('Hub');
  const others = [];
  for (let index = 0; index < 23; index += 1) others.push(await create(`Accessory ${String(index).padStart(2, '0')}`));
  await relate(request, hub, others);
  const retired = await request.patch(`/api/items/${others[0].id}/lifecycle`, { data: { status: 'retired', reason: 'sold' } });
  expect(retired.ok()).toBeTruthy();

  await openItem(page, hub);
  await expect(card(page).getByRole('heading')).toContainText('23');
  await expect(card(page).getByRole('listitem')).toHaveCount(20);
  await expect(card(page).getByRole('listitem').first()).toContainText('Retired');
  await expect(card(page).getByText('Showing 20 of 23')).toBeVisible();
  await card(page).getByRole('button', { name: 'Load more' }).click();
  await expect(card(page).getByRole('listitem')).toHaveCount(23);
  await expect(card(page).getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(card(page).getByRole('link', { name: others[22].name })).toBeVisible();
});

test.describe('on a phone', () => {
  test.use({ viewport: phone });

  test('adds a relation with the keyboard in the full-screen picker', async ({ page, request }) => {
    const { token, create } = await setup(request, 'Phone');
    const lens = await create('Lens');
    const body = await create('Body');

    await page.goto(`/items/${lens.id}`);
    await expect(page.getByRole('heading', { level: 1, name: lens.name })).toBeVisible();
    await card(page).getByRole('button', { name: 'Add relation' }).click();
    const dialog = page.getByRole('dialog', { name: `Add related items to “${lens.name}”` });
    const box = await dialog.locator('.modal-content').boundingBox();
    expect(Math.round(box.width)).toBe(phone.width);
    await page.keyboard.type(token);
    await expect(dialog.getByRole('checkbox')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('checkbox', { name: body.name })).toBeFocused();
    await page.keyboard.press('Space');
    await dialog.getByRole('button', { name: 'Review 1 item' }).press('Enter');
    await dialog.getByRole('button', { name: 'Add 1 relation' }).press('Enter');
    await expect(dialog).toBeHidden();
    await expect(card(page).getByRole('link', { name: body.name })).toBeVisible();
    await expect(card(page).getByRole('button', { name: `Remove the relation to ${body.name}` })).toBeVisible();
  });
});

test.describe('signed in as a viewer', () => {
  test.use({ storageState: signedOut });

  test('a viewer follows related items but cannot add or remove them', async ({ page, request }) => {
    const { create } = await setup(request, 'Viewer');
    const camera = await create('Camera');
    const strap = await create('Strap');
    await relate(request, camera, [strap]);
    const viewer = { username: `relations-viewer-${Date.now().toString(36)}`, password: 'relations-viewer-password' };
    const created = await request.post('/api/security/users', { data: { ...viewer, role: 'viewer' } });
    expect(created.ok()).toBeTruthy();

    await page.goto(`/items/${camera.id}`);
    await page.getByLabel('Username').fill(viewer.username);
    await page.getByLabel('Password', { exact: true }).fill(viewer.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.mouse.move(600, 400);
    await expect(card(page).getByRole('link', { name: strap.name })).toBeVisible();
    await expect(card(page).getByRole('button', { name: 'Add relation' })).toHaveCount(0);
    await expect(card(page).getByRole('button', { name: /Remove the relation/ })).toHaveCount(0);
    await card(page).getByRole('link', { name: strap.name }).click();
    await expect(card(page).getByRole('link', { name: camera.name })).toBeVisible();
  });
});

test('over the Items list a related item opens in the same dialog, and Close returns to the list in one step', async ({ page, request }) => {
  const { cameras, lighting, create } = await setup(request, 'Overlay');
  const camera = await create('Camera body');
  const flash = await create('Flash', { category_id: lighting.id, quantity: 4 });
  await relate(request, camera, [flash]);
  const overlay = page.locator('.app-item-overlay');

  await page.goto(`/items?categoryId=${cameras.id}`);
  await page.mouse.move(600, 400);
  await page.locator('tbody tr').filter({ hasText: camera.name }).getByRole('link', { name: camera.name, exact: true }).first().click();
  await expect(overlay.getByRole('heading', { level: 1, name: camera.name })).toBeVisible();
  // The related item's quantity is shown as in the Items list.
  await expect(card(overlay).getByRole('listitem').filter({ hasText: flash.name })).toContainText('×4');
  await card(overlay).getByRole('link', { name: flash.name }).click();
  await expect(overlay.getByRole('heading', { level: 1, name: flash.name })).toBeVisible();
  await expect(card(overlay).getByRole('link', { name: camera.name })).toBeVisible();
  await page.goBack();
  await expect(overlay.getByRole('heading', { level: 1, name: camera.name })).toBeVisible();
  await card(overlay).getByRole('link', { name: flash.name }).click();
  await overlay.getByRole('button', { name: 'Close item' }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/items\\?categoryId=${cameras.id}$`));
});

test('the Report Generator can list the Related items of every record, a retired one labeled', async ({ page, request }) => {
  const { cameras, lighting, create } = await setup(request, 'Report');
  const camera = await create('Camera');
  const flash = await create('Flash', { category_id: lighting.id });
  const old = await create('Old lens');
  const tripod = await create('Tripod');
  await relate(request, camera, [flash, old]);
  const retired = await request.patch(`/api/items/${old.id}/lifecycle`, { data: { status: 'retired', reason: 'sold' } });
  expect(retired.ok(), `retiring returned ${retired.status()}`).toBeTruthy();

  await page.goto(`/items?categoryId=${cameras.id}`);
  await page.mouse.move(600, 400);
  await page.getByRole('button', { name: 'Report', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Report Generator' });
  await dialog.getByText('Custom', { exact: true }).click();
  await dialog.getByLabel(/^Related items/).check();
  await dialog.getByLabel('Format').selectOption('md');
  const preview = dialog.getByTestId('report-preview');
  // Related items is the last column of each record's row; a record without relations is missing.
  await expect(preview).toContainText(`${flash.name}; ${old.name} (Retired) |`);
  const lines = (await preview.textContent()).split('\n');
  expect(lines.find(line => line.startsWith(`| ${camera.name} |`))).toMatch(new RegExp(`\\| ${flash.name}; ${old.name} \\(Retired\\) \\|$`));
  expect(lines.find(line => line.startsWith(`| ${tripod.name} |`))).toMatch(/\| — \|$/);
  expect(lines.find(line => line.startsWith('| Name'))).toMatch(/\| Related items \|$/);
});

test('Edit as JSON reviews relation changes by UUID, saves them with the item, and refuses an unknown item or a changed set', async ({ page, request }) => {
  const { create } = await setup(request, 'Json');
  const camera = await create('Camera');
  const flash = await create('Flash');
  const tripod = await create('Tripod');
  const lens = await create('Lens');
  const spare = await create('Spare battery');
  await relate(request, camera, [flash]);
  const editor = dialog => dialog.getByLabel('Item JSON');
  const relatedNames = async item => (await (await request.get(`/api/items/${item.id}/relations`)).json()).items.map(row => row.name);
  async function openJson() {
    await page.getByRole('button', { name: 'Edit as JSON' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit item as JSON' });
    await expect(editor(dialog)).not.toHaveValue('');
    return dialog;
  }
  async function revise(dialog, relatedItems) {
    const document = JSON.parse(await editor(dialog).inputValue());
    document.item = { relatedItems };
    await editor(dialog).fill(JSON.stringify(document, null, 2));
    await dialog.getByRole('button', { name: 'Preview changes' }).click();
  }

  await page.goto(`/items/${camera.id}/edit`);
  await page.mouse.move(600, 400);
  let dialog = await openJson();
  expect(JSON.parse(await editor(dialog).inputValue()).item.relatedItems).toEqual([flash.uuid]);

  // An unknown UUID refuses the document; nothing is linked.
  await revise(dialog, [flash.uuid, '00000000-0000-4000-8000-000000000000']);
  await expect(dialog.getByRole('alert')).toContainText('no item has this UUID');

  // The whole set: two new items are proposed, and the left-out flash is a removal that waits to be chosen.
  await revise(dialog, [tripod.uuid.toUpperCase(), lens.uuid]);
  const section = dialog.getByRole('region', { name: /^Related items/ });
  await expect(section).toContainText('Related items (3)');
  await expect(section.getByRole('checkbox', { name: `Relate to ${tripod.name}` })).toBeChecked();
  await expect(section.getByRole('checkbox', { name: `Relate to ${lens.name}` })).toBeChecked();
  const removal = section.getByRole('checkbox', { name: `Remove the relation to ${flash.name}` });
  await expect(removal).not.toBeChecked();
  await section.getByRole('checkbox', { name: `Relate to ${lens.name}` }).uncheck();
  await removal.check();
  await dialog.getByRole('button', { name: 'Apply 2 changes' }).click();
  await expect(dialog).toBeHidden();

  // Nothing is stored before Save item; the form lists what waits.
  const pending = page.getByRole('region', { name: '2 relation changes wait for Save item' });
  await expect(pending).toContainText(`Relate to ${tripod.name}`);
  await expect(pending).toContainText(`Remove the relation to ${flash.name}`);
  expect(await relatedNames(camera)).toEqual([flash.name]);
  // The next export already shows the set as it will be saved.
  dialog = await openJson();
  expect(JSON.parse(await editor(dialog).inputValue()).item.relatedItems).toEqual([tripod.uuid]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page).toHaveURL(new RegExp(`/items/${camera.id}$`));
  await expect(card(page).getByRole('link', { name: tripod.name })).toBeVisible();
  await expect(card(page).getByRole('link', { name: flash.name })).toHaveCount(0);
  expect(await relatedNames(flash)).toEqual([]);

  // A relation changed elsewhere after the review refuses the save as a whole.
  await page.goto(`/items/${camera.id}/edit`);
  await page.mouse.move(600, 400);
  dialog = await openJson();
  await revise(dialog, [tripod.uuid, lens.uuid]);
  await dialog.getByRole('button', { name: 'Apply 1 change' }).click();
  await relate(request, spare, [camera]);
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('The item changed elsewhere after you opened it')).toBeVisible();
  expect(await relatedNames(camera)).toEqual([spare.name, tripod.name]);
});

// The first item API request that matches is held until the test releases it, to reproduce a slow
// answer at a chosen moment; every other request goes on as usual.
async function hold(page, matches) {
  let release;
  let seen;
  const released = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { seen = resolve; });
  let held = false;
  await page.route('**/api/items/**', async route => {
    const request = route.request();
    if (held || !matches(new URL(request.url()), request.method())) return route.fallback();
    held = true;
    seen();
    await released;
    await route.continue();
  });
  return { release, started };
}

const focusInPicker = page => page.evaluate(() => Boolean(document.activeElement?.closest('[aria-labelledby="relation-picker-title"]')));

test('over the Items list the picker owns Tab and Escape, and closing it gives the focus back to Add relation', async ({ page, request }) => {
  const { cameras, lighting, create } = await setup(request, 'Layer');
  const camera = await create('Camera body');
  await create('Flash', { category_id: lighting.id });
  const overlay = page.locator('.app-item-overlay');

  await page.goto(`/items?categoryId=${cameras.id}`);
  await page.mouse.move(600, 400);
  await page.locator('tbody tr').filter({ hasText: camera.name }).getByRole('link', { name: camera.name, exact: true }).first().click();
  await expect(overlay.getByRole('heading', { level: 1, name: camera.name })).toBeVisible();
  const add = card(overlay).getByRole('button', { name: 'Add relation' });
  await add.click();
  const picker = page.getByRole('dialog', { name: `Add related items to “${camera.name}”` });
  await expect(picker.getByLabel('Search items')).toBeFocused();
  // The item underneath is inert while the picker is open, and Tab never leaves the picker.
  await expect(overlay).toHaveAttribute('inert', '');
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press('Tab');
    expect(await focusInPicker(page), `Tab ${index + 1} left the picker`).toBe(true);
  }
  for (let index = 0; index < 12; index += 1) {
    await page.keyboard.press('Shift+Tab');
    expect(await focusInPicker(page), `Shift+Tab ${index + 1} left the picker`).toBe(true);
  }
  // Escape closes the picker only; the item dialog stays, and the focus returns to Add relation.
  await picker.getByLabel('Search items').focus();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(overlay.getByRole('heading', { level: 1, name: camera.name })).toBeVisible();
  await expect(add).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);
});

test('Load more and Remove never overlap, so a slow page cannot hide a relation or restore an old count', async ({ page, request }) => {
  const { create } = await setup(request, 'Serial');
  const hub = await create('Hub');
  const others = [];
  for (let index = 0; index < 21; index += 1) others.push(await create(`Part ${String(index).padStart(2, '0')}`));
  await relate(request, hub, others);
  const pagePath = `/api/items/${hub.id}/relations`;
  const nextPage = await hold(page, (url, method) => method === 'GET' && url.pathname === pagePath && url.searchParams.get('offset') === '20');

  await openItem(page, hub);
  await expect(card(page).getByRole('listitem')).toHaveCount(20);
  await card(page).getByRole('button', { name: 'Load more' }).click();
  await nextPage.started;
  // While the next page is on its way, no row can be removed.
  const removes = card(page).getByRole('button', { name: /^Remove the relation to / });
  await expect(removes.first()).toBeDisabled();
  await expect(removes.last()).toBeDisabled();
  nextPage.release();
  await expect(card(page).getByRole('listitem')).toHaveCount(21);

  const firstName = await card(page).getByRole('listitem').first().getByRole('link').textContent();
  const deletion = await hold(page, (url, method) => method === 'DELETE' && url.pathname.startsWith(`${pagePath}/`));
  await card(page).getByRole('button', { name: `Remove the relation to ${firstName.trim()}` }).click();
  await deletion.started;
  // While a removal is on its way, no other row can be removed.
  await expect(removes.last()).toBeDisabled();
  deletion.release();
  await expect(card(page).getByRole('status')).toContainText(`The relation to “${firstName.trim()}” was removed.`);
  await expect(card(page).getByRole('listitem')).toHaveCount(20);
  await expect(card(page).getByRole('heading')).toContainText('20');
  await expect(card(page).getByRole('button', { name: 'Load more' })).toHaveCount(0);
  expect((await (await request.get(pagePath)).json()).total).toBe(20);
});

test('a removal that answers after the page moved to another item leaves that item\'s card alone', async ({ page, request }) => {
  const { create } = await setup(request, 'Moved');
  const camera = await create('Camera');
  const flash = await create('Flash');
  const lens = await create('Lens');
  await relate(request, camera, [flash]);
  await relate(request, flash, [lens]);
  const deletion = await hold(page, (url, method) => method === 'DELETE' && url.pathname === `/api/items/${camera.id}/relations/${flash.id}`);

  await openItem(page, camera);
  await card(page).getByRole('button', { name: `Remove the relation to ${flash.name}` }).click();
  await deletion.started;
  // The related link still works while the removal waits; Item details reuses its page for the next item.
  await card(page).getByRole('link', { name: flash.name }).click();
  await expect(page.getByRole('heading', { level: 1, name: flash.name })).toBeVisible();
  await expect(card(page).getByRole('listitem')).toHaveCount(2);
  const answered = page.waitForResponse(response => response.request().method() === 'DELETE');
  deletion.release();
  await answered;
  // The late answer belongs to the camera: no notice, count, or row of the flash changes, and Remove stays usable.
  await expect(card(page).getByRole('status')).toHaveCount(0);
  await expect(card(page).getByRole('heading')).toContainText('2');
  await expect(card(page).getByRole('listitem')).toHaveCount(2);
  await expect(card(page).getByRole('button', { name: `Remove the relation to ${lens.name}` })).toBeEnabled();
});

test('Add relation waits for a pending removal, and adding afterwards leaves the card consistent and usable', async ({ page, request }) => {
  const { token, create } = await setup(request, 'Queue');
  const camera = await create('Camera');
  const flash = await create('Flash');
  const lens = await create('Lens');
  const strap = await create('Strap');
  await relate(request, camera, [flash, lens]);
  const deletion = await hold(page, (url, method) => method === 'DELETE' && url.pathname === `/api/items/${camera.id}/relations/${flash.id}`);

  await openItem(page, camera);
  await expect(card(page).getByRole('listitem')).toHaveCount(2);
  const add = card(page).getByRole('button', { name: 'Add relation' });
  await card(page).getByRole('button', { name: `Remove the relation to ${flash.name}` }).click();
  await deletion.started;
  // While the removal is on its way, the picker cannot open, so no reload can overtake it.
  await expect(add).toBeDisabled();
  await expect(card(page).getByRole('button', { name: `Remove the relation to ${lens.name}` })).toBeDisabled();
  deletion.release();
  await expect(card(page).getByRole('status')).toContainText(`The relation to “${flash.name}” was removed.`);
  await expect(add).toBeEnabled();
  await expect(card(page).getByRole('button', { name: `Remove the relation to ${lens.name}` })).toBeEnabled();

  await add.click();
  const picker = page.getByRole('dialog', { name: `Add related items to “${camera.name}”` });
  await picker.getByLabel('Search items').fill(token);
  await picker.getByRole('checkbox', { name: strap.name }).check();
  await picker.getByRole('button', { name: 'Review 1 item' }).click();
  await picker.getByRole('button', { name: 'Add 1 relation' }).click();
  await expect(picker).toHaveCount(0);
  await expect(card(page).getByRole('heading')).toContainText('2');
  await expect(card(page).getByRole('listitem')).toHaveCount(2);
  await expect(card(page).getByRole('link', { name: strap.name })).toBeVisible();
  await expect(card(page).getByRole('link', { name: flash.name })).toHaveCount(0);
  await expect(add).toBeEnabled();
  await expect(card(page).getByRole('button', { name: /^Remove the relation to / })).toHaveCount(2);
  for (const button of await card(page).getByRole('button', { name: /^Remove the relation to / }).all()) await expect(button).toBeEnabled();
  expect((await (await request.get(`/api/items/${camera.id}/relations`)).json()).total).toBe(2);
});
