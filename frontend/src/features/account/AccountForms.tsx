import { Show, createSignal, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';

const usernamePattern = '[A-Za-z0-9_.\\-]+';
const passwordBytes = new TextEncoder();
export const validPassword = (password: string) => {
  const bytes = passwordBytes.encode(password).length;
  return bytes >= 12 && bytes <= 1024;
};

export function SignIn(props: { username: string; notice: string; signedIn: () => Promise<void> }) {
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal('');
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setSubmitting(true);
    setError('');
    try {
      await request('/api/v1/auth/login', { method: 'POST', body: { username: fields.get('username'), password: fields.get('password') } });
      form.reset();
      await props.signedIn();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return <form class="panel login" method="post" onSubmit={submit}>
    <h1>登录 Moori</h1>
    <Show when={props.notice}><p role="status">{props.notice}</p></Show>
    <label>用户名<input name="username" value={props.username} autocomplete="username" required maxlength="64" /></label>
    <label>密码<input type="password" name="password" autocomplete="current-password" required /></label>
    <Show when={error()}><p role="alert" class="error">{error()}</p></Show>
    <button class="primary" disabled={submitting()}>{submitting() ? '正在登录…' : '登录'}</button>
  </form>;
}

export function InitialSetup(props: { signedIn: () => Promise<void>; alreadyInitialized: () => void }) {
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal('');
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    if (password !== fields.get('confirmation')) {
      setError('两次密码输入不一致。');
      return;
    }
    if (!validPassword(password)) {
      setError('密码长度须为 12 至 1024 字节。');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await request('/api/v1/auth/setup', { method: 'POST', body: { username: String(fields.get('username')).trim(), password } });
      form.reset();
      await props.signedIn();
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) props.alreadyInitialized();
      else setError(describeError(cause));
    } finally {
      setSubmitting(false);
    }
  };

  return <form class="panel login" method="post" onSubmit={submit}>
    <h1>创建管理员</h1>
    <label>管理员账号<input name="username" value="admin" required autocomplete="username" maxlength="64" pattern={usernamePattern} /></label>
    <label>密码<input name="password" type="password" required autocomplete="new-password" maxlength="1024" /></label>
    <label>确认密码<input name="confirmation" type="password" required autocomplete="new-password" maxlength="1024" /></label>
    <p class="muted">密码长度须为 12 至 1024 字节。创建后可在账户设置中修改。</p>
    <Show when={error()}><p role="alert" class="error">{error()}</p></Show>
    <button class="primary" disabled={submitting()}>{submitting() ? '正在创建管理员…' : '创建管理员并登录'}</button>
  </form>;
}

export function AccountSettings(props: { username: string; saved: (username: string) => void; confirmSession: () => Promise<void> }) {
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal('');
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const username = String(fields.get('username') || '').trim();
    const replacement = String(fields.get('replacement') || '');
    if (replacement !== fields.get('confirmation')) {
      setError('两次新密码输入不一致。');
      return;
    }
    if (replacement && !validPassword(replacement)) {
      setError('新密码长度须为 12 至 1024 字节。');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      await request('/api/v1/auth/account', { method: 'POST', body: { username, current: fields.get('current'), replacement } });
      form.reset();
      props.saved(username);
    } catch (cause) {
      setError(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      setSubmitting(false);
    }
  };

  return <form class="panel login" method="post" onSubmit={submit}>
    <h1>账户设置</h1>
    <label>账号<input name="username" value={props.username} required autocomplete="username" maxlength="64" pattern={usernamePattern} /></label>
    <label>当前密码<input name="current" type="password" required autocomplete="current-password" /></label>
    <label>新密码（留空则保持原密码）<input name="replacement" type="password" autocomplete="new-password" maxlength="1024" /></label>
    <label>确认新密码<input name="confirmation" type="password" autocomplete="new-password" maxlength="1024" /></label>
    <Show when={error()}><p role="alert" class="error">{error()}</p></Show>
    <button class="primary" disabled={submitting()}>{submitting() ? '正在保存…' : '保存并重新登录'}</button>
  </form>;
}
