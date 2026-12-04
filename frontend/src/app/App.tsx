import { For, Match, Show, Switch, createMemo, createSignal, onCleanup, onMount } from 'solid-js';
import { APIError, describeError, request } from '../api/client';
import { AdminUsers } from '../features/account/AdminUsers';
import { AlertSettings } from '../features/monitoring/AlertSettings';
import { AuditTable } from '../features/audit/AuditTable';
import { AccountSettings, InitialSetup, SignIn } from '../features/account/AccountForms';
import type { EnvironmentRoute } from '../features/pipelines/data';
import { ProjectWorkspace } from '../features/deployments/ProjectWorkspace';
import type { ProjectRoute } from '../features/deployments/project';
import { WorkflowGuide } from '../features/pipelines/WorkflowGuide';
import { PipelineWorkspace } from '../features/pipelines/PipelineWorkspace';
import { RegistryWorkspace } from '../features/registries/RegistryWorkspace';
import { TemplatesWorkspace } from '../features/compose/TemplatesWorkspace';
import { templatesPath, type TemplateRoute } from '../features/compose/template';
import { WebhookWorkspace, webhooksPath } from '../features/webhooks/WebhookWorkspace';
import { NodeDirectory } from '../features/nodes/NodeDirectory';
import { NodeInventory, sections, type Section } from '../features/inventory/NodeInventory';

type Account = { username: string; platform_admin: boolean; local_execution: boolean; local_message?: string; server_version?: string };

const paths = { targets: '/ui/pipelines', tokens: '/ui/pipelines/tokens', nodes: '/ui/nodes', account: '/ui/account', registries: '/ui/registries', projects: '/ui/projects', users: '/ui/users', audit: '/ui/audit', alerts: '/ui/alerts', webhooks: webhooksPath, templates: templatesPath };
const nodePathPattern = /^\/ui\/nodes\/([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})\/([a-z]+)(?:\/([^/]+)(?:\/(logs|term|monitor|specs|redeploy|edit|create|deployments))?)?$/;

