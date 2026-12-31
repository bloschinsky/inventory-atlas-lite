# AGENTS.md

## Project overview

Inventory Atlas Lite is a small self-hosted application for tracking personal physical items. Users can create categories and custom fields, add items and photos, search and filter records, and download a backup of the entire SQLite database.

Every page and API request needs a signed-in account (Administrator or Viewer / Read-only) or a scoped API token; the application is still intended for use on a trusted local network or through VPN/Tailscale. During development, prioritize the fastest simple implementation that fully solves the current need and remains easy to understand. Follow KISS, DRY, and YAGNI: do not add abstractions, dependencies, configuration, or features for hypothetical future use.

## Language

- Use English throughout the project.
- Write all documentation, code comments, commit messages, identifiers, user-facing copy, test descriptions, and configuration notes in English.
  The only exceptions are the Ukrainian translations: the interface in `client/src/i18n/locales/uk.json`, the landing page in
  `landing/src/locales/uk.json`, the `uk` texts of the public demo inventory in `client/src/demo/fixture.js`, the
  Ukrainian user guide in `docs/HOW-TO.uk.md`, and the Ukrainian MCP operator playbook in
  `docs/features/mcp-operator-playbook.uk.md` (keep it in step with `mcp-operator-playbook.md`). The Ukrainian
  names, categories, and places of the synthetic test inventory in `mcp/test/scenarioFixture.js` are test data.
- When editing existing text, keep terminology consistent with the surrounding English content.

## Stack and architecture

- Node.js 20.19+ with a single root npm project using ES modules. The only exception is the optional
  read-only MCP adapter in `mcp/`, a separate service with its own `package.json` and lockfile, so the
  Atlas build, image, and demo never carry its dependencies; its remote OAuth mode needs Node.js 22.13+
  for `node:sqlite`.
- Client: Vue 3 Composition API (`<script setup>`), Vue Router, Vite, and the Tabler design system
  (`@tabler/core`, which already contains Bootstrap 5) with `@tabler/icons-vue`. Bootstrap must never
  be installed or imported a second time.
- Server: Express 5 and `multer`; the REST API is available under `/api`.
- Data: a single SQLite database accessed through `better-sqlite3`. It stores both records and the original photo bytes.
- In development, Vite runs on `:5173` and proxies `/api` to Express on `PORT` (default `3000`).
- In production, Express serves the built client from `dist/` and listens on `PORT` (default `3000`).

The data flow is intentionally simple: a Vue page calls the helper in `client/src/api.js`, the authorization gate admits or refuses the request, the Express backend validates it, applies the logic it needs, reads or writes SQLite, and then returns JSON. Organize server code according to the backend rules below, and do not introduce additional layers without a concrete need.

## Backend architecture and code organization

These rules are mandatory for all backend work. They describe how server code must be organized;
they do not require rewriting existing code outside the scope of the task at hand.

### Principles

- Apply SOLID principles pragmatically, as guidance for responsibility boundaries, not as a checklist.
- Use OOP where it measurably improves separation of responsibilities, maintainability, testability,
  extensibility, or dependency management. Do not use it for simple pure functions or trivial
  utilities, where a plain function or module is clearer.
- Prefer composition over inheritance. Deep inheritance hierarchies are not acceptable.
- Keep every class or module focused on a single clear responsibility.
- Prefer explicit dependencies passed in over hidden global state and implicit singletons.
- Keep HTTP/API handling, business logic, persistence, and external integrations separated.

### Responsibility flow

Prefer this flow where it applies:

```text
Controller / Route
    ↓
Service
    ↓
Repository
    ↓
Database / External dependency
```

- **Controllers/routes** stay thin: parse and validate the request, call one service, shape the
  response. They must not contain persistence code or substantial business logic.
- **Services** contain application and business logic and orchestrate the work of repositories and
  integrations.
- **Repositories** encapsulate database access and persistence details, including SQL and row
  mapping. Nothing above them should depend on the shape of the storage.
- **External integrations** are isolated behind dedicated services or adapters where practical, so
  the rest of the backend depends on the project's own interface rather than on a third-party client.
- Dependencies point inward, toward application abstractions, rather than forcing business logic to
  depend directly on infrastructure details.
- Design important business logic so it can be tested without the HTTP layer or a real database where
  practical.

### Anti-overengineering constraints

The project stays small and readable. Do not add:

- abstractions without a concrete current need;
- deep inheritance hierarchies;
- one interface per class by default;
- `Interface -> Implementation` duplication where only one implementation exists and no substitution,
  testing, or isolation benefit is gained;
- unnecessary factories, builders, managers, or providers;
- trivial logic split across an excessive number of classes and files;
- enterprise-style architecture that adds complexity without improving this project.

### Decision rule

> Use OOP and SOLID pragmatically. Introduce an abstraction only when it provides a clear benefit for
> responsibility separation, substitution, testing, reuse, or dependency isolation. Prefer the
> simplest structure that preserves clean boundaries.

## Repository structure

- `index.html` — page shell; its inline script applies the stored or system color mode before paint.
- `client/src/main.js` — starts Vue, imports Tabler's stylesheet, configures the router, and lists
  application routes.
- `client/src/App.vue` — Tabler page shell that composes the sidebar, the mobile navigation, the
  desktop line with the active database indicator, and the page content area, a fluid
  `.container-fluid.app-content` (pages limit narrow surfaces such as `.form-card` themselves).
- `client/src/components/AppSidebar.vue` — desktop folded-hover sidebar.
- `client/src/components/AppMobileNav.vue` — mobile header and offcanvas navigation drawer.
- `client/src/components/AppNavigation.vue` — navigation list shared by both of them.
- `client/src/components/AppBrand.vue` — product mark and name.
- `client/src/components/ActiveDatabaseIndicator.vue` — the active database name and the optional
  instance label, a link to Settings → Database shown above desktop pages and in the mobile header;
  `client/src/activeDatabase.js` is the shared metadata of the open database that it, Settings →
  Database, and the restore and reset flows load, rename, and forget.
- `client/src/components/ThemeToggle.vue` — light/dark control; `client/src/theme.js` holds the state.
- `client/src/api.js` — shared `fetch` wrapper and helper for JSON requests, `photoUrl()` for stored
  photos, the anti-CSRF header of state-changing requests, the hand-off of `AUTH_REQUIRED` and
  `AUTH_REAUTH_REQUIRED` to `auth.js`, and the only switch to the in-browser backend of the public demo
  build (`__DEMO__`). `onDataChanged()` tells subscribers (the Hierarchy cache, the Report Generator)
  about every successful write, a demo reset, and a sign-out, and returns the function that removes
  the subscriber; `readOnlyPost()` sends a POST that only reads, such as a report, without telling them (`keepsData: true` does the same for a write outside the inventory, such as a report preset).
- `client/src/auth.js` — the signed-in session (status, user, permissions, CSRF token kept in memory),
  `can(permission)`, sign-in, setup, recovery, password change, sign-out, and the pending password
  confirmation; the demo acts as one administrator without a server.
- `client/src/pages/SignIn.vue` — `/login`, `/setup` (first administrator with the command-line
  setup code), and `/recover` (recovery code), outside the application shell;
  `client/src/components/AccountMenu.vue` is the account name, role, Sessions & password, and Sign out
  of the desktop line and the phone drawer, and `ReauthDialog.vue` the password confirmation.
- `client/src/demo/` — the public demo (`npm run demo:build`, `vite build --mode demo`, into
  `dist-landing/demo/`): `backend.js` dispatches API requests to the real route tables over
  `services.js` (the inventory repositories and services on an in-memory sql.js database adapted by
  `sqlite.js`), `express.js` is the Router stand-in the demo build aliases `express` to, `fixture.js`
  is the canonical demo inventory — one structure of semantic keys with its display text in every
  supported locale, resolved by `createDemoFixture(locale)` — that `seed.js` loads through the
  services in the interface language, and `photos/` holds its generated item photos. `client/src/components/DemoBanner.vue` and `DemoUnavailable.vue` are the
  demo strip and the stand-in for server-only features. The demo's guided tour: `tourChapters.js`
  (the ordered, data-driven chapters and their scenes, which name fixture entities by key and fill
  their copy's placeholders from the fixture of the tour's language; `actionLabelKey()` names each
  scene's contextual action button), `tour.js` (the manual-first chapter engine: scenes wait for
  their action button, `advance()` is shared by that button and Auto Play; Pause, Replay, abort),
  `tourActions.js` (`TIMING` and the DOM actions a scene performs), and
  `client/src/components/DemoTour.vue` (launcher, inverse-theme card with the compact phone layout,
  spotlight); it finds the UI
  through `data-tour` attributes, and `backend.js` `reset(locale)` gives it a fresh fixture. A
  language change in the demo seeds it again in the new language (`DemoBanner.vue`) and closes the tour.
