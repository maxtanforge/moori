import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { Container } from '../inventory/container';
import { repositoryScope, type Registry } from '../registries/registryScope';
import { environmentAPI, environmentLink, pipelinePath, targetsAPI, type BindingDecision, type BindingImpact,
  type Environment, type EnvironmentDraft, type EnvironmentIssue, type NodeChoice } from './data';
import styles from './PipelineEnvironment.module.css';

const identifier = '[A-Za-z0-9_.:\\-]+';
const containerIdentifier = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const entries = [
  ['node', '执行节点'], ['generation', '节点代次'], ['container', '容器'],
  ['repository', '镜像仓库主机'], ['registry_id', '仓库凭证'],
] as const;
const registryHost = (value: string) => {
  const host = value.trim().toLowerCase();
  return ['index.docker.io', 'registry-1.docker.io'].includes(host) ? 'docker.io' : host;
};
const valueOf = (draft: EnvironmentDraft, key: typeof entries[number][0]) =>
  draft[key] || (key === 'registry_id' ? '自动匹配' : '—');

export function BindingReview(props: {
  impact: BindingImpact; busy: boolean; confirm: (decision: BindingDecision) => void; label: string;
}) {
  const [issue, setIssue] = createSignal('');
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const hooks = props.impact.hooks || [];
    const checked = props.impact.uncertain || [];
    const note = String(data.get('note') || '').trim();
    if (checked.length && !note) {
      setIssue('请填写现场核对结果。');
      return;
    }
    props.confirm({ hooks: Object.fromEntries(hooks.map(id => [id, String(data.get('hook-' + id))])), checked, note });
  };

  return <form class={styles.form} onSubmit={submit} method="post">
    <h2>处理绑定影响</h2>
    <For each={props.impact.hooks}>{id => <label>Webhook {id}<select name={'hook-' + id} required disabled={props.busy}>
      <option value="">选择处理方式</option><option value="keep">保留在原容器</option><option value="revoke">停用 Webhook</option>
    </select></label>}</For>
    <Show when={props.impact.uncertain?.length}>
      <p>请到原执行节点核对下列任务的镜像与日志。</p>
      <For each={props.impact.uncertain}>{id => <label class={styles.check}>
        <input type="checkbox" required disabled={props.busy} /> 已核对任务 {id}
      </label>}</For>
      <label>现场核对结果<textarea name="note" required maxlength="512" disabled={props.busy} /></label>
    </Show>
    <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
    <button class="primary" type="submit" disabled={props.busy}>{props.label}</button>
  </form>;
}

