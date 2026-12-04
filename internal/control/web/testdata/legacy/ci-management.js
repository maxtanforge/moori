import {documentPreview,managementActions,tablePagination,statusPill,resourceTable,workspaceText,field,option,optionField,snapshotFacts,joined,dateTime,row,deploymentStates,workspaceLink,readTablePage,tablePageControls} from './ui-components.js';
import {registrySettingsPath,performOperation,managementDialog,ciTokensPath,ciSettingsPath,settingsRevision,managementButton,showInlineConfirmation,showSettingsList,settingsCreateButton,managementText,managedForm,registriesPath,nodeById,settingsTableEntry} from './management.js';
import {imageRegistryParts,imageRegistryScopes} from './image-management.js';
import {registryHost,containerImageHost} from './webhook-management.js';
import {directoryHealth,nodePath,workspaceNodeName} from './node-workspace.js';
import {element,request,enc,show} from './api.js';
import {goToConsoleView,currentRoute,selected,projects,localExecution,agents,base} from './app.js';

const tokensAPI = '/api/v1/ci/tokens';
const ciTargetsPath = '/api/v1/ci/targets';
let ciListRequest = 0;
let ciCredentialEpoch = 0;

export function clearCICredential() {
  ciCredentialEpoch++;
  const token = element('ci-token');
  if (token) token.value = '';
  const credential = element('ci-credential');
  if (credential) {
    delete credential.dataset.id;
    credential.replaceChildren();
  }
}

window.addEventListener('pagehide',clearCICredential);

// Dot-only identifiers are valid CI keys, but browsers normalize dot path segments.
function ciSegment(value) {
  return value === '.' || value === '..' ? '~' + value : enc(value);
}

function ciAppPath(project) {
  return ciSettingsPath + '/apps/' + ciSegment(project);
}

function ciEnvironmentPath(item) {
  return ciAppPath(item.project) + '/environments/' + ciSegment(item.target);
}

export function parseCISettingsRoute(path) {
  if (path === ciSettingsPath) return {view:'list'};
  if (!path?.startsWith(ciSettingsPath + '/')) return null;
  let parts;
  try {
    parts = path.slice(ciSettingsPath.length + 1).split('/').map(decodeURIComponent);
  } catch {
    return null;
  }
  if (parts.some(part => !part || part.includes('/'))) return null;
  const [section,app,action,id,mode] = parts;
  if (section === 'workflow' && parts.length === 1) return {view:'workflow'};
  if (section === 'new' && parts.length === 1) return {view:'create'};
  if (section === 'containers' && parts.length === 4 && /^\d+$/.test(action)) {
    return {view:'container',node:{id:app,generation:Number(action)},container:id};
  }
  if (section !== 'apps' || !app) return null;
  const key = value => value === '~.' || value === '~..' ? value.slice(1) : value;
  const project = key(app);
  if (parts.length === 2) return {view:'application',project};
  if (action === 'new' && parts.length === 3) return {view:'create',project};
  if (action === 'environments' && id && (parts.length === 4 || parts.length === 5 && mode === 'edit')) {
    return {view:mode || 'details',project,target:key(id)};
  }
  return null;
}

function goCI(path, replace = false, saved = '') {
  const state = {containerOrigin:history.state?.containerOrigin};
  if (saved) state.ciSaved = saved;
  goToConsoleView(path,{replace,state});
}

export function openContainerCISettings(node, container, image) {
  const path = [ciSettingsPath,'containers',enc(node.id),node.generation || 0,enc(container)].join('/');
  goToConsoleView(path,{fromContainer:true,state:{repository:containerImageHost(image)}});
}

export async function listCITargets() {
  clearCICredential();
  const route = parseCISettingsRoute(currentRoute());
  if (!route) return;
  if (route.view === 'workflow') return declarationInstructions();
  if (route.view === 'container') {
    await openOrCreateCITarget({...route,repository:history.state?.repository});
    return;
  }
  if (route.view === 'create') {
    editCITarget({project:route.project});
    return;
  }
  const revision = settingsRevision;
  const load = ++ciListRequest;
  const applications = new Map();
  let cursor = '';
  do {
    const page = await request(ciTargetsPath + (cursor ? '?after=' + enc(cursor) : ''));
    if (revision !== settingsRevision || load !== ciListRequest) return;
    for (const item of page.items || []) {
      if (!applications.has(item.project)) applications.set(item.project,[]);
      applications.get(item.project).push(item);
    }
    cursor = page.next || '';
  } while (cursor);
  if (route.project) {
    const targets = applications.get(route.project) || [];
    const target = targets.find(item => item.target === route.target);
    if (route.view === 'application' && targets.length) showCIApplication(route.project,targets);
    else if (target && route.view === 'edit' && target.declaration_source) goCI(ciEnvironmentPath(target),true);
    else if (target && route.view === 'edit') editBinding(target);
    else if (target) {
      const {ciSaved,...state} = history.state || {};
      if (ciSaved) history.replaceState(state,'');
      showCITarget(target,() => goCI(ciAppPath(target.project)),false,ciSaved,targets.length);
    } else {
      const back = targets.length ? ciAppPath(route.project) : ciSettingsPath;
      ciSettingsPage(route.target ? '找不到部署环境' : '找不到应用',() => goCI(back),
        managementText('该接入已删除或当前账户没有访问权限。'));
    }
    return;
  }
  const rows = [...applications].sort(([left],[right]) => left.localeCompare(right)).map(([project,targets]) => [
    project,targets.length + ' 个环境',joined([...new Set(targets.map(item => item.kind === 'compose' ? 'Compose' : '容器'))]),
    managementButton('查看部署环境',() => goCI(ciAppPath(project)))
  ]);
  showSettingsList('应用与流水线',managementActions(
    workspaceLink('console','部署记录','editor-link'),managementButton('从流水线部署',() => goCI(ciSettingsPath+'/workflow')),settingsCreateButton('接入应用',() => goCI(ciSettingsPath+'/new'))),
    ['应用','部署环境','部署方式','操作'],rows,'暂无应用。可从流水线发布第一个应用，也可以在这里绑定现有容器。');
}

async function declarationInstructions() {
  const status = workspaceText('p','','work-note');
  status.setAttribute('role','status');
  const kind = optionField('declare_kind','部署方式',[['container','独立容器'],['compose','Compose 项目']]);
  function sample() {
    const config = {project:'my-app',target:'my-app-production',node:'local',kind:kind.lastElementChild.value};
    if (config.kind === 'container') Object.assign(config,{container:'my-app',repository:'ghcr.io'});
    return JSON.stringify(config,null,2);
  }
  const config = ciCopyField('declare-config','deploy/moori.json',sample(),status,'pre');
  kind.lastElementChild.addEventListener('change',() => { config.querySelector('pre').textContent = sample(); });
  const step = ['- name: Deploy with Moori','  env:', '    MOORI_URL: ${{ secrets.MOORI_URL }}',
    '    MOORI_TOKEN: ${{ secrets.MOORI_TOKEN }}',
    '    MOORI_ENVIRONMENT_JSON: ${{ secrets.MOORI_ENVIRONMENT_JSON }}',
    '    MOORI_LABELS_JSON: ${{ secrets.MOORI_LABELS_JSON }}',
    '  run: sh deploy/moori-declare.sh'].join('\n');
  const script = workspaceText('div');
  ciSettingsPage('从流水线部署',() => goCI(ciSettingsPath),managementText('在流水线令牌中授权执行节点。将配置和脚本保存到应用仓库；首次发布后即可在这里查看环境与记录。'),
    managementText('node 填本机 local 或远程 Agent 标识，repository 填镜像仓库域名。推送镜像后设置 MOORI_IMAGE，值包含完整仓库路径和 sha256 摘要。'),
    kind,config,script,ciCopyField('declare-step','Actions 部署步骤',step,status,'pre'),
    managementText('Compose 默认读取 compose.yaml 并更新 web 服务，可用 MOORI_COMPOSE_FILE 和 MOORI_SERVICE 更改。多服务可设置 MOORI_IMAGES JSON 映射。Runner 需提供 curl、jq 和 sha256sum。'),status);
  try {
    const result = await fetch('/moori-declare.sh');
    if (!result.ok) throw Error(String(result.status));
    const content = await result.text();
    if (script.isConnected) script.append(ciCopyField('declare-script','deploy/moori-declare.sh',content,status,'pre'));
  } catch {
    if (script.isConnected) script.append(managementButton('重新读取部署脚本',declarationInstructions));
  }
}

