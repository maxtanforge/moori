import { Show, createEffect, createSignal, onCleanup, onSettled, type ParentProps } from 'solid-js';
import { useLocation } from '@solidjs/router';
import { paths } from '../app/routes';
import { LanguageSelect } from '../i18n/LanguageSelect';
import { t } from '../i18n/locales';
import { iMap } from '../i18n/locales/generated/iMap';
import { Icon } from '../ui/components/Icon';
import { ConsoleNavigation, SettingsNavigation, isSetting, type NodeIdentity, type NodeLocation } from './ConsoleNavigation';

export function ConsoleLayout(props: ParentProps<{
  account?: { username: string; platform_admin: boolean; server_version?: string };
  home: string; active: string; node?: NodeLocation; identity?: NodeIdentity;
  navigate: (event: MouseEvent, path: string) => void; go: (path: string) => void; signOut: () => void;
}>) {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = createSignal(false);
  let header!: HTMLElement;
  let shell!: HTMLDivElement;
  let menuToggle: HTMLButtonElement | undefined;
  const setting = () => props.account?.platform_admin && isSetting(props.active) ? props.active : undefined;
  const sectionTitle = () => props.active === 'account' ? t(iMap.account.settings) :
    setting() ? t(iMap.nav.settings) : t(props.active === 'nodes' ? iMap.nav.runtime : iMap.nav.projects);
  createEffect(() => [location.pathname, props.account?.username], () => { setMenuOpen(false); });
  onSettled(() => {
    const resize = () => shell.style.setProperty('--console-top-height', header.getBoundingClientRect().height + 'px');
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(header);
    onCleanup(() => observer.disconnect());
  });

  function go(next: string) {
    if (next === location.pathname + location.search + location.hash) setMenuOpen(false);
    props.go(next);
  }
  function navigate(event: MouseEvent, next: string) {
    if (next === location.pathname + location.search + location.hash && event.button === 0 &&
        !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) setMenuOpen(false);
    props.navigate(event, next);
  }

  return <>
    <a class="skip" href="#content">{t(iMap.nav.skip)}</a>
    <header ref={header} class={props.account ? 'top top-workspace' : 'top top-auth'}>
      <div class="identity">
        <a class="brand" href={props.home} onClick={event => navigate(event, props.home)}>
          <img src="/favicon.ico" width="32" height="32" alt="" />
          <span>Moori<small>{props.account?.server_version ? t(iMap.nav.server) + ' ' + props.account?.server_version : t(iMap.nav.console)}</small></span>
        </a>
      </div>
      <Show when={props.account}>
        <button ref={menuToggle} class="menu-toggle" type="button" aria-expanded={menuOpen() ? "true" : "false"}
          aria-label={t(iMap.nav.menu)} title={t(iMap.nav.menu)} aria-controls="console-nav"
          onClick={() => setMenuOpen(open => !open)}><Icon name="menu" /></button>
        <div class="location"><span>{sectionTitle()}</span>
          <Show when={props.node?.id || setting()}><span aria-hidden="true">/</span>
            <strong>{setting() ? t(iMap.nav[setting()!]) : props.node?.id === 'local' ? t(iMap.pipeline.localDocker) : props.node?.id}</strong></Show>
        </div>
      </Show>
      <div class="account"><LanguageSelect />
        <Show when={props.account}>
          <a class="profile" href={paths.account} aria-label={t(iMap.account.settings)} title={t(iMap.account.settings)}
            onClick={event => navigate(event, paths.account)}><span class="avatar" aria-hidden="true">{Array.from(props.account?.username || '').slice(0, 2).join('').toUpperCase()}</span><span class="username">{props.account?.username}</span></a>
          <button class="logout" type="button" aria-label={t(iMap.nav.logout)} title={t(iMap.nav.logout)} onClick={props.signOut}><Icon name="logout" /></button>
        </Show>
      </div>
    </header>
    <div ref={shell} class={props.account ? "shell signed-in" : "shell"}>
      <Show when={props.account}>
        <ConsoleNavigation open={menuOpen()} admin={!!props.account?.platform_admin} active={props.active} navigate={navigate} go={go} node={props.node} identity={props.identity}
          close={() => { setMenuOpen(false); menuToggle?.focus(); }} />
      </Show>
      <main id="content" tabindex="-1">
        <Show when={setting()}><div class="settings-title page-title"><span class="workspace-glyph"><Icon name="settings" /></span><strong>{t(iMap.nav.settings)}</strong></div></Show>
        <div class={setting() ? 'settings-layout' : undefined}>
          <Show when={setting()}>{key => <SettingsNavigation active={key()} navigate={navigate} go={go} />}</Show>
          <div class="workspace-content">
            {props.children}
          </div>
        </div>
      </main>
    </div>
  </>;
}
