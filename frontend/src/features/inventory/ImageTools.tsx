import { For, Show, createMemo, createSignal, onCleanup, type JSX } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationStates, pending, type NodeIdentity } from '../operations/nodeOperations';
import { matchingRegistries, type Registry } from '../registries/registryScope';
import { digestID, formatBytes, imageKey, type Image, type ResourceResult } from './resources';
import styles from './ResourceWorkspace.module.css';

type Action = 'tag' | 'untag' | 'push' | 'import' | 'export';
type Draft = { action: Action; tag?: string };
const actionTitles: Record<Action, string> = {
  tag: '添加镜像标签', untag: '移除镜像标签', push: '推送镜像', import: '导入 Docker 镜像', export: '导出镜像',
};
const archiveLimit = 8 * 1024 ** 3;
const tagReference = /^[^\s@]+:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function transferPath(node: NodeIdentity, operation: string) {
  return '/api/v1/nodes/' + encodeURIComponent(node.id) + '/image-transfers/' + encodeURIComponent(operation);
}

function uploadArchive(path: string, archive: File, signal: AbortSignal, progress: (bytes: number) => void) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const upload = new XMLHttpRequest();
    upload.open('POST', path);
    upload.setRequestHeader('Content-Type', 'application/x-tar');
    const cancel = () => upload.abort();
    signal.addEventListener('abort', cancel, { once: true });
    upload.addEventListener('loadend', () => signal.removeEventListener('abort', cancel), { once: true });
    upload.upload.addEventListener('progress', event => progress(event.loaded));
    upload.addEventListener('load', () => {
      if (upload.status === 204) resolve();
      else reject(new APIError(upload.status, upload.responseText.trim() || '档案上传失败（HTTP ' + upload.status + '）。'));
    });
    upload.addEventListener('abort', () => reject(new Error('上传已取消，请核对节点是否已加载档案。')));
    upload.addEventListener('error', () => reject(new Error('档案上传中断，请检查节点和网关连接。')));
    upload.send(archive);
  });
}

