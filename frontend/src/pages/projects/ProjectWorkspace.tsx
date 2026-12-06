import { useLocation } from '@solidjs/router';
import { createHistoryPage } from '../../api/historyPage';
import { Pagination } from '../../ui/components/Pagination';
import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { TableRegion } from '../../ui/components/TableRegion';
import { Modal, ModalActions } from '../../ui/components/Modal';
import { AuditTable } from '../../shared/audit/AuditTable';
import { PageHeader } from '../../ui/components/PageHeader';
import { dateFormatter, formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Match, Show, Switch, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { NodeChoice } from '../../shared/pipelines/data';
import { ManagedComposeEditor } from './ManagedComposeEditor';
import { DeploymentDetails } from './DeploymentDetails';
import { ProjectRelease } from './ProjectRelease';
import { ProjectAccess } from './ProjectAccess';
import { canAdminister, canOperate, deploymentLabel, projectAPI, projectLink,
  roleLabel, type CatalogItem, type Project, type ProjectRoute } from '../../shared/projects/project';
import styles from '../../shared/projects/Projects.module.css';

const identifier = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const submittedAt = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
const views = [
  ['deployments', iMap.deploy.viewDeployments],
  ['members', iMap.deploy.members],
  ['audit', iMap.deploy.audit],
] as const;

type Navigate = (event: MouseEvent, path: string) => void;
type Shared = { navigate: Navigate; go: (path: string) => void; confirmSession: () => Promise<void> };

export default function ProjectWorkspace(props: Shared & {
  route?: ProjectRoute; platformAdmin: boolean; localExecution: boolean;
}) {
  const location = useLocation();
  const [projects, setProjects] = createSignal<Project[]>([]);
  const [agents, setAgents] = createSignal<NodeChoice[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [readingNodes, setReadingNodes] = createSignal(false);
  const [create, setCreate] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [createError, setCreateError] = createFeedback();
  const [notice, setNotice] = createFeedback();
  const [targetRevision, setTargetRevision] = createSignal(0);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const selected = () => props.route ? projects().find(item => item.id === props.route?.project) : projects()[0];
  const nodes = () => props.localExecution ? [{ id: 'local', generation: 1, display_name: t(iMap.pipeline.localDocker) }, ...agents()] : agents();

  const view = () => {
    const project = selected();
    if (!project || props.route?.deployment || !canAdminister(project)) return 'deployments';
    const requested = new URLSearchParams(location.search).get('view');
    return requested === 'members' || requested === 'audit' ? requested : 'deployments';
  };
  const viewLink = (project: string, item: string) => projectLink(project) + (item === 'deployments' ? '' : '?view=' + item);

  let catalogRead: AbortController | undefined;
  async function refresh() {
    catalogRead?.abort();
    const controller = new AbortController();
    catalogRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    setLoading(true);
    setIssue('');
    try {
      const updated = await readPages<Project>('/api/v1/projects', signal);
      if (!signal.aborted) setProjects(updated);
    } catch (cause) {
      if (signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  onSettled(() => void refresh());

  async function openCreate() {
    if (create() || readingNodes()) return;
    setCreate(true);
    setCreateError('');
    setNotice('');
    setReadingNodes(true);
    try {
      const updated = await readPages<NodeChoice>('/api/v1/agents', lifetime.signal);
      if (!lifetime.signal.aborted) setAgents(updated);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setCreateError(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setReadingNodes(false);
    }
  }

  const addTarget: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (saving()) return;
    const fields = new FormData(event.currentTarget);
    const node = nodes().find(item => item.id === fields.get('node'));
    if (!node) return;
    const project = String(fields.get('project') || '').trim();
    const target = String(fields.get('target') || '').trim();
    setSaving(true);
    setCreateError('');
    try {
      await request('/api/v1/targets', {
        method: 'POST', body: { project, target, ...(node.id === 'local' ? { local: true } : { agent: node.id, generation: node.generation }) },
        signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      setCreate(false);
      setNotice(() => formatMessage(iMap.deploy.targetCreated, { target }));
      setTargetRevision(value => value + 1);
      await refresh();
      props.go(projectLink(project));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setCreateError(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <>
    <Show when={!props.route?.logs}><PageHeader icon="deploy" class={styles.heading} title={t(iMap.nav.projects)}>
      <div class={styles.actions}>
        <button type="button" onClick={() => void refresh()} disabled={loading()}>{t(iMap.deploy.refreshProjects)}</button>
        <Show when={props.platformAdmin && !props.route?.deployment && view() === 'deployments'}>
          <button type="button" class="primary" onClick={() => void openCreate()}>{t(iMap.deploy.createTarget)}</button>
        </Show>
      </div>
    </PageHeader></Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p class={styles.context} role="status">{notice()}</p></Show>
    <Show when={create()}>
      <Modal open heading="create-project-target" pending={saving()} dismiss={() => setCreate(false)}>
        <h2 id="create-project-target">{t(iMap.deploy.createTarget)}</h2>
        <form class={styles.form} method="post" onSubmit={addTarget}>
          <label>{t(iMap.deploy.projectId)}<input name="project" required autofocus defaultValue={selected()?.id || ''} maxlength="128" pattern={identifier} disabled={saving()} /></label>
          <label>{t(iMap.deploy.targetId)}<input name="target" required maxlength="128" pattern={identifier} disabled={saving()} /></label>
          <label>{t(iMap.pipeline.executor)}<select name="node" required disabled={readingNodes() || saving()}>
            <option value="">{t(iMap.deploy.chooseNode)}</option><For each={nodes()}>{item => <option value={item.id}>{item.display_name || item.id}</option>}</For>
          </select></label>
          <Show when={readingNodes()}><p role="status">{t(iMap.inventory.loadingNode)}</p></Show>
          <Show when={!readingNodes() && !nodes().length}><p>{t(iMap.pipeline.noNodes)}{' '}<a href="/nodes" onClick={event => props.navigate(event, '/nodes')}>{t(iMap.pipeline.openNodes)}</a></p></Show>
          <Show when={createError()}><Notice>{createError()}</Notice></Show>
          <ModalActions>
            <button type="button" disabled={saving()} onClick={() => setCreate(false)}>{t(iMap.common.cancel)}</button>
            <button class="primary" type="submit" disabled={saving() || readingNodes() || !nodes().length}>{t(iMap.deploy.create)}</button>
          </ModalActions>
        </form>
      </Modal>
    </Show>
    <Show when={projects().length} fallback={<Show when={!issue()}>
      <p class={styles.empty} role="status">{loading() ? t(iMap.deploy.loadingProjects) : props.platformAdmin ? t(iMap.deploy.getStarted) : t(iMap.deploy.noAccess)}</p>
    </Show>}>
      <Show when={!props.route?.logs}><section class={'panel ' + styles.projectBar}>
        <div class={styles.projectSelection}>
          <label><span>{t(iMap.deploy.project)}</span><select value={selected()?.id || ''} onChange={event => props.go(projectLink(event.currentTarget.value))}>
            <Show when={!selected()}><option value="">{t(iMap.deploy.chooseProject)}</option></Show>
            <For each={projects()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select></label>
          <Show when={selected()}>{item => <span class={styles.role}>{roleLabel(item().role)}</span>}</Show>
        </div>
        <Show when={selected() && canAdminister(selected()!)}>
          <nav class={styles.viewNav} aria-label={t(iMap.deploy.projectViews)}>
            <For each={views}>{([item, label]) => {
              const path = () => viewLink(selected()!.id, item);
              return <a href={path()} aria-current={view() === item ? 'page' : undefined}
                onClick={event => props.navigate(event, path())}>{t(label)}</a>;
            }}</For>
          </nav>
        </Show>
      </section></Show>
      <Show when={selected()} fallback={<p class={styles.empty}>{t(iMap.deploy.inaccessible)}</p>}>{item =>
        <Show when={item().id} keyed>{id =>
          <Switch>
            <Match when={view() === 'members'}><ProjectAccess project={item()} changed={() => void refresh()} confirmSession={props.confirmSession} /></Match>
            <Match when={view() === 'audit'}><section class={'panel ' + styles.group}>
              <AuditTable endpoint={projectAPI(id) + '/audit'} title={t(iMap.deploy.audit)} showHeading confirmSession={props.confirmSession} />
            </section></Match>
            <Match when={view() === 'deployments'}>
              <ProjectRecords project={item()} deployment={props.route?.deployment} logs={props.route?.logs}
                maintenance={props.route?.maintenance} targetRevision={targetRevision()} go={props.go} navigate={props.navigate} confirmSession={props.confirmSession} />
            </Match>
          </Switch>
        }</Show>
      }</Show>
    </Show>
  </>;
}

function ProjectRecords(props: Shared & { project: Project; deployment?: string; logs?: boolean; maintenance?: ProjectRoute['maintenance']; targetRevision: number }) {
  const pages = createHistoryPage<CatalogItem>(() => projectAPI(props.project.id) + '/deployments', props.confirmSession);
  const { loading, issue, load } = pages;
  const deployments = () => pages.records().items;

  return <Show when={props.deployment} keyed fallback={<>
    <Show when={canOperate(props.project)}>
      <ProjectRelease project={props.project.id} refreshKey={props.targetRevision} platformAdmin={props.project.role === 'platform_admin'}
        confirmSession={props.confirmSession} navigate={props.navigate} accepted={id => {
          void load(['']);
          props.go(projectLink(props.project.id, id));
        }} />
    </Show>
    <section class={'panel ' + styles.group}>
      <div class="section-heading"><h2>{t(iMap.deploy.history)}</h2><button type="button" disabled={loading()} onClick={() => void load()}>{t(iMap.pipeline.refreshHistory)}</button></div>
      <Show when={issue()}><Notice>{issue()}</Notice></Show>
      <Show when={deployments().length} fallback={<Show when={!issue()}>
        <p class={styles.empty} role="status">{loading() ? t(iMap.deploy.loadingHistory) : t(iMap.deploy.empty)}</p>
      </Show>}>
        <TableRegion fill class={styles.table + " " + styles.projectHistory} label={t(iMap.deploy.history)}>
          <table><thead><tr><th scope="col">{t(iMap.deploy.version)}</th><th scope="col">{t(iMap.deploy.target)}</th>
            <th scope="col">{t(iMap.pipeline.status)}</th><th scope="col">{t(iMap.operation.submitted)}</th></tr></thead>
            <tbody><For each={deployments()}>{item => {
              const details = () => projectLink(props.project.id, item.id);
              const created = item.created_at && Number.isFinite(Date.parse(item.created_at)) ? new Date(item.created_at) : undefined;
              return <tr>
                <td class="table-text"><a class="table-value" href={details()} onClick={event => props.navigate(event, details())}>{item.release || item.id}</a>
                  <Show when={item.release}><small class={styles.recordID + " " + styles.recordKey}><code title={item.id}>{item.id.slice(0, 12)}</code></small></Show>
                  <small class={styles.recordContext}>
                    <span>{item.target || '—'}</span>
                    <Show when={created}>{time => <time datetime={item.created_at}>{submittedAt.format(time())}</time>}</Show>
                  </small>
                </td>
                <td class="table-text"><span class="table-value">{item.target || '—'}</span></td>
                <td class="table-compact">
                  <span class={styles.status} data-state={item.state}>{deploymentLabel(item.state)}</span>
                  <Show when={item.state === 'failed' || item.state === 'needs_attention'}>
                    <small class={styles.recordID}><a href={details() + '/logs'} onClick={event => props.navigate(event, details() + '/logs')}>{t(iMap.deploy.viewLogs)}</a></small>
                  </Show>
                </td>
                <td class="table-compact">
                  <Show when={created} fallback="—">{time =>
                    <time datetime={item.created_at}>{submittedAt.format(time())}</time>
                  }</Show>
                </td>
              </tr>;
            }}</For></tbody>
          </table>
        </TableRegion>
        <Show when={pages.page() > 1 || pages.hasNext()}><Pagination pages={pages} /></Show>
      </Show>
    </section>
  </>}>{id => <Show when={props.project.role === 'platform_admin' && props.maintenance} keyed fallback={
    <DeploymentDetails project={props.project} id={id} logs={props.logs} go={props.go} navigate={props.navigate}
      changed={() => void load()} confirmSession={props.confirmSession} />
  }>{mode => <ManagedComposeEditor project={props.project.id} id={id} recreate={mode === 'redeploy'}
    go={props.go} navigate={props.navigate} confirmSession={props.confirmSession} />}</Show>}</Show>;
}
