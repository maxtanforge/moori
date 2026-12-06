import {routeHref,option,field,row,joined,formatContainerPort,dateTime,percent,bytePair,formatBytes,download,deploymentState,tablePagination,readTablePage,tablePageControls} from './ui-components.js';
import {element,enc,show,notice,request,requestNodeResources,trackPageRead,resetPageProgress,setUnauthorizedHandler} from './api.js';
import {resolveSystemSettingsPath,renderSystemSettings,currentSettingsPath,registrySettingsPath,refreshRegistryDiscovery,templateHasUnsavedChanges,templateEditor,createNodeResource,pullNodeImage,nodeById,activeNode} from './management.js';
import './terminal.js';
import './user-management.js';
import './webhook-management.js';
import './alert-settings.js';
import './ci-management.js';
import './platform-audit.js';
import './image-management.js';
import './monitoring.js';
import {parseNodeRoute,nodeRoute,workspaceNodeName,nodePath,renderNodeNavigation,snapshotNode,nodeSnapshot,nodeSnapshotETag,resetNodeWorkspace,loadDirectoryHealth,loadOverviewTotals,nodeDirectoryRevision,nodeNameRevision,rememberNodeDisplayName,setNodeSnapshot,selectWorkspaceNode,renderNodeHeading,directoryHealth,renderNodeDirectory,nodeDisplayNames,renderSidebarNode,applyNodeResourceChanges,captureInventoryPosition,restoreInventoryPosition,filterInventoryList,renderWorkspaceBody,renderNodeRecovery,showNodeDisplayNameEditor,saveNodeDisplayName} from './node-workspace.js';
import {parseDeploymentEditor,renderMaintenancePage,deploymentEditorPath,maintenanceHasUnsavedChanges} from './maintenance-page.js';
import './compose-maintenance.js';
import './container-maintenance.js';

const roles = {platform_admin: '平台管理员', project_admin: '项目管理员', operator: '运维成员', viewer: '只读成员', none: '无项目角色'};
export let projects = [];
export let selected = null;
export let detail = null;
let epoch = 0;
export let accountEpoch = 0;
export let platformAdmin = false;
export let localExecution = false;
let inventoryListReturn;
let containerDrillOrigin;
setUnauthorizedHandler(signedOut);
export let agents = [];
let issuedAgentID = '';
let agentIssueAttempt;
export const cursors = {};
const operationKeys = new Map();

export function base() { return '/api/v1/projects/' + enc(selected.id); }
function canOperate() { return selected && ['platform_admin', 'project_admin', 'operator'].includes(selected.role); }
function canAdminister() { return selected && ['platform_admin', 'project_admin'].includes(selected.role); }
function updateDeploymentButton() {
  element('create-target').disabled = !platformAdmin;
  element('deploy-form').querySelector('button[type="submit"]').disabled = !canOperate() || !element('target').value || !element('release').value;
}

const consoleLinks = [...element('console-nav').querySelectorAll('[data-view]')];
const consoleViews = [...document.querySelectorAll('[data-console-view]')];

function setSidebarOpen(open) {
  element('sidebar-toggle').setAttribute('aria-expanded', String(open));
  element('console-sidebar').dataset.open = String(open);
}

function permittedConsoleView(view) {
  if (view === 'account') return view;
  if (view === 'monitoring' && platformAdmin) return 'environments';
  return consoleLinks.some(link => link.dataset.view === view && (view === 'console' || platformAdmin)) ?
    view : 'console';
}

export function currentRoute() {
  return location.pathname.slice(1);
}

let renderedRoute = null;
let restoringEditorHistory = false;
let historyIndex = 0;

