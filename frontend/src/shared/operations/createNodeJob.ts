import { iMap } from '../../i18n/locales/generated/iMap';
import { t } from '../../i18n/locales';
import { createSignal, onCleanup } from 'solid-js';
import type { ContainerEdit, ContainerResources } from '../inventory/container';
import { APIError, describeError } from '../../api/client';
import { operationLabel, pending, submit, waitForOperation, type NodeIdentity, type Operation } from './nodeOperations';

export type NodeCommand = {
  action: string; target?: string; name?: string; container?: string; image?: string; image_id?: string;
  registry_id?: string; tmpfs_size_mib?: number; expected_image_id?: string; overwrite?: boolean;
  expected_name?: string; edit?: ContainerEdit; resources?: ContainerResources;
  compose_source?: { path: string; content: string; revision: string }; force_recreate?: boolean;
};

type Accepted = (node: NodeIdentity, operation: string, signal: AbortSignal) => void | Promise<void>;

export function createNodeJob<R>(node: () => NodeIdentity, confirmSession: () => Promise<void>) {
  const [operation, setOperation] = createSignal<Operation<R>>();
  const [error, setError] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const lifetime = new AbortController();
  let resume: (() => Promise<void>) | undefined;
  const matchesNode = (identity: NodeIdentity) => {
    const current = node();
    return current.id === identity.id && current.generation === identity.generation;
  };
  onCleanup(() => lifetime.abort());

  async function execute(command: NodeCommand, success: (result: R | undefined) => void, timeout = 90000, accepted?: Accepted) {
    if (busy() || operation() && pending(operation()!)) return;
    const identity = node();
    if (!identity.generation) return;
    setOperation(undefined);
    return run(identity, command, success, timeout, undefined, accepted);
  }

  async function run(identity: NodeIdentity, command: NodeCommand, success: (result: R | undefined) => void, timeout: number, known?: Operation<R>, accepted?: Accepted) {
    if (busy() || lifetime.signal.aborted) return;
    setBusy(true);
    setError('');
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout)]);
    try {
      const initial = known || await submit<R>(identity, command, signal);
      lifetime.signal.throwIfAborted();
      setOperation(initial);
      if (!known && pending(initial)) {
        if (!matchesNode(identity)) throw new Error(t(iMap.operation.nodeChanged));
        await accepted?.(identity, initial.id, signal);
      }
      const result = await waitForOperation(identity, initial, signal, setOperation);
      if (lifetime.signal.aborted) return;
      resume = undefined;
      if (result.state === 'succeeded' && matchesNode(identity)) success(result.result);
      else if (result.state === 'succeeded') setError(t(iMap.operation.newSnapshot));
      else setError(result.error || operationLabel(result.state));
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      if (cause instanceof APIError && cause.status === 401) await confirmSession();
      if (lifetime.signal.aborted) return;
      const job = operation();
      resume = job && pending(job) ? () => run(identity, command, success, timeout, job) : undefined;
      setError(resume ? t(iMap.operation.interrupted) : describeError(cause));
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  return {
    operation, error, busy, execute,
    blocked: () => busy() || !!(operation() && pending(operation()!)),
    resume: () => { if (resume) void resume(); },
    clear: () => {
      if (busy() || (operation() && pending(operation()!))) return;
      setOperation(undefined);
      setError('');
    },
  };
}
