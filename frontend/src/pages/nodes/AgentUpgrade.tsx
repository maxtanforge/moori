import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { useLocation } from '@solidjs/router';
import { createFeedback } from '../../i18n/feedback';
import { dateFormatter, formatMessage, t, translateCode } from '../../i18n/locales';
import { Icon } from '../../ui/components/Icon';
import { PageHeader } from '../../ui/components/PageHeader';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import type { NodeIdentity } from '../../shared/operations/nodeOperations';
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
const labels: Record<string, MessageKey> = {
  waiting: iMap.upgrade.waiting, preparing: iMap.upgrade.preparing, switching: iMap.upgrade.switching, verifying: iMap.upgrade.verifying,
  rolling_back: iMap.upgrade.rollingBack, rolled_back: iMap.upgrade.rolledBack, committed: iMap.upgrade.committed, failed: iMap.upgrade.failed,
  manual: iMap.upgrade.manual, canceled: iMap.deploy.canceled, resolved: iMap.upgrade.resolved,
};
const modes: Record<string, MessageKey> = { docker: iMap.pipeline.standalone, compose: iMap.upgrade.managedCompose, 'external-compose': iMap.upgrade.externalCompose };
const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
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
    t(iMap.upgrade.externalInstructions) :
    t(iMap.upgrade.hostInstructions);
}

