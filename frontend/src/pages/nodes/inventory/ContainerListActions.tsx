import { For, Show, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError } from '../../../api/client';
import { formatMessage, t } from '../../../i18n/locales';
import { iMap } from '../../../i18n/locales/generated/iMap';
import { activeStates, stoppedStates, type Container } from '../../../shared/inventory/container';
import { fullID } from '../../../shared/inventory/resources';
import { operationLabel, submit, waitForOperation, type NodeIdentity, type Operation } from '../../../shared/operations/nodeOperations';
import { Modal, ModalActions } from '../../../ui/components/Modal';
import styles from './NodeInventory.module.css';

type Verb = 'start' | 'stop' | 'remove';
type Change = { container?: Container; resource_observed_at?: string };
type Outcome = { id: string; name: string; operation?: Operation<Change>; error?: string };
type Intent = { verb: Verb; node: NodeIdentity; items: Container[] };
const labels = { start: iMap.inventory.start, stop: iMap.inventory.stop, remove: iMap.inventory.deleteContainer };
export type ListManagement = {
  node: NodeIdentity; supports: (action: string) => boolean; confirmSession: () => Promise<void>;
  changed: (id: string, item?: Container, observed?: string) => void; refresh: () => void;
};

export function createListActions(props: ListManagement, rows: () => Container[], root: string) {
  const [picked, setPicked] = createSignal(new Set<string>());
  const [intent, setIntent] = createSignal<Intent>();
  const [busy, setBusy] = createSignal(false);
  const [outcomes, setOutcomes] = createSignal<Outcome[]>([]);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const id = (item: Container) => item.full_id || item.id;
  const allowed = (verb: Verb, item: Container) => fullID.test(id(item)) && props.supports('container.' + verb) &&
    (verb === 'stop' ? activeStates.some(state => state === item.state) : stoppedStates.some(state => state === item.state)) &&
    (verb !== 'remove' || !item.compose_project);
  const selectable = () => rows().filter(item => allowed('start',item) || allowed('stop',item));
  const selected = () => selectable().filter(item => picked().has(id(item)));
  function pick(items: Container[], checked: boolean) {
    setPicked(previous => {
      const next = new Set(previous);
      for (const item of items) { if (checked) next.add(id(item)); else next.delete(id(item)); }
      return next;
    });
  }
  const update = (target: string, change: Partial<Outcome>) =>
    setOutcomes(old => old.map(row => row.id === target ? { ...row, ...change } : row));
  async function execute(plan: Intent) {
    if (busy()) return;
    setBusy(true);
    setIntent(undefined);
    setOutcomes(plan.items.map(item => ({ id:id(item), name:item.name })));
    try {
      for (const item of plan.items) {
        if (lifetime.signal.aborted) break;
        const target = id(item);
        const current = rows().find(candidate => id(candidate) === target);
        if (plan.node.id !== props.node.id || plan.node.generation !== props.node.generation || !current || !allowed(plan.verb,current)) {
          update(target,{error:t(iMap.inventory.actionUnavailable)});
          continue;
        }
        try {
          const signal = AbortSignal.any([lifetime.signal,AbortSignal.timeout(90000)]);
          const initial = await submit<Change>(plan.node,{action:'container.' + plan.verb,target},signal);
          update(target,{operation:initial});
          const result = await waitForOperation(plan.node,initial,signal,operation => update(target,{operation}));
          update(target,{operation:result});
          if (result.state !== 'succeeded' || lifetime.signal.aborted || props.node.generation !== plan.node.generation) continue;
          if (plan.verb === 'remove') props.changed(target,undefined,result.result?.resource_observed_at);
          else {
            const observation = result.result?.container;
            if (observation?.state && (observation.full_id || observation.id) === target) {
              props.changed(target,{...current,state:observation.state,health:observation.health},observation.state_observed_at);
            } else props.refresh();
          }
          pick([item],false);
        } catch (cause) {
          if (lifetime.signal.aborted) break;
          update(target,{error:describeError(cause)});
          if (cause instanceof APIError && cause.status === 401) { await props.confirmSession(); break; }
        }
      }
    } finally { if (!lifetime.signal.aborted) setBusy(false); }
  }
  function begin(verb: Verb, items: Container[], batch = false) {
    const targets = items.filter(item => allowed(verb,item));
    if (busy() || !targets.length) return;
    const plan = {verb,node:{...props.node},items:targets};
    if (verb === 'start' && !batch) void execute(plan);
    else setIntent(plan);
  }
  const controls = () => <>
    <Show when={selected().length}><div class={styles.batch}>
      <strong>{formatMessage(iMap.inventory.selectedContainers,{count:selected().length,total:selectable().length})}</strong>
      <For each={['start','stop'] as const}>{verb => <button type="button" disabled={busy() || !selected().some(item => allowed(verb,item))}
        onClick={() => begin(verb,selected(),true)}>{t(verb === 'start' ? iMap.inventory.batchStart : iMap.inventory.batchStop)}</button>}</For>
    </div></Show>
    <Show when={outcomes().length}><div class={styles.batchResult} aria-live="polite">
      <ul><For each={outcomes()}>{item => <li>{item.name} · <Show when={item.operation} fallback={item.error ? '' : t(busy() ? iMap.inventory.awaitingSubmission : iMap.inventory.notSubmitted)}>
        {job => <a href={root + '/operations/' + job().id}>{operationLabel(job().state)}</a>}</Show>
        <Show when={item.error || item.operation?.error}>{error => <span class="error"> {error()}</span>}</Show></li>}</For></ul>
      <Show when={!busy()}><button type="button" onClick={() => setOutcomes([])}>{t(iMap.pipeline.close)}</button></Show>
    </div></Show>
    <Modal open={!!intent()} heading="list-operation-title" dismiss={() => setIntent(undefined)}>
      <Show when={intent()}>{plan => <>
        <h2 id="list-operation-title">{formatMessage(iMap.inventory.confirmAction,{action:t(labels[plan().verb])})}</h2>
        <Show when={plan().verb !== 'start'}><p>{t(plan().verb === 'remove' ? iMap.inventory.deleteImpact : iMap.inventory.serviceImpact)}</p></Show>
        <ul><For each={plan().items}>{item => <li>{item.name}<Show when={plan().verb === 'remove' && item.mounts?.length}>
          <ul><For each={item.mounts}>{mount => <li><code>{mount.name || mount.source} → {mount.destination}</code></li>}</For></ul></Show></li>}</For></ul>
        <ModalActions><button autofocus type="button" onClick={() => setIntent(undefined)}>{t(iMap.common.cancel)}</button>
          <button type="button" class={plan().verb === 'remove' ? 'danger' : 'primary'} onClick={() => void execute(plan())}>{t(iMap.inventory.confirm)}</button></ModalActions>
      </>}</Show>
    </Modal>
  </>;
  return {id,allowed,selectable,selected,picked,pick,busy,begin,controls};
}
