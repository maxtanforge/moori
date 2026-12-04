import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import type { NodeIdentity } from '../operations/nodeOperations';
import { MonitorChart, metrics, type ChartData } from './MonitorChart';
import styles from './MonitorWorkspace.module.css';

type History = ChartData & { generation: number; containers?: { id: string; name: string }[] };
type Alert = { id: number; code: string; state: string; at: string };
const eventNames: Record<string, string> = {
  deployment_started: '部署开始', deployment_succeeded: '部署成功', deployment_failed: '部署失败',
  rollback_started: '回滚开始', rollback_succeeded: '回滚成功', rollback_failed: '回滚失败', container_restart: '容器重启',
};
const alertNames: Record<string, string> = {
  agent_offline: '节点离线', cpu_high: 'CPU 使用率过高', memory_high: '内存使用率过高', disk_low: '磁盘空间不足',
};
const stamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });
const ranges = [['1h', '近 1 小时'], ['6h', '近 6 小时'], ['24h', '近 24 小时'], ['7d', '近 7 天']] as const;

export default function MonitorWorkspace(props: {
  node: NodeIdentity; container?: string; name: string; back: string;
  confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [history, setHistory] = createSignal<History>();
  const [alerts, setAlerts] = createSignal<Alert[]>([]);
  const [range, setRange] = createSignal('1h');
  const [automatic, setAutomatic] = createSignal(true);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [alertIssue, setAlertIssue] = createSignal('');
  let reading: AbortController | undefined;
  onCleanup(() => reading?.abort());

  const visible = createMemo(() => metrics.filter(item => item.keys.some(([key]) =>
    history()?.points.some(point => Number.isFinite(point[key])))));
  const name = () => history()?.containers?.find(item => item.id === props.container)?.name || props.name;
  const latest = () => history()?.points.at(-1)?.at;

  async function refresh(reset = false) {
    reading?.abort();
    const controller = new AbortController();
    reading = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const node = props.node;
    if (reset) { setHistory(undefined); setAlerts([]); }
    setLoading(true);
    setIssue('');
    setAlertIssue('');
    const base = '/api/v1/monitor/nodes/' + encodeURIComponent(node.id);
    const parameters = new URLSearchParams({ range: range() });
    if (props.container) parameters.set('container', props.container);
    try {
      const [points, recordedAlerts] = await Promise.allSettled([
        request<History>(base + '/history?' + parameters, { signal }),
        request<{ generation: number; items: Alert[] }>(base + '/alerts', { signal }),
      ]);
      if (controller.signal.aborted) return;
      if (points.status === 'rejected') throw points.reason;
      if (points.value.generation !== props.node.generation) {
        setIssue('节点身份已更新，请刷新节点后重试。');
        setHistory(undefined);
        return;
      }
      setHistory(points.value);
      if (recordedAlerts.status === 'fulfilled' && recordedAlerts.value.generation === points.value.generation) {
        setAlerts(recordedAlerts.value.items);
      } else {
        setAlertIssue('暂时无法读取告警，请刷新重试。');
        if (recordedAlerts.status === 'rejected' && recordedAlerts.reason instanceof APIError && recordedAlerts.reason.status === 401) {
          await props.confirmSession();
        }
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setIssue(cause instanceof APIError && cause.status === 503 ? '节点监控未启用或暂不可用。' : describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  createEffect(on(() => [props.node.id, props.node.generation, props.container, range()], () => void refresh(true)));
  onMount(() => {
    const update = () => { if (automatic() && !document.hidden && !loading()) void refresh(); };
    const timer = window.setInterval(update, 30000);
    document.addEventListener('visibilitychange', update);
    onCleanup(() => { clearInterval(timer); document.removeEventListener('visibilitychange', update); });
  });

  return <section class="panel" aria-label={props.container ? '容器监控' : '节点监控'}>
    <header class={styles.heading}>
      <div><h2>{props.container ? '容器监控' : '节点监控'} · {name()}</h2>
        <Show when={latest()}>{sample => <p class="muted">最近采样 <time datetime={sample()}>{stamp.format(new Date(sample()))}</time></p>}</Show>
      </div>
      <a href={props.back} onClick={event => props.navigate(event, props.back)}>{props.container ? '返回容器详情' : '返回节点概览'}</a>
    </header>
    <div class={styles.tools}>
      <label>时间范围<select value={range()} onChange={event => setRange(event.currentTarget.value)}>
        <For each={ranges}>{([value, title]) => <option value={value}>{title}</option>}</For>
      </select></label>
      <label class={styles.check}><input type="checkbox" checked={automatic()}
        onChange={event => setAutomatic(event.currentTarget.checked)} /> 自动刷新</label>
      <button type="button" disabled={loading()} onClick={() => void refresh()}>刷新监控</button>
    </div>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={history()} fallback={<p role="status">{loading() ? '正在读取监控数据…' : ''}</p>}>{series =>
      <Show when={visible().length} fallback={<p role="status">此时间范围暂无采样。</p>}>
        <div class={styles.grid}>
          <For each={visible()}>{metric => <MonitorChart metric={metric} history={series()} />}</For>
        </div>
      </Show>
    }</Show>
    <div class={styles.timeline}>
      <h2>节点事件</h2>
      <ul><For each={history()?.events} fallback={<li>此时间范围暂无事件。</li>}>{event =>
        <li>{eventNames[event.kind] || '节点操作'}{event.label ? ' · ' + event.label : ''}
          <time datetime={event.at}>{stamp.format(new Date(event.at))}</time></li>
      }</For></ul>
      <h2>近期告警</h2>
      <Show when={alertIssue()}><p role="alert" class="error">{alertIssue()}</p></Show>
      <ul><For each={alerts()} fallback={<li>暂无告警通知。</li>}>{alert =>
        <li>{alertNames[alert.code] || alert.code} · {alert.state === 'recovered' ? '已恢复' : '已触发'}
          <time datetime={alert.at}>{stamp.format(new Date(alert.at))}</time></li>
      }</For></ul>
      <a href="/ui/alerts" onClick={event => props.navigate(event, '/ui/alerts')}>告警通知设置</a>
    </div>
  </section>;
}