export function renderConsoleView(requested, moveFocus = false) {
  if (element('console').hidden) return;
  if (moveFocus) {
    notice();
    resetPageProgress();
  }
  const route = platformAdmin ? parseNodeRoute(requested) : null;
  const returnToList = trackInventoryListNavigation(nodeRoute,route,moveFocus);
  const returnToDetail = trackContainerDrilldown(nodeRoute,route,requested,moveFocus);
  const logOrigin = route?.logs && history.state?.logOrigin;
  if (typeof logOrigin === 'string' && logOrigin.startsWith('settings/ci/') && resolveSystemSettingsPath(logOrigin)) {
    route.returnPath = logOrigin;
    route.returnLabel = '返回部署环境';
  }
  const editor = route?.mode ? route : platformAdmin ? parseDeploymentEditor(requested) : null;
  const settingsPath = resolveSystemSettingsPath(requested);
  const view = editor ? 'maintenance' : route?.monitor ? 'monitoring' : route ? 'environments' :
    settingsPath ? 'settings' : permittedConsoleView(requested);
  const canonical = settingsPath || view;
  let settled = requested;
  if (!editor && !route && requested && canonical !== requested && currentRoute() === requested) {
    history.replaceState({routeIndex:historyIndex}, '', routeHref(canonical));
    settled = canonical;
  }
  const navigated = moveFocus && settled !== renderedRoute;
  if (renderedRoute === 'account' && view !== 'account') resetAccountForm();
  renderedRoute = settled;
  const accountLink = element('account-toggle');
  if (view === 'account') {
    accountLink.setAttribute('aria-current','page');
    const origin = history.state?.accountOrigin;
    const fallback = platformAdmin ? 'environments' : 'console';
    element('account-return').href = routeHref(origin || fallback);
  } else accountLink.removeAttribute('aria-current');
  if (navigated) window.dispatchEvent(new CustomEvent('console-navigated', {detail: settled}));
  for (const panel of consoleViews) panel.hidden = panel.dataset.consoleView !== view;
  const topLevel = route ? 'environments' : editor ? 'console' : view;
  for (const link of consoleLinks) {
    if (link.dataset.view === topLevel) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const currentSection = consoleLinks.find(link => link.dataset.view === topLevel);
  const section = element('workspace-section');
  section.textContent = view === 'account' ? '账户设置' : currentSection?.textContent || '';
  if (currentSection && (route || editor)) section.href = currentSection.getAttribute('href');
  else section.removeAttribute('href');
  const node = element('workspace-node');
  const locationName = route ? workspaceNodeName(route.id) : editor?.project || '';
  node.textContent = locationName;
  if (route && (route.category !== 'overview' || route.monitor)) node.href = routeHref(nodePath(route.id));
  else node.removeAttribute('href');
  show('workspace-path-divider',!!locationName);
  show('workspace-node',!!locationName);
  renderMaintenancePage(editor,requested);
  renderNodeNavigation(view === 'environments' || !!route, route, moveFocus);
  renderMonitorRoute(route?.monitor ? route : null,route?.id === snapshotNode ? nodeSnapshot?.overview : undefined);
  const back = element('settings-container-return');
  const origin = settingsPath && history.state?.containerOrigin;
  const source = typeof origin === 'string' && parseNodeRoute(origin);
  if (source?.container) back.href = routeHref(origin);
  else back.removeAttribute('href');
  back.hidden = !source?.container;
  renderSystemSettings(settingsPath);
  setSidebarOpen(false);
  if (!moveFocus) return;
  if (returnToList) {
    restoreInventoryPosition(returnToList,route.category);
    return;
  }
  const panel = consoleViews.find(item => item.dataset.consoleView === view);
  if (returnToDetail) {
    const tab = panel?.querySelector('.container-tab[aria-selected="true"]');
    (tab || panel?.querySelector('.container-work-heading h1'))?.focus({preventScroll:true});
    window.scrollTo(0,returnToDetail.top);
    return;
  }
  const heading = route?.logs ? element('container-logs-title') : route?.term ? element('container-terminal-title') : (route?.container || route?.resource ? panel?.querySelector('.container-work-heading h1') : null) || panel?.querySelector('h1, h2');
  heading?.focus({preventScroll:true});
  window.scrollTo(0, 0);
}

function hasUnsavedComposeChanges() {
  return maintenanceHasUnsavedChanges() || templateHasUnsavedChanges();
}

function confirmComposeLeave() {
  return !hasUnsavedComposeChanges() || window.confirm('Compose 配置有未保存的修改。丢弃修改并离开？');
}

function trackContainerDrilldown(previous,route,path,moving) {
  const drilled = item => item?.container && (item.logs || item.term || item.monitor || item.mode);
  const fromContainers = previous?.category === 'containers' && !drilled(previous) &&
    (!previous.container || previous.container === route?.container);
  const fromCompose = route?.logs && previous?.category === 'compose' && previous.resource && !previous.mode;
  if (moving && drilled(route) && previous?.id === route.id && (fromContainers || fromCompose)) {
    containerDrillOrigin = {
      node:route.id,target:route.container,top:window.scrollY,
      path:fromCompose ? nodePath(route.id,'compose',previous.resource) : nodePath(route.id,'containers',previous.container,previous.detailTab),
      label:fromCompose ? '返回 Compose 项目' : undefined
    };
  }
  const origin = containerDrillOrigin;
  if (drilled(route) && origin?.node === route.id && origin.target === route.container) {
    route.returnPath = origin.path;
    route.returnLabel = origin.label;
    return;
  }
  if (moving && origin) {
    containerDrillOrigin = undefined;
    if (drilled(previous) && origin.path === path && (route?.container === origin.target || route?.category === 'compose')) return origin;
  }
}

function trackInventoryListNavigation(previous,route,moveFocus) {
  if (!moveFocus) return;
  if (!route || previous?.id !== route.id || previous.category !== route.category ||
      !['containers','images','compose','volumes','networks'].includes(route.category)) {
    inventoryListReturn = undefined;
    return;
  }
  const target = route.container || route.resource;
  const previousTarget = previous.container || previous.resource;
  if (!previousTarget && !previous.mode && target) {
    inventoryListReturn = captureInventoryPosition(target);
  }
  if (previousTarget && !target && !route.mode) {
    const saved = inventoryListReturn;
    inventoryListReturn = undefined;
    return {top:0,left:0,index:0,...saved,target:previousTarget};
  }
}

export function goToConsoleView(requested, {fromContainer = false, replace = false, state = null} = {}) {
  if (element('console').hidden) return;
  const view = platformAdmin && (parseNodeRoute(requested) || parseDeploymentEditor(requested)) ? requested :
    resolveSystemSettingsPath(requested) || permittedConsoleView(requested);
  if (currentRoute() !== view) {
    if (!confirmComposeLeave()) return false;
    const nextState = view === 'account' ? {...state,accountOrigin:currentRoute()} :
      fromContainer && nodeRoute?.container ? {...state,containerOrigin:currentRoute()} : state;
    if (!replace) historyIndex++;
    history[replace ? 'replaceState' : 'pushState']({...nextState,routeIndex:historyIndex}, '', routeHref(view));
  }
  renderConsoleView(view, true);
  return true;
}

element('sidebar-toggle').addEventListener('click', () => {
  setSidebarOpen(element('console-sidebar').dataset.open !== 'true');
});
document.addEventListener('click', event => {
  const link = event.target.closest('a[href^="/"]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.hasAttribute('data-full-navigation') || (link.target && link.target !== '_self')) return;
  if (element('console').hidden) return;
  event.preventDefault();
  goToConsoleView(link.getAttribute('href').slice(1));
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || element('management-dialog').open ||
      element('console-sidebar').dataset.open !== 'true' || !element('sidebar-toggle').getClientRects().length) return;
  setSidebarOpen(false);
  element('sidebar-toggle').focus();
});
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  element('main').focus();
});
window.addEventListener('popstate', () => {
  const route = currentRoute();
  const index = window.navigation?.currentEntry?.index ?? history.state?.routeIndex;
  if (restoringEditorHistory) {
    restoringEditorHistory = false;
    if (route === renderedRoute && index === historyIndex) return;
  }
  if (route !== renderedRoute && !confirmComposeLeave()) {
    // The browser already traversed. Keep the editor, selection, and scroll position.
    if (Number.isInteger(index) && index !== historyIndex) {
      restoringEditorHistory = true;
      history.go(historyIndex - index);
    } else {
      // Older history entries may predate route indices.
      history.pushState({routeIndex:historyIndex},'',routeHref(renderedRoute));
    }
    return;
  }
  historyIndex = index ?? historyIndex;
  renderConsoleView(route, true);
});

