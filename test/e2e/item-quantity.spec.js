import { expect, test } from './fixtures.js';
import { createCategory, createItem, detail, setAiEnabled, unique } from './helpers.js';

// The Quantity (#134): one record that stands for several identical units, from the form to every view.
const SEARCH = 'Search name, description, serial number, transferred to, specific location or text fields…';
const quantityInput = page => page.getByLabel('Quantity', { exact: true });
const itemOf = async (request, id) => (await request.get(`/api/items/${id}`)).json();

test('a group is added with the buttons and the keyboard, and Item details show it and its total price', async ({ page, request }) => {
  const categoryName = unique('Cables');
  await createCategory(request, categoryName);
  const name = unique('USB-C cable');
  await page.goto('/items/new');
  await page.mouse.move(600, 400);
  await page.getByLabel('Name *').fill(name);
  await page.getByLabel('Category *').selectOption({ label: categoryName });
  const input = quantityInput(page);
  await expect(input).toHaveValue('1');
  await expect(input).toHaveAccessibleDescription(/How many identical units this record stands for/);
  await expect(page.getByText('Enter the total paid for all units', { exact: false })).toHaveCount(0);

  // The buttons stop at 1, and the arrow keys of the native number input work.
  await page.getByRole('button', { name: 'Decrease quantity' }).click();
  await expect(input).toHaveValue('1');
  await page.getByRole('button', { name: 'Increase quantity' }).click();
  await input.press('ArrowUp');
  await expect(input).toHaveValue('3');
  await expect(page.getByText('Enter the total paid for all units', { exact: false })).toBeVisible();

  // A fraction and an empty value never leave the form.
  for (const value of ['1.5', '0', '']) {
    await input.fill(value);
    await page.getByRole('button', { name: 'Save item' }).click();
    await expect(page).toHaveURL('/items/new');
    expect(await input.evaluate(element => element.validity.valid)).toBe(false);
  }
  await input.fill('12');
  await page.getByLabel('Purchase Price', { exact: true }).fill('60');
  await page.getByRole('button', { name: 'Save item' }).click();

  await expect(page.getByRole('heading', { name })).toBeVisible();
  await expect(detail(page, 'Quantity')).toHaveText('12');
  await expect(detail(page, 'Purchase Price')).toContainText('Total for all units of this record');
});

test('a changed quantity is one history event with its own filter', async ({ page, request }) => {
  const category = await createCategory(request, unique('Stock'));
  const item = await createItem(request, { name: unique('Batteries'), category_id: category.id, quantity: 12 });
  await page.goto(`/items/${item.id}/edit`);
  await page.mouse.move(600, 400);
  await expect(quantityInput(page)).toHaveValue('12');
  await quantityInput(page).fill('10');
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(detail(page, 'Quantity')).toHaveText('10');

  await page.goto(`/items/${item.id}/history`);
  const timeline = page.getByRole('list', { name: 'History' });
  await expect(timeline.getByRole('heading', { name: 'Quantity changed' })).toHaveCount(1);
  await expect(timeline.getByText('12 → 10 (−2)')).toBeVisible();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Quantity', { exact: true }).click();
  await expect(timeline.getByText('12 → 10 (−2)')).toBeVisible();
  await dialog.getByText('Condition & Usage', { exact: true }).click();
  await expect(timeline.getByText('12 → 10 (−2)')).toHaveCount(0);
});

test('a container cannot become a group, and a group is never offered as a container', async ({ page, request }) => {
  const category = await createCategory(request, unique('Boxes'));
  const box = await createItem(request, { name: unique('Box'), category_id: category.id });
  await createItem(request, { name: unique('Inside'), category_id: category.id, parent_item_id: box.id });
  await page.goto(`/items/${box.id}/edit`);
  await page.mouse.move(600, 400);
  await quantityInput(page).fill('2');
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(page.getByText('This item contains 1 item, so its quantity must stay 1.', { exact: false }).first()).toBeVisible();
  expect((await itemOf(request, box.id)).quantity).toBe(1);

  const group = await createItem(request, { name: unique('Crates'), category_id: category.id, quantity: 3 });
  const candidates = await (await request.get(`/api/items/parent-candidates?search=${encodeURIComponent(group.name)}`)).json();
  expect(JSON.stringify(candidates)).not.toContain(group.uuid);
});

