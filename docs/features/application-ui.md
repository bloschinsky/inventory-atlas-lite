# Application UI: Tabler shell, navigation, and colour modes

## Summary

Every route shares one application shell built on the [Tabler](https://tabler.io) design system:
a folded icon sidebar that expands on hover and on keyboard focus on desktops, an offcanvas
navigation drawer below the `lg` breakpoint, and a light/dark colour-mode switch. All of its text is
translated as described in [`interface-localization.md`](interface-localization.md). Inside the shell,
the items list, the item details page, the item form, the category manager, and the data page use
Tabler page headers, cards, tables, forms, badges, pagination, and empty states.

Tabler ships Bootstrap 5 itself, so Bootstrap is no longer a separate dependency and is present
exactly once in the bundle. No new data, routes, or item operations were introduced; this is a
presentation layer over the existing API, and no CDN or other runtime internet dependency was added.

## User-visible behaviour

### Desktop navigation

- From the Tabler `lg` breakpoint (`992px`) upwards the sidebar rests as a `4rem` icon rail showing
  the product mark and one Tabler icon per destination: **Dashboard**, **Items**, **Scan QR**,
  **Categories & Fields**, **Data / Backup**, and **Settings**, followed by the **About** entry
  described in [`about-dialog.md`](about-dialog.md).
- Hovering the rail expands it to `16rem` and reveals the labels and the product name. Tabler's own
  `:has(:focus-visible)` rule expands it for keyboard users too, so tabbing into the sidebar shows
  the same labels without any pointer.
- The expanded sidebar is fixed and overlays the page; only the folded width reserves space, so
  expanding never shifts the content sideways.
- A single quiet line above the page names the active database (and the optional instance label)
  beside the folded rail and opens **Settings → Database**; see
  [`active-database-indicator.md`](active-database-indicator.md).
- The routed page fills the whole width beside the sidebar: the shell wraps every page in a fluid
  `.container-fluid.app-content` with the normal Tabler gutters and no shell `max-width`, so data
  pages such as the Dashboard, Items, and Hierarchy grow with wide and Full HD screens. Narrow
  surfaces keep their own limit where it helps readability, such as `.form-card`
  (`--app-form-width`, `820px`) on the item, template, checklist, AI, Settings, and Data forms.
- The open destination is highlighted in both the folded and the expanded state and carries
  `aria-current="page"`; **Settings** stays highlighted on every section of the
  [Settings center](settings-center.md). Every entry has an icon, a label, and a `title` tooltip for the folded rail.

### Mobile navigation

- Below `lg` the sidebar is replaced by a sticky top bar with a hamburger button, the product name,
  and the colour-mode buttons. Hover navigation is never used at this size. A smaller second line
  under the product name names the active database and opens its settings.
- The hamburger opens the same navigation in an offcanvas drawer from the left, with a backdrop.
- The drawer closes on selection, on backdrop click, and with `Escape`. Opening it moves the focus to
  its close button and keeps the focus inside the drawer; closing it returns the focus to the
  hamburger button. The page behind it does not scroll, and nothing overflows horizontally.

### Light and dark mode

- Two buttons, **Light mode** and **Dark mode**, sit in the top bar on narrow screens, always
  visible. On desktops they sit in the sidebar footer, but only appear once the folded rail is
  expanded by hover or keyboard focus — two buttons do not fit the folded 4rem rail. The active one
  is pressed (`aria-pressed`).
- On a first visit the application follows the operating system's `prefers-color-scheme`.
- An explicit choice is stored in `localStorage` under `inventory-atlas-theme` and wins over the
  system preference on every later visit. It is client-side state only: no API call, no schema
  change.
- The inline script in `index.html` sets `data-bs-theme` on `<html>` before the bundle loads, so a
  stored dark mode never flashes light during startup.
- Tables, forms, alerts, badges, the drawer, photo frames and placeholders, borders, empty states,
  and the destructive actions all follow the mode, because the application stylesheet only uses
  Tabler custom properties.

### Items list

- A Tabler page header shows the title **Items**, the total item count as the page subtitle, the
  outline **AI Add Item** quick action while AI features are on, and the primary **Add item** split
  button (`AddItemMenu.vue`). Its main part opens the blank form; its arrow opens the complete list
  of entry points: **Blank item** and **From template…**, a divider, then **From URL** (when the
  server offers URL import), **AI Add Item** (when AI is on; offered both as the shortcut and in the
  menu on purpose), and **Batch Add from JSON** (see [`batch-add-items.md`](batch-add-items.md)),
  which emits `batch-add` to the page that owns the dialog and is disabled while no category exists.
  Cancelling that dialog returns focus to the menu toggle.
- The menu uses Tabler's dropdown styles without Bootstrap's script (`useDropdownMenu()`): the toggle reflects
  `aria-expanded`, Escape closes it and returns focus to the toggle, and an outside press closes it.
  On opening, and on a resize while open, it is aligned to the end of the button and moved toward
  the start only as far as needed to keep an 8 px margin inside the viewport; it is never wider than
  the viewport, labels wrap instead of being cut, and coarse pointers get taller entries. The header
  actions wrap as whole buttons on phones.
- One card groups the labelled **Search** and **Category** controls and the **Columns** picker;
  below `lg` it also holds the compact **Sort** control. Search keeps its 250 ms debounce,
  which leaving the page cancels, and changing a filter or the sort resets to the first page. Column choice and sorting are described in
  [`item-list-columns-and-sorting.md`](item-list-columns-and-sorting.md).
- The category filter lives in the address as `/items?categoryId=<id>` (the stable ID, as in the API),
  so direct links, reloads, and Back/Forward between list addresses agree with the picker and the
  results. Choosing or clearing a category replaces the current history entry. An ID that is missing,
  malformed, or not an existing category means all categories; the address is not redirected. The
  other filters are not part of the address. Only the newest list request is ever shown.
- From `lg` upwards the results are a Tabler `card-table` with the selection checkbox, the chosen
  columns, and Actions; sortable headers use Tabler's `table-sort` button. A long value is truncated
  with its full text in the `title` attribute, and the container is a link to its own page. The table
  scrolls sideways inside its card when many columns are chosen. Each row carries **View** and
  **Edit** links whose accessible names include the item name.
- Below `lg` each item is a card with the name as the primary line, a thumbnail when the Photo
  column is on, the category, every other chosen column with a value as a labelled line, and
  full-width **View** and **Edit** buttons of at least `44px`.
- Every row and card starts with a **Select <item name>** checkbox for label printing, and the table
  header has **Select all items on this page**. A bar between the filters and the results shows the
  selected count, **Clear selection**, and **Print Labels**; see
  [`qr-label-printing.md`](qr-label-printing.md).
- Pagination uses Tabler's pagination component with Previous/Next, their disabled states, and the
  `Page x of y` indicator.
- An empty inventory shows a Tabler empty state, *No items yet* with an **Add your first item**
  action; a search or filter with no result shows *No matching items* instead. Loading shows a
  spinner card, so the layout does not jump.

The root URL redirects to **Dashboard**, while the item list remains available at `/items` and all
existing `/items/:id` deep links retain their meaning. Dashboard behavior is documented separately
in [`dashboard.md`](dashboard.md).

### Item details

An item opened from the Items list shows this page, and its edit form, in a dialog over the list; see
[Contextual item view](contextual-item-view.md).

- The page starts with a Tabler breadcrumb navigation of two links, **All items** (`/items`) and the
  item's category (`/items?categoryId=<id>`, with `&lifecycle=all` for a retired item, so the list
  includes it), the item name as the only `h1`, and the action bar (`ItemActionBar.vue`). A populated Transferred To value adds an
  informational `bg-azure-lt` badge under the name.
