import { Modal, ModalActions } from '../../ui/components/Modal';
import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { canOperate, cancelable, deploymentLabel, projectAPI, projectLink, requestKey, type Deployment, type Project } from '../../shared/projects/project';
import styles from '../../shared/projects/Projects.module.css';

type Action = 'cancel' | 'rollback';
type Log = { text?: string; truncated?: boolean };

export function DeploymentDetails(props: {
  project: Project; id: string; logs?: boolean;
  navigate: (event: MouseEvent, path: string) => void; go: (path: string) => void;
  changed: () => void; confirmSession: () => Promise<void>;
}) {
  const [item, setItem] = createSignal<Deployment>();
  const [reading, setReading] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [action, setAction] = createSignal<Action>();
  const [saving, setSaving] = createSignal(false);
  const [actionError, setActionError] = createFeedback();
  const [diagnostic, setDiagnostic] = createSignal<{ text: string; title: string }>();
  const [diagnosticError, setDiagnosticError] = createFeedback();
  const [diagnosticBusy, setDiagnosticBusy] = createSignal(false);
  const lifetime = new AbortController();
  const root = () => projectLink(props.project.id, props.id);
  const path = () => projectAPI(props.project.id) + '/deployments/' + encodeURIComponent(props.id);
  const composeEditor = () => projectLink(props.project.id, props.id);
  let diagnosticRead: AbortController | undefined;
  let rollback: { note: string; key: string } | undefined;

  async function report(cause: unknown, display: (message: string) => void) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function refresh() {
    if (reading()) return;
    setReading(true);
    try {
      const value = await request<Deployment>(path(), { signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      setIssue('');
      setItem(value);
    } catch (cause) {
      await report(cause, setIssue);
    } finally {
      if (!lifetime.signal.aborted) setReading(false);
    }
  }

  onSettled(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden && item() && cancelable(item()?.state) && !saving()) void refresh();
    }, 4000);
    onCleanup(() => clearInterval(timer));
  });
  onCleanup(() => lifetime.abort());

  async function diagnostics(which: 'logs' | 'health') {
    const target = item()?.snapshot?.target;
    if (which === 'health' && !target) return;
    diagnosticRead?.abort();
    const controller = new AbortController();
    diagnosticRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    setDiagnosticBusy(true);
    setDiagnosticError('');
    setDiagnostic(undefined);
    try {
      if (which === 'logs') {
        const result = await request<Log>(path() + '/logs', { signal });
        if (!signal.aborted) setDiagnostic({ text: (result.text || '') + (result.truncated ? '\n' + t(iMap.deploy.truncated) : ''), title: t(iMap.deploy.logs) });
      } else {
        const state = await request<unknown>(projectAPI(props.project.id) + '/targets/' + encodeURIComponent(target!) + '/health', { signal });
        if (!signal.aborted) setDiagnostic({ text: JSON.stringify(state, null, 2), title: t(iMap.deploy.targetState) });
      }
    } catch (cause) {
      if (signal.aborted) return;
      if (cause instanceof APIError && cause.status === 404 && which === 'logs') setDiagnosticError(() => t(iMap.deploy.noLogs));
      else await report(cause, setDiagnosticError);
    } finally {
      if (!signal.aborted) setDiagnosticBusy(false);
    }
  }

  createEffect(() => !!props.logs, logs => {
    if (logs) void diagnostics('logs');
    else if (diagnosticRead) {
      diagnosticRead.abort();
      setDiagnosticBusy(false);
      setDiagnosticError('');
      setDiagnostic(undefined);
    }
  });

  function open(next: Action) {
    if (saving()) return;
    setAction(next);
    setActionError('');
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const operation = action();
    if (!operation || saving()) return;
    const note = String(new FormData(event.currentTarget).get('note') || '').trim();
    if (!note || new TextEncoder().encode(note).length > 2048) {
      setActionError(() => t(iMap.deploy.reasonLimit));
      return;
    }
    setSaving(true);
    setActionError('');
    setNotice('');
    let key: string | undefined;
    if (operation === 'rollback') {
      if (rollback?.note !== note) rollback = { note, key: requestKey() };
      key = rollback.key;
    }
    try {
      const result = await request<{ id: string }>(path() + '/' + operation, {
        method: 'POST', body: { note }, idempotencyKey: key, signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      if (operation === 'rollback') rollback = undefined;
      setAction(undefined);
      setNotice(operation === 'rollback' ? t(iMap.deploy.rollbackAccepted) : t(iMap.deploy.cancelAccepted));
      props.changed();
      if (result.id && result.id !== props.id) props.go(projectLink(props.project.id, result.id));
      else await refresh();
    } catch (cause) {
      await report(cause, setActionError);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <Show when={!props.logs} fallback={
    <section class={'panel workspace-scroll ' + styles.logs} aria-labelledby="deployment-output-heading">
      <header class="section-heading">
        <div>
          <a href={root()} onClick={event => props.navigate(event, root())}>{t(iMap.deploy.backDetails)}</a>
          <h1 id="deployment-output-heading">{t(iMap.deploy.logs)}</h1>
          <p class="muted">{props.project.id}{item()?.release ? ' / ' + item()?.release : ''}</p>
        </div>
        <button type="button" disabled={diagnosticBusy()} onClick={() => void diagnostics('logs')}>{t(iMap.access.refreshLogs)}</button>
      </header>
      <Show when={diagnosticError()}><Notice>{diagnosticError()}</Notice></Show>
      <Show when={diagnosticBusy()}><p role="status">{t(iMap.deploy.loadingDiagnostics)}</p></Show>
      <pre class={styles.logOutput + ' log-scroll'} tabindex="0" aria-labelledby="deployment-output-heading">
        {diagnostic()?.text || (!diagnosticBusy() && !diagnosticError() ? t(iMap.deploy.noContent) : '')}
      </pre>
    </section>
  }>
    <header class={styles.heading}>
      <div>
        <a href={projectLink(props.project.id)} onClick={event => props.navigate(event, projectLink(props.project.id))}>{t(iMap.deploy.backHistory)}</a>
        <h2>{t(iMap.deploy.details)}</h2><code class={styles.detailID}>{props.id}</code>
      </div>
      <button type="button" disabled={reading()} onClick={() => void refresh()}>{t(iMap.pipeline.refresh)}</button>
    </header>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={item()} fallback={<p role="status">{reading() ? t(iMap.deploy.loadingDetails) : ''}</p>}>{deployment =>
      <section class="panel">
        <h2>{deploymentLabel(deployment().state)}</h2>
        <dl class={styles.facts}>
          <div><dt>{t(iMap.deploy.version)}</dt><dd>{deployment().release || '—'}</dd></div>
          <div><dt>{t(iMap.deploy.target)}</dt><dd>{deployment().snapshot?.target || '—'}</dd></div>
          <div><dt>{t(iMap.deploy.digest)}</dt><dd><code>{deployment().digest || '—'}</code></dd></div>
          <Show when={deployment().rollback_of}><div><dt>{t(iMap.deploy.rollbackOf)}</dt><dd>{deployment().rollback_of}</dd></div></Show>
        </dl>
        <Show when={deployment().error}><p class="error">{deployment().error}</p></Show>
        <div class={styles.actions}>
          <a href={root() + '/logs'} onClick={event => props.navigate(event, root() + '/logs')}>{t(iMap.deploy.logs)}</a>
          <Show when={deployment().snapshot?.target}>
            <button type="button" disabled={diagnosticBusy()} onClick={() => void diagnostics('health')}>{t(iMap.deploy.targetState)}</button>
          </Show>
          <Show when={canOperate(props.project) && cancelable(deployment().state)}>
            <button type="button" onClick={() => open('cancel')}>{t(iMap.deploy.cancel)}</button>
          </Show>
          <Show when={canOperate(props.project) && deployment().state === 'succeeded'}>
            <button type="button" onClick={() => open('rollback')}>{t(iMap.deploy.rollback)}</button>
          </Show>
          <Show when={props.project.role === 'platform_admin' && deployment().snapshot}>
            <a ref={element => element.setAttribute('link', '')} href={'/templates/new?' + new URLSearchParams({ project: props.project.id, deployment: props.id })}>{t(iMap.deploy.saveAsTemplate)}</a>
          </Show>
          <Show when={props.project.role === 'platform_admin' && deployment().state === 'succeeded' && deployment().snapshot?.compose?.services}>
            <a href={composeEditor() + '/edit'} onClick={event => props.navigate(event, composeEditor() + '/edit')}>{t(iMap.deploy.editCompose)}</a>
            <a href={composeEditor() + '/redeploy'} onClick={event => props.navigate(event, composeEditor() + '/redeploy')}>{t(iMap.deploy.redeploy)}</a>
          </Show>
        </div>
        <details class={styles.group}>
          <summary>{t(iMap.deploy.snapshot)}</summary>
          <pre class={styles.code} tabindex="0">{JSON.stringify(deployment().snapshot, null, 2)}</pre>
        </details>
        <Show when={diagnosticBusy()}><p role="status">{t(iMap.deploy.loadingDiagnostics)}</p></Show>
        <Show when={diagnosticError()}><Notice>{diagnosticError()}</Notice></Show>
        <Show when={diagnostic()}>{value => <div class={styles.group}>
          <h2>{value().title}</h2><pre class={styles.code} tabindex="0" aria-label={value().title}>{value().text || t(iMap.deploy.noContent)}</pre>
        </div>}</Show>
      </section>
    }</Show>
    <Modal open={!!action()} heading="deployment-action-title" pending={saving()} dismiss={() => setAction(undefined)}
      title={t(action() === 'cancel' ? iMap.deploy.cancel : iMap.deploy.rollback)}
      subject={item()?.release} description={t(action() === 'cancel' ? iMap.deploy.cancelEffect : iMap.deploy.rollbackEffect)}>
      <Show when={action()} keyed>{current => <form method="post" onSubmit={submit}>
        <label>{t(iMap.deploy.reason)}<textarea class={styles.notes} name="note" required maxlength="2048" disabled={saving()} /></label>
        <Show when={actionError()}><Notice>{actionError()}</Notice></Show>
        <ModalActions>
          <button type="button" autofocus disabled={saving()} onClick={() => setAction(undefined)}>{t(iMap.common.back)}</button>
          <button type="submit" class="primary" disabled={saving()}>{current === 'cancel' ? t(iMap.deploy.confirmCancel) : t(iMap.deploy.confirmRollback)}</button>
        </ModalActions>
      </form>}</Show>
    </Modal>
  </Show>;
}
