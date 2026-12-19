import { expect, test } from './fixtures.js';
import { createCategory, createItem, detail, openItemActions, unique } from './helpers.js';

/*
  The Location field suggests the locations already in use, from the application rather than the
  browser's form history. Every location here starts with one unique token, so typing the token
  filters out what other tests saved in the shared database.
*/
async function seed(request) {
  const token = unique('Loc').replace(/\W/g, '');
  const categoryName = unique('Placed');
  const category = await createCategory(request, categoryName);
  const add = (name, location, parent) => createItem(request, { name: unique(name), category_id: category.id, location, parent_item_id: parent?.id });
  const shelf = await add('Shelf', `${token} Garage`);
  await add('Bike', `${token} garage `);
  await add('Lamp', `${token} Attic`);
  // The shelf's contents keep a stale own location, which nobody sees and nobody is offered.
  const box = await add('Box', `${token} Old flat`, shelf);
  await add('Drill', `${token} Old flat`, box);
  // A retired item's location is no longer in use.
  const sofa = await add('Sofa', `${token} Basement`);
  const retired = await request.patch(`/api/items/${sofa.id}/lifecycle`, { data: { status: 'retired', reason: 'sold' } });
  expect(retired.ok()).toBeTruthy();
  return { token, categoryName, category };
}

async function startItem(page, categoryName) {
  await page.goto('/items/new');
  await page.getByLabel('Name *').fill(unique('Ladder'));
  await page.getByLabel('Category *').selectOption({ label: categoryName });
}

const location = page => page.getByLabel('Location', { exact: true });
const options = page => page.getByRole('listbox').getByRole('option');

// Batch Add from JSON with the given item names, previewed and with every draft unfolded.
async function openBatch(page, categoryName, names) {
  await page.goto('/items');
  await page.mouse.move(600, 400);
  await page.getByLabel('Category').selectOption({ label: categoryName });
  await page.getByRole('button', { name: 'More ways to add an item' }).click();
  await page.getByRole('button', { name: 'Batch Add from JSON' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Item import JSON').fill(JSON.stringify({ version: 1, category: categoryName, items: names.map(name => ({ name })) }));
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  await dialog.getByRole('button', { name: 'Expand all' }).click();
  return dialog;
}
const draft = (dialog, n) => dialog.getByRole('region', { name: `Proposed item ${n}`, exact: true });
const draftLocation = (dialog, n) => draft(dialog, n).getByLabel('Location', { exact: true });

// Restore to inventory of a retired item that had no location of its own.
async function openRestore(page, request, category) {
  const item = await createItem(request, { name: unique('Kayak'), category_id: category.id });
  const retired = await request.patch(`/api/items/${item.id}/lifecycle`, { data: { status: 'retired', reason: 'sold' } });
  expect(retired.ok()).toBeTruthy();
  await page.goto(`/items/${item.id}`);
  await page.mouse.move(600, 400);
  await openItemActions(page);
  await page.getByRole('button', { name: 'Restore to inventory' }).click();
  return page.getByRole('dialog', { name: `Restore ${item.name}` });
}

test('Location suggests the locations in use and still accepts a new one', async ({ page, request }) => {
  const { token, categoryName } = await seed(request);
  await startItem(page, categoryName);
  await page.mouse.move(600, 400);

  // The field is the application's own combobox, not the browser's autofill.
  await expect(location(page)).toHaveAttribute('role', 'combobox');
  await expect(location(page)).toHaveAttribute('autocomplete', 'off');

  // Focusing the empty field already offers locations.
  await location(page).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await expect(location(page)).toHaveAttribute('aria-expanded', 'true');

  // Typing filters them: spellings differing in case are one entry, the most used first, and the
  // nested and retired items add nothing.
  await location(page).fill(token.toLowerCase());
  await expect(options(page)).toHaveText([`${token} Garage`, `${token} Attic`]);

  // The keyboard picks a suggestion without submitting the form.
  await location(page).press('ArrowDown');
  await location(page).press('ArrowDown');
  await location(page).press('Enter');
  await expect(location(page)).toHaveValue(`${token} Attic`);
  await expect(page.getByRole('listbox')).toBeHidden();
  await expect(page).toHaveURL(/\/items\/new$/);

  // Escape closes the list, and the mouse picks the exact value.
  await location(page).fill(token);
  await expect(options(page)).toHaveCount(2);
  await location(page).press('Escape');
  await expect(page.getByRole('listbox')).toBeHidden();
  await location(page).fill(`${token} G`);
  await page.getByRole('option', { name: `${token} Garage` }).click();
  await expect(location(page)).toHaveValue(`${token} Garage`);
  await expect(location(page)).toBeFocused();

  // Clearing and typing a brand new location saves it as typed.
  const shed = `${token} Shed`;
  await location(page).fill('');
  await location(page).fill(shed);
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(detail(page, 'Location')).toHaveText(shed);

  // It is offered for the next item.
  await startItem(page, categoryName);
  await location(page).fill(`${token} S`);
  await expect(options(page)).toHaveText([shed]);
});

test('a failed suggestion request leaves Location a plain text field', async ({ page, request }) => {
  const { token, categoryName } = await seed(request);
  await page.route('**/api/items/location-suggestions**', route => route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }));
  await startItem(page, categoryName);
  await location(page).click();
  await location(page).fill(`${token} Garage`);
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.getByRole('button', { name: 'Save item' }).click();
  await expect(detail(page, 'Location')).toHaveText(`${token} Garage`);
});

