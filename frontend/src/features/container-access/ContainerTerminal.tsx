import { Show, createSignal, onCleanup, onMount } from 'solid-js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import type { NodeIdentity } from '../operations/nodeOperations';
import styles from './ContainerTerminal.module.css';

type Frame = { ready?: boolean; error?: string; eof?: boolean; exit_code?: number };
const encoder = new TextEncoder();

export default function ContainerTerminal(props: {
  node: NodeIdentity; target: string; name: string;
  back: string; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [status, setStatus] = createSignal('正在连接容器终端…');
  const [finished, setFinished] = createSignal(false);
  const lifetime = new AbortController();
  let area!: HTMLDivElement;
  let retry: HTMLButtonElement | undefined;
  let disposeSession: (() => void) | undefined;

  function connect() {
    disposeSession?.();
    setFinished(false);
    setStatus('正在连接容器终端…');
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
        setStatus('已连接。');
        resize();
        terminal.focus();
      } else if (frame.error) {
        finish(frame.error);
      } else if (frame.eof) {
        const exitCode = frame.exit_code ?? 0;
        const code = Number.isInteger(exitCode) && exitCode >= 0 ? ' · 退出码 ' + exitCode : '';
        finish('会话已结束' + code);
      }
    };
    socket.onclose = () => finish(ready ? '终端连接已断开。' : '无法连接容器终端，请检查节点与容器状态。');

    disposeSession = () => {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      input.dispose();
      socket.close();
      terminal.dispose();
    };
  }

  onMount(() => {
    connect();
    window.addEventListener('pagehide', () => {
      disposeSession?.();
      setStatus('会话已关闭。');
      setFinished(true);
    }, { signal: lifetime.signal });
  });
  onCleanup(() => { lifetime.abort(); disposeSession?.(); });

  return <section class="panel" aria-label="容器终端">
    <a href={props.back} onClick={event => props.navigate(event, props.back)}>返回容器详情</a>
    <h2>容器终端 · {props.name}</h2>
    <div class={styles.toolbar}>
      <p role="status">{status()}</p>
      <Show when={finished()}><button ref={retry} type="button" onClick={connect}>重新连接</button></Show>
      <a href={props.back} onClick={event => props.navigate(event, props.back)}>退出终端</a>
    </div>
    <div ref={area} class={styles.terminal} />
  </section>;
}
