import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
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
  const [notice, setNotice] = createSignal('');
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
    if (role === 'none' && !window.confirm('撤销 ' + username + ' 的项目访问权限？')) return;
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
      setNotice('成员权限已保存。');
      setAuditKey(previous => previous + 1);
    } catch (cause) {
      await report(cause, setMemberIssue);
    } finally {
      if (!lifecycle.signal.aborted) setMemberBusy(false);
    }
  };

  return <section class={'panel ' + styles.group}>
    <details onToggle={event => { if (event.currentTarget.open && !members()) void loadMembers(); }}>
      <summary>项目成员</summary>
      <button type="button" disabled={memberBusy()} onClick={() => void loadMembers()}>刷新成员</button>
      <Show when={memberIssue()}><p role="alert" class="error">{memberIssue()}</p></Show>
      <Show when={members()}>
        <ul><For each={members()} fallback={<li>暂无项目成员。</li>}>{member => <li>{member.username} · {roleLabel[member.role]}</li>}</For></ul>
        <form class={styles.form} method="post" onSubmit={update}>
          <div class={styles.actions}>
            <label>用户名<input name="username" required maxlength="64" autocomplete="off" /></label>
            <label>项目权限<select name="role">
              <option value="viewer">只读成员</option><option value="operator">运维成员</option>
              <option value="project_admin">项目管理员</option><option value="none">撤销权限</option>
            </select></label>
            <button class="primary" type="submit" disabled={memberBusy()}>保存成员权限</button>
          </div>
        </form>
      </Show>
      <Show when={notice()}><p role="status">{notice()}</p></Show>
    </details>
    <details class={styles.group} onToggle={event => setAuditOpen(event.currentTarget.open)}>
      <summary>项目审计</summary>
      <Show when={auditOpen()}><AuditTable endpoint={path() + '/audit'} title="项目审计"
        refreshKey={auditKey()} confirmSession={props.confirmSession} /></Show>
    </details>
  </section>;
}
