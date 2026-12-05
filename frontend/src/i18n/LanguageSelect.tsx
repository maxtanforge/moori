import { For, Show, createSignal } from 'solid-js';
import { iMap } from './locales/generated/iMap';
import { isLocale, languages } from './locales/languages';
import { changeLocale, locale, t } from './locales';

export function LanguageSelect() {
  const [failed, setFailed] = createSignal(false);
  return <>
    <select aria-label={t(iMap.common.language)} value={locale()} onChange={async event => {
      const control = event.currentTarget;
      if (!isLocale(control.value)) return;
      setFailed(false);
      try { await changeLocale(control.value); }
      catch { control.value = locale(); setFailed(true); }
    }}>
      <For each={Object.entries(languages)}>{([code, language]) =>
        <option value={code}>{language.label}</option>
      }</For>
    </select>
    <Show when={failed()}><span role="alert">{t(iMap.common.languageLoadFailed)}</span></Show>
  </>;
}
