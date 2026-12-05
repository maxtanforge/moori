import { Icon } from '../../ui/components/Icon';
import { iMap } from '../../i18n/locales/generated/iMap';
import { Notice } from '../../ui/components/Notice';
import { t } from '../../i18n/locales';
import type { JSX } from '@solidjs/web';
import { Show, createSignal } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';

const usernamePattern = '[A-Za-z0-9_.\\-]+';
const passwordBytes = new TextEncoder();
export const validPassword = (password: string) => {
  const bytes = passwordBytes.encode(password).length;
  return bytes >= 12 && bytes <= 1024;
};

export function SignIn(props: { username: string; notice: string; signedIn: () => Promise<void> }) {
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal<{ message: () => string }>();
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setSubmitting(true);
    setError(undefined);
    try {
      await request('/api/v1/auth/login', { method: 'POST', body: { username: fields.get('username'), password: fields.get('password') } });
      form.reset();
      await props.signedIn();
    } catch (cause) {
      setError({ message: () => describeError(cause) });
    } finally {
      setSubmitting(false);
    }
  };

  return <form class="panel login" method="post" onSubmit={submit}>
    <span class="workspace-glyph"><Icon name="server" /></span>
    <h1>{t(iMap.account.loginHeading)}</h1>
    <Show when={props.notice}><p role="status">{props.notice}</p></Show>
    <label>{t(iMap.account.user)}<input name="username" defaultValue={props.username} autocomplete="username" required maxlength="64" /></label>
    <label>{t(iMap.account.password)}<input type="password" name="password" autocomplete="current-password" required /></label>
    <Show when={error()}>{issue => <Notice>{issue().message()}</Notice>}</Show>
    <button class="primary" disabled={submitting()}>{submitting() ? t(iMap.account.signingIn) : t(iMap.account.signIn)}</button>
  </form>;
}

export function InitialSetup(props: { signedIn: () => Promise<void>; alreadyInitialized: () => void }) {
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal<{ message: () => string }>();
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    if (password !== fields.get('confirmation')) {
      setError({ message: () => t(iMap.account.mismatch) });
      return;
    }
    if (!validPassword(password)) {
      setError({ message: () => t(iMap.account.invalidLength) });
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await request('/api/v1/auth/setup', { method: 'POST', body: { username: String(fields.get('username')).trim(), password } });
      form.reset();
      await props.signedIn();
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) props.alreadyInitialized();
      else setError({ message: () => describeError(cause) });
    } finally {
      setSubmitting(false);
    }
  };

  return <form class="panel login" method="post" onSubmit={submit}>
    <span class="workspace-glyph"><Icon name="settings" /></span>
    <h1>{t(iMap.account.setup)}</h1>
    <label>{t(iMap.account.admin)}<input name="username" defaultValue="admin" required autocomplete="username" maxlength="64" pattern={usernamePattern} /></label>
    <label>{t(iMap.account.password)}<input name="password" type="password" required autocomplete="new-password" maxlength="1024" /></label>
    <label>{t(iMap.account.confirm)}<input name="confirmation" type="password" required autocomplete="new-password" maxlength="1024" /></label>
    <p class="muted">{t(iMap.account.guidance)}</p>
    <Show when={error()}>{issue => <Notice>{issue().message()}</Notice>}</Show>
    <button class="primary" disabled={submitting()}>{submitting() ? t(iMap.account.creating) : t(iMap.account.create)}</button>
  </form>;
}

export function AccountSettings(props: { username: string; saved: (username: string) => void; confirmSession: () => Promise<void> }) {
  const [submitting, setSubmitting] = createSignal(false);
  const [error, setError] = createSignal<{ message: () => string }>();
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const username = String(fields.get('username') || '').trim();
    const replacement = String(fields.get('replacement') || '');
    if (replacement !== fields.get('confirmation')) {
      setError({ message: () => t(iMap.account.newMismatch) });
      return;
    }
    if (replacement && !validPassword(replacement)) {
      setError({ message: () => t(iMap.account.newLength) });
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await request('/api/v1/auth/account', { method: 'POST', body: { username, current: fields.get('current'), replacement } });
      form.reset();
      props.saved(username);
    } catch (cause) {
      setError({ message: () => describeError(cause) });
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      setSubmitting(false);
    }
  };

  return <form class="panel account-form" method="post" onSubmit={submit}>
    <h1>{t(iMap.account.settings)}</h1>
    <label>{t(iMap.account.name)}<input name="username" defaultValue={props.username} required autocomplete="username" maxlength="64" pattern={usernamePattern} /></label>
    <label>{t(iMap.account.current)}<input name="current" type="password" required autocomplete="current-password" /></label>
    <label>{t(iMap.account.new)}<input name="replacement" type="password" autocomplete="new-password" maxlength="1024" /></label>
    <label>{t(iMap.account.confirmNew)}<input name="confirmation" type="password" autocomplete="new-password" maxlength="1024" /></label>
    <Show when={error()}>{issue => <Notice>{issue().message()}</Notice>}</Show>
    <button class="primary" disabled={submitting()}>{submitting() ? t(iMap.account.saving) : t(iMap.account.save)}</button>
  </form>;
}
