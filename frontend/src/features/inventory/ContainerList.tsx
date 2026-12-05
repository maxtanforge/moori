import { For, Show, createMemo, createSignal } from 'solid-js';
import { dateFormatter, formatMessage, locale, t } from '../../i18n/locales';
import { iMap } from '../../i18n/locales/generated/iMap';
import { TableRegion } from '../../ui/components/TableRegion';
import { Icon } from '../../ui/components/Icon';
import { containerHealth, containerState, portReference, type Container } from './container';
import { formatBytes } from './resources';
import styles from './NodeInventory.module.css';

const columns = [iMap.inventory.name, iMap.pipeline.status, iMap.inventory.image, iMap.inventory.composeProject,
  iMap.inventory.ports, iMap.monitor.cpuSeries, iMap.monitor.memory, iMap.inventory.createdTime, iMap.pipeline.actions];
const date = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });
const shortcuts = [
  { suffix: '/logs', label: iMap.deploy.viewLogs, icon: 'logs' },
  { suffix: '/term', label: iMap.inventory.terminal, icon: 'terminal' },
  { suffix: '/monitor', label: iMap.inventory.monitor, icon: 'pulse' },
] as const;

export function ContainerList(props: {
  items: Container[]; root: string; canCreate: boolean; canOpenTerminal: boolean;
  navigate: (event: MouseEvent, href: string) => void;
}) {
  const [query, setQuery] = createSignal('');
  const [state, setState] = createSignal('');
  const states = createMemo(() => new Map(props.items.map(item => [item.state, containerState(item)])));
  const rows = createMemo(() => {
    const search = query().trim().toLowerCase();
    return props.items.filter(item => (!state() || item.state === state()) &&
      [item.name, item.full_id || item.id, item.image, item.compose_project, containerState(item), containerHealth(item)]
        .some(value => value?.toLowerCase().includes(search)));
  });
  return <>
    <div class={styles.listTools}>
      <input class={styles.search} type="search" aria-label={t(iMap.inventory.search)} placeholder={t(iMap.inventory.searchContainers)}
        value={query()} onInput={event => setQuery(event.currentTarget.value)} />
      <select value={state()} aria-label={t(iMap.inventory.runtimeState)} onChange={event => setState(event.currentTarget.value)}>
        <option value="">{t(iMap.inventory.allStates)}</option>
        <For each={[...new Set([...states().keys(), ...(state() ? [state()] : [])])]}>{key =>
          <option value={key}>{states().get(key) || key}</option>}</For>
      </select>
      <Show when={props.canCreate}><a class="primary action-link" href={props.root + '/containers/new'}
        onClick={event => props.navigate(event, props.root + '/containers/new')}>{t(iMap.inventory.createContainer)}</a></Show>
    </div>
    <TableRegion class={styles.table} label={t(iMap.pipeline.container)}>
      <table><thead><tr><For each={columns}>{col => <th>{t(col)}</th>}</For></tr></thead>
        <tbody><For each={rows()} fallback={<tr><td colspan={columns.length}>{formatMessage(iMap.inventory.noMatch, { resource: t(iMap.pipeline.container) })}</td></tr>}>
          {item => {
            const href = item.full_id && /^[0-9a-f]{64}$/.test(item.full_id) ? props.root + '/containers/' + item.full_id : '';
            const health = () => containerHealth(item);
            return <tr>
              <td><Show when={href} fallback={item.name}><a href={href} onClick={event => props.navigate(event, href)}>{item.name}</a></Show></td>
              <td><span class={styles.state} data-state={item.state}>{containerState(item)}</span>
                <Show when={health() !== '—'}><small data-health={item.health}>{health()}</small></Show></td>
              <td><code>{item.image}</code></td><td>{item.compose_project || '—'}</td>
              <td><For each={item.ports || []} fallback="—">{port => <code>{portReference(port)}</code>}</For></td>
              <td>{item.stats?.cpu_percent == null ? '—' : (item.stats.cpu_percent / 100).toLocaleString(locale(), { style: 'percent', maximumFractionDigits: 1 })}</td>
              <td>{formatBytes(item.stats?.memory_bytes)}</td>
              <td>{item.created ? date.format(new Date(item.created * 1000)) : '—'}</td>
              <td><Show when={href}><div class={styles.rowLinks}><For each={shortcuts}>{link =>
                <Show when={link.suffix !== '/term' || (item.state === 'running' && props.canOpenTerminal)}>
                  <a href={href + link.suffix} title={t(link.label)} aria-label={t(link.label) + ' · ' + item.name}
                    onClick={event => props.navigate(event, href + link.suffix)}><Icon name={link.icon} /></a>
                </Show>}</For></div></Show></td>
            </tr>;
          }}
        </For></tbody>
      </table>
    </TableRegion>
  </>;
}