export function signedOut() {
  accountEpoch++;
  resetPageProgress();
  platformAdmin = false;
  localExecution = false;
  inventoryListReturn = undefined;
  containerDrillOrigin = undefined;
  agents = [];
  element('target-form').reset();
  resetAccountForm();
  element('password-form').elements.username.value = '';
  element('login-feedback').textContent = '';
  showTargetForm(false);
  resetAgentTokenPanel();
  show('environments', false);
  show('settings', false);
  renderSystemSettings('');
  if (element('management-dialog').open) element('management-dialog').close();
  element('management-content').replaceChildren();
  clearInterval(nodeTimer);
  monitorSignedOut();
  resetNodeWorkspace();
  renderMaintenancePage(null);
  element('resource-view').replaceChildren();
  element('resource-status').textContent = '';
  show('setup-panel', false);
  epoch++;
  selected = null;
  detail = null;
  projects = [];
  operationKeys.clear();
  show('console', false);
  show('console-sidebar', false);
  show('sidebar-toggle', false);
  show('workspace-header',false);
  element('brand-caption').textContent = 'Docker 管理控制台';
  document.body.classList.remove('workspace-active');
  element('workspace-username').textContent = '';
  element('workspace-avatar').textContent = '';
  show('operations-nav', false);
  setSidebarOpen(false);
  element('workspace').classList.remove('workspace-signed-in');
  show('logout', false);
  show('login-panel', true);
  element('login-form').elements.password.value = '';
}

// Preserve a mutation key if the response is lost so a retry returns its
// original deployment. A successful request allows a later new operation.
export async function submitDeployment(path, body) {
  const operation = path + JSON.stringify(body);
  if (!operationKeys.has(operation)) operationKeys.set(operation, Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join(""));
  const result = await request(path, body, operationKeys.get(operation));
  operationKeys.delete(operation);
  return result;
}

export function action(id, handler, type = 'click', feedback = notice) {
  element(id).addEventListener(type, async event => {
    event.preventDefault();
    const buttons = element(id).tagName === 'FORM' ? [...element(id).querySelectorAll('button')] : [element(id)];
    if (buttons.some(button => button.disabled)) return;
    buttons.forEach(button => {
      button.disabled = true;
      // Icon buttons (data-action-icon) get busy feedback, e.g. the spinning
      // refresh glyph, matching what trackPageRead does for page reads.
      if (button.dataset.actionIcon) button.setAttribute('aria-busy','true');
    });
    feedback();
    try { await handler(event); } catch (error) { feedback(error.message || '请求失败，请重试。','error'); }
    finally {
      buttons.forEach(button => { button.disabled = false; button.removeAttribute('aria-busy'); });
      updateDeploymentButton();
    }
  });
}

export async function loadProjects(more = false) {
  const version = epoch;
  const page = await request('/api/v1/projects?after=' + enc(more ? cursors.projects || '' : ''));
  if (version !== epoch) return;
  if (!more) { projects = []; element('project').replaceChildren(); }
  for (const project of page.items) {
    projects.push(project);
    option(element('project'), project.id, project.id);
  }
  cursors.projects = page.next;
  show('more-projects', !!page.next);
  show('project-picker', projects.length > 0);
  show('empty-projects', projects.length === 0);
  element('empty-projects').textContent = platformAdmin ? '创建第一个部署目标即可添加应用项目。' : '当前没有可访问的项目，请联系管理员授予项目权限。';
  if (!more) await selectProject();
}

export async function selectProject() {
  epoch++;
  selected = projects.find(project => project.id === element('project').value) || null;
  detail = null;
  for (const id of ['deployments', 'target', 'release', 'members', 'audit', 'snapshot', 'diagnostics']) element(id).replaceChildren();
  for (const table of [deploymentTable, memberTable, auditTable]) table.reset();
  for (const name of ['targets', 'releases']) {
    delete cursors[name];
    show('more-' + name, false);
  }
  element('member-form').reset();
  element('action-form').reset();
  element('role').textContent = '';
  updateDeploymentButton();
  show('details', false);
  show('project-content', !!selected);
  if (!selected) return;
  element('role').textContent = roles[selected.role];
  show('deploy-form', canOperate());
  show('administration', canAdminister());
  const jobs = [loadDeployments()];
  if (canOperate()) jobs.push(loadTargets());
  if (canAdminister()) jobs.push(memberTable.load(), auditTable.load());
  await Promise.all(jobs);
}

function projectTable(name, firstCursor, renderRow) {
  let pager, controls = {page:1}, sequence = 0;

  function reset() {
    sequence++;
    controls = {page:1};
    show('empty-' + name, false);
    pager?.update(controls);
  }

  async function load(cursor = firstCursor,history = [],navigating = false) {
    if (!selected) return;
    if (!pager) {
      pager = tablePagination();
      element('empty-' + name).after(pager.element);
    }
    const version = epoch;
    const route = currentRoute();
    const attempt = ++sequence;
    const current = () => version === epoch && attempt === sequence;
    const visible = () => current() && (!navigating || route === currentRoute());
    pager.update({...controls,busy:true});
    try {
      const result = await readTablePage(cursor,history,after => request(base() + '/' + name + '?after=' + enc(after)),visible);
      if (!result) return;
      controls = tablePageControls(result,(after,starts) => load(after,starts,true));
      element(name).replaceChildren();
      result.page.items.forEach(renderRow);
      show('empty-' + name,result.page.items.length === 0);
    } catch (error) {
      if (visible()) throw error;
    } finally {
      if (current()) pager.update(controls);
    }
  }

  return {reset, load};
}

const deploymentTable = projectTable('deployments', '', item => {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'record-link';
  button.textContent = item.id;
  button.addEventListener('click', () => openDeployment(item.id).catch(error => notice(error.message,'error')));
  row('deployments', [button, item.target, item.release, deploymentStateCell(item)]);
});
const memberTable = projectTable('members', '', member => row('members', [member.username, roles[member.role]]));
const auditTable = projectTable('audit', 0, event =>
  row('audit', [dateTime(event.created_at), event.action, event.actor, `${event.subject} ${event.detail}`]));

export function loadDeployments() {
  return deploymentTable.load();
}

// Failed and needs-attention deployments usually carry execution output; link
// straight to the logs so the diagnosis does not require finding the detail
// panel button first.
const deploymentLogStates = ['failed', 'needs_attention'];
function deploymentStateCell(item) {
  if (!deploymentLogStates.includes(item.state)) return deploymentState(item.state);
  const cell = document.createElement('span');
  cell.textContent = deploymentState(item.state) + ' · ';
  const logs = document.createElement('button');
  logs.textContent = '查看日志';
  logs.addEventListener('click', () => openDeploymentLogs(item.id).catch(error => notice(error.message,'error')));
  cell.append(logs);
  return cell;
}

