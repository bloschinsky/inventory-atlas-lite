import { httpError } from '../httpError.js';
import { NAME_FIELD, REPORT_CORE_FIELDS, REPORT_LIMITS, customFieldKey, customFieldRef } from '../../../shared/reportOptions.js';
import { REPORT_PRESET_DEFAULTS, REPORT_PRESET_LIMITS, REPORT_PRESET_OPTIONS, presetNameKey } from '../../../shared/reportPresets.js';
import { singleLine } from '../reports/textLayout.js';
import { readReportOptions } from './reportService.js';

export const REPORT_PRESETS_VERSION = 1;
export const emptyReportPresets = () => ({ version: REPORT_PRESETS_VERSION, presets: [] });

const CORE_KEYS = new Set(REPORT_CORE_FIELDS.map(field => field.key));
const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isStoredPreset = preset => isPlainObject(preset) && typeof preset.id === 'string' && typeof preset.name === 'string'
  && Number.isInteger(preset.revision) && Array.isArray(preset.fields) && preset.fields.every(field => typeof field?.ref === 'string');

/*
  The saved presets of the Report Generator. They belong to the installation, not to the open
  inventory, an account, or a browser, so they live in one versioned document of their own (`store`:
  report-presets.json in DATA_DIR, or memory in the public demo) that no inventory backup, restore, or
  reset touches.

  A custom field is stored by its durable reference with its name, type, and category as last seen.
  The reference names one field of one database, so after a restore, a reset, or a switch it either
  finds that very field, under its current name, or is reported as missing; it never lands on another
  field that happens to have the same number or name. A missing field stays in its preset until
  someone removes it.
*/
export class ReportPresetService {
  constructor({ store, customFieldRepository, categoryRepository, databaseMetadataRepository, clock = () => new Date() }) {
    this.store = store;
    this.fields = customFieldRepository;
    this.categories = categoryRepository;
    this.metadata = databaseMetadataRepository;
    this.clock = clock;
  }

