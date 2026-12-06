import { createHistoryPage } from '../../api/historyPage';
import { Pagination } from '../../ui/components/Pagination';
import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import { TableRegion } from '../../ui/components/TableRegion';
import { dateFormatter, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { For, Show } from 'solid-js';
import styles from './AuditTable.module.css';

type Event = {
  id: number; created_at: string; action: string; actor: string; actor_name?: string;
  subject: string; subject_name?: string; detail: string;
};
const actions: Partial<Record<string, MessageKey>> = {
  'target.registered': iMap.deploy.auditTargetRegistered, 'member.changed': iMap.deploy.auditMemberChanged,
  'ci_target.created': iMap.deploy.auditTargetCreated, 'ci_target.updated': iMap.deploy.auditTargetUpdated,
  'ci_target.deleted': iMap.deploy.auditTargetDeleted, 'deployment.requested': iMap.deploy.auditDeploymentRequested,
  'deployment.state_changed': iMap.deploy.auditDeploymentStateChanged,
  'account.changed': iMap.audit.event_account_changed, 'account.created': iMap.audit.event_account_created,
  'account.password_locked': iMap.audit.event_account_password_locked, 'account.password_reset': iMap.audit.event_account_password_reset,
  'agent.token_created': iMap.audit.event_agent_token_created,
  'alert.settings_cleared': iMap.audit.event_alert_settings_cleared, 'alert.settings_updated': iMap.audit.event_alert_settings_updated,
  'alert.target_created': iMap.audit.event_alert_target_created, 'alert.target_deleted': iMap.audit.event_alert_target_deleted,
  'ci_credential.issued': iMap.audit.event_ci_credential_issued, 'ci_credential.revoked': iMap.audit.event_ci_credential_revoked, 'ci_credential.deleted': iMap.audit.event_ci_credential_deleted,
  'compose_template.version_created': iMap.audit.event_compose_template_version_created, 'container.terminal': iMap.audit.event_container_terminal,
  'container.terminal.closed': iMap.audit.event_container_terminal_closed, 'node.deleted': iMap.audit.event_node_deleted,
  'node.display_name_changed': iMap.audit.event_node_display_name_changed, 'platform.initialized': iMap.audit.event_platform_initialized,
  'platform_admin.changed': iMap.audit.event_platform_admin_changed, 'registry.created': iMap.audit.event_registry_created,
  'registry.credential_rotated': iMap.audit.event_registry_credential_rotated, 'registry.updated': iMap.audit.event_registry_updated,
  'registry.disabled': iMap.audit.event_registry_disabled, 'registry.enabled': iMap.audit.event_registry_enabled,
  'webhook.created': iMap.audit.event_webhook_created, 'webhook.revoked': iMap.audit.event_webhook_revoked,
};
const time = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
function moment(value: string) {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const date = new Date(normalized);
  return { datetime: normalized, label: Number.isFinite(date.getTime()) ? time.format(date) : '—' };
}

export function AuditTable(props: { endpoint: string; title: string; showHeading?: boolean; refreshKey?: number; confirmSession: () => Promise<void> }) {
  const pages = createHistoryPage<Event>(() => props.endpoint, props.confirmSession, 'before', () => props.refreshKey);
  const { issue, loading, load } = pages;
  const events = () => pages.records().items;

  return <>
    <div class="section-heading">
      <Show when={props.showHeading}><h2>{props.title}</h2></Show>
      <button type="button" disabled={loading()} onClick={() => void load()}>{t(iMap.audit.refresh)}</button>
    </div>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={events().length} fallback={<p role="status">{loading() ? t(iMap.audit.loading) : t(iMap.audit.empty)}</p>}>
      <TableRegion fill class={styles.table} label={props.title}>
        <table><thead><tr><th>{t(iMap.audit.time)}</th><th>{t(iMap.pipeline.actions)}</th><th>{t(iMap.audit.actor)}</th><th>{t(iMap.audit.subject)}</th><th>{t(iMap.audit.details)}</th></tr></thead>
          <tbody><For each={events()}>{item => {
            const date = () => moment(item.created_at);
            const actor = () => item.actor === 'local' ? t(iMap.audit.local) : item.actor === 'system' ? t(iMap.nav.system) : item.actor;
            const detail = () => item.action === 'platform_admin.changed' ?
              item.detail === 'granted=true' ? t(iMap.pipeline.giveAccess) : item.detail === 'granted=false' ? t(iMap.audit.revoked) : item.detail : item.detail;
            return <tr>
              <td class="table-compact"><time datetime={date().datetime}>{date().label}</time></td><td class="table-text">{actions[item.action] ? t(actions[item.action]!) : item.action}</td>
              <td>{item.actor_name || actor() || '—'}</td><td class="table-text"><span class="table-value">{item.subject_name || item.subject || '—'}</span></td><td><span class="table-value">{detail() || '—'}</span></td>
            </tr>;
          }}</For></tbody>
        </table>
      </TableRegion>
    </Show>
    <Show when={events().length && (pages.page() > 1 || pages.hasNext())}><Pagination pages={pages} /></Show>
  </>;
}
