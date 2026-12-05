import { createSignal } from 'solid-js';
import chinese, { type MessageKey } from './messages/zh-CN';

export type Locale = 'zh-CN' | 'en';
const storageKey = 'moori.locale';
const [locale, setLocale] = createSignal<Locale>('zh-CN');
const [messages, setMessages] = createSignal<Readonly<Record<MessageKey, string>>>(chinese);
let selection = 0;
export { locale };
export const t = (key: MessageKey) => messages()[key];

export function translateCode(labels: Readonly<Record<string, MessageKey>>, code: string, fallback = code) {
  return Object.hasOwn(labels, code) ? t(labels[code]) : fallback;
}

type Names<S extends string> = S extends `${string}{${infer K}}${infer Rest}` ? K | Names<Rest> : never;
type ParameterKey = { [K in MessageKey]: Names<typeof chinese[K]> extends never ? never : K }[MessageKey];

export function formatMessage<K extends ParameterKey>(key: K, values: Record<Names<typeof chinese[K]>, string | number>) {
  const params: Record<string, string | number> = values;
  return t(key).replace(/\{(\w+)\}/g, (placeholder, name: string) => Object.hasOwn(params, name) ? String(params[name]) : placeholder);
}

export async function changeLocale(next: Locale, persist = true) {
  const attempt = ++selection;
  const dictionary = next === 'en' ? (await import('./messages/en')).default : chinese;
  if (selection !== attempt) return;
  setMessages(dictionary);
  setLocale(next);
  document.documentElement.lang = next;
  document.title = next === 'en' ? 'Moori Console' : 'Moori 控制台';
  if (persist) {
    try { localStorage.setItem(storageKey, next); } catch { /* Session preference still applies. */ }
  }
}

export async function initializeLocale() {
  let preferred: string | null = null;
  try { preferred = localStorage.getItem(storageKey); } catch { /* Browser storage can be disabled. */ }
  const language = navigator.languages.find(value => /^(en|zh)(-|$)/i.test(value));
  const next = preferred === 'en' || preferred === 'zh-CN' ? preferred : /^en/i.test(language || '') ? 'en' : 'zh-CN';
  try { await changeLocale(next, false); } catch { await changeLocale('zh-CN', false); }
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
