import { t, translateCode } from '../../i18n/locales';

export type ContainerMount = {
  type: string; name?: string; source?: string; destination?: string; read_only: boolean;
};

export type Container = {
  id: string; full_id?: string; name: string; image: string; image_id?: string; state: string; health?: string;
  state_observed_at?: string; compose_project?: string; compose_service?: string;
  mounts?: ContainerMount[]; networks?: string[];
  started_at?: string; finished_at?: string; exit_code?: number;
  ports?: { ip?: string; private: number; public?: number; protocol: string }[];
  restart_policy?: string; memory_limit_bytes?: number; nano_cpus?: number; pids_limit?: number;
};

export type ContainerResources = { nano_cpus?: number; memory_bytes?: number; pids?: number };
export type ContainerEdit = {
  resources?: ContainerResources; image?: string; restart?: string; ports?: string[]; volumes?: string[]; networks?: string[];
  pull_scope?: { registry_id: string }; environment?: Record<string, string | null>; labels?: Record<string, string | null>;
};
export type EditConfig = {
  environment?: Record<string, string | null>; labels?: Record<string, string>; resources?: ContainerResources; legacy_cpu?: boolean;
};

const states = {
  running: 'inventory.running', exited: 'inventory.exited', created: 'inventory.created', restarting: 'inventory.restarting', paused: 'inventory.paused', dead: 'inventory.dead',
} as const;
const checks = { healthy: 'inventory.healthy', unhealthy: 'inventory.unhealthy', starting: 'inventory.starting' } as const;

export const containerState = (item: Container) => translateCode(states, item.state, item.state || t('common.unknown'));
export const containerHealth = (item: Container) => item.state === 'running' ? translateCode(checks, item.health || '', '—') : '—';
