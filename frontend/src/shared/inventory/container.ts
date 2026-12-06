import { iMap } from '../../i18n/locales/generated/iMap';
import { t, translateCode } from '../../i18n/locales';

export type ContainerMount = {
  type: string; name?: string; source?: string; destination?: string; read_only: boolean;
};

export type Container = {
  id: string; full_id?: string; name: string; image: string; image_id?: string; state: string; health?: string;
  state_observed_at?: string; compose_project?: string; compose_service?: string;
  mounts?: ContainerMount[]; networks?: string[];
  created?: number; writable_bytes?: number; stats?: { cpu_percent?: number; memory_bytes?: number; memory_limit_bytes?: number; pids?: number; rx_bytes?: number; tx_bytes?: number; block_read_bytes?: number; block_write_bytes?: number; sampled_at?: string };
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

export const stoppedStates = ['created', 'exited', 'dead'] as const;
export const activeStates = ['running', 'restarting', 'paused'] as const;

const states = {
  running: iMap.inventory.running, exited: iMap.inventory.exited, created: iMap.inventory.created, restarting: iMap.inventory.restarting, paused: iMap.inventory.paused, dead: iMap.inventory.dead,
} as const;
const checks = { healthy: iMap.inventory.healthy, unhealthy: iMap.inventory.unhealthy, starting: iMap.inventory.starting } as const;

const statusLabels = { ...states, ...checks };
export const containerStatusLabel = (code: string) => translateCode(statusLabels, code, code || t(iMap.common.unknown));

export const containerState = (item: Pick<Container, 'state'>) => translateCode(states, item.state, item.state || t(iMap.common.unknown));
export function containerStatus(item: Pick<Container, 'state' | 'health'>) {
  if (item.state === 'running' && (item.health === 'healthy' || item.health === 'unhealthy' || item.health === 'starting')) {
    return { code: item.health, label: t(checks[item.health]) };
  }
  return { code: item.state, label: containerState(item) };
}

function portHost(ip?: string) {
  return ip?.includes(':') && !ip.startsWith('[') ? '[' + ip + ']' : ip || '';
}

export function publishedPortLabels(ports: Container['ports'] = []) {
  const labels = new Map<string, string>();
  for (const port of ports) {
    if (!port.public) continue;
    const protocol = port.protocol || 'tcp';
    const mapping = port.public + ':' + port.private + (protocol === 'tcp' ? '' : '/' + protocol);
    const host = portHost(port.ip);
    if (!host || host === '0.0.0.0') labels.set(mapping, mapping);
    else if (host === '[::]') {
      if (!labels.has(mapping)) labels.set(mapping, host + ':' + mapping);
    } else {
      const binding = host + ':' + mapping;
      labels.set(binding, binding);
    }
  }
  return [...labels.values()];
}

export function portReference(port: NonNullable<Container['ports']>[number]) {
  const address = portHost(port.ip);
  if (!port.public) return port.private + '/' + (port.protocol || 'tcp');
  return (address ? address + ':' : '') + port.public + ':' + port.private + '/' + (port.protocol || 'tcp');
}