export function App() {
  const [account, setAccount] = createSignal<Account>();
  const [authView, setAuthView] = createSignal<'setup' | 'login'>();
  const [loginUsername, setLoginUsername] = createSignal('');
  const [loginNotice, setLoginNotice] = createSignal('');
  const [accountBack, setAccountBack] = createSignal('');
  const [problem, setProblem] = createSignal('');
  const [busy, setBusy] = createSignal(true);
  const [menuOpen, setMenuOpen] = createSignal(false);
  let menuToggle: HTMLButtonElement | undefined;
  const [path, setPath] = createSignal(location.pathname);
  const nodeRoute = createMemo(() => {
    const upgrade = path().match(/^\/ui\/nodes\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})\/upgrades\/([1-9]\d{0,14})\/([a-z0-9]{1,128})$/);
    if (upgrade && upgrade[1] !== 'local') return {
      id: upgrade[1], upgradeGeneration: Number(upgrade[2]), upgradeTask: upgrade[3], section: 'upgrades' as Section,
      mode: 'detail', target: undefined, operation: undefined, resource: undefined,
    };
    const match = path().match(nodePathPattern);
    if (!match || !sections.includes(match[2] as Section)) return;
    const [, id, part, segment, action] = match;
    let key = '';
    try { key = decodeURIComponent(segment || ''); } catch { return; }
    const operation = part === 'operations' && /^[0-9a-f]{32}$/.test(key) && !action ? key : undefined;
    const target = part === 'containers' && /^[0-9a-f]{64}$/.test(key) && (!action || action === 'logs' || action === 'term' || action === 'monitor' || action === 'specs' || action === 'redeploy' || action === 'deployments') ? key : undefined;
    const resource = ['compose', 'images', 'networks', 'volumes'].includes(part) &&
      /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(key) && (!action || part === 'compose' && (action === 'edit' || action === 'deployments' || key === 'new' && action === 'create')) ? key : undefined;
    const createContainer = part === 'containers' && key === 'new' && !action;
    if (key && !(operation || target || resource || createContainer)) return;
    const mode = createContainer ? 'create' : action || 'detail';
    return { id, section: part as Section, target, operation, resource, mode, upgradeGeneration: undefined, upgradeTask: undefined };
  });
  const pipelineRoute = createMemo<EnvironmentRoute | undefined>(() => {
    if (path() === paths.targets + '/new') return { mode: 'create' };
    const match = path().match(/^\/ui\/pipelines\/environments\/([^/]+)\/([^/]+)(\/edit)?$/);
    if (!match) return;
    try {
      const decode = (value: string) => decodeURIComponent(value).replace(/^~(\.{1,2})$/, '$1');
      const project = decode(match[1]);
      const target = decode(match[2]);
      const id = /^[A-Za-z0-9_.:-]{1,128}$/;
      if (id.test(project) && id.test(target)) return { mode: match[3] ? 'edit' : 'detail', project, target };
    } catch { return; }
  });
  const projectRoute = createMemo<ProjectRoute | undefined>(() => {
    const match = path().match(/^\/ui\/projects\/([^/]+)(?:\/deployments\/([^/]+)(?:\/(logs|edit|redeploy))?)?$/);
    if (!match) return;
    try {
      return { project: decodeURIComponent(match[1]), deployment: match[2] ? decodeURIComponent(match[2]) : undefined, logs: match[3] === 'logs',
        maintenance: match[3] === 'edit' || match[3] === 'redeploy' ? match[3] : undefined };
    } catch { return; }
  });
  const templateRoute = createMemo<TemplateRoute | undefined>(() => {
    if (path() === paths.templates + '/new') return { kind: 'create' };
    const match = path().match(/^\/ui\/templates\/([A-Za-z0-9_.-]{1,64})\/versions\/(new|[1-9][0-9]{0,14})(\/deploy)?$/);
    if (!match || (match[2] === 'new') === !!match[3]) return;
    return match[2] === 'new' ? { kind: 'version', id: match[1] } : { kind: 'deploy', id: match[1], version: Number(match[2]) };
  });
  const tab = () => path() === '/' ? account()?.platform_admin ? 'nodes' : 'projects' : path() === paths.projects || projectRoute() ? 'projects' : path() === paths.tokens ? 'tokens' : path() === paths.registries ? 'registries' :
    path() === paths.users ? 'users' : path() === paths.audit ? 'audit' : path() === paths.alerts ? 'alerts' :
    (path() === paths.webhooks || path() === paths.webhooks + '/new') ? 'webhooks' :
    (path() === paths.templates || templateRoute()) ? 'templates' :
    path() === paths.nodes || nodeRoute() ? 'nodes' : 'targets';
  const navigation = [
    { title: '运行环境', links: [['nodes', 'Docker 节点'], ['registries', '镜像仓库']] },
    { title: '交付', links: [['projects', '项目部署'], ['targets', '部署环境'], ['tokens', '流水线令牌'], ['templates', 'Compose 模板'], ['webhooks', 'Webhook']] },
    { title: '系统', links: [['users', '用户管理'], ['audit', '平台审计'], ['alerts', '告警通知']] },
  ] as const;

  const home = () => account()?.platform_admin ? paths.nodes : paths.projects;

  let sessionRead: Promise<void> | undefined;
  let sessionEpoch = 0;

  async function loadSession() {
    const epoch = sessionEpoch;
    setBusy(true);
    try {
      const data = await request<Account>('/api/v1/auth/me');
      if (epoch !== sessionEpoch) return;
      setAccount(data);
      setAuthView(undefined);
      setProblem('');
      setLoginNotice('');
    } catch (error) {
      if (!(error instanceof APIError) || error.status !== 401) throw error;
      const setup = await request<{ required: boolean }>('/api/v1/auth/setup');
      if (epoch !== sessionEpoch) return;
      setAccount(undefined);
      setAuthView(setup.required ? 'setup' : 'login');
      setProblem('');
    } finally {
      setBusy(false);
    }
  }

  function session() {
    if (!sessionRead) sessionRead = loadSession().finally(() => { sessionRead = undefined; });
    return sessionRead;
  }

  function signedOut(username = '', message = '') {
    sessionEpoch++;
    setAccount(undefined);
    setMenuOpen(false);
    setLoginUsername(username);
    setLoginNotice(message);
    setAuthView('login');
    setProblem('');
  }

  async function signOut() {
    if (!window.dispatchEvent(new Event('moori:leave-view', { cancelable: true }))) return;
    try {
      await request('/api/v1/auth/logout', { method: 'POST', body: {} });
      signedOut();
    } catch (error) {
      setProblem(describeError(error));
    }
  }

  function navigate(event: MouseEvent, next: string) {
    if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    go(next);
  }

  function go(next: string, replace = false) {
    if (next === path()) { setMenuOpen(false); return; }
    if (!window.dispatchEvent(new Event('moori:leave-view', { cancelable: true }))) return;
    if (next === paths.account) setAccountBack(path());
    if (replace) history.replaceState(null, '', next);
    else history.pushState(null, '', next);
    setPath(location.pathname);
    setMenuOpen(false);
    queueMicrotask(() => document.getElementById('content')?.focus());
  }

  const updateTab = () => {
    if (location.pathname !== path() && !window.dispatchEvent(new Event('moori:leave-view', { cancelable: true }))) {
      history.pushState(null, '', path());
      return;
    }
    setPath(location.pathname);
    setMenuOpen(false);
  };
  const confirmSession = () => session().catch(error => { setProblem(describeError(error)); });
  onMount(() => {
    window.addEventListener('popstate', updateTab);
    void session().catch(error => setProblem(describeError(error)));
  });
  onCleanup(() => window.removeEventListener('popstate', updateTab));
  return <>
    <a class="skip" href="#content">跳到内容</a>
    <header class="top">
      <div class="identity">
        <Show when={account()}>
          <button ref={menuToggle} class="menu-toggle" type="button" aria-expanded={menuOpen()}
            aria-controls="console-nav" onClick={() => setMenuOpen(open => !open)}>菜单</button>
        </Show>
        <a class="brand" href={home()} onClick={event => navigate(event, home())}>Moori <Show when={account()?.server_version}><small>主服务 {account()?.server_version}</small></Show></a>
      </div>
      <Show when={account()}>
        <div class="account">
          <a href={paths.account} aria-label="账户设置" onClick={event => navigate(event, paths.account)}>{account()?.username}</a>
          <button type="button" onClick={signOut}>退出</button>
        </div>
      </Show>
    </header>
    <div class="shell" classList={{ 'signed-in': !!account() }}>
      <Show when={account()}>
        <nav id="console-nav" class="sidebar" classList={{ 'menu-open': menuOpen() }} aria-label="控制台"
          onKeyDown={event => {
            if (event.key !== 'Escape' || !menuOpen()) return;
            setMenuOpen(false);
            menuToggle?.focus();
          }}>
          <For each={navigation}>{group => {
            const links = () => group.links.filter(([key]) => key === 'projects' || account()?.platform_admin);
            return <Show when={links().length}>
              <div class="nav-group">
                <p>{group.title}</p>
                <For each={links()}>{([key, title]) => <a href={paths[key]}
                  aria-current={path() !== paths.account && tab() === key ? 'page' : undefined}
                  onClick={event => navigate(event, paths[key])}>{title}</a>}</For>
              </div>
            </Show>;
          }}</For>
        </nav>
      </Show>
          <main id="content" tabindex="-1">
        <Show when={problem()}><p role="alert" class="error">{problem()}</p></Show>
        <Show when={authView() === 'login'}>
          <SignIn username={loginUsername()} notice={loginNotice()} signedIn={session} />
        </Show>
        <Show when={authView() === 'setup'}>
          <InitialSetup signedIn={session} alreadyInitialized={() => signedOut('', '初始化已完成，请使用管理员账号登录。')} />
        </Show>
        <Show when={!account() && !authView()}>
          <Show when={busy()} fallback={<button type="button" onClick={() => void confirmSession()}>重试</button>}>
            <p role="status">正在读取会话…</p>
          </Show>
        </Show>
        <Show when={account()}>
          <Show when={path() === paths.account} fallback={
            <>
              <Switch>
                <Match when={tab() === 'projects' || !account()?.platform_admin}>
                  <ProjectWorkspace route={projectRoute()} platformAdmin={!!account()?.platform_admin}
                    localExecution={!!account()?.local_execution} go={go} navigate={navigate} confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'users'}>
                  <AdminUsers username={account()!.username} confirmSession={confirmSession} navigate={navigate} />
                </Match>
                <Match when={tab() === 'templates'}>
                  <TemplatesWorkspace route={templateRoute()} go={go} navigate={navigate} confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'webhooks'}>
                  <WebhookWorkspace create={path().endsWith('/new')} localExecution={!!account()?.local_execution}
                    navigate={navigate} go={go} confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'alerts'}>
                  <AlertSettings confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'audit'}>
                  <h1>平台审计</h1>
                  <section class="panel"><AuditTable endpoint="/api/v1/audit" title="平台审计" confirmSession={confirmSession} /></section>
                </Match>
                <Match when={tab() === 'registries'}>
                  <RegistryWorkspace confirmSession={confirmSession} navigate={navigate} />
                </Match>
                <Match when={tab() === 'nodes'}>
                  <Show keyed when={nodeRoute()?.id} fallback={
                    <NodeDirectory localExecution={account()?.local_execution ?? false} localMessage={account()?.local_message}
                      serverVersion={account()?.server_version} confirmSession={confirmSession} navigate={navigate} />
                  }>{id => <NodeInventory id={id} section={nodeRoute()?.section || 'overview'} target={nodeRoute()?.target} operation={nodeRoute()?.operation}
                    resource={nodeRoute()?.resource} mode={nodeRoute()?.mode || 'detail'} upgradeGeneration={nodeRoute()?.upgradeGeneration}
                    upgradeTask={nodeRoute()?.upgradeTask} confirmSession={confirmSession} navigate={navigate} />}</Show>
                </Match>
                <Match when={path() === paths.targets + '/workflow'}>
                  <a href={paths.targets} onClick={event => navigate(event, paths.targets)}>返回部署环境</a>
                  <section class="panel"><WorkflowGuide /></section>
                </Match>
                <Match when={tab() === 'targets' || tab() === 'tokens'}>
                  <PipelineWorkspace tab={tab() === 'tokens' ? 'tokens' : 'targets'} localExecution={account()?.local_execution ?? false} confirmSession={confirmSession} route={pipelineRoute()} go={go} navigate={navigate} />
                </Match>
              </Switch>
            </>
          }>
            <a href={accountBack() || home()} onClick={event => navigate(event, accountBack() || home())}>返回控制台</a>
            <AccountSettings username={account()!.username} confirmSession={confirmSession}
              saved={username => signedOut(username, '账户已更新，请重新登录。')} />
          </Show>
        </Show>
      </main>
    </div>
  </>;
}
