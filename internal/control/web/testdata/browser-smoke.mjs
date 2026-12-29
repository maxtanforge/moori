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
    const touching = await evaluate(`(() => {
      const root = document.querySelector('dialog[open]') || document;
      for (const group of root.querySelectorAll('.resource-actions,.toolbar,.work-panel-header,.node-context-controls,form,#management-content,.editor-results')) {
        const controls = Array.from(group.children).filter(el =>
          el.matches('button:not([role=tab]),a.workspace-link,a.editor-link') && el.getClientRects().length);
        for (let i=0; i<controls.length; i++) {
          const a = controls[i].getBoundingClientRect();
          for (const next of controls.slice(i+1)) {
            const b = next.getBoundingClientRect();
            if (Math.max(b.left-a.right,a.left-b.right,b.top-a.bottom,a.top-b.bottom) < 1)
              return [group.id || group.className,controls[i].outerText || controls[i].title,next.outerText || next.title];
          }
        }
      }
      return [];
    })()`);
    assert.deepEqual(touching,[],name + ': adjacent actions need a visible gap');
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
  if (mode === 'design-gallery') {
    await until("document.querySelectorAll('figure img').length === 1 && [...document.images].every(img=>img.complete && img.naturalWidth===1440)");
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
    await until("document.querySelector('main h1')?.textContent==='创建管理员'");
    await evaluate(`const setup=document.querySelector('main form');
      setup.elements.username.value='admin';
      setup.elements.password.value='initial password';
      setup.elements.confirmation.value='initial password';
      setup.requestSubmit();`);
    await until("!!document.querySelector('header button[aria-label=退出]')");
    await evaluate("document.querySelector('header button[aria-label=退出]').click()");
    await until("document.querySelector('main h1')?.textContent==='登录 Moori'");
    await evaluate(`const login=document.querySelector('main form');
      login.elements.username.value='admin';
      login.elements.password.value='initial password';
      login.requestSubmit();`);
    await until("!!document.querySelector('header button[aria-label=退出]')");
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
      const json = async (method, path, body) => { const r = await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body === undefined ? undefined : JSON.stringify(body)}); if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status); return r.status === 204 ? null : r.json(); };
      const targets = '/api/v1/ci/targets';
      const before = await json('POST',targets,{project:'app',target:'prod',node:'local',generation:1,
        container:'frontend',repository:'docker.io/library/nginx'});
      const saved = await json('PUT',targets + '/prod',{before,next:{...before,container:'frontend-next'}});
      const list = await json('GET',targets);
      return [saved.container,list.items.find(item => item.target === 'prod')?.container];
    })()`);
    assert.deepEqual(bindingUpdate,['frontend-next','frontend-next'],'updating a CI environment preserves the login session');
    const tokenEdits = await evaluate(`(async () => {
      const json = async (method, path, body) => { const r = await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body === undefined ? undefined : JSON.stringify(body)}); if (!r.ok) throw new Error(method + ' ' + path + ' ' + r.status); return r.status === 204 ? null : r.json(); };
      const tokens = '/api/v1/ci/tokens';
      const env = await json('POST','/api/v1/ci/targets',{project:'app',target:'compose',kind:'compose',node:'local',generation:1});
      const grant = {instance_id:env.instance_id,project:env.project,target:env.target};
      const issued = await json('POST',tokens,{id:'release-ci',ttl_hours:24});
      const grantPath = tokens + '/' + issued.id + '/grants/' + env.target;
      const readToken = async () => (await json('GET',tokens)).items.find(item => item.id === issued.id);
      await json('PUT',grantPath,grant);
      const added = await readToken();
      await json('PUT',grantPath,{...grant,allow_publish:true});
      const edited = await readToken();
      const stale = await fetch(grantPath,{method:'DELETE',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...grant,instance_id:'stale-instance'})});
      if (stale.status !== 409 || (await readToken()).grants.length !== 1) throw new Error('stale grant removal was not rejected');
      await json('DELETE',grantPath,grant);
      const removed = await readToken();
      await json('DELETE',tokens + '/' + issued.id);
      return [added.grants[0].target,added.grants[0].allow_publish,edited.grants[0].allow_publish,
        removed.grants.length,(await readToken()).revoked,(await fetch('/api/v1/auth/me')).status];
    })()`);
    assert.deepEqual(tokenEdits,['compose',false,true,0,true,200],'token grant changes preserve the administrator session');
    {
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
      await until("document.querySelector('nav[aria-label=节点资源] a[href$=overview]')");
      assert.equal(await evaluate("!!document.querySelector('nav[aria-label=节点资源] a[href$=upgrades]')"), false);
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
      // Exercise revocation of an independent hook before creating a bound one.
      assert.equal(await evaluate(`fetch('/api/v1/container-webhooks', {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({node:'local',generation:1,container:'frontend-next',repository:'docker.io'})
      }).then(r=>r.status)`),201);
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
