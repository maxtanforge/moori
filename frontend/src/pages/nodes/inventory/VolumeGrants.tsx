import { iMap } from '../../../i18n/locales/generated/iMap';
import { createFeedback } from '../../../i18n/feedback';
import { formatMessage, t } from '../../../i18n/locales';
import { Notice } from '../../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../../api/client';
import { readPages } from '../../../api/pagination';
import type { NodeIdentity } from '../../../shared/operations/nodeOperations';
import type { Environment } from '../../../shared/pipelines/data';
import styles from './ResourceWorkspace.module.css';

type Target = Pick<Environment, 'project' | 'target' | 'instance_id'>;
type Mode = 'ro' | 'rw';
type Grant = Target & { mode: Mode };
const label = ({ project, target }: Target) => project + ' / ' + target;

export function VolumeGrants(props: { node: NodeIdentity; volume: string; confirmSession: () => Promise<void> }) {
  const [grants, setGrants] = createSignal<Grant[]>([]);
  const [environments, setEnvironments] = createSignal<Environment[]>([]);
  const [selected, setSelected] = createSignal('');
  const [mode, setMode] = createSignal<Mode>('ro');
  const [loading, setLoading] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const [ready, setReady] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [notice, setNotice] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const path = () => '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/volumes/' + encodeURIComponent(props.volume) + '/grants';
  let modeControl: HTMLSelectElement | undefined;

  async function showError(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(() => describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function load() {
    if (loading() || saving()) return;
    setLoading(true);
    setIssue('');
    const node = props.node;
    try {
      const [page, targets] = await Promise.all([
        request<{ items: Grant[] }>(path() + '?generation=' + node.generation, { signal: lifetime.signal }),
        readPages<Environment>('/api/v1/ci/targets', lifetime.signal),
      ]);
      if (lifetime.signal.aborted) return;
      setGrants(page.items);
      setEnvironments(targets.filter(target =>
        target.node === node.id && target.generation === node.generation && !target.assignment_mismatch));
      setReady(true);
    } catch (cause) {
      await showError(cause);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  const edit = (id: string) => {
    setSelected(id);
    setMode(grants().find(grant => grant.instance_id === id)?.mode || 'ro');
  };

  async function update(target: Target, remove: boolean, access: Mode = 'ro') {
    if (saving() || loading()) return;
    if (remove && !window.confirm(formatMessage(iMap.inventory.revokeVolume, { target: label(target) }))) return;
    setSaving(true);
    setIssue('');
    setNotice('');
    const identity = { project: target.project, target: target.target, instance_id: target.instance_id };
    try {
      await request(path(), {
        method: remove ? 'DELETE' : 'PUT',
        body: { ...identity, generation: props.node.generation, ...(remove ? {} : { mode: access }) },
        signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      setGrants(previous => {
        const remaining = previous.filter(item => item.instance_id !== target.instance_id);
        return remove ? remaining : [...remaining, { ...identity, mode: access }];
      });
      edit('');
      setNotice(remove ? t(iMap.inventory.grantRevoked) : t(iMap.inventory.grantSaved));
    } catch (cause) {
      await showError(cause);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const target = environments().find(item => item.instance_id === fields.get('environment'));
    const mode = fields.get('mode');
    if (target && (mode === 'ro' || mode === 'rw')) void update(target, false, mode);
  };

  return <details class={styles.grants} onToggle={event => { if (event.currentTarget.open && !ready()) void load(); }}>
    <summary>{t(iMap.inventory.environmentGrants)}</summary>
    <Show when={ready()} fallback={<p role="status">{loading() ? t(iMap.inventory.loadingGrants) : ''}</p>}>
      <ul class={styles.tags}><For each={grants()} fallback={<li>{t(iMap.inventory.noGrants)}</li>}>{grant => <li>
        <span>{label(grant)} · {grant.mode === 'rw' ? t(iMap.inventory.readWrite) : t(iMap.inventory.readOnly)}</span>
        <button type="button" disabled={loading() || saving()} onClick={() => { edit(grant.instance_id); modeControl?.focus(); }}>{t(iMap.inventory.edit)}</button>
        <button type="button" disabled={loading() || saving()} onClick={() => void update(grant, true)}>{t(iMap.pipeline.revoke)}</button>
      </li>}</For></ul>
      <Show when={environments().length} fallback={<p>{t(iMap.inventory.noEnvironments)}</p>}>
        <form class={styles.toolbar} method="post" onSubmit={submit}>
          <label>{t(iMap.nav.targets)}<select name="environment" value={selected()} required disabled={saving()} onChange={event => edit(event.currentTarget.value)}>
            <option value="">{t(iMap.inventory.chooseEnvironment)}</option>
            <For each={environments()}>{item => <option value={item.instance_id}>{label(item)}</option>}</For>
          </select></label>
          <label>{t(iMap.inventory.permissions)}<select ref={modeControl} name="mode" value={mode()} disabled={saving()} onChange={event => setMode(event.currentTarget.value as Mode)}>
            <option value="ro">{t(iMap.inventory.readOnly)}</option><option value="rw">{t(iMap.inventory.readWrite)}</option>
          </select></label>
          <button class="primary" type="submit" disabled={loading() || saving() || !selected()}>{t(iMap.inventory.saveAccess)}</button>
        </form>
      </Show>
    </Show>
    <button type="button" disabled={loading() || saving()} onClick={() => void load()}>{t(iMap.inventory.refreshGrants)}</button>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
  </details>;
}
