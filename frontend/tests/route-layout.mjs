import assert from 'node:assert/strict';
import { references } from './design-reference.mjs';

const container = '/nodes/local/containers/' + '2'.padStart(64, '0');
const deployment = '/projects/demo/deployments/' + '1'.padStart(32, '0');
const node = '/nodes/local';
const ready = selector => 'document.querySelector(' + JSON.stringify(selector) + ')?.getClientRects().length';
const contains = value => 'document.querySelector("main")?.innerText.includes(' + JSON.stringify(value) + ')';

const scenes = [
  ...references.map(ref => [ref.solid, contains(ref.text)]),
  ['/', ready('li[data-contact]')], ['/nodes', ready('li[data-contact]')],
  [node + '/overview', contains('25.11%')], [node + '/containers', contains('worker-0')],
  [container, ready('#container-panel-summary')], [container + '/logs', contains('ready worker-2')],
  [container + '/term', ready('main canvas, main .xterm')],
  [container + '/monitor', ready('main figure canvas')], [node + '/monitor', ready('main figure canvas')],
  [node + '/compose/fixture-app/deployments', contains('release-0')],
  ['/nodes/build-01/upgrades/1/upgradetest', contains('upgradetest')],
  ['/projects/demo?auth=admin', ready('main select[name=target]')],
  ['/projects/demo?auth=admin&view=members', contains('暂无项目成员')],
  ['/projects/demo?auth=admin&view=audit', contains('登记部署目标')],
  ['/projects/container-only?auth=admin', ready('main a[href="/pipelines/environments/container-only/frontend"]')],
  [deployment + '?auth=admin', contains('sha256:dddd')],
  [deployment + '/logs?auth=admin', contains('fixture deployment logs')],
  [deployment + '/edit?auth=admin', ready('main input[name=image]')],
  [deployment + '/redeploy?auth=admin', ready('main form button[type=submit]')],
  ['/?auth=login', ready('main input[type=password]')], ['/?auth=setup', ready('main input[type=password]')],
];

function inspectPage() {
  const problems = [];
  const main = document.querySelector('main');
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width + 1) problems.push('document scrolls horizontally');
  if (main.innerText.includes('unknown fixture')) problems.push('missing fixture');
  const clipped = [];
  for (const control of main.querySelectorAll('input:not([type=hidden]), select, button, textarea, a[href], summary')) {
    const box = control.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(control).visibility === 'hidden') continue;
    if (control.closest('.table-region, pre, .xterm') ||
      (control.parentElement.scrollWidth > control.parentElement.clientWidth + 1 &&
        ['auto', 'scroll'].includes(getComputedStyle(control.parentElement).overflowX))) continue;
    if (box.left < -1 || box.right > width + 1) clipped.push(control.ariaLabel || control.name || control.innerText);
  }
  if (clipped.length) problems.push('out-of-bounds controls: ' + clipped.slice(0, 6).join(', '));
  return problems;
}

export async function checkRouteLayouts({evaluate, until, navigate, viewport}) {
  const issues = [];
  for (const width of [1440, 390, 320]) {
    await viewport(width, 900);
    for (const [path, condition] of scenes) {
      await navigate(path);
      try {
        await until('location.pathname === ' + JSON.stringify(path.split('?')[0]) + ' && (' + condition + ')');
        const fault = await evaluate('(' + inspectPage.toString() + ')()');
        if (fault.length) issues.push({width, path, fault});
      } catch (error) {
        issues.push({width, path, fault: await evaluate("document.querySelector('main')?.innerText.slice(0,240)") || error.message});
      }
    }
  }
  assert.deepEqual(issues, [], 'all Solid route layouts');
  console.log('Verified ' + scenes.length + ' Solid route and authentication scenarios at 3 viewport widths.');
}
