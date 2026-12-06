import assert from 'node:assert/strict';

const instance = '2'.padStart(64, '0');
const root = '/nodes/local/';
const routes = [
  [root + 'images', 'python-platform-server', [1,3,4,5]],
  [root + 'volumes', 'worker-cache', [4,5,6]],
  [root + 'networks', 'worker-net', [2,5]],
  [root + 'compose', 'fixture-app', [1]],
  [root + 'compose/fixture-app', 'worker-70', [1]],
  [root + 'images/' + encodeURIComponent('sha256:' + 'a'.repeat(64)), 'worker-0', [1]],
  [root + 'networks/' + 'b'.repeat(64), 'worker-0', [1]],
  [root + 'volumes/worker-cache', 'worker-0', [1]],
  [root + 'containers', 'worker-2', [2,6,7,8]],
  [root + 'containers/' + instance + '/deployments', 'release-0', [2,4]],
  [root + 'operations', 'worker-0', [1,3]],
  ['/projects/demo', 'release-0', []],
  ['/registries', 'registry-1', [2]],
  ['/templates', 'template-1', []],
  ['/webhooks', 'hook-worker-1', []],
  ['/users', 'operator-1', [1,2]],
  ['/audit', 'audit-record-1', [0]],
  ['/pipelines', 'demo', [1]],
  ['/pipelines?project=demo', 'environment-1', [1,3]],
  ['/pipelines/tokens', 'ci-token-1', [1,3]],
  ['/pipelines/tokens', 'ci-token-1', [1], 'node-grants'],
];

const paginated = new Set([
  root + 'containers/' + instance + '/deployments', root + 'operations', '/projects/demo', '/registries',
  '/templates', '/webhooks', '/users', '/audit', '/pipelines?project=demo', '/pipelines/tokens',
]);

function inspectPagination() {
  const region = document.querySelector('main .table-region');
  const footer = region.parentElement.querySelector('.pagination');
  if (!footer) return {sameEdge: false, aligned: false};
  const controls = [...footer.children].map(el => el.getBoundingClientRect());
  const center = box => (box.top + box.bottom) / 2;
  return {
    sameEdge: Math.abs(region.getBoundingClientRect().right - controls.at(-1).right) <= 1 &&
      controls[0].left >= region.getBoundingClientRect().left - 1,
    aligned: controls.every(box => Math.abs(center(box) - center(controls[0])) <= 1),
  };
}

// Count actual painted text lines. Hidden mobile columns have no client rects.
function inspectTable(columns, index, checkPorts) {
  const table = document.querySelectorAll('main .table-region table')[index];
  function lines(element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const centers = [];
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(walker.currentNode);
      for (const rect of range.getClientRects()) {
        if (rect.width && rect.height) centers.push(Math.round(rect.top + rect.height / 2));
      }
    }
    return new Set(centers).size;
  }
  const problems = [];
  for (const row of [...table.tBodies[0].rows].slice(0,20)) {
    for (const index of columns) {
      const cell = row.cells[index];
      if (cell && lines(cell) > 1) problems.push('wrapped column ' + (index+1) + ': ' + cell.textContent.slice(0,65));
    }
    if (checkPorts) {
      const name = row.cells[1].querySelector('a');
      if (name?.textContent === 'worker-10' && lines(name) !== 1) problems.push('wrapped short container name');
      const cell = row.cells[5];
      for (const port of cell.querySelectorAll('code')) {
        const range = document.createRange();
        range.selectNodeContents(port);
        const text = range.getBoundingClientRect();
        if (lines(port) !== 1 || text.right > cell.getBoundingClientRect().right + 1) {
          problems.push('port mapping does not fit on one line: ' + port.textContent);
        }
      }
    }
    for (const button of row.querySelectorAll('button')) {
      if (button.textContent.trim() && lines(button) > 1) problems.push('wrapped button: ' + button.textContent);
      const cell = button.closest('td');
      const box = button.getBoundingClientRect();
      if (box.width && box.right > cell.getBoundingClientRect().right + 1) problems.push('button outside cell');
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) problems.push('page scrolls horizontally');
  return {problems:[...new Set(problems)], widths:[...table.rows[0].cells].map(cell => Math.round(cell.getBoundingClientRect().width))};
}

