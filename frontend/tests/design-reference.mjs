// Every pair uses the same API fixture. Selectors identify the work area, including editor routes.
const id = '2'.padStart(64, '0');
const operation = '1'.padStart(32, '0');
const image = 'sha256:' + 'a'.repeat(64);
const network = 'b'.repeat(64);
const node = (key, title, path, text, nextPath = path) =>
  ({ key, title, original: '/node/local/' + path, solid: '/nodes/local/' + nextPath, text });
const settings = (key, title, from, to, text) =>
  ({ key, title, original: '/settings/' + from, solid: '/' + to, text });
export const references = [
  node('host','主机与 Docker','host','fixture-host'),
  node('images','镜像','images','registry.example/workers:1.0'),
  node('image','镜像详情','images/' + encodeURIComponent(image),'registry.example/workers:1.0'),
  node('networks','网络','networks','worker-net'),
  node('network','网络详情','networks/' + network,'worker-net'),
  node('volumes','数据卷','volumes','worker-cache'),
  node('volume','卷详情','volumes/worker-cache','worker-cache'),
  node('compose','Compose 项目','compose','fixture-app'),
  node('composedetail','Compose 详情','compose/fixture-app','fixture-app'),
  node('composecreate','创建 Compose','compose/new/create','Compose'),
  node('composeedit','编辑 Compose 源文件','compose/fixture-app/edit','fixture-app'),
  node('containercreate','创建容器','containers/new','镜像'),
  node('containeredit','编辑容器','containers/' + id + '/edit','镜像','containers/' + id + '/specs'),
  node('redeploy','重新部署容器','containers/' + id + '/redeploy','worker-2'),
  node('runs','容器部署记录','containers/' + id + '/deployments','release-0'),
  node('operations','节点操作记录','operations','worker-0'),
  node('operation','操作详情','operations/' + operation,operation),
  { key:'projects', title:'项目部署', original:'/console', solid:'/projects', text:'release-0' },
  { key:'account', title:'账户设置', original:'/account?reference=1', solid:'/account', text:'当前密码' },
  settings('registries','镜像仓库','registries','registries','registry-0'),
  settings('templates','Compose 模板','compose-templates','templates','template-0'),
  settings('pipelines','流水线接入','ci','pipelines','demo'),
  settings('tokens','流水线令牌','ci-tokens','pipelines/tokens','ci-token-0'),
  settings('webhooks','Webhook 管理','webhooks','webhooks','hook-worker-0'),
  settings('users','用户管理','users','users','operator-0'),
  settings('alerts','告警通知','alerts','alerts','CPU'),
  settings('audit','平台审计','audit','audit','audit-record-0'),
  settings('hooknew','新建 Webhook','webhooks/new','webhooks/new','Webhook'),
  settings('envnew','接入部署环境','ci/new','pipelines/new','节点'),
  settings('appenvironments','应用部署环境','ci/apps/demo','pipelines?project=demo','environment-0'),
  settings('envdetail','流水线 · 部署环境','ci/apps/demo/environments/environment-0','pipelines/environments/demo/environment-0','environment-0'),
  settings('envedit','调整目标绑定','ci/apps/demo/environments/environment-0/edit','pipelines/environments/demo/environment-0/edit','节点'),
  settings('templateversion','上传模板版本','compose-templates/' + operation + '/versions/new','templates/' + operation + '/versions/new','template-0'),
  settings('templatedeploy','从模板部署','compose-templates/' + operation + '/versions/1/deploy','templates/' + operation + '/versions/1/deploy','template-0'),
  { key:'upgrade', title:'Agent 镜像升级', original:'/node/build-01/upgrade-preview/1/' + id, solid:'/nodes/build-01/upgrades?generation=1&container=' + id, text:'0.6.1' },
  settings('workflow','流水线工作流','ci/workflow','pipelines/workflow','deploy/moori.json'),
  settings('templatenew','创建模板','compose-templates/new','templates/new','模板'),
];
export const interactionScreens = [
  ['batchconfirm','批量启动确认'], ['batchresult','批量操作逐项结果'], ['language','语言菜单'], ['english','英文设置页'], ['settingsmenu','手机设置分区'],
  ['pull','拉取镜像'], ['volumecreate','创建数据卷'], ['networkcreate','创建网络'],
  ['usercreate','创建用户'], ['manager','仓库管理'], ['remove','删除容器确认'],
  ['initial','初始化管理员'], ['login','登录'], ['terminal','容器终端 · 连接中断'],
];
export const primaryScreens = [['directory','运行环境'], ['overview','节点概览'], ['containers','容器列表'],
  ['detail','容器详情'], ['logs','容器日志'], ['monitor','节点监控'], ['instance','容器监控']];
