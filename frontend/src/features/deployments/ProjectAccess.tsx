import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { AuditTable } from '../audit/AuditTable';
import { readPages } from '../../api/pagination';
import { projectAPI, roleLabel, type Project } from './project';
import styles from './Projects.module.css';

type Member = { username: string; role: Project['role'] };
export function ProjectAccess(props: { project: Project; confirmSession: () => Promise<void> }) {
  const [members, setMembers] = createSignal<Member[]>();
  const [auditOpen, setAuditOpen] = createSignal(false);
  const [auditKey, setAuditKey] = createSignal(0);
  const [memberBusy, setMemberBusy] = createSignal(false);
  const [memberIssue, setMemberIssue] = createSignal('');
  const [notice, setNotice] = createFeedback();
  const lifecycle = new AbortController();
  onCleanup(() => lifecycle.abort());
  const path = () => projectAPI(props.project.id);

  async function report(cause: unknown, setIssue: (text: string) => void) {
    if (lifecycle.signal.aborted) return;
    setIssue(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function loadMembers() {
    if (memberBusy()) return;
    setMemberBusy(true);
    setMemberIssue('');
    try {
      const next = await readPages<Member>(path() + '/members', lifecycle.signal);
      if (!lifecycle.signal.aborted) setMembers(next);
    } catch (cause) {
      await report(cause, setMemberIssue);
    } finally {
      if (!lifecycle.signal.aborted) setMemberBusy(false);
    }
  }

  const update: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (memberBusy()) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const username = String(fields.get('username') || '').trim();
    const role = String(fields.get('role') || 'viewer');
    if (role === 'none' && !window.confirm(formatMessage(iMap.deploy.revokeMember, { username }))) return;
    setMemberBusy(true);
    setMemberIssue('');
    setNotice('');
    try {
      await request(path() + '/members/' + encodeURIComponent(username), {
        method: 'POST', body: { role }, signal: lifecycle.signal,
      });
      if (lifecycle.signal.aborted) return;
      setMembers(previous => {
        const remaining = (previous || []).filter(member => member.username !== username);
        return role === 'none' ? remaining : [...remaining, { username, role: role as Member['role'] }];
      });
      form.reset();
      setNotice(() => t(iMap.deploy.savedMember));
      setAuditKey(previous => previous + 1);
    } catch (cause) {
      await report(cause, setMemberIssue);
    } finally {
      if (!lifecycle.signal.aborted) setMemberBusy(false);
    }
  };

  return <section class={'panel ' + styles.group}>
    <details onToggle={event => { if (event.currentTarget.open && !members()) void loadMembers(); }}>
      <summary>{t(iMap.deploy.members)}</summary>
      <button type="button" disabled={memberBusy()} onClick={() => void loadMembers()}>{t(iMap.deploy.refreshMembers)}</button>
      <Show when={memberIssue()}><Notice>{memberIssue()}</Notice></Show>
      <Show when={members()}>
        <ul><For each={members()} fallback={<li>{t(iMap.deploy.noMembers)}</li>}>{member => <li>{member.username} · {roleLabel(member.role)}</li>}</For></ul>
        <form class={styles.form} method="post" onSubmit={update}>
          <div class={styles.actions}>
            <label>{t(iMap.account.user)}<input name="username" required maxlength="64" autocomplete="off" /></label>
            <label>{t(iMap.deploy.projectRole)}<select name="role">
              <option value="viewer">{t(iMap.deploy.viewer)}</option><option value="operator">{t(iMap.deploy.operator)}</option>
              <option value="project_admin">{t(iMap.deploy.projectAdmin)}</option><option value="none">{t(iMap.deploy.revokeRole)}</option>
            </select></label>
            <button class="primary" type="submit" disabled={memberBusy()}>{t(iMap.deploy.saveRole)}</button>
          </div>
        </form>
      </Show>
      <Show when={notice()}><p role="status">{notice()}</p></Show>
    </details>
    <details class={styles.group} onToggle={event => setAuditOpen(event.currentTarget.open)}>
      <summary>{t(iMap.deploy.audit)}</summary>
      <Show when={auditOpen()}><AuditTable endpoint={path() + '/audit'} title={t(iMap.deploy.audit)}
        refreshKey={auditKey()} confirmSession={props.confirmSession} /></Show>
    </details>
  </section>;
}
