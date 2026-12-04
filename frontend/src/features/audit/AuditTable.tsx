import { For, Show, createEffect, createSignal, on, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import styles from './AuditTable.module.css';

type Event = {
  id: number; created_at: string; action: string; actor: string; actor_name?: string;
  subject: string; subject_name?: string; detail: string;
};
const actions: Record<string, string> = {
  'account.changed': '修改账户', 'account.created': '创建用户',
  'account.password_locked': '锁定账户', 'account.password_reset': '重置密码',
  'agent.token_created': '生成 Agent 接入令牌',
  'alert.settings_cleared': '恢复默认告警阈值', 'alert.settings_updated': '更新告警阈值',
  'alert.target_created': '添加告警通知目标', 'alert.target_deleted': '删除告警通知目标',
  'ci_credential.issued': '签发流水线令牌', 'ci_credential.revoked': '撤销流水线令牌', 'ci_credential.deleted': '删除流水线令牌',
  'compose_template.version_created': '创建 Compose 模板版本', 'container.terminal': '进入容器终端',
  'container.terminal.closed': '退出容器终端', 'node.deleted': '移除 Agent',
  'node.display_name_changed': '修改节点显示名称', 'platform.initialized': '初始化平台',
  'platform_admin.changed': '调整平台管理员权限', 'registry.created': '添加镜像仓库',
  'registry.credential_rotated': '更新镜像仓库凭证', 'registry.updated': '编辑镜像仓库',
  'registry.disabled': '停用镜像仓库', 'registry.enabled': '启用镜像仓库',
  'webhook.created': '创建容器更新 Webhook', 'webhook.revoked': '撤销容器更新 Webhook',
};
const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
function moment(value: string) {
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? value.replace(' ', 'T') + 'Z' : value;
  const date = new Date(normalized);
  return { datetime: normalized, label: Number.isFinite(date.getTime()) ? time.format(date) : '—' };
}

export function AuditTable(props: { endpoint: string; title: string; refreshKey?: number; confirmSession: () => Promise<void> }) {
  const [events, setEvents] = createSignal<Event[]>([]);
  const [cursor, setCursor] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createSignal('');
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
      setIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  createEffect(on(() => [props.endpoint, props.refreshKey], () => void load()));

  return <>
    <button type="button" disabled={loading()} onClick={() => void load()}>刷新审计</button>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={events().length} fallback={<p role="status">{loading() ? '正在读取审计记录…' : '暂无记录。'}</p>}>
      <div class={styles.table} role="region" aria-label={props.title} tabindex="0">
        <table><thead><tr><th>时间</th><th>操作</th><th>操作者</th><th>对象</th><th>详情</th></tr></thead>
          <tbody><For each={events()}>{item => {
            const date = moment(item.created_at);
            const actor = item.actor === 'local' ? '本地命令行' : item.actor === 'system' ? '系统' : item.actor;
            const detail = item.action === 'platform_admin.changed' ?
              item.detail === 'granted=true' ? '授予权限' : item.detail === 'granted=false' ? '移除权限' : item.detail : item.detail;
            return <tr>
              <td><time datetime={date.datetime}>{date.label}</time></td><td>{actions[item.action] || item.action}</td>
              <td>{item.actor_name || actor || '—'}</td><td>{item.subject_name || item.subject || '—'}</td><td>{detail || '—'}</td>
            </tr>;
          }}</For></tbody>
        </table>
      </div>
    </Show>
    <Show when={cursor()}><button type="button" disabled={loading()} onClick={() => void load(cursor())}>加载更早记录</button></Show>
  </>;
}
