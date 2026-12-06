import { createListPages, Pagination } from '../../ui/components/Pagination';
import { PageHeader } from '../../ui/components/PageHeader';
import { iMap } from '../../i18n/locales/generated/iMap';
import { useLocation } from '@solidjs/router';
import { createFeedback } from '../../i18n/feedback';
import { TableRegion } from '../../ui/components/TableRegion';
import { Modal, ModalActions } from '../../ui/components/Modal';
import { dateFormatter, formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError } from '../../api/client';
import { environmentLink, issueToken, list, removeToken, saveGrant, saveNodeGrant, type Environment, type EnvironmentRoute, type NodeChoice, type Token } from '../../shared/pipelines/data';
import { PipelineEditor } from './PipelineEditor';
import { PipelineEnvironment } from './PipelineEnvironment';
import styles from './PipelineWorkspace.module.css';

const durations = [[24, iMap.pipeline.duration1d], [168, iMap.pipeline.duration7d], [720, iMap.pipeline.duration30d], [2160, iMap.pipeline.duration90d], [8760, iMap.pipeline.duration1y], [17520, iMap.pipeline.duration2y], [26280, iMap.pipeline.duration3y]] as const;
const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });
const expired = (token: Token) => Date.parse(token.expires_at) <= Date.now();

function nodeRows(nodes: NodeChoice[], token: Token, local: boolean) {
  const current = local ? [{ id: 'local', display_name: t(iMap.pipeline.localDocker), generation: 1 }, ...nodes] : nodes;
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
  const location = useLocation();
  const projectFilter = () => new URLSearchParams(location.search).get('project') || '';
  const [query, setQuery] = createSignal('');
  createEffect(projectFilter, () => { setQuery(''); });
  const projectPath = (name: string) => '/pipelines?project=' + encodeURIComponent(name);
  const [loading, setLoading] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createFeedback();
  const [feedback, setFeedback] = createFeedback();
  const [secret, setSecret] = createSignal('');
  const [grantToken, setGrantToken] = createSignal('');
  const [grantTarget, setGrantTarget] = createSignal('');
  const [permission, setPermission] = createSignal('none');
  const [confirm, setConfirm] = createSignal<Token>();
  const selectedNodeToken = createMemo(() => tokens().find(token => token.id === nodeToken()));
  const selectedTarget = createMemo(() => targets().find(target => target.instance_id === grantTarget()));
  const selectedToken = createMemo(() => tokens().find(token => token.id === grantToken()));
  const applications = createMemo(() => {
    const counts = new Map<string,number>();
    for (const item of targets()) counts.set(item.project,(counts.get(item.project) || 0) + 1);
    return Array.from(counts,([name,count]) => ({name,count})).sort((a,b) => a.name.localeCompare(b.name));
  });
  const filteredTargets = createMemo(() => targets().filter(target =>
    (!projectFilter() || target.project === projectFilter()) &&
    [target.project,target.target,target.node].some(value => value?.toLowerCase().includes(query().trim().toLowerCase()))));
  const editableNodes = () => props.localExecution ? [{ id: 'local', generation: 1, display_name: t(iMap.pipeline.localDocker) }, ...nodes()] : nodes();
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
    setFailure(() => describeError(error));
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

  async function update(work: () => Promise<() => string>) {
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

  function selectEnvironment(instance: string, token = selectedToken()) {
    setGrantTarget(instance);
    const grant = token?.grants?.find(item => item.instance_id === instance);
    setPermission(grant ? grant.allow_publish ? 'publish' : 'deploy' : 'none');
  }

  let grantOpener: HTMLButtonElement | undefined;

  function closeAccess() {
    setGrantToken('');
    setNodeToken('');
    grantOpener?.focus();
  }

  function editAccess(token: Token, opener: HTMLButtonElement) {
    grantOpener = opener;
    setNodeToken('');
    setGrantToken(token.id);
    selectEnvironment(targets()[0]?.instance_id || '', token);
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
      return () => formatMessage(iMap.pipeline.issued, { id: result.id });
    });
  };

  const submitAccess: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const target = targets().find(item => item.instance_id === fields.get('environment'));
    const token = selectedToken();
    const next = String(fields.get('permission'));
    if (!target || !token || token.revoked || expired(token)) return;
    void update(async () => {
      await saveGrant(token.id, target, next);
      return () => formatMessage(iMap.pipeline.savedFor, { project: target.project, target: target.target });
    });
  };

  createEffect(() => props.tab, () => {
    if (props.tab !== 'tokens') setSecret('');
  });
  onSettled(() => void refresh());
  onCleanup(() => {
    disposed = true;
    read?.abort();
  });

  const applicationPages = createListPages(applications, () => '');
  const filteredTargetsPages = createListPages(filteredTargets, () => JSON.stringify([projectFilter(),query()]));
  const tokensPages = createListPages(tokens, () => '');
  return <>
    <Show when={props.tab === 'targets' && props.route} keyed>{route =>
      <Show when={route.mode !== 'create'} fallback={
        <Show when={!loading()} fallback={<p role="status">{t(iMap.pipeline.loadingNodes)}</p>}>
          <Show keyed when={{ search: location.search }}>{entry =>
            <PipelineEditor search={entry.search} environments={targets()} nodes={editableNodes()} go={props.go}
              confirmSession={props.confirmSession} changed={environmentSaved} />
          }</Show>
        </Show>
      }>
        <Show when={routedEnvironment()} fallback={
          <section class="panel"><p role="status">{loading() ? t(iMap.pipeline.loadingTargets) : failure() || t(iMap.pipeline.missingTarget)}</p>
            <a href="/pipelines" onClick={event => props.navigate(event, '/pipelines')}>{t(iMap.pipeline.back)}</a></section>
        }>{item =>
          <Show when={route.mode === 'edit' && !item().declaration_source} fallback={
            <PipelineEnvironment target={item()} tokens={tokens()} go={props.go} navigate={props.navigate}
              confirmSession={props.confirmSession} refreshed={refresh} removed={() => {
                const id = item().instance_id;
                setTargets(old => old.filter(entry => entry.instance_id !== id));
                props.go('/pipelines', true);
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
    <PageHeader class={styles.heading} icon={props.tab === 'targets' ? 'workflow' : 'key'}
      title={props.tab === 'targets' ? t(iMap.pipeline.environments) : t(iMap.pipeline.pipelineTokens)}
      description={props.tab === 'targets' ? t(iMap.pipeline.bindingsHelp) : t(iMap.pipeline.tokenHelp)}>
      <button onClick={() => void refresh()} disabled={loading() || saving()}>{t(iMap.pipeline.refresh)}</button>
    </PageHeader>
    <Show when={failure()}><Notice>{failure()}</Notice></Show>
    <p class={styles.feedback} role="status">{loading() ? t(iMap.pipeline.loadingData) : feedback()}</p>

    <Show when={props.tab === 'targets'}>
      <section class="panel">
        <div class="settings-list-tools">
          <label>{t(iMap.pipeline.search)}<input type="search" value={query()} onInput={e => setQuery(e.currentTarget.value)} placeholder={t(iMap.pipeline.searchHint)} /></label>
          <div class="settings-list-actions">
            <a href="/pipelines/workflow" onClick={event => props.navigate(event, '/pipelines/workflow')}>{t(iMap.pipeline.declaration)}</a>
            <a class="primary action-link" href={'/pipelines/new' + (projectFilter() ? '?project=' + encodeURIComponent(projectFilter()) : '')}
              onClick={event => props.navigate(event,event.currentTarget.getAttribute('href')!)}>{t(iMap.pipeline.add)}</a>
          </div>
        </div>
        <Show when={projectFilter() || query().trim()} fallback={<>
          <TableRegion fill class={styles.tableRegion} label={t(iMap.pipeline.applications)}>
            <table><thead><tr><th>{t(iMap.pipeline.appId)}</th><th>{t(iMap.pipeline.environments)}</th></tr></thead>
              <tbody><For each={applicationPages.items()} fallback={<tr><td colspan="2">{t(loading() ? iMap.pipeline.loading : iMap.pipeline.noMatch)}</td></tr>}>
                {app => <tr><td><a href={projectPath(app.name)} onClick={event => props.navigate(event,projectPath(app.name))}>{app.name}</a></td><td class="table-compact">{app.count}</td></tr>}
              </For></tbody></table>
          </TableRegion>
          <Show when={applicationPages.total() > 1}><Pagination pages={applicationPages} /></Show>
        </>}>
        <Show when={projectFilter()}><div class={'section-heading ' + styles.toolbar}><strong>{projectFilter()}</strong>
          <a href="/pipelines" onClick={event => props.navigate(event,'/pipelines')}>{t(iMap.pipeline.applications)}</a></div></Show>
        <TableRegion fill class={styles.tableRegion} label={t(iMap.pipeline.targetList)}>
          <table><thead><tr><th>{t(iMap.pipeline.environment)}</th><th>{t(iMap.pipeline.type)}</th><th>{t(iMap.pipeline.node)}</th><th>{t(iMap.pipeline.authorizedTokens)}</th></tr></thead>
            <tbody><For each={filteredTargetsPages.items()} fallback={<tr><td colspan="4">{loading() ? t(iMap.pipeline.loading) : t(iMap.pipeline.noMatch)}</td></tr>}>
              {target => <tr>
                <td><a href={environmentLink(target)} onClick={event => props.navigate(event, environmentLink(target))}>{target.project} / {target.target}</a></td>
                <td class="table-compact">{target.kind === 'compose' ? 'Compose' : t(iMap.pipeline.standalone)}</td>
                <td>{target.node || t(iMap.pipeline.unbound)}</td>
                <td class="table-compact">{tokens().filter(token => !token.revoked && !expired(token) &&
                  token.grants?.some(grant => grant.instance_id === target.instance_id)).length}</td>
              </tr>}
            </For></tbody>
          </table>
        </TableRegion>
        <Show when={filteredTargetsPages.total() > 1}><Pagination pages={filteredTargetsPages} /></Show>
        </Show>
      </section>
    </Show>

    <Show when={props.tab === 'tokens'}>
      <section class="panel">
        <details open={tokens().length === 0 || !!secret()} onToggle={event => {
          if (!event.currentTarget.open) setSecret('');
        }}>
          <summary>{t(iMap.pipeline.issue)}</summary>
          <form class={styles.fields} onSubmit={submitToken}>
            <label>{t(iMap.pipeline.tokenId)}<input name="id" required maxlength="128" /></label>
            <label>{t(iMap.pipeline.ttl)}<select name="ttl"><For each={durations}>{([value, label]) => <option value={value}>{t(label)}</option>}</For></select></label>
            <button class="primary" disabled={saving()}>{t(iMap.pipeline.issue)}</button>
          </form>
          <Show when={secret()}>
            <div class={styles.secret}>
              <label>{t(iMap.pipeline.oneTimeSecret)}
                <input readonly value={secret()} onFocus={event => event.currentTarget.select()} />
              </label>
              <button onClick={() => setSecret('')}>{t(iMap.pipeline.hideSecret)}</button>
            </div>
          </Show>
        </details>
      </section>

      <section class="panel">
        <h2>{t(iMap.pipeline.tokens)}</h2>
        <TableRegion fill class={styles.tableRegion} label={t(iMap.pipeline.tokens)}>
          <table><thead><tr><th>{t(iMap.pipeline.token)}</th><th>{t(iMap.pipeline.status)}</th><th>{t(iMap.pipeline.access)}</th><th>{t(iMap.pipeline.expiry)}</th><th>{t(iMap.pipeline.actions)}</th></tr></thead>
            <tbody><For each={tokensPages.items()} fallback={<tr><td colspan="5">{loading() ? t(iMap.pipeline.loading) : t(iMap.pipeline.noTokens)}</td></tr>}>
              {token => <tr>
                <td>{token.id}<Show when={token.node_grants?.length}><small>{formatMessage(iMap.pipeline.nodeGrants, { count: token.node_grants.length })}</small></Show></td>
                <td class="table-compact"><span class={token.revoked || expired(token) ? styles.inactive : styles.active}>{token.revoked ? t(iMap.pipeline.revoked) : expired(token) ? t(iMap.pipeline.expired) : t(iMap.pipeline.valid)}</span></td>
                <td>{token.grants?.map(grant => formatMessage(iMap.pipeline.grantSummary, { project: grant.project, target: grant.target, permission: grant.allow_publish ? t(iMap.pipeline.publish) : t(iMap.pipeline.deploy) })).join(t(iMap.common.listSeparator)) || t(iMap.pipeline.ungranted)}</td>
                <td class="table-compact">{date.format(new Date(token.expires_at))}</td>
                <td><div class={styles.actions}>
                  <Show when={!token.revoked && !expired(token)}>
                    <button type="button" disabled={!targets().length || saving()} aria-expanded={grantToken() === token.id ? "true" : "false"} onClick={event => editAccess(token, event.currentTarget)}>{t(iMap.pipeline.grant)}</button>
                    <button type="button" disabled={saving()} aria-expanded={nodeToken() === token.id ? "true" : "false"} onClick={event => {
                      grantOpener = event.currentTarget;
                      setGrantToken('');
                      setNodeToken(token.id);
                      queueMicrotask(() => document.getElementById('token-node-access')?.focus());
                    }}>{t(iMap.pipeline.grantNode)}</button>
                  </Show>
                  <button type="button" disabled={saving()} onClick={() => setConfirm(token)}>{token.revoked ? t(iMap.pipeline.removeRecord) : t(iMap.pipeline.revoke)}</button>
                </div></td>
              </tr>}
            </For></tbody>
          </table>
        </TableRegion>
        <Show when={tokensPages.total() > 1}><Pagination pages={tokensPages} /></Show>
      </section>

      <Show when={selectedToken()}>{token => <section class="panel">
        <h2>{t(iMap.pipeline.configureAccess)} · {token().id}</h2>
        <form class={styles.fields} onSubmit={submitAccess}>
          <label>{t(iMap.pipeline.environments)}<select id="grant-environment" name="environment" value={grantTarget()} onChange={event => selectEnvironment(event.currentTarget.value)} disabled={saving()} required>
            <For each={targets()}>{target => <option value={target.instance_id}>{target.project} / {target.target}</option>}</For>
          </select></label>
          <label>{t(iMap.pipeline.permission)}<select name="permission" value={permission()} onChange={event => setPermission(event.currentTarget.value)} disabled={saving()}>
            <option value="none">{t(iMap.pipeline.none)}</option><option value="deploy">{t(iMap.pipeline.deploy)}</option>
            <Show when={selectedTarget()?.kind === 'compose'}><option value="publish">{t(iMap.pipeline.publish)}</option></Show>
          </select></label>
          <button class="primary" disabled={!selectedTarget() || saving() || token().revoked}>{t(iMap.pipeline.saveGrant)}</button>
          <button type="button" disabled={saving()} onClick={closeAccess}>{t(iMap.pipeline.close)}</button>
        </form>
        <p class="muted">{t(iMap.pipeline.warnRevoke)}</p>
      </section>}</Show>

      <Show when={selectedNodeToken()}>{token => <section class="panel">
        <h2 id="token-node-access" tabindex="-1">{t(iMap.pipeline.configureNodeAccess)} · {token().id}</h2>
        <p class="muted table-intro">{t(iMap.pipeline.nodeAccessHint)}</p>
        <TableRegion class={styles.tableRegion} label={t(iMap.pipeline.grantNode)}>
          <table><thead><tr><th>{t(iMap.pipeline.node)}</th><th>{t(iMap.pipeline.generationHeading)}</th><th>{t(iMap.pipeline.actions)}</th></tr></thead>
            <tbody><For each={nodeRows(nodes(), token(), props.localExecution)}>{node => <tr>
              <td>{node.display_name || node.id}</td><td class="table-compact">{node.generation}</td>
              <td class="table-compact"><button disabled={saving() || token().revoked || (!node.authorized && !node.current)}
                onClick={() => void update(async () => {
                  await saveNodeGrant(token().id, node.id, node.generation, !node.authorized);
                  return () => node.authorized ? t(iMap.pipeline.nodeRevoked) : t(iMap.pipeline.nodeGranted);
                })}>{node.authorized ? t(iMap.pipeline.revokeAccess) : t(iMap.pipeline.giveAccess)}</button></td>
            </tr>}</For></tbody>
          </table>
        </TableRegion>
        <button type="button" disabled={saving()} onClick={closeAccess}>{t(iMap.pipeline.close)}</button>
      </section>}</Show>

      <Show when={confirm()}>{token => <Modal open heading="token-confirmation" pending={saving()} dismiss={() => setConfirm(undefined)}
        title={t(token().revoked ? iMap.pipeline.removeToken : iMap.pipeline.revokeToken)} subject={token().id}
        description={t(token().revoked ? iMap.pipeline.removeHelp : iMap.pipeline.revokeHelp)}>
        <Show when={failure()}><Notice>{failure()}</Notice></Show>
        <ModalActions>
          <button type="button" autofocus disabled={saving()} onClick={() => setConfirm(undefined)}>{t(iMap.pipeline.cancel)}</button>
          <button class="danger" disabled={saving()} onClick={() => void update(async () => {
            const value = token();
            await removeToken(value.id, value.revoked);
            setConfirm(undefined);
            if (grantToken() === value.id) setGrantToken('');
            if (nodeToken() === value.id) setNodeToken('');
            setSecret('');
            return () => value.revoked ? t(iMap.pipeline.deletedToken) : t(iMap.pipeline.revokedToken);
          })}>{token().revoked ? t(iMap.pipeline.confirmDelete) : t(iMap.pipeline.confirmRevoke)}</button>
        </ModalActions>
      </Modal>}</Show>
    </Show>
    </Show>
  </>;
}
