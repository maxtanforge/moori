import { ContainerStatusBadge } from '../../../shared/inventory/ContainerStatusBadge';
import { createListActions, type ListManagement } from './ContainerListActions';
import { useContainerFilters } from './containerFilters';
import { For, Show, createEffect, createMemo, createSignal } from 'solid-js';
import { dateFormatter, formatMessage, locale, t } from '../../../i18n/locales';
import { iMap } from '../../../i18n/locales/generated/iMap';
import { TableRegion } from '../../../ui/components/TableRegion';
import { Icon } from '../../../ui/components/Icon';
import { containerStatus, containerState, containerStatusLabel, publishedPortLabels, type Container } from '../../../shared/inventory/container';
import { formatBytes } from '../../../shared/inventory/resources';
import styles from './NodeInventory.module.css';

const columns = [iMap.inventory.name, iMap.pipeline.status, iMap.inventory.image, iMap.inventory.composeProject,
  iMap.inventory.ports, iMap.monitor.cpuSeries, iMap.monitor.memory, iMap.inventory.createdTime, iMap.pipeline.actions];
const date = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });
const shortcuts = [
  { suffix: '/term', label: iMap.inventory.terminal, icon: 'terminal' },
  { suffix: '/monitor', label: iMap.inventory.monitor, icon: 'pulse' },
] as const;