  // A document that is damaged or from a newer release is refused, so a write can never replace it.
  #read() {
    let document;
    try {
      document = this.store.read();
    } catch (error) {
      console.error('[report-presets] the saved presets could not be read', error);
      throw httpError(500, 'REPORT_PRESETS_UNREADABLE');
    }
    if (document.version !== REPORT_PRESETS_VERSION || !Array.isArray(document.presets) || !document.presets.every(isStoredPreset)) {
      throw httpError(500, 'REPORT_PRESETS_UNREADABLE');
    }
    return document;
  }

  // Every custom field of the open database, by reference.
  #liveFields() {
    const databaseId = this.metadata.get().database_uuid;
    const names = new Map(this.categories.listNames().map(category => [category.id, category.name]));
    return new Map(this.fields.listAll().map(field => {
      const ref = customFieldRef(databaseId, field);
      return [ref, { ref, key: customFieldKey(field.id), name: field.name, type: field.type, categoryId: field.category_id, categoryName: names.get(field.category_id) }];
    }));
  }

  #present(preset, live) {
    const options = Object.fromEntries(REPORT_PRESET_OPTIONS.map(key => {
      // A value this release does not know reads as the default instead of hiding the preset.
      try { return [key, readReportOptions({ [key]: preset[key] })[key]]; } catch { return [key, REPORT_PRESET_DEFAULTS[key]]; }
    }));
    return {
      id: preset.id,
      name: preset.name,
      ...options,
      fields: preset.fields.map(field => {
        if (CORE_KEYS.has(field.ref)) return { ref: field.ref, available: true };
        const current = live.get(field.ref);
        const { name = field.ref, type = null, categoryName = null } = current ?? field;
        return { ref: field.ref, available: Boolean(current), name, type, categoryName };
      }),
      revision: preset.revision,
      createdAt: preset.createdAt ?? null,
      updatedAt: preset.updatedAt ?? null
    };
  }

  // The presets by name, and every custom field a preset can name, whether or not an item uses its category.
  list() {
    const { presets } = this.#read();
    const live = this.#liveFields();
    return {
      presets: presets.map(preset => this.#present(preset, live)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
      customFields: [...live.values()].sort((a, b) => a.categoryName.localeCompare(b.categoryName) || a.categoryId - b.categoryId || a.key.localeCompare(b.key, 'en', { numeric: true }))
    };
  }

  /*
    The stored fields of a written preset. A reference is accepted when it names a core field, a
    field of the open database, or a field some preset already stores, which is how an edit or a
    duplicate keeps a field that is missing now; anything else is refused.
  */
  #readFields(refs, presets, live) {
    if (!Array.isArray(refs) || !refs.length || refs.length > REPORT_LIMITS.maxFields || refs.some(ref => typeof ref !== 'string')
      || new Set(refs).size !== refs.length || !refs.includes(NAME_FIELD)) {
      throw httpError(400, 'REPORT_FIELDS_INVALID', { max: REPORT_LIMITS.maxFields });
    }
    const saved = new Map(presets.flatMap(preset => preset.fields).map(field => [field.ref, field]));
    return refs.map(ref => {
      if (CORE_KEYS.has(ref)) return { ref };
      const field = live.get(ref);
      if (field) return { ref, name: field.name, type: field.type, categoryName: field.categoryName };
      if (saved.has(ref)) return saved.get(ref);
      throw httpError(400, 'REPORT_FIELD_NOT_FOUND', { key: ref.slice(0, 40) });
    });
  }

  #readInput(body, presets, live, ownId = null) {
    if (!isPlainObject(body)) throw httpError(400, 'REPORT_OPTION_INVALID', { option: 'body' });
    const { name: rawName, fields, ...options } = body;
    for (const key of Object.keys(options)) if (!REPORT_PRESET_OPTIONS.includes(key)) throw httpError(400, 'REPORT_OPTION_INVALID', { option: key });
    const name = typeof rawName === 'string' ? singleLine(rawName) : '';
    if (!name || [...name].length > REPORT_PRESET_LIMITS.maxNameLength) throw httpError(400, 'REPORT_PRESET_NAME_INVALID', { max: REPORT_PRESET_LIMITS.maxNameLength });
    if (presets.some(preset => preset.id !== ownId && presetNameKey(preset.name) === presetNameKey(name))) throw httpError(409, 'REPORT_PRESET_NAME_TAKEN', { name });
    const read = readReportOptions(options);
    return { name, ...Object.fromEntries(REPORT_PRESET_OPTIONS.map(key => [key, read[key]])), fields: this.#readFields(fields, presets, live) };
  }

  // The preset a change was made from: a change made from an older revision is refused, never merged or applied.
  #requireCurrent(presets, id, revision) {
    const index = presets.findIndex(preset => preset.id === id);
    if (index < 0) throw httpError(404, 'REPORT_PRESET_NOT_FOUND');
    if (presets[index].revision !== revision) throw httpError(409, 'REPORT_PRESET_CHANGED', { name: presets[index].name });
    return index;
  }

  create(body) {
    const document = this.#read();
    if (document.presets.length >= REPORT_PRESET_LIMITS.maxPresets) throw httpError(409, 'REPORT_PRESET_LIMIT', { max: REPORT_PRESET_LIMITS.maxPresets });
    const live = this.#liveFields();
    const now = this.clock().toISOString();
    const preset = { id: crypto.randomUUID(), ...this.#readInput(body, document.presets, live), revision: 1, createdAt: now, updatedAt: now };
    this.store.write({ ...document, presets: [...document.presets, preset] });
    return this.#present(preset, live);
  }

  // Replaces the whole preset; `revision` is the one the change was made from.
  update(id, body) {
    const document = this.#read();
    const { revision, ...input } = isPlainObject(body) ? body : {};
    const index = this.#requireCurrent(document.presets, id, revision);
    const live = this.#liveFields();
    const previous = document.presets[index];
    const preset = {
      id, ...this.#readInput(input, document.presets, live, id), revision: previous.revision + 1, createdAt: previous.createdAt, updatedAt: this.clock().toISOString()
    };
    this.store.write({ ...document, presets: document.presets.with(index, preset) });
    return this.#present(preset, live);
  }

  remove(id, revision) {
    const document = this.#read();
    const index = this.#requireCurrent(document.presets, id, revision);
    this.store.write({ ...document, presets: document.presets.toSpliced(index, 1) });
  }
}
