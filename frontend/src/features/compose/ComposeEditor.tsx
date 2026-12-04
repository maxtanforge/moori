import { For, Show, createEffect, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationStates, pending, submit, waitForOperation, type NodeIdentity } from '../operations/nodeOperations';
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
  const [notice, setNotice] = createSignal('');
  const [issue, setIssue] = createSignal('');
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

  onMount(() => {
    window.addEventListener('beforeunload', event => {
      if (!dirty() || job.busy()) return;
      event.preventDefault();
      event.returnValue = '';
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (dirty() && !window.confirm('离开页面会丢弃尚未保存的 Compose 修改。继续离开？')) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  async function readSource() {
    const target = props.project;
    if (!target || loading() || job.blocked() || !can('compose.source-read')) return;
    if (dirty() && !window.confirm('丢弃当前编辑并重新读取源文件？')) return;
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
      if (result.state !== 'succeeded') throw new Error(result.error || '节点未返回 Compose 源文件。');
      if (signal.aborted) return;
      if (node.generation !== props.node.generation) throw new Error('节点身份已更新，请重新读取源文件。');
      if (!result.result?.compose_source?.files?.length) throw new Error('节点未返回已授权的 Compose 源文件。');
      setSourceGeneration(node.generation);
      setSource(result.result.compose_source);
      setFile(result.result?.compose_source?.files?.[0]?.path || '');
      setYAML(current());
    } catch (error) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  let loaded = false;
  createEffect(() => {
    if (!loaded && props.project && can('compose.source-read')) {
      loaded = true;
      void readSource();
    }
  });

  function selectFile(path: string) {
    setFile(path);
    setYAML(current());
    setPreview(undefined);
  }

  const validate: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    if (job.blocked() || loading()) return;
    setIssue('');
    setNotice('');
    setPreview(undefined);
    const name = project().trim();
    const content = yaml();
    if (!content.trim() || encoder.encode(content).length > 65536) {
      setIssue('请输入有效的 Compose YAML，内容上限为 64 KiB。');
      return;
    }
    if (!props.project) {
      if (!composeNamePattern.test(name) || managedCompose.test(name)) {
        setIssue('请输入有效的项目名称。Moori 管理项目名由系统分配。');
        return;
      }
      if (!can('compose.source-create')) return;
      void job.execute({ action: 'compose.source-create', target: name,
        compose_source: { path: 'compose.yaml', revision: '', content },
      }, () => {
        setCreated(name);
        props.changed();
        setNotice('Compose 项目已创建并部署。');
      }, 960000);
      return;
    }
    const revision = source()?.revision;
    if (!file() || !revision || !freshSource() || !can('compose.source-preview')) return;
    const edit = { path: file(), revision, content };
    void job.execute({ action: 'compose.source-preview', target: name, compose_source: edit }, result => {
      if (result?.compose_source) setPreview({ command: edit, plan: result.compose_source });
      else setIssue('节点未返回配置预览。');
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
      setNotice(deploy ? '源文件已保存，部署完成。' : '源文件已保存。');
      if (deploy) props.changed();
    }, deploy ? 240000 : 90000);
  }

  return <section class="panel" aria-label="Compose 源文件">
    <a href={back()} onClick={event => props.navigate(event, back())}>{props.project ? '返回 Compose 项目' : '返回 Compose 列表'}</a>
    <h2>{props.project ? 'Compose 源文件 · ' + props.project : '创建 Compose 项目'}</h2>
    <Show when={props.project}>
      <div class={styles.toolbar}><button type="button" disabled={!can('compose.source-read') || job.blocked() || loading()} onClick={() => void readSource()}>重新读取源文件</button></div>
    </Show>
    <Show when={loading()}><p class="muted" role="status">正在读取源文件…</p></Show>
    <Show when={props.project && !!source() && !freshSource()}><p role="alert" class="error">节点身份已更新，请重新读取源文件。</p></Show>
    <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={created()}>{name => <a href={list + '/' + encodeURIComponent(name()) + '/edit'}
      onClick={event => props.navigate(event, list + '/' + encodeURIComponent(name()) + '/edit')}>查看项目源文件</a>}</Show>
    <Show when={!created() && (!props.project || !!source()?.files?.length)}>
      <form onSubmit={validate}>
        <Show when={props.project} fallback={<label>项目名称<input required maxlength="128" value={project()} disabled={job.blocked()}
          onInput={event => setProject(event.currentTarget.value)} placeholder="my-web" /></label>}>
          <label>源文件<select value={file()} disabled={dirty() || job.blocked() || loading()} onChange={event => selectFile(event.currentTarget.value)}>
            <For each={source()?.files}>{entry => <option value={entry.path}>{entry.path}</option>}</For>
          </select></label>
        </Show>
        <label>Compose YAML<textarea class={styles.editor} rows="18" spellcheck={false} required value={yaml()} disabled={job.blocked() || loading()}
          onInput={event => { setYAML(event.currentTarget.value); setPreview(undefined); }} /></label>
        <div class={styles.toolbar}>
          <Show when={props.project}><button type="button" disabled={!dirty() || job.blocked()} onClick={() => selectFile(file())}>恢复文件内容</button></Show>
          <button class="primary" type="submit" disabled={job.blocked() || loading() || !can(props.project ? 'compose.source-preview' : 'compose.source-create') || !!props.project && !freshSource()}>
            {props.project ? '校验并预览' : '创建并部署'}
          </button>
        </div>
      </form>
    </Show>
    <Show when={freshSource() && preview()}>{plan => <div class={styles.preview}>
      <h3>配置预览</h3>
      <p>当前服务 {plan().plan.before?.join('、') || '—'}</p>
      <p>拟部署服务 {plan().plan.after?.join('、') || '—'}</p>
      <div class={styles.toolbar}>
        <label class={styles.check}><input type="checkbox" checked={recreate()} onChange={event => setRecreate(event.currentTarget.checked)} /> 强制重建容器</label>
        <button type="button" disabled={!can('compose.source-save') || job.blocked()} onClick={() => publish(false)}>保存到源文件</button>
        <button type="button" class="primary" disabled={!can('compose.source-deploy') || job.blocked()} onClick={() => publish(true)}>保存并部署</button>
      </div>
    </div>}</Show>
    <Show when={!!props.project && freshSource() && !dirty() && !job.blocked() && source()?.files?.length === 1 && source()?.files?.[0]} keyed>{sourceFile =>
      <AdoptCompose project={props.project!} node={props.node} content={sourceFile.content}
        containers={props.containers} images={props.images} volumes={props.volumes} networks={props.networks}
        confirmSession={props.confirmSession} />
    }</Show>
    <Show when={job.operation()}>{op => <p role="status">
      {operationStates[op().state]} · <a href={props.root + '/operations/' + op().id}
        onClick={event => props.navigate(event, props.root + '/operations/' + op().id)}>{op().id}</a>
      <Show when={pending(op()) && !job.busy()}><button type="button" onClick={job.resume}>继续查询</button></Show>
    </p>}</Show>
    <Show when={job.error()}><p class="error" role="alert">{job.error()}</p></Show>
  </section>;
}
