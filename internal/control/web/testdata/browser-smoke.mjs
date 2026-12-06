import {spawn} from 'node:child_process';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromiumExit, removeChromiumProfile} from './chromium-cleanup.mjs';

const [url, binary, profile, mode] = process.argv.slice(2);
const pageURL = new URL(url);
const sessionTest = mode === 'direct-http' || mode === 'proxy-https';
const hostArgs = sessionTest ?
  ['--no-proxy-server', '--host-resolver-rules=MAP moori-direct.test ' + pageURL.hostname] : [];
if (hostArgs.length) pageURL.hostname = 'moori-direct.test';
const child = spawn(binary, ['--headless', '--accept-lang=zh-CN', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-features=OptimizationGuideModelDownloading,OptimizationHints,OptimizationGuideOnDeviceModel',
  '--ignore-certificate-errors', '--remote-debugging-port=0', '--user-data-dir=' + profile, ...hostArgs, 'about:blank'],
  {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
const exited = chromiumExit(child);
let socket;
let serial = 0;
const pending = new Map();
function send(method, params = {}, sessionId) {
  const id = ++serial;
  return new Promise((resolve, reject) => {
    const deadline = new Error('Chromium did not answer ' + method);
    const timer = setTimeout(() => { pending.delete(id); reject(deadline); }, 15000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({id, method, params, sessionId}));
  });
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  const endpoint = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('browser startup timeout: ' + output.slice(-2000))), 25000);
    child.on('error', reject);
    child.stderr.on('data', chunk => {
      output += chunk;
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`browser exited ${code}: ${output}`)); });
  });
  socket = new WebSocket(endpoint);
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const call = pending.get(message.id);
    if (!call) return;
    pending.delete(message.id);
    if (message.error) call.reject(new Error(JSON.stringify(message.error)));
    else call.resolve(message.result);
  });
  await once(socket, 'open');
  const {targetId} = await send('Target.createTarget', {url:'about:blank'});
  const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
  await send('Page.navigate', {url:pageURL.href}, sessionId);
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, sessionId);
    if (response.exceptionDetails) throw new Error(JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  async function chooseLanguage(language) {
    await evaluate("document.querySelector('.language-menu summary').click()");
    const option = "document.querySelector('[data-locale=" + JSON.stringify(language) + "]')";
    await until(option + "?.getClientRects().length");
    await evaluate(option + ".click()");
    await until('document.documentElement.lang === ' + JSON.stringify(language));
  }
  const screenshot = async name => {
    const directory = process.env.MOORI_SCREENSHOTS;
    if (!directory) return;
    await mkdir(directory,{recursive:true});
    await evaluate('document.fonts.ready');
    const {data} = await send('Page.captureScreenshot',{format:'png'},sessionId);
    await writeFile(join(directory,name + '.png'),Buffer.from(data,'base64'));
  };
  const until = async (expression, attempts = 100) => {
    for (let i = 0; i < attempts; i++) {
      try {
        if (await evaluate(expression)) return;
      } catch (error) {
        // A read polling for the next document can overlap a committed navigation.
        if (!/Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id/.test(error.message)) throw error;
      }
      await delay(50);
    }
    throw new Error('timed out: ' + expression);
  };
  async function checkFirstColumn(selector) {
    const result = await evaluate(`(() => {
      const cells = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(el => el.getClientRects().length);
      const probe = document.createElement('span');
      document.body.append(probe);
      function color(token) {
        probe.style.color = 'var(--' + token + ')';
        return getComputedStyle(probe).color;
      }
      try {
        for (const cell of cells) {
          const style = getComputedStyle(cell);
          if (cell.matches('td,th') && (style.color !== color('ink') || style.backgroundColor !== 'rgba(0, 0, 0, 0)')) {
            return 'unexpected data cell color in ' + cell.tagName;
          }
          for (const link of cell.querySelectorAll('a.workspace-link,button.record-link')) {
            const tone = link.matches(':hover,:focus-visible') ? 'accent-hover' : 'accent';
            if (getComputedStyle(link).color !== color(tone)) return 'unexpected link color in ' + link.className;
          }
          for (const detail of cell.querySelectorAll('.settings-entry-detail')) {
            if (getComputedStyle(detail).color !== color('muted')) return 'unexpected secondary text color';
          }
        }
        return cells.length ? 'ok' : 'no visible rows';
      } finally {
        probe.remove();
      }
    })()`);
    assert.equal(result,'ok',selector + ': ' + result);
  }
  async function checkDocumentScroll(selector) {
    const control = 'document.querySelector(' + JSON.stringify(selector) + ')';
    const key = await evaluate(control + ".tagName === 'TEXTAREA' ? 'value' : 'textContent'");
    const content = control + '.' + key;
    const previous = await evaluate(content);
    const yaml = 'services:\n' + Array.from({length:60},(_,i) => '  app' + i + ':\n    image: nginx:alpine').join('\n');
    await evaluate(content + ' = ' + JSON.stringify(yaml));
    try {
      for (const [width,height] of [[1440,900],[1366,768],[390,844]]) {
        await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width===390},sessionId);
        const sizes = await evaluate(`(() => {
          const el = ${control}, page = document.scrollingElement;
          return [el.clientHeight, el.scrollHeight-el.clientHeight, page.scrollHeight-page.clientHeight, page.scrollWidth-page.clientWidth];
        })()`);
        assert.ok(sizes[0] > 0 && sizes[1] <= 1 && sizes[2] > 0 && sizes[3] <= 1,
          selector + ' at ' + width + 'x' + height + ' must show all lines with a single page scrollbar: ' + sizes);
      }
    } finally {
      await evaluate(content + ' = ' + JSON.stringify(previous));
      await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    }
  }

  async function checkOpenSelect(selector, name) {
    const control = 'document.querySelector(' + JSON.stringify(selector) + ')';
    if (!await evaluate("CSS.supports('appearance','base-select') && CSS.supports('selector(::picker(select))')")) return;
    await evaluate(control + '.focus()');
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',text:' ',windowsVirtualKeyCode:32},sessionId);
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32},sessionId);
    await until(control + '.matches(":open")');
    const selected = await evaluate(`(() => {
      const row = ${control}.querySelector('option:checked');
      const box = row.getBoundingClientRect();
      return {width:box.width,height:box.height,fits:box.left >= 0 && box.right <= innerWidth + 1,
        mark:getComputedStyle(row,'::checkmark').borderRightWidth};
    })()`);
    assert.ok(selected.fits && selected.width >= 100 && selected.height >= 34 && selected.mark === '2px',name + ': ' + JSON.stringify(selected));
    await screenshot(name);
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27},sessionId);
    await until('!' + control + '.matches(":open")');
  }
  const openView = view => evaluate("document.querySelector('#console-nav a[href=\"/" + view + "\"]').click()");
  if (mode === 'design-gallery') {
    await until("document.querySelectorAll('figure img').length === 2 && [...document.images].every(img=>img.complete && img.naturalWidth===1440)");
    const entry = 'document.querySelector(' + JSON.stringify('a.hotspot[href^="#overview/"]') + ')';
    await until(entry);
    await evaluate(entry + '.click()');
    await until("document.querySelector('#page').value === 'overview'");
    await evaluate("const select=document.querySelector('#device');select.value='mobile';select.dispatchEvent(new Event('change'))");
    await until("[...document.images].every(img=>img.complete && img.naturalWidth===390)");
    await evaluate("location.hash='language/mobile'");
    await until("document.querySelector('#compare').disabled && document.images.length === 1 && document.images[0].naturalWidth===390");
  } else if (mode === 'mock-console') {
    const { checkConsole } = await import('../../../../frontend/tests/console-scenarios.mjs');
    const links = await checkConsole({ evaluate, until, screenshot,
      escape: async () => {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, sessionId);
      },
      mouse: event => send('Input.dispatchMouseEvent', event, sessionId),
      touch: enabled => send('Emulation.setTouchEmulationEnabled', {enabled}, sessionId),
      navigate: path => send('Page.navigate', { url: new URL(path, pageURL).href }, sessionId),
      viewport: (width, height) => send('Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 1, mobile: width < 640 }, sessionId) });
    await writeFile(join(process.env.MOORI_SCREENSHOTS, 'links.json'), JSON.stringify(links));
  } else if (sessionTest) {
    await until("location.hostname === 'moori-direct.test' && document.readyState === 'complete'");
    assert.equal(await evaluate('window.isSecureContext'), mode === 'proxy-https');
    await until("!document.getElementById('setup-panel').hidden");
    await evaluate(`var f=document.getElementById('setup-form'); f.elements.username.value='admin'; f.elements.password.value='initial password'; f.elements.confirmation.value='initial password'; f.requestSubmit()`);
    await until("!document.getElementById('console').hidden && document.getElementById('workspace-username').textContent === 'admin'");
    assert.equal(await evaluate("document.getElementById('agent-endpoint').value === (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/agent/v1/tunnel'"), true);
    await evaluate("document.getElementById('logout').click()");
    await until("!document.getElementById('login-panel').hidden");
    await evaluate(`var f=document.getElementById('login-form'); f.elements.username.value='admin'; f.elements.password.value='initial password'; f.requestSubmit()`);
    await until("!document.getElementById('console').hidden && document.getElementById('workspace-username').textContent === 'admin'");
    const {cookies} = await send('Network.getCookies', {urls:[pageURL.href]}, sessionId);
    const expectedCookie = mode === 'proxy-https' ? '__Host-moori-session' : 'moori-session';
    const sessionCookie = cookies.find(cookie => cookie.name === expectedCookie);
    assert.ok(sessionCookie?.httpOnly);
    assert.equal(sessionCookie.secure, mode === 'proxy-https');
    assert.deepEqual(await evaluate(`(async () => {
      const path = '/api/v1/container-webhooks';
      const created = await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({node:'local',generation:1,container:'web',repository:'docker.io/library/nginx'})});
      const {id} = await created.json();
      const revoked = await fetch(path + '/' + encodeURIComponent(id),{method:'DELETE'});
      return [created.status,revoked.status];
    })()`),[201,204],'webhook revocation preserves the console session');
    const bindingUpdate = await evaluate(`(async () => {
      const {request} = await import('/api.js');
      const targets = '/api/v1/ci/targets';
      const before = await request(targets,{project:'app',target:'prod',node:'local',generation:1,
        container:'frontend',repository:'docker.io/library/nginx'});
      const saved = await request(targets + '/prod',{before,next:{...before,container:'frontend-next'}},undefined,undefined,'PUT');
      const list = await request(targets);
      return [saved.container,list.items.find(item => item.target === 'prod')?.container,document.getElementById('login-panel').hidden];
    })()`);
    assert.deepEqual(bindingUpdate,['frontend-next','frontend-next',true],'updating a CI environment preserves the login session');
    const tokenEdits = await evaluate(`(async () => {
      const {request} = await import('/api.js');
      const tokens = '/api/v1/ci/tokens';
      const env = await request('/api/v1/ci/targets',{project:'app',target:'compose',kind:'compose',node:'local',generation:1});
      const grant = {instance_id:env.instance_id,project:env.project,target:env.target};
      const issued = await request(tokens,{id:'release-ci',ttl_hours:24});
      const tokenPath = tokens + '/' + issued.id;
      const grantPath = tokenPath + '/grants/' + env.target;
      const readToken = async () => (await request(tokens)).items.find(item => item.id === issued.id);
      await request(grantPath,grant,undefined,undefined,'PUT');
      const added = await readToken();
      await request(grantPath,{...grant,allow_publish:true},undefined,undefined,'PUT');
      const edited = await readToken();
      await request(grantPath,grant,undefined,undefined,'DELETE');
      const removed = await readToken();
      await request(tokenPath,undefined,undefined,undefined,'DELETE');
      return [added.grants[0].target,added.grants[0].allow_publish,edited.grants[0].allow_publish,
        removed.grants.length,(await readToken()).revoked,(await request('/api/v1/auth/me')).username,document.getElementById('login-panel').hidden];
    })()`);
    const upgradeAccess = await evaluate(`(async()=>{
      const {attachUpgradeEntry,parseUpgradeRoute} = await import('/agent-upgrade.js');
      const panel = document.body.appendChild(document.createElement('section'));
      const host = {id:'edge',generation:3};
      const container = '7'.repeat(64);
      const fetchBefore = window.fetch;
      try {
        window.fetch = async () => new Response(JSON.stringify({installation:{container_id:container,install_mode:'docker',version:'0.3.0'},task:null}));
        await attachUpgradeEntry(panel,host,container,[]);
        const manual = panel.querySelector('a').textContent;
        panel.replaceChildren();
        await attachUpgradeEntry(panel,host,container,['agent.identity/1','agent.upgrade.docker/1']);
        const direct=panel.querySelector('a').pathname;
        panel.replaceChildren();
        await attachUpgradeEntry(panel,host,'6'.repeat(64),['agent.identity/1','agent.upgrade.docker/1']);
        return [manual,direct,panel.childElementCount,parseUpgradeRoute('edge','upgrades','3','task123').upgradeGeneration];
      } finally {window.fetch=fetchBefore;panel.remove();}
    })()`);
    const upgradeCancel = await evaluate(`(async()=>{
      const {renderAgentUpgrade} = await import('/agent-upgrade.js');
      const view=document.body.appendChild(document.createElement('section'));
      const saved=window.fetch;
      let state='waiting', cancelRequest;
      try {
        window.fetch=async (path,opt)=>{
          if(opt.method==='DELETE'){state='canceled';cancelRequest=path;return new Response(null,{status:204});}
          return new Response(JSON.stringify({installation:null,task:{id:'task123',state,source_version:'0.4.0',target_version:'0.5.0',updated_ms:Date.now()}}));
        };
        renderAgentUpgrade(view,{id:'edge',upgrade:'task123',upgradeGeneration:3},[]);
        for(let i=0;i<50 && !view.querySelector('button');i++) await new Promise(done=>setTimeout(done,10));
        view.querySelector('button').click();
        for(let i=0;i<50 && !view.textContent.includes('已取消');i++) await new Promise(done=>setTimeout(done,10));
        return [cancelRequest,view.textContent.includes('已取消'),!!view.querySelector('button')];
      }finally{window.fetch=saved;view.remove();}
    })()`);
    const upgradeRecovery = await evaluate(`(async()=>{
      const {renderAgentUpgrade} = await import('/agent-upgrade.js');
      const savedFetch = window.fetch, savedConfirm = window.confirm;
      const view = document.body.appendChild(document.createElement('section'));
      const image='registry.test/agent@sha256:'+'b'.repeat(64);
      const install={version:'0.4.0',image_digest:image,container_id:'a'.repeat(64),seen_ms:Date.now()-120000};
      const task={id:'recover',state:'manual',source_version:'0.4.0',source_image:image,target_version:'0.5.0',updated_ms:Date.now()};
      let sent;
      try {
        window.confirm=()=>true;
        window.fetch=async(path,options)=>{
          if (path.includes('/resolve?')) {sent=JSON.parse(options.body);task.state='resolved';return new Response(null,{status:204});}
          return new Response(JSON.stringify({installation:install,task}));
        };
        const route={id:'edge',upgrade:'recover',upgradeGeneration:1};
        renderAgentUpgrade(view,route,[]);
        for(let i=0;i<50 && !view.textContent.includes('待人工恢复');i++) await new Promise(done=>setTimeout(done,10));
        const stale=!!view.querySelector('button');
        install.seen_ms=Date.now();
        view.replaceChildren();
        renderAgentUpgrade(view,route,[]);
        for(let i=0;i<50 && !view.querySelector('button');i++) await new Promise(done=>setTimeout(done,10));
        view.querySelector('button').click();
        for(let i=0;i<50 && !view.textContent.includes('已人工核实');i++) await new Promise(done=>setTimeout(done,10));
        return [stale,sent?.container_id,view.textContent.includes('已人工核实')];
      } finally {window.fetch=savedFetch;window.confirm=savedConfirm;view.remove();}
    })()`);
    for (const width of [390,1440]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390},sessionId);
      const layout = await evaluate(`(async()=>{
        const {renderAgentUpgrade} = await import('/agent-upgrade.js');
        const view = document.body.appendChild(document.createElement('section'));
        view.className = 'work-panel';
        const saved = window.fetch;
        const container = '7'.repeat(64);
        const installation = {container_id:container,install_mode:'external-compose',image_digest:'registry.test/agent@sha256:'+container};
        try {
          window.fetch = async()=>new Response(JSON.stringify({installation}));
          renderAgentUpgrade(view,{id:'edge',upgrade:container,upgradeGeneration:1,upgradePreview:true},[]);
          for(let i=0;i<50 && !view.querySelector('dl');i++) await new Promise(done=>setTimeout(done,10));
          const box = view.getBoundingClientRect();
          const rect = selector => view.querySelector(selector).getBoundingClientRect();
          const note = [...view.querySelectorAll('p')].find(p=>p.textContent.includes('基础设施仓库')).getBoundingClientRect();
          return [rect('h2').left-box.left,rect('h2').top-box.top,rect('dt').left-box.left,
            box.right-rect('dd').right,box.bottom-note.bottom,view.scrollWidth-view.clientWidth];
        } finally {window.fetch=saved;view.remove();}
      })()`);
      assert.ok(layout.slice(0,5).every(gap=>gap>=8) && layout[5]<=1,
        'Agent upgrade card insets and overflow at '+width+'px: '+layout);
    }
    assert.deepEqual(upgradeRecovery,[false,'a'.repeat(64),true]);
    assert.deepEqual(upgradeCancel,['/api/v1/nodes/edge/upgrades/task123?generation=3',true,false]);
    assert.deepEqual(upgradeAccess,['查看升级方式','/node/edge/upgrade-preview/3/'+'7'.repeat(64),0,3]);
    await evaluate(`(async()=>{
      const {request} = await import('/api.js');
      await request('/api/v1/ci/tokens',{id:'node-grant-only',ttl_hours:1,node_grants:[{node:'local',generation:1}]});
      const {goToConsoleView} = await import('/app.js');
      goToConsoleView('settings/ci/apps/app/environments/compose');
    })()`);
    const grantRow = "[...document.querySelectorAll('#settings-list tr')].find(row=>row.textContent.includes('node-grant-only'))";
    await until(grantRow);
    assert.equal(await evaluate(grantRow+".textContent.includes('管理节点授权')"),true);
    assert.equal(await evaluate(grantRow+".textContent.includes('解除本环境授权')"),false);
    await evaluate(`(async()=>{
      const {goToConsoleView} = await import('/app.js');
      window.originalDeclaredFetch = window.fetch;
      window.fetch = async(path,options)=>{
        const response = await originalDeclaredFetch(path,options);
        if (String(path)==='/api/v1/ci/targets' && (!options?.method || options.method==='GET')) {
          const page=await response.json();
          for (const item of page.items || []) if (item.target==='compose') Object.assign(item,{declaration_source:'ci.example/app',revision:5});
          return Response.json(page);
        }
        return response;
      };
      goToConsoleView('settings/ci/apps/app/environments/compose/edit');
    })()`);
    await until("location.pathname.endsWith('/environments/compose') && document.querySelector('#settings-list').textContent.includes('ci.example/app')");
    assert.equal(await evaluate(`!!document.querySelector('#settings-list a[href="/settings/ci/workflow"]')`),true);
    assert.equal(await evaluate("document.querySelector('#settings-list').textContent.includes('编辑部署环境') || !!document.querySelector('#ci-token-form')"),false);
    await evaluate("window.fetch=window.originalDeclaredFetch; delete window.originalDeclaredFetch");
    await evaluate(`document.querySelector('#settings-list a[href="/settings/ci/workflow"]').click()`);
    await until("document.getElementById('declare-script')?.textContent.includes('MOORI_TOKEN')");
    const workflowConfig = await evaluate(`(async()=>{
      const kind=document.querySelector('[name=declare_kind]');
      const copy=[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='复制 deploy/moori.json');
      const original = Object.getOwnPropertyDescriptor(navigator,'clipboard');
      const results = [];
      try {
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>results.push(JSON.parse(text))}});
        for (const value of ['container','compose']) {
          kind.value=value;kind.dispatchEvent(new Event('change'));copy.click();
          await new Promise(done=>setTimeout(done,0));
        }
        const script=await (await fetch('/moori-declare.sh')).text();
        const step=document.getElementById('declare-step').textContent;
        return [results.map(x=>[x.kind,x.repository || '',x.container || '']),
          script===document.getElementById('declare-script').textContent,
          step.includes('secrets.MOORI_TOKEN') && step.includes('secrets.MOORI_URL')];
      } finally {
        if(original) Object.defineProperty(navigator,'clipboard',original);else delete navigator.clipboard;
      }
    })()`);
    assert.deepEqual(workflowConfig,[[['container','ghcr.io','my-app'],['compose','','']],true,true]);

    assert.deepEqual(tokenEdits,['compose',false,true,0,true,'admin',true],'token grant changes preserve the administrator session');
    await evaluate(`document.querySelector('#console-nav [data-view=settings]').click();
      document.querySelector('#settings-tabs a[href$=webhooks]').click()`);
    const newWebhook = "[...document.querySelectorAll('#settings-list button')].find(button=>button.textContent==='新建 Webhook')";
    await until(newWebhook);
    await evaluate(newWebhook + '.click()');
    await until("location.pathname === '/settings/webhooks/new' && document.getElementById('webhook-create-form')");
    await evaluate("document.documentElement.dataset.beforeHookReload='true'");
    await send('Page.reload',{},sessionId);
    await until("!document.documentElement.dataset.beforeHookReload && document.getElementById('webhook-create-form')");
    assert.equal(await evaluate("document.getElementById('settings-container-return').hidden"),true);
    await evaluate(`[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='返回 Webhook 列表').click()`);
    await until("location.pathname === '/settings/webhooks'");
    await until(newWebhook);
    await evaluate(newWebhook + '.click()');
    await until("document.querySelector('#webhook-create-form [name=node] option[value=local]')");
    await evaluate(`var hookForm=document.getElementById('webhook-create-form');
      hookForm.elements.node.value='local'; hookForm.elements.node.dispatchEvent(new Event('change'));
      hookForm.elements.container.value='frontend-next'; hookForm.elements.container.dispatchEvent(new Event('change'));
      hookForm.elements.repository.value='docker.io';`);
    await until("document.querySelector('#webhook-create-form [name=instance_id] option:nth-child(2)')?.textContent.includes('app / prod')");
    assert.equal(await evaluate("hookForm.elements.instance_id.value"),'','volume authority must be an explicit selection');
    await evaluate("hookForm.elements.instance_id.selectedIndex=1; hookForm.requestSubmit()");
    await until("document.getElementById('webhook-credential')");
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='返回 Webhook 列表').click()");
    await until("document.getElementById('settings-list').textContent.includes('app / prod')");
    const solidAvailable = await evaluate("fetch('/pipelines/tokens').then(r => !r.redirected && r.ok)");
    if (solidAvailable) {
      const before = await evaluate("location.origin");
      await send('Page.navigate', {url: before + '/pipelines/tokens'}, sessionId);
      await until("document.querySelector('main h1')?.textContent === '流水线令牌' && document.querySelector('tbody tr')");
      await evaluate(`document.querySelector('details').open=true;
        const sign=document.querySelector('input[name=id]').form;
        sign.elements.id.value='solid-deploy';
        sign.requestSubmit();`);
      await until("document.querySelector('main input[readonly]')?.value.startsWith('moori_ci_')");
      await until("[...document.querySelectorAll('tbody tr')].some(row => row.textContent.includes('solid-deploy') && row.querySelector('button:not([disabled])'))");
      await evaluate("[...document.querySelectorAll('tbody tr')].find(row=>row.textContent.includes('solid-deploy')).querySelector('button').click()");
      await until("document.querySelector('#grant-environment')?.options.length >= 2");
      await evaluate(`const form=document.querySelector('#grant-environment').form;
        const env=[...form.querySelector('#grant-environment').options].find(item=>item.textContent==='app / prod');
        form.querySelector('#grant-environment').value=env.value;
        form.querySelector('#grant-environment').dispatchEvent(new Event('change'));
        const permission=form.querySelectorAll('select')[1];
        permission.value='deploy';
        permission.dispatchEvent(new Event('change'));
        form.requestSubmit();`);
      await until("[...document.querySelectorAll('tbody tr')].some(row=>row.textContent.includes('solid-deploy') && row.textContent.includes('app / prod（部署）'))");
      assert.equal(await evaluate("fetch('/api/v1/auth/me').then(r => r.status)"),200);
      assert.equal(await evaluate(`(async () => {
        const token=document.querySelector('main input[readonly]').value;
        const submit=await fetch('/api/v1/container-deployments',{method:'POST',headers:{
          Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':'solid-browser'},
          body:JSON.stringify({project:'app',target:'prod',image:'docker.io/library/nginx@sha256:'+'b'.repeat(64)})});
        return submit.status;
      })()`),202);
      await evaluate("document.querySelector('nav a[href=\"/pipelines\"]').click()");
      await until('document.querySelector(' + JSON.stringify('main a[href$="?project=app"]') + ')');
      await evaluate("const filter=document.querySelector('main input[type=search]');filter.value='prod';filter.dispatchEvent(new Event('input',{bubbles:true}));");
      await until("[...document.querySelectorAll('tbody tr')].some(row=>row.textContent.includes('app / prod') && row.lastElementChild.textContent==='1')");
      await evaluate('document.querySelector(' + JSON.stringify('main a[href$="/app/prod"]') + ').click()');
      await until("document.querySelector('main h1')?.textContent === 'app / prod'");
      await evaluate('history.back()');
      await until("location.pathname === '/pipelines' && document.querySelector('main input[type=search]')?.value === 'prod'");
      await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await evaluate("history.back()");
      await until("location.pathname.endsWith('/tokens') && !!document.querySelector('main h1')");
      assert.equal(await evaluate("document.querySelector('main input[readonly]')"),null,'navigate away clears the issued token');
      await evaluate(`[...document.querySelectorAll('tbody tr')].find(row=>row.textContent.includes('solid-deploy'))
        .querySelector('button:last-child').click()`);
      await until("[...document.querySelectorAll('main button')].some(button=>button.textContent==='确认撤销')");
      await chooseLanguage('en');
      await until("document.querySelector('main h1')?.textContent === 'Pipeline tokens' && [...document.querySelectorAll('dialog[open] button')].some(b=>b.textContent==='Confirm revocation')");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await chooseLanguage('zh-CN');
      await evaluate("[...document.querySelectorAll('main button')].find(button=>button.textContent==='确认撤销').click()");
      await until("[...document.querySelectorAll('tbody tr')].some(row=>row.textContent.includes('solid-deploy') && row.textContent.includes('已撤销'))");
      await evaluate("document.querySelector('.settings-disclosure').click()");
      await until("document.querySelector('.settings-nav a[href=\"/pipelines\"]').getClientRects().length");
      await evaluate("document.querySelector('.settings-nav a[href=\"/pipelines\"]').click()");
      await until(`document.querySelector('main a[href="/pipelines/new"]')`);
      await evaluate(`document.querySelector('main a[href="/pipelines/new"]').click()`);
      await until("document.querySelector('main h1')?.textContent==='接入部署环境'");
      await evaluate(`const createEnv=document.querySelector('main form');
        createEnv.elements.project.value='pipeline-fixture';
        createEnv.elements.target.value='ui-preview';
        createEnv.elements.node.value='local';
        createEnv.elements.node.dispatchEvent(new Event('change'));
        createEnv.elements.container.value='fixture-initial';
        createEnv.elements.container.dispatchEvent(new Event('input',{bubbles:true}));
        createEnv.elements.repository.value='docker.io';
        createEnv.elements.repository.dispatchEvent(new Event('input',{bubbles:true}));
        createEnv.requestSubmit();`);
      await until("document.querySelector('main h1')?.textContent==='pipeline-fixture / ui-preview'");
      await evaluate("document.querySelector('main a[href$=edit]').click()");
      await until("document.querySelector('main h1')?.textContent==='编辑部署环境' && !document.querySelector('main button[type=submit]').disabled");
      await evaluate(`const editEnv=document.querySelector('main form');
        editEnv.elements.container.value='fixture-updated';
        editEnv.elements.container.dispatchEvent(new Event('input',{bubbles:true}));
        editEnv.requestSubmit();`);
      await until("[...document.querySelectorAll('main h2')].some(h=>h.textContent==='核对绑定变更')");
      assert.match(await evaluate("document.querySelector('main').textContent"), /fixture-initial → fixture-updated/);
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='确认保存').click()");
      await until("document.querySelector('main h1')?.textContent==='pipeline-fixture / ui-preview' && document.querySelector('main dl').textContent.includes('fixture-updated')");
      const environmentTime = await evaluate('performance.timeOrigin');
      await send('Page.reload',{},sessionId);
      await until(`performance.timeOrigin !== ${environmentTime} && document.querySelector('main h1')?.textContent==='pipeline-fixture / ui-preview'`);
      assert.match(await evaluate("document.querySelector('main dl').textContent"),/fixture-updated/);
      assert.match(await evaluate("document.querySelector('main pre').textContent"),/\$\{\{ secrets.MOORI_TOKEN \}\}/);
      await evaluate(`const provider=[...document.querySelectorAll('main select')].find(s=>[...s.options].some(o=>o.value==='shell'));
        provider.value='shell';
        provider.dispatchEvent(new Event('change'));`);
      await until("document.querySelector('main pre').textContent.startsWith('# 设置 MOORI_URL')");
      assert.match(await evaluate("document.querySelector('main pre').textContent"), /api\/v1\/container-deployments/);

      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='删除接入').click()");
      await until("document.querySelector('dialog[open] .modal-subject')?.textContent.includes('ui-preview')");
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='确认删除接入').click()");
      await until(`location.pathname==='/pipelines' && !document.querySelector('main a[href$="/ui-preview"]')`);
      assert.equal(await evaluate("fetch('/api/v1/auth/me').then(r=>r.status)"),200);
      await evaluate("document.querySelector('nav a[href=\"/nodes\"]').click()");
      await until("document.querySelector('main h1')?.textContent === '环境目录' && document.querySelector('main li a')?.textContent === '本机 Docker'");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
      await screenshot('solid-node-directory');
      const directoryTime = await evaluate('performance.timeOrigin');
      await send('Page.reload',{},sessionId);
      await until(`performance.timeOrigin !== ${directoryTime} && location.pathname === '/nodes' && document.querySelector('main li a')?.textContent === '本机 Docker'`);
      await evaluate("document.querySelector('main li a').click()");
      await until("document.querySelector('nav[aria-label=节点资源]')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=\"/containers\"]').click()");
      await until("document.querySelector('tbody tr')?.textContent.includes('test-exited')");
      assert.match(await evaluate("document.querySelector('tbody tr').textContent"), /已停止/);
      assert.doesNotMatch(await evaluate("document.querySelector('tbody tr').textContent"), /不健康/);
      assert.ok(await evaluate("document.querySelector('#console-nav nav[aria-label=节点资源] a[aria-current=page]').href.endsWith('/containers')"));
      await screenshot('solid-container-list');
      await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
      assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth && document.querySelector('.table-region').scrollWidth <= document.querySelector('.table-region').clientWidth + 1"));
      assert.ok(await evaluate("document.querySelector('tbody tr a[href$=logs]') && !document.querySelector('tbody tr a[href$=term]')"));
      await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
      await evaluate("document.querySelector('tbody tr a').click()");
      await until("document.querySelector('section[aria-label=容器详情]')?.textContent.includes('REDACTED')");
      assert.match(await evaluate("document.querySelector('section[aria-label=容器详情]').textContent"), /REDACTED已隐藏/);
      await evaluate("[...document.querySelectorAll('main button')].find(button=>button.textContent==='启动').click()");
      await until("[...document.querySelectorAll('main button')].some(button=>button.textContent==='停止')");
      await evaluate("document.querySelector('section[aria-label=容器详情] a[href$=term]').click()");
      try {
        await until("document.querySelector('section[aria-label=容器终端] [role=status]')?.textContent.includes('退出码 0')");
        await until("document.querySelector('section[aria-label=容器终端] .xterm-rows')?.textContent.includes('fixture terminal output')");
      } catch (error) {
        const terminal = await evaluate("document.querySelector('section[aria-label=容器终端]')?.innerText || location.pathname");
        throw new Error(terminal, {cause:error});
      }
      await evaluate("[...document.querySelectorAll('section[aria-label=容器终端] a')].find(link=>link.textContent==='退出终端').click()");
      await until("!document.querySelector('.xterm') && [...document.querySelectorAll('main button')].some(button=>button.textContent==='停止')");
      await evaluate("[...document.querySelectorAll('main button')].find(button=>button.textContent==='停止').click()");
      await until("document.querySelector('dialog[open]')");
      await evaluate("[...document.querySelectorAll('dialog button')].find(button=>button.textContent==='确认停止').click()");
      await until("[...document.querySelectorAll('main button')].some(button=>button.textContent==='启动')");
      await evaluate("document.querySelector('section[aria-label=容器详情] a[href$=logs]').click()");
      await until("document.querySelector('pre[aria-label=日志输出]')?.textContent.includes('current-run')");
      assert.doesNotMatch(await evaluate("document.querySelector('pre').textContent"), /prior-run/);
      await evaluate(`const select = [...document.querySelectorAll('main select')].find(el=>[...el.options].some(o=>o.value==='all'));
        select.value='all'; select.dispatchEvent(new Event('change'));`);
      await until("document.querySelector('pre')?.textContent.includes('prior-run')");
      await evaluate("document.querySelector('input[type=search]').value='current';document.querySelector('input[type=search]').dispatchEvent(new Event('input',{bubbles:true}))");
      await until("document.querySelector('pre').textContent==='current-run'");
      const logsTime = await evaluate('performance.timeOrigin');
      await send('Page.reload',{},sessionId);
      await until(`performance.timeOrigin !== ${logsTime} && location.pathname.endsWith('/logs') && document.querySelector('pre')?.textContent.includes('current-run')`);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=operations]').click()");
      await until("document.querySelector('section[aria-label=节点操作记录] tbody')?.textContent.includes('停止容器')");
      await evaluate("[...document.querySelectorAll('section[aria-label=节点操作记录] tbody a')].find(link=>link.textContent==='停止容器').click()");
      await until("document.querySelector('section[aria-label=节点操作记录] h3')?.textContent==='停止容器'");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=monitor]').click()");
      await until("document.querySelector('section[aria-label=节点监控] canvas') && document.querySelector('section[aria-label=节点监控] figure').textContent.includes('24%')");
      await evaluate(`const chart=document.querySelector('section[aria-label=节点监控] figure [role=group]');
        chart.focus();
        chart.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}));`);
      await until("document.querySelector('section[aria-label=节点监控] figure').textContent.includes('15%')");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=containers]').click()");
      await until("document.querySelector('main a[href$=new]') && document.querySelector('tbody a')");
      await evaluate("document.querySelector('tbody a').click()");
      await until("document.querySelector('main a[href$=specs]')");
      await evaluate("document.querySelector('main a[href$=specs]').click()");
      await until("document.querySelector('input[name=nano_cpus]')");
      await evaluate(`const cpu=document.querySelector('input[name=nano_cpus]');
        cpu.value='0.5';
        cpu.dispatchEvent(new Event('input',{bubbles:true}));
        cpu.form.requestSubmit();`);
      await until("document.querySelector('main').textContent.includes('原地生效')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='确认执行').click()");
      await until("document.querySelector('main').textContent.includes('节点已完成操作。')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=containers]').click()");
      await until("document.querySelector('main a[href$=new]')");
      await evaluate("document.querySelector('main a[href$=new]').click()");
      await until("document.querySelector('input[name=image]')");
      await evaluate(`const standalone=document.querySelector('input[name=image]').form;
        standalone.elements.name.value='solid-container';
        standalone.elements.image.value='sha256:'+'a'.repeat(64);
        standalone.elements.image.dispatchEvent(new Event('input',{bubbles:true}));
        [...standalone.querySelectorAll('button')].find(b=>b.textContent==='添加变量').click();`);
      await until("standalone.querySelector('[name=\"environment.name\"]')");
      await evaluate(`standalone.querySelector('[name="environment.name"]').value='APP_MODE';
        standalone.querySelector('[name="environment.value"]').value='test';
        standalone.requestSubmit();`);
      await until("document.querySelector('main').textContent.includes('环境变量 APP_MODE')").catch(async error => {
        const info = await evaluate(`({attached:standalone.isConnected, invalid:[...standalone.querySelectorAll(':invalid')].map(e=>e.name), required:[...standalone.querySelectorAll('[required]')].map(e=>[e.name,!!e.value]), alerts:[...document.querySelectorAll('main [role=alert]')].map(e=>e.textContent)})`);
        throw new Error(error.message+' '+JSON.stringify(info));
      });
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='确认执行').click()");
      await until("document.querySelector('main').textContent.includes('节点已完成操作。')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=containers]').click()");
      await until("[...document.querySelectorAll('tbody tr')].some(row=>row.textContent.includes('solid-container') && row.textContent.includes('运行中'))");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=images]').click()");
      await until(`document.querySelector('button[aria-label="删除 nginx:spare"]')`);
      assert.equal(await evaluate(`document.querySelector('button[aria-label="删除 nginx:used"]').disabled`),true);
      await evaluate(`document.querySelector('button[aria-label="删除 nginx:spare"]').click()`);
      await until("document.querySelector('dialog[open] .modal-subject')?.textContent === 'nginx:spare'");
      await evaluate("document.querySelector('dialog[open] button[type=submit]').click()");
      await until(`!document.querySelector('button[aria-label="删除 nginx:spare"]') && document.querySelector('button[aria-label="删除 nginx:used"]')`);
      await evaluate("document.querySelector('tbody a').click()");
      await until("[...document.querySelectorAll('main button')].some(b=>b.textContent==='添加标签')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='添加标签').click()");
      await evaluate(`const label=document.querySelector('dialog[open] input');
        label.value='docker.io/library/nginx:solid';
        label.dispatchEvent(new Event('input',{bubbles:true}));
        label.form.requestSubmit();`);
      await until("document.querySelector('dialog[open]').textContent.includes('目标标签可用')");
      await evaluate("document.querySelector('dialog[open] button[type=submit]').click()");
      await until(`document.querySelector('button[aria-label="移除标签 docker.io/library/nginx:solid"]')`);
      await evaluate(`document.querySelector('button[aria-label="移除标签 docker.io/library/nginx:solid"]').click()`);
      await until("document.querySelector('dialog[open] h2')?.textContent==='移除镜像标签'");
      await evaluate("document.querySelector('dialog[open] button[type=submit]').click()");
      await until(`!document.querySelector('button[aria-label="移除标签 docker.io/library/nginx:solid"]')`);
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=images]').click()");
      await until("[...document.querySelectorAll('main button')].some(b=>b.textContent==='导入镜像')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='导入镜像').click()");
      await evaluate(`const transfer=new DataTransfer();
        transfer.items.add(new File(['fixture image archive'],'fixture.tar',{type:'application/x-tar'}));
        const archive=document.querySelector('dialog[open] input[type=file]');
        archive.files=transfer.files;
        archive.form.querySelector('input[type=checkbox]').checked=true;
        archive.form.requestSubmit();`);
      await until("!document.querySelector('dialog[open]') && document.querySelector('main').textContent.includes('导入 Docker 镜像完成。')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=networks]').click()");
      await until("[...document.querySelectorAll('main button')].some(b=>b.textContent==='创建网络' && !b.disabled)");
      assert.equal(await evaluate(`document.querySelector('button[aria-label="删除 bridge"]').disabled`),true);
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='创建网络').click()");
      await evaluate("document.querySelector('dialog[open] input[name=name]').value='solid-bridge'; document.querySelector('dialog[open] form').requestSubmit()");
      await until("[...document.querySelectorAll('tbody a')].some(a=>a.textContent==='solid-bridge')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=volumes]').click()");
      await until("[...document.querySelectorAll('main button')].some(b=>b.textContent==='创建卷' && !b.disabled)");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='创建卷').click()");
      await evaluate("document.querySelector('dialog[open] select').value='tmpfs'; document.querySelector('dialog[open] select').dispatchEvent(new Event('change'))");
      await until("document.querySelector('dialog[open] input[name=size]')");
      await evaluate("document.querySelector('dialog[open] input[name=name]').value='solid-tmpfs'; document.querySelector('dialog[open] input[name=size]').value='32'; document.querySelector('dialog[open] form').requestSubmit()");
      await until("[...document.querySelectorAll('tbody tr')].some(r=>r.textContent.includes('solid-tmpfs') && r.textContent.includes('32 MiB'))");
      await evaluate(`document.querySelector('tbody a[href$="/solid-tmpfs"]').click()`);
      await until("document.querySelector('main details summary')?.textContent==='部署环境授权'");
      await evaluate("document.querySelector('main details').open=true");
      await until("document.querySelector('select[name=environment]')?.options.length>=2");
      await evaluate(`const grant=document.querySelector('select[name=environment]');
        grant.value=[...grant.options].find(item=>item.textContent==='app / prod').value;
        grant.dispatchEvent(new Event('change'));
        const access=grant.form.elements.mode;
        access.value='rw';
        access.dispatchEvent(new Event('change'));
        grant.form.requestSubmit();`);
      await until("document.querySelector('main details li')?.textContent.includes('app / prod · 读写')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=compose]').click()");
      await until(`document.querySelector('main a[href$="/compose/stack"]')`);
      await evaluate(`document.querySelector('main a[href$="/compose/stack"]').click()`);
      await until(`document.querySelector('main a[href$="/compose/stack/edit"]')`);
      const draftURL = '/nodes/local/compose/stack/edit?from=smoke#draft';
      const draftDocument = await evaluate('performance.timeOrigin');
      await evaluate(`const link=document.createElement('a');
        link.href=${JSON.stringify(draftURL)};
        link.setAttribute('link','');
        document.body.append(link);
        link.click();
        link.remove();`);
      await until("document.querySelector('main textarea')?.value.includes('nginx:stable')");
      await evaluate(`window.savedConfirm=window.confirm;
        window.confirm=()=>{ window.routerLeaveAttempts=(window.routerLeaveAttempts||0)+1; return false; };
        window.routerDraft=document.querySelector('main textarea');
        routerDraft.value+='# preserve this unsaved draft';
        routerDraft.dispatchEvent(new Event('input',{bubbles:true}));`);
      assert.equal(await evaluate("!dispatchEvent(new Event('beforeunload',{cancelable:true}))"), true);
      await evaluate('history.back()');
      await until('window.routerLeaveAttempts===1 && location.pathname+location.search+location.hash===' + JSON.stringify(draftURL));
      assert.equal(await evaluate("routerDraft.isConnected && routerDraft.value.includes('preserve this unsaved draft')"), true);
      await evaluate("window.confirm=()=>true; history.back()");
      await until("location.pathname.endsWith('/compose/stack') && !routerDraft.isConnected");
      await evaluate("window.confirm=window.savedConfirm; history.forward()");
      await until('location.pathname+location.search+location.hash===' + JSON.stringify(draftURL) + " && document.querySelector('main textarea')?.value.includes('nginx:stable')");
      assert.equal(await evaluate('performance.timeOrigin'), draftDocument, 'back/forward preserve the document');
      assert.doesNotMatch(await evaluate("document.querySelector('main textarea').value"), /preserve this unsaved draft/);
      await evaluate(`const editor=document.querySelector('main textarea');
        editor.value=editor.value.replace('nginx:stable','nginx:alpine');
        editor.dispatchEvent(new Event('input',{bubbles:true}));
        editor.form.requestSubmit();`);
      await until("document.querySelector('main h3')?.textContent==='配置预览'");
      await evaluate("document.querySelector('main input[type=checkbox]').click()");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='保存并部署').click()");
      await until("[...document.querySelectorAll('main [role=status]')].some(p=>p.textContent.includes('源文件已保存，部署完成。'))");
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await evaluate(`document.querySelector('nav a[href="/registries"]').click()`);
      await until(`document.querySelector('section[aria-label="发现的镜像仓库"] li:has(button:enabled) code')?.textContent==='registry.fixture.test'`);
      await evaluate(`const discovery = document.querySelector('section[aria-label="发现的镜像仓库"] details');
        if (!discovery.open) discovery.querySelector('summary').click();
        discovery.querySelector('li button').click()`);
      await until("document.querySelector('dialog[open] form input[name=password]')");
      await evaluate(`const registry=document.querySelector('dialog[open] form');
        registry.elements.name.value='Fixture Registry';
        registry.elements.repository_prefix.value='team';
        registry.elements.username.value='fixture-user';
        registry.elements.password.value='fixture registry secret';
        registry.requestSubmit();`);
      await until(`document.querySelector('section[aria-label="镜像仓库列表"] tbody tr')?.textContent.includes('凭证已配置') && !document.querySelector('dialog[open]')`);
      assert.doesNotMatch(await evaluate("fetch('/api/v1/registries').then(r=>r.text())"), /fixture registry secret/);
      await screenshot('solid-settings-registries');
      await evaluate('document.querySelector(\'section[aria-label="镜像仓库列表"] tbody button\').click()');
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(button=>button.textContent==='验证或拉取').click()");
      await evaluate(`const probe=document.querySelector('dialog[open] form');
        probe.elements.image.value='registry.fixture.test/team/nginx:v1';
        probe.requestSubmit();`);
      await until("document.querySelector('main').textContent.includes('已验证镜像访问。')");
      await evaluate('document.querySelector(\'section[aria-label="镜像仓库列表"] tbody button\').click()');
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(button=>button.textContent==='停用').click()");
      await evaluate("document.querySelector('dialog[open] form').requestSubmit()");
      await until(`document.querySelector('section[aria-label="镜像仓库列表"] tbody tr')?.textContent.includes('已停用')`);
      assert.equal(await evaluate("fetch('/api/v1/auth/me').then(r=>r.status)"),200);
      assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
      await evaluate(`document.querySelector('nav a[href="/nodes"]').click()`);
      await until("[...document.querySelectorAll('main button')].some(b=>b.textContent==='接入 Agent')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='接入 Agent').click()");
      await evaluate("const enroll=document.querySelector('dialog[open] form'); enroll.elements.id.value='solid-agent'; enroll.requestSubmit()");
      await until("document.querySelector('dialog[open] input[autocomplete=off][readonly]')?.value.length > 32");
      assert.equal(await evaluate("document.querySelector('dialog[open] input[readonly]').value"),
        (mode === 'proxy-https' ? 'wss://' : 'ws://') + pageURL.host + '/api/agent/v1/tunnel');
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='已保存').click()");
      await until(`document.querySelector('main li a[href*="/solid-agent/"]') && !document.querySelector('dialog input[readonly]')`);
      assert.equal(await evaluate("fetch('/_test/solid-agent-version',{method:'POST'}).then(r=>r.status)"),204);
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.getAttribute('aria-label')==='刷新').click()");
      await until(`document.querySelector('main li a[href*="/solid-agent/"]').closest('li').textContent.includes('Agent 0.5.1')`);
      await evaluate(`document.querySelector('main li a[href*="/solid-agent/"]').closest('li').querySelector('button').click()`);
      await evaluate("const rename=document.querySelector('dialog[open] form'); rename.elements.display_name.value='测试 Agent'; rename.requestSubmit()");
      await until(`document.querySelector('main li a[href*="/solid-agent/"]').textContent==='测试 Agent' && !document.querySelector('dialog[open]')`);
      await evaluate(`document.querySelector('main li a[href*="/solid-agent/"]').click()`);
      await until("document.querySelector('nav[aria-label=节点资源] a[href$=upgrades]')");
      await evaluate("document.querySelector('nav[aria-label=节点资源] a[href$=upgrades]').click()");
      await until("document.querySelector('section[aria-label=\"Agent 升级\"] input[name=version]')");
      await evaluate(`const scopedUpgrade=document.createElement('a');
        scopedUpgrade.href='/nodes/solid-agent/upgrades?generation=1&container='+'d'.repeat(64);
        scopedUpgrade.setAttribute('link','');
        document.body.append(scopedUpgrade);
        scopedUpgrade.click();
        scopedUpgrade.remove();`);
      await until(`location.search.includes('container=') && document.querySelector('input[name=version]')?.form.querySelector('[type=submit]').disabled`);
      await evaluate('history.back()');
      await until(`location.search === '' && document.querySelector('input[name=version]') &&
        !document.querySelector('input[name=version]').form.querySelector('[type=submit]').disabled`);
      await evaluate(`const upgrade=document.querySelector('input[name=version]').form;
        upgrade.elements.version.value='0.5.2';
        upgrade.elements.image.value='registry.fixture.test/team/agent@sha256:'+'e'.repeat(64);
        const confirmUpgrade=window.confirm;
        window.confirm=()=>true;
        upgrade.requestSubmit();
        window.confirm=confirmUpgrade;`);
      await until(`document.querySelector('section[aria-label="Agent 升级"] h3')?.textContent==='等待节点空闲'`);
      await evaluate(`document.querySelector('section[aria-label="Agent 升级"] a[href*="/upgrades/1/"]').click()`);
      await until("document.querySelector('main h1')?.textContent==='Agent 升级记录' && [...document.querySelectorAll('main button')].some(b=>b.textContent==='取消升级')");
      await evaluate(`const confirmCancel=window.confirm;
        window.confirm=()=>true;
        [...document.querySelectorAll('main button')].find(b=>b.textContent==='取消升级').click();
        window.confirm=confirmCancel;`);
      await until(`document.querySelector('section[aria-label="Agent 升级"] h3')?.textContent==='已取消'`);
      await evaluate(`document.querySelector('nav a[href="/nodes"]').click()`);
      await until(`document.querySelector('main li a[href*="/solid-agent/"]')`);
      await evaluate(`document.querySelector('main li a[href*="/solid-agent/"]').closest('li').querySelector('button:last-child').click()`);
      await until("document.querySelector('dialog[open] h2')?.textContent.includes('移除 Agent')");
      await evaluate("document.querySelector('dialog[open] form').requestSubmit()");
      await until(`!document.querySelector('main li a[href*="/solid-agent/"]') && document.querySelector('main').textContent.includes('Agent 已移除。')`);
      await evaluate(`document.querySelector('nav a[href="/projects"]').click()`);
      await until("document.querySelector('main h1')?.textContent==='项目部署'");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='创建部署目标').click()");
      await until("document.querySelector('select[name=node] option[value=local]')");
      await evaluate(`const target=document.querySelector('input[name=project]').form;
        target.elements.project.value='solid-project';
        target.elements.target.value='fixture-app';
        target.elements.node.value='local';
        target.requestSubmit();`);
      await until("location.pathname==='/projects/solid-project' && document.querySelector('select[name=target] option[value=fixture-app]')");
      assert.equal(await evaluate("fetch('/_test/solid-project-release',{method:'POST'}).then(r=>r.status)"),204);
      await send('Page.navigate',{url: new URL('/projects/solid-project',pageURL).href},sessionId);
      await until("document.querySelector('select[name=release] option[value=v1]')");
      await evaluate("document.querySelector('select[name=release]').form.requestSubmit()");
      await until("document.querySelector('dialog[open]')?.textContent.includes('fixture-app') && document.querySelector('dialog[open]').textContent.includes('v1')");
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='提交部署').click()");
      await until("location.pathname.includes('/deployments/') && [...document.querySelectorAll('main h2')].some(h=>h.textContent==='等待执行')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='取消部署').click()");
      await until("document.querySelector('dialog[open] h2')?.textContent==='取消部署'");
      await evaluate("const cancel=document.querySelector('dialog[open] form'); cancel.elements.note.value='Fixture cancellation'; cancel.requestSubmit()");
      await until("[...document.querySelectorAll('main h2')].some(h=>h.textContent==='已取消')");
      await evaluate(`document.querySelector('#console-nav a[href="/registries"]').click()`);
      await until(`document.querySelector('.settings-nav')`);
      await evaluate(`document.querySelector('nav a[href="/templates"]').click()`);
      await until(`document.querySelector('main a[href="/templates/new"]')`);
      await evaluate(`document.querySelector('main a[href="/templates/new"]').click()`);
      await until("document.querySelector('main form [name=name]')");
      await evaluate(`const template=document.querySelector('main form');
        template.elements.name.value='Fixture template';
        const yaml=template.querySelector('textarea');
        yaml.value='services: {web: {image: "nginx@sha256:'+'a'.repeat(64)+'"}}';
        yaml.dispatchEvent(new Event('input',{bubbles:true}));
        template.requestSubmit();`);
      await until("[...document.querySelectorAll('main a')].some(a=>a.textContent==='部署 v1')");
      await evaluate("[...document.querySelectorAll('main a')].find(a=>a.textContent==='部署 v1').click()");
      await until("document.querySelector('select[name=project] option[value=solid-project]')");
      await evaluate(`const projectChoice=document.querySelector('select[name=project]');
        projectChoice.value='solid-project';
        projectChoice.dispatchEvent(new Event('change'));`);
      await until("document.querySelector('select[name=target]')?.value==='fixture-app' && [...document.querySelectorAll('main button')].some(b=>b.textContent==='校验并预览' && !b.disabled)");
      await evaluate("document.querySelector('select[name=target]').form.requestSubmit()");
      await until("document.querySelector('main pre')?.textContent.includes('services')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='确认部署').click()");
      await until("location.pathname.includes('/deployments/') && [...document.querySelectorAll('main h2')].some(h=>h.textContent==='等待执行')");
      const templateDeploymentID=await evaluate("location.pathname.split('/').pop()");
      assert.equal(await evaluate(`fetch('/_test/solid-deployment-succeeded/${templateDeploymentID}',{method:'POST'}).then(r=>r.status)`),204);
      await until("[...document.querySelectorAll('main h2')].some(h=>h.textContent==='部署成功')",160);
      const deploymentDocument = await evaluate('performance.timeOrigin');
      await evaluate("document.querySelector('main a[href^=\"/templates/new?\"]').click()");
      await until("location.pathname==='/templates/new' && document.querySelector('main form')?.textContent.includes(" + JSON.stringify(templateDeploymentID) + ")");
      assert.equal(await evaluate('performance.timeOrigin'), deploymentDocument, 'template source link navigates within the console');
      assert.equal(await evaluate("new URLSearchParams(location.search).get('project')"), 'solid-project');
      await evaluate('history.back()');
      await until("document.querySelector('main a[href$=\"/edit\"]') && location.pathname.includes('/deployments/')");
      await evaluate("[...document.querySelectorAll('main a')].find(a=>a.textContent==='编辑 Compose').click()");
      await until("document.querySelector('main textarea[name=environment]')");
      await evaluate(`const env=document.querySelector('main textarea[name=environment]');
        env.value='{"APP_MODE":"fixture"}';
        env.dispatchEvent(new Event('input',{bubbles:true}));
        env.form.requestSubmit();`);
      await until("document.querySelector('main pre')?.textContent.includes('APP_MODE')");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='确认部署').click()");
      await until(`location.pathname.includes('/deployments/') && !location.pathname.includes('${templateDeploymentID}') && [...document.querySelectorAll('main h2')].some(h=>h.textContent==='等待执行')`);
      await evaluate(`document.querySelector('#console-nav a[href="/registries"]').click()`);
      await until(`document.querySelector('.settings-nav')`);
      await evaluate(`document.querySelector('nav a[href="/users"]').click()`);
      await until("document.querySelector('main tbody tr strong')?.textContent==='admin' && [...document.querySelectorAll('main button')].some(b=>b.textContent==='新建用户' && !b.disabled)");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='新建用户').click()");
      await until("document.querySelector('dialog[open] form [name=username]')");
      await evaluate(`const createUser=document.querySelector('dialog[open] form');
        createUser.elements.username.value='solid-viewer';
        createUser.elements.password.value='temporary viewer password';
        createUser.elements.confirmation.value=createUser.elements.password.value;
        createUser.requestSubmit();`);
      await until(`document.querySelector('button[aria-label="重置密码 · solid-viewer"]') && !document.querySelector('dialog[open]')`);
      await evaluate(`document.querySelector('button[aria-label="重置密码 · solid-viewer"]').click()`);
      await evaluate(`const resetUser=document.querySelector('dialog[open] form');
        resetUser.elements.current.value='initial password';
        resetUser.elements.password.value='fixture viewer password';
        resetUser.elements.confirmation.value=resetUser.elements.password.value;
        resetUser.requestSubmit();`);
      await until("document.querySelector('main').textContent.includes('密码已重置。') && !document.querySelector('dialog[open]')");
      await evaluate(`document.querySelector('nav a[href="/audit"]').click()`);
      await until("document.querySelector('main tbody')?.textContent.includes('重置密码')");
      await evaluate(`document.querySelector('nav a[href="/alerts"]').click()`);
      await until("document.querySelector('input[name=cpu_percent]')");
      await evaluate(`const threshold=document.querySelector('input[name=cpu_percent]');
        threshold.value='71';
        threshold.form.requestSubmit();`);
      await until("document.querySelector('main').textContent.includes('告警阈值已保存。') && document.querySelector('main').textContent.includes('当前使用自定义阈值。')");
      await until("[...document.querySelectorAll('main button')].some(b=>b.textContent==='添加通知目标' && !b.disabled)");
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='添加通知目标').click()");
      await evaluate(`const targetURL=document.querySelector('dialog[open] input[name=url]');
        targetURL.value='https://notifications.example.test/moori';
        targetURL.form.requestSubmit();`);
      await until("document.querySelector('main li code')?.textContent==='https://notifications.example.test/moori' && !document.querySelector('dialog[open]')");
      await evaluate("[...document.querySelectorAll('main li button')].find(b=>b.textContent==='删除').click()");
      await until("document.querySelector('dialog[open] h2')?.textContent==='删除通知目标'");
      await evaluate("document.querySelector('dialog[open] form').requestSubmit()");
      await until("document.querySelector('main').textContent.includes('通知目标已删除。') && !document.querySelector('main li code')");
      await evaluate(`document.querySelector('nav a[href="/webhooks"]').click()`);
      await until(`document.querySelector('main a[href="/webhooks/new"]')`);
      await until(`document.querySelector('button[aria-label="撤销 Webhook · frontend-next"]')`);
      await evaluate(`document.querySelector('button[aria-label="撤销 Webhook · frontend-next"]').click()`);
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='确认撤销').click()");
      await until(`!document.querySelector('button[aria-label="撤销 Webhook · frontend-next"]')`);
      await evaluate(`document.querySelector('main a[href="/webhooks/new"]').click()`);
      await until("document.querySelector('select[name=node] option[value=local]')");
      await evaluate(`const newHook=document.querySelector('main form');
        newHook.elements.node.value='local';
        newHook.elements.node.dispatchEvent(new Event('change'));
        newHook.elements.container.value='frontend-next';
        newHook.elements.container.dispatchEvent(new Event('input',{bubbles:true}));
        newHook.elements.repository.value='docker.io';
        newHook.elements.repository.dispatchEvent(new Event('input',{bubbles:true}));`);
      await until("document.querySelector('select[name=instance_id] option:nth-child(2)')?.textContent==='app / prod'");
      assert.equal(await evaluate("document.querySelector('select[name=instance_id]').value"),'');
      await evaluate("newHook.elements.instance_id.selectedIndex=1; newHook.elements.instance_id.dispatchEvent(new Event('change')); newHook.requestSubmit()");
      await until("document.querySelector('main input[autocomplete=off][readonly]')?.value.length > 20");
      const hookID = await evaluate("document.querySelector('main input[readonly]').value.split('/').pop()");
      assert.ok(hookID.length > 20);
      await evaluate("[...document.querySelectorAll('main button')].find(b=>b.textContent==='已保存').click()");
      await until(`[...document.querySelectorAll('main tbody tr')].some(row=>row.textContent.includes('${hookID}')) && !document.querySelector('main input[readonly]')`);
      await evaluate(`[...document.querySelectorAll('main tbody tr')].find(row=>row.textContent.includes('${hookID}')).querySelector('button').click()`);
      await until("document.querySelector('dialog[open] h2')?.textContent.includes('撤销 Webhook')");
      await evaluate("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='确认撤销').click()");
      await until(`!document.querySelector('dialog[open]') && ![...document.querySelectorAll('main tbody tr')].some(row=>row.textContent.includes('${hookID}'))`);
      assert.equal(await evaluate("fetch('/api/v1/auth/me').then(r=>r.status)"),200);
      await send('Page.navigate',{url: new URL('/projects/solid-project',pageURL).href},sessionId);
      await until("document.querySelector('main nav a[href$=members]')");
      await evaluate("document.querySelector('main nav a[href$=members]').click()");
      await until("[...document.querySelectorAll('main button')].some(el=>el.textContent==='添加成员' && !el.disabled)");
      await evaluate("[...document.querySelectorAll('main button')].find(el=>el.textContent==='添加成员').click()");
      await until("document.querySelector('dialog[open] input[name=username]')");
      await evaluate(`const membership=document.querySelector('dialog[open] input[name=username]').form;
        membership.elements.username.value='solid-viewer';
        membership.requestSubmit();`);
      await until("document.querySelector('main tbody tr')?.textContent.includes('solid-viewer') && !document.querySelector('dialog[open]')");
      await evaluate("document.querySelector('main nav a[href$=solid-project]').click()");
      await until("!location.search && document.querySelector('main tbody')");
      await evaluate("document.querySelector('header button[aria-label=退出]').click()");
      await until("document.querySelector('main h1')?.textContent==='登录 Moori'");
      await evaluate(`const viewer=document.querySelector('main form');
        viewer.elements.username.value='solid-viewer';
        viewer.elements.password.value='fixture viewer password';
        viewer.requestSubmit();`);
      await until("document.querySelector('main').textContent.includes('只读成员') && document.querySelector('main').textContent.includes('已取消')");
      assert.equal(await evaluate("[...document.querySelectorAll('main button')].some(b=>['提交部署','创建部署目标'].includes(b.textContent))"),false);
      assert.equal(await evaluate("fetch('/api/v1/projects/solid-project/members?after=').then(r=>r.status)"),403);
    } else {
      assert.equal(process.env.MOORI_BROWSER_REQUIRE_SOLID,undefined,'the release browser test requires embedded Solid assets');
    }
    console.log('PASS: setup, session, logout, login and Agent endpoint through ' + mode);
  } else if (mode === 'solid-account') {
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    await until("document.querySelector('main h1')?.textContent==='创建管理员'");
    await screenshot('solid-setup-mobile');
    await evaluate("document.querySelector('input[name=username]').value='draft-admin'");
    await chooseLanguage('en');
    await until("document.documentElement.lang==='en' && document.title==='Moori Console' && document.querySelector('.language-menu summary')?.getAttribute('aria-label')==='Language' && document.querySelector('main h1')?.textContent==='Create administrator'");
    assert.equal(await evaluate("document.querySelector('input[name=username]').value"),'draft-admin');
    await send('Page.reload',{},sessionId);
    await until("document.documentElement.lang==='en' && document.title==='Moori Console' && document.querySelector('.language-menu summary')?.getAttribute('aria-label')==='Language' && document.querySelector('main h1')?.textContent==='Create administrator'");
    await chooseLanguage('zh-CN');
    await until("document.documentElement.lang==='zh-CN' && document.title==='Moori 控制台' && document.querySelector('.language-menu summary')?.getAttribute('aria-label')==='语言' && document.querySelector('main h1')?.textContent==='创建管理员'");
    await evaluate(`const setup=document.querySelector('main form');
      setup.elements.username.value='first-admin';
      setup.elements.password.value='fixture passphrase 1';
      setup.elements.confirmation.value='fixture typo';
      setup.requestSubmit();`);
    await until("document.querySelector('[role=alert]')?.textContent.includes('两次密码')");
    await evaluate("setup.elements.confirmation.value=setup.elements.password.value; setup.requestSubmit()");
    await until("document.querySelector('#console-nav a[aria-current=page]')?.pathname==='/nodes'");
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#console-nav')).display"),'none');
    assert.ok(await evaluate("document.querySelector('.menu-toggle').getBoundingClientRect().height >= 44"));
    await evaluate("document.querySelector('.menu-toggle').click()");
    assert.equal(await evaluate("document.querySelector('.menu-toggle').getAttribute('aria-expanded')"),'true');
    assert.ok(await evaluate("[...document.querySelectorAll('#console-nav a')].every(a=>a.getBoundingClientRect().height>=44)"));
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth"));
    await screenshot('solid-navigation-mobile');
    await evaluate("document.querySelector('#console-nav a[href=\\\"/projects\\\"]').click()");
    await until("location.pathname==='/projects' && getComputedStyle(document.querySelector('#console-nav')).display==='none'");
    assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth"));
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    assert.ok(await evaluate("document.querySelector('#console-nav').getBoundingClientRect().width >= 216 && document.querySelector('main').getBoundingClientRect().left >= document.querySelector('#console-nav').getBoundingClientRect().right"));
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#console-nav')).backgroundColor"), 'rgb(20, 33, 54)');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.top')).backgroundColor"), 'rgb(255, 255, 255)');
    await screenshot('solid-navigation-desktop');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    await evaluate("location.href='/account'");
    await until("document.querySelector('main h1')?.textContent==='账户设置'");
    assert.equal(await evaluate("document.querySelector('input[name=username]').value"),'first-admin');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"),true);
    await evaluate(`const account=document.querySelector('main form');
      account.elements.username.value='renamed-admin';
      account.elements.current.value='fixture passphrase 1';
      account.elements.replacement.value='fixture passphrase 2';
      account.elements.confirmation.value=account.elements.replacement.value;
      account.requestSubmit();`);
    await until("document.querySelector('main h1')?.textContent==='登录 Moori'");
    assert.equal(await evaluate("fetch('/api/v1/auth/me').then(r=>r.status)"),401);
    assert.equal(await evaluate("document.querySelector('input[name=username]').value"),'renamed-admin');
    await evaluate(`const login=document.querySelector('main form');
      login.elements.password.value='fixture passphrase 2';
      login.requestSubmit();`);
    await until("document.querySelector('main h1')?.textContent==='账户设置'");
    assert.equal(await evaluate("fetch('/api/v1/auth/me').then(r=>r.json()).then(a=>a.username)"),'renamed-admin');
    await screenshot('solid-account');
    console.log('PASS: SolidJS setup, account change and sign-in');
  } else if (mode === 'setup') {
    await until(`document.getElementById('setup-panel') && !document.getElementById('setup-panel').hidden`);
    await send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false}, sessionId);
    await screenshot('setup');
    await evaluate(`var f=document.getElementById('setup-form'); f.elements.username.value='admin'; f.elements.password.value='initial password'; f.elements.confirmation.value='different password'; f.requestSubmit()`);
    await until(`document.getElementById('notice').textContent.includes('两次密码')`);
    assert.equal(await evaluate("document.getElementById('notice').dataset.tone"),'error');
    await evaluate(`document.getElementById('setup-form').elements.confirmation.value='initial password'; document.getElementById('setup-form').requestSubmit()`);
    await until(`!document.getElementById('console').hidden && !document.getElementById('empty-projects').hidden`);
    assert.equal(await evaluate(`document.querySelector('#console-nav [aria-current=page]').pathname`), '/environments');
    assert.equal(await evaluate(`document.getElementById('project').getClientRects().length`), 0);
    await send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false}, sessionId);
    await openView('environments');
    await until(`location.pathname === '/environments' && document.getElementById('environments').getClientRects().length > 0`);
    assert.equal(await evaluate(`document.getElementById('project').getClientRects().length`), 0);
    assert.equal(await evaluate(`document.getElementById('console-sidebar').getBoundingClientRect().right <= document.getElementById('main').getBoundingClientRect().left`), true);
    assert.equal(await evaluate("document.querySelector('#console-nav a[href=\"/monitoring\"]')"), null);
    await evaluate("history.pushState(null, '', '/node/local/monitor'); dispatchEvent(new PopStateEvent('popstate'))");
    await until("document.querySelector('#monitor-charts canvas') && document.getElementById('monitor-charts').textContent.includes('24')");
    await evaluate('location.reload()');
    await until("location.pathname === '/node/local/monitor' && document.querySelector('#console-nav [data-view=environments][aria-current=page]') && document.querySelector('#monitor-charts canvas')");
    await evaluate('history.back()');
    await until("location.pathname === '/environments' && document.getElementById('monitoring').hidden");
    await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true}, sessionId);
    await until(`document.getElementById('sidebar-toggle').getClientRects().length > 0`);
    assert.ok(await evaluate("document.getElementById('sidebar-toggle').getBoundingClientRect().height >= 44"), 'mobile navigation touch target');
    assert.equal(await evaluate(`document.getElementById('console-sidebar').getClientRects().length`), 0);
    await evaluate(`document.getElementById('sidebar-toggle').click()`);
    assert.equal(await evaluate(`document.getElementById('sidebar-toggle').getAttribute('aria-expanded')`), 'true');
    await openView('environments');
    assert.equal(await evaluate(`document.getElementById('sidebar-toggle').getAttribute('aria-expanded')`), 'false');
    assert.equal(await evaluate(`document.documentElement.scrollWidth <= window.innerWidth`), true);
    await send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false}, sessionId);

    await until("document.querySelector('#node-directory a[href*=\"local\"]')");
    assert.equal(await evaluate("document.getElementById('workspace-username')?.textContent"), 'admin');
    assert.equal(await evaluate("document.getElementById('project-deployments-nav').hidden"),true);
    assert.equal(await evaluate("document.querySelector('#node-list .environment-row a')?.textContent"), 'local');
    assert.equal(await evaluate("document.getElementById('directory-start').hidden"),true);
    assert.equal(await evaluate("document.querySelector('.environment-row').querySelectorAll('a').length"),1);
    assert.ok(await evaluate(`(() => {
      const row = document.querySelector('.environment-row');
      const box = row.querySelector('.environment-state').getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2,box.y + box.height / 2) === row.querySelector('a');
    })()`),'clicking node metadata activates the node link');
    assert.ok(await evaluate("document.getElementById('directory-totals').getBoundingClientRect().bottom <= document.querySelector('.directory-layout .work-panel').getBoundingClientRect().top"));
    assert.equal(await evaluate("document.getElementById('console-sidebar').getBoundingClientRect().width"), 216);
    const gutter = await evaluate("parseFloat(getComputedStyle(document.getElementById('main')).paddingLeft)");
    assert.ok(gutter >= 16 && gutter <= 20,'desktop content uses the compact gutter');
    assert.ok(await evaluate("document.querySelector('.site-header').getBoundingClientRect().height <= 58"), 'compact desktop header');
    assert.ok(await evaluate("document.querySelector('.environment-row').getBoundingClientRect().height <= 64"), 'compact node rows');
    assert.equal(await evaluate("document.querySelector('#console-nav [data-view=environments] svg')?.getAttribute('aria-hidden')"), 'true');
    assert.match(await evaluate("document.getElementById('brand-caption').textContent"), /^主服务 .+/);
    await until("document.getElementById('node-list').textContent.includes('远程 Agent · 版本未上报')");
    assert.equal(await evaluate("fetch('/_test/report-version/0.3.0',{method:'POST'}).then(r => r.status)"),204);
    await evaluate('refreshVisibleNodeViews()');
    await until("document.getElementById('node-list').textContent.includes('远程 Agent 0.3.0')");
    const checkNodeColumns = async () => {
      const rows = await evaluate(`[...document.querySelectorAll('#node-list .environment-row')].map(row => {
        const cells = [...row.children].slice(0,4).map(cell => cell.getBoundingClientRect().left);
        const arrow = row.querySelector('.directory-enter');
        return [...cells, arrow?.getBoundingClientRect().left ?? null];
      })`);
      assert.ok(rows.length >= 2, 'compare local and remote rows');
      assert.ok(rows.every(row => row.at(-1) != null), 'every node has a visible entry arrow');
      assert.ok(await evaluate(`(() => {
        const button = document.querySelector('#node-list [data-delete-node]');
        const box = button.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44 &&
          button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })()`), 'remote delete has a distinct touch target');
      for (const row of rows.slice(1)) {
        row.forEach((x,i) => assert.ok(Math.abs(x - rows[0][i]) < 1, 'node column ' + i + ' is misaligned'));
      }
    };
    await checkNodeColumns();
    await checkFirstColumn('#node-list .environment-name');
    await screenshot('environment-directory');
    await checkOpenSelect('#node-contact-filter','select-node-status');
    await evaluate(`const contactFilter = document.getElementById('node-contact-filter');
      document.querySelector('#directory-totals [data-contact-filter="offline"]').click();`);
    assert.equal(await evaluate("contactFilter.value"),'offline');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.environment-link'), link => link.textContent)"),['test-worker']);
    await evaluate("contactFilter.value = ''; contactFilter.dispatchEvent(new Event('change'))");
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#node-list .environment-row:first-child .environment-metric')).map(metric => !!metric.getClientRects().length)"), [true,true]);
    await checkNodeColumns();
    await evaluate("document.getElementById('node-contact-filter').value='unavailable'");
    assert.ok(await evaluate(`(() => {
      const selected = document.querySelector('#node-contact-filter selectedcontent');
      if (!selected || !selected.getClientRects().length) return true;
      return selected.clientHeight < 1.6 * parseFloat(getComputedStyle(selected).fontSize) &&
        selected.scrollWidth <= selected.clientWidth + 1;
    })()`),'the longest node status fits on one line');
    await evaluate("document.getElementById('node-contact-filter').value=''");
    await screenshot('environment-directory-mobile');
    await send('Emulation.setDeviceMetricsOverride',{width:900,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await checkNodeColumns();
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    assert.equal(await evaluate("document.getElementById('node-workspace').hidden"), true);
    assert.deepEqual(await evaluate("['reload-node-directory','reload-resources'].map(id => { const b = document.getElementById(id); return [b.getAttribute('aria-label'), b.title, b.querySelector('svg')?.getAttribute('aria-hidden')]; })"), [
      ['刷新节点列表','刷新节点列表','true'], ['刷新快照','刷新快照','true']
    ]);
    await evaluate("document.querySelector('#node-directory a[href*=\"local\"]').click()");
    await until("document.getElementById('node-meta').textContent.includes('主机名 local-machine')");
    assert.equal(await evaluate("document.getElementById('sidebar-agent-version').hidden"),true);
    await evaluate("document.querySelector('#resource-view a[href=\"/node/local/monitor\"]').click()");
    await until("!document.getElementById('monitoring').hidden && document.querySelector('#monitor-charts canvas')");
    assert.match(await evaluate("document.getElementById('monitor-last-sample').textContent"), /最近采样：.+/);
    await screenshot('node-monitoring');
    await evaluate("document.getElementById('monitor-back').click()");
    await until("location.pathname === '/node/local/overview' && document.getElementById('monitoring').hidden");
    await until("document.querySelector('.node-snapshot-summary progress')");
    await until('!pendingNodeRead');
    assert.deepEqual(await evaluate(`(async () => {
      const original = window.fetch;
      const statuses = [];
      window.fetch = async (path,options) => {
        const response = await original(path,options);
        if (path.endsWith('/resources')) statuses.push(response.status);
        return response;
      };
      try {
        await loadNodeResources();
        await loadNodeResources();
        return [statuses.at(-1),nodeSnapshot.read_failed === true];
      } finally { window.fetch = original; }
    })()`), [304,false], 'resource polling revalidates the current authorized inventory');
    assert.ok(await evaluate("!document.getElementById('overview-protocol').hidden && document.querySelector('#overview-protocol > #node-capabilities') && !document.querySelector('#node-context #node-capabilities')"),'protocol details belong to the overview');
    await screenshot('node-overview');
    await checkOpenSelect('#resource-node','select-sidebar-node');
    assert.equal(await evaluate("document.getElementById('node-heading').textContent"), 'local');
    assert.ok(await evaluate("document.getElementById('console-sidebar').contains(document.getElementById('resource-node'))"));
    assert.equal(await evaluate("document.getElementById('edit-node-display-name').hidden"),true,'the built-in node has a fixed name');
    await evaluate("location.reload()");
    await until("document.getElementById('node-heading')?.textContent === 'local' && document.querySelector('#resource-view progress')");
    assert.equal(await evaluate("document.getElementById('resource-node').selectedOptions[0].textContent"),'local');
    assert.ok(await evaluate("Array.from(document.getElementById('resource-node').options).some(option => option.value === 'test-worker' && option.textContent === 'test-worker')"));
    assert.match(await evaluate("document.getElementById('node-meta').textContent"), /local-machine/);
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#resource-view progress')).map(meter => meter.value)"), [24,75]);
    assert.equal(await evaluate("document.querySelector('.inventory-tile').getAttribute('href')"), '/node/local/containers');
    assert.ok(await evaluate("document.querySelector('.inventory-tile').getBoundingClientRect().height <= 82"), 'compact resource cards');
    await evaluate(`
      (() => {
        const node = nodeById('local');
        const saved = nodeSnapshot;
        const target = 'a'.repeat(64);
        const snapshot = (time,state) => ({generation:node.generation,updated_at:time,overview:{
          section_times:{containers:time},containers:[{full_id:target,state}],running_count:state==='running' ? 1 : 0
        }});
        const before = '2026-01-01T10:00:00.000Z';
        const inFlight = '2026-01-01T10:00:01.000Z';
        const observedAt = '2026-01-01T10:00:02.000Z';
        const after = '2026-01-01T10:00:03.000Z';
        try {
          nodeSnapshot = snapshot(before,'running');
          rememberNodeResourceChange(node,'containers',target,{state:'exited'},observedAt);
          if (nodeSnapshot.overview.containers[0].state !== 'exited' || nodeSnapshot.overview.running_count !== 0) throw new Error('confirmed state did not update list and overview immediately');
          rememberNodeResourceChange(node,'containers',target,{state:'running'},inFlight);
          if (nodeSnapshot.overview.containers[0].state !== 'exited' || nodeSnapshot.overview.running_count !== 0) throw new Error('older operation response rolled back the confirmed state');
          const earlier = snapshot(inFlight,'running');
          applyNodeResourceChanges(earlier,node.id,true);
          if (earlier.overview.containers[0].state !== 'exited' || earlier.overview.running_count !== 0) throw new Error('snapshot collected before the operation rolled back its result');
          const imageID = 'sha256:' + 'e'.repeat(64);
          const imageSnapshot = {generation:node.generation,overview:{section_times:{images:before},images:[{full_id:imageID}],image_count:3}};
          nodeSnapshot = structuredClone(imageSnapshot);
          rememberNodeResourceChange(node,'images',imageID,null,observedAt);
          if (nodeSnapshot.overview.image_count !== 2) throw new Error('confirmed image removal did not update overview');
          applyNodeResourceChanges(imageSnapshot,node.id);
          applyNodeResourceChanges(imageSnapshot,node.id);
          if (imageSnapshot.overview.image_count !== 2) throw new Error('stale snapshot rolled back or double-counted the image removal');
          nodeSnapshot = snapshot(before,'exited');
          const later = snapshot(after,'running');
          applyNodeResourceChanges(later,node.id,true);
          if (later.overview.containers[0].state !== 'running') throw new Error('post-operation inventory did not take priority');
          rememberNodeResourceChange(node,'containers',target,{state:'exited'},observedAt);
          nodeResourceChanges.get('containers/' + target).until = Date.now() - 1;
          rememberNodeResourceChange(node,'containers','b'.repeat(64),{state:'running'},observedAt);
          if (!applyNodeResourceChanges(snapshot(before,'running'),node.id,true)) throw new Error('expiry did not request a redraw for the same snapshot');
        } finally {
          nodeSnapshot = saved;
          nodeResourceChanges.clear();
        }
      })();
    `);
    await evaluate("document.querySelector('#node-resource-nav a[data-category=containers]').click()");
    await until("document.querySelector('#resource-view table')");
    await evaluate(`
      window.deploymentHistoryFetch = window.fetch;
      window.deploymentHistoryCalls = [];
      window.fetch = (path,options) => {
        if (!path.startsWith('/api/v1/nodes/local/container-deployment-runs/edge-proxy?')) return deploymentHistoryFetch(path,options);
        const query = new URL(path,location.origin).searchParams;
        deploymentHistoryCalls.push(Object.fromEntries(query));
        if (window.removedRun && query.has('after')) return Promise.resolve(Response.json({items:[],total_pages:1}));
        if (window.removedRun) return Promise.resolve(Response.json({items:[{id:'latest-run',source:'webhook'}],total_pages:1}));
        return Promise.resolve(Response.json(query.has('after') ?
          {total_pages:2,items:[{id:'old-run',image:'nginx:old',source:'manual',state:'succeeded',created_at:'2026-01-01T10:00:00Z'}]} :
          {total_pages:2,items:[{id:'latest-run',image:'nginx:new',source:'webhook',state:'succeeded',created_at:'2026-01-01T11:00:00Z'}],next:'cursor-2'}));
      };
      [...document.querySelectorAll('#resource-view .container-name-link, #resource-view tbody a')].find(link=>link.textContent.trim()==='edge-proxy').click();
    `);
    await until("document.querySelector('#resource-view a[href$=\"/deployments\"]')");
    await evaluate("document.querySelector('#resource-view a[href$=\"/deployments\"]').click()");
    await until("document.querySelector('.deployment-runs')?.textContent.includes('latest-run')");
    assert.equal(await evaluate("document.querySelector('.deployment-runs .table-page-count').textContent"),'第 1 页 / 共 2 页');
    for (const width of [390,1600,1440]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width === 390},sessionId);
      assert.ok(await evaluate(`(() => {
        const view = document.getElementById('maintenance-page').getBoundingClientRect();
        const panel = document.querySelector('.deployment-runs');
        const box = panel.getBoundingClientRect();
        const footer = panel.querySelector('.table-pagination');
        const count = footer.firstElementChild.getBoundingClientRect();
        const actions = footer.lastElementChild.getBoundingClientRect();
        const first = panel.querySelector('tbody th');
        return Math.abs(box.width-view.width) <= 2 && count.right <= actions.left &&
          Math.abs(count.top + count.height/2 - actions.top - actions.height/2) < 2 &&
          box.right-actions.right < 24 && count.left-box.left < 24 &&
          getComputedStyle(first).color === getComputedStyle(first.closest('table')).color &&
          getComputedStyle(first).backgroundColor === 'rgba(0, 0, 0, 0)';
      })()`),'full-width table, neutral ID and aligned pagination at '+width);
    }
    await checkFirstColumn('.deployment-runs tbody tr > :first-child');
    await screenshot('container-deployment-history');
    assert.match(await evaluate("document.querySelector('.deployment-runs').textContent"),/Webhook/);
    assert.equal(await evaluate("[...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='上一页').disabled"),true);
    await evaluate("[...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='下一页').click()");
    await until("document.querySelector('.deployment-runs').textContent.includes('old-run')");
    assert.equal(await evaluate("document.querySelector('.deployment-runs .table-page-count').textContent"),'第 2 页 / 共 2 页');
    await evaluate("[...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='刷新记录').click()");
    await until("deploymentHistoryCalls.length === 3 && !document.querySelector('.deployment-runs .table-pagination button').disabled");
    assert.equal(await evaluate("deploymentHistoryCalls.at(-1).after"),'cursor-2');
    assert.equal(await evaluate("deploymentHistoryCalls[0].limit"),'20');
    assert.equal(await evaluate("[...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='下一页').disabled"),true);
    await evaluate("[...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='上一页').click()");
    await until("document.querySelector('.deployment-runs').textContent.includes('latest-run')");
    await evaluate("[...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='下一页').click()");
    await until("document.querySelector('.deployment-runs').textContent.includes('old-run')");
    await evaluate("window.removedRun = true; [...document.querySelectorAll('.deployment-runs button')].find(b=>b.textContent==='刷新记录').click()");
    await until("document.querySelector('.deployment-runs .table-page-count').textContent === '第 1 页 / 共 1 页' && document.querySelector('.deployment-runs').textContent.includes('latest-run')");
    assert.ok(await evaluate("[...document.querySelectorAll('.deployment-runs .table-pagination button')].every(b=>b.disabled)"));
    await evaluate("document.getElementById('maintenance-back').click()");
    await until("!document.getElementById('maintenance-page').getClientRects().length");
    await evaluate("window.fetch = deploymentHistoryFetch; document.querySelector('#node-resource-nav a[data-category=containers]').click()");
    await until("document.querySelector('#resource-view table')");
    const rowHeight = await evaluate("document.querySelector('#resource-view tbody tr').getBoundingClientRect().height");
    const rowCells = rowHeight > 44 && await evaluate(`[...document.querySelector('#resource-view tbody tr').cells].map(cell => {
      const box = cell.getBoundingClientRect();
      return [cell.textContent,box.width,box.height,[...cell.children].map(node=>[node.tagName,node.getBoundingClientRect().width,node.getBoundingClientRect().height])];
    })`);
    const firstRowY = () => evaluate("document.querySelector('.container-list tbody tr').getBoundingClientRect().top");
    const unselectedY = await firstRowY();
    console.log('Container first row at 1440 × 900:',unselectedY,'px');
    assert.ok(unselectedY <= 240, 'first container row starts at ' + unselectedY);
    assert.equal(await evaluate("document.querySelector('.container-bulk-bar').hidden"),true);
    assert.ok(await evaluate(`(() => {
      const cell = document.querySelector('.container-list tbody tr td:nth-child(9)');
      const time = cell.querySelector('time');
      return time.getClientRects().length === 1 && time.getBoundingClientRect().right <= cell.getBoundingClientRect().right;
    })()`),'desktop creation time fits its column on one line');
    assert.ok(rowHeight <= 44, 'compact container rows: ' + rowHeight + ' px ' + JSON.stringify(rowCells));
    assert.ok(await evaluate("document.querySelector('.container-list button[aria-label=\"删除容器\"]')?.disabled"),'running and Compose containers explain why deletion is disabled');
    assert.ok(await evaluate(`[...document.querySelectorAll('.container-list input[type=checkbox]')].every(box => {
      const rect = box.getBoundingClientRect();
      return rect.width >= 20 && rect.height >= 20;
    })`),'container checkboxes are legible on desktop');
    await evaluate(`
      const firstBox = document.querySelector('[data-container-select]');
      firstBox.closest('label').click();
      if (!firstBox.checked || !document.querySelector('.container-list thead input').indeterminate) throw new Error('label does not toggle partial selection');
      if (document.querySelector('.container-bulk-bar').hidden) throw new Error('batch toolbar missing after selection');
    `);
    assert.equal(await firstRowY(),unselectedY);
    await evaluate("document.querySelector('.container-list thead input').click()");
    assert.ok(await evaluate("[...document.querySelectorAll('[data-container-select]')].every(box=>box.checked)"));
    await evaluate("document.querySelector('.container-list thead input').click()");
    await evaluate(`
      window.preBatchSnapshot = structuredClone(nodeSnapshot);
      window.observedBatchAt = new Date(Date.now()+1000).toISOString();
      const selected = [...document.querySelectorAll('#resource-view [data-container-select]')];
      window.batchFetch = window.fetch;
      window.batchRequests = [];
      window.fetch = (path,options) => {
        const endpoint = '/api/v1/nodes/local/operations';
        if (path === endpoint && options?.method === 'POST') {
          const command = JSON.parse(options.body);
          batchRequests.push(command);
          const id = (command.target[0] === 'a' ? 'e' : 'f').repeat(32);
          return Promise.resolve(Response.json(command.target[0] === 'a' ? {
            id,state:'succeeded',action:command.action,result:{container:{full_id:command.target,state:'exited',state_observed_at:observedBatchAt}}
          } : {id,state:'queued',action:command.action}));
        }
        if (path === endpoint + '/' + 'f'.repeat(32)) return new Promise(resolve => {
          window.finishBatch = () => resolve(Response.json({id:'f'.repeat(32),state:'succeeded',action:'container.stop',
            result:{container:{full_id:'c'.repeat(64),state:'exited',state_observed_at:observedBatchAt}}}));
        });
        return batchFetch(path,options);
      };
      for (const item of selected) item.click();
      [...document.querySelectorAll('.container-bulk-bar button')].find(button => button.textContent === '批量停止所选').click();
    `);
    assert.equal(await evaluate("document.getElementById('management-title').textContent"),'批量停止 2 个容器');
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.batch-operation-name')].map(node=>node.textContent).sort()"),['edge-proxy','test-web']);

    // Exercise the same dialog at the height of a long selection without
    // submitting synthetic containers to the batch executor.
    await evaluate(`(() => {
      const list = document.querySelector('.batch-operation-list');
      for (let i=0; i<48; i++) {
        const row = list.firstElementChild.cloneNode(true);
        row.dataset.layoutFixture = '';
        row.firstElementChild.textContent = 'worker-' + i;
        list.append(row);
      }
    })()`);
    for (const [width,height] of [[1440,900],[390,640],[740,360]]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width===390},sessionId);
      assert.deepEqual(await evaluate(`(() => {
        const dialog = document.querySelector('#management-dialog');
        const list = dialog.querySelector('.batch-operation-list');
        const area = list.parentElement;
        const before = window.scrollY;
        area.scrollTop = area.scrollHeight;
        const visible = el => {
          const r = el.getBoundingClientRect();
          return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight;
        };
        return [area.scrollTop>0,list.scrollHeight<=list.clientHeight+1,
          dialog.scrollHeight<=dialog.clientHeight+1,visible(list.lastElementChild),
          visible(dialog.querySelector('.dialog-close')),visible(dialog.querySelector('#management-content button')),
          window.scrollY===before,getComputedStyle(document.documentElement).overflowY==='hidden'];
      })()`),Array(8).fill(true),'one scroll area with reachable batch actions at ' + width + 'x' + height);
    }
    await evaluate("document.querySelectorAll('[data-layout-fixture]').forEach(row=>row.remove())");
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await screenshot('container-batch');
    await evaluate("[...document.querySelectorAll('#management-content button')].find(button => button.textContent === '确认批量停止').click()");
    await until("typeof window.finishBatch === 'function'");
    assert.equal(await evaluate("[...document.querySelectorAll('.container-list tbody tr')].filter(row=>row.textContent.includes('已停止')).length"),1,
      'the first confirmed row updates while the second job is still running');
    assert.equal(await evaluate("[...document.querySelectorAll('.batch-operation-list a')].filter(link=>link.getAttribute('href').includes('/operations/')).length"),2,
      'each submitted container links to its own operation record');
    assert.deepEqual(await evaluate("batchRequests.map(command=>command.target).sort()"),['a'.repeat(64),'c'.repeat(64)]);
    assert.deepEqual(await evaluate(`(() => {
      const close = document.querySelector('.dialog-close');
      return [close.textContent.trim(), close.getAttribute('aria-label'), close.querySelector('svg')?.getAttribute('aria-hidden')];
    })()`),['','关闭','true']);
    await evaluate("document.querySelector('.dialog-close').click(); finishBatch(); true");
    await until("[...document.querySelectorAll('.container-list tbody tr')].filter(row=>row.textContent.includes('已停止')).length === 2");
    assert.equal(await evaluate('nodeSnapshot.overview.running_count'),0,
      'the closed dialog applies the last confirmed result to the overview before inventory refresh');
    await evaluate("window.fetch = batchFetch; nodeResourceChanges.clear(); nodeSnapshot = preBatchSnapshot; renderWorkspaceBody()");
    await until("!document.getElementById('management-dialog').open");
    await evaluate(`
      window.removalCalls = [];
      window.removalFetch = window.fetch;
      window.fetch = (path,options) => {
        if (path === '/api/v1/nodes/local/operations' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          if (['container.remove','compose.remove'].includes(body.action)) {
            removalCalls.push(body);
            return Promise.resolve(Response.json({id:'remove-test',action:body.action,state:'succeeded'}));
          }
        }
        return removalFetch(path,options);
      };
      var stopped = {full_id:'d'.repeat(64),name:'stopped-test',state:'exited',mounts:[{type:'volume',name:'test-data'},{type:'bind',source:'/srv/host-data'}]};
      containerRemoveButton(nodeById('local'),stopped).click();
    `);
    assert.equal(await evaluate("document.querySelector('#management-content input[name=remove_volumes]')"),null);
    assert.match(await evaluate("document.getElementById('management-content').textContent"),/test-data/);
    assert.match(await evaluate("document.getElementById('management-content').textContent"),/宿主机绑定目录.*\/srv\/host-data.*保留/);
    assert.deepEqual(await evaluate(`(() => {
      const area = document.querySelector('.dialog-body');
      const list = area.querySelector('.removal-items');
      const clones = Array.from({length:60},() => list.firstElementChild.cloneNode(true));
      list.append(...clones);
      try {
        area.scrollTop = area.scrollHeight;
        const close = document.querySelector('.dialog-close').getBoundingClientRect();
        const confirm = area.querySelector('#management-content button:last-of-type');
        return [area.scrollTop > 0,list.scrollHeight <= list.clientHeight + 1,close.top >= 0,
          confirm.getBoundingClientRect().bottom <= innerHeight];
      } finally {
        clones.forEach(item=>item.remove());
        area.scrollTop = 0;
      }
    })()`),[true,true,true,true],'long removal lists share the dialog scroll area');
    assert.equal(await evaluate('removalCalls.length'),0,'container removal requires confirmation');
    await evaluate("[...document.querySelectorAll('#management-content button')].find(button=>button.textContent==='确认删除容器').click()");
    await until("document.getElementById('management-status').textContent.includes('操作成功')");
    assert.deepEqual(await evaluate('removalCalls[0]'),{action:'container.remove',target:'d'.repeat(64),generation:1});
    await evaluate(`
      document.getElementById('management-dialog').close();
      composeRemoveButton(nodeById('local'),'cleanup-stack',[{compose_project:'cleanup-stack',mounts:[{type:'volume',name:'test-data'}]}]).click();
    `);
    assert.equal(await evaluate("document.querySelector('#management-content input[name=remove_volumes]')"),null);
    assert.equal(await evaluate('removalCalls.length'),1,'Compose removal requires confirmation');
    assert.match(await evaluate("document.getElementById('management-content').textContent"), /网络及 Compose 源文件保留/);
    await evaluate(`
      [...document.querySelectorAll('#management-content button')].find(button=>button.textContent==='确认删除项目').click();
    `);
    await until("document.getElementById('management-status').textContent.includes('操作成功')");
    assert.deepEqual(await evaluate('removalCalls[1]'),{action:'compose.remove',target:'cleanup-stack',generation:1});
    assert.equal(await evaluate("document.querySelector('#management-content a[href=\"/node/local/networks\"]')?.textContent"), '前往网络列表');
    await evaluate("document.getElementById('management-dialog').close();window.fetch=removalFetch");
    // The viewport checks use synthetic port bindings across multiple renders.
    // Let any in-flight inventory read finish before isolating this snapshot.
    await evaluate("Object.defineProperty(document,'hidden',{configurable:true,value:true})");
    await until("!pendingNodeRead");
    await evaluate(`
      window.beforePortMappings = nodeSnapshot;
      nodeSnapshot = structuredClone(nodeSnapshot);
      // Operation-triggered refreshes can still read inventory while the tab is hidden.
      // Serve the same fixture to those reads so a slow viewport check cannot lose its ports.
      const beforePortFetch = window.fetch;
      const portResourcesPath = '/api/v1/nodes/' + encodeURIComponent(nodeSnapshot.agent) + '/resources';
      window.fetch = (path,options) => path === portResourcesPath
        ? Promise.resolve(Response.json(nodeSnapshot,{headers:{ETag:'port-fixture'}}))
        : beforePortFetch(path,options);
      nodeSnapshot.overview.containers.find(item=>item.name==='test-web').ports = [{private:9000,protocol:'tcp'}];
      nodeSnapshot.overview.containers.find(item=>item.name==='edge-proxy').ports = [
        {ip:'::',public:8080,private:80,protocol:'tcp'},
        {ip:'0.0.0.0',public:8080,private:80,protocol:'tcp'},
        {ip:'::',public:8080,private:80,protocol:'udp'},
        {ip:'127.0.0.1',public:8081,private:80,protocol:'tcp'},
        {ip:'2001:db8::1',public:5353,private:53,protocol:'udp'},
        {private:9999,protocol:'tcp'}
      ];
      renderWorkspaceBody();
    `);
    await evaluate(`
      const row = nodeSnapshot.overview.containers.find(item=>item.name==='edge-proxy');
      const repository = 'registry.example:5000/maxtan/spic-nav';
      row.image = repository + '@sha256:' + '1'.repeat(64);
      row.image_id = 'sha256:' + '2'.repeat(64);
      nodeSnapshot.overview.images.push({full_id:row.image_id, version:'0.1.2', tags:[], digests:[row.image]});
      document.getElementById('container-search').value = 'spic-nav:0.1.2';
      renderWorkspaceBody();
    `);
    assert.equal(await evaluate("document.querySelector('.container-list .container-image')?.textContent"),'spic-nav:0.1.2');
    assert.equal(await evaluate("document.querySelector('.container-list .container-image')?.title"),'registry.example:5000/maxtan/spic-nav@sha256:'+'1'.repeat(64));
    await evaluate(`
      const pinnedImage = nodeSnapshot.overview.images.at(-1);
      delete pinnedImage.version;
      pinnedImage.tags = ['other.example/spic-nav:9.9.9',repository+':latest',repository+':0.1.2'];
      renderWorkspaceBody();
    `);
    assert.equal(await evaluate("document.querySelector('.container-list .container-image')?.textContent"),'spic-nav:0.1.2');
    await evaluate(`
      pinnedImage.tags.push(repository+':0.1.1');
      document.getElementById('container-search').value = row.image;
      renderWorkspaceBody();
    `);
    assert.equal(await evaluate("document.querySelector('.container-list .container-image')?.textContent"),'registry.example:5000/maxtan/spic-nav@sha256:'+'1'.repeat(64));
    await evaluate("document.getElementById('container-search').value = ''; renderWorkspaceBody()");
    const expectedPortMappings = ['8080:80','[::]:8080:80/udp','127.0.0.1:8081:80','[2001:db8::1]:5353:53/udp'];
    const visiblePorts = selector => evaluate(`[...document.querySelectorAll('${selector}')].filter(el=>el.getClientRects().length).map(el=>el.textContent)`);
    assert.ok(await evaluate("[...document.querySelectorAll('.container-list th')].some(th=>th.innerText==='端口映射')"), 'desktop lists published ports in their own column');
    assert.deepEqual(await visiblePorts('.container-list .container-ports span'),expectedPortMappings);
    assert.deepEqual(await visiblePorts('.container-list .container-ports-mobile span'),[]);
    assert.equal(await evaluate("document.querySelector('.container-list tbody tr:first-child .container-ports').textContent"),'—');
    assert.equal(await evaluate("document.querySelector('.container-list tbody time')?.dateTime"),new Date(1730457600*1000).toISOString());
    assert.equal(await evaluate("document.querySelector('.container-list tbody tr:has(a[title=\"edge-proxy\"]) td:nth-child(9)')?.textContent"),'—','older Agent snapshots show an unknown creation time');
    assert.equal(await evaluate("document.getElementById('overview-protocol').hidden"),true,'resource lists omit node protocol details');
    await checkFirstColumn('.container-list tbody tr > :nth-child(-n+2)');
    await screenshot('containers');
    for (const width of [1920,1440,1024,768,720,390]) {
      const height = width === 720 ? 450 : 900;
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:width === 390},sessionId);
      const layout = await evaluate(`(() => {
        const table = document.querySelector('.container-list');
        const row = table.querySelector('tbody tr').getBoundingClientRect();
        return {page:document.documentElement.scrollWidth,client:innerWidth,table:table.scrollWidth,
          tableWidth:table.clientWidth,top:row.top,actions:table.querySelector('.row-actions-toggle').getClientRects().length};
      })()`);
      assert.ok(layout.page <= layout.client && layout.table <= layout.tableWidth + 1, 'container list width ' + width + ': ' + JSON.stringify(layout));
      const creationVisible = await evaluate("[...document.querySelectorAll('.container-list tbody time')].filter(el=>el.getClientRects().length).length");
      assert.equal(creationVisible,1,'creation time visible once at '+width);
      if (width >= 1024) {
        assert.ok(await evaluate(`(() => {
          const cells = [...document.querySelector('.container-list tbody tr').cells];
          const range = document.createRange();
          range.selectNodeContents(cells[7]);
          return cells[5].clientWidth<=140 && range.getClientRects().length===1 && cells[7].scrollWidth<=cells[7].clientWidth+1;
        })()`),'ports stay compact and memory fits on one line at '+width);
      }
      if (width >= 1440) assert.ok(layout.top <= 240, 'first row at ' + width + ': ' + layout.top);
      assert.equal(Boolean(layout.actions),width <= 860);
      await evaluate("document.querySelector('[data-container-select]').click()");
      assert.equal(await firstRowY(),layout.top,'selecting does not move rows at ' + width);
      await evaluate("document.querySelector('[data-container-select]').click()");
    }
    assert.equal(await evaluate("Array.from(document.querySelectorAll('.workspace-location, #environment-path')).filter(path => path.getClientRects().length).length"), 1, 'one visible resource breadcrumb');
    assert.equal(await evaluate("document.getElementById('workspace-section').pathname"), '/environments');
    await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true}, sessionId);
    assert.ok(await evaluate("document.querySelector('.workspace-location').getClientRects().length"), 'mobile breadcrumb remains visible');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.ok(await evaluate("document.querySelector('.container-list').scrollWidth <= document.querySelector('.container-list').clientWidth + 1"), 'compact container list fits the viewport');
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.container-list th:nth-child(4)')).display"),'none');
    assert.ok(await evaluate("document.querySelector('.container-list a[aria-label=\"查看日志\"]').getBoundingClientRect().width >= 44"), 'mobile log shortcut stays visible and tappable');
    await evaluate("document.querySelector('.row-actions-toggle').click()");
    assert.ok(await evaluate("document.querySelector('.container-list a[aria-label=\"进入终端\"]').getBoundingClientRect().width >= 44"), 'mobile terminal action is reachable');
    assert.ok(await evaluate("[...document.querySelector('.container-row-secondary').children].every(button => button.offsetTop === 0)"), 'expanded actions share a single row');
    await screenshot('mobile-container-actions');
    await evaluate("document.querySelector('.container-list a[aria-label=\"进入终端\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    assert.equal(await evaluate("document.activeElement.matches('.row-actions-toggle[aria-expanded=false]')"),true);
    assert.deepEqual(await visiblePorts('.container-list .container-ports span'),[]);
    assert.deepEqual(await visiblePorts('.container-list .container-ports-mobile span'),[]);
    assert.deepEqual(await evaluate(`(() => {
      const summary = document.querySelector('.container-ports-mobile summary');
      return [summary.textContent,summary.getAttribute('aria-label').includes('另有 3 个'),summary.getBoundingClientRect().height >= 44];
    })()`),['8080:80 +3',true,true]);
    assert.deepEqual(await evaluate(`(() => {
      const selector = '.container-ports-mobile summary';
      const summary = document.querySelector(selector);
      summary.click();
      const opened = summary.parentElement.open;
      renderWorkspaceBody();
      const restored = document.querySelector(selector);
      return [opened,restored?.parentElement.open,restored?.dataset.resourceFocus === summary.dataset.resourceFocus];
    })()`),[true,true,true],'refresh preserves expanded port mappings');
    await until("document.querySelector('.container-ports-mobile[open] > span')?.getClientRects().length");
    assert.deepEqual(await visiblePorts('.container-list td:nth-child(2) .container-ports-mobile span'),expectedPortMappings.slice(1));
    await evaluate("document.querySelector('.container-ports-mobile summary').click()");
    assert.ok(await evaluate(`[...document.querySelectorAll('.container-list input[type=checkbox]')].every(box => {
      const hit = box.closest('label')?.getBoundingClientRect();
      return hit && hit.width >= 44 && hit.height >= 44;
    })`),'container selection has a 44px touch target');
    await screenshot('containers-mobile');
    await evaluate('window.fetch = beforePortFetch; nodeSnapshot = beforePortMappings; delete document.hidden; renderWorkspaceBody()');
    await evaluate("document.getElementById('sidebar-toggle').click()");
    assert.ok(await evaluate("document.getElementById('resource-node').getBoundingClientRect().height >= 44"), 'mobile node selector touch target');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await evaluate("document.getElementById('sidebar-toggle').click()");
    await evaluate("document.getElementById('workspace-node').click()");
    await until("location.pathname === '/node/local/overview' && document.querySelector('.inventory-tile')");
    await evaluate("document.querySelector('.inventory-tile').click()");
    await until("document.querySelector('#resource-view table')");
    await send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false}, sessionId);
    assert.ok(await firstRowY() <= 240);
    await evaluate("var searchContainers=document.getElementById('container-search'); searchContainers.value='no-match'; searchContainers.dispatchEvent(new Event('input'))");
    assert.equal(await evaluate("document.querySelectorAll('#resource-view tbody tr').length"), 0);
    await evaluate("document.querySelector('.container-empty button').click()");
    assert.equal(await evaluate("searchContainers.value"),'');
    await evaluate("searchContainers.value='test-web'; searchContainers.dispatchEvent(new Event('input'))");
    assert.equal(await evaluate("document.querySelectorAll('#resource-view tbody tr').length"), 1);
    assert.match(await evaluate("document.getElementById('container-list-count').textContent"), /^1 \/ [1-9]\d*$/);
    await evaluate("document.querySelector('#resource-view tbody tr a[href$=\"/monitor\"]').click()");
    await until("!document.getElementById('monitoring').hidden && document.getElementById('monitor-title').textContent === '容器监控'");
    assert.equal(await evaluate("document.querySelector('#node-resource-nav [aria-current=page]').dataset.category"), 'containers');
    assert.equal(await evaluate("document.getElementById('monitor-back').pathname"),'/node/local/containers');
    await evaluate("document.getElementById('monitor-back').click()");
    await until("location.pathname === '/node/local/containers' && document.querySelector('.container-list')");
    await evaluate("document.querySelector('#resource-view .container-name').click()");
    await until("document.getElementById('container-heading')?.textContent === 'test-web'");
    assert.equal(await evaluate("document.querySelector('.container-action-panel h3')?.textContent"), '容器操作');
    assert.equal(await evaluate("document.getElementById('node-context')?.hidden"),true);
    assert.equal(await evaluate("document.getElementById('reload-container-detail')?.getAttribute('aria-label')"),'刷新容器详情');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.container-action-groups [role=group]'), group => group.getAttribute('aria-label'))"), ['运行','配置与部署']);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.container-action-groups')).display"),'flex');
    assert.ok(await evaluate("[...document.querySelectorAll('.container-action-groups a')].some(link => link.textContent === '管理 Compose 项目' && link.getClientRects().length && link.pathname.includes('/compose/'))"));
    assert.equal(await evaluate("document.querySelector('.container-removal-group')"),null);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.container-samples .snapshot-facts')).display"),'grid');
    assert.equal(await evaluate("document.querySelector('.container-work-heading h1')?.textContent"),'test-web');
    assert.equal(await evaluate("document.querySelector('.container-diagnostics')?.getAttribute('aria-label')"),'容器诊断');
    const sampleMemory = await evaluate("[...document.querySelectorAll('.container-samples dt')].find(dt => dt.textContent === '内存').nextElementSibling.textContent");
    assert.equal(sampleMemory,'1.0 MiB','a missing memory limit leaves the measured usage visible');
    await screenshot('container-detail');
    const containerHash = await evaluate('location.pathname');
    assert.equal(await evaluate("document.querySelector('.container-work-heading a[href$=\"/term\"]')?.pathname"), containerHash + '/term');
    await evaluate(`
      window.nativeTerminalSocket = window.WebSocket;
      window.terminalCloseCount = 0;
      window.WebSocket = class {
        readyState = 0;
        constructor(url) { window.terminalSocketURL = url; window.terminalSocket = this; }
        close() { window.terminalCloseCount++; }
      };
      document.querySelector('.container-work-heading a[href$="/term"]').click();
    `);
    await until("!document.getElementById('container-terminal-page').hidden && window.terminalSocketURL?.includes('/terminal?')");
    assert.equal(await evaluate("document.getElementById('container-terminal-exit')?.textContent"),'退出终端');
    await evaluate(`
      terminalSocket.onmessage({data:'{"ready":true}'});
      terminalSocket.onmessage({data:new TextEncoder().encode('最后一行').buffer});
      terminalSocket.onmessage({data:'{"eof":true}'});
      terminalSocket.onclose();
    `);
    assert.match(await evaluate("document.getElementById('container-terminal-status').textContent"),/退出码 0/);
    assert.equal(await evaluate("document.getElementById('container-terminal-output').hidden"),false);
    assert.equal(await evaluate("document.getElementById('node-context').hidden"),true);
    await until("document.querySelector('#container-terminal-output .xterm-rows')?.textContent.includes('最后一行')");
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('#container-terminal-output .xterm-rows span')).color`),'rgb(220, 227, 234)');
    await screenshot('container-terminal');
    await evaluate("document.getElementById('container-terminal-exit').click(); window.WebSocket = window.nativeTerminalSocket");
    await until("document.getElementById('container-terminal-page').hidden && document.getElementById('container-heading')?.textContent === 'test-web'");
    assert.equal(await evaluate('location.pathname'),containerHash);
    assert.equal(await evaluate('terminalCloseCount'),1);
    await evaluate("document.querySelector('.container-work-heading .resource-back').click()");
    await until("location.pathname === '/node/local/containers' && document.querySelector('.container-list')");
    assert.equal(await evaluate("document.getElementById('container-search').value"),'test-web');
    assert.equal(await evaluate("document.activeElement.dataset.resourceFocus"),'a'.repeat(64) + ':details');
    await evaluate("document.activeElement.click()");
    await until("document.getElementById('container-heading')?.textContent === 'test-web'");
    assert.equal(await evaluate("document.querySelector('.container-work-heading a[href$=\"/monitor\"]')?.pathname"), containerHash + '/monitor');
    assert.equal(await evaluate("document.querySelector('.container-action-panel a[href$=\"/compose/test-stack/edit\"]')?.textContent"), '查看 Compose 源文件');
    await evaluate(`
      window.detailConfigurationReads = 0;
      window.holdDetailConfiguration = true;
      window.containerDetailFetch = window.fetch;
      window.fetch = (path, options) => {
        if (path === '/api/v1/nodes/local/operations' && options?.method === 'POST' &&
            JSON.parse(options.body).action === 'container.edit-config') {
          detailConfigurationReads++;
          if (holdDetailConfiguration) {
            window.heldDetailSignal = options.signal;
            return new Promise((_resolve,reject) => options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}));
          }
          return Promise.resolve(Response.json({id:'detail-config',state:'succeeded',result:{edit_config:{
            environment:{APP_TEXT:'line one\\nline two',EMPTY:'',UNSET:null,VERY_LONG_ENVIRONMENT_VARIABLE_NAME_WITH_NO_BREAKS:'x'.repeat(200)},
            labels:{'app.owner':'platform','org.opencontainers.image.very-long-metadata-key-for-layout':'y'.repeat(200)}
          }}}));
        }
        return containerDetailFetch(path,options);
      };
      clearContainerConfiguration();
      renderWorkspaceBody();
    `);
    assert.equal(await evaluate('detailConfigurationReads'),0);
    await evaluate(`
      const tab = document.getElementById('container-tab-summary');
      tab.focus();
      tab.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));
    `);
    assert.equal(await evaluate("document.activeElement.id"),'container-tab-config');
    assert.equal(await evaluate("document.getElementById('container-tab-summary').getAttribute('aria-selected')"),'true');
    assert.equal(await evaluate('detailConfigurationReads'),0);
    await evaluate("document.querySelector('#container-panel-summary').focus()");
    assert.equal(await evaluate("document.querySelector('.container-tab[tabindex=\"0\"]').id"),'container-tab-summary');
    await evaluate("document.getElementById('container-tab-config').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',windowsVirtualKeyCode:13},sessionId);
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13},sessionId);
    assert.equal(await evaluate('location.pathname'),containerHash + '/config');
    await until("window.heldDetailSignal && document.querySelector('#container-panel-config [role=status]')");
    await evaluate("document.getElementById('container-tab-summary').click()");
    await until("heldDetailSignal.aborted && !document.querySelector('.container-configuration')");
    await evaluate("window.holdDetailConfiguration = false; window.detailConfigurationReads = 0; document.getElementById('container-tab-config').click()");
    await until("document.querySelector('.container-configuration dd')?.textContent.includes('line one')");
    assert.equal(await evaluate("document.querySelector('.container-configuration dd').textContent"), 'line one\nline two');
    assert.match(await evaluate("document.querySelector('.container-configuration').textContent"), /app\.ownerplatform/);
    const configurationRowsFit = stacked => evaluate(`([...document.querySelectorAll('.container-configuration .snapshot-facts > div')].every(row => {
      const [key,value] = row.children;
      const text = document.createRange();
      text.selectNodeContents(key);
      const keyText = text.getBoundingClientRect(), valueBox = value.getBoundingClientRect();
      return key.scrollWidth <= key.clientWidth + 1 && value.scrollWidth <= value.clientWidth + 1 &&
        (${stacked} ? keyText.bottom <= valueBox.top : keyText.right <= valueBox.left);
    }))`);
    assert.equal(await configurationRowsFit(false), true, 'long keys and values stay in their desktop columns');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.ok(await evaluate("[...document.querySelectorAll('.container-tab')].every(t => t.getBoundingClientRect().height >= 44 && getComputedStyle(t).borderTopStyle === 'none' && getComputedStyle(t).backgroundColor === 'rgba(0, 0, 0, 0)') && document.querySelector('.container-tabs').scrollWidth === document.querySelector('.container-tabs').clientWidth"),'all mobile detail tabs fit with touch targets');
    await screenshot('container-tabs-mobile');
    assert.equal(await configurationRowsFit(true), true, 'narrow layouts stack environment and label keys above their values');
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate("renderWorkspaceBody()");
    assert.equal(await evaluate("document.querySelector('.container-configuration').open && detailConfigurationReads === 1"), true);
    await screenshot('container-config');
    await evaluate("document.querySelector('.container-configuration summary').click()");
    await until("!document.querySelector('.container-configuration').textContent.includes('line one')");
    await evaluate("window.fetch = containerDetailFetch");
    await evaluate(`
      window.fetch = (path, options) => {
        if (path === '/api/v1/nodes/local/operations' && options?.method === 'POST' &&
            JSON.parse(options.body).action === 'container.restart') {
          return Promise.resolve(Response.json({id:'c'.repeat(32),action:'container.restart',state:'failed',error:'Docker container no longer exists on this node'}));
        }
        return containerDetailFetch(path,options);
      };
      [...document.querySelectorAll('.container-action-panel button')].find(button => button.textContent === '重启').click();
      [...document.querySelectorAll('#management-content button')].find(button => button.textContent === '确认重启').click();
    `);
    await until("document.getElementById('management-status').textContent.includes('容器 ID 已不在目标节点')");
    assert.ok(await evaluate("[...document.querySelectorAll('#management-content a')].some(link=>link.pathname === '/node/local/containers')"));
    assert.ok(await evaluate("[...document.querySelectorAll('#management-content a')].some(link=>link.pathname === '/node/local/operations/' + 'c'.repeat(32))"));
    await evaluate("document.getElementById('management-dialog').close(); window.fetch = containerDetailFetch");
    await evaluate(`
      window.fetch = (path, options) => {
        if (path === '/api/v1/nodes/local/operations' && options?.method === 'POST' &&
            JSON.parse(options.body).action === 'container.restart') return Promise.reject(new TypeError('connection lost'));
        return containerDetailFetch(path,options);
      };
      [...document.querySelectorAll('.container-action-panel button')].find(button => button.textContent === '重启').click();
      [...document.querySelectorAll('#management-content button')].find(button => button.textContent === '确认重启').click();
    `);
    await until("document.getElementById('management-status').textContent.includes('未收到提交确认')");
    assert.equal(await evaluate("document.querySelector('#management-content a').pathname"), '/node/local/operations');
    await evaluate("document.getElementById('management-dialog').close(); window.fetch = containerDetailFetch");
    await evaluate(`
      window.fetch = (path,options) => {
        if (path === '/api/v1/nodes/local/operations' && options?.method === 'POST') {
          const {action,target} = JSON.parse(options.body);
          if (['container.start','container.stop'].includes(action)) {
            const state = action === 'container.start' ? 'running' : 'exited';
            return Promise.resolve(Response.json({id:'lifecycle',action,state:'succeeded',result:{container:{full_id:target,state,
              health:state === 'exited' ? 'unhealthy' : '',state_observed_at:new Date().toISOString()}}}));
          }
        }
        return containerDetailFetch(path,options);
      };
      [...document.querySelectorAll('.container-action-panel button')].find(button => button.textContent === '停止').click();
      [...document.querySelectorAll('#management-content button')].find(button => button.textContent === '确认停止').click();
    `);
    await until("document.querySelector('.container-work-heading .status-pill')?.textContent === '已停止'");
    assert.ok((await evaluate('location.pathname')).startsWith(containerHash));
    assert.equal(await evaluate("document.getElementById('management-dialog').open"),false);
    assert.equal(await evaluate("document.querySelector('#resource-action-feedback:not([hidden])')?.textContent"),'容器停止操作已完成。');
    await evaluate("document.querySelector('.container-work-heading .resource-back').click()");
    await until("location.pathname === '/node/local/containers' && [...document.querySelectorAll('#resource-view tbody tr')].some(row => row.textContent.includes('test-web') && row.textContent.includes('已停止'))");
    await evaluate("document.querySelector('.container-list button[aria-label=\"启动 test-web\"]').click()");
    await until("document.getElementById('container-inline-status').textContent.includes('test-web · 已启动')");
    assert.equal(await evaluate("document.getElementById('management-dialog').open"),false);
    await until("location.pathname === '/node/local/containers' && [...document.querySelectorAll('#resource-view tbody tr')].some(row => row.textContent.includes('test-web') && row.textContent.includes('运行中'))");
    await evaluate("window.fetch = containerDetailFetch; history.pushState(null, '', " + JSON.stringify(containerHash) + "); dispatchEvent(new PopStateEvent('popstate'))");
    await until("document.getElementById('container-heading')?.textContent === 'test-web'");
    await evaluate("document.getElementById('container-tab-specs').click(); document.querySelector('.container-work-heading a[href$=\"/monitor\"]').click()");
    await until("!document.getElementById('monitoring').hidden");
    assert.equal(await evaluate("document.getElementById('monitor-back').pathname"),containerHash + '/specs');
    await screenshot('container-monitoring');
    await checkOpenSelect('#monitor-range','select-monitor-range');
    await evaluate("document.getElementById('monitor-back').click()");
    await until("document.getElementById('container-tab-specs')?.getAttribute('aria-selected') === 'true'");
    await evaluate("document.getElementById('container-tab-specs').click(); document.querySelector('#resource-view a[href*=\"/volumes/test-data\"]').click()");
    await until("document.querySelector('.maintenance-heading h1')?.textContent === 'test-data'");
    assert.ok(await evaluate(`(() => {
      const heading = document.querySelector('.maintenance-heading');
      const refresh = heading.querySelector('#reload-container-detail');
      return document.getElementById('node-context').hidden && refresh?.getAttribute('aria-label') === '刷新卷详情' &&
        refresh.getClientRects().length && heading.contains(document.getElementById('resource-status'));
    })()`),'the volume name, manual refresh and snapshot status share the detail heading');
    await screenshot('volume-detail');
    await evaluate(`
      window.beforeVolumeGrants = window.fetch;
      const resourceChoice = [...document.getElementById('resource-node').options].find(o=>o.value==='local');
      window.beforeGrantGeneration = resourceChoice.dataset.generation;
      resourceChoice.dataset.generation = '2';
      window.beforeGrantContact = nodeSnapshot.contact;
      nodeSnapshot.contact = 'offline';
      renderWorkspaceBody();
      window.grantsFixture = [];
      window.writtenGrants = [];
      window.fetch = (path,opts) => {
        if (path.startsWith('/api/v1/nodes/local/volumes/test-data/grants')) {
          if (opts?.method === 'PUT' || opts?.method === 'DELETE') {
            const body = JSON.parse(opts.body);
            writtenGrants.push({...body,method:opts.method});
            grantsFixture = opts.method === 'PUT' ? [body] : [];
            return Promise.resolve(new Response(null,{status:204}));
          }
          return Promise.resolve(Response.json({items:grantsFixture}));
        }
        if (path === '/api/v1/ci/targets') return Promise.resolve(Response.json({items:[
          {node:'edge',generation:1,project:'app',target:'elsewhere',instance_id:'foreign'},
          {node:'local',generation:2,project:'app',target:'old',instance_id:'old'}],next:'cursor'}));
        if (path === '/api/v1/ci/targets?after=cursor') return Promise.resolve(Response.json({items:[
          {node:'local',generation:1,project:'app',target:'prod',instance_id:'instance'}]}));
        return beforeVolumeGrants(path,opts);
      };
      [...document.querySelectorAll('#resource-view button')].find(b=>b.textContent==='部署环境授权').click();
    `);
    await until("document.querySelector('#management-content select[name=environment] option[value=instance]')");
    assert.deepEqual(await evaluate("[...document.querySelector('#management-content select[name=environment]').options].map(o=>o.value)"),['','instance']);
    await evaluate("window.grantForm=document.querySelector('#management-content form'); grantForm.elements.environment.value='instance'; grantForm.elements.environment.dispatchEvent(new Event('change')); renderWorkspaceBody()");
    assert.equal(await evaluate("grantForm.isConnected && grantForm.elements.environment.value==='instance' && grantForm.elements.mode.value==='ro'"),true);
    await evaluate("grantForm.requestSubmit()");
    await until("writtenGrants.length===1 && document.querySelector('#management-content tbody tr')");
    await evaluate("document.querySelector('#management-content tbody button').click(); if(grantForm.elements.environment.value!=='instance') throw new Error('wrong environment'); grantForm.elements.mode.value='rw'; grantForm.requestSubmit()");
    await until("writtenGrants.length===2 && document.querySelector('#management-content tbody tr').textContent.includes('读写')");
    await evaluate("document.querySelector('#management-content tbody tr button.danger').click()");
    await until("writtenGrants.length===3 && !document.querySelector('#management-content tbody tr')");
    assert.deepEqual(await evaluate("writtenGrants.map(g=>[g.method,g.mode || '',g.project,g.target,g.instance_id,g.generation])"),
      [['PUT','ro','app','prod','instance',1],['PUT','rw','app','prod','instance',1],['DELETE','','app','prod','instance',1]]);
    await evaluate(`document.getElementById('management-dialog').close();
      document.querySelector('#resource-node option[value=local]').dataset.generation = beforeGrantGeneration;
      nodeSnapshot.contact = beforeGrantContact;
      renderWorkspaceBody();
      window.fetch = beforeVolumeGrants;`);
    assert.ok(await evaluate(`(() => {
      const volumes = nodeSnapshot.overview.volumes;
      try {
        nodeSnapshot.overview.volumes = [];
        renderWorkspaceBody();
        const fallback = document.getElementById('environments-title');
        return fallback.getClientRects().length && fallback.textContent === '卷详情' &&
          document.getElementById('reload-container-detail').getClientRects().length &&
          document.getElementById('resource-view').textContent.includes('未出现在当前节点快照');
      } finally {
        nodeSnapshot.overview.volumes = volumes;
        renderWorkspaceBody();
      }
    })()`),'missing resources keep the fallback heading and manual refresh');
    assert.match(await evaluate("document.querySelector('.maintenance-related').textContent"), /test-web/);
    assert.equal(await evaluate("document.querySelector('#resource-view button.danger').disabled"),true);
    assert.match(await evaluate("document.querySelector('#resource-view .removal-blocked').textContent"), /仍有 1 个容器引用/);
    await evaluate(`
      window.volumeCreateFetch = window.fetch;
      window.volumePending = new Map();
      window.fetch = (path,options) => {
        const endpoint = '/api/v1/nodes/local/operations';
        if (path === endpoint && options?.method === 'POST') {
          const command = JSON.parse(options.body);
          if (command.action === 'volume.create') {
            volumePending.set(command.name,{ready:command.name === 'new-volume',size:command.tmpfs_size_mib});
            return Promise.resolve(Response.json({id:command.name,state:'queued',action:command.action}));
          }
        }
        if (path.startsWith(endpoint + '/') && volumePending.has(path.split('/').at(-1))) {
          const name = path.split('/').at(-1);
          return Promise.resolve(Response.json(volumePending.get(name).ready ? {
            id:name,action:'volume.create',state:'succeeded',result:{
              resource_observed_at:new Date().toISOString(),
              volume:{name,driver:'local',scope:'local',mountpoint:'/docker/volumes/' + name,ref_count:0,
                ...(volumePending.get(name).size && {tmpfs:true,capacity_bytes:volumePending.get(name).size*2**20})}
            }
          } : {id:name,action:'volume.create',state:'running'}));
        }
        return volumeCreateFetch(path,options);
      };
      document.querySelector('#node-resource-nav a[data-category=volumes]').click();
    `);
    await until("!document.getElementById('create-volume').hidden");
    await checkFirstColumn('[data-inventory=volumes] tbody tr > :first-child');
    await screenshot('volumes');
    for (const width of [390,1440]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width === 390},sessionId);
      assert.ok(await evaluate(`(() => {
        const search = document.getElementById('inventory-search').getBoundingClientRect();
        const toolbar = document.getElementById('resource-panel-toolbar').getBoundingClientRect();
        const header = document.querySelector('[data-inventory] th');
        const textLeft = header.getBoundingClientRect().left + parseFloat(getComputedStyle(header).paddingLeft);
        return Math.abs(search.left - textLeft) <= 2 && toolbar.right <= innerWidth;
      })()`),'volume toolbar and table share a left edge at width ' + width);
      await evaluate("document.getElementById('create-volume').focus()");
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9},sessionId);
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9},sessionId);
      assert.ok(await evaluate("document.activeElement.matches('[data-list-key=\"test-data\"]:focus-visible')"));
      await checkFirstColumn('[data-inventory=volumes] tbody tr > :first-child');
      const linkFocus = await evaluate("(() => { const link = document.activeElement; const style = getComputedStyle(link); return [style.outlineStyle,style.textDecorationLine,getComputedStyle(link.closest('tr')).backgroundColor]; })()");
      assert.deepEqual(linkFocus.slice(0,2),['none','none'],'plain resource name at width ' + width);
      assert.notEqual(linkFocus[2],'rgba(0, 0, 0, 0)','keyboard focus highlights the resource row');
      if (width === 390) {
        assert.ok(await evaluate("document.querySelector('[data-inventory]').scrollWidth <= document.querySelector('[data-inventory]').clientWidth"));
        await screenshot('volumes-mobile');
      }
    }
    await evaluate("var inventorySearch=document.getElementById('inventory-search'); inventorySearch.value='test-da'; inventorySearch.dispatchEvent(new Event('input')); document.querySelector('[data-list-key=\"test-data\"]').click()");
    await until("document.querySelector('.maintenance-heading h1')?.textContent === 'test-data'");
    await evaluate("document.querySelector('#resource-view .resource-back').click()");
    await until("document.activeElement.dataset.listKey === 'test-data' && inventorySearch.value === 'test-da'");
    await evaluate("inventorySearch.value='no-matching-volume'; inventorySearch.dispatchEvent(new Event('input')); document.querySelector('#resource-view .container-empty button').click()");
    assert.ok(await evaluate("inventorySearch.value === '' && document.activeElement === inventorySearch"));
    await evaluate(`document.getElementById('create-volume').click();
      var volumeForm = document.querySelector('#management-content form');
      volumeForm.elements.name.value='new-volume';
      volumeForm.elements.type.value='tmpfs';
      volumeForm.elements.type.dispatchEvent(new Event('change'));
      volumeForm.elements.size.value='128';
      volumeForm.requestSubmit();`);
    await until("!document.getElementById('management-dialog').open && document.querySelector('#resource-view').textContent.includes('new-volume')");
    assert.equal(await evaluate("nodeSnapshot.overview.volume_count"),2);
    assert.equal(await evaluate("volumePending.get('new-volume').size"),128);
    assert.match(await evaluate("document.querySelector('#resource-view').textContent"),/128(?:\.0)? MiB/);
    await evaluate(`document.getElementById('create-volume').click();
      volumeForm = document.querySelector('#management-content form');
      volumeForm.elements.name.value='background-volume';
      volumeForm.requestSubmit();`);
    await until("volumePending.has('background-volume') && document.getElementById('management-status').textContent.includes('等待节点')");
    await evaluate("document.querySelector('.dialog-close').click(); volumePending.get('background-volume').ready=true");
    await until("document.querySelector('#resource-view').textContent.includes('background-volume')");
    assert.equal(await evaluate("nodeSnapshot.overview.volume_count"),3);
    await evaluate("window.fetch = volumeCreateFetch; nodeResourceChanges.delete('volumes/new-volume'); nodeResourceChanges.delete('volumes/background-volume'); void loadNodeResources(true)");
    await evaluate("history.pushState(null, '', " + JSON.stringify(containerHash) + "); dispatchEvent(new PopStateEvent('popstate'))");
    await until("document.getElementById('container-heading')?.textContent === 'test-web'");
    await evaluate("document.getElementById('container-tab-specs').click(); document.querySelector('#resource-view a[href*=\"/networks/\"]').click()");
    await until("document.querySelector('.maintenance-heading h1')?.textContent === 'test-net'");
    await screenshot('network-detail');
    assert.match(await evaluate("document.querySelector('.maintenance-related').textContent"), /test-web/);
    assert.equal(await evaluate("document.querySelector('#resource-view button.danger').disabled"),true);
    assert.match(await evaluate("document.querySelector('#resource-view .removal-blocked').textContent"), /网络仍有关联容器/);
    await evaluate("document.querySelector('#node-resource-nav a[data-category=images]').click()");
    await until("!document.getElementById('pull-image').hidden");
    assert.ok(await evaluate("document.getElementById('import-image')?.getClientRects().length"),'image list exposes archive import');
    const versionedImageLink = await evaluate(`(() => {
      const repository = 'registry.example:5000/maxtan/spic-nav';
      const id = 'sha256:' + '4'.repeat(64);
      const untagged = {full_id:id, id:'sha256:44444', version:'0.1.3', tags:[], digests:[repository+'@sha256:'+'5'.repeat(64)]};
      const table = buildResourceList('local','images',{available:true, images:[untagged]});
      const link = table.querySelector('a[data-list-key]');
      return [link.textContent,link.dataset.listKey,link.title];
    })()`);
    assert.deepEqual(versionedImageLink,['registry.example:5000/maxtan/spic-nav:0.1.3','sha256:'+'4'.repeat(64),'镜像声明版本 0.1.3，本地未打标签']);
    assert.equal(await evaluate("document.querySelector('[data-inventory=images] tbody time')?.dateTime"),new Date(1730284800*1000).toISOString());
    await checkFirstColumn('[data-inventory=images] tbody tr > :first-child');
    await screenshot('images');
    await evaluate("document.getElementById('pull-image').click()");
    assert.equal(await evaluate("document.querySelector('#management-content input[name=image]').required"), true);
    await evaluate("document.getElementById('management-dialog').close()");
    await evaluate(`
      window.imageFetch = window.fetch;
      window.imageCalls = [];
      window.imageRefreshReads = 0;
      const imageRefreshAt = new Date().toISOString();
      const pullObserved = Date.parse(imageRefreshAt) + 120000;
      const wallClock = Date.now;
      let pullPolls = 0, postPullReads = 0, untagFinished = false, untagRefreshReads = 0;
      const untagObserved = new Date(Date.parse(imageRefreshAt)+61000).toISOString();
      const operations = '/api/v1/nodes/local/operations';
      window.fetch = (path,options) => {
        if (path === '/api/v1/nodes/local/resources') return imageFetch(path,{...options,headers:{}}).then(async response => {
          const snapshot = await response.json();
          const before = !imageCalls.some(item=>item.action==='image.delete') || ++imageRefreshReads === 1;
          if (before) {
            const tags = untagFinished && ++untagRefreshReads > 1 ? ['unused:v1'] : ['unused:v1','unused:backup'];
            snapshot.overview.images.push({full_id:'sha256:'+'b'.repeat(64),tags,container_count:0});
            snapshot.overview.image_count++;
          }
          snapshot.updated_at = before ? new Date(Date.parse(imageRefreshAt)-1).toISOString() : imageRefreshAt;
          // Agent clock is ahead of the browser and the delete reply has no observation timestamp.
          snapshot.overview.section_times = {...snapshot.overview.section_times,
            images:new Date(Date.parse(snapshot.updated_at)+60000).toISOString()};
          if (pullPolls >= 2) {
            // The first report after success began collecting before the pull completed.
            const current = ++postPullReads > 1;
            snapshot.updated_at = new Date(pullObserved + (current ? 1 : -1)).toISOString();
            snapshot.overview.section_times.images = snapshot.updated_at;
            if (current) {
              snapshot.overview.images.push({full_id:'sha256:'+'f'.repeat(64),tags:['registry.example.test/team/app:v1'],container_count:0});
              snapshot.overview.image_count++;
            }
          }
          return Response.json(snapshot);
        });
        if (path === '/api/v1/registries') return Promise.resolve(Response.json({items:[{
          id:'test-registry',name:'测试仓库',host:'registry.example.test',enabled:true,repository_prefix:'team',
          bindings:[]
        }]}));
        if (path === operations && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          imageCalls.push(body);
          if (body.action === 'image.tag-preview') return Promise.resolve(Response.json({
            id:'tag-preview',state:'succeeded',result:{image:body.image,image_id:body.image_id,
              current_image_id:body.image.endsWith(':occupied') ? 'sha256:'+'2'.repeat(64) : ''}
          }));
          return Promise.resolve(Response.json({id:body.action,state:'queued',action:body.action}));
        }
        if (path.startsWith(operations + '/image.')) {
          const action = path.split('/').at(-1);
          if (action === 'image.untag') {
            untagFinished = true;
            return Promise.resolve(Response.json({id:action,state:'succeeded',action,result:{
              image_id:'sha256:'+'b'.repeat(64),resource_observed_at:untagObserved,
              image_references:{tags:['unused:v1'],digests:[]}
            }}));
          }
          if (action === 'image.pull') {
            if (++pullPolls === 1) {
              Date.now = () => wallClock() + 46000;
              return Promise.resolve(Response.json({id:action,state:'running',action}));
            }
            Date.now = wallClock;
            return Promise.resolve(Response.json({id:action,state:'succeeded',action,result:{
              image:'registry.example.test/team/app:v1',resource_observed_at:new Date(pullObserved).toISOString()
            }}));
          }
          return Promise.resolve(Response.json({id:action,state:'succeeded',action,result:{images:['registry.example.test/team/app:stable']}}));
        }
        return imageFetch(path,options);
      };
    `);
    await evaluate('loadNodeResources(true)');
    await until("document.getElementById('resource-view').textContent.includes('unused:v1')");
    await evaluate(`
      window.deleteTestList = buildResourceList('local','images',{available:true,images:[
        {full_id:'sha256:'+'a'.repeat(64),id:'used',tags:['used:v1'],container_count:2},
        {full_id:'sha256:'+'b'.repeat(64),id:'unused',tags:['unused:v1'],container_count:0},
        {full_id:'sha256:'+'c'.repeat(64),id:'unknown',tags:['unknown:v1']}
      ]});
      deleteTestList.id = 'image-delete-test';
      document.body.append(deleteTestList);
    `);
    assert.match(await evaluate("deleteTestList.textContent"), /使用中（2 个容器）/);
    assert.match(await evaluate("deleteTestList.textContent"), /未使用/);
    assert.match(await evaluate("deleteTestList.textContent"), /使用状态未知/);
    assert.deepEqual(await evaluate("[...deleteTestList.querySelectorAll('button.danger')].map(button=>button.disabled)"),[true,false,true]);
    const unusedRow = "[...document.querySelectorAll('#resource-view tbody tr')].find(row=>row.textContent.includes('unused:v1'))";
    assert.equal(await evaluate(unusedRow + ".querySelector('button.danger').disabled"),true);
    await evaluate(unusedRow + ".querySelector('a[data-list-key]').click()");
    await until("document.querySelector('.image-tag-list button[aria-label=\"移除标签 unused:backup\"]')");
    await evaluate('document.querySelector(\'.image-tag-list button[aria-label="移除标签 unused:backup"]\').click()');
    assert.equal(await evaluate("imageCalls.some(item=>item.action==='image.untag')"),false);
    await evaluate("[...document.querySelectorAll('#management-content button')].find(button=>button.textContent==='确认移除标签').click()");
    await until("document.querySelector('.image-tag-list button[aria-label=\"移除标签 unused:v1\"]')?.disabled === true && !document.querySelector('.image-tag-list').textContent.includes('unused:backup')");
    assert.deepEqual(await evaluate("imageCalls.find(item=>item.action==='image.untag')"),{
      action:'image.untag',image_id:'sha256:'+'b'.repeat(64),image:'unused:backup',generation:1
    });
    await evaluate("document.querySelector('#node-resource-nav a[data-category=images]').click()");
    await until(unusedRow + "?.querySelector('button.danger')?.disabled === false");
    await evaluate(unusedRow + ".querySelector('button.danger').click()");
    assert.equal(await evaluate("imageCalls.some(item=>item.action==='image.delete')"),false,'opening confirmation must not delete');
    assert.match(await evaluate("document.getElementById('management-title').textContent"),/删除.*unused:v1/);
    await evaluate("[...document.querySelectorAll('#management-content button')].find(button=>button.textContent==='确认删除').click()");
    await until("document.getElementById('management-status').textContent.includes('操作成功')");
    assert.deepEqual(await evaluate("imageCalls.find(item=>item.action==='image.delete')"),{
      action:'image.delete',image_id:'sha256:'+'b'.repeat(64),generation:1
    });
    assert.equal(await evaluate("document.getElementById('resource-view').textContent.includes('unused:v1')"),false);
    assert.equal(await evaluate('nodeSnapshot.overview.image_count'),1);
    await until("!document.getElementById('management-dialog').open && document.activeElement.matches('#resource-view [data-list-key]')");
    await until("imageRefreshReads >= 2 && !document.getElementById('resource-view').textContent.includes('unused:v1')");
    await evaluate("document.getElementById('management-dialog').close();deleteTestList.remove();document.getElementById('pull-image').click()");
    await evaluate(`
      var sharedPull = document.querySelector('#management-content form');
      sharedPull.elements.image.value = 'registry.example.test/team-extra/app:v1';
      sharedPull.elements.image.dispatchEvent(new Event('input'));
    `);
    await until("!sharedPull.querySelector('button[type=submit]').disabled");
    assert.equal(await evaluate('sharedPull.elements.registry_id.options.length'),1,'a sibling repository prefix does not match');
    await evaluate(`
      sharedPull.elements.image.value = 'registry.example.test/team/app:v1';
      sharedPull.elements.image.dispatchEvent(new Event('input'));
    `);
    assert.equal(await evaluate('sharedPull.elements.registry_id.value'),'test-registry');
    await evaluate('sharedPull.requestSubmit()');
    await until("document.getElementById('management-status').textContent.includes('Docker 正在拉取镜像')");
    assert.equal(await evaluate("sharedPull.querySelector('button[type=submit]').disabled"),true);
    await until("document.getElementById('management-status').textContent.includes('镜像拉取成功')");
    await until("document.getElementById('resource-view').textContent.includes('registry.example.test/team/app:v1')");
    assert.deepEqual(await evaluate("imageCalls.find(item=>item.action === 'image.pull')"),{
      action:'image.pull',image:'registry.example.test/team/app:v1',registry_id:'test-registry',generation:1
    });
    await evaluate("document.getElementById('management-dialog').close()");
    await evaluate("document.querySelector('#resource-view tbody a').click()");
    await until("document.querySelector('.maintenance-heading h1')?.textContent === 'test-app:v1'");
    assert.equal(await evaluate("document.getElementById('pull-image').getClientRects().length"),0,'image detail has no pull action');
    await until("document.querySelector('.image-tag-editor select[name=host] option[value=\"registry.example.test\"]')");
    await evaluate(`
      var imageTagForm = document.querySelector('.image-tag-editor form');
      imageTagForm.elements.host.value = 'registry.example.test';
      imageTagForm.elements.host.dispatchEvent(new Event('change'));
      imageTagForm.elements.image.value = 'team/app:occupied';
      imageTagForm.elements.image.dispatchEvent(new Event('input'));
      imageTagForm.requestSubmit();
    `);
    await until("document.querySelector('.image-tag-editor [role=status]').textContent.includes('已指向其他镜像')");
    assert.equal(await evaluate("imageCalls.some(item=>item.action==='image.tag')"),false);
    await evaluate(`
      imageTagForm.elements.image.value = 'team/app:next';
      imageTagForm.elements.image.dispatchEvent(new Event('input'));
      renderWorkspaceBody();
      if (document.querySelector('.image-tag-editor form') !== imageTagForm) throw new Error('snapshot refresh discarded the image tag form');
      imageTagForm.requestSubmit();
    `);
    await until("document.querySelector('.image-tag-editor [role=status]').textContent.includes('标签已添加')");
    assert.deepEqual(await evaluate("imageCalls.filter(item=>item.image?.endsWith(':next')).map(item=>item.action)"), ['image.tag-preview','image.tag']);
    assert.equal(await evaluate("imageCalls.find(item=>item.action==='image.tag').expected_image_id"),'');
    assert.equal(await evaluate("imageCalls.find(item=>item.action==='image.tag').overwrite"),undefined);
    assert.match(await evaluate("document.querySelector('.image-tags-panel').textContent"), /registry\.example\.test\/team\/app:next/);
    await screenshot('image-tags');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'),true,'image label cards fit a narrow viewport');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate(`
      document.querySelector('.image-tags-panel button[aria-label="推送 registry.example.test/team/app:next"]').click();
    `);
    await until("document.querySelector('#management-content select[name=scope]')?.options.length === 2");
    await evaluate(`
      var imagePushForm = document.querySelector('#management-content form');
      imagePushForm.elements.scope.selectedIndex=1;
      imagePushForm.requestSubmit();
    `);
    await until("document.getElementById('management-content').textContent.includes('操作成功')");
    assert.deepEqual(await evaluate("imageCalls.find(item=>item.action==='image.push')"),{
      action:'image.push',image_id:'sha256:'+'1'.repeat(64),image:'registry.example.test/team/app:next',
      registry_id:'test-registry',generation:1
    });
    await evaluate(`
      document.getElementById('management-dialog').close();
      window.nativeImageDownload = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function() {
        if (this.download === 'docker-image.tar') window.imageDownloadPath = new URL(this.href).pathname;
        else return nativeImageDownload.call(this);
      };
      [...document.querySelectorAll('.maintenance-actions button')].find(button=>button.textContent==='导出').click();
      document.querySelector('#management-content button.primary').click();
    `);
    await until("window.imageDownloadPath && document.getElementById('management-content').textContent.includes('操作成功')");
    assert.equal(await evaluate('imageDownloadPath'),'/api/v1/nodes/local/image-transfers/image.export');
    await evaluate(`
      HTMLAnchorElement.prototype.click = nativeImageDownload;
      document.getElementById('management-dialog').close();
      document.querySelector('#node-resource-nav a[data-category=images]').click();
    `);
    await until("!document.getElementById('import-image').hidden");
    await evaluate(`
      window.nativeImageXHR = window.XMLHttpRequest;
      window.XMLHttpRequest = class extends EventTarget {
        upload = new EventTarget();
        open(method,path) { window.imageUploadPath = [method,path]; }
        setRequestHeader(name,value) { window.imageUploadHeader = [name,value]; }
        send(file) {
          window.imageUploadFile = file instanceof File && file.name === 'sample.tar';
          this.upload.dispatchEvent(new ProgressEvent('progress',{loaded:file.size}));
          if (window.holdImageUpload) return;
          this.status = 204;
          queueMicrotask(() => {
            this.dispatchEvent(new Event('load'));
            this.dispatchEvent(new Event('loadend'));
          });
        }
        abort() {
          window.imageUploadAborted = true;
          this.dispatchEvent(new Event('abort'));
          this.dispatchEvent(new Event('loadend'));
        }
      };
      window.submitImageArchive = () => {
        document.getElementById('import-image').click();
        const form = document.querySelector('#management-content form');
        const files = new DataTransfer();
        files.items.add(new File(['image'],'sample.tar'));
        form.elements.archive.files=files.files;
        form.requestSubmit();
        form.elements.confirmed.checked=true;
        form.requestSubmit();
      };
      submitImageArchive();
    `);
    await until("document.getElementById('management-content').textContent.includes('操作成功')");
    assert.equal(await evaluate('imageUploadFile'),true);
    assert.deepEqual(await evaluate('imageUploadPath'),['POST','/api/v1/nodes/local/image-transfers/image.import']);
    assert.deepEqual(await evaluate('imageUploadHeader'),['Content-Type','application/x-tar']);
    assert.equal(await evaluate("imageCalls.filter(item=>item.action==='image.import').length"),1);
    assert.equal(await evaluate("document.querySelector('.image-transfer-progress progress').value"),100);
    await evaluate(`
      document.getElementById('management-dialog').close();
      window.holdImageUpload = true;
      window.imageUploadPath = null;
      submitImageArchive();
    `);
    await until("imageUploadPath");
    await evaluate("history.pushState(null, '', '/node/local/overview'); dispatchEvent(new PopStateEvent('popstate'))");
    await until("imageUploadAborted && !document.getElementById('management-dialog').open");
    await evaluate("window.XMLHttpRequest = nativeImageXHR; window.fetch = imageFetch");
    await evaluate("history.pushState(null, '', " + JSON.stringify(containerHash) + "); dispatchEvent(new PopStateEvent('popstate'))");
    await until("document.getElementById('container-heading')?.textContent === 'test-web'");
    await evaluate(`history.pushState(null,'','/node/local/compose/test-stack'); dispatchEvent(new PopStateEvent('popstate'))`);
    await until("document.querySelector('#resource-view a[href$=\"/containers/" + 'a'.repeat(64) + "/logs\"]')");
    await evaluate(`window.composeLogFetch = window.fetch;
      window.fetch = (path,options) => String(path).includes('/log-stream?')
        ? Promise.resolve(new Response('current service output',{headers:{'Content-Type':'text/plain'}}))
        : composeLogFetch(path,options);`);
    await evaluate("document.querySelector('#resource-view a[href$=\"/containers/" + 'a'.repeat(64) + "/logs\"]').click()");
    await until("document.getElementById('container-logs-output').textContent === 'current service output'");
    await until("document.getElementById('container-logs-back').pathname === '/node/local/compose/test-stack'");
    await evaluate("document.getElementById('container-logs-back').click()");
    await until("location.pathname === '/node/local/compose/test-stack'");
    await evaluate(`window.fetch = composeLogFetch;
      history.pushState(null,'','/node/local/containers/'+'a'.repeat(64)); dispatchEvent(new PopStateEvent('popstate'))`);
    await until("document.querySelector('.container-action-panel a[href$=\"/compose/test-stack/edit\"]')");
    await evaluate("document.querySelector('.container-action-panel a[href$=\"/compose/test-stack/edit\"]').click()");
    await until("document.querySelector('#maintenance-page').textContent.includes('受限管理')");
    assert.equal(await evaluate("document.querySelector('#maintenance-page textarea')"),null);
    assert.match(await evaluate("document.querySelector('#maintenance-page').textContent"),/当前运行配置.*test-app:v1/s);
    await evaluate("document.getElementById('maintenance-back').click()");
    await until("document.querySelector('.maintenance-heading h1')?.textContent === 'test-stack'");
    assert.match(await evaluate("document.querySelector('.maintenance-related').textContent"),/test-web/);
    assert.match(await evaluate("document.querySelector('.maintenance-heading').textContent"),/源文件项目/);
    await evaluate("[...document.querySelectorAll('.maintenance-actions button')].find(b=>b.textContent==='删除项目').click()");
    assert.match(await evaluate("document.getElementById('management-content').textContent"),/test-web/);
    assert.equal(await evaluate("document.querySelector('#management-content [name=remove_volumes]')"),null);
    await evaluate(`
      window.beforeProjectRemove = window.fetch;
      window.fetch = (path, options) => {
        if (path.endsWith('/operations') && options?.method === 'POST') {
          window.projectRemoval = JSON.parse(options.body);
          return Promise.resolve(Response.json({action:'compose.remove',state:'succeeded'}));
        }
        return beforeProjectRemove(path,options);
      };
      [...document.querySelectorAll('#management-content button')].find(b=>b.textContent==='确认删除项目').click();
    `);
    await until("location.pathname === '/node/local/compose' && !document.getElementById('management-dialog').open");
    assert.deepEqual(await evaluate('projectRemoval'),{action:'compose.remove',target:'test-stack',generation:1});
    const projectRow = "document.querySelector('#resource-view a[href$=test-stack]')";
    assert.equal(await evaluate(projectRow),null,'confirmed removal immediately hides the project');
    assert.equal(await evaluate("document.getElementById('create-compose').hidden"),false);
    await evaluate("document.getElementById('create-compose').click()");
    await until("document.querySelector('#maintenance-page form textarea[name=compose]')");
    assert.equal(await evaluate("document.getElementById('maintenance-back').pathname"),'/node/local/compose');
    const yamlDraft = '# keep comment\nservices:\n  web:\n    image: nginx:alpine\n';
    await evaluate(`
      window.createCalls = [];
      window.fetch = (path, options) => {
        if (path.endsWith('/operations') && options?.method === 'POST') {
          createCalls.push(JSON.parse(options.body));
          return Promise.resolve(Response.json({id:'e'.repeat(32),action:'compose.source-create',
            state:createCalls.length === 1 ? 'failed' : 'queued',error:'校验失败'}));
        }
        if (path.endsWith('/operations/' + 'e'.repeat(32))) return Promise.resolve(Response.json({
          id:'e'.repeat(32),action:'compose.source-create',state:'succeeded',
          result:{resource_observed_at:new Date().toISOString(),compose_source:{after:['web']}}
        }));
        return beforeProjectRemove(path,options);
      };
      window.createComposeForm = document.querySelector('#maintenance-page form');
      createComposeForm.elements.name.value = 'new';
      createComposeForm.elements.compose.value = ${JSON.stringify(yamlDraft)};
      createComposeForm.requestSubmit();
    `);
    await until("document.getElementById('maintenance-status').textContent.includes('校验失败')");
    assert.equal(await evaluate("createComposeForm.elements.compose.value"),yamlDraft);
    assert.equal(await evaluate("!dispatchEvent(new Event('beforeunload',{cancelable:true}))"),true,'failed Compose creation retains leave protection');
    await evaluate("createComposeForm.requestSubmit()");
    await until("document.getElementById('maintenance-status').textContent.includes('等待节点')");
    assert.equal(await evaluate("createComposeForm.elements.name.disabled"),true);
    await until("document.querySelector('#maintenance-results a[href$=\"/compose/new/edit\"]')");
    assert.deepEqual(await evaluate('createCalls[1]'),{action:'compose.source-create',target:'new',
      compose_source:{path:'compose.yaml',revision:'',content:yamlDraft},generation:1});
    await evaluate("window.fetch = beforeProjectRemove; document.getElementById('maintenance-back').click()");
    await until("location.pathname === '/node/local/compose'");
    await evaluate("loadNodeResources(true)");
    assert.equal(await evaluate(projectRow),null,'an older container inventory must not restore the project');
    assert.match(await evaluate("document.querySelector('#resource-view a[href$=\"/compose/new\"]')?.closest('tr').textContent"),/new.*web/);
    await evaluate(`
      window.fetch = async (path, options) => {
        const response = await beforeProjectRemove(path,path.endsWith('/resources') ? {...options,headers:{}} : options);
        if (!path.endsWith('/resources')) return response;
        const data = await response.json();
        data.overview.generated_at = new Date().toISOString();
        data.overview.section_times = {containers:new Date(Date.now() + 60000).toISOString()};
        if (!window.hostStackRemoved) data.overview.compose_projects.push({name:'host-stack',services:['web']});
        return Response.json(data);
      };
    `);
    const hostProjectRow = "document.querySelector('#resource-view a[href$=host-stack]')";
    await until(hostProjectRow,160);
    await evaluate("window.hostStackRemoved = true");
    await until('!' + hostProjectRow,160);
    await evaluate("window.fetch = beforeProjectRemove");
    await until(projectRow);
    await evaluate(projectRow + ".click()");
    await until("document.querySelector('.maintenance-heading h1')?.textContent === 'test-stack'");
    assert.equal(await evaluate("document.querySelector('.maintenance-actions a[href$=\"/redeploy\"]')"),null);
    await evaluate(`
      window.composeSourceFetch = window.fetch;
      window.fetch = (path,options) => {
        const body = options?.method === 'POST' && path.endsWith('/operations') ? JSON.parse(options.body) : {};
        if (body.action === 'compose.source-read') return Promise.resolve(Response.json({
          id:'source-read',state:'succeeded',result:{compose_source:{revision:'a'.repeat(64),files:[
            {path:'compose.yaml',content:'# original comment\\nservices: {web: {image: nginx}}'},
            {path:'compose.override.yaml',content:'services: {web: {restart: always}}'}
          ]}}
        }));
        if (body.action === 'compose.source-preview' || body.action === 'compose.source-save') {
          window.sourceCommand = body;
          return Promise.resolve(Response.json({id:'source-edit',state:'succeeded',
            result:{compose_source:{revision:'b'.repeat(64),before:['web'],after:['web','worker']}}}));
        }
        return composeSourceFetch(path,options);
      };
      document.querySelector('.maintenance-actions a[href$="/edit"]').click();
    `);
    await until("document.querySelector('select[name=source-file]')");
    assert.deepEqual(await evaluate("Array.from(document.querySelector('select[name=source-file]').options).map(o=>o.value)"), ['compose.yaml','compose.override.yaml']);
    assert.match(await evaluate("document.querySelector('textarea[name=compose]').value"), /^# original comment/);
    await checkDocumentScroll('#maintenance-page textarea[name=compose]');
    await screenshot('compose-source');
    const unloadBlocked = "!dispatchEvent(new Event('beforeunload',{cancelable:true}))";
    await evaluate(`
      window.originalConfirm = window.confirm;
      window.leavePrompts = 0;
      window.confirm = () => { leavePrompts++; return false; };
      var sourceForm = document.querySelector('#maintenance-page form');
      var sourceEditorPath = location.pathname;
      sourceForm.elements.compose.value += '# draft';
      sourceForm.elements.compose.dispatchEvent(new Event('input'));
      document.getElementById('maintenance-back').click();
      document.querySelector('#console-nav [data-view=environments]').click();
    `);
    assert.deepEqual(await evaluate('[leavePrompts,location.pathname === sourceEditorPath,sourceForm.isConnected]'),[2,true,true]);
    assert.equal(await evaluate(unloadBlocked),true);
    await evaluate('history.back()');
    await until('leavePrompts === 3 && location.pathname === sourceEditorPath');
    assert.equal(await evaluate("sourceForm.elements.compose.value.endsWith('# draft')"),true);
    await evaluate("[...sourceForm.querySelectorAll('button')].find(b=>b.textContent==='恢复文件内容').click()");
    assert.equal(await evaluate(unloadBlocked),false);
    await evaluate("document.getElementById('maintenance-back').click()");
    await until('location.pathname !== sourceEditorPath');
    await evaluate('history.back()');
    await until("location.pathname === sourceEditorPath && document.querySelector('select[name=source-file]')");
    await evaluate(`
      sourceForm = document.querySelector('#maintenance-page form');
      sourceForm.elements.compose.value += '# forward draft';
      sourceForm.elements.compose.dispatchEvent(new Event('input'));
      history.forward();
    `);
    await until('leavePrompts === 4 && location.pathname === sourceEditorPath');
    assert.equal(await evaluate("sourceForm.isConnected && sourceForm.elements.compose.value.endsWith('# forward draft')"),true);
    await evaluate(`
      window.confirm = () => { leavePrompts++; return true; };
      history.forward();
    `);
    await until('leavePrompts === 5 && location.pathname !== sourceEditorPath');
    await evaluate('window.confirm = originalConfirm; history.back()');
    await until("location.pathname === sourceEditorPath && document.querySelector('select[name=source-file]')");
    await evaluate(`
      var sourceForm = document.querySelector('#maintenance-page form');
      sourceForm.elements['source-file'].value = 'compose.override.yaml';
      sourceForm.elements['source-file'].dispatchEvent(new Event('change'));
      sourceForm.elements.compose.value += '\\n# edited';
      sourceForm.elements.compose.dispatchEvent(new Event('input'));
      sourceForm.requestSubmit();
    `);
    await until("document.querySelector('.compose-preview').textContent.includes('worker')");
    assert.equal(await evaluate("sourceCommand.compose_source.revision"), 'a'.repeat(64));
    await evaluate("[...document.querySelectorAll('.compose-preview button')].find(button=>button.textContent==='保存到源文件').click()");
    await until("document.getElementById('maintenance-status').textContent.includes('源文件已保存')");
    assert.equal(await evaluate(unloadBlocked),false,'saving the YAML clears the leave guard');
    assert.equal(await evaluate("sourceCommand.compose_source.path === 'compose.override.yaml' && !sourceForm.elements['source-file'].disabled"), true);
    await evaluate(`
      window.singleCompose = 'services: {web: {image: "busybox:latest", ports: ["8080:80"], volumes: ["data:/data"]}}\\nvolumes: {data: {external: true}}';
      window.fetch = (path,options) => {
        const body = options?.method === 'POST' ? JSON.parse(options.body || '{}') : {};
        if (path === '/api/v1/compose-adopt' && !window.testMissingAdoptionPin) {
          // The source fixture uses an image not present in the static inventory.
          return composeSourceFetch(path,{...options,body:JSON.stringify({...body,
            pins:{web:['busybox@sha256:' + 'a'.repeat(64)]}})});
        }
        if (path.endsWith('/operations') && body.action === 'compose.source-read') return Promise.resolve(Response.json({
          id:'adopt-source',state:'succeeded',result:{compose_source:{revision:'a'.repeat(64),
            files:[{path:'compose.yaml',content:window.singleCompose}]}}
        }));
        if (path === '/api/v1/compose-templates' && options?.method === 'POST') {
          window.adoptionTemplate = body;
          return Promise.resolve(Response.json({id:'new-template',name:body.name,
            versions:[{version:1,parameters:{ports:[{service:'web',port:0,value:'8080:80'}]}}]}, {status:201}));
        }
        return composeSourceFetch(path,options);
      };
      [...document.querySelectorAll('#maintenance-page button')].find(b=>b.textContent==='重新读取源文件').click();
    `);
    const adoptButton = "[...document.querySelectorAll('#maintenance-page button')].find(b=>b.textContent==='评估纳管')";
    const backToSource = "[...document.querySelectorAll('#maintenance-page button')].find(b=>b.textContent==='返回源文件')";
    await evaluate('window.testMissingAdoptionPin = true');
    await until(adoptButton);
    await evaluate(adoptButton + '.click()');
    await until(backToSource);
    assert.match(await evaluate("document.getElementById('maintenance-page').textContent"), /没有服务可以按受管模型纳管/);
    await evaluate(backToSource + '.click(); window.testMissingAdoptionPin = false');
    await until(adoptButton);
    await evaluate(adoptButton + '.click()');
    await until("document.querySelector('[name=adopt-review]') || document.getElementById('maintenance-status').textContent !== '正在评估纳管…'");
    assert.ok(await evaluate("!!document.querySelector('[name=adopt-review]')"),await evaluate("document.getElementById('maintenance-page').textContent"));
    assert.match(await evaluate("document.getElementById('maintenance-page').textContent"), /固定宿主机端口.*8080:80/);
    await evaluate(backToSource + '.click()');
    await until(adoptButton);
    await evaluate(adoptButton + '.click()');
    await until("document.querySelector('[name=adopt-review]')");
    assert.equal(await evaluate("document.querySelector('#maintenance-page form').checkValidity()"),false);
    await evaluate("document.querySelector('[name=adopt-review]').click(); document.querySelector('#maintenance-page form').requestSubmit()");
    await until("document.querySelector('.adopt-steps')");
    assert.deepEqual(await evaluate("adoptionTemplate.parameters.ports"),[{service:'web',port:0}]);
    assert.match(await evaluate("document.querySelector('.adopt-steps').textContent"), /临时端口.*再启动旧项目/);
    assert.equal(await evaluate("document.querySelector('.adopt-steps + .management-actions a[href=\"/console\"]')?.textContent || [...document.querySelectorAll('#maintenance-page a')].find(a=>a.pathname==='/console')?.textContent"), '先创建项目和部署目标');
    await evaluate("window.fetch = composeSourceFetch");
    await evaluate("history.pushState(null, '', '/node/local/containers'); dispatchEvent(new PopStateEvent('popstate'))");
    await until("document.querySelector('#create-container')?.getClientRects().length");
    assert.equal(await evaluate(`document.getElementById('container-filters')?.contains(document.getElementById('container-search'))`), true);
    if (await evaluate("CSS.supports('appearance', 'base-select') && CSS.supports('selector(::picker(select))')")) {
      assert.equal(await evaluate("document.querySelector('#container-state-filter selectedcontent')?.textContent.trim()"), '全部状态');
      assert.equal(await evaluate(`(() => {
        const picker = document.getElementById('container-state-filter');
        picker.value = 'running';
        const marker = picker.querySelector('selectedcontent [data-status=running]');
        const background = marker && getComputedStyle(marker).backgroundColor;
        picker.value = '';
        return Boolean(background && background !== 'rgba(0, 0, 0, 0)');
      })()`), true, 'the collapsed filter shows the current status marker');
    }
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.ok(await evaluate(`(() => {
      const filters = document.getElementById('container-filters').getBoundingClientRect();
      const create = document.getElementById('create-container').getBoundingClientRect();
      return filters.right <= create.left && Math.abs(filters.top - create.top) <= 2;
    })()`), 'mobile filters and create action share a row');
    await checkOpenSelect('#container-state-filter','select-filter-mobile');
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate(`
      window.maintenanceFetch = window.fetch;
      window.fetch = (path, options) => {
        if (path === '/api/v1/registries') return Promise.resolve(Response.json({items:[
          {id:'test-creds',name:'Hub',host:'docker.io',enabled:true,has_credential:true,repository_prefix:'library/test-app'}
        ]}));

        if (path === '/api/v1/nodes/local/operations' && options?.method === 'POST') {
          const body = JSON.parse(options.body);
          if (body.action === 'container.edit-config') return Promise.resolve(Response.json({
            id:'config',state:'succeeded',result:{edit_config:{environment:{APP_MODE:'old-mode',KEEP:'unchanged',EMPTY:''},labels:{team:'platform'},
              resources:{nano_cpus:500000000,memory_bytes:134217728,pids:64}}}
          }));
          if (body.action === 'container.create') {
            window.createBody = body;
            return Promise.resolve(Response.json({id:'create',action:'container.create',state:'succeeded',
              result:{resource_observed_at:new Date().toISOString(),container:{full_id:'d'.repeat(64),name:body.name,image:body.edit.image,state:'running'}}}));
          }
          if (body.action === 'container.rename') {
            window.renameBody = body;
            if (body.name === 'occupied-name') return Promise.resolve(Response.json({
              id:'rename-conflict',action:body.action,state:'failed',error:'名称已被使用'
            }));
            return Promise.resolve(Response.json({id:'rename',action:body.action,state:'succeeded',
              result:{resource_observed_at:new Date().toISOString(),container:{full_id:body.target,name:body.name,state:'running'}}}));
          }
          if (body.action === 'container.replace') {
            window.replacementBody = body;
            return Promise.resolve(Response.json({id:'replace',action:'container.replace',state:'succeeded',
              result:{container:{full_id:'e'.repeat(64)}}}));
          }
        }
        return maintenanceFetch(path,options);
      };
      document.querySelector('#create-container').click();
    `);
    await until("document.querySelector('#maintenance-page form')");
    assert.equal(await evaluate(`['name','image-source','image','restart'].every(name =>
      document.querySelector('[data-edit-group=basics]')?.querySelector('[name=' + name + ']'))`), true, 'core container fields share one section');
    await evaluate('window.scrollTo(0,0)');
    await screenshot('container-create');
    assert.equal(await evaluate("document.querySelector('.editor-nav [aria-current=location]')?.textContent"), '基础配置');
    assert.equal(await evaluate(`document.querySelector('[data-edit-group=ports] .editor-add-row').closest('.editor-group-heading') !== null`), true);
    assert.equal(await evaluate(`(() => {
      const button = document.querySelector('.editor-nav-submit');
      const bar = document.querySelector('.editor-submit-bar');
      return button.getBoundingClientRect().bottom <= innerHeight && button.getClientRects().length === 1 &&
        button.form === document.querySelector('.standalone-editor') && bar.getClientRects().length === 0;
    })()`), true, 'desktop preview sits in the navigation without covering form controls');
    assert.equal(await evaluate("document.querySelectorAll('.standalone-editor input[type=range]').length"),3);
    await evaluate("document.querySelector('[data-limit=nano_cpus]').focus()");
    await send('Input.dispatchKeyEvent',{type:'keyDown',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39},sessionId);
    await send('Input.dispatchKeyEvent',{type:'keyUp',key:'ArrowRight',code:'ArrowRight',windowsVirtualKeyCode:39},sessionId);
    assert.ok(await evaluate("Number(document.querySelector('[name=nano_cpus]').value) > 0"));
    await evaluate(`
      var createContainerForm = document.querySelector('#maintenance-page form');
      createContainerForm.elements.name.value = 'new-app';
      createContainerForm.elements.nano_cpus.value = '0.75';
      createContainerForm.elements.memory_bytes.value = '256';
      createContainerForm.elements.memory_bytes.dispatchEvent(new Event('input',{bubbles:true}));
      if (document.querySelector('[data-limit=memory_bytes]').value !== '256') throw new Error('memory slider out of sync');
      const pidsSlider = document.querySelector('[data-limit=pids]');
      pidsSlider.value = '96';
      pidsSlider.dispatchEvent(new Event('input',{bubbles:true}));
      createContainerForm.elements['image-source'].value = '@custom';
      createContainerForm.elements['image-source'].dispatchEvent(new Event('change',{bubbles:true}));
      createContainerForm.elements['image-host'].value = 'registry.example.test:5000';
      createContainerForm.elements.image.value = 'team/alpine:3.20';
      document.querySelector('.editor-nav-submit').click();
    `);
    assert.match(await evaluate("document.querySelector('.compose-preview').textContent"), /registry\.example\.test:5000\/team\/alpine:3\.20/);
    assert.deepEqual(await evaluate("splitStandaloneImage('sha256:' + 'a'.repeat(64))"), ['@local','sha256:' + 'a'.repeat(64)]);
    await evaluate(`
      createContainerForm.elements['image-source'].value = 'docker.io';
      createContainerForm.elements['image-source'].dispatchEvent(new Event('change',{bubbles:true}));
      createContainerForm.elements.image.value = 'alpine:3.20';
      document.querySelector('[data-edit-group=volumes] .editor-add-row').click();
      if (document.querySelector('[data-field=bind]')) throw new Error('host path can be selected');
      document.querySelector('[data-edit-group=volumes] [data-field=volume]').value = 'test-data';
      document.querySelector('[data-edit-group=volumes] [data-field=destination]').value = '/site';
      document.querySelector('[data-edit-group=volumes] [data-field=mode]').value = 'ro';
      createContainerForm.requestSubmit();
      document.querySelector('.compose-preview button').click();
    `);
    await until("document.getElementById('maintenance-status').textContent.includes('操作成功')");
    assert.equal(await evaluate('createBody.name'), 'new-app');
    assert.deepEqual(await evaluate('createBody.edit.resources'),{nano_cpus:750000000,memory_bytes:268435456,pids:96});
    assert.equal(await evaluate("nodeSnapshot.overview.containers.find(container => container.name === 'new-app')?.state"),'running');
    await evaluate("nodeResourceChanges.delete('containers/'+'d'.repeat(64)); void loadNodeResources(true)");
    assert.equal(await evaluate('createBody.edit.image'), 'docker.io/alpine:3.20');
    assert.deepEqual(await evaluate('createBody.edit.volumes'), ['test-data:/site:ro']);
    assert.match(await evaluate("document.querySelector('#maintenance-results a').pathname"), /dddd$/);
    await evaluate(`history.pushState(null, '', '/node/local/containers/' + 'c'.repeat(64) + '/edit'); dispatchEvent(new PopStateEvent('popstate'))`);
    await until("document.querySelector('#maintenance-page form')");
    assert.equal(await evaluate("document.getElementById('maintenance-status').textContent"),'');
    assert.ok(await evaluate("document.querySelector('#maintenance-page select[name=image-source] option[value=\"registry.example.test\"]')"));
    assert.equal(await evaluate("document.querySelector('.standalone-editor [name=name]')?.value"),'edge-proxy');
    await evaluate(`
      const form = document.querySelector('.standalone-editor');
      form.elements.name.value = 'occupied-name';
      form.elements.pids.value = '65';
      form.requestSubmit();
    `);
    assert.match(await evaluate("document.querySelector('.compose-preview').textContent"), /重建容器.*PID 上限/);
    await evaluate("document.querySelector('.compose-preview button').click()");
    await until("document.getElementById('maintenance-status').textContent.includes('名称已被使用')");
    assert.deepEqual(await evaluate('renameBody.edit'),{resources:{pids:65}});
    await evaluate(`
      form.elements.pids.value = '64';
      form.elements.name.value = 'edge-gateway';
      form.requestSubmit();
    `);
    assert.match(await evaluate("document.querySelector('.compose-preview').textContent"), /edge-proxy → edge-gateway.*CI.*Webhook/);
    await evaluate("document.querySelector('.compose-preview button').click()");
    await until("document.getElementById('maintenance-status').textContent.includes('操作成功')");
    assert.deepEqual(await evaluate("({action:renameBody.action,target:renameBody.target,name:renameBody.name,old:renameBody.expected_name,hasEdit:'edit' in renameBody})"),
      {action:'container.rename',target:'c'.repeat(64),name:'edge-gateway',old:'edge-proxy',hasEdit:false});
    assert.match(await evaluate("document.querySelector('#maintenance-results a').pathname"), /cccc$/);
    assert.equal(await evaluate("nodeSnapshot.overview.containers.find(item => item.full_id === renameBody.target)?.name"),'edge-gateway');
    await evaluate("document.getElementById('maintenance-back').click()");
    await until("!document.querySelector('.standalone-editor')");
    await evaluate(`history.pushState(null, '', '/node/local/containers/' + 'c'.repeat(64) + '/edit'); dispatchEvent(new PopStateEvent('popstate'))`);
    await until("document.querySelector('.standalone-editor')");
    await evaluate(`
      var replacementForm = document.querySelector('#maintenance-page form');
      if (replacementForm.elements.nano_cpus.value !== '0.5' ||
          replacementForm.elements.memory_bytes.value !== '128' || replacementForm.elements.pids.value !== '64')
        throw new Error('resource limits were not restored');
      const cpuSlider = document.querySelector('[data-limit=nano_cpus]');
      if (cpuSlider.value !== '0.5') throw new Error('CPU slider was not restored');
      cpuSlider.value = '0';
      cpuSlider.dispatchEvent(new Event('input',{bubbles:true}));
      replacementForm.requestSubmit();
      if (!document.querySelector('.compose-preview').textContent.includes('重建容器') ||
          !document.querySelector('.compose-preview').textContent.includes('不限')) throw new Error('clearing CPU limit did not preview replacement');
    `);
    await evaluate(`
      replacementForm.elements.nano_cpus.value = '0.75';
      replacementForm.requestSubmit();
      if (!document.querySelector('.compose-preview').textContent.includes('Docker 原地更新'))
        throw new Error('resource-only edit did not preview in-place update');
      replacementForm.elements.nano_cpus.value = '0.5';
      replacementForm.elements.image.value = 'test-app:v1';
      replacementForm.elements.restart.value = 'unless-stopped';
      document.querySelector('[data-edit-group=ports] .editor-add-row').click();
      document.querySelector('[data-edit-group=ports] [data-field=host]').value = '8080';
      document.querySelector('[data-edit-group=ports] [data-field=container]').value = '80';
      if (document.querySelector('[data-edit-group=environment] [data-field=value]').value !== 'old-mode' ||
          document.querySelector('[data-edit-group=labels] [data-field=value]').value !== 'platform')
        throw new Error('existing environment or label value was not restored');
      document.querySelector('[data-edit-group=environment] [data-field=value]').value = 'production';
      document.querySelector('[data-edit-group=volumes] .editor-add-row').click();
      document.querySelector('[data-edit-group=volumes] .editor-row:last-child [data-field=volume]').value = 'test-data';
      document.querySelector('[data-edit-group=volumes] .editor-row:last-child [data-field=destination]').value = '/data';
      document.querySelector('[data-edit-group=networks] .editor-add-row').click();
      document.querySelector('[data-edit-group=networks] [data-field=network]').value = 'test-net';
      renderWorkspaceBody();
    `);
    assert.equal(await evaluate("document.querySelector('#maintenance-page form') === replacementForm"), true, 'refresh keeps the draft form');
    await screenshot('container-edit');
    await checkOpenSelect('[data-edit-group=networks] select[data-field=network]','select-network-editor');
    const secondMountCaption = "document.querySelector('[data-edit-group=ports] .editor-row:last-child label:has([data-field=container]) .editor-field-caption')";
    assert.equal(await evaluate("document.querySelector('[data-edit-group=networks] select[data-field=network]').getAttribute('aria-label')"),'节点网络');
    assert.equal(await evaluate("document.querySelector('.editor-remove-row').getAttribute('aria-label')"), '移除一项端口映射');
    assert.equal(await evaluate("document.querySelector('.editor-remove-row svg')?.getAttribute('aria-hidden')"), 'true');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-edit-group=volumes] .editor-row:last-child select[data-field=volume] option')).map(option => option.value)"), ['', 'test-data']);
    await evaluate("Array.from(document.querySelectorAll('.editor-nav button')).find(button => button.textContent === '卷挂载').click()");
    assert.equal(await evaluate("document.activeElement.textContent"), '卷挂载');
    assert.equal(await evaluate("document.querySelector('.editor-nav [aria-current=location]').textContent"), '卷挂载');
    assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('[data-edit-group=networks] select[data-field=network] option')).map(option => option.value)"), ['', 'test-net']);
    assert.equal(await evaluate("document.querySelector('[data-edit-group=volumes] [data-field=bind]')"), null);
    assert.match(await evaluate("document.querySelector('[data-edit-group=volumes]').textContent"),/现有宿主机绑定目录.*\/srv\/site.*\/site.*只读/s);

    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth"), true);
    assert.ok(await evaluate(secondMountCaption + ".getClientRects().length"));
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.editor-nav')).position"), 'sticky');
    assert.equal(await evaluate("document.querySelector('.editor-submit-bar button').getClientRects().length > 0 && document.querySelector('.editor-nav-submit').getClientRects().length === 0"), true, 'mobile keeps its own visible submit control');
    await evaluate("Array.from(document.querySelectorAll('.editor-nav button')).find(button => button.textContent === '环境变量').click()");
    assert.equal(await evaluate(`(() => {
      const nav = document.querySelector('.editor-nav').getBoundingClientRect();
      const current = document.querySelector('.editor-nav [aria-current=location]');
      const mark = getComputedStyle(current,'::before');
      const box = current.getBoundingClientRect();
      return box.left >= nav.left - 1 && box.right <= nav.right + 1 && parseFloat(mark.width) > parseFloat(mark.height) &&
        document.activeElement.textContent === '环境变量' && nav.top >= 0 &&
        nav.bottom <= innerHeight && document.activeElement.getBoundingClientRect().top >= nav.bottom;
    })()`), true, 'sticky navigation shows the active section and leaves the destination visible');
    await screenshot('editor-section-nav-mobile');
    assert.equal(await evaluate(`(() => {
      const row = document.querySelector('[data-edit-group=environment] .editor-row');
      return row.querySelector('.editor-remove-row').getBoundingClientRect().left >= row.querySelector('label').getBoundingClientRect().right;
    })()`), true, 'a narrow key-value row uses one line for its name and remove action');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate('replacementForm.requestSubmit()');
    assert.match(await evaluate(`document.querySelector('.compose-preview').textContent`), /端口映射.*环境变量/);
    assert.equal(await evaluate(`document.querySelector('.compose-preview button').textContent`), '确认替换');
    assert.equal(await evaluate("document.querySelector('.compose-preview').textContent.includes('production')"), false);
    await evaluate("document.querySelector('.compose-preview button').click()");
    await until("document.getElementById('maintenance-status').textContent.includes('操作成功')");
    assert.deepEqual(await evaluate("replacementBody.edit.ports"), ['8080:80/tcp']);
    assert.deepEqual(await evaluate("replacementBody.edit.volumes"), ['test-data:/data']);
    assert.deepEqual(await evaluate("replacementBody.edit.networks"), ['test-net']);
    assert.equal(await evaluate("replacementBody.edit.image"), 'docker.io/test-app:v1');
    assert.deepEqual(await evaluate("replacementBody.edit.pull_scope"), {registry_id:'test-creds'});
    assert.equal(await evaluate("'pull_scope' in createBody.edit"), false, 'a different repository must not receive the authorization');

    assert.equal(await evaluate("replacementBody.edit.environment.APP_MODE"), 'production');
    assert.deepEqual(await evaluate("Object.keys(replacementBody.edit.environment)"), ['APP_MODE']);
    assert.equal(await evaluate("'binds' in replacementBody.edit || 'labels' in replacementBody.edit"), false);
    assert.equal(await evaluate("document.getElementById('management-dialog').open"), false);
    assert.match(await evaluate("document.querySelector('#maintenance-results a').pathname"), /eeee$/);
    assert.equal(await evaluate("document.getElementById('maintenance-back').pathname"), '/node/local/containers');
    await until('!pendingNodeRead');
    await evaluate(`
      window.managedStack = 'moori-' + 'f'.repeat(32);
      window.managedLoads = 0;
      window.managedApplies = 0;
      window.fetch = (path, options) => {
        if (path.endsWith('/compose-projects/' + managedStack)) {
          return Promise.resolve(++managedLoads === 1 ? new Response('temporary source error', {status:503}) :
            Response.json({project:'demo',deployment:'source',node:{agent:'local',generation:1}}));
        }
        if (path.endsWith('/compose-apply')) {
          managedApplies++;
          return new Promise(resolve => { window.finishManagedApply = resolve; });
        }
        if (path.endsWith('/compose-preview')) {
          window.maintainedBody = JSON.parse(options.body);
          return Promise.resolve(Response.json({
            compose: maintainedBody.compose, snapshot_digest:'preview', node:{agent:'local',generation:1}, }));
        }
        if (path.endsWith('/deployments/source')) return Promise.resolve(Response.json({
          id:'source',state:'succeeded',release:'v1',snapshot:{
            target:'production',compose:{services:{web:{image:'nginx@sha256:'+'a'.repeat(64), ports:['8080:80','8443:443'], command:['nginx','-g','daemon off;']},
              db:{image:'postgres@sha256:'+'b'.repeat(64), environment:{KEEP:'current',REMOVE:'retire'}}},
              volumes:{appdata:{}},networks:{backend:{}}}
          }
        }));
        return maintenanceFetch(path,options);
      };
      history.pushState(null, '', '/deployment/demo/source/edit'); dispatchEvent(new PopStateEvent('popstate'));
    `);
    await until("document.querySelector('#maintenance-page form')");
    const savedCompose = await evaluate("JSON.parse(document.querySelector('textarea[name=saved-compose]').value)");
    assert.deepEqual(savedCompose.services.web.command, ['nginx','-g','daemon off;']);
    assert.deepEqual(savedCompose.services.db.environment, {KEEP:'current',REMOVE:'retire'});
    assert.equal(await evaluate("document.querySelector('textarea[name=saved-compose]').readOnly"), true);
    assert.equal(await evaluate(unloadBlocked),false,'opening a managed Compose editor leaves navigation available');
    await evaluate(`
      var editor = document.querySelector('#maintenance-page form');
      editor.elements.restart.value = 'always';
      editor.elements.service.value = 'db';
      editor.elements.service.dispatchEvent(new Event('change'));
      document.querySelector('[data-edit-group=labels] .editor-add-row').click();
      document.querySelector('[data-edit-group=labels] [data-field=key]').value = 'team';
      document.querySelector('[data-edit-group=labels] [data-field=value]').value = 'ops';
      document.querySelectorAll('[data-edit-group=environment] .editor-remove-row')[1].click();
      document.querySelector('[data-edit-group=environment] .editor-add-row').click();
      document.querySelectorAll('[data-edit-group=environment] [data-field=key]')[1].value = 'MODE';
      document.querySelectorAll('[data-edit-group=environment] [data-field=value]')[1].value = 'prod';
      document.querySelector('[data-edit-group=volumes] .editor-add-row').click();
      document.querySelector('[data-edit-group=volumes] [data-field=source]').value = 'appdata';
      document.querySelector('[data-edit-group=volumes] [data-field=destination]').value = '/var/lib/app';
      document.querySelector('[data-edit-group=networks] .editor-add-row').click();
      document.querySelector('[data-edit-group=networks] [data-field=network]').value = 'backend';
    `);
    assert.deepEqual(await evaluate(`Array.from(editor.elements).filter(control => control.willValidate && !control.validity.valid)
      .map(control => [control.name,control.value,control.validationMessage])`), []);
    await evaluate('editor.requestSubmit()');
    await until("document.querySelector('.compose-preview button') || document.getElementById('maintenance-status').textContent");
    assert.equal(await evaluate("document.getElementById('maintenance-status').textContent"), '');
    assert.equal(await evaluate("document.querySelector('.compose-preview button')?.textContent"), '确认部署');
    assert.deepEqual(await evaluate(`JSON.parse(maintainedBody.compose).services.web.ports`), ['8080:80','8443:443']);
    assert.equal(await evaluate(`JSON.parse(maintainedBody.compose).services.web.restart`), 'always');
    assert.equal(await evaluate(`JSON.parse(maintainedBody.compose).services.db.labels.team`), 'ops');
    assert.deepEqual(await evaluate("JSON.parse(maintainedBody.compose).services.db.environment"), {KEEP:'current',MODE:'prod'});
    assert.deepEqual(await evaluate("JSON.parse(maintainedBody.compose).services.db.volumes"), ['appdata:/var/lib/app']);
    assert.deepEqual(await evaluate("JSON.parse(maintainedBody.compose).services.db.networks"), ['backend']);
    await evaluate("document.querySelector('.compose-preview button').click()");
    await until('managedApplies === 1');
    assert.equal(await evaluate(unloadBlocked),true,'service edits remain protected until deployment is accepted');
    assert.equal(await evaluate("editor.elements.service.disabled && editor.querySelector('button[type=submit]').disabled"), true);
    await evaluate(`finishManagedApply(new Response('temporary apply error',{status:503}))`);
    await until("!editor.elements.service.disabled && document.getElementById('maintenance-status').textContent.includes('temporary apply error')");
    await evaluate("document.querySelector('.compose-preview button').click()");
    await until('managedApplies === 2');
    await evaluate(`
      var managedFetch = window.fetch;
      window.fetch = async (path, options) => {
        const response = await managedFetch(path,path.endsWith('/resources') ? {...options,headers:{}} : options);
        if (path !== '/api/v1/nodes/local/resources') return response;
        const result = await response.json();
        result.updated_at = new Date(Date.now()+1000).toISOString();
        result.overview.compose_projects.push({name:managedStack,services:['web']});
        return Response.json(result);
      };
      window.confirm = () => { window.confirmedManagedLeave = true; return true; };
      try {
        history.pushState(null, '', '/node/local/compose/' + managedStack + '/edit');
        dispatchEvent(new PopStateEvent('popstate'));
      } finally {
        window.confirm = originalConfirm;
      }
    `);
    await until("document.getElementById('maintenance-status').textContent.includes('temporary source error')");
    assert.equal(await evaluate('window.confirmedManagedLeave'),true,'leaving a pending deployment requires confirmation');
    await evaluate("finishManagedApply(Response.json({id:'old-deployment'}))");
    assert.equal(await evaluate("document.querySelector('#maintenance-page .compose-preview')"), null);
    assert.equal(await evaluate("document.querySelector('#maintenance-results button')?.textContent"), '重试读取配置');
    await evaluate("document.querySelector('#maintenance-results button').click()");
    await until("managedLoads === 2 && document.querySelector('#maintenance-page form')");
    await evaluate(`window.fetch = maintenanceFetch; history.pushState(null, '', '/node/local/containers'); dispatchEvent(new PopStateEvent('popstate'))`);
    await evaluate("document.querySelector('#node-resource-nav a[data-category=containers]').click()");
    await until("document.querySelector('#resource-view tbody tr')");
    assert.equal(await evaluate("document.getElementById('container-search').value"), 'test-web');
    assert.match(await evaluate(`document.getElementById('resource-view').textContent`), /test-web.*15.5%.*1.0 MiB/);
    await until('!pendingNodeRead');
    await evaluate(`
      window.snapshotFetch = window.fetch;
      window.resourceReads = 0;
      window.fetch = async (path, options) => {
        if (path !== '/api/v1/nodes/local/resources') return snapshotFetch(path, options);
        const read = ++resourceReads;
        if (read === 1) await new Promise(resolve => { window.releaseResourceRead = resolve; });
        if (read >= 4) return new Response('node unavailable', {status:503});
        const response = await snapshotFetch(path,path.endsWith('/resources') ? {...options,headers:{}} : options);
        const result = await response.json();
        if (read <= 2) window.fixedSnapshotTimestamp = new Date(Date.now()+1000+read).toISOString();
        result.updated_at = fixedSnapshotTimestamp;
        result.contact = read === 3 ? 'offline' : 'online';
        if (read === 3) result.last_contact = '2026-01-01T00:00:00Z';
        if (read >= 2) result.overview.containers[0].stats.cpu_percent = 24.5;
        return Response.json(result);
      };
      void loadNodeResources();
      document.getElementById('reload-resources').click();
    `);
    assert.equal(await evaluate('resourceReads'), 1, 'refresh should queue behind an in-flight read');
    await until("!document.getElementById('page-progress').hidden && document.getElementById('reload-resources').getAttribute('aria-busy') === 'true'");
    await evaluate('releaseResourceRead()');
    await until("document.getElementById('resource-view').textContent.includes('24.5%')");
    await until("document.getElementById('page-progress').hidden && !document.getElementById('reload-resources').hasAttribute('aria-busy')");
    assert.equal(await evaluate("document.getElementById('container-search').value"), 'test-web');
    await evaluate("document.getElementById('reload-resources').click()");
    await until("document.getElementById('sidebar-node-status').dataset.contact === 'offline'");
    assert.match(await evaluate("document.getElementById('node-recovery').textContent"), /本机执行器离线.*上次连接.*仅供查看/);
    assert.equal(await evaluate("document.getElementById('create-container').hidden"), true);
    assert.equal(await evaluate("document.querySelector('#resource-view button.danger')"), null);
    assert.equal(await evaluate("document.getElementById('container-search').value"), 'test-web');
    await evaluate("document.getElementById('reload-resources').click()");
    await until("document.getElementById('resource-status').textContent.includes('保留上次快照')");
    assert.match(await evaluate("document.getElementById('resource-view').textContent"), /24.5%/);
    await evaluate(`
      window.fetch = async (path,options) => {
        const response = await snapshotFetch(path,path.endsWith('/resources') ? {...options,headers:{}} : options);
        if (path !== '/api/v1/nodes/local/resources') return response;
        return Response.json({...await response.json(),updated_at:fixedSnapshotTimestamp,contact:'online',management_available:false});
      };
      document.getElementById('reload-resources').click();
    `);
    await until("document.getElementById('node-recovery').textContent.includes('Docker 管理尚未就绪')");
    assert.equal(await evaluate("document.getElementById('create-container').hidden"), true);
    await evaluate(`window.fetch = snapshotFetch; document.getElementById('reload-resources').click()`);
    await until("document.getElementById('node-recovery').hidden && !document.getElementById('create-container').hidden");
    await evaluate(`
      window.logFetch = window.fetch;
      window.logCalls = [];
      window.logRequests = [];
      window.liveLogReads = [];
      window.enableLiveLogs = false;
      window.fetch = (path, options) => {
        const base = '/api/v1/nodes/local/operations';
        if (path.includes('/log-stream?')) {
          if (!enableLiveLogs) return Promise.resolve(new Response('live logs unavailable',{status:503}));
          const call = {path,signal:options.signal};
          const stream = new ReadableStream({
            start(controller) { call.append = value => controller.enqueue(typeof value === 'string' ? new TextEncoder().encode(value) : value); },
            cancel() { call.canceled = true; }
          });
          liveLogReads.push(call);
          return Promise.resolve(new Response(stream,{headers:{'Content-Type':'text/plain; charset=utf-8'}}));
        }
        if (path === base && options?.method === 'POST') {
          const command = JSON.parse(options.body);
          if (command.action === 'container.logs') {
            logCalls.push(command);
            logRequests.push({submitted:performance.now()});
            window.logSignal = options.signal;
            return Promise.resolve(Response.json({state:'queued', id:String(logCalls.length)}));
          }
        }
        if (path.startsWith(base + '/')) {
          const number = Number(path.substring(base.length + 1));
          const call = logCalls[number - 1];
          logRequests[number - 1].firstRead ??= performance.now();
          if (number === 5) {
            window.pendingLogRead = true;
            return new Promise((_resolve,reject) => {
              options.signal.addEventListener('abort', () => reject(options.signal.reason), {once:true});
            });
          }
          const log = Array.from({length:120 + number},(_,i) => 'application log line ' + i)
            .concat('test logs ' + number + ' / ' + call.tail).join(String.fromCharCode(10));
          return Promise.resolve(Response.json({state:'succeeded', result:{log, truncated:call.tail === 1000}}));
        }
        return logFetch(path, options);
      };
      const logContainerRow = [...document.querySelectorAll('#resource-view tr')].find(row => row.textContent.includes('test-web'));
      window.firstLogLink = logContainerRow.querySelector('a[aria-label="查看日志"]');
      firstLogLink?.click();
    `);
    const containerPath = '/node/local/containers/' + 'a'.repeat(64);
    assert.equal(await evaluate('firstLogLink?.pathname'), containerPath + '/logs');
    await until(`location.pathname === '${containerPath}/logs' && !document.getElementById('container-logs-page').hidden`);
    assert.equal(await evaluate("document.getElementById('node-context').hidden"),true);
    assert.equal(await evaluate("document.getElementById('management-dialog').open"), false);
    assert.equal(await evaluate("document.getElementById('node-resources').hidden"), true);
    assert.equal(await evaluate("document.activeElement.id"), 'container-logs-title');
    assert.equal(await evaluate("document.getElementById('container-logs-title').textContent"),'test-web');
    assert.equal(await evaluate("document.getElementById('container-logs-back').pathname"), '/node/local/containers');
    assert.equal(await evaluate(`document.querySelector('#container-logs-controls select[name=tail]')?.value`), '200');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#container-logs-controls select[name=tail] option')].map(option => option.value)`), ['100', '200', '500', '1000']);
    assert.equal(await evaluate(`document.querySelector('#container-logs-controls input[name=auto-refresh]').checked`), true);
    assert.match(await evaluate("document.querySelector('#container-logs-controls .log-auto').textContent"), /实时/);
    await until(`document.getElementById('container-logs-output').textContent.includes('test logs 1 / 200')`);
    const logPosition = '(() => { const log = document.getElementById("container-logs-output"); return [log.scrollTop, log.scrollHeight - log.clientHeight]; })()';
    let [top, bottom] = await evaluate(logPosition);
    assert.ok(bottom > 0 && Math.abs(top - bottom) <= 2, 'first log result starts at the bottom');
    const logLayout = `(() => {
      const page = document.scrollingElement;
      const log = document.getElementById('container-logs-output');
      return [page.scrollHeight > page.clientHeight + 1, log.scrollHeight > log.clientHeight + 1];
    })()`;
    assert.deepEqual(await evaluate(logLayout),[false,true],'desktop logs have one vertical scrollbar');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.deepEqual(await evaluate(logLayout),[false,true],'portrait logs have one vertical scrollbar');
    await send('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:1,mobile:true},sessionId);
    assert.deepEqual(await evaluate(logLayout),[true,false],'short windows use only document scrolling');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate("var logViewport=document.getElementById('container-logs-output'); logViewport.scrollTop=logViewport.scrollHeight");
    const scrollTheme = "getComputedStyle(document.documentElement).getPropertyValue('--scroll-thumb').trim()";
    const mouseThemeMedia = '(hover: hover) and (pointer: fine) and (forced-colors: none)';
    const mouseThemeMatches = await evaluate('matchMedia(' + JSON.stringify(mouseThemeMedia) + ').matches');
    assert.equal(Boolean(await evaluate(scrollTheme)),mouseThemeMatches,'scrollbar styling follows the reported input device');
    // A headless Linux runner can report no pointing device. Exercise the
    // desktop declarations there too, then restore the real media condition.
    await evaluate(`window.mouseThemeRule = [...document.styleSheets].flatMap(sheet=>[...sheet.cssRules])
      .find(rule=>rule instanceof CSSMediaRule && rule.conditionText===${JSON.stringify(mouseThemeMedia)});
      mouseThemeRule.media.mediaText = 'all'`);
    assert.ok(await evaluate(scrollTheme),'the fine-pointer theme defines a thumb color');
    assert.ok(await evaluate(`(() => {
      const log = document.getElementById('container-logs-output');
      const bar = getComputedStyle(log,'::-webkit-scrollbar');
      const thumb = el => getComputedStyle(el,'::-webkit-scrollbar-thumb').backgroundColor;
      return bar.width === '12px' && bar.height === '12px' && thumb(log) !== thumb(document.documentElement);
    })()`),'horizontal and vertical scrollbars share a hit area with a distinct dark thumb');
    await evaluate('mouseThemeRule.media.mediaText=' + JSON.stringify(mouseThemeMedia));
    await screenshot('container-logs');
    await send('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]},sessionId);
    assert.equal(await evaluate(scrollTheme),'','high-contrast mode uses native scrollbars');
    await send('Emulation.setEmulatedMedia',{features:[]},sessionId);
    await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1},sessionId);
    assert.equal(await evaluate(scrollTheme),'','touch scrolling uses native scrollbars');
    await send('Emulation.setTouchEmulationEnabled',{enabled:false},sessionId);
    assert.match(await evaluate("document.getElementById('container-logs-status').textContent"), /每 3 秒.*快照/);
    const firstPoll = await evaluate('logRequests[0].firstRead - logRequests[0].submitted');
    assert.ok(firstPoll < 850, 'first log result lookup took ' + firstPoll + ' ms');
    await until(`document.getElementById('container-logs-output').textContent.includes('test logs 2 / 200')`, 180);
    const setLogFilter = async value => evaluate(`(() => {
      const field = document.querySelector('#container-logs-controls input[name=log-filter]');
      field.value = ${JSON.stringify(value)};
      field.dispatchEvent(new Event('input'));
      return document.querySelector('.log-filter-count').textContent;
    })()`);
    assert.equal(await setLogFilter('log'),'匹配 123 / 123 行');
    assert.equal(await setLogFilter(''),'');
    assert.ok(await evaluate('logRequests[1].submitted - logRequests[0].firstRead >= 2900'), 'default refresh waits three seconds after reading');
    [top, bottom] = await evaluate(logPosition);
    assert.ok(Math.abs(top - bottom) <= 2, 'automatic refresh follows the tail from the bottom');
    const readingPosition = await evaluate("document.getElementById('container-logs-output').scrollTop = 96");

    const autoRefresh = `document.querySelector('#container-logs-controls input[name=auto-refresh]')`;
    await evaluate(autoRefresh + '.click()');
    assert.equal(await evaluate(autoRefresh + '.checked'), false);
    assert.equal(await evaluate(autoRefresh + '.getAttribute("role")'), 'switch');
    const logTail = `document.querySelector('#container-logs-controls select[name=tail]')`;
    if (await evaluate("CSS.supports('appearance', 'base-select') && CSS.supports('selector(::picker(select))')")) {
      const press = async (key, code, windowsVirtualKeyCode) => {
        const params = {key, code, windowsVirtualKeyCode};
        await send('Input.dispatchKeyEvent', {type:'keyDown', text:key === ' ' ? key : undefined, ...params}, sessionId);
        await send('Input.dispatchKeyEvent', {type:'keyUp', ...params}, sessionId);
      };
      await evaluate(logTail + '.focus()');
      await press(' ', 'Space', 32);
      await until(logTail + '.matches(":open")');
      const elevation = await evaluate(`(() => {
        const trigger = getComputedStyle(${logTail});
        const popup = getComputedStyle(${logTail}, '::picker(select)');
        return [trigger.borderTopWidth, popup.borderTopWidth, trigger.boxShadow, popup.boxShadow, popup.colorScheme];
      })()`);
      assert.deepEqual(elevation.slice(0, 2), ['0px', '0px']);
      assert.notEqual(elevation[2], 'none');
      assert.notEqual(elevation[3], 'none');
      assert.equal(elevation[4], 'light');
      await press('Escape', 'Escape', 27);
      await until('!' + logTail + '.matches(":open")');
      assert.equal(await evaluate(logTail + '.value'), '200');
      await press(' ', 'Space', 32);
      await until(logTail + '.matches(":open")');
      await press('ArrowDown', 'ArrowDown', 40);
      await press('ArrowDown', 'ArrowDown', 40);
      await press('Enter', 'Enter', 13);
      await until(logTail + '.value === "1000"');
    } else {
      await evaluate(`${logTail}.value = '1000'; ${logTail}.dispatchEvent(new Event('change'));`);
    }
    assert.equal(await evaluate('logCalls.length'),2,'changing line count while paused keeps the current output frozen');
    await evaluate("document.querySelector('#container-logs-controls .log-refresh').click()");
    await until(`document.getElementById('container-logs-output').textContent.includes('test logs 3 / 1000')`);
    assert.equal(await evaluate(`document.getElementById('container-logs-status').textContent.includes('截断')`), true);
    await delay(3300);
    assert.equal(await evaluate('logCalls.length'), 3, 'pausing must stop automatic log refresh');

    await evaluate(autoRefresh + '.click()');
    assert.equal(await evaluate(autoRefresh + '.checked'), true);
    await until(`document.getElementById('container-logs-output').textContent.includes('test logs 4 / 1000')`, 180);
    [top, bottom] = await evaluate(logPosition);
    assert.ok(top < bottom && Math.abs(top - readingPosition) <= 2, 'automatic refresh keeps the reading position when scrolled up');
    assert.deepEqual(await evaluate(`logCalls.map(call => [call.tail, call.generation, call.target])`), [
      [200, 1, 'a'.repeat(64)], [200, 1, 'a'.repeat(64)], [1000, 1, 'a'.repeat(64)], [1000, 1, 'a'.repeat(64)],
    ]);
    await evaluate(`document.querySelector('#container-logs-controls .log-refresh').click()`);
    await until('logCalls.length === 5 && window.pendingLogRead');
    await evaluate("document.getElementById('container-logs-back').click()");
    await until("location.pathname === '/node/local/containers' && logSignal.aborted");
    await delay(3300);
    assert.equal(await evaluate('logCalls.length'), 5, 'leaving the log page must stop automatic refresh');
    assert.equal(await evaluate("document.getElementById('container-logs-output').textContent"), '');

    await evaluate(`document.querySelector('#resource-view a[href="${containerPath}"]').click()`);
    await until("document.getElementById('container-heading')?.textContent === 'test-web'");
    await evaluate(`document.querySelector('#resource-view a[href="${containerPath}/logs"]').click()`);
    await until(`location.pathname === '${containerPath}/logs' && document.getElementById('container-logs-output').textContent.includes('test logs 6 / 200')`);
    await evaluate("document.getElementById('container-logs-back').click()");
    await until(`location.pathname === '${containerPath}' && !document.getElementById('container-logs-output').textContent`);
    await evaluate(`
      window.enableLiveLogs = true;
      document.querySelector('#resource-view a[href="${containerPath}/logs"]').click();
    `);
    await until('liveLogReads.length === 1');
    const firstStream = new URL(await evaluate('liveLogReads[0].path'),pageURL);
    assert.match(firstStream.pathname,/\/containers\/a{64}\/log-stream$/);
    assert.deepEqual(Object.fromEntries(firstStream.searchParams),{tail:'200',generation:'1',timestamps:'false'});
    await evaluate(`liveLogReads[0].append(Array.from({length:128},(_,i)=>'live initial line '+i).join('\\n')+'\\n')`);
    await until("document.getElementById('container-logs-output').textContent.includes('live initial line 127')");
    assert.match(await evaluate("document.getElementById('container-logs-status').textContent"), /实时日志已连接/);
    [top,bottom] = await evaluate(logPosition);
    assert.ok(Math.abs(top-bottom) <= 2,'first live result follows the bottom');
    await evaluate(`
      document.getElementById('container-logs-output').scrollTop = 96;
      const bytes = new TextEncoder().encode('实时增量欧元 €\\n');
      liveLogReads[0].append(bytes.subarray(0,2));
      liveLogReads[0].append(bytes.subarray(2));
    `);
    await until("document.getElementById('container-logs-output').textContent.includes('实时增量欧元 €')");
    assert.equal((await evaluate(logPosition))[0],96,'stream updates keep the reading position');
    assert.match(await evaluate("document.getElementById('container-logs-output').textContent"), /live initial line 0/);
    await evaluate(autoRefresh + '.click()');
    await until('liveLogReads[0].signal.aborted && liveLogReads[0].canceled');
    assert.match(await evaluate("document.getElementById('container-logs-output').textContent"), /实时增量欧元/);
    assert.equal(await evaluate('logCalls.length'),6,'starting and pausing live logs does not read snapshots');
    await evaluate("document.querySelector('#container-logs-controls input[name=log-timestamps]').click()");
    await evaluate("document.querySelector('#container-logs-controls .log-refresh').click()");
    await until("document.getElementById('container-logs-output').textContent.includes('test logs 7 / 200')");
    assert.equal(await evaluate('logCalls[6].timestamps'),true);
    assert.equal(await evaluate('liveLogReads.length'),1,'manual refresh while paused uses one snapshot and does not resume streaming');
    await evaluate(`
      document.querySelector('#container-logs-controls select[name=tail]').value = '100';
      document.querySelector('#container-logs-controls select[name=tail]').dispatchEvent(new Event('change'));
      document.querySelector('#container-logs-controls input[name=auto-refresh]').click();
    `);
    await until('liveLogReads.length === 2');
    const secondStream = new URL(await evaluate('liveLogReads[1].path'),pageURL);
    assert.deepEqual(Object.fromEntries(secondStream.searchParams),{tail:'100',generation:'1',timestamps:'true'});
    await evaluate(`liveLogReads[1].append(Array.from({length:130},(_,i)=>'reconnected '+i).join('\\n')+'\\n')`);
    await until("document.getElementById('container-logs-output').textContent.includes('reconnected 129')");
    assert.match(await evaluate("document.getElementById('container-logs-output').textContent"), /^reconnected 30\n/);
    await evaluate("liveLogReads[1].append('界'.repeat(25000)+' recent')");
    await until("document.getElementById('container-logs-output').textContent.endsWith(' recent')");
    assert.ok(await evaluate("new TextEncoder().encode(document.getElementById('container-logs-output').textContent).length <= 65536"),'live output is byte-bounded');
    await evaluate("Object.defineProperty(document,'hidden',{configurable:true,value:true}); document.dispatchEvent(new Event('visibilitychange'))");
    await until('liveLogReads[1].signal.aborted && liveLogReads[1].canceled');
    await evaluate("delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))");
    await until('liveLogReads.length === 3');
    await until("document.getElementById('container-logs-output').textContent === '暂无容器日志。'");
    assert.equal(await evaluate("document.querySelector('[name=log-run-scope]').value"),'current');
    await evaluate("const scope = document.querySelector('[name=log-run-scope]'); scope.value = 'all'; scope.dispatchEvent(new Event('change'))");
    await until('liveLogReads.length === 4 && liveLogReads[2].signal.aborted');
    assert.equal(new URL(await evaluate('liveLogReads[3].path'),pageURL).searchParams.get('all_log_runs'),'true');
    assert.equal(await evaluate("document.getElementById('container-logs-output').textContent"),'暂无容器日志。');
    await evaluate(autoRefresh + '.click()');
    await evaluate("document.querySelector('#container-logs-controls .log-refresh').click()");
    await until("logCalls.at(-1).all_log_runs === true && !document.querySelector('#container-logs-controls .log-refresh').disabled");
    await evaluate("const currentScope = document.querySelector('[name=log-run-scope]'); currentScope.value = 'current'; currentScope.dispatchEvent(new Event('change'))");
    await until("!logCalls.at(-1).all_log_runs && !document.querySelector('#container-logs-controls .log-refresh').disabled");
    await evaluate("document.getElementById('container-logs-back').click()");
    await until(`location.pathname === '${containerPath}' && liveLogReads[3].signal.aborted`);
    await evaluate('window.fetch = logFetch');
    await evaluate(`document.getElementById('resource-node').value='test-worker'; document.getElementById('resource-node').dispatchEvent(new Event('change'))`);
    await until("document.getElementById('node-meta').textContent.includes('主机名 remote-machine')");
    assert.equal(await evaluate("document.getElementById('node-heading').textContent"), 'test-worker');
    await until("document.getElementById('sidebar-agent-version').getClientRects().length && document.getElementById('sidebar-agent-version').textContent === '远程 Agent 0.3.0'");
    assert.equal(await evaluate("fetch('/_test/report-version/0.3.1',{method:'POST'}).then(r => r.status)"),204);
    await evaluate('refreshVisibleNodeViews()');
    await until("['sidebar-agent-version','node-kind'].every(id => document.getElementById(id).textContent === '远程 Agent 0.3.1')");
    await evaluate("document.querySelector('#node-resource-nav a[data-category=images]').click()");
    await until("document.getElementById('resource-view').textContent.includes('test-app:v1')");
    assert.match(await evaluate(`document.getElementById('resource-view').textContent`), /test-app:v1/);
    assert.match(await evaluate(`document.getElementById('resource-status').textContent`), /已过期/);
    assert.match(await evaluate("document.getElementById('node-recovery').textContent"), /远程 Agent 已离线.*上次连接.*仅供查看/);
    assert.equal(await evaluate("document.getElementById('pull-image').hidden"), true);
    await evaluate(`
      window.historyFetch = window.fetch;
      window.historyReads = 0;
      window.fetch = (path,options) => {
        const endpoint = '/api/v1/nodes/test-worker/operations';
        if (path.startsWith(endpoint + '?limit=')) {
          const after = new URL(path, location.origin).searchParams.get('after');
          return Promise.resolve(Response.json({items:[{
            id:(after ? 'b' : 'a').repeat(32),action:'compose.remove',target:after ? 'older-stack' : 'test-stack',
            created_at:'2026-01-01T00:00:00Z',state:'failed'
          }],total_pages:2,next:after ? '' : '123.1'}));
        }
        if (path.startsWith(endpoint + '?id=')) return Promise.resolve(Response.json([{
          id:'a'.repeat(32),action:'compose.remove',target:'test-stack',created_at:'2026-01-01T00:00:00Z',
          ...(historyReads++ === 0 ? {state:'running'} : {state:'failed',error:'Compose 容器已删除，但部分挂载卷未能删除'})
        }]));
        return historyFetch(path,options);
      };
      document.querySelector('#node-resource-nav a[data-category=operations]').click();
    `);
    await until("document.getElementById('resource-view').textContent.includes('test-stack')");
    await checkFirstColumn('.operation-history tbody tr > :first-child');
    await screenshot('operations');
    await evaluate("document.querySelector('.operation-history-footer button:last-child').click()");
    await until("document.getElementById('resource-view').textContent.includes('older-stack')");
    assert.match(await evaluate("document.querySelector('.operation-history-footer').textContent"),/第 2 页 \/ 共 2 页/);
    assert.equal(await evaluate("document.querySelector('.operation-history-footer button:last-child').disabled"),true);
    await evaluate("document.querySelector('#resource-view td a').click()");
    await until("document.querySelector('.operation-history-detail h3')");
    await evaluate("document.querySelector('.operation-history-toolbar a').click()");
    await until("document.activeElement.dataset.listKey === 'b'.repeat(32) && document.querySelector('.operation-history-footer').textContent.includes('第 2 页')");
    await evaluate("historyReads=0; document.querySelector('.operation-history-footer button:first-child').click()");
    await until("document.getElementById('resource-view').textContent.includes('test-stack')");
    await evaluate("document.querySelector('#resource-view td a').click()");
    await until("document.getElementById('resource-view').textContent.includes('节点正在执行')");
    await until("document.getElementById('resource-view').textContent.includes('部分挂载卷未能删除')");
    for (const width of [390,1440]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width === 390},sessionId);
      assert.ok(await evaluate(`(() => {
        const detail = document.querySelector('.operation-history-detail');
        const box = detail.getBoundingClientRect();
        return [...detail.children].every(child => {
          const item = child.getBoundingClientRect();
          return item.left >= box.left + 14 && item.right <= box.right - 14;
        });
      })()`),'operation detail content has side gutters at width ' + width);
    }
    assert.ok(await evaluate("[...document.querySelectorAll('#resource-view a')].some(link => link.pathname === '/node/test-worker/volumes')"));
    await evaluate("document.querySelector('#resource-view a[href$=volumes]').click()");
    await until("location.pathname === '/node/test-worker/volumes'");
    await evaluate('window.fetch = historyFetch');
    assert.equal(await evaluate(`document.getElementById('create-target').disabled`), false);
    assert.equal(await evaluate(`document.getElementById('onboarding').hidden`), true, 'local is available before creating any application target');
    await evaluate("document.getElementById('account-toggle').click()");
    await until("location.pathname === '/account' && !document.querySelector('[data-console-view=account]').hidden");
    assert.equal(await evaluate("document.querySelectorAll('[data-console-view]:not([hidden])').length"), 1);
    await evaluate('location.reload()');
    await until("location.pathname === '/account' && document.getElementById('password-form')?.elements.username.value === 'admin'");
    assert.equal(await evaluate("document.getElementById('account-return').pathname"), '/node/test-worker/volumes');
    await evaluate("document.getElementById('password-form').elements.current.value = 'discard'; document.getElementById('account-return').click()");
    await until("location.pathname === '/node/test-worker/volumes'");
    await evaluate("document.getElementById('account-toggle').click()");
    assert.equal(await evaluate("document.getElementById('password-form').elements.current.value"), '');
    await screenshot('account-settings');
    await evaluate(`var f=document.getElementById('password-form'); f.elements.username.value='renamed'; f.elements.current.value='initial password'; f.elements.replacement.value='changed password'; f.elements.confirmation.value='changed password'; f.requestSubmit()`);
    await until(`!document.getElementById('login-panel').hidden && document.getElementById('login-feedback').textContent.includes('账户已更新')`);
    await evaluate(`location.reload()`);
    await until(`document.getElementById('login-panel') && !document.getElementById('login-panel').hidden`);
    await screenshot('login');
    await evaluate(`var f=document.getElementById('login-form'); f.elements.username.value='renamed'; f.elements.password.value='incorrect password'; f.requestSubmit()`);
    await until("document.querySelector('#login-form #login-feedback[role=alert]')?.textContent.includes('登录失败')");
    assert.equal(await evaluate("document.getElementById('notice').textContent"), '');
    assert.equal(await evaluate(`document.getElementById('setup-panel').hidden`), true);
    await evaluate(`var f=document.getElementById('login-form'); f.elements.username.value='renamed'; f.elements.password.value='changed password'; f.requestSubmit()`);
    await until(`!document.getElementById('console').hidden`);
    assert.equal(await evaluate(`document.getElementById('password-form').elements.username.value`), 'renamed');
    await evaluate("document.querySelector('#console-nav [data-view=settings]').click(); document.querySelector('#settings-tabs a[href=\"/settings/ci\"]').click()");
    await until("document.querySelector('#settings-list a[href=\"/console\"]')");
    await evaluate("document.querySelector('#settings-list a[href=\"/console\"]').click()");
    await until("location.pathname === '/console'");
    assert.equal(await evaluate("document.getElementById('deployment-back').pathname"),'/settings/ci');
    await evaluate(`document.getElementById('create-target').click()`);
    await until(`!document.getElementById('onboarding').hidden && !document.getElementById('target-form').querySelector('button[type=submit]').disabled`);
    assert.equal(await evaluate(`document.getElementById('onboarding').previousElementSibling.contains(document.getElementById('create-target'))`), true);
    assert.equal(await evaluate(`document.getElementById('execution-mode').value`), 'local');
    assert.ok(await evaluate("['project-picker','create-target','empty-projects'].every(id => !document.getElementById(id).getClientRects().length)"));
    await evaluate("document.getElementById('cancel-target').click()");
    assert.ok(await evaluate("document.activeElement.id === 'create-target' && document.getElementById('project-picker').hidden"));
    await evaluate("document.getElementById('create-target').click()");
    await screenshot('deployment-target');
    await evaluate(`var f=document.getElementById('target-form'); f.elements.project.value='my-app'; f.elements.target.value='my-production'; f.requestSubmit()`);
    await until(`document.getElementById('target').value === 'my-production' && document.getElementById('notice').textContent.includes('本机部署目标已创建')`);
    assert.equal(await evaluate(`document.getElementById('empty-projects').hidden`), true);
    assert.equal(await evaluate(`document.getElementById('role').textContent`), '平台管理员');
    await evaluate("history.pushState(null, '', '/management'); dispatchEvent(new PopStateEvent('popstate'))");
    await until("document.querySelector('#console-nav [aria-current=page]')?.textContent.trim() === '系统设置'");
    assert.equal(await evaluate('location.pathname'), '/settings/registries');
    assert.equal(await evaluate("document.querySelector('#settings-tabs [aria-current=page]')?.textContent"), '镜像仓库');
    await until(`document.getElementById('settings-list').textContent.includes('添加仓库')`);
    await until("document.querySelector('.registry-discovery code')?.textContent === 'registry.example.test'");
    await evaluate(`window.registryDiscoveryFetch = window.fetch;
      window.fetch = async (path,options) => {
        if (path === '/api/v1/nodes/local/resources') {
          return Response.json({overview:{available:true,images:[{tags:['new.example.test/tools/demo:latest']}]}});
        }
        return registryDiscoveryFetch(path,options);
      };`);
    await evaluate('refreshVisibleNodeViews()');
    await until("document.querySelector('.registry-discovery code')?.textContent === 'new.example.test'");
    assert.equal(await evaluate("document.querySelectorAll('.registry-discovery code').length"),1);
    await evaluate('window.fetch = registryDiscoveryFetch; refreshVisibleNodeViews()');
    await until("document.querySelector('.registry-discovery code')?.textContent === 'registry.example.test'");
    await evaluate("document.querySelector('.registry-discovery .resource-detail-note button').click()");
    assert.equal(await evaluate("document.querySelector('#management-content input[name=host]').value"),'registry.example.test');
    await evaluate(`var r=document.querySelector('#management-content form'); r.elements.name.value='测试仓库'; r.elements.username.value='test'; r.elements.password.value='example'; r.requestSubmit()`);
    assert.match(await evaluate("document.getElementById('management-content').textContent"), /主服务未加载加密密钥/);
    await until(`document.getElementById('management-status').textContent.includes('镜像仓库凭证无法保存')`);
    await evaluate(`r.elements.username.value=''; r.requestSubmit()`);
    await until(`document.getElementById('settings-list').textContent.includes('测试仓库') && !document.getElementById('management-dialog').open`);
    assert.equal(await evaluate("document.querySelector('#settings-list tbody th[scope=row] .settings-entry-detail').textContent"), 'registry.example.test');
    assert.equal(await evaluate("document.querySelector('#settings-list tbody .status-pill').textContent"), '已启用');
    assert.equal(await evaluate("document.querySelector('#settings-list .table-page-count').textContent"), '第 1 页 / 共 1 页');
    await checkFirstColumn('#settings-list tbody tr > :first-child');
    await screenshot('settings-registries');
    await evaluate(`document.querySelector('#settings-list tbody button').click();
      [...document.querySelectorAll('#management-content button')].find(b=>b.textContent==='验证或拉取').click()`);
    assert.equal(await evaluate("!!document.querySelector('#management-content [name=project]')"),false);
    assert.deepEqual(await evaluate("[...document.querySelector('#management-content [name=agent]').options].map(o=>o.value).filter(id=>['local','test-worker'].includes(id)).sort()"),['local','test-worker']);
    await evaluate(`
      window.beforeRegistryProbe = window.fetch;
      window.fetch = (path,options) => {
        if (options?.method === 'POST' && path.endsWith('/operations')) {
          window.probeCall = {path,body:JSON.parse(options.body)};
          return Promise.resolve(Response.json({id:'probe',action:'registry.verify',state:'succeeded'}));
        }
        return beforeRegistryProbe(path,options);
      };
      var r=document.querySelector('#management-content form');
      r.elements.agent.value='local';
      r.elements.image.value='registry.example.test/team/app:v1';
      r.requestSubmit();
    `);
    await until("window.probeCall");
    assert.deepEqual(await evaluate("probeCall.path"),'/api/v1/nodes/local/operations');
    assert.deepEqual(await evaluate("Object.keys(probeCall.body).sort()"),['action','generation','image','registry_id']);
    assert.equal(await evaluate("probeCall.body.action"),'registry.verify');
    await evaluate("window.fetch = beforeRegistryProbe; document.getElementById('management-dialog').close()");
    await evaluate("document.querySelector('#settings-tabs a[href=\"/settings/compose-templates\"]').click()");
    await until("location.pathname === '/settings/compose-templates' && document.querySelector('#settings-tabs [aria-current=page]')?.textContent === 'Compose 模板'");
    assert.equal(await evaluate("document.getElementById('workspace-section').textContent"), '系统设置');
    await until(`document.getElementById('settings-list').textContent.includes('创建模板')`);
    await evaluate("document.getElementById('settings-list').querySelector('button').click()");
    await until("location.pathname.endsWith('/compose-templates/new') && !document.getElementById('management-dialog').open && document.querySelector('#settings-list form')");
    await checkDocumentScroll('#template-source-form textarea[name=compose]');
    await screenshot('settings-template-editor');
    await evaluate(`var draftField=document.querySelector('#settings-list textarea[name=compose]');
      var templateConfirm=window.confirm, templatePrompts=0;
      window.confirm=()=>{templatePrompts++; return false};
      draftField.value='services: {}';
      document.querySelector('#settings-list .resource-back').click();`);
    assert.equal(await evaluate("templatePrompts === 1 && draftField.isConnected && draftField.value === 'services: {}'"),true);
    assert.equal(await evaluate(unloadBlocked),true);
    await evaluate("draftField.value=''; window.confirm=templateConfirm");
    assert.equal(await evaluate(unloadBlocked),false);
    await evaluate("document.querySelector('#settings-list .resource-back').click()");
    await until("document.getElementById('settings-list').textContent.includes('创建模板')");
    await evaluate(`document.getElementById('settings-list').querySelector('button').click(); var t=document.querySelector('#settings-list form'); t.elements.name.value='基础模板'; t.elements.compose.value='services: {web: {image: "busybox@sha256:'+ 'a'.repeat(64) + '"}}'; t.requestSubmit()`);
    await until(`!document.getElementById('management-dialog').open && document.getElementById('settings-list').textContent.includes('基础模板')`);
    assert.equal(await evaluate("document.querySelector('#settings-list .settings-number').textContent"), '1');
    await checkFirstColumn('#settings-list tbody tr > :first-child');
    await screenshot('settings-templates');
    await evaluate("document.querySelector('#settings-list tbody button').click()");
    await checkFirstColumn('#management-content tbody tr > :first-child');
    await evaluate("[...document.querySelectorAll('#management-content button')].find(b=>b.textContent==='部署此版本').click()");
    const templateReady = "document.querySelector('#settings-list form [name=target]')?.value==='my-production' && document.getElementById('settings-list').textContent.includes('目标节点：local')";
    await until(templateReady);
    assert.equal(await evaluate("location.pathname.endsWith('/versions/1/deploy') && !document.getElementById('management-dialog').open"),true);
    const templateDeployURL = await evaluate('location.pathname');
    assert.equal(await evaluate("fetch(location.pathname).then(r=>r.ok && r.headers.get('content-type').includes('text/html'))"),true);
    await evaluate('history.back()');
    await until("location.pathname === '/settings/compose-templates' && document.querySelector('#settings-list tbody button')");
    await evaluate('history.forward()');
    await until(templateReady);
    assert.equal(await evaluate('location.pathname'),templateDeployURL);
    await evaluate(`document.getElementById('template-preview').click()`);
    await until(`document.querySelector('#settings-list [role=status]').textContent.includes('校验通过') && document.querySelector('#settings-list pre').textContent.includes('busybox')`);
    assert.equal(await evaluate("document.querySelector('.template-deploy-form .document-preview').open"),false);
    await evaluate("document.querySelector('.template-deploy-form .document-preview summary').click()");
    await checkDocumentScroll('.template-deploy-form pre');
    await screenshot('settings-template-deploy');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth && document.querySelector('#settings-list pre').getBoundingClientRect().bottom <= document.querySelector('#settings-list button[type=submit]').getBoundingClientRect().top"));
    await screenshot('settings-template-deploy-mobile');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate(`document.querySelector('#settings-list form').requestSubmit()`);
    await until(`!document.getElementById('management-dialog').open && document.getElementById('notice').textContent.includes('部署申请已受理')`);
    await evaluate("document.querySelector('#settings-tabs a[href=\"/settings/users\"]').click()");
    await until("location.pathname === '/settings/users' && document.querySelector('#settings-list tbody')?.textContent.includes('renamed')");
    assert.equal(await evaluate("document.querySelector('#settings-tabs [aria-current=page]').textContent"), '用户管理');
    assert.equal(await evaluate("document.getElementById('notice').textContent"),'');
    await checkFirstColumn('#settings-list tbody tr > :first-child');
    await screenshot('settings-users');
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='新建用户').click()");
    await evaluate(`var u=document.querySelector('#settings-list form'); u.elements.username.value='test-operator'; u.elements.password.value='initial operator password'; u.elements.confirmation.value='initial operator password'; u.requestSubmit()`);
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('test-operator')");
    await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].find(row=>row.textContent.includes('test-operator')).querySelector('button').click()");
    assert.equal(await evaluate("document.getElementById('management-dialog').open"), false);
    await evaluate(`var u=document.querySelector('#settings-list form'); u.elements.current.value='changed password'; u.elements.replacement.value='replacement operator password'; u.elements.confirmation.value='incorrect confirmation'; u.requestSubmit()`);
    await until("document.querySelector('#settings-list [role=status]')?.textContent.includes('两次密码')");
    await evaluate(`u.elements.confirmation.value='replacement operator password'; u.requestSubmit()`);
    await until("document.getElementById('settings-save-status')?.textContent.includes('密码已重置') && document.querySelector('#settings-list tbody')?.textContent.includes('test-operator')");
    await send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true}, sessionId);
    assert.ok(await evaluate(`(() => {
      const panel = document.querySelector('#settings-list .settings-table');
      const action = panel.querySelector('tbody td:last-child button').getBoundingClientRect();
      return panel.scrollWidth <= panel.clientWidth && action.right <= panel.getBoundingClientRect().right && action.height >= 44;
    })()`), 'user list fits a mobile viewport with touch-sized row actions');
    assert.equal(await evaluate("document.getElementById('settings-container-return').hidden"),true);
    assert.equal(await evaluate("document.getElementById('settings-current').textContent"),'用户管理');
    await screenshot('settings-mobile');
    await evaluate("document.getElementById('settings-menu-toggle').click()");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.settings-group h2')].filter(h => h.getClientRects().length).map(h => h.textContent)"),['共享资源','部署自动化','平台管理']);
    assert.ok(await evaluate("[...document.querySelectorAll('.settings-group a')].every(a => a.getBoundingClientRect().height >= 44)"));
    assert.ok(await evaluate(`(() => {
      const current = document.querySelector('#settings-tabs [aria-current=page]');
      const mark = getComputedStyle(current,'::before');
      return getComputedStyle(current).backgroundColor === 'rgba(0, 0, 0, 0)' && parseFloat(mark.height) > parseFloat(mark.width);
    })()`),'the active settings section has a vertical navigation marker');
    await screenshot('settings-mobile-menu');
    await evaluate("document.querySelector('#settings-tabs a[href$=webhooks]').click()");
    await until("document.getElementById('settings-current').textContent === 'Webhook 管理' && !document.getElementById('settings-groups').getClientRects().length");

    await send('Emulation.setDeviceMetricsOverride', {width:1440,height:900,deviceScaleFactor:1,mobile:false}, sessionId);
    await evaluate(`history.pushState(null, '', '/node/local/containers/' + 'c'.repeat(64)); dispatchEvent(new PopStateEvent('popstate'))`);
    await until(`[...document.querySelectorAll('#resource-view button')].some(b=>b.textContent==='配置 Webhook')`);
    await evaluate(`[...document.querySelectorAll('#resource-view button')].find(b=>b.textContent==='配置 Webhook').click()`);
    const hookEditorReady = "location.pathname === '/settings/webhooks/new' && document.querySelector('#webhook-create-form [name=node]')?.value === 'local'";
    await until(hookEditorReady);
    assert.equal(await evaluate("fetch(location.pathname).then(r=>r.ok && r.headers.get('content-type').includes('text/html'))"),true);
    await evaluate("document.getElementById('settings-container-return').click()");
    await until("location.pathname.endsWith('c'.repeat(64)) && !document.getElementById('resource-view').hidden");
    await evaluate('history.back()');
    await until(hookEditorReady);
    assert.equal(await evaluate("document.getElementById('webhook-create-form').elements.container.value"), 'edge-proxy');
    assert.equal(await evaluate("document.getElementById('webhook-create-form').elements.repository.value"), 'docker.io');
    await evaluate(`var w=document.getElementById('webhook-create-form'); w.elements.repository.value='registry.example.test'; w.querySelector('details').open=true;`);
    await until("document.querySelector('#webhook-create-form [name=registry_id] option:nth-child(2)')?.textContent.includes('测试仓库')");
    await evaluate(`w.elements.registry_id.selectedIndex=1; w.requestSubmit();`);
    await until("document.getElementById('webhook-credential')");
    assert.equal(await evaluate("document.getElementById('settings-container-return').pathname"), '/node/local/containers/' + 'c'.repeat(64));
    assert.equal(await evaluate('location.pathname'),'/settings/webhooks');
    const hookURL = await evaluate("document.getElementById('webhook-url').value");
    const hookToken = await evaluate("document.getElementById('webhook-token').value");
    assert.match(hookURL, /\/api\/v1\/webhooks\/containers\/hook-[A-Z2-7]+$/);
    assert.match(hookToken, /^[A-Z2-7]+$/);
    await evaluate(`[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='返回 Webhook 列表').click()`);
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('edge-proxy')");
    assert.equal(await evaluate("document.getElementById('webhook-token')"), null);
    await checkFirstColumn('#settings-list tbody tr > :first-child');
    await screenshot('settings-webhooks');
    assert.match(await evaluate("document.querySelector('#settings-list tbody').textContent"), /测试仓库/);
    await evaluate(`document.querySelector('#settings-list tbody button').click(); [...document.querySelectorAll('#webhook-revoke-confirmation button')].find(b=>b.textContent==='确认撤销').click()`);
    await until("document.getElementById('settings-list').textContent.includes('暂无容器发布 Webhook')");
    await evaluate(`document.querySelector('#settings-tabs a[href="/settings/audit"]').click()`);
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('吊销容器更新 Webhook')");
    assert.match(await evaluate("document.querySelector('#settings-list tbody tr').textContent"), /吊销容器更新 Webhook.*renamed/);
    await checkFirstColumn('#settings-list tbody tr > :first-child');
    await screenshot('settings-audit');
    assert.equal((await evaluate("document.querySelector('#settings-list tbody').textContent")).includes(hookToken), false);
    await evaluate(`history.pushState(null, '', '/node/local/containers/' + 'c'.repeat(64)); dispatchEvent(new PopStateEvent('popstate'))`);
    await until("document.querySelector('#configure-container-ci')");
    assert.ok(await evaluate("document.querySelector('#configure-container-ci').getClientRects().length"));
    assert.ok(await evaluate("[...document.querySelectorAll('.container-action-group button')].some(b => b.textContent === '配置 Webhook' && b.getClientRects().length)"));
    assert.ok(await evaluate("document.querySelector('.container-removal-group button').getClientRects().length"));
    const toolbar = await evaluate(`(() => {
      const actions = [...document.querySelectorAll('.container-action-panel :is(button,a)')];
      const glyph = label => actions.find(el => el.textContent === label)?.querySelector('path')?.getAttribute('d');
      return {primary:actions.filter(el => el.matches('.primary')).map(el => el.textContent),
        icons:actions.every(el => el.querySelector('svg') && el.textContent.trim()),
        bounded:actions.every(el => {
          const style = getComputedStyle(el);
          return parseFloat(style.borderTopWidth) > 0 && style.borderTopColor !== 'rgba(0, 0, 0, 0)' &&
            style.backgroundColor !== 'rgba(0, 0, 0, 0)';
        }),
        distinct:glyph('重启') !== glyph('重新部署'),
        copy:document.querySelector('.id-copy button')?.getAttribute('aria-label')};
    })()`);
    assert.deepEqual(toolbar,{primary:['编辑配置'],icons:true,bounded:true,distinct:true,copy:'复制 ID'});
    await screenshot('standalone-container-actions');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.container-action-panel :is(button,a)')].every(el => el.getBoundingClientRect().height >= 44)"),'compact detail fits mobile with tappable actions');
    await screenshot('standalone-container-actions-mobile');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate("document.querySelector('#configure-container-ci').click()");
    await until("location.pathname === '/settings/ci/containers/local/1/edge-proxy' && document.querySelector('#ci-target-form [name=node]')?.value === 'local'");
    assert.equal(await evaluate("document.getElementById('settings-container-return').hidden"),false);
    await evaluate("document.getElementById('settings-container-return').click()");
    await until("document.getElementById('container-heading')?.textContent === 'edge-proxy'");
    await evaluate("document.querySelector('#configure-container-ci').click()");
    await until("document.querySelector('#ci-target-form [name=node]')?.value === 'local'");
    assert.equal(await evaluate("document.getElementById('ci-target-form').elements.container.value"),'edge-proxy');
    await until("document.querySelector('#ci-container-options option[value=\"edge-proxy\"]')");
    assert.equal(await evaluate("document.getElementById('ci-target-form').elements.repository.value"),'docker.io');
    assert.deepEqual(await evaluate(`(async () => {
      const {registryHost,containerImageHost} = await import('/webhook-management.js');
      return [registryHost('REGISTRY-1.DOCKER.IO'),registryHost('registry.example:5000'),
        registryHost('registry.example:5001'),containerImageHost('team/other:main'),
        containerImageHost('registry.example:5000/team/other:main')];
    })()`),['docker.io','registry.example:5000','registry.example:5001','docker.io','registry.example:5000']);
    await evaluate(`var ciTarget=document.getElementById('ci-target-form'); ciTarget.elements.project.value='my-app'; ciTarget.elements.target.value='edge-ci'; ciTarget.elements.repository.value='registry.example'; ciTarget.elements.repository.dispatchEvent(new Event('input',{bubbles:true})); ciTarget.requestSubmit()`);
    await until("document.getElementById('ci-token-form')");
    assert.equal(await evaluate(`fetch('/api/v1/ci/targets',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({project:'second-app',target:'remote-ci',node:'test-worker',generation:1,container:'remote-app',repository:'docker.io/library/nginx'})}).then(async r=>{window.remoteCIInstance=(await r.json()).instance_id;return r.status})`),201);
    await evaluate("document.getElementById('ci-token-form').closest('details').open=true");
    await evaluate(`var ciTokenForm=document.getElementById('ci-token-form');ciTokenForm.elements.id.value='gitea-edge';ciTokenForm.requestSubmit()`);
    await until("document.querySelector('#ci-token')?.value.startsWith('moori_ci_')");
    assert.equal(await evaluate(`fetch('/api/v1/ci/tokens/gitea-edge/grants/remote-ci',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({project:'second-app',target:'remote-ci',instance_id:window.remoteCIInstance})}).then(r=>r.status)`),204);
    assert.match(await evaluate("document.getElementById('ci-gitea-setup').textContent"), /api\/v1\/container-deployments/);
    assert.equal(await evaluate("document.getElementById('ci-gitea-setup').textContent.includes(document.getElementById('ci-token').value)"),false);
    const ciFlow = await evaluate(`(async () => {
      const ready=await fetch('/_test/enable-ci-node',{method:'POST'});
      if (!ready.ok) throw new Error('CI fixture could not activate the node');
      const path='/api/v1/container-deployments';
      const token=document.getElementById('ci-token').value;
      const Authorization='Bearer '+token;
      const entries=[];
      for (const [project,target,remote] of [['my-app','edge-ci',false],['second-app','remote-ci',true]]) {
        const submit=await fetch(path,{method:'POST',headers:{Authorization,'Idempotency-Key':'browser-gitea','Content-Type':'application/json'},
          body:JSON.stringify({project,target,image:(remote ? 'docker.io/library/nginx' : 'registry.example/team/spic-server')+'@sha256:'+'a'.repeat(64)})});
        const operation=await submit.json();
        const result=await fetch('/_test/complete-ci/'+operation.id+(remote?'?remote=1':''),{method:'POST'});
        const status=await fetch(path+'/'+operation.id,{headers:{Authorization}}).then(r=>r.json());
        entries.push({id:operation.id,submit:submit.status,result:result.status,state:status.state,agent:status.agent});
      }
      return entries;
    })()`);
    assert.deepEqual(ciFlow.map(x=>[x.submit,x.result,x.state,x.agent]),[[202,204,'succeeded','local'],[202,204,'succeeded','test-worker']]);
    assert.notEqual(ciFlow[0].id,ciFlow[1].id);
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='刷新记录').click()");
    await until(`document.getElementById('ci-runs')?.textContent.includes('${ciFlow[0].id}') && document.getElementById('ci-runs')?.textContent.includes('成功')`);
    await evaluate(`document.querySelector('#settings-tabs a[href="/settings/audit"]').click()`);
    await until("!document.getElementById('ci-token')");
    await evaluate(`history.pushState(null, '', '/node/local/containers/' + 'c'.repeat(64)); dispatchEvent(new PopStateEvent('popstate'))`);
    await until("document.querySelector('#configure-container-ci')");
    await evaluate("document.querySelector('#configure-container-ci').click()");
    await until("document.getElementById('ci-token-form') && document.getElementById('ci-runs')?.textContent.includes('成功')");
    assert.equal(await evaluate("document.querySelector('#ci-target-form,#ci-token')"),null,'opening the bound container shows its existing target without revealing the token');
    await until("document.querySelector('#settings-list tbody th[scope=row]')");
    for (const width of [390,1440]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390},sessionId);
      const layout = await evaluate(`(() => {
        const body = document.querySelector('#settings-list .user-settings-editor');
        const heading = text => Array.from(body.querySelectorAll('h3')).find(h => h.textContent.includes(text));
        const actions = text => Array.from(body.querySelectorAll('button')).find(b => b.textContent===text).closest('.resource-actions');
        const top = el => el.getBoundingClientRect().top;
        const bottom = el => el.getBoundingClientRect().bottom;
        const first = body.querySelector('tbody th[scope=row]');
        const row = getComputedStyle(first), cell = getComputedStyle(first.nextElementSibling);
        return {
          sameBodyStyle:['backgroundColor','fontSize','fontWeight','whiteSpace','textAlign'].every(k=>row[k]===cell[k]),
          headingGap:top(heading('应用与部署环境'))-bottom(actions('编辑部署环境')),
          tableGap:top(first.closest('.table-wrap'))-bottom(actions('授权已有令牌')),
          fits:document.documentElement.scrollWidth<=innerWidth
        };
      })()`);
      assert.equal(layout.sameBodyStyle,true,`row header matches other body cells at ${width}px`);
      assert.ok(layout.headingGap>=12 && layout.tableGap>=8,`deployment section spacing at ${width}px: ${JSON.stringify(layout)}`);
      assert.equal(layout.fits,true,`deployment detail fits viewport at ${width}px`);
      await checkFirstColumn('#settings-list tbody tr > :first-child');
      await screenshot('ci-environment-'+width);
    }
    const currentLogs = await evaluate(`(async () => {
      const button = [...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='当前容器日志');
      if (!button) return null;
      const nodeFetch = window.fetch;
      const origin = location.pathname;
      try {
        window.fetch = async (input,options) => {
          if (String(input).includes('/log-stream?')) {
            if (!String(input).includes('/containers/'+'d'.repeat(64)+'/log-stream?')) throw new Error('read old container');
            return new Response('replacement output',{headers:{'Content-Type':'text/plain'}});
          }
          if (input === '/api/v1/nodes/local/resources') {
            const response = await nodeFetch(input,options);
            const data = await response.json();
            const replacement = data.overview.containers.find(item=>item.full_id==='c'.repeat(64));
            replacement.full_id = 'd'.repeat(64);
            return Response.json(data);
          }
          return nodeFetch(input,options);
        };
        button.click();
        const output = document.getElementById('container-logs-output');
        for(let i=0;i<80 && (location.pathname===origin || !output.textContent);i++) await new Promise(done=>setTimeout(done,20));
        return [location.pathname,document.getElementById('container-logs-back').pathname,output.textContent];
      } finally {window.fetch=nodeFetch;}
    })()`);
    assert.deepEqual(currentLogs,['/node/local/containers/'+'d'.repeat(64)+'/logs','/settings/ci/apps/my-app/environments/edge-ci','replacement output']);
    await evaluate("document.getElementById('container-logs-back').click()");
    await until("document.getElementById('ci-token-form')");
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='编辑部署环境').click()");
    await until("document.querySelector('#ci-target-form select[name=node] option[value=test-worker]') && !document.querySelector('#ci-target-form button[type=submit]').disabled");
    assert.equal(await evaluate("location.pathname"),'/settings/ci/apps/my-app/environments/edge-ci/edit');
    await evaluate('location.reload()');
    await until("document.querySelector('#ci-target-form select[name=node] option[value=test-worker]') && !document.querySelector('#ci-target-form button[type=submit]').disabled");
    await evaluate('history.back()');
    await until("location.pathname === '/settings/ci/apps/my-app/environments/edge-ci' && document.getElementById('ci-token-form')");
    await evaluate('history.forward()');
    await until("document.querySelector('#ci-target-form select[name=node] option[value=test-worker]') && !document.querySelector('#ci-target-form button[type=submit]').disabled");
    await evaluate(`var editBindingForm = document.getElementById('ci-target-form');
      editBindingForm.elements.node.value='test-worker';
      editBindingForm.elements.node.dispatchEvent(new Event('change'));
    `);
    assert.equal(await evaluate("editBindingForm.elements.container.value"),'');
    await evaluate("editBindingForm.elements.container.value='rebound-app';editBindingForm.requestSubmit()");
    await until("document.getElementById('settings-list').textContent.includes('核对绑定变更')");
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='确认保存').click()");
    await until("document.getElementById('settings-list').textContent.includes('绑定已保存') && document.getElementById('ci-runs')?.textContent.includes('成功')");
    assert.match(await evaluate("document.getElementById('settings-list').textContent"),/rebound-app/);
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='解除本环境授权').click()");
    await until("document.getElementById('ci-revoke-confirmation')");
    await evaluate("[...document.querySelectorAll('#ci-revoke-confirmation button')].find(b=>b.textContent==='确认解除授权').click()");
    await until("document.getElementById('settings-list').textContent.includes('此环境尚未授权任何令牌')");
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(b=>b.textContent==='授权已有令牌').click()");
    await until("document.querySelector('#management-content select[name=id] option[value=gitea-edge]')");
    await evaluate("var grantForm=document.querySelector('#management-content form');grantForm.elements.id.value='gitea-edge';grantForm.requestSubmit()");
    await until("!document.getElementById('management-dialog').open && [...document.querySelectorAll('#settings-list tr')].some(r=>r.textContent.includes('gitea-edge') && r.textContent.includes('解除本环境授权'))");
    await evaluate("document.querySelector('#settings-tabs a[href=\"/settings/ci\"]').click()");
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('my-app')");
    assert.equal(await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].filter(row=>row.firstElementChild.textContent==='my-app').length"),1,'application groups all its environments');
    await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].find(row=>row.firstElementChild.textContent==='my-app').querySelector('button').click()");
    await until("location.pathname === '/settings/ci/apps/my-app' && document.querySelector('#settings-list tbody')?.textContent.includes('edge-ci')");
    await evaluate('location.reload()');
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('edge-ci')");
    assert.match(await evaluate("document.getElementById('settings-list').textContent"),/my-production/);
    assert.match(await evaluate("document.getElementById('settings-list').textContent"),/edge-ci/);
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(button=>button.textContent.includes('添加部署环境')).click()");
    await until("document.querySelector('#ci-target-form [name=node] option[value=\"local\"]')");
    assert.equal(await evaluate("document.getElementById('ci-target-form').elements.project.value"),'my-app');
    await evaluate(`
      var composeCI=document.getElementById('ci-target-form');
      composeCI.elements.kind.value='compose';
      composeCI.elements.kind.dispatchEvent(new Event('change'));
      composeCI.elements.target.value='compose-ci';
      composeCI.elements.node.value='local';
      composeCI.elements.node.dispatchEvent(new Event('change'));
    `);
    assert.equal(await evaluate("composeCI.elements.container.disabled && composeCI.elements.repository.disabled"),true,'Compose onboarding does not ask for a container or single image repository');
    assert.equal(await evaluate("composeCI.elements.generation.getClientRects().length"),0,'node generation is resolved internally');
    await evaluate("composeCI.elements.target.value='edge-ci'; composeCI.requestSubmit()");
    await until("document.querySelector('#settings-list a[href=\"/settings/ci/apps/my-app/environments/edge-ci\"]')?.textContent==='打开已有部署环境'");
    assert.equal(await evaluate("composeCI.isConnected && composeCI.elements.node.value==='local'"),true,'a conflict preserves the environment draft');
    await evaluate("composeCI.elements.target.value='compose-ci'; composeCI.elements.target.dispatchEvent(new Event('input',{bubbles:true})); composeCI.requestSubmit()");
    await until("document.getElementById('ci-token-form')");
    assert.equal(await evaluate("document.getElementById('ci-token-form').elements.allow_publish.checked"),true);
    assert.match(await evaluate("document.getElementById('ci-gitea-setup').textContent"),/api\/v1\/releases/);
    assert.match(await evaluate("document.getElementById('ci-gitea-setup').textContent"),/--rawfile compose/);
    await evaluate(`
      document.querySelector('select[name=ci_provider]').value='shell';
      document.querySelector('select[name=ci_provider]').dispatchEvent(new Event('change'));
    `);
    assert.match(await evaluate("document.getElementById('ci-gitea-setup').textContent"),/^# 设置 MOORI_URL/);
    await checkOpenSelect('select[name=ci_provider]','select-ci-provider');
    assert.equal(await evaluate("document.getElementById('ci-gitea-setup').textContent.includes('secrets.MOORI_TOKEN')"),false);
    await evaluate(`var composeToken=document.getElementById('ci-token-form');composeToken.closest('details').open=true;composeToken.elements.id.value='compose-pipeline';composeToken.requestSubmit()`);
    await until("document.querySelector('#ci-token')?.value.startsWith('moori_ci_')");
    const composePublication = await evaluate(`(async()=>{
      const Authorization='Bearer '+document.getElementById('ci-token').value;
      const headers={Authorization,'Content-Type':'application/json'};
      const body={project:'my-app',target:'compose-ci',id:'browser-compose-v1',
        compose:'services: {web: {image: nginx:build}}',images:{web:'docker.io/library/nginx@sha256:'+'a'.repeat(64)}};
      const publish=await fetch('/api/v1/releases',{method:'POST',headers,body:JSON.stringify(body)});
      const release=await publish.json();
      const deploy=await fetch('/api/v1/deployments',{method:'POST',headers:{...headers,'Idempotency-Key':'browser-compose'},
        body:JSON.stringify({project:body.project,target:body.target,release:body.id})});
      return [publish.status,deploy.status,release.digest];
    })()`);
    assert.deepEqual(composePublication.slice(0,2),[200,202]);
    assert.match(composePublication[2],/^sha256:[a-f0-9]{64}$/);
    await evaluate("[...document.querySelectorAll('#settings-list button')].find(button=>button.textContent==='刷新记录').click()");
    await until("document.getElementById('ci-runs')?.textContent.includes('browser-compose-v1')");
    assert.equal(await evaluate("document.getElementById('ci-gitea-setup').closest('details').open"),false);
    await evaluate(`Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
      writeText:async text=>{window.copiedStep=text;}
    }});
    document.getElementById('copy-ci-gitea-setup').click();`);
    await until("window.copiedStep && copiedStep === document.getElementById('ci-gitea-setup').textContent");
    assert.equal(await evaluate("document.getElementById('ci-gitea-setup').closest('details').open"),false);
    await evaluate(`navigator.clipboard.writeText=async()=>{throw new Error('clipboard unavailable')};
      document.getElementById('copy-ci-gitea-setup').click();`);
    await until("document.getElementById('ci-gitea-setup').closest('details').open && getSelection().toString() === copiedStep");
    await evaluate("delete navigator.clipboard; getSelection().removeAllRanges()");
    await checkDocumentScroll('#ci-gitea-setup');
    await evaluate("document.getElementById('ci-gitea-setup').closest('details').scrollIntoView({block:'start'})");
    await screenshot('ci-compose-onboarding');
    await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true},sessionId);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'),true,'CI onboarding and release records fit a narrow viewport');
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate("document.querySelector('#settings-tabs a[href=\"/settings/ci\"]').click()");
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('my-app') && !document.getElementById('ci-token')");
    await evaluate("document.querySelector('#settings-tabs a[href=\"/settings/ci-tokens\"]').click()");
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('compose-pipeline')");
    assert.equal(await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].filter(r=>r.cells[0].textContent==='gitea-edge').length"),1);
    await evaluate("document.querySelector('#settings-list header button').click()");
    await until("document.getElementById('ci-token-form')");
    await evaluate("var centralForm=document.getElementById('ci-token-form'); centralForm.elements.id.value='central-token'; centralForm.elements.ttl_hours.value='26280'; centralForm.requestSubmit()");
    await until("document.getElementById('ci-token')?.value.startsWith('moori_ci_')");
    await evaluate("document.querySelector('#settings-list header button').click()");
    await until("!document.getElementById('ci-token') && document.querySelector('#settings-list tbody')?.textContent.includes('central-token')");
    await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].find(r=>r.cells[0].textContent==='central-token').querySelector('button:last-child').click(); [...document.querySelectorAll('#ci-revoke-confirmation button')].find(b=>b.textContent==='确认撤销').click()");
    await until("[...document.querySelectorAll('#settings-list tbody tr')].some(r=>r.cells[0].textContent==='central-token' && r.textContent.includes('已撤销'))");
    await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].find(r=>r.cells[0].textContent==='central-token').querySelector('button').click()");
    for (const width of [1440,390]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:width===390},sessionId);
      const layout = await evaluate(`(() => {
        const panel = document.getElementById('ci-revoke-confirmation');
        const table = document.querySelector('#settings-list .table-wrap');
        const copy = panel.querySelector('h3')?.getBoundingClientRect();
        const actions = panel.querySelector('.resource-actions').getBoundingClientRect();
        const box = panel.getBoundingClientRect();
        return {
          aboveTable:box.bottom <= table.getBoundingClientRect().top,
          inset:!!copy && copy.left-box.left >= 10 && box.right-actions.right >= 10 && box.bottom-actions.bottom >= 10,
          fits:panel.scrollWidth <= panel.clientWidth && document.documentElement.scrollWidth <= innerWidth,
          focus:document.activeElement.textContent,
          name:panel.getAttribute('aria-labelledby') && document.getElementById(panel.getAttribute('aria-labelledby'))?.textContent
        };
      })()`);
      assert.deepEqual(layout,{aboveTable:true,inset:true,fits:true,focus:'取消',name:'删除流水线令牌 · central-token'});
    }
    await evaluate("document.querySelector('#ci-revoke-confirmation button').click()");
    assert.equal(await evaluate("document.activeElement.closest('tr').cells[0].textContent"),'central-token');
    await evaluate("document.activeElement.click()");
    await send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false},sessionId);
    await evaluate("[...document.querySelectorAll('#ci-revoke-confirmation button')].find(b=>b.textContent==='确认删除令牌').click()");
    await until("!document.querySelector('#ci-revoke-confirmation') && ![...document.querySelectorAll('#settings-list tbody tr')].some(r=>r.cells[0].textContent==='central-token')");
    assert.equal(await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].some(r=>r.cells[0].textContent==='gitea-edge')"),true);
    await evaluate("document.querySelector('#settings-tabs a[href=\"/settings/ci\"]').click()");
    await until("document.querySelector('#settings-list tbody')?.textContent.includes('second-app')");
    await evaluate("[...document.querySelectorAll('#settings-list tbody tr')].find(r=>r.cells[0].textContent==='second-app').querySelector('button').click()");
    await until("location.pathname === '/settings/ci/apps/second-app' && document.querySelector('#settings-list tbody')?.textContent.includes('remote-ci')");
    await evaluate("[...document.querySelectorAll('#settings-list tbody button')].find(b=>b.textContent==='删除接入').click()");
    await until("document.getElementById('management-title').textContent.includes('remote-ci')");
    await evaluate("[...document.querySelectorAll('#management-content button')].find(b=>b.textContent==='确认删除接入').click()");
    await until("!document.getElementById('management-dialog').open && document.querySelector('#settings-list tbody')?.textContent.includes('my-app') && !document.querySelector('#settings-list tbody').textContent.includes('second-app')");
    // The exact same request must survive a lost response without duplicating it.
    assert.equal(await evaluate(`fetch('/api/v1/targets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({project:'my-app',target:'my-production',local:true})}).then(r=>r.status)`), 204);
    await openView('environments');
    await evaluate(`
      var agentTokenFetch = window.fetch;
      var droppedAgentTokenResponse = false;
      window.fetch = async (path, options) => {
        const response = await agentTokenFetch(path, options);
        if (path === '/api/v1/agents' && options?.method === 'POST' && response.ok && !droppedAgentTokenResponse) {
          droppedAgentTokenResponse = true;
          throw new Error('模拟 Agent Token 响应丢失');
        }
        return response;
      };
      document.getElementById('add-remote').click();
      var f = document.getElementById('agent-token-form');
      f.elements.id.value = 'server-2';
      f.requestSubmit();
    `);
    await until(`document.getElementById('notice').textContent.includes('模拟 Agent Token 响应丢失')`);
    await evaluate(`f.requestSubmit()`);
    await until(`!document.getElementById('agent-token-result').hidden`);
    await evaluate(`window.fetch = agentTokenFetch`);
    assert.equal(await evaluate(`document.getElementById('onboarding').hidden`), true);
    // Exercise removal on a separate registration so server-2 remains available for the target tests.
    await evaluate(`fetch('/api/v1/agents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:'retired-node'})}).then(async response=>{
      if (!response.ok) throw new Error(await response.text());
      await fetch('/api/v1/nodes/retired-node/display-name',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({display_name:'旧主机'})});
      document.getElementById('reload-node-directory').click();
    })`);
    await until("document.querySelector('[data-delete-node=retired-node]')");
    assert.ok(await evaluate(`(() => {
      const button = document.querySelector('[data-delete-node=retired-node]');
      return button.querySelector('svg') && !button.textContent.trim() && button.title.includes('retired-node') && button.getAttribute('aria-label') === button.title;
    })()`), 'directory delete icon identifies the node on hover and for assistive technology');
    assert.equal(await evaluate("document.querySelector('[data-delete-node=\"local\"]') === null"),true);
    await evaluate("document.querySelector('[data-delete-node=retired-node]').click()");
    assert.match(await evaluate("document.getElementById('management-content').textContent"),/旧主机.*retired-node.*Token/);
    await evaluate("document.querySelector('#management-content button').click()");
    assert.equal(await evaluate("document.getElementById('management-dialog').open"),false);
    await evaluate(`var beforeDeleteFetch = window.fetch, finishDelete;
      window.fetch = (path,options) => path === '/api/v1/agents/retired-node' && options?.method === 'DELETE'
        ? new Promise(resolve=>{finishDelete=()=>resolve(new Response('generation conflict',{status:409}))}) : beforeDeleteFetch(path,options);
      document.querySelector('[data-delete-node=retired-node]').click(); document.querySelector('#management-content .danger').click()`);
    await until("typeof finishDelete === 'function' && document.querySelector('#management-content .danger').disabled");
    await evaluate("finishDelete()");
    await until("document.getElementById('management-status').textContent.includes('generation conflict') && !document.querySelector('#management-content .danger').disabled");
    assert.equal(await evaluate("!!document.querySelector('[data-delete-node=retired-node]')"),true);
    await evaluate("window.fetch=beforeDeleteFetch; document.querySelector('#management-content .danger').click()");
    await until("!document.getElementById('management-dialog').open && !document.querySelector('[data-delete-node=retired-node]') && !document.querySelector('#resource-node option[value=retired-node]')");
    const issuedToken = await evaluate(`document.getElementById('agent-token-value').value`);
    assert.match(issuedToken, /^moori1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(await evaluate(`fetch('/api/v1/projects/my-app/targets').then(r=>r.json()).then(page=>page.items.map(item=>[item.id,item.state || 'compose']))`),[['compose-ci','compose'],['edge-ci','container'],['my-production','compose']]);
    // Inspect generated download data without persisting a test credential.
    const downloads = await evaluate(`(async () => {
      const blobs = [];
      const createURL = URL.createObjectURL;
      const click = HTMLAnchorElement.prototype.click;
      try {
        URL.createObjectURL = blob => { blobs.push(blob); return 'blob:test'; };
        HTMLAnchorElement.prototype.click = function() {};
        document.getElementById('download-credential').click();
        document.getElementById('download-compose').click();
        return await Promise.all(blobs.map(blob => blob.text()));
      } finally {
        URL.createObjectURL = createURL;
        HTMLAnchorElement.prototype.click = click;
      }
    })()`);
    assert.match(downloads[0], /^moori1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}\n$/);
    assert.equal(downloads[0].trim(), issuedToken);
    assert.ok(downloads[1].includes('moori-agent-data:/data\n') && downloads[1].includes('\nvolumes:\n  moori-agent-data:'));
    assert.ok(downloads[1].includes('MOORI_AGENT_TOKEN:') && downloads[1].includes('MOORI_ENDPOINT:') && !downloads[1].includes(issuedToken));
    await evaluate(`document.getElementById('dismiss-agent-token').click()`);
    assert.equal(await evaluate(`document.getElementById('agent-token-value').value`), '');
    await openView('console');
    await evaluate(`document.getElementById('create-target').click(); var f=document.getElementById('target-form'); f.elements.mode.value='existing'; f.elements.mode.dispatchEvent(new Event('change'))`);
    await until(`document.getElementById('existing-agent').value === 'server-2'`);
    await evaluate(`var f=document.getElementById('target-form'); f.elements.target.value='remote-staging'; f.requestSubmit()`);
    await until(`Array.from(document.getElementById('target').options).some(o=>o.value==='remote-staging')`);
    // Options and preview responses belong to the selected target and generation.
    await evaluate(`
      var regularFetch = window.fetch;
      var finishOldInventory, finishOldPreview, lastTemplateRequest, rejectedTemplateRequest, localInventoryReads = 0;
      var externalVersion = {version:1,parameters:{volumes:[{key:'data',required:true}],networks:[{key:'edge'}]}};
      var externalTemplate = {id:'external-test',name:'External test',versions:[externalVersion]};
      window.fetch = (path, options) => {
        if (path === '/api/v1/compose-templates') return Promise.resolve(Response.json({items:[externalTemplate]}));
        if (path === '/api/v1/nodes/local/resources') {
          const response = () => Response.json({generation:1,overview:{available:true,volumes:[{name:'local-data',driver:'local'}]}});
          if (++localInventoryReads === 1) return new Promise(resolve => {
            finishOldInventory = () => resolve(response());
          });
          return Promise.resolve(response());
        }
        if (path === '/api/v1/nodes/server-2/resources') {
          return Promise.resolve(Response.json({generation:1,overview:{available:true,
            volumes:[{name:'remote-data',driver:'local'}], networks:[{name:'bridge',driver:'bridge'},{name:'remote-net',driver:'bridge'}]}}));
        }
        if (path === '/api/v1/compose-templates/external-test/versions/1/preview') {
          lastTemplateRequest = JSON.parse(options.body);
          const response = () => Response.json({compose:'{"services":{}}',digest:'compose-digest',snapshot_digest:'snapshot-digest'});
          if (lastTemplateRequest.target === 'my-production') {
            return new Promise(resolve => { finishOldPreview = () => resolve(response()); });
          }
          return Promise.resolve(response());
        }
        if (path === '/api/v1/compose-templates/external-test/versions/1/deploy') {
          rejectedTemplateRequest = JSON.parse(options.body);
          return Promise.resolve(new Response('deployment state or digest conflict',{status:409}));
        }
        return regularFetch(path, options);
      };
      document.getElementById('target').value = 'my-production';
      history.pushState(null,'','/settings/compose-templates/external-test/versions/1/deploy');
      dispatchEvent(new PopStateEvent('popstate'));
    `);
    await until("typeof finishOldInventory === 'function'");
    await evaluate(`var tf = document.querySelector('#settings-list form');
      tf.elements.target.value='remote-staging'; tf.elements.target.dispatchEvent(new Event('change')); finishOldInventory()`);
    await until(`tf.elements['volume-0'].querySelector('[value=remote-data]')`);
    assert.equal(await evaluate(`tf.elements['volume-0'].tagName`), 'SELECT');
    assert.deepEqual(await evaluate(`Array.from(tf.elements['volume-0'].options).map(option=>option.value)`), ['', 'remote-data']);
    assert.deepEqual(await evaluate(`Array.from(tf.elements['network-0'].options).map(option=>option.value)`), ['', 'remote-net']);
    await evaluate(`tf.elements.target.value='my-production'; tf.elements.target.dispatchEvent(new Event('change'))`);
    await until(`tf.elements['volume-0'].querySelector('[value=local-data]')`);
    await evaluate(`tf.elements['volume-0'].value='local-data'; document.getElementById('template-preview').click()`);
    await until("typeof finishOldPreview === 'function'");
    await evaluate(`tf.elements.target.value='remote-staging'; tf.elements.target.dispatchEvent(new Event('change')); finishOldPreview()`);
    await until(`tf.elements['volume-0'].querySelector('[value=remote-data]')`);
    assert.equal(await evaluate(`tf.elements['volume-0'].value`), '', 'target switch clears the previous selected volume');
    assert.equal(await evaluate(`tf.querySelector('button[type=submit]').disabled`), true, 'late preview must not authorize submission');
    await evaluate(`tf.elements['volume-0'].value='remote-data'; tf.elements['network-0'].value='remote-net'; document.getElementById('template-preview').click()`);
    await until(`!tf.querySelector('button[type=submit]').disabled`);
    assert.deepEqual(await evaluate(`lastTemplateRequest.node`), {agent:'server-2',generation:1});
    assert.deepEqual(await evaluate(`lastTemplateRequest.networks`), [{key:'edge',name:'remote-net'}]);
    await evaluate(`tf.requestSubmit()`);
    await until(`tf.querySelector('[role=status]').textContent.includes('重新校验并预览') && !tf.elements['volume-0'].disabled`);
    assert.equal(await evaluate(`rejectedTemplateRequest.snapshot_digest`), 'snapshot-digest');
    assert.equal(await evaluate(`tf.querySelector('button[type=submit]').disabled`), true, 'changed configuration must require a fresh preview');
    assert.equal(await evaluate(`tf.elements['volume-0'].value`), 'remote-data', 'a same-node refresh retains an available selection');
    await evaluate(`document.querySelector('#settings-list .resource-back').click()`);
    await until("location.pathname === '/settings/compose-templates' && document.querySelector('#settings-list tbody button')");
    await evaluate(`import('/management.js').then(({templateDeployment})=>templateDeployment(externalTemplate,externalVersion,{
      node:{id:'server-2',label:'server-2'},volumes:{data:'remote-data'},networks:{edge:'remote-net'}
    }))`);
    await until("document.querySelector('#settings-list form')?.textContent.includes('请选用绑定到 server-2')");
    await evaluate(`var tf=document.querySelector('#settings-list form'); document.getElementById('template-preview').click()`);
    await until("tf.querySelector('[role=status]').textContent.includes('原节点')");
    await evaluate(`tf.elements.target.value='remote-staging'; tf.elements.target.dispatchEvent(new Event('change'))`);
    await until("tf.elements['volume-0'].value==='remote-data' && tf.elements['network-0'].value==='remote-net'");
    await evaluate(`window.fetch = regularFetch; document.querySelector('#settings-list .resource-back').click()`);
    if (process.env.MOORI_SCREENSHOTS) {
      for (const [path, marker, label] of [
        ['/node/local/compose', '#resource-view .resource-section, #resource-view table', 'compose'],
        ['/node/local/networks', '#resource-view .resource-section, #resource-view table', 'networks'],
        ['/node/local/host', '#resource-view .resource-section', 'host'],
        ['/settings/alerts', '#settings-list h2, #settings-list h3', 'settings-alerts'],
      ]) {
        await evaluate(`history.pushState(null, '', ${JSON.stringify(path)}); dispatchEvent(new PopStateEvent('popstate'))`);
        await until(`location.pathname === ${JSON.stringify(path)} && document.querySelector(${JSON.stringify(marker)})?.getClientRects().length`);
        await screenshot(label);
      }
    }
    await evaluate("history.pushState(null,'','/node/local/containers'); dispatchEvent(new PopStateEvent('popstate'))");
    await until("!pendingNodeRead && nodeSnapshot?.overview?.available");
    await evaluate(`
      const authorizedFetch = window.fetch;
      window.fetch = (path,options) => path.endsWith('/resources')
        ? Promise.resolve(new Response('forbidden',{status:403})) : authorizedFetch(path,options);
      void loadNodeResources();
    `);
    await until("location.pathname === '/console' && !document.getElementById('console').hidden && !nodeSnapshot");
    await evaluate(`document.getElementById('logout').click()`);
    await until(`!document.getElementById('login-panel').hidden`);
    assert.equal(await evaluate(`document.getElementById('onboarding').hidden && document.getElementById('agent-token-panel').hidden && !document.getElementById('agent-token-value').value`), true);
    await evaluate(`var login=document.getElementById('login-form'); login.elements.username.value='test-operator'; login.elements.password.value='replacement operator password'; login.requestSubmit()`);
    await until("!document.getElementById('console').hidden && document.getElementById('workspace-username').textContent === 'test-operator'");
    assert.equal(await evaluate("document.getElementById('operations-nav').hidden"), true);
    assert.equal(await evaluate("document.getElementById('project-deployments-nav').hidden"),false);
    assert.equal(await evaluate("fetch('/api/v1/users').then(response=>response.status)"), 403);
    console.log('PASS: setup, local and remote resources, monitoring history, dropdowns, user management, webhook creation and revocation, platform audit, safe retry, Agent onboarding, logout cleanup');
  } else {
  await until('document.getElementById("login-panel") && !document.getElementById("login-panel").hidden');
  await evaluate(`document.querySelector('#login-form [name=username]').value='operator'; document.querySelector('#login-form [name=password]').value='initial test password'; document.getElementById('login-form').requestSubmit()`);
  await until(`!document.getElementById('console').hidden && document.getElementById('release').value === 'v1'`);
  assert.equal(await evaluate(`document.getElementById('operations-nav').hidden`), true);
  await evaluate("history.pushState(null, '', '/monitoring'); dispatchEvent(new PopStateEvent('popstate'))");
  await until(`document.querySelector('#console-nav [aria-current=page]').pathname === '/console' && document.getElementById('monitoring').getClientRects().length === 0`);
  await evaluate(`document.querySelector('#deployments button').click()`);
  await until(`!document.getElementById('details').hidden`);
  assert.equal(await evaluate(`!document.getElementById('action-form').hidden && !document.getElementById('cancel-button').hidden`), true, 'needs_attention must offer cancellation');
  await evaluate(`document.querySelector('#action-form [name=note]').value='operator reconciliation'; document.getElementById('cancel-button').click()`);
  await until(`document.getElementById('notice').textContent.includes('取消请求已处理')`);
  await evaluate(`document.getElementById('project').value='broken'; document.getElementById('project').dispatchEvent(new Event('change'))`);
  await until(`document.getElementById('notice').textContent.includes('catalog unavailable')`);
  assert.equal(await evaluate(`document.getElementById('deployments').children.length`), 0, 'failed project switch must clear old rows');
  assert.equal(await evaluate(`document.getElementById('target').options.length + document.getElementById('release').options.length`), 0, 'failed project switch must clear old selections');
  assert.equal(await evaluate(`document.querySelector('#deploy-form button[type=submit]').disabled`), true, 'unloaded project must disable deployment submission');
  await evaluate(`document.getElementById('logout').click()`);
  await until(`!document.getElementById('login-panel').hidden && document.getElementById('console').hidden`);
  console.log('PASS: login 204, project catalog, needs_attention cancellation, failed project isolation, logout 204');
  }
} finally {
  const graceful = socket?.readyState === WebSocket.OPEN;
  if (graceful) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
    socket.close();
  }
  try {
    await removeChromiumProfile(child, exited, profile, graceful);
  } finally {
    child.stderr.destroy();
    // Bound the DevTools socket's final close handshake after profile cleanup.
    setTimeout(() => process.exit(process.exitCode ?? 0), 1200).unref();
  }
}
