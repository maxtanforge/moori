import { Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import styles from './NodeDirectory.module.css';

type Issued = { id: string; token: string };
const nodeIDPattern = '[A-Za-z0-9][A-Za-z0-9_.\\-]*';
const tokenEndpoint = () => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/agent/v1/tunnel';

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
  const [error, setError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const lifecycle = new AbortController();
  onCleanup(() => lifecycle.abort());
  let attempt: { id: string; key: string } | undefined;
  let opener: HTMLButtonElement | undefined;
  let dialog: HTMLDialogElement | undefined;
  let form: HTMLFormElement | undefined;
  let token: HTMLInputElement | undefined;

  onMount(() => {
    window.addEventListener('beforeunload', event => {
      if (!issued()) return;
      event.preventDefault();
      event.returnValue = '';
    }, { signal: lifecycle.signal });
    window.addEventListener('moori:leave-view', event => {
      if (issued() && !window.confirm('离开后将无法再次查看接入令牌。继续离开？')) event.preventDefault();
    }, { signal: lifecycle.signal });
  });

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (busy()) return;
    const id = String(new FormData(event.currentTarget).get('id') || '').trim();
    setError('');
    if (id.toLowerCase() === 'local') {
      setError('local 为本机保留的节点标识，请使用其他标识。');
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
      setError(describeError(cause));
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
      setNotice('已复制接入令牌。');
    } catch {
      token?.focus();
      token?.select();
      setNotice('已选中接入令牌，请使用复制快捷键。');
    }
  }

  return <>
    <button ref={opener} class="primary" type="button" onClick={() => dialog?.showModal()}>接入 Agent</button>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="agent-enrollment"
      onCancel={event => {
        if (busy() || issued() && !window.confirm('关闭后将无法再次查看接入令牌。确认关闭？')) event.preventDefault();
      }}
      onClose={() => { setIssued(undefined); setError(''); setNotice(''); form?.reset(); opener?.focus(); }}>
      <h2 id="agent-enrollment">接入远程 Agent</h2>
      <Show when={issued()} fallback={<form ref={form} method="post" onSubmit={submit}>
        <label>Agent 标识<input name="id" required maxlength="128" pattern={nodeIDPattern} autocomplete="off" placeholder="server-2" autofocus /></label>
        <Show when={error()}><p role="alert" class="error">{error()}</p></Show>
        <div class={styles.actions}>
          <button type="button" disabled={busy()} onClick={() => dialog?.close()}>取消</button>
          <button class="primary" type="submit" disabled={busy()}>生成接入令牌</button>
        </div>
      </form>}>{current => <>
        <p>在 Agent 主机设置这两个环境变量后启动 Agent。令牌只显示一次。</p>
        <label>MOORI_ENDPOINT<input value={tokenEndpoint()} readonly spellcheck={false} /></label>
        <label>MOORI_AGENT_TOKEN<input ref={token} value={current().token} readonly autocomplete="off" spellcheck={false} /></label>
        <p class="muted">连接地址须从 Agent 主机可达。使用 Compose 时可把这两项保存到同目录的 .env 文件。</p>
        <div class={styles.actions}>
          <button type="button" onClick={() => void copy()}>复制令牌</button>
          <button type="button" onClick={() => download(current().id + '.credential', current().token + '\n')}>下载令牌文件</button>
          <button type="button" onClick={() => download('compose.' + current().id + '.yml', composeConfig(props.serverVersion))}>下载 Compose 配置</button>
          <button type="button" class="primary" onClick={() => dialog?.close()}>已保存</button>
        </div>
        <Show when={notice()}><p role="status">{notice()}</p></Show>
      </>}</Show>
    </dialog>
  </>;
}
