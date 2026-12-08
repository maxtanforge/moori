import { request } from '../../api/client';
import { readPages } from '../../api/pagination';

export type Environment = {
  instance_id: string; project: string; target: string; kind: 'compose' | 'container';
  node: string; generation: number; assignment_mismatch?: boolean; assigned_node?: string; assigned_generation?: number;
  container?: string; repository?: string; registry_id?: string; revision?: number; declaration_source?: string; migration_container_id?: string;
};

export type Grant = {
  instance_id: string; project: string; target: string; allow_publish: boolean;
};

export type Token = {
  id: string; expires_at: string; revoked: boolean; grants: Grant[];
  node_grants: { node: string; generation: number }[];
};

export type NodeChoice = { id: string; generation: number; display_name?: string };

const api = '/api/v1/ci';
const tokenPath = (id: string) => `${api}/tokens/${encodeURIComponent(id)}`;

export function list<T>(resource: 'targets' | 'tokens' | 'agents', signal: AbortSignal): Promise<T[]> {
  const endpoint = resource === 'agents' ? '/api/v1/agents' : api + '/' + resource;
  return readPages<T>(endpoint, signal);
}

export function issueToken(id: string, hours: number) {
  return request<{ id: string; token: string }>(`${api}/tokens`, {
    method: 'POST', body: { id, ttl_hours: hours },
  });
}

export function saveGrant(id: string, environment: Environment, permission: string) {
  const { instance_id, project, target } = environment;
  return request<void>(`${tokenPath(id)}/grants/${encodeURIComponent(target)}`, {
    method: permission === 'none' ? 'DELETE' : 'PUT',
    body: { instance_id, project, target, allow_publish: permission === 'publish' },
  });
}

export function saveNodeGrant(id: string, node: string, generation: number, enable: boolean) {
  return request<void>(`${tokenPath(id)}/node-grants/${encodeURIComponent(node)}`, {
    method: enable ? 'PUT' : 'DELETE', body: { node, generation },
  });
}

export function removeToken(id: string, record: boolean) {
  return request<void>(tokenPath(id) + (record ? '/record' : ''), { method: 'DELETE' });
}

export const pipelinePath = '/pipelines';
export const targetsAPI = '/api/v1/ci/targets';
export const environmentAPI = (target: string) => targetsAPI + '/' + encodeURIComponent(target);
type EnvironmentIdentity = Pick<Environment, 'project' | 'target'>;
export type EnvironmentDraft = Pick<Environment, 'project' | 'target' | 'kind' | 'node' | 'generation' | 'container' | 'repository' | 'registry_id' | 'migration_container_id'>;
export type BindingDecision = { hooks: Record<string, string>; checked: string[]; note: string };
export type BindingImpact = { hooks?: string[]; uncertain?: string[] };
export type EnvironmentRoute = { mode: 'create' } | { mode: 'detail' | 'edit'; project: string; target: string };
export type EnvironmentIssue = { code?: string; impact?: BindingImpact; project?: string; target?: string };

export function environmentLink({ project, target }: EnvironmentIdentity) {
  const segment = (id: string) => encodeURIComponent(id === '.' || id === '..' ? '~' + id : id);
  return pipelinePath + '/environments/' + segment(project) + '/' + segment(target);
}
