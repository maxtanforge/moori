import { NodeDeploymentHistory } from '../deployments/NodeDeploymentHistory';
import { For, Match, Show, Suspense, Switch, createMemo, createSignal, lazy, onCleanup, onMount } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { ContainerEditor } from './ContainerEditor';
import { ContainerDetails } from './ContainerDetails';
import { ContainerLogs } from '../container-access/ContainerLogs';
import { OperationHistory } from '../operations/OperationHistory';
import { containerHealth, containerState, type Container } from './container';
import { ResourceWorkspace } from './ResourceWorkspace';
import { AgentUpgrade } from '../nodes/AgentUpgrade';
import { ComposeEditor } from '../compose/ComposeEditor';
import { formatBytes, imageKey, networkKey, type Change, type Compose, type Image, type Network, type Resource, type ResourceSection, type Volume } from './resources';
import styles from './NodeInventory.module.css';

const ContainerTerminal = lazy(() => import('../container-access/ContainerTerminal'));
const MonitorWorkspace = lazy(() => import('../monitoring/MonitorWorkspace'));

export const sections = ['overview', 'containers', 'compose', 'images', 'networks', 'volumes', 'host', 'monitor', 'operations', 'upgrades'] as const;
export type Section = typeof sections[number];
const labels: Record<Section, string> = {
  overview: '概览', containers: '容器', compose: 'Compose 项目', images: '镜像',
  networks: '网络', volumes: '卷', host: '主机与 Docker', monitor: '监控', operations: '操作记录', upgrades: 'Agent 升级',
};
const connections: Record<string, string> = { online: '在线', offline: '离线', never_seen: '尚未连接', disabled: '不可用' };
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
const formatDate = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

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
  const [problem, setProblem] = createSignal('');
  const root = `/ui/nodes/${encodeURIComponent(props.id)}`;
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
    return { columns: ['容器', '运行状态', '健康检查', '镜像'], rows: rows.filter(row => [row.key, row.label, ...row.values].some(value => value.toLowerCase().includes(text))) };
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
        if (!response.ok) throw new APIError(response.status, `读取节点资源失败（HTTP ${response.status}）。`);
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
      setProblem(describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (!active.signal.aborted) setLoading(false);
      if (controller === active) controller = undefined;
    }
  }

  onMount(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 10000);
    onCleanup(() => { clearInterval(timer); controller?.abort(); });
  });

  return <>
    <header class={styles.heading}>
      <div>
        <h1>{snapshot()?.display_name || (props.id === 'local' ? '本机 Docker' : props.id)}</h1>
        <p class="muted">{props.id === 'local' ? '本机执行器' : snapshot()?.version ? 'Agent ' + snapshot()?.version : 'Agent 版本未上报'}
          {' · '}{connections[snapshot()?.contact || ''] || '未采集状态'}</p>
      </div>
      <div class={styles.actions}>
        <button onClick={() => void refresh()} disabled={loading()}>刷新快照</button>
      </div>
    </header>
    <nav class="tabs" aria-label="节点资源">
      <For each={sections.filter(section => section !== 'upgrades' || props.id !== 'local')}>{section => <a href={`${root}/${section}`} aria-current={props.section === section ? 'page' : undefined}
        onClick={event => { setQuery(''); props.navigate(event, `${root}/${section}`); }}>{labels[section]}</a>}</For>
    </nav>
    <Show when={problem()}><p class="error" role="alert">{problem()}</p></Show>
    <Show when={snapshot()?.stale}><p class={styles.notice}>快照已过期，以下为最后一次采集结果。</p></Show>
    <Show when={props.target} keyed>{target =>
      <Show when={identity().generation} keyed fallback={<p class="panel" role="status">{snapshot()?.message || '正在读取节点信息…'}</p>}>
        {generation => <Switch>
          <Match when={props.mode === 'logs'}>
            <ContainerLogs node={{ id: props.id, generation }} target={target}
              name={selected()?.name || target.slice(0, 12)}
              supportsStream={props.id === 'local' || !!snapshot()?.capabilities?.includes('stream.logs/1')}
              back={root + '/containers/' + target} navigate={props.navigate} confirmSession={props.confirmSession} />
          </Match>
          <Match when={props.mode === 'term'}>
            <Suspense fallback={<p class="panel" role="status">正在加载终端…</p>}>
              <ContainerTerminal node={{ id: props.id, generation }} target={target}
                name={selected()?.name || target.slice(0, 12)}
                back={root + '/containers/' + target} navigate={props.navigate} />
            </Suspense>
          </Match>
          <Match when={props.mode === 'monitor'}>
            <Suspense fallback={<p class="panel" role="status">正在加载容器监控…</p>}>
              <MonitorWorkspace node={{ id: props.id, generation }} container={target}
                name={selected()?.name || target.slice(0, 12)} back={root + '/containers/' + target}
                navigate={props.navigate} confirmSession={props.confirmSession} />
            </Suspense>
          </Match>
          <Match when={props.mode === 'deployments'}>
            <Show when={selected()?.name && !selected()?.compose_project && selected()?.name} fallback={<p role="status">当前快照中没有此独立容器。</p>}>{name =>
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
      fallback={containerEditor() && <p role="status">{snapshot()?.message || '正在读取节点信息…'}</p>}>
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
      <Suspense fallback={<p class="panel" role="status">正在加载节点监控…</p>}>
        <MonitorWorkspace node={{ id: props.id, generation }} name={snapshot()?.display_name || (props.id === 'local' ? '本机 Docker' : props.id)}
          back={root + '/overview'} navigate={props.navigate} confirmSession={props.confirmSession} />
      </Suspense>
    }</Show>
    <Show when={props.section === 'upgrades' && !props.upgradeGeneration && !identity().generation}>
      <p class="panel" role="status">{snapshot()?.message || '正在读取节点身份…'}</p>
    </Show>
    <Show when={props.section === 'upgrades' && props.id !== 'local' && (props.upgradeGeneration || identity().generation)} keyed>{generation =>
      <AgentUpgrade node={{ id: props.id, generation }} root={root} task={props.upgradeTask} capabilities={snapshot()?.capabilities}
        confirmSession={props.confirmSession} navigate={props.navigate} />
    }</Show>
    <Show when={props.section === 'operations'}>
      <OperationHistory id={props.id} operation={props.operation} root={root} navigate={props.navigate} confirmSession={props.confirmSession} />
    </Show>
    <Show when={inventoryView() && snapshot()?.overview} fallback={inventoryView() && <p class="panel" role="status">{loading() ? '正在读取节点资源…' : snapshot()?.message || '等待节点上报资源。'}</p>}>
      {overview => <section class="panel" aria-label={labels[props.section]}>
        <Show when={overview().warning}><p class={styles.notice}>{overview().warning}</p></Show>
        <Show when={overview().truncated}><p class={styles.notice}>节点清单已截断，资源总数可能大于列表条数。</p></Show>
        <Show when={!overview().available && overview().message}><p class={styles.notice}>{overview().message}</p></Show>
        <Show when={props.section === 'overview'}>
          <dl class={styles.facts}>
            <div><dt>容器</dt><dd>{overview().container_count}（{overview().running_count} 运行中）</dd></div>
            <div><dt>镜像</dt><dd>{overview().image_count}</dd></div>
            <div><dt>网络</dt><dd>{overview().network_count}</dd></div>
            <div><dt>卷</dt><dd>{overview().volume_count}</dd></div>
            <Show when={snapshot()?.updated_at}>{time => <div><dt>快照上报</dt><dd>{formatDate.format(new Date(time()))}</dd></div>}</Show>
          </dl>
        </Show>
        <Show when={props.section === 'host'}>
          <dl class={styles.facts}>
            <div><dt>主机名</dt><dd>{overview().host?.hostname || '—'}</dd></div>
            <div><dt>系统</dt><dd>{[overview().host?.os, overview().host?.architecture].filter(Boolean).join(' · ') || '—'}</dd></div>
            <div><dt>处理器</dt><dd>{overview().host?.cpu_count || '—'}</dd></div>
            <div><dt>内存</dt><dd>{formatBytes(overview().host?.memory_total_bytes)}</dd></div>
            <div><dt>Docker 版本</dt><dd>{overview().engine?.version || '—'}</dd></div>
            <div><dt>Docker 数据目录</dt><dd>{overview().engine?.root_dir || '—'}</dd></div>
          </dl>
        </Show>
        <Show when={listing().columns.length > 0}>
          <Show when={management() && supports('container.create')}>
            <a href={root + '/containers/new'} onClick={event => props.navigate(event, root + '/containers/new')}>创建容器</a>
          </Show>
          <label class={styles.search}>搜索<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
          <div class={styles.table} role="region" aria-label={labels[props.section]} tabindex="0">
            <table><thead><tr><For each={listing().columns}>{column => <th>{column}</th>}</For></tr></thead>
              <tbody><For each={listing().rows} fallback={<tr><td colspan={listing().columns.length}>没有匹配的{labels[props.section]}。</td></tr>}>
                {row => <tr><td><Show when={row.link} fallback={row.label}>{link => <a href={link()} onClick={event => { if (link().startsWith('/ui/')) props.navigate(event, link()); }}>{row.label}</a>}</Show></td>
                  <For each={row.values}>{value => <td>{value}</td>}</For>
                </tr>}
              </For></tbody>
            </table>
          </div>
        </Show>
      </section>}
    </Show>
  </>;
}
