import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { PageHeader } from '../../ui/components/PageHeader';
import { dateFormatter, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { NodeEnrollment } from './NodeEnrollment';
import styles from './NodeDirectory.module.css';

type Agent = { id: string; generation: number; display_name?: string; version?: string };
type Draft = { action: 'rename' | 'remove'; node: Agent };
type Health = { agent: string; generation: number; contact: string; last_contact?: string; version?: string };

const contactLabels: Record<string, MessageKey> = {
  online: iMap.nodes.online, offline: iMap.nodes.offline, never_seen: iMap.nodes.neverSeen, disabled: iMap.nodes.disabled,
};
const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

export function NodeDirectory(props: { localExecution: boolean; localMessage?: string; serverVersion?: string; confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void }) {
  const [agents, setAgents] = createSignal<Agent[]>([]);
  const [health, setHealth] = createSignal<Health[]>([]);
  const [query, setQuery] = createSignal('');
  const [contact, setContact] = createSignal('');
  const [loading, setLoading] = createSignal(true);
  const [lastError, setLastError] = createFeedback();
  const [healthError, setHealthError] = createFeedback();
  const [draft, setDraft] = createSignal<Draft>();
  const [saving, setSaving] = createSignal(false);
  const [saveError, setSaveError] = createFeedback();
  const [notice, setNotice] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;
  let running: AbortController | undefined;

  const nodes = createMemo(() => {
    const status = new Map(health().map(item => [`${item.agent}/${item.generation}`, item]));
    const local: Agent = { id: 'local', generation: 1, display_name: t(iMap.pipeline.localDocker) };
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
      else setHealthError(() => t(iMap.nodes.contactFailed));
    } catch (error) {
      if (controller.signal.aborted) return;
      setLastError(() => describeError(error));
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
      setNotice(action === 'remove' ? t(iMap.nodes.removed) : t(iMap.nodes.nameSaved));
      dialog?.close();
      await refresh(true);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setSaveError(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  onSettled(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 15000);
    onCleanup(() => {
      clearInterval(timer);
      running?.abort();
    });
  });

  return <>
    <PageHeader class={styles.heading} title={t(iMap.nav.nodes)} description={t(iMap.nodes.intro)}>
      <div class={styles.actions}>
        <button type="button" onClick={() => void refresh()} disabled={loading()}>{t(iMap.pipeline.refresh)}</button>
        <NodeEnrollment serverVersion={props.serverVersion} refresh={() => void refresh(true)} confirmSession={props.confirmSession} />
      </div>
    </PageHeader>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={!props.localExecution && props.localMessage}><p class="muted">{props.localMessage}</p></Show>
    <Show when={lastError()}><Notice>{lastError()}</Notice></Show>
    <Show when={healthError()}><p class="error" role="status">{healthError()}</p></Show>
    <section class="panel">
      <div class={styles.filters}>
        <label>{t(iMap.nodes.search)}<input type="search" placeholder={t(iMap.nodes.searchBy)} value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
        <label>{t(iMap.nodes.connection)}<select value={contact()} onChange={event => setContact(event.currentTarget.value)}>
          <option value="">{t(iMap.nodes.all)}</option>
          <For each={Object.entries(contactLabels)}>{([key, value]) => <option value={key}>{t(value)}</option>}</For>
        </select></label>
      </div>
      <Show when={nodes().length > 0} fallback={<p role="status">{t(iMap.nodes.noMatch)}</p>}>
        <ul class={styles.nodes}>
          <For each={nodes()}>{node => <li class={styles.node}>
            <div>
              <a href={`/nodes/${encodeURIComponent(node.id)}/overview`}
                onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{node.display_name || node.id}</a>
              <Show when={node.id !== 'local'}><small>{node.display_name ? node.id + ' · ' : ''}{node.version ? 'Agent ' + node.version : t(iMap.nodes.noVersion)}</small></Show>
            </div>
            <span class={styles.status} data-contact={node.state}>{t(contactLabels[node.state] || iMap.nodes.noContact)}</span>
            <small class={styles.contact}>{t(iMap.nodes.lastContact)} {node.lastContact ? date.format(new Date(node.lastContact)) : '—'}</small>
            <Show when={node.id !== 'local'}><div class={styles.actions}>
              <button type="button" onClick={event => open({ action: 'rename', node }, event.currentTarget)}>{t(iMap.nodes.rename)}</button>
              <button type="button" onClick={event => open({ action: 'remove', node }, event.currentTarget)}>{t(iMap.nodes.remove)}</button>
            </div></Show>
          </li>}</For>
        </ul>
      </Show>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="node-change"
      onCancel={event => { if (saving()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <Show when={draft()} keyed>{current => <form method="post" onSubmit={save}>
        <h2 id="node-change">{current.action === 'rename' ? t(iMap.nodes.editName) : t(iMap.nodes.removeAgent)} · {current.node.id}</h2>
        <Show when={current.action === 'rename'} fallback={
          <p>{t(iMap.nodes.removeEffect)}</p>
        }>
          <label>{t(iMap.nodes.optionalName)}<input name="display_name" maxlength="128"
            defaultValue={current.node.display_name || ''} /></label>
        </Show>
        <Show when={saveError()}><Notice>{saveError()}</Notice></Show>
        <div class={styles.actions}>
          <button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>{t(iMap.common.cancel)}</button>
          <button class="primary" type="submit" disabled={saving()}>{current.action === 'rename' ? t(iMap.common.save) : t(iMap.nodes.confirmRemoval)}</button>
        </div>
      </form>}</Show>
    </dialog>
  </>;
}
