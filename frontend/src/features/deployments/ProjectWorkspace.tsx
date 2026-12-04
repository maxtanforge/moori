import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { NodeChoice } from '../pipelines/data';
import { ManagedComposeEditor } from '../compose/ManagedComposeEditor';
import { DeploymentDetails } from './DeploymentDetails';
import { ProjectAccess } from './ProjectAccess';
import { canAdminister, canOperate, deploymentLabel, projectAPI, projectLink, requestKey,
  roleLabel, type CatalogItem, type Project, type ProjectRoute } from './project';
import styles from './Projects.module.css';

const identifier = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
type Navigate = (event: MouseEvent, path: string) => void;
type Shared = { navigate: Navigate; go: (path: string) => void; confirmSession: () => Promise<void> };

export function ProjectWorkspace(props: Shared & {
  route?: ProjectRoute; platformAdmin: boolean; localExecution: boolean;
}) {
  const [projects, setProjects] = createSignal<Project[]>([]);
  const [agents, setAgents] = createSignal<NodeChoice[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [create, setCreate] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [createError, setCreateError] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const selected = () => props.route ? projects().find(item => item.id === props.route?.project) : projects()[0];
  const nodes = () => props.localExecution ? [{ id: 'local', generation: 1, display_name: '本机 Docker' }, ...agents()] : agents();

  async function refresh() {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      setProjects(await readPages<Project>('/api/v1/projects', lifetime.signal));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onMount(() => void refresh());

  async function openCreate() {
    setCreate(!create());
    setCreateError('');
    if (!create()) return;
    try {
      setAgents(await readPages<NodeChoice>('/api/v1/agents', lifetime.signal));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setCreateError(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    }
  }

  const addTarget: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (saving()) return;
    const fields = new FormData(event.currentTarget);
    const node = nodes().find(item => item.id === fields.get('node'));
    if (!node) return;
    const project = String(fields.get('project') || '').trim();
    const target = String(fields.get('target') || '').trim();
    setSaving(true);
    setCreateError('');
    try {
      await request('/api/v1/targets', {
        method: 'POST', body: { project, target, ...(node.id === 'local' ? { local: true } : { agent: node.id, generation: node.generation }) },
        signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      setCreate(false);
      await refresh();
      props.go(projectLink(project));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setCreateError(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <>
    <header class={styles.heading}>
      <div><h1>项目部署</h1></div>
      <div class={styles.actions}>
        <button type="button" onClick={() => void refresh()} disabled={loading()}>刷新项目</button>
        <Show when={props.platformAdmin}><button type="button" class="primary" aria-expanded={create()}
          onClick={() => void openCreate()}>创建部署目标</button></Show>
      </div>
    </header>
    <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
    <Show when={create()}>
      <section class="panel">
        <h2>创建部署目标</h2>
        <form class={styles.form} method="post" onSubmit={addTarget}>
          <label>项目标识<input name="project" required value={selected()?.id || ''} maxlength="128" pattern={identifier} /></label>
          <label>目标标识<input name="target" required maxlength="128" pattern={identifier} /></label>
          <label>执行节点<select name="node" required>
            <option value="">选择节点</option><For each={nodes()}>{item => <option value={item.id}>{item.display_name || item.id}</option>}</For>
          </select></label>
          <Show when={!nodes().length}><p>当前没有可绑定的节点。<a href="/ui/nodes">前往 Docker 节点</a></p></Show>
          <Show when={createError()}><p class="error" role="alert">{createError()}</p></Show>
          <button class="primary" type="submit" disabled={saving() || !nodes().length}>创建目标</button>
        </form>
      </section>
    </Show>
    <Show when={projects().length} fallback={<p role="status">{loading() ? '正在读取项目…' : props.platformAdmin ?
      '创建部署目标即可添加项目。' : '当前没有可访问的项目，请联系管理员授予权限。'}</p>}>
      <section class={'panel ' + styles.group}>
        <div class={styles.actions}>
          <label>项目<select value={selected()?.id || ''} onChange={event => props.go(projectLink(event.currentTarget.value))}>
            <Show when={!selected()}><option value="">选择项目</option></Show>
            <For each={projects()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select></label>
          <Show when={selected()}>{item => <p>{roleLabel[item().role]}</p>}</Show>
        </div>
      </section>
      <Show when={selected()} fallback={<p>当前没有访问此项目的权限，或项目已不存在。</p>}>{item =>
        <Show when={item().id} keyed>{id => <ProjectRecords project={{ ...item(), id }} deployment={props.route?.deployment} logs={props.route?.logs} maintenance={props.route?.maintenance}
          go={props.go} navigate={props.navigate} confirmSession={props.confirmSession} />}</Show>
      }</Show>
    </Show>
  </>;
}

function ProjectRecords(props: Shared & { project: Project; deployment?: string; logs?: boolean; maintenance?: ProjectRoute['maintenance'] }) {
  const [targets, setTargets] = createSignal<CatalogItem[]>([]);
  const [releases, setReleases] = createSignal<CatalogItem[]>([]);
  const [deployments, setDeployments] = createSignal<CatalogItem[]>([]);
  const [next, setNext] = createSignal('');
  const [target, setTarget] = createSignal('');
  const [release, setRelease] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [readingRelease, setReadingRelease] = createSignal(false);
  const [submitting, setSubmitting] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [deployError, setDeployError] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const endpoint = () => projectAPI(props.project.id);
  let releaseRead: AbortController | undefined;
  let delivery: { signature: string; key: string } | undefined;

  async function report(cause: unknown, display: (message: string) => void) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function load(after = '') {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const page = await request<{ items: CatalogItem[]; next?: string }>(
        endpoint() + '/deployments?after=' + encodeURIComponent(after), { signal: lifetime.signal },
      );
      if (lifetime.signal.aborted) return;
      setDeployments(old => after ? [...old, ...page.items] : page.items);
      setNext(page.next || '');
    } catch (cause) {
      await report(cause, setIssue);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onMount(() => {
    void load();
    if (!canOperate(props.project)) return;
    void readPages<CatalogItem>(endpoint() + '/targets', lifetime.signal).then(items => {
      if (lifetime.signal.aborted) return;
      const available = items.filter(item => item.state !== 'container');
      setTargets(available);
      setTarget(available[0]?.id || '');
    }).catch(cause => report(cause, setDeployError));
  });

  createEffect(on(target, selected => {
    releaseRead?.abort();
    setReleases([]);
    setRelease('');
    setReadingRelease(false);
    if (!selected) return;
    const controller = new AbortController();
    releaseRead = controller;
    setReadingRelease(true);
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    void readPages<CatalogItem>(endpoint() + '/targets/' + encodeURIComponent(selected) + '/releases', signal).then(items => {
      if (signal.aborted) return;
      const visible = items.filter(item => !item.id.startsWith('console-template-'));
      setReleases(visible);
      setRelease(visible[0]?.id || '');
    }).catch(cause => {
      if (!signal.aborted) void report(cause, setDeployError);
    }).finally(() => {
      if (!signal.aborted) setReadingRelease(false);
    });
  }));

  const deploy: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting() || !target() || !release()) return;
    const body = { target: target(), release: release() };
    const signature = JSON.stringify(body);
    if (delivery?.signature !== signature) delivery = { signature, key: requestKey() };
    setSubmitting(true);
    setDeployError('');
    try {
      const accepted = await request<{ id: string }>(endpoint() + '/deployments', {
        method: 'POST', body, idempotencyKey: delivery.key, signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      delivery = undefined;
      void load();
      props.go(projectLink(props.project.id, accepted.id));
    } catch (cause) {
      await report(cause, setDeployError);
    } finally {
      if (!lifetime.signal.aborted) setSubmitting(false);
    }
  };

  return <Show when={props.deployment} keyed fallback={<>
    <Show when={canOperate(props.project)}>
      <section class={'panel ' + styles.group}>
        <h2>部署已发布版本</h2>
        <form class={styles.form} onSubmit={deploy} method="post">
          <div class={styles.actions}>
            <label>部署目标<select name="target" value={target()} disabled={submitting()} onChange={event => setTarget(event.currentTarget.value)}>
              <Show when={!targets().length}><option value="">没有可用目标</option></Show>
              <For each={targets()}>{item => <option value={item.id}>{item.id}</option>}</For>
            </select></label>
            <label>版本<select name="release" value={release()} disabled={submitting() || readingRelease()}
              onChange={event => setRelease(event.currentTarget.value)}>
              <Show when={!releases().length}><option value="">{readingRelease() ? '正在读取版本…' : '没有已发布版本'}</option></Show>
              <For each={releases()}>{item => <option value={item.id}>{item.id}</option>}</For>
            </select></label>
            <button class="primary" type="submit" disabled={submitting() || !release()}>提交部署</button>
          </div>
          <Show when={deployError()}><p class="error" role="alert">{deployError()}</p></Show>
        </form>
      </section>
    </Show>
    <section class={'panel ' + styles.group}>
      <div class={styles.heading}><h2>部署记录</h2><button type="button" disabled={loading()} onClick={() => void load()}>刷新记录</button></div>
      <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
      <Show when={deployments().length} fallback={<p role="status">{loading() ? '正在读取部署记录…' : '暂无部署。'}</p>}>
        <div class={styles.table} role="region" aria-label="部署记录" tabindex="0">
          <table><thead><tr><th>记录</th><th>目标</th><th>版本</th><th>状态</th></tr></thead>
            <tbody><For each={deployments()}>{item =>
              <tr><td><a href={projectLink(props.project.id, item.id)} onClick={event => props.navigate(event, projectLink(props.project.id, item.id))}>{item.id}</a></td>
                <td>{item.target}</td><td>{item.release}</td><td>{deploymentLabel(item.state)}
                  <Show when={item.state === 'failed' || item.state === 'needs_attention'}>
                    {' · '}<a href={projectLink(props.project.id, item.id) + '/logs'} onClick={event => props.navigate(event, projectLink(props.project.id, item.id) + '/logs')}>查看日志</a>
                  </Show></td>
              </tr>
            }</For></tbody>
          </table>
        </div>
      </Show>
      <Show when={next()}><button type="button" disabled={loading()} onClick={() => void load(next())}>加载更多记录</button></Show>
    </section>
    <Show when={canAdminister(props.project)}><ProjectAccess project={props.project} confirmSession={props.confirmSession} /></Show>
  </>}>{id => <Show when={props.project.role === 'platform_admin' && props.maintenance} keyed fallback={
    <DeploymentDetails project={props.project} id={id} logs={props.logs} go={props.go} navigate={props.navigate}
      changed={() => void load()} confirmSession={props.confirmSession} />
  }>{mode => <ManagedComposeEditor project={props.project.id} id={id} recreate={mode === 'redeploy'}
    go={props.go} navigate={props.navigate} confirmSession={props.confirmSession} />}</Show>}</Show>;
}