function showCIApplication(project,targets) {
  const rows = targets.map(item => [item.target,item.kind === 'compose' ? 'Compose' : '容器',
    bindingNode(item),item.container || 'Compose 项目',
    managementActions(managementButton('配置接入',() => goCI(ciEnvironmentPath(item))),item.declaration_source ? workspaceLink(ciSettingsPath+'/workflow','从流水线部署','editor-link') : managementButton('编辑',() => goCI(ciEnvironmentPath(item)+'/edit')),managementButton('删除接入',() => deleteCIEnvironment(item,targets.length),true))]);
  ciSettingsPage('应用 · ' + project,() => goCI(ciSettingsPath),
    managementText('先选择部署环境，再配置接入凭证、复制部署步骤并查看发布记录。'),
    managementActions(settingsCreateButton('添加部署环境',() => goCI(ciAppPath(project)+'/new'))),
    resourceTable(['部署环境','部署方式','执行节点','部署对象','操作'],rows,true));
}

async function openOrCreateCITarget(draft) {
  if (!draft.node.generation) {
    editCITarget(draft);
    return;
  }
  const revision = settingsRevision;
  const status = workspaceText('p','正在读取容器流水线…','work-empty');
  status.setAttribute('role','status');
  ciSettingsPage('容器流水线',() => goCI(ciSettingsPath),status);
  const load = ciListRequest;
  const isCurrent = () => revision === settingsRevision && load === ciListRequest;
  const params = new URLSearchParams({node:draft.node.id,generation:draft.node.generation,container:draft.container});
  try {
    const target = await request('/api/v1/ci/container-target?' + params);
    if (isCurrent()) goCI(ciEnvironmentPath(target),true);
  } catch (error) {
    if (!isCurrent()) return;
    if (error.status === 404) {
      editCITarget(draft);
      return;
    }
    status.textContent = '读取容器流水线失败：' + error.message;
    status.after(managementActions(managementButton('重试',() => openOrCreateCITarget(draft))));
  }
}

function ciSettingsPage(title, back, ...content) {
  ciListRequest++;
  clearCICredential();
  const header = workspaceText('header','','work-panel-header');
  const heading = workspaceText('h2',title);
  heading.tabIndex = -1;
  header.append(heading,managementButton('返回',back));
  const panel = element('settings-list');
  panel.replaceChildren(header,...content);
  heading.focus();
}

function bindingNode(target) {
  const name = target.node ? workspaceNodeName(target.node) : '未分配节点';
  if (!target.assignment_mismatch) return name;
  const assigned = target.assigned_node ? workspaceNodeName(target.assigned_node) + '（第 ' + target.assigned_generation + ' 代）' : '未分配';
  return '容器绑定 ' + name + '（第 ' + target.generation + ' 代），实际派发 ' + assigned;
}

function bindingDecisionPanel(impact, submitLabel, submit, status) {
  const fields = [];
  const hooks = impact.hooks || [];
  const jobs = impact.uncertain || [];
  const choices = hooks.map(id => optionField('hook-'+id,'Webhook '+id,[['','选择处理方式'],['keep','保留在原容器'],['revoke','停用 Webhook']]));
  fields.push(...choices);
  if (jobs.length) {
    fields.push(managementText('请到原执行节点核对容器镜像和日志，逐项确认实际结果。'));
    for (const id of jobs) fields.push(field('job-'+id,'已核对任务 '+id,{type:'checkbox',required:true}));
    fields.push(field('note','现场核对结果',{required:true,maxLength:512},'textarea'));
  }
  const panel = managedForm(fields,submitLabel,async data => {
    const decision = {hooks:Object.fromEntries(hooks.map(id=>[id,data.get('hook-'+id)])),checked:jobs,note:(data.get('note') || '').trim()};
    if (jobs.length && !decision.note) throw new Error('请填写现场核对结果。');
    await submit(decision);
  },undefined,status);
  return panel;
}

function deleteCIEnvironment(target,environmentCount) {
  const revision = settingsRevision;
  const controls = workspaceText('div');
  const status = workspaceText('p','','user-settings-status');
  status.setAttribute('role','status');
  async function remove(decision) {
    try {
      await request(ciTargetsPath+'/'+enc(target.target),{before:target,decision},undefined,undefined,'DELETE');
    } catch (error) {
      if (error.code === 'target_busy' && controls.isConnected && !controls.querySelector('.deployment-runs')) controls.append(deploymentRunsPanel(ciTargetsPath+'/'+enc(target.target)+'/runs'));
      if (error.impact && controls.isConnected) controls.replaceChildren(bindingDecisionPanel(error.impact,'确认处理并删除接入',remove,status));
      throw error;
    }
    if (controls.isConnected && element('management-dialog').open) element('management-dialog').close();
    if (settingsRevision !== revision) return;
    const next = environmentCount > 1 ? ciAppPath(target.project) : ciSettingsPath;
    if (currentRoute() === next) await listCITargets();
    else goCI(next,true);
  }
  controls.append(managementActions(managementButton('取消',()=>element('management-dialog').close()),managementButton('确认删除接入',()=>remove(),true,status)));
  managementDialog('删除流水线接入 · '+target.project+' / '+target.target,
    managementText('永久删除此环境的版本、发布记录、模板、环境密钥配置和令牌授权。令牌本身、其他环境和节点上的 Docker 资源会保留。'),controls,status);
}

function editBinding(target) {
  editCITarget({...target,node:{id:target.node,generation:target.generation}},target);
}

