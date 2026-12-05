import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { PageHeader } from '../../ui/components/PageHeader';
import { formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import styles from './AlertSettings.module.css';

type Policy = {
  enabled: boolean; custom: boolean; cpu_percent: number; memory_percent: number; sustained_seconds: number;
  updated_at?: string; updated_by?: string;
};
type Target = { id: string; url: string; created_at: string; created_by: string };
const policyAPI = '/api/v1/alert-settings';
const targetsAPI = '/api/v1/alert-targets';
const targetLimit = 10;
const thresholdFields = [['cpu_percent', iMap.alert.cpuThreshold, 100], ['memory_percent', iMap.alert.memoryThreshold, 100],
  ['sustained_seconds', iMap.alert.sustainedFor, 3600]] as const;

export function AlertSettings(props: { confirmSession: () => Promise<void> }) {
  const [policy, setPolicy] = createSignal<Policy>();
  const [targets, setTargets] = createSignal<Target[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [draft, setDraft] = createSignal<{ remove?: Target }>();
  const [issue, setIssue] = createSignal('');
  const [formIssue, setFormIssue] = createFeedback();
  const [notice, setNotice] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;

  async function report(cause: unknown, display: (message: string) => void) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function refresh() {
    if (loading()) return;
    setLoading(true);
    try {
      const [settings, list] = await Promise.all([
        request<Policy>(policyAPI, { signal: lifetime.signal }),
        request<{ items: Target[] }>(targetsAPI, { signal: lifetime.signal }),
      ]);
      if (lifetime.signal.aborted) return;
      setPolicy(settings);
      setTargets(list.items);
    } catch (cause) {
      await report(cause, setIssue);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  async function mutate(work: () => Promise<void>, message: string, inDialog = false) {
    if (saving() || loading()) return;
    setSaving(true);
    setIssue('');
    setFormIssue('');
    setNotice('');
    try {
      await work();
      if (lifetime.signal.aborted) return;
      if (inDialog) dialog?.close();
      setNotice(message);
      await refresh();
    } catch (cause) {
      await report(cause, inDialog ? setFormIssue : setIssue);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const body = Object.fromEntries(thresholdFields.map(([name]) => [name, Number(fields.get(name))]));
    void mutate(() => request(policyAPI, { method: 'PUT', body, signal: lifetime.signal }), t(iMap.alert.savedThresholds));
  };

  function restore() {
    if (!window.confirm(t(iMap.alert.resetPrompt))) return;
    void mutate(() => request(policyAPI, { method: 'DELETE', signal: lifetime.signal }), t(iMap.alert.resetDone));
  }

  function open(trigger: HTMLElement, remove?: Target) {
    opener = trigger;
    setFormIssue('');
    setDraft({ remove });
    dialog?.showModal();
  }

  const sendTarget: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const mode = draft();
    if (!mode) return;
    if (mode.remove) {
      const path = targetsAPI + '/' + encodeURIComponent(mode.remove.id);
      void mutate(() => request(path, { method: 'DELETE', signal: lifetime.signal }), t(iMap.alert.removedTarget), true);
      return;
    }
    const value = String(new FormData(event.currentTarget).get('url') || '').trim();
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
    } catch {
      setFormIssue(() => t(iMap.alert.urlRule));
      return;
    }
    void mutate(async () => { await request(targetsAPI, { method: 'POST', body: { url: value }, signal: lifetime.signal }); },
      t(iMap.alert.addedTarget), true);
  };

  onSettled(() => void refresh());

  return <>
    <PageHeader icon="pulse" class={styles.heading} title={t(iMap.nav.alerts)}><button type="button" disabled={loading() || saving()} onClick={() => void refresh()}>{t(iMap.pipeline.refresh)}</button></PageHeader>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={policy()} keyed fallback={<p role="status">{loading() ? t(iMap.alert.loading) : ''}</p>}>{settings =>
      <section class="panel">
        <h2>{t(iMap.alert.thresholds)}</h2>
        <p>{settings.custom ? t(iMap.alert.custom) : t(iMap.alert.defaults)}</p>
        <Show when={!settings.enabled}><p class="muted">{t(iMap.alert.disabled)}</p></Show>
        <form class={styles.form} onSubmit={save} method="post">
          <For each={thresholdFields}>{([name, label, max]) => <label>{t(label)}
            <input name={name} type="number" min="1" max={max} step="1" required defaultValue={settings[name]} disabled={saving()} />
          </label>}</For>
          <div class={styles.actions}><button type="submit" class="primary" disabled={loading() || saving()}>{t(iMap.alert.saveThresholds)}</button>
            <Show when={settings.custom}><button type="button" disabled={loading() || saving()} onClick={restore}>{t(iMap.alert.restoreThresholds)}</button></Show>
          </div>
        </form>
      </section>
    }</Show>
    <section class={'panel ' + styles.targets}>
      <div class={styles.heading}><h2>{formatMessage(iMap.alert.countTargets, { count: targets().length, limit: targetLimit })}</h2>
        <button type="button" disabled={loading() || saving() || !policy() || targets().length >= targetLimit}
          onClick={event => open(event.currentTarget)}>{t(iMap.alert.addTarget)}</button>
      </div>
      <ul><For each={targets()} fallback={<li>{t(iMap.alert.empty)}</li>}>{target => <li>
        <div><code>{target.url}</code><small>{target.created_by === 'environment' ? t(iMap.alert.migrated) : target.created_by}</small></div>
        <button type="button" disabled={loading() || saving()} onClick={event => open(event.currentTarget, target)}>{t(iMap.inventory.delete)}</button>
      </li>}</For></ul>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="alert-target-heading"
      onCancel={event => { if (saving()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <Show when={draft()} keyed>{current => <form onSubmit={sendTarget} method="post">
        <h2 id="alert-target-heading">{current.remove ? t(iMap.alert.deleteTarget) : t(iMap.alert.addTarget)}</h2>
        <Show when={current.remove} fallback={<label>{t(iMap.alert.url)}<input name="url" type="url" required maxlength="512"
          autocomplete="off" placeholder="https://hooks.example.com/alert" /></label>}>{target =>
          <p><code>{target().url}</code> {t(iMap.alert.stopReceiving)}</p>
        }</Show>
        <Show when={formIssue()}><Notice>{formIssue()}</Notice></Show>
        <div class={styles.actions}><button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>{t(iMap.common.cancel)}</button>
          <button type="submit" class="primary" disabled={saving()}>{current.remove ? t(iMap.pipeline.confirmDelete) : t(iMap.alert.add)}</button></div>
      </form>}</Show>
    </dialog>
  </>;
}
