import {managementActions,workspaceText,field,option,row,readTablePage,tablePageControls} from './ui-components.js';
import {webhookSettingsPath,webhookCreatePath,currentSettingsPath,settingsRevision,managementButton,settingsTableEntry,showSettingsList,settingsCreateButton,managementText,managedForm,registriesPath,loadSystemSettings} from './management.js';
import {workspaceNodeName} from './node-workspace.js';
import {splitStandaloneImage} from './container-maintenance.js';
import {element,request,enc} from './api.js';
import {platformAdmin,goToConsoleView,currentRoute,localExecution,agents} from './app.js';

const containerWebhooksPath = '/api/v1/container-webhooks';
let webhookListRequest = 0;
let createdCredential;

export function openContainerWebhookSettings(node, container, imageReference) {
  if (!platformAdmin || element('console').hidden) return;
  const webhookSource = {node,container,repository:containerImageHost(imageReference)};
  goToConsoleView(webhookCreatePath,{fromContainer:true,state:{webhookSource}});
}

export function registryHost(value) {
  const host = (value || '').trim().toLowerCase();
  if (['docker.io','index.docker.io','registry-1.docker.io'].includes(host)) return 'docker.io';
  if (host !== 'localhost' && !/[.:]/.test(host)) return '';
  const hostname = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[a-f0-9:]+\])(?::[0-9]+)?$/;
  return host.length <= 253 && hostname.test(host) ? host : '';
}

export function containerImageHost(reference) {
  if (!reference) return '';
  const [host,path] = splitStandaloneImage(reference);
  return path ? registryHost(host) : '';
}

export async function listContainerWebhooks(after = '', history = []) {
  if (currentSettingsPath !== webhookSettingsPath) return;
  if (createdCredential) {
    showContainerWebhookCredential(createdCredential);
    return;
  }
  const revision = settingsRevision;
  const load = ++webhookListRequest;
  const result = await readTablePage(after,history,cursor => request(containerWebhooksPath + (cursor ? '?after=' + enc(cursor) : '')),
    () => revision === settingsRevision && load === webhookListRequest);
  if (!result) return;
  const {page} = result;

  const reopenList = () => listContainerWebhooks(result.cursor,result.history);
  const rows = (page.items || []).map(hook => {
    const revoke = managementButton('撤销',() => confirmContainerWebhookRevocation(hook,revoke,reopenList),true);
    revoke.setAttribute('aria-label','撤销 · ' + hook.container + ' · ' + hook.id);
    return [
      settingsTableEntry(hook.container,hook.id),
      settingsTableEntry(workspaceNodeName(hook.node),hook.node + ' · 第 ' + hook.generation + ' 代'),
      settingsTableEntry(registryHost(hook.repository.split('/')[0]),hook.registry_id ? (hook.registry_name || '已指定共享仓库凭证') : '自动匹配共享仓库凭证'),
      hook.instance_id
        ? settingsTableEntry(hook.project + ' / ' + hook.target,(hook.environment_current ? '实例 ' : '绑定已失效 · 原实例 ') + hook.instance_id)
        : settingsTableEntry('未绑定','无环境卷授权'),
      revoke
    ];
  });
  showSettingsList('Webhook 管理',settingsCreateButton('新建 Webhook',() => goToConsoleView(webhookCreatePath)),
    ['容器','节点','允许的镜像仓库主机','卷授权环境','操作'],rows,'暂无容器发布 Webhook。',
    tablePageControls(result,listContainerWebhooks));
}

