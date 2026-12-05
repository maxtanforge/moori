import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { TableRegion } from '../../ui/components/TableRegion';
import { dateFormatter, t, formatMessage, translateCode } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { NodeDeploymentHistory } from '../deployments/NodeDeploymentHistory';
import { For, Match, Show, Loading, Switch, createMemo, createSignal, lazy, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { ContainerEditor } from './ContainerEditor';
import { ContainerDetails } from './ContainerDetails';
import { ContainerLogs } from '../container-access/ContainerLogs';
import { OperationHistory } from '../operations/OperationHistory';
import { containerHealth, containerState, type Container } from './container';
import { ResourceWorkspace } from './ResourceWorkspace';
import { AgentUpgrade } from '../nodes/AgentUpgrade';
import { ComposeEditor } from '../compose/ComposeEditor';
import { sections, type Section, formatBytes, imageKey, networkKey, type Change, type Compose, type Image, type Network, type Resource, type ResourceSection, type Volume } from './resources';
import styles from './NodeInventory.module.css';

const ContainerTerminal = lazy(() => import('../container-access/ContainerTerminal'));
const MonitorWorkspace = lazy(() => import('../monitoring/MonitorWorkspace'));

const labels: Record<Section, MessageKey> = {
  overview: iMap.inventory.overview, containers: iMap.pipeline.container, compose: iMap.inventory.composeProject, images: iMap.inventory.image,
  networks: iMap.compose.network, volumes: iMap.compose.volume, host: iMap.inventory.hostDocker, monitor: iMap.inventory.monitor, operations: iMap.inventory.history, upgrades: iMap.inventory.agentUpgrade,
};
const connections: Record<string, MessageKey> = { online: iMap.nodes.online, offline: iMap.nodes.offline, never_seen: iMap.nodes.neverSeen, disabled: iMap.nodes.disabled };
type Inventory = {
  available: boolean; message?: string; warning?: string; truncated?: boolean;
  section_times?: Record<string, string>; generated_at?: string;
  container_count: number; running_count: number; image_count: number; network_count: number; volume_count: number;
  containers?: Container[]; images?: Image[]; compose_projects?: Compose[]; networks?: Network[]; volumes?: Volume[];
  host?: { hostname?: string; os?: string; architecture?: string; cpu_count?: number; memory_total_bytes?: number };
  engine?: { version?: string; api_version?: string; storage_driver?: string; root_dir?: string };
};
type Snapshot = {
  version?: string; display_name?: string; contact?: string; last_contact?: string;
  updated_at?: string; stale: boolean; message?: string; overview?: Inventory;
  generation?: number; management_available: boolean; capabilities?: string[];
};
type Row = { key: string; label: string; values: string[]; link?: string };
const formatDate = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

function isResource(section: Section): section is ResourceSection {
  return section === 'images' || section === 'networks' || section === 'volumes' || section === 'compose';
}

export function NodeInventory(props: {
  id: string; section: Section; target?: string; operation?: string; resource?: string; mode: string;
  upgradeGeneration?: number; upgradeTask?: string; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const [snapshot, setSnapshot] = createSignal<Snapshot>();
  const [query, setQuery] = createSignal('');
  const [loading, setLoading] = createSignal(true);
  const [problem, setProblem] = createFeedback();
  const root = `/nodes/${encodeURIComponent(props.id)}`;
  let controller: AbortController | undefined;
  let etag = '';
  const [overrides, setOverrides] = createSignal(new Map<string, {
    generation?: number; item?: Container; observed: number;
  }>());
  const containers = createMemo(() => {
    const items = new Map((snapshot()?.overview?.containers || []).map(item => [item.full_id || item.id, item]));
    for (const [id, change] of overrides()) {
      if (change.generation !== snapshot()?.generation) continue;
      if (change.item) items.set(id, change.item);
      else items.delete(id);
    }
    return [...items.values()];
  });
  const [resourceOverrides, setResourceOverrides] = createSignal<{
    generation?: number; change: Change; observed: number;
  }[]>([]);
  function merged<T extends Resource>(section: ResourceSection, items: T[] | undefined, key: (item: T) => string) {
    const records = new Map((items || []).map(item => [key(item), item]));
    for (const { generation, change } of resourceOverrides()) {
      if (generation !== snapshot()?.generation || change.section !== section) continue;
      if (change.value) records.set(change.key, change.value as T);
      else records.delete(change.key);
    }
    return [...records.values()];
  }

  function apply(changes: Change[]) {
    const generation = snapshot()?.generation;
    setResourceOverrides(old => [
      ...old.filter(entry => !changes.some(item => item.section === entry.change.section && item.key === entry.change.key)),
      ...changes.map(change => ({ generation, change, observed: Date.parse(change.observed || '') || Date.now() })),
    ]);
    setOverrides(old => {
      const next = new Map(old);
      for (const change of changes) {
        if (change.section !== 'compose' || change.value) continue;
        for (const item of containers()) {
          if (item.compose_project === change.key && item.full_id) {
            next.set(item.full_id, { generation, observed: Date.parse(change.observed || '') || Date.now() });
          }
        }
      }
      return next;
    });
    refreshNow();
  }

  const selected = () => containers().find(item => item.full_id === props.target);
  const identity = () => ({ id: props.id, generation: snapshot()?.generation || 0 });
  const management = () => !!snapshot()?.management_available && !!identity().generation;
  const supports = (action: string) => props.id === 'local' || !!snapshot()?.capabilities?.includes(action + '/1');
  const resourceSection = () => isResource(props.section) ? props.section : undefined;
  const showEditor = () => props.section === 'compose' && (props.mode === 'edit' || props.mode === 'create');
  const containerEditor = () => props.section === 'containers' && ['create', 'specs', 'redeploy'].includes(props.mode);
  const inventoryView = () => !props.target && !containerEditor() && ['overview', 'host', 'containers'].includes(props.section);
  const imageChoices = () => [...new Set((snapshot()?.overview?.images || []).flatMap(item => [
    ...item.tags || [], ...item.digests || [], imageKey(item),
  ]))];


  function recordChange(item?: Container, observed?: string) {
    const id = props.target;
    if (!id) return;
    const generation = snapshot()?.generation;
    setOverrides(old => new Map(old).set(id, { item, generation, observed: Date.parse(observed || '') || Date.now() }));
    refreshNow();
  }

  function editorChanged(item?: Container, oldTarget?: string, recorded?: string) {
    const generation = identity().generation;
    const observed = Date.parse(recorded || item?.state_observed_at || '') || Date.now();
    const id = item?.full_id;
    if (id) {
      setOverrides(previous => {
        const next = new Map(previous);
        if (oldTarget && oldTarget !== id) next.set(oldTarget, { generation, observed });
        next.set(id, { generation, observed, item });
        return next;
      });
    }
    refreshNow();
  }

  function refreshNow() {
    controller?.abort();
    controller = undefined;
    void refresh();
  }

  const listing = createMemo(() => {
    if (props.section !== 'containers') return { columns: [], rows: [] };
    const text = query().trim().toLowerCase();
    const rows: Row[] = containers().map(item => ({
      key: item.full_id || item.id, label: item.name,
      link: item.full_id && /^[0-9a-f]{64}$/.test(item.full_id) ? root + '/containers/' + item.full_id : undefined,
      values: [containerState(item), containerHealth(item), item.image],
    }));
    return { columns: [t(iMap.pipeline.container), t(iMap.inventory.runtimeState), t(iMap.inventory.health), t(iMap.inventory.image)], rows: rows.filter(row => [row.key, row.label, ...row.values].some(value => value.toLowerCase().includes(text))) };
  });

  async function refresh() {
    if (controller) return;
    const active = new AbortController();
    controller = active;
    setLoading(true);
    setProblem('');
    try {
      const response = await fetch(`/api/v1/nodes/${encodeURIComponent(props.id)}/resources`, {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: active.signal,
        headers: etag ? { 'If-None-Match': etag } : {},
      });
      if (response.status === 304) {
        const last = response.headers.get('X-Moori-Last-Contact');
        setSnapshot(previous => previous && { ...previous, last_contact: last || undefined });
      } else {
        if (!response.ok) throw new APIError(response.status, formatMessage(iMap.inventory.httpRead, { status: response.status }));
        const data = await response.json() as Snapshot;
        if (active.signal.aborted) return;
        etag = response.headers.get('ETag') || '';
        const sample = Date.parse(data.overview?.section_times?.containers || data.overview?.generated_at || '');
        setOverrides(previous => new Map([...previous].filter(([, override]) =>
          override.generation === data.generation &&
          (!data.overview?.available || !Number.isFinite(sample) || sample < override.observed),
        )));
        setResourceOverrides(previous => previous.filter(entry => {
          const section = entry.change.section === 'compose' ? 'containers' : entry.change.section;
          const sampled = Date.parse(data.overview?.section_times?.[section] || data.overview?.generated_at || '');
          return entry.generation === data.generation &&
            (!data.overview?.available || !Number.isFinite(sampled) || sampled < entry.observed);
        }));
        setSnapshot(data);
      }
    } catch (error) {
      if (active.signal.aborted) return;
      setProblem(() => describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (!active.signal.aborted) setLoading(false);
      if (controller === active) controller = undefined;
    }
  }

  onSettled(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 10000);
    onCleanup(() => { clearInterval(timer); controller?.abort(); });
  });

  return <>
    <header class={styles.heading}>
      <div>
        <h1>{snapshot()?.display_name || (props.id === 'local' ? t(iMap.pipeline.localDocker) : props.id)}</h1>
        <p class="muted">{props.id === 'local' ? t(iMap.inventory.localExecutor) : snapshot()?.version ? 'Agent ' + snapshot()?.version : t(iMap.nodes.noVersion)}
          {' · '}{translateCode(connections, snapshot()?.contact || '', t(iMap.nodes.noContact))}</p>
      </div>
      <div class={styles.actions}>
        <button onClick={() => void refresh()} disabled={loading()}>{t(iMap.inventory.refreshSnapshot)}</button>
      </div>
    </header>
    <nav class="tabs" aria-label={t(iMap.inventory.nodeResources)}>
      <For each={sections.filter(section => section !== 'upgrades' || props.id !== 'local')}>{section => <a href={`${root}/${section}`} aria-current={props.section === section ? 'page' : undefined}
        onClick={event => { setQuery(''); props.navigate(event, `${root}/${section}`); }}>{t(labels[section])}</a>}</For>
    </nav>
    <Show when={problem()}><Notice>{problem()}</Notice></Show>
    <Show when={snapshot()?.stale}><p class={styles.notice}>{t(iMap.inventory.stale)}</p></Show>
    <Show when={props.target} keyed>{target =>
      <Show when={identity().generation} keyed fallback={<p class="panel" role="status">{snapshot()?.message || t(iMap.inventory.loadingNode)}</p>}>
        {generation => <Switch>
          <Match when={props.mode === 'logs'}>
            <ContainerLogs node={{ id: props.id, generation }} target={target}
              name={selected()?.name || target.slice(0, 12)}
              supportsStream={props.id === 'local' || !!snapshot()?.capabilities?.includes('stream.logs/1')}
              back={root + '/containers/' + target} navigate={props.navigate} confirmSession={props.confirmSession} />
          </Match>
          <Match when={props.mode === 'term'}>
            <Loading fallback={<p class="panel" role="status">{t(iMap.inventory.loadingTerminal)}</p>}>
              <ContainerTerminal node={{ id: props.id, generation }} target={target}
                name={selected()?.name || target.slice(0, 12)}
                back={root + '/containers/' + target} navigate={props.navigate} />
            </Loading>
          </Match>
          <Match when={props.mode === 'monitor'}>
            <Loading fallback={<p class="panel" role="status">{t(iMap.inventory.loadingContainerMonitor)}</p>}>
              <MonitorWorkspace node={{ id: props.id, generation }} container={target}
                name={selected()?.name || target.slice(0, 12)} back={root + '/containers/' + target}
                navigate={props.navigate} confirmSession={props.confirmSession} />
            </Loading>
          </Match>
          <Match when={props.mode === 'deployments'}>
            <Show when={selected()?.name && !selected()?.compose_project && selected()?.name} fallback={<p role="status">{t(iMap.inventory.noStandalone)}</p>}>{name =>
              <NodeDeploymentHistory title={name()} root={root} back={root + '/containers/' + target}
                endpoint={'/api/v1/nodes/' + encodeURIComponent(props.id) + '/container-deployment-runs/' + encodeURIComponent(name()) +
                  '?' + new URLSearchParams({ generation: String(generation), container_id: target })}
                confirmSession={props.confirmSession} navigate={props.navigate} />
            }</Show>
          </Match>
          <Match when={props.mode === 'detail'}>
            <ContainerDetails node={{ id: props.id, generation }} target={target}
              container={selected()} management={management()} capabilities={snapshot()?.capabilities}
              onChanged={recordChange} root={root} navigate={props.navigate} confirmSession={props.confirmSession} />
          </Match>
        </Switch>}
      </Show>
    }</Show>
    <Show when={containerEditor() && identity().generation} keyed
      fallback={containerEditor() && <p role="status">{snapshot()?.message || t(iMap.inventory.loadingNode)}</p>}>
      {generation => <Show when={props.mode + ':' + (props.target || '')} keyed>{view =>
        <ContainerEditor node={{ id: props.id, generation }} root={root} target={props.target}
          recreate={view.startsWith('redeploy:')} management={management()} supports={supports}
          images={imageChoices()} volumes={(snapshot()?.overview?.volumes || []).map(item => item.name)}
          networks={(snapshot()?.overview?.networks || []).map(item => item.name).filter(name => name !== 'host' && name !== 'none')}
          changed={editorChanged} navigate={props.navigate} confirmSession={props.confirmSession} />
      }</Show>}
    </Show>
    <Show when={props.section === 'compose' && props.mode === 'deployments' && props.resource} keyed>{name =>
      <NodeDeploymentHistory title={name} root={root} back={root + '/compose/' + encodeURIComponent(name)}
        endpoint={'/api/v1/nodes/' + encodeURIComponent(props.id) + '/compose-projects/' + encodeURIComponent(name) + '/runs'}
        confirmSession={props.confirmSession} navigate={props.navigate} />
    }</Show>
    <Show when={props.mode !== 'deployments' && resourceSection()} keyed>{section =>
      <Show when={showEditor()} fallback={
        <ResourceWorkspace section={section} resource={props.resource} node={identity()} root={root}
          management={management()} capabilities={snapshot()?.capabilities}
          containers={containers()} volumes={merged('volumes', snapshot()?.overview?.volumes, item => item.name)}
          networks={merged('networks', snapshot()?.overview?.networks, networkKey)}
          images={merged('images', snapshot()?.overview?.images, imageKey)}
          compose={merged('compose', snapshot()?.overview?.compose_projects, item => item.name)}
          changed={apply} navigate={props.navigate} confirmSession={props.confirmSession} />
      }>
        <Show when={props.mode + ':' + (props.resource || '')} keyed>{route =>
          <ComposeEditor project={route.startsWith('edit:') ? route.slice(5) : undefined}
            node={identity()} root={root} management={management()} supports={supports}
            containers={containers()} images={snapshot()?.overview?.images || []}
            volumes={snapshot()?.overview?.volumes || []} networks={snapshot()?.overview?.networks || []}
            changed={refreshNow} navigate={props.navigate} confirmSession={props.confirmSession} />
        }</Show>
      </Show>
    }</Show>
    <Show when={props.section === 'monitor' && identity().generation} keyed>{generation =>
      <Loading fallback={<p class="panel" role="status">{t(iMap.inventory.loadingNodeMonitor)}</p>}>
        <MonitorWorkspace node={{ id: props.id, generation }} name={snapshot()?.display_name || (props.id === 'local' ? t(iMap.pipeline.localDocker) : props.id)}
          back={root + '/overview'} navigate={props.navigate} confirmSession={props.confirmSession} />
      </Loading>
    }</Show>
    <Show when={props.section === 'upgrades' && !props.upgradeGeneration && !identity().generation}>
      <p class="panel" role="status">{snapshot()?.message || t(iMap.inventory.loadingIdentity)}</p>
    </Show>
    <Show when={props.section === 'upgrades' && props.id !== 'local' && (props.upgradeGeneration || identity().generation)} keyed>{generation =>
      <AgentUpgrade node={{ id: props.id, generation }} root={root} task={props.upgradeTask} capabilities={snapshot()?.capabilities}
        confirmSession={props.confirmSession} navigate={props.navigate} />
    }</Show>
    <Show when={props.section === 'operations'}>
      <OperationHistory id={props.id} operation={props.operation} root={root} navigate={props.navigate} confirmSession={props.confirmSession} />
    </Show>
    <Show when={inventoryView() && snapshot()?.overview} fallback={inventoryView() && <p class="panel" role="status">{loading() ? t(iMap.inventory.loadingResources) : snapshot()?.message || t(iMap.inventory.waitingResources)}</p>}>
      {overview => <section class="panel" aria-label={t(labels[props.section])}>
        <Show when={overview().warning}><p class={styles.notice}>{overview().warning}</p></Show>
        <Show when={overview().truncated}><p class={styles.notice}>{t(iMap.inventory.inventoryTruncated)}</p></Show>
        <Show when={!overview().available && overview().message}><p class={styles.notice}>{overview().message}</p></Show>
        <Show when={props.section === 'overview'}>
          <dl class={styles.facts}>
            <div><dt>{t(iMap.pipeline.container)}</dt><dd>{formatMessage(iMap.inventory.containerCount, { total: overview().container_count, running: overview().running_count })}</dd></div>
            <div><dt>{t(iMap.inventory.image)}</dt><dd>{overview().image_count}</dd></div>
            <div><dt>{t(iMap.compose.network)}</dt><dd>{overview().network_count}</dd></div>
            <div><dt>{t(iMap.compose.volume)}</dt><dd>{overview().volume_count}</dd></div>
            <Show when={snapshot()?.updated_at}>{time => <div><dt>{t(iMap.inventory.snapshotTime)}</dt><dd>{formatDate.format(new Date(time()))}</dd></div>}</Show>
          </dl>
        </Show>
        <Show when={props.section === 'host'}>
          <dl class={styles.facts}>
            <div><dt>{t(iMap.inventory.hostname)}</dt><dd>{overview().host?.hostname || '—'}</dd></div>
            <div><dt>{t(iMap.audit.system)}</dt><dd>{[overview().host?.os, overview().host?.architecture].filter(Boolean).join(' · ') || '—'}</dd></div>
            <div><dt>{t(iMap.inventory.processors)}</dt><dd>{overview().host?.cpu_count || '—'}</dd></div>
            <div><dt>{t(iMap.monitor.memory)}</dt><dd>{formatBytes(overview().host?.memory_total_bytes)}</dd></div>
            <div><dt>{t(iMap.inventory.dockerVersion)}</dt><dd>{overview().engine?.version || '—'}</dd></div>
            <div><dt>{t(iMap.inventory.dockerRoot)}</dt><dd>{overview().engine?.root_dir || '—'}</dd></div>
          </dl>
        </Show>
        <Show when={listing().columns.length > 0}>
          <Show when={management() && supports('container.create')}>
            <a href={root + '/containers/new'} onClick={event => props.navigate(event, root + '/containers/new')}>{t(iMap.inventory.createContainer)}</a>
          </Show>
          <label class={styles.search}>{t(iMap.inventory.search)}<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
          <TableRegion class={styles.table} label={t(labels[props.section])}>
            <table><thead><tr><For each={listing().columns}>{column => <th>{column}</th>}</For></tr></thead>
              <tbody><For each={listing().rows} fallback={<tr><td colspan={listing().columns.length}>{formatMessage(iMap.inventory.noMatch, { resource: t(labels[props.section]) })}</td></tr>}>
                {row => <tr><td><Show when={row.link} fallback={row.label}>{link => <a href={link()} onClick={event => props.navigate(event, link())}>{row.label}</a>}</Show></td>
                  <For each={row.values}>{value => <td>{value}</td>}</For>
                </tr>}
              </For></tbody>
            </table>
          </TableRegion>
        </Show>
      </section>}
    </Show>
  </>;
}
