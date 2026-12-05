import { iMap, type MessageKey } from '../i18n/locales/generated/iMap';
import { useBeforeLeave, useLocation, useNavigate, useRouteMatches } from '@solidjs/router';
import { LeaveConfirmations } from './leaveConfirmation';
import { Icon } from '../ui/components/Icon';
import { ConsoleNavigation, SettingsNavigation, isSetting, type NodeIdentity } from './ConsoleNavigation';
import { paths, nodeRoute, pipelineRoute, projectRoute, templateRoute } from './routes';
import { LanguageSelect } from '../i18n/LanguageSelect';
import { t } from '../i18n/locales';
import { Match, Show, Switch, createEffect, createMemo, createSignal, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../api/client';
import { AdminUsers } from '../features/account/AdminUsers';
import { AlertSettings } from '../features/monitoring/AlertSettings';
import { AuditTable } from '../features/audit/AuditTable';
import { AccountSettings, InitialSetup, SignIn } from '../features/account/AccountForms';
import { ProjectWorkspace } from '../features/deployments/ProjectWorkspace';
import { WorkflowGuide } from '../features/pipelines/WorkflowGuide';
import { PipelineWorkspace } from '../features/pipelines/PipelineWorkspace';
import { RegistryWorkspace } from '../features/registries/RegistryWorkspace';
import { TemplatesWorkspace } from '../features/compose/TemplatesWorkspace';
import { WebhookWorkspace } from '../features/webhooks/WebhookWorkspace';
import { NodeDirectory } from '../features/nodes/NodeDirectory';
import { NodeInventory } from '../features/inventory/NodeInventory';

type Account = { username: string; platform_admin: boolean; local_execution: boolean; local_message?: string; server_version?: string };

export function App() {
  const [account, setAccount] = createSignal<Account>();
  const [authView, setAuthView] = createSignal<'setup' | 'login'>();
  const [loginUsername, setLoginUsername] = createSignal('');
  const [loginNotice, setLoginNotice] = createSignal<MessageKey>();
  const [accountBack, setAccountBack] = createSignal('');
  const [problem, setProblem] = createSignal('');
  const [busy, setBusy] = createSignal(true);
  const [nodeIdentity, setNodeIdentity] = createSignal<NodeIdentity>();
  const [menuOpen, setMenuOpen] = createSignal(false);
  let menuToggle: HTMLButtonElement | undefined;
  const location = useLocation();
  const matches = useRouteMatches();
  const routerNavigate = useNavigate();
  const match = () => matches().at(-1);
  const workspace = () => match()?.route.info?.workspace;
  const mode = () => match()?.route.info?.mode;
  const tab = () => workspace() === 'home' ? account()?.platform_admin ? 'nodes' : 'projects' :
    workspace() === 'workflow' ? 'targets' : workspace();
  const currentNode = createMemo(() => workspace() === 'nodes' ? nodeRoute(match()!.params, mode()) : undefined);
  const currentPipeline = createMemo(() => workspace() === 'targets' ? pipelineRoute(match()!.params, mode()) : undefined);
  const currentProject = createMemo(() => workspace() === 'projects' ? projectRoute(match()!.params, mode()) : undefined);
  const currentTemplate = createMemo(() => workspace() === 'templates' ? templateRoute(match()!.params, mode()) : undefined);

  const home = () => account()?.platform_admin ? paths.nodes : paths.projects;

  const activeSetting = () => {
    const key = tab() || '';
    return account()?.platform_admin && isSetting(key) ? key : undefined;
  };
  const sectionTitle = () => {
    if (workspace() === 'account') return t(iMap.account.settings);
    if (activeSetting()) return t(iMap.nav.settings);
    return t(tab() === 'nodes' ? iMap.nav.runtime : iMap.nav.projects);
  };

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
      setLoginNotice(undefined);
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

  function signedOut(username = '', message?: MessageKey) {
    sessionEpoch++;
    setAccount(undefined);
    setNodeIdentity(undefined);
    setMenuOpen(false);
    setLoginUsername(username);
    setLoginNotice(message);
    setAuthView('login');
    setProblem('');
  }

  const leaveConfirmations = new Set<() => boolean>();
  const confirmLeave = () => [...leaveConfirmations].every(confirm => confirm());
  useBeforeLeave(event => {
    const destination = typeof event.to === 'string' ? new URL(event.to, window.location.href) : window.location;
    if (destination.pathname === event.from.pathname && destination.search === event.from.search) return;
    if (!confirmLeave()) event.preventDefault();
  });

  async function signOut() {
    if (!confirmLeave()) return;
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

  const pageURL = () => location.pathname + location.search + location.hash;
  function go(next: string, replace = false) {
    if (next === pageURL()) {
      setMenuOpen(false);
      return;
    }
    routerNavigate(next, { replace, resolve: false });
  }

  let previousPage = pageURL();
  createEffect(pageURL, next => {
    const previous = previousPage;
    previousPage = next;
    if (next.split('#')[0] === previous.split('#')[0]) return;
    if (location.pathname === paths.account) setAccountBack(previous);
    setMenuOpen(false);
    document.getElementById('content')?.focus({ preventScroll: true });
  });

  const confirmSession = () => session().catch(error => { setProblem(describeError(error)); });
  onSettled(() => { void session().catch(error => setProblem(describeError(error))); });
  return <LeaveConfirmations value={leaveConfirmations}>
    <a class="skip" href="#content">{t(iMap.nav.skip)}</a>
    <header class={account() ? 'top top-workspace' : 'top top-auth'}>
      <div class="identity">
        <a class="brand" href={home()} onClick={event => navigate(event, home())}>
          <img src="/favicon.ico" width="32" height="32" alt="" />
          <span>Moori<small>{account()?.server_version ? t(iMap.nav.server) + ' ' + account()?.server_version : t(iMap.nav.console)}</small></span>
        </a>
      </div>
      <Show when={account()}>
        <button ref={menuToggle} class="menu-toggle" type="button" aria-expanded={menuOpen() ? "true" : "false"}
          aria-label={t(iMap.nav.menu)} title={t(iMap.nav.menu)} aria-controls="console-nav"
          onClick={() => setMenuOpen(open => !open)}><Icon name="menu" /></button>
        <div class="location"><span>{sectionTitle()}</span>
          <Show when={currentNode()?.id || activeSetting()}><span aria-hidden="true">/</span>
            <strong>{activeSetting() ? t(iMap.nav[activeSetting()!]) : currentNode()?.id === 'local' ? t(iMap.pipeline.localDocker) : currentNode()?.id}</strong></Show>
        </div>
      </Show>
      <div class="account"><LanguageSelect />
        <Show when={account()}>
          <a class="profile" href={paths.account} aria-label={t(iMap.account.settings)} title={t(iMap.account.settings)}
            onClick={event => navigate(event, paths.account)}><span class="avatar" aria-hidden="true">{Array.from(account()?.username || '').slice(0, 2).join('').toUpperCase()}</span><span class="username">{account()?.username}</span></a>
          <button class="logout" type="button" aria-label={t(iMap.nav.logout)} title={t(iMap.nav.logout)} onClick={signOut}><Icon name="logout" /></button>
        </Show>
      </div>
    </header>
    <div class={account() ? "shell signed-in" : "shell"}>
      <Show when={account()}>
        <ConsoleNavigation open={menuOpen()} admin={!!account()?.platform_admin} active={workspace() === 'account' ? '' : tab() || ''} navigate={navigate} go={go} node={currentNode()} identity={nodeIdentity()}
          close={() => { setMenuOpen(false); menuToggle?.focus(); }} />
      </Show>
      <main id="content" tabindex="-1">
        <Show when={problem()}><p role="alert" class="error">{problem()}</p></Show>
        <Show when={authView() === 'login'}>
          <SignIn username={loginUsername()} notice={loginNotice() ? t(loginNotice()!) : ''} signedIn={session} />
        </Show>
        <Show when={authView() === 'setup'}>
          <InitialSetup signedIn={session} alreadyInitialized={() => signedOut('', iMap.account.initialized)} />
        </Show>
        <Show when={!account() && !authView()}>
          <Show when={busy()} fallback={<button type="button" onClick={() => void confirmSession()}>{t(iMap.pipeline.retry)}</button>}>
            <p role="status">{t(iMap.account.sessionLoading)}</p>
          </Show>
        </Show>
        <Show when={account()}>
          <Show when={workspace() === 'account'} fallback={
            <>
              <div class={activeSetting() ? 'settings-layout' : undefined}>
                <Show when={activeSetting()}>{key => <SettingsNavigation active={key()} navigate={navigate} go={go} />}</Show>
                <div class="workspace-content">
              <Switch fallback={<><h1>{t(iMap.nav.pageMissing)}</h1><a href={home()} onClick={event => navigate(event, home())}>{t(iMap.account.consoleBack)}</a></>}>
                <Match when={tab() === 'projects' || !account()?.platform_admin}>
                  <ProjectWorkspace route={currentProject()} platformAdmin={!!account()?.platform_admin}
                    localExecution={!!account()?.local_execution} go={go} navigate={navigate} confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'users'}>
                  <AdminUsers username={account()!.username} confirmSession={confirmSession} navigate={navigate} />
                </Match>
                <Match when={tab() === 'templates'}>
                  <TemplatesWorkspace route={currentTemplate()} go={go} navigate={navigate} confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'webhooks'}>
                  <Show keyed when={location.pathname + location.search}>
                    {url => <WebhookWorkspace create={url.split('?')[0] === paths.webhooks + '/new'} localExecution={!!account()?.local_execution}
                      navigate={navigate} go={go} confirmSession={confirmSession} />}
                  </Show>
                </Match>
                <Match when={tab() === 'alerts'}>
                  <AlertSettings confirmSession={confirmSession} />
                </Match>
                <Match when={tab() === 'audit'}>
                  <h1>{t(iMap.nav.audit)}</h1>
                  <section class="panel"><AuditTable endpoint="/api/v1/audit" title={t(iMap.nav.audit)} confirmSession={confirmSession} /></section>
                </Match>
                <Match when={tab() === 'registries'}>
                  <RegistryWorkspace confirmSession={confirmSession} navigate={navigate} />
                </Match>
                <Match when={tab() === 'nodes'}>
                  <Show keyed when={currentNode()?.id} fallback={
                    <NodeDirectory localExecution={account()?.local_execution ?? false} localMessage={account()?.local_message}
                      serverVersion={account()?.server_version} confirmSession={confirmSession} navigate={navigate} />
                  }>{id => <NodeInventory id={id} reportIdentity={setNodeIdentity} section={currentNode()?.section || 'overview'} target={currentNode()?.target} operation={currentNode()?.operation}
                    resource={currentNode()?.resource} mode={currentNode()?.mode || 'detail'} upgradeGeneration={currentNode()?.upgradeGeneration}
                    upgradeTask={currentNode()?.upgradeTask} confirmSession={confirmSession} navigate={navigate} />}</Show>
                </Match>
                <Match when={workspace() === 'workflow'}>
                  <a href={paths.targets} onClick={event => navigate(event, paths.targets)}>{t(iMap.pipeline.back)}</a>
                  <section class="panel"><WorkflowGuide /></section>
                </Match>
                <Match when={tab() === 'targets' || tab() === 'tokens'}>
                  <PipelineWorkspace tab={tab() === 'tokens' ? 'tokens' : 'targets'} localExecution={account()?.local_execution ?? false} confirmSession={confirmSession} route={currentPipeline()} go={go} navigate={navigate} />
                </Match>
              </Switch>
                </div>
              </div>
            </>
          }>
            <a href={accountBack() || home()} onClick={event => navigate(event, accountBack() || home())}>{t(iMap.account.consoleBack)}</a>
            <AccountSettings username={account()!.username} confirmSession={confirmSession}
              saved={username => signedOut(username, iMap.account.updated)} />
          </Show>
        </Show>
      </main>
    </div>
  </LeaveConfirmations>;
}
