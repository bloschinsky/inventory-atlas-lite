import { api } from './api.js';
import { downloadText } from './textExport.js';
import { collectInventorySchema } from '../../shared/inventorySchemaExport.js';

// The Inventory Schema Export of the signed-in session (or the demo backend), read fresh on every call.
export const loadInventorySchema = () => collectInventorySchema(path => api(path));

// Saves the text as a UTF-8 JSON file.
export const downloadJson = (json, fileName) => downloadText(json, fileName, 'application/json;charset=utf-8');
