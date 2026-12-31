import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createI18n } from 'vue-i18n';
import { SUPPORTED_LOCALES, createI18nOptions } from '../client/src/i18n/core.js';
import sharp from 'sharp';
import { accessGuide, sectionGuide } from '../landing/guideLinks.js';
import { guideDiagrams, guidePresentation } from '../landing/guidePresentation.js';
import { localizeShell, ogLocales, publicPagePath, publicPageUrl, publicPages } from '../landing/publicPages.js';
import { buildGuide, githubSlug, guideSectionIds, presentationProblems, readDemoRoutes, readGuideSource } from '../landing/guideSource.js';
import { screenshotFile, screenshotNames, screenshotSizes } from '../landing/screenshots.js';
import { defaultSiteUrl, guideSourceFile, guideSourceUrl, landingRelease, links, mcpPlaybookUrl, repositoryUrl, siteUrl } from '../landing/site.js';
import { socialImageFile, socialImageMaxBytes, socialImageSize, socialPages } from '../landing/socialImages.js';
import { readReleaseHistory } from '../shared/releaseHistory.js';

// The landing page build facts: the announced release, the Pages address, and the documentation links.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const historyData = JSON.parse(read('shared/release-history.json'));
const newest = readReleaseHistory(historyData)[0];

test('the landing announces the newest release-history entry without a published tag', () => {
  assert.deepEqual(landingRelease(historyData), {
    version: newest.version,
    date: newest.date,
    url: `${repositoryUrl}/releases/tag/v${newest.version}`
  });
});

test('the landing announces the latest published tag and refuses one the history does not describe', () => {
  const history = [
    { version: '1.3.0', date: '2030-02-01', changes: ['Not published yet.'] },
    { version: '1.2.0', date: '2030-01-01', changes: ['Published.'] }
  ];
  assert.deepEqual(landingRelease(history, 'v1.2.0'), { version: '1.2.0', date: '2030-01-01', url: `${repositoryUrl}/releases/tag/v1.2.0` });
  assert.throws(() => landingRelease(history, 'v9.9.9'), /v9\.9\.9 has no valid entry/);
  assert.throws(() => landingRelease([]), /no valid release entry/);
});

test('no landing source repeats the current version by hand', () => {
  const sources = ['landing/index.html', ...fs.readdirSync(path.join(root, 'landing/src')).map(file => `landing/src/${file}`)]
    .filter(file => fs.statSync(path.join(root, file)).isFile());
  for (const file of sources) assert.ok(!read(file).includes(newest.version), `${file} hardcodes ${newest.version}`);
});

test('the site address keeps a trailing slash, which is also the asset base path', () => {
  assert.equal(siteUrl().href, defaultSiteUrl);
  assert.equal(siteUrl('').pathname, '/inventory-atlas-lite/');
  assert.equal(siteUrl('https://example.github.io/atlas').href, 'https://example.github.io/atlas/');
  assert.equal(siteUrl('https://example.github.io/atlas//').href, 'https://example.github.io/atlas/');
  assert.equal(siteUrl('https://atlas.example.org').pathname, '/');
});

