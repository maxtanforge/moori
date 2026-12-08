import { ModalActions } from '../../ui/components/Modal';
import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { submit as submitNodeOperation, waitForOperation, type NodeIdentity } from '../../shared/operations/nodeOperations';
import type { Container } from '../../shared/inventory/container';
import { repositoryScope, type Registry } from '../../shared/registries/registryScope';
import { environmentAPI, environmentLink, pipelinePath, targetsAPI, type BindingDecision, type BindingImpact,
  type Environment, type EnvironmentDraft, type EnvironmentIssue, type NodeChoice } from '../../shared/pipelines/data';
import styles from './PipelineEnvironment.module.css';

const identifier = '[A-Za-z0-9_.:\\-]+';
const containerIdentifier = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const entries = [
  ['node', iMap.pipeline.executor], ['generation', iMap.pipeline.generation], ['container', iMap.pipeline.container],
  ['repository', iMap.pipeline.registryHost], ['registry_id', iMap.pipeline.registryCredential],
  ['migration_container_id', iMap.pipeline.confirmedContainerID],
] as const;
const registryHost = (value: string) => {
  const host = value.trim().toLowerCase();
  return ['index.docker.io', 'registry-1.docker.io'].includes(host) ? 'docker.io' : host;
};
const valueOf = (draft: EnvironmentDraft, key: typeof entries[number][0]) =>
  draft[key] || (key === 'registry_id' ? t(iMap.pipeline.automatic) : '—');

export function BindingReview(props: {
  impact: BindingImpact; busy: boolean; confirm: (decision: BindingDecision) => void; label: string; dismiss?: () => void;
}) {
  const [issue, setIssue] = createFeedback();
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const hooks = props.impact.hooks || [];
    const checked = props.impact.uncertain || [];
    const note = String(data.get('note') || '').trim();
    if (checked.length && !note) {
      setIssue(() => t(iMap.pipeline.needReviewNote));
      return;
    }
    props.confirm({ hooks: Object.fromEntries(hooks.map(id => [id, String(data.get('hook-' + id))])), checked, note });
  };

  return <form class={styles.form} onSubmit={submit} method="post">
    <h2>{t(iMap.pipeline.bindingImpact)}</h2>
    <For each={props.impact.hooks}>{id => <label>Webhook {id}<select name={'hook-' + id} required disabled={props.busy}>
      <option value="">{t(iMap.pipeline.chooseResolution)}</option><option value="keep">{t(iMap.pipeline.keepOriginal)}</option><option value="revoke">{t(iMap.pipeline.disableHook)}</option>
    </select></label>}</For>
    <Show when={props.impact.uncertain?.length}>
      <p>{t(iMap.pipeline.checkOriginal)}</p>
      <For each={props.impact.uncertain}>{id => <label class="check-field">
        <input type="checkbox" required disabled={props.busy} /><span>{t(iMap.pipeline.checkedJob)} {id}</span></label>}</For>
      <label>{t(iMap.pipeline.reviewNote)}<textarea name="note" required maxlength="512" disabled={props.busy} /></label>
    </Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={props.dismiss} fallback={<button class="primary" type="submit" disabled={props.busy}>{props.label}</button>}>
      <ModalActions>
        <button type="button" disabled={props.busy} onClick={() => props.dismiss?.()}>{t(iMap.pipeline.cancel)}</button>
        <button class="danger" type="submit" disabled={props.busy}>{props.label}</button>
      </ModalActions>
    </Show>
  </form>;
}

