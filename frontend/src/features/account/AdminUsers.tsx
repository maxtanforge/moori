import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { validPassword } from './AccountForms';
import styles from './AdminUsers.module.css';

type User = { id: string; username: string; platform_admin: boolean; locked_until?: string };
type Editor = { user?: User };

export function AdminUsers(props: { username: string; confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void }) {
  const [users, setUsers] = createSignal<User[]>([]);
  const [query, setQuery] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [editor, setEditor] = createSignal<Editor>();
  const [issue, setIssue] = createSignal('');
  const [formError, setFormError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const lifecycle = new AbortController();
  onCleanup(() => lifecycle.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;

  const results = createMemo(() => {
    const value = query().trim().toLowerCase();
    return users().filter(item => item.username.toLowerCase().includes(value));
  });

  async function report(cause: unknown, display: (value: string) => void) {
    if (lifecycle.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function load() {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const next = await readPages<User>('/api/v1/users', lifecycle.signal);
      if (!lifecycle.signal.aborted) setUsers(next);
    } catch (cause) {
      await report(cause, setIssue);
    } finally {
      if (!lifecycle.signal.aborted) setLoading(false);
    }
  }
  onMount(() => void load());

  function open(value: Editor, button: HTMLElement) {
    if (loading() || saving()) return;
    opener = button;
    setFormError('');
    setEditor(value);
    dialog?.showModal();
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const mode = editor();
    if (!mode || saving()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    if (password !== fields.get('confirmation')) {
      setFormError('两次密码输入不一致。');
      return;
    }
    if (!validPassword(password)) {
      setFormError('密码长度须为 12 至 1024 字节。');
      return;
    }
    const user = mode.user;
    setSaving(true);
    setFormError('');
    setNotice('');
    for (const field of form.querySelectorAll<HTMLInputElement>('input[type=password]')) field.value = '';
    try {
      await request(user ? '/api/v1/users/' + encodeURIComponent(user.id) + '/password' : '/api/v1/users', {
        method: 'POST',
        body: user ? { current: fields.get('current'), replacement: password } : { username: fields.get('username'), password },
        signal: lifecycle.signal,
      });
      if (lifecycle.signal.aborted) return;
      dialog?.close();
      setNotice(user ? '密码已重置。' : '账号已创建。');
      await load();
    } catch (cause) {
      await report(cause, setFormError);
    } finally {
      if (!lifecycle.signal.aborted) setSaving(false);
    }
  };

  return <>
    <header class={styles.heading}>
      <h1>用户管理</h1>
      <div class={styles.actions}><button type="button" onClick={() => void load()} disabled={loading() || saving()}>刷新</button>
        <button type="button" class="primary" disabled={loading() || saving()} onClick={event => open({}, event.currentTarget)}>新建用户</button>
      </div>
    </header>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <section class="panel">
      <label>搜索用户<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
      <ul class={styles.list}><For each={results()} fallback={<li>{loading() ? '正在读取用户…' : '没有匹配的用户。'}</li>}>{user =>
        <li>
          <div><strong>{user.username}</strong><small>{user.platform_admin ? '平台管理员' : '普通用户'}</small></div>
          <span>{user.locked_until && Date.parse(user.locked_until) > Date.now() ? '已锁定' : '正常'}</span>
          <Show when={user.username === props.username} fallback={
            <button type="button" aria-label={'重置密码 · ' + user.username} disabled={loading() || saving()}
              onClick={event => open({ user }, event.currentTarget)}>重置密码</button>
          }>
            <a href="/ui/account" onClick={event => props.navigate(event, '/ui/account')}>账户设置</a>
          </Show>
        </li>}</For></ul>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="user-editor"
      onCancel={event => { if (saving()) event.preventDefault(); }} onClose={() => { setEditor(undefined); opener?.focus(); }}>
      <Show when={editor()} keyed>{current => <form method="post" onSubmit={submit}>
        <h2 id="user-editor">{current.user ? '重置密码 · ' + current.user.username : '新建用户'}</h2>
        <Show when={current.user} fallback={<label>用户名<input name="username" required maxlength="64" autocomplete="off" pattern="[A-Za-z0-9_.\-]+" /></label>}>
          <label>管理员当前密码<input name="current" type="password" autocomplete="current-password" required maxlength="1024" /></label>
        </Show>
        <label>{current.user ? '新密码' : '初始密码'}<input name="password" type="password" autocomplete="new-password" required maxlength="1024" /></label>
        <label>确认密码<input name="confirmation" type="password" autocomplete="new-password" required maxlength="1024" /></label>
        <p class="muted">{current.user ? '重置后会注销该用户的旧会话并解除密码锁定。' : '新用户的项目访问权限在项目中分配。'}</p>
        <Show when={formError()}><p role="alert" class="error">{formError()}</p></Show>
        <div class={styles.actions}><button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>取消</button>
          <button type="submit" class="primary" disabled={saving()}>{current.user ? '重置密码' : '创建账号'}</button></div>
      </form>}</Show>
    </dialog>
  </>;
}