test('the Quantity column sorts as numbers, and ×N marks groups while it is hidden', async ({ page, request }) => {
  const category = await createCategory(request, unique('Sorting'));
  const token = unique('Sorted');
  for (const quantity of [9, 1, 100]) await createItem(request, { name: `${token} q${quantity}.`, category_id: category.id, quantity });
  await page.goto('/items');
  await page.mouse.move(600, 400);
  await page.getByPlaceholder(SEARCH).fill(token);
  const table = page.getByRole('table');
  const row = quantity => table.getByRole('row').filter({ hasText: `${token} q${quantity}.` });
  await expect(row(100).getByText('×100')).toBeVisible();
  await expect(row(1)).toHaveCount(1);
  await expect(row(1).getByText('×', { exact: false })).toHaveCount(0);

  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('group', { name: 'Visible columns' }).getByRole('checkbox', { name: 'Quantity', exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(row(100).getByRole('cell', { name: '100', exact: true })).toBeVisible();
  await expect(row(100).getByText('×100')).toHaveCount(0);
  const names = table.getByRole('link', { name: new RegExp(`^${token} q\\d+\\.$`) });
  await table.getByRole('columnheader', { name: 'Quantity' }).getByRole('button').click();
  await expect(names).toHaveText([1, 9, 100].map(quantity => `${token} q${quantity}.`));
  await table.getByRole('columnheader', { name: 'Quantity' }).getByRole('button').click();
  await expect(names).toHaveText([100, 9, 1].map(quantity => `${token} q${quantity}.`));
});

test('the Dashboard shows physical units of the category beside its records', async ({ page, request }) => {
  const category = await createCategory(request, unique('Units'));
  await createItem(request, { name: unique('Cable'), category_id: category.id, quantity: 12 });
  await createItem(request, { name: unique('Lamp'), category_id: category.id });
  await page.goto('/dashboard');
  await page.mouse.move(600, 400);
  await page.getByLabel('Category', { exact: true }).selectOption(String(category.id));
  await expect(page.getByTestId('physical-units')).toHaveText('13');
});

test('a template, a duplicate, and Batch Add carry the quantity into the reviewed form', async ({ page, request }) => {
  const category = await createCategory(request, unique('Drafts'));
  const template = await (await request.post('/api/item-templates', { data: { name: unique('Pack'), category_id: category.id, quantity: 6 } })).json();
  await page.goto(`/items/new?template=${template.id}`);
  await page.mouse.move(600, 400);
  await expect(quantityInput(page)).toHaveValue('6');

  const source = await createItem(request, { name: unique('Chair'), category_id: category.id, quantity: 4 });
  await page.goto(`/items/new?duplicate=${source.id}`);
  await expect(quantityInput(page)).toHaveValue('4');
  await expect(page.getByText('The quantity was copied from the original', { exact: false })).toBeVisible();

  await page.goto('/items');
  await page.getByLabel('Category').selectOption({ label: category.name });
  await page.getByRole('button', { name: 'More ways to add an item' }).click();
  await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
  const dialog = page.getByRole('dialog');
  const name = unique('Fuse');
  await dialog.getByLabel('Item import JSON').fill(JSON.stringify({ version: 1, category: category.name, items: [{ name, quantity: 0 }] }));
  await dialog.getByRole('button', { name: 'Preview' }).click();
  await expect(dialog.getByText('Quantity must be a whole number from 1 to', { exact: false })).toBeVisible();
  await dialog.getByLabel('Quantity', { exact: true }).fill('20');
  await expect(dialog.getByText('Quantity must be a whole number from 1 to', { exact: false })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Create 1 Item' }).click();
  await expect(page.getByRole('row').filter({ hasText: name }).getByText('×20')).toBeVisible();
});

test('a quantity suggested by AI changes the form only when it is accepted', async ({ page, request }) => {
  const category = await createCategory(request, unique('Suggested'));
  await setAiEnabled(request, true);
  await page.route('**/api/ai/items/analyze', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      categoryId: category.id, confidence: 0.9, needsDetailedImageAnalysis: false, baseFields: { name: 'AA batteries' },
      quantitySuggestion: { quantity: 24, evidence: 'pack of 24' }, dynamicFields: {}, warnings: []
    })
  }));
  const openDraft = async () => {
    await page.goto('/items/ai');
    await page.mouse.move(600, 400);
    await page.getByLabel('Item description (optional)').fill('AA batteries, pack of 24');
    await page.getByRole('button', { name: 'Create Draft' }).click();
    await expect(page.getByRole('heading', { name: 'Review AI item' })).toBeVisible();
  };
  const suggestion = page.getByRole('group', { name: /AI suggests quantity 24, based on your words “pack of 24”/ });

  await openDraft();
  await expect(suggestion).toBeVisible();
  await expect(quantityInput(page)).toHaveValue('1');
  await suggestion.getByRole('button', { name: 'Ignore' }).click();
  await expect(suggestion).toHaveCount(0);
  await expect(quantityInput(page)).toHaveValue('1');
  await expect(quantityInput(page)).toBeFocused();

  await openDraft();
  await suggestion.getByRole('button', { name: 'Set quantity to 24' }).click();
  await expect(suggestion).toHaveCount(0);
  await expect(quantityInput(page)).toHaveValue('24');
});

test('the form, the cards, and the history fit a phone in Ukrainian', async ({ page, request }) => {
  const category = await createCategory(request, unique('Телефон'));
  const token = unique('Кабель');
  const group = await createItem(request, { name: `${token} група`, category_id: category.id, quantity: 12 });
  await createItem(request, { name: `${token} один`, category_id: category.id });
  await request.put(`/api/items/${group.id}`, { data: { name: group.name, category_id: category.id, quantity: 1500 } });
  await page.addInitScript(() => localStorage.setItem('inventory-atlas.locale', 'uk'));
  await page.setViewportSize({ width: 390, height: 844 });
  const fits = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.goto('/items');
  await page.getByPlaceholder(/^Пошук за назвою, описом, серійним номером, отримувачем/).fill(token);
  await expect(page.getByText(/^×1\s500$/).filter({ visible: true })).toHaveCount(1);
  await expect(page.getByText('×1', { exact: true })).toHaveCount(0);
  await fits();

  await page.goto(`/items/${group.id}/edit`);
  await expect(page.getByLabel('Кількість', { exact: true })).toHaveValue('1500');
  const button = await page.getByRole('button', { name: 'Збільшити кількість' }).boundingBox();
  expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(36);
  await fits();

  await page.goto(`/items/${group.id}/history`);
  await expect(page.getByRole('heading', { name: 'Кількість змінено' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Історія' }).getByText(/12 → 1\s500 \(\+1\s488\)/)).toBeVisible();
  await fits();
});
