import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { readPages } from '../api/pagination';
import { sections, type Section } from '../shared/inventory/resources';
import { connectionLabels, sectionIcons, sectionLabels } from '../shared/inventory/sectionLabels';
import { t } from '../i18n/locales';
import { iMap } from '../i18n/locales/generated/iMap';
import { Icon, type IconName } from '../ui/components/Icon';
import { paths } from '../app/routes';

type Navigate = (event: MouseEvent, path: string) => void;
export type NodeLocation = { id: string; section: Section };
const settingsGroups = [
  { title: iMap.nav.shared, links: ['registries', 'templates'] },
  { title: iMap.nav.automation, links: ['targets', 'tokens', 'webhooks'] },
  { title: iMap.nav.platform, links: ['users', 'alerts', 'audit'] },
] as const;
type Setting = typeof settingsGroups[number]['links'][number];
const settingsIcons: Record<Setting, IconName> = {
  registries: 'image', templates: 'compose', targets: 'workflow', tokens: 'key', webhooks: 'network',
  users: 'user', alerts: 'pulse', audit: 'logs',
};
export function isSetting(key: string): key is Setting {
  return Object.hasOwn(settingsIcons, key);
}

export function SettingsNavigation(props: { active: Setting; navigate: Navigate; go: (path: string) => void }) {
  const [expanded, setExpanded] = createSignal(false);
  let toggle: HTMLButtonElement | undefined;
  return <nav class="settings-nav" aria-label={t(iMap.nav.settings)} onKeyDown={event => {
    if (event.key === 'Escape' && expanded()) { setExpanded(false); toggle?.focus(); }
  }}>
    <button type="button" ref={toggle} class="settings-disclosure" aria-controls="settings-groups"
      aria-expanded={expanded() ? 'true' : 'false'} onClick={() => setExpanded(open => !open)}>
      <Icon name={settingsIcons[props.active]} /><strong>{t(iMap.nav[props.active])}</strong>
      <span>{t(iMap.nav.switchSection)}</span><Icon name="chevron" />
    </button>
    <div id="settings-groups">
    <For each={settingsGroups}>{group => <div class="settings-group">
      <h2>{t(group.title)}</h2>
      <For each={group.links}>{key => <a href={paths[key]} aria-current={props.active === key ? 'page' : undefined}
        onClick={event => { setExpanded(false); props.navigate(event, paths[key]); }}><Icon name={settingsIcons[key]} />{t(iMap.nav[key])}</a>}</For>
    </div>}</For>
    </div>
  </nav>;
}

export type NodeIdentity = { id: string; contact?: string; version?: string };
function NodeNavigation(props: { node: NodeLocation; identity?: NodeIdentity; navigate: Navigate; go: (path: string) => void }) {
  const [agents, setAgents] = createSignal<{ id: string; display_name?: string }[]>([]);
  const abort = new AbortController();
  onCleanup(() => abort.abort());
  onSettled(() => { void readPages<{ id: string; display_name?: string }>('/api/v1/agents', abort.signal)
    .then(setAgents).catch(() => {}); });
  const options = () => {
    const list = [{ id: 'local', display_name: t(iMap.pipeline.localDocker) }, ...agents().filter(item => item.id !== 'local')];
    if (!list.some(item => item.id === props.node.id)) list.push({ id: props.node.id, display_name: props.node.id });
    return list;
  };
  return <nav class="node-nav" aria-label={t(iMap.inventory.nodeResources)}>
    <label class="node-picker"><Icon name={props.node.id === 'local' ? 'server' : 'remote'} />
      <select aria-label={t(iMap.nav.switchNode)} value={props.node.id} onChange={event => {
        const select = event.currentTarget;
        const next = select.value;
        select.value = props.node.id;
        props.go('/nodes/' + encodeURIComponent(next) + '/' + (next === 'local' && props.node.section === 'upgrades' ? 'overview' : props.node.section));
      }}>
        <For each={options()}>{item => <option value={item.id} selected={item.id === props.node.id}>{item.display_name || item.id}</option>}</For>
      </select>
      <Show when={props.identity}>{identity => <small class="node-meta">
        {t(connectionLabels[identity().contact || ''] || iMap.nodes.noContact)}
        <Show when={props.node.id !== 'local' && identity().version}>{version => <> · Agent {version()}</>}</Show>
      </small>}</Show>
    </label>
    <For each={sections.filter(section => section !== 'upgrades' || props.node.id !== 'local')}>{section => {
      const href = () => '/nodes/' + encodeURIComponent(props.node.id) + '/' + section;
      return <a href={href()} aria-current={props.node.section === section ? 'page' : undefined}
        onClick={event => props.navigate(event, href())}><Icon name={sectionIcons[section]} />{t(sectionLabels[section])}</a>;
    }}</For>
  </nav>;
}

export function ConsoleNavigation(props: {
  open: boolean; admin: boolean; active: string; node?: NodeLocation; identity?: NodeIdentity; close: () => void; navigate: Navigate; go: (path: string) => void;
}) {
  return <aside id="console-nav" class={props.open ? 'sidebar menu-open' : 'sidebar'} onKeyDown={event => {
    if (event.key === 'Escape' && props.open) props.close();
  }}>
    <nav aria-label={t(iMap.nav.console)}>
      <a href={paths.projects} aria-current={props.active === 'projects' ? 'page' : undefined}
        onClick={event => props.navigate(event, paths.projects)}><Icon name="deploy" />{t(iMap.nav.projects)}</a>
      <Show when={props.admin}>
        <a class="runtime-link" href={paths.nodes} aria-current={props.active === 'nodes' && !props.node ? 'page' : undefined}
          onClick={event => props.navigate(event, paths.nodes)}><Icon name="server" />{t(iMap.nav.runtime)}</a>
        <Show when={props.node}>{node => <NodeNavigation node={node()} identity={props.identity?.id === node().id ? props.identity : undefined} navigate={props.navigate} go={props.go} />}</Show>
        <a href={paths.registries} aria-current={isSetting(props.active) ? 'location' : undefined}
          onClick={event => props.navigate(event, paths.registries)}><Icon name="settings" />{t(iMap.nav.settings)}</a>
      </Show>
    </nav>
  </aside>;
}
