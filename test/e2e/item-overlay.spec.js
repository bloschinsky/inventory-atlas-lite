import { expect, test } from './fixtures.js';
import { createCategory, createItem, detail, openItemActions, unique } from './helpers.js';

/*
  The contextual item view: an item opened from the Items list is a dialog over that list. Every test
  uses its own category, so the list's pages (12 items each) hold only its own items.
*/
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const PHONE = { width: 390, height: 740 };
const pad = number => String(number).padStart(2, '0');
const overlay = page => page.locator('.app-item-overlay');
const rows = page => page.locator('tbody tr, .item-card').filter({ visible: true });
const row = (page, item) => rows(page).filter({ hasText: item.name });
const heading = (page, item) => overlay(page).getByRole('heading', { level: 1, name: item.name, exact: true });
const editHeading = page => overlay(page).getByRole('heading', { level: 1, name: 'Edit item', exact: true });
const close = page => overlay(page).getByRole('button', { name: 'Close item' }).click();
const save = scope => scope.getByRole('button', { name: 'Save item' });
const scrollY = page => page.evaluate(() => window.scrollY);

async function setup(request, count = 3, fields = []) {
  const token = unique('Shelf');
  const category = await createCategory(request, token, fields);
  const items = [];
  for (let index = 1; index <= count; index++) items.push(await createItem(request, { name: `${token} ${pad(index)}`, category_id: category.id }));
  return { token, category, items };
}
async function openList(page, category, count) {
  await page.goto(`/items?categoryId=${category.id}`);
  await page.mouse.move(600, 400);
  await expect(rows(page)).toHaveCount(Math.min(count, 12));
}
// The queries of the list requests the page sends from now on, in order.
function listRequests(page) {
  const queries = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/items' && request.method() === 'GET') queries.push(url.searchParams);
  });
  return queries;
}
// Answers every confirmation with `accept` and returns their texts.
function answerDialogs(page, answers) {
  const texts = [];
  page.on('dialog', dialog => {
    texts.push(dialog.message());
    return answers[texts.length - 1] ? dialog.accept() : dialog.dismiss();
  });
  return texts;
}

