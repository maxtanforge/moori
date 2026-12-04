import { For, Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { operationStates } from '../operations/nodeOperations';
import type { Container } from '../inventory/container';
import { WorkflowGuide } from './WorkflowGuide';
import { BindingReview } from './PipelineEditor';
import { environmentAPI, environmentLink, pipelinePath, saveGrant, type BindingDecision, type BindingImpact, type Environment, type EnvironmentIssue, type Token } from './data';
import styles from './PipelineEnvironment.module.css';

type Run = {
  id: string; kind: string; state: string; source: string; created_at: string;
  release?: string; commit?: string; image?: string; digest?: string;
  credential_id?: string; error?: string; images?: Record<string, string>; run_url?: string;
};
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function safeURL(value?: string) {
  if (!value) return '';
  try {
    const address = new URL(value);
    return address.protocol === 'https:' || address.protocol === 'http:' ? address.href : '';
  } catch {
    return '';
  }
}

function RunHistory(props: { endpoint: string; title: string; confirmSession: () => Promise<void> }) {
  const [runs, setRuns] = createSignal<Run[]>([]);
  const [next, setNext] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());

  async function load(after = '') {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const params = new URL(props.endpoint, location.origin);
      params.searchParams.set('after', after);
      const page = await request<{ items: Run[]; next?: string }>(params.pathname + params.search, { signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      setRuns(previous => after ? [...previous, ...page.items] : page.items);
      setNext(page.next || '');
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onMount(() => void load());
  return <div class={styles.history}>
    <div class={styles.heading}><h2>{props.title}</h2><button type="button" disabled={loading()} onClick={() => void load()}>刷新记录</button></div>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <For each={runs()} fallback={<p role="status">{loading() ? '正在读取记录…' : '暂无发布记录。'}</p>}>{item =>
      <details class={styles.run}>
        <summary>{item.release || item.image || item.id} · {operationStates[item.state as keyof typeof operationStates] || item.state} · {date.format(new Date(item.created_at))}</summary>
        <dl class={styles.facts}>
          <div><dt>任务标识</dt><dd><code>{item.id}</code></dd></div>
          <div><dt>来源</dt><dd>{item.source}</dd></div>
          <Show when={item.credential_id}><div><dt>令牌</dt><dd>{item.credential_id}</dd></div></Show>
          <Show when={item.digest}><div><dt>摘要</dt><dd><code>{item.digest}</code></dd></div></Show>
          <Show when={item.commit}><div><dt>提交</dt><dd><code>{item.commit}</code></dd></div></Show>
          <For each={Object.entries(item.images || {})}>{([service, image]) => <div><dt>{service}</dt><dd><code>{image}</code></dd></div>}</For>
        </dl>
        <Show when={item.error}><p class="error">{item.error}</p></Show>
        <Show when={safeURL(item.run_url)}>{url => <a href={url()} target="_blank" rel="noopener noreferrer">查看流水线运行</a>}</Show>
      </details>
    }</For>
    <Show when={next()}><button type="button" disabled={loading()} onClick={() => void load(next())}>加载更多记录</button></Show>
  </div>;
}

export function PipelineEnvironment(props: {
  target: Environment; tokens: Token[];
  confirmSession: () => Promise<void>; go: (path: string, replace?: boolean) => void;
  navigate: (event: MouseEvent, path: string) => void; refreshed: () => Promise<void>; removed: () => void;
}) {
  const [removing, setRemoving] = createSignal(false);
  const [authorizing, setAuthorizing] = createSignal(false);
  const [showGrant, setShowGrant] = createSignal(false);
  const [token, setToken] = createSignal('');
  const [permission, setPermission] = createSignal('deploy');
  const [impact, setImpact] = createSignal<BindingImpact>();
  const [issue, setIssue] = createSignal('');
  const [deleteError, setDeleteError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [containerRuns, setContainerRuns] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const activeTokens = () => props.tokens.filter(item => !item.revoked && Date.parse(item.expires_at) > Date.now());
  const editPath = () => environmentLink(props.target) + '/edit';
  const path = () => environmentAPI(props.target.target);
  const standalone = () => props.target.kind === 'container';
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;

  async function failure(cause: unknown, display: (text: string) => void) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function remove(decision?: BindingDecision) {
    if (removing()) return;
    setRemoving(true);
    setDeleteError('');
    try {
      await request(path(), { method: 'DELETE', body: { before: props.target, decision }, signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      dialog?.close();
      props.removed();
    } catch (cause) {
      if (cause instanceof APIError && !lifetime.signal.aborted) {
        const data = cause.data as EnvironmentIssue | undefined;
        if (data?.impact) setImpact(data.impact);
      }
      await failure(cause, setDeleteError);
    } finally {
      if (!lifetime.signal.aborted) setRemoving(false);
    }
  }

  function selectToken(id: string) {
    setToken(id);
    const grant = activeTokens().find(item => item.id === id)?.grants?.find(item => item.instance_id === props.target.instance_id);
    setPermission(grant ? grant.allow_publish ? 'publish' : 'deploy' : 'deploy');
  }

  const authorize: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const id = token();
    if (authorizing() || !activeTokens().some(item => item.id === id)) return;
    setAuthorizing(true);
    setIssue('');
    setNotice('');
    try {
      await saveGrant(id, props.target, permission());
      if (lifetime.signal.aborted) return;
      setShowGrant(false);
      setNotice('环境授权已保存。');
      await props.refreshed();
    } catch (cause) {
      await failure(cause, setIssue);
    } finally {
      if (!lifetime.signal.aborted) setAuthorizing(false);
    }
  };

  async function viewLogs() {
    const target = props.target;
    setIssue('');
    try {
      const snapshot = await request<{ stale?: boolean; generation: number; overview?: { available: boolean; containers?: Container[] } }>(
        '/api/v1/nodes/' + encodeURIComponent(target.node) + '/resources', { signal: lifetime.signal },
      );
      if (lifetime.signal.aborted) return;
      const item = snapshot.overview?.containers?.find(container => container.name === target.container && !container.compose_project);
      if (snapshot.stale || snapshot.generation !== target.generation || !snapshot.overview?.available || !item?.full_id || !/^[a-f0-9]{64}$/.test(item.full_id)) {
        setIssue('当前节点未报告此环境的容器。请刷新节点资源后重试。');
        return;
      }
      props.go('/ui/nodes/' + encodeURIComponent(target.node) + '/containers/' + item.full_id + '/logs');
    } catch (cause) {
      await failure(cause, setIssue);
    }
  }

  return <>
    <header class={styles.heading}>
      <div><a href={pipelinePath} onClick={event => props.navigate(event, pipelinePath)}>返回部署环境</a>
        <h1>{props.target.project} / {props.target.target}</h1></div>
      <div class={styles.actions}>
        <Show when={!props.target.declaration_source}><a href={editPath()} onClick={event => props.navigate(event, editPath())}>编辑部署环境</a></Show>
        <button type="button" onClick={event => {
          opener = event.currentTarget; setImpact(undefined); setDeleteError(''); dialog?.showModal();
        }}>删除接入</button>
      </div>
    </header>
    <section class="panel">
      <h2>执行绑定</h2>
      <dl class={styles.facts}>
        <div><dt>部署方式</dt><dd>{standalone() ? '独立容器' : 'Compose'}</dd></div>
        <div><dt>执行节点</dt><dd>{props.target.node || '未绑定'} · 第 {props.target.generation} 代</dd></div>
        <Show when={props.target.assignment_mismatch}><div><dt>实际派发</dt><dd>{props.target.assigned_node || '未分配'} · 第 {props.target.assigned_generation} 代</dd></div></Show>
        <Show when={props.target.declaration_source}><div><dt>声明来源</dt><dd>{props.target.declaration_source}</dd></div></Show>
        <Show when={props.target.revision}><div><dt>修订</dt><dd>{props.target.revision}</dd></div></Show>
        <Show when={standalone()}>
          <div><dt>容器</dt><dd>{props.target.container}</dd></div>
          <div><dt>镜像仓库主机</dt><dd>{props.target.repository}</dd></div>
          <div><dt>仓库凭证</dt><dd>{props.target.registry_id || '自动匹配'}</dd></div>
        </Show>
      </dl>
    </section>
    <section class="panel">
      <div class={styles.heading}>
        <h2>流水线令牌</h2>
        <div class={styles.actions}>
          <a href={pipelinePath + '/tokens'} onClick={event => props.navigate(event, pipelinePath + '/tokens')}>管理令牌</a>
          <button type="button" disabled={!activeTokens().length}
            onClick={() => { setShowGrant(!showGrant()); selectToken(''); }}>授权已有令牌</button>
        </div>
      </div>
      <ul><For each={activeTokens().filter(item => item.grants?.some(grant => grant.instance_id === props.target.instance_id))}
        fallback={<li>此环境尚无可用令牌。</li>}>{item =>
        <li><code>{item.id}</code> · {item.grants?.find(grant => grant.instance_id === props.target.instance_id)?.allow_publish ? '发布并部署' : '部署'}</li>
      }</For></ul>
      <Show when={showGrant()}>
        <form class={styles.form} method="post" onSubmit={authorize}>
          <label>令牌<select name="token" required value={token()} onChange={event => selectToken(event.currentTarget.value)}>
            <option value="">选择流水线令牌</option><For each={activeTokens()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select></label>
          <label>权限<select name="permission" value={permission()} onChange={event => setPermission(event.currentTarget.value)}>
            <option value="deploy">部署</option><Show when={!standalone()}><option value="publish">发布并部署</option></Show><option value="none">撤销授权</option>
          </select></label>
          <button type="submit" class="primary" disabled={authorizing()}>保存授权</button>
        </form>
      </Show>
      <Show when={notice()}><p role="status">{notice()}</p></Show>
    </section>
    <section class="panel">
      <WorkflowGuide target={props.target} />
    </section>
    <section class="panel">
      <Show when={standalone()}><div class={styles.actions}>
        <button type="button" onClick={() => void viewLogs()}>当前容器日志</button>
        <button type="button" onClick={() => setContainerRuns(!containerRuns())}>当前容器操作记录</button>
      </div></Show>
      <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
      <RunHistory endpoint={path() + '/runs'} title="本环境发布记录" confirmSession={props.confirmSession} />
      <Show when={containerRuns() && props.target.container}>
        <RunHistory endpoint={'/api/v1/nodes/' + encodeURIComponent(props.target.node) + '/container-deployment-runs/' +
          encodeURIComponent(props.target.container!) + '?generation=' + props.target.generation}
          title="容器操作记录" confirmSession={props.confirmSession} />
      </Show>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="delete-environment"
      onCancel={event => { if (removing()) event.preventDefault(); }}
      onClose={() => opener?.focus()}>
      <h2 id="delete-environment">删除接入 · {props.target.project} / {props.target.target}</h2>
      <p>此环境的版本、发布记录、模板、密钥配置与授权将永久删除。关联令牌和节点上的 Docker 资源保留。</p>
      <Show when={deleteError()}><p role="alert" class="error">{deleteError()}</p></Show>
      <Show when={impact()} fallback={<button type="button" class={styles.danger} disabled={removing()} onClick={() => void remove()}>确认删除接入</button>}>
        {current => <BindingReview impact={current()} busy={removing()} label="确认处理并删除接入" confirm={decision => void remove(decision)} />}
      </Show>
      <button type="button" autofocus disabled={removing()} onClick={() => dialog?.close()}>取消</button>
    </dialog>
  </>;
}
