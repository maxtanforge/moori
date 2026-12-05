import { createFeedback } from '../../i18n/feedback';
import { TableRegion } from '../../ui/components/TableRegion';
import type { MessageKey } from '../../i18n/messages/zh-CN';
import { dateFormatter, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import styles from './AuditTable.module.css';

type Event = {
  id: number; created_at: string; action: string; actor: string; actor_name?: string;
  subject: string; subject_name?: string; detail: string;
};
const actions: Partial<Record<string, MessageKey>> = {
  'account.changed': 'audit.event.account.changed', 'account.created': 'audit.event.account.created',
  'account.password_locked': 'audit.event.account.password_locked', 'account.password_reset': 'audit.event.account.password_reset',
  'agent.token_created': 'audit.event.agent.token_created',
  'alert.settings_cleared': 'audit.event.alert.settings_cleared', 'alert.settings_updated': 'audit.event.alert.settings_updated',
  'alert.target_created': 'audit.event.alert.target_created', 'alert.target_deleted': 'audit.event.alert.target_deleted',
  'ci_credential.issued': 'audit.event.ci_credential.issued', 'ci_credential.revoked': 'audit.event.ci_credential.revoked', 'ci_credential.deleted': 'audit.event.ci_credential.deleted',
  'compose_template.version_created': 'audit.event.compose_template.version_created', 'container.terminal': 'audit.event.container.terminal',
  'container.terminal.closed': 'audit.event.container.terminal.closed', 'node.deleted': 'audit.event.node.deleted',
  'node.display_name_changed': 'audit.event.node.display_name_changed', 'platform.initialized': 'audit.event.platform.initialized',
  'platform_admin.changed': 'audit.event.platform_admin.changed', 'registry.created': 'audit.event.registry.created',
  'registry.credential_rotated': 'audit.event.registry.credential_rotated', 'registry.updated': 'audit.event.registry.updated',
  'registry.disabled': 'audit.event.registry.disabled', 'registry.enabled': 'audit.event.registry.enabled',
  'webhook.created': 'audit.event.webhook.created', 'webhook.revoked': 'audit.event.webhook.revoked',
};
const time = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
function moment(value: string) {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const date = new Date(normalized);
  return { datetime: normalized, label: Number.isFinite(date.getTime()) ? time.format(date) : '—' };
}

export function AuditTable(props: { endpoint: string; title: string; refreshKey?: number; confirmSession: () => Promise<void> }) {
  const [events, setEvents] = createSignal<Event[]>([]);
  const [cursor, setCursor] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  let running: AbortController | undefined;
  onCleanup(() => running?.abort());

  async function load(before = 0) {
    running?.abort();
    const controller = new AbortController();
    running = controller;
    setLoading(true);
    setIssue('');
    try {
      const next = await request<{ items: Event[]; next?: number }>(props.endpoint + '?before=' + before, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setEvents(old => before ? [...old, ...next.items] : next.items);
      setCursor(next.next || 0);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  createEffect(() => [props.endpoint, props.refreshKey], () => void load());

  return <>
    <button type="button" disabled={loading()} onClick={() => void load()}>{t('audit.refresh')}</button>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={events().length} fallback={<p role="status">{loading() ? t('audit.loading') : t('audit.empty')}</p>}>
      <TableRegion class={styles.table} label={props.title}>
        <table><thead><tr><th>{t('audit.time')}</th><th>{t('pipeline.actions')}</th><th>{t('audit.actor')}</th><th>{t('audit.subject')}</th><th>{t('audit.details')}</th></tr></thead>
          <tbody><For each={events()}>{item => {
            const date = () => moment(item.created_at);
            const actor = () => item.actor === 'local' ? t('audit.local') : item.actor === 'system' ? t('nav.system') : item.actor;
            const detail = () => item.action === 'platform_admin.changed' ?
              item.detail === 'granted=true' ? t('pipeline.giveAccess') : item.detail === 'granted=false' ? t('audit.revoked') : item.detail : item.detail;
            return <tr>
              <td><time datetime={date().datetime}>{date().label}</time></td><td>{actions[item.action] ? t(actions[item.action]!) : item.action}</td>
              <td>{item.actor_name || actor() || '—'}</td><td>{item.subject_name || item.subject || '—'}</td><td>{detail() || '—'}</td>
            </tr>;
          }}</For></tbody>
        </table>
      </TableRegion>
    </Show>
    <Show when={cursor()}><button type="button" disabled={loading()} onClick={() => void load(cursor())}>{t('audit.earlier')}</button></Show>
  </>;
}
