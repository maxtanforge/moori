import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { Container } from '../inventory/container';
import type { Environment, NodeChoice } from '../pipelines/data';
import { repositoryScope, type Registry } from '../registries/registryScope';
import styles from './WebhookWorkspace.module.css';

const endpoint = '/api/v1/container-webhooks';
export const webhooksPath = '/ui/webhooks';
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
  const [issue, setIssue] = createSignal('');
  const [bindingIssue, setBindingIssue] = createSignal('');
  const [revokeError, setRevokeError] = createSignal('');
  const [notice, setNotice] = createSignal('');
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

  onMount(() => {
    void refresh();
    void Promise.all([readPages<NodeChoice>('/api/v1/agents', lifetime.signal), readPages<Registry>('/api/v1/registries', lifetime.signal)])
      .then(([agents, stores]) => {
        if (lifetime.signal.aborted) return;
        const local = { id: 'local', generation: 1, display_name: '本机 Docker' };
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
      if (credential() && !window.confirm('离开后将无法再次查看 Webhook 令牌。继续离开？')) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  createEffect(on(() => [props.create, selectedNode(), nodes()] as const, ([create]) => {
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
  }));

  createEffect(on(() => [props.create, choice(), container()] as const, ([create, node, value]) => {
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
        else setBindingIssue('部署环境与当前节点绑定不一致。');
      }).catch(cause => {
        if (signal.aborted) return;
        if (cause instanceof APIError && cause.status === 404) setBindingIssue('当前节点和容器尚未登记部署环境。');
        else void report(cause, setBindingIssue);
      });
    }, 250);
    onCleanup(() => window.clearTimeout(timer));
  }));

  const createHook: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const node = choice();
    if (!node || saving()) return;
    const target = binding();
    const useTarget = !!useBinding() && target?.instance_id === useBinding();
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
      tokenField?.focus();
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) {
        setIssue('绑定有冲突。请核对当前节点、部署环境和此容器的已有 Webhook。');
      } else await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  async function copy(field?: HTMLInputElement) {
    if (!field) return;
    try {
      await navigator.clipboard.writeText(field.value);
      setNotice('已复制。');
    } catch {
      field.focus();
      field.select();
      setNotice('已选中内容，请使用复制快捷键。');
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
      setNotice('Webhook 已撤销。');
      revokeDialog?.close();
    } catch (cause) {
      await report(cause, setRevokeError);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  return <>
    <header class={styles.heading}>
      <h1>{props.create ? '新建容器发布 Webhook' : 'Webhook 管理'}</h1>
      <Show when={props.create} fallback={<a class="primary" href={webhooksPath + '/new'} onClick={event => props.navigate(event, webhooksPath + '/new')}>新建 Webhook</a>}>
        <a href={webhooksPath} onClick={event => {
          props.navigate(event, webhooksPath);
          if (location.pathname === webhooksPath) { setCredential(undefined); void refresh(); }
        }}>返回 Webhook 列表</a>
      </Show>
    </header>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={props.create} fallback={<section class="panel">
      <label>搜索 Webhook<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
      <ul class={styles.list}><For each={results()} fallback={<li>{loading() ? '正在读取 Webhook…' : '没有匹配的 Webhook。'}</li>}>{hook => <li>
        <div><strong>{hook.container}</strong><small><code>{hook.id}</code></small><small>{hook.node} · 第 {hook.generation} 代</small></div>
        <div><code>{hook.repository}</code><small>{hook.registry_name || '自动匹配仓库凭证'}</small></div>
        <span>{hook.instance_id ? hook.project + ' / ' + hook.target + (hook.environment_current ? '' : ' · 绑定已失效') : '无环境卷授权'}</span>
        <button type="button" aria-label={'撤销 Webhook · ' + hook.container}
          onClick={event => { opener = event.currentTarget; setRevoking(hook); setRevokeError(''); revokeDialog?.showModal(); }}>撤销</button>
      </li>}</For></ul>
    </section>}>
      <section class="panel">
        <Show when={credential()} fallback={<form method="post" class={styles.form} onSubmit={createHook}>
          <label>节点<select name="node" required value={selectedNode()} disabled={saving()} onChange={event => setSelectedNode(event.currentTarget.value)}>
            <option value="">请选择节点</option>
            <For each={nodes()}>{item => <option value={item.id}>{item.display_name || item.id}</option>}</For>
          </select></label>
          <label>容器名称<input name="container" value={container()} required maxlength="128" pattern={namePattern}
            list="hook-containers" onInput={event => setContainer(event.currentTarget.value)} /></label>
          <datalist id="hook-containers"><For each={names()}>{item => <option value={item.name}>{item.image}</option>}</For></datalist>
          <label>卷授权环境<select name="instance_id" disabled={!binding() || saving()} value={useBinding()}
            onChange={event => setUseBinding(event.currentTarget.value)}>
            <option value="">不绑定环境卷权限</option>
            <Show when={binding()}>{item => <option value={item().instance_id}>{item().project} / {item().target}</option>}</Show>
          </select></label>
          <Show when={bindingIssue()}><p class="muted">{bindingIssue()}</p></Show>
          <label>允许的镜像仓库主机<input name="repository" required value={host()} maxlength="253" placeholder="registry.example.com:5000"
            onInput={event => { setHost(event.currentTarget.value); setRegistryID(''); }} /></label>
          <details><summary>共享仓库凭证（可选）</summary>
            <label>凭证<select value={registryID()} disabled={!matching().length || saving()} onChange={event => setRegistryID(event.currentTarget.value)}>
              <option value="">按镜像路径匹配</option>
              <For each={matching()}>{item => <option value={item.id}>{item.name}{item.repository_prefix ? ' · ' + item.repository_prefix : ''}</option>}</For>
            </select></label>
          </details>
          <button type="submit" class="primary" disabled={!choice() || saving()}>创建 Webhook</button>
        </form>}>{current =>
          <div class={styles.form}>
            <h2>Webhook 已创建</h2><p>请保存 URL 和令牌。令牌只显示一次。</p>
            <label>Webhook URL<input ref={urlField} readonly value={scopedURL(current().id)} /></label>
            <button type="button" onClick={() => void copy(urlField)}>复制 URL</button>
            <label>Webhook 令牌<input ref={tokenField} readonly autocomplete="off" value={current().token} /></label>
            <button type="button" onClick={() => void copy(tokenField)}>复制令牌</button>
            <button type="button" class="primary" onClick={() => { setCredential(undefined); props.go(webhooksPath); void refresh(); }}>已保存</button>
          </div>
        }</Show>
      </section>
    </Show>
    <dialog ref={revokeDialog} class={styles.dialog} aria-labelledby="revoke-webhook"
      onCancel={event => { if (saving()) event.preventDefault(); }} onClose={() => { setRevoking(undefined); opener?.focus(); }}>
      <h2 id="revoke-webhook">撤销 Webhook · {revoking()?.container}</h2>
      <p>撤销后 URL 和令牌失效，排队中的发布将取消。已经开始的发布可能继续运行。</p>
      <Show when={revokeError()}><p role="alert" class="error">{revokeError()}</p></Show>
      <div class={styles.actions}><button type="button" autofocus disabled={saving()} onClick={() => revokeDialog?.close()}>取消</button>
        <button type="button" class="primary" disabled={saving()} onClick={() => void revoke()}>确认撤销</button></div>
    </dialog>
  </>;
}