export default function AgentUpgrade(props: {
  node: NodeIdentity; root: string; refreshNode: () => void; task?: string; capabilities?: string[];
  confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [info, setInfo] = createSignal<Status>();
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [notice, setNotice] = createFeedback();
  const [clock, setClock] = createSignal(Date.now());
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let reading: AbortController | undefined;
  const install = () => info()?.installation;
  const task = () => info()?.task;
  const location = useLocation();
  const scopeValid = () => {
    const query = new URLSearchParams(location.search);
    const expectedContainer = query.get('container');
    return !expectedContainer || expectedContainer === install()?.container_id &&
      Number(query.get('generation')) === props.node.generation;
  };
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
    setIssue(() => describeError(cause));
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

  createEffect(() => [props.node.generation, props.task], () => void refresh(true));
  onSettled(() => {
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
      setIssue(() => t(iMap.upgrade.digestRequired));
      return;
    }
    if (!window.confirm(formatMessage(iMap.upgrade.switchPrompt, { from: original.version, to: version }))) return;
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
      setNotice(() => t(iMap.upgrade.accepted));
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
    if (!window.confirm(action === 'cancel' ? t(iMap.upgrade.cancelPrompt) :
      formatMessage(iMap.upgrade.resolvePrompt, { id: instance!.container_id, version: instance!.version }))) return;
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

  return <>
    <PageHeader class={styles.heading} icon="remote" title={t(props.task ? iMap.upgrade.history : iMap.inventory.agentUpgrade)}>
      <button type="button" class="icon-button" title={t(iMap.pipeline.refresh)} aria-label={t(iMap.pipeline.refresh)}
        disabled={loading() || saving()} onClick={() => { props.refreshNode(); void refresh(); }}><Icon name="refresh" /></button>
    </PageHeader>
    <section class="panel" aria-label={t(iMap.inventory.agentUpgrade)}>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={install()} fallback={<p role="status">{loading() ? t(iMap.upgrade.loading) : t(iMap.upgrade.noReport)}</p>}>{report =>
      <>
        <dl class={styles.summary}>
          <div><dt>{t(iMap.upgrade.version)}</dt><dd class={styles.version}>{report().version || t(iMap.upgrade.notReported)}</dd></div>
          <div><dt>{t(iMap.upgrade.installMode)}</dt><dd>{translateCode(modes, report().install_mode, t(iMap.upgrade.other))}</dd></div>
          <div><dt>{t(iMap.upgrade.lastReport)}</dt><dd>{report().seen_ms > 0 ? date.format(new Date(report().seen_ms)) : t(iMap.upgrade.notReported)}</dd></div>
        </dl>
        <details class={styles.instance}><summary>{t(iMap.upgrade.instanceDetails)}</summary>
          <dl class={styles.identifiers}>
            <div><dt>{t(iMap.upgrade.image)}</dt><dd><code>{report().image_digest || t(iMap.upgrade.notReported)}</code></dd></div>
            <div><dt>{t(iMap.inventory.containerId)}</dt><dd><code>{report().container_id || t(iMap.upgrade.notReported)}</code></dd></div>
          </dl>
        </details>
      </>
    }</Show>
    <Show when={task()}>{current => <div class={styles.task}>
      <h3>{translateCode(labels, current().state)}</h3>
      <dl class={styles.facts}>
        <div><dt>{t(iMap.upgrade.task)}</dt><dd><a href={detailLink(current().id)} onClick={event => props.navigate(event, detailLink(current().id))}>{current().id}</a></dd></div>
        <div><dt>{t(iMap.upgrade.versionChange)}</dt><dd>{current().source_version} → {current().target_version}</dd></div>
        <div><dt>{t(iMap.upgrade.targetImage)}</dt><dd><code>{current().target_image}</code></dd></div>
        <div><dt>{t(iMap.upgrade.updated)}</dt><dd>{date.format(new Date(current().updated_ms))}</dd></div>
      </dl>
      <Show when={current().history?.length}><ol><For each={current().history}>{step =>
        <li>{translateCode(labels, step.state)} · {date.format(new Date(step.at_ms))}</li>
      }</For></ol></Show>
      <Show when={current().reason}><p>{current().reason}</p></Show>
      <Show when={current().state === 'waiting'}><button type="button" disabled={saving()} onClick={() => void update('cancel')}>{t(iMap.upgrade.cancel)}</button></Show>
      <Show when={current().state === 'manual'}>
        <p>{instructions(install())}</p>
        <button type="button" disabled={!canResolve() || saving()} onClick={() => void update('resolve')}>{t(iMap.upgrade.resolve)}</button>
      </Show>
      <Show when={current().state === 'committed' && current().candidate && current().candidate === install()?.container_id}>
        <a href={props.root + '/containers/' + current().candidate} onClick={event => props.navigate(event, props.root + '/containers/' + current().candidate)}>{t(iMap.upgrade.viewContainer)}</a>
      </Show>
    </div>}</Show>
    <Show when={!props.task && !active() && install()}>{report =>
      <Show when={capable()} fallback={<div class={styles.guidance}>
        <h2>{t(iMap.upgrade.upgradeMethod)}</h2>
        <Show when={report().install_mode === 'external-compose'} fallback={<p>{instructions(report())}</p>}>
          <ol><li>{t(iMap.upgrade.updateReference)}</li><li>{t(iMap.upgrade.deployCompose)}</li><li>{t(iMap.upgrade.verifyReport)}</li></ol>
        </Show>
        <Show when={workflowURL(report())}>{url => <a href={url()} target="_blank" rel="noopener noreferrer">{t(iMap.upgrade.pipeline)}</a>}</Show>
      </div>}>
        <form class={styles.form} method="post" onSubmit={start}>
          <h2>{t(iMap.upgrade.upgradeAgent)}</h2>
          <Show when={!scopeValid()}><Notice>{t(iMap.upgrade.oldInstance)}</Notice></Show>
          <label>{t(iMap.upgrade.targetVersion)}<input name="version" maxlength="100" required /></label>
          <label>{t(iMap.upgrade.sameRegistry)}<input name="image" maxlength="512" required placeholder={report().image_digest.split('@')[0] + '@sha256:…'} /></label>
          <button type="submit" class="primary" disabled={!scopeValid() || !fresh() || saving()}>{t(iMap.upgrade.confirm)}</button>
          <Show when={!fresh()}><p class="muted">{t(iMap.upgrade.awaitReport)}</p></Show>
        </form>
      </Show>
    }</Show>
    </section>
  </>;
}
