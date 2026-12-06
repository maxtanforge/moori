import { useContainerFilters } from './containerFilters';
import { Icon } from '../../../ui/components/Icon';
import { PageHeader } from '../../../ui/components/PageHeader';
import { iMap } from '../../../i18n/locales/generated/iMap';
import { createFeedback } from '../../../i18n/feedback';
import { ContainerList } from './ContainerList';
import { dateFormatter, t, formatMessage } from '../../../i18n/locales';
import { Notice } from '../../../ui/components/Notice';
import { NodeDeploymentHistory } from '../history/NodeDeploymentHistory';
import { For, Match, Show, Loading, Switch, createMemo, createSignal, lazy, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError } from '../../../api/client';
import { ContainerEditor } from './ContainerEditor';
import { ContainerDetails } from './ContainerDetails';
import { ContainerLogs } from '../container-access/ContainerLogs';
import { OperationHistory } from '../operations/OperationHistory';
import { type Container } from '../../../shared/inventory/container';
import { ResourceWorkspace } from './ResourceWorkspace';
import { ComposeEditor } from '../compose/ComposeEditor';
import { connectionLabels, sectionLabels, sectionIcons } from '../../../shared/inventory/sectionLabels';
import { type Section, formatBytes, formatCPU, imageKey, networkKey, type Change, type Compose, type Image, type Network, type Resource, type ResourceSection, type Volume } from '../../../shared/inventory/resources';
import styles from './NodeInventory.module.css';

const AgentUpgrade = lazy(() => import('../AgentUpgrade'));
const ContainerTerminal = lazy(() => import('../container-access/ContainerTerminal'));
const MonitorWorkspace = lazy(() => import('../monitoring/MonitorWorkspace'));

type Inventory = {
  available: boolean; message?: string; warning?: string; truncated?: boolean;
  section_times?: Record<string, string>; generated_at?: string;
  container_count: number; running_count: number; image_count: number; network_count: number; volume_count: number;
  containers?: Container[]; images?: Image[]; compose_projects?: Compose[]; networks?: Network[]; volumes?: Volume[];
  filesystems?: { mountpoint: string; filesystem?: string; total_bytes: number; avail_bytes: number; usage_unavailable?: boolean }[];
  host?: { uptime_seconds?: number; vendor?: string; product?: string; cpu_percent?: number; memory_available_bytes?: number; kernel?: string; cpu_model?: string; interfaces?: { name: string; rx_bytes: number; tx_bytes: number }[]; hostname?: string; os?: string; architecture?: string; cpu_count?: number; memory_total_bytes?: number };
  engine?: { name?: string; logging_driver?: string; default_runtime?: string; cgroup_driver?: string; cgroup_version?: string; version?: string; api_version?: string; storage_driver?: string; root_dir?: string };
};
type Snapshot = {
  version?: string; display_name?: string; contact?: string; last_contact?: string;
  updated_at?: string; stale: boolean; message?: string; overview?: Inventory;
  generation?: number; management_available: boolean; capabilities?: string[];
};
const formatDate = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

function isResource(section: Section): section is ResourceSection {
  return section === 'images' || section === 'networks' || section === 'volumes' || section === 'compose';
}

