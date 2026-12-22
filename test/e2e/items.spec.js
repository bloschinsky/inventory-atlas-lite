import { expect, test } from './fixtures.js';
import { createCategory, createItem, detail, openItemActions, unique } from './helpers.js';

const fields = [{ name: 'Brand', type: 'text' }, { name: 'Year', type: 'number' }, { name: 'Insured', type: 'boolean' }];

test('creates an item, finds it in the list, and edits its values', async ({ page, request }) => {
  const categoryName = unique('Cameras');
  await createCategory(request, categoryName, fields);
  const itemName = unique('Rangefinder');

  await page.goto('/items/new');
  // A fresh headless page keeps the pointer at (0, 0), which expands the folded sidebar over the New switch.
  await page.mouse.move(600, 400);
  await page.getByLabel('Name *').fill(itemName);
  await page.getByLabel('Category *').selectOption({ label: categoryName });
  // New is a switch of its own; Condition is a fixed grade with free-text notes beside it.
  await expect(page.getByRole('checkbox', { name: 'New', exact: true })).not.toBeChecked();
  await page.getByRole('checkbox', { name: 'New', exact: true }).check();
  await expect(page.getByLabel('Condition', { exact: true }).locator('option:checked')).toHaveText('Not set');
  await page.getByLabel('Condition', { exact: true }).selectOption('good');
  await page.getByLabel('Condition Notes').fill('Light brassing');
  await page.getByLabel('Location', { exact: true }).fill('Shelf A');
  await page.getByLabel('Purchase Date').fill('2024-11-18');
  await page.getByLabel('Purchase Price', { exact: true }).fill('49.99');
  await page.getByLabel('Purchase Price currency').selectOption('USD');
  await page.getByLabel('Serial Number').fill('000123ABC-09');
  await page.getByLabel('Description').fill('Bought second hand.');
  await page.getByLabel('Brand').fill('Nikon');
  await page.getByLabel('Year').fill('1985');
  await page.getByLabel('Insured').selectOption('1');
  await page.getByRole('button', { name: 'Save item' }).click();

  await expect(page).toHaveURL(/\/items\/\d+$/);
  await expect(page.getByRole('heading', { name: itemName })).toBeVisible();

  // Find the saved item again through the list search and the category filter.
  await page.getByRole('link', { name: 'Items', exact: true }).click();
  await page.getByPlaceholder('Search name, description, serial number, transferred to, specific location or text fields…').fill('000123ABC-09');
  await expect(page.getByRole('link', { name: itemName, exact: true })).toBeVisible();
  await expect(page.getByRole('row')).toHaveCount(2);

  await page.getByPlaceholder('Search name, description, serial number, transferred to, specific location or text fields…').fill('');
  await page.getByLabel('Category').selectOption({ label: categoryName });
  await expect(page.getByRole('link', { name: itemName, exact: true })).toBeVisible();

  await page.getByRole('link', { name: itemName, exact: true }).click();
  await expect(detail(page, 'New / Used')).toHaveText('New');
  await expect(detail(page, 'Condition')).toHaveText('Good');
  await expect(detail(page, 'Condition Notes')).toHaveText('Light brassing');
  await expect(detail(page, 'Location')).toHaveText('Shelf A');
  await expect(detail(page, 'Purchase Date')).toContainText('2024');
  await expect(detail(page, 'Purchase Price')).toHaveText('$49.99');
  await expect(detail(page, 'Serial Number')).toHaveText('000123ABC-09');
  await expect(detail(page, 'Description')).toHaveText('Bought second hand.');
  await expect(detail(page, 'Brand')).toHaveText('Nikon');
  await expect(detail(page, 'Year')).toHaveText('1985');
  await expect(detail(page, 'Insured')).toHaveText('Yes');

  const renamed = `${itemName} restored`;
  await page.getByRole('link', { name: 'Edit' }).click();
  await expect(page.getByLabel('Name *')).toHaveValue(itemName);
  await page.getByLabel('Name *').fill(renamed);
  await expect(page.getByRole('checkbox', { name: 'New', exact: true })).toBeChecked();
  await page.getByRole('checkbox', { name: 'New', exact: true }).uncheck();
  // The covered list has a Condition filter of its own.
  const form = page.getByRole('dialog', { name: 'Edit item' });
  await expect(form.getByLabel('Condition', { exact: true })).toHaveValue('good');
  await form.getByLabel('Condition', { exact: true }).selectOption({ label: 'Excellent' });
  await page.getByLabel('Condition Notes').fill('');
  await page.getByLabel('Purchase Price', { exact: true }).fill('39.50');
  await page.getByLabel('Purchase Price currency').selectOption('EUR');
  await page.getByLabel('Serial Number').fill('12A/9382-B');
  await page.getByLabel('Year').fill('1987');
  await page.getByLabel('Insured').selectOption('0');
  await page.getByRole('button', { name: 'Save item' }).click();

  await expect(page.getByRole('heading', { name: renamed })).toBeVisible();
  await expect(detail(page, 'New / Used')).toHaveText('Used');
  await expect(detail(page, 'Condition')).toHaveText('Excellent');
  // Empty notes are left out instead of being shown as a blank line.
  await expect(page.locator('dt:text-is("Condition Notes")')).toHaveCount(0);
  await expect(detail(page, 'Purchase Price')).toHaveText('€39.50');
  await expect(detail(page, 'Serial Number')).toHaveText('12A/9382-B');
  await expect(detail(page, 'Year')).toHaveText('1987');
  await expect(detail(page, 'Insured')).toHaveText('No');
});