- The action bar shows compact, icon-assisted labelled buttons: the primary **Edit**, **Transfer**
  (only for an active item without an open loan; a lent item is returned from its **Loan** card), and
  **QR Code**, then **More**. The **More** menu holds, in order: **Fill from URL** or **Refresh from
  Source** (URL import capability; Refresh when the item has a Source URL), **Translate with AI** (AI
  capability), **Edit as JSON** (see [Edit as JSON](item-edit-json.md)), **Duplicate**, **Save as template**, a divider, **Retire item** or **Restore to
  inventory** (retired items), a divider, and the red **Delete item**, which keeps its confirmation.
  Every entry keeps its former route or dialog; nothing is written until the opened form or dialog
  is saved.
- One action list in the component drives both the bar and the menu; each action is placed in the
  bar, in the menu, or (Transfer) in the bar from `md` and in the menu below it, so no action is ever
  offered twice. Below `md` the bar sits under the name as one row of **Edit**, **QR Code**, and
  **More** that share the width, with buttons at least 44 px tall; below `360px` their icons are
  hidden so the labels fit in every locale.
- The menu shares `useDropdownMenu()` with the Items **Add item** menu: Tabler dropdown styles without
  Bootstrap's script, `aria-expanded`, Escape that returns focus to **More**, an outside press that
  closes it, and placement inside the viewport. Choosing a menu action that opens a dialog first
  returns focus to **More**.
- From `lg` upwards the content is two columns: the photo viewer on the left (`5/12`) and the
  information cards on the right (`7/12`). On phones the order is strictly: name, actions, photo,
  details, custom fields, storage, record information.