export function NodeInventory(props: {
  reportIdentity: (identity: { id: string; version?: string; contact?: string }) => void;
  id: string; section: Section; target?: string; operation?: string; resource?: string; mode: string;
  upgradeGeneration?: number; upgradeTask?: string; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const { link: filteredLink } = useContainerFilters();
  const [snapshot, setSnapshot] = createSignal<Snapshot>();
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

  const memoryUsed = () => {
    const host = snapshot()?.overview?.host;
    if (!host?.memory_total_bytes || host.memory_available_bytes == null || host.memory_available_bytes > host.memory_total_bytes) return;
    return host.memory_total_bytes - host.memory_available_bytes;
  };
  const selected = () => containers().find(item => item.full_id === props.target);
  const upgradeGeneration = () => props.section === 'upgrades' && props.id !== 'local' && (props.upgradeGeneration || identity().generation);
  const identity = () => ({ id: props.id, generation: snapshot()?.generation || 0 });
  const management = () => !!snapshot()?.management_available && !!identity().generation;
  const supports = (action: string) => props.id === 'local' || !!snapshot()?.capabilities?.includes(action + '/1');
  const resourceSection = () => isResource(props.section) ? props.section : undefined;
  const detailTitle = () => {
    if (!props.resource || props.mode !== 'detail') return;
    if (props.section === 'images') {
      const item = merged('images', snapshot()?.overview?.images, imageKey).find(item => imageKey(item) === props.resource);
      return item?.tags?.[0] || item?.id;
    }
    if (props.section === 'networks') return merged('networks', snapshot()?.overview?.networks, networkKey).find(item => networkKey(item) === props.resource)?.name;
    return props.resource;
  };
  const showEditor = () => props.section === 'compose' && (props.mode === 'edit' || props.mode === 'create');
  const containerEditor = () => props.section === 'containers' && ['create', 'specs', 'redeploy'].includes(props.mode);
  const inventoryView = () => !props.target && !containerEditor() && ['overview', 'host', 'containers'].includes(props.section);
  const imageChoices = () => [...new Set((snapshot()?.overview?.images || []).flatMap(item => [
    ...item.tags || [], ...item.digests || [], imageKey(item),
  ]))];


  function recordChange(item?: Container, observed?: string, id = props.target) {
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
        props.reportIdentity({ id: props.id, version: data.version, contact: data.contact });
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
    <Show when={!upgradeGeneration() && props.mode !== 'logs' && !(props.target && identity().generation && props.mode === 'detail')}><PageHeader class={styles.heading} icon={sectionIcons[props.section]}
      title={detailTitle() || t(props.mode === 'createContainer' ? iMap.inventory.createContainer : props.mode === 'specs' ? iMap.inventory.configure :
        props.mode === 'redeploy' ? iMap.inventory.redeployContainer : props.mode === 'createCompose' ? iMap.compose.newProject :
        props.mode === 'edit' && props.section === 'compose' ? iMap.compose.sourceTitle : props.mode === 'deployments' ? iMap.deploy.history :
        props.mode === 'term' ? iMap.inventory.terminal :
        props.mode === 'monitor' ? iMap.monitor.container : props.section === 'monitor' ? iMap.monitor.node :
        props.target && props.mode === 'detail' ? iMap.inventory.details : sectionLabels[props.section])}
      count={props.section === 'containers' && inventoryView() && snapshot()?.overview ? containers().length : undefined}
      >
      <Show when={props.mode !== 'deployments' || (props.section === 'containers' && !selected()?.name)}>
        <button type="button" class="icon-button" aria-label={t(iMap.inventory.refreshSnapshot)} title={t(iMap.inventory.refreshSnapshot)}
          onClick={() => void refresh()} disabled={loading()}><Icon name="refresh" /></button>
      </Show>
    </PageHeader></Show>
    <Show when={problem()}><Notice>{problem()}</Notice></Show>
    <Show when={['overview','host','operations'].includes(props.section) && !props.operation && snapshot()}>{node => <div class={'panel ' + styles.nodeStatus}>
      <strong>{node().display_name || props.id}</strong>
      <Show when={props.id === 'local'}><small>{t(iMap.pipeline.localDocker)}</small></Show>
      <span data-contact={node().contact}>{t(connectionLabels[node().contact || ''] || iMap.nodes.noContact)}</span>
      <Show when={node().overview?.host}>{host => <small class={styles.machine}>
        {[host().hostname, host().os, node().overview?.engine?.version && 'Docker ' + node().overview!.engine!.version,
          host().cpu_count && formatMessage(iMap.inventory.hostCPUs,{count:host().cpu_count!}),
          host().memory_total_bytes && formatBytes(host().memory_total_bytes)].filter(Boolean).join(' · ')}
      </small>}</Show>
      <Show when={node().last_contact}>{at => <small>{t(iMap.inventory.lastContact)} · {formatDate.format(new Date(at()))}</small>}</Show>
      <Show when={node().capabilities?.length}><details><summary>{t(iMap.inventory.capabilities)}</summary>{node().capabilities?.join(', ')}</details></Show>
    </div>}</Show>
    <Show when={snapshot()?.stale}><p class={styles.notice}>{t(iMap.inventory.stale)}</p></Show>
    <Show when={props.target} keyed>{target =>
      <Show when={identity().generation} keyed fallback={<p class="panel" role="status">{snapshot()?.message || t(iMap.inventory.loadingNode)}</p>}>
        {generation => <Switch>
          <Match when={props.mode === 'logs'}>
            <ContainerLogs list={filteredLink(root + '/containers')} node={{ id: props.id, generation }} target={target}
              name={selected()?.name || target.slice(0, 12)}
              supportsStream={props.id === 'local' || !!snapshot()?.capabilities?.includes('stream.logs/1')}
              back={filteredLink(root + '/containers/' + target)} navigate={props.navigate} confirmSession={props.confirmSession} />
          </Match>
          <Match when={props.mode === 'term'}>
            <Loading fallback={<p class="panel" role="status">{t(iMap.inventory.loadingTerminal)}</p>}>
              <ContainerTerminal node={{ id: props.id, generation }} target={target}
                name={selected()?.name || target.slice(0, 12)}
                back={filteredLink(root + '/containers/' + target)} navigate={props.navigate} />
            </Loading>
          </Match>
          <Match when={props.mode === 'monitor'}>
            <Loading fallback={<p class="panel" role="status">{t(iMap.inventory.loadingContainerMonitor)}</p>}>
              <MonitorWorkspace node={{ id: props.id, generation }} container={target}
                name={selected()?.name || target.slice(0, 12)} back={filteredLink(root + '/containers/' + target)}
                navigate={props.navigate} confirmSession={props.confirmSession} />
            </Loading>
          </Match>
          <Match when={props.mode === 'deployments'}>
            <Show when={selected()?.name && !selected()?.compose_project && selected()?.name} fallback={<p role="status">{t(iMap.inventory.noStandalone)}</p>}>{name =>
              <NodeDeploymentHistory title={name()} root={root} back={filteredLink(root + '/containers/' + target)}
                endpoint={'/api/v1/nodes/' + encodeURIComponent(props.id) + '/container-deployment-runs/' + encodeURIComponent(name()) +
                  '?' + new URLSearchParams({ generation: String(generation), container_id: target })}
                confirmSession={props.confirmSession} navigate={props.navigate} />
            }</Show>
          </Match>
          <Match when={props.mode === 'detail'}>
            <ContainerDetails loading={loading()} refreshSnapshot={() => void refresh()} node={{ id: props.id, generation }} target={target}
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
    <Show when={upgradeGeneration()} keyed>{generation =>
      <Loading fallback={<p role="status">{t(iMap.upgrade.loading)}</p>}><AgentUpgrade refreshNode={() => void refresh()} node={{ id: props.id, generation }} root={root} task={props.upgradeTask} capabilities={snapshot()?.capabilities}
        confirmSession={props.confirmSession} navigate={props.navigate} /></Loading>
    }</Show>
    <Show when={props.section === 'operations'}>
      <OperationHistory id={props.id} operation={props.operation} root={root} navigate={props.navigate} confirmSession={props.confirmSession} />
    </Show>
    <Show when={inventoryView() && snapshot()?.overview} fallback={inventoryView() && <p class="panel" role="status">{loading() ? t(iMap.inventory.loadingResources) : snapshot()?.message || t(iMap.inventory.waitingResources)}</p>}>
      {overview => <section class={props.section === 'containers' ? 'panel ' + styles.containerPanel : 'panel'} aria-label={t(sectionLabels[props.section])}>
        <Show when={overview().warning}><p class={styles.notice}>{overview().warning}</p></Show>
        <Show when={overview().truncated}><p class={styles.notice}>{t(iMap.inventory.inventoryTruncated)}</p></Show>
        <Show when={!overview().available && overview().message}><p class={styles.notice}>{overview().message}</p></Show>
        <Show when={props.section === 'overview'}>
          <div class={styles.overview}>
            <section><h2>{t(iMap.inventory.resourcesTitle)}</h2><div class={styles.tiles}>
              <For each={['containers', 'compose', 'images', 'networks', 'volumes'] as const}>{kind => {
                const count = () => {
                  const view = overview();
                  if (!view.available) return '—';
                  return kind === 'containers' ? view.container_count : kind === 'compose' ? view.compose_projects?.length ?? 0 :
                    kind === 'images' ? view.image_count : kind === 'networks' ? view.network_count : view.volume_count;
                };
                return <a data-resource={kind} href={root + '/' + kind} onClick={event => props.navigate(event, root + '/' + kind)}>
                  <span class="workspace-glyph"><Icon name={sectionIcons[kind]} /></span>
                  <span><strong>{count() ?? '—'}</strong> {t(sectionLabels[kind])}
                    <Show when={kind === 'containers' && overview().available}><small>{formatMessage(iMap.inventory.runningCount, { count: overview().running_count ?? '—' })}</small></Show>
                  </span><Icon name="next" /></a>;
              }}</For>
            </div></section>
            <section class={styles.hostSummary}><h2><Icon name="pulse" /> {t(iMap.inventory.hostMetrics)}</h2>
              <div><span>{t(iMap.monitor.cpu)}</span><strong>{formatCPU(overview().host?.cpu_percent)}</strong></div>
              <Show when={overview().host?.cpu_percent != null}><progress aria-label={t(iMap.monitor.cpu)} max="100" value={overview().host!.cpu_percent} /></Show>
              <div><span>{t(iMap.monitor.memory)}</span><strong>{memoryUsed() == null ? '—' : formatBytes(memoryUsed()) + ' / ' + formatBytes(overview().host?.memory_total_bytes)}</strong></div>
              <Show when={memoryUsed() != null}><progress aria-label={t(iMap.monitor.memory)} max={overview().host?.memory_total_bytes} value={memoryUsed()} /></Show>
              <div><span>{t(iMap.audit.system)}</span><strong>{overview().host?.os || '—'}</strong></div>
              <div><span>{t(iMap.inventory.dockerVersion)}</span><strong>{overview().engine?.version || '—'}</strong></div>
              <nav><For each={['monitor', 'host'] as const}>{section => <a href={root + '/' + section} onClick={event => props.navigate(event, root + '/' + section)}>{t(sectionLabels[section])} ›</a>}</For></nav>
            </section>
          </div>
          <Show when={snapshot()?.updated_at}>{time => <small>{t(iMap.inventory.snapshotTime)} · {formatDate.format(new Date(time()))}</small>}</Show>
        </Show>
        <Show when={props.section === 'host'}>
          <h2>{t(iMap.inventory.hostDocker)}</h2>
          <h3>{t(iMap.inventory.hostMetrics)}</h3>
          <dl class={styles.hostFacts}>
            <For each={[
              [t(iMap.inventory.hostname), overview().host?.hostname], [t(iMap.audit.system), overview().host?.os],
              [t(iMap.inventory.kernel), overview().host?.kernel], [t(iMap.inventory.architecture), overview().host?.architecture],
              [t(iMap.inventory.cpuModel), overview().host?.cpu_model], [t(iMap.inventory.processors), overview().host?.cpu_count],
              [t(iMap.monitor.cpu), formatCPU(overview().host?.cpu_percent)],
              [t(iMap.monitor.memory), formatBytes(overview().host?.memory_total_bytes)],
              [t(iMap.inventory.available), formatBytes(overview().host?.memory_available_bytes)],
              [t(iMap.inventory.vendor), overview().host?.vendor], [t(iMap.inventory.product), overview().host?.product],
            ]}>{([label,value]) => <div><dt>{label}</dt><dd>{value ?? '—'}</dd></div>}</For>
          </dl>
          <h3>Docker</h3>
          <dl class={styles.hostFacts}>
            <For each={[
              [t(iMap.inventory.dockerVersion), overview().engine?.version], ['API', overview().engine?.api_version],
              [t(iMap.inventory.storageDriver), overview().engine?.storage_driver], [t(iMap.inventory.loggingDriver), overview().engine?.logging_driver],
              ['cgroup', overview().engine?.cgroup_driver], [t(iMap.inventory.dockerRoot), overview().engine?.root_dir],
            ]}>{([label,value]) => <div><dt>{label}</dt><dd>{value || '—'}</dd></div>}</For>
          </dl>
          <Show when={overview().filesystems?.length}><h2>{t(iMap.inventory.filesystems)}</h2><dl class={styles.facts}>
            <For each={overview().filesystems}>{fs => <div><dt>{fs.mountpoint} · {fs.filesystem}</dt><dd>{fs.usage_unavailable ? '—' : formatBytes(fs.avail_bytes) + ' / ' + formatBytes(fs.total_bytes)}</dd></div>}</For>
          </dl></Show>
          <Show when={overview().host?.interfaces?.length}><h2>{t(iMap.inventory.interfaces)}</h2><dl class={styles.facts}>
            <For each={overview().host?.interfaces}>{nic => <div><dt>{nic.name}</dt><dd>↓ {formatBytes(nic.rx_bytes)} · ↑ {formatBytes(nic.tx_bytes)}</dd></div>}</For>
          </dl></Show>
        </Show>
        <Show when={props.section === 'containers'}>
          <ContainerList node={identity()} supports={action => management() && supports(action)} confirmSession={props.confirmSession}
            changed={(id,item,at) => recordChange(item,at,id)} refresh={refreshNow} items={containers()} root={root} canCreate={management() && supports('container.create')}
            canOpenTerminal={management() && supports('stream.terminal')} navigate={props.navigate} />
        </Show>
      </section>}
    </Show>
  </>;
}
