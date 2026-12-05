import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { TableRegion } from '../../ui/components/TableRegion';
import { PageHeader } from '../../ui/components/PageHeader';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { NodeChoice } from '../pipelines/data';
import { ManagedComposeEditor } from '../compose/ManagedComposeEditor';
import { DeploymentDetails } from './DeploymentDetails';
import { ProjectAccess } from './ProjectAccess';
import { canAdminister, canOperate, deploymentLabel, projectAPI, projectLink, requestKey,
  roleLabel, type CatalogItem, type Project, type ProjectRoute } from './project';
import styles from './Projects.module.css';

const identifier = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
type Navigate = (event: MouseEvent, path: string) => void;
type Shared = { navigate: Navigate; go: (path: string) => void; confirmSession: () => Promise<void> };

export function ProjectWorkspace(props: Shared & {
  route?: ProjectRoute; platformAdmin: boolean; localExecution: boolean;
}) {
  const [projects, setProjects] = createSignal<Project[]>([]);
  const [agents, setAgents] = createSignal<NodeChoice[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [create, setCreate] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [createError, setCreateError] = createFeedback();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const selected = () => props.route ? projects().find(item => item.id === props.route?.project) : projects()[0];
  const nodes = () => props.localExecution ? [{ id: 'local', generation: 1, display_name: t(iMap.pipeline.localDocker) }, ...agents()] : agents();

  async function refresh() {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      setProjects(await readPages<Project>('/api/v1/projects', lifetime.signal));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onSettled(() => void refresh());

  async function openCreate() {
    setCreate(!create());
    setCreateError('');
    if (!create()) return;
    try {
      setAgents(await readPages<NodeChoice>('/api/v1/agents', lifetime.signal));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setCreateError(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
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
    <PageHeader icon="deploy" class={styles.heading} title={t(iMap.nav.projects)}>
      <div class={styles.actions}>
        <button type="button" onClick={() => void refresh()} disabled={loading()}>{t(iMap.deploy.refreshProjects)}</button>
        <Show when={props.platformAdmin}><button type="button" class="primary" aria-expanded={create() ? "true" : "false"}
          onClick={() => void openCreate()}>{t(iMap.deploy.createTarget)}</button></Show>
      </div>
    </PageHeader>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={create()}>
      <section class="panel">
        <h2>{t(iMap.deploy.createTarget)}</h2>
        <form class={styles.form} method="post" onSubmit={addTarget}>
          <label>{t(iMap.deploy.projectId)}<input name="project" required defaultValue={selected()?.id || ''} maxlength="128" pattern={identifier} /></label>
          <label>{t(iMap.deploy.targetId)}<input name="target" required maxlength="128" pattern={identifier} /></label>
          <label>{t(iMap.pipeline.executor)}<select name="node" required>
            <option value="">{t(iMap.deploy.chooseNode)}</option><For each={nodes()}>{item => <option value={item.id}>{item.display_name || item.id}</option>}</For>
          </select></label>
          <Show when={!nodes().length}><p>{t(iMap.pipeline.noNodes)}<a href="/nodes">{t(iMap.pipeline.openNodes)}</a></p></Show>
          <Show when={createError()}><Notice>{createError()}</Notice></Show>
          <button class="primary" type="submit" disabled={saving() || !nodes().length}>{t(iMap.deploy.create)}</button>
        </form>
      </section>
    </Show>
    <Show when={projects().length} fallback={<p class={styles.empty} role="status">{loading() ? t(iMap.deploy.loadingProjects) : props.platformAdmin ?
      t(iMap.deploy.getStarted) : t(iMap.deploy.noAccess)}</p>}>
      <section class={'panel ' + styles.group}>
        <div class={styles.actions}>
          <label>{t(iMap.deploy.project)}<select value={selected()?.id || ''} onChange={event => props.go(projectLink(event.currentTarget.value))}>
            <Show when={!selected()}><option value="">{t(iMap.deploy.chooseProject)}</option></Show>
            <For each={projects()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select></label>
          <Show when={selected()}>{item => <p>{roleLabel(item().role)}</p>}</Show>
        </div>
      </section>
      <Show when={selected()} fallback={<p>{t(iMap.deploy.inaccessible)}</p>}>{item =>
        <Show when={item().id} keyed>{id => <ProjectRecords project={{ ...item(), id }} deployment={props.route?.deployment} logs={props.route?.logs} maintenance={props.route?.maintenance}
          go={props.go} navigate={props.navigate} confirmSession={props.confirmSession} />}</Show>
      }</Show>
    </Show>
  </>;
}

function ProjectRecords(props: Shared & { project: Project; deployment?: string; logs?: boolean; maintenance?: ProjectRoute['maintenance'] }) {
  const [targets, setTargets] = createSignal<CatalogItem[]>([]);
  const [releases, setReleases] = createSignal<CatalogItem[]>([]);
  const [deployments, setDeployments] = createSignal<CatalogItem[]>([]);
  const [next, setNext] = createSignal('');
  const [target, setTarget] = createSignal('');
  const [release, setRelease] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [readingRelease, setReadingRelease] = createSignal(false);
  const [submitting, setSubmitting] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [deployError, setDeployError] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const endpoint = () => projectAPI(props.project.id);
  let releaseRead: AbortController | undefined;
  let delivery: { signature: string; key: string } | undefined;

  async function report(cause: unknown, display: (message: string) => void) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function load(after = '') {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const page = await request<{ items: CatalogItem[]; next?: string }>(
        endpoint() + '/deployments?after=' + encodeURIComponent(after), { signal: lifetime.signal },
      );
      if (lifetime.signal.aborted) return;
      setDeployments(old => after ? [...old, ...page.items] : page.items);
      setNext(page.next || '');
    } catch (cause) {
      await report(cause, setIssue);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onSettled(() => {
    void load();
    if (!canOperate(props.project)) return;
    void readPages<CatalogItem>(endpoint() + '/targets', lifetime.signal).then(items => {
      if (lifetime.signal.aborted) return;
      const available = items.filter(item => item.state !== 'container');
      setTargets(available);
      setTarget(available[0]?.id || '');
    }).catch(cause => report(cause, setDeployError));
  });

  createEffect(target, selected => {
    releaseRead?.abort();
    setReleases([]);
    setRelease('');
    setReadingRelease(false);
    if (!selected) return;
    const controller = new AbortController();
    releaseRead = controller;
    setReadingRelease(true);
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    void readPages<CatalogItem>(endpoint() + '/targets/' + encodeURIComponent(selected) + '/releases', signal).then(items => {
      if (signal.aborted) return;
      const visible = items.filter(item => !item.id.startsWith('console-template-'));
      setReleases(visible);
      setRelease(visible[0]?.id || '');
    }).catch(cause => {
      if (!signal.aborted) void report(cause, setDeployError);
    }).finally(() => {
      if (!signal.aborted) setReadingRelease(false);
    });
  });

  const deploy: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (submitting() || !target() || !release()) return;
    const body = { target: target(), release: release() };
    const signature = JSON.stringify(body);
    if (delivery?.signature !== signature) delivery = { signature, key: requestKey() };
    setSubmitting(true);
    setDeployError('');
    try {
      const accepted = await request<{ id: string }>(endpoint() + '/deployments', {
        method: 'POST', body, idempotencyKey: delivery.key, signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      delivery = undefined;
      void load();
      props.go(projectLink(props.project.id, accepted.id));
    } catch (cause) {
      await report(cause, setDeployError);
    } finally {
      if (!lifetime.signal.aborted) setSubmitting(false);
    }
  };

  return <Show when={props.deployment} keyed fallback={<>
    <Show when={canOperate(props.project)}>
      <section class={'panel ' + styles.group}>
        <h2>{t(iMap.deploy.deployRelease)}</h2>
        <form class={styles.form} onSubmit={deploy} method="post">
          <div class={styles.actions}>
            <label>{t(iMap.deploy.deploymentTarget)}<select name="target" value={target()} disabled={submitting()} onChange={event => setTarget(event.currentTarget.value)}>
              <Show when={!targets().length}><option value="">{t(iMap.deploy.noTargets)}</option></Show>
              <For each={targets()}>{item => <option value={item.id}>{item.id}</option>}</For>
            </select></label>
            <label>{t(iMap.deploy.version)}<select name="release" value={release()} disabled={submitting() || readingRelease()}
              onChange={event => setRelease(event.currentTarget.value)}>
              <Show when={!releases().length}><option value="">{readingRelease() ? t(iMap.deploy.loadingReleases) : t(iMap.deploy.noReleases)}</option></Show>
              <For each={releases()}>{item => <option value={item.id}>{item.id}</option>}</For>
            </select></label>
            <button class="primary" type="submit" disabled={submitting() || !release()}>{t(iMap.deploy.submit)}</button>
          </div>
          <Show when={deployError()}><Notice>{deployError()}</Notice></Show>
        </form>
      </section>
    </Show>
    <section class={'panel ' + styles.group}>
      <div class={styles.heading}><h2>{t(iMap.deploy.history)}</h2><button type="button" disabled={loading()} onClick={() => void load()}>{t(iMap.pipeline.refreshHistory)}</button></div>
      <Show when={issue()}><Notice>{issue()}</Notice></Show>
      <Show when={deployments().length} fallback={<p role="status">{loading() ? t(iMap.deploy.loadingHistory) : t(iMap.deploy.empty)}</p>}>
        <TableRegion class={styles.table} label={t(iMap.deploy.history)}>
          <table><thead><tr><th>{t(iMap.deploy.record)}</th><th>{t(iMap.deploy.target)}</th><th>{t(iMap.deploy.version)}</th><th>{t(iMap.pipeline.status)}</th></tr></thead>
            <tbody><For each={deployments()}>{item =>
              <tr><td><a href={projectLink(props.project.id, item.id)} onClick={event => props.navigate(event, projectLink(props.project.id, item.id))}>{item.id}</a></td>
                <td>{item.target}</td><td>{item.release}</td><td>{deploymentLabel(item.state)}
                  <Show when={item.state === 'failed' || item.state === 'needs_attention'}>
                    {' · '}<a href={projectLink(props.project.id, item.id) + '/logs'} onClick={event => props.navigate(event, projectLink(props.project.id, item.id) + '/logs')}>{t(iMap.deploy.viewLogs)}</a>
                  </Show></td>
              </tr>
            }</For></tbody>
          </table>
        </TableRegion>
      </Show>
      <Show when={next()}><button type="button" disabled={loading()} onClick={() => void load(next())}>{t(iMap.pipeline.moreHistory)}</button></Show>
    </section>
    <Show when={canAdminister(props.project)}><ProjectAccess project={props.project} confirmSession={props.confirmSession} /></Show>
  </>}>{id => <Show when={props.project.role === 'platform_admin' && props.maintenance} keyed fallback={
    <DeploymentDetails project={props.project} id={id} logs={props.logs} go={props.go} navigate={props.navigate}
      changed={() => void load()} confirmSession={props.confirmSession} />
  }>{mode => <ManagedComposeEditor project={props.project.id} id={id} recreate={mode === 'redeploy'}
    go={props.go} navigate={props.navigate} confirmSession={props.confirmSession} />}</Show>}</Show>;
}
