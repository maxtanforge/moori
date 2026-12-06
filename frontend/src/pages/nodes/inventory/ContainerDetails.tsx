import { Modal, ModalActions } from '../../../ui/components/Modal';
import { ContainerStatusBadge } from '../../../shared/inventory/ContainerStatusBadge';
import { useContainerFilters } from './containerFilters';
import { iMap } from '../../../i18n/locales/generated/iMap';
import { createFeedback } from '../../../i18n/feedback';
import { t, formatMessage } from '../../../i18n/locales';
import { Notice } from '../../../ui/components/Notice';
import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError } from '../../../api/client';
import { operationLabel, pending, submit, waitForOperation, type NodeIdentity, type Operation } from '../../../shared/operations/nodeOperations';
import { Icon } from '../../../ui/components/Icon';
import { dateFormatter } from '../../../i18n/locales';
import { formatBytes, formatCPU } from '../../../shared/inventory/resources';
import { activeStates, stoppedStates, portReference, type Container } from '../../../shared/inventory/container';
import styles from './ContainerDetails.module.css';

const tabs = ['summary', 'runtimeConfig', 'envLabels'] as const;
type DetailTab = typeof tabs[number];
const sampleTime = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });
const actions = [
  { key: 'start', label: iMap.inventory.start, states: stoppedStates },
  { key: 'stop', label: iMap.inventory.stop, states: activeStates },
  { key: 'restart', label: iMap.inventory.restart, states: ['running', 'restarting'] },
  { key: 'pause', label: iMap.inventory.pause, states: ['running'] },
  { key: 'resume', label: iMap.inventory.resume, states: ['paused'] },
  { key: 'remove', label: iMap.inventory.deleteContainer, states: stoppedStates },
] as const;
type Action = typeof actions[number];
type Config = { environment: Record<string, string | null>; labels: Record<string, string> };
type Result = { container?: Container; edit_config?: Config; resource_observed_at?: string };

