import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationStates, pending, submit, waitForOperation, type NodeIdentity } from '../operations/nodeOperations';
import { matchingRegistries, type Registry } from '../registries/registryScope';
import { ConfigMapping, mappingChanges } from './ConfigMapping';
import type { Container, ContainerEdit, ContainerResources, EditConfig } from './container';
import styles from './ContainerEditor.module.css';

type Result = { container?: Container; edit_config?: EditConfig; resource_observed_at?: string };
type Preview = { command: NodeCommand; impact: string; changes: string[] };
const units = [
  { key: 'nano_cpus', label: 'CPU 上限（核）', unit: 1e9, minimum: 1e7, maximum: 1e15, step: 'any' },
  { key: 'memory_bytes', label: '内存上限（MiB）', unit: 2 ** 20, minimum: 6 * 2 ** 20, maximum: 2 ** 50, step: 'any' },
  { key: 'pids', label: 'PID 上限', unit: 1, minimum: 1, maximum: 2 ** 31 - 1, step: '1' },
] as const;
const namePattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const collectionLabels = {
  ports: '端口映射', volumes: '命名卷', networks: '网络',
} as const;

function portReference(port: NonNullable<Container['ports']>[number]) {
  const address = port.ip?.includes(':') && !port.ip.startsWith('[') ? '[' + port.ip + ']' : port.ip || '';
  return (address ? address + ':' : '') + port.public + ':' + port.private + '/' + port.protocol;
}

function containerLists(item?: Container) {
  return {
    ports: item?.ports?.filter(port => !!port.public).map(portReference) || [],
    volumes: item?.mounts?.filter(mount => mount.type === 'volume' && mount.name).map(mount =>
      mount.name + ':' + mount.destination + (mount.read_only ? ':ro' : '')) || [],
    networks: item?.networks?.filter(network => network !== 'host' && network !== 'none') || [],
  };
}

