import { useContainerFilters } from './containerFilters';
import { iMap } from '../../../i18n/locales/generated/iMap';
import { useLeaveConfirmation } from '../../../app/leaveConfirmation';
import { createFeedback } from '../../../i18n/feedback';
import { t, formatMessage } from '../../../i18n/locales';
import { Notice } from '../../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError } from '../../../api/client';
import { readPages } from '../../../api/pagination';
import { createNodeJob, type NodeCommand } from '../../../shared/operations/createNodeJob';
import { operationLabel, pending, submit, waitForOperation, type NodeIdentity } from '../../../shared/operations/nodeOperations';
import { matchingRegistries, type Registry } from '../../../shared/registries/registryScope';
import { ConfigMapping, mappingChanges } from './ConfigMapping';
import { portReference, type Container, type ContainerEdit, type ContainerResources, type EditConfig } from '../../../shared/inventory/container';
import styles from './ContainerEditor.module.css';

type Result = { container?: Container; edit_config?: EditConfig; image?: string; resource_observed_at?: string };
type Preview = { command: NodeCommand; impact: string; changes: string[] };
const units = [
  { key: 'nano_cpus', label: iMap.inventory.cpuLimit, unit: 1e9, minimum: 1e7, maximum: 1e15, step: 'any' },
  { key: 'memory_bytes', label: iMap.inventory.memoryLimit, unit: 2 ** 20, minimum: 6 * 2 ** 20, maximum: 2 ** 50, step: 'any' },
  { key: 'pids', label: iMap.inventory.pidLimit, unit: 1, minimum: 1, maximum: 2 ** 31 - 1, step: '1' },
] as const;
const namePattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const collectionLabels = {
  ports: iMap.inventory.ports, volumes: iMap.inventory.volumes, networks: iMap.compose.network,
} as const;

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
  const { link: filteredLink } = useContainerFilters();
  const [item, setItem] = createSignal<Container>();
  const [config, setConfig] = createSignal<EditConfig>();
  const [reading, setReading] = createSignal(false);
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [image, setImage] = createSignal('');
  const [loadedImage, setLoadedImage] = createSignal('');
  const [registryID, setRegistryID] = createSignal('');
  const [restart, setRestart] = createSignal('');
  const [issue, setIssue] = createFeedback();
  const [preview, setPreview] = createSignal<Preview>();
  const [dirty, setDirty] = createSignal(false);
  const [done, setDone] = createSignal<string>();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const creating = !props.target;
  const back = () => filteredLink(props.root + '/containers' + (props.target ? '/' + props.target : ''));
  const job = createNodeJob<Result>(() => props.node, props.confirmSession);
  const scopes = () => matchingRegistries(registries(), image());
  const ready = () => props.management && (creating ? props.supports('container.create') : !!item() && (props.recreate || !!config()));
  // Change detection must compare against exactly what the form was prefilled
  // with: the edit-config read resolves the running image reference on the
  // node, which can differ from the stale inventory snapshot.
  const initialImage = () => loadedImage();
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
    if (dirty() && !window.confirm(t(iMap.inventory.reloadConfig))) return;
    const node = props.node;
    const target = props.target;
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(90000)]);
    setReading(true);
    setIssue('');
    setPreview(undefined);
    try {
      const read = async (action: string) => {
        const result = await waitForOperation(node, await submit<Result>(node, { action, target }, signal), signal);
        if (result.state !== 'succeeded') throw new Error(result.error || t(iMap.inventory.cannotRead));
        return result.result;
      };
      const container = (await read('container.inspect'))?.container;
      if (!container || container.full_id !== target) throw new Error(t(iMap.inventory.noCurrent));
      if (container.compose_project) throw new Error(t(iMap.inventory.composeOwned));
      const resolved = props.recreate ? undefined : await read('container.edit-config');
      const configuration = resolved?.edit_config;
      if (!props.recreate && !configuration) throw new Error(t(iMap.inventory.noEditable));
      if (signal.aborted || node.generation !== props.node.generation) return;
      setItem(container);
      setConfig(configuration);
      setRestart(container.restart_policy?.split(':')[0] || '');
      const reference = resolved?.image || container.image || container.image_id || '';
      setLoadedImage(reference);
      setImage(reference);
      setRegistryID('');
      setDirty(false);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setReading(false);
    }
  }

  createEffect(() => [props.management, props.node.generation], () => {
    if (props.management && props.node.generation && !item()) void load();
  });
  useLeaveConfirmation(() => dirty(), () => t(iMap.inventory.leaveConfig), () => dirty() && !job.busy());
  onSettled(() => {
    void readPages<Registry>('/api/v1/registries', lifetime.signal).then(entries => {
      if (!lifetime.signal.aborted) setRegistries(entries);
    }).catch(async cause => {
      if (!lifetime.signal.aborted && cause instanceof APIError && cause.status === 401) await props.confirmSession();
    });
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
        impact: t(iMap.inventory.rebuildImpact), changes: [] });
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
        throw new Error(t(iMap.inventory.nameRule));
      }
      if (creating || requestedImage !== initialImage()) {
        if (!requestedImage) throw new Error(t(iMap.inventory.imageRule));
        edit.image = requestedImage;
        if (scope) edit.pull_scope = { registry_id: scope.id };
        changes.push(t(iMap.inventory.image) + " " + requestedImage);
      }
      const restartPolicy = field('restart');
      const retries = field('restart-retries');
      const policy = restartPolicy === 'on-failure' && retries ? restartPolicy + ':' + retries : restartPolicy;
      if (policy && policy !== current?.restart_policy) {
        edit.restart = policy;
        changes.push(t(iMap.compose.restartPolicy) + " " + policy);
      }
      const lists = containerLists(current);
      for (const key of Object.keys(collectionLabels) as (keyof typeof collectionLabels)[]) {
        const values = field(key).split(/\r?\n/).map(row => row.trim()).filter(Boolean);
        if (new Set(values).size !== values.length) throw new Error(formatMessage(iMap.inventory.duplicateItems, { field: t(collectionLabels[key]) }));
        if (JSON.stringify(values) !== JSON.stringify(lists[key])) {
          edit[key] = values;
          changes.push(t(collectionLabels[key]) + ' ' + (values.join(' · ') || t(iMap.inventory.clear)));
        }
      }
      const resources: ContainerResources = {};
      for (const spec of units) {
        const value = Math.round(Number(field(spec.key)) * spec.unit);
        if (value === limits[spec.key]) continue;
        if (!Number.isSafeInteger(value) || value < 0 || value > spec.maximum || value > 0 && value < spec.minimum) {
          throw new Error(formatMessage(iMap.inventory.rangeError, { field: t(spec.label) }));
        }
        resources[spec.key] = value;
        changes.push(t(spec.label) + ' ' + (value ? value / spec.unit : t(iMap.inventory.unlimited)));
      }
      if (Object.keys(resources).length) edit.resources = resources;
      for (const kind of ['environment', 'labels'] as const) {
        const mapping = mappingChanges(data, kind, config()?.[kind]);
        if (Object.keys(mapping).length) {
          edit[kind] = mapping;
          changes.push((kind === 'environment' ? t(iMap.inventory.env) + " " : t(iMap.inventory.labels) + " ") + Object.keys(mapping).join(t(iMap.common.listSeparator)));
        }
      }
      const editing = !!Object.keys(edit).length;
      if (!creating && !rename && !editing) throw new Error(t(iMap.inventory.noChanges));
      const live = !creating && !rename && edit.resources && Object.keys(edit).length === 1 &&
        resources.nano_cpus !== 0 && resources.memory_bytes !== 0 && !(config()?.legacy_cpu && resources.nano_cpus !== undefined);
      const command: NodeCommand = creating ? { action: 'container.create', name, edit } :
        rename ? { action: 'container.rename', target: props.target, expected_name: current?.name, name, ...(editing ? { edit } : {}) } :
        live ? { action: 'container.resources', target: props.target, resources } : { action: 'container.replace', target: props.target, edit };
      if (!props.supports(command.action)) throw new Error(t(iMap.inventory.unsupported));
      if (rename) changes.unshift(t(iMap.inventory.name) + " " + current?.name + ' → ' + name + t(iMap.inventory.bindingFollows));
      if (creating) changes.unshift(t(iMap.inventory.newContainer) + " " + name);
      setPreview({ command, changes, impact: creating ? t(iMap.inventory.createImpact) :
        live || rename && !editing ? t(iMap.inventory.inPlace) : t(iMap.inventory.rebuildWarning) });
    } catch (cause) {
      setIssue(() => describeError(cause));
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
      setDone(filteredLink(id ? props.root + '/containers/' + id : props.root + '/containers'));
    }, creating ? 960000 : 240000);
  }

  return <section class="panel" aria-label={t(iMap.inventory.maintenance)}>
    <a href={back()} onClick={event => props.navigate(event, back())}>{props.target ? t(iMap.monitor.backContainer) : t(iMap.inventory.backContainers)}</a>
    <h2>{creating ? t(iMap.inventory.createContainer) : props.recreate ? t(iMap.inventory.redeployContainer) : t(iMap.inventory.settingsPrefix) + " " + (item()?.name || props.target?.slice(0, 12))}</h2>
    <Show when={!creating && !done()}>
      <button type="button" onClick={() => void load()} disabled={reading() || job.blocked()}>{t(iMap.inventory.reload)}</button>
    </Show>
    <Show when={props.recreate && item()}>{container => <dl class={styles.identity}>
      <div><dt>{t(iMap.pipeline.containerName)}</dt><dd>{container().name}</dd></div>
      <div><dt>{t(iMap.inventory.image)}</dt><dd>{container().image}</dd></div>
      <div><dt>{t(iMap.inventory.containerId)}</dt><dd><code>{container().full_id || props.target}</code></dd></div>
    </dl>}</Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={!props.management && !reading()}><p class="muted">{t(iMap.inventory.cannotExecute)}</p></Show>
    <Show when={reading()}><p role="status">{t(iMap.inventory.loadingConfig)}</p></Show>
    <Show when={done()}>{destination => <p role="status">{t(iMap.inventory.completed)} <a href={destination()}
      onClick={event => props.navigate(event, destination())}>{t(iMap.inventory.viewContainer)}</a></p>}</Show>
    <Show when={ready() && !reading() && !done()}>
      <div class={props.recreate ? undefined : styles.editorLayout}>
      <Show when={!props.recreate}><nav class={styles.sections} aria-label={t(iMap.inventory.configure)}>
        <For each={['basics','resources','connectivity','envLabels'] as const}>{key => <button type="button" onClick={() => {
          const section = document.getElementById('config-' + key);
          section?.scrollIntoView({ block:'start' });
          section?.focus({ preventScroll:true });
        }}>{t(iMap.inventory[key])}</button>}</For>
      </nav></Show>
      <form class={styles.form} method="post" onSubmit={validate} onInput={changed} onChange={changed}>
        <Show when={!props.recreate}>
          <fieldset class={styles.group} id="config-basics" tabindex="-1" disabled={job.blocked()}>
            <legend>{t(iMap.inventory.basics)}</legend>
            <label>{t(iMap.pipeline.containerName)}<input name="name" defaultValue={item()?.name || ''} required maxlength="128"
              pattern={namePattern} readonly={!creating && !props.supports('container.rename')} /></label>
            <label>{t(iMap.inventory.image)}<input name="image" required maxlength="512" list="container-editor-images" value={image()}
              onInput={event => { setImage(event.currentTarget.value); setRegistryID(''); }} /></label>
            <datalist id="container-editor-images"><For each={props.images}>{value => <option value={value} />}</For></datalist>
            <Show when={scopes().length}>
              <label>{t(iMap.pipeline.sharedCredential)}<select value={registryID()} onChange={event => setRegistryID(event.currentTarget.value)}>
                <option value="">{t(iMap.inventory.matchPath)}</option>
                <For each={scopes()}>{scope => <option value={scope.id}>{scope.name}{scope.repository_prefix ? ' · ' + scope.repository_prefix : ''}</option>}</For>
              </select></label>
            </Show>
            <label>{t(iMap.compose.restartPolicy)}<select name="restart" value={restart()} onChange={event => setRestart(event.currentTarget.value)}>
              <option value="">{creating ? t(iMap.inventory.dockerDefault) : t(iMap.inventory.keepPolicy)}</option>
              <option value="no">{t(iMap.inventory.neverRestart)}</option><option value="always">{t(iMap.inventory.alwaysRestart)}</option>
              <option value="unless-stopped">{t(iMap.inventory.unlessStopped)}</option><option value="on-failure">{t(iMap.inventory.onFailure)}</option>
            </select></label>
            <Show when={restart() === 'on-failure'}><label>{t(iMap.inventory.retryCount)}<input name="restart-retries" type="number" min="0" max="2147483647"
              step="1" defaultValue={item()?.restart_policy?.split(':')[1] || ''} placeholder={t(iMap.inventory.unlimited)} /></label></Show>
          </fieldset>
          <fieldset class={styles.group} id="config-resources" tabindex="-1" disabled={job.blocked()}>
            <legend>{t(iMap.inventory.resources)}</legend><p class="muted">{t(iMap.inventory.resourceHint)}</p>
            <For each={units}>{spec => <label>{t(spec.label)}<input name={spec.key} type="number" min="0" max={spec.maximum / spec.unit}
              step={spec.step} defaultValue={initialResources()[spec.key] ? initialResources()[spec.key]! / spec.unit : ''} /></label>}</For>
          </fieldset>
          <fieldset class={styles.group} id="config-connectivity" tabindex="-1" disabled={job.blocked()}>
            <legend>{t(iMap.inventory.connectivity)}</legend>
            <label>{t(iMap.compose.portsPerLine)}<textarea name="ports" rows="3" defaultValue={containerLists(item()).ports.join('\n')} placeholder="8080:80/tcp" /></label>
            <label>{t(iMap.inventory.volumePerLine)}<textarea name="volumes" rows="3" defaultValue={containerLists(item()).volumes.join('\n')} placeholder="app-data:/data:ro" /></label>
            <Show when={props.volumes.length}><p class="muted">{t(iMap.inventory.nodeVolumes)} {props.volumes.join(t(iMap.common.listSeparator))}</p></Show>
            <Show when={boundPaths().length}><p>{t(iMap.inventory.bindHint)}</p>
              <ul><For each={boundPaths()}>{mount => <li><code>{mount.source}</code> → <code>{mount.destination}</code></li>}</For></ul>
            </Show>
            <label>{t(iMap.inventory.networkPerLine)}<textarea name="networks" rows="3" defaultValue={containerLists(item()).networks.join('\n')} placeholder="app-network" /></label>
            <Show when={props.networks.length}><p class="muted">{t(iMap.inventory.nodeNetworks)} {props.networks.join(t(iMap.common.listSeparator))}</p></Show>
          </fieldset>
          <fieldset id="config-envLabels" tabindex="-1" disabled={job.blocked()} class={styles.mappings}>
            <ConfigMapping kind="environment" current={config()?.environment} changed={changed} />
            <ConfigMapping kind="labels" current={config()?.labels} changed={changed} />
          </fieldset>
        </Show>
        <button class="primary" type="submit" disabled={job.blocked()}>{props.recreate ? t(iMap.inventory.previewRecreate) : creating ? t(iMap.inventory.previewDeploy) : t(iMap.inventory.previewChanges)}</button>
      </form></div>
    </Show>
    <Show when={preview()}>{value => <section class={styles.preview}>
      <h3>{t(iMap.compose.preview)}</h3><p>{value().impact}</p>
      <ul><For each={value().changes}>{change => <li>{change}</li>}</For></ul>
      <button type="button" class="primary" onClick={apply}>{t(iMap.inventory.confirmRun)}</button>
    </section>}</Show>
    <Show when={job.operation()}>{operation => <p role="status">{operationLabel(operation().state)} · <a href={props.root + '/operations/' + operation().id}
      onClick={event => props.navigate(event, props.root + '/operations/' + operation().id)}>{operation().id}</a>
      <Show when={!job.busy() && pending(operation())}><button type="button" onClick={job.resume}>{t(iMap.compose.resume)}</button></Show>
    </p>}</Show>
    <Show when={job.error()}><Notice>{job.error()}</Notice></Show>
  </section>;
}
