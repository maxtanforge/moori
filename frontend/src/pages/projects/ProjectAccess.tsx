import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createFeedback } from '../../i18n/feedback';
import { formatMessage, t } from '../../i18n/locales';
import { iMap } from '../../i18n/locales/generated/iMap';
import { projectAPI, roleLabel, type Project } from '../../shared/projects/project';
import { Modal, ModalActions } from '../../ui/components/Modal';
import { Notice } from '../../ui/components/Notice';
import { TableRegion } from '../../ui/components/TableRegion';
import styles from '../../shared/projects/Projects.module.css';

type Member = { username: string; role: Project['role'] };
type Editor = { mode: 'add' } | { mode: 'edit' | 'remove'; member: Member };

export function ProjectAccess(props: { project: Project; changed: () => void; confirmSession: () => Promise<void> }) {
  const [members, setMembers] = createSignal<Member[]>();
  const [edit, setEdit] = createSignal<Editor>();
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [listIssue, setListIssue] = createFeedback();
  const [formIssue, setFormIssue] = createFeedback();
  const [notice, setNotice] = createFeedback();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const path = () => projectAPI(props.project.id) + '/members';

  async function loadMembers() {
    setLoading(true);
    setListIssue('');
    try {
      const next = await readPages<Member>(path(), lifetime.signal);
      if (!lifetime.signal.aborted) setMembers(next);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setListIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onSettled(() => void loadMembers());

  function open(editor: Editor) {
    setFormIssue('');
    setEdit(editor);
  }

  const update: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const editor = edit();
    if (!editor || saving()) return;
    const fields = new FormData(event.currentTarget);
    const username = editor.mode === 'add' ? String(fields.get('username') || '').trim() : editor.member.username;
    const role = editor.mode === 'remove' ? 'none' : String(fields.get('role') || 'viewer');
    if (!username) return;
    setSaving(true);
    setFormIssue('');
    setNotice('');
    try {
      await request(path() + '/' + encodeURIComponent(username), {
        method: 'POST', body: { role }, signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      setEdit(undefined);
      setNotice(() => t(iMap.deploy.savedMember));
      props.changed();
      await loadMembers();
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setFormIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <section class={'panel ' + styles.group}>
    <div class="section-heading">
      <h2>{t(iMap.deploy.members)}</h2>
      <div class={styles.actions}>
        <button type="button" disabled={loading() || saving()} onClick={() => void loadMembers()}>{t(iMap.deploy.refreshMembers)}</button>
        <button type="button" class="primary" disabled={loading() || saving()} onClick={() => open({ mode: 'add' })}>{t(iMap.deploy.addMember)}</button>
      </div>
    </div>
    <Show when={notice()}><p class={styles.context} role="status">{notice()}</p></Show>
    <Show when={listIssue()}><Notice>{listIssue()}</Notice></Show>
    <Show when={members()?.length} fallback={<Show when={!listIssue()}>
      <p class={styles.empty} role="status">{t(loading() ? iMap.deploy.loadingMembers : iMap.deploy.noMembers)}</p>
    </Show>}>
      <TableRegion fill class={styles.table} label={t(iMap.deploy.members)}>
        <table><thead><tr><th scope="col">{t(iMap.account.user)}</th><th scope="col">{t(iMap.deploy.projectRole)}</th>
          <th scope="col">{t(iMap.pipeline.actions)}</th></tr></thead>
          <tbody><For each={members()}>{member => <tr>
            <td class="table-text"><span class="table-value">{member.username}</span></td>
            <td class="table-compact">{roleLabel(member.role)}</td>
            <td class="table-compact"><div class={styles.actions}>
              <button type="button" disabled={loading() || saving()} onClick={() => open({ mode: 'edit', member })}>{t(iMap.deploy.editMember)}</button>
              <button type="button" disabled={loading() || saving()} onClick={() => open({ mode: 'remove', member })}>{t(iMap.deploy.removeMember)}</button>
            </div></td>
          </tr>}</For></tbody>
        </table>
      </TableRegion>
    </Show>
    <Show when={edit()} keyed>{editor => {
      const title = editor.mode === 'add' ? iMap.deploy.addMember : editor.mode === 'edit' ? iMap.deploy.editMember : iMap.deploy.removeMember;
      return <Modal open heading="project-member-editor" pending={saving()} dismiss={() => setEdit(undefined)}>
        <h2 id="project-member-editor">{t(title)}</h2>
        <form class={styles.form} method="post" onSubmit={update}>
          <Show when={editor.mode !== 'remove'} fallback={editor.mode === 'remove' && <p>
            {formatMessage(iMap.deploy.revokeMember, { username: editor.member.username })}
          </p>}>
            {editor.mode === 'add'
              ? <label>{t(iMap.account.user)}<input name="username" required autofocus maxlength="64" autocomplete="off" disabled={saving()} /></label>
              : editor.mode === 'edit' && <p><strong>{editor.member.username}</strong></p>}
            <label>{t(iMap.deploy.projectRole)}<select name="role" value={editor.mode === 'edit' ? editor.member.role : 'viewer'} disabled={saving()}>
              <option value="viewer">{t(iMap.deploy.viewer)}</option><option value="operator">{t(iMap.deploy.operator)}</option>
              <option value="project_admin">{t(iMap.deploy.projectAdmin)}</option>
            </select></label>
          </Show>
          <Show when={formIssue()}><Notice>{formIssue()}</Notice></Show>
          <ModalActions>
            <button type="button" autofocus={editor.mode === 'remove'} disabled={saving()} onClick={() => setEdit(undefined)}>{t(iMap.common.cancel)}</button>
            <button class={editor.mode === 'remove' ? 'danger' : 'primary'} type="submit" disabled={saving()}>
              {t(editor.mode === 'remove' ? iMap.deploy.removeMember : iMap.deploy.saveRole)}
            </button>
          </ModalActions>
        </form>
      </Modal>;
    }}</Show>
  </section>;
}
