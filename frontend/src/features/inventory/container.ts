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

const states: Record<string, string> = {
  running: '运行中', exited: '已停止', created: '已创建', restarting: '重启中', paused: '已暂停', dead: '异常退出',
};
const checks: Record<string, string> = { healthy: '健康', unhealthy: '不健康', starting: '检查中' };

export const containerState = (item: Container) => states[item.state] || item.state || '未知';
export const containerHealth = (item: Container) => item.state === 'running' ? checks[item.health || ''] || '—' : '—';
