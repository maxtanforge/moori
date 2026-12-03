import {enc,request} from './api.js';
import {field,snapshotFacts,workspaceText,workspaceLink,dateTime} from './ui-components.js';
import {managedForm,managementButton} from './management.js';
import {accountEpoch,currentRoute,goToConsoleView} from './app.js';

const states = {waiting:'等待节点空闲',preparing:'准备升级',switching:'正在切换容器',verifying:'等待新版 Agent 确认',rolling_back:'正在回退',rolled_back:'已回退',committed:'已升级',failed:'升级失败',manual:'待人工恢复',canceled:'已取消',resolved:'已人工核实'};
const terminal = new Set(['rolled_back','committed','failed','canceled','resolved']);
const modes = {docker:'独立容器',compose:'受管 Compose','external-compose':'外部 Compose'};

export function parseUpgradeRoute(id,category,generation,key) {
  if (id === 'local' || !/^[1-9]\d{0,14}$/.test(generation)) return null;
  const preview = category === 'upgrade-preview';
  if (preview ? !/^[a-f0-9]{64}$/.test(key || '') : category !== 'upgrades' || !/^[a-z0-9]{1,128}$/.test(key || '')) return null;
  return {id,category:'operations',upgrade:key,upgradeGeneration:Number(generation),upgradePreview:preview};
}
function upgradePath(node,category,key) {
  return ['node',enc(node.id),category,node.generation,enc(key)].join('/');
}
function url(node,id = '',action = '') {
  const path = '/api/v1/nodes/' + enc(node.id) + '/upgrades' + (action ? '/' + enc(id) + (action==='resolve' ? '/resolve' : '') : '');
  return path + '?generation=' + node.generation + (id && !action ? '&id=' + enc(id) : '');
}
function capable(install,caps) {
  return ['docker','compose'].includes(install?.install_mode) && caps.includes('agent.identity/1') && caps.includes('agent.upgrade.'+install.install_mode+'/1');
}
function instructions(install) {
  if (install?.install_mode?.includes('compose')) return '在维护此节点的基础设施仓库更新 Agent 镜像到目标摘要，由独立执行器使用原 Compose 项目、定义文件和数据卷发布。随后核对节点重新连接时上报的版本。';
  return '在宿主机核对 Agent 的启动参数和数据卷，使用目标版本的固定镜像摘要更新容器，再确认原节点和凭证代次重新上线。';
}

export async function attachUpgradeEntry(panel,node,container,caps,actions) {
  if (node.id === 'local' || !node.generation) return;
  const account = accountEpoch;
  if (container && actions && caps.includes('agent.identity/1')) actions.inert = true;
  try {
    const {installation,task} = await request(url(node));
    if (!panel.isConnected || account !== accountEpoch) return;
    const known = installation?.container_id === container;
    if (container && !known && container !== task?.source_id && container !== task?.candidate) return;
    if (known && actions?.isConnected) {
      actions.replaceChildren(panel);
    }
    if (task && (!container || container===task.source_id || container===task.candidate)) panel.append(workspaceLink(upgradePath(node,'upgrades',task.id),terminal.has(task.state) ? '查看最近升级记录' : '查看升级进度','editor-link'));
    if (known && (!task || terminal.has(task.state))) panel.append(workspaceLink(upgradePath(node,'upgrade-preview',container),capable(installation,caps) ? '升级 Agent' : '查看升级方式','editor-link'));
    if (!container && !installation && !task) panel.append(workspaceText('p','Agent 尚未上报可验证的安装信息。请在宿主机核对安装方式并手动升级。','work-note'));
  } catch (error) {
    if (panel.isConnected && account === accountEpoch) {
      panel.append(workspaceText('p','无法核对 Agent 安装信息：'+error.message,'work-note'));
      if (container) {
        panel.append(managementButton('重新核对',async()=>{
          panel.replaceChildren();
          await attachUpgradeEntry(panel,node,container,caps,actions);
        }));
        return;
      }
    }
  } finally {
    if (actions && (!panel.isConnected || !panel.querySelector('button'))) actions.inert = false;
  }
}

