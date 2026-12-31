# Item reports (text and Markdown)

## Summary

The report engine turns the complete result of an Items search — its search text, filters,
lifecycle view, and sort, across every page — into a formatted UTF-8 plain-text (`.txt`) or
GitHub-flavored Markdown (`.md`) document. It is read-only, runs on the server (and in the public
demo's in-browser backend), and has no hardcoded categories or field names: it works on any
inventory, including a fresh installation with no categories. This is Phase 01 of the Report
Generator (#129); Phase 02 (#130) is the [Report Generator](#report-generator-items-page) of the
Items page, which previews, copies, and downloads these reports, and Phase 03 (#131) its
[saved presets](#saved-presets).

## API

Both routes are `POST` because they carry a structured body; neither writes anything. They need
`inventory:read`: Administrators, Viewers, and read-only or read-and-write API tokens may call them.
A browser session sends the anti-CSRF header like every other `POST`; an API token needs none.

### `POST /api/items/report/fields`

Body `{ "query": { … } }` (the same query as below; optional). Answers what a report of that query can
show:

```json
{
  "total": 42,
  "lifecycle": "active",
  "coreFields": [{ "key": "core:name", "type": "text", "required": true, "sensitive": false, "numeric": false }, "…"],
  "customFields": [
    { "key": "field:12", "ref": "field:9b2f6c1e-…", "fieldId": 12, "name": "Brand", "type": "text", "categoryId": 3, "categoryName": "Cameras", "itemCount": 17 }
  ],
  "presets": { "quick": ["core:name"], "standard": ["core:name", "core:category", "core:condition", "core:isNew"] },
  "formats": ["txt", "md"], "layouts": ["list", "table", "records"], "widths": [80, 132, "auto"],
  "limits": { "maxRecords": 10000, "maxBytes": 8388608, "maxFields": 40, "maxTitleLength": 120,
    "defaultPreviewRecords": 25, "maxPreviewRecords": 100, "maxAutoWidth": 240 }
}
```

`customFields` lists every custom field of the categories that have at least one matching item, each
with its own id, category, and the number of matching items of that category, sorted by category
name and field id. It is read with two grouped statements whatever the inventory size. The interface
names core fields itself (`items.fields.<key>`, `report.fields.<key>`), as it does for the Items
columns.

### `POST /api/items/report`

| Property | Default | Meaning |
| --- | --- | --- |
| `query` | `{}` | The Items query: `search`, `categoryId`, `condition`, `colorField`, `color`, `lifecycle`, `sort`, `direction`, and, for `scope: "page"`, `page` and `pageSize`. Each value is a string or a number of at most 1,000 characters. Any other key — including the Items page's visible `fields` — is refused (`REPORT_QUERY_INVALID`). |
| `scope` | `all` | `all`: every matching record across pages. `page`: exactly the Items page `page` of `pageSize` (1–100, default 12). |
| `preset` | `standard`, or `custom` with `fields` | `quick` (Name), `standard` (Name, Category, Condition, New; plus Status when the lifecycle view is `all` or `retired`), or `custom`. |
| `fields` | — | The ordered field keys of a custom report: 1–40 different keys, `core:name` among them. |
| `format` | `txt` | `txt` or `md`. |
| `layout` | `table` | `list` (Simple List), `table`, or `records` (Record Blocks). |
| `title` | localized *Inventory report* | One line of at most 120 characters. |
| `width` | `80` | TXT only: `80`, `132`, or `"auto"`. |
| `header`, `footer` | `true` | Metadata header (generated, record count, scope, sort) and the closing line. |
| `includeFilters` | `false` | Also print the search text, category, Condition, and color filter in the header. Off by default because a search text or filter can itself be sensitive. |
| `numbering` | `false` | Number the records. |
| `hideEmpty` | `false` | Omit missing values (List, Record Blocks) and columns with no value in any record (Table). |
| `groupByCategory` | `false` | One section per category (by category id, sorted by name, then id); the order inside each follows the sort, and numbering continues across sections. |
| `locale` | `en` | `en` or `uk`: the labels and the localized values (grades, Yes/No, New/Used, colors, reasons). |
| `timeZone` | `UTC` | An IANA time zone for the generated time and timestamps. |
| `preview` | off | `true` (25 records) or `{ "limit": 1–100 }`: render only the first records. |

Every option is validated; an unknown property or value is refused with `REPORT_OPTION_INVALID`
(`params.option`), never ignored. The answer:

```json
{
  "format": "txt", "layout": "table", "mimeType": "text/plain; charset=utf-8",
  "fileName": "Inventory-report-2026-12-19.txt", "generatedAt": "2026-12-19T12:00:00.000Z",
  "timeZone": "UTC", "locale": "en", "scope": "all", "lifecycle": "active",
  "count": 42, "total": 42, "preview": null,
  "columns": [{ "key": "core:name", "label": "Name", "shown": true },
    { "key": "field:12", "label": "Brand", "shown": true, "keys": ["field:12", "field:31"], "fieldIds": [12, 31] }],
  "bytes": 5120, "content": "…"
}
```

`count` is the number of records in the report (the whole matching set, or the page), `total` the
number of matching items. `columns` lists every selected column in order; `shown` is `false` for a
column that `hideEmpty` left out of a table because no rendered record has a value in it. A preview
decides this from the records it shows, so a column it hides may still appear in the full export.
A preview answers `preview: { shown, count, truncated, exportable }` and its text ends with a
localized marker (*Preview: the first 25 of 1,234 records …*). When the result is above the
full-export record limit, `exportable` is `false` and the marker says so and asks to narrow the
search or filters instead of promising the full report. The file name is the title
with path and reserved characters removed, plus the date in the report's time zone; `.txt` and `.md`
are always UTF-8 with `\n` line endings and a final newline.

## Query and order

The report reads exactly what the Items list shows. `ItemService.listCriteria()` turns the query
into the list's filter and sort, and `ItemRepository` builds one WHERE clause and one ORDER BY for the
list page, its count, and the report alike: the same free-text search (including text custom fields
and the effective Specific location), category, Condition (or *Not set*), color group (or *Not set*,
or every Custom shade), lifecycle view (Active by default; an unknown view is refused, never widened),
and sort with empty values last and the item id as the final tie-breaker. Locations are the
effective (inherited) ones. The page size and the visible columns of the Items page are not part of
a report: its fields are chosen separately.

## Field identity

- **Core fields** have stable keys `core:<attribute>`: `name`, `category`, `description`, `condition`,
  `conditionNotes`, `isNew`, `quantity`, `lifecycle`, `location`, `locationDetail`, `storedInside`, `relatedItems`,
  `purchaseDate`, `purchasePrice`, `serialNumber`, `transferredTo`, `sourceUrl`, `retiredAt`,
  `retiredReason`, `retiredRecipient`, `retiredNote`, `created`, `updated`. Photos, ids, and other
  internal columns are not reportable. `relatedItems` lists the direct [Related Items](related-items.md)
  by name (`; ` between them, a retired one labeled), read with one statement per batch.
- **Custom fields** are `field:<id>`, one field of one category. A rename changes the label, never
  the key; a deleted field is refused with `REPORT_FIELD_NOT_FOUND` and is never replaced by another
  field of the same name. The Items view's merged column keys (`custom:<type>:<name>`) are derived
  from names and are not accepted.
- A custom field also has a **durable reference** `field:<UUID>` (`ref`, `customFieldRef()`), which
  `fields` accepts in place of the key. The UUID is `custom_fields.uuid` (schema version 15): random,
  given by a trigger when the field is created, and kept by a rename, a backup, and a restore. A field
  of another database, one that reused the number after an older backup was restored, and one created
  at the same moment in a copy of the same database all have another UUID, so a request or a preset
  made for the first is refused or reported as missing. The Report Generator and the presets use only
  references.
- The migration gives existing fields a random UUID as well, never one derived from the id and the
  creation time, which two copies could share. A backup made before version 15 therefore gives its
  fields new UUIDs each time it is restored, and presets report the fields they had as missing.
- Selected custom fields of different categories with the same name (ignoring case) and type share
  one column labeled with the first selected field's name; `columns[].fieldIds` lists them. A column
  holds at most one field of each category, so every item shows the one field of its own category.
  Two fields of one category never share a column, even when their names differ only in case (the
  database folds the case of ASCII names only, so *Рік* and *рік* can coexist in one category).
- Labels that clash, ignoring case, get the translated type: *Year (Number)*, *Year (Text)*; labels
  that still clash also get the first field id: *Рік (Number) #12*, *рік (Number) #13*.
- Custom labels are normalized like values and folded onto one line, at the column boundary and
  without renaming the stored field: escape sequences, controls, and bidirectional overrides go,
  tabs and line breaks become spaces. A label left empty is shown as its type and id (*Text #14*).
- **Sensitive fields** — description, Condition Notes, Location, Specific location, Stored inside,
  purchase date and price, serial number, Transferred To, Source URL, and the retirement recipient
  and note — are marked `sensitive` and are never part of a system configuration; they appear only
  when a caller lists them.

## Values

- **Value** — printed as stored after normalization. **Missing** — the field applies but nothing is
  saved: `-` in TXT, `—` in Markdown. **Not applicable** — a custom field of another category, or a
  retirement detail of an active item: blank in tables and omitted in lists and record blocks.
- `false` and `0` are values (*No*, *Used*, `0`), never missing.
- Dates (`purchaseDate`, custom dates) are printed as stored (`YYYY-MM-DD`). Timestamps (`created`,
  `updated`, `retiredAt`) are `YYYY-MM-DD HH:MM` in `timeZone`. A purchase price is its stored amount
  and currency (`149.90 EUR`); custom numbers are printed as stored. Nothing is rounded, converted,
  or invented.
- Grades, New/Used, Yes/No, lifecycle statuses, retirement reasons, and preset colors use the
  interface translations of `locale` (a custom color is *Custom #A08C75*); user data is never
  translated.
- Normalization removes terminal escape sequences (CSI, OSC), C0/C1 control characters, and
  bidirectional overrides, turns tabs into spaces and `\r\n`/`\r` into `\n`, and drops trailing
  spaces. Line breaks inside a value are kept.

## Renderers

`buildReportModel()` turns the rows into one normalized model (title, header rows, footer, preview
note, columns, optionally grouped records, each cell with its text and state). Two pure renderers
draw it; a preview and a full export go through the same model and renderer.

### Plain text

- Widths are display cells, not string lengths: grapheme clusters are measured as units, combining
  marks and zero-width characters take none, East Asian wide and fullwidth characters and emoji take
  two (`server/src/reports/textLayout.js`).
- **Table**: ASCII borders (`+`, `-`, `|`, `=` under the header); text left-aligned, numbers and
  prices right-aligned; every row, header, and continuation line has the same width and its borders
  in the same cells. A table with any multi-line row separates its rows with a border line.
- Column widths: each column wants its widest line, at most 60 cells, and needs at least its
  header's longest word (up to 10) or 4 cells. When the wanted widths do not fit, they are cut to the
  highest common level that fits, so short columns keep their full width. When even the minimum
  widths do not fit, the report is refused with `REPORT_LAYOUT_TOO_WIDE` (`width`, `required`) and
  the guidance to choose fewer fields, a wider width, or Record Blocks — nothing is ever clipped.
- Values wrap at spaces; a word wider than its column is broken at grapheme boundaries without
  losing a character.
- **Record Blocks**: the record's name as its heading, then aligned `Label : value` lines, with
  wrapped values continuing under their first line; labels take at most 40 % of the width.
- **Simple List**: `1. Name | Label: value | …` (or `- ` without numbering), wrapped with a hanging
  indent.
- **Width**: `80` and `132` are hard limits; `auto` fits a table to its content and wraps headings,
  lists, and blocks only beyond 240 cells.

### Markdown

- GFM pipe tables with `---:` for numeric columns, ordered or bullet lists, and `##`/`###` record and
  group headings.
- Every value is escaped so it stays literal text: `\`, `` ` ``, `*`, `_`, `[`, `]`, `<`, `>`, `|`,
  `~`, `&`, and `$` (math) everywhere, and `#` in headings. No link, image, emphasis, code, raw HTML,
  entity, or cell break can be injected. A value never starts a line, so block syntax cannot begin
  there. Bare web addresses may still be shown as links by GitHub's autolinking.
- A line break inside a value is written as `<br>`, the only markup added inside text, so a
  multiline value never splits a table row or list item; runs of spaces are kept with `&nbsp;`.

## Limits, consistency, and errors

- A full export refuses more than 10,000 records with `REPORT_TOO_MANY_RECORDS` (`count`, `max`) and
  a document above 8 MiB with `REPORT_TOO_LARGE`; narrowing the query, the page scope, fewer fields,
  or a preview still works. A partial result is never presented as complete.
- The size is enforced before the work, in three steps, each refusing with `REPORT_TOO_LARGE`:
  1. **Before a row is read**, one statement measures the range the report covers (the whole result,
     the page, or the preview) in stored UTF-8 bytes, without loading any text. The text of the chosen
     columns must not exceed 8 MiB, since the report prints it in UTF-8 (less the controls that
     normalization removes); all the text the batches will read, printed or not, must not exceed
     twice that. Sizes are `LENGTH(CAST(value AS BLOB))`: `LENGTH()` of a text counts characters only
     up to the first NUL, which stored text may contain, and would undercount it.
  2. **While reading**, a batch loads only the long free-text columns the report shows (description,
     Condition Notes, Source URL, retirement note); the others are not selected. Custom values are
     read only for the chosen fields.
  3. **While rendering**, every line goes through one running size; padding, wrapping, and Markdown
     escaping stop as soon as the report passes 8 MiB, instead of building the rest. The exact UTF-8
     size of the finished text is checked last.
- Rows are read in batches of 500 in the list's order, and the custom values of each batch in one
  statement, all inside one read transaction, so every batch comes from the same snapshot. Nothing
  is read per item. Measured in `test/report.test.js` (in-memory SQLite, a 132-wide table of six
  fields): 500 records in 6 statements (~0.1 s, 28 KB), 1,000 in 8 (~0.1 s, 56 KB), and 10,000 in 44
  (~1.5 s, 570 KB).
- Generation is synchronous and bounded by these limits; a request that is abandoned simply has its
  answer discarded. The report text is never logged or stored.
- Validation codes: `REPORT_OPTION_INVALID`, `REPORT_QUERY_INVALID`, `REPORT_FIELDS_INVALID`,
  `REPORT_FIELD_NOT_FOUND`, `ITEM_LIFECYCLE_FILTER_INVALID`, plus the limit codes above.

## Report Generator (Items page)

The **Report** action sits in the Items toolbar beside the selection count, for every account that
can read the inventory (Administrators and Viewers): a labeled button on wider screens and a
document icon, named *Report*, on phones. It opens `client/src/components/ReportGeneratorDialog.vue`
over the list (a large dialog, full screen below `md`); the list keeps its search, filters, sort,
page, selection, and scroll, and focus returns to **Report** on close.

- **Modality.** The dialog is teleported to `<body>`, and while it is open (`reportGeneratorOpen`)
  the shell makes the page underneath inert and hidden from assistive technology, as it does for
  Settings and Item History. Tab and Shift+Tab wrap inside the dialog (`wrapFocus()` in
  `client/src/modalFocus.js`, shared with Item History), and focus that lands outside it comes back
  to the close button. Focus is inside at once — on the close button while the fields load, then on
  the report title. The shell's own dialogs above it (About, What's New, the password confirmation,
  Settings by its address or by Back and Forward) own the keyboard while they are open: the report is
  then hidden and inert, and it comes back with its settings and the focus when they close. Whether
  Settings is open is read from the router's current route, because the dialog sits inside the page,
  whose `useRoute()` is the page route kept under Settings. Escape, the cross, **Close**, and
  the backdrop close it, also while an export runs, which they cancel.

- **Context.** The Items page passes its query when the dialog opens — `search`, `categoryId`,
  `condition`, `colorField`, `color`, `lifecycle`, `sort`, `direction` — never rows, visible
  columns, or the label selection. `reportQueryOf()` in `shared/reportOptions.js` builds the
  report query from that context, leaving out empty values and refusing an unknown key or a malformed
  value, so a filter cannot fall out silently; another screen (Hierarchy, Immersive Mode, the
  Dashboard) can open the same dialog with its own context. A search typed while the list's debounced
  request is still pending is already part of the context, and every count in the dialog comes from
  the server (`/fields` `total`, the preview's `count`), never from the list on screen.
- **Scope.** *All matching records* (the default, with its count) or *Current Items page only* (the
  list's page and page size, with that page's count). The lifecycle view is named above the settings.
  When nothing matches, the dialog says so and still offers a truthful empty report.
- **Settings.** Report title; Quick List, Standard Report, or Custom; Format (TXT, Markdown) and
  Layout (Simple List, Table, Record Blocks) as separate choices; Width (80, 132, Auto) for TXT;
  header, closing line, numbering, hidden empty fields, grouping by category, and the opt-in active
  filters. Defaults: Standard Report, TXT, Table, 80.
- **Fields.** *Customize fields* (or Custom) starts from the fields of the configuration shown. The
  picker offers the core fields (labels from `coreFieldLabelKey()`) and, grouped by category with
  their matching item counts, the custom fields of the matching categories from `/fields`, each
  with its category and type, so same-name fields of other categories or types stay distinct. The
  ordered selection has up, down, and remove buttons (focus follows the moved field), **Reset to
  Standard**, and **Name only**; Name cannot be removed, and at most 40 fields can be chosen. A
  selected field that a later catalog read no longer offers is shown as *Unavailable* and stops the
  preview and export until it is removed or skipped in this report. Sensitive fields carry a badge, and while any of them, or
  the active filters, are in the report a warning lists them.
- **Preview.** A bounded server render (`preview: { limit: 25 }`) in a monospace `<pre>` that keeps
  every space and line and scrolls sideways instead of wrapping. Every answer, success or error, is
  kept with the *settings key* it was made for — the exact request — and shown only while that key
  is current. A change of the settings aborts the preview in flight at once and hides the old one
  (a placeholder shows that it is updating), so a field just removed, a sensitive one among them,
  never appears in a preview presented as current; the next request starts 300 ms after the last
  change. Copy and Download are enabled only with the preview of the current settings. The status line
  says whether the preview is the whole report or its first records; a result above the export limit
  disables Copy and Download and suggests narrowing the query or the page scope. A table too wide
  for its width shows the server's guidance with buttons for 132 characters, Auto, and Record Blocks.
  **Refresh** reads the field catalog and the preview again; catalog reads are numbered and only the
  newest applies. While a read is pending or after it failed, the preview and export wait, and a
  failure is shown with Retry. No renderer runs in the browser.
- **Copy Report / Download.** Each asks the server for the complete report at that moment and uses
  exactly its `content`: Download saves it with the server's `fileName` and `mimeType` (UTF-8),
  Copy writes the raw TXT or Markdown source. The clipboard write starts inside the click
  (`writeClipboard()` in `client/src/textExport.js`, shared with the Inventory Schema Export), so
  Safari accepts it. Without clipboard access (plain HTTP, a refusal) or when the download cannot
  start, the complete text is shown selected in a read-only field for copying by hand; after a
  download, *No file? Show the report text* opens the same field where a browser saves nothing. A
  success message names the record count of the exported report, and when that count differs from
  the preview's, it says the inventory changed and refreshes the preview.
- **Export lifetime.** One export runs at a time, with its own abort controller, and the settings are
  locked (a disabled `<fieldset>`) while it runs, so its result always matches them. It stays live
  only while it is the dialog's current export: closing the dialog, a data change, a demo reset, or a
  lapsed session (`onDataChanged()`) cancels it. A cancelled export aborts its request, refuses the
  text the clipboard is waiting for (a `ClipboardItem` gets a rejected promise, `writeText()` is
  never called), saves no file, and shows nothing. The message, the manual-copy text, and the
  downloaded text are kept with the settings key of their export and disappear when the settings
  change. After a data change or a lapsed session, the dialog sets its fields and preview aside and
  asks to read them again instead of retrying by itself.
- **No report is stored.** Settings live only while the dialog is open, unless an administrator saves
  them as a preset.
- The report requests are `POST`s that only read: they are sent with `readOnlyPost()` from
  `client/src/api.js`, so they do not tell `onDataChanged()` listeners that data changed, and the
  public demo runs the whole dialog on its in-browser backend without any server request.

## Saved presets

A preset is a named configuration of the Report Generator that belongs to the **installation**: every
account and device sees the same presets, whichever inventory database is open. It holds its name, the
ordered field references (Name among them), `title`, `format`, `layout`, `width`, `header`, `footer`,
`includeFilters`, `numbering`, `hideEmpty`, and `groupByCategory`. It never holds a search, filter
values, the scope, a report, item data, or anything about an account. A new installation has none;
Quick List and Standard Report stay built in and immutable.

### Using and managing them

- **Report Generator** (`ReportPresetBar.vue`): **Saved preset** applies one as a Custom configuration.
  The query, the scope, and the list stay as they are, and nothing is copied or downloaded. The usual
  warning names its sensitive fields at once. After a change, *Changed since … was applied* offers
  **Apply it again**. With `settings:manage` there are also **Save as preset…** and, for a changed
  preset, **Update**. The list is read when the dialog opens and on **Refresh**; if it cannot be read,
  Retry is offered and the report works without it.
- **Settings → General → Report Presets** (`ReportPresetsSettings.vue`, `settings:manage`): the
  built-in configurations (Duplicate only) and the presets (Edit, Duplicate, Delete with a
  confirmation), **New preset**, and a form with the same field picker and options as the report. Its
  fields come from every category, whether or not an item uses it.
- **Fields the report cannot show.** A field of a category without a matching item, a deleted field, and
  a field of another database keep their place in the selection. Applying the preset marks them
  *Skipped*, names them in a warning, and makes the report without them; **Remove them from the
  selection** drops them. The preset itself changes only when someone saves it. Settings counts the
  fields that the open database does not have. A missing field is described by the name, type, and
  category it had when the preset was last saved.

### API

| Route | Permission | |
| --- | --- | --- |
| `GET /api/report-presets` | `inventory:read` | `{ presets, customFields }`: the presets by name, each field with its `ref` and `available` and, for a custom field, its current (or last saved) `name`, `type`, and `categoryName`; and every custom field of the open database with its `ref`. |
| `POST /api/report-presets` | `settings:manage` | Creates one from `name`, `fields` (references), and any of the options; answers 201. |
| `PUT /api/report-presets/:id` | `settings:manage` | Replaces the whole preset; `revision` is required. |
| `DELETE /api/report-presets/:id?revision=` | `settings:manage` | Deletes it; answers 204. |

- Unknown properties and invalid values are refused with the report's own codes. A field reference must
  name a core field, a field of the open database, or a field that some preset already stores, which is
  how an edit or a duplicate keeps a missing field; anything else is `REPORT_FIELD_NOT_FOUND`.
- **Names** have 1–80 characters on one line and are unique without regard to case
  (`REPORT_PRESET_NAME_INVALID`, `REPORT_PRESET_NAME_TAKEN`). There are at most 100 presets
  (`REPORT_PRESET_LIMIT`).
- **Concurrent edits conflict; nobody overwrites unseen.** Every save raises `revision`, and a change
  made from an older one is refused with `REPORT_PRESET_CHANGED` (409), one of a deleted preset with
  `REPORT_PRESET_NOT_FOUND` (404). The interface keeps the person's settings, loads the latest version,
  and lets them choose. **Refresh** in the report also reads newer versions, but Update keeps the
  revision that was applied until the person applies the preset again or has seen the refusal; until
  then the dialog says that a newer version exists.
- No API token can change presets, and browser sessions need the anti-CSRF header.

### Storage, backup, and upgrade

- The presets are one document, `{ "version": 1, "presets": [ … ] }`, in `DATA_DIR/report-presets.json`,
  written atomically by the same `JsonFileStore` as the cloud backup settings. It is not in the
  inventory database, so changing a preset does not touch the inventory's *Last updated*, and a future
  database switch (#86) keeps the presets. The Dashboard configuration (#124) can use the same store.
- **Backup:** neither the downloaded nor the cloud backup contains it. Copy the file with the rest of
  `DATA_DIR` to move or fully recover an installation.
- **Restore and reset** leave it as it is, whatever the age of the backup. Fields the new inventory
  does not have become missing; restoring the inventory they belong to brings them back, unless that
  backup is older than schema version 15 (see [Field identity](#field-identity)).
- **Upgrade and restart** keep it. An option missing from a stored preset, or a value this release does
  not know, reads as its default. A damaged file, or one written by a newer format version, is reported
  with `REPORT_PRESETS_UNREADABLE` and is never written over.
- **Demo:** the same service over memory; a reload, **Reset demo**, and a language change start again
  without presets.

## Implementation overview

- `shared/reportPresets.js` — the preset limits, option defaults, and the comparable shape of a
  configuration; `server/src/services/reportPresetService.js` — validation, references, revisions, and
  the document; `server/src/routes/reportPresetRoutes.js` — the four routes.
- `client/src/reportPresets.js` (requests), `client/src/reportFields.js` (field descriptors),
  `ReportFieldPicker.vue` and `ReportFormatFields.vue` (shared by the dialog and the preset form),
  `ReportPresetBar.vue`, and `settings/ReportPresetsSettings.vue`.

- `shared/reportOptions.js` — formats, layouts, widths, scopes, presets, limits, the core field
  allowlist with its `sensitive` and `numeric` flags, and the field key helpers.
- `server/src/services/reportService.js` — request validation, column resolution, the batched read
  in one transaction, the header rows, rendering, and the size check; `fieldsFor()` is the field
  discovery.
- `server/src/services/itemService.js` — `listCriteria()`, `customColumns()`, `readListPage()`, and
  `listedItemResponse()`, shared by the Items list and the report.
- `server/src/repositories/itemRepository.js` — the shared `#criteria()` and `#order()`, `count()`,
  `search()`, `measureReportText()`, `listReportRows()`, and `listMatchingCategoryCounts()`.
- `server/src/reports/` — `reportModel.js` (values, states, grouping, numbering), `textLayout.js`
  (normalization, display width, wrapping), `txtRenderer.js`, `markdownRenderer.js`,
  `reportLines.js` (the running output size), and
  `reportMessages.js`, which reads the labels from the interface locale files
  (`client/src/i18n/locales/*.json`, under `report.*` and the existing field, grade, color, and
  lifecycle keys).
- `client/src/components/ReportGeneratorDialog.vue` — the Report Generator dialog;
  `client/src/pages/ItemsList.vue` opens it with `listQuery()` and the current page, and
  `client/src/textExport.js` holds the clipboard and file helpers.
- `server/src/routes/itemRoutes.js` and `server/src/auth/routePolicy.js` — the two routes with
  `inventory:read`. The public demo builds `ReportService` in `client/src/demo/services.js` over its
  sql.js database.

## Tests

`test/report.test.js` covers display width (Cyrillic, combining marks, CJK, emoji, ZWJ sequences,
flags), normalization of escape sequences and controls, lossless wrapping, Markdown escaping and
hostile values, the six format/layout golden outputs in `test/fixtures/reports/`, strict TXT border
alignment at 80, 132, and Auto, the width refusal, exact parity with the paged Items list for search,
category, Condition, color, lifecycle, core and custom sorts, ties, the effective location, and an
empty result, the page scope, a clean installation, field discovery, merged and told-apart labels,
rename and delete, fields whose names differ only in Unicode case, labels with tabs, escape
sequences, controls, and line breaks, missing, not applicable, false, zero, money, dates, time zones, and multiline
values, sensitive defaults and opt-in filters, grouping, Ukrainian, preview consistency, strict
validation and injection attempts, no writes, the 500/1,000/10,000-record measurements, the record
and size limits (refused from the measurement before any batch is read, unshown long text never
read, rendering stopped by its output size), selected versus rendered columns, the over-limit
preview, the demo, the HTTP contract with CSRF, the Report Generator's query context
(`reportQueryOf()`), and the core field labels in both locales. `test/auth.test.js` checks the
Viewer and a read-only token.

`test/report-presets.test.js` covers the presets: an empty installation, order and every option, strict
validation, names, the limit, revisions, renamed, deleted, and recreated fields, another database and
a reused number, two fields made in the same second in copies of one database, the version 15 migration, damaged and
newer files, references in a report, the demo, and over HTTP two accounts,
a restart, an older backup, a reset, the viewer, CSRF, and API tokens. `test/e2e/report-presets.spec.js`
covers Settings, saving and updating in the report, a viewer on another device, unavailable fields,
conflicts, a failed read, a Ukrainian phone, and the demo.

`test/e2e/report.spec.js` (12 tests) covers the dialog: a filtered, sorted list of 137 items on page 2 whose
complete report (Custom fields reordered, a sensitive field with its warning, a custom title) is
downloaded as TXT with every record in the list's order and aligned borders and copied as Markdown,
with only report requests made and the list's filter, page, and focus kept on Escape; the Retired
view with a search typed just before opening, the Standard status column, the current page scope,
the too-wide guidance, and an explained empty result; the manual-copy fallback without a clipboard;
a Viewer's download; a Ukrainian phone with the compact action, the full-screen dialog, and the
sideways-scrolling preview; the public demo without any server request; a copy still running when
the dialog closes or the session lapses that never reaches the clipboard, through both the
`ClipboardItem` and the `writeText()` path, with no unhandled rejection; a held preview of a field
removed meanwhile that is never shown; the export message and manual text cleared by a settings
change; the keyboard kept inside the dialog over an inert page, also while its fields load; and Settings
reopened by Forward over the report, which hides it and owns the focus and Escape until it closes
and the report returns as it was.
