import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { operationStates, pending, submit, waitForOperation, type NodeIdentity, type Operation } from '../operations/nodeOperations';
import { containerHealth, containerState, type Container } from './container';
import styles from './ContainerDetails.module.css';

const actions = [
  { key: 'start', label: '启动', states: ['exited', 'created', 'dead'] },
  { key: 'stop', label: '停止', states: ['running', 'paused', 'restarting'] },
  { key: 'restart', label: '重启', states: ['running', 'restarting'] },
  { key: 'pause', label: '暂停', states: ['running'] },
  { key: 'resume', label: '恢复', states: ['paused'] },
  { key: 'remove', label: '删除容器', states: ['exited', 'created', 'dead'] },
] as const;
type Action = typeof actions[number];
type Config = { environment: Record<string, string | null>; labels: Record<string, string> };
type Result = { container?: Container; edit_config?: Config; resource_observed_at?: string };

export function ContainerDetails(props: {
  node: NodeIdentity; target: string; container?: Container; management: boolean;
  capabilities?: string[]; onChanged: (item?: Container, observed?: string) => void;
  confirmSession: () => Promise<void>; root: string; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [inspection, setInspection] = createSignal<Container>();
  const [configuration, setConfiguration] = createSignal<Config>();
  const [configurationError, setConfigurationError] = createSignal('');
  const [inspecting, setInspecting] = createSignal(false);
  const [operation, setOperation] = createSignal<Operation<Result>>();
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createSignal('');
  const [selected, setSelected] = createSignal<Action>();
  const [removed, setRemoved] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let confirmation: HTMLDialogElement | undefined;
  let opener: HTMLButtonElement | undefined;

  const supports = (action: string) => props.node.id === 'local' || props.capabilities?.includes(action + '/1');
  const item = () => {
    const current = props.container;
    const live = inspection();
    return current && live ? { ...live, ...current } : current || live;
  };
  const visibleActions = () => {
    const container = item();
    if (!container) return [];
    return actions.filter(action =>
      action.states.some(state => state === container.state) &&
      supports('container.' + action.key) &&
      (action.key !== 'remove' || !container.compose_project),
    );
  };

  async function readInformation(action: 'container.inspect' | 'container.edit-config') {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(45000)]);
    const options = { action, target: props.target };
    const result = await waitForOperation(props.node, await submit<Result>(props.node, options, signal), signal);
    if (result.state !== 'succeeded') throw new Error(result.error || '节点未返回容器信息。');
    return result.result;
  }

  async function inspect() {
    if (!props.management || !supports('container.inspect') || inspecting()) return;
    setInspecting(true);
    setFailure('');
    try {
      const result = await readInformation('container.inspect');
      if (!lifetime.signal.aborted) setInspection(result?.container);
    } catch (error) {
      await report(error);
    } finally {
      if (!lifetime.signal.aborted) setInspecting(false);
    }
  }

  async function loadConfiguration() {
    setConfigurationError('');
    try {
      const result = await readInformation('container.edit-config');
      if (!lifetime.signal.aborted) setConfiguration(result?.edit_config);
    } catch (error) {
      if (lifetime.signal.aborted) return;
      setConfigurationError(describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    }
  }

  let readGeneration = 0;
  createEffect(() => {
    const generation = props.node.generation;
    if (!generation || readGeneration === generation || !props.management) return;
    readGeneration = generation;
    if (supports('container.inspect')) void inspect();
    if (supports('container.edit-config')) void loadConfiguration();
  });

  async function report(error: unknown) {
    if (lifetime.signal.aborted) return;
    setFailure(describeError(error));
    if (error instanceof APIError && error.status === 401) await props.confirmSession();
  }

  async function watch(action: Action, existing?: Operation<Result>) {
    if (busy() || (!existing && (!props.management || !visibleActions().includes(action)))) return;
    setBusy(true);
    setFailure('');
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(90000)]);
    try {
      if (!existing) setOperation(undefined);
      const initial = existing || await submit<Result>(props.node, { action: 'container.' + action.key, target: props.target }, signal);
      if (lifetime.signal.aborted) return;
      setOperation(initial);
      const job = await waitForOperation(props.node, initial, signal, setOperation);
      if (lifetime.signal.aborted) return;
      if (job.state === 'succeeded') {
        if (action.key === 'remove') {
          setRemoved(true);
          props.onChanged(undefined, job.result?.resource_observed_at);
        } else {
          const result = job.result?.container;
          if (result && item()) {
            const latest = { ...item()!, state: result.state, health: result.health };
            setInspection(latest);
            props.onChanged(latest, result.state_observed_at);
          }
        }
      }
    } catch (error) {
      await report(error);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  function begin(action: Action, event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    opener = event.currentTarget;
    setSelected(action);
    if (action.key === 'start' || action.key === 'resume') void watch(action);
    else confirmation?.showModal();
  }

  const detail = () => props.root + '/containers/' + props.target;
  return <section class="panel" aria-label="容器详情">
    <a href={props.root + '/containers'} onClick={event => props.navigate(event, props.root + '/containers')}>返回容器列表</a>
    <h2>{item()?.name || props.target.slice(0, 12)}</h2>
    <Show when={!removed()} fallback={<p role="status">容器及其可写层已删除。</p>}>
      <Show when={item()} fallback={<p role="status">{inspecting() ? '正在读取容器详情…' : '当前快照中没有此容器。'}</p>}>
        {container => <>
          <dl class={styles.facts}>
            <div><dt>容器 ID</dt><dd><code>{props.target}</code></dd></div>
            <div><dt>镜像</dt><dd>{container().image || '—'}</dd></div>
            <div><dt>运行状态</dt><dd>{containerState(container())}</dd></div>
            <div><dt>健康检查</dt><dd>{containerHealth(container())}</dd></div>
            <Show when={container().compose_project}><div><dt>Compose 项目</dt><dd>{container().compose_project}</dd></div></Show>
            <Show when={container().networks?.length}><div><dt>网络</dt><dd>{container().networks?.join('、')}</dd></div></Show>
          </dl>
          <div class={styles.actions}>
            <a href={detail() + '/logs'} onClick={event => props.navigate(event, detail() + '/logs')}>查看日志</a>
            <a href={detail() + '/monitor'} onClick={event => props.navigate(event, detail() + '/monitor')}>监控</a>
            <Show when={container().state === 'running' && props.management && (props.node.id === 'local' || props.capabilities?.includes('stream.terminal/1'))}>
              <a href={detail() + '/term'} onClick={event => props.navigate(event, detail() + '/term')}>打开终端</a>
            </Show>
            <Show when={!container().compose_project && props.management}>
              <a href={'/ui/pipelines/new?' + new URLSearchParams({ node: props.node.id, generation: String(props.node.generation), container: props.target })}>配置流水线</a>
              <a href={'/ui/webhooks/new?' + new URLSearchParams({ node: props.node.id, container: container().name, image: container().image })}>创建 Webhook</a>
            </Show>
            <Show when={!container().compose_project}>
              <a href={detail() + '/deployments'} onClick={event => props.navigate(event, detail() + '/deployments')}>部署记录</a>
            </Show>
            <Show when={!container().compose_project && props.management && supports('container.edit-config')}>
              <a href={detail() + '/specs'} onClick={event => props.navigate(event, detail() + '/specs')}>维护配置</a>
            </Show>
            <Show when={!container().compose_project && props.management && supports('container.replace')}>
              <a href={detail() + '/redeploy'} onClick={event => props.navigate(event, detail() + '/redeploy')}>重新部署</a>
            </Show>
            <For each={visibleActions()}>{action => <button type="button" disabled={!props.management || busy() || !!(operation() && pending(operation()!))}
              class={action.key === 'remove' ? styles.danger : undefined} onClick={event => begin(action, event)}>{action.label}</button>}</For>
          </div>
          <Show when={container().mounts?.length}>
            <h3>挂载</h3>
            <ul class={styles.mounts}><For each={container().mounts}>{mount => <li>
              <code>{mount.name || mount.source}</code> → <code>{mount.destination}</code> · {mount.read_only ? '只读' : '读写'}
            </li>}</For></ul>
          </Show>
        </>}
      </Show>
      <Show when={configuration()}>{config => <div class={styles.configuration}>
        <h3>环境变量</h3>
        <dl class={styles.keyValues}><For each={Object.entries(config().environment || {}).sort()} fallback={<p>暂无环境变量。</p>}>
          {([name, value]) => <div><dt>{name}</dt><dd>{value ?? '已隐藏'}</dd></div>}
        </For></dl>
        <h3>标签</h3>
        <dl class={styles.keyValues}><For each={Object.entries(config().labels || {}).sort()} fallback={<p>暂无标签。</p>}>
          {([name, value]) => <div><dt>{name}</dt><dd>{value}</dd></div>}
        </For></dl>
      </div>}</Show>
      <Show when={configurationError()}><p class="error" role="alert">配置读取失败。{configurationError()}</p></Show>
    </Show>
    <Show when={operation()}>{job => <div class={styles.progress}>
      <p role="status">{operationStates[job().state]}{job().waiting_reason ? ' · ' + job().waiting_reason : ''} · <a href={props.root + '/operations/' + job().id} onClick={event => props.navigate(event, props.root + '/operations/' + job().id)}><code>{job().id}</code></a></p>
      <Show when={job().error}><p class="error" role="alert">{job().error}</p></Show>
      <Show when={!busy() && pending(job()) && selected()}>{action => <button type="button" onClick={() => void watch(action(), job())}>继续查询操作结果</button>}</Show>
    </div>}</Show>
    <Show when={failure()}><p class="error" role="alert">{failure()}</p></Show>
    <dialog ref={confirmation} class={styles.dialog} aria-labelledby="confirm-container-operation"
      onClose={() => opener?.focus()}>
      <h2 id="confirm-container-operation">{selected()?.label} · {item()?.name}</h2>
      <p>{selected()?.key === 'remove' ? '容器及其可写层将被删除。挂载卷、镜像和网络保留。' : '这一操作会影响正在使用该容器的服务。'}</p>
      <Show when={selected()?.key === 'remove' && item()?.mounts?.length}>
        <ul><For each={item()?.mounts}>{mount => <li><code>{mount.name || mount.source}</code> → <code>{mount.destination}</code></li>}</For></ul>
      </Show>
      <div class={styles.actions}>
        <button type="button" autofocus onClick={() => confirmation?.close()}>取消</button>
        <button type="button" class={selected()?.key === 'remove' ? styles.danger : 'primary'} onClick={() => {
          const action = selected();
          confirmation?.close();
          if (action) void watch(action);
        }}>确认{selected()?.label}</button>
      </div>
    </dialog>
  </section>;
}