export function PipelineEditor(props: {
  before?: Environment; environments: Environment[]; nodes: NodeChoice[];
  confirmSession: () => Promise<void>; go: (path: string, replace?: boolean) => void; changed: (saved: Environment) => void;
}) {
  const before = props.before;
  const query = new URLSearchParams(location.search);
  const seedNode = props.nodes.find(node => node.id === query.get('node') && node.generation === Number(query.get('generation')));
  const [kind, setKind] = createSignal<EnvironmentDraft['kind']>(before?.kind || 'container');
  const [selectedNode, setSelectedNode] = createSignal(before?.node || seedNode?.id || (props.nodes.length === 1 ? props.nodes[0].id : ''));
  const [container, setContainer] = createSignal(before?.container || '');
  const [repository, setRepository] = createSignal(before?.repository?.split('/')[0] || '');
  const [registryID, setRegistryID] = createSignal(before?.registry_id || '');
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [registryReady, setRegistryReady] = createSignal(false);
  const [registryIssue, setRegistryIssue] = createSignal('');
  const [inventory, setInventory] = createSignal<Container[]>([]);
  const [inventoryIssue, setInventoryIssue] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [response, setResponse] = createSignal<EnvironmentIssue>();
  const [review, setReview] = createSignal<EnvironmentDraft>();
  const [deciding, setDeciding] = createSignal<EnvironmentDraft>();
  const lifetime = new AbortController();
  let inventoryRead: AbortController | undefined;
  onCleanup(() => { lifetime.abort(); inventoryRead?.abort(); });
  const chosen = () => props.nodes.find(node => node.id === selectedNode());
  const projects = createMemo(() => [...new Set(props.environments.map(item => item.project))].sort());
  const useImage = () => inventory().find(item => item.name === container())?.image;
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
      setRegistryIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    }
  }
  void loadRegistries();

  createEffect(() => {
    const node = chosen();
    const standalone = kind() === 'container';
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
      setInventoryIssue('节点容器列表暂不可用，可手动填写容器名称。');
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    });
  });

  function clearReview() {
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

  async function save(next: EnvironmentDraft, decision?: BindingDecision) {
    if (saving()) return;
    setSaving(true);
    setIssue('');
    setResponse(undefined);
    setReview(undefined);
    try {
      const saved = await request<Environment>(before ? environmentAPI(before.target) : targetsAPI, {
        method: before ? 'PUT' : 'POST', body: before ? { before, next, decision } : next, signal: lifetime.signal,
      });
      if (!lifetime.signal.aborted) {
        props.changed(saved);
        props.go(environmentLink(saved), true);
      }
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(cause));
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

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    if (saving()) return;
    const node = chosen();
    if (!node) return;
    const values = new FormData(event.currentTarget);
    const field = (name: string) => String(values.get(name) || '').trim();
    const base = { project: field('project'), target: field('target'), kind: kind(), node: node.id, generation: node.generation };
    const next: EnvironmentDraft = kind() === 'compose' ? base : { ...base, container: container().trim(), repository: registryHost(repository()),
      ...(registryID() ? { registry_id: registryID() } : {}) };
    clearReview();
    if (before && (before.assignment_mismatch || entries.some(([key]) => (before[key] || '') !== (next[key] || '')))) {
      setReview(next);
      return;
    }
    void save(next);
  };

  return <>
    <header class={styles.heading}>
      <div><h1>{before ? '编辑部署环境' : '接入部署环境'}</h1>
        <Show when={before}><p>{before!.project} / {before!.target}</p></Show>
      </div>
      <a href={back()} onClick={event => {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) { event.preventDefault(); props.go(back()); }
      }}>返回</a>
    </header>
    <section class="panel">
      <form class={styles.form} method="post" onSubmit={submit} onInput={clearReview}>
        <fieldset disabled={saving()}>
          <label>应用标识<input name="project" value={before?.project || query.get('project') || ''} readonly={!!before} required maxlength="128"
            pattern={identifier} list="pipeline-projects" /></label>
          <datalist id="pipeline-projects"><For each={projects()}>{id => <option value={id} />}</For></datalist>
          <label>环境标识<input name="target" value={before?.target || ''} readonly={!!before} required maxlength="128"
            pattern={identifier} placeholder="production" /></label>
          <label>部署方式<select name="kind" value={kind()} disabled={!!before}
            onChange={event => { setKind(event.currentTarget.value as EnvironmentDraft['kind']); clearReview(); }}>
            <option value="container">独立容器</option><option value="compose">Compose</option>
          </select></label>
          <label>执行节点<select name="node" value={selectedNode()} required onChange={event => {
            setSelectedNode(event.currentTarget.value); setContainer(''); clearReview();
          }}>
            <option value="">选择节点</option>
            <For each={props.nodes}>{node => <option value={node.id}>{node.display_name || node.id} · 第 {node.generation} 代</option>}</For>
          </select></label>
          <Show when={!props.nodes.length}><p>当前没有可绑定的节点。<a href="/ui/nodes">前往 Docker 节点</a></p></Show>
          <Show when={kind() === 'container'} fallback={<p class="muted">流水线提交 Git 中的 Compose 定义和镜像摘要，由 Moori 创建受管项目。</p>}>
            <label>容器名称<input name="container" value={container()} required maxlength="128" pattern={containerIdentifier}
              list="pipeline-containers" onInput={event => setContainer(event.currentTarget.value)} /></label>
            <datalist id="pipeline-containers"><For each={inventory()}>{item => <option value={item.name}>{item.image}</option>}</For></datalist>
            <Show when={inventoryIssue()}><p class="muted">{inventoryIssue()}</p></Show>
            <label>允许的镜像仓库主机<input name="repository" value={repository()} required maxlength="253"
              placeholder="registry.example.com:5000" onInput={event => assignHost(event.currentTarget.value)} /></label>
            <Show when={useImage()}>{image => <button type="button" onClick={() => assignHost(repositoryScope(image())?.host || '')}>
              采用当前镜像仓库
            </button>}</Show>
            <label>共享仓库凭证<select name="registry_id" value={registryID()} disabled={!registryReady()}
              onChange={event => { setRegistryID(event.currentTarget.value); clearReview(); }}>
              <option value="">发布时按镜像路径匹配</option>
              <Show when={before?.registry_id && !registryOptions().some(item => item.id === before.registry_id)}>
                <option value={before!.registry_id}>原凭证暂不可用 · {before!.registry_id}</option>
              </Show>
              <For each={registryOptions()}>{item => <option value={item.id}>{item.name}{item.repository_prefix ? ' · ' + item.repository_prefix : ''}</option>}</For>
            </select></label>
            <Show when={registryIssue()}><p class="error" role="alert">{registryIssue()} <button type="button" onClick={() => void loadRegistries()}>重试</button></p></Show>
          </Show>
          <button class="primary" type="submit" disabled={!chosen() || kind() === 'container' && !!before && !registryReady()}>
            {before ? '检查并保存' : '创建部署环境'}
          </button>
        </fieldset>
      </form>
      <Show when={review()}>{next => <div class={styles.review}>
        <h2>核对绑定变更</h2>
        <p>已有授权令牌的后续发布将使用新绑定。</p>
        <dl class={styles.facts}>
          <For each={entries.filter(([key]) => before && before[key] !== next()[key])}>{([key, title]) => <div>
            <dt>{title}</dt><dd>{valueOf(before!, key)} → {valueOf(next(), key)}</dd>
          </div>}</For>
          <Show when={before?.assignment_mismatch}><div><dt>实际派发节点</dt><dd>{before?.assigned_node || '未分配'} → {next().node}</dd></div></Show>
        </dl>
        <div class={styles.actions}>
          <button type="button" onClick={clearReview}>继续编辑</button>
          <button type="button" class="primary" onClick={() => void save(next())}>确认保存</button>
        </div>
      </div>}</Show>
      <Show when={deciding() && response()?.impact}>
        <BindingReview impact={response()!.impact!} busy={saving()} label="确认处理并保存"
          confirm={decision => { const next = deciding(); if (next) void save(next, decision); }} />
      </Show>
      <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
      <Show when={existing()}>{path => <a href={path()}>打开已有部署环境</a>}</Show>
      <Show when={response()?.code === 'conflict' && before}><a href={back()}>重新读取环境</a></Show>
    </section>
  </>;
}
