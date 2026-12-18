import en from '../../../client/src/i18n/locales/en.json' with { type: 'json' };
import uk from '../../../client/src/i18n/locales/uk.json' with { type: 'json' };
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, ukrainianPlural } from '../../../client/src/i18n/core.js';

/*
  The labels a report prints (field names, grades, Yes/No, headings) come from the interface's own
  locale files, so a report reads exactly like the screen in the same language and no second copy of
  any translation exists. Only plain `{name}` placeholders and the `a | b | c` plural forms of those
  files are used here; user data never passes through a message.
*/
const MESSAGES = { en, uk };
export const REPORT_LOCALES = SUPPORTED_LOCALES.map(locale => locale.code);

const lookup = (messages, key) => key.split('.').reduce((node, part) => node?.[part], messages);
const pluralIndex = (locale, count, forms) => (locale === 'uk' ? ukrainianPlural(count, forms) : Math.min(count === 1 ? 0 : 1, forms - 1));

export function createTranslator(locale) {
  const messages = MESSAGES[locale] ?? MESSAGES[DEFAULT_LOCALE];
  const number = new Intl.NumberFormat(locale);
  return (key, params = {}, count) => {
    let message = lookup(messages, key) ?? lookup(MESSAGES[DEFAULT_LOCALE], key);
    if (typeof message !== 'string') throw new Error(`Missing report message ${key}`);
    if (count !== undefined) {
      const forms = message.split(' | ');
      message = forms[pluralIndex(locale, count, forms.length)];
    }
    return message.replace(/\{(\w+)\}/g, (match, name) => {
      if (!Object.hasOwn(params, name)) return match;
      return typeof params[name] === 'number' ? number.format(params[name]) : String(params[name]);
    });
  };
}
