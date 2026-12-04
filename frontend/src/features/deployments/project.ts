export type Project = { id: string; role: 'platform_admin' | 'project_admin' | 'operator' | 'viewer' };
export type CatalogItem = { id: string; target?: string; release?: string; state?: string; digest?: string };
export type Deployment = CatalogItem & {
  snapshot: { target?: string; compose?: { services?: unknown }; [key: string]: unknown };
  error?: string; rollback_of?: string; rollback_reason?: string;
};
export type ProjectRoute = { project: string; deployment?: string; logs?: boolean; maintenance?: 'edit' | 'redeploy' };

export const projectsPath = '/ui/projects';
export const projectAPI = (id: string) => '/api/v1/projects/' + encodeURIComponent(id);

export function projectLink(project: string, deployment?: string) {
  return projectsPath + '/' + encodeURIComponent(project) + (deployment ? '/deployments/' + encodeURIComponent(deployment) : '');
}

export const canOperate = (project: Project) => ['platform_admin', 'project_admin', 'operator'].includes(project.role);
export const canAdminister = (project: Project) => project.role === 'platform_admin' || project.role === 'project_admin';

export const roleLabel: Record<Project['role'], string> = {
  platform_admin: '平台管理员', project_admin: '项目管理员', operator: '运维成员', viewer: '只读成员',
};
const deploymentStates: Record<string, string> = {
  queued: '等待执行', dispatching: '正在派发', executing: '正在执行', verifying: '正在验证',
  reconciling: '正在核对', needs_attention: '待人工处理', succeeded: '部署成功',
  failed: '部署失败', canceled: '已取消', abandoned: '已结束',
};
export const deploymentLabel = (state?: string) => state ? deploymentStates[state] || state : '未知';
export const cancelable = (state?: string) => ['queued', 'dispatching', 'executing', 'verifying', 'reconciling', 'needs_attention'].includes(state || '');

export function requestKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}
