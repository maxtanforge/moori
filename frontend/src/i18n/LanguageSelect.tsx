import { Show, createSignal } from 'solid-js';
import { changeLocale, locale, type Locale } from './locales';

export function LanguageSelect() {
  const [failed, setFailed] = createSignal(false);
  return <>
    <select aria-label={locale() === 'en' ? 'Language' : '语言'} value={locale()} onChange={async event => {
      const control = event.currentTarget;
      setFailed(false);
      try { await changeLocale(control.value as Locale); }
      catch { control.value = locale(); setFailed(true); }
    }}>
      <option value="zh-CN">简体中文</option><option value="en">English</option>
    </select>
    <Show when={failed()}><span role="alert">{locale() === 'en' ? 'Language download failed. Try again.' : '语言包加载失败，请重试。'}</span></Show>
  </>;
}
