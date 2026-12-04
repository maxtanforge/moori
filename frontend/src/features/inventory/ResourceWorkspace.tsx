import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationStates, pending, submit, waitForOperation, type NodeIdentity } from '../operations/nodeOperations';
import { matchingRegistries, type Registry } from '../registries/registryScope';
import { containerState, type Container } from './container';
import { builtInNetworks, digestID, formatBytes, fullID, imageKey, managedCompose, networkKey, type Change, type Compose, type Image, type Network, type ResourceResult, type ResourceSection, type Volume } from './resources';
import { projectLink } from '../deployments/project';
import { VolumeGrants } from './VolumeGrants';
import { ImageTools } from './ImageTools';
import styles from './ResourceWorkspace.module.css';

const labels: Record<ResourceSection, string> = { images: '镜像', networks: '网络', volumes: '卷', compose: 'Compose 项目' };

type Row = { key: string; name: string; cells: string[]; blocked: string; removal?: NodeCommand };
type Draft = { title: string; note?: string; mounts?: string[]; create?: 'network' | 'volume' | 'image'; command?: NodeCommand };

export function ResourceWorkspace(props: {
  section: ResourceSection; resource?: string; node: NodeIdentity; root: string;
  management: boolean; capabilities?: string[];
  containers: Container[]; volumes: Volume[]; networks: Network[]; images: Image[]; compose: Compose[];
  changed: (changes: Change[]) => void; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const [query, setQuery] = createSignal('');
  const [draft, setDraft] = createSignal<Draft>();
  const [inspection, setInspection] = createSignal<ResourceResult>();
  const [inspectionError, setInspectionError] = createSignal('');
  const [inspecting, setInspecting] = createSignal(false);
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [registryMessage, setRegistryMessage] = createSignal('');
  const [registryLoading, setRegistryLoading] = createSignal(false);
  const [image, setImage] = createSignal('');
  const [choice, setChoice] = createSignal('');
  const [tmpfs, setTmpfs] = createSignal(false);
  const [peer, setPeer] = createSignal('');
  const [formError, setFormError] = createSignal('');
  const [managedLink, setManagedLink] = createSignal('');
  const [managedIssue, setManagedIssue] = createSignal('');
  const job = createNodeJob<ResourceResult>(() => props.node, props.confirmSession);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | null;
  let registryRead: AbortController | undefined;
  let inspectRead: AbortController | undefined;

  const path = () => props.root + '/' + props.section;
  const enabled = (action: string) => props.management &&
    (props.node.id === 'local' || !!props.capabilities?.includes(action + '/1'));
  const attachedTo = (network: Network) => props.containers.filter(container => container.networks?.includes(network.name));
  const usesVolume = (volume: Volume) => props.containers.some(container => container.mounts?.some(mount =>
    mount.type === 'volume' && (mount.name === volume.name || !mount.name && !!volume.mountpoint && mount.source === volume.mountpoint),
  ));

  const rows = createMemo((): Row[] => {
    switch (props.section) {
      case 'images': return props.images.map(item => {
        const key = imageKey(item);
        const count = item.container_count;
        const used = props.containers.some(container => container.image_id === key);
        const status = used || count ? `使用中${count ? '（' + count + '）' : ''}` : count === 0 ? '未使用' : '未确认';
        const blocked = used || count ? '有容器正在引用此镜像。' :
          count === undefined ? '镜像使用状态未确认。' :
          (item.tags?.length || 0) > 1 ? '请先移除多余的标签。' : '';
        return { key, name: item.tags?.[0] || item.id, cells: [status, formatBytes(item.size)], blocked,
          removal: digestID.test(key) ? { action: 'image.delete', image_id: key } : undefined };
      });
      case 'networks': return props.networks.map(item => {
        const key = networkKey(item);
        const blocked = item.protected || builtInNetworks.has(item.name) || item.scope !== 'local' || item.driver !== 'bridge' ?
          '只有自定义本地 Bridge 网络可以修改。' : attachedTo(item).length ? '仍有容器接入此网络。' : '';
        return { key, name: item.name, cells: [item.driver, item.subnets?.join('、') || '—'], blocked,
          removal: fullID.test(key) ? { action: 'network.delete', target: key } : undefined };
      });
      case 'volumes': return props.volumes.map(item => ({
        key: item.name, name: item.name, cells: [item.tmpfs ? 'tmpfs' : item.driver, item.ref_count?.toString() || '—', formatBytes(item.capacity_bytes)],
        blocked: item.scope && item.scope !== 'local' ? '只有本地卷可以删除。' :
          item.ref_count || usesVolume(item) ? '仍有容器挂载此卷。' : '',
        removal: { action: 'volume.delete', target: item.name },
      }));
      case 'compose': return props.compose.map(item => ({
        key: item.name, name: item.name, cells: [item.services?.join('、') || '—'],
        blocked: managedCompose.test(item.name) ? '此项目由 Moori 部署管理，请通过对应部署操作。' : '',
        removal: { action: 'compose.remove', target: item.name },
      }));
    }
  });

  const filters = createMemo(() => {
    const text = query().trim().toLowerCase();
    return rows().filter(row => [row.key, row.name, ...row.cells].some(value => value.toLowerCase().includes(text)));
  });
  const selected = () => rows().find(row => row.key === props.resource);
  const selectedImage = () => props.images.find(item => imageKey(item) === props.resource);
  const selectedNetwork = () => props.networks.find(item => networkKey(item) === props.resource);
  const services = () => props.containers.filter(item => item.compose_project === props.resource);
  const columns = () => props.section === 'images' ? ['使用状态', '大小'] : props.section === 'volumes' ?
    ['驱动', '引用', '容量上限'] : props.section === 'networks' ? ['驱动', '子网'] : ['服务'];

  const matches = createMemo(() => matchingRegistries(registries(), image()));
  const preferredRegistry = () => {
    const [first, second] = matches();
    return first && (!second || first.repository_prefix !== second.repository_prefix) ? first.id : '';
  };
  const registry = () => matches().some(item => item.id === choice()) ? choice() : preferredRegistry();
  const networkMutable = () => {
    const item = selectedNetwork();
    return item && !item.protected && !builtInNetworks.has(item.name) && item.scope === 'local' &&
      item.driver === 'bridge' && !!item.id && fullID.test(item.id);
  };
  const networkPeers = () => props.containers.filter(item => !item.compose_project && item.full_id && fullID.test(item.full_id));

  function resourceLink(id: string) {
    return path() + '/' + encodeURIComponent(id);
  }

  function open(value: Draft) {
    if (job.blocked()) return;
    opener = document.activeElement as HTMLElement | null;
    job.clear();
    setDraft(value);
    setFormError('');
    setTmpfs(false);
    dialog?.showModal();
  }

  function openPull() {
    setImage('');
    setChoice('');
    setRegistryMessage('');
    open({ title: '拉取镜像', create: 'image', note: '拉取任务在节点执行，可通过操作记录跟踪进度。' });
    registryRead?.abort();
    const controller = new AbortController();
    registryRead = controller;
    setRegistryLoading(true);
    void readPages<Registry>('/api/v1/registries', AbortSignal.any([controller.signal, lifetime.signal])).then(next => {
      if (!controller.signal.aborted) setRegistries(next);
    }).catch(async error => {
      if (controller.signal.aborted || lifetime.signal.aborted) return;
      setRegistries([]);
      setRegistryMessage('读取共享仓库失败，主服务将按镜像地址匹配可用凭证。');
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    }).finally(() => { if (!controller.signal.aborted) setRegistryLoading(false); });
  }

  function openRemove(row: Row) {
    if (!row.removal || effectiveBlock(row) || !enabled(row.removal.action)) return;
    open({ title: '删除' + labels[props.section] + ' · ' + row.name, command: row.removal,
      mounts: props.section === 'compose' ? [...new Set(props.containers.filter(item => item.compose_project === row.key).flatMap(item => item.mounts || []).map(mount => mount.name || mount.source).filter((value): value is string => !!value))] : undefined,
      note: props.section === 'compose' ? '停止并删除项目容器。挂载卷、镜像、网络和 Compose 源文件保留。' :
        props.section === 'volumes' ? '卷及其数据将永久删除。Docker 会重新检查挂载。' : 'Docker 会重新检查资源占用，再执行删除。',
    });
  }

  async function inspect() {
    const selected = props.resource;
    const action = props.section === 'networks' ? 'network.inspect' : 'volume.inspect';
    if (!selected || !enabled(action)) return;
    inspectRead?.abort();
    const controller = new AbortController();
    inspectRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(45000)]);
    setInspection(undefined);
    setInspectionError('');
    setInspecting(true);
    try {
      const initial = await submit<ResourceResult>(props.node, { action, target: selected }, signal);
      const result = await waitForOperation(props.node, initial, signal);
      if (result.state !== 'succeeded') throw new Error(result.error || '无法读取资源。');
      signal.throwIfAborted();
      setInspection(result.result);
    } catch (error) {
      if (controller.signal.aborted || lifetime.signal.aborted) return;
      setInspectionError(describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (inspectRead === controller && !controller.signal.aborted) setInspecting(false);
    }
  }

  createEffect(() => {
    const resource = props.resource;
    props.node.generation;
    inspectRead?.abort();
    setInspection(undefined);
    setInspectionError('');
    setInspecting(false);
    setPeer('');
    if (resource && (props.section === 'networks' || props.section === 'volumes')) {
      void inspect();
    }
  });

  function changed(command: NodeCommand, result?: ResourceResult) {
    const observed = result?.resource_observed_at;
    const imageID = command.image_id;
    const imageResult = result?.image_references;
    const applied: Change[] = [];
    switch (command.action) {
      case 'image.delete':
      case 'image.untag':
        if (imageID && (command.action === 'image.delete' || result?.image_removed_at)) {
          applied.push({ section: 'images', key: imageID, observed: result?.image_removed_at });
        } else if (imageID && imageResult) {
          const previous = props.images.find(item => imageKey(item) === imageID);
          if (previous) applied.push({ section: 'images', key: imageID, value: { ...previous, tags: imageResult.tags, digests: imageResult.digests }, observed });
        }
        break;
      case 'image.tag': {
        const previous = props.images.find(item => imageKey(item) === imageID);
        if (previous && imageID && imageResult) applied.push({ section: 'images', key: imageID, value: { ...previous, tags: imageResult.tags, digests: imageResult.digests }, observed });
        break;
      }
      case 'compose.remove':
      case 'network.delete':
      case 'volume.delete':
        if (command.target) applied.push({ section: props.section, key: command.target, observed });
        break;
      case 'network.create':
        if (result?.network) applied.push({ section: 'networks', key: networkKey(result.network), value: result.network, observed });
        break;
      case 'volume.create':
        if (result?.volume) applied.push({ section: 'volumes', key: result.volume.name, value: result.volume, observed });
        break;
    }
    props.changed(applied);
    if (command.action === 'network.connect' || command.action === 'network.disconnect') void inspect();
  }

  async function readManaged(name: string) {
    setManagedIssue('');
    setManagedLink('');
    try {
      const source = await request<{ project: string; deployment: string }>(
        '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/compose-projects/' + encodeURIComponent(name),
        { signal: lifetime.signal },
      );
      if (!lifetime.signal.aborted && props.resource === name) setManagedLink(projectLink(source.project, source.deployment));
    } catch (cause) {
      if (lifetime.signal.aborted || props.resource !== name) return;
      setManagedIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    }
  }

  const send: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const value = draft();
    if (!value || job.blocked()) return;
    if (value.command?.action.endsWith('.delete') || value.command?.action === 'compose.remove') {
      const row = rows().find(row => row.removal?.target === value.command?.target && row.removal?.image_id === value.command?.image_id);
      if (!row || effectiveBlock(row)) {
        setFormError(row ? effectiveBlock(row) : '此资源已不在当前列表中。');
        return;
      }
    }
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name') || '').trim();
    let command = value.command;
    if (value.create === 'network') command = { action: 'network.create', name };
    if (value.create === 'volume') command = { action: 'volume.create', name, ...(tmpfs() ? { tmpfs_size_mib: Number(fields.get('size')) } : {}) };
    if (value.create === 'image') {
      if (matches().length && !registry()) {
        setFormError('请选择共享仓库。');
        return;
      }
      command = { action: 'image.pull', image: image().trim(), ...(registry() ? { registry_id: registry() } : {}) };
    }
    if (!command || !enabled(command.action)) return;
    const confirmed = command;
    dialog?.close();
    void job.execute(confirmed, result => changed(confirmed, result),
      confirmed.action === 'image.pull' ? 21600000 : 240000);
  };

  const peerAttached = () => {
    const network = inspection()?.network;
    return network ? !!network.references?.some(item => item.id === peer()) :
      !!networkPeers().find(item => item.full_id === peer())?.networks?.includes(selectedNetwork()?.name || '');
  };

  const launchPeer = (connect: boolean) => {
    const item = selectedNetwork();
    const container = networkPeers().find(entry => entry.full_id === peer());
    if (!item?.id || !networkMutable() || !container || peerAttached() === connect) return;
    open({ title: connect ? '接入容器' : '断开容器', note: container.name + ' · ' + item.name,
      command: { action: connect ? 'network.connect' : 'network.disconnect', target: item.id, container: container.full_id },
    });
  };
  const effectiveBlock = (row: Row) => {
    if (props.resource === row.key && (inspection()?.network?.ref_count || inspection()?.volume?.ref_count)) return '仍有容器引用此资源。';
    return row.blocked;
  };

  const removeControl = (row: Row) => <Show when={row.removal}>
    <button class={styles.danger} type="button" disabled={!!effectiveBlock(row) || !enabled(row.removal!.action) || job.blocked()}
      aria-label={'删除 ' + row.name} title={effectiveBlock(row) || undefined} onClick={() => openRemove(row)}>删除</button>
  </Show>;

  return <section class="panel" aria-label={labels[props.section]}>
    <Show when={!props.resource} fallback={<>
      <a href={path()} onClick={event => props.navigate(event, path())}>返回{labels[props.section]}列表</a>
      <Show when={selected()} fallback={<p role="status">当前快照中没有此资源。</p>}>
        {row => <>
          <div class={styles.heading}><h2>{row().name}</h2>{removeControl(row())}</div>
          <Show when={effectiveBlock(row())}><p class="muted">{effectiveBlock(row())}</p></Show>
          <dl class={styles.facts}>
            <For each={columns()}>{(label, index) => <div><dt>{label}</dt><dd>{row().cells[index()]}</dd></div>}</For>
            <div><dt>标识</dt><dd><code>{row().key}</code></dd></div>
          </dl>
          <Switch>
            <Match when={props.section === 'images'}>
              <ImageTools image={selectedImage()} node={props.node} root={props.root} supports={enabled}
                changed={changed} navigate={props.navigate} confirmSession={props.confirmSession} />
              <Show when={selectedImage()?.digests?.length}><h3>镜像摘要</h3>
                <ul><For each={selectedImage()?.digests}>{digest => <li><code>{digest}</code></li>}</For></ul>
              </Show>
            </Match>
            <Match when={props.section === 'compose'}>
              <h3>项目容器</h3>
              <ul class={styles.services}><For each={services()} fallback={<li>当前快照没有项目容器。</li>}>{item => <li>
                <span>{item.compose_service || item.name} · {containerState(item)}</span>
                <Show when={item.full_id && fullID.test(item.full_id)}>
                  <a href={props.root + '/containers/' + item.full_id + '/logs'}
                    onClick={event => props.navigate(event, props.root + '/containers/' + item.full_id + '/logs')}>查看日志</a>
                </Show>
              </li>}</For></ul>
              <Show when={managedCompose.test(row().key)}>
                <button type="button" onClick={() => void readManaged(row().key)}>查找受管部署</button>
                <a href={path() + '/' + encodeURIComponent(row().key) + '/deployments'}
                  onClick={event => props.navigate(event, path() + '/' + encodeURIComponent(row().key) + '/deployments')}>部署记录</a>
                <Show when={managedIssue()}><p role="alert" class="error">{managedIssue()}</p></Show>
                <Show when={managedLink()}>{path => <a href={path()} onClick={event => props.navigate(event, path())}>查看受管部署</a>}</Show>
              </Show>
              <Show when={!managedCompose.test(row().key)}>
                <a href={resourceLink(row().key) + '/edit'} onClick={event => props.navigate(event, resourceLink(row().key) + '/edit')}>维护 Compose 项目</a>
              </Show>
            </Match>
            <Match when={props.section === 'networks' || props.section === 'volumes'}>
              <div class={styles.heading}><h3>关联容器</h3><button type="button" disabled={inspecting() || !enabled(props.section === 'networks' ? 'network.inspect' : 'volume.inspect')} onClick={() => void inspect()}>重新检查</button></div>
              <Show when={inspectionError()}><p class="error" role="alert">{inspectionError()}</p></Show>
              <Show when={inspection()} fallback={<p class="muted">{inspecting() ? '正在检查资源…' : '等待节点返回关联信息。'}</p>}>
                <ul><For each={inspection()?.network?.references || inspection()?.volume?.references} fallback={<li>没有容器引用。</li>}>{item => <li>
                  <Show when={fullID.test(item.id)} fallback={item.name || item.id}>
                    <a href={props.root + '/containers/' + item.id} onClick={event => props.navigate(event, props.root + '/containers/' + item.id)}>{item.name || item.id}</a>
                  </Show>
                  {item.ipv4_address ? ' · ' + item.ipv4_address : ''}
                </li>}</For></ul>
              </Show>
              <Show when={props.section === 'volumes' && !!props.node.generation && row().key + '/' + props.node.generation} keyed>{key =>
                <VolumeGrants node={props.node} volume={key.slice(0, key.lastIndexOf('/'))} confirmSession={props.confirmSession} />
              }</Show>
              <Show when={networkMutable() && networkPeers().length}>
                <div class={styles.toolbar}>
                  <label>独立容器<select value={peer()} onChange={event => setPeer(event.currentTarget.value)}>
                    <option value="">请选择容器</option><For each={networkPeers()}>{item => <option value={item.full_id}>{item.name}</option>}</For>
                  </select></label>
                  <Show when={peer()}><Show when={peerAttached()}
                    fallback={<button type="button" disabled={!enabled('network.connect') || job.blocked()} onClick={() => launchPeer(true)}>接入</button>}>
                    <button type="button" disabled={!enabled('network.disconnect') || job.blocked()} onClick={() => launchPeer(false)}>断开</button>
                  </Show></Show>
                </div>
              </Show>
            </Match>
          </Switch>
        </>}
      </Show>
    </>}>
      <div class={styles.toolbar}>
        <label>搜索{labels[props.section]}<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
        <Switch>
          <Match when={props.section === 'images'}>
            <button class="primary" disabled={!enabled('image.pull') || job.blocked()} onClick={openPull}>拉取镜像</button>
            <ImageTools node={props.node} root={props.root} supports={enabled}
              changed={changed} navigate={props.navigate} confirmSession={props.confirmSession} />
          </Match>
          <Match when={props.section === 'volumes'}><button class="primary" disabled={!enabled('volume.create') || job.blocked()} onClick={() => open({ title: '创建卷', create: 'volume' })}>创建卷</button></Match>
          <Match when={props.section === 'networks'}><button class="primary" disabled={!enabled('network.create') || job.blocked()} onClick={() => open({ title: '创建 Bridge 网络', create: 'network' })}>创建网络</button></Match>
          <Match when={props.section === 'compose'}><a href={path() + '/new/create'} onClick={event => props.navigate(event, path() + '/new/create')}>创建 Compose 项目</a></Match>
        </Switch>
      </div>
      <div class={styles.table} tabindex="0" role="region" aria-label={labels[props.section] + '列表'}>
        <table><thead><tr><th>{labels[props.section]}</th><For each={columns()}>{heading => <th>{heading}</th>}</For><th>操作</th></tr></thead>
          <tbody><For each={filters()} fallback={<tr><td colspan={columns().length + 2}>没有匹配的资源。</td></tr>}>
            {row => <tr>
              <td><a href={resourceLink(row.key)} onClick={event => props.navigate(event, resourceLink(row.key))}>{row.name}</a></td>
              <For each={row.cells}>{cell => <td>{cell}</td>}</For><td>{removeControl(row)}</td>
            </tr>}
          </For></tbody>
        </table>
      </div>
    </Show>
    <Show when={job.operation()}>{op => <div class={styles.job} role="status">
      <span>{operationStates[op().state]} {op().waiting_reason}</span>
      <a href={props.root + '/operations/' + op().id} onClick={event => props.navigate(event, props.root + '/operations/' + op().id)}>查看任务 <code>{op().id}</code></a>
      <Show when={pending(op()) && !job.busy()}><button type="button" onClick={job.resume}>继续查询</button></Show>
    </div>}</Show>
    <Show when={job.error()}><p class="error" role="alert">{job.error()}</p></Show>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="resource-operation-heading" onClose={() => {
      registryRead?.abort();
      setDraft(undefined);
      opener?.focus();
    }}>
      <form onSubmit={send}>
        <h2 id="resource-operation-heading">{draft()?.title}</h2>
        <Show when={draft()?.note}><p>{draft()?.note}</p></Show>
        <Show when={draft()?.mounts?.length}><ul><For each={draft()?.mounts}>{mount => <li><code>{mount}</code> · 保留</li>}</For></ul></Show>
        <Show when={draft()?.create === 'image'}>
          <label>镜像名称、标签或摘要<input required maxlength="512" placeholder="docker.io/library/nginx:stable" value={image()}
            onInput={event => { setImage(event.currentTarget.value); setChoice(''); }} /></label>
          <Show when={registryMessage()}><p role="status" class="muted">{registryMessage()}</p></Show>
          <Show when={matches().length}>
            <label>镜像仓库<select value={registry()} required onChange={event => setChoice(event.currentTarget.value)}>
              <option value="">请选择共享仓库</option>
              <For each={matches()}>{item => <option value={item.id}>{item.name} · {item.host}{item.repository_prefix ? '/' + item.repository_prefix : ''} · {item.id}</option>}</For>
            </select></label>
          </Show>
        </Show>
        <Show when={draft()?.create === 'network' || draft()?.create === 'volume'}>
          <label>名称<input name="name" required maxlength="128" pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*" /></label>
        </Show>
        <Show when={draft()?.create === 'volume'}>
          <label>类型<select value={tmpfs() ? 'tmpfs' : 'local'} onChange={event => setTmpfs(event.currentTarget.value === 'tmpfs')}>
            <option value="local">本地持久卷</option><option value="tmpfs">tmpfs 临时内存卷</option>
          </select></label>
          <Show when={tmpfs()}><label>容量上限（MiB）<input name="size" type="number" min="1" max="1048576" step="1" required /></label></Show>
        </Show>
        <Show when={formError()}><p class="error" role="alert">{formError()}</p></Show>
        <div class={styles.toolbar}>
          <button type="button" autofocus onClick={() => dialog?.close()}>取消</button>
          <button type="submit" class={draft()?.command?.action.endsWith('delete') || draft()?.command?.action === 'compose.remove' ? styles.danger : 'primary'}
            disabled={registryLoading() && draft()?.create === 'image'}>{draft()?.create === 'image' ? '确认拉取' : draft()?.create ? '确认创建' :
              draft()?.command?.action.startsWith('network.') && !draft()?.command?.action.endsWith('delete') ? '确认操作' : '确认删除'}</button>
        </div>
      </form>
    </dialog>
  </section>;
}
