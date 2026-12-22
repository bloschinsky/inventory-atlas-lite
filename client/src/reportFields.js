import { REPORT_CORE_FIELDS, coreFieldLabelKey } from '../../shared/reportOptions.js';

/*
  The report fields as the Report Generator and the preset editor show them. A descriptor is named by
  `ref`: a core key, or the durable reference of a custom field.
*/
export const coreReportFields = t => REPORT_CORE_FIELDS.map(field => ({
  ref: field.key, label: t(coreFieldLabelKey(field.attribute)), sensitive: field.sensitive, required: Boolean(field.required)
}));

const metaOf = (field, { t, te }) => t('reportGenerator.fields.meta', {
  category: field.categoryName, type: te(`fieldTypes.${field.type}`) ? t(`fieldTypes.${field.type}`) : field.type
});

// Custom fields grouped by their category; a group names its matching items when the fields carry their count.
export function customFieldGroups(customFields, { t, te }) {
  const groups = new Map();
  for (const field of customFields) {
    if (!groups.has(field.categoryId)) {
      groups.set(field.categoryId, {
        id: field.categoryId,
        label: field.itemCount === undefined ? field.categoryName
          : t('reportGenerator.fields.categoryGroup', { name: field.categoryName, n: field.itemCount }, field.itemCount),
        fields: []
      });
    }
    groups.get(field.categoryId).fields.push({ ref: field.ref, label: field.name, sensitive: false, meta: metaOf(field, { t, te }) });
  }
  return [...groups.values()];
}

/*
  A field that cannot be offered, described from what was saved with it: `missing` when the open
  database does not have it at all, otherwise only the matching items' categories do not.
*/
export const savedReportField = (field, { t, te }) => ({
  ref: field.ref, label: field.name ?? field.ref, unavailable: true, missing: !field.available, ...(field.categoryName && { meta: metaOf(field, { t, te }) })
});
