import { For, Show, createEffect, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { operationStates, pending, type Operation } from './nodeOperations';
import styles from './OperationHistory.module.css';

type Entry = Pick<Operation<unknown>, 'id' | 'state' | 'error'> & {
  action: string; target?: string; created_at: string;
};
type Page = { items: Entry[]; next?: string; total_pages: number };

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const labels: Record<string, string> = {
  'container.create': '创建容器', 'container.start': '启动容器', 'container.stop': '停止容器',
  'container.restart': '重启容器', 'container.pause': '暂停容器', 'container.resume': '恢复容器',
  'container.remove': '删除容器', 'container.rename': '容器改名', 'container.replace': '重建容器',
  'container.release': '发布容器', 'container.resources': '更新资源限制', 'compose.remove': '删除 Compose 项目',
  'compose.source-create': '创建 Compose 项目', 'compose.source-save': '保存 Compose 源文件',
  'compose.source-deploy': '部署 Compose 源文件', 'image.pull': '拉取镜像', 'image.tag': '标记镜像',
  'image.untag': '移除镜像标签', 'image.delete': '删除镜像', 'image.push': '推送镜像',
  'image.import': '导入镜像', 'network.create': '创建网络', 'network.delete': '删除网络',
  'network.connect': '接入网络', 'network.disconnect': '断开网络', 'volume.create': '创建卷', 'volume.delete': '删除卷',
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
  const [failure, setFailure] = createSignal('');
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
      setFailure(describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (active === controller && !controller.signal.aborted) {
        active = undefined;
        setLoading(false);
      }
    }
  }

  createEffect(() => {
    const operation = props.operation;
    setEntry(undefined);
    void load(operation, untrack(cursors));
  });

  onMount(() => {
    const timer = setInterval(() => {
      if (document.hidden || loading()) return;
      if (!props.operation || entry() && pending(entry()!)) void load(props.operation, cursors());
    }, 10000);
    onCleanup(() => { clearInterval(timer); active?.abort(); });
  });

  const status = (item: Entry) => operationStates[item.state] || item.state;
  return <section class="panel" aria-label="节点操作记录">
    <div class={styles.heading}>
      <h2>操作记录</h2>
      <button type="button" disabled={loading()} onClick={() => void load(props.operation, cursors())}>刷新记录</button>
    </div>
    <Show when={failure()}><p class="error" role="alert">{failure()}</p></Show>
    <Show when={props.operation} fallback={<>
      <div class={styles.table} role="region" tabindex="0" aria-label="操作记录列表">
        <table><thead><tr><th>操作</th><th>状态</th><th>目标</th><th>提交时间</th></tr></thead>
          <tbody><For each={entries()} fallback={<tr><td colspan="4">{loading() ? '正在读取操作记录…' : '暂无操作记录。'}</td></tr>}>
            {item => <tr>
              <td><a href={link + '/' + item.id} onClick={event => props.navigate(event, link + '/' + item.id)}>{labels[item.action] || item.action}</a></td>
              <td data-state={item.state}>{status(item)}</td>
              <td><code>{item.target || '—'}</code></td>
              <td>{date.format(new Date(item.created_at))}</td>
            </tr>}
          </For></tbody>
        </table>
      </div>
      <div class={styles.pagination}>
        <button type="button" disabled={loading() || cursors().length <= 1} onClick={() => void load(undefined, cursors().slice(0, -1))}>上一页</button>
        <span>第 {cursors().length} 页{pages() ? ` / 共 ${pages()} 页` : ''}</span>
        <button type="button" disabled={loading() || !next()} onClick={() => void load(undefined, [...cursors(), next()])}>下一页</button>
      </div>
    </>}>
      <a href={link} onClick={event => props.navigate(event, link)}>返回操作记录</a>
      <Show when={entry()} fallback={<p role="status">{loading() ? '正在读取记录…' : '未找到该记录。'}</p>}>
        {item => <div class={styles.detail}>
          <h3>{labels[item().action] || item().action}</h3>
          <p role="status" data-state={item().state}>{status(item())}</p>
          <p>任务号 <code>{item().id}</code></p>
          <p>目标 <code>{item().target || '—'}</code></p>
          <p>提交于 {date.format(new Date(item().created_at))}</p>
          <Show when={item().error}><p class="error" role="alert">{item().error}</p></Show>
        </div>}
      </Show>
    </Show>
  </section>;
}
