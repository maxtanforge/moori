import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import styles from './NodeDirectory.module.css';

type Issued = { id: string; token: string };
const nodeIDPattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const tokenEndpoint = () => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/agent/v1/tunnel';

function download(name: string, content: string) {
  const address = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.download = name;
  link.href = address;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(address), 1000);
}

function composeConfig(serverVersion?: string) {
  const version = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(serverVersion || '') ? serverVersion : '0.5.0';
  return [
    'services:',
    '  moori-agent:',
    '    image: ${MOORI_AGENT_IMAGE:-ghcr.io/maxtanforge/moori-agent:' + version + '}',
    '    volumes:',
    '      - /var/run/docker.sock:/var/run/docker.sock',
    '      - moori-agent-data:/data',
    '      - /proc:/host/proc:ro',
    '      - /sys:/host/sys:ro',
    '      - /etc/os-release:/host/etc/os-release:ro',
    '      - /etc/hostname:/host/etc/hostname:ro',
    '    environment:',
    '      MOORI_ENDPOINT: "${MOORI_ENDPOINT:?set Agent WebSocket endpoint}"',
    '      MOORI_AGENT_TOKEN: "${MOORI_AGENT_TOKEN:-}"',
    '      MOORI_HOST_ROOT: /host',
    '    restart: unless-stopped',
    'volumes:',
    '  moori-agent-data:',
    '',
  ].join('\n');
}

export function NodeEnrollment(props: { serverVersion?: string; refresh: () => void; confirmSession: () => Promise<void> }) {
  const [issued, setIssued] = createSignal<Issued>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createFeedback();
  const [notice, setNotice] = createFeedback();
  const lifecycle = new AbortController();
  onCleanup(() => lifecycle.abort());
  let attempt: { id: string; key: string } | undefined;
  let opener: HTMLButtonElement | undefined;
  let dialog: HTMLDialogElement | undefined;
  let form: HTMLFormElement | undefined;
  let token: HTMLInputElement | undefined;

  onSettled(() => {
    window.addEventListener('beforeunload', event => {
      if (!issued()) return;
      event.preventDefault();
      event.returnValue = '';
    }, { signal: lifecycle.signal });
    window.addEventListener('moori:leave-view', event => {
      if (issued() && !window.confirm(t('nodes.leaveSecret'))) event.preventDefault();
    }, { signal: lifecycle.signal });
  });

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (busy()) return;
    const id = String(new FormData(event.currentTarget).get('id') || '').trim();
    setError('');
    if (id.toLowerCase() === 'local') {
      setError(() => t('nodes.reservedId'));
      return;
    }
    if (attempt?.id !== id) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      attempt = { id, key: Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('') };
    }
    setBusy(true);
    try {
      const response = await request<Issued>('/api/v1/agents', {
        method: 'POST', body: { id }, idempotencyKey: attempt.key, signal: lifecycle.signal,
      });
      if (lifecycle.signal.aborted) return;
      attempt = undefined;
      setIssued(response);
      token?.focus();
      props.refresh();
    } catch (cause) {
      if (lifecycle.signal.aborted) return;
      setError(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifecycle.signal.aborted) setBusy(false);
    }
  };

  async function copy() {
    const value = issued()?.token;
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setNotice(() => t('nodes.copied'));
    } catch {
      token?.focus();
      token?.select();
      setNotice(() => t('nodes.selectedToken'));
    }
  }

  return <>
    <button ref={opener} class="primary" type="button" onClick={() => dialog?.showModal()}>{t('nodes.enroll')}</button>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="agent-enrollment"
      onCancel={event => {
        if (busy() || issued() && !window.confirm(t('nodes.closeSecret'))) event.preventDefault();
      }}
      onClose={() => { setIssued(undefined); setError(''); setNotice(''); form?.reset(); opener?.focus(); }}>
      <h2 id="agent-enrollment">{t('nodes.remoteAgent')}</h2>
      <Show when={issued()} fallback={<form ref={form} method="post" onSubmit={submit}>
        <label>{t('nodes.agentId')}<input name="id" required maxlength="128" pattern={nodeIDPattern} autocomplete="off" placeholder="server-2" autofocus /></label>
        <Show when={error()}><Notice>{error()}</Notice></Show>
        <div class={styles.actions}>
          <button type="button" disabled={busy()} onClick={() => dialog?.close()}>{t('common.cancel')}</button>
          <button class="primary" type="submit" disabled={busy()}>{t('nodes.createToken')}</button>
        </div>
      </form>}>{current => <>
        <p>{t('nodes.enrollHelp')}</p>
        <label>MOORI_ENDPOINT<input value={tokenEndpoint()} readonly spellcheck={false} /></label>
        <label>MOORI_AGENT_TOKEN<input ref={token} value={current().token} readonly autocomplete="off" spellcheck={false} /></label>
        <p class="muted">{t('nodes.addressHelp')}</p>
        <div class={styles.actions}>
          <button type="button" onClick={() => void copy()}>{t('nodes.copyToken')}</button>
          <button type="button" onClick={() => download(current().id + '.credential', current().token + '\n')}>{t('nodes.downloadToken')}</button>
          <button type="button" onClick={() => download('compose.' + current().id + '.yml', composeConfig(props.serverVersion))}>{t('nodes.downloadCompose')}</button>
          <button type="button" class="primary" onClick={() => dialog?.close()}>{t('common.saved')}</button>
        </div>
        <Show when={notice()}><p role="status">{notice()}</p></Show>
      </>}</Show>
    </dialog>
  </>;
}