function editCITarget(draft = {},before) {
  const revision = settingsRevision;
  const editor = workspaceText('div','','user-settings-editor');
  const status = workspaceText('p','','user-settings-status');
  status.setAttribute('role','status');
  const nodeField = field('node','执行节点',{required:true},'select');
  const node = nodeField.querySelector('select');
  option(node,'','选择节点');
  const generation = field('generation','节点代次',{type:'hidden'});
  generation.hidden = true;
  const generationInput = generation.querySelector('input');
  const repository = field('repository','允许的镜像仓库主机',{required:true,maxLength:253,placeholder:'registry.example.com:5000',value:registryHost(draft.repository?.split('/')[0])});
  const repositoryInput = repository.lastElementChild;
  const registryField = field('registry_id','共享仓库凭证（可选）',{disabled:true},'select');
  const registry = registryField.lastElementChild;
  const registryStatus = workspaceText('p','正在读取共享仓库凭证…','user-settings-status');
  registryStatus.setAttribute('role','status');
  const registries = [];
  option(registry,'','自动匹配共享仓库凭证');
  const key = {required:true,maxLength:128,pattern:'[A-Za-z0-9_.:\\-]+'};
  let saving = false;
  const kind = optionField('kind','部署方式',[['container','独立容器'],['compose','Compose']],draft.kind || 'container');
  const project = field('project','应用标识',{...key,value:draft.project || selected?.id || '',placeholder:'选择已有应用或输入新应用'});
  project.lastElementChild.setAttribute('list','ci-app-options');
  const applicationOptions = workspaceText('datalist');
  applicationOptions.id = 'ci-app-options';
  for (const item of projects) option(applicationOptions,item.id,item.id);
  const container = field('container','容器名称',{required:true,maxLength:128,pattern:'[A-Za-z0-9][A-Za-z0-9_.\\-]*',title:'以英文字母或数字开头，可包含点、下划线和短横线',value:draft.container || ''});
  const composeHint = managementText('Compose 定义随应用代码保存在 Git 中。流水线提交 YAML 和镜像摘要，由 Moori 创建受管项目；不会接管或覆盖节点上已有的外部 Compose 项目。');
  const environment = field('target','部署环境标识',{...key,value:before?.target || '',placeholder:'例如 my-app-production'});
  const choices = workspaceText('datalist');
  choices.id = 'ci-container-options';
  container.lastElementChild.setAttribute('list',choices.id);
  const inventoryStatus = managementText('');
  let inventory = [];
  let inventoryRead = 0;
  let registryReady = false;
  const records = workspaceText('div');
  const review = workspaceText('section','','resource-section');
  let confirmed = '';
  let decisionFor = '';
  let decision;
  const hostHint = managementText('可发布此主机和端口下的任意镜像，拉取凭证按实际镜像路径匹配。');
  const useImage = managementButton('采用当前镜像',() => {
    repositoryInput.value = containerImageHost(inventory.find(item => item.name === container.lastElementChild.value)?.image);
    updateImageChoice();
    setRegistryOptions();
  });
  function updateImageChoice() {
    const host = containerImageHost(inventory.find(item => item.name === container.lastElementChild.value)?.image);
    useImage.hidden = !host || kind.lastElementChild.value === 'compose';
    if (host) useImage.textContent = '采用当前镜像仓库主机 ' + host;
  }
  async function loadContainers() {
    const read = ++inventoryRead;
    inventory = [];
    choices.replaceChildren();
    updateImageChoice();
    inventoryStatus.textContent = '';
    if (!node.value || kind.lastElementChild.value === 'compose') return;
    inventoryStatus.textContent = '正在读取节点容器…';
    try {
      const data = await request('/api/v1/nodes/' + enc(node.value) + '/resources');
      if (read !== inventoryRead || !form.isConnected) return;
      inventory = data.overview?.containers || [];
      for (const item of inventory) option(choices,item.name,item.image || item.name);
      inventoryStatus.textContent = inventory.length ? '输入名称可搜索该节点的容器。' : '暂无容器快照，可手动填写名称。';
      updateImageChoice();
    } catch (error) {
      if (read === inventoryRead && form.isConnected) inventoryStatus.textContent = '读取容器失败，可手动填写名称。' + error.message;
    }
  }
  container.lastElementChild.addEventListener('input',updateImageChoice);
  if (before) {
    project.lastElementChild.readOnly = environment.lastElementChild.readOnly = true;
    kind.lastElementChild.disabled = true;
  }
  const form = managedForm([
    project,environment,applicationOptions,kind,nodeField,generation,container,choices,inventoryStatus,useImage,repository,hostHint,registryField,registryStatus,composeHint
  ],'保存部署环境',async data => {
    const body = Object.fromEntries([...data].map(([name,value]) => [name,value.trim()]));
    body.generation = Number(body.generation);
    if (before) body.kind = before.kind;
    if (!body.registry_id) delete body.registry_id;
    if (body.kind === 'container') {
      body.repository = registryHost(body.repository);
      if (!body.repository) throw new Error('请输入镜像仓库主机，可包含端口。');
    }
    const changes = before ? [['node','执行节点'],['generation','节点代次'],['container','容器'],['repository','镜像仓库主机']]
      .filter(([key]) => (before[key] || '') !== (body[key] || '')) : [];
    if (changes.length || before?.assignment_mismatch) {
      const key = JSON.stringify(body);
      if (confirmed !== key) {
        review.replaceChildren(workspaceText('h3','核对绑定变更'));
        if (before) {
          if ((before.registry_id || '') !== (body.registry_id || '')) changes.push(['registry_id','仓库凭证']);
          const value = (entry,k) => k === 'node' ? workspaceNodeName(entry.node) : k === 'registry_id' ? registries.find(i=>i.id===entry[k])?.name || entry[k] || '自动匹配' : String(entry[k] || '—');
          const rows = changes.map(([k,label]) => [label,value(before,k),value(body,k)]);
          if (before.assignment_mismatch) rows.push(['节点分配',bindingNode(before),workspaceNodeName(body.node)+'（第 '+body.generation+' 代）']);
          if (rows.length) review.append(resourceTable(['变更项','当前','保存后'],rows,true));
        }
        const confirm = managementButton('确认保存',() => {confirmed = key; form.requestSubmit();});
        review.append(managementText('已有授权令牌的后续发布将使用新绑定。'),
          managementActions(managementButton('继续编辑',() => {review.replaceChildren();submit.focus();}),confirm));
        confirm.focus();
        return;
      }
    }
    confirmed = '';
    review.replaceChildren();
    saving = true;
    try {
      const target = before ? await request(ciTargetsPath+'/'+enc(before.target),{before,next:body,decision:decisionFor===JSON.stringify(body) ? decision : undefined},undefined,undefined,'PUT') : await request(ciTargetsPath,body);
      if (revision === settingsRevision && editorRevision === ciListRequest && form.isConnected) goCI(ciEnvironmentPath(target),true,before ? "绑定已保存，下次发布生效。" : "");
    } catch (error) {
      if (!before && form.isConnected) {
        if (error.environment) records.replaceChildren(workspaceLink(ciEnvironmentPath(error.environment),'打开已有部署环境','workspace-link'));
        if (error.code === 'node_changed') reload.hidden = false;
      }
      if (before && error.impact && form.isConnected) {
        records.replaceChildren(bindingDecisionPanel(error.impact,'确认处理并保存',choice=>{
          decision = choice;
          confirmed = decisionFor = JSON.stringify(body);
          form.requestSubmit();
        },status));
        records.querySelector('select,input,button')?.focus();
      }
      if (before && error.code === 'conflict') records.replaceChildren(managementButton('重新读取环境',() => goCI(ciAppPath(before.project))));
      if (before && error.code === "target_busy") records.replaceChildren(deploymentRunsPanel(ciTargetsPath+"/"+enc(before.target)+"/runs"));
      throw error;
    } finally {
      saving = false;
    }
  },() => !!generationInput.value && (!before || before.kind === 'compose' || registryReady),status);
  form.id = 'ci-target-form';
  const submit = form.querySelector('button[type="submit"]');
  const setGeneration = () => {
    generationInput.value = node.selectedOptions[0]?.dataset.generation || '';
    submit.disabled = saving || !generationInput.value || !!before && before.kind !== "compose" && !registryReady;
  };
  const addNode = item => {
    const contact = directoryHealth.get(item.id)?.contact;
    option(node,item.id,(item.label || workspaceNodeName(item.id)) + (contact === 'online' ? ' · 在线' : contact === 'offline' ? ' · 离线' : ''));
    node.lastElementChild.dataset.generation = item.generation;
  };
  if (before && draft.node?.generation) {
    addNode(draft.node);
    node.value = draft.node.id;
  }
  node.addEventListener('change',() => {container.lastElementChild.value = '';setGeneration();void loadContainers();});
  kind.lastElementChild.addEventListener('change',() => {setKind();void loadContainers();});
  repositoryInput.addEventListener('input',() => {updateImageChoice();setRegistryOptions();});
  function setKind() {
    const compose = kind.lastElementChild.value === 'compose';
    for (const wrapper of [container,repository,registryField,registryStatus]) {
      wrapper.hidden = compose || wrapper === registryStatus && !registryStatus.textContent;
      wrapper.querySelectorAll('input,select').forEach(input => { input.disabled = compose; });
    }
    inventoryStatus.hidden = compose;
    updateImageChoice();
    hostHint.hidden = compose;
    composeHint.hidden = !compose;
    if (!compose) setRegistryOptions();
  }
  setKind();
  setGeneration();
  const reload = managementButton('重新读取节点',loadNodes,false,status);
  reload.hidden = true;
  form.addEventListener('input',() => {confirmed = decisionFor = '';review.replaceChildren();records.replaceChildren();});
  if (before?.assignment_mismatch) editor.append(managementText(bindingNode(before)+'。请选择最终执行节点并保存。'));
  editor.append(form,review,status,reload,records);
  ciSettingsPage(before ? '编辑部署环境 · '+before.target : '接入应用 · 部署环境',() => goCI(before ? ciEnvironmentPath(before) : draft.project ? ciAppPath(draft.project) : ciSettingsPath),editor);
  const editorRevision = ciListRequest;
  void loadNodes();
  void loadRegistryOptions();

  async function loadRegistryOptions() {
    const snapshot = new Map();
    try {
      let after = '';
      do {
        const page = await request(registriesPath + (after ? '?after=' + enc(after) : ''));
        if (revision !== settingsRevision || !form.isConnected) return;
        for (const item of page.items || []) if (item.enabled) snapshot.set(item.id,item);
        after = page.next || '';
      } while (after);
      registries.splice(0,registries.length,...snapshot.values());
      registryStatus.textContent = '';
      registryStatus.hidden = true;
      registryReady = true;
      setRegistryOptions();
      if (before?.registry_id && repositoryInput.value === registryHost(before.repository.split('/')[0])) {
        if (![...registry.options].some(item => item.value === before.registry_id)) option(registry,before.registry_id,'原凭证不可用 · '+before.registry_id);
        registry.value = before.registry_id;
        registry.disabled = false;
      }
      setGeneration();
    } catch (error) {
      if (revision !== settingsRevision || !form.isConnected) return;
      registryStatus.replaceChildren(workspaceText('span','读取共享仓库凭证失败：' + error.message),
        managementButton('重试',() => void loadRegistryOptions()));
      registryStatus.hidden = false;
    }
  }

  function setRegistryOptions() {
    const selectedID = registry.value;
    const host = registryHost(repositoryInput.value);
    registry.options.length = 1;
    for (const item of registries) {
      if (host === item.host) option(registry,item.id,[item.name,item.repository_prefix].filter(Boolean).join(' · '));
    }
    if ([...registry.options].some(item => item.value === selectedID)) registry.value = selectedID;
    registry.options[0].textContent = '发布时按镜像路径自动匹配';
    registry.disabled = registry.options.length === 1 || kind.lastElementChild.value === 'compose';
  }

  async function loadNodes() {
    const nodes = new Map();
    if (localExecution) nodes.set('local',nodeById('local'));
    try {
      let after = '';
      do {
        const page = await request('/api/v1/agents' + (after ? '?after=' + enc(after) : ''));
        if (revision !== settingsRevision || !form.isConnected) return;
        for (const agent of page.items || []) {
          if (agent.id !== 'local' && agent.generation > 0) {
            nodes.set(agent.id,{id:agent.id,label:agent.display_name,generation:agent.generation});
          }
        }
        after = page.next || '';
      } while (after);
      const selection = node.value || draft.node?.id || '';
      node.options.length = 1;
      for (const item of nodes.values()) addNode(item);
      node.value = nodes.has(selection) ? selection : '';
      setGeneration();
      void loadContainers();
      status.textContent = nodes.size ? '' : '暂无可绑定的节点。';
      reload.hidden = nodes.size > 0;
    } catch (error) {
      if (revision !== settingsRevision || !form.isConnected) return;
      status.textContent = '读取节点失败：' + error.message;
      reload.hidden = false;
    }
  }
}

