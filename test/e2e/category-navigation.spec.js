import { expect, test } from './fixtures.js';
import { createCategory, createItem, unique } from './helpers.js';

const LOCALE_KEY = 'inventory-atlas.locale';
const LIFECYCLE_KEY = 'inventory-atlas.items.lifecycle';
const picker = page => page.locator('#items-category');
const itemLink = (page, item) => page.getByRole('link', { name: item.name, exact: true });
const breadcrumb = (page, name = 'Breadcrumb') => page.getByRole('navigation', { name });
const lifecycleFilter = (page, option) => page.getByRole('group', { name: 'Inventory' }).getByText(option, { exact: true });

/*
  Two categories with one item each; the first also has a retired item when asked for. The names share
  a token: the shared database fills several pages, so the general list is searched for it.
*/
async function setup(request, { retired = false } = {}) {
  const token = unique('Trail');
  const cameras = await createCategory(request, unique('Cameras'));
  const tools = await createCategory(request, unique('Tools'));
  const camera = await createItem(request, { name: `${token} Camera`, category_id: cameras.id });
  const drill = await createItem(request, { name: `${token} Drill`, category_id: tools.id });
  let sold = null;
  if (retired) {
    sold = await createItem(request, { name: `${token} Sold camera`, category_id: cameras.id });
    const response = await request.patch(`/api/items/${sold.id}/lifecycle`, { data: { status: 'retired', reason: 'sold' } });
    expect(response.ok()).toBeTruthy();
  }
  return { token, cameras, tools, camera, drill, sold };
}

// The queries of the list requests the page sends, in order.
function listRequests(page) {
  const queries = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/items') queries.push(url.searchParams);
  });
  return queries;
}

async function expectCategory(page, category, shown, hidden) {
  await expect(page).toHaveURL(`/items?categoryId=${category.id}`);
  await expect(picker(page)).toHaveValue(String(category.id));
  await expect(itemLink(page, shown)).toBeVisible();
  await expect(itemLink(page, hidden)).toHaveCount(0);
}

test('the breadcrumbs of a directly opened item lead to all items and to its category', async ({ page, request }) => {
  const { cameras, camera, drill } = await setup(request);
  // A UUID address works like a numeric one: the link always carries the category ID.
  await page.goto(`/items/${camera.uuid}`);
  await page.mouse.move(600, 400);
  await breadcrumb(page).getByRole('link', { name: cameras.name }).click();
  await expectCategory(page, cameras, camera, drill);
  await expect(page.getByText('1 item', { exact: true })).toBeVisible();

  await page.goBack();
  await expect(page.getByRole('heading', { name: camera.name })).toBeVisible();
  await breadcrumb(page).getByRole('link', { name: 'All items' }).click();
  await expect(page).toHaveURL('/items');
  await expect(picker(page)).toHaveValue('');
});

test('a category address is loaded once, survives a reload, and follows the picker', async ({ page, request }) => {
  const { cameras, tools, camera, drill } = await setup(request);
  const queries = listRequests(page);
  await page.goto(`/items?categoryId=${cameras.id}`);
  await page.mouse.move(600, 400);
  await expectCategory(page, cameras, camera, drill);
  expect(queries.map(query => query.get('categoryId'))).toEqual([String(cameras.id)]);
  await page.reload();
  await expectCategory(page, cameras, camera, drill);
  expect(queries).toHaveLength(2);

  const historyLength = await page.evaluate(() => window.history.length);
  await picker(page).selectOption(String(tools.id));
  await expectCategory(page, tools, drill, camera);
  expect(queries).toHaveLength(3);
  await picker(page).selectOption('');
  await expect(page).toHaveURL('/items');
  await expect.poll(() => queries.length).toBe(4);
  expect(queries[3].has('categoryId')).toBe(false);
  expect(await page.evaluate(() => window.history.length)).toBe(historyLength);
});

test('Back and Forward between addresses of the open list keep the address, picker, and results together', async ({ page, request }) => {
  const { token, cameras, camera, drill } = await setup(request);
  await page.goto(`/items?categoryId=${cameras.id}`);
  await page.mouse.move(600, 400);
  await expectCategory(page, cameras, camera, drill);
  // The search stays while the page is mounted, so it finds both items in the general list.
  const searched = page.waitForResponse(response => new URL(response.url()).searchParams.get('search') === token);
  await page.getByRole('searchbox', { name: 'Search' }).fill(token);
  await searched;
  const queries = listRequests(page);

  // The navigation entry opens the general list while the same page stays mounted.
  await page.getByRole('link', { name: 'Items', exact: true }).first().click();
  await expect(page).toHaveURL('/items');
  await expect(picker(page)).toHaveValue('');
  await expect(itemLink(page, drill)).toBeVisible();
  await page.goBack();
  await expectCategory(page, cameras, camera, drill);
  await page.goForward();
  await expect(page).toHaveURL('/items');
  await expect(picker(page)).toHaveValue('');
  await expect(itemLink(page, drill)).toBeVisible();
  expect(queries.map(query => query.get('categoryId'))).toEqual([null, String(cameras.id), null]);

  // Leaving for an item asks for no list on the way out.
  await itemLink(page, drill).click();
  await expect(page.getByRole('heading', { name: drill.name })).toBeVisible();
  expect(queries).toHaveLength(3);
});