for (const { name, viewport } of [{ name: 'desktop', viewport: { width: 1280, height: 620 } }, { name: 'phone', viewport: PHONE }]) {
  test(`${name}: View, Edit, Save, and Close return to the same page, sort, search, scroll, and selection`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    const { token, category, items } = await setup(request, 26);
    await openList(page, category, 26);
    await page.getByLabel('Search', { exact: true }).fill(token);
    if (name === 'desktop') await page.getByRole('columnheader', { name: 'Name' }).getByRole('button').click();
    else await page.getByRole('button', { name: 'Ascending' }).click();
    await expect(rows(page).first()).toContainText(`${token} 26`);
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Page 2 of 3')).toBeVisible();
    const target = items[8];
    await row(page, target).getByRole('checkbox').check();
    await row(page, target).evaluate(node => node.scrollIntoView({ block: 'end', behavior: 'instant' }));
    const position = await scrollY(page);
    expect(position).toBeGreaterThan(100);
    const address = page.url();
    const requests = listRequests(page);

    await row(page, target).getByRole('link', { name: `View ${target.name}` }).click();
    await expect(heading(page, target)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/items/${target.id}$`));
    await expect(page.locator('.page')).toHaveAttribute('inert', '');
    if (name === 'phone') {
      const box = await overlay(page).locator('.modal-content').boundingBox();
      expect(box).toMatchObject({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    }
    await overlay(page).getByRole('link', { name: 'Edit', exact: true }).click();
    await expect(editHeading(page)).toBeVisible();
    await overlay(page).getByLabel('Description').fill('Polished');
    await overlay(page).getByLabel('Name *').fill(`${target.name} polished`);
    await save(overlay(page)).click();
    await expect(heading(page, { name: `${target.name} polished` })).toBeVisible();
    await expect(detail(overlay(page), 'Description')).toHaveText('Polished');
    // The covered list already follows, with its own query and one request.
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0].get('page')).toBe('2');
    expect(requests[0].get('search')).toBe(token);
    await close(page);

    await expect(overlay(page)).toHaveCount(0);
    await expect(page).toHaveURL(address);
    await expect(page.getByText('Page 2 of 3')).toBeVisible();
    await expect(page.getByLabel('Search', { exact: true })).toHaveValue(token);
    const updated = row(page, { name: `${target.name} polished` });
    await expect(updated.getByRole('checkbox')).toBeChecked();
    await expect(updated.getByRole('link', { name: `View ${target.name} polished` })).toBeFocused();
    expect(Math.abs(await scrollY(page) - position)).toBeLessThan(3);
    expect(requests).toHaveLength(1);
  });
}

test('direct Edit saves to Details; Back and Forward never lead to the saved form', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await overlay(page).getByLabel('Description').fill('Saved once');
  await save(overlay(page)).click();
  await expect(heading(page, item)).toBeVisible();
  await page.goBack();
  await expect(overlay(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
  await page.goForward();
  await expect(heading(page, item)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/items/${item.id}$`));
  await page.keyboard.press('Escape');
  await expect(overlay(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/items\\?categoryId=${category.id}$`));
});

test('Cancel returns to Details or directly to the list, wherever Edit was pressed', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await expect(editHeading(page)).toBeVisible();
  await overlay(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(overlay(page)).toHaveCount(0);

  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await overlay(page).getByRole('link', { name: 'Edit', exact: true }).click();
  await expect(editHeading(page)).toBeVisible();
  await overlay(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(heading(page, item)).toBeVisible();
  await page.goBack();
  await expect(overlay(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(3);
});

test('unsaved values and photos ask before Close, Escape, Cancel, and Back; a clean form does not', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  const asked = answerDialogs(page, [false, false, false, false, true]);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  const name = overlay(page).getByLabel('Name *');
  await expect(name).toHaveValue(item.name);
  // Typing a value and restoring it leaves nothing to discard.
  await name.fill('Something else');
  await name.fill(item.name);
  await close(page);
  await expect(overlay(page)).toHaveCount(0);
  expect(asked).toEqual([]);

  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await expect(name).toHaveValue(item.name);
  await name.fill('Unsaved name');
  await close(page);
  await expect.poll(() => asked.length).toBe(1);
  await name.press('Escape');
  await expect.poll(() => asked.length).toBe(2);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked.length).toBe(3);
  expect(new Set(asked)).toEqual(new Set(['Discard the unsaved changes to this item?']));
  await expect(name).toHaveValue('Unsaved name');
  await expect(page).toHaveURL(new RegExp(`/items/${item.id}/edit$`));

  await name.fill(item.name);
  await overlay(page).getByLabel('Add photos').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: PNG });
  await overlay(page).getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => asked.length).toBe(4);
  await expect(overlay(page).getByText('new.png')).toHaveCount(0);
  await expect(overlay(page).getByRole('img', { name: 'new.png' })).toBeVisible();
  await close(page);
  await expect(overlay(page)).toHaveCount(0);
  expect(asked).toHaveLength(5);
  expect((await (await request.get(`/api/items/${item.id}`)).json()).photos).toHaveLength(0);
});

test('a running save holds the form, a failed photo save keeps its work, and the retry finishes it', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  const asked = answerDialogs(page, [false]);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await expect(overlay(page).getByLabel('Name *')).toHaveValue(item.name);
  await overlay(page).getByLabel('Description').fill('Kept');
  await overlay(page).getByLabel('Add photos').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: PNG });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let puts = 0;
  await page.route(`**/api/items/${item.id}`, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    puts++;
    await held;
    return route.continue();
  });
  await page.route(`**/api/items/${item.id}/photos`, route => route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', params: {} } } }), { times: 1 });
  await save(overlay(page)).click();
  await expect(overlay(page).getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await expect(overlay(page).getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await close(page);
  await page.keyboard.press('Escape');
  await expect(editHeading(page)).toBeVisible();
  expect(asked).toEqual([]);
  release();
  await expect(overlay(page).getByRole('alert')).toBeInViewport();
  expect(puts).toBe(1);
  // The values are stored, the photo is not: leaving still asks.
  await close(page);
  await expect.poll(() => asked.length).toBe(1);
  await save(overlay(page)).click();
  await expect(heading(page, item)).toBeVisible();
  expect((await (await request.get(`/api/items/${item.id}`)).json()).photos).toHaveLength(1);
  await close(page);
  await expect(row(page, item).getByRole('img', { name: item.name }).first()).toBeVisible();
  expect(asked).toHaveLength(1);
});

test('values changed while the save runs stay in the open form', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await expect(overlay(page).getByLabel('Name *')).toHaveValue(item.name);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route(`**/api/items/${item.id}`, async route => {
    if (route.request().method() === 'PUT') await held;
    return route.continue();
  });
  await overlay(page).getByLabel('Description').fill('First');
  await save(overlay(page)).click();
  await expect(overlay(page).getByRole('button', { name: 'Saving…' })).toBeVisible();
  await overlay(page).getByLabel('Description').fill('Second');
  release();
  await expect(overlay(page).getByRole('alert')).toContainText('you changed the form while it was being saved');
  await save(overlay(page)).click();
  await expect(detail(overlay(page), 'Description')).toHaveText('Second');
});

test('an item that leaves the filter disappears, and deleting the last page goes back to the previous one', async ({ page, request }) => {
  const { token, category, items } = await setup(request, 13);
  await openList(page, category, 13);
  await expect(rows(page).first()).toContainText(`${token} 01`);
  await row(page, items[0]).getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(rows(page)).toHaveCount(1);
  await row(page, items[12]).getByRole('checkbox').check();
  await expect(page.getByText('2 selected')).toBeVisible();
  page.on('dialog', dialog => dialog.accept());
  await row(page, items[12]).getByRole('link', { name: items[12].name, exact: true }).click();
  const menu = await openItemActions(page);
  await menu.getByRole('button', { name: 'Delete item' }).click();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/items\\?categoryId=${category.id}$`));
  await expect(rows(page)).toHaveCount(12);
  await expect(page.getByText('1 selected')).toBeVisible();
  // Its row is gone, so the list itself has the focus.
  await expect(page.locator('#items-results')).toBeFocused();

  await row(page, items[1]).getByRole('link', { name: items[1].name, exact: true }).click();
  await (await openItemActions(page)).getByRole('button', { name: 'Retire' }).click();
  const retire = page.getByRole('dialog', { name: /Retire/ });
  await retire.getByLabel('Reason').selectOption('sold');
  await retire.getByRole('button', { name: 'Retire', exact: false }).last().click();
  await expect(overlay(page).getByRole('status')).toBeFocused();
  await close(page);
  await expect(rows(page)).toHaveCount(11);
  await expect(row(page, items[1])).toHaveCount(0);
  await expect(page.locator('#items-results')).toBeFocused();
});