export function ContainerDetails(props: {
  node: NodeIdentity; target: string; container?: Container; management: boolean;
  capabilities?: string[]; refreshSnapshot: () => void; loading: boolean; onChanged: (item?: Container, observed?: string) => void;
  confirmSession: () => Promise<void>; root: string; navigate: (event: MouseEvent, path: string) => void;
}) {
  const { link: filteredLink } = useContainerFilters();
  const [tab, setTab] = createSignal<DetailTab>('summary');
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
  const [confirming, setConfirming] = createSignal(false);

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

  function begin(action: Action) {
    setSelected(action);
    if (action.key === 'start' || action.key === 'resume') void watch(action);
    else setConfirming(true);
  }

  const [copyNotice, setCopyNotice] = createFeedback();
  let idText: HTMLElement | undefined;
  async function copyID() {
    try {
      await navigator.clipboard.writeText(props.target);
      setCopyNotice(() => t(iMap.pipeline.copied));
    } catch {
      if (!idText) return;
      const range = document.createRange();
      range.selectNodeContents(idText);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      setCopyNotice(() => t(iMap.pipeline.copySelected));
    }
  }

  function tabKey(event: KeyboardEvent, key: DetailTab) {
    const index = tabs.indexOf(key);
    const shortcuts: Partial<Record<string, DetailTab>> = {
      ArrowRight: tabs[(index + 1) % tabs.length], ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
      Home: tabs[0], End: tabs[tabs.length - 1],
    };
    const next = shortcuts[event.key];
    if (!next) return;
    event.preventDefault();
    setTab(next);
    document.getElementById('container-tab-' + next)?.focus();
  }

  const detail = () => props.root + '/containers/' + props.target;
  return <section aria-label={t(iMap.inventory.details)}>
    <header class={styles.identity}>
      <span class="workspace-glyph"><Icon name="container" /></span><h1>{item()?.name || props.target.slice(0, 12)}</h1>
      <Show when={item()}>{container => <ContainerStatusBadge item={container()} />}</Show>
      <a class={styles.back} href={filteredLink(props.root + '/containers')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{t(iMap.inventory.backContainers)}</a>
      <button type="button" class="icon-button" aria-label={t(iMap.inventory.refreshSnapshot)} disabled={props.loading || inspecting()} onClick={() => {
        props.refreshSnapshot();
        if (!removed()) void inspect();
      }}><Icon name="refresh" /></button>
    </header>
    <div>
      <Show when={!removed()} fallback={<p role="status">{t(iMap.inventory.containerDeleted)}</p>}>
        <Show when={item()} fallback={<p role="status">{inspecting() ? t(iMap.inventory.loadingContainer) : t(iMap.inventory.noContainer)}</p>}>
          {container => <>
            <div class={"panel " + styles.operationBar} aria-label={t(iMap.pipeline.actions)}>
              <section class={styles.actionGroup} aria-labelledby="container-diagnostics-actions">
                <h2 id="container-diagnostics-actions">{t(iMap.inventory.diagnosticsActions)}</h2>
                <div class={styles.groupControls + ' ' + styles.diagnosticLinks}>
                  <a href={filteredLink(detail() + '/logs')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}><Icon name="logs" />{t(iMap.deploy.viewLogs)}</a>
                  <a href={filteredLink(detail() + '/monitor')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}><Icon name="pulse" />{t(iMap.inventory.monitor)}</a>
                  <Show when={container().state === 'running' && props.management && (props.node.id === 'local' || props.capabilities?.includes('stream.terminal/1'))}>
                    <a href={filteredLink(detail() + '/term')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}><Icon name="terminal" />{t(iMap.inventory.terminal)}</a>
                  </Show>
                  <Show when={!container().compose_project}>
                    <a href={filteredLink(detail() + '/deployments')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}><Icon name="history" />{t(iMap.deploy.history)}</a>
                  </Show>
                </div>
              </section>
              <Show when={visibleActions().length}>
                <section class={styles.actionGroup} aria-labelledby="container-runtime-actions">
                  <h2 id="container-runtime-actions">{t(iMap.inventory.runtimeActions)}</h2>
                  <div class={styles.groupControls}>
                    <For each={visibleActions()}>{action => <button type="button" disabled={!props.management || busy() || !!(operation() && pending(operation()!))}
                      class={action.key === 'remove' ? styles.removeAction : undefined} onClick={() => begin(action)}>{t(action.label)}</button>}</For>
                  </div>
                </section>
              </Show>
              <Show when={container().compose_project || props.management && (supports('container.edit-config') || supports('container.replace'))}>
                <section class={styles.actionGroup} aria-labelledby="container-maintenance-actions">
                  <h2 id="container-maintenance-actions">{t(iMap.inventory.maintenanceActions)}</h2>
                  <div class={styles.groupControls}>
                    <Show when={container().compose_project}>{project =>
                      <a href={props.root + '/compose/' + encodeURIComponent(project())} onClick={event => props.navigate(event, event.currentTarget.pathname)}>{t(iMap.inventory.composeProject)}</a>
                    }</Show>
                    <Show when={!container().compose_project && props.management && supports('container.edit-config')}>
                      <a href={filteredLink(detail() + '/specs')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{t(iMap.inventory.configure)}</a>
                    </Show>
                    <Show when={!container().compose_project && props.management && supports('container.replace')}>
                      <a href={filteredLink(detail() + '/redeploy')} onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{t(iMap.deploy.redeploy)}</a>
                    </Show>
                  </div>
                </section>
              </Show>
              <Show when={!container().compose_project && props.management}>
                <section class={styles.actionGroup} aria-labelledby="container-integration-actions">
                  <h2 id="container-integration-actions">{t(iMap.inventory.integrationActions)}</h2>
                  <div class={styles.groupControls}>
                    <a ref={element => element.setAttribute('link', '')} href={'/pipelines/new?' + new URLSearchParams({ node: props.node.id, generation: String(props.node.generation), container: props.target })}>{t(iMap.inventory.configurePipeline)}</a>
                    <a ref={element => element.setAttribute('link', '')} href={'/webhooks/new?' + new URLSearchParams({ node: props.node.id, container: container().name, image: container().image })}>{t(iMap.inventory.createHook)}</a>
                  </div>
                </section>
              </Show>
            </div>
            <div class="panel">
            <div class={styles.tabs} role="tablist" aria-label={t(iMap.inventory.details)}>
              <For each={tabs}>{key =>
                <button id={'container-tab-' + key} role="tab" type="button" aria-selected={tab() === key ? 'true' : 'false'}
                  aria-controls={'container-panel-' + key} tabindex={tab() === key ? 0 : -1}
                  onKeyDown={event => tabKey(event, key)} onClick={() => setTab(key)}>{t(iMap.inventory[key])}</button>
              }</For>
            </div>
            <div role="tabpanel" id="container-panel-summary" aria-labelledby="container-tab-summary" tabindex="0" hidden={tab() !== 'summary'}>
              <dl class={styles.facts}>
                <div><dt>{t(iMap.inventory.image)}</dt><dd>
                  <Show when={container().image_id} fallback={container().image || '—'}>{id =>
                    <a title={container().image} href={props.root + '/images/' + encodeURIComponent(id())} onClick={event => props.navigate(event,event.currentTarget.pathname)}>{(container().image || id()).replace(/(@?sha256:[a-f0-9]{12})[a-f0-9]{52}$/, '$1…')}</a>
                  }</Show></dd></div>
                <div><dt>{t(iMap.inventory.composeProject)} / {t(iMap.compose.service)}</dt><dd>
                  <Show when={container().compose_project} fallback="—">{project =>
                    <a href={props.root + '/compose/' + encodeURIComponent(project())} onClick={event => props.navigate(event,event.currentTarget.pathname)}>{project()}{container().compose_service && ' / ' + container().compose_service}</a>
                  }</Show></dd></div>
                <div><dt>{t(iMap.pipeline.status)}</dt><dd><ContainerStatusBadge item={container()} /></dd></div>
                <div><dt>{t(iMap.inventory.containerId)}</dt><dd class={styles.identifier}><code ref={idText}>{props.target}</code>
                  <button type="button" onClick={() => void copyID()} aria-label={t(iMap.pipeline.copy) + ' · ' + t(iMap.inventory.containerId)}>{t(iMap.pipeline.copy)}</button>
                  <Show when={copyNotice()}><small role="status">{copyNotice()}</small></Show></dd></div>
              </dl>
              <h3>{t(iMap.inventory.samples)}</h3>
              <dl class={styles.samples}>
                <div><dt>{t(iMap.monitor.cpu)}</dt><dd>{formatCPU(container().stats?.cpu_percent)}</dd></div>
                <div><dt>{t(iMap.monitor.memory)}</dt><dd>{formatBytes(container().stats?.memory_bytes)} / {formatBytes(container().stats?.memory_limit_bytes)}</dd></div>
                <div><dt>{t(iMap.inventory.processes)}</dt><dd>{container().stats?.pids ?? '—'}</dd></div>
                <div><dt>{t(iMap.monitor.received)} / {t(iMap.monitor.sent)}</dt><dd>{formatBytes(container().stats?.rx_bytes)} / {formatBytes(container().stats?.tx_bytes)}</dd></div>
                <div><dt>{t(iMap.monitor.read)} / {t(iMap.monitor.write)}</dt><dd>{formatBytes(container().stats?.block_read_bytes)} / {formatBytes(container().stats?.block_write_bytes)}</dd></div>
                <div><dt>{t(iMap.inventory.writableLayer)}</dt><dd>{formatBytes(container().writable_bytes)}</dd></div>
                <div><dt>{t(iMap.monitor.lastSample)}</dt><dd>{Number.isFinite(Date.parse(container().stats?.sampled_at || '')) ? sampleTime.format(new Date(container().stats!.sampled_at!)) : '—'}</dd></div>
              </dl>
            </div>
            <div role="tabpanel" id="container-panel-runtimeConfig" aria-labelledby="container-tab-runtimeConfig" tabindex="0" hidden={tab() !== 'runtimeConfig'}>
              <dl class={styles.facts}>
                <div><dt>{t(iMap.inventory.ports)}</dt><dd>{container().ports?.map(portReference).join(', ') || '—'}</dd></div>
                <div><dt>{t(iMap.compose.network)}</dt><dd>{container().networks?.join(t(iMap.common.listSeparator)) || '—'}</dd></div>
                <div><dt>{t(iMap.inventory.restartPolicy)}</dt><dd>{container().restart_policy || '—'}</dd></div>
                <div><dt>{t(iMap.inventory.cpuLimit)}</dt><dd>{container().nano_cpus ? container().nano_cpus! / 1e9 : '—'}</dd></div>
                <div><dt>{t(iMap.inventory.memoryLimit)}</dt><dd>{container().memory_limit_bytes ? container().memory_limit_bytes! / 1048576 : '—'}</dd></div>
                <div><dt>{t(iMap.inventory.pidLimit)}</dt><dd>{container().pids_limit || '—'}</dd></div>
              </dl>
            <Show when={container().mounts?.length}>
              <h3>{t(iMap.inventory.mounts)}</h3>
              <ul class={styles.mounts}><For each={container().mounts}>{mount => <li>
                <code>{mount.name || mount.source}</code> → <code>{mount.destination}</code> · {mount.read_only ? t(iMap.inventory.readOnly) : t(iMap.inventory.readWrite)}
              </li>}</For></ul>
            </Show>
            </div>
        <div role="tabpanel" id="container-panel-envLabels" aria-labelledby="container-tab-envLabels" tabindex="0" hidden={tab() !== 'envLabels'}>
        <Show when={tab() === 'envLabels' && !configuration() && !configurationError()}>
          <p role="status">{props.management && supports('container.edit-config') ? t(iMap.inventory.loadingConfig) : t(iMap.inventory.noContainerInfo)}</p>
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
        <Show when={tab() === 'envLabels' && configurationError()}><Notice>{t(iMap.inventory.configFailed)}{configurationError()}</Notice></Show>
        </div>
            </div>
          </>}
        </Show>
      </Show>
      <Show when={operation()}>{job => <div class={styles.progress}>
        <p role="status">{operationLabel(job().state)}{job().waiting_reason ? ' · ' + job().waiting_reason : ''} · <a href={props.root + '/operations/' + job().id} onClick={event => props.navigate(event, props.root + '/operations/' + job().id)}><code>{job().id}</code></a></p>
        <Show when={job().error}><Notice>{job().error}</Notice></Show>
        <Show when={!busy() && pending(job()) && selected()}>{action => <button type="button" onClick={() => void watch(action(), job())}>{t(iMap.inventory.resumeOperation)}</button>}</Show>
      </div>}</Show>
      <Show when={failure()}><Notice>{failure()}</Notice></Show>
      <Modal open={confirming()} heading="confirm-container-operation" dismiss={() => setConfirming(false)}
        title={selected() && t(selected()!.label)} subject={item()?.name}
        description={t(selected()?.key === 'remove' ? iMap.inventory.deleteImpact : iMap.inventory.serviceImpact)}>
        <Show when={selected()?.key === 'remove' && item()?.mounts?.length}>
          <ul><For each={item()?.mounts}>{mount => <li><code>{mount.name || mount.source}</code> → <code>{mount.destination}</code></li>}</For></ul>
        </Show>
        <ModalActions>
          <button type="button" autofocus onClick={() => setConfirming(false)}>{t(iMap.common.cancel)}</button>
          <button type="button" class={selected()?.key === 'remove' ? "danger" : 'primary'} onClick={() => {
            const action = selected();
            setConfirming(false);
            if (action) void watch(action);
          }}>{selected() && formatMessage(iMap.inventory.confirmAction, { action: t(selected()!.label) })}</button>
        </ModalActions>
      </Modal>
    </div>
  </section>;
}
