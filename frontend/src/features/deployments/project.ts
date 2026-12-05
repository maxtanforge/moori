import { t, translateCode } from '../../i18n/locales';

export type Project = { id: string; role: 'platform_admin' | 'project_admin' | 'operator' | 'viewer' };
export type CatalogItem = { id: string; target?: string; release?: string; state?: string; digest?: string };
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
  platform_admin: 'account.platformAdmin', project_admin: 'deploy.projectAdmin', operator: 'deploy.operator', viewer: 'deploy.viewer',
} as const;
const deploymentStates = {
  queued: 'deploy.queued', dispatching: 'deploy.dispatching', executing: 'deploy.executing', verifying: 'deploy.verifying',
  reconciling: 'deploy.reconciling', needs_attention: 'deploy.needsAttention', succeeded: 'monitor.deploySuccess',
  failed: 'monitor.deployFailure', canceled: 'deploy.canceled', abandoned: 'deploy.abandoned',
} as const;
export const roleLabel = (role: Project['role']) => t(roles[role]);
export const deploymentLabel = (state?: string) => state ? translateCode(deploymentStates, state) : t('common.unknown');
export const cancelable = (state?: string) => ['queued', 'dispatching', 'executing', 'verifying', 'reconciling', 'needs_attention'].includes(state || '');

export function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}