function confirmContainerWebhookRevocation(hook, trigger, reopenList) {
  const panel = element('settings-list');
  panel.querySelector('#webhook-revoke-confirmation')?.remove();
  const confirmation = workspaceText('section','','webhook-revoke-confirmation user-settings-editor');
  confirmation.id = 'webhook-revoke-confirmation';
  const title = workspaceText('h3','撤销 Webhook · ' + hook.container);
  title.id = 'webhook-revoke-title';
  confirmation.setAttribute('aria-labelledby',title.id);
  const status = workspaceText('p','','user-settings-status');
  status.setAttribute('role','status');
  const cancel = managementButton('取消',() => {
    confirmation.remove();
    trigger.focus();
  });
  const revoke = managementButton('确认撤销',async () => {
    status.textContent = '';
    cancel.disabled = true;
    try {
      await request(containerWebhooksPath + '/' + enc(hook.id),undefined,undefined,undefined,'DELETE');
      if (currentSettingsPath !== webhookSettingsPath || !trigger.isConnected) return;
      await reopenList();
    } finally {
      cancel.disabled = false;
    }
  },true,status);
  confirmation.append(title,managementText('撤销后，此 URL 和令牌将失效，尚在排队的发布将取消。已开始的发布可能继续运行。'),managementActions(cancel,revoke),status);
  const heading = panel.querySelector('.settings-table-heading');
  heading.after(confirmation);
  cancel.focus();
}