- `client/src/i18n/index.js` — the `vue-i18n` instance, the browser-local language preference, and display formatting in the active locale.
- `client/src/i18n/core.js` — supported locales, the shared locale storage key, `pickLocale()` (the saved choice in the application; the demo's `?lang=`, then its page language, in the demo), vue-i18n options (English default and fallback, Ukrainian plural rule), and the `Intl` date, number, money, and file-size formatters; the landing page reuses it.
- `client/src/i18n/locales/` — `en.json` and `uk.json`, the interface messages grouped by feature.
- `client/src/update.js` — shared state and polling of the update panel in the About dialog.
- `client/src/whatsNew.js` — the last acknowledged version in browser storage and the unseen releases shown after an update; `client/src/components/WhatsNewDialog.vue` renders them.
- `client/src/capabilities.js` — shared visibility state of optional features (AI and URL import) and the deployment's instance label, loaded once from `/api/capabilities`.
- `client/src/pages/ItemsList.vue` — item list, search, filtering (the category in the address, `?categoryId=`), column choice, sorting, pagination, and the Report action.
- `client/src/components/ReportGeneratorDialog.vue` — the Report Generator over the Items page: given an inventory query context (`reportQueryOf()` in `shared/reportOptions.js`) and optionally the current page, it offers the scope, Quick List / Standard Report / Custom with the reorderable field picker and sensitive-field warnings, format, layout, width, and options, shows the bounded, debounced server preview, and copies or downloads the complete server report. `ReportPresetBar.vue` in it applies, saves, and updates the shared presets; `ReportFieldPicker.vue` (the ordered fields) and `ReportFormatFields.vue` (format, layout, width, options) are shared with the preset form of Settings, over the descriptors of `client/src/reportFields.js` and the requests of `client/src/reportPresets.js`. Chosen custom fields are durable references, never bare ids. It is modal like Item History (`reportGeneratorOpen` makes the page inert), keeps every preview and export result with the settings key it was made for, locks the settings while an export runs, and cancels that export, before any text reaches the clipboard or a file, when it closes or data changes. `client/src/textExport.js` is the shared clipboard write started inside the click and the text file download.
- `client/src/components/ItemResults.vue` — the item table and phone cards, rendered from the visible column list.
- `client/src/components/ItemNewStatusBadge.vue` — the read-only New/Used badge of the core New flag, shared by the item table, cards, and details.
- `client/src/components/QuantityInput.vue` — the −/number/+ Quantity control of the item form, the template editor, and Batch Add; `ItemQuantityBadge.vue` is the ×N mark of a record with more than one unit.
- `client/src/components/ItemLifecycleBadge.vue` — the neutral Retired (and, on details, Active) badge of the item lifecycle;
  `RetireItemDialog.vue` (reason, date, recipient, note, and the contents choice of a container) and
  `RestoreItemDialog.vue` (restore on its own at a location or inside an active container) are its two transitions.
- `client/src/itemColumns.js` — Items view column labels, cell text formatting, and its preference storage key.
- `client/src/colors.js` — the interface face of the Color custom field (label keys, reading a stored value, checkmark contrast); `client/src/components/ColorPicker.vue` is the accessible swatch picker with Custom HEX and Clear, shared by the item form, the template editor, and Batch Add Items, and `ColorValue.vue` the read-only swatch and name of the details, table, and cards.
- `client/src/conditionGrades.js` — the interface mapping of the Condition grades (label key, badge class, chart color, best-first order); `client/src/components/ConditionGradeBadge.vue` is the shared grade badge and `ConditionHelpDialog.vue` the Condition grading help opened from the item form.
- `client/src/useTablePreferences.js` — reusable browser-local table view state: visible columns, sort, reset, and reconciliation with the current columns.
- `client/src/components/TableColumnPicker.vue` and `SortableHeader.vue` — reusable Columns menu and sortable table header cell.
- `client/src/pages/Dashboard.vue` — the Dashboard: category scope, KPI cards, charts, and their text values.
- `client/src/dashboardCharts.js` — on-demand loading of the ApexCharts copy bundled in `@tabler/core`, Tabler color resolution for the active mode, and the options of each Dashboard chart.
- `client/src/components/DashboardChart.vue` — one ApexCharts instance: creation, in-place updates, and cleanup.
- `client/src/pages/Hierarchy.vue` — `/hierarchy`: owns the debounced, cancellable server search, the budgeted Expand all, the graph node-limit guard, and the independent Group by (`?group=category`) and View (`?view=graph`) switches; `client/src/components/HierarchyTree.vue` renders the read-only tree, and `HierarchyGraph.vue` (loaded on demand) the read-only Vue Flow graph, both from the same rows, with loading, Retry, and Show more status rows.
- `client/src/hierarchySource.js` — the Hierarchy's client store over the paged [inventory browsing API](docs/features/inventory-browsing-api.md): one cached context per grouping and lifecycle, per-branch pages with their status, one request per branch (`loadMany()` opens many branches 25 to a request), snapshot and generation checks that drop stale pages, search pages merged into one result, and `clearHierarchyCache()` on every data change.
- `client/src/hierarchyTree.js` — the visible rows of both views from a hierarchy context and an expansion set (`visibleRows()`, with loading, error, and Show more status rows and search paths), and the shared row names and item metadata lines. The projection rules themselves are the server's.
- `client/src/useHierarchyExpansion.js` — the opened branches of the Hierarchy page (one browse set per grouping and a search set) shared by the Tree and Graph views; loads each opened branch and runs Expand all within a row and request budget.
- `client/src/hierarchyGraph.js` — the library-independent Graph layout: deterministic left-to-right node positions, edges, the node limit, and view fitting.
- `client/src/pages/ItemDetails.vue` — item details, the breadcrumb links to the list and the item's category, Last verified, photos, deletion, the container's Audit contents and recent audits, the open loan, the Retirement card, Retire and Restore, and the History preview; `client/src/components/ItemActionBar.vue` is its header action bar (Edit, Transfer, QR Code, and the More menu, from one action list that places Transfer in More below `md`), which emits the dialog actions to the page; `client/src/components/AuditContentsDialog.vue` chooses the audit scope and starts the audit, and `ItemLoanDialog.vue` starts a loan (Transfer) or marks it as returned.
- `client/src/components/ItemHistoryDialog.vue` — `/items/:id/history`, the full timeline in a route-driven dialog: a child route of Item details, which stays mounted under it and passes the item it loaded (wide on desktops, full-screen on phones; Close and Escape go Back to the item or replace a directly loaded address with it; its `itemHistoryOpen` makes the shell's page inert, and `client/src/modalFocus.js` keeps Tab inside it and the Report Generator); `client/src/components/ItemHistoryTimeline.vue` renders the timeline (preview or filtered pages with Load more), grouping the events of one operation.
- `client/src/components/ItemRelatedItems.vue` — the Related items card of Item details: one page of the item's direct relations at a time
  with Load more, Add relation and per-row Remove for writers (reads, removals, and Add relation never overlap, and an answer for another item or reload is dropped; the picker sits in `ItemDialogLayer`); `RelatedItemPickerDialog.vue` is Add relation (debounced server search over
  bounded candidate pages, a multi-selection, and the review before one atomic add).
- `client/src/pages/ItemForm.vue` — item creation/editing, custom field values, photo uploads, the photo order and cover, and the required *Where is this item now?* choice when an item is taken out of its container; it is prefilled from an item draft (the edited item, an AI draft, `?template=`, or `?duplicate=`).
- `client/src/components/UrlImportDialog.vue` — Smart URL import over the item form (`?import=url`, Add item → From URL, Fill from URL; `?import=refresh`, Refresh from Source, reads the item's saved Source URL at once): reads the server preview, the explicit **Choose variant** step that swaps in one variant's own preview, shows Current → Found rows with provenance, the category choice of a new item, the opt-in page price, image candidates loaded through the server, unmatched details, the optional **Enhance with AI** step whose suggestions join the same rows (page value kept unless the AI value is chosen or edited), and the optional **Translate imported values with AI** step (one `POST /api/ai/translate` for the chosen proposals, each translation reviewed under its original and discarded with the preview, variant, category, or AI answer it was made from), and hands only the selected values and images back to `ItemForm.vue`.
- `client/src/batchPhotoAssignments.js` — the DOM-free photo rules of `BatchAddItemsDialog.vue`: draft match keys and signatures, `carryPhotos()` for a new preview, the per-addition limits, `batchCreateOptions()`, the JSON or multipart create request, and the Batch Photo Assignment rules (tray limits, duplicate files, natural sort, and the `proposeByOrder()` and `proposeByName()` proposals).
- `client/src/components/BatchPhotoAssignment.vue` — the Batch Photo Assignment panel of the Batch Add preview: the tray of unassigned photos (multi-select, desktop drop, manual Assign, remove, discard), the reviewed automatic proposals with Undo, and the compact list of drafts with their covers; the dialog owns the tray and every photo.
- `client/src/batchPhotoSources.js` — the DOM-free image sources of Batch Add: the photo slots of a document's `photos` (`sourceSlots`, in their document position, with status and the demo's unavailable web addresses), Base64 decoding to a checked `File` (`decodeSlot`), the download through the server's resolver (`downloadSlot`), and `reconcileSources` for a new preview (source occurrences, stale photos, and removals).
- `client/src/components/InventorySchemaExport.vue` — the folded **Export inventory schema** row under the Batch Add JSON editor: the category count, Copy schema (with the manual-copy fallback) and Download JSON; `client/src/inventorySchema.js` reads the schema through `api()` and saves the download.
- `client/src/itemDraft.js` — item drafts: the shared form state of the item form and the template editor, and the drafts built from an item or a template.
- `client/src/components/FieldAutocomplete.vue` — the shared suggestion combobox (keyboard, touch, placement inside the visible viewport and any scrolling dialog body, Escape that closes only its list); `LocationAutocomplete.vue` binds it to the location suggestions and is the Location control of the item form, Batch Add, and Restore to inventory.
- `client/src/components/ItemDraftFields.vue` — the item base and custom field inputs shared by the item form and the template editor, with the Translate action of the text fields when the item form passes `translatable`.
- `client/src/components/TranslateFieldButton.vue` and `TranslateFieldDialog.vue` — AI translation of one unsaved form field: the icon action beside a label, and the review dialog (source and target, editable result, stale-response conflict) over `POST /api/ai/translate`; `LanguageSelect.vue` is the searchable content language picker it shares with Settings → Database.
- `client/src/components/ItemEditJsonDialog.vue` — Edit as JSON over the item edit form (header action, or `?edit=json` from Item details): the JSON step (the live form exported with the item's identity and revision; Copy JSON, Copy for AI, Download, Load file, Format, Reset, the manual-copy fallback), the preview that reads the item again and refuses a stale form or document, and the review of added, modified, and cleared changes with editable proposals (`ItemEditValueInput.vue`, the form's own controls per value kind), conservative selection, and Apply to the form, plus one row per Related Items change of `relatedItems` (new UUIDs looked up on the server); `ItemForm.vue` keeps the item's relation set and the applied relation changes as pending, then sends `expected_revision` and `related_items` with Save item.
- `client/src/components/TranslateItemDialog.vue` and `client/src/itemTranslation.js` — Translate Item with AI over the unsaved item form (header action, or `?translate=item` from Item details): the candidate texts with their default selection, the request bounds, one `POST /api/ai/translate` for the chosen fields, the side-by-side editable review, stale-row protection, and the approved translations applied by key; `ItemForm.vue` owns the draft.
- `client/src/pages/Templates.vue` and `TemplateForm.vue` — the item template list and the template editor (also started from an item through `?fromItem=`).
- `client/src/pages/Checklists.vue`, `ChecklistForm.vue`, `ChecklistDetails.vue`, and `ChecklistRun.vue` — the checklist cards, the container audit history, and the deleted-checklist run history, the checklist editor, one checklist with its expected items and run history, and the phone-first run page (state buttons, notes, completion, Run again).
- `client/src/components/ChecklistItemPicker.vue` and `ChecklistRunHistory.vue` — the checklist membership editor (item search, add, reorder, remove) and the run history table; `client/src/checklists.js` maps modes and run states to their labels.
- `client/src/components/AddItemMenu.vue` and `TemplatePickerDialog.vue` — the Items page Add item split button (its menu lists every entry point, AI Add Item included beside its quick action, and emits `batch-add` for the page's Batch Add dialog) and its template picker.
- `client/src/useDropdownMenu.js` — the script-free Tabler dropdown behavior shared by the Add item and Item details More menus: open state, outside press, Escape with focus return, and placement inside the viewport.
- `client/src/pages/PrintLabels.vue` — `/labels/print`: A4 QR label sheets for the selected items, their layout presets, and print styles.
- `client/src/labelSelection.js` — the Items list selection used by label printing and Bulk Move, shared by the Items list, the QR modal, and the print view.
- `client/src/components/BulkMoveDialog.vue` — the Items list **Move to…** dialog: destination search, the selection-root summary, confirmation, and the bulk move.
- `client/src/pages/ScanQr.vue` — `/scan`: live camera and image QR scanning that opens the matching item.
- `client/src/qrScan.js` — local QR decoding with the bundled `jsqr` and classification of the scanned text.
- `client/src/pages/Categories.vue` — category and custom field management, including renaming a field in place.
- `client/src/pages/DataBackup.vue` — SQLite backup download, restore, and the Danger Zone.
- `client/src/pages/Settings.vue` — the Settings dialog, opened over the current page by every `/settings/*` address: the grouped section list on desktops, the full-screen dialog with the section selector on phones, and the active section; `client/src/settingsSections.js` lists the groups and sections (path, label, icon, component) used by the routes and both navigations.
- `client/src/settingsOverlay.js` — the route-driven Settings dialog: the covered (background) page route, `usePageRoute()` for the page area, and `closeSettings()`; `client/src/components/PageView.vue` renders the page area with that route and provides it to `useRoute()`, so the page under Settings stays as it was.
- `client/src/itemOverlay.js` — the contextual item view: an existing item opened from the Items list (any link or `router.push()` to `/items/:id` made there) is a dialog over that list, which stays mounted. It wraps `router.push`, marks the history entry with the list session, keeps one history entry per item (the edit form replaces the details), and offers `closeItemOverlay()`; entries without a live session are the standalone pages. `client/src/components/ItemOverlay.vue` is the dialog (the pages teleport their heading into its header and the form its Save and Cancel into its footer through the injected `itemOverlayKey`), and `ItemDialogLayer.vue` wraps every dialog of the item pages so it opens above it. A new dialog of Item details or the item form needs that wrapper.
- `client/src/unsavedChanges.js` — the unsaved-edits guard of the Settings forms and the item edit form (`useUnsavedChanges(check, options)`; a check answers false, true, or `'busy'` while a save runs), also asked by Sign out; `client/src/keyboardInset.js` keeps `--app-keyboard-inset`, the height of a phone's on-screen keyboard, for the bottom actions of the edit form.
- `client/src/components/settings/` — one component per Settings section: `InterfaceSettings.vue` (language), `ReportPresetsSettings.vue` (the installation's report presets), `DatabaseSettings.vue` (editable database name, Preferred Content Language, last update, folded technical details), `CloudBackupSettings.vue` (Dropbox/Google Drive connections, Backup now, the schedule, retention, and status) with `CloudAppCredentials.vue` (the masked app key/client ID and secret form of one provider), `AiSettings.vue` (the AI form in Features, Connection, and Model cards), and Security & Access: `UsersSettings.vue` (accounts, roles, reset password, disable), `ApiAccessSettings.vue` (scoped tokens shown once, revoke), and `SessionsSettings.vue` (every person's own sessions and password).
- `client/src/components/BulkReplaceValue.vue` — the Data page card that previews and applies the replacement of one exact field value on every matching item.
- `client/src/components/ResetDatabaseDialog.vue` — impact review and confirmation of the inventory reset.
- `client/src/style.css` — small set of application styles layered on Tabler, built only from
  Tabler custom properties so both color modes stay correct.
- `shared/permissions.js` — the permission identifiers, the `admin` and `viewer` roles and their permissions, and the API token scopes; `shared/accounts.js` — username, password, role, and API token input rules.
- `shared/fieldDefinitions.js` — application-level custom field-definition format and validation, imported by both the client and the server.
- `shared/itemValidation.js` — canonical item input rules, applied by the server and reused by the batch item preview.
- `shared/productImport.js` — Smart URL import: deterministic matching of product page attributes to a category's existing custom fields by name or alias, converted and validated for the field type; shared by the preview and the review dialog.
- `shared/itemEdit.js` — Edit as JSON (version 1) of one item: the `inventory-atlas-item-edit` document and its serialization, the server-computed `itemEditRevision()` and `itemEditSchema()` fingerprints, the strict reader (identity, revision, schema, category, protected and unknown properties, omitted values kept, explicit empty values clearing), normalized comparison, row validation with the canonical item rules, the review rows and their default selection, `applyItemEdit()`, and the Copy for AI prompt.
- `shared/itemImport.js` — category-scoped item import document format, template, structural reading, and per-draft review.
- `shared/importPhotoSources.js` — the optional `photos` image sources of an import document: strict URL or Base64 shapes, item and document limits, source keys, Base64 decoding with the MIME check (`decodeBase64Photo`), the browser's address check, and safe file names; `readItemImportDocumentWithPhotos()` in `shared/itemImport.js` returns them beside the drafts, and `readItemImportDocument()` (the batch API) refuses unresolved sources.
- `shared/sha256.js` — a plain JavaScript SHA-256 (`Sha256`, and `sha256Text` for a text hashed in bounded, stoppable pieces). Source keys use it instead of `crypto.subtle`, which browsers offer only in a secure context, so plain-HTTP installations work the same.
- `shared/inventorySchemaExport.js` — the Inventory Schema Export: the versioned, non-importable JSON reference of every category, its fields, its blank import template from `itemImportTemplate()`, and the import rules for AI assistants, built from an allowlist (`inventorySchemaExport()`), serialized once for copy and download (`serializeInventorySchema()`), and read fresh through the category GET routes (`collectInventorySchema()`).
- `shared/batchPhotos.js` — the photos of Batch Add from JSON: limits, the image signature check, `readBatchPhotos()`, which maps the multipart manifest of item positions and file keys to each item's ordered photos, and `verifyBatchPhotos()`, which decodes them with the platform's verifier (`server/src/integrations/imageVerifier.js`, sharp; `client/src/demo/imageVerifier.js` in the demo).
- `shared/reportOptions.js` — the vocabulary of the item report engine: formats, layouts, TXT widths, scopes, presets, limits, the core field allowlist with its `sensitive` and `numeric` flags and label keys, the stable field keys (`core:<attribute>`, `field:<id>`) with the durable reference `customFieldRef()`, and `reportQueryOf()`, the strict report query of a screen's inventory context.
- `shared/reportPresets.js` — report preset limits, option defaults, name comparison, and the comparable shape of a configuration, shared by the client and the server.
- `shared/translationFields.js` — the translatable core item text fields and the bounds of one translation request, enforced by the server and checked by Translate Item with AI before sending.
- `shared/languages.js` — the content languages (the common set and the bounded list of canonical BCP 47 tags) of the Preferred Content Language and AI translation, their normalization, closest match, and names; independent of the interface locales.
- `shared/aiProviders.js` — AI provider presets (default base URLs, key requirements) and base-URL validation, shared by Settings and the server.
- `shared/itemColumns.js` — Items view core columns, default sort, and the stable custom column key, shared by the client and the server.
- `shared/itemQuantity.js` — the default and largest item Quantity and the check of a valid one, shared by the client and the server.
- `shared/conditionGrades.js` — the fixed Condition grade keys in rank order, shared by the client and the server.
- `shared/colors.js` — the Color field palette (twelve presets with canonical HEX codes, then `custom`) in sort order, HEX normalization, and the reading, validation, and canonical encoding of `{ key, hex }` values, shared by the client and the server.
- `shared/itemLifecycle.js` — the lifecycle statuses, retirement reasons, list views (`active`, `all`, `retired`), and text limits, shared by the client and the server.
- `shared/hierarchyKeys.js` — the typed, path-scoped node keys of the inventory browsing API (`inventory`, `location:<normalized>`, `location:<normalized>/uncontained`, `category:<id>`, `item:<id>`) with their strict parser, location normalization and display naming, and the sibling ordering, shared by the client and the server.
- `shared/itemQr.js` — canonical `ial:item:v1:<uuid>` QR payload with its encoder and strict decoder.
- `shared/checklists.js` — checklist modes, run item states, the note limit, and the run count rule, shared by the client and the server.
- `shared/semver.js` — semantic version parsing and comparison, used by the updater and the What's New dialog.
- `shared/releaseHistory.js` and `shared/release-history.json` — the single release history read by Version History, What's New, and the release notes.
- `shared/appError.js` — `AppError` (stable code, parameters, HTTP status) thrown by the shared rules and the server, and its `{ code, params }` body.
- `server/src/index.js` — process entry point: port, production flag, instance label, `ATLAS_TRUST_PROXY` and `ATLAS_ALLOW_HTTP`, the HTTP listener, the setup hint, and shutdown.
- `server/src/dataDir.js` — the persistent data directory shared by the server and the command line.
- `server/src/auth/` — authentication and authorization: `routePolicy.js` (the route-to-permission matrix of the whole API; every new route needs an entry, unmatched paths need `security:manage`), `authConfig.js` (store path, session and reauthentication timings, trusted proxies, the HTTP opt-in), `authDatabase.js` (`auth.sqlite` and its own migrations), the repositories of users and one-time codes, sessions, API tokens, and the audit trail, `authService.js` (sign-in, sessions, reauthentication, own password, setup and recovery codes), `userAdminService.js` (accounts, last-administrator and self-lockout rules), `apiTokenService.js` (scoped tokens), `loginThrottle.js`, `secrets.js`, `userAgent.js`, and `security.js` (builds them over one store for the server and the command line).
- `server/src/cli/backup.js` — `node server/src/cli/backup.js <file>`: a checked online-backup copy of the inventory database, taken locally by the Proxmox updater instead of the administrator-only HTTP download.
- `server/src/cli/auth.js` — `npm run auth -- init | recover <username> [--revoke-tokens] | users`: one-time setup and recovery codes printed on the machine, never over HTTP; `deploy/inventory-atlas-auth` runs it on a Proxmox installation.
- `server/src/instanceLabel.js` — the optional `ATLAS_INSTANCE_LABEL` of the running deployment and its normalization; never stored in SQLite.
- `server/src/app.js` — composition root: builds every repository, service, upload, and route table and assembles the Express app, including production static serving.
- `server/src/routes/` — thin Express route tables; they parse the request, call one service, and shape the response.
- `server/src/services/` — application and business logic, independent of Express request and response objects. `itemColumns.js` builds the Items column catalog and merges same-name, same-type custom fields; `bulkReplaceService.js` previews and applies exact-value replacement over the column whitelist of `repositories/bulkReplaceRepository.js`; `hierarchyService.js` is the read-only, paged inventory browsing API of the Hierarchy (group summaries, children of one node, first pages of up to 25 nodes at once, search with ancestor paths, and the snapshot token) over the set-based SQL of `repositories/hierarchyRepository.js`; `databaseMetadataService.js` exposes the database identity and renames it through `repositories/databaseMetadataRepository.js`; `checklistService.js` owns checklist definitions and membership and `checklistRunService.js` the runs (server-side snapshots, container audits, state changes by run item or inventory item, completion with Last verified) over `repositories/checklistRepository.js` and `checklistRunRepository.js`; `itemService.js` owns the containment rule (`assertCanContain`) shared by the item form and Bulk Move, which reduces a selection to its roots before moving it, and the lifecycle rule that a container and its contents share one status; `itemLifecycleService.js` retires and restores an item with its whole subtree in one transaction (`PATCH /api/items/:id/lifecycle`), refusing a retirement while anything in it is on loan; `itemHistoryService.js` records the item activity history (`track()` compares the affected items before and after a write in its transaction, `trackLifecycle()` records Retire and Restore) and pages it, and `itemTransferService.js` owns temporary loans, both over `repositories/itemHistoryRepository.js`; `itemRelationService.js` owns Related Items (`/api/items/:id/relations`, `/relation-candidates`): bounded pages of direct relations and candidates, atomic and idempotent adds of one canonical pair each, and idempotent removal, over `repositories/itemRelationRepository.js`, never touching the items or their history; `batchPhotoSourceService.js` is the image source resolver of Batch Add (`POST /api/items/batch/photo-source`): one public image address downloaded on request through its own default-ports-only `PublicWebClient`, verified with the batch photo verifier, bounded per window, never stored; `urlImportService.js` builds the review-only Smart URL import preview, builds one variant's preview from the same reading (`POST /api/items/import-url/:token/variant`, nothing fetched again), and serves its image candidates and extracted facts by preview token, `aiTranslationService.js` is the reusable, review-only AI translation of item text fields (`POST /api/ai/translate`): an allowlist of core keys and the category's text custom fields resolved on the server, bounded requests, trusted instructions kept apart from the texts, and per-field validation that withholds missing, duplicate, malformed, too long, or protected-token-altering proposals; and `urlImportAiService.js` is the optional AI enhancement of Smart URL import (`POST /api/items/import-url/:token/ai`): a bounded text-only payload of those facts and the allowed fields, trusted instructions kept apart, and server-side validation of every suggestion against the field allowlist, types, and quoted page evidence.
- `server/src/repositories/` — all SQL and row mapping for the inventory tables.
- `server/src/integrations/` — adapters for external or heavy dependencies: `publicWebClient.js`, the only reader of remote web pages and images (public addresses checked at connection time, manual redirects, size, type, time, and concurrency limits) with the address policy in `publicAddress.js`; the AI providers (`openAiProvider.js`, `openAiCompatibleProvider.js`, and their shared `aiProviderHttp.js` transport), the GitHub release API, the local background-removal model, and the cloud storage providers (`dropboxStorageProvider.js`, `googleDriveStorageProvider.js`, and their shared `cloudStorageHttp.js` transport). AI features call `services/aiProviderService.js`, never an adapter directly; cloud backup reaches the storage adapters only through `services/cloudConnectionService.js`, and their OAuth app credentials come from `services/cloudAppSettingsService.js`.
- `server/src/reports/` — the [item reports](docs/features/item-reports.md): `reportModel.js` (the normalized report model: formatted values with their value, missing, or not-applicable state, grouping, numbering), `textLayout.js` (normalization of control characters and escape sequences, display width in terminal cells, lossless wrapping), the pure `txtRenderer.js` (aligned ASCII tables, record blocks, lists, width refusals) and `markdownRenderer.js` (escaped GFM), both writing through `reportLines.js` (the running output size that stops rendering at the size limit), and `reportMessages.js`, which reads report labels from the interface locale files. `services/reportService.js` validates a request, measures the covered range with SQL before reading any row (`ItemRepository.measureReportText()`), reads the matching items in batches inside one transaction through the Items criteria (`ItemService.listCriteria()`), selecting only the long text it shows, and renders them. `services/reportPresetService.js` owns the installation-wide report presets in `DATA_DIR/report-presets.json` (a strict `cloudBackup/jsonFileStore.js`; memory in the demo): validation, durable field references with their missing state, and revisions that refuse stale changes.
- `server/src/urlImport/` — Smart URL import parsing: `htmlDocument.js`, the bounded DOM-free reader of titles, meta and link tags, JSON-LD, and specification tables, and `productExtraction.js`, which turns a page into product candidates, prices, images, provenance, and warnings, reads ProductGroup variants one by one (`selectVariant()` builds one without mixing in another), and reports pages built by JavaScript instead of rendering them.
- `server/src/restore/` — restore and reset configuration, staged-upload sessions, the SQLite file checks, and `databaseMaintenance.js`: the shared maintenance lock, safety backup, atomic swap, and rollback used by the restore and reset services, plus the write ticket (`writeTicket`/`assertWriteTicket`, over the connection generation from `server/src/db.js`) that a request awaiting before its transaction checks so it never writes across a replacement.
- `server/src/cloudBackup/` — cloud backup configuration, the owner-only JSON file store for its credentials and state, schedule rules, and the in-process scheduler timer.
- `server/src/update/` — deployment capability, the updater's status file, and the privileged update trigger.
- `server/src/http/` — transport middleware: `authGate.js` (security headers, the session cookie, and the authentication, origin, HTTPS, CSRF, and permission checks before every route table), uploads, the maintenance guard, and the central error handler that answers `{ error: { code, params } }`.
- `server/src/db.js` — database path, SQLite connection, PRAGMAs, and the fresh-database initializer used by the reset; it re-exports the schema.
- `server/src/schema.js` — the current table/index schema, its migrations (`applySchema()`), the database metadata row and its write triggers; free of the file system, so the public demo applies it too.
- `test/e2e.test.js` — end-to-end acceptance test for the API, persistence, photos, and backups.
- `test/backup-cli.test.js` — the local backup command against a running authenticated server, its failures, and the updater's use of it; `test/docker-smoke.mjs` — the release image smoke test, signed in through the setup code from `docker exec … auth.js init`.
- `test/auth-policy.test.js` — the authorization matrix covers exactly the registered routes, the public allowlist, matching, roles, scopes, and fresh routes; `test/auth.test.js` — the security regression suite over real servers (locked setup, 401/403 on every route, sessions, CSRF, HTTPS and proxies, the viewer, tokens, administration guards, recovery, backup isolation, separate instances, a damaged store).
- `test/services.test.js` — service-level regression tests that run without HTTP against a temporary database.
- `test/custom-field-rename.test.js` — custom field rename: unchanged ids, types, categories, and item and template values, name validation and conflicts, column split and merge, Batch Add names, and the `PATCH /api/fields/:id` contract.
- `test/batch-photos.test.js` — Batch Add photos: the manifest rules and limits, image signatures, the browser's draft assignments and request, the deterministic Batch Photo Assignment rules (order and file name proposals, the tray, duplicates by bytes), the atomic service with a late photo failure, and the multipart HTTP contract with a backup and a restart.
- `test/batch-photo-sources.test.js` — image sources of Batch Add: the `photos` format and its refusals, Base64 decoding, the browser's slots, the default-port rule, the resolver over a local image server with mocked DNS (private, link-local, mapped, metadata, redirect, and rebinding cases with no unsafe connection, non-images, limits, timeouts, rate), and the HTTP contract (refusals, permissions, the batch API refusing unresolved sources, a resolved photo after a restart); `test/e2e/batch-photo-sources.spec.js` covers consent before any download, status, retry, replace, remove, cancel, order and cover, one multipart create, and phones.
- `test/inventory-schema-export.test.js` — the Inventory Schema Export: the envelope and rules, every field type, canonical templates, fresh reads after renamed, added, retyped, and deleted definitions, no partial export, Unicode and unusual names, the privacy allowlist, the envelope refused and filled templates accepted by the import parser, and the reads and batch create over a real server; `test/e2e/inventory-schema-export.spec.js` covers the disclosure, copy, download, the manual-copy fallback, retry, Ukrainian, and phones.
- `test/item-edit.test.js` — Edit as JSON: the export and a no-op round trip of every type, partial documents, clearing, false and zero, nested price members, review defaults and row errors, apply, structural, identity, stale, schema, and category refusals, prototype keys, the revision over values, fields, and the category, the conditional save with its atomic refusal and history, the AI prompt, and the HTTP contract; `test/e2e/edit-json.spec.js` covers both entry points, selective apply and save, stale exports after reopening and a server race, protected properties, copy, Copy for AI, download, file load, the clipboard fallback, the demo, and a Ukrainian dark phone.
- `test/item-photo-order.test.js` — persisted photo order and the cover photo: the schema and the version 7 migration, restore validation, ordered uploads, reorder validation and atomicity, deletion, the shared cover thumbnail, and the `PUT /api/items/:id/photos/order` contract.
- `test/item-lifecycle.test.js` — the item lifecycle: schema and the version 8 migration, restore of an older backup, retire and restore of leaves and subtrees with their snapshots, atomicity, invalid and repeated transitions, the containment guards, server-side list and hierarchy filters, the Dashboard, checklists, and the HTTP API.
- `test/item-new-flag.test.js` — the core New flag: schema and the version 6 migration, restore validation, strict boolean validation, list sorting, the column catalog, template defaults, and batch import.
- `test/item-quantity.test.js` — the item Quantity: the version 16 migration and restore of an older backup, validation, containment on every path, sorting, history, the Dashboard, templates, JSON documents, checklists, reports, the demo, and the HTTP contract; `test/e2e/item-quantity.spec.js` covers it in the browser.
- `test/color-field.test.js` — the Color custom field: the shared rules, the version 10 rebuild of `custom_fields` and restore of a version 9 backup, item and template values, batch import, semantic sorting, the group/Custom/Not set filter, and the HTTP contract.
- `test/condition-grading.test.js` — Condition grade and Condition Notes: schema, the version 7 migration that keeps old text as notes, restore, grade validation, rank sorting, the filter, templates, duplicates, batch import, and the Dashboard.
- `test/url-import.test.js` — Smart URL import: extraction from the HTML fixtures in `test/fixtures/url-import/`, product variants and the variant preview, pages built by scripts, Refresh from Source of unreadable pages, attribute matching, the address policy, the page fetcher's network protections against a local server, the preview service and image tokens, Source URL validation, the version 11 migration, and the HTTP contract.
- `test/url-import-ai.test.js` — the optional AI enhancement of Smart URL import with a stubbed provider: payload bounds and separation, the field allowlist, mapping and color normalization, dropped unknown, malformed, ungrounded, and unit-converted values, conflicts, prompt injection, failure fallback, and the HTTP contract.
- `test/location-detail.test.js` — the Specific location: the version 12 migration and restore of a version 11 backup, validation and the omitted-attribute rule, outermost-container inheritance, the list sort and search, history, retire and restore snapshots, templates, batch import, and the HTTP contract.
- `test/ai-translation.test.js` — AI translation with a stubbed provider: the content languages, the payload and its separation, several fields per call, explicit and detected sources, targets outside the interface locales, Japanese and Chinese with English model names, protected identifiers and numbers, unchanged and untranslatable texts, missing, duplicate, malformed, extra, and too long entries, request bounds and the field allowlist, provider failures, zero writes, the Preferred Content Language with the version 13 migration, its persistence across a restart and a backup restore over HTTP, and the whole-item candidates, single request, and selective apply of Translate Item with AI.
- `test/report.test.js` — item reports: display width and wrapping, Markdown escaping, the six format/layout golden outputs in `test/fixtures/reports/` (regenerate with `UPDATE_REPORT_GOLDEN=1`), TXT alignment at every width, exact parity with the paged Items list, the page scope, field identity, rename and delete, value states, sensitive defaults, grouping, Ukrainian, preview, validation, no writes, the 500/1,000/10,000-record measurements, limits, the demo, the HTTP contract, and the Report Generator's query context; `test/e2e/report.spec.js` covers the Report Generator (137 records across pages, Custom fields, TXT download and Markdown copy, lifecycle and search, the page scope, the width guidance, the manual-copy fallback, a Viewer, a Ukrainian phone, an empty result, and the demo).
- `test/report-presets.test.js` — report presets: options and order, validation, revisions, renamed, deleted, and foreign fields, damaged files, and the HTTP contract with two accounts, a restart, a restore, and a reset; `test/e2e/report-presets.spec.js` covers Settings, the Report Generator, a viewer, conflicts, unavailable fields, a Ukrainian phone, and the demo.
- `test/instance-label.test.js` — the instance label: normalization, the capabilities response, and a real server that keeps its label after restoring a database named PROD.
- `test/serverProcess.js` — starts and stops the real server for the API tests on a free port chosen by the operating system (`PORT=0`), reading the bound port from its listening line; it provisions the test administrator and returns a signed-in `fetch` that sends the session cookie and the anti-CSRF header.
- `test/hierarchy.test.js` — the inventory browsing API (keys, pages, refused parameters, lifecycle and empty categories, search paths and pages, statement counts, cycles, HTTP access), the Location and Category projection rules through the real client store and expansion, caching and stale answers, Retry, the Expand all budgets, the Graph layout and node limit, the legacy flat endpoint, and parity with the previous whole-inventory projection kept in `test/hierarchyReference.js`; `scripts/hierarchy-benchmark.mjs` is the opt-in benchmark of deterministic synthetic inventories (SQL, HTTP, and browser) and shares its fill with the parity test.
- `test/item-relations.test.js` — Related Items: the `item_relations` constraints and the version 17 migration of older databases and backups, symmetry, idempotence, cycles, summaries, refused and atomic selections, paging and candidates, unchanged items and history, unlinking, cascading deletion, the lifecycle, Batch Add documents that never link, , the HTTP contract with a viewer, Edit as JSON relation sets and their conditional save, and the `core:relatedItems` report field; `test/e2e/related-items.spec.js` covers the picker, both sides, unlinking, retired items, Load more, the phone, a viewer, the item dialog over the Items list, and the Related items report field.
- `test/checklists.test.js` — checklist definitions, ordering, duplicates, runs, state changes, counts, completion, run history, snapshots over renamed and deleted items and deleted checklists, Last verified, container audits, and the version 3 and 4 migrations at the service level.
- `test/bulk-replace.test.js` — Bulk Replace Value matching, scope, validation, atomicity, and location inheritance at the service level.
- `test/item-history.test.js` — item activity history: change detection and no-ops, inherited moves at any depth, bulk move and replace, rollback, loans, retire and restore events with the open-loan rule, New/Used and Condition grade changes, pagination, deletion, migration (including the version 14 rebuild of the `item_events` CHECK), the 100,000-event capacity measurement, and the HTTP contract; `scripts/history-benchmark.mjs` is the opt-in 1,000,000-event benchmark and shares its fill and measurement.
- `test/bulk-move.test.js` — Bulk Move selection roots, preserved nesting, cycle rejection, atomicity, unchanged roots, and untouched item data at the service level.
- `test/database-metadata.test.js` — database metadata creation, migration, repair, rename validation, and the `last_updated_at` write triggers.
- `test/background-removal.test.js` — local cutout tests: stubbed model output for the composition
  rules, plus one full run of the real model over the regression photo when it is installed.
- `test/i18n.test.js` — locale parity, message compilation, fallback, Ukrainian plurals, and locale-aware formatting.
- `test/errors.test.js` — error code coverage in both locales, the error response mapping, and error translation.
- `test/cloud-backup.test.js` — cloud backup services, adapters, scheduler, and API against the local Dropbox/Google Drive stub in `test/e2e/cloudProviderStub.js`.
- `test/fixtures/` — real source photos used as regression input by the Node.js tests;
  `svema-ds-4-film-boxes-in-hand.jpg` is the held-item reference photo of background removal Phase 2
  (#87), not yet used by an automated test.
- `test/e2e/batch-item-photos.spec.js` — photos in Batch Add from JSON: chosen, dropped, and pasted per card, cover, replace, removing a draft, Edit JSON and the unmatched-photo warning, failed and interrupted creates, the disabled dialog while creating, refused files, and a phone; Batch Photo Assignment: ten photos at once by order with review, Cancel, and Undo, file name matching with duplicates and unmatched files, manual assignment and moves, the tray that blocks Create, different images with the same name and size, refused files never read and the batch locked while a selection is compared, Undo after later removals, and the tray by touch on a phone.
- `test/e2e/item-history.spec.js` — the history timeline (moves, loans, lifecycle, Condition & Usage, Load more) and the full history dialog: in-app open with the preserved scroll, inert background, focus, Escape, Back and Forward, Close and the backdrop, a direct load and reload replaced by the item on Close, links to another item, a UUID item address, and the full-screen phone dialog.
- `test/e2e/item-overlay.spec.js` — the contextual item view: the preserved list (page, sort, search, scroll, selection) on desktop and phone, one refresh per save, Cancel, Back and Forward, the unsaved-changes prompt, running and failed saves, items leaving the filter, last-page deletion, a failed refresh, standalone addresses, breadcrumbs, related items, nested dialogs with focus and scroll lock, an ended session, printing, and the phone form's bottom actions with the keyboard.
- `test/e2e/settings-navigation.spec.js` — the Settings dialog: section routes and redirects, the Dashboard under direct addresses, the preserved page underneath, close, Escape, Back and Forward, section changes without history entries, the unsaved-changes prompt, focus, the desktop section list, the full-screen phone dialog and its section selector, and the dark mode in Ukrainian.
- `test/e2e/url-import.spec.js` — Smart URL import with intercepted preview, variant, and image requests: a new item from a page, selective enrichment of an existing item, Refresh from Source and a dead source, the explicit variant choice, conflicts, the opt-in page price, images, partial failures, Ukrainian, and phones, plus the opt-in AI enhancement (suggestions, choices and edits, the untouched price opt-in, failure fallback, and discarding).
- `test/e2e/url-import-translation.spec.js` — Translate imported values with AI in Smart URL import, with intercepted preview, AI, variant, and translation requests: Japanese and Chinese pages, the Preferred Content Language and a target outside the interface locales, a manual source after AI enhancement, the editable review and selective apply to new and existing items, filled values left unchecked, withheld and stale translations, failure, late answers after a variant change, category change and Read again, no AI, and Ukrainian on a phone.
- `test/e2e/translate-field.spec.js` — Translate Field with intercepted capabilities and translation requests: Name and a custom text field on a new and an existing item, the editable preview, Cancel, the preserved unsaved form, saving only the approved value, the stale-response conflict, the absent action without AI and in the template editor, a refused request, keyboard use on a phone, and the Preferred Content Language in Settings, as the default target, and across interface languages.
- `test/e2e/translate-item.spec.js` — Translate Item with AI with intercepted capabilities and translation requests: opening from Item details and over an unsaved new draft, default and manual selection with Select all / none, places and people off by default, one request with only the chosen fields, mixed languages and a target outside the interface locales, editing and selective apply, Cancel, Save item only with protected values, photos, and history intact, a field changed during the preview, the request limits, withheld proposals, provider errors, no action without AI or in the template editor, and keyboard use on a phone.
- `test/e2e/location-detail.spec.js` — the Specific location in the item form and details, the inherited value and note, the list's secondary text, search, and column, the detach choice, history after a container move, Ukrainian, and the phone card.
- `test/e2e/database-indicator.spec.js` — the active database indicator: every page beside the folded rail, keyboard activation of Settings → Database and the return to the covered page, rename and refused rename, long names and labels as text, restore with the instance label, the unavailable state, phones, Ukrainian, and the dark mode.
- `test/e2e/color-field.spec.js` — creating a Color field, the picker (presets, arrow keys, Custom HEX, Clear), details, the Items column with sorting and filters, templates, both color modes, and phones.
- `test/e2e/lifecycle.spec.js` — Retire and Restore from the item page, the Active / All / Retired views of Items and Hierarchy, the container contents choice, checklists with retired items, the Dashboard link, phones, and Ukrainian.
- `test/e2e/` — Playwright browser tests, their fixtures, shared helpers, and the run launcher; `globalSetup.js` creates the e2e administrator and signs in once, and `fixtures.js` is the `test` every app spec imports (its `request` carries that session and its CSRF header); `auth.spec.js` covers sign-in, the viewer, Security & Access, and the password confirmation.
- `mcp/` — the optional read-only MCP adapter (`docs/features/mcp-read-only-adapter.md`, its
  opt-in remote access with OAuth, `docs/features/mcp-remote-oauth.md`, and client integration,
  acceptance, and readiness, `docs/features/mcp-client-integration.md`, with the operator playbook
  `mcp-operator-playbook.md` / `.uk.md`), its own npm project
  (`npm run mcp:install`, `mcp:start`, `mcp:test`) that reaches Atlas only through the REST API with
  an `inventory:read` token: `src/index.js` (process, startup check that the token is exactly
  `inventory:read` through `GET /api/auth/token`), `src/config.js` (strict environment, including
  `MCP_PUBLIC_URL`), `src/atlasClient.js` (the GET-only Atlas client: one deadline covering the queue,
  cancellation, size cap, concurrency, no redirects), `src/errors.js` (tool error kinds),
  `src/mapping.js` (bounded, sanitized, versioned results, the 50,000-character result budget
  `fitResult()`, and location derivation), `src/tools.js`
  (the seven tools and their schemas), `src/httpServer.js` (Streamable HTTP sessions reserved before the
  handshake, Host/Origin checks, health and readiness, and the OAuth routes and bearer guard),
  `src/oauthProvider.js` (the OAuth policy behind the SDK's `mcpAuthRouter`: one scope, one resource,
  constrained registration, codes, rotating tokens), `src/consent.js` (the owner's consent page and
  decision), `src/authStore.js` (the `node:sqlite` OAuth store in `MCP_STATE_DIR`, hashes only),
  `src/cli.js` (`enroll`, `clients`, `revoke`), `src/logger.js` (redacted JSON logs); `Dockerfile`
  and `compose.yaml` (a disposable test stack with its own Atlas); `deploy/` (`compose.private.yaml`
  and `compose.remote.yaml` for an existing Atlas, the `Caddyfile` that publishes only the MCP and
  OAuth paths, `remote.env.example`, and the `atlas-mcp.service` systemd unit for a Proxmox LXC);
  `test/` (unit, SDK in-memory, OAuth in process, real-Atlas integration over Streamable HTTP and
  over an HTTPS proxy with the SDK's OAuth client, `acceptance.test.js` — the client acceptance suite of
  ten conversation scenarios, resilience, sizes, and secret leaks on the synthetic inventory of
  `scenarioFixture.js`, over the TLS proxy and SDK OAuth client of `remoteHarness.js` —,
  `scenario-transcripts.mjs` (sample interactions), `docker-smoke.mjs`, and
  `docker-remote-smoke.mjs`; `fixtures/tls/` is a test-only certificate).
- `playwright.config.js` — Playwright projects, isolated test ports, and the cloud provider stub, API, Vite, and landing and demo build/preview processes started for the suite.
- `landing/` — the public landing page and user guide, a separate two-page Vue/Vite/Tabler build into
  `dist-landing/` (ignored by Git) published to GitHub Pages by `.github/workflows/pages.yml`:
  `index.html` and `guide/index.html` (the pages), `vite.config.js` (base path from
  `LANDING_SITE_URL`, release from `LANDING_RELEASE_TAG`, demo buttons from `LANDING_DEMO_URL`, the
  page shells in every locale, and
  the `virtual:guide` modules; it fails without a full screenshot set per locale, on a guide
  translation that drifted from `docs/HOW-TO.md`, or on invalid guide presentation metadata),
  `socialImages.js` (the names, size, and budget of the six social preview PNGs in
  `public/og/`, one per page — landing, guide, demo — and locale), `social/` (`layouts.js` and `card.css`,
  their editable layouts), `publicPages.js` (the public pages, their address per locale — English at
  `/`, `/guide/`, `/demo/`, other locales under `/<locale>/` — and `pageHead()`, the title, canonical,
  `hreflang`, Open Graph, and X/Twitter tags of one page and locale from `meta.<page>` in the landing
  locales), `publicPagesPlugin.js` (the Vite plugin, also used by the demo build, that writes one static
  HTML shell per page and locale over the same bundle; the address is the page language), `site.js` (repository and documentation links, the guide source file of each locale,
  `landingRelease()` over the release history), `screenshots.js` (the screenshot names, sizes, and
  per-locale files), `guideSource.js` (renders `docs/HOW-TO.md` and `docs/HOW-TO.<locale>.md` with
  markdown-it at build time into sections with stable ids, checks their structural parity, and reads
  the demo's routes), `guidePresentation.js` (the guide's presentation layer by section id:
  screenshot, diagrams, demo route, self-hosted note — never guide text), `guideLinks.js` (the guide
  section ids the product page's sections and access cards link to), `src/` (`content.js` holds
  the landing's language-neutral structure — section ids, icons, screenshot names, links, the page
  addresses, and the demo address with `?lang=` and a route — and `locales/en.json` and `uk.json` all
  the copy of both pages, loaded by `i18n.js` over the application's `client/src/i18n/core.js`;
  `main.js`/`App.vue`/`FeatureSection.vue` are the product page and `guide.js`/`GuidePage.vue` the
  guide with `GuideToc.vue`, `GuideExtras.vue`, and `GuideDiagram.vue`; both pages share
  `SiteNav.vue`, `SiteFooter.vue`, `LanguageMenu.vue` (the language dropdown), `ScreenshotFigure.vue`,
  `ScreenshotLightbox.vue` (the screenshot viewer, wired by `screenshotViewer.js`), and
  `landing.css`; the bundled Geist typeface is imported in each entry, and the screenshots are in
  `src/assets/screenshots/<locale>/`), `public/` (favicon and Open Graph image), and `scripts/`
  (`capture-screenshots.mjs`, which photographs the built public demo in every locale, and
  `render-social-images.mjs`, `npm run landing:social`, which renders and checks the social preview images).
- `test/landing.test.js` — landing release resolution, site address, documentation links, landing
  message parity and compilation, the approved sections, access cards, and guide links with the stated
  limits of roles, tokens, MCP, AI, and the demo, the screenshot set and sizes of every locale, the social preview
  images, the page addresses and shell metadata of every page and locale, and the user guide:
  its sources, the same section ids in every language, structural drift that fails the build, safe
  Markdown rendering and links, valid presentation metadata and demo routes, and no guide text copied
  into the landing sources;
  `test/e2e/landing.spec.js` — the built landing page under a Pages-style base path, in English and
  Ukrainian: the language dropdown that opens `uk/` and back, metadata, localized screenshots, and Try
  Demo's localized address;
  `test/e2e/public-pages.spec.js` — the six public addresses as a crawler reads them (raw HTML
  metadata, `hreflang`, and each 1200 × 630 PNG preview under the base path), the one shared demo
  bundle, and each address opening in its own language over a stale saved choice;
  `test/e2e/guide.spec.js` — the built user guide under the base path: the landing links, metadata,
  accessibility, anchors and reloads, the desktop and phone tables of contents, screenshots and the
  viewer, diagrams, tables and code on phones, Try this in Demo and the self-hosted notes, the language
  change that keeps the section, the language across landing, guide, and demo, and every viewport.
- `test/demo.test.js` — the public demo data layer in Node: deterministic fixture, seeded content,
  the same structure in every locale and the Ukrainian texts, isolation of changes, the sql.js
  adapter, the demo photo and private-data checks, the fixture template and checklist the tour opens, retiring and restoring through the shared lifecycle service,
  and the guided tour's copy and action label rules;
  `test/e2e/demo.spec.js` — the built demo inside the landing build: no server requests, photos,
  temporary changes and Reset demo, reloaded deep links, unavailable features, no bundled secrets,
  older `?lang=` links moving to the locale address, and the language change that seeds the demo again;
  `test/e2e/tour.spec.js` — the demo's guided tour: every chapter pressed scene by scene, scenes
  that wait for their action, Auto Play with Pause/Resume, idempotent Replay/Back/Next, close,
  failing scenes, the inverse theme, the keyboard, the tour on the Ukrainian inventory, a language
  change during the tour, reduced motion, the compact phone presenter, and its absence from the
  self-hosted app.
- `docs/README.md` — documentation layout and conventions.
- `docs/HOW-TO.md` — quick user guide for the current application, the canonical English text of the
  public user guide.
- `docs/HOW-TO.uk.md` — its Ukrainian translation, the Ukrainian public user guide.
- `docs/ROADMAP.md` — the short overview of planned features, linking to their GitHub Issues.
- `docs/features/` — permanent documents for implemented features, with `README.md` as their index.
- `docs/changes/` — dated records of completed repository changes.
- `data/` — local runtime data; SQLite files and backups are ignored by Git.
- `dist/` — output from `npm run build`; generated automatically and ignored by Git.
- `.npmrc` — project npm settings that must travel with the release archive and the build context.
- `eslint.config.js` — recommended ESLint rules for JavaScript and Vue files, plus browser and Node.js globals.
- `vite.config.js` — Vue plugin and development proxy configuration.
- `README.md` — setup, production, and backup instructions.

## Frontend localization

The interface is localized with `vue-i18n` (Composition API) in English and Ukrainian. These rules
are mandatory for all frontend work:

- Never hardcode user-facing text in Vue templates or client JavaScript: labels, headings, buttons,
  placeholders, `title`/`aria-label`/`alt` text, empty states, confirmations, prompts, and notices all
  come from translation keys (`const { t } = useI18n()` in scripts, `$t()` in templates, and
  `<i18n-t>` when markup such as `<code>` or a link sits inside a sentence).
- Every new key gets both an `en` and a `uk` value in the same change. Group keys by feature
  (`items.fields.purchasePrice`, `cloud.backupNow`) and reuse `common.*` for generic actions such as
  `common.save`, `common.cancel`, `common.delete`, `common.edit`, and `common.close`.
- Use vue-i18n pluralization for counts (`t('items.count', n)`): English messages have two forms,
  Ukrainian messages three (`one | few | many`). Never build plurals with English-only ternaries.
- Show dates, numbers, money, and file sizes through the formatters in `client/src/i18n/index.js`;
  never change stored values or API formats for display.
- Never translate user data: item, category, and field names, descriptions, locations, entered
  values, serial numbers, and imported data are shown exactly as stored.
- Server errors arrive as `{ code, params }` and are shown through `translateError` (and success
  notices through `translateNotice`) from `client/src/i18n/index.js`; `api()` already throws an
  `ApiError` whose message is translated. Dynamic values travel as parameters, a count as
  `params.count` for pluralization, and a nested reason as a `{ code, params }` parameter.
- `test/i18n.test.js` fails when the two locales do not define the same keys or a message does not
  compile, and `test/errors.test.js` fails when a code used in `server/src` or `shared` has no message;
  keep both passing.
- These rules cover the application in `client/` and the public landing page in `landing/`, whose
  copy lives in `landing/src/locales/<locale>.json` (its own messages, the application's locale codes,
  rules, and storage key). The public demo inventory in `client/src/demo/fixture.js` is invented sample
  data, not user data: it carries its display text for every supported locale under stable semantic
  keys, and the guided tour identifies entities by those keys, never by English text.

## Data model and important constraints

- `categories` group items; a category used by any item cannot be deleted.
- `custom_fields` belong to a category and have the type `text`, `number`, `date`, `boolean`, or `color` (the `CHECK` is built from `FIELD_TYPES`; version 10 rebuilt older tables to widen it).
- `items` have a UUID, category, basic text attributes, a non-null `is_new` flag (`0`/`1`, a boolean in the API), a nullable `condition_grade` limited by a `CHECK` to `broken`, `poor`, `fair`, `good`, or `excellent`, the free-text `condition_notes`, and timestamps. New, the grade, and the notes are independent; `item_templates` has the same three columns. `items.lifecycle_status` is `active` or `retired` (`CHECK`), with the retirement columns (`retired_at`, `retired_reason` limited by a `CHECK`, recipient, note, and text snapshots of the last effective location and the former container). A container and everything inside it always share one lifecycle status, and every list, count, hierarchy, Dashboard figure, parent candidate, and new checklist run defaults to active items. `item_templates.is_new` is nullable: `NULL` means the template sets no New default. `items.source_url` (version 11) is the optional validated product page address; it is a reference only and never fetched in the background. `items.location_detail` (version 12, also on `item_templates`) is the optional Specific location within the broad `location`; like the location it is displayed from the outermost container (`effective_location_detail`), and a request that omits it keeps the saved value. `items.quantity` (version 16) is a non-null integer from 1 (the default) to `MAX_ITEM_QUANTITY`: one record stands for that many identical units and is always moved, lent, retired, and checked as a whole. An item with a quantity above 1 never has children and an item with children keeps 1; every new way of setting a parent or a quantity must go through `assertSingleUnit()`/`assertQuantityFits()` of `ItemService`. Counts are counts of records; only the Dashboard's `physicalUnits` adds up quantities. The purchase price is the total for the record. `item_templates.quantity` is nullable (not set), and `checklist_run_items.quantity_snapshot` keeps what a run expected.
- `item_field_values` store custom field values as text; booleans are normalized to `"1"` or `"0"`, and colors to the canonical JSON `{"key":"brown","hex":"#795548"}` (`key` a preset or `custom`).
- `item_templates` and `item_template_field_values` store user-defined presets for new items. A template is never an item; deleting its category sets `category_id` to NULL, and template values of deleted fields are ignored when read.
- `database_metadata` holds exactly one row: the database UUID, name, `created_at`, `last_updated_at`, and a mirror of `PRAGMA user_version` (the schema version source of truth). Triggers advance `last_updated_at` on every write to the tables in `TRACKED_TABLES` in `server/src/db.js`; a new inventory table must be added there.
- `custom_fields.uuid` is the identity of a field outside its database (report presets refer to it). A trigger sets it on insert; never derive, copy, or change it.
- `item_relations` (version 17) stores Related Items: one row per unordered pair of items, smaller id first (`CHECK (item_a_id < item_b_id)`, `UNIQUE (item_a_id, item_b_id)`), cascading on item deletion. A relation is never containment and never changes either item or its history.
- `item_photos` stores metadata and BLOB data in the same database. The API accepts up to 10 JPEG/PNG/WebP/GIF files of 15 MB each. `sort_order` (`0..n-1`, unique per item) is the persisted photo order, and the first photo is the cover: there is no cover flag. Every thumbnail query uses `coverPhotoIdSql()` from `server/src/repositories/itemPhotoRepository.js`.
- Foreign keys are enabled. Related fields, values, and photos are deleted according to their `ON DELETE` rules; do not bypass those rules with manual operations.
- `DATA_DIR` changes the persistent data directory. Tests must use a temporary directory instead of the working database in `data/`.
- Accounts, sessions, API tokens, one-time codes, and the security audit trail live in `DATA_DIR/auth.sqlite`, never in the inventory database: inventory backup, restore, and reset must never read or change it, and it has its own `user_version` migrations in `server/src/auth/authDatabase.js`.

## Working on changes

- Before editing, read the related Vue components, API routes, schema, and tests so the end-to-end contract remains intact.
- Preserve the existing compact style and use installed dependencies. Add a dependency only when it clearly simplifies the implementation needed now.
- Every new API route needs an entry in `server/src/auth/routePolicy.js` with an explicit permission (never derived from the HTTP verb) and a row in the matrix of `docs/features/authentication-and-access.md`; `test/auth-policy.test.js` fails otherwise. Hide what a role cannot use with `can()` and `meta.permission`, but never rely on that: the server decides.
- Validate data on the server. Return API errors as `{ "error": { "code": "...", "params": {} } }` by throwing
  `httpError(status, code, params)` or the shared `AppError`; never send human-readable text from the server.
  Add every new code under `errors` (or `notices` for success messages) in both `en.json` and `uk.json`.
- Schema changes must be safe for existing `data/inventory.sqlite` databases; do not rely only on creating a fresh database.
- Keep the application suitable for self-hosted use without external runtime services.
- Do not manually edit `dist/`, `node_modules/`, or SQLite files.
- Do not expand task scope with unrelated refactors. If repeated code is already obstructing the requested change, extract only the smallest useful shared part.

## Task documentation

- After completing any task that changes repository files, create a Markdown record in `docs/changes/` describing what was implemented and when.
- Name records `YYYY-MM-DD-short-description.md` and write them in English.
- Include the completion date, resulting project version, a concise summary of the implementation, and the verification performed, including the Playwright result.
- Keep planned work and future specifications in GitHub Issues; keep completed implementation records in `docs/changes/`.

## Roadmap overview maintenance

`docs/ROADMAP.md` is the concise, human-friendly overview of planned features. GitHub Issues are authoritative for every task's status, scope, dependencies, and acceptance criteria; the roadmap only summarizes and links to them.

- When a planned feature's issue is opened, closed, dropped, reprioritized, or materially changes its dependencies, update the corresponding roadmap entry in the same change (or the next change that touches the repository, when the issue changed on GitHub alone).
- Keep each entry limited to its feature, a one-line summary, status, dependencies, and the issue link. Never copy checklists, requirements, or acceptance criteria into the roadmap.
- Do not list completed features as planned work; their current behavior belongs in `docs/features/`.

## User guide maintenance

`docs/HOW-TO.md` is the canonical quick user guide for the current application. Keep it true.

- Every new user-facing feature must update the guide before the task is considered complete.
- The guide is also the public user guide on the landing site (`landing/guide/`), rendered from the
  Markdown at build time. Every change to `docs/HOW-TO.md` updates its translation
  `docs/HOW-TO.uk.md` in the same change: the same headings at the same levels and in the same order,
  the same section numbers, and the same tables and code blocks per section; only the prose is free.
  The landing build and `test/landing.test.js` fail on any drift and name the section. Section ids
  come from the English headings, so renaming an English heading changes a public anchor: update
  `landing/guidePresentation.js`, which the build checks, and the guide's in-page links.
- Never copy guide text into the landing sources; the Markdown is its only source.
- Any change to navigation, labels, workflows, validation, limits, backup behavior, security assumptions, or visible limitations must update the affected section in the same change. Removed or renamed features must be removed or renamed there too.
- Verify every instruction against actual working behavior. Never document planned functionality as implemented.
- This is an additional step, not a replacement for the permanent feature document in `docs/features/`.
- Pure internal refactoring with no observable behavior change needs no guide edit. A task whose user-facing documentation is knowingly stale is not complete.

## Task lifecycle

Every numbered task is a self-contained GitHub Issue; the repository holds no Markdown task files or drafts. The workflow is: an approved feature concept becomes a GitHub Issue with its requirements and acceptance criteria → the agent implements it on its own branch named after the issue number (see Git below) → tests, documentation, and the pull request that references the issue are reviewed → the pull request is merged → the issue is closed. An issue is a working specification, not a completion record.

Before treating a feature task as finished:

1. implement the requested behavior;
2. run the relevant tests and verification;
3. create or update its permanent feature document in `docs/features/`, describing the resulting implementation rather than the plan;
4. add or update its entry in `docs/features/README.md`, the index of implemented features;
5. update `docs/HOW-TO.md` when the change is visible to users or operators;
6. remove its entry from `docs/ROADMAP.md` when it had one;
7. include the documentation updates in the same commit as the feature whenever practical.

Safety rules:

- Never mark an incomplete, partially implemented, failed, blocked, or uncertain task as done, and never close its issue; report what is missing instead.
- When a requirement turns out to be missing or wrong, improve the GitHub Issue rather than writing a Markdown task file.
- Never treat the task text as evidence that something is implemented; verify it against the code and the tests.
- When a change modifies an already documented feature, update that feature document instead of adding a second one.
- A small fix needs a new feature document only when it introduces behavior that no existing document covers.
- These steps are in addition to the `docs/changes/` record, not a replacement for it.
- If committing is not authorized for a given task, still prepare the complete working tree and report the files that are ready to commit. The Git rules below remain authoritative.

## Versioning

- Follow Semantic Versioning, with `package.json` as the source of truth. Keep the version in `package-lock.json` synchronized.
- The MVP version line starts at `0.1.0`.
- Increment the patch component (`0.1.x`) for fixes, maintenance changes, and small features.
- Increment the minor component (`0.x.0`) for substantial improvements or meaningful new features.
- Documentation-only changes normally do not change the version. They may increment the patch or minor component when they materially change the project structure, development workflow, or product contract.
- Reserve `1.0.0` for an explicit decision that the product is ready to leave the initial MVP version line.
- Decide and apply the version change as part of the task, in the task's own branch, before writing its completion record and creating the commit. The version bump, the `shared/release-history.json` entry, and the completion record travel together, so merging the branch brings a complete release to `master`.
- One version is one release: each version gets exactly one release-history entry and one tag, and it is published only from `master` (see Git below).
- Before choosing a new version, find the highest version already taken: the `package.json` version on an up-to-date `origin/master` and in the head branch of every open pull request (`gh pr list --state open --json number,headRefName`, then `git show origin/<branch>:package.json` after `git fetch`). Increment the patch or minor component from that highest version, not only from `master`, so parallel branches never claim the same version.
- Before merging, check that the branch's version is still the next one: if `master` reached that version or a later one while the branch was open, move the branch to the next free version and update its release-history entry and completion record.

## Browser test coverage

Playwright is the browser-level safety net for user-facing behavior. It complements the API tests in `test/e2e.test.js`; do not duplicate detailed API validation there in the browser suite.

- Every new user-facing feature must add a Playwright test or update an existing one covering its primary browser workflow.
- A feature is not complete while its browser behavior has changed and the relevant Playwright coverage has not been updated.
- Run `npm run test:e2e` during development once the implementation is integrated, and again as one of the final checks.
- Locate elements by accessible role, label, and visible name. Add a stable test ID only when the interface offers no user-facing locator.
- Never use fixed sleeps; wait for observable UI state. Keep tests independent and give created records unique names.
- In Linux headless Chromium desktop tests, a new page can retain the pointer at `(0, 0)`. This expands the folded-hover sidebar, which intentionally overlays controls on the left of the page. After a direct `page.goto()` to a page with such controls, move the pointer into the page work area (for example, `await page.mouse.move(600, 400)`) before the locator action.
- The suite uses a temporary SQLite database and its own ports. It must never touch `data/inventory.sqlite`.
- `playwright.config.js` has two projects. `tour` holds `tour.spec.js`: it plays on the in-browser demo, so its tests run in parallel. `app` holds every other spec, and those share the database and run one at a time. The release workflow runs each project as its own job. A spec that touches only the demo may join `tour`. A spec that uses the API or the shared database must stay in `app`.
- Run `npx playwright install chromium` once before the first run in a new environment.

## Verification

After a change, run checks appropriate to its scope. The final verification sequence for a feature is:

```bash
npm run lint
npm test
npm run build
npm run test:e2e
```

After a change in `mcp/`, or in an Atlas read endpoint its tools use (items, item details and
history, categories and fields, the Dashboard, capabilities), also run `npm run mcp:test` (once
`npm run mcp:install`); it starts a real Atlas.

`npm run test:e2e` also builds and checks the landing page. After a visible interface change, re-run
`npm run landing:screenshots` when the landing screenshots no longer match the application.

`npm run lint` checks JavaScript and Vue files with the recommended ESLint and `eslint-plugin-vue` rules. `npm test` checks the main API flow against an isolated temporary database. `npm run build` verifies that the Vue client compiles. `npm run test:e2e` runs the Playwright workflows in Chromium against an isolated application. For UI changes, also verify the relevant flow manually with `npm run dev` when the environment permits it.

## Git

- Start every new task from the project issues on its own branch created from an up-to-date `master`, unless the user explicitly says to work on the current branch.
- Name the branch `<type>/<number>-<short-task-name>`, where `<type>` is `feature`, `bugfix`, or `techdebt`, `<number>` is the GitHub issue number, and `<short-task-name>` is the task name in lowercase kebab case (for example, `feature/23-local-network-access`). If the task has no number or its type is unclear, ask the user before creating the branch.
- Title the pull request with the same parts: `<type>: #<number> <Task name>` (for example, `feature: #23 Local network access`).
- After updating the version when applicable and writing the completion record, create a local Git commit with a short, meaningful message written in English.
- Tag only commits on `master`; never tag a task branch. Pushing a `v<version>` tag publishes a release, and `.github/workflows/release.yml` refuses a tag whose commit is not on `master`.
- When a task updates the project version, create the local tag `v<version>` (for example, version `0.10.0` uses tag `v0.10.0`) on the commit that brings the change to `master`:
  - for a task done in a branch, on the merge commit of its pull request, after the merge and after updating the local `master`;
  - for a task done directly on `master`, on the task commit immediately after committing.
- Push a release tag only after the `master` commit it points to has been pushed.
- Commit only files that belong to the current task; do not include unrelated or pre-existing user changes.
- Never run `git push`. The user always pushes commits themselves.
