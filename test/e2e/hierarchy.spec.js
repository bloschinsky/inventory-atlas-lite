import { expect, test } from './fixtures.js';
import { createCategory, createItem, revealHierarchyGroup, unique } from './helpers.js';

const phone = { width: 390, height: 844 };

// A chain of items, each stored inside the previous one; the first goes inside `parent` or the top level.
async function createChain(request, categoryId, prefixes, parent = null) {
  const chain = [];
  for (const prefix of prefixes) {
    chain.push(await createItem(request, { name: unique(prefix), category_id: categoryId, parent_item_id: (chain.at(-1) ?? parent)?.id ?? null }));
  }
  return chain;
}

// Tree interactions only ever read; any other API method would be a write from a read-only view.
const recordWrites = page => {
  const writes = [];
  page.on('request', request => {
    if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`);
  });
  return writes;
};

// The virtual Uncontained items group of one location, by the name its toggle is announced with.
const groupName = location => `Uncontained items — ${location}`;
const rowOf = (page, name) => page.getByRole('listitem').filter({ has: page.getByRole('link', { name, exact: true }) });

test('groups the tree by location and opens a nested item', async ({ page, request }) => {
  const category = await createCategory(request, unique('Shelving'));
  const location = unique('Tree Home');
  const box = await createItem(request, { name: unique('Box'), category_id: category.id, location });
  const [bag, camera] = await createChain(request, category.id, ['Camera Bag', 'Camera'], box);
  // Another spelling of the same location joins the same Location node; a tie is named by code-point order.
  const loose = await createItem(request, { name: unique('Coffee mug'), category_id: category.id, location: location.toUpperCase() });
  const shown = [location, location.toUpperCase()].sort()[0];
  const writes = recordWrites(page);

  await page.goto('/dashboard');
  await page.getByRole('link', { name: 'Hierarchy' }).click();
  await expect(page).toHaveURL('/hierarchy');
  await page.mouse.move(600, 400);
  await expect(page.getByRole('heading', { name: 'Hierarchy', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Inventory' })).toBeVisible();
  await revealHierarchyGroup(page, shown);

  // The location is a virtual row that counts every item of its branches; its contents appear once it is expanded.
  const locationRow = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Expand ${shown}`, exact: true }) });
  await expect(locationRow).toContainText('4 items');
  await expect(locationRow.getByRole('link')).toHaveCount(0);
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Expand Uncontained items', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: `Expand ${shown}`, exact: true }).click();
  await expect(page.getByRole('button', { name: `Collapse ${shown}`, exact: true })).toHaveAttribute('aria-expanded', 'true');

  // A top-level container is a branch of its location.
  await expect(page.getByRole('link', { name: bag.name, exact: true })).toBeHidden();
  await page.getByRole('button', { name: `Expand ${box.name}` }).click();
  await expect(page.getByRole('button', { name: `Collapse ${box.name}` })).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: `Expand ${bag.name}` }).click();
  await expect(page.getByRole('link', { name: camera.name, exact: true })).toBeVisible();
  await expect(rowOf(page, camera.name)).toContainText(location);

  // A top-level leaf waits in its own location's Uncontained items group.
  await expect(page.getByRole('link', { name: loose.name, exact: true })).toBeHidden();
  await page.getByRole('button', { name: `Expand ${groupName(shown)}`, exact: true }).click();
  await expect(rowOf(page, loose.name)).toContainText(loose.location);

  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(page.getByRole('link', { name: camera.name, exact: true })).toBeHidden();
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeHidden();
  /*
    Expand all opens the locations and their groups as well as the containers. The suite's shared
    database is larger than one Expand all opens, so it runs on this location, found by its name.
  */
  await page.getByLabel('Search hierarchy').fill(shown);
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(page.getByRole('button', { name: `Collapse ${shown}`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: loose.name, exact: true })).toBeVisible();
  await page.getByRole('link', { name: camera.name, exact: true }).click();
  await expect(page).toHaveURL(`/items/${camera.id}`);
  await expect(page.getByRole('heading', { name: camera.name })).toBeVisible();
  expect(writes).toEqual([]);
});

