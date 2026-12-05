import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { dateFormatter, formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { operationLabel } from '../operations/nodeOperations';
import type { Container } from '../inventory/container';
import { WorkflowGuide } from './WorkflowGuide';
import { BindingReview } from './PipelineEditor';
import { environmentAPI, environmentLink, pipelinePath, saveGrant, type BindingDecision, type BindingImpact, type Environment, type EnvironmentIssue, type Token } from './data';
import styles from './PipelineEnvironment.module.css';

type Run = {
  id: string; kind: string; state: string; source: string; created_at: string;
  release?: string; commit?: string; image?: string; digest?: string;
  credential_id?: string; error?: string; images?: Record<string, string>; run_url?: string;
};
const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

function safeURL(value?: string) {
  if (!value) return '';
  try {
    const address = new URL(value);
    return address.protocol === 'https:' || address.protocol === 'http:' ? address.href : '';
  } catch {
    return '';
  }
}

function RunHistory(props: { endpoint: string; title: string; confirmSession: () => Promise<void> }) {
  const [runs, setRuns] = createSignal<Run[]>([]);
  const [next, setNext] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());

  async function load(after = '') {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const params = new URL(props.endpoint, location.origin);
      params.searchParams.set('after', after);
      const page = await request<{ items: Run[]; next?: string }>(params.pathname + params.search, { signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      setRuns(previous => after ? [...previous, ...page.items] : page.items);
      setNext(page.next || '');
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onSettled(() => void load());
  return <div class={styles.history}>
    <div class={styles.heading}><h2>{props.title}</h2><button type="button" disabled={loading()} onClick={() => void load()}>{t(iMap.pipeline.refreshHistory)}</button></div>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <For each={runs()} fallback={<p role="status">{loading() ? t(iMap.pipeline.loadingHistory) : t(iMap.pipeline.emptyHistory)}</p>}>{item =>
      <details class={styles.run}>
        <summary>{item.release || item.image || item.id} · {operationLabel(item.state)} · {date.format(new Date(item.created_at))}</summary>
        <dl class={styles.facts}>
          <div><dt>{t(iMap.pipeline.jobId)}</dt><dd><code>{item.id}</code></dd></div>
          <div><dt>{t(iMap.pipeline.source)}</dt><dd>{item.source}</dd></div>
          <Show when={item.credential_id}><div><dt>{t(iMap.pipeline.token)}</dt><dd>{item.credential_id}</dd></div></Show>
          <Show when={item.digest}><div><dt>{t(iMap.pipeline.digest)}</dt><dd><code>{item.digest}</code></dd></div></Show>
          <Show when={item.commit}><div><dt>{t(iMap.pipeline.commit)}</dt><dd><code>{item.commit}</code></dd></div></Show>
          <For each={Object.entries(item.images || {})}>{([service, image]) => <div><dt>{service}</dt><dd><code>{image}</code></dd></div>}</For>
        </dl>
        <Show when={item.error}><p class="error">{item.error}</p></Show>
        <Show when={safeURL(item.run_url)}>{url => <a href={url()} target="_blank" rel="noopener noreferrer">{t(iMap.pipeline.openRun)}</a>}</Show>
      </details>
    }</For>
    <Show when={next()}><button type="button" disabled={loading()} onClick={() => void load(next())}>{t(iMap.pipeline.moreHistory)}</button></Show>
  </div>;
}

export function PipelineEnvironment(props: {
  target: Environment; tokens: Token[];
  confirmSession: () => Promise<void>; go: (path: string, replace?: boolean) => void;
  navigate: (event: MouseEvent, path: string) => void; refreshed: () => Promise<void>; removed: () => void;
}) {
  const [removing, setRemoving] = createSignal(false);
  const [authorizing, setAuthorizing] = createSignal(false);
  const [showGrant, setShowGrant] = createSignal(false);
  const [token, setToken] = createSignal('');
  const [permission, setPermission] = createSignal('deploy');
  const [impact, setImpact] = createSignal<BindingImpact>();
  const [issue, setIssue] = createFeedback();
  const [deleteError, setDeleteError] = createSignal('');
  const [notice, setNotice] = createFeedback();
  const [containerRuns, setContainerRuns] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const activeTokens = () => props.tokens.filter(item => !item.revoked && Date.parse(item.expires_at) > Date.now());
  const editPath = () => environmentLink(props.target) + '/edit';
  const path = () => environmentAPI(props.target.target);
  const standalone = () => props.target.kind === 'container';
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;

  async function failure(cause: unknown, display: (text: string) => void) {
    if (lifetime.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function remove(decision?: BindingDecision) {
    if (removing()) return;
    setRemoving(true);
    setDeleteError('');
    try {
      await request(path(), { method: 'DELETE', body: { before: props.target, decision }, signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      dialog?.close();
      props.removed();
    } catch (cause) {
      if (cause instanceof APIError && !lifetime.signal.aborted) {
        const data = cause.data as EnvironmentIssue | undefined;
        if (data?.impact) setImpact(data.impact);
      }
      await failure(cause, setDeleteError);
    } finally {
      if (!lifetime.signal.aborted) setRemoving(false);
    }
  }

  function selectToken(id: string) {
    setToken(id);
    const grant = activeTokens().find(item => item.id === id)?.grants?.find(item => item.instance_id === props.target.instance_id);
    setPermission(grant ? grant.allow_publish ? 'publish' : 'deploy' : 'deploy');
  }

  const authorize: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const id = token();
    if (authorizing() || !activeTokens().some(item => item.id === id)) return;
    setAuthorizing(true);
    setIssue('');
    setNotice('');
    try {
      await saveGrant(id, props.target, permission());
      if (lifetime.signal.aborted) return;
      setShowGrant(false);
      setNotice(() => t(iMap.pipeline.savedGrant));
      await props.refreshed();
    } catch (cause) {
      await failure(cause, setIssue);
    } finally {
      if (!lifetime.signal.aborted) setAuthorizing(false);
    }
  };

  async function viewLogs() {
    const target = props.target;
    setIssue('');
    try {
      const snapshot = await request<{ stale?: boolean; generation: number; overview?: { available: boolean; containers?: Container[] } }>(
        '/api/v1/nodes/' + encodeURIComponent(target.node) + '/resources', { signal: lifetime.signal },
      );
      if (lifetime.signal.aborted) return;
      const item = snapshot.overview?.containers?.find(container => container.name === target.container && !container.compose_project);
      if (snapshot.stale || snapshot.generation !== target.generation || !snapshot.overview?.available || !item?.full_id || !/^[a-f0-9]{64}$/.test(item.full_id)) {
        setIssue(() => t(iMap.pipeline.missingContainer));
        return;
      }
      props.go('/nodes/' + encodeURIComponent(target.node) + '/containers/' + item.full_id + '/logs');
    } catch (cause) {
      await failure(cause, setIssue);
    }
  }

  return <>
    <header class={styles.heading}>
      <div><a href={pipelinePath} onClick={event => props.navigate(event, pipelinePath)}>{t(iMap.pipeline.back)}</a>
        <h1>{props.target.project} / {props.target.target}</h1></div>
      <div class={styles.actions}>
        <Show when={!props.target.declaration_source}><a href={editPath()} onClick={event => props.navigate(event, editPath())}>{t(iMap.pipeline.editEnv)}</a></Show>
        <button type="button" onClick={event => {
          opener = event.currentTarget; setImpact(undefined); setDeleteError(''); dialog?.showModal();
        }}>{t(iMap.pipeline.removeEnv)}</button>
      </div>
    </header>
    <section class="panel">
      <h2>{t(iMap.pipeline.binding)}</h2>
      <dl class={styles.facts}>
        <div><dt>{t(iMap.pipeline.deploymentKind)}</dt><dd>{standalone() ? t(iMap.pipeline.standalone) : 'Compose'}</dd></div>
        <div><dt>{t(iMap.pipeline.executor)}</dt><dd>{props.target.node || t(iMap.pipeline.unbound)} · {formatMessage(iMap.pipeline.nodeGeneration, { generation: props.target.generation ?? '—' })}</dd></div>
        <Show when={props.target.assignment_mismatch}><div><dt>{t(iMap.pipeline.actualAssignment)}</dt><dd>{props.target.assigned_node || t(iMap.pipeline.unassigned)} · {formatMessage(iMap.pipeline.nodeGeneration, { generation: props.target.assigned_generation ?? '—' })}</dd></div></Show>
        <Show when={props.target.declaration_source}><div><dt>{t(iMap.pipeline.declareSource)}</dt><dd>{props.target.declaration_source}</dd></div></Show>
        <Show when={props.target.revision}><div><dt>{t(iMap.pipeline.revision)}</dt><dd>{props.target.revision}</dd></div></Show>
        <Show when={standalone()}>
          <div><dt>{t(iMap.pipeline.container)}</dt><dd>{props.target.container}</dd></div>
          <div><dt>{t(iMap.pipeline.registryHost)}</dt><dd>{props.target.repository}</dd></div>
          <div><dt>{t(iMap.pipeline.registryCredential)}</dt><dd>{props.target.registry_id || t(iMap.pipeline.automatic)}</dd></div>
        </Show>
      </dl>
    </section>
    <section class="panel">
      <div class={styles.heading}>
        <h2>{t(iMap.pipeline.pipelineTokens)}</h2>
        <div class={styles.actions}>
          <a href={pipelinePath + '/tokens'} onClick={event => props.navigate(event, pipelinePath + '/tokens')}>{t(iMap.pipeline.manageTokens)}</a>
          <button type="button" disabled={!activeTokens().length}
            onClick={() => { setShowGrant(!showGrant()); selectToken(''); }}>{t(iMap.pipeline.grantExisting)}</button>
        </div>
      </div>
      <ul><For each={activeTokens().filter(item => item.grants?.some(grant => grant.instance_id === props.target.instance_id))}
        fallback={<li>{t(iMap.pipeline.noEnvironmentToken)}</li>}>{item =>
        <li><code>{item.id}</code> · {item.grants?.find(grant => grant.instance_id === props.target.instance_id)?.allow_publish ? t(iMap.pipeline.publish) : t(iMap.pipeline.deploy)}</li>
      }</For></ul>
      <Show when={showGrant()}>
        <form class={styles.form} method="post" onSubmit={authorize}>
          <label>{t(iMap.pipeline.token)}<select name="token" required value={token()} onChange={event => selectToken(event.currentTarget.value)}>
            <option value="">{t(iMap.pipeline.chooseToken)}</option><For each={activeTokens()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select></label>
          <label>{t(iMap.pipeline.permission)}<select name="permission" value={permission()} onChange={event => setPermission(event.currentTarget.value)}>
            <option value="deploy">{t(iMap.pipeline.deploy)}</option><Show when={!standalone()}><option value="publish">{t(iMap.pipeline.publish)}</option></Show><option value="none">{t(iMap.pipeline.withdrawAccess)}</option>
          </select></label>
          <button type="submit" class="primary" disabled={authorizing()}>{t(iMap.pipeline.saveGrant)}</button>
        </form>
      </Show>
      <Show when={notice()}><p role="status">{notice()}</p></Show>
    </section>
    <section class="panel">
      <WorkflowGuide target={props.target} />
    </section>
    <section class="panel">
      <Show when={standalone()}><div class={styles.actions}>
        <button type="button" onClick={() => void viewLogs()}>{t(iMap.pipeline.containerLogs)}</button>
        <button type="button" onClick={() => setContainerRuns(!containerRuns())}>{t(iMap.pipeline.containerRuns)}</button>
      </div></Show>
      <Show when={issue()}><Notice>{issue()}</Notice></Show>
      <RunHistory endpoint={path() + '/runs'} title={t(iMap.pipeline.releaseHistory)} confirmSession={props.confirmSession} />
      <Show when={containerRuns() && props.target.container}>
        <RunHistory endpoint={'/api/v1/nodes/' + encodeURIComponent(props.target.node) + '/container-deployment-runs/' +
          encodeURIComponent(props.target.container!) + '?generation=' + props.target.generation}
          title={t(iMap.pipeline.containerHistory)} confirmSession={props.confirmSession} />
      </Show>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="delete-environment"
      onCancel={event => { if (removing()) event.preventDefault(); }}
      onClose={() => opener?.focus()}>
      <h2 id="delete-environment">{t(iMap.pipeline.removeEnv)} · {props.target.project} / {props.target.target}</h2>
      <p>{t(iMap.pipeline.removeConsequences)}</p>
      <Show when={deleteError()}><Notice>{deleteError()}</Notice></Show>
      <Show when={impact()} fallback={<button type="button" class={styles.danger} disabled={removing()} onClick={() => void remove()}>{t(iMap.pipeline.confirmRemove)}</button>}>
        {current => <BindingReview impact={current()} busy={removing()} label={t(iMap.pipeline.resolveAndRemove)} confirm={decision => void remove(decision)} />}
      </Show>
      <button type="button" autofocus disabled={removing()} onClick={() => dialog?.close()}>{t(iMap.pipeline.cancel)}</button>
    </dialog>
  </>;
}