async function openDeploymentLogs(id) {
  await openDeployment(id);
  await diagnostics('logs');
}

async function loadTargets(more = false) {
  const version = epoch;
  const page = await request(base() + '/targets?after=' + enc(more ? cursors.targets || '' : ''));
  if (version !== epoch) return;
  if (!more) element('target').replaceChildren();
  for (const item of page.items) if (item.state !== 'container') option(element('target'), item.id, item.id);
  cursors.targets = page.next;
  show('more-targets', !!page.next);
  if (!more) await loadReleases();
}

async function loadReleases(more = false) {
  const version = epoch;
  const target = element('target').value;
  if (!more) element('release').replaceChildren();
  updateDeploymentButton();
  show('more-releases', false);
  show('release-empty', !!target && !element('release').children.length);
  if (!target) return;
  const page = await request(base() + '/targets/' + enc(target) + '/releases?after=' + enc(more ? cursors.releases || '' : ''));
  if (version !== epoch || target !== element('target').value) return;
  for (const item of page.items) {
    if (!item.id.startsWith('console-template-')) option(element('release'), item.id, item.id);
  }
  updateDeploymentButton();
  show('release-empty', !element('release').children.length);
  cursors.releases = page.next;
  show('more-releases', !!page.next);
}

let detailRequest = 0;
export async function openDeployment(id) {
  const version = epoch;
  const sequence = ++detailRequest;
  const item = await request(base() + '/deployments/' + enc(id));
  if (version !== epoch || sequence !== detailRequest) return;
  detail = item;
  show('save-as-template', platformAdmin && !!item.snapshot);
  const maintainable = platformAdmin && item.state === 'succeeded' && !!item.snapshot?.compose?.services;
  show('edit-deployment', maintainable);
  show('redeploy', maintainable);
  element('detail-title').textContent = item.id;
  element('detail-status').textContent = [deploymentState(item.state), item.release, item.error].filter(Boolean).join(' · ');
  element('detail-digest').textContent = item.digest;
  element('snapshot').textContent = JSON.stringify(item.snapshot, null, 2);
  element('diagnostics').textContent = '';
  show('diagnostics', false);
  const cancelable = ['queued', 'dispatching', 'executing', 'verifying', 'reconciling', 'needs_attention'].includes(item.state);
  show('action-form', canOperate() && (cancelable || item.state === 'succeeded'));
  show('cancel-button', cancelable);
  show('rollback-button', item.state === 'succeeded');
  show('details', true);
}

async function boot() {
  const setup = await request('/api/v1/auth/setup');
  if (setup.required) {
    signedOut();
    show('login-panel', false);
    show('setup-panel', true);
    return;
  }
  show('setup-panel', false);
  const account = await request('/api/v1/auth/me');
  historyIndex = window.navigation?.currentEntry?.index ?? history.state?.routeIndex ?? 0;
  history.replaceState({...history.state,routeIndex:historyIndex},'');
  element('brand-caption').textContent = account.server_version ? '主服务 ' + account.server_version : 'Docker 管理控制台';
  platformAdmin = !!account.platform_admin;
  localExecution = !!account.local_execution;
  show('environments', platformAdmin);
  show('settings', platformAdmin);
  show('project-deployments-nav', !platformAdmin);
  show('deployment-back', platformAdmin);

  showTargetForm(false);
  element('local-status').textContent = localExecution ? '直接使用主服务所在机器的 Docker，无需 Agent。' : (account.local_message || '本机执行未启用，可先接入远程 Agent。');
  element('execution-mode').querySelector('[value=local]').disabled = !localExecution;
  element('execution-mode').value = localExecution ? 'local' : 'existing';
  element('agent-endpoint').value = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/agent/v1/tunnel';
  updateExecutionMode();
  element('password-form').elements.username.value = account.username;
  element('login-feedback').textContent = '';
  show('login-panel', false);
  show('logout', true);
  show('console', true);
  show('console-sidebar', true);
  show('sidebar-toggle', true);
  element('workspace-username').textContent = account.username;
  element('workspace-avatar').textContent = [...account.username].slice(0,2).join('').toUpperCase();
  show('workspace-header',true);
  document.body.classList.add('workspace-active');
  show('operations-nav', platformAdmin);
  element('workspace').classList.add('workspace-signed-in');
  renderConsoleView(currentRoute() || (platformAdmin ? 'environments' : 'console'));
  if (platformAdmin) {
    loadNodeList();
    clearInterval(nodeTimer);
    let tick = 0;
    nodeTimer = setInterval(() => {
      tick = (tick + 1) % 3;
      if (tick === 0 || (nodeRoute && !nodeRoute.mode && liveResourceViews.has(nodeRoute.category) &&
          !nodeRoute.monitor && !nodeRoute.logs && !nodeRoute.term)) refreshVisibleNodeViews();
    },5000);
  }
  await loadProjects();
}

const liveResourceViews = new Set(['overview','compose','containers','images','networks','volumes']);

document.addEventListener('visibilitychange',() => {
  if (platformAdmin && !document.hidden) refreshVisibleNodeViews();
});

function refreshVisibleNodeViews() {
  if (document.hidden) return;
  if (nodeRoute) void loadNodeResources();
  else if (currentSettingsPath === registrySettingsPath) void refreshRegistryDiscovery?.();
  else if (currentRoute() === 'environments' || !currentRoute()) {
    for (const after of directoryPages) void loadDirectoryHealth(after, accountEpoch);
    void loadOverviewTotals();
  }
}

let nodePage = '';
const directoryPages = new Set();
let nodeRequest = 0;
let pendingNodeRead;
let nodeTimer;

export function refreshAfterNodeDeletion(id) {
  agents = agents.filter(agent => agent.id !== id);
  for (const select of [element('existing-agent'),element('resource-node')]) {
    for (const item of [...select.options]) if (item.value === id) item.remove();
  }
  if (issuedAgentID === id || agentIssueAttempt?.id === id) resetAgentTokenPanel();
  renderNodeDirectory();
  renderSidebarNode();
  void loadNodeList();
}

