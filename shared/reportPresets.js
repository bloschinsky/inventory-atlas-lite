/*
  Report presets: named, installation-wide configurations of the Report Generator (never a search,
  a result, or item data), shared by the server that validates them and the interface that edits
  them. The fields are an ordered list of field references: a core key (`core:name`) or the durable
  reference of one custom field (customFieldRef() in shared/reportOptions.js).
*/
export const REPORT_PRESET_LIMITS = Object.freeze({ maxPresets: 100, maxNameLength: 80 });

// Every option a preset stores besides its name and fields, with the value of a new preset.
export const REPORT_PRESET_DEFAULTS = Object.freeze({
  title: '', format: 'txt', layout: 'table', width: 80, header: true, footer: true,
  includeFilters: false, numbering: false, hideEmpty: false, groupByCategory: false
});
export const REPORT_PRESET_OPTIONS = Object.freeze(Object.keys(REPORT_PRESET_DEFAULTS));

// Names are unique without regard to case or to how an accented letter is encoded.
export const presetNameKey = name => name.normalize().toLowerCase();

// The options and field references of a configuration or a preset, in one comparable shape.
export const presetSettings = source => ({
  ...Object.fromEntries(REPORT_PRESET_OPTIONS.map(key => [key, key === 'title' ? source.title.trim() : source[key]])),
  fields: source.fields.map(field => (typeof field === 'string' ? field : field.ref))
});
export const samePresetSettings = (a, b) => JSON.stringify(presetSettings(a)) === JSON.stringify(presetSettings(b));
