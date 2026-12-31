/*
  The user guide sections the product page links to, by the id of their English heading in
  docs/HOW-TO.md (see guideSource.js). The link texts are in the landing locales, in the same order;
  test/landing.test.js checks that every section exists and that every link has its text.
*/
export const sectionGuide = {
  hierarchy: ['browse-the-storage-hierarchy', 'move-several-items-into-a-container-at-once', 'relate-items-that-belong-together'],
  items: ['add-and-manage-custom-fields', 'add-several-items-at-once-from-json'],
  'photos-qr': ['select-items-and-print-qr-labels', 'scan-a-qr-code-to-open-an-item'],
  find: ['search-filter-sort-and-page-through-items', 'pack-or-verify-items-with-a-checklist'],
  dashboard: ['read-and-filter-the-dashboard', 'create-a-report-of-the-matching-items'],
  track: ['see-the-history-of-an-item', 'lend-an-item-and-mark-it-as-returned'],
  automate: ['create-an-item-from-a-photo-or-a-description-with-ai', 'fill-an-item-from-a-product-page-url', 'edit-an-item-as-json']
};

export const accessGuide = {
  accounts: ['add-people-and-choose-what-they-may-do'],
  tokens: ['give-a-script-access-with-an-api-token']
};