export function listCITokens() {
  clearCICredential();
  const body = workspaceText('section');
  const tokens = workspaceText('div');
  body.append(tokens);
  const header = workspaceText('header','','work-panel-header settings-table-heading');
  header.append(workspaceText('h2','流水线令牌'),settingsCreateButton('签发令牌',()=>showCITarget(null,listCITokens,true)));
  element('settings-list').replaceChildren(header,body);
  void tokenList(tokens).load();
}

async function verifyCIBinding(target) {
  const revision = settingsRevision;
  const load = ciListRequest;
  const items = [];
  let cursor = '';
  do {
    const page = await request(registriesPath+(cursor ? '?after='+enc(cursor) : ''));
    if (revision !== settingsRevision || load !== ciListRequest) return;
    items.push(...(page.items || []));
    cursor = page.next;
  } while (cursor);
  const host = registryHost(target.repository.split('/')[0]);
  const candidates = items.filter(item => item.enabled && item.host === host && (!target.registry_id || item.id === target.registry_id));
  if (!candidates.length) {
    managementDialog('验证仓库访问',managementText('没有匹配的已启用仓库。请先登记仓库，再验证访问。'),managementButton('镜像仓库',() => {element('management-dialog').close();goToConsoleView(registrySettingsPath);}));
    return;
  }
  managementDialog('验证仓库访问',managementText(workspaceNodeName(target.node)+' · '+host),
    managedForm([field('image','要验证的完整镜像引用',{required:true,placeholder:host+'/team/app:latest'})],'验证',data => {
      const image = data.get('image').trim();
      const parts = imageRegistryParts(image);
      if (!image.includes('/') || registryHost(image.split('/')[0]) !== host || parts?.host !== host) {
        throw new Error('请输入含仓库主机和镜像路径的完整引用。');
      }
      const [first,second] = imageRegistryScopes(candidates,parts);
      if (!first) throw new Error('该镜像路径没有匹配的凭证。');
      if (second && (first.repository_prefix || '') === (second.repository_prefix || '')) throw new Error('此镜像路径匹配多组凭证，请在部署环境中指定一组凭证。');
      return performOperation({id:target.node,generation:target.generation},{action:'registry.verify',registry_id:first.id,image});
    }));
}

function ciDetailSection(title, ...content) {
  const section = workspaceText('section','','ci-detail-section');
  section.append(workspaceText('h3',title),...content);
  return section;
}

