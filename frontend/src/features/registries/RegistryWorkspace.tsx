import { For, Show, Switch, Match, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createNodeJob, type NodeCommand } from '../operations/createNodeJob';
import { operationStates, pending } from '../operations/nodeOperations';
import { matchingRegistries, repositoryScope, type Registry } from './registryScope';
import styles from './RegistryWorkspace.module.css';

const endpoint = '/api/v1/registries';
type RegistryRecord = Registry & { has_credential: boolean };
type Agent = { id: string; generation: number; display_name?: string };
type Inventory = {
  generation: number; stale?: boolean; management_available: boolean; capabilities?: string[];
  overview?: { available: boolean; containers?: { image: string }[]; images?: { tags?: string[]; digests?: string[] }[] };
};
type EditMode = 'create' | 'details' | 'credential' | 'enabled' | 'probe';
type Draft = { mode: EditMode; registry?: RegistryRecord; host?: string };

export function RegistryWorkspace(props: {
  confirmSession: () => Promise<void>; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [items, setItems] = createSignal<RegistryRecord[]>([]);
  const [credentialKey, setCredentialKey] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const [issue, setIssue] = createSignal('');
  const [formError, setFormError] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [draft, setDraft] = createSignal<Draft>();
  const [nodes, setNodes] = createSignal<Agent[]>([{ id: 'local', generation: 1, display_name: '本机 Docker' }]);
  const [source, setSource] = createSignal('local');
  const [inventory, setInventory] = createSignal<Inventory>();
  const [discoveryError, setDiscoveryError] = createSignal('');
  const [discovering, setDiscovering] = createSignal(false);
  const [probeAction, setProbeAction] = createSignal('registry.verify');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let dialog: HTMLDialogElement | undefined;
  let opener: HTMLElement | undefined;
  let discovery: AbortController | undefined;
  let catalogRead: AbortController | undefined;

  const node = () => ({ id: source(), generation: inventory()?.generation || 0 });
  const job = createNodeJob<unknown>(node, props.confirmSession);
  const operationURL = (id: string) => '/ui/nodes/' + encodeURIComponent(source()) + '/operations/' + id;
  const filtered = createMemo(() => {
    const text = query().trim().toLowerCase();
    return items().filter(item => [item.name, item.host, item.repository_prefix].some(value => value?.toLowerCase().includes(text)));
  });
  const discovered = createMemo(() => {
    const view = inventory()?.overview;
    const seen = new Set(items().map(item => item.host.toLowerCase()));
    const refs = [...(view?.containers || []).map(item => item.image), ...(view?.images || []).flatMap(image => [...(image.tags || []), ...(image.digests || [])])];
    const hosts = refs.map(ref => repositoryScope(ref)?.host).filter((host): host is string =>
      !!host && host !== 'docker.io' && !seen.has(host));
    return [...new Set(hosts)].sort();
  });
  const canProbe = () => inventory()?.management_available && !!node().generation &&
    (source() === 'local' || inventory()?.capabilities?.includes(probeAction() + '/1'));

  async function handleError(cause: unknown, report: (value: string) => void) {
    if (lifetime.signal.aborted) return;
    report(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function refresh() {
    catalogRead?.abort();
    const controller = new AbortController();
    catalogRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    setLoading(true);
    setIssue('');
    try {
      let after = '';
      const catalog: RegistryRecord[] = [];
      do {
        const page = await request<{ items: RegistryRecord[]; next?: string; credentials_available: boolean }>(
          endpoint + '?after=' + encodeURIComponent(after), { signal },
        );
        signal.throwIfAborted();
        catalog.push(...page.items);
        after = page.next || '';
        setCredentialKey(page.credentials_available);
      } while (after);
      if (signal.aborted) return;
      setItems(catalog);
      setReady(true);
    } catch (cause) {
      if (!signal.aborted) await handleError(cause, setIssue);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }

  async function discover(id: string) {
    discovery?.abort();
    const controller = new AbortController();
    discovery = controller;
    if (id !== source()) setInventory(undefined);
    setSource(id);
    setDiscovering(true);
    setDiscoveryError('');
    try {
      const report = await request<Inventory>('/api/v1/nodes/' + encodeURIComponent(id) + '/resources', {
        signal: AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(12000)]),
      });
      if (!controller.signal.aborted && !lifetime.signal.aborted) setInventory(report);
    } catch (cause) {
      if (!controller.signal.aborted) await handleError(cause, setDiscoveryError);
    } finally {
      if (!controller.signal.aborted && !lifetime.signal.aborted) setDiscovering(false);
    }
  }

  onMount(() => {
    void refresh();
    void discover('local');
    void readPages<Agent>('/api/v1/agents', lifetime.signal).then(next => {
      if (!lifetime.signal.aborted) setNodes(previous => [previous[0], ...next]);
    }).catch(cause => handleError(cause, setDiscoveryError));
  });

  function open(next: Draft, button: HTMLElement) {
    if (saving() || next.mode === 'probe' && job.blocked()) return;
    setDraft(next);
    setFormError('');
    setNotice('');
    if (next.mode === 'probe') {
      job.clear();
      setProbeAction('registry.verify');
    }
    opener = button;
    dialog?.showModal();
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const current = draft();
    if (!current || saving()) return;
    const item = current.registry;
    const field = (name: string) => String(data.get(name) || '').trim();
    setFormError('');
    if (current.mode === 'probe') {
      if (!item || !canProbe() || job.blocked()) return;
      const image = field('image');
      if (!matchingRegistries([item], image).length) {
        setFormError('请输入此仓库范围内的镜像引用。');
        return;
      }
      const command: NodeCommand = { action: probeAction(), image, registry_id: item.id };
      dialog?.close();
      void job.execute(command, () => {
        setNotice(command.action === 'image.pull' ? '镜像已拉取。' : '已验证镜像访问。');
        if (command.action === 'image.pull') void discover(source());
      }, command.action === 'image.pull' ? 21600000 : 90000);
      return;
    }
    setSaving(true);
    const info = { name: field('name'), host: field('host'), repository_prefix: field('repository_prefix') };
    const credential = { username: field('username'), password: String(data.get('password') || '') };
    const password = form.querySelector<HTMLInputElement>('[name=password]');
    if (password) password.value = '';
    const path = item ? endpoint + '/' + encodeURIComponent(item.id) + '/' + current.mode : endpoint;
    const body = current.mode === 'create' ? { ...info, ...credential } : current.mode === 'details' ? info :
      current.mode === 'credential' ? credential : { enabled: !item?.enabled };
    try {
      const created = await request<RegistryRecord | void>(path, { method: 'POST', body, signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      if (created) setItems(previous => [...previous, created]);
      else if (item && current.mode !== 'details') setItems(previous => previous.map(record =>
        record.id !== item.id ? record : current.mode === 'credential' ? { ...record, has_credential: !!(credential.username || credential.password) } :
          { ...record, enabled: !item.enabled },
      ));
      dialog?.close();
      setNotice(current.mode === 'create' ? '已添加共享仓库。' : '仓库配置已保存。');
      await refresh();
    } catch (cause) {
      await handleError(cause, setFormError);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  const selectNode = () => <label>节点<select value={source()} disabled={job.blocked()}
    onChange={event => void discover(event.currentTarget.value)}>
    <For each={nodes()}>{item => <option value={item.id}>{item.display_name || item.id}</option>}</For>
  </select></label>;

  return <>
    <header class={styles.heading}>
      <div><h1>镜像仓库</h1><p class="muted">本机和远程 Agent 共用仓库配置。</p></div>
      <div class={styles.toolbar}>
        <button type="button" onClick={() => void refresh()} disabled={loading()}>刷新</button>
        <button type="button" class="primary" disabled={!ready()} onClick={event => open({ mode: 'create' }, event.currentTarget)}>添加仓库</button>
      </div>
    </header>
    <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
    <Show when={notice()}><p aria-live="polite">{notice()}</p></Show>
    <Show when={job.operation()}>{operation => <div class={styles.toolbar} role="status">
      {operationStates[operation().state]}
      <a href={operationURL(operation().id)} onClick={event => props.navigate(event, operationURL(operation().id))}>{operation().id}</a>
      <Show when={!job.busy() && pending(operation())}><button type="button" onClick={job.resume}>继续查询</button></Show>
    </div>}</Show>
    <Show when={job.error()}><p class="error" role="alert">{job.error()}</p></Show>
    <section class="panel" aria-label="镜像仓库列表">
      <label>搜索仓库<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
      <Show when={filtered().length} fallback={<p role="status">{loading() ? '正在读取仓库…' : items().length ? '没有匹配的仓库。' : ready() ? '尚未添加镜像仓库。' : ''}</p>}>
        <ul class={styles.records}><For each={filtered()}>{item => <li>
          <div><strong>{item.name}</strong><small><code>{item.host}{item.repository_prefix ? '/' + item.repository_prefix : ''}</code></small></div>
          <div>{item.enabled ? '已启用' : '已停用'}<small>{item.has_credential ? '凭证已配置' : '匿名访问'}</small></div>
          <div class={styles.toolbar}>
            <Show when={item.enabled}><button type="button" disabled={job.blocked()} onClick={event => open({ mode: 'probe', registry: item }, event.currentTarget)}>验证或拉取</button></Show>
            <button type="button" onClick={event => open({ mode: 'details', registry: item }, event.currentTarget)}>编辑信息</button>
            <button type="button" onClick={event => open({ mode: 'credential', registry: item }, event.currentTarget)}>轮换凭证</button>
            <button type="button" onClick={event => open({ mode: 'enabled', registry: item }, event.currentTarget)}>{item.enabled ? '停用' : '启用'}</button>
          </div>
        </li>}</For></ul>
      </Show>
    </section>
    <section class={'panel ' + styles.discovery} aria-label="发现的镜像仓库">
      <h2>发现的镜像仓库</h2>
      <div class={styles.toolbar}>{selectNode()}<button type="button" disabled={discovering()} onClick={() => void discover(source())}>刷新发现结果</button></div>
      <Show when={discoveryError()}><p class="error" role="alert">{discoveryError()}</p></Show>
      <Show when={inventory()?.stale}><p class="muted">正在显示节点的上次快照。</p></Show>
      <Show when={discovered().length} fallback={<p role="status">{discovering() ? '正在读取镜像清单…' : inventory()?.overview?.available ? '当前清单没有待添加的仓库。' : '等待节点上报镜像清单。'}</p>}>
        <ul class={styles.records}><For each={discovered()}>{host => <li>
          <code>{host}</code><button type="button" disabled={!ready()} onClick={event => open({ mode: 'create', host }, event.currentTarget)}>添加仓库</button>
        </li>}</For></ul>
      </Show>
    </section>
    <dialog ref={dialog} class={styles.dialog} aria-labelledby="registry-operation"
      onCancel={event => { if (saving()) event.preventDefault(); }}
      onClose={() => { setDraft(undefined); opener?.focus(); }}>
      <Show when={draft()} keyed>{current => <form method="post" onSubmit={submit}>
        <h2 id="registry-operation"><Switch>
          <Match when={current.mode === 'create'}>添加镜像仓库</Match>
          <Match when={current.mode === 'details'}>编辑信息</Match>
          <Match when={current.mode === 'credential'}>轮换凭证</Match>
          <Match when={current.mode === 'probe'}>验证或拉取</Match>
          <Match when={current.mode === 'enabled'}>{current.registry?.enabled ? '停用仓库' : '启用仓库'}</Match>
        </Switch>{current.registry ? ' · ' + current.registry.name : ''}</h2>
        <Show when={current.mode === 'create' || current.mode === 'details'}>
          <label>名称<input name="name" required maxlength="128" value={current.registry?.name || current.host || ''} /></label>
          <label>Registry 地址<input name="host" required maxlength="255" value={current.registry?.host || current.host || ''}
            readonly={current.registry?.has_credential} placeholder="registry.example.com:5000" /></label>
          <Show when={current.registry?.has_credential}><p class="muted">凭证和当前地址绑定。更换地址时请添加新仓库。</p></Show>
          <label>仓库前缀（可选）<input name="repository_prefix" maxlength="255"
            value={current.registry?.repository_prefix || ''} placeholder="team/app" /></label>
        </Show>
        <Show when={current.mode === 'create' || current.mode === 'credential'}>
          <Show when={!credentialKey()}><p class="muted">主服务未加载仓库加密密钥。公开仓库可匿名添加。</p></Show>
          <label>用户名<input name="username" maxlength="256" autocomplete="off" disabled={!credentialKey()} /></label>
          <label>访问令牌或密码<input name="password" type="password" maxlength="4096" autocomplete="new-password" disabled={!credentialKey()} /></label>
        </Show>
        <Show when={current.mode === 'enabled'}>
          <p>{current.registry?.enabled ? '停用后，本机和远程 Agent 将无法使用此仓库配置。' : '启用后，本机和远程 Agent 可使用此仓库配置。'}</p>
        </Show>
        <Show when={current.mode === 'probe' && current.registry}>{item => <>
          {selectNode()}
          <label>镜像引用<input name="image" required maxlength="512" placeholder={item().host + '/' + (item().repository_prefix || 'team/app') + ':tag'} /></label>
          <label>操作<select value={probeAction()} onChange={event => setProbeAction(event.currentTarget.value)}>
            <option value="registry.verify">验证镜像访问</option><option value="image.pull">拉取镜像</option>
          </select></label>
          <Show when={discoveryError()}><p class="error" role="alert">{discoveryError()}</p></Show>
          <Show when={!canProbe() && !discovering()}><p class="muted">所选节点当前不支持此操作。</p></Show>
        </>}</Show>
        <Show when={formError()}><p class="error" role="alert">{formError()}</p></Show>
        <div class={styles.toolbar}>
          <button type="button" autofocus disabled={saving()} onClick={() => dialog?.close()}>取消</button>
          <button class="primary" type="submit" disabled={saving() || current.mode === 'credential' && !credentialKey() ||
            current.mode === 'probe' && (!canProbe() || discovering() || job.blocked())}>
            {current.mode === 'enabled' ? '确认' : current.mode === 'probe' ? '执行' : '保存'}
          </button>
        </div>
      </form>}</Show>
    </dialog>
  </>;
}
