# Smart URL import

Smart URL import reads a public retailer or manufacturer product page and turns it into reviewed values
for the item form: either a new item draft or a selective enrichment of an existing item. It needs no
AI provider and no API key; an optional, user-initiated AI enhancement (see
[AI enhancement](#ai-enhancement)) can map the same page facts further. An item's saved Source URL can
be read again on request ([Refresh from Source](#refresh-from-source)), and a page with several
product variants lets the user choose theirs ([Product variants](#product-variants)). Nothing is
written to the inventory until the user saves the item form.

## Entry points

- **Items → Add item ▾ → From URL** opens `/items/new?import=url`: the blank Add Item form with the
  import dialog over it.
- **Fill from URL** on an item page opens `/items/:id/edit?import=url`; the same button is in the page
  header of the Add and Edit forms.
- **Refresh from Source** replaces Fill from URL on the page of an item with a saved Source URL and
  opens `/items/:id/edit?import=refresh`; the Edit form header shows it beside Fill from URL while
  the item has a saved Source URL. A `?import=refresh` address of an item without one opens nothing.
- Every entry point is shown only while `/api/capabilities` reports `urlImport: true`. Only the real
  server does; the public demo (in-browser backend) reports `false`, and its item routes do not include
  the import, so a direct request answers `DEMO_UNAVAILABLE`.

## Review dialog

`client/src/components/UrlImportDialog.vue` works on the item form's own state:

1. **Product page URL** and **Read page** call `POST /api/items/import-url/preview`. The URL starts
   at the form's current Source URL. The review states when the page was read (`fetchedAt`).
2. **Found values** lists every proposed change as **Current → Found** with its provenance
   (Structured data, Open Graph, Page meta tags, Page content, or Page address): Name, Description,
   Source URL, and the custom fields of the target category matched by
   `shared/productImport.js`. Values equal to the current ones are left out. An empty current value is
   offered checked; a filled one is marked **Replaces current value** and starts unchecked.
3. **Choose variant** appears only when the preview lists variants (see
   [Product variants](#product-variants)).
   For a new item, **Category** starts at the server's suggestion (an existing category whose name the
   page states as its category or breadcrumb, singular and plural counted as one), otherwise empty.
   Changing it re-matches the attributes to that category's fields in the browser with the same
   shared function. An existing item always keeps its category.
4. **Page price** lists the price candidates with their kind (Offer, Sale price, Regular price,
   Lowest/Highest offer). A single clear reading is preselected for display; an ambiguous one is not.
   **Use page price as Purchase Price** is always unchecked and is the only way the amount and
   currency reach `purchase_price`; an existing purchase price is shown as a conflict.
5. **Product images** are loaded one at a time through the server and shown as previews. Only checked
   images are imported, limited to the number of photos the form can still upload with one save.
6. **Other details found** lists page details that no field takes (for example SKU or GTIN when the
   category has no such field). They are never saved and never become the serial number.
7. **Use selected values** / **Apply selected values** writes only the checked values into the form,
   sets the chosen category for a new item, adds the checked images as unsaved photos after the
   existing ones (the cover is unchanged), and shows a notice. The item is then saved with the normal
   form, so `PUT`/`POST /api/items` validation applies and an existing item keeps its id, UUID,
   container, photos, loan, lifecycle, and every value that was not chosen.

The import never fills New, Condition, Condition Notes, Location, Purchase Date, Transferred To,
Serial Number, or the container.

## Refresh from Source

Refresh from Source is the same review over an existing item's saved Source URL, not a second
importer. `ItemForm.vue` keeps the Source URL the item was loaded with and passes it to
`UrlImportDialog.vue` as `refreshUrl`; the dialog then titles itself **Refresh from Source**, shows
the address read-only (it is changed or cleared in the form's Source URL field), and calls the same
preview endpoint at once. **Read again** repeats it.

- The read happens only on that user action. Nothing runs in the background, nothing is scheduled,
  and opening an item page never fetches anything.
- The review compares the page with the item's current form values, row by row, exactly like Fill
  from URL: filled values start unchecked, Source URL is offered only when the page's canonical
  address differs, and the item's identity, container, location, lifecycle, New/Used, serial number,
  photos, and unchosen fields are untouched. No earlier page values are kept, so none are shown.
- The page price is again only a suggestion; **Use page price as Purchase Price** starts unchecked and
  an existing purchase price is shown as a conflict.
- A dead, refused, blocked, slow, or empty page shows the translated error followed by
  *The item was not changed.*; the preview endpoint never writes, so no value can be cleared.
- Nothing about the refresh is stored: no last-checked time, page copy, raw HTML, or price history.
  The `fetchedAt` time of the read is shown in the review only.

## Product variants

`extractProduct()` reads the variants of a schema.org `ProductGroup`: its `hasVariant` entries
(including `@id` references) and products that name the group in `isVariantOf`, at most 30.

- **One variant** is simply the product: it fills what the group does not state, and its offers and
  images join the group's, as before.
- **Several variants** are described one by one with only their own name, identifiers, color,
  material, size, pattern, measures, `additionalProperty` values, offers (`readPrices()` per
  variant, without page meta tags), and images. The attribute names they vary by are the group's
  `variesBy` names plus every attribute whose values differ between variants. Each variant's label
  joins its varying values (`Navy / 43`), else uses its name, else its SKU. When every label is
  present and distinct, the variants are offered with `URL_IMPORT_WARNING_VARIANTS` (and
  `URL_IMPORT_WARNING_VARIANTS_LIMITED` beyond 30); otherwise none is offered and
  `URL_IMPORT_WARNING_VARIANTS_AMBIGUOUS` says so.
- With several variants the **page-level** result keeps only what they share: the group's own name,
  description, brand, categories, and non-varying attributes, the group's own offers and JSON-LD
  images. It drops what usually describes the store's preselected variant: page-level SKU/MPN/GTIN
  meta tags, `og:image` and other image tags, and specification rows of a varying attribute. No
  variant's price or image is ever merged into it.
- `selectVariant(extraction, index)` builds one variant's result: its own name, identifiers (never
  the group's), attributes before the shared ones, and only its own price and images, even when it
  has none. Price warnings are the variant's own.

`POST /api/items/import-url/:token/variant` with `{ index, categoryId? }` builds that view from the
reading kept under the preview token, without fetching anything again, and answers a full preview
with a **new token**, so its images and AI facts are the variant's. `index: null` returns to the
shared details. An index that is not an integer in range answers `URL_IMPORT_VARIANT_NOT_FOUND`
(404), and an expired token `URL_IMPORT_PREVIEW_EXPIRED`.

In the dialog, **Choose variant** is a select that starts at *Not chosen* (nothing preselected), with
each variant's label and, when it has exactly one current price, that offer. Choosing replaces the
preview: rows, checkboxes, the price choice (with **Use page price as Purchase Price** unchecked
again), images, and any AI suggestions start over for that variant, and a status line names the
variant shown. A failed request keeps the previous preview.

## Pages built by JavaScript

The import never renders pages; a headless-browser fallback was considered and deliberately not
shipped. A browser renderer would fetch arbitrary subresources, frames, WebSockets, and redirects
from remote script, so every one of those requests would need the same connection-time address
checks as `PublicWebClient` (or a verified default-deny network sandbox), plus CPU, memory, and
process isolation, and it would add a large browser runtime to the default container. Playwright is
only a development dependency here, and no such isolation exists in the deployments the project
supports, so the safe choice is to report limited support instead.

`readHtml()` counts non-JSON-LD `<script>` elements and measures the readable text. A page without
structured product data that has scripts and fewer than 500 readable characters is reported as built
by JavaScript: `URL_IMPORT_WARNING_SCRIPT_RENDERED` replaces `URL_IMPORT_WARNING_NO_PRODUCT_DATA`
when it still has a title, and `URL_IMPORT_SCRIPT_RENDERED` (422) replaces `URL_IMPORT_NO_PRODUCT`
when nothing is left. The partial static result stays usable, and the message suggests the
manufacturer's page or manual entry. No script is ever fetched or run.

## Server

- `server/src/routes/urlImportRoutes.js` — `POST /api/items/import-url/preview` with
  `{ url, categoryId? }`, `POST /api/items/import-url/:token/variant` with `{ index, categoryId? }`,
  and `GET /api/items/import-url/:token/images/:index`, which answers the
  image bytes with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- `server/src/services/urlImportService.js` — validates the address, reads the page, decodes it by
  its declared charset, extracts, maps, and returns the preview. Each session keeps the page's
  reading (the bounded extraction, final address, proposed Source URL, and read time), so a variant
  view is built from it without another request. Image candidates stay on the server
  under a random token for 30 minutes (at most 100 previews), so the browser can only ask for "image
  *n* of this preview" and never names an address for the server to fetch. An image must be a real
  JPEG, PNG, WebP, or GIF (magic bytes), at most 15 MB, and at most 50 megapixels (sharp metadata).
- `server/src/urlImport/htmlDocument.js` — a bounded, DOM-free reader of the title, first heading,
  meta and link tags, JSON-LD blocks, and two-cell specification rows and definition lists. Input is
  cut at 2,000,000 characters, every result type has its own limit, and every pattern is linear (tag
  attributes stop at the next `<`, unclosed elements run to the end instead of being searched for
  again). `plainText()` removes tags and script/style content before and after decoding entities and
  drops control and invisible formatting characters.
- `server/src/urlImport/productExtraction.js` — schema.org `Product`/`ProductGroup` JSON-LD first
  (including `@graph`, `@id` references, `hasVariant`, `offers`, `AggregateOffer`,
  `priceSpecification` with a strikethrough or list price, `additionalProperty`, and
  `QuantitativeValue`), then Open Graph and product meta tags (`og:*`, `product:*`, `itemprop`), then
  the page heading, title, and specification tables. Values are plain text with provenance; the
  description is cut to 2,000 characters at a word boundary. Amounts accept a dot decimal and only
  unambiguous thousands separators, must be positive with at most four decimals, and currencies must be
  ISO 4217 codes known to `Intl`; anything else is ignored with a warning. Several current prices, a
  price range, or several currencies make the price ambiguous. Image and canonical addresses are
  resolved against the page and only public-looking `http(s)` URLs without credentials are kept, at
  most eight images. The canonical URL is the proposed Source URL only while it stays on the same site.
- `shared/productImport.js` — deterministic attribute-to-field matching by name or a small alias list
  (Brand/Manufacturer, Model, SKU/Article, MPN, GTIN/EAN/UPC, Color/Colour, Material, Weight, Size, with
  Ukrainian names), converted to the field type and checked with `validateFieldValue()`. Colors map to
  a preset group by name or to `custom` by HEX, following `shared/colors.js`. Different values for one
  field leave it unmatched with a warning. No field is ever created.

### Network protections

`server/src/integrations/publicWebClient.js` is the only code that reads a remote resource, and
`server/src/integrations/publicAddress.js` decides what it may reach:

- only `http:` and `https:` without user name or password; WHATWG URL parsing normalizes unusual IPv4
  spellings before the address is checked;
- IP literals and every DNS answer must be public: loopback, unspecified, RFC 1918, carrier-grade
  NAT, link-local (including `169.254.169.254`), benchmarking, documentation, multicast, and reserved
  IPv4 ranges are refused, and IPv6 is allowed only inside `2000::/3` without Teredo, 6to4, ORCHID,
  and documentation ranges (so IPv4-mapped, NAT64, ULA, and link-local addresses are refused); host
  names need at least two labels and no local-only suffix such as `localhost`, `.local`, `.lan`, or
  `.internal`;
- the check runs inside the connection's own `lookup`, so the address that was validated is the one
  connected to, and every answer must pass; redirects are followed by hand, at most four, and each
  destination is checked again;
- a fresh agent per request (no pooled sockets, no environment proxy), and only a fixed User-Agent,
  `Accept`, `Accept-Encoding`, and `Accept-Language` are sent — never cookies, authorization, or
  anything from the browser request;
- one 15-second deadline for the whole read, the expected media types only (`text/html`,
  `application/xhtml+xml` for pages, the four photo types for images), a declared or decompressed size
  limit (3 MB for pages, 15 MB for images) that also stops gzip, deflate, and Brotli bombs, and at most
  four reads at a time (`URL_IMPORT_BUSY` beyond that).

Errors are stable codes without addresses or remote content: `URL_IMPORT_URL_REQUIRED`,
`URL_IMPORT_INVALID_URL`, `URL_IMPORT_UNSUPPORTED_PROTOCOL`, `URL_IMPORT_URL_CREDENTIALS`,
`URL_IMPORT_BLOCKED_HOST`, `URL_IMPORT_HOST_NOT_FOUND`, `URL_IMPORT_CONNECTION_FAILED`,
`URL_IMPORT_TIMEOUT`, `URL_IMPORT_TOO_MANY_REDIRECTS`, `URL_IMPORT_PAGE_REFUSED`,
`URL_IMPORT_PAGE_UNAVAILABLE`, `URL_IMPORT_UNSUPPORTED_CONTENT`, `URL_IMPORT_TOO_LARGE`,
`URL_IMPORT_NO_PRODUCT`, `URL_IMPORT_SCRIPT_RENDERED`, `URL_IMPORT_PREVIEW_EXPIRED`,
`URL_IMPORT_VARIANT_NOT_FOUND`, `URL_IMPORT_IMAGE_NOT_FOUND`, and `URL_IMPORT_IMAGE_INVALID`.
Partial results carry `URL_IMPORT_WARNING_*` codes for unreadable JSON-LD, missing product data, a
page built by JavaScript, several products, variants to choose, variants that cannot be told apart, a
limited variant list, ambiguous or invalid prices, a shortened description, and ambiguous field
matches.

## Preview contract

```json
{
  "token": "uuid",
  "pageUrl": "final address after redirects",
  "fetchedAt": "2026-10-11T09:30:00.000Z",
  "product": { "name": "", "brand": "", "model": "", "description": "", "sku": "", "mpn": "", "gtin": "",
               "categories": [], "attributes": [{ "name": "", "value": "", "source": "json-ld" }] },
  "provenance": { "name": "json-ld" },
  "baseFields": { "name": "", "description": null, "source_url": "" },
  "suggestedCategoryId": null,
  "categoryId": null,
  "customFields": [{ "fieldId": 1, "name": "", "type": "text", "value": "", "attribute": "", "source": "" }],
  "price": { "candidates": [{ "amount": "129.90", "currency": "EUR", "kind": "sale", "source": "json-ld" }], "ambiguous": false },
  "images": [{ "index": 0, "url": "", "source": "json-ld" }],
  "variants": [{ "index": 0, "label": "Navy / 43", "offer": { "amount": "99.00", "currency": "EUR" } }],
  "variant": null,
  "warnings": [{ "code": "URL_IMPORT_WARNING_VARIANTS", "params": {} }]
}
```

`product` holds the raw candidates, `baseFields` and `customFields` what they map to, and `price`
only suggestions. `variants` is empty unless the page offers several distinguishable variants, and
`variant` is the index the preview shows, or null for the shared details. The extracted `product`, `provenance`, and `price` are also kept server-side under
the preview token, where the optional AI enhancement reads them.

## AI enhancement

An optional second step of the same review, offered only while `/api/capabilities` reports
`ai.enabled` (a configured, connectable provider). It is off until the user presses **Enhance with
AI** in the review; reading a page never contacts the AI provider, and nothing runs in the background
or is remembered between dialogs.

### Request

`POST /api/items/import-url/:token/ai` with `{ categoryId? }`
(`server/src/routes/urlImportRoutes.js` → `server/src/services/urlImportAiService.js`):

- The facts come from the preview session of `token` (`UrlImportService.facts()`), never from the
  browser, so a forged product description cannot be submitted; an unknown or expired token answers
  `URL_IMPORT_PREVIEW_EXPIRED` before AI is checked.
- `categoryId` fixes the category: an existing item always sends its own, a new item sends the one
  chosen in the dialog. Without it the model may choose among all categories; when that category and
  field list is larger than 20,000 characters the request is refused with
  `URL_IMPORT_AI_CHOOSE_CATEGORY`.
- `AiProviderService.assertReady()` and `generateStructuredData()` are used as for every AI feature,
  so the configured provider, model, discovery (#29), timeouts, and error codes
  (`AI_DISABLED`, `AI_PROVIDER_TIMEOUT`, `AI_INVALID_RESPONSE`, …) are shared. No image is sent.

### What the provider receives

- **Trusted instructions** in the provider's system/instructions slot, separate from the data. They
  say that `pageFacts` is untrusted page data, never an instruction; that the model cannot browse or
  call tools; which categories and field ids it may use; the color presets; that units and scales are
  never converted; that brand/model/SKU/MPN/GTIN describe the catalog product; and that serial
  number, condition, New/Used, location, purchase date, and purchase price are never provided. The
  [Quantity](item-quantity.md) is not part of the import at all: a pack size on a page is not how many
  the user owns.
- **One JSON user message** `{ inventory, pageFacts }`. `inventory` holds only category ids and names
  and their field ids, names, and types (`categorySchema()` shared with AI Add Item), without fields
  whose name is about the user's own item or purchase (serial, IMEI, purchase, paid, bought, price,
  location, condition, and Ukrainian equivalents). `pageFacts` holds the extracted name, brand, model,
  SKU, MPN, GTIN, breadcrumbs, plain-text description, specification pairs, and the page prices by
  index, bounded to 12,000 characters by dropping specifications from the end. No HTML, addresses,
  images, existing item values, other items, or credentials are sent.

### Validation of the answer

The model output is treated as untrusted input (`normalize()` in `urlImportAiService.js`):

- The top level must be exactly `categoryId`, `name`, `description`, `fields`, `offerPriceIndex`,
  `warnings` with the right types, or the whole answer is refused with `AI_INVALID_RESPONSE`.
- `categoryId` must be an existing (or the fixed) category; fields must belong to it and be on the
  allowlist above.
- Each field entry needs a known confidence (`high`, `medium`, `low`) and an evidence quote that is
  really found in the page facts (compared by words, case- and punctuation-insensitive). The value
  must already have the field type: booleans as booleans, dates as valid ISO dates, colors through
  the same preset-or-HEX reading as AI Add Item, numbers only when the same number appears in the
  evidence (so no silent unit conversion), and text only with words found on the page. Values pass
  `validateFieldValue()`.
- An entry that fails is dropped and counted (`URL_IMPORT_AI_WARNING_DROPPED`); different values for
  one field drop all of them (`URL_IMPORT_AI_WARNING_CONFLICT`).
- A cleaned `name` may only use words of the page; `description` is plain text of at most 1,000
  characters; model notes are at most five plain-text lines of 300 characters.
- `offerPriceIndex` is kept only as a position among the page's own price candidates. No amount,
  currency, or purchase field can come out of the answer.

```json
{
  "categoryId": 3,
  "baseFields": { "name": null, "description": "Running shoe with a full-grain leather upper." },
  "fields": [{ "fieldId": 7, "name": "Color", "type": "color", "value": "{\"key\":\"blue\",\"hex\":\"#2878D0\"}",
               "confidence": "medium", "evidence": "Colorway: Midnight Navy" }],
  "offerPriceIndex": 0,
  "notes": ["The description mentions a different price."],
  "warnings": [{ "code": "URL_IMPORT_AI_WARNING_DROPPED", "params": { "count": 1 } }]
}
```

### Review

`UrlImportDialog.vue` merges the answer into the same Current → Found rows; nothing reaches the form
until **Use/Apply selected values**:

- A field the page did not fill gets a row marked **AI suggestion** with its confidence and the page
  text it relies on. Low-confidence rows start unchecked; others follow the usual rule (empty current
  value checked, filled one unchecked).
- A field the page did fill keeps the page value: the AI value is offered beside it with **Page
  value** / **AI suggestion** radios, and **AI agrees** marks rows where both match.
- Text, number, name, and description suggestions are editable; editing one chooses it.
- Rows already shown keep their checkbox, choice, and edits when **Ask AI again** answers, and
  **Discard AI suggestions** returns to the page values.
- A new item without a category takes the AI's category, with *Suggested by AI from the details on
  the page*.
- The AI's offer price only preselects that radio when none is selected and adds an **AI: current
  offer** badge; **Use page price as Purchase Price** stays unchecked and the item's existing price
  is untouched.
- A failed request shows its translated error and keeps the review usable.

## Translation of imported values

With AI enabled, the review has a **Translate imported values with AI** card. It is a small client
integration of [AI translation](ai-translation.md): it calls the same `POST /api/ai/translate`, so
there is no import-specific provider call, setting, or storage. The import pipeline and the AI
enhancement don't change. Translation runs only after them and only in the browser's review, so
translated text never reaches the source-word grounding of the AI enhancement.

- **Candidates.** These are the values the rows propose now: the page value, or the chosen and maybe
  edited AI suggestion. They cover Name, Description, and the text custom fields of the category
  chosen now, under the translation keys `name`, `description`, and `field:<id>`. Source URL, prices,
  evidence quotes, unmatched page details, and other variants are never candidates. A text over its
  field's limit can't be chosen. Text fields whose name or value looks like a brand, a model, or a code
  (`identifierLike()` in `client/src/itemTranslation.js`, shared with Translate Item) start unchecked,
  and `selectionProblem()` enforces the one-request bounds.
- **Languages.** The source is Auto-detect unless the user picks one. The target starts at the
  database's Preferred Content Language, or the interface language when none is saved, and can be
  any listed content language.
- **Request.** **Translate selected values** sends one request with the chosen texts and the current
  category. Nothing is sent by reading the page, choosing a variant, or enhancing with AI.
- **Review.** Each result joins its row under the original value. It carries the **AI translation**
  badge, *Translated from the … value* naming the original's provenance, the detected language, an
  editable text, and its own **Use translation into …** checkbox, which starts on for a real
  translation. The row's own checkbox never changes, so a filled field stays unchecked. Unchanged,
  untranslatable, and withheld results show their warning and keep the original. Only a checked row
  is applied, with the translation when it is used and the original otherwise.
- **Invalidation.** Each result records the preview token, the category, and the original text it
  was made from. A new reading, a variant, a category change, a new AI answer, and **Discard AI
  suggestions** discard every translation. Each of them also bumps a request counter, so a late
  answer is ignored. **Cancel translation** and **Discard translations** do the same. If the user
  changes a row's proposal after the request, the translation can no longer be used, and the row
  asks for a new translation instead of overwriting the edit.
- **Failure.** A failed request shows its translated error. Rows, choices, edits, the price opt-in,
  and selected images stay as they were.
- **AI off.** Without AI, the card is replaced by one line that says to turn AI on in Settings → AI.
  The import itself is unchanged.

## Source URL

Schema version 11 adds the nullable `items.source_url` column; existing databases and restored older
backups are migrated in place with no value. `validateSourceUrl()` in `shared/itemValidation.js`
accepts an absolute `http(s)` address without credentials of at most 2,048 characters and stores the
normalized `URL.href` (`INVALID_SOURCE_URL`, `SOURCE_URL_TOO_LONG`). The item form edits it (not the
template editor), the item page shows it as an external link with `rel="noopener noreferrer
nofollow"`, Duplicate copies it, backups carry it with the database, and the Batch Add from JSON
document accepts an optional `sourceUrl`. It is a reference only: nothing fetches it in the
background.

## Limits and boundaries

- Static HTML only: no script execution, no headless browser (see
  [Pages built by JavaScript](#pages-built-by-javascript)), no login, and no attempt to get past
  paywalls, CAPTCHAs, or bot protection.
- No price monitoring, price history, notifications, scheduled or background refresh, or crawling:
  a page is read only on Read page, Read again, or Refresh from Source. Refresh and variant choice
  never call AI. AI never browses, searches, or fetches anything; it only sees the facts the server
  already extracted for the current view.
- The server needs outbound Internet access; it never contacts the local network for an import.

## Verification

- `test/url-import.test.js` — extraction from the fixtures in `test/fixtures/url-import/` (JSON-LD,
  `@graph` ProductGroup, Open Graph fallback with malformed JSON-LD, specification table and
  definition list, a title-only page, invalid, ambiguous, and multi-currency prices, hostile markup),
  linear behavior on runaway markup, attribute matching, the address policy, the fetcher against a
  local server (gzip and Brotli, no credentials sent, private DNS answers, redirects to private,
  literal, `localhost`, metadata, and `file:` destinations, DNS rebinding between connections, size,
  bomb, type, status, timeout, and concurrency limits), the preview service and image tokens, Source
  URL validation and persistence, the version 11 migration and older-backup restore, and the HTTP
  contract; variants from `product-variants.html` (hasVariant, `@id`, and `isVariantOf`, no
  preselected-variant data at page level, no cross-variant identifiers, prices, or images, ambiguous,
  single, and over-limit variants), the variant endpoint (no second fetch, new token, per-variant
  fields, offer, images, and AI facts, invalid indexes, expiry), pages built by scripts, and Refresh
  from Source of dead, refused, slow, blocked, and empty pages leaving items, values, and history
  untouched.
- `test/url-import-ai.test.js` — the AI enhancement with a stubbed provider: the bounded payload and
  its separation from the instructions, the field allowlist without personal fields, schema mapping
  and color normalization, unknown ids, malformed types, invented evidence, converted units,
  conflicts, prompt-injection text that stays data, malformed answers, AI disabled, timeout, and
  failure with the preview kept, expired previews, oversized inventories, and the HTTP contract.
- `test/e2e/url-import.spec.js` — the new-item and enrich flows, conflicts, the opt-in page price,
  image selection, partial failures and blocked pages, Ukrainian, and the phone layout; with AI, the
  opt-in request, AI rows with confidence and evidence, page-versus-AI choices and edits that survive
  a second request, the untouched price opt-in, a timeout that keeps the page values, discarding the
  suggestions of an existing item, and the phone layout; Refresh from Source (the details button, the
  immediate read of the saved address, the read time, selective apply that preserves identity,
  container, serial number, New, and Purchase Price), a dead source and a page built by scripts, and
  an explicit variant choice with its own values, offer, and images;
  `test/e2e/url-import-translation.spec.js` — translating imported values: a Japanese page into a
  Preferred Content Language outside the interface locales, Chinese with a manual source after AI
  enhancement, the editable review and selective apply to new and existing items, filled values that
  stay unchecked, a withheld translation, an edit after the request, a failure that keeps the
  choices, a late answer after a variant change, category change and Read again discarding
  translations, one request per click, no AI, and Ukrainian on a phone by keyboard;
  `test/e2e/demo.spec.js` checks that the demo does not offer the import.
