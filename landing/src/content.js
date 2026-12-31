/*
  The structure of the landing page: section ids, icons, story order, screenshot names, and links.
  Every visible word comes from the locale messages in ./locales/ (see ./i18n.js) by these keys, so
  the structure exists once for every language. Screenshots are real captures of the public demo in
  each language, made by landing/scripts/capture-screenshots.mjs.
*/
import {
  IconBrandDocker, IconCategory, IconChartPie, IconChecklist, IconDownload, IconHistory, IconKey, IconPlugConnected, IconQrcode,
  IconServer2, IconSitemap, IconTerminal2, IconUsers, IconWand
} from '@tabler/icons-vue';
import { publicPagePath } from '../publicPages.js';
import { accessGuide, sectionGuide } from '../guideLinks.js';
import { links, mcpPlaybookUrl } from '../site.js';
import { pageLocale } from './i18n.js';

export const info = __LANDING_INFO__;

// A public page in a language, under the site's base path: /, /guide/, /demo/, or /uk/guide/ and so on.
export const pageUrl = (page, locale = pageLocale) => `${import.meta.env.BASE_URL}${publicPagePath(page, locale)}`;

// The product page and the user guide in the page language.
export const homeUrl = pageUrl('landing');
export const guideUrl = pageUrl('guide');

/*
  One screenshot set per locale. The URLs of every set are known up front, but a browser downloads an
  image only when the page shows it, which is only ever the set of the active language.
*/
const screenshotUrls = import.meta.glob('./assets/screenshots/*/*.webp', { eager: true, import: 'default' });
export const screenshotUrl = (locale, name) => screenshotUrls[`./assets/screenshots/${locale}/${name}.webp`];

/*
  Every screenshot has a short caption, "Page · what it shows" (`screenshots.<name>.caption`), shown
  under it in the showcase and as the title of the screenshot viewer, and a full description as its
  alt text (`screenshots.<name>.alt`).
*/
export const hero = [{ name: 'items' }, { name: 'item-phone', phone: true }];

// The facts rail under the hero: the technical identity of the product in a term and one short line.
export const facts = ['selfHosted', 'sqlite', 'docker', 'proxmox', 'accessControl', 'localFirst'];

/*
  The showcase story: each section is numbered in order (01 / Organize) and named by one verb. Its id
  is a public anchor. The guide sections it links to are in ../guideLinks.js, in the order of the link
  texts in `sections.<id>.links`.
*/
export const sections = [
  { id: 'hierarchy', icon: IconSitemap, media: [{ name: 'hierarchy' }] },
  { id: 'items', icon: IconCategory, media: [{ name: 'item-details' }] },
  { id: 'photos-qr', icon: IconQrcode, media: [{ name: 'labels' }] },
  { id: 'find', icon: IconChecklist, media: [{ name: 'items-search' }, { name: 'checklist-run-phone', phone: true }] },
  { id: 'dashboard', icon: IconChartPie, media: [{ name: 'dashboard' }, { name: 'report' }] },
  { id: 'track', icon: IconHistory, media: [{ name: 'item-history' }] },
  { id: 'automate', icon: IconWand, media: [{ name: 'json-review' }] }
];
const guideLinks = ids => ids.map(id => `${guideUrl}#${id}`);
export const sectionLinks = id => guideLinks(sectionGuide[id]);

// Access & Integrations: three unnumbered cards, their links in the order of `access.cards.<id>.links`.
export const accessCards = [
  { id: 'accounts', icon: IconUsers, links: guideLinks(accessGuide.accounts) },
  { id: 'tokens', icon: IconKey, links: guideLinks(accessGuide.tokens) },
  { id: 'mcp', icon: IconPlugConnected, links: [links.mcp, mcpPlaybookUrl(pageLocale)] }
];

export const installOptions = [
  { id: 'release', icon: IconDownload, link: links.releases },
  { id: 'docker', icon: IconBrandDocker, link: links.docker },
  { id: 'proxmox', icon: IconServer2, link: links.proxmox },
  { id: 'node', icon: IconTerminal2, link: links.manual }
];

/*
  Try Demo opens the demo published in the page language (demo/ or uk/demo/), and the hash route is
  the demo page to open — the Dashboard, its start page, unless a guide section opens the page it
  describes.
*/
export const demoLink = (locale, route = '/dashboard') => new URL(`${pageUrl('demo', locale)}#${route}`, window.location.href).href;