async function loadNodeList(more = false) {
  if (!platformAdmin) return;
  const version = accountEpoch;
  const select = element('resource-node');
  const previous = select.value;
  const nameRevision = nodeNameRevision;
  const revision = nodeDirectoryRevision;
  try {
    const after = more ? nodePage : '';
    const page = await request('/api/v1/agents?after=' + enc(after));
    if (version !== accountEpoch || revision !== nodeDirectoryRevision) return;
    if (nameRevision === nodeNameRevision) {
      rememberNodeDisplayName('local',page.local_display_name);
      for (const agent of page.items || []) rememberNodeDisplayName(agent.id,agent.display_name);
    }
    if (!more) {
      select.replaceChildren();
      option(select, 'local', workspaceNodeName('local'));
    }
    for (const agent of page.items || []) {
      [...select.querySelectorAll('option[data-direct]')].find(item => item.value === agent.id)?.remove();
      option(select, agent.id, workspaceNodeName(agent.id));
      select.lastElementChild.dataset.generation = agent.generation;
      select.lastElementChild.dataset.agentVersion = agent.version || '';
    }
    if (nodeRoute) {
      selectWorkspaceNode(nodeRoute.id);
      renderNodeHeading();
    } else if ([...select.options].some(item => item.value === previous)) select.value = previous;
    element('node-directory-status').textContent = '';
    void refreshRegistryDiscovery?.();
    nodePage = page.next || '';
    show('more-resource-nodes', !!nodePage);
    if (!more) {
      directoryPages.clear();
      directoryHealth.clear();
    }
    directoryPages.add(after);
    renderNodeDirectory();
    void loadDirectoryHealth(after, version);
    if (!more) void loadOverviewTotals();
    if (nodeRoute && !nodeSnapshot) await loadNodeResources();
  } catch (error) {
    if (version === accountEpoch && revision === nodeDirectoryRevision) element('node-directory-status').textContent = '读取节点列表失败：' + error.message;
  }
}

let mutationRefresh;
const mutationRefreshDelays = [0,750,1500,3000,5000];

export async function refreshAfterNodeMutation(id,sections = [],observedAt) {
  if (!platformAdmin || nodeRoute?.id !== id) return;
  const account = accountEpoch;
  const active = mutationRefresh?.id === id && mutationRefresh.account === account;
  const refresh = active ? mutationRefresh : {id,account,pending:new Map()};
  for (const section of sections.length ? sections : ['']) {
    refresh.pending.set(section,{
      observed:Math.max(refresh.pending.get(section)?.observed || 0,Date.parse(observedAt) || 0),
      baseline: nodeSnapshot?.overview?.section_times?.[section],
      updated: nodeSnapshot?.updated_at,
      generated: nodeSnapshot?.overview?.generated_at,
      attempt:0,due:Date.now()
    });
  }
  if (active) return;
  mutationRefresh = refresh;
  const current = () => mutationRefresh === refresh && account === accountEpoch && nodeRoute?.id === id;
  try {
    while (current() && refresh.pending.size) {
      const now = Date.now();
      const due = [...refresh.pending].filter(([,entry]) => entry.due <= now);
      if (!due.length) {
        const next = Math.min(...[...refresh.pending.values()].map(entry => entry.due));
        await new Promise(resolve => setTimeout(resolve,Math.min(750,next - now)));
        continue;
      }
      await loadNodeResources(true);
      if (!current()) return;
      for (const [section,entry] of due) {
        if (refresh.pending.get(section) !== entry) continue;
        const snapshot = nodeSnapshot;
        const times = snapshot?.overview?.section_times;
        let sampled = snapshot?.updated_at !== entry.updated || snapshot?.overview?.generated_at !== entry.generated;
        if (entry.observed) sampled = Date.parse(times?.[section]) >= entry.observed;
        else if (section && times) sampled = !!times[section] && times[section] !== entry.baseline;
        const fresh = sampled && snapshot?.overview?.available && !snapshot.read_failed;
        entry.attempt++;
        if (fresh || entry.attempt >= mutationRefreshDelays.length) refresh.pending.delete(section);
        else entry.due = Date.now() + mutationRefreshDelays[entry.attempt];
      }
    }
  } finally {
    if (mutationRefresh === refresh) mutationRefresh = undefined;
  }
}