test('Batch Add from JSON suggests locations for each proposed item on its own', async ({ page, request }) => {
  const { token, categoryName } = await seed(request);
  const names = [unique('Rope'), unique('Tent'), unique('Stove')];
  const dialog = await openBatch(page, categoryName, names);
  const listbox = dialog.getByRole('listbox');

  await expect(draftLocation(dialog, 1)).toHaveAttribute('role', 'combobox');

  // Edit JSON returns to the pasted document, which a choice in the preview never changes, and a
  // new preview starts again from it with no list left open.
  await draftLocation(dialog, 1).fill(token);
  await expect(options(page)).toHaveCount(2);
  await dialog.getByRole('option', { name: `${token} Garage` }).click();
  await dialog.getByRole('button', { name: 'Edit JSON' }).click();
  expect(JSON.parse(await dialog.getByLabel('Item import JSON').inputValue()).items.map(item => item.location)).toEqual([undefined, undefined, undefined]);
  await dialog.getByRole('button', { name: 'Preview', exact: true }).click();
  await dialog.getByRole('button', { name: 'Expand all' }).click();
  await expect(draftLocation(dialog, 1)).toHaveValue('');
  await expect(listbox).toBeHidden();

  // Each draft has its own combobox, with ids built from the draft and never from its position.
  const ids = await Promise.all([1, 2, 3].map(n => draftLocation(dialog, n).getAttribute('id')));
  expect(new Set(ids).size).toBe(3);

  // Focusing an empty Location already offers locations; Escape closes only the list.
  await draftLocation(dialog, 1).click();
  await expect(listbox).toHaveAttribute('id', `${ids[0]}-suggestions`);
  await expect(draftLocation(dialog, 1)).toHaveAttribute('aria-controls', `${ids[0]}-suggestions`);
  await draftLocation(dialog, 1).press('Escape');
  await expect(listbox).toBeHidden();
  await expect(dialog).toBeVisible();

  // The keyboard picks a value without creating anything.
  await draftLocation(dialog, 1).fill(token.toLowerCase());
  await expect(options(page)).toHaveText([`${token} Garage`, `${token} Attic`]);
  await draftLocation(dialog, 1).press('ArrowDown');
  await draftLocation(dialog, 1).press('Enter');
  await expect(draftLocation(dialog, 1)).toHaveValue(`${token} Garage`);
  await expect(listbox).toBeHidden();
  await expect(dialog.getByRole('region', { name: /^Proposed item/ })).toHaveCount(3);

  // Another draft chooses another value with the mouse and leaves the first one alone; a third
  // keeps a brand new location.
  await draftLocation(dialog, 2).fill(`${token} A`);
  await dialog.getByRole('option', { name: `${token} Attic` }).click();
  await expect(draftLocation(dialog, 2)).toHaveValue(`${token} Attic`);
  await expect(draftLocation(dialog, 1)).toHaveValue(`${token} Garage`);
  const van = `${token} Van`;
  await draftLocation(dialog, 3).fill(van);

  // Removing a draft leaves the others' values, and the next draft keeps its own list.
  await dialog.getByRole('button', { name: 'Remove proposed item 2 from the batch' }).click();
  await expect(draftLocation(dialog, 2)).toHaveValue(van);
  await draftLocation(dialog, 2).fill(token);
  await expect(listbox).toHaveAttribute('id', `${ids[2]}-suggestions`);
  await draftLocation(dialog, 2).fill(van);
  await draftLocation(dialog, 2).press('Escape');

  // Only Create saves them.
  await dialog.getByRole('button', { name: 'Create 2 Items' }).click();
  await expect(dialog).toBeHidden();
  const saved = async name => (await (await request.get(`/api/items?search=${encodeURIComponent(name)}`)).json()).items.map(item => item.location);
  expect(await saved(names[0])).toEqual([`${token} Garage`]);
  expect(await saved(names[1])).toEqual([]);
  expect(await saved(names[2])).toEqual([van]);
});

