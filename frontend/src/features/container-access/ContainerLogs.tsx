import { For, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { submit, waitForOperation, type NodeIdentity } from '../operations/nodeOperations';
import styles from './ContainerLogs.module.css';

const maximumBytes = 64 * 1024;
const encoder = new TextEncoder();

function bound(text: string, lines: number) {
  let start = text.length - (text.endsWith('\n') ? 2 : 1);
  for (let i = 0; i < lines && start >= 0; i++) {
    start = text.lastIndexOf('\n', start);
    if (start < 0) break;
    if (i === lines - 1) text = text.slice(start + 1);
    start--;
  }
  const bytes = encoder.encode(text);
  if (bytes.length <= maximumBytes) return { text, truncated: false };
  let offset = bytes.length - maximumBytes;
  while ((bytes[offset] & 0xc0) === 0x80) offset++;
  return { text: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(offset)), truncated: true };
}

type LogResult = { log?: string; truncated?: boolean };
type Mode = 'live' | 'snapshot' | 'fallback';

export function ContainerLogs(props: {
  node: NodeIdentity; target: string; name: string; supportsStream: boolean;
  confirmSession: () => Promise<void>; back: string; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [tail, setTail] = createSignal(200);
  const [timestamps, setTimestamps] = createSignal(false);
  const [allRuns, setAllRuns] = createSignal(false);
  const [live, setLive] = createSignal(true);
  const [query, setQuery] = createSignal('');
  const [log, setLog] = createSignal('');
  const [status, setStatus] = createSignal('');
  const [failure, setFailure] = createSignal('');
  const [readingSnapshot, setReadingSnapshot] = createSignal(false);
  const lifetime = new AbortController();
  let run: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryAt = 0;
  let output: HTMLPreElement | undefined;

  const filtered = createMemo(() => {
    if (!log() || !query().trim()) return { text: log(), count: '' };
    const lines = log().split('\n');
    const search = query().trim().toLowerCase();
    const matched = lines.filter(line => line.toLowerCase().includes(search));
    return { text: matched.join('\n') || '没有匹配的日志行。', count: `匹配 ${matched.length} / ${lines.length} 行` };
  });

  function publish(text: string) {
    const pane = output;
    const nearBottom = pane && pane.scrollHeight - pane.clientHeight - pane.scrollTop < 24;
    setLog(text);
    if (pane && nearBottom) pane.scrollTop = pane.scrollHeight;
  }

  function stop() {
    clearTimeout(timer);
    run?.abort();
    run = undefined;
    setReadingSnapshot(false);
  }

  async function snapshot(signal: AbortSignal) {
    const command = {
      action: 'container.logs', target: props.target, tail: tail(),
      timestamps: timestamps(), all_log_runs: allRuns(),
    };
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
    const job = await waitForOperation(props.node, await submit<LogResult>(props.node, command, deadline), deadline);
    if (job.state !== 'succeeded') throw new Error(job.error || '节点未返回日志。');
    signal.throwIfAborted();
    const result = bound(job.result?.log || '', command.tail);
    publish(result.text);
    return result.truncated || job.result?.truncated;
  }

  async function stream(signal: AbortSignal) {
    const lines = tail();
    const params = new URLSearchParams({
      tail: String(lines), generation: String(props.node.generation), timestamps: String(timestamps()),
    });
    if (allRuns()) params.set('all_log_runs', 'true');
    const path = '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/containers/' + props.target + '/log-stream?' + params;
    const connecting = new AbortController();
    const timeout = setTimeout(() => connecting.abort(), 12000);
    let response: Response;
    try {
      response = await fetch(path, {
        signal: AbortSignal.any([signal, connecting.signal]), credentials: 'same-origin',
        cache: 'no-store', redirect: 'error', headers: { Accept: 'text/plain' },
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok || !response.body || response.headers.get('Content-Type')?.split(';')[0] !== 'text/plain') {
      await response.body?.cancel().catch(() => {});
      throw new APIError(response.status, '节点未能建立实时日志流。');
    }
    signal.throwIfAborted();
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    publish('');
    setStatus('实时日志已连接。');
    let buffer = '';
    let clipped = false;
    let frame: number | undefined;
    const flush = () => {
      frame = undefined;
      if (signal.aborted) return;
      publish(buffer);
      if (clipped) setStatus('实时日志已连接。显示最近内容，单页上限 64 KiB。');
    };
    try {
      for (;;) {
        const chunk = await reader.read();
        signal.throwIfAborted();
        const next = bound(buffer + decoder.decode(chunk.value, { stream: !chunk.done }), lines);
        buffer = next.text;
        clipped ||= next.truncated;
        if (chunk.done) break;
        frame ??= requestAnimationFrame(flush);
      }
    } finally {
      if (frame !== undefined) cancelAnimationFrame(frame);
      flush();
      signal.removeEventListener('abort', cancel);
      reader.releaseLock();
    }
  }

  const preferred = (): Mode => props.supportsStream && Date.now() >= retryAt ? 'live' : 'fallback';

  async function read(mode: Mode) {
    stop();
    if (lifetime.signal.aborted || document.hidden) return;
    const controller = new AbortController();
    run = controller;
    const signal = controller.signal;
    setFailure('');
    setReadingSnapshot(mode !== 'live');
    setStatus(mode === 'live' ? '正在连接实时日志…' : '正在读取日志快照…');
    try {
      if (mode === 'live') {
        await stream(signal);
      } else {
        const truncated = await snapshot(signal);
        setStatus([
          live() ? '实时流不可用，每 3 秒读取日志快照。' : '已暂停实时日志。',
          truncated ? '日志输出已截断（64 KiB）。' : '',
        ].filter(Boolean).join(' '));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof APIError && error.status === 401) {
        setStatus('');
        setLive(false);
        await props.confirmSession();
        return;
      }
      if (mode !== 'live') {
        setStatus(live() ? '将重新读取日志。' : '已暂停实时日志。');
        setFailure(describeError(error));
      }
    } finally {
      if (run === controller && !signal.aborted) {
        run = undefined;
        setReadingSnapshot(false);
        if (live()) {
          if (mode === 'live') {
            retryAt = Date.now() + 30000;
            setStatus('实时流不可用，正在切换到快照。');
            timer = setTimeout(() => void read('fallback'), 300);
          } else {
            timer = setTimeout(() => void read(preferred()), 3000);
          }
        }
      }
    }
  }

  function restart(clear = false) {
    stop();
    if (clear) publish('');
    retryAt = 0;
    if (live()) void read(preferred());
    else setStatus('已暂停实时日志，手动刷新可读取新快照。');
  }

  function download() {
    if (!log()) return;
    const url = URL.createObjectURL(new Blob([log()], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = (props.name.replace(/[^\w.-]+/g, '_') || 'container') + '.log';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  onMount(() => {
    void read(preferred());
    const visibility = () => {
      if (document.hidden) stop();
      else if (live()) restart();
    };
    document.addEventListener('visibilitychange', visibility, { signal: lifetime.signal });
    window.addEventListener('pagehide', stop, { signal: lifetime.signal });
    window.addEventListener('pageshow', event => { if (event.persisted && live()) restart(); }, { signal: lifetime.signal });
  });
  onCleanup(() => { lifetime.abort(); stop(); });

  return <section class="panel" aria-label="容器日志">
    <a href={props.back} onClick={event => props.navigate(event, props.back)}>返回容器详情</a>
    <h2>容器日志 · {props.name}</h2>
    <div class={styles.toolbar}>
      <label>过滤日志<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} maxlength="200" /></label>
      <label>日志范围<select value={allRuns() ? 'all' : 'current'} onChange={event => { setAllRuns(event.currentTarget.value === 'all'); restart(true); }}>
        <option value="current">本次运行</option><option value="all">全部运行</option>
      </select></label>
      <label>尾部行数<select value={String(tail())} onChange={event => { setTail(Number(event.currentTarget.value)); restart(); }}>
        <For each={[100, 200, 500, 1000]}>{lines => <option value={lines}>{lines} 行</option>}</For>
      </select></label>
      <label class={styles.check}><input type="checkbox" checked={timestamps()} onChange={event => { setTimestamps(event.currentTarget.checked); restart(true); }} /> 时间戳</label>
      <label class={styles.check}><input type="checkbox" role="switch" checked={live()} onChange={event => { setLive(event.currentTarget.checked); restart(); }} /> 实时</label>
      <button onClick={() => void read('snapshot')} disabled={readingSnapshot()}>刷新日志</button>
      <button onClick={download} disabled={!log()}>下载日志</button>
    </div>
    <p class="muted" role="status">{[status(), filtered().count].filter(Boolean).join(' · ')}</p>
    {failure() && <p class="error" role="alert">{failure()}</p>}
    <pre class={styles.output} ref={output} tabindex="0" aria-label="日志输出">{filtered().text || '暂无容器日志。'}</pre>
  </section>;
}
