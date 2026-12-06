import { checkInteractionReview, checkProjectWorkflow } from './interaction-review.mjs';
import { checkRouteLayouts } from './route-layout.mjs';
import { checkWorkspaceLayouts } from './workspace-layout.mjs';
import { checkControlAlignment } from './control-alignment.mjs';
import { checkTableLayouts } from './table-layout.mjs';
import { references } from './design-reference.mjs';
import assert from 'node:assert/strict';

export async function checkConsole({ evaluate, until, mouse, touch, screenshot: saveScreenshot, navigate, viewport, escape }) {
  await checkRouteLayouts({evaluate, until, navigate, viewport});
  await checkInteractionReview({evaluate, until, navigate, viewport, escape, screenshot:saveScreenshot});
  await checkProjectWorkflow({evaluate, until, navigate, viewport, screenshot:saveScreenshot});
  await checkWorkspaceLayouts({evaluate, until, navigate, viewport, screenshot:saveScreenshot});
  await checkControlAlignment({evaluate, until, navigate, viewport, touch, screenshot:saveScreenshot});
  await checkTableLayouts({evaluate, until, navigate, viewport, screenshot:saveScreenshot});
  const destinations = new Map(references.map(ref => [ref.solid,ref.key]));
  const links = {};
  async function screenshot(name) {
    await saveScreenshot(name);
    if (!name.includes('-solid-')) return;
    const source = name.split('-solid-')[1];
    const clickTargets = await evaluate('(' + visibleLinks.toString() + ')()');
    links[name] = clickTargets.flatMap(({ path, text, box, action }) => {
      const target = action || destinations.get(path);
      return target && target !== source ? [{ target, text, box }] : [];
    });
  }
  function visibleLinks() {
    const root = document.querySelector('dialog[open]') || document;
    const actions = { '拉取镜像':'pull', '创建网络':'networkcreate', '创建卷':'volumecreate', '新建用户':'usercreate',
      '管理':'manager', '删除容器':'remove' };
    const result = [];
    for (const el of root.querySelectorAll('a[href],button:not(:disabled),.language-menu summary')) {
      const box = el.getBoundingClientRect();
      if (box.width < 6 || box.height < 6 || box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight) continue;
      if (!el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2))) continue;
      const label = el.innerText.trim();
      const text = el.getAttribute('aria-label') || label || el.title;
      if (!text) continue;
      const path = el.tagName === 'A' && el.origin === location.origin ? el.pathname + el.search : '';
      const action = el.matches('.language-menu summary') ? 'language' :
        el.matches('button[lang="en"]') ? 'english' :
        (location.pathname === '/registries' || label !== '管理') && el.tagName === 'BUTTON' ? actions[label] : undefined;
      if (!path && !action) continue;
      result.push({ path, text, action, box:[box.x/innerWidth, box.y/innerHeight, box.width/innerWidth, box.height/innerHeight] });
    }
    return result;
  }
  const target = '2'.padStart(64, '0');
  const scenes = [
    ['original-directory', '/environments', "#node-list a[href*='build-01']"],
    ['solid-directory', '/nodes', "main a[href*='build-01/overview']"],
    ...[
      ['overview', 'overview', '.node-snapshot-summary progress', 'main progress'],
      ['detail', 'containers/' + target, '#container-heading', 'main [role=tab][aria-selected=true]'],
      ['logs', 'containers/' + target + '/logs', '#container-logs-output', 'main pre'],
      ['monitor', 'monitor', '#monitor-charts canvas', 'main figure canvas'],
      ['instance', 'containers/' + target + '/monitor', '#monitor-charts canvas', 'main figure canvas'],
    ].flatMap(([name, tail, original, solid]) => [
      ['original-' + name, '/node/local/' + tail, original], ['solid-' + name, '/nodes/local/' + tail, solid],
    ]),
    ['original-containers', '/node/local/containers', '.container-list tbody tr'],
    ['solid-containers', '/nodes/local/containers', 'main tbody tr'],
  ];
  for (const [name,path] of scenes) if (name.startsWith('solid-')) destinations.set(path,name.slice(6));
  for (const [device, width, height] of [['desktop', 1440, 900], ['mobile', 390, 844]]) {
    await viewport(width, height);
    const baseline = new Map();
    for (const [name, path, selector] of scenes) {
      await navigate(path);
      await until("location.pathname === " + JSON.stringify(path) + " && document.querySelector(" + JSON.stringify(selector) + ")?.getClientRects().length");
      if (name.endsWith('logs')) await until("document.querySelector(" + JSON.stringify(selector) + ").textContent.includes('ready worker-2')");
      if (name.endsWith('overview')) await until("document.querySelector('main').innerText.includes('28.1.0')");
      if (name.endsWith('containers')) await until("document.querySelector(" + JSON.stringify(selector) + ").innerText.includes('worker-')");
      assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), true, name + ' page overflow');
      const frame = await evaluate(`(() => {
        const heading = [...document.querySelectorAll('main h1')].find(el => el.getClientRects().length);
        const box = heading.getBoundingClientRect();
        const shell = document.querySelector('body > header, .site-header, .top').getBoundingClientRect();
        return { x: box.x, y: box.y, header: shell.height };
      })()`);
      const [version, page] = name.split('-');
      if (version === 'original') baseline.set(page, frame);
      else if (page === 'containers' || page === 'directory' || page === 'overview') {
        const old = baseline.get(page);
        assert.ok(Math.abs(frame.x - old.x) <= 12 && Math.abs(frame.y - old.y) <= 12,
          device + ' ' + page + ' title position: ' + JSON.stringify({ old, frame }));
        assert.ok(Math.abs(frame.header - old.header) <= 4, device + ' header height');
      }
      if (page === 'containers') {
        const row = "document.querySelector(" + JSON.stringify(selector) + ")";
        const labels = await evaluate("[..." + row + ".cells[5].querySelectorAll('span,code')].map(el=>el.textContent)");
        assert.deepEqual(labels, ['8000:80','127.0.0.1:8053:53/udp','[::]:8443:443'], name);
        if (device === 'mobile') {
          const details = row + ".querySelector('details')";
          assert.equal(await evaluate(details + ".querySelector('summary').innerText"), '8000:80 +2');
          await evaluate(details + ".querySelector('summary').click()");
          await until(details + ".innerText.includes('8053:53/udp')");
          await evaluate(details + ".querySelector('summary').click()");
        }
      }
      if (page === 'overview') {
        const layout = await evaluate("(() => { const tiles=[...document.querySelectorAll('main [data-resource]')].filter(el=>el.matches('a') && el.getClientRects().length);return tiles.map(el=>el.getBoundingClientRect().width); })()");
        assert.ok(layout.length >= 5 && layout[0] > 1.8 * layout[1], device + ' overview primary tile');
      }
      await screenshot(device + '-' + name);
    }
  }

  const row = "document.querySelector('main tbody tr a')";
  const list = "document.querySelector('main .table-region')";
  await evaluate(list + '.scrollTop = 1800');
  await until(list + '.scrollTop > 500 && scrollY === 0');
  await evaluate("document.querySelector('.menu-toggle').click()");
  await until("document.querySelector('.sidebar.menu-open')");
  assert.ok(await evaluate(`(() => {
    const menu = document.querySelector('.sidebar').getBoundingClientRect();
    return Math.abs(menu.top - document.querySelector('.top').getBoundingClientRect().bottom) < 2 &&
      menu.height > 30 && menu.bottom <= innerHeight + 1;
  })()`), 'menu stays below header in viewport');
  await evaluate("document.querySelector('.menu-toggle').click(); " + list + ".scrollTop = 0");
  await evaluate(`var search = document.querySelector('main input[type=search]'); search.focus();
    search.value = 'worker-3'; search.dispatchEvent(new Event('input', { bubbles: true }));`);
  await until("location.search.includes('worker-3')");
  assert.ok(await evaluate('document.activeElement === search'), 'search retains keyboard focus');
  await evaluate(`var state = document.querySelector('main select'); state.value='running';
    state.dispatchEvent(new Event('change', { bubbles: true }));`);
  await until(row + "?.search.includes('state=running')");
  const filtered = `document.querySelector('main input[type=search]')?.value === 'worker-3' &&
    document.querySelector('main select')?.value === 'running' && document.querySelectorAll('main tbody tr').length === 5`;
  await until(filtered);
  await evaluate(row + '.click()');
  const back = "document.querySelector('main a[href*=\"/containers?\"]')";
  await until(back);
  await until("document.querySelector('main').textContent.includes('local-fixture')");
  await evaluate(back + '.click()');
  await until(filtered);
  await evaluate(row + '.click()');
  await until(back);
  await evaluate('history.back()');
  await until(filtered);
  await evaluate('location.reload()');
  await until(filtered);
  // Hold the optional summary open while the real directory handles a manual refresh.
  await evaluate(`window.mockRegistryReads = 0; const read = window.fetch;
    window.fetch = (url, options) => {
      if (String(url).includes('/api/v1/overview')) return new Promise(() => {});
      if (String(url).includes('/api/v1/agents')) window.mockRegistryReads++;
      return read(url, options);
    };
    document.querySelector('nav a[href="/nodes"]').click();`);
  await until("document.querySelector('main a[href*=\"build-01/overview\"]')");
  const refresh = "[...document.querySelectorAll('main button')].find(b => /刷新|Refresh/i.test(b.getAttribute('aria-label') || b.textContent) && !b.disabled)";
  await until(refresh);
  const reads = await evaluate('window.mockRegistryReads');
  await evaluate(refresh + '.click()');
  await until('window.mockRegistryReads > ' + reads);
  const mismatches = [];
  for (const [device, w, h] of [['desktop',1440,900], ['mobile',390,844]]) {
    await viewport(w,h);
    for (const ref of references) {
      for (const version of ['original','solid']) {
        const path = ref[version];
        await navigate(path);
        try {
          await until("location.pathname === " + JSON.stringify(path.split('?')[0]) +
            " && document.querySelector('main')?.innerText.includes(" + JSON.stringify(ref.text) + ")");
          assert.equal(await evaluate("document.querySelector('main').innerText.includes('unknown fixture')"), false, 'missing mock response');
          assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true, 'horizontal overflow');
        } catch (cause) {
          const reason = device + ' ' + version + ' ' + path + ' · ' + await evaluate("document.querySelector('main')?.innerText.slice(0,450)") + ' (' + cause.message + ')';
          console.error(reason);
          mismatches.push(reason);
        }
        await screenshot(device + '-' + version + '-' + ref.key);
      }
    }
  }
  assert.equal(mismatches.length, 0, mismatches.join('\n'));
  await viewport(1440, 900);
  const has = text => "document.querySelector('main')?.innerText.includes(" + JSON.stringify(text) + ")";
  const button = label => "[...document.querySelectorAll('main button')].find(b => b.innerText.trim() === " + JSON.stringify(label) + ")";
  async function open(path, condition) {
    await navigate(path);
    await until("location.pathname === " + JSON.stringify(path.split('?')[0]) + " && (" + condition + ")");
  }
  const change = (selector, value, event = 'change') => evaluate("(() => {const el=document.querySelector(" + JSON.stringify(selector) +
    ");el.value=" + JSON.stringify(value) + ";el.dispatchEvent(new Event(" + JSON.stringify(event) + ",{bubbles:true}));})()");
  const detail = '/nodes/local/containers/' + target;
  await open(detail, has('32 MiB'));
  await evaluate(button('运行配置') + '.click()');
  await until(has('8002:80/tcp') + ' && ' + has('unless-stopped'));
  await evaluate(button('环境与标签') + '.click()');
  await until(has('local-fixture'));
  await open(detail + '/logs', has('ready worker-2'));
  assert.equal(await evaluate(has('previous worker')), false);
  await change('main select', 'all');
  await until(has('previous worker-2'));
  await change('main input[type=search]', 'ready', 'input');
  await until("document.querySelector('main pre').innerText === 'ready worker-2'");
  await evaluate("document.querySelector('main [role=switch]').click()");
  await change('main select', 'current');
  await until("document.querySelector('main pre').textContent === ''");
  await evaluate(button("刷新日志") + '.click()');
  await until("document.querySelector('main pre').textContent === 'ready worker-2'");
  await open(detail.replace(target, '4'.padStart(64, '0')) + '/logs', has('ready worker-4'));
  assert.equal(await evaluate(has('worker-2')), false);
  await open('/nodes/local/monitor', "document.querySelectorAll('main figure canvas').length === 5");
  async function checkMonitorGrid(count) {
    for (const [width, columns] of [[1920,2],[1280,2],[390,1]]) {
      await viewport(width, 900);
      const positions = await evaluate("Array.from(document.querySelectorAll('main figure'), f => Math.round(f.getBoundingClientRect().top))");
      assert.equal(positions.length, count);
      assert.equal(await evaluate("document.querySelectorAll('main figure button').length"), 0, 'full range after resize');
      if (width === 1920) await saveScreenshot('monitor-' + (count === 5 ? 'node' : 'container') + '-two-columns');
      const expected = columns === 2 ? (count === 5 ? [2,2,1] : [2,2]) : Array(count).fill(1);
      assert.deepEqual([...new Set(positions)].map(y => positions.filter(top => top === y).length), expected, 'monitor rows at ' + width);
      await until("[...document.querySelectorAll('main figure')].every(f => Math.abs(f.querySelector('canvas').getBoundingClientRect().width - f.querySelector('[role=group]').clientWidth) < 2)");
    }
  }
  await checkMonitorGrid(5);
  await viewport(1280,900);
  const firstPlot = "document.querySelector('main figure [role=group]')";
  const firstSample = "document.querySelector('main figure time').textContent";
  const home = firstPlot + ".dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))";
  await evaluate(home);
  const rangeStart = await evaluate(firstSample);
  const {left, top, width, height} = await evaluate("document.querySelector('main figure .u-over').getBoundingClientRect().toJSON()");
  const y = top + height / 2;
  const startX = left + width / 4;
  const endX = left + width * 3 / 4;
  await mouse({type:'mouseMoved', x:startX, y});
  await mouse({type:'mousePressed', x:startX, y, button:'left', buttons:1, clickCount:1});
  await mouse({type:'mouseMoved', x:endX, y, buttons:1});
  await mouse({type:'mouseReleased', x:endX, y, button:'left', clickCount:1});
  await until("document.querySelector('main figure button')");
  await evaluate(home);
  assert.notEqual(await evaluate(firstSample), rangeStart, 'drag narrows the time range');
  await evaluate("document.querySelector('main figure button').click()");
  await until("!document.querySelector('main figure button')");
  await evaluate(home);
  assert.equal(await evaluate(firstSample), rangeStart, 'reset restores the full time range');
  await change('main select', '7d');
  await until("performance.getEntriesByType('resource').some(r=>r.name.includes('range=7d')) && document.querySelectorAll('main figure canvas').length === 5");
  await open(detail + '/monitor', "document.querySelectorAll('main figure canvas').length === 4");
  await checkMonitorGrid(4);
  await viewport(1440, 900);
  for (const [path, prefix] of [['/audit', 'audit-record-'], ['/nodes/local/operations', 'worker-'], [detail + '/deployments', 'release-'], ['/users', 'operator-']]) {
    await open(path, has(prefix + '19'));
    await evaluate(button('下一页') + '.click()');
    await until(has(prefix + '39'));
    await evaluate(button('下一页') + '.click()');
    await until(has(prefix + '46'));
    assert.equal(await evaluate(button('下一页') + '.disabled'), true);
    assert.equal(await evaluate(has(prefix + '39')), false);
    if (path === '/users') {
      await change('main input[type=search]', 'operator-1', 'input');
      await until(has('operator-19') + ' && !' + has('operator-46'));
    } else {
      await evaluate(button('上一页') + '.click()');
      await until(has(prefix + '39'));
      const refresh = "[...document.querySelectorAll('main button')].find(b=>b.textContent.includes('刷新') && b.getClientRects().length)";
      await evaluate(refresh + '.click()');
      await until(has(prefix + '39') + " && !" + button('上一页') + ".disabled");
    }
  }
  for (const [path, prefix] of [['/registries','registry-'], ['/webhooks','hook-worker-'], ['/pipelines?project=demo','environment-'],
    ['/pipelines/tokens','ci-token-'], ['/templates','template-'], ['/projects/demo','release-']]) {
    await open(path, has(prefix + '19'));
    await evaluate(button('下一页') + '.click()');
    await until(has(prefix + '39'));
    await evaluate(button('下一页') + '.click()');
    await until(has(prefix + '46'));
    assert.equal(await evaluate(button('下一页') + '.disabled'), true);
    await evaluate(button('上一页') + '.click()');
    await until(has(prefix + '39'));
  }
  for (const [path, expected] of [['/nodes/local/host','fixture-host'], ['/nodes/local/images','registry.example/workers:1.0'],
    ['/nodes/local/networks','worker-net'], ['/nodes/local/volumes','worker-cache'], ['/nodes/local/compose','fixture-app'],
    ['/account','密码'], ['/projects','项目'], ['/registries','镜像仓库'], ['/webhooks','Webhook'],
    ['/alerts','CPU'], ['/pipelines','流水线'], ['/pipelines/tokens','令牌'], ['/templates','模板']]) {
    await open(path, has(expected));
    assert.equal(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), true, path);
  }
  await open('/nodes/local/networks',has('worker-net'));
  assert.match(await evaluate("document.querySelector('main tbody tr').innerText"), /172\.24\.0\.1/);
  await open('/nodes/local/volumes',has('worker-archive'));
  assert.equal(await evaluate("document.querySelectorAll('main tbody tr')[0].cells[4].textContent"), '5 MiB');
  assert.equal(await evaluate("document.querySelectorAll('main tbody tr')[1].cells[4].textContent"), '—');
  for (const [device, w, h] of [['desktop',1440,900],['mobile',390,844]]) {
    await viewport(w,h);
    const capture = key => screenshot(device + '-solid-' + key);
    await open('/nodes/local/containers',has('worker-7'));
    const rowButton = (verb,name) => "document.querySelector(" + JSON.stringify('button[aria-label="' + verb + ' · ' + name + '"]') + ")";
    const selectRow = name => evaluate("document.querySelector(" + JSON.stringify('input[aria-label="选择容器 ' + name + '"]') + ").click()");
    if (device === 'mobile') {
      await until(rowButton('停止','worker-5'));
      await evaluate(rowButton('操作','worker-5') + '.click()');
      await until(rowButton('操作','worker-5') + ".getAttribute('aria-expanded') === 'true'");
      await until(rowButton('停止','worker-5') + '.getClientRects().length > 0');
      await evaluate(rowButton('停止','worker-5') + '.click()');
      await evaluate(button('确认') + '.click()');
      await until(rowButton('启动','worker-5'));
    }
    await selectRow('worker-5');
    await selectRow('worker-7');
    await evaluate(button('批量启动所选') + '.click()');
    await until("document.querySelector('dialog[open]')?.textContent.includes('worker-7')");
    await capture('batchconfirm');
    await evaluate(button('取消') + '.click()');
    assert.equal(await evaluate('!!' + rowButton('启动','worker-5')),true);
    await evaluate(button('批量启动所选') + '.click()');
    await evaluate(button('确认') + '.click()');
    await until(has('fixture command failed') + ' && ' + rowButton('停止','worker-5'));
    assert.equal(await evaluate("document.querySelectorAll('main [aria-live=polite] a[href*=operations]').length"),2);
    await capture('batchresult');
    await open('/users',has('operator-0'));
    await evaluate("document.querySelector('.language-menu summary').focus();document.activeElement.click()");
    await until("document.querySelector('.language-menu[open] button[lang=en]').getClientRects().length");
    assert.equal(await evaluate("document.querySelector('.language-popover').getBoundingClientRect().right <= innerWidth"),true);
    await capture('language');
    await evaluate("document.querySelector('.language-menu summary').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
    assert.equal(await evaluate("document.activeElement.dataset.locale"),'en');
    await evaluate("document.activeElement.click()");
    await until("document.documentElement.lang === 'en' && !document.querySelector('.language-menu[open]') && document.querySelector('main').innerText.includes('Platform role')");
    await capture('english');
    await evaluate("document.querySelector('.language-menu summary').click();document.querySelector('[data-locale=zh-CN]').click()");
    await until("document.documentElement.lang === 'zh-CN'");
    if (device === 'mobile') {
      await evaluate("document.querySelector('.settings-disclosure').click()");
      await until("document.querySelector('.settings-nav a[href$=audit]').getClientRects().length");
      await capture('settingsmenu');
      await evaluate("document.querySelector('.settings-disclosure').click()");
    }
    const dialog = "document.querySelector('dialog[open]')";
    for (const [key,path,label,ready] of [
      ['pull','/nodes/local/images','拉取镜像','registry.example/workers:1.0'],
      ['volumecreate','/nodes/local/volumes','创建卷','worker-cache'],
      ['networkcreate','/nodes/local/networks','创建网络','worker-net'],
      ['usercreate','/users','新建用户','operator-0'],
      ['manager','/registries','管理','registry-0'],
      ['remove',detail.replace(target,'3'.padStart(64,'0')),'删除容器','worker-3'],
    ]) {
      await open(path, has(ready) + ' && ' + button(label) + ' && !' + button(label) + '.disabled');
      await evaluate(button(label) + '.click()');
      await until(dialog + "?.getClientRects().length");
      await capture(key);
      await evaluate(dialog + '.close()');
    }
    for (const [key, query] of [['initial','setup'],['login','login']]) {
      await navigate('/?auth=' + query);
      await until("location.search === " + JSON.stringify("?auth=" + query) + " && document.querySelector('form.login input[type=password]') && document.querySelectorAll('form.login input[type=password]').length === " + (query === "setup" ? 2 : 1));
      await capture(key);
    }
    await open(detail + '/term', "document.querySelector('main button') && [...document.querySelectorAll('main button')].some(el => el.innerText.includes('重新连接') || el.innerText.includes('重连'))");
    await capture('terminal');
  }
  await open('/nodes/local/containers',has('worker-9'));
  await evaluate('document.querySelector(' + JSON.stringify('button[aria-label="操作 · worker-9"]') + ').click()');
  const removeButton = 'button[aria-label="删除容器 · worker-9"]';
  await until('document.querySelector(' + JSON.stringify(removeButton) + ').getClientRects().length');
  await evaluate('document.querySelector(' + JSON.stringify(removeButton) + ').click()');
  await until("document.querySelector('dialog[open]')?.innerText.includes('worker-cache')");
  await evaluate(button('确认') + '.click()');
  await until('!document.querySelector(' + JSON.stringify(removeButton) + ')');
  return links;
}
