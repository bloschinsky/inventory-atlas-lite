import { expect } from '@playwright/test';

// Unique names keep tests independent even though they share one test database.
let counter = 0;
export const unique = prefix => `${prefix} ${Date.now().toString(36)}-${counter++}`;

// Value of the definition list entry shown for a label on the item details page.
export const detail = (page, label) => page.locator(`dt:text-is("${label}") + dd`);

const post = async (request, url, data) => {
  const response = await request.post(url, { data });
  expect(response.ok(), `POST ${url} returned ${response.status()}`).toBeTruthy();
  return response.json();
};

// Setup shortcut for data that is not the behavior under test. It goes through the
// same isolated test API as the browser, so it never touches data/inventory.sqlite.
export async function createCategory(request, name, fields = []) {
  const category = await post(request, '/api/categories', { name });
  for (const field of fields) await post(request, `/api/categories/${category.id}/fields`, field);
  return category;
}

export const createItem = (request, data) => post(request, '/api/items', data);

// Opens the More menu of the Item details actions, where the less frequent actions live, and returns it.
export async function openItemActions(page, name = 'More actions') {
  await page.getByRole('button', { name }).click();
  return page.locator('#item-actions-menu');
}

// The test API key never leaves the isolated test server: every AI call in the suite is intercepted.
export const testApiKey = 'sk-test-suite-key-not-a-real-secret';

/*
  AI visibility is a saved server setting shared by the whole suite, so a spec that depends on it
  states the state it needs instead of inheriting whatever ran before it. The key is saved either
  way, because AI cannot be enabled without one and its absence would change the disabled state.
*/
export async function setAiEnabled(request, enabled) {
  const data = { enabled, provider: 'openai', model: 'gpt-5.6-luna', apiKey: testApiKey };
  const response = await request.put('/api/settings/ai', { data });
  expect(response.ok(), `PUT /api/settings/ai returned ${response.status()}`).toBeTruthy();
  expect((await response.json()).enabled, 'the saved AI state did not match the requested one').toBe(enabled);
}

/*
  The Hierarchy loads its groups one bounded page at a time, and the suite's shared database holds
  many locations and categories, so a test's own group may be on a later page. Loads the next group
  page (the last Show more of the tree or graph) until the group's toggle is shown. `scope` is the
  page or the graph region.
*/
export async function revealHierarchyGroup(scope, name) {
  const toggle = scope.getByRole('button', { name: new RegExp(`^(Expand|Collapse) ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) });
  await expect(scope.locator('.hierarchy-row, .hierarchy-node').first()).toBeVisible();
  await expect(async () => {
    if (await toggle.count()) return;
    await scope.getByRole('button', { name: /^Show (1|\d+) more/ }).last().click({ timeout: 2000 });
    await expect(toggle).toHaveCount(1, { timeout: 2000 });
  }).toPass();
}