export function ContainerList(props: ListManagement & {
  items: Container[]; root: string; canCreate: boolean; canOpenTerminal: boolean;
  navigate: (event: MouseEvent, href: string) => void;
}) {
  const { params, link: filteredLink, update } = useContainerFilters();
  const states = createMemo(() => {
    const options = new Set(props.items.map(item => item.state));
    for (const item of props.items) options.add(containerStatus(item).code);
    if (params.state) options.add(params.state);
    return [...options].filter(Boolean);
  });
  const rows = createMemo(() => {
    const search = (params.q || '').trim().toLowerCase();
    return props.items.filter(item => (!params.state || item.state === params.state || containerStatus(item).code === params.state) &&
      [item.name, item.full_id || item.id, item.image, item.compose_project, containerState(item), containerStatus(item).label]
        .some(value => value?.toLowerCase().includes(search)));
  });
  const actions = createListActions(props,rows,props.root);
  const [moreFor, setMoreFor] = createSignal('');
  let selectAll!: HTMLInputElement;
  createEffect(() => actions.selected().length > 0 && actions.selected().length < actions.selectable().length,
    partial => { selectAll.indeterminate = partial; });
  return <>
    <div class={styles.listTools}>
      <input class={styles.search} type="search" aria-label={t(iMap.inventory.search)} placeholder={t(iMap.inventory.searchContainers)}
        value={params.q || ''} onInput={event => update('q', event.currentTarget.value)} />
      <select value={params.state || ''} aria-label={t(iMap.pipeline.status)} onChange={event => update('state', event.currentTarget.value)}>
        <option value="">{t(iMap.inventory.allStates)}</option>
        <For each={states()}>{key =>
          <option value={key}>{containerStatusLabel(key)}</option>}</For>
      </select>
      <Show when={props.canCreate}><a class="primary action-link" href={filteredLink(props.root + '/containers/new')}
        onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{t(iMap.inventory.createContainer)}</a></Show>
    </div>
    {actions.controls()}
    <TableRegion fill class={styles.table} label={t(iMap.pipeline.container)}>
      <table><thead><tr><th class={styles.pick}><input ref={selectAll} type="checkbox" aria-label={t(iMap.inventory.selectVisible)}
        checked={!!actions.selectable().length && actions.selected().length === actions.selectable().length}
        disabled={actions.busy() || !actions.selectable().length} onChange={event => actions.pick(actions.selectable(),event.currentTarget.checked)} /></th><For each={columns}>{col => <th>{t(col)}</th>}</For></tr></thead>
        <tbody><For each={rows()} fallback={<tr><td colspan={columns.length + 1}>{formatMessage(iMap.inventory.noMatch, { resource: t(iMap.pipeline.container) })}</td></tr>}>
          {item => {
            const href = item.full_id && /^[0-9a-f]{64}$/.test(item.full_id) ? props.root + '/containers/' + item.full_id : '';
            const ports = createMemo(() => publishedPortLabels(item.ports));
            return <tr>
              <td class={styles.pick}><input type="checkbox" aria-label={formatMessage(iMap.inventory.selectNamed,{name:item.name})}
                checked={actions.picked().has(actions.id(item))} disabled={actions.busy() || !(actions.allowed('start',item) || actions.allowed('stop',item))}
                onChange={event => actions.pick([item],event.currentTarget.checked)} /></td>
              <td><span class="table-value"><Show when={href} fallback={item.name}><a href={filteredLink(href)} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{item.name}</a></Show></span>
                <Show when={item.created}><small class={styles.compactInfo}>{t(iMap.inventory.createdTime)} · {date.format(new Date(item.created! * 1000))}</small></Show>
                <Show when={item.compose_project}><small class={styles.compactInfo}>{item.compose_project}</small></Show>
                <Show when={ports().length === 1}><small class={styles.compactInfo}>{ports()[0]}</small></Show>
                <Show when={ports().length > 1}><details class={styles.compactInfo}>
                  <summary aria-label={item.name + ' · ' + t(iMap.inventory.ports) + ' · ' + ports().length}>{ports()[0]} +{ports().length - 1}</summary>
                  <For each={ports().slice(1)}>{label => <code>{label}</code>}</For>
                </details></Show>
              </td>
              <td><ContainerStatusBadge item={item} /></td>
              <td><code class="table-value">{item.image}</code></td>
              <td><span class="table-value">{item.compose_project || '—'}</span></td>
              <td class="table-compact"><For each={ports()} fallback="—">{label => <code>{label}</code>}</For></td>
              <td class="table-compact">{item.stats?.cpu_percent == null ? '—' : (item.stats.cpu_percent / 100).toLocaleString(locale(), { style: 'percent', maximumFractionDigits: 1 })}</td>
              <td class="table-compact">{formatBytes(item.stats?.memory_bytes)}</td>
              <td class="table-compact">{item.created ? date.format(new Date(item.created * 1000)) : '—'}</td>
              <td><Show when={href}><div class={styles.rowLinks}>
                <a href={filteredLink(href + '/logs')} title={t(iMap.deploy.viewLogs)} aria-label={t(iMap.deploy.viewLogs) + ' · ' + item.name}
                  onClick={event => props.navigate(event,event.currentTarget.getAttribute('href')!)}><Icon name="logs" /></a>
                <button class={styles.more} type="button" aria-label={t(iMap.pipeline.actions) + ' · ' + item.name} aria-expanded={moreFor() === href ? 'true' : 'false'}
                  aria-controls={'actions-' + actions.id(item)} onClick={() => setMoreFor(previous => previous === href ? '' : href)}>•••</button>
                <div id={'actions-' + actions.id(item)} class={styles.secondary} data-open={moreFor() === href ? 'true' : 'false'}><For each={['start','stop','remove'] as const}>{verb => {
                const label = () => t(verb === 'start' ? iMap.inventory.start : verb === 'stop' ? iMap.inventory.stop : iMap.inventory.deleteContainer) + ' · ' + item.name;
                return <Show when={actions.allowed(verb,item)}><button type="button" disabled={actions.busy()} title={label()} aria-label={label()}
                  onClick={() => actions.begin(verb,[item])}><Icon name={verb === 'remove' ? 'trash' : verb} /></button></Show>;
              }}</For><For each={shortcuts}>{link =>
                <Show when={link.suffix !== '/term' || (item.state === 'running' && props.canOpenTerminal)}>
                  <a href={filteredLink(href + link.suffix)} title={t(link.label)} aria-label={t(link.label) + ' · ' + item.name}
                    onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}><Icon name={link.icon} /></a>
                </Show>}</For></div></div></Show></td>
            </tr>;
          }}
        </For></tbody>
      </table>
    </TableRegion>
  </>;
}
