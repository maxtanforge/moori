import { For, Show, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { NodeEnrollment } from './NodeEnrollment';
import styles from './NodeDirectory.module.css';

type Agent = { id: string; generation: number; display_name?: string; version?: string };
type Draft = { action: 'rename' | 'remove'; node: Agent };
type Health = { agent: string; generation: number; contact: string; last_contact?: string; version?: string };

const contactLabels: Record<string, string> = {
  online: '在线', offline: '离线', never_seen: '尚未连接', disabled: '不可用',
};
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

export function NodeDirectory(props: { localExecution: boolean; localMessage?: string; serverVersion?: string; confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void }) {
  const [agents, setAgents] = createSignal<Agent[]>([]);
  const [health, setHealth] = createSignal<Health[]>([]);
  const [query, setQuery] = createSignal('');
  const [contact, setContact] = createSignal('');
  const [loading, setLoading] = createSignal(true);
  const [lastError, setLastError] = createSignal('');
  const [healthError, setHealthError] = createSignal('');
  const [draft, setDraft] = createSignal<Draft>();
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;
  let running: AbortController | undefined;

  const nodes = createMemo(() => {
    const status = new Map(health().map(item => [`${item.agent}/${item.generation}`, item]));
    const local: Agent = { id: 'local', generation: 1, display_name: '本机 Docker' };
    const text = query().trim().toLowerCase();
    return [local, ...agents()].map(agent => {
      const sample = status.get(`${agent.id}/${agent.generation}`);
      const state = agent.id === 'local' && !props.localExecution ? 'disabled' : sample?.contact || '';
      return { ...agent, state, version: sample?.version || agent.version, lastContact: sample?.last_contact };
    }).filter(node =>
      (!contact() || node.state === contact()) &&
      [node.id, node.display_name, node.version].some(value => value?.toLowerCase().includes(text)),
    );
  });

  async function refresh(replace = false) {
    if (running && !replace) return;
    running?.abort();
    const controller = new AbortController();
    running = controller;
    setLoading(true);
    setLastError('');
    setHealthError('');
    try {
      const [registry, monitoring] = await Promise.allSettled([
        readPages<Agent>('/api/v1/agents', controller.signal),
        readPages<Health>('/api/v1/monitor/nodes', controller.signal),
      ]);
      if (controller.signal.aborted) return;
      if (registry.status === 'rejected') throw registry.reason;
      setAgents(registry.value);
      if (monitoring.status === 'fulfilled') setHealth(monitoring.value);
      else setHealthError('连接状态读取失败。');
    } catch (error) {
      if (controller.signal.aborted) return;
      setLastError(describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (!controller.signal.aborted) setLoading(false);
      if (running === controller) running = undefined;
    }
  }

  function open(value: Draft, button: HTMLElement) {
    if (saving()) return;
    setSaveError('');
    setDraft(value);
    opener = button;
    dialog?.showModal();
  }

  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const current = draft();
    if (!current || saving()) return;
    const { node, action } = current;
    const name = String(new FormData(event.currentTarget).get('display_name') || '').trim();
    const id = encodeURIComponent(node.id);
    setSaving(true);
    setSaveError('');
    try {
      if (action === 'rename') {
        await request('/api/v1/nodes/' + id + '/display-name', {
          method: 'POST', body: { display_name: name }, signal: lifetime.signal,
        });
      } else {
        await request('/api/v1/agents/' + id, {
          method: 'DELETE', body: { generation: node.generation }, signal: lifetime.signal,
        });
      }
      if (lifetime.signal.aborted) return;
      if (action === 'remove') setAgents(previous => previous.filter(item => item.id !== node.id));
      else setAgents(previous => previous.map(item => item.id === node.id ? { ...item, display_name: name } : item));
      setNotice(action === 'remove' ? 'Agent 已移除。' : '节点名称已保存。');
      dialog?.close();
      await refresh(true);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setSaveError(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  onMount(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
    onCleanup(() => {
      clearInterval(timer);
      running?.abort();
    });
  });

  return <>
    <header class={styles.heading}>
      <div><h1>Docker 节点</h1><p class="muted">查看本机 Docker 和远程 Agent 的状态。</p></div>
      <div class={styles.actions}>
        <button type="button" onClick={() => void refresh()} disabled={loading()}>刷新</button>
        <NodeEnrollment serverVersion={props.serverVersion} refresh={() => void refresh(true)} confirmSession={props.confirmSession} />
      </div>
    </header>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={!props.localExecution && props.localMessage}><p class="muted">{props.localMessage}</p></Show>
    <Show when={lastError()}><p class="error" role="alert">{lastError()}</p></Show>
    <Show when={healthError()}><p class="error" role="status">{healthError()}</p></Show>
    <section class="panel">
      <div class={styles.filters}>
        <label>搜索节点<input type="search" placeholder="名称、节点 ID、Agent 版本" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
        <label>连接状态<select value={contact()} onChange={event => setContact(event.currentTarget.value)}>
          <option value="">全部</option>
          <For each={Object.entries(contactLabels)}>{([key, value]) => <option value={key}>{value}</option>}</For>
        </select></label>
      </div>
      <Show when={nodes().length > 0} fallback={<p role="status">没有匹配的节点。</p>}>
        <ul class={styles.nodes}>
          <For each={nodes()}>{node => <li class={styles.node}>
            <div>
              <a href={`/ui/nodes/${encodeURIComponent(node.id)}/overview`}
                onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{node.display_name || node.id}</a>
              <Show when={node.id !== 'local'}><small>{node.display_name ? node.id + ' · ' : ''}{node.version ? 'Agent ' + node.version : 'Agent 版本未上报'}</small></Show>
            </div>
            <span class={styles.status} data-contact={node.state}>{contactLabels[node.state] || '未采集状态'}</span>
            <small class={styles.contact}>最近联系 {node.lastContact ? date.format(new Date(node.lastContact)) : '—'}</small>
            <Show when={node.id !== 'local'}><div class={styles.actions}>
              <button type="button" onClick={event => open({ action: 'rename', node }, event.currentTarget)}>改名</button>
              <button type="button" onClick={event => open({ action: 'remove', node }, event.currentTarget)}>移除</button>
            </div></Show>
          </li>}</For>
        </ul>
      </Show>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="node-change"
      onCancel={event => { if (saving()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <Show when={draft()} keyed>{current => <form method="post" onSubmit={save}>
        <h2 id="node-change">{current.action === 'rename' ? '编辑显示名称' : '移除 Agent'} · {current.node.id}</h2>
        <Show when={current.action === 'rename'} fallback={
          <p>移除后此 Agent 的凭证、部署绑定及 Webhook 授权将失效。请确认该节点上的任务已经完成。</p>
        }>
          <label>显示名称（可留空）<input name="display_name" maxlength="128"
            value={current.node.display_name || ''} /></label>
        </Show>
        <Show when={saveError()}><p role="alert" class="error">{saveError()}</p></Show>
        <div class={styles.actions}>
          <button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>取消</button>
          <button class="primary" type="submit" disabled={saving()}>{current.action === 'rename' ? '保存' : '确认移除'}</button>
        </div>
      </form>}</Show>
    </dialog>
  </>;
}
