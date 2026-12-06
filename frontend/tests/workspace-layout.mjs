import assert from 'node:assert/strict';

function settingsGeometry() {
  const input = document.querySelector('main input[type=search]');
  const tools = input.closest('.settings-list-tools');
  const table = tools.parentElement.querySelector('table').getBoundingClientRect();
  const fields = [...tools.querySelectorAll('input, a, button')].map(el => el.getBoundingClientRect());
  const overlaps = (a,b) => Math.min(a.bottom,b.bottom) - Math.max(a.top,b.top) > 1;
  const center = box => (box.top + box.bottom) / 2;
  const aligned = fields.every(box => fields.every(other => !overlaps(box,other) || Math.abs(center(box) - center(other)) <= 1));
  return {aligned, gap: table.top - tools.getBoundingClientRect().bottom,
    before: tools.getBoundingClientRect().top - document.querySelector('.workspace-content > header').getBoundingClientRect().bottom};
}

function headingAlignment() {
  const rows = [...document.querySelectorAll('main header:has(> .page-title), main .section-heading')];
  const problems = [];
  for (const row of rows) {
    const [title, actions] = [...row.children].filter(el => el.getBoundingClientRect().width > 0);
    if (!title || !actions) continue;
    const a = title.getBoundingClientRect();
    const b = actions.getBoundingClientRect();
    if (Math.min(a.bottom,b.bottom) > Math.max(a.top,b.top) && Math.abs((a.top+a.bottom-b.top-b.bottom)/2) > 1) problems.push(title.textContent);
  }
  for (const icon of document.querySelectorAll('main .icon-button > svg')) {
    const a = icon.getBoundingClientRect();
    const b = icon.parentElement.getBoundingClientRect();
    if (a.width && Math.max(Math.abs(a.left+a.right-b.left-b.right),Math.abs(a.top+a.bottom-b.top-b.bottom)) > 2) problems.push('icon');
  }
  return problems;
}

function keyValueLayout() {
  const panel = document.querySelector('[role=tabpanel]:not([hidden])');
  const rows = [...panel.querySelectorAll('dl > div')];
  return rows.length >= 5 && rows.every((row, index) => {
    const key = row.querySelector('dt').getBoundingClientRect();
    const value = row.querySelector('dd').getBoundingClientRect();
    const previous = rows[index - 1]?.getBoundingClientRect();
    return (!previous || previous.bottom <= row.getBoundingClientRect().top + 1)
      && (innerWidth <= 640 ? value.top >= key.bottom : value.left >= key.right)
      && value.right <= innerWidth + 1;
  });
}

async function checkDetailRows({evaluate, until, navigate, viewport, screenshot}) {
  const issues = [];
  const specs = '/nodes/local/containers/' + '2'.padStart(64,'0') + '/specs';
  for (const width of [1920, 1051, 901, 390]) {
    await viewport(width, 900);
    await navigate('/nodes');
    await until("document.querySelectorAll('li[data-contact]').length >= 2");
    const positions = await evaluate("Array.from(document.querySelectorAll('li[data-contact]'), row => [1,2,3,row.children.length-1].map(i => Math.round(row.children[i].getBoundingClientRect().left)))");
    if (positions.some(row => row.some((x,i) => Math.abs(x-positions[0][i]) > 1))) issues.push({width, positions});
    if (width === 1920) await screenshot('directory-aligned-columns');
    await navigate(specs);
    await until("document.querySelector('input[name=\"environment.name\"]')");
    await evaluate("document.querySelector('input[name=\"environment.name\"]').closest('fieldset').querySelector(':scope > button').click()");
    const values = await evaluate("Array.from(document.querySelectorAll('textarea[name=\"environment.value\"]'), el => [el.offsetWidth, Math.round(el.getBoundingClientRect().left)])");
    if (values.some(row => row.some((n,i) => Math.abs(n-values[0][i]) > 1))) issues.push({width, values});
  }
  await navigate('/nodes/local/images');
  await until("document.querySelector('table[data-catalog=images] tbody a')");
  await evaluate("document.querySelector('main input[type=search]').closest('label').nextElementSibling.click()");
  await until("document.querySelector('dialog[open] input[placeholder]') && !document.querySelector('dialog[open] button[type=submit]').disabled");
  await evaluate("const field=document.querySelector('dialog[open] input[placeholder]'); field.value='docker.io/library/nginx:stable'; field.dispatchEvent(new Event('input',{bubbles:true})); field.form.requestSubmit()");
  await until("document.querySelector('main [role=status] a[href*=\"/operations/\"]')");
  const inset = await evaluate("(() => {const link=document.querySelector('main [role=status] a[href*=\"/operations/\"]'); const box=link.closest('section.panel').getBoundingClientRect(); const label=link.previousElementSibling.getBoundingClientRect();return [label.left-box.left, box.bottom-link.getBoundingClientRect().bottom]})()");
  if (Math.min(...inset) < 8) issues.push({inset});
  await screenshot('image-operation-footer');
  assert.deepEqual(issues, [], 'node columns, configuration rows and resource feedback');
}