function showCITarget(target, back, tokensOnly = false, saved = '', environmentCount = 0) {
  const path = ciTargetsPath + '/' + enc(target?.target || '');
  const body = workspaceText('div','','user-settings-editor');
  const status = workspaceText('p','','user-settings-status');
  status.setAttribute('role','status');
  const credentials = workspaceText('div');
  const tokens = workspaceText('div');
  const runs = tokensOnly ? null : deploymentRunsPanel(path + '/runs');
  credentials.id = 'ci-credential';
  if (runs) runs.id = 'ci-runs';
  const compose = target?.kind === 'compose';
  if (target?.declaration_source && !tokensOnly) {
    body.classList.add('ci-environment-detail');
    const facts = snapshotFacts([
      ['应用',target.project],['部署环境',target.target],['部署方式',compose ? 'Compose' : '独立容器'],
      ['声明来源',target.declaration_source],['环境修订',target.revision],['执行节点',bindingNode(target)],
      ...(!compose ? [['容器',target.container],['允许的镜像仓库主机',target.repository]] : [])
    ]);
    const actions = managementActions(workspaceLink(ciSettingsPath+'/workflow','从流水线部署','editor-link'),
      managementButton('删除接入',()=>deleteCIEnvironment(target,environmentCount),true));
    const historyPanel = ciDeploymentHistory(target,runs);
    body.append(actions,ciDetailSection('应用与部署环境',facts),ciDetailSection('流水线令牌',
      workspaceLink(ciTokensPath,'管理节点授权','editor-link'),tokens),historyPanel,status);
    ciSettingsPage(target.project+' / '+target.target,back,body);
    void tokenList(tokens,target).load();
    return;
  }
  const additionalTargets = tokensOnly ? ciTokenGrantPicker() : null;
  const duration = optionField('ttl_hours','有效期',[
    ['24','1 天'],['168','7 天'],['720','30 天'],['2160','90 天'],
    ['8760','1 年'],['17520','2 年'],['26280','3 年（1095 天）'],['custom','自定义小时数']
  ],'24');
  const hours = field('custom_hours','有效小时数（1 至 26280）',{type:'number',min:1,max:26280,step:1,required:true,disabled:true});
  hours.hidden = true;
  duration.lastElementChild.addEventListener('change',() => {
    hours.hidden = duration.lastElementChild.value !== 'custom';
    hours.lastElementChild.disabled = hours.hidden;
  });
  const tokenFields = [field('id','令牌 ID',{required:true,maxLength:128,autocomplete:'off'}),duration,hours];
  if (compose) {
    const publish = field('allow_publish','允许流水线提交此环境的 Compose 版本',{type:'checkbox',checked:true});
    publish.classList.add('check');
    tokenFields.push(publish);
  }
  const nodeGrants = tokensOnly ? ciNodeGrants() : null;
  if (nodeGrants) tokenFields.push(nodeGrants.panel);
  if (additionalTargets) tokenFields.push(additionalTargets.details);
  const tokenForm = managedForm(tokenFields,'签发令牌',async data => {
    clearCICredential();
    const version = ciCredentialEpoch;
    const page = currentRoute();
    const input = {id:data.get('id').trim(),ttl_hours:Number(data.get('custom_hours') ?? data.get('ttl_hours'))};
    const grants = additionalTargets?.selectedGrants() || [];
    if (target) grants.unshift({instance_id:target.instance_id,project:target.project,target:target.target,allow_publish:data.has('allow_publish')});
    input.grants = grants;
    if (nodeGrants) input.node_grants = nodeGrants.selected();
    const result = await request(tokensAPI,input);
    if (!body.isConnected || version !== ciCredentialEpoch || currentRoute() !== page) return;
    credentials.dataset.id = result.id;
    credentials.append(managementText('令牌只在签发后显示一次。请保存到 CI 平台的 Secret 中。'),
      ciCopyField('ci-token','MOORI_TOKEN',result.token,status));
    element('ci-token').focus();
    await listing.load();
  },undefined,status);
  tokenForm.id = 'ci-token-form';
  const listing = tokenList(tokens,target);
  const issue = workspaceText('details');
  issue.append(workspaceText('summary','签发新令牌'),tokenForm,credentials);
  if (tokensOnly) body.append(tokenForm,credentials,tokens,status);
  else {
    body.classList.add('ci-environment-detail');
    const actions = managementActions(
      managementButton('编辑部署环境',() => goCI(ciEnvironmentPath(target)+'/edit')),
      managementButton('删除接入',() => deleteCIEnvironment(target,environmentCount),true)
    );
    if (!compose) actions.append(managementButton('验证仓库访问',() => verifyCIBinding(target),false,status));
    const facts = snapshotFacts([
      ['应用',target.project],['部署环境',target.target],['部署方式',compose ? 'Compose' : '独立容器'],
      ['执行节点',bindingNode(target)],
      ...(!compose ? [['容器',target.container],['允许的镜像仓库主机',registryHost(target.repository.split('/')[0])],['仓库凭证',target.registry_id || '自动匹配']] : [])
    ]);
    const tokenActions = managementActions(
      managementButton('授权已有令牌',() => authorizeExistingToken(target,listing.load)),
      workspaceLink(ciTokensPath,'管理全部令牌','editor-link')
    );
    const history = ciDeploymentHistory(target,runs);
    body.append(actions,ciDetailSection('应用与部署环境',facts),
      ciDetailSection('接入凭证',tokenActions,tokens,issue),
      ciDetailSection('流水线部署步骤',ciIntegrationPanel(target,status)),history,status);
  }
  if (saved) {const notice = managementText(saved);notice.setAttribute("role","status");body.prepend(notice);}
  ciSettingsPage(tokensOnly ? '签发流水线令牌' : target.project + ' / ' + target.target,back,body);
  void listing.load();
}

function ciDeploymentHistory(target,runs) {
  if (target.kind === 'compose') return ciDetailSection('本环境发布记录',runs);
  const status = workspaceText('p','','user-settings-status');
  status.setAttribute('role','status');
  const open = managementButton('当前容器日志',async () => {
    status.textContent = '';
    const origin = currentRoute();
    const snapshot = await request('/api/v1/nodes/' + enc(target.node) + '/resources');
    if (!open.isConnected || currentRoute() !== origin) return;
    if (snapshot.generation !== target.generation || snapshot.stale || !snapshot.overview?.available) {
      throw new Error('当前节点资源尚未就绪，请在节点上刷新资源后重试。');
    }
    const container = snapshot.overview.containers?.find(item => item.name === target.container && !item.compose_project);
    if (!/^[a-f0-9]{64}$/.test(container?.full_id || '')) {
      throw new Error('当前节点未报告此部署环境的容器，请刷新资源后重试。');
    }
    goToConsoleView(nodePath(target.node,'containers',container.full_id,'logs'),{state:{logOrigin:origin}});
  },false,status);
  return ciDetailSection('本环境发布记录',managementActions(open),status,runs,containerRunDetails(target));
}

function containerRunDetails(target) {
  const details = workspaceText('details');
  details.append(workspaceText('summary','当前容器操作记录'));
  details.addEventListener('toggle',()=>{
    if (details.open && details.childElementCount===1) {
      details.append(deploymentRunsPanel('/api/v1/nodes/'+enc(target.node)+'/container-deployment-runs/'+enc(target.container)+'?generation='+target.generation));
    }
  });
  return details;
}

async function authorizeExistingToken(target,reload) {
  const panel=workspaceText('div');
  const status=workspaceText('p','正在读取可用令牌…');
  status.setAttribute('role','status');
  managementDialog('授权已有令牌 · '+target.target,panel,status);
  const options=[];
  let after='';
  try {
    do {
      const page=await request(tokensAPI+(after?'?after='+enc(after):''));
      if (!panel.isConnected || !element('management-dialog').open) return;
      for (const token of page.items || []) {
        if (!token.revoked && Date.parse(token.expires_at)>Date.now() && !token.grants.some(g=>g.target===target.target) && !(token.node_grants || []).some(g=>g.node===target.node && g.generation===target.generation)) options.push([token.id,token.id]);
      }
      after=page.next;
    } while (after);
  } catch (error) {
    status.textContent='读取令牌失败：'+error.message;
    panel.append(managementButton('重试',()=>authorizeExistingToken(target,reload)));
    return;
  }
  if (!options.length) {status.textContent='没有可新增授权的有效令牌。可以从环境详情签发新令牌。';return;}
  const fields=[optionField('id','令牌',[['','选择令牌'],...options])];
  if (target.kind==='compose') fields.push(field('publish','允许发布 Compose 版本',{type:'checkbox'}));
  status.textContent='';
  panel.append(managedForm(fields,'确认授权',async data=>{
    await request(tokensAPI+'/'+enc(data.get('id'))+'/grants/'+enc(target.target),{instance_id:target.instance_id,project:target.project,target:target.target,allow_publish:data.has('publish')},undefined,undefined,'PUT');
    if (panel.isConnected && element('management-dialog').open) element('management-dialog').close();
    await reload();
  },undefined,status));
}

