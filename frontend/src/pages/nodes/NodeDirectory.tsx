import { Modal, ModalActions } from '../../ui/components/Modal';
import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { formatBytes } from '../../shared/inventory/resources';
import { Icon } from '../../ui/components/Icon';
import { PageHeader } from '../../ui/components/PageHeader';
import { dateFormatter, formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { NodeEnrollment } from './NodeEnrollment';
import styles from './NodeDirectory.module.css';

type Agent = { id: string; generation: number; display_name?: string; version?: string };
type Draft = { action: 'rename' | 'remove'; node: Agent };
type Health = { agent: string; generation: number; contact: string; last_contact?: string; version?: string;
  metrics?: string; sample?: { memory_bytes?: number; memory_available_bytes?: number } };
type Overview = {
  enabled: boolean;
  deployments: { active: number; succeeded_window: number; failed_window: number };
  alerts: { active: number; fired_window: number };
};

function currentMemory(health?: Health) {
  const total = health?.sample?.memory_bytes;
  const available = health?.sample?.memory_available_bytes;
  if (health?.metrics !== 'current' || !total || available == null || available < 0 || available > total) return;
  return { used: total - available, total };
}

const contactLabels: Record<string, MessageKey> = {
  online: iMap.nodes.online, offline: iMap.nodes.offline, never_seen: iMap.nodes.neverSeen, disabled: iMap.nodes.disabled,
};
const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

export function NodeDirectory(props: { localExecution: boolean; localMessage?: string; serverVersion?: string; confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void }) {
  const [overview, setOverview] = createSignal<Overview>();
  const [agents, setAgents] = createSignal<Agent[]>([]);
  const [health, setHealth] = createSignal<Health[]>();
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

  const directory = createMemo(() => {
    const status = new Map((health() || []).map(item => [`${item.agent}/${item.generation}`, item]));
    const local: Agent = { id: 'local', generation: 1, display_name: t(iMap.pipeline.localDocker) };
    return [local, ...agents()].map(agent => {
      const sample = status.get(`${agent.id}/${agent.generation}`);
      const state = agent.id === 'local' && !props.localExecution ? 'disabled' : sample?.contact || '';
      return { ...agent, state, version: sample?.version || agent.version, lastContact: sample?.last_contact, memory: currentMemory(sample) };
    });
  });
  const nodes = createMemo(() => {
    const text = query().trim().toLowerCase();
    return directory().filter(node =>
      (!contact() || node.state === contact()) &&
      [node.id, node.display_name, node.version].some(value => value?.toLowerCase().includes(text)),
    );
  });

  function count(state: '' | 'online' | 'offline') {
    if (lastError() || (state && (!health() || healthError())) || (loading() && !agents().length)) return '—';
    return state ? directory().filter(node => node.state === state).length : directory().length;
  }

  function independentRead<T>(load: (signal: AbortSignal) => Promise<T>, apply: (value: T) => void,
    failed: (error: unknown) => void, busy?: (value: boolean) => void) {
    let active: AbortController | undefined;
    onCleanup(() => active?.abort());
    return async (replace: boolean) => {
      if (active && !replace) return;
      active?.abort();
      const controller = new AbortController();
      active = controller;
      busy?.(true);
      try {
        const result = await load(controller.signal);
        if (!controller.signal.aborted) apply(result);
      } catch (error) {
        if (controller.signal.aborted) return;
        failed(error);
        if (error instanceof APIError && error.status === 401) await props.confirmSession();
      } finally {
        if (active === controller && !controller.signal.aborted) {
          active = undefined;
          busy?.(false);
        }
      }
    };
  }

  const readAgents = independentRead(signal => readPages<Agent>('/api/v1/agents', signal),
    agents => { setAgents(agents); setLastError(''); }, error => setLastError(() => describeError(error)), setLoading);
  const readHealth = independentRead(signal => readPages<Health>('/api/v1/monitor/nodes', signal),
    health => { setHealth(health); setHealthError(''); }, () => setHealthError(() => t(iMap.nodes.contactFailed)));
  const readOverview = independentRead(signal => request<Overview>('/api/v1/overview', { signal }),
    setOverview, () => setOverview(undefined));

  function refresh(replace = false) {
    void readHealth(replace);
    void readOverview(replace);
    return readAgents(replace);
  }

  function open(value: Draft) {
    if (saving()) return;
    setSaveError('');
    setDraft(value);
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
      setDraft(undefined);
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
    });
  });

  return <>
    <PageHeader icon="server" class={styles.heading} title={t(iMap.nodes.directory)}>
      <div class={styles.actions}>
        <NodeEnrollment serverVersion={props.serverVersion} refresh={() => void refresh(true)} confirmSession={props.confirmSession} />
      </div>
    </PageHeader>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={!props.localExecution && props.localMessage}><p class="muted">{props.localMessage}</p></Show>
    <Show when={lastError()}><Notice>{lastError()}</Notice></Show>
    <Show when={healthError()}><p class="error" role="status">{healthError()}</p></Show>
    <div class={styles.totals} role="group" aria-label={t(iMap.nodes.connection)}>
      <div class={styles.stat}>
        <span class="workspace-glyph"><Icon name="server" /></span>
        <div>{t(iMap.nodes.allNodes)} <strong>{count('')}</strong>
          <div class={styles.statusFilters}>
            <For each={['online', 'offline'] as const}>{state => <button type="button"
              aria-pressed={contact() === state ? 'true' : 'false'} onClick={() => setContact(contact() === state ? '' : state)}>
              {t(contactLabels[state])} {count(state)}
            </button>}</For>
          </div>
        </div>
      </div>
      <div class={styles.stat}><span class="workspace-glyph"><Icon name="deploy" /></span>
        <div>{t(iMap.nodes.activeDeployments)} <strong>{overview()?.deployments.active ?? '—'}</strong>
          <Show when={overview()?.deployments}>{stats => <small>{formatMessage(iMap.nodes.deploymentWindow, {
            success: stats().succeeded_window, failed: stats().failed_window,
          })}</small>}</Show>
        </div>
      </div>
      <div class={styles.stat}><span class="workspace-glyph"><Icon name="pulse" /></span>
        <div>{t(iMap.nodes.activeAlerts)} <strong>{overview()?.enabled ? overview()?.alerts.active : '—'}</strong>
          <Show when={overview()?.enabled && overview()?.alerts}>{alerts => <small>{formatMessage(iMap.nodes.alertWindow, { count: alerts().fired_window })}</small>}</Show>
        </div>
      </div>
    </div>
    <section class={'panel ' + styles.directoryPanel}>
      <header class={styles.filters}>
        <h2>{t(iMap.nav.nodes)}</h2>
        <input type="search" aria-label={t(iMap.nodes.search)} placeholder={t(iMap.nodes.search)} value={query()} onInput={event => setQuery(event.currentTarget.value)} />
        <select aria-label={t(iMap.nodes.connection)} value={contact()} onChange={event => setContact(event.currentTarget.value)}>
          <option value="">{t(iMap.nodes.all)}</option>
          <For each={Object.entries(contactLabels)}>{([key, value]) => <option value={key}>{t(value)}</option>}</For>
        </select>
        <button type="button" class="icon-button" aria-label={t(iMap.pipeline.refresh)} title={t(iMap.pipeline.refresh)}
          onClick={() => void refresh(true)} disabled={loading()}><Icon name="refresh" /></button>
      </header>
      <Show when={nodes().length > 0} fallback={<p role="status">{t(iMap.nodes.noMatch)}</p>}>
        <ul class={styles.nodes + " workspace-scroll"} tabindex="0" aria-label={t(iMap.nav.nodes)}>
          <For each={nodes()}>{node => <li class={styles.node} data-contact={node.state}>
            <div class={styles.nodeIdentity}>
              <span class="workspace-glyph"><Icon name={node.id === 'local' ? 'server' : 'remote'} /></span>
              <div><a href={`/nodes/${encodeURIComponent(node.id)}/overview`}
                onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{node.display_name || node.id}</a>
              <Show when={node.id !== 'local'}><small>{node.display_name ? node.id + ' · ' : ''}{node.version ? 'Agent ' + node.version : t(iMap.nodes.noVersion)}</small></Show>
              </div>
            </div>
            <span class={styles.status} data-contact={node.state}>{t(contactLabels[node.state] || iMap.nodes.noContact)}</span>
            <div class={styles.contact}><small>{t(iMap.nodes.lastContact)}</small><strong>{node.lastContact ? date.format(new Date(node.lastContact)) : '—'}</strong></div>
            <div class={styles.memory}><small>{t(iMap.nodes.usedMemory)}</small>
              <Show when={node.memory} fallback="—">{memory => <><strong>{formatBytes(memory().used)} / {formatBytes(memory().total)}</strong>
                <progress max={memory().total} value={memory().used} aria-label={t(iMap.nodes.usedMemory)} /></>}</Show>
            </div>
            <Show when={node.id !== 'local'}><div class={styles.actions}>
              <button type="button" class="icon-button" aria-label={t(iMap.nodes.rename)} title={t(iMap.nodes.rename)}
                onClick={() => open({ action: 'rename', node })}><Icon name="edit" /></button>
              <button type="button" class="icon-button" aria-label={t(iMap.nodes.remove)} title={t(iMap.nodes.remove)}
                onClick={() => open({ action: 'remove', node })}><Icon name="trash" /></button>
            </div></Show>
            <span class={styles.enter} aria-hidden="true"><Icon name="next" /></span>
          </li>}</For>
        </ul>
      </Show>
    </section>
    <Modal open={!!draft()} heading="node-change" pending={saving()} dismiss={() => setDraft(undefined)}
      title={t(draft()?.action === 'rename' ? iMap.nodes.editName : iMap.nodes.removeAgent)}
      subject={draft()?.node.id} description={draft()?.action === 'remove' ? t(iMap.nodes.removeEffect) : undefined}>
      <Show when={draft()} keyed>{current => <form method="post" onSubmit={save}>
        <Show when={current.action === 'rename'}>
          <label>{t(iMap.nodes.optionalName)}<input name="display_name" maxlength="128"
            defaultValue={current.node.display_name || ''} /></label>
        </Show>
        <Show when={saveError()}><Notice>{saveError()}</Notice></Show>
        <ModalActions>
          <button type="button" autofocus disabled={saving()} onClick={() => setDraft(undefined)}>{t(iMap.common.cancel)}</button>
          <button class={current.action === 'rename' ? 'primary' : 'danger'} type="submit" disabled={saving()}>{current.action === 'rename' ? t(iMap.common.save) : t(iMap.nodes.confirmRemoval)}</button>
        </ModalActions>
      </form>}</Show>
    </Modal>
  </>;
}