test('Restore to inventory suggests locations for the item placed on its own', async ({ page, request }) => {
  const { token, category } = await seed(request);
  let restore = await openRestore(page, request, category);
  const field = restore.getByLabel('Location', { exact: true });
  await expect(field).toHaveAttribute('role', 'combobox');

  // The first Escape closes only the list; the next one closes the dialog as before.
  await field.click();
  await expect(restore.getByRole('listbox')).toBeVisible();
  await field.press('Escape');
  await expect(restore.getByRole('listbox')).toBeHidden();
  await expect(restore).toBeVisible();
  await field.press('Escape');
  await expect(restore).toBeHidden();

  // Enter on a suggestion only fills the field; Restore to inventory saves it.
  await openItemActions(page);
  await page.getByRole('button', { name: 'Restore to inventory' }).click();
  restore = page.getByRole('dialog', { name: /^Restore / });
  await field.fill(token);
  await expect(options(page)).toHaveText([`${token} Garage`, `${token} Attic`]);
  await field.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('Enter');
  await expect(field).toHaveValue(`${token} Attic`);
  await expect(restore).toBeVisible();
  await restore.getByRole('button', { name: 'Restore to inventory' }).click();
  await expect(restore).toBeHidden();
  await expect(page.getByRole('region', { name: 'Retirement' })).toHaveCount(0);
  await expect(detail(page, 'Location')).toHaveText(`${token} Attic`);
});

test('Restore to inventory still restores when suggestions fail', async ({ page, request }) => {
  const { token, category } = await seed(request);
  await page.route('**/api/items/location-suggestions**', route => route.fulfill({ status: 500, json: { error: { code: 'INTERNAL' } } }));
  const restore = await openRestore(page, request, category);
  const field = restore.getByLabel('Location', { exact: true });
  await field.click();
  await field.fill(`${token} Pier`);
  await expect(restore.getByRole('listbox')).toBeHidden();
  await restore.getByRole('button', { name: 'Restore to inventory' }).click();
  await expect(restore).toBeHidden();
  await expect(detail(page, 'Location')).toHaveText(`${token} Pier`);
});

