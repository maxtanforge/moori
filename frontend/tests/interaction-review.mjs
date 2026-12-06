import assert from 'node:assert/strict';

const deployment = '/projects/demo/deployments/' + '1'.padStart(32, '0');
const control = (name, scope = 'main') => '[...document.querySelectorAll(' + JSON.stringify(scope + ' button, ' + scope + ' a[href]') +
  ')].find(el => !el.disabled && el.getClientRects().length && [el.getAttribute("aria-label"), el.textContent.trim()].includes(' + JSON.stringify(name) + '))';
const main = text => 'document.querySelector("main")?.innerText.includes(' + JSON.stringify(text) + ')';

async function checkModals({evaluate, until, navigate, viewport, escape, screenshot}) {
  const cases = [
    ['/nodes', '接入 Agent'], ['/nodes', '改名'], ['/nodes', '移除'],
    ['/nodes/local/images', '拉取镜像'], ['/nodes/local/images', '删除'],
    ['/nodes/local/networks', '创建网络'], ['/nodes/local/volumes', '创建卷'],
    ['/users', '新建用户'],
    ['/alerts', '添加通知目标'],
    ['/webhooks', '撤销 Webhook · hook-worker-0'],
    ['/pipelines/tokens', '撤销'],
    ['/pipelines/environments/demo/environment-0', '删除接入'],
    [deployment + '?auth=admin', '回滚到此版本'],
  ];
  const failures = [];
  for (const width of [1440, 320]) {
    await viewport(width, 760);
    for (const [path, label] of cases) {
      await navigate(path);
      try {
        const trigger = control(label);
        await until(trigger);
        await evaluate('window.reviewTrigger = ' + trigger + '; reviewTrigger.focus(); reviewTrigger.click()');
        await until("document.querySelector('dialog[open]')");
        const modal = await evaluate('(' + inspectModal.toString() + ')()');
        if (path === '/nodes/local/images' && label === '删除') {
          const heading = await evaluate("(() => { const dialog = document.querySelector('dialog[open]'); return {title: dialog.querySelector('h2').textContent, subject: dialog.querySelector('.modal-subject').textContent, description: document.getElementById(dialog.getAttribute('aria-describedby')).textContent}; })()");
          assert.equal(heading.title, '删除镜像');
          assert.ok(heading.subject && heading.subject !== heading.title);
          assert.match(heading.description, /Docker/);
          await screenshot('unified-image-dialog-' + width);
        }
        assert.ok(modal.named && modal.focused && modal.fits && modal.controlsFit && modal.footerAligned, JSON.stringify(modal));
        await escape();
        await until('!document.querySelector("dialog[open]") && document.activeElement === reviewTrigger');
      } catch (error) {
        failures.push(width + ' ' + path + ' ' + label + ': ' + error.message);
      }
    }
  }
  assert.deepEqual(failures, []);
}

function inspectModal() {
  const dialog = document.querySelector('dialog[open]');
  const box = dialog.getBoundingClientRect();
  const title = document.getElementById(dialog.getAttribute('aria-labelledby'));
  const controls = [...dialog.querySelectorAll('button, select, input, textarea, a[href]')].filter(el => el.getClientRects().length);
  const footer = dialog.querySelector('.modal-actions');
  return {
    footerAligned: dialog.classList.contains('modal') && !!footer &&
      Math.abs(footer.getBoundingClientRect().right - footer.lastElementChild.getBoundingClientRect().right) <= 1,
    named: !!(dialog.getAttribute('aria-label') || title?.textContent.trim()),
    focused: dialog.contains(document.activeElement) && document.activeElement !== dialog,
    fits: box.left >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1 && box.top >= -1,
    controlsFit: controls.every(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= box.left && rect.right <= box.right + 1;
    }),
  };
}

async function checkDeploymentDiagnostics({evaluate, until, navigate}) {
  await navigate(deployment + '?auth=admin');
  await until(main('sha256:dddd'));
  await evaluate("const original=window.fetch; window.fetch=(url, options)=>{ if (String(url).endsWith('/health')) return new Promise((resolve,reject)=>{window.healthRequested=true; options.signal.addEventListener('abort',()=>{window.healthAborted=true;reject(options.signal.reason)},{once:true});}); return original(url,options); }");
  const health = control('目标状态');
  await until(health);
  await evaluate(health + '.click()');
  await until('window.healthRequested');
  await evaluate("document.querySelector('main a[href$=\"/logs\"]').click()");
  await until("location.pathname.endsWith('/logs') && window.healthAborted && " + main('fixture deployment logs'));
  await evaluate('history.back()');
  await until('location.pathname === ' + JSON.stringify(deployment) + ' && !' + main('fixture deployment logs'));
}