function ciNodeGrants(token, reload) {
  const panel = workspaceText('section','','ci-detail-section');
  panel.append(workspaceText('h3','允许部署的节点'));
  const status = workspaceText('p','正在读取节点…');
  status.setAttribute('role','status');
  const items = workspaceText('div');
  panel.append(items,status);
  const choices = [];
  async function load() {
    const nodes = new Map();
    if (localExecution) nodes.set('local',{id:'local',generation:1});
    let next = '';
    do {
      const page = await request('/api/v1/agents' + (next ? '?after=' + enc(next) : ''));
      for (const agent of page.items || []) if (agent.generation>0 && !agent.revoked) nodes.set(agent.id,agent);
      next = page.next;
    } while (next);
    if (!panel.isConnected) return;
    // Include old generations explicitly so their grants can still be revoked.
    const entries = new Map([...nodes.values()].map(n=>[JSON.stringify([n.id,n.generation]),{node:n.id,generation:n.generation}]));
    const granted = new Set();
    for (const g of token?.node_grants || []) {
      const key=JSON.stringify([g.node,g.generation]);
      granted.add(key);
      entries.set(key,g);
    }
    items.replaceChildren();
    choices.length=0;
    for (const [key,g] of entries) {
      const current=nodes.get(g.node)?.generation===g.generation;
      const name=workspaceNodeName(g.node)+' · 第 '+g.generation+' 代'+(current?'':'（已失效）');
      const label=field('',name,{type:'checkbox',checked:granted.has(key)});
      label.classList.add('check');
      const input=label.lastElementChild;
      input.dataset.ciNode=g.node;
      if (token) input.addEventListener('change',async()=>{
        const enable=input.checked;
        input.disabled=true;
        try {
          await request(tokensAPI+'/'+enc(token.id)+'/node-grants/'+enc(g.node),g,undefined,undefined,enable?'PUT':'DELETE');
          if (!current && !enable) label.remove();
          await reload();
        } catch (error) {
          input.checked=!enable;
          status.textContent=error.message;
        } finally { input.disabled=false; }
      });
      choices.push({input,g});
      items.append(label);
    }
    status.textContent=entries.size ? (token?'勾选即授权，取消勾选立即撤销该节点的发布权限。':'勾选后，该令牌可由流水线在这些节点接入新应用。') : '暂无可授权节点。';
  }
  const retry=()=>load().catch(error=>{status.replaceChildren(managementText(error.message),managementButton('重新读取',retry));});
  queueMicrotask(retry);
  return {panel,selected:()=>choices.filter(c=>c.input.checked).map(c=>c.g)};
}

function manageCINodes(token,reload) {
  managementDialog('节点授权 · '+token.id,ciNodeGrants(token,reload).panel);
}

async function configureTokenGrants(token,reload) {
  const panel = workspaceText('div');
  const status = workspaceText('p','正在读取环境…');
  status.setAttribute('role','status');
  managementDialog('配置环境授权 · '+token.id,panel,status);
  const targets = new Map();
  let after = '';
  try {
    do {
      const page = await request(ciTargetsPath+(after ? '?after='+enc(after) : ''));
      if (!panel.isConnected || !element('management-dialog').open) return;
      for (const target of page.items || []) if (!target.declaration_source) targets.set(target.target,target);
      after = page.next;
    } while (after);
  } catch (error) {
    status.textContent='读取环境失败：'+error.message;
    panel.replaceChildren(managementButton('重试',()=>configureTokenGrants(token,reload)));
    return;
  }
  if (!targets.size) { status.textContent='暂无部署环境。接入应用后即可授权。'; return; }
  const selector = optionField('target','部署环境',[...targets.values()].map(t=>[t.target,t.project+' / '+t.target]));
  const permission = field('permission','环境权限',{},'select');
  const grants = new Map((token.grants || []).filter(g=>g.instance_id===targets.get(g.target)?.instance_id).map(g=>[g.target,g]));
  function selectTarget() {
    const t = targets.get(selector.lastElementChild.value);
    const select = permission.lastElementChild;
    select.replaceChildren();
    option(select,'none','无授权');
    option(select,'deploy','部署');
    if (t.kind==='compose') option(select,'publish','发布与部署');
    select.value = grants.has(t.target) ? (grants.get(t.target).allow_publish ? 'publish' : 'deploy') : 'none';
  }
  selectTarget();
  selector.lastElementChild.addEventListener('change',selectTarget);
  status.textContent='';
  const impact=managementText('移除授权会取消此令牌在该环境仍在排队的发布。');
  const showImpact=()=>{ impact.hidden=permission.lastElementChild.value!=='none' || !grants.has(selector.lastElementChild.value); };
  selector.lastElementChild.addEventListener('change',showImpact);
  permission.lastElementChild.addEventListener('change',showImpact);
  showImpact();
  panel.append(managedForm([selector,permission,impact],'保存环境授权',async data=>{
    const t=targets.get(data.get('target'));
    const grant={instance_id:t.instance_id,project:t.project,target:t.target,allow_publish:data.get('permission')==='publish'};
    const remove=data.get('permission')==='none';
    await request(tokensAPI+'/'+enc(token.id)+'/grants/'+enc(t.target),grant,undefined,undefined,remove?'DELETE':'PUT');
    if (!panel.isConnected) return;
    if (remove) grants.delete(t.target); else grants.set(t.target,grant);
    showImpact();
    status.textContent=t.target+' 的授权已保存。';
    await reload();
  },undefined,status));
}

function tokenList(tokens,target) {
  const pager = tablePagination();
  const url = target ? ciTargetsPath + '/' + enc(target.target) + '/tokens' : '/api/v1/ci/tokens';
  const errorStatus = workspaceText('div');
  errorStatus.setAttribute('role','status');
  let current = {cursor:'',history:[]};
  let controls = {page:1};
  let revision = 0;
  async function loadTokens(cursor = current.cursor,history = current.history) {
    const read = ++revision;
    const isCurrent = () => tokens.isConnected && read === revision;
    pager.update({...controls,busy:true});
    try {
      const result = await readTablePage(cursor,history,after => request(url +
        (after ? '?after=' + enc(after) : '')),isCurrent);
      if (!result) return;
      current = result;
      controls = tablePageControls(result,loadTokens);
      const rows = (result.page.items || []).map(item => {
        const grants = item.grants || [];
        const nodes = (item.node_grants || []).map(g => workspaceNodeName(g.node)).join("、");
        const scope = grants.map(grant => `${grant.project} / ${grant.target}（${grant.allow_publish ? '发布与部署' : '部署'}）`).join('、');
        const state = item.revoked ? '已撤销' : Date.parse(item.expires_at) <= Date.now() ? '已过期' : '有效';
        const tokenAction = (label,removeRecord = false) => {
          const trigger = managementButton(label,() => confirmTokenChange(item,trigger,removeRecord),true);
          return trigger;
        };
        let actions = '—';
        if (item.revoked) {
          if (!target) actions = tokenAction('删除令牌',true);
        } else if (target) {
          actions = !target.declaration_source && grants.some(g=>g.target===target.target) ?
            tokenAction('解除本环境授权') :
            managementButton('管理节点授权',() => manageCINodes(item,loadTokens));
        } else {
          actions = managementActions(managementButton('节点授权',() => manageCINodes(item,loadTokens)),
            managementButton('配置授权',() => configureTokenGrants(item,loadTokens)),
            tokenAction('撤销'));
        }
        return [item.id,dateTime(item.expires_at),[nodes,scope].filter(Boolean).join(' · ') || '未授权',state,actions];
      });
      tokens.replaceChildren(rows.length ? resourceTable(['令牌 ID','过期时间','授权范围','状态','操作'],rows,true) : managementText(target ? '此环境尚未授权任何令牌。' : '暂无流水线令牌。'));
      errorStatus.replaceChildren();
      tokens.append(pager.element,errorStatus);
    } catch (error) {
      if (isCurrent()) {
        const message = managementText('读取令牌失败：' + error.message);
        const retry = managementButton('重试',() => loadTokens(cursor,history));
        errorStatus.replaceChildren(message,retry);
        if (!tokens.contains(errorStatus)) tokens.replaceChildren(errorStatus);
      }
    } finally {
      if (isCurrent()) pager.update(controls);
    }
  }

  function confirmTokenChange(item,trigger,removeRecord) {
    let title = '撤销流水线令牌 · ' + item.id;
    let message = '此令牌将在所有授权目标上失效。';
    let label = '确认撤销';
    if (removeRecord) {
      title = '删除流水线令牌 · ' + item.id;
      message = '发布记录与审计会保留原令牌 ID。';
      label = '确认删除令牌';
    } else if (target) {
      title = '解除环境授权 · ' + item.id;
      message = '此令牌在 ' + target.target + ' 上尚在排队的发布将取消。';
      if ((item.node_grants || []).some(g => g.node === target.node && g.generation === target.generation)) {
        message += ' 当前节点授权仍允许此令牌部署到本环境。';
      }
      label = '确认解除授权';
    }
    showInlineConfirmation(tokens,tokens.firstChild,{
      id:'ci-revoke-confirmation',title,message,label,icon:removeRecord ? 'remove' : 'key',trigger,
      async submit() {
        const path = tokensAPI + '/' + enc(item.id);
        if (removeRecord) await request(path+'/record',undefined,undefined,undefined,'DELETE');
        else if (target) await request(path+'/grants/'+enc(target.target),{instance_id:target.instance_id,project:target.project,target:target.target},undefined,undefined,'DELETE');
        else await request(path,undefined,undefined,undefined,'DELETE');
        if (!tokens.isConnected) return;
        if (element('ci-credential')?.dataset.id === item.id) clearCICredential();
        await loadTokens();
        if (tokens.isConnected && document.activeElement === document.body) {
          tokens.tabIndex = -1;
          tokens.focus({preventScroll:true});
        }
      }
    });
  }

  return {load:loadTokens};
}

