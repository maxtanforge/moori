import { iMap } from '../i18n/locales/generated/iMap';
import { For, Show } from 'solid-js';
import { t } from '../i18n/locales';
import { paths } from './routes';

const navigation = [
  { title: iMap.nav.runtime, links: ['nodes', 'registries'] },
  { title: iMap.nav.delivery, links: ['projects', 'targets', 'tokens', 'templates', 'webhooks'] },
  { title: iMap.nav.system, links: ['users', 'audit', 'alerts'] },
] as const;

export function ConsoleNavigation(props: {
  open: boolean; admin: boolean; active: string; close: () => void; navigate: (event: MouseEvent, path: string) => void;
}) {
  return <nav id="console-nav" class={props.open ? "sidebar menu-open" : "sidebar"} aria-label={t(iMap.nav.console)}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !props.open) return;
      props.close();
    }}>
    <For each={navigation}>{group => {
      const links = () => group.links.filter(key => key === 'projects' || props.admin);
      return <Show when={links().length}>
        <div class="nav-group">
          <p>{t(group.title)}</p>
          <For each={links()}>{key => <a href={paths[key]}
            aria-current={props.active === key ? 'page' : undefined}
            onClick={event => props.navigate(event, paths[key])}>{t(iMap.nav[key])}</a>}</For>
        </div>
      </Show>;
    }}</For>
  </nav>;
}