export function ImageTools(props: {
  image?: Image; node: NodeIdentity; root: string;
  supports: (action: string) => boolean; confirmSession: () => Promise<void>;
  changed: (command: NodeCommand, result?: ResourceResult) => void;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const [draft, setDraft] = createSignal<Draft>();
  const [tag, setTag] = createSignal('');
  const [verified, setVerified] = createSignal('');
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [registry, setRegistry] = createSignal('');
  const [reading, setReading] = createSignal(false);
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [transfer, setTransfer] = createSignal<{ controller: AbortController; sent: number; total: number }>();
  const job = createNodeJob<ResourceResult>(() => props.node, props.confirmSession);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;
  const id = () => props.image ? imageKey(props.image) : '';
  const tags = () => props.image?.tags || [];
  const scopes = createMemo(() => matchingRegistries(registries(), draft()?.tag || ''));
  const archiveAllowed = () => props.node.id === 'local' || location.protocol === 'https:';
  const tagAllowed = () => props.supports('image.tag-preview') && props.supports('image.tag');

  function open(value: Draft, button: HTMLElement) {
    if (job.blocked()) return;
    job.clear();
    setError('');
    setNotice('');
    setVerified('');
    setTag('');
    setRegistry('');
    setDraft(value);
    opener = button;
    dialog?.showModal();
    if (value.action !== 'push') return;
    setReading(true);
    void readPages<Registry>('/api/v1/registries', lifetime.signal).then(items => {
      if (lifetime.signal.aborted) return;
      setRegistries(items);
      if (scopes().length === 1) setRegistry(scopes()[0].id);
    }).catch(async cause => {
      if (lifetime.signal.aborted) return;
      setError(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    }).finally(() => { if (!lifetime.signal.aborted) setReading(false); });
  }

  const send: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const value = draft();
    if (!value || job.blocked() || reading()) return;
    setError('');
    setNotice('');
    const selectedID = id();
    if (value.action !== 'import' && !digestID.test(selectedID)) return;
    if ((value.action === 'import' || value.action === 'export') && !archiveAllowed()) return;
    if (value.action === 'tag' && !verified()) {
      const name = tag().trim();
      const tagSeparator = name.lastIndexOf(':');
      if (tagSeparator <= name.lastIndexOf('/') || !tagReference.test(name)) {
        setError('请输入带标签的镜像名称，例如 docker.io/library/nginx:stable。');
        return;
      }
      void job.execute({ action: 'image.tag-preview', image_id: selectedID, image: name }, result => {
        if (!result?.image) setError('节点未返回标签检查结果。');
        else if (result.current_image_id === selectedID) setError('此标签已指向当前镜像。');
        else if (result.current_image_id) setError('此标签已指向其他镜像，请换一个标签。');
        else setVerified(result.image);
      });
      return;
    }

    const archive = value.action === 'import' ? new FormData(event.currentTarget).get('archive') : undefined;
    if (value.action === 'import' && (!(archive instanceof File) || !archive.size || archive.size > archiveLimit)) {
      setError('请选择非空且不超过 8 GiB 的 Docker 镜像档案。');
      return;
    }
    if (value.action === 'push' && !scopes().some(item => item.id === registry())) return;
    if (value.action === 'untag' && (!value.tag || !tags().includes(value.tag) || tags().length < 2)) {
      setError('当前镜像只剩最后一个标签，或所选标签已变化。');
      return;
    }
    const command: NodeCommand = { action: 'image.' + value.action };
    if (value.action !== 'import') command.image_id = selectedID;
    if (value.action === 'tag') {
      command.image = verified();
      command.expected_image_id = '';
    }
    if (value.action === 'untag' || value.action === 'push') command.image = value.tag;
    if (value.action === 'push') command.registry_id = registry();
    if (!props.supports(command.action)) return;

    const accepted = value.action === 'export' ? (node: NodeIdentity, operation: string) => {
      const link = document.createElement('a');
      link.href = transferPath(node, operation);
      link.download = 'docker-image.tar';
      document.body.append(link);
      link.click();
      link.remove();
    } : archive instanceof File ? async (node: NodeIdentity, operation: string, signal: AbortSignal) => {
      const controller = new AbortController();
      const total = archive.size;
      setTransfer({ controller, sent: 0, total });
      try {
        await uploadArchive(transferPath(node, operation), archive, AbortSignal.any([signal, controller.signal]),
          sent => setTransfer({ controller, sent, total }));
        setNotice('档案已上传，等待 Docker 加载。');
      } catch (cause) {
        if (!lifetime.signal.aborted) setError(describeError(cause));
        throw cause;
      } finally {
        if (!lifetime.signal.aborted) setTransfer(undefined);
      }
    } : undefined;

    if (value.action !== 'import') dialog?.close();
    void job.execute(command, result => {
      props.changed(command, result);
      setNotice(actionTitles[value.action] + '完成。');
      if (value.action === 'import') dialog?.close();
    }, value.action === 'tag' || value.action === 'untag' ? 90000 : 900000, accepted);
  };

  const close = () => {
    if (job.busy() && transfer()) return;
    dialog?.close();
  };
  const progress = () => (
    <Show when={transfer()}>{state => <div class={styles.toolbar}>
      <label>档案上传<progress value={state().sent} max={state().total} />{formatBytes(state().sent)} / {formatBytes(state().total)}</label>
      <button type="button" onClick={() => state().controller.abort()}>取消上传</button>
    </div>}</Show>
  );
  const status = () => (
    <>
      <Show when={notice()}><p aria-live="polite">{notice()}</p></Show>
      <Show when={job.operation()}>{op => <div class={styles.job} role="status">
        {operationStates[op().state]}
        <a href={props.root + '/operations/' + op().id} onClick={event => props.navigate(event, props.root + '/operations/' + op().id)}>{op().id}</a>
        <Show when={!job.busy() && pending(op())}><button type="button" onClick={job.resume}>继续查询</button></Show>
      </div>}</Show>
      <Show when={error() || job.error()}><p class="error" role="alert">{error() || job.error()}</p></Show>
    </>
  );

  return <div class={styles.imageTools}>
    <Show when={props.image} fallback={
      <Show when={props.supports('image.import')}>
        <button type="button" disabled={!archiveAllowed() || job.blocked()}
          title={archiveAllowed() ? undefined : '远程镜像传输需要通过 HTTPS 访问控制台。'}
          onClick={event => open({ action: 'import' }, event.currentTarget)}>导入镜像</button>
      </Show>
    }>
      <h3>镜像标签</h3>
      <ul class={styles.tags}><For each={tags()} fallback={<li>无标签</li>}>{value => <li>
        <code>{value}</code>
        <Show when={props.supports('image.push') && digestID.test(id())}>
          <button type="button" aria-label={'推送 ' + value} disabled={job.blocked()} onClick={event => open({ action: 'push', tag: value }, event.currentTarget)}>推送</button>
        </Show>
        <Show when={props.supports('image.untag') && digestID.test(id())}>
          <button type="button" aria-label={'移除标签 ' + value} disabled={tags().length < 2 || job.blocked()}
            title={tags().length < 2 ? '最后一个标签随删除镜像一起移除。' : undefined}
            onClick={event => open({ action: 'untag', tag: value }, event.currentTarget)}>移除标签</button>
        </Show>
      </li>}</For></ul>
      <div class={styles.toolbar}>
        <Show when={tagAllowed() && digestID.test(id())}><button type="button" disabled={job.blocked()} onClick={event => open({ action: 'tag' }, event.currentTarget)}>添加标签</button></Show>
        <Show when={props.supports('image.export') && digestID.test(id())}>
          <button type="button" disabled={!archiveAllowed() || job.blocked()} title={archiveAllowed() ? undefined : '远程镜像传输需要通过 HTTPS 访问控制台。'}
            onClick={event => open({ action: 'export' }, event.currentTarget)}>导出档案</button>
        </Show>
      </div>
    </Show>
    <Show when={!draft()}>{status()}</Show>
    <dialog ref={dialog} class={styles.dialog} aria-label="镜像操作"
      onCancel={event => { if (transfer()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <form onSubmit={send}>
        <h2>{draft() && actionTitles[draft()!.action]}</h2>
        <Show when={draft()?.tag}><p><code>{draft()?.tag}</code></p></Show>
        <Show when={draft()?.action === 'tag'}>
          <label>镜像名称和标签<input required maxlength="384" placeholder="docker.io/library/nginx:stable"
            value={tag()} disabled={job.blocked()} onInput={event => { setTag(event.currentTarget.value); setVerified(''); }} /></label>
          <Show when={verified()}><p role="status">目标标签可用 <code>{verified()}</code></p></Show>
        </Show>
        <Show when={draft()?.action === 'untag'}><p>此操作移除所选标签。其他标签保留。</p></Show>
        <Show when={draft()?.action === 'push'}>
          <Show when={!reading()} fallback={<p role="status">正在读取镜像仓库…</p>}>
            <Show when={scopes().length} fallback={<p>没有匹配此标签的已启用仓库。</p>}>
              <label>镜像仓库<select required value={registry()} onChange={event => setRegistry(event.currentTarget.value)}>
                <option value="">请选择仓库</option><For each={scopes()}>{item => <option value={item.id}>{item.name} · {item.host}{item.repository_prefix ? '/' + item.repository_prefix : ''}</option>}</For>
              </select></label>
            </Show>
          </Show>
        </Show>
        <Show when={draft()?.action === 'export'}><p>浏览器将下载 Docker 镜像档案（.tar）。</p></Show>
        <Show when={draft()?.action === 'import'}>
          <label>Docker 镜像档案<input name="archive" type="file" accept=".tar,application/x-tar" required disabled={job.blocked()} /></label>
          <label class={styles.check}><input type="checkbox" required disabled={job.blocked()} /> 我确认在此节点应用档案中的标签。同名标签可能被替换。</label>
          {progress()}
        </Show>
        {status()}
        <div class={styles.toolbar}>
          <button type="button" autofocus disabled={!!transfer()} onClick={close}>{job.blocked() ? '关闭' : '取消'}</button>
          <button class="primary" type="submit" disabled={job.blocked() || reading() || draft()?.action === 'push' && !registry()}>
            {draft()?.action === 'tag' ? verified() ? '确认添加' : '检查标签' :
              draft()?.action === 'export' ? '下载 .tar' : '确认' + (draft() ? actionTitles[draft()!.action] : '')}
          </button>
        </div>
      </form>
    </dialog>
  </div>;
}
