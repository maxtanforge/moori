import { iMap } from '../../../i18n/locales/generated/iMap';
import { t } from '../../../i18n/locales';
import { Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { NodeIdentity } from '../../../shared/operations/nodeOperations';
import styles from './ContainerTerminal.module.css';

type Frame = { ready?: boolean; error?: string; eof?: boolean; exit_code?: number };
const encoder = new TextEncoder();

export default function ContainerTerminal(props: {
  node: NodeIdentity; target: string; name: string;
  back: string; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [status, setStatus] = createSignal(t(iMap.access.connectingTerminal));
  const [finished, setFinished] = createSignal(false);
  const lifetime = new AbortController();
  let area!: HTMLDivElement;
  let retry: HTMLButtonElement | undefined;
  let disposeSession: (() => void) | undefined;

  function connect() {
    disposeSession?.();
    setFinished(false);
    setStatus(t(iMap.access.connectingTerminal));
    const terminal = new Terminal({
      cursorBlink: true, scrollback: 4000, fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      theme: { background: '#10151c', foreground: '#dce3ea', cursor: '#6fb28f', selectionBackground: '#2c4a63' },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(area);
    const dimensions = () => ({
      cols: Math.min(1024, Math.max(2, terminal.cols)),
      rows: Math.min(512, Math.max(2, terminal.rows)),
    });
    fit.fit();
    const size = dimensions();
    const query = new URLSearchParams({ generation: String(props.node.generation), cols: String(size.cols), rows: String(size.rows) });
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const path = '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/containers/' + props.target + '/terminal?' + query;
    const socket = new WebSocket(scheme + '//' + location.host + path);
    socket.binaryType = 'arraybuffer';
    let ready = false;
    let ended = false;
    let stopped = false;
    let last = size;

    function resize() {
      if (stopped || ended || !area.clientWidth) return;
      fit.fit();
      const next = dimensions();
      if (ready && socket.readyState === WebSocket.OPEN && (last.cols !== next.cols || last.rows !== next.rows)) {
        socket.send(JSON.stringify({ resize: next }));
        last = next;
      }
    }

    function finish(message: string) {
      if (ended || stopped) return;
      ended = true;
      setStatus(message);
      setFinished(true);
      queueMicrotask(() => retry?.focus());
    }

    const observer = new ResizeObserver(resize);
    observer.observe(area);
    const input = terminal.onData(text => {
      if (ready && !stopped && !ended && socket.readyState === WebSocket.OPEN) socket.send(encoder.encode(text));
    });
    socket.onmessage = event => {
      if (stopped || ended) return;
      if (event.data instanceof ArrayBuffer) {
        terminal.write(new Uint8Array(event.data));
        return;
      }
      let frame: Frame;
      try { frame = JSON.parse(event.data); } catch { return; }
      if (frame.ready) {
        ready = true;
        setStatus(t(iMap.access.connected));
        resize();
        terminal.focus();
      } else if (frame.error) {
        finish(frame.error);
      } else if (frame.eof) {
        const exitCode = frame.exit_code ?? 0;
        const code = Number.isInteger(exitCode) && exitCode >= 0 ? " " + t(iMap.access.exitCode) + " " + exitCode : '';
        finish(t(iMap.access.sessionEnded) + code);
      }
    };
    socket.onclose = () => finish(ready ? t(iMap.access.disconnected) : t(iMap.access.connectionFailed));

    disposeSession = () => {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      input.dispose();
      socket.close();
      terminal.dispose();
    };
  }

  onSettled(() => {
    connect();
    window.addEventListener('pagehide', () => {
      disposeSession?.();
      setStatus(t(iMap.access.closed));
      setFinished(true);
    }, { signal: lifetime.signal });
  });
  onCleanup(() => { lifetime.abort(); disposeSession?.(); });

  return <section class="panel" aria-label={t(iMap.access.terminal)}>
    <a href={props.back} onClick={event => props.navigate(event, props.back)}>{t(iMap.monitor.backContainer)}</a>
    <h2>{t(iMap.access.terminalPrefix)} {props.name}</h2>
    <div class={styles.toolbar}>
      <p role="status">{status()}</p>
      <Show when={finished()}><button ref={retry} type="button" onClick={connect}>{t(iMap.access.reconnect)}</button></Show>
      <a href={props.back} onClick={event => props.navigate(event, props.back)}>{t(iMap.access.exitTerminal)}</a>
    </div>
    <div ref={area} class={styles.terminal} />
  </section>;
}