test('a list that cannot be refreshed says so, keeps its items, and reads them again on Retry', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await expect(overlay(page).getByLabel('Name *')).toHaveValue(item.name);
  const isList = url => url.pathname === '/api/items';
  await page.route(isList, route => route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR', params: {} } } }));
  const failed = page.waitForResponse(response => isList(new URL(response.url())) && response.status() === 503);
  await overlay(page).getByLabel('Name *').fill(`${item.name} renamed`);
  await save(overlay(page)).click();
  await failed;
  await close(page);
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(rows(page)).toHaveCount(3);
  await page.unroute(isList);
  await page.getByRole('alert').getByRole('button', { name: 'Retry' }).click();
  await expect(row(page, { name: `${item.name} renamed` })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

// Holds the first request with this method and path until the returned function lets it go.
async function hold(page, method, path) {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let started;
  const sent = new Promise(resolve => { started = resolve; });
  await page.route(url => url.pathname === path, async route => {
    if (route.request().method() !== method) return route.fallback();
    started();
    await held;
    return route.continue();
  });
  return { sent, release };
}

for (const leave of ['Close', 'Back']) {
  test(`a deletion that finishes after ${leave} updates the list and leaves the item opened meanwhile alone`, async ({ page, request }) => {
    const { category, items: [first, second, third] } = await setup(request);
    await openList(page, category, 3);
    for (const item of [first, second]) await row(page, item).getByRole('checkbox').check();
    page.on('dialog', dialog => dialog.accept());
    const leaveItem = () => (leave === 'Close' ? close(page) : page.goBack());

    // Left for the list only.
    const deletion = await hold(page, 'DELETE', `/api/items/${third.id}`);
    await row(page, third).getByRole('link', { name: third.name, exact: true }).click();
    await (await openItemActions(page)).getByRole('button', { name: 'Delete item' }).click();
    await deletion.sent;
    await leaveItem();
    await expect(overlay(page)).toHaveCount(0);
    await expect(rows(page)).toHaveCount(3);
    deletion.release();
    await expect(rows(page)).toHaveCount(2);
    await expect(page.getByText('2 selected')).toBeVisible();

    // Left for another item.
    const next = await hold(page, 'DELETE', `/api/items/${first.id}`);
    await row(page, first).getByRole('link', { name: first.name, exact: true }).click();
    await (await openItemActions(page)).getByRole('button', { name: 'Delete item' }).click();
    await next.sent;
    await leaveItem();
    await row(page, second).getByRole('link', { name: second.name, exact: true }).click();
    await expect(heading(page, second)).toBeVisible();
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/items');
    next.release();
    await refreshed;
    await expect(heading(page, second)).toBeVisible();
    await close(page);
    await expect(rows(page)).toHaveCount(1);
    await expect(row(page, second).getByRole('checkbox')).toBeChecked();
    await expect(page.getByText('1 selected')).toBeVisible();
  });
}

test('a deletion answered over a related item removes the right selection and keeps that item open', async ({ page, request }) => {
  const { category, items: [box] } = await setup(request);
  const child = await createItem(request, { name: unique('Inner lens'), category_id: category.id, parent_item_id: box.id });
  await openList(page, category, 4);
  for (const item of [box, child]) await page.getByRole('checkbox', { name: `Select ${item.name}` }).filter({ visible: true }).check();
  page.on('dialog', dialog => dialog.accept());
  const deletion = await hold(page, 'DELETE', `/api/items/${child.id}`);
  await page.getByRole('link', { name: child.name, exact: true }).filter({ visible: true }).click();
  await (await openItemActions(page)).getByRole('button', { name: 'Delete item' }).click();
  await deletion.sent;
  // The same details page now shows the container.
  await overlay(page).getByRole('link', { name: box.name }).first().click();
  await expect(heading(page, box)).toBeVisible();
  const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/items');
  deletion.release();
  await refreshed;
  await expect(heading(page, box)).toBeVisible();
  await close(page);
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByRole('checkbox', { name: `Select ${box.name}` }).filter({ visible: true })).toBeChecked();
  await expect(page.getByText('1 selected')).toBeVisible();
});

test('a photo deletion and a transfer that finish after closing still reach the list', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  const upload = await request.post(`/api/items/${item.id}/photos`, { multipart: { photos: { name: 'cover.png', mimeType: 'image/png', buffer: PNG } } });
  const [photo] = await upload.json();
  await openList(page, category, 3);
  page.on('dialog', dialog => dialog.accept());
  const thumbnail = row(page, item).locator('.item-thumb img');
  await expect(thumbnail).toHaveCount(1);
  const deletion = await hold(page, 'DELETE', `/api/photos/${photo.id}`);
  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await overlay(page).getByRole('button', { name: 'Delete photo' }).click();
  await deletion.sent;
  await close(page);
  await expect(overlay(page)).toHaveCount(0);
  deletion.release();
  await expect(thumbnail).toHaveCount(0);

  const transfer = await hold(page, 'POST', `/api/items/${item.id}/transfers`);
  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await overlay(page).getByRole('button', { name: 'Transfer' }).click();
  await page.locator('#loan-recipient').fill('Borrower');
  await page.locator('#loan-note').click();
  await page.getByRole('dialog', { name: /Transfer/ }).locator('button[type=submit]').click();
  await transfer.sent;
  await page.goBack();
  await expect(overlay(page)).toHaveCount(0);
  transfer.release();
  await expect(row(page, item)).toContainText('Transferred to: Borrower');
});

test('the form waits for the deletion of a saved photo', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  const upload = await request.post(`/api/items/${item.id}/photos`, { multipart: { photos: { name: 'cover.png', mimeType: 'image/png', buffer: PNG } } });
  const [photo] = await upload.json();
  await openList(page, category, 3);
  page.on('dialog', dialog => dialog.accept());
  const deletion = await hold(page, 'DELETE', `/api/photos/${photo.id}`);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await overlay(page).getByRole('button', { name: /^Delete .*cover\.png/ }).click();
  await deletion.sent;
  await close(page);
  await expect(editHeading(page)).toBeVisible();
  await expect(save(overlay(page))).toBeDisabled();
  deletion.release();
  await expect(save(overlay(page))).toBeEnabled();
  await close(page);
  await expect(overlay(page)).toHaveCount(0);
  await expect(row(page, item).locator('.item-thumb img')).toHaveCount(0);
});

