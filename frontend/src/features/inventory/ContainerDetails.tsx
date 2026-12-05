import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { t, formatMessage } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { operationLabel, pending, submit, waitForOperation, type NodeIdentity, type Operation } from '../operations/nodeOperations';
import { containerHealth, containerState, type Container } from './container';
import styles from './ContainerDetails.module.css';

const actions = [
  { key: 'start', label: iMap.inventory.start, states: ['exited', 'created', 'dead'] },
  { key: 'stop', label: iMap.inventory.stop, states: ['running', 'paused', 'restarting'] },
  { key: 'restart', label: iMap.inventory.restart, states: ['running', 'restarting'] },
  { key: 'pause', label: iMap.inventory.pause, states: ['running'] },
  { key: 'resume', label: iMap.inventory.resume, states: ['paused'] },
  { key: 'remove', label: iMap.inventory.deleteContainer, states: ['exited', 'created', 'dead'] },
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
  const [configurationError, setConfigurationError] = createFeedback();
  const [inspecting, setInspecting] = createSignal(false);
  const [operation, setOperation] = createSignal<Operation<Result>>();
  const [busy, setBusy] = createSignal(false);
  const [failure, setFailure] = createFeedback();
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
    if (result.state !== 'succeeded') throw new Error(result.error || t(iMap.inventory.noContainerInfo));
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
      setConfigurationError(() => describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    }
  }

  let readGeneration = 0;
  createEffect(() => [props.node.generation, props.management, props.capabilities] as const, ([generation]) => {
    if (!generation || readGeneration === generation || !props.management) return;
    readGeneration = generation;
    if (supports('container.inspect')) void inspect();
    if (supports('container.edit-config')) void loadConfiguration();
  });

  async function report(error: unknown) {
    if (lifetime.signal.aborted) return;
    setFailure(() => describeError(error));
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
  return <section class="panel" aria-label={t(iMap.inventory.details)}>
    <a href={props.root + '/containers'} onClick={event => props.navigate(event, props.root + '/containers')}>{t(iMap.inventory.backContainers)}</a>
    <h2>{item()?.name || props.target.slice(0, 12)}</h2>
    <Show when={!removed()} fallback={<p role="status">{t(iMap.inventory.containerDeleted)}</p>}>
      <Show when={item()} fallback={<p role="status">{inspecting() ? t(iMap.inventory.loadingContainer) : t(iMap.inventory.noContainer)}</p>}>
        {container => <>
          <dl class={styles.facts}>
            <div><dt>{t(iMap.inventory.containerId)}</dt><dd><code>{props.target}</code></dd></div>
            <div><dt>{t(iMap.inventory.image)}</dt><dd>{container().image || '—'}</dd></div>
            <div><dt>{t(iMap.inventory.runtimeState)}</dt><dd>{containerState(container())}</dd></div>
            <div><dt>{t(iMap.inventory.health)}</dt><dd>{containerHealth(container())}</dd></div>
            <Show when={container().compose_project}><div><dt>{t(iMap.inventory.composeProject)}</dt><dd>{container().compose_project}</dd></div></Show>
            <Show when={container().networks?.length}><div><dt>{t(iMap.compose.network)}</dt><dd>{container().networks?.join(t(iMap.common.listSeparator))}</dd></div></Show>
          </dl>
          <div class={styles.actions}>
            <a href={detail() + '/logs'} onClick={event => props.navigate(event, detail() + '/logs')}>{t(iMap.deploy.viewLogs)}</a>
            <a href={detail() + '/monitor'} onClick={event => props.navigate(event, detail() + '/monitor')}>{t(iMap.inventory.monitor)}</a>
            <Show when={container().state === 'running' && props.management && (props.node.id === 'local' || props.capabilities?.includes('stream.terminal/1'))}>
              <a href={detail() + '/term'} onClick={event => props.navigate(event, detail() + '/term')}>{t(iMap.inventory.terminal)}</a>
            </Show>
            <Show when={!container().compose_project && props.management}>
              <a ref={element => element.setAttribute('link', '')} href={'/pipelines/new?' + new URLSearchParams({ node: props.node.id, generation: String(props.node.generation), container: props.target })}>{t(iMap.inventory.configurePipeline)}</a>
              <a ref={element => element.setAttribute('link', '')} href={'/webhooks/new?' + new URLSearchParams({ node: props.node.id, container: container().name, image: container().image })}>{t(iMap.inventory.createHook)}</a>
            </Show>
            <Show when={!container().compose_project}>
              <a href={detail() + '/deployments'} onClick={event => props.navigate(event, detail() + '/deployments')}>{t(iMap.deploy.history)}</a>
            </Show>
            <Show when={!container().compose_project && props.management && supports('container.edit-config')}>
              <a href={detail() + '/specs'} onClick={event => props.navigate(event, detail() + '/specs')}>{t(iMap.inventory.configure)}</a>
            </Show>
            <Show when={!container().compose_project && props.management && supports('container.replace')}>
              <a href={detail() + '/redeploy'} onClick={event => props.navigate(event, detail() + '/redeploy')}>{t(iMap.deploy.redeploy)}</a>
            </Show>
            <For each={visibleActions()}>{action => <button type="button" disabled={!props.management || busy() || !!(operation() && pending(operation()!))}
              class={action.key === 'remove' ? styles.danger : undefined} onClick={event => begin(action, event)}>{t(action.label)}</button>}</For>
          </div>
          <Show when={container().mounts?.length}>
            <h3>{t(iMap.inventory.mounts)}</h3>
            <ul class={styles.mounts}><For each={container().mounts}>{mount => <li>
              <code>{mount.name || mount.source}</code> → <code>{mount.destination}</code> · {mount.read_only ? t(iMap.inventory.readOnly) : t(iMap.inventory.readWrite)}
            </li>}</For></ul>
          </Show>
        </>}
      </Show>
      <Show when={configuration()}>{config => <div class={styles.configuration}>
        <h3>{t(iMap.inventory.env)}</h3>
        <dl class={styles.keyValues}><For each={Object.entries(config().environment || {}).sort()} fallback={<p>{t(iMap.inventory.noVariables)}</p>}>
          {([name, value]) => <div><dt>{name}</dt><dd>{value ?? t(iMap.inventory.hidden)}</dd></div>}
        </For></dl>
        <h3>{t(iMap.inventory.labels)}</h3>
        <dl class={styles.keyValues}><For each={Object.entries(config().labels || {}).sort()} fallback={<p>{t(iMap.inventory.noLabels)}</p>}>
          {([name, value]) => <div><dt>{name}</dt><dd>{value}</dd></div>}
        </For></dl>
      </div>}</Show>
      <Show when={configurationError()}><Notice>{t(iMap.inventory.configFailed)}{configurationError()}</Notice></Show>
    </Show>
    <Show when={operation()}>{job => <div class={styles.progress}>
      <p role="status">{operationLabel(job().state)}{job().waiting_reason ? ' · ' + job().waiting_reason : ''} · <a href={props.root + '/operations/' + job().id} onClick={event => props.navigate(event, props.root + '/operations/' + job().id)}><code>{job().id}</code></a></p>
      <Show when={job().error}><Notice>{job().error}</Notice></Show>
      <Show when={!busy() && pending(job()) && selected()}>{action => <button type="button" onClick={() => void watch(action(), job())}>{t(iMap.inventory.resumeOperation)}</button>}</Show>
    </div>}</Show>
    <Show when={failure()}><Notice>{failure()}</Notice></Show>
    <dialog ref={confirmation} class={styles.dialog} aria-labelledby="confirm-container-operation"
      onClose={() => opener?.focus()}>
      <h2 id="confirm-container-operation">{selected() && t(selected()!.label)} · {item()?.name}</h2>
      <p>{selected()?.key === 'remove' ? t(iMap.inventory.deleteImpact) : t(iMap.inventory.serviceImpact)}</p>
      <Show when={selected()?.key === 'remove' && item()?.mounts?.length}>
        <ul><For each={item()?.mounts}>{mount => <li><code>{mount.name || mount.source}</code> → <code>{mount.destination}</code></li>}</For></ul>
      </Show>
      <div class={styles.actions}>
        <button type="button" autofocus onClick={() => confirmation?.close()}>{t(iMap.common.cancel)}</button>
        <button type="button" class={selected()?.key === 'remove' ? styles.danger : 'primary'} onClick={() => {
          const action = selected();
          confirmation?.close();
          if (action) void watch(action);
        }}>{selected() && formatMessage(iMap.inventory.confirmAction, { action: t(selected()!.label) })}</button>
      </div>
    </dialog>
  </section>;
}