test.describe('on a phone', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });

  test('a tap on a suggestion fills Location without saving the item', async ({ page, request }) => {
    const { token, categoryName } = await seed(request);
    await startItem(page, categoryName);
    await location(page).tap();
    await location(page).fill(token);
    await expect(options(page)).toHaveText([`${token} Garage`, `${token} Attic`]);
    // Options are comfortably tall for a finger.
    expect((await options(page).first().boundingBox()).height).toBeGreaterThanOrEqual(44);

    await page.getByRole('option', { name: `${token} Attic` }).tap();
    await expect(location(page)).toHaveValue(`${token} Attic`);
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(page).toHaveURL(/\/items\/new$/);

    // A tap elsewhere closes an open list and keeps the typed text.
    await location(page).fill(token);
    await expect(page.getByRole('listbox')).toBeVisible();
    await page.getByRole('heading', { level: 2 }).first().tap();
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(location(page)).toHaveValue(token);
  });

  test('the list opens above the field when the keyboard leaves no room below it', async ({ page, request }) => {
    const { token, categoryName } = await seed(request);
    await startItem(page, categoryName);
    // A short viewport stands in for the part of the page the software keyboard leaves visible.
    await page.setViewportSize({ width: 390, height: 420 });
    await location(page).evaluate(field => window.scrollBy({ top: field.getBoundingClientRect().bottom - window.innerHeight + 16, behavior: 'instant' }));
    await location(page).tap();
    await location(page).fill(token);
    const list = page.getByRole('listbox');
    await expect(options(page)).toHaveCount(2);

    const field = await location(page).boundingBox();
    const box = await list.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(field.y + 1);
    expect(box.y).toBeGreaterThanOrEqual(0);
    await page.getByRole('option', { name: `${token} Garage` }).tap();
    await expect(location(page)).toHaveValue(`${token} Garage`);
  });

  test('Batch Add keeps the list inside the scrolling dialog body', async ({ page, request }) => {
    const { token, categoryName, category } = await seed(request);
    // Enough locations for a list taller than the room left in the body.
    for (const place of ['Cellar', 'Den', 'Hall']) await createItem(request, { name: unique('Crate'), category_id: category.id, location: `${token} ${place}` });
    const dialog = await openBatch(page, categoryName, [unique('Rope'), unique('Tent'), unique('Stove')]);
    // A short viewport stands in for the part of the page the software keyboard leaves visible.
    await page.setViewportSize({ width: 390, height: 560 });
    const body = dialog.locator('.modal-body');
    const inside = async list => {
      const [frame, box] = [await body.boundingBox(), await list.boundingBox()];
      expect(box.y).toBeGreaterThanOrEqual(frame.y - 1);
      expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
      return box;
    };

    // The last draft's field low in the visible body: the window has room below it, but the body,
    // which clips the list, has not, so the list opens above the field.
    const last = draftLocation(dialog, 3);
    await last.evaluate(field => {
      const frame = field.closest('.modal-body');
      frame.scrollBy({ top: field.getBoundingClientRect().bottom - frame.getBoundingClientRect().bottom + 100, behavior: 'instant' });
    });
    expect(page.viewportSize().height - (await last.boundingBox()).y - (await last.boundingBox()).height).toBeGreaterThan(160 + 8);
    await last.tap();
    await last.fill(token);
    await expect(options(page)).toHaveCount(5);
    const above = await inside(dialog.getByRole('listbox'));
    expect(above.y + above.height).toBeLessThanOrEqual((await last.boundingBox()).y + 1);
    expect((await options(page).first().boundingBox()).height).toBeGreaterThanOrEqual(44);
    await dialog.getByRole('option', { name: `${token} Attic` }).tap();
    await expect(last).toHaveValue(`${token} Attic`);
    await expect(dialog.getByRole('listbox')).toBeHidden();

    // The first draft's field at the top of the body: the list opens below it.
    const first = draftLocation(dialog, 1);
    await first.evaluate(field => {
      const frame = field.closest('.modal-body');
      frame.scrollBy({ top: field.getBoundingClientRect().top - frame.getBoundingClientRect().top - 12, behavior: 'instant' });
    });
    await first.tap();
    await first.fill(token);
    await expect(options(page)).toHaveCount(5);
    const below = await inside(dialog.getByRole('listbox'));
    expect(below.y).toBeGreaterThanOrEqual((await first.boundingBox()).y);
    await dialog.getByRole('option', { name: `${token} Garage` }).tap();
    await expect(first).toHaveValue(`${token} Garage`);
    await expect(last).toHaveValue(`${token} Attic`);
    await expect(dialog.getByRole('region', { name: /^Proposed item/ })).toHaveCount(3);
  });

  test('a list with no room in the dialog body waits until there is room', async ({ page, request }) => {
    const { token, categoryName, category } = await seed(request);
    for (const place of ['Cellar', 'Den', 'Hall']) await createItem(request, { name: unique('Crate'), category_id: category.id, location: `${token} ${place}` });
    const dialog = await openBatch(page, categoryName, [unique('Rope'), unique('Tent'), unique('Stove')]);
    const body = dialog.locator('.modal-body');
    const listbox = dialog.getByRole('listbox');
    const field = draftLocation(dialog, 2);
    const center = () => field.evaluate(input => {
      const frame = input.closest('.modal-body');
      const [box, view] = [input.getBoundingClientRect(), frame.getBoundingClientRect()];
      frame.scrollBy({ top: (box.top + box.bottom) / 2 - (view.top + view.bottom) / 2, behavior: 'instant' });
    });
    // Room on each side of the centred field, inside the visible body.
    const room = async () => {
      const [frame, box] = [await body.boundingBox(), await field.boundingBox()];
      return Math.min(box.y - frame.y, frame.y + frame.height - box.y - box.height);
    };

    // A very short visible body: neither side has room for one whole option, so no list is
    // advertised, and the field stays a working text field.
    await page.setViewportSize({ width: 390, height: 280 });
    await center();
    expect(await room()).toBeLessThan(56 + 8);
    await field.tap();
    await field.fill(token);
    await field.press('ArrowDown');
    await expect(listbox).toBeHidden();
    await expect(field).toHaveAttribute('aria-expanded', 'false');
    await expect(field).toHaveValue(token);

    // More room after a resize: the list appears, no taller than the room it has.
    await page.setViewportSize({ width: 390, height: 400 });
    await center();
    await expect(listbox).toBeVisible();
    const [frame, box] = [await body.boundingBox(), await listbox.boundingBox()];
    expect(box.y).toBeGreaterThanOrEqual(frame.y - 1);
    expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
    await expect(field).toHaveAttribute('aria-expanded', 'true');

    // Scrolling the field out of the body hides the list, and scrolling back shows it again.
    await body.evaluate(frame => frame.scrollBy({ top: frame.clientHeight, behavior: 'instant' }));
    await expect(listbox).toBeHidden();
    await center();
    await expect(listbox).toBeVisible();

    // The first option is wholly visible and can be tapped. Every scroll places the list again, and it
    // may be replaced while the scroll settles, so the boxes are read until the list is steady.
    const option = options(page).first();
    await expect(option).toBeVisible();
    await expect.poll(async () => {
      const [list, first] = [await listbox.boundingBox(), await option.boundingBox()];
      return Boolean(list && first && first.y >= list.y - 1 && first.y + first.height <= list.y + list.height + 1);
    }, { message: 'the first option lies wholly inside the list' }).toBe(true);
    await option.tap();
    await expect(field).toHaveValue(`${token} Garage`);
    await expect(dialog.getByRole('region', { name: /^Proposed item/ })).toHaveCount(3);
  });

  test('Restore to inventory takes a tapped suggestion', async ({ page, request }) => {
    const { token, category } = await seed(request);
    const restore = await openRestore(page, request, category);
    const field = restore.getByLabel('Location', { exact: true });
    await field.tap();
    await field.fill(token);
    await expect(options(page)).toHaveText([`${token} Garage`, `${token} Attic`]);
    await restore.getByRole('option', { name: `${token} Garage` }).tap();
    await expect(field).toHaveValue(`${token} Garage`);
    await expect(restore).toBeVisible();
    await restore.getByRole('button', { name: 'Restore to inventory' }).tap();
    await expect(restore).toBeHidden();
    await expect(detail(page, 'Location')).toHaveText(`${token} Garage`);
  });
});