export async function loadNodeResources(refreshAfterPending = false) {
  if (!platformAdmin || !nodeRoute) return;
  const version = accountEpoch;
  const id = nodeRoute.id;
  if (pendingNodeRead?.id === id && pendingNodeRead.version === version) {
    if (refreshAfterPending) pendingNodeRead.refresh = true;
    return pendingNodeRead.finished;
  }
  const requestId = ++nodeRequest;
  const nameRevision = nodeNameRevision;
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  const pending = {id, version, finished};
  pendingNodeRead = pending;
  const status = element('resource-status');
  const capabilities = element('node-capabilities');
  if (nodeSnapshot?.agent !== id) capabilities.hidden = true;
  if (!nodeSnapshot) status.textContent = '正在读取节点资源…';
  try {
    const result = await requestNodeResources('/api/v1/nodes/' + enc(id) + '/resources',nodeSnapshotETag(),
      AbortSignal.timeout(12000),() => version === accountEpoch);
    if (version !== accountEpoch || requestId !== nodeRequest || nodeRoute?.id !== id) return;
    const data = result.unchanged ? nodeSnapshot : result.data;
    if (result.unchanged) data.last_contact = result.lastContact;
    else data.etag = result.etag;
    const view = data.overview;
    capabilities.hidden = !data.capabilities?.length;
    capabilities.querySelector('p').textContent = (data.capabilities || []).join(', ');
    if (nameRevision === nodeNameRevision && (nodeDisplayNames.get(id) || '') !== (data.display_name || '')) {
      rememberNodeDisplayName(id,data.display_name);
      renderNodeHeading();
      renderSidebarNode();
      renderNodeDirectory();
    }
    const node = element('resource-node').selectedOptions[0];
    if (node && data.generation) node.dataset.generation = data.generation;
    if (node && id !== 'local' && node.dataset.agentVersion !== (data.version || '')) {
      node.dataset.agentVersion = data.version || '';
      renderNodeHeading();
      renderSidebarNode();
    }
    const section = nodeRoute.category === 'compose' ? 'containers' : nodeRoute.category;
    const sectionTimes = view?.section_times;
    const sampled = sectionTimes?.[section];
    const sectionMissing = sectionTimes && ['containers','images','networks','volumes'].includes(section) && !sampled;
    const stale = data.stale || sectionMissing || Date.now() - Date.parse(sampled) > 120000;
    const staleSections = Object.entries(sectionTimes || {}).filter(([,time]) => Date.now() - Date.parse(time) > 120000)
      .map(([key]) => key).sort().join(',');
    const sectionsAged = staleSections !== (nodeSnapshot?.staleSections || '');
    data.staleSections = staleSections;
    status.textContent = view ? [
      (data.stale || (stale && !sectionMissing)) && '上次快照已过期',
      sectionMissing ? '此项尚无采集记录' : sampled ? '采集于 ' + dateTime(sampled) : data.updated_at && '上报于 ' + dateTime(data.updated_at),
      view.truncated && '清单已截断', view.warning, view.message, view.host?.warning
    ].filter(Boolean).join(' · ') : (data.message || '等待节点上报资源。');
    element('node-workspace').classList.toggle('node-stale', !!stale);
    if (result.unchanged) {
      if (sectionsAged) renderWorkspaceBody();
      else renderNodeRecovery(id,data);
      return;
    }
    const contactChanged = nodeSnapshot?.contact !== data.contact;
    const recoveryChanged = contactChanged || nodeSnapshot?.read_failed ||
      nodeSnapshot?.management_available !== data.management_available || nodeSnapshot?.message !== data.message;
    const snapshotChanged = !nodeSnapshot || recoveryChanged || sectionsAged || nodeSnapshot.stale !== data.stale ||
      !data.updated_at || nodeSnapshot.etag !== data.etag ||
      nodeSnapshot.updated_at !== data.updated_at || nodeSnapshot.generation !== data.generation ||
      nodeSnapshot.overview?.generated_at !== view?.generated_at;
    const overrideDropped = applyNodeResourceChanges(data,id);
    setNodeSnapshot(data);
    if (contactChanged) renderSidebarNode();
    if (snapshotChanged || overrideDropped) renderWorkspaceBody();
    else renderNodeRecovery(id,data);
  } catch (error) {
    if (version === accountEpoch && requestId === nodeRequest && nodeRoute?.id === id) {
      if (error.status === 403) {
        signedOut();
        history.replaceState({routeIndex:historyIndex},'',routeHref('console'));
        try { await boot(); } catch (accountError) { notice(accountError.message,'error'); }
        return;
      }
      status.textContent = (nodeSnapshot?.overview ? '读取失败，保留上次快照：' : '读取节点资源失败：') + error.message;
      element('node-workspace').classList.add('node-stale');
      if (!nodeSnapshot?.read_failed) {
        setNodeSnapshot({...nodeSnapshot,read_failed:true});
        renderWorkspaceBody();
      }
    }
  } finally {
    try {
      if (pendingNodeRead === pending) {
        pendingNodeRead = undefined;
        if (pending.refresh && accountEpoch === version && nodeRoute?.id === id) await loadNodeResources();
      }
    } finally {
      finish();
    }
  }
}

export function resourceGroups(view) {
  const groups = [];
  const host = view.host;
  if (host) groups.push(['系统与硬件', ['项目', '值'], [
    ['主机名', host.hostname], ['系统', host.os], ['内核', host.kernel],
    ['架构', host.architecture], ['CPU 型号', host.cpu_model], ['逻辑核数', host.cpu_count],
    ['硬件', [host.vendor, host.product].filter(Boolean).join(' · ')],
    ['CPU 使用率', percent(host.cpu_percent)], ['内存总量', formatBytes(host.memory_total_bytes)], ['可用内存', formatBytes(host.memory_available_bytes)],
    ['运行时间', host.uptime_seconds == null ? '—' : Math.floor(host.uptime_seconds / 60) + ' 分钟'],
    ['采集范围', {host:'宿主机', container:'容器可见范围', process:'进程可见范围'}[host.scope] || host.scope]
  ], 'host']);
  if (view.filesystems?.length) groups.push(['文件系统', ['挂载点', '设备', '类型', '总量', '已用', '可用'], view.filesystems.map(item =>
    [item.mountpoint, item.device, item.filesystem, formatBytes(item.total_bytes || null), formatBytes(item.total_bytes ? item.used_bytes : null), formatBytes(item.total_bytes ? item.avail_bytes : null)]), 'filesystems']);
  if (host?.interfaces?.length) groups.push(['主机网络接口', ['接口', '累计接收', '累计发送'], host.interfaces.map(item =>
    [item.name, formatBytes(item.rx_bytes), formatBytes(item.tx_bytes)]), 'host']);
  const engine = view.engine;
  if (engine) groups.push(['Docker 配置', ['项目', '值'], [
    ['名称', engine.name], ['版本', engine.version], ['API 版本', engine.api_version], ['数据目录', engine.root_dir],
    ['存储驱动', engine.storage_driver], ['日志驱动', engine.logging_driver],
    ['Cgroup', [engine.cgroup_driver, engine.cgroup_version].filter(Boolean).join(' · ')], ['默认运行时', engine.default_runtime]
  ], 'engine']);
  const usage = view.disk_usage;
  if (usage) groups.push(['Docker 磁盘占用', ['共享镜像层', '容器可写层', '卷', '构建缓存'], [
    [formatBytes(usage.layers), formatBytes(usage.containers), formatBytes(usage.volumes), formatBytes(usage.build_cache)]
  ], 'disk_usage']);
  return groups;
}

export function containerRow(item) {
  const stats = item.stats || {};
  const memory = stats.memory_limit_bytes > 0 ? bytePair(stats.memory_bytes,stats.memory_limit_bytes) : formatBytes(stats.memory_bytes);
  const ports = (item.ports || []).map(formatContainerPort);
  const mounts = (item.mounts || []).map(mount => `${mount.source || mount.type} → ${mount.destination}${mount.read_only ? '（只读）' : ''}`);
  const state = {running:'运行中', exited:'已停止', created:'已创建', restarting:'重启中', paused:'已暂停'}[item.state] || item.state;
  return [
    [item.name, item.id].filter(Boolean).join(' · '), item.image, [state, item.state === 'running' && item.health, item.status].filter(Boolean).join(' · '),
    [item.compose_project, item.compose_service].filter(Boolean).join(' / ') || '—', joined(ports),
    joined([...mounts, ...(item.networks || [])]),
    joined([item.restart_policy, item.nano_cpus ? `${item.nano_cpus / 1e9} 核` : '', item.memory_limit_bytes ? formatBytes(item.memory_limit_bytes) : '', item.pids_limit ? item.pids_limit + ' PID' : ''].filter(Boolean)), percent(stats.cpu_percent),
    memory, stats.pids ?? '—', bytePair(stats.rx_bytes, stats.tx_bytes),
    bytePair(stats.block_read_bytes, stats.block_write_bytes), formatBytes(item.writable_bytes), dateTime(stats.sampled_at)
  ];
}

