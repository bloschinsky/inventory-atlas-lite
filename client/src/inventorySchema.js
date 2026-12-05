import { api } from './api.js';
import { collectInventorySchema } from '../../shared/inventorySchemaExport.js';

// The Inventory Schema Export of the signed-in session (or the demo backend), read fresh on every call.
export const loadInventorySchema = () => collectInventorySchema(path => api(path));

// Saves the text as a UTF-8 JSON file through a temporary object URL.
export function downloadJson(json, fileName) {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.append(link);
  link.click();
  link.remove();
  // Some browsers (iOS Safari) still read the URL after click() returns, so it is released later.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