function runStatus(item) {
  const state = item.state;
  const tone = {succeeded:'good',failed:'bad',uncertain:'warn',needs_attention:'warn'}[state];
  const entry = workspaceText('div','','settings-entry');
  entry.append(statusPill(deploymentStates[state] || state,tone));
  if (item.error) entry.append(workspaceText('small',item.error));
  return entry;
}

function runSource(item,sources) {
  const label = sources[item.source] || '—';
  if (!item.run_url) return label;
  try {
    const url = new URL(item.run_url);
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return label;
    const link = workspaceText('a',label + (item.commit ? ' · ' + item.commit.slice(0,8) : ''));
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noreferrer';
    return link;
  } catch { return label; }
}

export function deploymentRunsPanel(endpoint, openDetails, title = '部署记录') {
  const panel = workspaceText('section','','resource-section deployment-runs');
  const status = workspaceText('p','','work-note');
  status.setAttribute('role','status');
  const heading = workspaceText('header','','work-panel-header');
  const scope = workspaceText('h2',title);
  const rows = workspaceText('div');
  const pager = tablePagination();
  const refresh = workspaceText('button','刷新记录');
  refresh.type = 'button';
  refresh.addEventListener('click',() => void load());
  heading.append(scope,refresh);
  panel.append(heading,status,rows,pager.element);

  let current = {cursor:'',history:[]};
  let controls = {page:1};
  let pending = false;
  const sources = {manual:'手动',ci:'流水线',webhook:'Webhook',rollback:'回滚'};

  async function load(cursor = current.cursor,history = current.history) {
    if (pending) return;
    pending = true;
    refresh.disabled = true;
    pager.update({...controls,busy:true});
    status.textContent = '正在读取部署记录…';
    try {
      const result = await readTablePage(cursor,history,after => {
        const query = new URLSearchParams({limit:'20',...(after && {after})});
        return request(endpoint + (endpoint.includes('?') ? '&' : '?') + query,undefined,undefined,AbortSignal.timeout(10000));
      },() => panel.isConnected);
      if (!result) return;
      const {page} = result;
      current = result;
      controls = tablePageControls(result,load);
      scope.textContent = page.project && page.target ? page.project + ' / ' + page.target : title;
      const data = (page.items || []).map(item => {
        const id = openDetails ? managementButton(item.id,() => openDetails(item.id,page),false,status) :
          settingsTableEntry(item.id,[item.node && workspaceNodeName(item.node),item.container].filter(Boolean).join(' / '));
        if (openDetails) id.classList.add('record-link');
        return [id,settingsTableEntry(item.release || item.image || '—',item.digest || ''),runSource(item,sources),
          runStatus(item),item.created_at?.startsWith('0001-') ? '—' : dateTime(item.created_at)];
      });
      rows.replaceChildren(data.length ? resourceTable(['记录 ID','版本 / 镜像','来源','结果','创建时间'],data,true) : managementText('暂无部署记录。'));
      status.textContent = '';
    } catch (error) {
      if (panel.isConnected) status.textContent = '读取部署记录失败：' + error.message;
    } finally {
      pending = false;
      refresh.disabled = false;
      pager.update(controls);
    }
  }

  queueMicrotask(() => { if (panel.isConnected) void load(); });
  return panel;
}

function ciIntegrationPanel(target,status) {
  const panel = workspaceText('section');
  const provider = optionField('ci_provider','流水线平台',[['gitea','Gitea Actions'],['github','GitHub Actions'],['shell','其他 CI（Shell）']]);
  const compose = target.kind === 'compose';
  const hint = managementText(compose ?
    '将 Compose 定义保存在应用仓库中，默认读取 compose.yaml。构建并推送后设置 MOORI_IMAGE 和 MOORI_SERVICE（默认 web）；多服务使用 MOORI_IMAGES JSON 映射。其余服务的镜像也必须固定到摘要。Moori 校验配置、记录版本并执行部署；回滚可重新提交原版本内容与摘要。' :
    `外部 CI 构建并推送镜像后，将实际推送的完整镜像引用写入 MOORI_IMAGE，例如 ${registryHost(target.repository.split('/')[0])}/team/app@sha256:<摘要>。用实际镜像路径和摘要替换示例。可用 MOORI_ENVIRONMENT_JSON 与 MOORI_LABELS_JSON 同步指定的环境变量和标签。回滚可重新提交旧摘要及对应配置。`);
  const instructions = managementText(`在 CI 中配置 MOORI_URL（可访问的 Moori 地址，例如 ${location.origin}）和 MOORI_TOKEN 两个 Secret。将生成的步骤放在镜像推送之后。Runner 需要 curl 和 jq；Moori 节点需具备镜像拉取权限。`);
  const snippet = ciCopyField('ci-gitea-setup','部署步骤',giteaDeployStep(target),status,'pre');
  const script = snippet.querySelector('pre');
  provider.lastElementChild.addEventListener('change',() => {
    const value = giteaDeployStep(target);
    script.textContent = provider.lastElementChild.value === 'shell' ?
      '# 设置 MOORI_URL、MOORI_TOKEN、MOORI_DELIVERY_KEY；构建后设置 MOORI_IMAGE 或 MOORI_IMAGES。\n' +
      value.split('  run: |\n')[1].split('\n').map(line => line.slice(4)).join('\n') : value;
  });
  panel.append(provider,hint,instructions,
    managementText('Actions 构建步骤通过 GITHUB_ENV 传递变量；其他 CI 使用环境变量，并为每次发布设置稳定的 MOORI_DELIVERY_KEY。重复请求保持原键，新版本或回滚使用新键。'),snippet);
  return panel;
}