function updateExecutionMode() {
  const fields = element('target-form').elements;
  const mode = fields.mode.value;
  show('existing-agent-fields', mode === 'existing');
  show('local-status', mode === 'local');
  fields.existing.required = mode === 'existing';
  fields.existing.disabled = mode !== 'existing';
}

async function loadAgents(more = false) {
  const revision = nodeDirectoryRevision;
  const version = accountEpoch;
  const page = await request('/api/v1/agents?after=' + enc(more ? cursors.agents || '' : ''));
  if (version !== accountEpoch || revision !== nodeDirectoryRevision) return;
  if (!more) { agents = []; element('existing-agent').replaceChildren(); }
  for (const agent of page.items) {
    agents.push(agent);
    option(element('existing-agent'), agent.id, agent.id);
  }
  cursors.agents = page.next;
  show('more-agents', !!page.next);
}

function showTargetForm(open) {
  show('onboarding', open);
  show('create-target', platformAdmin && !open);
  show('reload', !open);
  element('create-target').setAttribute('aria-expanded', String(open));
}

action('create-target', async () => {
  const open = element('onboarding').hidden;
  showTargetForm(open);
  if (!open) return;
  const fields = element('target-form').elements;
  fields.mode.value = localExecution ? 'local' : 'existing';
  if (!fields.project.value) fields.project.value = selected?.id || '';
  updateExecutionMode();
  fields.project.focus();
  if (fields.mode.value === 'existing') await loadAgents();
});
action('cancel-target', () => {
  element('target-form').reset();
  showTargetForm(false);
  element('create-target').focus();
});
action('execution-mode', async () => {
  updateExecutionMode();
  if (element('execution-mode').value === 'existing') await loadAgents();
}, 'change');
action('refresh-agents', () => loadAgents());
action('more-agents', () => loadAgents(true));
action('target-form', async () => {
  const version = accountEpoch;
  const fields = element('target-form').elements;
  const mode = fields.mode.value;
  const body = {project: fields.project.value, target: fields.target.value};
  if (mode === 'local') body.local = true;
  else {
    const agent = agents.find(agent => agent.id === fields.existing.value);
    if (!agent) throw new Error('请选择一个已有 Agent。');
    body.agent = agent.id; body.generation = agent.generation;
  }
  await request('/api/v1/targets', body);
  if (version !== accountEpoch) return;
  element('target-form').reset();
  showTargetForm(false);
  await loadProjects();
  while (version === accountEpoch && !projects.some(project => project.id === body.project) && cursors.projects) await loadProjects(true);
  if (version !== accountEpoch) return;
  element('project').value = body.project;
  await selectProject();
  notice(mode === 'local' ? '本机部署目标已创建，无需接入 Agent。' : '部署目标已创建。');
}, 'submit');

function resetAgentTokenPanel() {
  issuedAgentID = '';
  agentIssueAttempt = undefined;
  element('agent-token-value').value = '';
  element('agent-token-form').reset();
  show('agent-token-result', false);
  show('agent-token-form', true);
  show('agent-token-panel', false);
  element('add-remote').setAttribute('aria-expanded', 'false');
}

function closeAgentTokenPanel() {
  resetAgentTokenPanel();
  element('add-remote').focus();
}

action('add-remote', () => {
  show('agent-token-panel', true);
  element('add-remote').setAttribute('aria-expanded', 'true');
  if (issuedAgentID) element('agent-token-value').focus();
  else element('agent-token-form').elements.id.focus();
});
action('cancel-agent-token', closeAgentTokenPanel);
action('dismiss-agent-token', closeAgentTokenPanel);
action('agent-token-form', async () => {
  const version = accountEpoch;
  const id = element('agent-token-form').elements.id.value;
  if (id.toLowerCase() === 'local') throw new Error('local 是本机保留的节点标识，请为 Agent 选择其他标识。');
  if (agentIssueAttempt?.id !== id) {
    const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2,'0')).join('');
    agentIssueAttempt = {id,key};
  }
  const issued = await request('/api/v1/agents', {id}, agentIssueAttempt.key);
  if (version !== accountEpoch) return;
  agentIssueAttempt = undefined;
  issuedAgentID = issued.id;
  element('agent-token-value').value = issued.token;
  show('agent-token-form', false);
  show('agent-token-result', true);
  element('agent-token-value').focus();
  void loadNodeList();
}, 'submit');
action('copy-agent-token', async () => {
  if (!issuedAgentID) return;
  const field = element('agent-token-value');
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(field.value);
      notice('已复制 Token。');
      return;
    }
  } catch {}
  field.focus();
  field.select();
  notice('已选中 Token，请使用复制快捷键。');
});
action('download-credential', () => {
  if (issuedAgentID) download(issuedAgentID + '.credential', element('agent-token-value').value + '\n');
});
action('download-compose', () => {
  if (!issuedAgentID) return;
  const compose = `services:\n  moori-agent:\n    image: \${MOORI_AGENT_IMAGE:-ghcr.io/maxtanforge/moori-agent:0.5.0}\n    volumes:\n      - /var/run/docker.sock:/var/run/docker.sock\n      - moori-agent-data:/data\n      - /proc:/host/proc:ro\n      - /sys:/host/sys:ro\n      - /etc/os-release:/host/etc/os-release:ro\n      - /etc/hostname:/host/etc/hostname:ro\n    environment:\n      MOORI_ENDPOINT: "\${MOORI_ENDPOINT:?set Agent WebSocket endpoint}"\n      MOORI_AGENT_TOKEN: "\${MOORI_AGENT_TOKEN:-}"\n      MOORI_HOST_ROOT: /host\n    restart: unless-stopped\nvolumes:\n  moori-agent-data:\n`;
  download('compose.' + issuedAgentID + '.yml', compose);
});
window.addEventListener('beforeunload', event => {
  if (issuedAgentID || hasUnsavedComposeChanges()) { event.preventDefault(); event.returnValue = ''; }
});

