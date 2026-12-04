import { Show, createEffect, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { canOperate, cancelable, deploymentLabel, projectAPI, projectLink, requestKey, type Deployment, type Project } from './project';
import styles from './Projects.module.css';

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
  const [actionError, setActionError] = createSignal('');
  const [diagnostic, setDiagnostic] = createSignal<{ text: string; title: string }>();
  const [diagnosticError, setDiagnosticError] = createSignal('');
  const [diagnosticBusy, setDiagnosticBusy] = createSignal(false);
  const lifetime = new AbortController();
  const root = () => projectLink(props.project.id, props.id);
  const path = () => projectAPI(props.project.id) + '/deployments/' + encodeURIComponent(props.id);
  const composeEditor = () => projectLink(props.project.id, props.id);
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;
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

  onMount(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!document.hidden && item() && cancelable(item()?.state) && !saving()) void refresh();
    }, 4000);
    onCleanup(() => clearInterval(timer));
  });
  onCleanup(() => lifetime.abort());

  async function diagnostics(which: 'logs' | 'health') {
    if (diagnosticBusy()) return;
    setDiagnosticBusy(true);
    setDiagnosticError('');
    setDiagnostic(undefined);
    try {
      if (which === 'logs') {
        const result = await request<Log>(path() + '/logs', { signal: lifetime.signal });
        if (!lifetime.signal.aborted) setDiagnostic({ text: (result.text || '') + (result.truncated ? '\n（日志已截断）' : ''), title: '执行日志' });
      } else {
        const target = item()?.snapshot?.target;
        if (!target) return;
        const state = await request<unknown>(projectAPI(props.project.id) + '/targets/' + encodeURIComponent(target) + '/health', { signal: lifetime.signal });
        if (!lifetime.signal.aborted) setDiagnostic({ text: JSON.stringify(state, null, 2), title: '目标状态' });
      }
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 404 && which === 'logs') setDiagnosticError('此部署暂未生成执行日志。');
      else await report(cause, setDiagnosticError);
    } finally {
      if (!lifetime.signal.aborted) setDiagnosticBusy(false);
    }
  }

  createEffect(() => {
    if (props.logs) void diagnostics('logs');
  });

  function open(next: Action, trigger: HTMLElement) {
    if (saving()) return;
    opener = trigger;
    setAction(next);
    setActionError('');
    dialog?.showModal();
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const operation = action();
    if (!operation || saving()) return;
    const note = String(new FormData(event.currentTarget).get('note') || '').trim();
    if (!note || new TextEncoder().encode(note).length > 2048) {
      setActionError('请填写操作原因，最多 2048 字节。');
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
      dialog?.close();
      setNotice(operation === 'rollback' ? '回滚请求已受理。' : '取消请求已处理，请查看当前状态。');
      props.changed();
      if (result.id && result.id !== props.id) props.go(projectLink(props.project.id, result.id));
      else await refresh();
    } catch (cause) {
      await report(cause, setActionError);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <>
    <header class={styles.heading}>
      <div>
        <a href={projectLink(props.project.id)} onClick={event => props.navigate(event, projectLink(props.project.id))}>返回部署记录</a>
        <h2>部署详情</h2><code>{props.id}</code>
      </div>
      <button type="button" disabled={reading()} onClick={() => void refresh()}>刷新</button>
    </header>
    <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={item()} fallback={<p role="status">{reading() ? '正在读取部署详情…' : ''}</p>}>{deployment =>
      <section class="panel">
        <h2>{deploymentLabel(deployment().state)}</h2>
        <dl class={styles.facts}>
          <div><dt>版本</dt><dd>{deployment().release || '—'}</dd></div>
          <div><dt>目标</dt><dd>{deployment().snapshot?.target || '—'}</dd></div>
          <div><dt>部署摘要</dt><dd><code>{deployment().digest || '—'}</code></dd></div>
          <Show when={deployment().rollback_of}><div><dt>回滚来源</dt><dd>{deployment().rollback_of}</dd></div></Show>
        </dl>
        <Show when={deployment().error}><p class="error">{deployment().error}</p></Show>
        <div class={styles.actions}>
          <a href={root() + '/logs'} onClick={event => {
            if (props.logs && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
              event.preventDefault();
              void diagnostics('logs');
            } else props.navigate(event, root() + '/logs');
          }}>执行日志</a>
          <Show when={deployment().snapshot?.target}>
            <button type="button" disabled={diagnosticBusy()} onClick={() => void diagnostics('health')}>目标状态</button>
          </Show>
          <Show when={canOperate(props.project) && cancelable(deployment().state)}>
            <button type="button" onClick={event => open('cancel', event.currentTarget)}>取消部署</button>
          </Show>
          <Show when={canOperate(props.project) && deployment().state === 'succeeded'}>
            <button type="button" onClick={event => open('rollback', event.currentTarget)}>回滚到此版本</button>
          </Show>
          <Show when={props.project.role === 'platform_admin' && deployment().snapshot}>
            <a href={'/ui/templates/new?' + new URLSearchParams({ project: props.project.id, deployment: props.id })}>另存为 Compose 模板</a>
          </Show>
          <Show when={props.project.role === 'platform_admin' && deployment().state === 'succeeded' && deployment().snapshot?.compose?.services}>
            <a href={composeEditor() + '/edit'} onClick={event => props.navigate(event, composeEditor() + '/edit')}>编辑 Compose</a>
            <a href={composeEditor() + '/redeploy'} onClick={event => props.navigate(event, composeEditor() + '/redeploy')}>重新部署</a>
          </Show>
        </div>
        <details class={styles.group}>
          <summary>部署快照</summary>
          <pre class={styles.code} tabindex="0">{JSON.stringify(deployment().snapshot, null, 2)}</pre>
        </details>
        <Show when={diagnosticBusy()}><p role="status">正在读取诊断数据…</p></Show>
        <Show when={diagnosticError()}><p class="error" role="alert">{diagnosticError()}</p></Show>
        <Show when={diagnostic()}>{value => <div class={styles.group}>
          <h2>{value().title}</h2><pre class={styles.code} tabindex="0">{value().text || '暂无内容'}</pre>
        </div>}</Show>
      </section>
    }</Show>
    <dialog ref={dialog} class={styles.dialog} aria-label="部署操作" onCancel={event => { if (saving()) event.preventDefault(); }}
      onClose={() => { setAction(undefined); opener?.focus(); }}>
      <Show when={action()} keyed>{current => <form method="post" onSubmit={submit}>
        <h2>{current === 'cancel' ? '取消部署' : '回滚到此版本'}</h2>
        <p>{current === 'cancel' ? '取消结果取决于节点当前执行阶段。' : '将为此快照创建一个新的回滚部署。'}</p>
        <label>操作原因<textarea class={styles.notes} name="note" required maxlength="2048" disabled={saving()} /></label>
        <Show when={actionError()}><p class="error" role="alert">{actionError()}</p></Show>
        <div class={styles.actions}>
          <button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>返回</button>
          <button type="submit" class="primary" disabled={saving()}>{current === 'cancel' ? '确认取消' : '确认回滚'}</button>
        </div>
      </form>}</Show>
    </dialog>
  </>;
}