test('does not warn about missing categories while they are still loading', async ({ page, request }) => {
  const categoryName = unique('Loading');
  await createCategory(request, categoryName);
  // Holds the category list until the form has rendered without it.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/categories', async route => { await held; await route.continue(); });

  await page.goto('/items/new');
  await expect(page.getByRole('heading', { name: 'Add item' })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  release();
  await expect(page.getByLabel('Category *')).toContainText(categoryName);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('leaving the list cancels the search request that is still waiting', async ({ page, request }) => {
  const category = await createCategory(request, unique('Pending'));
  await createItem(request, { name: unique('Pending item'), category_id: category.id });
  await page.clock.install();
  await page.goto(`/items?categoryId=${category.id}`);
  const results = page.locator('[data-tour="item-results"]');
  await expect(results).toBeVisible();

  const searches = [];
  page.on('request', sent => {
    const url = new URL(sent.url());
    if (url.pathname === '/api/items') searches.push(url.search);
  });
  // The page's clock stands still, so the list is left before the debounce of the typed search ends.
  // An item opened from the list would not leave it: the list stays open under the item.
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.getByRole('searchbox', { name: 'Search' }).fill('never sent');
  await page.getByRole('link', { name: 'Categories & Fields', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Categories/ })).toBeVisible();
  await page.clock.runFor(1000);
  // A request of the page itself, sent after the debounce time, shows that nothing was sent before it.
  await page.goBack();
  await expect(results).toBeVisible();
  expect(searches).toHaveLength(1);
  expect(searches[0]).not.toContain('never');
});

test('deletes an item and removes it from the list', async ({ page, request }) => {
  const categoryName = unique('Tools');
  const category = await createCategory(request, categoryName);
  const itemName = unique('Drill');
  await request.post('/api/items', { data: { name: itemName, category_id: category.id } });

  await page.goto('/items');
  await page.getByPlaceholder('Search name, description, serial number, transferred to, specific location or text fields…').fill(itemName);
  await page.getByRole('link', { name: itemName, exact: true }).click();
  await expect(page.getByRole('heading', { name: itemName })).toBeVisible();

  page.once('dialog', dialog => dialog.accept());
  await openItemActions(page);
  await page.getByRole('button', { name: 'Delete item' }).click();

  await expect(page).toHaveURL('/items');
  await page.getByPlaceholder('Search name, description, serial number, transferred to, specific location or text fields…').fill(itemName);
  await expect(page.getByText('No matching items')).toBeVisible();
});

test('records where an item was transferred, suggests it again, and clears it', async ({ page, request }) => {
  const categoryName = unique('Tools');
  await createCategory(request, categoryName);
  const itemName = unique('Drill');
  const person = unique('Vasyl');
  const badge = page.getByText(`Transferred to: ${person}`);

  await page.goto('/items/new');
  await page.getByLabel('Name *').fill(itemName);
  await page.getByLabel('Category *').selectOption({ label: categoryName });
  await page.getByLabel('Location', { exact: true }).fill('Garage');
  await page.getByLabel('Transferred To').fill(person);
  await page.getByRole('button', { name: 'Save item' }).click();

  await expect(page.getByRole('heading', { name: itemName })).toBeVisible();
  await expect(badge).toBeVisible();
  await expect(detail(page, 'Location')).toHaveText('Garage');

  // The item list shows the same badge, and the normal search finds the item by that value.
  await page.getByRole('link', { name: 'Items', exact: true }).click();
  await page.getByPlaceholder('Search name, description, serial number, transferred to, specific location or text fields…').fill(person);
  await expect(page.getByRole('link', { name: itemName, exact: true })).toBeVisible();
  await expect(badge.filter({ visible: true })).toBeVisible();

  // Another item is offered the saved value, and picking it is optional.
  await page.goto('/items/new');
  await page.getByLabel('Transferred To').click();
  await page.getByLabel('Transferred To').fill(person.slice(0, 8));
  await expect(page.getByRole('option', { name: person })).toBeVisible();
  await page.keyboard.press('Escape');

  // Clearing the field removes the badge and leaves the location untouched.
  await page.goto('/items');
  await page.mouse.move(600, 400);
  await page.getByPlaceholder('Search name, description, serial number, transferred to, specific location or text fields…').fill(itemName);
  await page.getByRole('link', { name: `Edit ${itemName}` }).filter({ visible: true }).click();
  await expect(page.getByLabel('Transferred To')).toHaveValue(person);
  await page.getByLabel('Transferred To').fill('');
  await page.getByRole('button', { name: 'Save item' }).click();

  await expect(page.getByRole('heading', { name: itemName })).toBeVisible();
  await expect(page.getByText('Transferred to:')).toHaveCount(0);
  await expect(detail(page, 'Location')).toHaveText('Garage');
});
