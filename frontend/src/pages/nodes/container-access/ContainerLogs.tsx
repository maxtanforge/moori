import { iMap } from '../../../i18n/locales/generated/iMap';
import { createFeedback } from '../../../i18n/feedback';
import { t, formatMessage } from '../../../i18n/locales';
import { Notice } from '../../../ui/components/Notice';
import { For, createEffect, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError } from '../../../api/client';
import { submit, waitForOperation, type NodeIdentity } from '../../../shared/operations/nodeOperations';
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
  confirmSession: () => Promise<void>; back: string; list: string; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [tail, setTail] = createSignal(200);
  const [timestamps, setTimestamps] = createSignal(false);
  const [allRuns, setAllRuns] = createSignal(false);
  const [live, setLive] = createSignal(true);
  const [query, setQuery] = createSignal('');
  const [log, setLog] = createSignal('');
  const [received, setReceived] = createSignal(false);
  const [status, setStatus] = createSignal('');
  const [failure, setFailure] = createFeedback();
  const [readingSnapshot, setReadingSnapshot] = createSignal(false);
  const lifetime = new AbortController();
  let run: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryAt = 0;
  let output: HTMLPreElement | undefined;

  const filtered = createMemo(() => {
    if (!log() || !query().trim()) return { text: log(), count: '' };
    const lines = log().split('\n');
    if (lines.at(-1) === '') lines.pop();
    const search = query().trim().toLowerCase();
    const matched = lines.filter(line => line.toLowerCase().includes(search));
    return { text: matched.join('\n') || t(iMap.access.noLogMatch), count: formatMessage(iMap.access.matchCount, { matched: matched.length, total: lines.length }) };
  });

  function publish(text: string) {
    const pane = output;
    const nearBottom = pane && pane.scrollHeight - pane.clientHeight - pane.scrollTop < 24;
    setLog(text);
    if (pane && nearBottom) requestAnimationFrame(() => { if (pane.isConnected) pane.scrollTop = pane.scrollHeight; });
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
    if (job.state !== 'succeeded') throw new Error(job.error || t(iMap.access.missingLogs));
    signal.throwIfAborted();
    const result = bound(job.result?.log || '', command.tail);
    setReceived(true);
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
      throw new APIError(response.status, t(iMap.access.streamFailed));
    }
    signal.throwIfAborted();
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    publish('');
    setStatus(t(iMap.access.streamConnected));
    let buffer = '';
    let clipped = false;
    let frame: number | undefined;
    const flush = () => {
      frame = undefined;
      if (signal.aborted) return;
      setReceived(true);
      publish(buffer);
      if (clipped) setStatus(t(iMap.access.streamBounded));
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
    setStatus(mode === 'live' ? t(iMap.access.connectingLogs) : t(iMap.access.readingSnapshot));
    try {
      if (mode === 'live') {
        await stream(signal);
      } else {
        const truncated = await snapshot(signal);
        setStatus([
          live() ? t(iMap.access.polling) : t(iMap.access.paused),
          truncated ? t(iMap.access.truncated) : '',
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
        setStatus(live() ? t(iMap.access.reload) : t(iMap.access.paused));
        setFailure(() => describeError(error));
      }
    } finally {
      if (run === controller && !signal.aborted) {
        run = undefined;
        setReadingSnapshot(false);
        if (live()) {
          if (mode === 'live') {
            retryAt = Date.now() + 30000;
            setStatus(t(iMap.access.fallback));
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
    if (clear) { setReceived(false); publish(''); }
    retryAt = 0;
    if (live()) void read(preferred());
    else setStatus(t(iMap.access.pausedRefresh));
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

  let previousScope: { allRuns: boolean; timestamps: boolean } | undefined;
  createEffect(() => ({ tail: tail(), timestamps: timestamps(), allRuns: allRuns(), live: live() }), options => {
    const clear = !previousScope || previousScope.allRuns !== options.allRuns || previousScope.timestamps !== options.timestamps;
    previousScope = options;
    restart(clear);
  });

  onSettled(() => {
    const visibility = () => {
      if (document.hidden) stop();
      else if (live()) restart();
    };
    document.addEventListener('visibilitychange', visibility, { signal: lifetime.signal });
    window.addEventListener('pagehide', stop, { signal: lifetime.signal });
    window.addEventListener('pageshow', event => { if (event.persisted && live()) restart(); }, { signal: lifetime.signal });
  });
  onCleanup(() => { lifetime.abort(); stop(); });

  return <section class={'panel workspace-scroll ' + styles.page} aria-labelledby="container-log-heading">
    <header class={styles.heading}><div><nav><a href={props.list} onClick={event => props.navigate(event, props.list)}>{t(iMap.inventory.backContainers)}</a> / <a href={props.back} onClick={event => props.navigate(event, props.back)}>{t(iMap.inventory.details)}</a></nav>
    <h1 id="container-log-heading">{t(iMap.access.logs)} <span>{props.name}</span></h1></div>
    <div class={styles.toolbar}>
      <label>{t(iMap.access.filterLogs)}<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} maxlength="200" /></label>
      <label>{t(iMap.access.scope)}<select value={allRuns() ? 'all' : 'current'} onChange={event => setAllRuns(event.currentTarget.value === 'all')}>
        <option value="current">{t(iMap.access.currentRun)}</option><option value="all">{t(iMap.access.allRuns)}</option>
      </select></label>
      <label>{t(iMap.access.tail)}<select value={String(tail())} onChange={event => setTail(Number(event.currentTarget.value))}>
        <For each={[100, 200, 500, 1000]}>{lines => <option value={lines}>{lines} {t(iMap.access.lines)}</option>}</For>
      </select></label>
      <label class="check-field"><input type="checkbox" checked={timestamps()} onChange={event => setTimestamps(event.currentTarget.checked)} /><span>{t(iMap.access.timestamps)}</span></label>
      <label class="check-field"><input type="checkbox" role="switch" checked={live()} onChange={event => setLive(event.currentTarget.checked)} /><span>{t(iMap.access.live)}</span></label>
      <button onClick={() => void read('snapshot')} disabled={readingSnapshot()}>{t(iMap.access.refreshLogs)}</button>
      <button onClick={download} disabled={!log()}>{t(iMap.access.downloadLogs)}</button>
    </div>
    </header>
    <p class="muted" role="status">{[status(), filtered().count].filter(Boolean).join(' · ')}</p>
    {failure() && <Notice>{failure()}</Notice>}
    <pre class={styles.output + " log-scroll"} ref={output} tabindex="0" aria-label={t(iMap.access.output)}>{filtered().text || (received() ? t(iMap.access.noLogs) : '')}</pre>
  </section>;
}