test('Back and reload ask before unapplied JSON work is lost, by the rule of its own Close', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  const answers = [];
  const asked = [];
  page.on('dialog', dialog => {
    asked.push(dialog.type());
    return answers.shift() ? dialog.accept() : dialog.dismiss();
  });
  await openList(page, category, 3);
  const json = page.getByRole('dialog', { name: 'Edit item as JSON' });
  const text = json.getByLabel('Item JSON');
  const open = async () => {
    await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
    await (await openItemActions(page)).getByRole('link', { name: 'Edit as JSON' }).click();
    await expect(text).not.toHaveValue('');
  };
  const back = () => page.evaluate(() => history.back());
  const revise = async description => {
    const document = JSON.parse(await text.inputValue());
    document.item = { description };
    await text.fill(JSON.stringify(document));
  };

  // Untouched text has nothing to lose.
  await open();
  await back();
  await expect(overlay(page)).toHaveCount(0);
  expect(asked).toEqual([]);

  // Changed text: Escape, Back, and a reload ask; a refusal keeps it.
  await open();
  await revise('From JSON');
  const revised = await text.inputValue();
  await text.press('Escape');
  await expect.poll(() => asked).toEqual(['confirm']);
  await back();
  await expect.poll(() => asked).toEqual(['confirm', 'confirm']);
  await page.evaluate(() => { window.location.reload(); }).catch(() => {});
  await expect.poll(() => asked).toEqual(['confirm', 'confirm', 'beforeunload']);
  await expect(text).toHaveValue(revised);
  await expect(page).toHaveURL(new RegExp(`/items/${item.id}/edit`));

  // An edited proposal is work too, and an accepted question is asked once.
  await json.getByRole('button', { name: 'Preview changes' }).click();
  const proposal = json.locator('#item-edit-description');
  await proposal.fill('Edited in the review');
  await back();
  await expect.poll(() => asked.length).toBe(4);
  await expect(proposal).toHaveValue('Edited in the review');
  answers.push(true);
  await back();
  await expect(overlay(page)).toHaveCount(0);
  await expect(json).toHaveCount(0);
  expect(asked).toHaveLength(5);

  // Discarded in the dialog: the form below is clean and leaves silently.
  await open();
  await revise('Discarded');
  answers.push(true);
  await text.press('Escape');
  await expect(json).toHaveCount(0);
  await expect(editHeading(page)).toBeVisible();
  await close(page);
  await expect(overlay(page)).toHaveCount(0);
  expect(asked).toHaveLength(6);

  // Applied: the form holds the change, asks once, and is silent after Save.
  await open();
  await revise('Applied');
  await json.getByRole('button', { name: 'Preview changes' }).click();
  await json.getByRole('button', { name: /^Apply/ }).click();
  await expect(json).toHaveCount(0);
  await back();
  await expect.poll(() => asked.length).toBe(7);
  await save(overlay(page)).click();
  await expect(detail(overlay(page), 'Description')).toHaveText('Applied');
  await close(page);
  await expect(overlay(page)).toHaveCount(0);
  expect(asked).toHaveLength(7);
});

