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
