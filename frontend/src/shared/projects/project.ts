import { iMap } from '../../i18n/locales/generated/iMap';
import { t, translateCode } from '../../i18n/locales';

export type Project = { id: string; role: 'platform_admin' | 'project_admin' | 'operator' | 'viewer' };
export type CatalogItem = { id: string; target?: string; release?: string; state?: string; digest?: string; created_at?: string };
export type Deployment = CatalogItem & {
  snapshot: { target?: string; compose?: { services?: unknown }; [key: string]: unknown };
  error?: string; rollback_of?: string; rollback_reason?: string;
};
export type ProjectRoute = { project: string; deployment?: string; logs?: boolean; maintenance?: 'edit' | 'redeploy' };

export const projectsPath = '/projects';
export const projectAPI = (id: string) => '/api/v1/projects/' + encodeURIComponent(id);

export function projectLink(project: string, deployment?: string) {
  return projectsPath + '/' + encodeURIComponent(project) + (deployment ? '/deployments/' + encodeURIComponent(deployment) : '');
}

export const canOperate = (project: Project) => ['platform_admin', 'project_admin', 'operator'].includes(project.role);
export const canAdminister = (project: Project) => project.role === 'platform_admin' || project.role === 'project_admin';

const roles = {
  platform_admin: iMap.account.platformAdmin, project_admin: iMap.deploy.projectAdmin, operator: iMap.deploy.operator, viewer: iMap.deploy.viewer,
} as const;
const deploymentStates = {
  queued: iMap.deploy.queued, dispatching: iMap.deploy.dispatching, executing: iMap.deploy.executing, verifying: iMap.deploy.verifying,
  reconciling: iMap.deploy.reconciling, needs_attention: iMap.deploy.needsAttention, succeeded: iMap.monitor.deploySuccess,
  failed: iMap.monitor.deployFailure, canceled: iMap.deploy.canceled, abandoned: iMap.deploy.abandoned,
} as const;
export const roleLabel = (role: Project['role']) => t(roles[role]);
export const deploymentLabel = (state?: string) => state ? translateCode(deploymentStates, state) : t(iMap.common.unknown);
export const cancelable = (state?: string) => ['queued', 'dispatching', 'executing', 'verifying', 'reconciling', 'needs_attention'].includes(state || '');

export function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}