test('search reveals every match with its location and full container path', async ({ page, request }) => {
  const category = await createCategory(request, unique('Archive'));
  const location = unique('KP Garage');
  const box = await createItem(request, { name: unique('Crate'), category_id: category.id, location });
  // A nested saved location never moves the item out of its container's location.
  const bag = await createItem(request, { name: unique('Lens Bag'), category_id: category.id, parent_item_id: box.id, location: unique('Office') });
  const [lens] = await createChain(request, category.id, ['Nikkor lens'], bag);
  const sibling = await createItem(request, { name: unique('Tapes'), category_id: category.id, parent_item_id: box.id });
  const nowhere = await createItem(request, { name: unique('Unknown adapter'), category_id: category.id });

  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  await page.getByLabel('Search hierarchy').fill(lens.name.toUpperCase());

  // The match is shown inside its expanded location and ancestors, with the location inherited from the crate.
  await expect(page.getByRole('button', { name: `Collapse ${location}`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: bag.name, exact: true })).toBeVisible();
  await expect(rowOf(page, lens.name)).toContainText(location);
  await expect(page.getByRole('link', { name: sibling.name, exact: true })).toBeHidden();
  await expect(page.getByRole('button', { name: /^(Expand|Collapse) No location$/ })).toHaveCount(0);

  // A matching location name reveals that location's branches, collapsed and highlighted.
  await page.getByLabel('Search hierarchy').fill(location.toLowerCase());
  await expect(page.locator('.hierarchy-row-location .hierarchy-match')).toHaveText(location);
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: bag.name, exact: true })).toBeHidden();

  // An item without a location is found under No location and its Uncontained items group.
  await page.getByLabel('Search hierarchy').fill(nowhere.name);
  await expect(page.getByRole('button', { name: 'Collapse No location', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Collapse ${groupName('No location')}`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: nowhere.name, exact: true })).toBeVisible();

  await page.getByLabel('Search hierarchy').fill(unique('No such item'));
  await expect(page.getByText('No matching items')).toBeVisible();

  // Clearing the search returns to the collapsed browsing state.
  await page.getByLabel('Search hierarchy').fill('');
  await revealHierarchyGroup(page, location);
  await expect(page.getByRole('button', { name: `Expand ${location}`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeHidden();
  await expect(page.getByRole('link', { name: lens.name, exact: true })).toBeHidden();
});

test('the graph view groups by location, expands branches, highlights a search, and opens a nested item', async ({ page, request }) => {
  const category = await createCategory(request, unique('Graph shelf'));
  const location = unique('Graph Home');
  const box = await createItem(request, { name: unique('Graph Box'), category_id: category.id, location });
  const [bag, camera] = await createChain(request, category.id, ['Graph Bag', 'Graph Camera'], box);
  const lens = await createItem(request, { name: unique('Graph Lens'), category_id: category.id, parent_item_id: bag.id });
  const loose = await createItem(request, { name: unique('Graph Mug'), category_id: category.id, location });
  const writes = recordWrites(page);

  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  await expect(page.getByRole('radio', { name: 'Tree' })).toBeChecked();
  await page.getByText('Graph', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy?view=graph');
  const graph = page.getByRole('region', { name: 'Storage graph' });
  await expect(graph).toBeVisible();
  await revealHierarchyGroup(graph, location);

  // The virtual root and the collapsed location are nodes; the location counts all five items.
  await expect(graph.getByText('Inventory', { exact: true })).toBeVisible();
  await expect(graph.locator('.hierarchy-node-location').filter({ hasText: location })).toContainText('5 items');
  await expect(graph.getByRole('link', { name: box.name, exact: true })).toHaveCount(0);
  await graph.getByRole('button', { name: `Expand ${location}`, exact: true }).click();
  await expect(graph.getByRole('link', { name: box.name, exact: true })).toBeVisible();
  await expect(graph.getByRole('button', { name: `Expand ${groupName(location)}`, exact: true })).toBeVisible();
  await expect(graph.getByRole('link', { name: loose.name, exact: true })).toHaveCount(0);
  await expect(graph.getByRole('link', { name: bag.name, exact: true })).toHaveCount(0);

  // Expanding draws the contents; collapsing removes them from the graph, and expanding restores them.
  await graph.getByRole('button', { name: `Expand ${box.name}` }).click();
  await graph.getByRole('button', { name: `Expand ${bag.name}` }).click();
  await expect(graph.getByRole('link', { name: camera.name, exact: true })).toBeVisible();
  await expect(graph.getByRole('link', { name: lens.name, exact: true })).toBeVisible();
  await graph.getByRole('button', { name: `Collapse ${box.name}` }).click();
  await expect(graph.getByRole('link', { name: bag.name, exact: true })).toHaveCount(0);
  await expect(graph.getByRole('link', { name: camera.name, exact: true })).toHaveCount(0);
  await graph.getByRole('button', { name: `Expand ${box.name}` }).click();
  await expect(graph.getByRole('link', { name: camera.name, exact: true })).toBeVisible();
  await graph.getByRole('button', { name: `Expand ${groupName(location)}`, exact: true }).click();
  await expect(graph.getByRole('link', { name: loose.name, exact: true })).toBeVisible();

  // The opened location and branches are the same in the Tree.
  await page.getByText('Tree', { exact: true }).click();
  await expect(page.getByRole('button', { name: `Collapse ${location}`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: camera.name, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: loose.name, exact: true })).toBeVisible();
  await page.getByText('Graph', { exact: true }).click();

  // A search reveals the nested match inside its location and path and highlights only it.
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(graph.getByRole('link', { name: box.name, exact: true })).toHaveCount(0);
  await page.getByLabel('Search hierarchy').fill(lens.name);
  await expect(graph.getByRole('button', { name: `Collapse ${location}`, exact: true })).toBeVisible();
  await expect(graph.getByRole('link', { name: bag.name, exact: true })).toBeVisible();
  await expect(graph.getByRole('link', { name: camera.name, exact: true })).toHaveCount(0);
  await expect(graph.locator('.hierarchy-node-match')).toHaveCount(1);
  await expect(graph.locator('.hierarchy-node-match')).toContainText(lens.name);

  // The view controls work, and switching to the tree keeps the same opened path.
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Fit to view' }).click();
  await page.getByText('Tree', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy');
  await expect(rowOf(page, lens.name)).toBeVisible();
  await page.getByText('Graph', { exact: true }).click();

  await graph.getByRole('link', { name: lens.name, exact: true }).click();
  await expect(page).toHaveURL(`/items/${lens.id}`);
  await expect(page.getByRole('heading', { name: lens.name })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('radio', { name: 'Graph' })).toBeChecked();
  expect(writes).toEqual([]);
});

test('a graph node is selected by a click and opens the item on a double-click', async ({ page, request }) => {
  const category = await createCategory(request, unique('Graph dbl'));
  const location = unique('Double shelf');
  const box = await createItem(request, { name: unique('Double Box'), category_id: category.id, location });
  await createChain(request, category.id, ['Double Inner'], box);

  await page.goto('/hierarchy?view=graph');
  await page.mouse.move(600, 400);
  await revealHierarchyGroup(page.getByRole('region', { name: 'Storage graph' }), location);
  // A location node is not an item, so double-clicking it opens nothing.
  const locationNode = page.locator('.vue-flow__node').filter({ has: page.locator('.hierarchy-node-location', { hasText: location }) });
  await locationNode.locator('.meta-text').dblclick();
  await expect(page).toHaveURL('/hierarchy?view=graph');
  await page.getByRole('button', { name: `Expand ${location}`, exact: true }).click();
  const node = page.locator('.vue-flow__node').filter({ has: page.getByRole('link', { name: box.name, exact: true }) });
  await node.locator('.meta-text').click();
  await expect(node).toHaveClass(/selected/);
  await node.locator('.meta-text').dblclick();
  await expect(page).toHaveURL(`/items/${box.id}`);
});

test('groups by category in the tree and the graph and keeps the location grouping intact', async ({ page, request }) => {
  const containers = await createCategory(request, unique('Crates'));
  const photography = await createCategory(request, unique('Photography'));
  const location = unique('Category Garage');
  // Box [Crates] > Camera [Photography] > Lens [Photography]: the box stays out of Photography.
  const box = await createItem(request, { name: unique('Category Box'), category_id: containers.id, location });
  const [camera, lens] = await createChain(request, photography.id, ['Category Camera', 'Category Lens'], box);
  const writes = recordWrites(page);

  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  await expect(page.getByLabel('Group by')).toHaveValue('location');
  await page.getByLabel('Group by').selectOption('category');
  await expect(page).toHaveURL('/hierarchy?group=category');
  await expect(page.getByRole('radio', { name: 'Tree' })).toBeChecked();
  await revealHierarchyGroup(page, photography.name);
  await revealHierarchyGroup(page, containers.name);

  // A category is a virtual row counting its items; the cross-category box is not one of them.
  const categoryRow = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Expand ${photography.name}`, exact: true }) });
  await expect(categoryRow).toContainText('2 items');
  await expect(categoryRow.getByRole('link')).toHaveCount(0);
  await page.getByRole('button', { name: `Expand ${photography.name}`, exact: true }).click();
  await expect(rowOf(page, camera.name)).toContainText(`${location} · Stored inside: ${box.name}`);
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeHidden();
  await expect(page.getByRole('link', { name: lens.name, exact: true })).toBeHidden();
  await page.getByRole('button', { name: `Expand ${camera.name}` }).click();
  await expect(page.getByRole('link', { name: lens.name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand Uncontained items', exact: true })).toHaveCount(0);

  // The box is only under its own category.
  await page.getByRole('button', { name: `Expand ${containers.name}`, exact: true }).click();
  await expect(page.getByRole('link', { name: box.name, exact: true })).toHaveCount(1);
  await expect(rowOf(page, box.name)).not.toContainText('item');

  // Back from an item returns to the category grouping.
  await page.getByRole('link', { name: lens.name, exact: true }).click();
  await expect(page).toHaveURL(`/items/${lens.id}`);
  await page.goBack();
  await expect(page).toHaveURL('/hierarchy?group=category');
  await expect(page.getByLabel('Group by')).toHaveValue('category');

  // The graph draws the same category projection.
  await page.mouse.move(600, 400);
  await page.getByText('Graph', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy?group=category&view=graph');
  const graph = page.getByRole('region', { name: 'Category graph' });
  await expect(graph.locator('.hierarchy-node-category').filter({ hasText: photography.name })).toContainText('2 items');
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(graph.getByRole('link', { name: camera.name, exact: true })).toHaveCount(0);
  await page.getByLabel('Search hierarchy').fill(lens.name);
  await expect(graph.getByRole('link', { name: camera.name, exact: true })).toBeVisible();
  await expect(graph.getByRole('link', { name: box.name, exact: true })).toHaveCount(0);
  await expect(graph.locator('.hierarchy-node-match')).toHaveCount(1);
  await expect(graph.locator('.hierarchy-node-match')).toContainText(lens.name);

  // Location still shows the physical path, with the box as the lens's ancestor.
  await page.getByLabel('Group by').selectOption('location');
  await expect(page).toHaveURL('/hierarchy?view=graph');
  await expect(page.getByRole('region', { name: 'Storage graph' }).getByRole('link', { name: box.name, exact: true })).toBeVisible();
  await page.getByText('Tree', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy');
  for (const item of [box, camera, lens]) await expect(page.getByRole('link', { name: item.name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Collapse ${location}`, exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('a large branch shows one page at a time and a search says how many matches it has shown', async ({ page, request }) => {
  const category = await createCategory(request, unique('Paged'));
  const location = unique('Paged Hall');
  const crate = await createItem(request, { name: unique('Paged Crate'), category_id: category.id, location });
  const token = unique('pagedpart');
  for (let index = 0; index < 55; index++) {
    await createItem(request, { name: `${token} ${String(index).padStart(2, '0')}`, category_id: category.id, parent_item_id: crate.id });
  }
  const requests = [];
  page.on('request', entry => { if (entry.url().includes('/api/items/hierarchy')) requests.push(new URL(entry.url()).pathname); });
  const writes = recordWrites(page);

  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  await revealHierarchyGroup(page, location);
  await page.getByRole('button', { name: `Expand ${location}`, exact: true }).click();
  await page.getByRole('button', { name: `Expand ${crate.name}` }).click();
  // The first 50 contents are shown with a Show more row for the other five.
  await expect(page.getByRole('link', { name: `${token} 49`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: `${token} 50`, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show 5 more of 5' }).click();
  await expect(page.getByRole('link', { name: `${token} 54`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show 5 more of 5' })).toHaveCount(0);

  // A server search shows a page of matches, says so, and loads the rest on request.
  await page.getByLabel('Search hierarchy').fill(token);
  await expect(page.getByText('Showing 50 of 55 matches')).toBeVisible();
  await expect(page.locator('.hierarchy-match')).toHaveCount(50);
  await page.getByRole('button', { name: 'Load more matches' }).click();
  await expect(page.getByText('55 matches', { exact: true })).toBeVisible();
  await expect(page.locator('.hierarchy-match')).toHaveCount(55);

  // The page never asks for the whole-inventory endpoint.
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.filter(path => path === '/api/items/hierarchy')).toEqual([]);
  expect(writes).toEqual([]);
});

test('Expand all in the graph stops within the node limit and says so', async ({ page, request }) => {
  const category = await createCategory(request, unique('Budget'));
  const location = unique('Budget Barn');
  const crates = [];
  for (let crate = 0; crate < 3; crate++) crates.push(await createItem(request, { name: unique(`Budget Crate ${crate}`), category_id: category.id, location }));
  for (const crate of crates) {
    for (let index = 0; index < 170; index++) await createItem(request, { name: unique('Budget part'), category_id: category.id, parent_item_id: crate.id });
  }

  await page.goto('/hierarchy?view=graph');
  await page.mouse.move(600, 400);
  await page.getByLabel('Search hierarchy').fill(location);
  const graph = page.getByRole('region', { name: 'Storage graph' });
  await expect(graph.getByRole('link', { name: crates[0].name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Expand all' }).click();
  // Each step redraws a graph of hundreds of nodes, so the whole run takes a while on a slow machine.
  await expect(page.locator('.hierarchy-partial')).toContainText('500', { timeout: 60000 });
  // The graph keeps what it drew and stays within the limit.
  await expect(graph.getByRole('link', { name: crates[0].name, exact: true })).toBeVisible();
  expect(await graph.locator('.vue-flow__node').count()).toBeLessThanOrEqual(500);
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await expect(page.locator('.hierarchy-partial')).toHaveCount(0);
});

test('a search result is only shown for its own grouping and lifecycle view, and a failed replacement offers Retry', async ({ page, request }) => {
  const category = await createCategory(request, unique('Scoped'));
  const token = unique('scopedlamp');
  await createItem(request, { name: `${token} one`, category_id: category.id, location: unique('Scoped Hall') });
  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  await page.getByLabel('Search hierarchy').fill(token);
  await expect(page.locator('.hierarchy-match')).toHaveCount(1);

  // The search of the new grouping answers late: the old result is gone at once, never shown under it.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/items/hierarchy/search?**', async route => { await gate; await route.continue(); });
  await page.getByLabel('Group by').selectOption('category');
  await expect(page).toHaveURL(/group=category/);
  await expect(page.locator('.hierarchy-match')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load more matches' })).toHaveCount(0);
  release();
  await expect(page.locator('.hierarchy-match')).toHaveCount(1);
  await expect(page.getByRole('button', { name: `Collapse ${category.name}`, exact: true })).toBeVisible();
  await page.unroute('**/api/items/hierarchy/search?**');

  // A failed search of another lifecycle view shows an error with Retry instead of the old matches.
  let fail = true;
  await page.route('**/api/items/hierarchy/search?**', route => (fail ? route.fulfill({ status: 503, body: '' }) : route.continue()));
  await page.locator('label[for="hierarchy-lifecycle-all"]').click();
  const failed = page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Retry' }) });
  await expect(failed).toBeVisible();
  await expect(page.locator('.hierarchy-match')).toHaveCount(0);
  fail = false;
  await failed.getByRole('button', { name: 'Retry' }).click();
  await expect(page.locator('.hierarchy-match')).toHaveCount(1);
});

test('a failed further page of groups keeps the groups shown and offers Retry', async ({ page, request }) => {
  const category = await createCategory(request, unique('Many rooms'));
  // More groups than one page, whatever else the shared database holds.
  for (let index = 0; index < 51; index++) await createItem(request, { name: unique('Room item'), category_id: category.id, location: unique('Room') });
  let fail = true;
  await page.route(/\/api\/items\/hierarchy\/groups\?.*offset=50/, route => (fail ? route.fulfill({ status: 503, body: '' }) : route.continue()));
  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  const tree = page.locator('[data-tour="hierarchy-tree"]');
  const groups = page.getByRole('button', { name: /^Expand (?!all$)/ });
  await expect(groups).toHaveCount(50);
  await page.getByRole('button', { name: /^Show \d+ more of \d+$/ }).click();
  // The first page stays, and the failed one ends the list with Retry.
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(groups).toHaveCount(50);
  fail = false;
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  // Retry first shows a loading row, then the next page arrives.
  await expect.poll(() => groups.count()).toBeGreaterThan(50);
  await expect(tree).toBeVisible();
});

/*
  Box [Crates] > Camera [Photography] > Lens [Photography], and Camera > Bag [Crates] > Filter
  [Photography] in one location; a Tripod [Photography] in another: Photography spreads across two
  locations, the Garage holds two categories, and the bag sits between two photography items.
*/
async function createPairFixture(request) {
  const crates = await createCategory(request, unique('Pair Crates'));
  const photo = await createCategory(request, unique('Pair Photo'));
  const garage = unique('Pair Garage');
  const attic = unique('Pair Attic');
  const box = await createItem(request, { name: unique('Pair Box'), category_id: crates.id, location: garage });
  const [camera, lens] = await createChain(request, photo.id, ['Pair Camera', 'Pair Lens'], box);
  const bag = await createItem(request, { name: unique('Pair Bag'), category_id: crates.id, parent_item_id: camera.id });
  const filter = await createItem(request, { name: unique('Pair Filter'), category_id: photo.id, parent_item_id: bag.id });
  const tripod = await createItem(request, { name: unique('Pair Tripod'), category_id: photo.id, location: attic });
  return { crates, photo, garage, attic, box, camera, lens, bag, filter, tripod };
}

test('groups by location then category, and by category then location, in the tree and the graph', async ({ page, request }) => {
  const { crates, photo, garage, attic, box, camera, lens, bag, filter, tripod } = await createPairFixture(request);
  const writes = recordWrites(page);

  await page.goto('/hierarchy');
  await page.mouse.move(600, 400);
  const groupBy = page.getByLabel('Group by');
  await expect(groupBy.getByRole('option')).toHaveText(['Location', 'Category', 'Location → Category', 'Category → Location']);
  await groupBy.selectOption('location-category');
  await expect(page).toHaveURL('/hierarchy?group=location-category');
  await revealHierarchyGroup(page, garage);
  await page.getByRole('button', { name: `Expand ${garage}`, exact: true }).click();

  // The location's categories are nested groups, named with their location, each counting its own items.
  const photoInGarage = `${photo.name} — ${garage}`;
  const photoRow = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Expand ${photoInGarage}`, exact: true }) });
  await expect(photoRow).toHaveClass(/hierarchy-row-category/);
  await expect(photoRow).toContainText('3 items');
  await expect(page.getByRole('listitem').filter({ has: page.getByRole('button', { name: `Expand ${crates.name} — ${garage}`, exact: true }) }))
    .toContainText('2 items');
  await page.getByRole('button', { name: `Expand ${photoInGarage}`, exact: true }).click();
  // Same-category nesting stays; across the bag of another category the filter is a root with its container as metadata.
  await expect(rowOf(page, camera.name)).toContainText(`${garage} · Stored inside: ${box.name}`);
  await expect(rowOf(page, filter.name)).toContainText(`Stored inside: ${bag.name}`);
  await expect(page.getByRole('link', { name: lens.name, exact: true })).toBeHidden();
  await page.getByRole('button', { name: `Expand ${camera.name}` }).click();
  await expect(page.getByRole('link', { name: lens.name, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: box.name, exact: true })).toBeHidden();
  await expect(page.getByRole('link', { name: tripod.name, exact: true })).toBeHidden();

  // The graph draws the same rows with the same opened branches: a location node, then its category nodes in purple.
  await page.mouse.move(600, 400);
  await page.getByText('Graph', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy?group=location-category&view=graph');
  const graph = page.getByRole('region', { name: 'Location and category graph' });
  await expect(graph.locator('.hierarchy-node-category').filter({ hasText: photo.name })).toContainText('3 items');
  await expect(graph.getByRole('link', { name: lens.name, exact: true })).toBeVisible();

  // An item opens from a graph node, and Back returns to the grouping and the view. A search narrows the
  // graph to the match's path and focuses it, so the node is drawn at full size whatever else the
  // shared test database holds.
  await page.getByLabel('Search hierarchy').fill(lens.name);
  await expect(graph.locator('.hierarchy-node-match')).toHaveCount(1);
  await expect(graph.locator('.hierarchy-node-match')).toContainText(lens.name);
  await expect(graph.getByRole('link', { name: tripod.name, exact: true })).toHaveCount(0);
  await graph.getByRole('link', { name: lens.name, exact: true }).click();
  await expect(page).toHaveURL(`/items/${lens.id}`);
  await expect(page.getByRole('heading', { name: lens.name })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL('/hierarchy?group=location-category&view=graph');
  await expect(groupBy).toHaveValue('location-category');
  await expect(page.getByRole('radio', { name: 'Graph' })).toBeChecked();
  await expect(graph).toBeVisible();

  // Category → Location: the category spreads over both locations, each a nested location group.
  await groupBy.selectOption('category-location');
  await expect(page).toHaveURL('/hierarchy?group=category-location&view=graph');
  await page.getByText('Tree', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy?group=category-location');
  await revealHierarchyGroup(page, photo.name);
  await page.getByRole('button', { name: `Expand ${photo.name}`, exact: true }).click();
  await page.getByRole('button', { name: `Expand ${attic} — ${photo.name}`, exact: true }).click();
  await expect(page.getByRole('link', { name: tripod.name, exact: true })).toBeVisible();
  await page.getByText('Graph', { exact: true }).click();
  const reversed = page.getByRole('region', { name: 'Category and location graph' });
  await expect(reversed.locator('.hierarchy-node-location').filter({ hasText: attic })).toContainText('1 item');
  await expect(reversed.locator('.hierarchy-node-location').filter({ hasText: garage })).toContainText('3 items');
  await expect(reversed.getByRole('link', { name: tripod.name, exact: true })).toBeVisible();
  await page.getByText('Tree', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy?group=category-location');

  // A search shows the match through both virtual levels and its same-category path, nothing else.
  await page.getByLabel('Search hierarchy').fill(lens.name);
  await expect(page.locator('.hierarchy-match')).toHaveText(lens.name);
  for (const name of [camera.name, lens.name]) await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Collapse ${garage} — ${photo.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: box.name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: tripod.name, exact: true })).toHaveCount(0);
  // Clearing it returns to the branches opened before.
  await page.getByLabel('Search hierarchy').fill('');
  await expect(page.getByRole('link', { name: tripod.name, exact: true })).toBeVisible();

  // The original groupings are unchanged, and each keeps its own opened branches.
  await groupBy.selectOption('location');
  await expect(page).toHaveURL('/hierarchy');
  await expect(page.getByRole('button', { name: 'Expand Uncontained items', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: tripod.name, exact: true })).toHaveCount(0);
  await groupBy.selectOption('category-location');
  await expect(page.getByRole('link', { name: tripod.name, exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('the two-level groupings follow the lifecycle view', async ({ page, request }) => {
  const { photo, garage, attic, box, camera, lens } = await createPairFixture(request);
  // Retiring the box retires everything inside it; the tripod in the attic stays active.
  const retired = await request.patch(`/api/items/${box.id}/lifecycle`, { data: { status: 'retired', reason: 'sold', include_contents: true } });
  expect(retired.ok()).toBeTruthy();

  await page.goto('/hierarchy?group=category-location&lifecycle=retired');
  await page.mouse.move(600, 400);
  await revealHierarchyGroup(page, photo.name);
  await page.getByRole('button', { name: `Expand ${photo.name}`, exact: true }).click();
  await page.getByRole('button', { name: `Expand ${garage} — ${photo.name}`, exact: true }).click();
  await expect(rowOf(page, camera.name)).toContainText('Retired');
  await page.getByRole('button', { name: `Expand ${camera.name}` }).click();
  await expect(page.getByRole('link', { name: lens.name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Expand ${attic} — ${photo.name}`, exact: true })).toHaveCount(0);
  // The active view keeps only the attic under the category, which stays open: the grouping keeps its opened branches.
  await page.getByText('Active', { exact: true }).click();
  await expect(page).toHaveURL('/hierarchy?group=category-location');
  await revealHierarchyGroup(page, photo.name);
  await expect(page.getByRole('button', { name: `Collapse ${photo.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Expand ${attic} — ${photo.name}`, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Expand ${garage} — ${photo.name}`, exact: true })).toHaveCount(0);
});

test('an unknown grouping or view in the address falls back to Location and Tree', async ({ page, request }) => {
  const category = await createCategory(request, unique('Fallback'));
  await createItem(request, { name: unique('Fallback item'), category_id: category.id });
  await page.goto('/hierarchy?group=tags&view=3d');
  await expect(page.getByLabel('Group by')).toHaveValue('location');
  await expect(page.getByRole('radio', { name: 'Tree' })).toBeChecked();
});

test.describe('narrow screens', () => {
  test.use({ viewport: phone });

  test('a deeply nested path stays readable without sideways scrolling', async ({ page, request }) => {
    const category = await createCategory(request, unique('Deep'));
    const chain = await createChain(request, category.id, Array.from({ length: 10 }, (_, index) => `Level ${index} with a long container name`));
    const deepest = chain.at(-1);

    await page.goto('/hierarchy');
    await page.getByLabel('Search hierarchy').fill(deepest.name);
    for (const item of chain) await expect(page.getByRole('link', { name: item.name, exact: true })).toBeVisible();
    const width = await page.locator('body').evaluate(body => body.ownerDocument.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(phone.width);

    await page.getByRole('link', { name: deepest.name, exact: true }).click();
    await expect(page.getByRole('heading', { name: deepest.name })).toBeVisible();
  });

  test('the Group by dropdown and a two-level search stay usable on a phone', async ({ page, request }) => {
    const { photo, garage, filter } = await createPairFixture(request);
    await page.goto('/hierarchy?group=location-category');
    await expect(page.getByLabel('Group by')).toBeVisible();
    await page.getByLabel('Search hierarchy').fill(filter.name);
    await expect(page.getByRole('link', { name: filter.name, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: `Collapse ${photo.name} — ${garage}`, exact: true })).toBeVisible();
    const width = await page.locator('body').evaluate(body => body.ownerDocument.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(phone.width);
    await page.getByText('Graph', { exact: true }).click();
    const graph = page.getByRole('region', { name: 'Location and category graph' });
    await expect(graph.getByRole('link', { name: filter.name, exact: true })).toBeVisible();
    expect(await page.locator('body').evaluate(body => body.ownerDocument.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
  });

  test('the graph stays usable on a phone without sideways page scrolling', async ({ page, request }) => {
    const category = await createCategory(request, unique('Phone graph'));
    const chain = await createChain(request, category.id, ['Phone Box', 'Phone Bag', 'Phone Camera']);

    await page.goto('/hierarchy?view=graph');
    await page.getByLabel('Search hierarchy').fill(chain.at(-1).name);
    const graph = page.getByRole('region', { name: 'Storage graph' });
    await expect(graph.getByRole('link', { name: chain.at(-1).name, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Fit to view' })).toBeVisible();
    const width = await page.locator('body').evaluate(body => body.ownerDocument.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(phone.width);
  });
});
