import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { environmentLink, issueToken, list, removeToken, saveGrant, saveNodeGrant, type Environment, type EnvironmentRoute, type NodeChoice, type Token } from './data';
import { PipelineEditor } from './PipelineEditor';
import { PipelineEnvironment } from './PipelineEnvironment';
import styles from './PipelineWorkspace.module.css';

const durations = [[24, '1 天'], [168, '7 天'], [720, '30 天'], [2160, '90 天'], [8760, '1 年'], [17520, '2 年'], [26280, '3 年']] as const;
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const expired = (token: Token) => Date.parse(token.expires_at) <= Date.now();

function nodeRows(nodes: NodeChoice[], token: Token, local: boolean) {
  const current = local ? [{ id: 'local', display_name: '本机 Docker', generation: 1 }, ...nodes] : nodes;
  const rows = current.map(node => ({ ...node, current: true, authorized: token.node_grants?.some(
    grant => grant.node === node.id && grant.generation === node.generation,
  ) || false }));
  for (const grant of token.node_grants || []) {
    if (!rows.some(node => node.id === grant.node && node.generation === grant.generation)) {
      rows.push({ id: grant.node, display_name: '', generation: grant.generation, current: false, authorized: true });
    }
  }
  return rows;
}

export function PipelineWorkspace(props: {
  tab: 'targets' | 'tokens';
  localExecution: boolean; route?: EnvironmentRoute;
  go: (path: string, replace?: boolean) => void; navigate: (event: MouseEvent, path: string) => void;
  confirmSession: () => Promise<void>;
}) {
  const [targets, setTargets] = createSignal<Environment[]>([]);
  const [tokens, setTokens] = createSignal<Token[]>([]);
  const [nodes, setNodes] = createSignal<NodeChoice[]>([]);
  const [nodeToken, setNodeToken] = createSignal('');
  const [query, setQuery] = createSignal(location.pathname === '/ui/pipelines' ? new URLSearchParams(location.search).get('project') || '' : '');
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal('');
  const [feedback, setFeedback] = createSignal('');
  const [secret, setSecret] = createSignal('');
  const [grantToken, setGrantToken] = createSignal('');
  const [grantTarget, setGrantTarget] = createSignal('');
  const [permission, setPermission] = createSignal('none');
  const [confirm, setConfirm] = createSignal<Token>();
  const selectedNodeToken = createMemo(() => tokens().find(token => token.id === nodeToken()));
  const selectedTarget = createMemo(() => targets().find(target => target.instance_id === grantTarget()));
  const selectedToken = createMemo(() => tokens().find(token => token.id === grantToken()));
  const filteredTargets = createMemo(() => targets().filter(target =>
    `${target.project} ${target.target} ${target.node}`.toLowerCase().includes(query().trim().toLowerCase())));
  const editableNodes = () => props.localExecution ? [{ id: 'local', generation: 1, display_name: '本机 Docker' }, ...nodes()] : nodes();
  const routedEnvironment = () => {
    const route = props.route;
    if (!route || route.mode === 'create') return;
    return targets().find(item => item.project === route.project && item.target === route.target);
  };
  const environmentSaved = (item: Environment) => setTargets(old => [...old.filter(entry => entry.instance_id !== item.instance_id), item]);
  let read: AbortController | undefined;
  let disposed = false;

  async function report(error: unknown) {
    if (disposed) return;
    setFailure(describeError(error));
    if (error instanceof APIError && error.status === 401) await props.confirmSession();
  }

  async function refresh() {
    read?.abort();
    const controller = new AbortController();
    read = controller;
    setLoading(true);
    setFailure('');
    try {
      const [nextTargets, nextTokens, nextNodes] = await Promise.all([
        list<Environment>('targets', controller.signal), list<Token>('tokens', controller.signal),
        list<NodeChoice>('agents', controller.signal),
      ]);
      if (controller.signal.aborted || disposed) return;
      setTargets(nextTargets);
      setTokens(nextTokens);
      setNodes(nextNodes);
    } catch (error) {
      if (!controller.signal.aborted) await report(error);
    } finally {
      if (read === controller && !disposed) setLoading(false);
    }
  }

  async function update(work: () => Promise<string>) {
    if (saving()) return;
    setSaving(true);
    read?.abort();
    setLoading(false);
    setFailure('');
    setFeedback('');
    try {
      const message = await work();
      if (disposed) return;
      setFeedback(message);
      await refresh();
    } catch (error) {
      await report(error);
    } finally {
      if (!disposed) setSaving(false);
    }
  }

  function selectEnvironment(instance: string) {
    setGrantTarget(instance);
    const grant = selectedToken()?.grants?.find(item => item.instance_id === instance);
    setPermission(grant ? grant.allow_publish ? 'publish' : 'deploy' : 'none');
  }

  function editAccess(token: Token) {
    setNodeToken('');
    setGrantToken(token.id);
    selectEnvironment(targets()[0]?.instance_id || '');
    queueMicrotask(() => document.getElementById('grant-environment')?.focus());
  }

  const submitToken: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const form = event.currentTarget;
    const body = new FormData(form);
    void update(async () => {
      const result = await issueToken(String(body.get('id')).trim(), Number(body.get('ttl')));
      if (!disposed) {
        setSecret(result.token);
        form.reset();
      }
      return `已签发令牌 ${result.id}。`;
    });
  };

  const submitAccess: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const target = selectedTarget();
    const token = selectedToken();
    const next = permission();
    if (!target || !token || token.revoked || expired(token)) return;
    void update(async () => {
      await saveGrant(token.id, target, next);
      return `已保存 ${target.project} / ${target.target} 的授权。`;
    });
  };

  createEffect(() => {
    if (props.tab !== 'tokens') setSecret('');
  });
  onMount(() => void refresh());
  onCleanup(() => {
    disposed = true;
    read?.abort();
  });

  return <>
    <Show when={props.tab === 'targets' && props.route} keyed>{route =>
      <Show when={route.mode !== 'create'} fallback={
        <Show when={!loading()} fallback={<p role="status">正在读取部署环境与节点…</p>}>
          <PipelineEditor environments={targets()} nodes={editableNodes()} go={props.go}
            confirmSession={props.confirmSession} changed={environmentSaved} />
        </Show>
      }>
        <Show when={routedEnvironment()} fallback={
          <section class="panel"><p role="status">{loading() ? '正在读取部署环境…' : failure() || '未找到此部署环境。'}</p>
            <a href="/ui/pipelines" onClick={event => props.navigate(event, '/ui/pipelines')}>返回部署环境</a></section>
        }>{item =>
          <Show when={route.mode === 'edit' && !item().declaration_source} fallback={
            <PipelineEnvironment target={item()} tokens={tokens()} go={props.go} navigate={props.navigate}
              confirmSession={props.confirmSession} refreshed={refresh} removed={() => {
                const id = item().instance_id;
                setTargets(old => old.filter(entry => entry.instance_id !== id));
                props.go('/ui/pipelines', true);
                void refresh();
              }} />
          }>
            <PipelineEditor before={item()} environments={targets()} nodes={editableNodes()} go={props.go}
              confirmSession={props.confirmSession} changed={environmentSaved} />
          </Show>
        }</Show>
      </Show>
    }</Show>
    <Show when={props.tab !== 'targets' || !props.route}>
    <div class={styles.heading}>
      <div><h1>{props.tab === 'targets' ? '部署环境' : '流水线令牌'}</h1>
        <p class="muted">{props.tab === 'targets' ? '查看应用与 Docker 节点的绑定，以及可部署到该环境的令牌。' : '签发令牌并按部署环境授予权限。'}</p>
      </div>
      <button onClick={() => void refresh()} disabled={loading() || saving()}>刷新</button>
    </div>
    <Show when={failure()}><p class="error" role="alert">{failure()}</p></Show>
    <p class={styles.feedback} role="status">{loading() ? '正在读取流水线数据…' : feedback()}</p>

    <Show when={props.tab === 'targets'}>
      <section class="panel">
        <div class={styles.toolbar}>
          <label>搜索环境<input type="search" value={query()} onInput={e => setQuery(e.currentTarget.value)} placeholder="应用、环境、节点" /></label>
          <div class={styles.fields}>
            <a href="/ui/pipelines/workflow" onClick={event => props.navigate(event, '/ui/pipelines/workflow')}>从流水线声明环境</a>
            <a href="/ui/pipelines/new" onClick={event => props.navigate(event, '/ui/pipelines/new')}>添加部署环境</a>
          </div>
        </div>
        <div class={styles.tableRegion} tabindex="0" role="region" aria-label="部署环境列表">
          <table><thead><tr><th>环境</th><th>类型</th><th>节点</th><th>授权令牌</th></tr></thead>
            <tbody><For each={filteredTargets()} fallback={<tr><td colspan="4">{loading() ? '正在加载…' : '没有匹配的部署环境。'}</td></tr>}>
              {target => <tr>
                <td><a href={environmentLink(target)} onClick={event => props.navigate(event, environmentLink(target))}>{target.project} / {target.target}</a></td>
                <td>{target.kind === 'compose' ? 'Compose' : '独立容器'}</td>
                <td>{target.node || '未绑定'}</td>
                <td>{tokens().filter(token => !token.revoked && !expired(token) &&
                  token.grants?.some(grant => grant.instance_id === target.instance_id)).length}</td>
              </tr>}
            </For></tbody>
          </table>
        </div>
      </section>
    </Show>

    <Show when={props.tab === 'tokens'}>
      <section class="panel">
        <details open={tokens().length === 0 || !!secret()} onToggle={event => {
          if (!event.currentTarget.open) setSecret('');
        }}>
          <summary>签发令牌</summary>
          <form class={styles.fields} onSubmit={submitToken}>
            <label>令牌 ID<input name="id" required maxlength="128" /></label>
            <label>有效期<select name="ttl"><For each={durations}>{([value, label]) => <option value={value}>{label}</option>}</For></select></label>
            <button class="primary" disabled={saving()}>签发令牌</button>
          </form>
          <Show when={secret()}>
            <div class={styles.secret}>
              <label>令牌仅显示一次，请保存到 CI 的 Secret 中
                <input readonly value={secret()} onFocus={event => event.currentTarget.select()} />
              </label>
              <button onClick={() => setSecret('')}>清除显示</button>
            </div>
          </Show>
        </details>
      </section>

      <section class="panel">
        <h2>令牌列表</h2>
        <div class={styles.tableRegion} tabindex="0" role="region" aria-label="令牌列表">
          <table><thead><tr><th>令牌</th><th>状态</th><th>环境授权</th><th>过期时间</th><th>操作</th></tr></thead>
            <tbody><For each={tokens()} fallback={<tr><td colspan="5">{loading() ? '正在加载…' : '暂无流水线令牌。'}</td></tr>}>
              {token => <tr>
                <td>{token.id}<Show when={token.node_grants?.length}><small>节点授权 {token.node_grants.length} 个</small></Show></td>
                <td><span class={token.revoked || expired(token) ? styles.inactive : styles.active}>{token.revoked ? '已撤销' : expired(token) ? '已过期' : '有效'}</span></td>
                <td>{token.grants?.map(grant => `${grant.project} / ${grant.target}（${grant.allow_publish ? '发布与部署' : '部署'}）`).join('、') || '未授权'}</td>
                <td>{date.format(new Date(token.expires_at))}</td>
                <td class={styles.actions}>
                  <Show when={!token.revoked && !expired(token)}>
                    <button type="button" disabled={!targets().length || saving()} onClick={() => editAccess(token)}>配置授权</button>
                    <button type="button" disabled={saving()} onClick={() => { setGrantToken(''); setNodeToken(token.id); }}>节点授权</button>
                  </Show>
                  <button type="button" disabled={saving()} onClick={() => setConfirm(token)}>{token.revoked ? '删除记录' : '撤销'}</button>
                </td>
              </tr>}
            </For></tbody>
          </table>
        </div>
      </section>

      <Show when={selectedToken()}>{token => <section class="panel">
        <h2>配置环境授权 · {token().id}</h2>
        <form class={styles.fields} onSubmit={submitAccess}>
          <label>部署环境<select id="grant-environment" value={grantTarget()} onChange={event => selectEnvironment(event.currentTarget.value)} disabled={saving()} required>
            <For each={targets()}>{target => <option value={target.instance_id}>{target.project} / {target.target}</option>}</For>
          </select></label>
          <label>权限<select value={permission()} onChange={event => setPermission(event.currentTarget.value)} disabled={saving()}>
            <option value="none">无授权</option><option value="deploy">部署</option>
            <Show when={selectedTarget()?.kind === 'compose'}><option value="publish">发布与部署</option></Show>
          </select></label>
          <button class="primary" disabled={!selectedTarget() || saving() || token().revoked}>保存环境授权</button>
          <button type="button" disabled={saving()} onClick={() => setGrantToken('')}>关闭</button>
        </form>
        <p class="muted">解除授权会取消此令牌在该环境中仍在排队的发布。</p>
      </section>}</Show>

      <Show when={selectedNodeToken()}>{token => <section class="panel">
        <h2>配置节点授权 · {token().id}</h2>
        <p class="muted">节点授权允许流水线申报该节点上的部署目标。请只向受信任的流水线授权。</p>
        <div class={styles.tableRegion} tabindex="0" role="region" aria-label="节点授权">
          <table><thead><tr><th>节点</th><th>代次</th><th>操作</th></tr></thead>
            <tbody><For each={nodeRows(nodes(), token(), props.localExecution)}>{node => <tr>
              <td>{node.display_name || node.id}</td><td>{node.generation}</td>
              <td><button disabled={saving() || token().revoked || (!node.authorized && !node.current)}
                onClick={() => void update(async () => {
                  await saveNodeGrant(token().id, node.id, node.generation, !node.authorized);
                  return node.authorized ? '已解除节点授权。' : '已授予节点权限。';
                })}>{node.authorized ? '解除授权' : '授予权限'}</button></td>
            </tr>}</For></tbody>
          </table>
        </div>
        <button type="button" disabled={saving()} onClick={() => setNodeToken('')}>关闭</button>
      </section>}</Show>

      <Show when={confirm()}>{token => <section class="panel">
        <h2>{token().revoked ? '删除令牌记录' : '撤销令牌'} · {token().id}</h2>
        <p class="muted">{token().revoked ? '删除已撤销令牌的管理记录。' : '撤销后，外部流水线无法再使用这枚令牌。'}</p>
        <div class={styles.actions}>
          <button disabled={saving()} onClick={() => setConfirm(undefined)}>取消</button>
          <button class={styles.danger} disabled={saving()} onClick={() => void update(async () => {
            const value = token();
            await removeToken(value.id, value.revoked);
            setConfirm(undefined);
            if (grantToken() === value.id) setGrantToken('');
            if (nodeToken() === value.id) setNodeToken('');
            setSecret('');
            return value.revoked ? '已删除令牌记录。' : '已撤销令牌。';
          })}>{token().revoked ? '确认删除' : '确认撤销'}</button>
        </div>
      </section>}</Show>
    </Show>
    </Show>
  </>;
}