async function checkComposeDraft({evaluate, until, navigate}) {
  await navigate(deployment + '/edit?auth=admin');
  await until("document.querySelector('main input[name=image]')");
  const portShape = [{target:80,published:'8080',protocol:'tcp'}];
  const read = name => 'document.querySelector(' + JSON.stringify('main [name="' + name + '"]') + ').value';
  const selectValue = (current, value) => evaluate("(() => {const el=[...document.querySelectorAll('main select')].find(s=>s.value===" + JSON.stringify(current) +
    '); el.value=' + JSON.stringify(value) + "; el.dispatchEvent(new Event('change',{bubbles:true}));})()");
  assert.deepEqual(JSON.parse(await evaluate(read('ports'))), portShape);
  await evaluate("const el=document.querySelector('main input[name=image]'); el.value='registry.example/web:2.0'; el.dispatchEvent(new Event('input',{bubbles:true}))");
  await selectValue('web', 'worker');
  await until(read('image') + " === 'registry.example/workers:1.0'");
  await selectValue('worker', 'web');
  await until(read('image') + " === 'registry.example/web:2.0'");
  await selectValue('service', 'definition');
  const draft = JSON.parse(await evaluate("document.querySelector('main textarea').value"));
  assert.deepEqual(draft.services.web.ports, portShape);
  assert.deepEqual(draft.services.web.networks, {frontend:{aliases:['gateway']}});
  assert.equal(draft.services.web.image, 'registry.example/web:2.0');
  await selectValue('definition', 'service');
  await until("document.querySelector('main textarea[name=ports]')");
  await evaluate("const ports=document.querySelector('main textarea[name=ports]'); ports.value='{}'; ports.dispatchEvent(new Event('input',{bubbles:true}))");
  await selectValue('service', 'definition');
  await until("document.querySelector('main [role=alert]') && document.querySelector('main textarea[name=ports]').value === '{}'");
  assert.ok(await evaluate(main('请输入有效的 JSON 数组')));
}

async function checkTokenAccess({evaluate, until, navigate}) {
  await navigate('/pipelines/tokens');
  for (const [label, activeID] of [['配置授权', 'grant-environment'], ['节点授权', 'token-node-access']]) {
    const trigger = control(label);
    await until(trigger);
    await evaluate('window.reviewTrigger = ' + trigger + '; reviewTrigger.focus(); reviewTrigger.click()');
    await until('document.activeElement.id === ' + JSON.stringify(activeID));
    await evaluate(control('关闭') + '.click()');
    await until('document.activeElement === reviewTrigger');
  }
}