test('direct, reloaded, and new-tab addresses are standalone pages with working breadcrumbs', async ({ page, request, context }) => {
  const { category, items: [item] } = await setup(request);
  for (const id of [item.id, item.uuid]) {
    await page.goto(`/items/${id}`);
    await expect(page.getByRole('heading', { level: 1, name: item.name })).toBeVisible();
    await expect(overlay(page)).toHaveCount(0);
    await page.goto(`/items/${id}/edit`);
    await expect(page.getByRole('heading', { level: 1, name: 'Edit item' })).toBeVisible();
    await expect(overlay(page)).toHaveCount(0);
  }
  await openList(page, category, 3);
  const tab = context.waitForEvent('page');
  await row(page, item).getByRole('link', { name: item.name, exact: true }).click({ modifiers: ['ControlOrMeta'] });
  const opened = await tab;
  await expect(opened.getByRole('heading', { level: 1, name: item.name })).toBeVisible();
  await expect(overlay(opened)).toHaveCount(0);
  await opened.close();
  await expect(overlay(page)).toHaveCount(0);

  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await expect(heading(page, item)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: item.name })).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);
  await page.goBack();
  await expect(rows(page)).toHaveCount(3);
});

test('breadcrumbs open a fresh list, and the item behind it is then a standalone page', async ({ page, request }) => {
  const { token, category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  await page.getByLabel('Search', { exact: true }).fill(item.name);
  await expect(rows(page)).toHaveCount(1);
  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await overlay(page).getByRole('link', { name: token }).click();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page.getByLabel('Search', { exact: true })).toHaveValue('');
  await expect(rows(page)).toHaveCount(3);
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: item.name })).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);
});