test('every landing link leads to an existing part of the repository documentation', () => {
  // GitHub turns a Markdown heading into an anchor: lower case, punctuation removed, spaces to hyphens.
  const anchors = new Set(read('README.md').split('\n')
    .filter(line => /^#{1,6} /.test(line))
    .map(line => line.replace(/^#+ /, '').trim().toLowerCase().replace(/[^\w\- ]/g, '').replace(/ /g, '-')));

  assert.equal(links.github, repositoryUrl);
  assert.equal(links.releases, `${repositoryUrl}/releases`);
  for (const name of ['get', 'docker', 'manual', 'mcp']) {
    const [base, anchor] = links[name].split('#');
    assert.equal(base, repositoryUrl);
    assert.ok(anchors.has(anchor), `README.md has no "${anchor}" section for the ${name} link`);
  }
  assert.equal(links.get, `${repositoryUrl}#official-releases`);
  const prefix = `${repositoryUrl}/blob/master/`;
  for (const url of [links.proxmox, ...SUPPORTED_LOCALES.flatMap(({ code }) => [guideSourceUrl(code), mcpPlaybookUrl(code)])]) {
    assert.ok(url.startsWith(prefix));
    assert.ok(fs.existsSync(path.join(root, url.slice(prefix.length))), `${url} does not exist`);
  }
  assert.equal(guideSourceUrl('en'), `${prefix}docs/HOW-TO.md`);
  assert.equal(guideSourceUrl('uk'), `${prefix}docs/HOW-TO.uk.md`);
});

// The landing messages: one file per supported locale, with exactly the same keys.
const landingMessages = Object.fromEntries(SUPPORTED_LOCALES.map(({ code }) => [code, JSON.parse(read(`landing/src/locales/${code}.json`))]));
const flatten = (value, prefix = '') => Object.entries(value).flatMap(([key, child]) =>
  child && typeof child === 'object' ? flatten(child, `${prefix}${key}.`) : [[`${prefix}${key}`, child]]);

test('every landing language defines the same messages, and each one compiles', t => {
  const english = new Map(flatten(landingMessages.en));
  const warnings = [];
  t.mock.method(console, 'warn', message => warnings.push(message));
  for (const [code, messages] of Object.entries(landingMessages)) {
    const entries = new Map(flatten(messages));
    assert.deepEqual([...entries.keys()].sort(), [...english.keys()].sort(), `${code} has the English keys`);
    const { t: translate } = createI18n(createI18nOptions({ locale: code, messages: landingMessages })).global;
    for (const [key, value] of entries) {
      assert.ok(typeof value === 'string' && value.trim(), `${code}: ${key} is empty`);
      const rendered = translate(key, { language: '<language>', version: '<version>' });
      assert.ok(rendered && rendered !== key && !rendered.includes('{'), `${code}: ${key} did not render`);
    }
  }
  assert.deepEqual(warnings, []);
});

test('the Ukrainian landing translates its copy and keeps the product and technical names', () => {
  const english = new Map(flatten(landingMessages.en));
  const unchanged = [...new Map(flatten(landingMessages.uk))].filter(([key, value]) => english.get(key) === value).map(([key]) => key);
  // Only proper names stay the same in both languages.
  assert.deepEqual(unchanged.sort(), [
    'facts.items.docker.term', 'facts.items.proxmox.term', 'facts.items.sqlite.term',
    'install.options.docker.title', 'install.options.node.title', 'install.options.proxmox.title', 'install.options.release.title'
  ]);
  for (const name of ['Inventory Atlas Lite', 'GitHub', 'Docker', 'Proxmox', 'Node.js']) {
    assert.ok(JSON.stringify(landingMessages.uk).includes(name), `the Ukrainian copy keeps ${name}`);
  }
});

test('the landing describes sign-in truthfully, and only the demo copy promises no sign-up', () => {
  const denied = /no (?:user )?accounts|без акаунтів|(?:облікових записів|акаунтів) немає/i;
  const expected = {
    en: { fact: /accounts, roles.*API tokens/i, note: [/one-time code/, /first administrator/, /no public registration/, /no default password/, /VPN/, /HTTPS/, /never expose it directly to the public Internet/], demo: /no sign-up/i },
    uk: { fact: /акаунти, ролі.*API-токени/i, note: [/одноразовим кодом/, /першого адміністратора/i, /публічної реєстрації/, /типового пароля немає/, /VPN/, /HTTPS/, /ніколи не відкривайте його напряму в публічний Інтернет/], demo: /без встановлення й реєстрації/i }
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(landingMessages).sort());
  for (const [code, { fact, note, demo }] of Object.entries(expected)) {
    const { meta, social, ...page } = landingMessages[code];
    // The demo really has no accounts, so its own copy is left out of the check.
    const production = { ...page, meta: { ...meta, demo: undefined }, social: { ...social, demo: undefined } };
    assert.doesNotMatch(JSON.stringify(production), denied, `${code} production copy`);
    assert.equal(Object.keys(page.facts.items).length, 6);
    assert.match(page.facts.items.accessControl.text, fact);
    for (const statement of note) assert.match(page.install.note, statement, `${code} install note`);
    for (const text of [meta.demo.description, meta.demo.ogDescription, social.demo.text]) assert.match(text, demo, `${code} demo copy`);
  }
});

test('the landing tells the seven approved sections, three access cards, and four installation paths', () => {
  const sections = ['hierarchy', 'items', 'photos-qr', 'find', 'dashboard', 'track', 'automate'];
  assert.deepEqual(Object.keys(sectionGuide), sections);
  for (const [code, { sections: copy, access, install }] of Object.entries(landingMessages)) {
    assert.deepEqual(Object.keys(copy), sections, `${code} sections in order`);
    assert.deepEqual(Object.keys(access.cards), ['accounts', 'tokens', 'mcp'], `${code} access cards`);
    assert.deepEqual(Object.keys(install.options), ['release', 'docker', 'proxmox', 'node'], `${code} installation paths`);
    // Every guide link has its own text, and leads to a section of the guide.
    const linked = [
      ...sections.map(id => [`section ${id}`, sectionGuide[id], copy[id].links]),
      ...Object.keys(accessGuide).map(id => [`card ${id}`, accessGuide[id], access.cards[id].links])
    ];
    for (const [place, ids, texts] of linked) {
      assert.equal(texts.length, ids.length, `${code} ${place} has a text for every link`);
      for (const id of ids) assert.ok(guideSectionIds(guides[code]).includes(id), `the ${code} guide has no "${id}" for the ${place}`);
    }
    assert.equal(access.cards.mcp.links.length, 2, 'local setup and remote access are separate links');
  }
});

test('the landing states the limits of roles, tokens, MCP, and AI, and what the demo leaves out', () => {
  const expected = {
    en: {
      accounts: [/Viewer access/, /without changing it/, /setup code from your own server/], tokens: [/named token/, /No token reaches security, settings, or maintenance/, /revoke/],
      mcp: [/separate, read-only/, /compatible assistants/, /without photos/, /private network unless/, /HTTPS with OAuth/], note: [/demo needs no sign-up/, /trusted local network or VPN/],
      ai: /AI is optional and off by default/, server: /need your own installation; the online demo does not include them/
    },
    uk: {
      accounts: [/роль глядача/, /без змін/, /за кодом із вашого сервера/], tokens: [/іменований токен/, /Жоден токен не має доступу до безпеки, налаштувань чи обслуговування/, /відкликати/],
      mcp: [/лише для читання/, /сумісним асистентам/, /без фото/, /приватній мережі, доки/, /HTTPS з OAuth/], note: [/демо працює без реєстрації/, /довіреній локальній мережі або за VPN/],
      ai: /AI необов’язковий і типово вимкнений/, server: /потрібна власна інсталяція; в онлайн-демо їх немає/
    }
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(landingMessages).sort());
  for (const [code, { ai, server, note, ...cards }] of Object.entries(expected)) {
    const { access, sections } = landingMessages[code];
    for (const [card, statements] of Object.entries(cards)) {
      for (const statement of statements) assert.match(access.cards[card].text, statement, `${code} ${card}`);
    }
    for (const statement of note) assert.match(access.note, statement, `${code} access note`);
    assert.match(sections.automate.text, ai);
    assert.match(sections.automate.note, server);
    for (const provider of ['OpenAI', 'OpenRouter', 'Ollama', 'LM Studio']) assert.ok(sections.automate.note.includes(provider), `${code} names ${provider}`);
    // AI belongs to Automate alone.
    for (const [id, section] of Object.entries(sections)) if (id !== 'automate') assert.doesNotMatch(JSON.stringify(section), /\bAI\b/, `${code} ${id}`);
  }
});

test('every landing language has its whole, optimized screenshot set', () => {
  // The screenshot captions and descriptions name exactly the captured screenshots.
  assert.deepEqual(Object.keys(landingMessages.en.screenshots).sort(), [...screenshotNames].sort());
  for (const { code } of SUPPORTED_LOCALES) {
    for (const name of screenshotNames) {
      const file = path.join(root, screenshotFile(code, name));
      assert.ok(fs.existsSync(file), `${screenshotFile(code, name)} exists`);
      const bytes = fs.readFileSync(file);
      assert.equal(bytes.toString('latin1', 8, 12), 'WEBP', `${code}/${name} is a WebP image`);
      assert.ok(bytes.length < 200 * 1024, `${code}/${name} is optimized for the web`);
    }
    const dir = path.dirname(path.join(root, screenshotFile(code, 'items')));
    assert.deepEqual(fs.readdirSync(dir).sort(), screenshotNames.map(name => `${name}.webp`).sort(), `${code} has no stray screenshots`);
  }
});

test('the page reserves the real size of every screenshot in every language', async () => {
  assert.deepEqual(Object.keys(screenshotSizes).sort(), [...screenshotNames].sort());
  for (const { code } of SUPPORTED_LOCALES) {
    for (const name of screenshotNames) {
      const { width, height } = await sharp(path.join(root, screenshotFile(code, name))).metadata();
      assert.deepEqual([width, height], screenshotSizes[name], `${code}/${name} is ${width} × ${height}`);
    }
  }
});

test('every page has a distinct social preview image in every language', async () => {
  const seen = new Set();
  for (const { code } of SUPPORTED_LOCALES) {
    for (const page of socialPages) {
      assert.ok(landingMessages[code].social[page].title, `${code} has the ${page} card copy`);
      const file = path.join(root, socialImageFile(page, code));
      assert.ok(fs.existsSync(file), `${socialImageFile(page, code)} exists`);
      const bytes = fs.readFileSync(file);
      const { format, width, height } = await sharp(bytes).metadata();
      assert.equal(format, 'png', `${page}-${code} is a PNG image`);
      assert.deepEqual([width, height], socialImageSize, `${page}-${code} is ${width} × ${height}`);
      assert.ok(bytes.length < socialImageMaxBytes, `${page}-${code} is optimized for the web`);
      const hash = bytes.toString('base64');
      assert.ok(!seen.has(hash), `${page}-${code} is not a copy of another image`);
      seen.add(hash);
    }
  }
  const expected = SUPPORTED_LOCALES.flatMap(({ code }) => socialPages.map(page => path.basename(socialImageFile(page, code))));
  assert.deepEqual(fs.readdirSync(path.join(root, 'landing/public/og')).sort(), expected.sort(), 'no stray social images');
  // The pages share their own localized images; the former shared English image is gone.
  assert.ok(!fs.existsSync(path.join(root, 'landing/public/og-image.png')));
});

// The static shells of the public pages: one per page and locale, with its sharing metadata.
const projectSite = siteUrl('https://example.github.io/atlas');
const attribute = (html, selector, name) => html.match(new RegExp(`<${selector}[^>]*? ${name}="([^"]*)"`))?.[1];
const metaContent = (html, key) => attribute(html, `meta (?:name|property)="${key}"`, 'content');

test('every public page has its own address in every language, English at the original ones', () => {
  assert.deepEqual(Object.keys(publicPages).sort(), [...socialPages].sort());
  assert.equal(publicPagePath('landing', 'en'), '');
  assert.equal(publicPagePath('guide', 'en'), 'guide/');
  assert.equal(publicPagePath('demo', 'en'), 'demo/');
  assert.equal(publicPageUrl(projectSite, 'landing', 'uk'), 'https://example.github.io/atlas/uk/');
  assert.equal(publicPageUrl(projectSite, 'guide', 'uk'), 'https://example.github.io/atlas/uk/guide/');
  assert.equal(publicPageUrl(projectSite, 'demo', 'uk'), 'https://example.github.io/atlas/uk/demo/');
  assert.equal(publicPageUrl(siteUrl('https://atlas.example.org'), 'demo', 'uk'), 'https://atlas.example.org/uk/demo/');
  for (const { code } of SUPPORTED_LOCALES) assert.match(ogLocales[code] ?? '', new RegExp(`^${code}_[A-Z]{2}$`));
});

test('each page shell carries the truthful metadata of its own page and language', () => {
  const source = '<!doctype html>\n<html lang="en" class="x">\n  <head>\n    <title>Inventory Atlas Lite</title>\n  </head>\n</html>';
  const titles = new Set();
  const images = new Set();
  for (const page of socialPages) {
    for (const { code } of SUPPORTED_LOCALES) {
      const meta = landingMessages[code].meta[page];
      const html = localizeShell(source, { site: projectSite, page, locale: code, meta });
      const url = publicPageUrl(projectSite, page, code);
      const image = `https://example.github.io/atlas/og/${page}-${code}.png`;
      assert.match(html, new RegExp(`<html lang="${code}" class="x">`));
      assert.equal(html.match(/<title>([^<]*)<\/title>/)[1], meta.title);
      assert.equal(html.match(/<title>/g).length, 1, 'the placeholder title is replaced, not repeated');
      assert.equal(metaContent(html, 'description'), meta.description);
      assert.equal(attribute(html, 'link rel="canonical"', 'href'), url);
      assert.equal(metaContent(html, 'og:url'), url);
      assert.equal(metaContent(html, 'og:type'), page === 'guide' ? 'article' : 'website');
      assert.equal(metaContent(html, 'og:site_name'), 'Inventory Atlas Lite');
      assert.equal(metaContent(html, 'og:title'), meta.ogTitle);
      assert.equal(metaContent(html, 'og:description'), meta.ogDescription);
      assert.equal(metaContent(html, 'og:image'), image);
      assert.equal(metaContent(html, 'og:image:width'), '1200');
      assert.equal(metaContent(html, 'og:image:height'), '630');
      assert.equal(metaContent(html, 'og:image:alt'), meta.ogImageAlt);
      assert.equal(metaContent(html, 'og:locale'), ogLocales[code]);
      assert.equal(metaContent(html, 'og:locale:alternate'), ogLocales[code === 'en' ? 'uk' : 'en']);
      assert.equal(metaContent(html, 'twitter:card'), 'summary_large_image');
      assert.equal(metaContent(html, 'twitter:title'), meta.ogTitle);
      assert.equal(metaContent(html, 'twitter:image'), image);
      for (const { code: other } of SUPPORTED_LOCALES) {
        assert.equal(attribute(html, `link rel="alternate" hreflang="${other}"`, 'href'), publicPageUrl(projectSite, page, other));
      }
      assert.equal(attribute(html, 'link rel="alternate" hreflang="x-default"', 'href'), publicPageUrl(projectSite, page, 'en'));
      titles.add(meta.title);
      images.add(image);
    }
  }
  assert.equal(titles.size, socialPages.length * SUPPORTED_LOCALES.length, 'every page and language has its own title');
  assert.equal(images.size, socialPages.length * SUPPORTED_LOCALES.length, 'every page and language has its own image');
  // Quotes and markup in the copy cannot break out of an attribute.
  const html = localizeShell(source, { site: projectSite, page: 'landing', locale: 'en', meta: { ...landingMessages.en.meta.landing, ogTitle: 'A "quoted" <b>title</b> & more' } });
  assert.ok(html.includes('content="A &quot;quoted&quot; &lt;b&gt;title&lt;/b&gt; &amp; more"'));
  assert.throws(() => localizeShell('<html><head></head></html>', { site: projectSite, page: 'landing', locale: 'en', meta: landingMessages.en.meta.landing }), /placeholder/);
});

test('the application build never resolves landing/, which the Docker build context leaves out', () => {
  // Vite bundles vite.config.js, so even a dynamic import with a literal landing/ path fails there.
  assert.ok(!read('Dockerfile').includes('COPY landing'), 'the Docker image is built without landing/');
  const config = read('vite.config.js');
  assert.doesNotMatch(config, /(?:from|import\()\s*['"`]\.{1,2}\/landing\//);
  assert.match(config, /new URL\(`landing\/\$\{file\}`, import\.meta\.url\)/);
});

test('the source pages leave every sharing tag to the shells', () => {
  for (const file of ['landing/index.html', 'landing/guide/index.html', 'index.html']) {
    const html = read(file);
    assert.equal(html.match(/<title>[^<]*<\/title>/g)?.length, 1, `${file} has one title placeholder`);
    assert.ok(!/og:|twitter:|rel="canonical"|hreflang/.test(html), `${file} writes no sharing metadata by hand`);
  }
});

// The public user guide, rendered from docs/HOW-TO.md and its translations (landing/guideSource.js).
const guides = Object.fromEntries(SUPPORTED_LOCALES.map(({ code }) => [code, buildGuide(code)]));
const markdownHeadings = (text, level) => text.split('\n').filter(line => line.startsWith(`${'#'.repeat(level)} `)).map(line => line.slice(level + 1).trim());
const withoutNumber = heading => heading.replace(/^\d+\.\s+/, '');

test('the English guide is built from docs/HOW-TO.md and every other language from its own translation', () => {
  assert.equal(guideSourceFile('en'), 'docs/HOW-TO.md');
  assert.equal(guideSourceFile('uk'), 'docs/HOW-TO.uk.md');
  for (const [code, guide] of Object.entries(guides)) {
    const source = read(guideSourceFile(code));
    assert.equal(guide.source, guideSourceFile(code));
    assert.equal(guide.title, markdownHeadings(source, 1)[0]);
    assert.deepEqual(guide.sections.map(section => section.title), markdownHeadings(source, 2).map(withoutNumber), `${code} sections`);
    assert.deepEqual(guide.sections.flatMap(section => section.subsections.map(sub => sub.title)), markdownHeadings(source, 3), `${code} subsections`);
  }
  // The English text is the canonical one, never a copy of the translation.
  assert.ok(guides.en.sections.some(section => section.title === 'Core concepts'));
  assert.ok(guides.uk.sections.some(section => section.title === 'Основні поняття'));
  assert.match(guides.uk.intro, /Короткий посібник/);
});

test('every language has the same guide sections under the same stable ids', () => {
  const english = guideSectionIds(guides.en);
  assert.equal(new Set(english).size, english.length, 'the section ids are unique');
  // The ids come from the English headings, without their section numbers.
  assert.deepEqual(guides.en.sections.map(section => section.id).slice(0, 4),
    ['what-inventory-atlas-lite-does', 'before-you-start', 'recommended-first-setup', 'core-concepts']);
  for (const id of ['read-and-filter-the-dashboard', 'browse-the-storage-hierarchy', 'pack-or-verify-items-with-a-checklist', 'backup-and-data-safety']) {
    assert.ok(english.includes(id), `the guide has the ${id} section`);
  }
  for (const [code, guide] of Object.entries(guides)) {
    assert.deepEqual(guideSectionIds(guide), english, `${code} has the canonical section ids`);
    assert.deepEqual(guide.sections.map(section => section.number), guides.en.sections.map(section => section.number), `${code} section numbers`);
  }
});

// The guide text for tests that edit it by line: a Windows checkout may hold the Markdown with CRLF.
const editableGuide = locale => readGuideSource(locale).replaceAll('\r\n', '\n');

test('a translation that drifts from the canonical guide structure fails the guide build', () => {
  const english = editableGuide('en');
  const ukrainian = editableGuide('uk');
  const build = edit => () => buildGuide('uk', locale => (locale === 'uk' ? edit(ukrainian) : english));

  assert.throws(build(text => text.replace(/\n### Дублювати предмет\n[\s\S]*?(?=\n### )/, '\n')), /docs\/HOW-TO\.uk\.md has \d+ sections, docs\/HOW-TO\.md has \d+/);
  assert.throws(build(text => text.replace('### Створити предмет\n', '## Створити предмет\n')), /the section "Створити предмет" has no number/);
  assert.throws(build(text => text.replace('## 6. Практичний приклад\n', '### 6. Практичний приклад\n')), /is a level 3 heading, not 2/);
  assert.throws(build(text => text.replace('## 4. Основні поняття', '## 5. Основні поняття')), /has another section number/);
  assert.throws(build(text => text.replace(/\n {3}```json\n[\s\S]*?\n {3}```\n/, '\n')), /has 0 code blocks instead of 1/);
  assert.throws(build(text => text.replace('| Поняття | Що воно означає |', 'Поняття')), /tables instead of/);
  assert.throws(build(text => text.replace('(#змінити-мову-інтерфейсу)', '(#немає-такого-розділу)')), /links to #немає-такого-розділу/);
  // Paragraphs are free: a translation may word every section its own way.
  assert.doesNotThrow(build(text => text.replace('Короткий посібник для тих', 'Стислий посібник для тих')));
});

test('the guide renders Markdown safely and sends repository links to GitHub', () => {
  const english = editableGuide('en');
  const guide = buildGuide('en', () => english.replace('## 2. Before you start\n', '## 2. Before you start\n\n<script>alert(1)</script> <img src=x onerror=alert(1)>\n'));
  const html = guide.sections[1].html;
  assert.ok(!html.includes('<script>') && !html.includes('<img'), 'raw HTML stays text');
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  for (const guideOfLocale of Object.values(guides)) {
    const all = [guideOfLocale.intro, ...guideOfLocale.sections.flatMap(section => [section.html, ...section.subsections.map(sub => sub.html)])].join('\n');
    assert.ok(all.includes(`href="${repositoryUrl}/blob/master/docs/proxmox.md"`), 'proxmox.md opens on GitHub');
    assert.ok(all.includes(`href="${repositoryUrl}/blob/master/docs/proxmox.md#updating"`));
    // In-page links point at the canonical section ids, in every language.
    assert.ok(all.includes('href="#change-the-interface-language"'));
    assert.ok(all.includes('href="#select-items-and-print-qr-labels"'));
    for (const [, href] of all.matchAll(/href="([^"]+)"/g)) assert.match(href, /^(https:\/\/|#)/, `${href} is absolute or in-page`);
    // Tables and code blocks scroll inside their own keyboard-reachable box.
    assert.ok(all.includes('<div class="guide-scroll" tabindex="0">\n<table>'));
    assert.ok(all.includes('<pre tabindex="0"><code class="language-json">'));
  }
  assert.equal(githubSlug('Switch between light and dark mode'), 'switch-between-light-and-dark-mode');
  assert.equal(githubSlug('Змінити мову інтерфейсу'), 'змінити-мову-інтерфейсу');
  assert.equal(githubSlug("What's New after an update"), 'whats-new-after-an-update');
});

// A rendered section or subsection of the guide, by its canonical id.
const guideHtml = (code, id) => guides[code].sections.flatMap(section => [section, ...section.subsections]).find(section => section.id === id).html;
const tableRows = html => [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)]
  .map(([, row]) => [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(([, cell]) => cell.replace(/<[^>]+>/g, '').trim()));

test('every guide table row fills exactly the columns of its header', () => {
  // Markdown silently drops the cells beyond the header, so the source rows are counted.
  const columns = line => line.trim().replaceAll('\\|', '').split('|').length;
  for (const { code } of SUPPORTED_LOCALES) {
    let header = 0;
    for (const line of read(guideSourceFile(code)).split('\n')) {
      if (!line.trim().startsWith('|')) { header = 0; continue; }
      header ||= columns(line);
      assert.equal(columns(line), header, `${code}: ${line.trim().slice(0, 100)}`);
    }
    for (const [symptom, remedy, ...rest] of tableRows(guideHtml(code, 'quick-troubleshooting'))) {
      assert.ok(symptom && remedy && !rest.length, `${code}: "${symptom}" has a remedy`);
    }
  }
  const remedy = (code, symptom) => tableRows(guideHtml(code, 'quick-troubleshooting')).find(([cell]) => cell === symptom)?.[1];
  assert.match(remedy('en', 'Enable AI features cannot be ticked'), /need an API key/);
  assert.match(remedy('uk', 'Не вдається позначити «Увімкнути функції AI»'), /потребують API-ключа/);
  assert.match(remedy('uk', 'Немає «Додати предмет з AI»'), /Функції AI вимкнено/);
});

test('the guide separates an inventory backup from the installation files in every language', () => {
  const files = ['inventory.sqlite', 'auth.sqlite', 'report-presets.json', 'ai-settings.json', 'cloud-backup.json', 'cloud-backup-credentials.json'];
  const answers = { en: ['Yes', 'No'], uk: ['Так', 'Ні'] };
  for (const { code } of SUPPORTED_LOCALES) {
    const html = guideHtml(code, 'backup-and-data-safety');
    const [yes, no] = answers[code];
    assert.deepEqual(tableRows(html).filter(row => files.includes(row[1])).map(row => row.slice(1)),
      files.map(file => [file, file === 'inventory.sqlite' ? yes : no]), `${code} backup table`);
    assert.ok(html.includes(`href="${repositoryUrl}/blob/master/README.md#accounts-sign-in-and-https"`), `${code} links the recovery guidance`);
    assert.doesNotMatch(html, /contains everything|містить\s+усе/);
    assert.doesNotMatch(JSON.stringify(landingMessages[code].guide.diagrams.backup), /everything|містить усе/);
  }
});

test('the guide and the landing name what search and Location suggestions really cover', () => {
  const words = {
    en: { search: [/Specific\s+location/i, /text(?:<\/strong>)? custom fields/], landing: /specific locations, and text custom fields/, suggested: /suggest earlier values for[^.]*<strong>Location<\/strong>[^.]* only/ },
    uk: { search: [/точн\S+\s+місц/i, /текстов\S+\s+власн/], landing: /точними місцями й текстовими власними полями/, suggested: /підказують попередні значення[^.]*<strong>Місця<\/strong>[^.]*, а не/ }
  };
  for (const [code, { search, landing, suggested }] of Object.entries(words)) {
    const limitations = guideHtml(code, 'limitations-and-security');
    const troubleshooting = guideHtml(code, 'quick-troubleshooting');
    for (const field of search) {
      assert.match(limitations, field, `${code} limitations`);
      assert.match(troubleshooting, field, `${code} troubleshooting`);
    }
    assert.match(limitations, suggested, `${code} Location suggestions`);
    assert.match(landingMessages[code].sections.find.text, landing);
  }
});

test('the guide presentation metadata names real sections, screenshots, diagrams, and demo pages', () => {
  const demo = readDemoRoutes();
  const context = { screenshots: screenshotNames, diagrams: guideDiagrams, demoRoutes: demo.routes, demoUnavailable: demo.unavailable };
  assert.deepEqual(presentationProblems(guides.en, guidePresentation, context), []);

  // The demo pages come from the application routes; server-only features are never offered.
  for (const route of ['/dashboard', '/items', '/items/new', '/hierarchy', '/templates', '/checklists', '/categories', '/settings/interface']) {
    assert.ok(demo.routes.includes(route), `the demo has ${route}`);
  }
  assert.deepEqual([...demo.unavailable].sort(), [
    '/data', '/items/ai', '/settings/ai', '/settings/api-access', '/settings/cloud-backup', '/settings/sessions', '/settings/users'
  ]);
  for (const id of [
    'download-a-backup', 'back-up-to-dropbox-or-google-drive', 'restore-a-backup', 'reset-the-inventory-database',
    'check-for-a-newer-version-and-update', 'let-ai-suggest-the-fields-for-a-category', 'create-an-item-from-a-photo-or-a-description-with-ai'
  ]) {
    assert.equal(guidePresentation[id]?.selfHosted, true, `${id} says it needs a self-hosted installation`);
    assert.equal(guidePresentation[id].demo, undefined, `${id} offers no demo`);
  }

  assert.deepEqual(presentationProblems(guides.en, {
    'no-such-section': {},
    'core-concepts': { screenshot: 'no-such-shot', diagrams: ['no-such-diagram'] },
    'restore-a-backup': { demo: '/data' },
    'create-an-item': { demo: '/nowhere' },
    'download-a-backup': { demo: '/items', selfHosted: true }
  }, context), [
    '"no-such-section" is not a section of the guide',
    '"core-concepts" shows the unknown screenshot "no-such-shot"',
    '"core-concepts" draws the unknown diagram "no-such-diagram"',
    '"restore-a-backup" opens "/data", which the public demo cannot show',
    '"create-an-item" opens "/nowhere", which is not a demo page',
    '"download-a-backup" cannot both open the demo and need a self-hosted installation'
  ]);
  // Every diagram has its words in every landing language.
  for (const name of guideDiagrams) assert.ok(landingMessages.en.guide.diagrams[name].steps.length >= 2, `${name} has steps`);
});

test('no landing source repeats the guide text, which comes only from the Markdown', () => {
  const sources = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const file = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { if (entry.name !== 'assets') walk(file); } else if (/\.(js|vue|json|html|css)$/.test(entry.name)) sources.push(file);
    }
  };
  walk('landing');
  const text = sources.map(read).join('\n');
  for (const code of SUPPORTED_LOCALES.map(({ code }) => code)) {
    const sentences = read(guideSourceFile(code)).split(/(?<=[.!?])\s+|\n/).map(line => line.trim()).filter(line => line.length > 50 && !line.startsWith('|'));
    assert.ok(sentences.length > 200, `${code} has prose`);
    for (const sentence of sentences) assert.ok(!text.includes(sentence), `a landing source repeats "${sentence}"`);
  }
});
