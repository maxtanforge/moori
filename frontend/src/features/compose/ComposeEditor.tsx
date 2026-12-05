import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationLabel, pending, submit, waitForOperation, type NodeIdentity } from '../operations/nodeOperations';
import { composeNamePattern, managedCompose, type ComposeSource, type Image, type Volume, type Network, type ResourceResult } from '../inventory/resources';
import type { Container } from '../inventory/container';
import { AdoptCompose } from './AdoptCompose';
import styles from './ComposeEditor.module.css';

const encoder = new TextEncoder();
const normalized = (value: string) => value.replace(/\r\n?/g, '\n');

export function ComposeEditor(props: {
  project?: string; node: NodeIdentity; root: string; management: boolean;
  containers: Container[]; images: Image[]; volumes: Volume[]; networks: Network[]; supports: (action: string) => boolean;
  changed: () => void; confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [project, setProject] = createSignal(props.project || '');
  const [source, setSource] = createSignal<ComposeSource>();
  const [sourceGeneration, setSourceGeneration] = createSignal(0);
  const [file, setFile] = createSignal('');
  const [yaml, setYAML] = createSignal('');
  const [recreate, setRecreate] = createSignal(false);
  const [notice, setNotice] = createFeedback();
  const [issue, setIssue] = createFeedback();
  const [loading, setLoading] = createSignal(false);
  const [created, setCreated] = createSignal('');
  const [preview, setPreview] = createSignal<{
    command: NonNullable<NodeCommand['compose_source']>; plan: ComposeSource;
  }>();
  const job = createNodeJob<ResourceResult>(() => props.node, props.confirmSession);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const list = props.root + '/compose';
  const back = () => props.project ? list + '/' + encodeURIComponent(props.project) : list;
  const current = () => normalized(source()?.files?.find(item => item.path === file())?.content || '');
  const dirty = () => !created() && (props.project ? yaml() !== current() : !!(project() || yaml()));
  const freshSource = () => sourceGeneration() === props.node.generation;
  const can = (action: string) => props.management && props.supports(action);

  onSettled(() => {
    window.addEventListener('beforeunload', event => {
      if (!dirty() || job.busy()) return;
      event.preventDefault();
      event.returnValue = '';
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (dirty() && !window.confirm(t('compose.leaveDraft'))) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  async function readSource() {
    const target = props.project;
    if (!target || loading() || job.blocked() || !can('compose.source-read')) return;
    if (dirty() && !window.confirm(t('compose.reloadDraft'))) return;
    setLoading(true);
    setIssue('');
    setNotice('');
    setPreview(undefined);
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(45000)]);
    const node = props.node;
    try {
      const result = await waitForOperation(node, await submit<ResourceResult>(node, {
        action: 'compose.source-read', target,
      }, signal), signal);
      if (result.state !== 'succeeded') throw new Error(result.error || t('compose.missingSource'));
      if (signal.aborted) return;
      if (node.generation !== props.node.generation) throw new Error(t('compose.nodeChanged'));
      if (!result.result?.compose_source?.files?.length) throw new Error(t('compose.missingAuthorizedSource'));
      setSourceGeneration(node.generation);
      setSource(result.result.compose_source);
      const first = result.result.compose_source.files[0];
      setFile(first.path);
      setYAML(normalized(first.content || ''));
    } catch (error) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  let loaded = false;
  createEffect(() => props.project && can('compose.source-read'), () => {
    if (!loaded && props.project && can('compose.source-read')) {
      loaded = true;
      void readSource();
    }
  });

  function selectFile(path: string) {
    setFile(path);
    setYAML(normalized(source()?.files?.find(entry => entry.path === path)?.content || ''));
    setPreview(undefined);
  }

  const validate: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    if (job.blocked() || loading()) return;
    setIssue('');
    setNotice('');
    setPreview(undefined);
    const fields = new FormData(event.currentTarget);
    const name = String(props.project || fields.get('project') || '').trim();
    const content = String(fields.get('content') || '');
    if (!content.trim() || encoder.encode(content).length > 65536) {
      setIssue(() => t('compose.invalidYaml64'));
      return;
    }
    if (!props.project) {
      if (!composeNamePattern.test(name) || managedCompose.test(name)) {
        setIssue(() => t('compose.invalidProject'));
        return;
      }
      if (!can('compose.source-create')) return;
      void job.execute({ action: 'compose.source-create', target: name,
        compose_source: { path: 'compose.yaml', revision: '', content },
      }, () => {
        setCreated(name);
        props.changed();
        setNotice(() => t('compose.created'));
      }, 960000);
      return;
    }
    const revision = source()?.revision;
    if (!file() || !revision || !freshSource() || !can('compose.source-preview')) return;
    const edit = { path: file(), revision, content };
    void job.execute({ action: 'compose.source-preview', target: name, compose_source: edit }, result => {
      if (result?.compose_source) setPreview({ command: edit, plan: result.compose_source });
      else setIssue(() => t('compose.missingPreview'));
    });
  };

  function publish(deploy: boolean) {
    const selected = preview();
    const action = deploy ? 'compose.source-deploy' : 'compose.source-save';
    if (!selected || job.blocked() || !freshSource() || !can(action)) return;
    void job.execute({
      action, target: project(), compose_source: selected.command,
      ...(deploy && recreate() ? { force_recreate: true } : {}),
    }, result => {
      const next = result?.compose_source;
      if (next?.revision) {
        const files = source()?.files?.map(entry => entry.path === selected.command.path ? { ...entry, content: selected.command.content } : entry);
        setSource({ files, revision: next.revision });
      }
      setPreview(undefined);
      setNotice(deploy ? t('compose.savedDeployed') : t('compose.sourceSaved'));
      if (deploy) props.changed();
    }, deploy ? 240000 : 90000);
  }

  return <section class="panel" aria-label={t('compose.sourceTitle')}>
    <a href={back()} onClick={event => props.navigate(event, back())}>{props.project ? t('compose.backProject') : t('compose.backList')}</a>
    <h2>{props.project ? t('compose.sourcePrefix') + " " + props.project : t('compose.newProject')}</h2>
    <Show when={props.project}>
      <div class={styles.toolbar}><button type="button" disabled={!can('compose.source-read') || job.blocked() || loading()} onClick={() => void readSource()}>{t('compose.reloadSource')}</button></div>
    </Show>
    <Show when={loading()}><p class="muted" role="status">{t('compose.loadingSource')}</p></Show>
    <Show when={props.project && !!source() && !freshSource()}><Notice>{t('compose.nodeChanged')}</Notice></Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={created()}>{name => <a href={list + '/' + encodeURIComponent(name()) + '/edit'}
      onClick={event => props.navigate(event, list + '/' + encodeURIComponent(name()) + '/edit')}>{t('compose.viewProjectSource')}</a>}</Show>
    <Show when={!created() && (!props.project || !!source()?.files?.length)}>
      <form onSubmit={validate}>
        <Show when={props.project} fallback={<label>{t('compose.projectName')}<input name="project" required maxlength="128" value={project()} disabled={job.blocked()}
          onInput={event => setProject(event.currentTarget.value)} placeholder="my-web" /></label>}>
          <label>{t('compose.source')}<select value={file()} disabled={dirty() || job.blocked() || loading()} onChange={event => selectFile(event.currentTarget.value)}>
            <For each={source()?.files}>{entry => <option value={entry.path}>{entry.path}</option>}</For>
          </select></label>
        </Show>
        <label>Compose YAML<textarea name="content" class={styles.editor} rows="18" spellcheck={false} required value={yaml()} disabled={job.blocked() || loading()}
          onInput={event => { setYAML(event.currentTarget.value); setPreview(undefined); }} /></label>
        <div class={styles.toolbar}>
          <Show when={props.project}><button type="button" disabled={!dirty() || job.blocked()} onClick={() => selectFile(file())}>{t('compose.restoreFile')}</button></Show>
          <button class="primary" type="submit" disabled={job.blocked() || loading() || !can(props.project ? 'compose.source-preview' : 'compose.source-create') || !!props.project && !freshSource()}>
            {props.project ? t('compose.validate') : t('compose.createDeploy')}
          </button>
        </div>
      </form>
    </Show>
    <Show when={freshSource() && preview()}>{plan => <div class={styles.preview}>
      <h3>{t('compose.preview')}</h3>
      <p>{t('compose.currentServices')} {plan().plan.before?.join(t('common.listSeparator')) || '—'}</p>
      <p>{t('compose.plannedServices')} {plan().plan.after?.join(t('common.listSeparator')) || '—'}</p>
      <div class={styles.toolbar}>
        <label class={styles.check}><input type="checkbox" checked={recreate()} onChange={event => setRecreate(event.currentTarget.checked)} /> {t('compose.forceRecreate')}</label>
        <button type="button" disabled={!can('compose.source-save') || job.blocked()} onClick={() => publish(false)}>{t('compose.saveSource')}</button>
        <button type="button" class="primary" disabled={!can('compose.source-deploy') || job.blocked()} onClick={() => publish(true)}>{t('compose.saveDeploy')}</button>
      </div>
    </div>}</Show>
    <Show when={!!props.project && freshSource() && !dirty() && !job.blocked() && source()?.files?.length === 1 && source()?.files?.[0]} keyed>{sourceFile =>
      <AdoptCompose project={props.project!} node={props.node} content={sourceFile.content}
        containers={props.containers} images={props.images} volumes={props.volumes} networks={props.networks}
        confirmSession={props.confirmSession} />
    }</Show>
    <Show when={job.operation()}>{op => <p role="status">
      {operationLabel(op().state)} · <a href={props.root + '/operations/' + op().id}
        onClick={event => props.navigate(event, props.root + '/operations/' + op().id)}>{op().id}</a>
      <Show when={pending(op()) && !job.busy()}><button type="button" onClick={job.resume}>{t('compose.resume')}</button></Show>
    </p>}</Show>
    <Show when={job.error()}><Notice>{job.error()}</Notice></Show>
  </section>;
}