test('related items stay in the dialog, Back returns to the container, and Close leaves in one step', async ({ page, request }) => {
  const { category, items: [box] } = await setup(request);
  const child = await createItem(request, { name: unique('Inner lens'), category_id: category.id, parent_item_id: box.id });
  await openList(page, category, 4);
  await row(page, box).getByRole('link', { name: box.name, exact: true }).first().click();
  await overlay(page).getByRole('link', { name: child.name }).click();
  await expect(heading(page, child)).toBeVisible();
  await page.goBack();
  await expect(heading(page, box)).toBeVisible();
  await overlay(page).getByRole('link', { name: child.name }).click();
  await expect(heading(page, child)).toBeVisible();
  await overlay(page).getByRole('link', { name: 'Edit', exact: true }).click();
  await expect(editHeading(page)).toBeVisible();
  // A double press must not leave the list as well.
  await overlay(page).getByRole('button', { name: 'Close item' }).dblclick();
  await expect(overlay(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/items\\?categoryId=${category.id}$`));
  await expect(rows(page)).toHaveCount(4);
});

test('nested dialogs own Escape and the focus, and the page stays locked until the item closes', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  const locked = () => page.evaluate(() => getComputedStyle(document.body).overflow);
  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await expect(heading(page, item)).toBeVisible();

  await overlay(page).getByRole('button', { name: 'QR Code' }).click();
  const qr = page.getByRole('dialog', { name: 'QR Code' });
  await expect(qr).toBeVisible();
  await expect(overlay(page)).toHaveAttribute('inert', '');
  for (let press = 0; press < 5; press++) await page.keyboard.press('Tab');
  await expect(qr.locator(':focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(qr).toHaveCount(0);
  await expect(overlay(page).getByRole('button', { name: 'QR Code' })).toBeFocused();
  expect(await locked()).toBe('hidden');

  // The More menu takes Escape before the dialog.
  await openItemActions(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#item-actions-menu')).toHaveCount(0);
  await expect(heading(page, item)).toBeVisible();

  const history = overlay(page).getByRole('link', { name: 'View full history' });
  await history.click();
  const dialog = page.getByRole('dialog', { name: 'Item history' });
  await expect(dialog).toBeVisible();
  await expect(overlay(page)).toHaveAttribute('inert', '');
  const scrolled = await overlay(page).locator('.modal-body').evaluate(node => node.scrollTop);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(history).toBeFocused();
  expect(await overlay(page).locator('.modal-body').evaluate(node => node.scrollTop)).toBe(scrolled);
  expect(await locked()).toBe('hidden');

  await (await openItemActions(page)).getByRole('link', { name: 'Edit as JSON' }).click();
  const json = page.getByRole('dialog', { name: 'Edit item as JSON' });
  await expect(json).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(json).toHaveCount(0);
  await expect(editHeading(page)).toBeVisible();
  await overlay(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(heading(page, item)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay(page)).toHaveCount(0);
  expect(await locked()).not.toBe('hidden');
});

test('a session that ends leads to sign-in without a question, and the item is a standalone page afterwards', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  const asked = answerDialogs(page, []);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: `Edit ${item.name}` }).click();
  await expect(overlay(page).getByLabel('Name *')).toHaveValue(item.name);
  await overlay(page).getByLabel('Description').fill('Lost with the session');
  await page.route(`**/api/items/${item.id}`, route => route.fulfill({ status: 401, json: { error: { code: 'AUTH_REQUIRED', params: {} } } }), { times: 1 });
  await save(overlay(page)).click();
  await expect(page).toHaveURL(/\/login\?redirect=/);
  await expect(overlay(page)).toHaveCount(0);
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe('hidden');
  expect(asked).toEqual([]);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Edit item' })).toBeVisible();
  await expect(overlay(page)).toHaveCount(0);
});

test('printing an item over the list prints the item, not the list', async ({ page, request }) => {
  const { category, items: [item] } = await setup(request);
  await openList(page, category, 3);
  await row(page, item).getByRole('link', { name: item.name, exact: true }).click();
  await expect(detail(overlay(page), 'UUID')).toHaveText(item.uuid);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.page')).toBeHidden();
  await expect(heading(page, item)).toBeVisible();
  // The whole item is laid out on the page instead of scrolling inside the dialog.
  expect(await overlay(page).locator('.modal-body').evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
});

test('a standalone edit form asks before it is left, and Cancel without a page to return to shows the item', async ({ page, request }) => {
  const { items: [item] } = await setup(request);
  const asked = answerDialogs(page, [false, true]);
  await page.goto(`/items/${item.id}/edit`);
  await page.mouse.move(600, 400);
  const name = page.getByLabel('Name *');
  await expect(name).toHaveValue(item.name);
  await name.fill('Unsaved');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => asked.length).toBe(1);
  await expect(name).toHaveValue('Unsaved');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { level: 1, name: item.name })).toBeVisible();
  expect(asked).toHaveLength(2);
});

for (const contextual of [true, false]) {
  test(`phone: Save and Cancel stay visible in the ${contextual ? 'contextual' : 'standalone'} edit form, in Ukrainian and dark mode`, async ({ page, request }) => {
    await page.setViewportSize({ width: 360, height: 560 });
    await page.addInitScript(() => {
      localStorage.setItem('inventory-atlas.locale', 'uk');
      localStorage.setItem('inventory-atlas.theme', 'dark');
    });
    const { category, items: [item] } = await setup(request, 1, Array.from({ length: 8 }, (_, index) => ({ name: `Поле ${index}`, type: 'text' })));
    if (contextual) {
      await page.goto(`/items?categoryId=${category.id}`);
      await row(page, item).getByRole('link', { name: `Редагувати ${item.name}` }).click();
    } else await page.goto(`/items/${item.id}/edit`);
    const scope = contextual ? overlay(page) : page.getByRole('main');
    const button = scope.getByRole('button', { name: 'Зберегти предмет' });
    const cancel = scope.getByRole('button', { name: 'Скасувати', exact: true });
    await expect(scope.locator('#item-name, input[required]').first()).toHaveValue(item.name);
    const footer = scope.locator('.app-item-form-actions');
    const above = async locator => {
      await locator.focus();
      await expect.poll(async () => {
        const [box, edge] = [await locator.boundingBox(), await footer.boundingBox()];
        return box.y >= 0 && box.y + box.height <= edge.y + 1;
      }).toBe(true);
    };
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(cancel).toBeInViewport({ ratio: 1 });
    await above(scope.locator('input[type=file]'));
    await expect(button).toBeInViewport({ ratio: 1 });
    await above(scope.getByLabel('Поле 7', { exact: true }));

    // A keyboard shrinks only the visual viewport; the buttons move above it.
    await page.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => window.innerHeight - 240 });
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => { const box = await button.boundingBox(); return box.y + box.height <= 320; }).toBe(true);
    await above(scope.getByLabel('Поле 4', { exact: true }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

    // A refused value is brought into view with its message.
    await page.route(`**/api/items/${item.id}`, route => (route.request().method() === 'PUT'
      ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR', params: {} } } }) : route.continue()));
    await button.click();
    await expect(scope.getByRole('alert')).toBeInViewport();
  });
}