export function renderAgentUpgrade(body,route,caps) {
  const path = currentRoute();
  const renderKey = route.upgradePreview ? path+'|'+caps.join(',') : path;
  if (body.firstElementChild?.dataset.upgradeRoute === renderKey) return;
  const node = {id:route.id,generation:route.upgradeGeneration};
  const account = accountEpoch;
  const page = workspaceText('section','');
  const header = workspaceText('header','','work-panel-header');
  const detail = workspaceText('div','','resource-detail-body');
  page.dataset.upgradeRoute = renderKey;
  const heading = workspaceText('h2',route.upgradePreview ? '升级 Agent' : 'Agent 升级记录');
  const back = workspaceLink('node/'+enc(node.id)+'/containers','返回节点容器列表','editor-link');
  const content = workspaceText('div','','upgrade-content');
  const status = workspaceText('p','正在读取升级记录…','work-note');
  status.setAttribute('role','status');
  header.append(heading,back);
  detail.append(content,status);
  page.append(header,detail);
  body.replaceChildren(page);
  const current = () => page.isConnected && path === currentRoute() && account === accountEpoch;
  let busy = false;
  let timer;
  let displayed = '';
  function schedule() {
    clearTimeout(timer);
    if (current()) timer = setTimeout(load,4000);
  }
  async function load() {
    if (!current() || busy) return;
    busy = true;
    try {
      const data = await request(url(node,route.upgradePreview ? '' : route.upgrade));
      if (!current()) return;
      const {installation,task} = data;
      if (route.upgradePreview) {
        if (!installation || installation.container_id!==route.upgrade) throw new Error('原 Agent 容器身份已变化，请返回节点重新核对。');
        displayPreview(installation,task);
      } else {
        if (!task) throw new Error('未找到此升级任务。');
        const age = Date.now()-Number(installation?.seen_ms);
        const fresh = Number.isFinite(age) && age>=0 && age<60000;
        const fingerprint = JSON.stringify([task,installation?.container_id,installation?.image_digest,installation?.version,fresh]);
        if (displayed!==fingerprint) {
          displayTask(installation,task,fresh);
          displayed=fingerprint;
        }
        if (!terminal.has(task.state)) schedule();
      }
      status.textContent='';
    } catch (error) {
      if (current()) {
        status.textContent='读取失败：'+error.message+' ';
        status.append(managementButton('重新连接',load,false,status));
        if (!route.upgradePreview) schedule();
      }
    } finally { busy=false; }
  }
  function displayPreview(install,task) {
    content.replaceChildren(snapshotFacts([['节点',node.id],['凭证代次',node.generation],['安装方式',modes[install.install_mode] || '其他'],['当前版本',install.version],['当前镜像',install.image_digest]]));
    if (task && !terminal.has(task.state)) {
      content.append(workspaceLink(upgradePath(node,'upgrades',task.id),'查看升级进度','editor-link'));
      return;
    }
    if (!capable(install,caps)) {
      content.append(workspaceText('p',instructions(install),'work-note'));
      if (install.install_mode==='external-compose' && install.workflow_url) {
        try {
          const workflow = new URL(install.workflow_url);
          if (['http:','https:'].includes(workflow.protocol) && workflow.hostname &&
              !workflow.username && !workflow.password && !workflow.search && !workflow.hash) {
            const link = workspaceText('a','查看升级流水线','editor-link');
            link.href = workflow.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            content.append(link);
          }
        } catch {}
      }
      return;
    }
    const form=managedForm([field('version','目标版本',{required:true,maxLength:100,placeholder:'0.5.0'}),field('image','目标镜像（同一仓库的 SHA-256 摘要）',{required:true,placeholder:install.image_digest.split('@')[0]+'@sha256:…'})],'确认升级',async data=>{
      const input = {source_id:install.container_id,version:data.get('version').trim(),image:data.get('image').trim()};
      if (!window.confirm('将 '+node.id+' 的 Agent 从 '+install.version+' 升级至 '+input.version+'？切换期间节点将短暂断开。')) return;
      let accepted;
      try { accepted = await request(url(node),input); }
      catch (error) {
        const recovered=await request(url(node));
        accepted=recovered.task;
        if (!accepted || accepted.source_id!==input.source_id || accepted.target_version!==input.version || accepted.target_image!==input.image || accepted.id===task?.id) throw error;
      }
      if (current()) goToConsoleView(upgradePath(node,'upgrades',accepted.id));
    },current,status);
    const submit = form.querySelector('[type=submit]');
    form.elements.version.addEventListener('input',()=>{
      submit.textContent = '确认升级' + (form.elements.version.value.trim() ? '至 '+form.elements.version.value.trim() : '');
    });
    content.append(form);
  }
  function displayTask(install,task,fresh) {
    const state = states[task.state] || task.state;
    content.replaceChildren(snapshotFacts([['节点',node.id],['任务 ID',task.id],['状态',state],['原版本',task.source_version],['目标版本',task.target_version],['目标镜像',task.target_image],['节点上报版本',install?.version || '未上报'],['上报容器 ID',install?.container_id || '未上报'],['上报镜像',install?.image_digest || '未上报'],['最近实例上报',install?.seen_ms ? dateTime(new Date(install.seen_ms)) : '未上报'],['最后更新',dateTime(new Date(task.updated_ms))]]));
    if (task.history?.length) {
      const stages = task.history.map((step,index) => {
        const next = task.history[index+1];
        const seconds = next && Math.max(0,Math.round((next.at_ms-step.at_ms)/1000));
        const duration = next ? ' · '+(seconds>=60 ? Math.floor(seconds/60)+' 分 '+seconds%60+' 秒' : seconds+' 秒') : '';
        return [states[step.state] || step.state,dateTime(new Date(step.at_ms))+duration];
      });
      content.append(workspaceText('h3','已确认的阶段'),snapshotFacts(stages));
    }
    if (task.reason) content.append(workspaceText('p',task.reason,'work-note'));
    if (task.state==='waiting') content.append(managementButton('取消升级',async()=>{
      try { await request(url(node,task.id,'cancel'),undefined,undefined,undefined,'DELETE'); }
      finally { await load(); }
    },true,status));
    if (task.state==='committed' && task.candidate===install?.container_id) content.append(workspaceLink('node/'+enc(node.id)+'/containers/'+enc(task.candidate),'查看新容器','editor-link'));
    if (task.state==='manual') {
      content.append(workspaceText('p',instructions(install),'work-note'));
      const recognized = install && ((install.version===task.source_version && install.image_digest===task.source_image) ||
        (install.version===task.target_version && install.image_digest===task.target_image));
      const stable = !install?.phase || ['manual','failed','rolled_back','committed'].includes(install.phase);
      if (fresh && recognized && stable && install.container_id && (!install.upgrade_id || install.upgrade_id===task.id)) content.append(managementButton('确认已核实的运行实例',async()=>{
        if (!window.confirm('已在宿主机确认容器 '+install.container_id+' 正在运行 '+install.version+'，并完成恢复检查？')) return;
        await request(url(node,task.id,'resolve'),{container_id:install.container_id,image:install.image_digest,version:install.version});
        await load();
      },false,status));
    }
  }
  void load();
}