export function PipelineEditor(props: {
  before?: Environment; search?: string; environments: Environment[]; nodes: NodeChoice[];
  confirmSession: () => Promise<void>; go: (path: string, replace?: boolean) => void; changed: (saved: Environment) => void;
}) {
  const before = props.before;
  const query = new URLSearchParams(props.search);
  const seedNode = props.nodes.find(node => node.id === query.get('node') && node.generation === Number(query.get('generation')));
  const [kind, setKind] = createSignal<EnvironmentDraft['kind']>(before?.kind || 'container');
  const [selectedNode, setSelectedNode] = createSignal(before?.node || seedNode?.id || (props.nodes.length === 1 ? props.nodes[0].id : ''));
  const [container, setContainer] = createSignal(before?.container || '');
  const [repository, setRepository] = createSignal(before?.repository?.split('/')[0] || '');
  const [registryID, setRegistryID] = createSignal(before?.registry_id || '');
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [registryReady, setRegistryReady] = createSignal(false);
  const [registryIssue, setRegistryIssue] = createFeedback();
  const [confirmContainer, setConfirmContainer] = createSignal(false);
  const [confirmedAt, setConfirmedAt] = createSignal('');
  const [inventory, setInventory] = createSignal<Container[]>([]);
  const [inventoryIssue, setInventoryIssue] = createFeedback();
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [response, setResponse] = createSignal<EnvironmentIssue>();
  const [review, setReview] = createSignal<EnvironmentDraft>();
  const [deciding, setDeciding] = createSignal<EnvironmentDraft>();
  const lifetime = new AbortController();
  let inventoryRead: AbortController | undefined;
  onCleanup(() => { lifetime.abort(); inventoryRead?.abort(); });
  const chosen = () => props.nodes.find(node => node.id === selectedNode());
  const projects = createMemo(() => [...new Set(props.environments.map(item => item.project))].sort());
  const selectedContainer = () => inventory().find(item => item.name === container());
  const useImage = () => selectedContainer()?.image;
  const registryOptions = () => registries().filter(item => item.enabled && item.host === registryHost(repository()));
  const existing = () => {
    const value = response();
    return value?.project && value.target ? environmentLink({ project: value.project, target: value.target }) : '';
  };
  const back = () => before ? environmentLink(before) : pipelinePath;

  async function loadRegistries() {
    setRegistryIssue('');
    try {
      const items = await readPages<Registry>('/api/v1/registries', lifetime.signal);
      if (lifetime.signal.aborted) return;
      setRegistries(items);
      setRegistryReady(true);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setRegistryIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    }
  }
  void loadRegistries();

  createEffect(() => [chosen(), kind() === 'container'] as const, ([node, standalone]) => {
    inventoryRead?.abort();
    setInventory([]);
    setInventoryIssue('');
    if (!node || !standalone) return;
    const controller = new AbortController();
    inventoryRead = controller;
    void request<{ generation: number; overview?: { containers?: Container[] } }>(
      '/api/v1/nodes/' + encodeURIComponent(node.id) + '/resources', { signal: controller.signal },
    ).then(result => {
      if (!controller.signal.aborted && result.generation === node.generation) {
        const items = (result.overview?.containers || []).filter(item => !item.compose_project);
        setInventory(items);
        if (!before && !container() && seedNode?.id === node.id && seedNode?.generation === node.generation) {
          const seed = items.find(item => (item.full_id || item.id) === query.get('container'));
          if (seed) {
            setContainer(seed.name);
            setRepository(repositoryScope(seed.image)?.host || '');
          }
        }
      }
    }).catch(async cause => {
      if (controller.signal.aborted) return;
      setInventoryIssue(() => t(iMap.pipeline.inventoryUnavailable));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    });
  });

  function clearReview() {
    setConfirmedAt('');
    setReview(undefined);
    setDeciding(undefined);
    setResponse(undefined);
    setIssue('');
  }

  function assignHost(value: string) {
    setRepository(value);
    if (value.trim().toLowerCase() !== before?.repository?.split('/')[0]) setRegistryID('');
    clearReview();
  }

  async function lookupContainer(node: NodeIdentity, name: string) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]);
    const job = await submitNodeOperation<{ container?: Container; resource_observed_at?: string }>(node, { action: 'container.lookup', target: name }, signal);
    const result = await waitForOperation(node, job, signal);
    const id = result.result?.container?.full_id;
    const observedAt = result.result?.resource_observed_at;
    if (result.state !== 'succeeded' || result.result?.container?.name !== name ||
        !id || !/^[0-9a-f]{64}$/.test(id) || !observedAt || !Number.isFinite(Date.parse(observedAt))) {
      throw new Error(result.error || t(iMap.pipeline.containerConfirmationFailed));
    }
    return { id, observedAt };
  }

  async function save(next: EnvironmentDraft, decision?: BindingDecision) {
    if (saving()) return;
    setSaving(true);
    setIssue('');
    setResponse(undefined);
    setReview(undefined);
    try {
      const confirmRuntime = Boolean(confirmedAt());
      if (confirmRuntime && next.container && next.migration_container_id) {
        const current = await lookupContainer({ id: next.node, generation: next.generation }, next.container);
        if (current.id !== next.migration_container_id) {
          clearReview();
          throw new Error(t(iMap.pipeline.containerChangedDuringReview));
        }
      }
      const saved = await request<Environment>(before ? environmentAPI(before.target) : targetsAPI, {
        method: before ? 'PUT' : 'POST', body: before ? { before, next, decision, confirm_runtime: confirmRuntime } : next, signal: lifetime.signal,
      });
      if (!lifetime.signal.aborted) {
        props.changed(saved);
        props.go(environmentLink(saved), true);
      }
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError) {
        const data = cause.data as EnvironmentIssue | undefined;
        setResponse(data);
        if (data?.impact) setDeciding(next);
        if (cause.status === 401) await props.confirmSession();
      }
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (saving()) return;
    const values = new FormData(event.currentTarget);
    const node = props.nodes.find(candidate => candidate.id === values.get('node'));
    if (!node) return;
    const field = (name: string) => String(values.get(name) || '').trim();
    const mode = before?.kind || (field('kind') === 'compose' ? 'compose' : 'container');
    const base: EnvironmentDraft = { project: field('project'), target: field('target'), kind: mode, node: node.id, generation: node.generation };
    const name = field('container');
    const sameContainer = before?.node === node.id && before.generation === node.generation && before.container === name;
    clearReview();
    let confirmedID = sameContainer ? before?.migration_container_id : '';
    if (confirmContainer() && mode === 'container') {
      setSaving(true);
      try {
        const current = await lookupContainer(node, name);
        confirmedID = current.id;
        setConfirmedAt(current.observedAt);
      } catch (cause) {
        if (!lifetime.signal.aborted) {
          setIssue(() => describeError(cause));
          if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
        }
        return;
      } finally {
        if (!lifetime.signal.aborted) setSaving(false);
      }
    }
    if (lifetime.signal.aborted) return;
    const next: EnvironmentDraft = mode === 'compose' ? base : { ...base, container: name, repository: registryHost(field('repository')),
      ...(field('registry_id') ? { registry_id: field('registry_id') } : {}),
      ...(confirmedID ? { migration_container_id: confirmedID } : {}) };
    if (before && (confirmedAt() || before.assignment_mismatch || entries.some(([key]) => (before[key] || '') !== (next[key] || '')))) {
      setReview(next);
      return;
    }
    void save(next);
  };

  return <>
    <header class={styles.heading}>
      <div><h1>{before ? t(iMap.pipeline.editEnv) : t(iMap.pipeline.connectEnv)}</h1>
        <Show when={before}><p>{before!.project} / {before!.target}</p></Show>
      </div>
      <a href={back()} onClick={event => {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); props.go(back()); }
      }}>{t(iMap.common.back)}</a>
    </header>
    <section class="panel">
      <form class={styles.form} method="post" onSubmit={submit} onInput={clearReview}>
        <fieldset disabled={saving()}>
          <label>{t(iMap.pipeline.appId)}<input name="project" defaultValue={before?.project || query.get('project') || ''} readonly={!!before} required maxlength="128"
            pattern={identifier} list="pipeline-projects" /></label>
          <datalist id="pipeline-projects"><For each={projects()}>{id => <option value={id} />}</For></datalist>
          <label>{t(iMap.pipeline.envId)}<input name="target" defaultValue={before?.target || ''} readonly={!!before} required maxlength="128"
            pattern={identifier} placeholder="production" /></label>
          <label>{t(iMap.pipeline.deploymentKind)}<select name="kind" value={kind()} disabled={!!before}
            onChange={event => { setKind(event.currentTarget.value as EnvironmentDraft['kind']); clearReview(); }}>
            <option value="container">{t(iMap.pipeline.standalone)}</option><option value="compose">Compose</option>
          </select></label>
          <label>{t(iMap.pipeline.executor)}<select name="node" value={selectedNode()} required onChange={event => {
            setSelectedNode(event.currentTarget.value); setContainer(''); setConfirmContainer(false); clearReview();
          }}>
            <option value="">{t(iMap.pipeline.selectNode)}</option>
            <For each={props.nodes}>{node => <option value={node.id}>{node.display_name || node.id} · {formatMessage(iMap.pipeline.nodeGeneration, { generation: node.generation ?? '—' })}</option>}</For>
          </select></label>
          <Show when={!props.nodes.length}><p>{t(iMap.pipeline.noNodes)}<a href="/nodes">{t(iMap.pipeline.openNodes)}</a></p></Show>
          <Show when={kind() === 'container'} fallback={<p class="muted">{t(iMap.pipeline.composePlan)}</p>}>
            <label>{t(iMap.pipeline.containerName)}<input name="container" value={container()} required maxlength="128" pattern={containerIdentifier}
              list="pipeline-containers" onInput={event => { setContainer(event.currentTarget.value); setConfirmContainer(false); }} /></label>
            <datalist id="pipeline-containers"><For each={inventory()}>{item => <option value={item.name}>{item.image}</option>}</For></datalist>
            <Show when={before}>
              <label class="check-field">
                <input type="checkbox" checked={confirmContainer()} onChange={event => setConfirmContainer(event.currentTarget.checked)} />
                <span>{t(iMap.pipeline.confirmCurrentContainer)}</span>
              </label>
            </Show>
            <Show when={inventoryIssue()}><p class="muted">{inventoryIssue()}</p></Show>
            <label>{t(iMap.pipeline.repository)}<input name="repository" value={repository()} required maxlength="253"
              placeholder="registry.example.com:5000" onInput={event => assignHost(event.currentTarget.value)} /></label>
            <Show when={useImage()}>{image => <button type="button" onClick={() => assignHost(repositoryScope(image())?.host || '')}>
              {t(iMap.pipeline.useCurrentRepo)}
            </button>}</Show>
            <label>{t(iMap.pipeline.sharedCredential)}<select name="registry_id" value={registryID()} disabled={!registryReady()}
              onChange={event => { setRegistryID(event.currentTarget.value); clearReview(); }}>
              <option value="">{t(iMap.pipeline.matchImage)}</option>
              <Show when={before?.registry_id && !registryOptions().some(item => item.id === before.registry_id)}>
                <option value={before!.registry_id}>{t(iMap.pipeline.oldCredential)} · {before!.registry_id}</option>
              </Show>
              <For each={registryOptions()}>{item => <option value={item.id}>{item.name}{item.repository_prefix ? ' · ' + item.repository_prefix : ''}</option>}</For>
            </select></label>
            <Show when={registryIssue()}><p class="error" role="alert">{registryIssue()} <button type="button" onClick={() => void loadRegistries()}>{t(iMap.pipeline.retry)}</button></p></Show>
          </Show>
          <button class="primary" type="submit" disabled={!chosen() || kind() === 'container' && !!before && !registryReady()}>
            {before ? t(iMap.pipeline.checkAndSave) : t(iMap.pipeline.createTarget)}
          </button>
        </fieldset>
      </form>
      <Show when={review()}>{next => <div class={styles.review}>
        <h2>{t(iMap.pipeline.review)}</h2>
        <p>{t(iMap.pipeline.affectsFuture)}</p>
        <dl class={styles.facts}>
          <For each={entries.filter(([key]) => before && before[key] !== next()[key])}>{([key, title]) => <div>
            <dt>{t(title)}</dt><dd>{valueOf(before!, key)} → {valueOf(next(), key)}</dd>
          </div>}</For>
          <Show when={confirmedAt()}>{at => <div><dt>{t(iMap.pipeline.containerCheckedAt)}</dt>
            <dd><code>{next().migration_container_id}</code> · {new Date(at()).toLocaleString(undefined, { hour12: false })}</dd></div>}</Show>
          <Show when={before?.assignment_mismatch}><div><dt>{t(iMap.pipeline.dispatchNode)}</dt><dd>{before?.assigned_node || t(iMap.pipeline.unassigned)} → {next().node}</dd></div></Show>
        </dl>
        <div class={styles.actions}>
          <button type="button" onClick={clearReview}>{t(iMap.pipeline.continueEdit)}</button>
          <button type="button" class="primary" onClick={() => void save(next())}>{t(iMap.pipeline.confirmSave)}</button>
        </div>
      </div>}</Show>
      <Show when={deciding() && response()?.impact}>
        <BindingReview impact={response()!.impact!} busy={saving()} label={t(iMap.pipeline.resolveAndSave)}
          confirm={decision => { const next = deciding(); if (next) void save(next, decision); }} />
      </Show>
      <Show when={issue()}><Notice>{issue()}</Notice></Show>
      <Show when={existing()}>{path => <a href={path()}>{t(iMap.pipeline.openExisting)}</a>}</Show>
      <Show when={response()?.code === 'conflict' && before}><a href={back()}>{t(iMap.pipeline.reloadEnvironment)}</a></Show>
    </section>
  </>;
}
