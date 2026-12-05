import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { dateFormatter, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import type { NodeIdentity } from '../operations/nodeOperations';
import { MonitorChart, metrics, type ChartData } from './MonitorChart';
import styles from './MonitorWorkspace.module.css';

type History = ChartData & { generation: number; containers?: { id: string; name: string }[] };
type Alert = { id: number; code: string; state: string; at: string };
const eventNames: Partial<Record<string, MessageKey>> = {
  deployment_started: iMap.monitor.deployStart, deployment_succeeded: iMap.monitor.deploySuccess, deployment_failed: iMap.monitor.deployFailure,
  rollback_started: iMap.monitor.rollbackStart, rollback_succeeded: iMap.monitor.rollbackSuccess, rollback_failed: iMap.monitor.rollbackFailure, container_restart: iMap.monitor.restart,
};
const alertNames: Partial<Record<string, MessageKey>> = {
  agent_offline: iMap.monitor.offline, cpu_high: iMap.monitor.cpuHigh, memory_high: iMap.monitor.memoryHigh, disk_low: iMap.monitor.diskLow,
};
const stamp = dateFormatter({ dateStyle: 'medium', timeStyle: 'medium' });
const ranges = [['1h', iMap.monitor.last1h], ['6h', iMap.monitor.last6h], ['24h', iMap.monitor.last24h], ['7d', iMap.monitor.last7d]] as const;

export default function MonitorWorkspace(props: {
  node: NodeIdentity; container?: string; name: string; back: string;
  confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [history, setHistory] = createSignal<History>();
  const [alerts, setAlerts] = createSignal<Alert[]>([]);
  const [range, setRange] = createSignal('1h');
  const [automatic, setAutomatic] = createSignal(true);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [alertIssue, setAlertIssue] = createFeedback();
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
        setIssue(() => t(iMap.monitor.nodeChanged));
        setHistory(undefined);
        return;
      }
      setHistory(points.value);
      if (recordedAlerts.status === 'fulfilled' && recordedAlerts.value.generation === points.value.generation) {
        setAlerts(recordedAlerts.value.items);
      } else {
        setAlertIssue(() => t(iMap.monitor.noAlertsAccess));
        if (recordedAlerts.status === 'rejected' && recordedAlerts.reason instanceof APIError && recordedAlerts.reason.status === 401) {
          await props.confirmSession();
        }
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setIssue(cause instanceof APIError && cause.status === 503 ? t(iMap.monitor.unavailable) : describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  createEffect(() => [props.node.id, props.node.generation, props.container, range()], () => void refresh(true));
  onSettled(() => {
    const update = () => { if (automatic() && !document.hidden && !loading()) void refresh(); };
    const timer = window.setInterval(update, 30000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  });

  return <section class="panel" aria-label={props.container ? t(iMap.monitor.container) : t(iMap.monitor.node)}>
    <header class={styles.heading}>
      <div><h2>{props.container ? t(iMap.monitor.container) : t(iMap.monitor.node)} · {name()}</h2>
        <Show when={latest()}>{sample => <p class="muted">{t(iMap.monitor.lastSample)} <time datetime={sample()}>{stamp.format(new Date(sample()))}</time></p>}</Show>
      </div>
      <a href={props.back} onClick={event => props.navigate(event, props.back)}>{props.container ? t(iMap.monitor.backContainer) : t(iMap.monitor.backNode)}</a>
    </header>
    <div class={styles.tools}>
      <label>{t(iMap.monitor.range)}<select value={range()} onChange={event => setRange(event.currentTarget.value)}>
        <For each={ranges}>{([value, title]) => <option value={value}>{t(title)}</option>}</For>
      </select></label>
      <label class={styles.check}><input type="checkbox" checked={automatic()}
        onChange={event => setAutomatic(event.currentTarget.checked)} /> {t(iMap.monitor.autoRefresh)}</label>
      <button type="button" disabled={loading()} onClick={() => void refresh()}>{t(iMap.monitor.refresh)}</button>
    </div>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={history()} fallback={<p role="status">{loading() ? t(iMap.monitor.loading) : ''}</p>}>{series =>
      <Show when={visible().length} fallback={<p role="status">{t(iMap.monitor.emptyRange)}</p>}>
        <div class={styles.grid}>
          <For each={visible()}>{metric => <MonitorChart metric={metric} history={series()} />}</For>
        </div>
      </Show>
    }</Show>
    <div class={styles.timeline}>
      <h2>{t(iMap.monitor.events)}</h2>
      <ul><For each={history()?.events} fallback={<li>{t(iMap.monitor.emptyEvents)}</li>}>{event =>
        <li>{t(eventNames[event.kind] || iMap.monitor.operation)}{event.label ? ' · ' + event.label : ''}
          <time datetime={event.at}>{stamp.format(new Date(event.at))}</time></li>
      }</For></ul>
      <h2>{t(iMap.monitor.recentAlerts)}</h2>
      <Show when={alertIssue()}><Notice>{alertIssue()}</Notice></Show>
      <ul><For each={alerts()} fallback={<li>{t(iMap.monitor.emptyAlerts)}</li>}>{alert =>
        <li>{alertNames[alert.code] ? t(alertNames[alert.code]!) : alert.code} · {alert.state === 'recovered' ? t(iMap.monitor.recovered) : t(iMap.monitor.triggered)}
          <time datetime={alert.at}>{stamp.format(new Date(alert.at))}</time></li>
      }</For></ul>
      <a href="/alerts" onClick={event => props.navigate(event, '/alerts')}>{t(iMap.monitor.settings)}</a>
    </div>
  </section>;
}
