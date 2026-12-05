import { iMap } from '../../i18n/locales/generated/iMap';
import { translateCode } from '../../i18n/locales';
import { request } from '../../api/client';

export type NodeIdentity = { id: string; generation: number };
export type Operation<R> = {
  id: string;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'uncertain';
  waiting_reason?: string;
  error?: string;
  result?: R;
};

const operationStates = {
  queued: iMap.operation.queued, running: iMap.operation.running, succeeded: iMap.operation.success, failed: iMap.operation.failure, uncertain: iMap.operation.uncertain,
} as const;

export const operationLabel = (state: string) => translateCode(operationStates, state);

export function pending(job: Operation<unknown>) {
  return job.state === 'queued' || job.state === 'running';
}

export function sleep(ms: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
  });
}

const operationsPath = (node: NodeIdentity) => '/api/v1/nodes/' + encodeURIComponent(node.id) + '/operations';

export function submit<R>(node: NodeIdentity, command: { action: string; target?: string }, signal: AbortSignal) {
  return request<Operation<R>>(operationsPath(node), {
    method: 'POST', body: { ...command, generation: node.generation }, signal,
  });
}

export async function waitForOperation<R>(
  node: NodeIdentity,
  initial: Operation<R>,
  signal: AbortSignal,
  onUpdate: (operation: Operation<R>) => void = () => {},
) {
  const path = operationsPath(node) + '/' + encodeURIComponent(initial.id);
  let job = initial;
  let interval = 350;
  while (pending(job)) {
    await sleep(interval, signal);
    job = await request<Operation<R>>(path, { signal });
    signal.throwIfAborted();
    onUpdate(job);
    interval = Math.min(interval + 250, 2000);
  }
  return job;
}
