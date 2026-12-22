import { api, jsonOptions } from './api.js';

/*
  The report presets of the installation. Saving or deleting one changes no inventory data, so an
  open report and the cached inventory stay as they are.
*/
export const listReportPresets = () => api('/api/report-presets');

// Creates a preset, or replaces the one named by `id` when `revision` is still its latest.
export const saveReportPreset = ({ id, ...body }) => api(
  id ? `/api/report-presets/${encodeURIComponent(id)}` : '/api/report-presets', { ...jsonOptions(id ? 'PUT' : 'POST', body), keepsData: true }
);
export const deleteReportPreset = ({ id, revision }) => api(
  `/api/report-presets/${encodeURIComponent(id)}?revision=${revision}`, { method: 'DELETE', keepsData: true }
);
