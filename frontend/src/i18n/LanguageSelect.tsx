import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { Icon } from '../ui/components/Icon';
import { iMap } from './locales/generated/iMap';
import { languages, type Locale } from './locales/languages';
import { changeLocale, locale, t } from './locales';

const codes = Object.keys(languages) as Locale[];

export function LanguageSelect() {
  const [failed, setFailed] = createSignal(false);
  let menu!: HTMLDetailsElement;
  let trigger!: HTMLElement;
  let revision = 0;
  function close(restoreFocus = false) {
    menu.open = false;
    if (restoreFocus) trigger.focus();
  }
  async function select(code: Locale) {
    const attempt = ++revision;
    setFailed(false);
    try {
      await changeLocale(code);
      if (attempt === revision && menu.isConnected) close(menu.contains(document.activeElement));
    } catch {
      if (attempt === revision) setFailed(true);
    }
  }
  onSettled(() => {
    const outside = (event: Event) => {
      if (menu.open && !event.composedPath().includes(menu)) close();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    onCleanup(() => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      revision++;
    });
  });
  return <details class="language-menu" ref={menu} onKeyDown={event => {
    if (event.key === 'Escape' && menu.open) { event.preventDefault(); close(true); }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('button'));
    const current = options.indexOf(document.activeElement as HTMLButtonElement);
    menu.open = true;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      current < 0 ? codes.indexOf(locale()) : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
    options[next]?.focus();
  }}>
    <summary ref={trigger} aria-label={t(iMap.common.language)} title={t(iMap.common.language)}>
      <Icon name="globe" /><span lang={locale()}>{languages[locale()].label}</span><Icon name="chevron" />
    </summary>
    <div class="language-popover" role="group" aria-label={t(iMap.common.language)}>
      <strong>{t(iMap.common.language)}</strong>
      <For each={codes}>{code => <button type="button" lang={code} data-locale={code}
        aria-pressed={locale() === code ? 'true' : 'false'} onClick={() => void select(code)}>
        {languages[code].label}<Show when={locale() === code}><Icon name="online" /></Show>
      </button>}</For>
      <Show when={failed()}><p role="alert">{t(iMap.common.languageLoadFailed)}</p></Show>
    </div>
  </details>;
}