async function checkScrolling({evaluate, until, navigate, viewport}) {
  const root = '/nodes/local';
  const fixture = root + '/containers/' + '2'.padStart(64,'0');
  const deploy = '/projects/demo/deployments/' + '1'.padStart(32, '0');
  for (const [width, height] of [[1440,900], [390,844], [844,390]]) {
    await viewport(width, height);
    for (const [path, marker] of [[fixture + '/logs', 'long-log-field'], [deploy + '/logs?auth=admin', 'long-deployment-line']]) {
      await navigate(path);
      await until("document.querySelector('main .log-scroll')?.textContent.includes(" + JSON.stringify(marker) + ")");
      const layout = await evaluate("(() => { const page = document.scrollingElement; const log = document.querySelector('.log-scroll'); return {outside:page.scrollHeight-page.clientHeight, inline:log.scrollWidth-log.clientWidth, inside:log.scrollHeight-log.clientHeight}; })()");
      assert.ok(layout.outside <= 1 && layout.inline <= 1 && layout.inside > 20, path + ' ' + width + 'x' + height + ' ' + JSON.stringify(layout));
    }
  }
  for (const [width, height] of [[1440,900], [390,844]]) {
    await viewport(width, height);
    for (const [path, marker] of [[root + '/containers', 'worker-2'], [fixture + '/deployments', 'release-0'], ['/templates', 'template-0']]) {
      await navigate(path);
      await until("document.querySelector('main .table-region tbody')?.textContent.includes(" + JSON.stringify(marker) + ")");
      const table = await evaluate("(() => { const page = document.scrollingElement; const region = document.querySelector('main .table-region'); const head = region.querySelector('thead'); region.scrollTop = 80; return {page:page.scrollHeight-page.clientHeight, area: region.scrollTop, sticky: Math.abs(head.getBoundingClientRect().top-region.getBoundingClientRect().top)<=2}; })()");
      assert.ok(table.page <= 1 && table.area > 0 && table.sticky, path + ' ' + width + 'x' + height + ' ' + JSON.stringify(table));
    }
  }
}