export async function checkProjectWorkflow({evaluate, until, navigate, viewport, screenshot}) {
  const project = '/projects/demo';
  const dialog = "document.querySelector('dialog[open]')";
  for (const width of [1440, 390]) {
    await viewport(width, 900);
    await navigate('/projects/container-only?auth=admin');
    const standaloneLink = "document.querySelector('main a[href$=frontend]')";
    await until(standaloneLink);
    assert.equal(await evaluate("!!document.querySelector('main select[name=release], main .pagination')"), false);
    await screenshot('project-container-only-' + width);
  }

  await navigate(project + '?auth=admin');
  await until(main('此目标还没有可部署的版本'));
  await evaluate("document.querySelector('main nav a[href$=members]').click()");
  await until(main('暂无项目成员'));
  assert.equal(await evaluate("!!document.querySelector('#deploy-release')"), false);
  await evaluate("document.querySelector('main nav a[href$=audit]').click()");
  await until(main('登记部署目标'));
  assert.equal(await evaluate("document.querySelector('main nav a[aria-current=page]').textContent"), '项目审计');
  await evaluate('history.back()');
  await until(main('暂无项目成员'));
  await evaluate("document.querySelector('main nav a[href$=demo]').click()");
  await until(main('此目标还没有可部署的版本'));

  await evaluate('(' + mockProjectRequests.toString() + ')()');
  await evaluate(control('创建部署目标') + '.click()');
  await until(dialog + "?.querySelector('select[name=node] option[value=local]')");
  assert.equal(await evaluate(dialog + ".querySelector('input[name=project]').value"), 'demo');
  await evaluate("(() => {const form=document.querySelector('dialog[open] form'); form.elements.target.value='staging'; form.elements.node.value='local'; form.requestSubmit();})()");
  await until(main('已创建部署目标 staging') + " && document.querySelector('main select[name=target] option[value=staging]')");
  await until('!' + dialog);

  await evaluate("(() => {const field=document.querySelector('main select[name=target]'); field.value='staging'; field.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await until("document.querySelector('main select[name=release] option[value=v2]')");
  const version = "document.querySelector('main select[name=release]')";
  assert.equal(await evaluate(version + '.value'), '', 'multiple releases require a choice');
  await evaluate(version + ".value='v2'; " + version + ".dispatchEvent(new Event('change',{bubbles:true}))");
  await until(control('核对并部署'));
  await viewport(1440, 900);
  await screenshot('project-deployment-desktop');
  await viewport(390, 900);
  await until("innerWidth === 390 && getComputedStyle(document.querySelector('main .table-region tbody tr').cells[1]).display === 'none'");
  const mobileLayout = await evaluate("(() => { const table=document.querySelector('main .table-region'); const row=table.querySelector('tbody tr'); const status=row.cells[2].getBoundingClientRect(); const picker=document.querySelector('main .panel label:has(select:not([name])) > span'); const label=document.createRange(); label.selectNodeContents(picker); return {labelLines:label.getClientRects().length, scroll:Math.max(0, table.scrollWidth-table.clientWidth), statusVisible:status.right <= table.getBoundingClientRect().right}; })()");
  assert.deepEqual(mobileLayout, {labelLines:1, scroll:0, statusVisible:true}, 'mobile project label and history fit without horizontal scrolling');
  await evaluate(control('核对并部署') + '.click()');
  await until(dialog + "?.innerText.includes('staging') && " + dialog + ".innerText.includes('v2')");
  assert.equal(await evaluate('window.projectWrites.length'), 0, 'opening review does not submit');
  await screenshot('project-release-confirmation');
  await evaluate(control('取消', 'dialog[open]') + '.click()');
  await until('!' + dialog);
  assert.equal(await evaluate(version + '.value'), 'v2');
  await evaluate(control('核对并部署') + '.click()');
  await until(control('提交部署', 'dialog[open]'));
  await evaluate(control('提交部署', 'dialog[open]') + '.click()');
  await until(dialog + "?.innerText.includes('Fixture deployment response lost')");
  await until(control('提交部署', 'dialog[open]'));
  await evaluate(control('提交部署', 'dialog[open]') + '.click()');
  await until("location.pathname.includes('/deployments/') && document.querySelector('main').innerText.includes('release-0')");
  const writes = await evaluate('window.projectWrites');
  assert.deepEqual(writes.map(write => write.body), [{target:'staging',release:'v2'}, {target:'staging',release:'v2'}]);
  assert.ok(writes[0].key && writes[0].key === writes[1].key, 'retry preserves the idempotency key');
}

function mockProjectRequests() {
  const originalFetch = window.fetch;
  let added = false;
  window.projectWrites = [];
  window.fetch = (url, options) => {
    const path = new URL(url, location.origin).pathname;
    if (options?.method === 'POST' && path === '/api/v1/targets') {
      const data = JSON.parse(options.body);
      if (data.project === 'demo' && data.target === 'staging' && data.local) added = true;
      return Promise.resolve(Response.json({}, {status: 201}));
    }
    if (path === '/api/v1/projects/demo/targets') {
      return Promise.resolve(Response.json({items: [{id:'production'}, ...(added ? [{id:'staging'}] : [])]}));
    }
    if (path === '/api/v1/projects/demo/targets/staging/releases') {
      return Promise.resolve(Response.json({items: [{id:'v1'}, {id:'v2', digest:'sha256:' + 'b'.repeat(64)}]}));
    }
    if (options?.method === 'POST' && path === '/api/v1/projects/demo/deployments') {
      window.projectWrites.push({body:JSON.parse(options.body), key:options.headers.get('Idempotency-Key')});
      return Promise.resolve(window.projectWrites.length === 1
        ? Response.json({message:'Fixture deployment response lost'}, {status:503})
        : Response.json({id:'1'.padStart(32, '0')}, {status:202}));
    }
    return originalFetch(url, options);
  };
}

export async function checkInteractionReview(context) {
  const failures = [];
  for (const check of [checkModals, checkDeploymentDiagnostics, checkComposeDraft, checkTokenAccess]) {
    try { await check(context); }
    catch (error) { failures.push(check.name + ': ' + error.message); }
  }
  assert.deepEqual(failures, []);
  console.log('Verified 13 confirmation and editing dialogs, deployment diagnostic cancellation, and structured Compose draft editing.');
}