function inspectSharedResourceFrame() {
  const region = document.querySelector('main .settings-table');
  const tools = region.previousElementSibling;
  const search = tools.querySelector('input[type=search]');
  const actions = tools.querySelector('.settings-list-actions');
  const wrapper = region.closest('.workspace-content');
  const searchBox = search.getBoundingClientRect();
  const actionBox = actions.getBoundingClientRect();
  return {
    controlsVisible: region.scrollWidth <= region.clientWidth + 1,
    toolbarAligned: Math.abs(tools.getBoundingClientRect().right - region.getBoundingClientRect().right) <= 1 &&
      (innerWidth <= 640 || Math.abs(searchBox.top - actionBox.top) <= 1),
    tableRounded: parseFloat(getComputedStyle(region).borderBottomLeftRadius) > 0 &&
      parseFloat(getComputedStyle(region).borderBottomWidth) > 0,
    frameRounded: parseFloat(getComputedStyle(wrapper).borderBottomLeftRadius) > 0 &&
      getComputedStyle([...wrapper.children].filter(el => el.classList.contains('panel')).at(-1)).backgroundColor === 'rgba(0, 0, 0, 0)',
  };
}

export async function checkTableLayouts({evaluate, until, navigate, viewport, screenshot}) {
  for (const language of ['zh-CN','en']) {
    await navigate(root + 'images');
    await until("document.querySelector('.language-menu summary')");
    if (await evaluate('document.documentElement.lang') !== language) {
      await evaluate("document.querySelector('.language-menu summary').click()");
      await evaluate('document.querySelector(' + JSON.stringify('[data-locale="' + language + '"]') + ').click()');
      await until('document.documentElement.lang === ' + JSON.stringify(language));
    }
    for (const [path,marker,columns, panel] of routes) {
      await navigate(path);
      await until('location.pathname + location.search === ' + JSON.stringify(path) +
        " && document.querySelector('main .table-region tbody')?.textContent.includes(" + JSON.stringify(marker) + ')');
      if (panel === 'node-grants') {
        await evaluate("document.querySelector('main .table-region tbody tr td:last-child button:nth-of-type(2)').click()");
        await until("document.querySelectorAll('main .table-region table')[1]?.tBodies[0].rows[0]?.querySelector('button')");
      }
      const viewports = [[1920,954],[1280,800],[900,900],[390,844],[320,720]];
      if (path === root + 'containers' || path === root + 'images') viewports.unshift([2560, 1080]);
      for (const [width,height] of viewports) {
        await viewport(width,height);
        const checkPorts = path === root + 'containers' && width > 760;
        const result = await evaluate('(' + inspectTable.toString() + ')(' + JSON.stringify(columns) + ',' + (panel ? 1 : 0) + ',' + checkPorts + ')');
        if (!panel && width >= 1280) {
          const edges = await evaluate("(() => { const main = document.querySelector('main'); const workspace = main.querySelector('.workspace-content'); const region = workspace.querySelector('.table-region'); return {workspaceRight:workspace.getBoundingClientRect().right, mainRight:main.getBoundingClientRect().right - parseFloat(getComputedStyle(main).paddingRight), container:region.getBoundingClientRect().right, table:region.querySelector('table').getBoundingClientRect().right, scrollbar:region.offsetWidth-region.clientWidth}; })()");
          assert.ok(Math.abs(edges.workspaceRight - edges.mainRight) <= 2 &&
            Math.abs(edges.container - edges.table) <= edges.scrollbar + 2,
            'workspace and list should fill their available width at ' + width + ' ' + path + ' ' + JSON.stringify(edges));
        }
        if (paginated.has(path) && !panel) {
          const footer = await evaluate('(' + inspectPagination.toString() + ')()');
          assert.deepEqual(footer, {sameEdge:true, aligned:true}, 'pagination alignment at ' + width + ' ' + path);
        }
        if (!panel && ['/audit', '/users', '/webhooks', '/registries', '/templates', '/pipelines', '/pipelines?project=demo', root + 'operations', '/projects/demo'].includes(path)) {
          const gap = await evaluate("(() => { const region = document.querySelector('main .table-region'); return region.getBoundingClientRect().top - region.previousElementSibling.getBoundingClientRect().bottom; })()");
          assert.ok(gap >= 10, 'toolbar clearance at ' + language + ' ' + width + ' ' + path + ': ' + gap);
        }
        if (path === '/registries' || path === '/templates') {
          assert.deepEqual(await evaluate('(' + inspectSharedResourceFrame.toString() + ')()'), {
            controlsVisible: true, toolbarAligned: true, tableRounded: true, frameRounded: true,
          }, 'shared resource table and outer frame alignment at ' + language + ' ' + width + ' ' + path);
          if (language === 'zh-CN' && (width === 1920 || width === 390)) {
            await screenshot('shared-resources-' + path.slice(1) + '-' + width);
          }
        }
        if (path === root + 'containers') {
          const expected = language === 'en'
            ? ['Healthy','Stopped','Unhealthy','Checking','Running']
            : ['健康','已停止','不健康','检查中','运行中'];
          const labels = await evaluate("Object.fromEntries([...document.querySelector('main table').tBodies[0].rows].map(row => [row.cells[1].querySelector('a').textContent, row.cells[2].textContent.trim()]))");
          assert.deepEqual([0,1,2,4,6].map(i => labels['worker-' + i]), expected);
          if (width <= 390) {
            const menu = "document.querySelector('main tbody button[aria-controls]')";
            await evaluate(menu + '.click()');
            const actions = await evaluate("Array.from(document.getElementById(" + menu + ".getAttribute('aria-controls')).querySelectorAll('button,a'), el => { const b=el.getBoundingClientRect(); const cell=el.closest('td').getBoundingClientRect(); return b.width>0 && b.left>=cell.left && b.right<=cell.right+1; })");
            assert.ok(actions.length > 0 && actions.every(Boolean), 'expanded row actions should fit their cell');
            await evaluate(menu + '.click()');
          }
          if (language === 'zh-CN' && (width === 1920 || width === 390)) await screenshot('tables-status-' + width);
          if (checkPorts) {
            const valueWidths = await evaluate("Array.from(document.querySelectorAll('main tbody tr:first-child .table-value'), value => Math.round(value.getBoundingClientRect().width))");
            assert.ok(valueWidths[0] <= 196 && valueWidths[1] <= 420 && valueWidths[2] <= 196,
              'container name, image or Compose text exceeded its width cap: ' + valueWidths);
            assert.ok(await evaluate("Array.from(document.querySelectorAll('main tbody tr')).some(row => row.cells[1].querySelector('a')?.textContent === 'worker-10' && Array.from(row.cells[5].querySelectorAll('code'), el => el.textContent).join(' ') === '443:443 80:80')"), 'the dual-port fixture renders both mappings');
          }
        }
        if (width <= 390 && path === root + 'images') {
          const positions = await evaluate("Array.from(document.querySelector('main input[type=search]').closest('label').parentElement.querySelectorAll('button:not(dialog button)'), b => Math.round(b.getBoundingClientRect().top)).filter(y => y > 0)");
          assert.equal(new Set(positions).size, 1, 'image pull and import should share a toolbar row');
        }
        if (path === root + 'images') {
          if (width === 1920 || width === 390) await screenshot('tables-' + language + '-' + width + '-images');
          if (width !== 900) {
            assert.ok(await evaluate("document.querySelector('main .table-region').scrollWidth <= document.querySelector('main .table-region').clientWidth + 1"), 'image list needs horizontal scrolling at ' + width);
          }
          if (width <= 390) {
            assert.deepEqual(result.widths.map(value => value > 0), [true,false,false,false,true,false,true]);
            assert.ok(await evaluate("document.querySelector('main tbody tr td:first-child small').offsetHeight > 0"));
          }
          if (width >= 1280) {
            const valueWidths = await evaluate("['main tbody td:first-child .table-value', 'main tbody td:nth-child(3) code[title]'].map(selector => Math.round(document.querySelector(selector).getBoundingClientRect().width))");
            assert.ok(valueWidths.length === 2 && valueWidths[0] <= 420 && valueWidths[1] <= 280, 'image name or digest text exceeded its width cap: ' + valueWidths);
            const total = result.widths.reduce((a,b)=>a+b,0);
            assert.ok(result.widths[2] < total * 0.36, 'digest dominates the image list: ' + result.widths);
            assert.ok(result.widths[0] >= total * 0.23, 'image name too narrow: ' + result.widths);
            const preview = await evaluate("(() => { const code=[...document.querySelectorAll('main table code[title]')].find(el=>el.title.includes('@sha256:')); const css=getComputedStyle(code); return { text:code.title, twoLines:code.offsetHeight <= parseFloat(css.lineHeight) * 2 + 1, clipped: code.scrollHeight > code.clientHeight, disclosure: !!code.closest('details') }; })()");
            assert.ok(preview.text.includes('mirror.example.com/platform/server@sha256:'));
            assert.ok(preview.twoLines && preview.clipped && !preview.disclosure, 'image references display directly, capped at two lines with full text on hover');
          }
        }
        assert.deepEqual(result.problems,[],language + ' ' + width + ' ' + path + ' ' + result.widths);
      }
      if (path === root + 'containers') {
        const filter = "document.querySelector('main select')";
        await until(filter + ".querySelector('option[value=unhealthy]')");
        await evaluate(filter + ".value='unhealthy'; " + filter + ".dispatchEvent(new Event('change',{bubbles:true}))");
        await until("location.search.includes('state=unhealthy') && document.querySelectorAll('main table tbody tr').length === 1");
        assert.equal(await evaluate("document.querySelector('main tbody tr a').textContent"), 'worker-2');
        await evaluate("document.querySelector('main tbody tr a').click()");
        await until("location.search.includes('state=unhealthy') && document.querySelector('main header [data-status=unhealthy]')");
        await evaluate("document.querySelector('main header a[href*=\"/containers?\"]').click()");
        await until(filter + "?.value==='unhealthy' && document.querySelectorAll('main tbody tr').length === 1");
        await navigate(root + 'containers/' + instance);
        await until("document.querySelector('main header [data-status=unhealthy]')");
        assert.equal(await evaluate("document.querySelector('main header [data-status]').textContent"), language === 'en' ? 'Unhealthy' : '不健康');
      }
      if (path === root + 'images') {
        await evaluate("const input = document.querySelector('main input[type=search]'); input.value = 'mirror.example.com/platform/server@sha256:'; input.dispatchEvent(new Event('input', {bubbles:true}))");
        await until("document.querySelectorAll('main table tbody tr').length === 1 && document.querySelector('main table tbody tr a')?.textContent.includes('python-platform-server')");
        await evaluate("document.querySelector('main table tbody tr a').click()");
        await until("document.querySelector('main dl')?.textContent.includes('mirror.example.com/platform/server@sha256:')");
        assert.ok(await evaluate("document.querySelector('main dl').textContent.includes('sha256:' + '99c46'.repeat(12) + '1234')"));
        assert.ok(await evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), 'full digest overflows mobile detail');
      }
    }
  }
  console.log('Verified ' + routes.length + ' table views in 2 languages from 320px to 2560px.');
  await evaluate("document.querySelector('.language-menu summary').click();document.querySelector('[data-locale=zh-CN]').click()");
  await until("document.documentElement.lang === 'zh-CN'");
}
