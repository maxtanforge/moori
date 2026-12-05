import { createFeedback } from '../../i18n/feedback';
import { TableRegion } from '../../ui/components/TableRegion';
import type { MessageKey } from '../../i18n/messages/zh-CN';
import { dateFormatter, formatMessage, t, translateCode } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { For, Show, createEffect, createSignal, onSettled, untrack } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { operationLabel, pending, type Operation } from './nodeOperations';
import styles from './OperationHistory.module.css';

type Entry = Pick<Operation<unknown>, 'id' | 'state' | 'error'> & {
  action: string; target?: string; created_at: string;
};
type Page = { items: Entry[]; next?: string; total_pages: number };

const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
const labels: Record<string, MessageKey> = {
  'container.create': 'inventory.createContainer', 'container.start': 'operation.start', 'container.stop': 'operation.stop',
  'container.restart': 'operation.restart', 'container.pause': 'operation.pause', 'container.resume': 'operation.resume',
  'container.remove': 'inventory.deleteContainer', 'container.rename': 'operation.rename', 'container.replace': 'operation.rebuild',
  'container.release': 'operation.release', 'container.resources': 'operation.updateLimits', 'compose.remove': 'operation.deleteCompose',
  'compose.source-create': 'compose.newProject', 'compose.source-save': 'operation.saveSource',
  'compose.source-deploy': 'operation.deploySource', 'image.pull': 'inventory.pullImage', 'image.tag': 'operation.tag',
  'image.untag': 'inventory.untagImage', 'image.delete': 'operation.deleteImage', 'image.push': 'inventory.pushImage',
  'image.import': 'inventory.importImage', 'network.create': 'inventory.createNetwork', 'network.delete': 'operation.deleteNetwork',
  'network.connect': 'operation.connect', 'network.disconnect': 'operation.disconnect', 'volume.create': 'inventory.createVolume', 'volume.delete': 'operation.deleteVolume',
};

export function OperationHistory(props: {
  id: string; operation?: string; root: string; navigate: (event: MouseEvent, path: string) => void;
  confirmSession: () => Promise<void>;
}) {
  const [entries, setEntries] = createSignal<Entry[]>([]);
  const [entry, setEntry] = createSignal<Entry>();
  const [cursors, setCursors] = createSignal(['']);
  const [next, setNext] = createSignal('');
  const [pages, setPages] = createSignal(0);
  const [loading, setLoading] = createSignal(true);
  const [failure, setFailure] = createFeedback();
  const readPath = '/api/v1/nodes/' + encodeURIComponent(props.id) + '/operations';
  const link = props.root + '/operations';
  let active: AbortController | undefined;

  async function load(operation: string | undefined, page: string[]) {
    active?.abort();
    const controller = new AbortController();
    active = controller;
    setLoading(true);
    setFailure('');
    try {
      if (operation) {
        const result = await request<Entry[]>(readPath + '?id=' + encodeURIComponent(operation), { signal: controller.signal });
        if (!controller.signal.aborted) setEntry(result[0]);
      } else {
        const cursor = page.at(-1) || '';
        const result = await request<Page>(readPath + '?limit=20&after=' + encodeURIComponent(cursor), { signal: controller.signal });
        if (controller.signal.aborted) return;
        setEntries(result.items);
        setCursors(page);
        setPages(result.total_pages);
        setNext(result.next || '');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(() => describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (active === controller && !controller.signal.aborted) {
        active = undefined;
        setLoading(false);
      }
    }
  }

  createEffect(() => props.operation, operation => {
    setEntry(undefined);
    void load(operation, untrack(cursors));
  });

  onSettled(() => {
    const timer = setInterval(() => {
      if (document.hidden || loading()) return;
      if (!props.operation || entry() && pending(entry()!)) void load(props.operation, cursors());
    }, 10000);
    return () => { clearInterval(timer); active?.abort(); };
  });

  const status = (item: Entry) => operationLabel(item.state);
  return <section class="panel" aria-label={t('operation.nodeHistory')}>
    <div class={styles.heading}>
      <h2>{t('inventory.history')}</h2>
      <button type="button" disabled={loading()} onClick={() => void load(props.operation, cursors())}>{t('pipeline.refreshHistory')}</button>
    </div>
    <Show when={failure()}><Notice>{failure()}</Notice></Show>
    <Show when={props.operation} fallback={<>
      <TableRegion class={styles.table} label={t('operation.list')}>
        <table><thead><tr><th>{t('pipeline.actions')}</th><th>{t('pipeline.status')}</th><th>{t('deploy.target')}</th><th>{t('operation.submitted')}</th></tr></thead>
          <tbody><For each={entries()} fallback={<tr><td colspan="4">{loading() ? t('operation.loading') : t('operation.empty')}</td></tr>}>
            {item => <tr>
              <td><a href={link + '/' + item.id} onClick={event => props.navigate(event, link + '/' + item.id)}>{translateCode(labels, item.action)}</a></td>
              <td data-state={item.state}>{status(item)}</td>
              <td><code>{item.target || '—'}</code></td>
              <td>{date.format(new Date(item.created_at))}</td>
            </tr>}
          </For></tbody>
        </table>
      </TableRegion>
      <div class={styles.pagination}>
        <button type="button" disabled={loading() || cursors().length <= 1} onClick={() => void load(undefined, cursors().slice(0, -1))}>{t('operation.previous')}</button>
        <span>{pages() ? formatMessage('operation.pageTotal', { page: cursors().length, total: pages() }) : formatMessage('operation.page', { page: cursors().length })}</span>
        <button type="button" disabled={loading() || !next()} onClick={() => void load(undefined, [...cursors(), next()])}>{t('operation.next')}</button>
      </div>
    </>}>
      <a href={link} onClick={event => props.navigate(event, link)}>{t('operation.back')}</a>
      <Show when={entry()} fallback={<p role="status">{loading() ? t('pipeline.loadingHistory') : t('operation.notFound')}</p>}>
        {item => <div class={styles.detail}>
          <h3>{translateCode(labels, item().action)}</h3>
          <p role="status" data-state={item().state}>{status(item())}</p>
          <p>{t('operation.number')} <code>{item().id}</code></p>
          <p>{t('deploy.target')} <code>{item().target || '—'}</code></p>
          <p>{t('operation.submittedAt')} {date.format(new Date(item().created_at))}</p>
          <Show when={item().error}><Notice>{item().error}</Notice></Show>
        </div>}
      </Show>
    </Show>
  </section>;
}
