import { iMap } from '../../i18n/locales/generated/iMap';
import { t, translateCode } from '../../i18n/locales';

export type ContainerMount = {
  type: string; name?: string; source?: string; destination?: string; read_only: boolean;
};

export type Container = {
  id: string; full_id?: string; name: string; image: string; image_id?: string; state: string; health?: string;
  state_observed_at?: string; compose_project?: string; compose_service?: string;
  mounts?: ContainerMount[]; networks?: string[];
  created?: number; stats?: { cpu_percent?: number; memory_bytes?: number };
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
  running: iMap.inventory.running, exited: iMap.inventory.exited, created: iMap.inventory.created, restarting: iMap.inventory.restarting, paused: iMap.inventory.paused, dead: iMap.inventory.dead,
} as const;
const checks = { healthy: iMap.inventory.healthy, unhealthy: iMap.inventory.unhealthy, starting: iMap.inventory.starting } as const;

export const containerState = (item: Container) => translateCode(states, item.state, item.state || t(iMap.common.unknown));
export const containerHealth = (item: Container) => item.state === 'running' ? translateCode(checks, item.health || '', '—') : '—';

export function portReference(port: NonNullable<Container['ports']>[number]) {
  const address = port.ip?.includes(':') && !port.ip.startsWith('[') ? '[' + port.ip + ']' : port.ip || '';
  if (!port.public) return port.private + '/' + (port.protocol || 'tcp');
  return (address ? address + ':' : '') + port.public + ':' + port.private + '/' + (port.protocol || 'tcp');
}
