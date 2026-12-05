import chinese from './json/zh-CN.json';
import type { MessageKey } from './generated/iMap';

export type Dictionary = Readonly<Record<MessageKey, string>>;
export const defaultLocale = 'zh-CN';

export const languages = {
  'zh-CN': { label: '简体中文', load: () => chinese },
  en: { label: 'English', load: async () => (await import('./json/en.json')).default },
} satisfies Record<string, { label: string; load: () => Dictionary | Promise<Dictionary> }>;

export type Locale = keyof typeof languages;

export function isLocale(value: string | null): value is Locale {
  return value !== null && Object.hasOwn(languages, value);
}