function ciTokenGrantPicker() {
  const details = workspaceText('details');
  details.id = 'ci-token-grants';
  const list = workspaceText('div');
  const status = workspaceText('p');
  status.setAttribute('role','status');
  const more = managementButton('加载更多目标',loadPage,false,status);
  more.hidden = true;
  details.append(workspaceText('summary','设置环境授权（可选）'),
    managementText('可以先签发令牌，稍后在令牌管理中添加环境授权。'),list,status,more);
  const choices = [];
  let started = false;
  let after = '';
  details.addEventListener('toggle',() => {
    if (!details.open || started) return;
    started = true;
    void loadPage();
  });
  return {details,selectedGrants:() => choices.filter(choice => choice.include.checked).map(choice => ({
    instance_id:choice.target.instance_id,project:choice.target.project,target:choice.target.target,allow_publish:!!choice.publish?.checked
  }))};

  async function loadPage() {
    more.hidden = true;
    status.textContent = '正在读取部署目标…';
    try {
      const page = await request(ciTargetsPath + (after ? '?after=' + enc(after) : ''));
      if (!details.isConnected) return;
      for (const item of page.items || []) {
        if (item.declaration_source) continue;
        const type = item.kind === 'compose' ? 'Compose' : '容器';
        const node = item.node ? workspaceNodeName(item.node) : '未分配节点';
        const name = `${item.project} / ${item.target}`;
        const label = field('',`${name} · ${type} · ${node}`,{type:'checkbox'});
        label.classList.add('check');
        const include = label.lastElementChild;
        include.dataset.ciGrantTarget = item.target;
        list.append(label);
        let publish;
        if (item.kind === 'compose') {
          const permission = field('','允许发布镜像版本',{type:'checkbox',disabled:true});
          permission.classList.add('check');
          publish = permission.lastElementChild;
          publish.dataset.ciPublishTarget = item.target;
          publish.setAttribute('aria-label',`${name}，允许发布镜像版本`);
          include.addEventListener('change',() => {
            publish.disabled = !include.checked;
            if (publish.disabled) publish.checked = false;
          });
          list.append(permission);
        }
        choices.push({target:item,include,publish});
      }
      after = page.next || '';
      more.textContent = '加载更多目标';
      more.hidden = !after;
      status.textContent = choices.length || after ? '' : '暂无其他部署目标。';
    } catch (error) {
      if (!details.isConnected) return;
      status.textContent = '读取部署目标失败：' + error.message;
      more.textContent = '重试';
      more.hidden = false;
    }
  }
}

function ciCopyField(id,label,value,status,tag = 'input') {
  const multiline = tag === 'pre';
  const container = multiline ? documentPreview(label,workspaceText('pre',value)) :
    field('',label,{value,readOnly:true,autocomplete:'off'});
  const control = container.lastElementChild;
  control.id = id;
  if (multiline) control.tabIndex = -1;
  const copy = managementButton('复制 ' + label,async () => {
    try {
      await navigator.clipboard.writeText(multiline ? control.textContent : control.value);
      status.textContent = '已复制 ' + label + '。';
      return;
    } catch {}
    if (!control.isConnected) return;
    if (multiline) {
      container.open = true;
      control.focus();
      const range = document.createRange();
      range.selectNodeContents(control);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    } else {
      control.focus();
      control.select();
    }
    status.textContent = '已选中 ' + label + '，请使用复制快捷键。';
  },false,status);
  copy.id = 'copy-' + id;
  const row = workspaceText('div','','webhook-credential-row');
  row.append(container,copy);
  return row;
}

export function giteaDeployStep(target) {
  const compose = target.kind === 'compose';
  const publication = compose ? `
    file="\${MOORI_COMPOSE_FILE:-compose.yaml}"
    images="\${MOORI_IMAGES:-}"
    if [ -z "$images" ]; then
      : "\${MOORI_IMAGE:?Set the full pushed image reference with its digest}"
      images=$(jq -nc --arg service "\${MOORI_SERVICE:-web}" --arg image "$MOORI_IMAGE" '{($service):$image}')
    fi
    release="\${MOORI_RELEASE:-$key}"
    publication=$(jq -nc --arg project "$project" --arg target "$target" --arg id "$release" --rawfile compose "$file" --argjson images "$images" '{project:$project,target:$target,id:$id,compose:$compose,images:$images}')
    api -H 'Content-Type: application/json' --data "$publication" "$base/api/v1/releases" >/dev/null
    payload=$(jq -nc --arg project "$project" --arg target "$target" --arg release "$release" '{project:$project,target:$target,release:$release}')` : `
    : "\${MOORI_IMAGE:?Set the full pushed image reference with its digest}"
    payload=$(jq -nc --arg project "$project" --arg target "$target" --arg image "$MOORI_IMAGE" '
      {project:$project,target:$target,image:$image} |
      (def values: try (fromjson | if type == "object" then . else error("") end) catch error("Invalid Moori configuration JSON object");
      (if (env.MOORI_ENVIRONMENT_JSON // "") != "" then .environment = ((.environment // {}) + (env.MOORI_ENVIRONMENT_JSON | values)) else . end)
      | (if (env.MOORI_LABELS_JSON // "") != "" then .labels = ((.labels // {}) + (env.MOORI_LABELS_JSON | values)) else . end))')`;
  return `- name: Deploy with Moori
  env:
    MOORI_URL: \${{ secrets.MOORI_URL }}
    MOORI_TOKEN: \${{ secrets.MOORI_TOKEN }}${compose ? '' : `
    MOORI_ENVIRONMENT_JSON: \${{ secrets.MOORI_ENVIRONMENT_JSON }}
    MOORI_LABELS_JSON: \${{ secrets.MOORI_LABELS_JSON }}`}
  run: |
    set -eu
    : "\${MOORI_URL:?Set the MOORI_URL secret}" "\${MOORI_TOKEN:?Set the MOORI_TOKEN secret}"
    base="\${MOORI_URL%/}"
    url="$base/api/v1/${compose ? 'deployments' : 'container-deployments'}"
    api() {
      curl --fail-with-body --silent --show-error --max-time 30 -H "Authorization: Bearer $MOORI_TOKEN" "$@"
    }
    project="\${MOORI_PROJECT:-${target.project}}"
    target="\${MOORI_TARGET:-${target.target}}"
    key="\${MOORI_DELIVERY_KEY:-}"
    if [ -z "$key" ]; then
      : "\${GITHUB_RUN_ID:?Set MOORI_DELIVERY_KEY for this CI}"
      : "\${GITHUB_SERVER_URL:?}" "\${GITHUB_REPOSITORY:?}" "\${GITHUB_JOB:?}"
      checksum=$(printf '%s\\n' "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$GITHUB_RUN_ID" "$GITHUB_JOB" "$project" "$target" | sha256sum)
      key="ci-\${checksum%% *}"
    fi${publication}
    result=$(printf '%s' "$payload" | api -H 'Content-Type: application/json' -H "Idempotency-Key: $key" --data-binary @- "$url")
    id=$(printf '%s' "$result" | jq -er .id)
    deadline=$(($(date +%s) + 600))
    while [ "$(date +%s)" -lt "$deadline" ]; do
      result=$(api "$url/$id")
      state=$(printf '%s' "$result" | jq -er .state)
      printf '%s: %s\\n' "$id" "$state"
      case "$state" in
        succeeded) exit 0 ;;
        failed|uncertain|canceled|abandoned|needs_attention) printf '%s\\n' "$result" | jq -r '.error // .state' >&2; exit 1 ;;
      esac
      sleep 5
    done
    printf 'Timed out waiting for %s\\n' "$id" >&2
    exit 1`;
}