export function editContainerWebhook(draft = {}) {
  const editor = ++webhookListRequest;
  const revision = settingsRevision;
  const panel = element('settings-list');
  const bar = workspaceText('header','','work-panel-header');
  bar.append(workspaceText('h2','新建容器发布 Webhook'));
  if (element('settings-container-return').hidden) {
    bar.append(managementButton('返回 Webhook 列表',() => goToConsoleView(webhookSettingsPath)));
  }
  const body = workspaceText('div','','user-settings-editor webhook-settings-editor');
  const status = workspaceText('p','','user-settings-status');
  status.setAttribute('role','status');
  const nodeField = field('node','节点',{required:true},'select');
  const node = nodeField.querySelector('select');
  option(node,'','请选择节点');
  const nameInput = {autocomplete:'off',maxLength:128,pattern:'[A-Za-z0-9][A-Za-z0-9_.\\-]{0,127}'};
  const repository = field('repository','允许的镜像仓库主机',{required:true,autocomplete:'off',maxLength:253,placeholder:'registry.example.com:5000',value:registryHost(draft.repository?.split('/')[0])});
  repository.querySelector('input').setAttribute('aria-describedby','webhook-repository-hint');
  const repositoryHint = workspaceText('p','该主机和端口下的镜像均可发布。私有镜像的拉取凭证按实际镜像路径匹配。');
  repositoryHint.id = 'webhook-repository-hint';
  const privateScope = document.createElement('details');
  const registryField = field('registry_id','共享仓库凭证',{disabled:true},'select');
  const registryScope = registryField.querySelector('select');
  const registryStatus = workspaceText('p','','webhook-node-status');
  registryStatus.setAttribute('role','status');
  privateScope.append(workspaceText('summary','私有仓库凭证（可选）'),registryField,registryStatus);
  let registries;
  let readingRegistries = false;

  const containerField = field('container','容器名称',{...nameInput,required:true,value:draft.container || ''});
  const containerInput = containerField.querySelector('input');
  const environmentField = field('instance_id','卷授权环境',{disabled:true},'select');
  const environment = environmentField.querySelector('select');
  const environmentStatus = workspaceText('p','','webhook-node-status');
  environmentStatus.setAttribute('role','status');
  let candidate;
  let lookup = 0;
  resetEnvironment();

  let working = false;
  const canSubmit = () => !working && Number(node.selectedOptions[0]?.dataset.generation) > 0;
  const form = managedForm([nodeField,containerField,environmentField,environmentStatus,
    repository,repositoryHint,privateScope],'创建 Webhook',async (data,form) => {
    const binding = {
      node:data.get('node'),generation:Number(node.selectedOptions[0]?.dataset.generation),
      container:data.get('container').trim(),repository:registryHost(data.get('repository')),
      ...(data.get('registry_id') ? {registry_id:data.get('registry_id')} : {})
    };
    if (data.get('instance_id')) {
      if (candidate?.instance_id !== data.get('instance_id') || candidate.node !== binding.node ||
          candidate.generation !== binding.generation || candidate.container !== binding.container) {
        throw new Error('节点或容器已改变，请重新选择卷授权环境。');
      }
      Object.assign(binding,{instance_id:candidate.instance_id,project:candidate.project,target:candidate.target});
    }
    if (!binding.repository) throw new Error('请输入镜像仓库主机，可包含端口。');
    working = true;
    refresh.disabled = true;
    try {
      const credential = await request(containerWebhooksPath,binding);
      if (editor !== webhookListRequest || revision !== settingsRevision || !form.isConnected ||
          currentRoute() !== webhookCreatePath) return;
      // Display the one-time token during this navigation only. Reloading opens the list.
      createdCredential = credential;
      try {
        goToConsoleView(webhookSettingsPath,{replace:true,state:{containerOrigin:history.state?.containerOrigin}});
      } finally {
        createdCredential = undefined;
      }
    } finally {
      working = false;
      refresh.disabled = false;
    }
  },canSubmit,status);
  form.id = 'webhook-create-form';
  form.method = 'post';
  const submit = form.querySelector('button[type=submit]');
  submit.disabled = true;
  node.addEventListener('change',() => { submit.disabled = !canSubmit(); void loadEnvironment(); });
  containerInput.addEventListener('input',resetEnvironment);
  containerInput.addEventListener('change',loadEnvironment);
  repository.querySelector('input').addEventListener('input',updateRegistryScope);
  privateScope.addEventListener('toggle',() => {
    if (privateScope.open && !registries && !readingRegistries) void loadRegistries();
  });
  const nodeStatus = workspaceText('p','正在读取节点…','webhook-node-status');
  nodeStatus.setAttribute('role','status');
  const refresh = managementButton('重新读取节点',loadNodes,false,nodeStatus);
  refresh.hidden = true;
  body.append(nodeStatus,refresh,form,status);
  panel.replaceChildren(bar,body);
  node.focus();
  void loadNodes();

  async function loadNodes() {
    const selection = node.options.length > 1 ? node.value : draft.node;
    const options = new Map();
    if (localExecution) options.set('local',{generation:1,display_name:workspaceNodeName('local')});
    let after = '';
    let failed = false;
    try {
      do {
        const page = await request('/api/v1/agents' + (after ? '?after=' + enc(after) : ''));
        if (revision !== settingsRevision || !form.isConnected) return;
        if (localExecution && page.local_display_name) options.get('local').display_name = page.local_display_name;
        for (const agent of page.items || []) {
          if (agent.id !== 'local' && Number(agent.generation) > 0) options.set(agent.id,agent);
        }
        after = page.next || '';
      } while (after);
    } catch {
      failed = true;
      for (const item of element('resource-node').options) {
        if (item.value !== 'local' && Number(item.dataset.generation) > 0 && !options.has(item.value)) {
          options.set(item.value,{generation:item.dataset.generation,display_name:item.textContent});
        }
      }
    }
    if (revision !== settingsRevision || !form.isConnected) return;
    while (node.options.length > 1) node.remove(1);
    for (const [id,agent] of options) {
      option(node,id,agent.display_name && agent.display_name !== id && id !== 'local' ?
        agent.display_name + ' · ' + id : agent.display_name || id);
      node.lastElementChild.dataset.generation = agent.generation;
    }
    node.value = options.has(selection) ? selection : '';
    submit.disabled = !canSubmit();
    void loadEnvironment();
    refresh.hidden = !failed && options.size > 0;
    nodeStatus.textContent = failed ? (options.size ? '节点列表更新失败，已显示可用的节点记录。' : '无法读取节点。') :
      (options.size ? '' : '暂无可绑定的节点。');
    nodeStatus.hidden = !nodeStatus.textContent;
  }

  function resetEnvironment() {
    lookup++;
    candidate = undefined;
    environment.replaceChildren();
    option(environment,'','不绑定环境卷权限');
    environment.disabled = true;
    environmentStatus.textContent = '';
  }

  async function loadEnvironment() {
    resetEnvironment();
    const generation = Number(node.selectedOptions[0]?.dataset.generation);
    const container = containerInput.value.trim();
    if (!node.value || !generation || !container || !containerInput.validity.valid) return;
    const current = lookup;
    const params = new URLSearchParams({node:node.value,generation,container});
    try {
      const target = await request('/api/v1/ci/container-target?' + params);
      if (current !== lookup || !form.isConnected) return;
      if (target.assignment_mismatch || !target.instance_id) {
        environmentStatus.textContent = '部署环境与当前节点绑定不一致。';
        return;
      }
      candidate = target;
      option(environment,target.instance_id,target.project + ' / ' + target.target + ' · ' + target.instance_id);
      environment.disabled = false;
    } catch (error) {
      if (current === lookup && form.isConnected) environmentStatus.textContent = error.status === 404 ?
        '当前节点与容器尚未登记部署环境。' : '无法读取部署环境。请重新打开表单后再绑定卷权限。';
    }
  }

  async function loadRegistries() {
    readingRegistries = true;
    registryStatus.textContent = '正在读取共享仓库凭证…';
    try {
      const items = [];
      let after = '';
      do {
        const page = await request(registriesPath + (after ? '?after=' + enc(after) : ''));
        if (revision !== settingsRevision || !form.isConnected) return;
        items.push(...(page.items || []));
        after = page.next || '';
      } while (after);
      registries = items;
      updateRegistryScope();
    } catch {
      if (form.isConnected) registryStatus.textContent = '读取共享仓库凭证失败。重新展开可重试。';
    } finally {
      readingRegistries = false;
    }
  }

  function updateRegistryScope() {
    if (!registries) return;
    const previous = registryScope.value;
    const host = registryHost(repository.querySelector('input').value);
    registryScope.replaceChildren();
    option(registryScope,'','自动匹配共享仓库凭证');
    for (const registry of registries) {
      if (!registry.enabled || host !== registry.host) continue;
      option(registryScope,registry.id,[registry.name,registry.repository_prefix].filter(Boolean).join(' · '));
    }
    registryScope.disabled = registryScope.options.length < 2;
    if ([...registryScope.options].some(item => item.value === previous)) registryScope.value = previous;
    registryStatus.textContent = registryScope.disabled ? '没有匹配的共享仓库凭证。' : '';
  }
}

