import { createFeedback } from '../../i18n/feedback';
import { paths } from '../../app/routes';
import { PageHeader } from '../../ui/components/PageHeader';
import { t, formatMessage } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { Container } from '../inventory/container';
import type { Environment, NodeChoice } from '../pipelines/data';
import { repositoryScope, type Registry } from '../registries/registryScope';
import styles from './WebhookWorkspace.module.css';

const endpoint = '/api/v1/container-webhooks';
const webhooksPath = paths.webhooks;
type Hook = {
  id: string; container: string; node: string; generation: number; repository: string; registry_id?: string; registry_name?: string;
  project?: string; target?: string; instance_id?: string; environment_current?: boolean;
};
type Credential = { id: string; token: string };
const namePattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';

export function WebhookWorkspace(props: {
  create: boolean; localExecution: boolean;
  navigate: (event: MouseEvent, path: string) => void; go: (path: string) => void;
  confirmSession: () => Promise<void>;
}) {
  const initial = new URLSearchParams(location.search);
  const [hooks, setHooks] = createSignal<Hook[]>([]);
  const [query, setQuery] = createSignal('');
  const [nodes, setNodes] = createSignal<NodeChoice[]>([]);
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [selectedNode, setSelectedNode] = createSignal(initial.get('node') || '');
  const [container, setContainer] = createSignal(initial.get('container') || '');
  const [host, setHost] = createSignal(repositoryScope(initial.get('image') || '')?.host || '');
  const [registryID, setRegistryID] = createSignal('');
  const [binding, setBinding] = createSignal<Environment>();
  const [useBinding, setUseBinding] = createSignal('');
  const [names, setNames] = createSignal<Container[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [bindingIssue, setBindingIssue] = createFeedback();
  const [revokeError, setRevokeError] = createSignal('');
  const [notice, setNotice] = createFeedback();
  const [credential, setCredential] = createSignal<Credential>();
  const [revoking, setRevoking] = createSignal<Hook>();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let cancelLookup: AbortController | undefined;
  let cancelInventory: AbortController | undefined;
  let revokeDialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;
  let tokenField: HTMLInputElement | undefined;
  let urlField: HTMLInputElement | undefined;
  const choice = () => nodes().find(item => item.id === selectedNode());
  const matching = () => registries().filter(item => item.enabled && item.host === host().trim().toLowerCase());
  const scopedURL = (id: string) => new URL('/api/v1/webhooks/containers/' + encodeURIComponent(id), location.origin).href;
  const results = () => hooks().filter(item => [item.container, item.node, item.repository, item.target].some(value => value?.toLowerCase().includes(query().trim().toLowerCase())));

  async function report(cause: unknown, display = setIssue) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function refresh() {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const items = await readPages<Hook>(endpoint, lifetime.signal);
      if (!lifetime.signal.aborted) setHooks(items);
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onSettled(() => {
    void refresh();
    void Promise.all([readPages<NodeChoice>('/api/v1/agents', lifetime.signal), readPages<Registry>('/api/v1/registries', lifetime.signal)])
      .then(([agents, stores]) => {
        if (lifetime.signal.aborted) return;
        const local = { id: 'local', generation: 1, display_name: t('pipeline.localDocker') };
        const choices = props.localExecution ? [local, ...agents] : agents;
        setNodes(choices);
        setRegistries(stores);
        if (!choices.some(item => item.id === selectedNode())) setSelectedNode('');
      }).catch(cause => report(cause));
    window.addEventListener('beforeunload', event => {
      if (!credential()) return;
      event.preventDefault();
      event.returnValue = '';
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (credential() && !window.confirm(t('webhook.leaveToken'))) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  createEffect(() => [props.create, selectedNode(), nodes()] as const, ([create]) => {
    cancelInventory?.abort();
    setNames([]);
    const node = choice();
    if (!create || !node) return;
    const controller = new AbortController();
    cancelInventory = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    void request<{ generation: number; overview?: { containers?: Container[] } }>(
      '/api/v1/nodes/' + encodeURIComponent(node.id) + '/resources', { signal },
    ).then(result => {
      if (!signal.aborted && result.generation === node.generation) setNames((result.overview?.containers || []).filter(item => !item.compose_project));
    }).catch(cause => {
      if (!signal.aborted && cause instanceof APIError && cause.status === 401) void props.confirmSession();
    });
  });

  createEffect(() => [props.create, choice(), container()] as const, ([create, node, value]) => {
    cancelLookup?.abort();
    setUseBinding('');
    setBinding(undefined);
    setBindingIssue('');
    if (!create || !node || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value.trim())) return;
    const controller = new AbortController();
    cancelLookup = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ node: node.id, generation: String(node.generation), container: value.trim() });
      void request<Environment>('/api/v1/ci/container-target?' + params, { signal }).then(item => {
        if (signal.aborted) return;
        if (!item.assignment_mismatch && item.instance_id) setBinding(item);
        else setBindingIssue(() => t('webhook.bindingMismatch'));
      }).catch(cause => {
        if (signal.aborted) return;
        if (cause instanceof APIError && cause.status === 404) setBindingIssue(() => t('webhook.noEnvironment'));
        else void report(cause, setBindingIssue);
      });
    }, 250);
    return () => { window.clearTimeout(timer); controller.abort(); };
  });

  const createHook: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const node = choice();
    if (!node || saving()) return;
    const target = binding();
    const fields = new FormData(event.currentTarget);
    const selected = fields.get('instance_id');
    const useTarget = !!selected && target?.instance_id === selected;
    setSaving(true);
    setIssue('');
    setNotice('');
    try {
      const result = await request<Credential>(endpoint, {
        method: 'POST', signal: lifetime.signal,
        body: {
          node: node.id, generation: node.generation, container: container().trim(), repository: host().trim().toLowerCase(),
          ...(registryID() && matching().some(item => item.id === registryID()) ? { registry_id: registryID() } : {}),
          ...(useTarget && target ? { project: target.project, target: target.target, instance_id: target.instance_id } : {}),
        },
      });
      if (lifetime.signal.aborted) return;
      setCredential(result);
      queueMicrotask(() => tokenField?.focus());
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) {
        setIssue(() => t('webhook.conflict'));
      } else await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  async function copy(field?: HTMLInputElement) {
    if (!field) return;
    try {
      await navigator.clipboard.writeText(field.value);
      setNotice(() => t('pipeline.copied'));
    } catch {
      field.focus();
      field.select();
      setNotice(() => t('pipeline.copySelected'));
    }
  }

  async function revoke() {
    const hook = revoking();
    if (!hook || saving()) return;
    setSaving(true);
    setRevokeError('');
    try {
      await request(endpoint + '/' + encodeURIComponent(hook.id), { method: 'DELETE', signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      setHooks(old => old.filter(item => item.id !== hook.id));
      setNotice(() => t('webhook.revoked'));
      revokeDialog?.close();
    } catch (cause) {
      await report(cause, setRevokeError);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  return <>
    <PageHeader class={styles.heading} title={props.create ? t('webhook.createRelease') : t('webhook.management')}>
      <Show when={props.create} fallback={<a class="primary" href={webhooksPath + '/new'} onClick={event => props.navigate(event, webhooksPath + '/new')}>{t('webhook.newHook')}</a>}>
        <a href={webhooksPath} onClick={event => {
          props.navigate(event, webhooksPath);
          if (location.pathname === webhooksPath) { setCredential(undefined); void refresh(); }
        }}>{t('webhook.back')}</a>
      </Show>
    </PageHeader>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={props.create} fallback={<section class="panel">
      <label>{t('webhook.search')}<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
      <ul class={styles.list}><For each={results()} fallback={<li>{loading() ? t('webhook.loading') : t('webhook.noMatch')}</li>}>{hook => <li>
        <div><strong>{hook.container}</strong><small><code>{hook.id}</code></small><small>{hook.node} · {formatMessage('pipeline.nodeGeneration', { generation: hook.generation })}</small></div>
        <div><code>{hook.repository}</code><small>{hook.registry_name || t('webhook.automatic')}</small></div>
        <span>{hook.instance_id ? hook.project + ' / ' + hook.target + (hook.environment_current ? '' : " " + t('webhook.invalidBinding')) : t('webhook.noVolumeGrant')}</span>
        <button type="button" aria-label={t('webhook.revokePrefix') + " " + hook.container}
          onClick={event => { opener = event.currentTarget; setRevoking(hook); setRevokeError(''); revokeDialog?.showModal(); }}>{t('pipeline.revoke')}</button>
      </li>}</For></ul>
    </section>}>
      <section class="panel">
        <Show when={credential()} fallback={<form method="post" class={styles.form} onSubmit={createHook}>
          <label>{t('pipeline.node')}<select name="node" required value={selectedNode()} disabled={saving()} onChange={event => setSelectedNode(event.currentTarget.value)}>
            <option value="">{t('webhook.chooseNode')}</option>
            <For each={nodes()}>{item => <option value={item.id}>{item.display_name || item.id}</option>}</For>
          </select></label>
          <label>{t('pipeline.containerName')}<input name="container" value={container()} required maxlength="128" pattern={namePattern}
            list="hook-containers" onInput={event => setContainer(event.currentTarget.value)} /></label>
          <datalist id="hook-containers"><For each={names()}>{item => <option value={item.name}>{item.image}</option>}</For></datalist>
          <label>{t('webhook.volumeEnv')}<select name="instance_id" disabled={!binding() || saving()} value={useBinding()}
            onChange={event => setUseBinding(event.currentTarget.value)}>
            <option value="">{t('webhook.noBinding')}</option>
            <Show when={binding()}>{item => <option value={item().instance_id}>{item().project} / {item().target}</option>}</Show>
          </select></label>
          <Show when={bindingIssue()}><p class="muted">{bindingIssue()}</p></Show>
          <label>{t('pipeline.repository')}<input name="repository" required value={host()} maxlength="253" placeholder="registry.example.com:5000"
            onInput={event => { setHost(event.currentTarget.value); setRegistryID(''); }} /></label>
          <details><summary>{t('webhook.sharedCredential')}</summary>
            <label>{t('webhook.credential')}<select value={registryID()} disabled={!matching().length || saving()} onChange={event => setRegistryID(event.currentTarget.value)}>
              <option value="">{t('inventory.matchPath')}</option>
              <For each={matching()}>{item => <option value={item.id}>{item.name}{item.repository_prefix ? ' · ' + item.repository_prefix : ''}</option>}</For>
            </select></label>
          </details>
          <button type="submit" class="primary" disabled={!choice() || saving()}>{t('inventory.createHook')}</button>
        </form>}>{current =>
          <div class={styles.form}>
            <h2>{t('webhook.created')}</h2><p>{t('webhook.saveToken')}</p>
            <label>Webhook URL<input ref={urlField} readonly value={scopedURL(current().id)} /></label>
            <button type="button" onClick={() => void copy(urlField)}>{t('webhook.copyUrl')}</button>
            <label>{t('webhook.token')}<input ref={tokenField} readonly autocomplete="off" value={current().token} /></label>
            <button type="button" onClick={() => void copy(tokenField)}>{t('nodes.copyToken')}</button>
            <button type="button" class="primary" onClick={() => { setCredential(undefined); queueMicrotask(() => props.go(webhooksPath)); void refresh(); }}>{t('common.saved')}</button>
          </div>
        }</Show>
      </section>
    </Show>
    <dialog ref={revokeDialog} class={styles.dialog} aria-labelledby="revoke-webhook"
      onCancel={event => { if (saving()) event.preventDefault(); }} onClose={() => { setRevoking(undefined); opener?.focus(); }}>
      <h2 id="revoke-webhook">{t('webhook.revokePrefix')} {revoking()?.container}</h2>
      <p>{t('webhook.revokeEffect')}</p>
      <Show when={revokeError()}><Notice>{revokeError()}</Notice></Show>
      <div class={styles.actions}><button type="button" autofocus disabled={saving()} onClick={() => revokeDialog?.close()}>{t('common.cancel')}</button>
        <button type="button" class="primary" disabled={saving()} onClick={() => void revoke()}>{t('pipeline.confirmRevoke')}</button></div>
    </dialog>
  </>;
}