action('setup-form', async () => {
  const fields = element('setup-form').elements;
  if (fields.password.value !== fields.confirmation.value) throw new Error('两次密码输入不一致。');
  try {
    await request('/api/v1/auth/setup', {username: fields.username.value, password: fields.password.value});
  } catch (error) {
    const status = await request('/api/v1/auth/setup');
    if (!status.required) { signedOut(); notice('初始化已完成，请使用管理员账号登录。'); return; }
    throw error;
  }
  element('setup-form').reset();
  await boot();
}, 'submit');

action('login-form', async () => {
  const fields = element('login-form').elements;
  await request('/api/v1/auth/login', {username: fields.username.value, password: fields.password.value});
  fields.password.value = '';
  await boot();
}, 'submit', loginFeedback);
function loginFeedback(message,tone) {
  notice(message,tone,element('login-feedback'));
}
action('logout', async () => {
  if (!confirmComposeLeave()) return;
  await request('/api/v1/auth/logout', {});
  signedOut();
});

function resetAccountForm() {
  element('password-form').reset();
  element('password-form').elements.username.value = element('workspace-username').textContent;
  element('account-feedback').textContent = '';
}

action('password-form', async () => {
  const fields = element('password-form').elements;
  if (fields.replacement.value !== fields.confirmation.value) throw new Error('两次新密码输入不一致。');
  const username = fields.username.value;
  await request('/api/v1/auth/account', {username, current: fields.current.value, replacement: fields.replacement.value});
  signedOut();
  element('login-form').elements.username.value = username;
  loginFeedback('账户已更新，请重新登录。');
}, 'submit', (message,tone) => {
  if (!element('login-panel').hidden) loginFeedback(message,tone);
  else if (currentRoute() === 'account') notice(message,tone,element('account-feedback'));
});
action('project', selectProject, 'change');
action('target', () => loadReleases(), 'change');
action('reload', () => loadProjects());
action('reload-container-detail', () => trackPageRead(() => loadNodeResources(true),element('reload-container-detail')));
action('reload-resources', () => trackPageRead(() => loadNodeResources(true),element('reload-resources')));
action('edit-node-display-name', () => showNodeDisplayNameEditor(element('node-display-name-form').hidden));
action('cancel-node-display-name', () => {
  showNodeDisplayNameEditor(false,true);
  element('node-display-name-status').textContent = '';
});
action('node-display-name-form', saveNodeDisplayName, 'submit');
action('more-resource-nodes', () => loadNodeList(true));
action('reload-node-directory', () => trackPageRead(() => loadNodeList(),element('reload-node-directory')));

action('save-as-template', () => selected && detail && templateEditor(null,{project:selected.id,deployment:detail.id}));
action('create-volume', () => createNodeResource('volume'));
action('pull-image', () => pullNodeImage(nodeById(activeNode().id)));
action('create-network', () => createNodeResource('network'));
element('resource-node').addEventListener('change', () => {
  if (nodeRoute) goToConsoleView(nodePath(element('resource-node').value, nodeRoute.category));
});
element('node-search').addEventListener('input', renderNodeDirectory);
element('node-contact-filter').addEventListener('change', renderNodeDirectory);
element('inventory-search').addEventListener('input',filterInventoryList);
element('container-search').addEventListener('input', renderWorkspaceBody);
element('container-state-filter').addEventListener('change', renderWorkspaceBody);
action('more-projects', () => loadProjects(true));
action('more-targets', () => loadTargets(true));
action('more-releases', () => loadReleases(true));
action('refresh-detail', () => detail && openDeployment(detail.id));
action('edit-deployment', () => detail && goToConsoleView(deploymentEditorPath(selected.id,detail.id,'edit')));
action('redeploy', () => detail && goToConsoleView(deploymentEditorPath(selected.id,detail.id,'redeploy')));
action('deploy-form', async () => {
  const version = epoch;
  const result = await submitDeployment(base() + '/deployments', {target: element('target').value, release: element('release').value});
  if (version !== epoch) return;
  await loadDeployments();
  await openDeployment(result.id);
  notice('部署申请已受理。');
}, 'submit');

action('action-form', async event => {
  if (!detail) return;
  const version = epoch;
  const id = detail.id;
  const name = event.submitter.value;
  const path = base() + '/deployments/' + enc(id) + '/' + name;
  const body = {note: element('action-form').elements.note.value};
  const result = name === 'rollback' ? await submitDeployment(path, body) : await request(path, body);
  if (version !== epoch) return;
  await openDeployment(result.id);
  await loadDeployments();
  notice(name === 'rollback' ? '已创建回滚部署。' : '取消请求已处理，执行结果请查看当前状态。');
}, 'submit');
action('member-form', async () => {
  const fields = element('member-form').elements;
  const version = epoch;
  await request(base() + '/members/' + enc(fields.username.value), {role: fields.role.value});
  if (version !== epoch) return;
  await loadProjects();
  notice('成员权限已更新。');
}, 'submit');
async function diagnostics(kind) {
  if (!detail) return;
  const version = epoch;
  const id = detail.id;
  const path = kind === 'logs' ? '/deployments/' + enc(id) + '/logs' : '/targets/' + enc(detail.snapshot.target) + '/health';
  const data = await request(base() + path);
  if (version !== epoch || detail?.id !== id) return;
  element('diagnostics').textContent = kind === 'logs' ? (data.text || '') + (data.truncated ? '\n（日志已截断）' : '') : JSON.stringify(data, null, 2);
  show('diagnostics', true);
}
action('logs-button', () => diagnostics('logs'));
action('health-button', () => diagnostics('health'));
function bootFailed(message) {
  element('boot-failure-text').textContent = message;
  show('boot-failure', true);
}
action('boot-retry', async () => {
  show('boot-failure', false);
  await boot();
});
// Before the panels are decided the page would otherwise stay blank; a failed
// boot needs its own retry entry rather than a transient notice alone.
boot().catch(error => {
  const message = error.message || '无法连接服务，请稍后重试。';
  if (element('login-panel').hidden && element('setup-panel').hidden) bootFailed(message);
  else if (!element('login-panel').hidden) {
    if (error.status !== 401) loginFeedback(message,'error');
  } else notice(message,'error');
});