export async function checkWorkspaceLayouts({evaluate, until, navigate, viewport, screenshot}) {
  await checkDetailRows({evaluate, until, navigate, viewport, screenshot});
  await checkScrolling({evaluate, until, navigate, viewport});
  const detail = '/nodes/local/containers/' + '2'.padStart(64,'0');
  for (const [width, lang] of [[1440,'zh-CN'],[320,'en']]) {
    await viewport(width, 900);
    for (const page of ['/pipelines','/templates']) {
      await navigate(page);
      const marker = page === '/pipelines' ? 'demo' : 'template-0';
      await until('location.pathname === ' + JSON.stringify(page) + " && document.querySelector('main tbody')?.textContent.includes(" + JSON.stringify(marker) + ')');
      if (await evaluate('document.documentElement.lang') !== lang) {
        await evaluate("document.querySelector('.language-menu summary').click(); document.querySelector('[data-locale=en]').click()");
        await until("document.documentElement.lang === 'en'");
      }
      const geometry = await evaluate('(' + settingsGeometry.toString() + ')()');
      assert.ok(geometry.aligned && geometry.gap >= 10 && geometry.gap <= 16 && geometry.before <= 20, page + ' ' + width + ' ' + JSON.stringify(geometry));
      if (page === '/pipelines') await screenshot('settings-environments-' + width);
    }
    for (const [page, marker] of [['/nodes','build-01'],['/registries','registry-0'],['/projects/demo','release-0'],['/nodes/local/operations','worker-0'],['/alerts','CPU']]) {
      await navigate(page);
      await until('location.pathname === ' + JSON.stringify(page) + " && document.querySelector('main')?.innerText.includes(" + JSON.stringify(marker) + ')');
      assert.deepEqual(await evaluate('(' + headingAlignment.toString() + ')()'), [], page + ' at ' + width);
    }
    await navigate('/pipelines/environments/demo/environment-1');
    await until("document.querySelector('#environment-binding')?.parentElement.innerText.includes('site-web')");
    const binding = await evaluate("(() => { const panel = document.querySelector('#environment-binding').parentElement; const notice = panel.querySelector('[role=alert]'); const boxes = Array.from(panel.querySelectorAll('dd'), el => el.getBoundingClientRect()); const title = notice.querySelector('strong'); return {count:boxes.length, fits:boxes.every(box => box.right <= innerWidth + 1), text:panel.innerText, titleSeparate: title.getBoundingClientRect().height < notice.getBoundingClientRect().height}; })()");
    assert.equal(binding.count, 5);
    assert.ok(binding.fits && binding.titleSeparate);
    assert.ok(binding.text.includes('registry.example/team-') && binding.text.includes('build-01'));
    await screenshot('deployment-environment-binding-' + width);
    for (const history of [detail + '/deployments', '/nodes/local/compose/fixture-app/deployments']) {
      await navigate(history);
      await until("document.querySelector('main .table-region tbody')?.textContent.includes('release-0')");
      const layout = await evaluate("(() => { const table = document.querySelector('main .table-region'); const header = table.parentElement.querySelector('.section-heading'); const controls = header.querySelector('button').getBoundingClientRect(); const frame = table.getBoundingClientRect(); return {gap:frame.top - controls.bottom, right:Math.abs(frame.right - controls.right), scroll:table.scrollWidth - table.clientWidth}; })()");
      assert.ok(layout.gap >= 10 && layout.right <= 1 && layout.scroll <= 1, 'history refresh spacing at ' + width + ' ' + history + ' ' + JSON.stringify(layout));
    }
    await screenshot('deployment-records-' + width);
    await navigate(detail);
    await until("document.querySelector('#container-panel-summary')?.innerText.includes('0.11%')");
    const shortcuts = await evaluate("Array.from(document.querySelectorAll('section[aria-labelledby^=container-][aria-labelledby$=actions]'), el=>[el.getAttribute('aria-labelledby'), el.querySelectorAll('a, button').length])");
    assert.deepEqual(shortcuts.map(([label]) => label), [
      'container-diagnostics-actions', 'container-runtime-actions', 'container-maintenance-actions', 'container-integration-actions',
    ], 'container actions are organized into named groups at ' + width);
    assert.ok(shortcuts.every(([, count]) => count > 0), 'only available action groups are visible');
    await screenshot('container-summary-' + width);
    await evaluate("document.querySelector('[role=tab]').focus(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
    await until("document.activeElement.id === 'container-tab-envLabels' && document.querySelector('#container-panel-envLabels').innerText.includes('worker-preview.rule')");
    assert.ok(await evaluate('(' + keyValueLayout.toString() + ')()'), 'key/value layout at ' + width);
    assert.ok(await evaluate("Array.from(document.querySelectorAll('main [role=tab]')).every(t => t.getBoundingClientRect().width > 0 && t.getBoundingClientRect().left >= 0 && t.getBoundingClientRect().right <= innerWidth)"), 'all three tab names fit at ' + width);
    await screenshot('container-environment-' + width);
    await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))");
    await until("document.querySelector('[role=tabpanel]:not([hidden])')?.innerText.includes('unless-stopped')");
    await navigate('/nodes/build-01/upgrades');
    await until("document.querySelector('main input[name=version]')");
    assert.equal(await evaluate("document.querySelectorAll('main header button').length"), 1);
    await evaluate("window.fetchOriginal=window.fetch; window.fetch=async (url,opts)=>{if(String(url).includes('/upgrades?'))return Response.json({installation:{seen_ms:Date.now(),version:'0.6.2',install_mode:'external-compose',container_id:'b'.repeat(64),image_digest:'ghcr.io/example/agent@sha256:'+'a'.repeat(64),workflow_url:'https://example.com/deploy'}});return window.fetchOriginal(url,opts)}; document.querySelector('main header button').click()");
    await until("document.querySelector('main section ol')?.children.length === 3 && document.querySelector('main a[href=\"https://example.com/deploy\"]')");
    assert.equal(await evaluate("!!document.querySelector('main input[name=version]')"), false);
    assert.ok(await evaluate("!document.querySelector('main')?.innerText.includes('b'.repeat(64))"));
    await screenshot('agent-upgrade-' + width);
    await evaluate("document.querySelector('main section summary').click()");
    await until("document.querySelector('main')?.innerText.includes('b'.repeat(64))");
    assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"));
  }
  await evaluate("document.querySelector('.language-menu summary').click(); document.querySelector('[data-locale=zh-CN]').click()");
  await until("document.documentElement.lang === 'zh-CN'");
}
