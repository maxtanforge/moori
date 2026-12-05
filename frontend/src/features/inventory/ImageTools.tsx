import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createMemo, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationLabel, pending, type NodeIdentity } from '../operations/nodeOperations';
import { matchingRegistries, type Registry } from '../registries/registryScope';
import { digestID, formatBytes, imageKey, type Image, type ResourceResult } from './resources';
import styles from './ResourceWorkspace.module.css';

type Action = 'tag' | 'untag' | 'push' | 'import' | 'export';
type Draft = { action: Action; tag?: string };
const actionTitles: Record<Action, MessageKey> = {
  tag: iMap.inventory.tagImage, untag: iMap.inventory.untagImage, push: iMap.inventory.pushImage, import: iMap.inventory.importDocker, export: iMap.inventory.exportImage,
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
      else reject(new APIError(upload.status, upload.responseText.trim() || formatMessage(iMap.inventory.uploadError, { status: upload.status })));
    });
    upload.addEventListener('abort', () => reject(new Error(t(iMap.inventory.uploadCanceled))));
    upload.addEventListener('error', () => reject(new Error(t(iMap.inventory.uploadInterrupted))));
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
  const [error, setError] = createFeedback();
  const [notice, setNotice] = createFeedback();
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
      const matching = matchingRegistries(items, value.tag || '');
      if (matching.length === 1) setRegistry(matching[0].id);
    }).catch(async cause => {
      if (lifetime.signal.aborted) return;
      setError(() => describeError(cause));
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
      const name = String(new FormData(event.currentTarget).get('targetTag') || '').trim();
      const tagSeparator = name.lastIndexOf(':');
      if (tagSeparator <= name.lastIndexOf('/') || !tagReference.test(name)) {
        setError(() => t(iMap.inventory.tagHint));
        return;
      }
      void job.execute({ action: 'image.tag-preview', image_id: selectedID, image: name }, result => {
        if (!result?.image) setError(() => t(iMap.inventory.noTagResult));
        else if (result.current_image_id === selectedID) setError(() => t(iMap.inventory.sameImage));
        else if (result.current_image_id) setError(() => t(iMap.inventory.otherImage));
        else setVerified(result.image);
      });
      return;
    }

    const archive = value.action === 'import' ? new FormData(event.currentTarget).get('archive') : undefined;
    if (value.action === 'import' && (!(archive instanceof File) || !archive.size || archive.size > archiveLimit)) {
      setError(() => t(iMap.inventory.archiveLimit));
      return;
    }
    if (value.action === 'push' && !scopes().some(item => item.id === registry())) return;
    if (value.action === 'untag' && (!value.tag || !tags().includes(value.tag) || tags().length < 2)) {
      setError(() => t(iMap.inventory.lastTag));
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
        setNotice(() => t(iMap.inventory.uploaded));
      } catch (cause) {
        if (!lifetime.signal.aborted) setError(() => describeError(cause));
        throw cause;
      } finally {
        if (!lifetime.signal.aborted) setTransfer(undefined);
      }
    } : undefined;

    if (value.action !== 'import') dialog?.close();
    void job.execute(command, result => {
      props.changed(command, result);
      setNotice(formatMessage(iMap.inventory.actionDone, { action: t(actionTitles[value.action]) }));
      if (value.action === 'import') dialog?.close();
    }, value.action === 'tag' || value.action === 'untag' ? 90000 : 900000, accepted);
  };

  const close = () => {
    if (job.busy() && transfer()) return;
    dialog?.close();
  };
  const progress = () => (
    <Show when={transfer()}>{state => <div class={styles.toolbar}>
      <label>{t(iMap.inventory.upload)}<progress value={state().sent} max={state().total} />{formatBytes(state().sent)} / {formatBytes(state().total)}</label>
      <button type="button" onClick={() => state().controller.abort()}>{t(iMap.inventory.cancelUpload)}</button>
    </div>}</Show>
  );
  const status = () => (
    <>
      <Show when={notice()}><p aria-live="polite">{notice()}</p></Show>
      <Show when={job.operation()}>{op => <div class={styles.job} role="status">
        {operationLabel(op().state)}
        <a href={props.root + '/operations/' + op().id} onClick={event => props.navigate(event, props.root + '/operations/' + op().id)}>{op().id}</a>
        <Show when={!job.busy() && pending(op())}><button type="button" onClick={job.resume}>{t(iMap.compose.resume)}</button></Show>
      </div>}</Show>
      <Show when={error() || job.error()}><Notice>{error() || job.error()}</Notice></Show>
    </>
  );

  return <div class={styles.imageTools}>
    <Show when={props.image} fallback={
      <Show when={props.supports('image.import')}>
        <button type="button" disabled={!archiveAllowed() || job.blocked()}
          title={archiveAllowed() ? undefined : t(iMap.inventory.httpsTransfer)}
          onClick={event => open({ action: 'import' }, event.currentTarget)}>{t(iMap.inventory.importImage)}</button>
      </Show>
    }>
      <h3>{t(iMap.inventory.imageTags)}</h3>
      <ul class={styles.tags}><For each={tags()} fallback={<li>{t(iMap.inventory.untagged)}</li>}>{value => <li>
        <code>{value}</code>
        <Show when={props.supports('image.push') && digestID.test(id())}>
          <button type="button" aria-label={t(iMap.inventory.push) + " " + value} disabled={job.blocked()} onClick={event => open({ action: 'push', tag: value }, event.currentTarget)}>{t(iMap.inventory.push)}</button>
        </Show>
        <Show when={props.supports('image.untag') && digestID.test(id())}>
          <button type="button" aria-label={t(iMap.inventory.removeTag) + " " + value} disabled={tags().length < 2 || job.blocked()}
            title={tags().length < 2 ? t(iMap.inventory.lastTagHint) : undefined}
            onClick={event => open({ action: 'untag', tag: value }, event.currentTarget)}>{t(iMap.inventory.removeTag)}</button>
        </Show>
      </li>}</For></ul>
      <div class={styles.toolbar}>
        <Show when={tagAllowed() && digestID.test(id())}><button type="button" disabled={job.blocked()} onClick={event => open({ action: 'tag' }, event.currentTarget)}>{t(iMap.inventory.addLabel)}</button></Show>
        <Show when={props.supports('image.export') && digestID.test(id())}>
          <button type="button" disabled={!archiveAllowed() || job.blocked()} title={archiveAllowed() ? undefined : t(iMap.inventory.httpsTransfer)}
            onClick={event => open({ action: 'export' }, event.currentTarget)}>{t(iMap.inventory.exportArchive)}</button>
        </Show>
      </div>
    </Show>
    <Show when={!draft()}>{status()}</Show>
    <dialog ref={dialog} class={styles.dialog} aria-label={t(iMap.inventory.imageAction)}
      onCancel={event => { if (transfer()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <form onSubmit={send}>
        <h2>{draft() && t(actionTitles[draft()!.action])}</h2>
        <Show when={draft()?.tag}><p><code>{draft()?.tag}</code></p></Show>
        <Show when={draft()?.action === 'tag'}>
          <label>{t(iMap.inventory.imageTag)}<input name="targetTag" required maxlength="384" placeholder="docker.io/library/nginx:stable"
            value={tag()} disabled={job.blocked()} onInput={event => { setTag(event.currentTarget.value); setVerified(''); }} /></label>
          <Show when={verified()}><p role="status">{t(iMap.inventory.tagAvailable)} <code>{verified()}</code></p></Show>
        </Show>
        <Show when={draft()?.action === 'untag'}><p>{t(iMap.inventory.untagImpact)}</p></Show>
        <Show when={draft()?.action === 'push'}>
          <Show when={!reading()} fallback={<p role="status">{t(iMap.inventory.loadingRegistries)}</p>}>
            <Show when={scopes().length} fallback={<p>{t(iMap.inventory.noRegistryMatch)}</p>}>
              <label>{t(iMap.nav.registries)}<select required value={registry()} onChange={event => setRegistry(event.currentTarget.value)}>
                <option value="">{t(iMap.inventory.chooseRegistry)}</option><For each={scopes()}>{item => <option value={item.id}>{item.name} · {item.host}{item.repository_prefix ? '/' + item.repository_prefix : ''}</option>}</For>
              </select></label>
            </Show>
          </Show>
        </Show>
        <Show when={draft()?.action === 'export'}><p>{t(iMap.inventory.downloadHint)}</p></Show>
        <Show when={draft()?.action === 'import'}>
          <label>{t(iMap.inventory.archive)}<input name="archive" type="file" accept=".tar,application/x-tar" required disabled={job.blocked()} /></label>
          <label class={styles.check}><input type="checkbox" required disabled={job.blocked()} /> {t(iMap.inventory.importConsent)}</label>
          {progress()}
        </Show>
        {status()}
        <div class={styles.toolbar}>
          <button type="button" autofocus disabled={!!transfer()} onClick={close}>{job.blocked() ? t(iMap.pipeline.close) : t(iMap.common.cancel)}</button>
          <button class="primary" type="submit" disabled={job.blocked() || reading() || draft()?.action === 'push' && !registry()}>
            {draft()?.action === 'tag' ? verified() ? t(iMap.inventory.confirmAdd) : t(iMap.inventory.checkTag) :
              draft()?.action === 'export' ? t(iMap.inventory.downloadTar) : draft() ? formatMessage(iMap.inventory.confirmAction, { action: t(actionTitles[draft()!.action]) }) : t(iMap.inventory.confirm)}
          </button>
        </div>
      </form>
    </dialog>
  </div>;
}
