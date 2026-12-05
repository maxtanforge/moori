import { templatesPath, type TemplateRoute } from '../features/compose/template';
import type { ProjectRoute } from '../features/deployments/project';
import type { EnvironmentRoute } from '../features/pipelines/data';
import { sections, type Section } from '../features/inventory/resources';

export const paths = { targets: '/pipelines', tokens: '/pipelines/tokens', nodes: '/nodes', account: '/account', registries: '/registries', projects: '/projects', users: '/users', audit: '/audit', alerts: '/alerts', webhooks: '/webhooks', templates: templatesPath };
const nodePathPattern = /^\/nodes\/([a-zA-Z0-9][a-zA-Z0-9_.-]{0,127})\/([a-z]+)(?:\/([^/]+)(?:\/(logs|term|monitor|specs|redeploy|edit|create|deployments))?)?$/;

export function parseNodeRoute(path: string) {
  const upgrade = path.match(/^\/nodes\/([A-Za-z0-9][A-Za-z0-9_.-]{0,127})\/upgrades\/([1-9]\d{0,14})\/([a-z0-9]{1,128})$/);
  if (upgrade && upgrade[1] !== 'local') return {
    id: upgrade[1], upgradeGeneration: Number(upgrade[2]), upgradeTask: upgrade[3], section: 'upgrades' as Section,
    mode: 'detail', target: undefined, operation: undefined, resource: undefined,
  };
  const match = path.match(nodePathPattern);
  if (!match || !sections.includes(match[2] as Section)) return;
  const [, id, part, segment, action] = match;
  let key = '';
  try { key = decodeURIComponent(segment || ''); } catch { return; }
  const operation = part === 'operations' && /^[0-9a-f]{32}$/.test(key) && !action ? key : undefined;
  const target = part === 'containers' && /^[0-9a-f]{64}$/.test(key) && (!action || action === 'logs' || action === 'term' || action === 'monitor' || action === 'specs' || action === 'redeploy' || action === 'deployments') ? key : undefined;
  const resource = ['compose', 'images', 'networks', 'volumes'].includes(part) &&
    /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(key) && (!action || part === 'compose' && (action === 'edit' || action === 'deployments' || key === 'new' && action === 'create')) ? key : undefined;
  const createContainer = part === 'containers' && key === 'new' && !action;
  if (key && !(operation || target || resource || createContainer)) return;
  const mode = createContainer ? 'create' : action || 'detail';
  return { id, section: part as Section, target, operation, resource, mode, upgradeGeneration: undefined, upgradeTask: undefined };
}

export function parsePipelineRoute(path: string): EnvironmentRoute | undefined {
  if (path === paths.targets + '/new') return { mode: 'create' };
  const match = path.match(/^\/pipelines\/environments\/([^/]+)\/([^/]+)(\/edit)?$/);
  if (!match) return;
  try {
    const decode = (value: string) => decodeURIComponent(value).replace(/^~(\.{1,2})$/, '$1');
    const project = decode(match[1]);
    const target = decode(match[2]);
    const id = /^[A-Za-z0-9_.:-]{1,128}$/;
    if (id.test(project) && id.test(target)) return { mode: match[3] ? 'edit' : 'detail', project, target };
  } catch { return; }
}

export function parseProjectRoute(path: string): ProjectRoute | undefined {
  const match = path.match(/^\/projects\/([^/]+)(?:\/deployments\/([^/]+)(?:\/(logs|edit|redeploy))?)?$/);
  if (!match) return;
  try {
    return { project: decodeURIComponent(match[1]), deployment: match[2] ? decodeURIComponent(match[2]) : undefined, logs: match[3] === 'logs',
      maintenance: match[3] === 'edit' || match[3] === 'redeploy' ? match[3] : undefined };
  } catch { return; }
}

export function parseTemplateRoute(path: string): TemplateRoute | undefined {
  if (path === paths.templates + '/new') return { kind: 'create' };
  const match = path.match(/^\/templates\/([A-Za-z0-9_.-]{1,64})\/versions\/(new|[1-9][0-9]{0,14})(\/deploy)?$/);
  if (!match || (match[2] === 'new') === !!match[3]) return;
  return match[2] === 'new' ? { kind: 'version', id: match[1] } : { kind: 'deploy', id: match[1], version: Number(match[2]) };
}
