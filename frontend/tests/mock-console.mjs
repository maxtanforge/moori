import { references, primaryScreens, interactionScreens } from './design-reference.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const web = join(root, 'internal/control/web');
const legacy = join(web, 'testdata/legacy');
const bundle = join(web, 'dist/bundle');
const browser = process.env.MOORI_BROWSER_BIN || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
if (!browser) throw new Error('Set MOORI_BROWSER_BIN to a Chromium executable.');

const agents = [{ id: 'build-01', display_name: 'build-01', generation: 1, version: '0.6.1' }];
const health = ['local', 'build-01'].map(agent => ({
  agent, generation: 1, contact: 'online', metrics: 'current', last_contact: '2026-01-12T08:00:00Z',
  sample: { memory_bytes: 8589934592, memory_available_bytes: 4294967296 },
}));
const sampleHealth = { 0: 'healthy', 1: 'unhealthy', 2: 'unhealthy', 4: 'starting', 6: 'none' };
const containers = Array.from({ length: 80 }, (_, i) => ({
  id: i.toString(16).padStart(12, '0'), full_id: i.toString(16).padStart(64, '0'), name: 'worker-' + i,
  compose_project: i > 69 ? 'fixture-app' : undefined, compose_service: i > 69 ? 'worker' : undefined,
  state: i % 2 ? 'exited' : 'running', health: sampleHealth[i],
  image: i === 10 ? 'registry.cn-hangzhou.example.com/platform/reverse-proxy@sha256:' + 'a'.repeat(64) : 'registry.example/workers:1.0', image_id: 'sha256:' + 'a'.repeat(64), created: 1768204800,
  ports: i === 0 ? [
    { ip: '::', private: 80, public: 8000, protocol: 'tcp' }, { ip: '0.0.0.0', private: 80, public: 8000, protocol: 'tcp' },
    { ip: '127.0.0.1', private: 53, public: 8053, protocol: 'udp' }, { private: 9000, protocol: 'tcp' },
    { ip: '::', private: 443, public: 8443, protocol: 'tcp' },
  ] : i === 10 ? [
    { private: 443, public: 443, protocol: 'tcp' }, { private: 80, public: 80, protocol: 'tcp' },
  ] : [{ private: 80, public: 8000 + i, protocol: 'tcp' }], restart_policy: 'unless-stopped', networks: ['worker-net'], mounts: [{ name: 'worker-cache', destination: '/cache', type: 'volume' }],
  stats: { cpu_percent: i === 2 ? 0.10861631016042782 : 1.5, memory_bytes: 33554432, memory_limit_bytes: 268435456, pids: 7, rx_bytes: 2048, tx_bytes: 1024 },
}));
const instant = '2026-01-12T08:00:00Z';
const records = Array.from({ length: 47 }, (_, i) => ({
  id: (i + 1).toString(16).padStart(32, '0'), target: 'worker-' + i, username: 'operator-' + i,
  action: 'container.restart', state: 'succeeded', actor: 'operator-' + i, created_at: instant,
  release: 'release-' + i, subject: 'worker-' + i, detail: 'audit-record-' + i, source: 'manual', kind: 'container', image: 'release-' + i,
}));
const projectDeployment = {
  ...records[0], target: 'production', digest: 'sha256:' + 'd'.repeat(64),
  snapshot: {
    target: 'production',
    compose: {
      services: {
        web: { image: 'registry.example/web:1.0', ports: [{ target: 80, published: '8080', protocol: 'tcp' }],
          networks: { frontend: { aliases: ['gateway'] } } },
        worker: { image: 'registry.example/workers:1.0' },
      },
      networks: { frontend: {} },
    },
  },
};
function history(params) {
  const seconds = { '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800 }[params.get('range')] || 3600;
  const end = Date.parse(instant), start = end - seconds * 1000;
  const container = params.has('container');
  return { generation: 1, from: new Date(start).toISOString(), until: instant, step_seconds: seconds / 10,
    points: Array.from({ length: 11 }, (_, i) => ({ at: new Date(start + i * seconds * 100).toISOString(),
      cpu_percent: (container ? 5 : 25) + i, memory_bytes: 1048576 * (3 + i), memory_limit_bytes: 67108864,
      ...(container ? {} : { disk_used_bytes: 1073741824, disk_total_bytes: 4294967296 }),
      rx_bytes_sec: 0.5, tx_bytes_sec: 2000, read_bytes_sec: 8192, write_bytes_sec: 4096 })),
    events: [{ at: instant, kind: 'container_restart', label: 'worker-2' }] };
}
function logText(container, all) {
  const lines = container.name === 'worker-2'
    ? Array.from({length: 64}, (_, index) => '[' + index + '] ' + 'long-log-field-'.repeat(30)).join('\n') + '\n'
    : '';
  return (all ? 'previous ' + container.name + '\n' : '') + 'started ' + container.name + '\n' + lines + 'ready ' + container.name + '\n';
}
const imageRepository = 'registry.cn-hangzhou.example.com/platform/production/python-platform-server';
const taggedImage = imageRepository + ':release-2026.12.5';
const digest = 'sha256:' + 'bcdef0123456789a'.repeat(4);
const endpoints = {
  '/api/v1/monitor/nodes/local/alerts': { generation: 1, items: [{ id: 1, at: instant, state: 'recovered', code: 'cpu_high' }] },
  '/api/v1/registries': { items: [], credentials_available: true }, '/api/v1/container-webhooks': { items: [] },
  '/api/v1/alert-settings': { enabled: true, cpu_percent: 90, memory_percent: 90, sustained_seconds: 60 },
  '/api/v1/alert-targets': { items: [] }, '/api/v1/ci/targets': { items: [] }, '/api/v1/ci/tokens': { items: [] },
  '/api/v1/compose-templates': { items: [] },
  '/api/v1/auth/setup': { required: false },
  '/api/v1/auth/me': { username: 'admin', platform_admin: true, local_execution: true, server_version: '0.6.1' },
  '/api/v1/projects': { items: [{ id: 'demo', role: 'viewer' }] }, '/api/v1/agents': { items: agents },
  '/api/v1/monitor/nodes': { items: health },
  '/api/v1/projects/demo/targets': { items:[{id:'production',state:'compose'}] },
  '/api/v1/projects/demo/targets/production/node': {agent:'local',generation:1},
  '/api/v1/ci/targets/environment-0/tokens': { items:[] },
  '/api/v1/overview': { enabled: true, nodes: { total: 2, online: 2, offline: 0 },
    deployments: { active: 0, succeeded_window: 2, failed_window: 0 }, alerts: { active: 0, fired_window: 0 } },
  '/api/v1/nodes/local/resources': { generation: 1, stale: false, contact: 'online', management_available: true,
    overview: { available: true, containers, host: { hostname: 'fixture-host', os: 'Linux', cpu_count: 4, cpu_percent: 25.10861631016042,
        memory_total_bytes: 8589934592, memory_available_bytes: 4294967296, interfaces: [{ name: 'eth0', rx_bytes: 1024, tx_bytes: 2048 }] },
      engine: { version: '28.1.0' }, images: [{ id: 'a'.repeat(12), full_id: 'sha256:' + 'a'.repeat(64), tags: ['registry.example/workers:1.0'], size: 1048576, created: 1768204800, container_count: 80 },
        { id: 'sha256:99c46', full_id: 'sha256:' + '99c46'.repeat(12) + '1234', tags: [taggedImage],
          digests: [imageRepository + '@' + digest, 'mirror.example.com/platform/server@' + digest],
          size: 1503238554, created: 1768204800, container_count: 0 }],
      networks: [{ id: 'b'.repeat(64), name: 'worker-net', scope: 'local', driver: 'bridge', subnets: ['172.24.0.0/16'], gateways: ['172.24.0.1'], internal: false }], volumes: [{ name: 'worker-cache', driver: 'local', scope: 'local', ref_count: 80, known: true, size: 5242880, mountpoint: '/var/lib/docker/volumes/worker-cache/_data' }, { name: 'worker-archive', driver: 'local', known: false, size: 0, ref_count: 0 }],
      compose_projects: [{ name: 'fixture-app', services: ['worker'] }], image_count: 2, volume_count: 2, network_count: 1,
      container_count: containers.length, running_count: 40 } },
};
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.ico': 'image/x-icon' };
const server = createServer(async (req, res) => {
  const { pathname: path, searchParams: params } = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && path === '/api/v1/nodes/local/operations') {
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) { res.writeHead(413).end(); return; }
      }
      const command = JSON.parse(body);
      const container = containers.find(item => item.full_id === command.target);
      const overview = endpoints['/api/v1/nodes/local/resources'].overview;
      const read = {
        'image.pull': {},
        'network.inspect': { network: { ...overview.networks[0], references: containers.map(c => ({id:c.full_id, name:c.name, state:c.state})) } },
        'volume.inspect': { volume: { ...overview.volumes[0], references: containers.map(c => ({id:c.full_id, name:c.name, state:c.state})) } },
        'compose.source-read': { compose_source: { revision: 'fixture', files: [{ path: 'compose.yaml', content: 'services:\n  worker:\n    image: registry.example/workers:1.0\n' }] } },
      };
      if (read[command.action] && command.generation === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: '1'.repeat(32), state: 'succeeded', result: read[command.action] }));
        return;
      }
      if (container && command.generation === 1 && ['container.start','container.stop','container.remove'].includes(command.action)) {
        const failed = container.name === 'worker-7' && command.action === 'container.start';
        if (!failed && command.action === 'container.remove') containers.splice(containers.indexOf(container),1);
        else if (!failed) container.state = command.action === 'container.start' ? 'running' : 'exited';
        const at = new Date().toISOString();
        res.writeHead(200, { 'Content-Type':'application/json' }).end(JSON.stringify({ id: container.full_id.slice(-32),
          state: failed ? 'failed' : 'succeeded', error: failed ? 'fixture command failed' : undefined,
          result: { container: {...container, state_observed_at:at}, resource_observed_at:at } }));
        return;
      }
      if (!container || command.generation !== 1 || !['container.inspect', 'container.edit-config', 'container.logs'].includes(command.action)) {
        res.writeHead(400).end(); return;
      }
      const result = command.action === 'container.logs' ? { log: logText(container, command.all_log_runs) } : command.action === 'container.inspect' ? { container } :
        { edit_config: { environment: { WORKER_POOL: 'local-fixture', WORKER_CHROME_PATH: '/usr/local/lib/workers/bin/browser', WORKER_SECRET: null },
          labels: { 'traefik.http.routers.worker-preview.rule': 'Host("worker.example.test") && PathPrefix("/assets/")', 'org.opencontainers.image.revision': 'a'.repeat(64) } } };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        id: '1'.repeat(32), state: 'succeeded', result,
      }));
    } catch { res.writeHead(400).end(); }
    return;
  }
  if (req.method !== 'GET') { res.writeHead(405).end(); return; }
  if (path.startsWith('/api/')) {
    const stream = path.match(/^\/api\/v1\/nodes\/local\/containers\/([a-f0-9]{64})\/log-stream$/);
    if (stream) {
      const container = containers.find(item => item.full_id === stream[1]);
      if (!container || params.get('generation') !== '1') { res.writeHead(400).end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write(logText(container, params.get('all_log_runs') === 'true'));
      return;
    }
    let body = endpoints[path];
    if (path === '/api/v1/nodes/build-01/resources') body = { ...endpoints['/api/v1/nodes/local/resources'],
      capabilities: ['agent.identity/1','agent.upgrade.docker/1'], version: '0.6.1', display_name: 'build-01' };
    if (path === '/api/v1/nodes/build-01/upgrades') body = { installation: { seen_ms: Date.now(), container_id: containers[2].full_id,
      install_mode: 'docker', version: '0.6.1', image_digest: 'sha256:' + 'a'.repeat(64) } };
    const auth = /(?:^|; )mock-auth=(setup|login|admin)(?:;|$)/.exec(req.headers.cookie || '')?.[1];
    if (auth === 'admin' && path === '/api/v1/projects') body = { items: [
      { id: 'demo', role: 'platform_admin' }, { id: 'container-only', role: 'platform_admin' },
    ] };
    if (path === '/api/v1/projects/container-only/targets') body = { items: [{ id: 'frontend', state: 'container' }] };
    if (path === '/api/v1/projects/container-only/deployments') body = { items: [] };
    if (path === '/api/v1/projects/demo/audit') body = { items: [
      { id: 1, action: 'target.registered', actor: 'local', subject: 'production', detail: '', created_at: instant },
    ] };
    if (path === '/api/v1/projects/demo/members' || path === '/api/v1/projects/demo/targets/production/releases') body = { items: [] };
    const projectRecord = '/api/v1/projects/demo/deployments/' + projectDeployment.id;
    if (path === projectRecord) body = projectDeployment;
    if (path === projectRecord + '/logs') body = { text: 'fixture deployment logs\n' + ('long-deployment-line-'.repeat(24) + '\n').repeat(60) };
    if (path === '/api/v1/projects/demo/targets/production/health') body = { status: 'healthy' };
    if (path === '/api/v1/nodes/build-01/upgrades' && params.get('id') === 'upgradetest') body = {
      ...body, task: { id: 'upgradetest', source_version: '0.6.1', target_version: '0.6.2', target_image: 'ghcr.io/example/agent@' + digest,
        state: 'rolled_back', updated_ms: Date.parse(instant), history: [{ state: 'rolled_back', at_ms: Date.parse(instant) }] },
    };
    if ((auth === 'setup' || auth === 'login') && path === '/api/v1/auth/me') { res.writeHead(401, { 'Content-Type': 'application/json' }).end('{}'); return; }
    if (auth && path === '/api/v1/auth/setup') body = { required: auth === 'setup' };
    const catalogs = {
      '/api/v1/registries': i => ({ id: 'reg-' + i, name: 'registry-' + i, host: 'reg' + i + '.example', enabled: true }),
      '/api/v1/container-webhooks': i => ({ id: 'hook-' + i, node: 'local', generation: 1, container: 'hook-worker-' + i, repository: i === 1 ? imageRepository : 'registry.example/workers' }),
      '/api/v1/ci/targets': i => ({ instance_id: records[i].id, project: 'demo', target: 'environment-' + i, node: 'local', generation: 1,
        ...(i === 1 ? { kind: 'container', container: 'site-web', repository: 'registry.example/' + 'team-'.repeat(18) + 'site-web',
          assignment_mismatch: true, assigned_node: 'build-01', assigned_generation: 4 } : { kind: 'compose' }) }),
      '/api/v1/ci/tokens': i => ({ id: 'ci-token-' + i, expires_at: '2030-01-01T00:00:00Z', grants: [], node_grants: [] }),
    };
    if (catalogs[path]) {
      const offset = Number(params.get('after')) || 0, next = offset + 20;
      body = { credentials_available: true, items: records.slice(offset, next).map((_, i) => catalogs[path](offset + i)),
        next: next < records.length ? String(next) : undefined };
    }
    if (path === '/api/v1/compose-templates') body = { items: records.map((item, i) => ({
      id: item.id, name: 'template-' + i, description: 'worker', versions: [{version: 1, digest: 'sha256:' + 'c'.repeat(64), createdAt: instant, parameters: {} }],
    })) };
    if (path === '/api/v1/monitor/nodes/local/history') body = history(params);
    if (['/api/v1/audit', '/api/v1/users', '/api/v1/nodes/local/operations', '/api/v1/nodes/local/container-deployment-runs/worker-2', '/api/v1/nodes/local/compose-projects/fixture-app/runs', '/api/v1/projects/demo/deployments', '/api/v1/ci/targets/environment-0/runs'].includes(path)) {
      const offset = Number(params.get(path.endsWith('/audit') ? 'before' : 'after')) || 0;
      const next = offset + 20;
      body = { items: records.slice(offset, next), next: next < records.length ? (path.endsWith('/audit') ? next : String(next)) : undefined, total_pages: 3 };
      if (params.has('id')) body = records.filter(row => row.id === params.get('id'));
    }
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(body || { error: 'unknown fixture' }));
    return;
  }
  let file;
  if (path === '/favicon.ico') file = join(web, 'favicon.ico');
  else if (params.has('reference') || path === '/console' || path.startsWith('/settings/') || path === '/environments' || path.startsWith('/node/')) file = join(legacy, 'index.html');
  else if (path === '/' || /^\/(nodes|audit|users|webhooks|registries|pipelines|alerts|account|templates|projects)(\/|$)/.test(path)) file = join(bundle, 'index.html');
  else {
    const current = path.startsWith('/console-assets/');
    const base = current ? bundle : legacy;
    file = resolve(base, '.' + (current ? path.slice('/console-assets'.length) : path));
    if (!file.startsWith(resolve(base) + sep)) { res.writeHead(404).end(); return; }
  }
  try {
    const body = await readFile(file);
    if (extname(file) === '.html') res.setHeader('Set-Cookie', 'mock-auth=' + (['setup','login','admin'].includes(params.get('auth')) ? params.get('auth') : '') + '; Path=/; SameSite=Strict');
    res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const profile = await mkdtemp(join(tmpdir(), 'moori-mock-'));
  const output = resolve(process.env.MOORI_SCREENSHOTS || join(root, 'bin/ui-comparison'));
  const child = spawn(process.execPath, [join(web, 'testdata/browser-smoke.mjs'),
    'http://127.0.0.1:' + server.address().port, browser, profile, 'mock-console'],
    { stdio: 'inherit', windowsHide: true, env: { ...process.env, MOORI_SCREENSHOTS: output } });
  const [code] = await once(child, 'exit');
  if (code !== 0) throw new Error('Browser test failed');
  const screens = [...primaryScreens.map(([key,title]) => ({key,title,paired:true})),
    ...references.map(({key,title}) => ({key,title,paired:true})), ...interactionScreens.map(([key,title]) => ({key,title,paired:false}))];
  for (const screen of screens) {
    for (const device of screen.key === 'settingsmenu' ? ['mobile'] : ['desktop', 'mobile']) {
      for (const version of screen.paired ? ['original','solid'] : ['solid']) {
        const name = [device, version, screen.key].join('-') + '.png';
        const png = await readFile(join(output, name));
        const [width,height] = device === 'desktop' ? [1440,900] : [390,844];
        if (png.toString('ascii',1,4) !== 'PNG' || png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) {
          throw new Error('Invalid design capture: ' + name);
        }
      }
    }
  }
  const template = await readFile(new URL('./design-preview.html', import.meta.url), 'utf8');
  const links = JSON.parse(await readFile(join(output, 'links.json'),'utf8'));
  const keys = new Set(screens.map(screen => screen.key));
  for (const [file, targets] of Object.entries(links)) {
    for (const {target,box} of targets) {
      if (!keys.has(target) || box.length !== 4 || box.some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error('Invalid prototype link: ' + file);
    }
  }
  const safeJSON = value => JSON.stringify(value).replaceAll('<', '\\u003c');
  const html = template.replace('/* SCREENS */ []', () => safeJSON(screens)).replace('/* LINKS */ {}', () => safeJSON(links));
  await writeFile(join(output, 'index.html'), html);
  const galleryProfile = await mkdtemp(join(tmpdir(), 'moori-design-'));
  const gallery = spawn(process.execPath, [join(web, 'testdata/browser-smoke.mjs'),pathToFileURL(join(output,'index.html')).href,
    browser,galleryProfile,'design-gallery'], { stdio:'inherit',windowsHide:true });
  if ((await once(gallery,'exit'))[0] !== 0) throw new Error('Offline design gallery failed');
  console.log('Verified ' + screens.length + ' design views, responsive captures and console interaction scenarios.');
  console.log('Comparison: ' + join(output, 'index.html'));
} finally { server.close(); server.closeAllConnections(); }
