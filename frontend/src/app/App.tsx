import { ConsoleNavigation } from './ConsoleNavigation';
import { paths, parseNodeRoute, parsePipelineRoute, parseProjectRoute, parseTemplateRoute } from './routes';
import { LanguageSelect } from '../i18n/LanguageSelect';
import type { MessageKey } from '../i18n/messages/zh-CN';
import { t } from '../i18n/locales';
import { Match, Show, Switch, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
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
  const [menuOpen, setMenuOpen] = createSignal(false);
  let menuToggle: HTMLButtonElement | undefined;
  const [path, setPath] = createSignal(location.pathname);
  const nodeRoute = createMemo(() => parseNodeRoute(path()));
  const pipelineRoute = createMemo(() => parsePipelineRoute(path()));
  const projectRoute = createMemo(() => parseProjectRoute(path()));
  const templateRoute = createMemo(() => parseTemplateRoute(path()));
  const tab = () => path() === '/' ? account()?.platform_admin ? 'nodes' : 'projects' : path() === paths.projects || projectRoute() ? 'projects' : path() === paths.tokens ? 'tokens' : path() === paths.registries ? 'registries' :
    path() === paths.users ? 'users' : path() === paths.audit ? 'audit' : path() === paths.alerts ? 'alerts' :
    (path() === paths.webhooks || path() === paths.webhooks + '/new') ? 'webhooks' :
    (path() === paths.templates || templateRoute()) ? 'templates' :
    path() === paths.nodes || nodeRoute() ? 'nodes' : 'targets';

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
  onSettled(() => {
    window.addEventListener('popstate', updateTab);
    void session().catch(error => setProblem(describeError(error)));
  });
  onCleanup(() => window.removeEventListener('popstate', updateTab));
  return <>
    <a class="skip" href="#content">{t('nav.skip')}</a>
    <header class="top">
      <div class="identity">
        <Show when={account()}>
          <button ref={menuToggle} class="menu-toggle" type="button" aria-expanded={menuOpen() ? "true" : "false"}
            aria-controls="console-nav" onClick={() => setMenuOpen(open => !open)}>{t('nav.menu')}</button>
        </Show>
        <a class="brand" href={home()} onClick={event => navigate(event, home())}>Moori <Show when={account()?.server_version}><small>{t('nav.server')} {account()?.server_version}</small></Show></a>
      </div>
      <div class="account"><LanguageSelect />
      <Show when={account()}>
          <a href={paths.account} aria-label={t('account.settings')} onClick={event => navigate(event, paths.account)}>{account()?.username}</a>
          <button type="button" onClick={signOut}>{t('nav.logout')}</button>
      </Show>
      </div>
    </header>
    <div class={account() ? "shell signed-in" : "shell"}>
      <Show when={account()}>
        <ConsoleNavigation open={menuOpen()} admin={!!account()?.platform_admin} active={path() === paths.account ? '' : tab()} navigate={navigate}
          close={() => { setMenuOpen(false); menuToggle?.focus(); }} />
      </Show>
      <main id="content" tabindex="-1">
        <Show when={problem()}><p role="alert" class="error">{problem()}</p></Show>
        <Show when={authView() === 'login'}>
          <SignIn username={loginUsername()} notice={loginNotice() ? t(loginNotice()!) : ''} signedIn={session} />
        </Show>
        <Show when={authView() === 'setup'}>
          <InitialSetup signedIn={session} alreadyInitialized={() => signedOut('', 'account.initialized')} />
        </Show>
        <Show when={!account() && !authView()}>
          <Show when={busy()} fallback={<button type="button" onClick={() => void confirmSession()}>{t('pipeline.retry')}</button>}>
            <p role="status">{t('account.sessionLoading')}</p>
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
                  <h1>{t('nav.audit')}</h1>
                  <section class="panel"><AuditTable endpoint="/api/v1/audit" title={t('nav.audit')} confirmSession={confirmSession} /></section>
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
                  <a href={paths.targets} onClick={event => navigate(event, paths.targets)}>{t('pipeline.back')}</a>
                  <section class="panel"><WorkflowGuide /></section>
                </Match>
                <Match when={tab() === 'targets' || tab() === 'tokens'}>
                  <PipelineWorkspace tab={tab() === 'tokens' ? 'tokens' : 'targets'} localExecution={account()?.local_execution ?? false} confirmSession={confirmSession} route={pipelineRoute()} go={go} navigate={navigate} />
                </Match>
              </Switch>
            </>
          }>
            <a href={accountBack() || home()} onClick={event => navigate(event, accountBack() || home())}>{t('account.consoleBack')}</a>
            <AccountSettings username={account()!.username} confirmSession={confirmSession}
              saved={username => signedOut(username, 'account.updated')} />
          </Show>
        </Show>
      </main>
    </div>
  </>;
}
