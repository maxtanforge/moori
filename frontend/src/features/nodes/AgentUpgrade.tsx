import { For, Show, createEffect, createSignal, on, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import type { NodeIdentity } from '../operations/nodeOperations';
import styles from './AgentUpgrade.module.css';

type Install = {
  seen_ms: number; container_id: string; install_mode: string; version: string; image_digest: string;
  upgrade_id?: string; phase?: string; workflow_url?: string;
};
type Task = {
  id: string; source_id: string; source_version: string; source_image: string; target_version: string;
  target_image: string; state: string; reason?: string; candidate?: string; updated_ms: number;
  history?: { state: string; at_ms: number }[];
};
type Status = { installation?: Install; task?: Task };
const terminal = new Set(['rolled_back', 'committed', 'failed', 'canceled', 'resolved']);
const labels: Record<string, string> = {
  waiting: '等待节点空闲', preparing: '准备升级', switching: '正在切换容器', verifying: '等待新版 Agent 确认',
  rolling_back: '正在回退', rolled_back: '已回退', committed: '已升级', failed: '升级失败',
  manual: '待人工恢复', canceled: '已取消', resolved: '已人工核实',
};
const modes: Record<string, string> = { docker: '独立容器', compose: '受管 Compose', 'external-compose': '外部 Compose' };
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const matchedInstance = (install: Install, task: Task) =>
  (install.version === task.source_version && install.image_digest === task.source_image) ||
  (install.version === task.target_version && install.image_digest === task.target_image);

function workflowURL(install: Install) {
  try {
    const url = new URL(install.workflow_url || '');
    if (install.install_mode === 'external-compose' && ['https:', 'http:'].includes(url.protocol) &&
      url.hostname && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch { /* A workflow link is optional. */ }
  return '';
}

function instructions(install?: Install) {
  return install?.install_mode?.includes('compose') ?
    '在基础设施仓库更新 Agent 镜像摘要，通过独立执行器沿用原 Compose 项目、配置和数据卷发布，再核对节点重新连接时上报的版本。' :
    '在宿主机核对 Agent 的启动参数和数据卷，更新容器至固定镜像摘要，再确认原节点和凭证代次重新上线。';
}

export function AgentUpgrade(props: {
  node: NodeIdentity; root: string; task?: string; capabilities?: string[];
  confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [info, setInfo] = createSignal<Status>();
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [clock, setClock] = createSignal(Date.now());
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let reading: AbortController | undefined;
  const install = () => info()?.installation;
  const task = () => info()?.task;
  const query = new URLSearchParams(location.search);
  const expectedContainer = query.get('container');
  const scopeValid = () => !expectedContainer || expectedContainer === install()?.container_id &&
    Number(query.get('generation')) === props.node.generation;
  const active = () => !!task() && !terminal.has(task()!.state);
  const capable = () => ['docker', 'compose'].includes(install()?.install_mode || '') &&
    props.capabilities?.includes('agent.identity/1') && props.capabilities?.includes('agent.upgrade.' + install()?.install_mode + '/1');
  const age = () => clock() - (install()?.seen_ms || 0);
  const fresh = () => age() >= 0 && age() < 60000;
  const base = () => '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/upgrades';
  const address = (actionPath = '') => base() + actionPath + '?generation=' + props.node.generation;
  const detailLink = (id: string) => props.root + '/upgrades/' + props.node.generation + '/' + encodeURIComponent(id);
  const canResolve = () => {
    const report = install(), current = task();
    return !!report && !!current && fresh() && current.state === 'manual' && !!report.container_id &&
      matchedInstance(report, current) && (!report.phase || ['manual', 'failed', 'rolled_back', 'committed'].includes(report.phase)) &&
      (!report.upgrade_id || report.upgrade_id === current.id);
  };

  async function failure(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function refresh(reset = false) {
    reading?.abort();
    const controller = new AbortController();
    reading = controller;
    setClock(Date.now());
    setLoading(true);
    if (reset) setInfo(undefined);
    setIssue('');
    try {
      const suffix = props.task ? '&id=' + encodeURIComponent(props.task) : '';
      const content = await request<Status>(address() + suffix, { signal: AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(15000)]) });
      if (!controller.signal.aborted && !lifetime.signal.aborted) setInfo(content);
    } catch (cause) {
      if (!controller.signal.aborted) await failure(cause);
    } finally {
      if (!controller.signal.aborted && !lifetime.signal.aborted) setLoading(false);
    }
  }

  createEffect(on(() => [props.node.generation, props.task], () => void refresh(true)));
  onMount(() => {
    const variableRefresh = setInterval(() => {
      setClock(Date.now());
      if (active() && !document.hidden && !loading() && !saving()) void refresh();
    }, 3000);
    onCleanup(() => clearInterval(variableRefresh));
  });

  const start: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const original = install();
    if (!original || !scopeValid() || !fresh() || !capable() || saving() || active()) return;
    const data = new FormData(event.currentTarget);
    const version = String(data.get('version') || '').trim();
    const image = String(data.get('image') || '').trim();
    if (!/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(image) || image.split('@')[0] !== original.image_digest.split('@')[0]) {
      setIssue('请输入当前仓库中的固定镜像摘要。');
      return;
    }
    if (!window.confirm('把 Agent 从 ' + original.version + ' 升级到 ' + version + '？切换期间节点会短暂断开。')) return;
    const body = { source_id: original.container_id, version, image };
    const previous = task()?.id;
    setSaving(true);
    setNotice('');
    setIssue('');
    try {
      let accepted: Task;
      try {
        accepted = await request<Task>(address(), { method: 'POST', body, signal: lifetime.signal });
      } catch (cause) {
        const recovered = await request<Status>(address(), { signal: lifetime.signal }).catch(() => undefined);
        const current = recovered?.task;
        if (!current || current.id === previous || current.source_id !== body.source_id ||
          current.target_version !== version || current.target_image !== image) throw cause;
        accepted = current;
      }
      if (lifetime.signal.aborted) return;
      setInfo({ installation: original, task: accepted });
      setNotice('升级任务已受理。');
    } catch (cause) {
      await failure(cause);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  async function update(action: 'cancel' | 'resolve') {
    const current = task();
    const instance = install();
    if (!current || saving() || (action === 'resolve' ? !canResolve() : current.state !== 'waiting')) return;
    if (!window.confirm(action === 'cancel' ? '确认取消等待中的升级任务？' :
      '已在宿主机确认容器 ' + instance!.container_id + ' 正在运行 ' + instance!.version + ' 并完成恢复检查？')) return;
    setSaving(true);
    setIssue('');
    try {
      await request(address('/' + encodeURIComponent(current.id) + (action === 'resolve' ? '/resolve' : '')), {
        method: action === 'resolve' ? 'POST' : 'DELETE', signal: lifetime.signal,
        ...(action === 'resolve' && instance ? { body: { container_id: instance.container_id, image: instance.image_digest, version: instance.version } } : {}),
      });
      if (!lifetime.signal.aborted) await refresh();
    } catch (cause) {
      await failure(cause);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  return <section class="panel" aria-label="Agent 升级">
    <div class={styles.heading}>
      <h2>{props.task ? 'Agent 升级记录' : 'Agent 升级'}</h2>
      <button type="button" disabled={loading() || saving()} onClick={() => void refresh()}>刷新</button>
    </div>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={install()} fallback={<p role="status">{loading() ? '正在读取 Agent 安装信息…' : '当前凭证代次尚无 Agent 安装信息。'}</p>}>{report =>
      <dl class={styles.facts}>
        <div><dt>安装方式</dt><dd>{modes[report().install_mode] || '其他'}</dd></div>
        <div><dt>Agent 版本</dt><dd>{report().version || '未上报'}</dd></div>
        <div><dt>当前镜像</dt><dd><code>{report().image_digest}</code></dd></div>
        <div><dt>容器 ID</dt><dd><code>{report().container_id}</code></dd></div>
        <div><dt>最近实例上报</dt><dd>{date.format(new Date(report().seen_ms))}</dd></div>
      </dl>
    }</Show>
    <Show when={task()}>{current => <div class={styles.task}>
      <h3>{labels[current().state] || current().state}</h3>
      <dl class={styles.facts}>
        <div><dt>任务</dt><dd><a href={detailLink(current().id)} onClick={event => props.navigate(event, detailLink(current().id))}>{current().id}</a></dd></div>
        <div><dt>版本变化</dt><dd>{current().source_version} → {current().target_version}</dd></div>
        <div><dt>目标镜像</dt><dd><code>{current().target_image}</code></dd></div>
        <div><dt>最后更新</dt><dd>{date.format(new Date(current().updated_ms))}</dd></div>
      </dl>
      <Show when={current().history?.length}><ol><For each={current().history}>{step =>
        <li>{labels[step.state] || step.state} · {date.format(new Date(step.at_ms))}</li>
      }</For></ol></Show>
      <Show when={current().reason}><p>{current().reason}</p></Show>
      <Show when={current().state === 'waiting'}><button type="button" disabled={saving()} onClick={() => void update('cancel')}>取消升级</button></Show>
      <Show when={current().state === 'manual'}>
        <p>{instructions(install())}</p>
        <button type="button" disabled={!canResolve() || saving()} onClick={() => void update('resolve')}>确认已核实的运行实例</button>
      </Show>
      <Show when={current().state === 'committed' && current().candidate && current().candidate === install()?.container_id}>
        <a href={props.root + '/containers/' + current().candidate} onClick={event => props.navigate(event, props.root + '/containers/' + current().candidate)}>查看新容器</a>
      </Show>
    </div>}</Show>
    <Show when={!props.task && !active() && install()}>{report =>
      <Show when={capable()} fallback={<>
        <p>{instructions(report())}</p>
        <Show when={workflowURL(report())}>{url => <a href={url()} target="_blank" rel="noopener noreferrer">查看升级流水线</a>}</Show>
      </>}>
        <form class={styles.form} method="post" onSubmit={start}>
          <Show when={!scopeValid()}><p role="alert" class="error">此链接指向旧的 Agent 实例。请从当前节点重新打开升级页。</p></Show>
          <label>目标版本<input name="version" maxlength="100" required /></label>
          <label>同仓库镜像摘要<input name="image" maxlength="512" required placeholder={report().image_digest.split('@')[0] + '@sha256:…'} /></label>
          <button type="submit" class="primary" disabled={!scopeValid() || !fresh() || saving()}>确认升级</button>
          <Show when={!fresh()}><p class="muted">正在等待 Agent 上报当前运行实例。</p></Show>
        </form>
      </Show>
    }</Show>
  </section>;
}
