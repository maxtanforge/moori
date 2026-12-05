import type { Params } from '@solidjs/router';
import { templatesPath, type TemplateRoute } from '../features/compose/template';
import type { ProjectRoute } from '../features/deployments/project';
import type { EnvironmentRoute } from '../features/pipelines/data';
import { sections, type Section } from '../features/inventory/resources';

export const paths = {
  targets: '/pipelines', tokens: '/pipelines/tokens', nodes: '/nodes', account: '/account',
  registries: '/registries', projects: '/projects', users: '/users', audit: '/audit',
  alerts: '/alerts', webhooks: '/webhooks', templates: templatesPath,
};

type Workspace = keyof typeof paths | 'home' | 'workflow';
declare module '@solidjs/router' {
  interface RouteInfo {
    workspace?: Workspace;
    mode?: string;
  }
}

const id = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const environmentID = /^(?:~\.{1,2}|[A-Za-z0-9_.:-]{1,128})$/;
const resourceID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const template = /^[A-Za-z0-9_.-]{1,64}$/;
const version = /^[1-9]\d{0,14}$/;
const container = /^[a-f0-9]{64}$/;
const operation = /^[a-f0-9]{32}$/;
const task = /^[a-z0-9]{1,128}$/;
const remoteID = (value: string) => value !== 'local' && id.test(value);

export const routes = [
  { path: '/', info: { workspace: 'home' } },
  { path: paths.account, info: { workspace: 'account' } },
  { path: paths.registries, info: { workspace: 'registries' } },
  { path: paths.users, info: { workspace: 'users' } },
  { path: paths.audit, info: { workspace: 'audit' } },
  { path: paths.alerts, info: { workspace: 'alerts' } },
  { path: paths.webhooks, info: { workspace: 'webhooks' } },
  { path: '/webhooks/new', info: { workspace: 'webhooks', mode: 'create' } },
  { path: paths.projects, info: { workspace: 'projects' } },
  { path: '/projects/:project', info: { workspace: 'projects' }, matchFilters: { project: environmentID } },
  ...['', '/logs', '/edit', '/redeploy'].map(suffix => ({
    path: '/projects/:project/deployments/:deployment' + suffix,
    info: { workspace: 'projects' as const, mode: suffix.slice(1) },
    matchFilters: { project: environmentID, deployment: environmentID },
  })),
  { path: paths.templates, info: { workspace: 'templates' } },
  { path: '/templates/new', info: { workspace: 'templates', mode: 'create' } },
  { path: '/templates/:template/versions/new', info: { workspace: 'templates', mode: 'version' }, matchFilters: { template } },
  { path: '/templates/:template/versions/:version/deploy', info: { workspace: 'templates', mode: 'deploy' }, matchFilters: { template, version } },
  { path: paths.targets, info: { workspace: 'targets' } },
  { path: paths.tokens, info: { workspace: 'tokens' } },
  { path: '/pipelines/workflow', info: { workspace: 'workflow' } },
  { path: '/pipelines/new', info: { workspace: 'targets', mode: 'create' } },
  { path: '/pipelines/environments/:project/:target', info: { workspace: 'targets', mode: 'detail' }, matchFilters: { project: environmentID, target: environmentID } },
  { path: '/pipelines/environments/:project/:target/edit', info: { workspace: 'targets', mode: 'edit' }, matchFilters: { project: environmentID, target: environmentID } },
  { path: paths.nodes, info: { workspace: 'nodes' } },
  { path: '/nodes/:id/:section', info: { workspace: 'nodes' }, matchFilters: { id, section: sections.filter(section => section !== 'upgrades') } },
  { path: '/nodes/:id/upgrades', info: { workspace: 'nodes', mode: 'upgrades' }, matchFilters: { id: remoteID } },
  { path: '/nodes/:id/upgrades/:generation/:task', info: { workspace: 'nodes', mode: 'upgrades' }, matchFilters: { id: remoteID, generation: version, task } },
  { path: '/nodes/:id/containers/new', info: { workspace: 'nodes', mode: 'createContainer' }, matchFilters: { id } },
  ...['', '/logs', '/term', '/monitor', '/specs', '/redeploy', '/deployments'].map(suffix => ({
    path: '/nodes/:id/containers/:container' + suffix,
    info: { workspace: 'nodes' as const, mode: suffix.slice(1) },
    matchFilters: { id, container },
  })),
  { path: '/nodes/:id/operations/:operation', info: { workspace: 'nodes' }, matchFilters: { id, operation } },
  { path: '/nodes/:id/:section/:resource', info: { workspace: 'nodes' }, matchFilters: { id, section: ['images', 'networks', 'volumes', 'compose'], resource: resourceID } },
  ...['edit', 'deployments'].map(mode => ({
    path: '/nodes/:id/compose/:resource/' + mode,
    info: { workspace: 'nodes' as const, mode },
    matchFilters: { id, resource: resourceID },
  })),
  { path: '/nodes/:id/compose/new/create', info: { workspace: 'nodes', mode: 'createCompose' }, matchFilters: { id } },
] satisfies import('@solidjs/router').RouteDefinition[];

export function nodeRoute(params: Params, mode?: string) {
  if (!params.id) return;
  const section: Section = params.section as Section ||
    (mode === 'upgrades' ? 'upgrades' : mode === 'createCompose' || params.resource ? 'compose' :
      params.operation ? 'operations' : 'containers');
  return {
    id: params.id, section, target: params.container, operation: params.operation,
    resource: mode === 'createCompose' ? 'new' : params.resource,
    mode: mode === 'createContainer' || mode === 'createCompose' ? 'create' : mode === 'upgrades' ? 'detail' : mode || 'detail',
    upgradeGeneration: params.generation ? Number(params.generation) : undefined, upgradeTask: params.task,
  };
}

export function pipelineRoute(params: Params, mode?: string): EnvironmentRoute | undefined {
  if (mode === 'create') return { mode };
  if ((mode === 'edit' || mode === 'detail') && params.project && params.target) {
    const unescapeDots = (value: string) => value.replace(/^~(\.{1,2})$/, '$1');
    return { mode, project: unescapeDots(params.project), target: unescapeDots(params.target) };
  }
}

export function projectRoute(params: Params, mode?: string): ProjectRoute | undefined {
  if (!params.project) return;
  return { project: params.project, deployment: params.deployment, logs: mode === 'logs',
    maintenance: mode === 'edit' || mode === 'redeploy' ? mode : undefined };
}

export function templateRoute(params: Params, mode?: string): TemplateRoute | undefined {
  if (mode === 'create') return { kind: 'create' };
  if (mode === 'version' && params.template) return { kind: 'version', id: params.template };
  if (mode === 'deploy' && params.template && params.version) return { kind: 'deploy', id: params.template, version: Number(params.version) };
}