test('a slow answer for the previous category never replaces the newer results', async ({ page, request }) => {
  const { cameras, tools, camera, drill } = await setup(request);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.goto('/items');
  await page.mouse.move(600, 400);
  await expect(picker(page)).toContainText(cameras.name);
  await page.route(url => url.pathname === '/api/items' && url.searchParams.get('categoryId') === String(cameras.id), async route => {
    await held;
    await route.continue();
  });
  await picker(page).selectOption(String(cameras.id));
  await expect(page).toHaveURL(`/items?categoryId=${cameras.id}`);
  await picker(page).selectOption(String(tools.id));
  await expectCategory(page, tools, drill, camera);
  const late = page.waitForResponse(response => response.url().includes(`categoryId=${cameras.id}`));
  release();
  await (await late).finished();
  await expectCategory(page, tools, drill, camera);
});

test('unknown, malformed, and deleted categories show the general list', async ({ page, request }) => {
  const { token, cameras, camera, drill } = await setup(request);
  const deleted = await createCategory(request, unique('Deleted'));
  expect((await request.delete(`/api/categories/${deleted.id}`)).ok()).toBeTruthy();
  const queries = listRequests(page);
  for (const value of [deleted.id, '99999999', 'abc', `${cameras.id}x`, '']) {
    queries.length = 0;
    await page.goto(`/items?categoryId=${value}`);
    await page.mouse.move(600, 400);
    await expect(page.locator('[data-tour="item-results"]')).toBeVisible();
    await expect(picker(page)).toHaveValue('');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(queries.map(query => query.has('categoryId'))).toEqual([false]);
    await page.getByRole('searchbox', { name: 'Search' }).fill(token);
    await expect(page.getByText('2 items', { exact: true })).toBeVisible();
    await expect(itemLink(page, camera)).toBeVisible();
    await expect(itemLink(page, drill)).toBeVisible();
  }
  // The filter is not stuck: a category can still be chosen.
  await picker(page).selectOption(String(cameras.id));
  await expect(page).toHaveURL(`/items?categoryId=${cameras.id}`);
  await expect(itemLink(page, camera)).toBeVisible();
  await expect(itemLink(page, drill)).toHaveCount(0);
});

test('the category of a retired item opens with active and retired items without changing the kept view', async ({ page, request }) => {
  const { cameras, camera, drill, sold } = await setup(request, { retired: true });
  await page.goto(`/items/${sold.id}`);
  await page.mouse.move(600, 400);
  await breadcrumb(page).getByRole('link', { name: cameras.name }).click();
  await expect(page).toHaveURL(`/items?categoryId=${cameras.id}&lifecycle=all`);
  await expect(page.getByRole('radio', { name: 'All' })).toBeChecked();
  await expect(itemLink(page, sold)).toBeVisible();
  await expect(itemLink(page, camera)).toBeVisible();
  await expect(itemLink(page, drill)).toHaveCount(0);
  expect(await page.evaluate(key => sessionStorage.getItem(key), LIFECYCLE_KEY)).toBeNull();

  // The person's own choice replaces the view of the link, keeps the category, and survives a reload.
  await lifecycleFilter(page, 'Retired').click();
  await expect(page).toHaveURL(`/items?categoryId=${cameras.id}`);
  await expect(itemLink(page, camera)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Retired' })).toBeChecked();
  await expect(itemLink(page, sold)).toBeVisible();

  // An explicit link still wins over the kept choice, which returns once the address no longer asks.
  await page.goto(`/items?categoryId=${cameras.id}&lifecycle=active`);
  await page.mouse.move(600, 400);
  await expect(page.getByRole('radio', { name: 'Active' })).toBeChecked();
  await expect(itemLink(page, camera)).toBeVisible();
  await expect(itemLink(page, sold)).toHaveCount(0);
  await page.getByRole('link', { name: 'Items', exact: true }).first().click();
  await expect(page).toHaveURL('/items');
  await expect(page.getByRole('radio', { name: 'Retired' })).toBeChecked();
});

test.describe('on a phone in Ukrainian', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the breadcrumbs are links that fit the screen', async ({ page, request }) => {
    const category = await createCategory(request, unique(`Фотоапарати${'дужедовганазва'.repeat(5)}`));
    const item = await createItem(request, { name: unique('Камера'), category_id: category.id });
    await page.addInitScript(key => localStorage.setItem(key, 'uk'), LOCALE_KEY);
    await page.goto(`/items/${item.id}`);
    const trail = breadcrumb(page, 'Навігаційний ланцюжок');
    await expect(trail.getByRole('link', { name: 'Усі предмети' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await trail.getByRole('link', { name: category.name }).click();
    await expect(page).toHaveURL(`/items?categoryId=${category.id}`);
    await expect(picker(page)).toHaveValue(String(category.id));
    await expect(itemLink(page, item)).toBeVisible();
  });
});
