import { For, Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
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
const thresholdFields = [['cpu_percent', 'CPU 阈值（%）', 100], ['memory_percent', '内存阈值（%）', 100],
  ['sustained_seconds', '持续超过（秒）', 3600]] as const;

export function AlertSettings(props: { confirmSession: () => Promise<void> }) {
  const [policy, setPolicy] = createSignal<Policy>();
  const [targets, setTargets] = createSignal<Target[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [draft, setDraft] = createSignal<{ remove?: Target }>();
  const [issue, setIssue] = createSignal('');
  const [formIssue, setFormIssue] = createSignal('');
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
    void mutate(() => request(policyAPI, { method: 'PUT', body, signal: lifetime.signal }), '告警阈值已保存。');
  };

  function restore() {
    if (!window.confirm('恢复默认告警阈值？')) return;
    void mutate(() => request(policyAPI, { method: 'DELETE', signal: lifetime.signal }), '已恢复默认阈值。');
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
      void mutate(() => request(path, { method: 'DELETE', signal: lifetime.signal }), '通知目标已删除。', true);
      return;
    }
    const value = String(new FormData(event.currentTarget).get('url') || '').trim();
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error();
    } catch {
      setFormIssue('请输入不含凭据和片段的 HTTP 或 HTTPS 地址。');
      return;
    }
    void mutate(async () => { await request(targetsAPI, { method: 'POST', body: { url: value }, signal: lifetime.signal }); },
      '通知目标已添加。', true);
  };

  onMount(() => void refresh());

  return <>
    <header class={styles.heading}><h1>告警通知</h1><button type="button" disabled={loading() || saving()} onClick={() => void refresh()}>刷新</button></header>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={policy()} keyed fallback={<p role="status">{loading() ? '正在读取告警设置…' : ''}</p>}>{settings =>
      <section class="panel">
        <h2>告警阈值</h2>
        <p>{settings.custom ? '当前使用自定义阈值。' : '当前使用默认阈值。'}</p>
        <Show when={!settings.enabled}><p class="muted">节点监控未启用，告警通知暂不运行。</p></Show>
        <form class={styles.form} onSubmit={save} method="post">
          <For each={thresholdFields}>{([name, label, max]) => <label>{label}
            <input name={name} type="number" min="1" max={max} step="1" required value={settings[name]} disabled={saving()} />
          </label>}</For>
          <div class={styles.actions}><button type="submit" class="primary" disabled={loading() || saving()}>保存阈值</button>
            <Show when={settings.custom}><button type="button" disabled={loading() || saving()} onClick={restore}>恢复默认阈值</button></Show>
          </div>
        </form>
      </section>
    }</Show>
    <section class={'panel ' + styles.targets}>
      <div class={styles.heading}><h2>通知目标（{targets().length} / {targetLimit}）</h2>
        <button type="button" disabled={loading() || saving() || !policy() || targets().length >= targetLimit}
          onClick={event => open(event.currentTarget)}>添加通知目标</button>
      </div>
      <ul><For each={targets()} fallback={<li>尚未配置通知目标。</li>}>{target => <li>
        <div><code>{target.url}</code><small>{target.created_by === 'environment' ? '环境迁移' : target.created_by}</small></div>
        <button type="button" disabled={loading() || saving()} onClick={event => open(event.currentTarget, target)}>删除</button>
      </li>}</For></ul>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="alert-target-heading"
      onCancel={event => { if (saving()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <Show when={draft()} keyed>{current => <form onSubmit={sendTarget} method="post">
        <h2 id="alert-target-heading">{current.remove ? '删除通知目标' : '添加通知目标'}</h2>
        <Show when={current.remove} fallback={<label>Webhook 地址<input name="url" type="url" required maxlength="512"
          autocomplete="off" placeholder="https://hooks.example.com/alert" /></label>}>{target =>
          <p><code>{target().url}</code> 将停止接收告警通知。</p>
        }</Show>
        <Show when={formIssue()}><p role="alert" class="error">{formIssue()}</p></Show>
        <div class={styles.actions}><button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>取消</button>
          <button type="submit" class="primary" disabled={saving()}>{current.remove ? '确认删除' : '添加'}</button></div>
      </form>}</Show>
    </dialog>
  </>;
}