- The photo viewer shows one contained image (`object-fit: contain`), **Previous**/**Next** and a
  `current / total` indicator when the item has more than one photo, the filename, and a separate
  **Delete photo** action. Items without photos get a placeholder frame of the same size.
- Information is grouped into **Details** (condition grade and notes, location, purchase metadata, serial number,
  and description), a card with the
  category's custom fields, **Storage** (parent link and the direct contents), and
  **Record information** (UUID, created, updated). The custom-field and storage cards are omitted
  when the item has no custom fields and takes no part in nesting.

### Other pages

The item form, **Categories & Fields**, and **Data / Backup** use the same page header, Tabler cards,
card titles, form controls, input groups, and badges. The category manager keeps its two-panel
desktop workflow and stacks the panels on phones; its row actions wrap instead of squeezing the
category name.

## Implementation overview

- `index.html` carries the pre-paint colour-mode script. `client/src/theme.js` holds the shared
  reactive value, writes `data-bs-theme`, and persists the choice; both use the same storage key.
- `client/src/App.vue` is the Tabler `.page` shell only. The mobile header lives inside
  `.page-wrapper`, because a horizontal navbar directly under `.page` makes Tabler hide the vertical
  sidebar. Its `.app-content` wrapper is fluid on purpose; a page that needs a narrower surface
  limits it locally instead of the shell limiting every route.
- `client/src/components/AppSidebar.vue` is a plain Tabler
  `navbar navbar-vertical navbar-expand-lg navbar-folded-hover`; the folding, the hover and focus
  expansion, and the transition are Tabler's own CSS, not a custom implementation.
- `client/src/components/AppMobileNav.vue` owns the mobile header and the drawer, including the
  scroll lock, the `Escape` handler, the focus handling, and closing on route change. Bootstrap's
  offcanvas markup is driven by Vue state; no Bootstrap or Tabler JavaScript bundle is loaded.
- `client/src/navigation.js` is the single source of truth for the navigation destinations, their
  icons, and the active-route rule. `RouterLink` alone would mark `/` active everywhere, so the
  match is explicit. `AppNavigation.vue` appends **About** after them as a button, because it opens
  a dialog instead of leading to a route.
- `client/src/components/` also holds `AppNavigation.vue`, `AppBrand.vue`, `ThemeToggle.vue`,
  `PageHeader.vue`, `ItemThumbnail.vue`, `ItemResults.vue` (the table and the card list built from
  the same item data), and `ItemPhotoViewer.vue`.
- Icons come from `@tabler/icons-vue` as named imports, so only the used icons are bundled.
- `client/src/style.css` is small and defines every colour through a Tabler custom property. It keeps
  the brand mark, the thumbnail and photo frames, the truncating table cells, the mobile item cards,
  and the drawer navigation tokens that Tabler only defines inside its desktop vertical navbar.
- The thumbnail is a fixed frame with `overflow: hidden`, so a photo that fails to load cannot
  stretch a row.
- `vite.config.js` sets `esbuild.legalComments: 'inline'` so the MIT copyright banners of Tabler and
  Tabler Icons survive minification into the production bundles.

## Verification

- `npm run lint`, `npm test`, `npm run build`, and `npm run test:e2e` pass.
- `test/e2e/theme.spec.js` covers the system preference on a first visit with every script blocked
  (which is what proves there is no theme flash), an explicit choice overriding it, and the choice
  surviving a reload and a route change.
- `test/e2e/navigation.spec.js` covers reaching every page, `aria-current` on the active link, and
  the folded rail expanding on hover and on `Tab` focus without moving the page content.
- `test/e2e/responsive.spec.js` covers, at `390 × 844`: the offcanvas drawer opening, navigating,
  closing with `Escape`, and restoring focus; the card list replacing the table; the name appearing
  above the photo and the photo above the details; multi-photo navigation and photo deletion; and the
  no-photo state.
- `test/e2e/fluid-workspace.spec.js` checks that the routed wrapper is `.container-fluid` with no
  `.container-xl` and no `max-width`, that it fills the `.page-wrapper` width minus the normal
  gutters without sideways scrolling at `1366`, `1440`, `1920`, `2560`, `768`, and `360` pixels,
  that the Dashboard (with its charts inside their cards), the Items table, and the Hierarchy tree and
  graph use that width at Full HD, and that `.form-card` forms stay at their local width.
- Every route was rendered and inspected in Chromium in both colour modes at `1440`, `1024`, `768`,
  `390`, and `320` pixels. No page scrolls horizontally in any of those combinations, and the browser
  console stays free of errors and warnings.
- The built stylesheet contains one Bootstrap copy (a single Tabler banner and variable set) and
  references only `data:` URLs, so the application runs with network access disabled.

## Notes and limitations

- Tabler is the design system and all dependencies stay local; Tabler's own JavaScript bundle is not
  loaded, because the application uses no Bootstrap JavaScript component.
- Tabler's full stylesheet is bundled as shipped (about 80 kB gzipped); it is not subset per page.
- The repository still has no logo image, so the brand is an inline SVG mark drawn in `currentColor`
  next to the product name.
- The items API does not distinguish an empty inventory from an empty result, so the two empty states
  are told apart from the active search and category filter on the client.
- The `lg` breakpoint switches both the navigation and the results between their desktop and mobile
  forms; there is no intermediate simplified table.
- Colour mode offers Light and Dark only; there is no "follow the system from now on" reset in the
  interface once an explicit choice has been made.
