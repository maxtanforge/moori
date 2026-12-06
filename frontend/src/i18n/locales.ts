import { createSignal } from 'solid-js';
import { defaultLocale, isLocale, languages, type Dictionary, type Locale } from './locales/languages';
import { iMap, type MessageKey, type MessageParameters } from './locales/generated/iMap';

const storageKey = 'moori.locale';
const [active, setActive] = createSignal<{ locale: Locale; messages: Dictionary }>({
  locale: defaultLocale,
  messages: languages[defaultLocale].load(),
});
let selection = 0;
export const locale = () => active().locale;
export const t = (key: MessageKey) => active().messages[key];

export function translateCode(labels: Readonly<Record<string, MessageKey>>, code: string, fallback = code) {
  return Object.hasOwn(labels, code) ? t(labels[code]) : fallback;
}

export function formatMessage<K extends keyof MessageParameters>(key: K, values: MessageParameters[K]) {
  const params: Readonly<Record<string, string | number>> = values;
  return t(key).replace(/\{(\w+)\}/g, (placeholder, name: string) => Object.hasOwn(params, name) ? String(params[name]) : placeholder);
}

export async function changeLocale(next: Locale, persist = true) {
  const attempt = ++selection;
  const messages = await languages[next].load();
  if (selection !== attempt) return;
  setActive({ locale: next, messages });
  document.documentElement.lang = next;
  document.title = messages[iMap.common.consoleTitle];
  if (persist) {
    try { localStorage.setItem(storageKey, next); } catch { /* Session preference still applies. */ }
  }
}

export async function initializeLocale() {
  let preferred: string | null = null;
  try { preferred = localStorage.getItem(storageKey); } catch { /* Browser storage can be disabled. */ }
  if (!isLocale(preferred)) {
    const supported = Object.keys(languages);
    for (const requested of navigator.languages) {
      const code = requested.toLowerCase();
      preferred = supported.find(language => language.toLowerCase() === code) ??
        supported.find(language => language.toLowerCase().split('-')[0] === code.split('-')[0]) ?? null;
      if (preferred) break;
    }
  }
  try { await changeLocale(isLocale(preferred) ? preferred : defaultLocale, false); }
  catch { await changeLocale(defaultLocale, false); }
}

export function dateFormatter(options: Intl.DateTimeFormatOptions) {
  const formats = new Map<Locale, Intl.DateTimeFormat>();
  return {
    format(value: Date | number) {
      const language = locale();
      let format = formats.get(language);
      if (!format) {
        format = new Intl.DateTimeFormat(language, options);
        formats.set(language, format);
      }
      return format.format(value);
    },
  };
}