function showContainerWebhookCredential(credential) {
  const panel = element('settings-list');
  const returnToList = () => {
    const token = element('webhook-token');
    if (token) token.value = '';
    return loadSystemSettings();
  };
  const title = workspaceText('h2','Webhook 已创建');
  title.tabIndex = -1;
  const bar = workspaceText('header','','work-panel-header');
  bar.append(title,managementButton('返回 Webhook 列表',returnToList));
  const body = workspaceText('div','','user-settings-editor webhook-settings-editor');
  body.id = 'webhook-credential';
  const status = workspaceText('p');
  status.setAttribute('role','status');
  const url = new URL('/api/v1/webhooks/containers/' + enc(credential.id),location.origin).href;
  body.append(
    managementText('令牌仅在此显示一次。请复制并妥善保管。'),
    containerWebhookCopyField('url','URL',url,status),
    containerWebhookCopyField('token','令牌',credential.token,status),
    status
  );
  panel.replaceChildren(bar,body);
  title.focus();
}

function containerWebhookCopyField(key, label, value, status) {
  const fieldLabel = field('','Webhook ' + label,{id:'webhook-' + key,readOnly:true,autocomplete:'off'});
  const input = fieldLabel.querySelector('input');
  input.value = value;
  const copy = managementButton('复制 ' + label,async () => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(input.value);
        status.textContent = '已复制 ' + label + '。';
        return;
      }
    } catch {}
    if (!input.isConnected) return;
    input.focus();
    input.select();
    status.textContent = '已选中 ' + label + '，请使用复制快捷键。';
  },false,status);
  copy.id = 'copy-webhook-' + key;
  const row = workspaceText('div','','webhook-credential-row');
  row.append(fieldLabel,copy);
  return row;
}

window.addEventListener('pagehide',() => {
  webhookListRequest++;
  const token = element('webhook-token');
  if (!token) return;
  token.value = '';
  element('webhook-credential').replaceChildren(managementText('令牌仅在创建后显示一次。'));
});
