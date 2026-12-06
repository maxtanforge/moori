import { Modal, ModalActions } from '../../ui/components/Modal';
import { SettingsTable } from '../../ui/components/SettingsTable';
import { createListPages, Pagination } from '../../ui/components/Pagination';
import { iMap } from '../../i18n/locales/generated/iMap';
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

  function open(value: Editor) {
    if (loading() || saving()) return;
    setFormError('');
    setEditor(value);
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const mode = editor();
    if (!mode || saving()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = String(fields.get('password') || '');
    if (password !== fields.get('confirmation')) {
      setFormError(() => t(iMap.account.mismatch));
      return;
    }
    if (!validPassword(password)) {
      setFormError(() => t(iMap.account.invalidLength));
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
      setEditor(undefined);
      setNotice(user ? t(iMap.account.resetDone) : t(iMap.account.created));
      await load();
    } catch (cause) {
      await report(cause, setFormError);
    } finally {
      if (!lifecycle.signal.aborted) setSaving(false);
    }
  };

  const resultsPages = createListPages(results, query);
  return <>
    <PageHeader icon="user" class={styles.heading} title={t(iMap.nav.users)}>
      <div class={styles.actions}><button type="button" onClick={() => void load()} disabled={loading() || saving()}>{t(iMap.pipeline.refresh)}</button>
        <button type="button" class="primary" disabled={loading() || saving()} onClick={() => open({})}>{t(iMap.account.newUser)}</button>
      </div>
    </PageHeader>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <section class="panel">
      <div class="settings-list-tools">
        <input class="settings-resource-search" type="search" value={query()} aria-label={t(iMap.account.search)}
          placeholder={t(iMap.account.search)} onInput={event => setQuery(event.currentTarget.value)} />
      </div>
      <SettingsTable title={iMap.nav.users} columns={[iMap.account.user, iMap.account.platformRole, iMap.pipeline.status, iMap.pipeline.actions]}>
        <For each={resultsPages.items()} fallback={<tr><td colspan="4">{loading() ? t(iMap.account.loading) : t(iMap.account.noMatch)}</td></tr>}>{user =>
        <tr><td><strong>{user.username}</strong></td><td class="table-compact">{user.platform_admin ? t(iMap.account.platformAdmin) : t(iMap.account.standard)}</td><td class="table-compact">
          <span class="state-pill">{user.locked_until && Date.parse(user.locked_until) > Date.now() ? t(iMap.account.locked) : t(iMap.account.normal)}</span></td><td>
          <Show when={user.username === props.username} fallback={
            <button type="button" aria-label={t(iMap.account.resetPassword) + ' · ' + user.username} disabled={loading() || saving()}
              onClick={() => open({ user })}>{t(iMap.account.resetPassword)}</button>
          }>
            <a href="/account" onClick={event => props.navigate(event, '/account')}>{t(iMap.account.settings)}</a>
          </Show>
        </td></tr>}</For></SettingsTable>
        <Show when={resultsPages.total() > 1}><Pagination pages={resultsPages} /></Show>
    </section>
    <Modal open={!!editor()} heading="user-editor" pending={saving()} dismiss={() => setEditor(undefined)}>
      <Show when={editor()} keyed>{current => <form method="post" onSubmit={submit}>
        <h2 id="user-editor">{current.user ? t(iMap.account.resetPassword) + ' · ' + current.user.username : t(iMap.account.newUser)}</h2>
        <Show when={current.user} fallback={<label>{t(iMap.account.user)}<input name="username" required maxlength="64" autocomplete="off" pattern="[A-Za-z0-9_.\-]+" /></label>}>
          <label>{t(iMap.account.adminCurrent)}<input name="current" type="password" autocomplete="current-password" required maxlength="1024" /></label>
        </Show>
        <label>{current.user ? t(iMap.account.newPassword) : t(iMap.account.initialPassword)}<input name="password" type="password" autocomplete="new-password" required maxlength="1024" /></label>
        <label>{t(iMap.account.confirm)}<input name="confirmation" type="password" autocomplete="new-password" required maxlength="1024" /></label>
        <p class="muted">{current.user ? t(iMap.account.resetEffect) : t(iMap.account.newAccess)}</p>
        <Show when={formError()}><Notice>{formError()}</Notice></Show>
        <ModalActions><button type="button" autofocus disabled={saving()} onClick={() => setEditor(undefined)}>{t(iMap.common.cancel)}</button>
          <button type="submit" class="primary" disabled={saving()}>{current.user ? t(iMap.account.resetPassword) : t(iMap.account.createAccount)}</button></ModalActions>
      </form>}</Show>
    </Modal>
  </>;
}