export function ContainerEditor(props: {
  node: NodeIdentity; root: string; target?: string; recreate: boolean; management: boolean;
  images: string[]; volumes: string[]; networks: string[]; supports: (action: string) => boolean;
  confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
  changed: (container: Container | undefined, oldTarget?: string, observed?: string) => void;
}) {
  const [item, setItem] = createSignal<Container>();
  const [config, setConfig] = createSignal<EditConfig>();
  const [reading, setReading] = createSignal(false);
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [image, setImage] = createSignal('');
  const [registryID, setRegistryID] = createSignal('');
  const [restart, setRestart] = createSignal('');
  const [issue, setIssue] = createSignal('');
  const [preview, setPreview] = createSignal<Preview>();
  const [dirty, setDirty] = createSignal(false);
  const [done, setDone] = createSignal<string>();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const creating = !props.target;
  const back = () => props.root + '/containers' + (props.target ? '/' + props.target : '');
  const job = createNodeJob<Result>(() => props.node, props.confirmSession);
  const scopes = () => matchingRegistries(registries(), image());
  const ready = () => props.management && (creating ? props.supports('container.create') : !!item() && (props.recreate || !!config()));
  const initialImage = () => item()?.image || item()?.image_id || '';
  const initialResources = (): ContainerResources => ({
    nano_cpus: config()?.resources?.nano_cpus ?? item()?.nano_cpus ?? 0,
    memory_bytes: config()?.resources?.memory_bytes ?? item()?.memory_limit_bytes ?? 0,
    pids: Math.max(0, config()?.resources?.pids ?? item()?.pids_limit ?? 0),
  });
  const boundPaths = () => item()?.mounts?.filter(mount => mount.type === 'bind') || [];

  function changed() {
    setPreview(undefined);
    setDirty(true);
    setIssue('');
  }

  async function load() {
    if (!props.target || reading() || job.blocked() || !props.management || !props.supports('container.inspect') ||
      !props.recreate && !props.supports('container.edit-config')) return;
    if (dirty() && !window.confirm('丢弃修改并重新读取容器配置？')) return;
    const node = props.node;
    const target = props.target;
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(90000)]);
    setReading(true);
    setIssue('');
    setPreview(undefined);
    try {
      const read = async (action: string) => {
        const result = await waitForOperation(node, await submit<Result>(node, { action, target }, signal), signal);
        if (result.state !== 'succeeded') throw new Error(result.error || '未能读取容器配置。');
        return result.result;
      };
      const container = (await read('container.inspect'))?.container;
      if (!container || container.full_id !== target) throw new Error('节点未返回当前容器。');
      if (container.compose_project) throw new Error('请从所属 Compose 项目维护此容器。');
      const configuration = props.recreate ? undefined : (await read('container.edit-config'))?.edit_config;
      if (!props.recreate && !configuration) throw new Error('节点未返回可编辑配置。');
      if (signal.aborted || node.generation !== props.node.generation) return;
      setItem(container);
      setConfig(configuration);
      setRestart(container.restart_policy?.split(':')[0] || '');
      setImage(container.image || container.image_id || '');
      setRegistryID('');
      setDirty(false);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setReading(false);
    }
  }

  createEffect(on(() => [props.management, props.node.generation], () => {
    if (props.management && props.node.generation && !item()) void load();
  }));
  onMount(() => {
    void readPages<Registry>('/api/v1/registries', lifetime.signal).then(entries => {
      if (!lifetime.signal.aborted) setRegistries(entries);
    }).catch(async cause => {
      if (!lifetime.signal.aborted && cause instanceof APIError && cause.status === 401) await props.confirmSession();
    });
    window.addEventListener('beforeunload', event => {
      if (dirty() && !job.busy()) { event.preventDefault(); event.returnValue = ''; }
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (dirty() && !window.confirm('离开页面会丢弃容器配置草稿。继续离开？')) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  const validate: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    if (!ready() || reading() || job.blocked()) return;
    setPreview(undefined);
    setIssue('');
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) || '').trim();
    const current = item();
    if (props.recreate) {
      setPreview({ command: { action: 'container.replace', target: props.target, edit: {} },
        impact: '按当前镜像和配置重建容器，替换可写层。运行中的服务可能短暂中断。', changes: [] });
      return;
    }
    const edit: ContainerEdit = {};
    const name = props.recreate ? current?.name || '' : field('name');
    const rename = !!current && name !== current.name;
    const requestedImage = field('image');
    const scope = scopes().find(record => record.id === registryID());
    const limits = initialResources();
    const changes: string[] = [];
    try {
      if ((creating || rename) && !/^[A-Za-z0-9][A-Za-z0-9_.-]{1,127}$/.test(name)) {
        throw new Error('容器名称须为 2 至 128 个字符，并以字母或数字开头。');
      }
      if (creating || requestedImage !== initialImage()) {
        if (!requestedImage) throw new Error('请输入镜像名称、摘要或本地镜像 ID。');
        edit.image = requestedImage;
        if (scope) edit.pull_scope = { registry_id: scope.id };
        changes.push('镜像 ' + requestedImage);
      }
      const restartPolicy = field('restart');
      const retries = field('restart-retries');
      const policy = restartPolicy === 'on-failure' && retries ? restartPolicy + ':' + retries : restartPolicy;
      if (policy && policy !== current?.restart_policy) {
        edit.restart = policy;
        changes.push('重启策略 ' + policy);
      }
      const lists = containerLists(current);
      for (const key of Object.keys(collectionLabels) as (keyof typeof collectionLabels)[]) {
        const values = field(key).split(/\r?\n/).map(row => row.trim()).filter(Boolean);
        if (new Set(values).size !== values.length) throw new Error(collectionLabels[key] + '存在重复记录。');
        if (JSON.stringify(values) !== JSON.stringify(lists[key])) {
          edit[key] = values;
          changes.push(collectionLabels[key] + ' ' + (values.join(' · ') || '清空'));
        }
      }
      const resources: ContainerResources = {};
      for (const spec of units) {
        const value = Math.round(Number(field(spec.key)) * spec.unit);
        if (value === limits[spec.key]) continue;
        if (!Number.isSafeInteger(value) || value < 0 || value > spec.maximum || value > 0 && value < spec.minimum) {
          throw new Error(spec.label + '超出允许范围。');
        }
        resources[spec.key] = value;
        changes.push(spec.label + ' ' + (value ? value / spec.unit : '不限'));
      }
      if (Object.keys(resources).length) edit.resources = resources;
      for (const kind of ['environment', 'labels'] as const) {
        const mapping = mappingChanges(data, kind, config()?.[kind]);
        if (Object.keys(mapping).length) {
          edit[kind] = mapping;
          changes.push((kind === 'environment' ? '环境变量 ' : '标签 ') + Object.keys(mapping).join('、'));
        }
      }
      const editing = !!Object.keys(edit).length;
      if (!creating && !rename && !editing) throw new Error('请修改至少一项配置。');
      const live = !creating && !rename && edit.resources && Object.keys(edit).length === 1 &&
        resources.nano_cpus !== 0 && resources.memory_bytes !== 0 && !(config()?.legacy_cpu && resources.nano_cpus !== undefined);
      const command: NodeCommand = creating ? { action: 'container.create', name, edit } :
        rename ? { action: 'container.rename', target: props.target, expected_name: current?.name, name, ...(editing ? { edit } : {}) } :
        live ? { action: 'container.resources', target: props.target, resources } : { action: 'container.replace', target: props.target, edit };
      if (!props.supports(command.action)) throw new Error('当前 Agent 尚未上报此操作的能力。');
      if (rename) changes.unshift('名称 ' + current?.name + ' → ' + name + '，部署绑定将随容器更新');
      if (creating) changes.unshift('新容器 ' + name);
      setPreview({ command, changes, impact: creating ? '在当前节点创建并启动容器。' :
        live || rename && !editing ? '原地生效，保留容器实例及可写层。' : '重建会替换容器可写层，服务可能短暂中断。' });
    } catch (cause) {
      setIssue(describeError(cause));
    }
  };

  function apply() {
    const current = preview();
    if (!current || job.blocked() || !props.supports(current.command.action)) return;
    setPreview(undefined);
    void job.execute(current.command, result => {
      const id = result?.container?.full_id || props.target;
      props.changed(result?.container, props.target, result?.resource_observed_at);
      setDirty(false);
      setDone(id ? props.root + '/containers/' + id : props.root + '/containers');
    }, creating ? 960000 : 240000);
  }

  return <section class="panel" aria-label="容器维护配置">
    <a href={back()} onClick={event => props.navigate(event, back())}>{props.target ? '返回容器详情' : '返回容器列表'}</a>
    <h2>{creating ? '创建容器' : props.recreate ? '重新部署容器' : '维护配置 · ' + (item()?.name || props.target?.slice(0, 12))}</h2>
    <Show when={!creating && !done()}>
      <button type="button" onClick={() => void load()} disabled={reading() || job.blocked()}>重新读取配置</button>
    </Show>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={!props.management && !reading()}><p class="muted">当前节点暂不可执行容器操作。</p></Show>
    <Show when={reading()}><p role="status">正在读取容器配置…</p></Show>
    <Show when={done()}>{destination => <p role="status">节点已完成操作。 <a href={destination()}
      onClick={event => props.navigate(event, destination())}>查看容器</a></p>}</Show>
    <Show when={ready() && !reading() && !done()}>
      <form class={styles.form} method="post" onSubmit={validate} onInput={changed} onChange={changed}>
        <Show when={!props.recreate}>
          <fieldset class={styles.group} disabled={job.blocked()}>
            <legend>基础配置</legend>
            <label>容器名称<input name="name" value={item()?.name || ''} required maxlength="128"
              pattern={namePattern} readonly={!creating && !props.supports('container.rename')} /></label>
            <label>镜像<input name="image" required maxlength="512" list="container-editor-images" value={image()}
              onInput={event => { setImage(event.currentTarget.value); setRegistryID(''); }} /></label>
            <datalist id="container-editor-images"><For each={props.images}>{value => <option value={value} />}</For></datalist>
            <Show when={scopes().length}>
              <label>共享仓库凭证<select value={registryID()} onChange={event => setRegistryID(event.currentTarget.value)}>
                <option value="">按镜像路径匹配</option>
                <For each={scopes()}>{scope => <option value={scope.id}>{scope.name}{scope.repository_prefix ? ' · ' + scope.repository_prefix : ''}</option>}</For>
              </select></label>
            </Show>
            <label>重启策略<select name="restart" value={restart()} onChange={event => setRestart(event.currentTarget.value)}>
              <option value="">{creating ? '使用 Docker 默认值' : '沿用当前策略'}</option>
              <option value="no">不自动重启</option><option value="always">总是重启</option>
              <option value="unless-stopped">除非手动停止</option><option value="on-failure">仅失败时重启</option>
            </select></label>
            <Show when={restart() === 'on-failure'}><label>失败重试次数<input name="restart-retries" type="number" min="0" max="2147483647"
              step="1" value={item()?.restart_policy?.split(':')[1] || ''} placeholder="不限" /></label></Show>
          </fieldset>
          <fieldset class={styles.group} disabled={job.blocked()}>
            <legend>资源限制</legend><p class="muted">留空或填 0 表示不限。CPU 最小 0.01 核，内存最小 6 MiB。</p>
            <For each={units}>{spec => <label>{spec.label}<input name={spec.key} type="number" min="0" max={spec.maximum / spec.unit}
              step={spec.step} value={initialResources()[spec.key] ? initialResources()[spec.key]! / spec.unit : ''} /></label>}</For>
          </fieldset>
          <fieldset class={styles.group} disabled={job.blocked()}>
            <legend>端口、存储与网络</legend>
            <label>端口映射，每行一条<textarea name="ports" rows="3" value={containerLists(item()).ports.join('\n')} placeholder="8080:80/tcp" /></label>
            <label>命名卷，每行一条<textarea name="volumes" rows="3" value={containerLists(item()).volumes.join('\n')} placeholder="app-data:/data:ro" /></label>
            <Show when={props.volumes.length}><p class="muted">节点卷 {props.volumes.join('、')}</p></Show>
            <Show when={boundPaths().length}><p>宿主机绑定目录仅供查看。需重建时，请先迁移至命名卷。</p>
              <ul><For each={boundPaths()}>{mount => <li><code>{mount.source}</code> → <code>{mount.destination}</code></li>}</For></ul>
            </Show>
            <label>网络名称，每行一条<textarea name="networks" rows="3" value={containerLists(item()).networks.join('\n')} placeholder="app-network" /></label>
            <Show when={props.networks.length}><p class="muted">节点网络 {props.networks.join('、')}</p></Show>
          </fieldset>
          <fieldset disabled={job.blocked()} class={styles.mappings}>
            <ConfigMapping kind="environment" current={config()?.environment} changed={changed} />
            <ConfigMapping kind="labels" current={config()?.labels} changed={changed} />
          </fieldset>
        </Show>
        <button class="primary" type="submit" disabled={job.blocked()}>{props.recreate ? '预览重建' : creating ? '预览部署' : '预览变更'}</button>
      </form>
    </Show>
    <Show when={preview()}>{value => <section class={styles.preview}>
      <h3>配置预览</h3><p>{value().impact}</p>
      <ul><For each={value().changes}>{change => <li>{change}</li>}</For></ul>
      <button type="button" class="primary" onClick={apply}>确认执行</button>
    </section>}</Show>
    <Show when={job.operation()}>{operation => <p role="status">{operationStates[operation().state]} · <a href={props.root + '/operations/' + operation().id}
      onClick={event => props.navigate(event, props.root + '/operations/' + operation().id)}>{operation().id}</a>
      <Show when={!job.busy() && pending(operation())}><button type="button" onClick={job.resume}>继续查询</button></Show>
    </p>}</Show>
    <Show when={job.error()}><p role="alert" class="error">{job.error()}</p></Show>
  </section>;
}
