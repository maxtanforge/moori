import { createFeedback } from '../../i18n/feedback';
import { PageHeader } from '../../ui/components/PageHeader';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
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
  const [formError, setFormError] = createFeedback();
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
  onSettled(() => void load());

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
      setFormError(() => t('account.mismatch'));
      return;
    }
    if (!validPassword(password)) {
      setFormError(() => t('account.invalidLength'));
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
      setNotice(user ? t('account.resetDone') : t('account.created'));
      await load();
    } catch (cause) {
      await report(cause, setFormError);
    } finally {
      if (!lifecycle.signal.aborted) setSaving(false);
    }
  };

  return <>
    <PageHeader class={styles.heading} title={t('nav.users')}>
      <div class={styles.actions}><button type="button" onClick={() => void load()} disabled={loading() || saving()}>{t('pipeline.refresh')}</button>
        <button type="button" class="primary" disabled={loading() || saving()} onClick={event => open({}, event.currentTarget)}>{t('account.newUser')}</button>
      </div>
    </PageHeader>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <section class="panel">
      <label>{t('account.search')}<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
      <ul class={styles.list}><For each={results()} fallback={<li>{loading() ? t('account.loading') : t('account.noMatch')}</li>}>{user =>
        <li>
          <div><strong>{user.username}</strong><small>{user.platform_admin ? t('account.platformAdmin') : t('account.standard')}</small></div>
          <span>{user.locked_until && Date.parse(user.locked_until) > Date.now() ? t('account.locked') : t('account.normal')}</span>
          <Show when={user.username === props.username} fallback={
            <button type="button" aria-label={t('account.resetPassword') + ' · ' + user.username} disabled={loading() || saving()}
              onClick={event => open({ user }, event.currentTarget)}>{t('account.resetPassword')}</button>
          }>
            <a href="/account" onClick={event => props.navigate(event, '/account')}>{t('account.settings')}</a>
          </Show>
        </li>}</For></ul>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="user-editor"
      onCancel={event => { if (saving()) event.preventDefault(); }} onClose={() => { setEditor(undefined); opener?.focus(); }}>
      <Show when={editor()} keyed>{current => <form method="post" onSubmit={submit}>
        <h2 id="user-editor">{current.user ? t('account.resetPassword') + ' · ' + current.user.username : t('account.newUser')}</h2>
        <Show when={current.user} fallback={<label>{t('account.user')}<input name="username" required maxlength="64" autocomplete="off" pattern="[A-Za-z0-9_.\-]+" /></label>}>
          <label>{t('account.adminCurrent')}<input name="current" type="password" autocomplete="current-password" required maxlength="1024" /></label>
        </Show>
        <label>{current.user ? t('account.newPassword') : t('account.initialPassword')}<input name="password" type="password" autocomplete="new-password" required maxlength="1024" /></label>
        <label>{t('account.confirm')}<input name="confirmation" type="password" autocomplete="new-password" required maxlength="1024" /></label>
        <p class="muted">{current.user ? t('account.resetEffect') : t('account.newAccess')}</p>
        <Show when={formError()}><Notice>{formError()}</Notice></Show>
        <div class={styles.actions}><button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>{t('common.cancel')}</button>
          <button type="submit" class="primary" disabled={saving()}>{current.user ? t('account.resetPassword') : t('account.createAccount')}</button></div>
      </form>}</Show>
    </dialog>
  </>;
}
