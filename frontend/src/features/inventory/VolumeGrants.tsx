import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import type { NodeIdentity } from '../operations/nodeOperations';
import type { Environment } from '../pipelines/data';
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
  const [issue, setIssue] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const path = () => '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/volumes/' + encodeURIComponent(props.volume) + '/grants';
  let modeControl: HTMLSelectElement | undefined;

  async function showError(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(describeError(cause));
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

  async function update(target: Target, remove: boolean) {
    if (saving() || loading()) return;
    if (remove && !window.confirm('撤销 ' + label(target) + ' 对此卷的授权？')) return;
    setSaving(true);
    setIssue('');
    setNotice('');
    const identity = { project: target.project, target: target.target, instance_id: target.instance_id };
    const access = mode();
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
      setNotice(remove ? '卷授权已撤销。' : '卷授权已保存。');
    } catch (cause) {
      await showError(cause);
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  }

  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const target = environments().find(item => item.instance_id === selected());
    if (target) void update(target, false);
  };

  return <details class={styles.grants} onToggle={event => { if (event.currentTarget.open && !ready()) void load(); }}>
    <summary>部署环境授权</summary>
    <Show when={ready()} fallback={<p role="status">{loading() ? '正在读取卷授权…' : ''}</p>}>
      <ul class={styles.tags}><For each={grants()} fallback={<li>此卷尚未授权给部署环境。</li>}>{grant => <li>
        <span>{label(grant)} · {grant.mode === 'rw' ? '读写' : '只读'}</span>
        <button type="button" disabled={loading() || saving()} onClick={() => { edit(grant.instance_id); modeControl?.focus(); }}>编辑</button>
        <button type="button" disabled={loading() || saving()} onClick={() => void update(grant, true)}>撤销</button>
      </li>}</For></ul>
      <Show when={environments().length} fallback={<p>当前节点没有可授权的部署环境。</p>}>
        <form class={styles.toolbar} method="post" onSubmit={submit}>
          <label>部署环境<select name="environment" value={selected()} required disabled={saving()} onChange={event => edit(event.currentTarget.value)}>
            <option value="">请选择环境</option>
            <For each={environments()}>{item => <option value={item.instance_id}>{label(item)}</option>}</For>
          </select></label>
          <label>访问权限<select ref={modeControl} name="mode" value={mode()} disabled={saving()} onChange={event => setMode(event.currentTarget.value as Mode)}>
            <option value="ro">只读</option><option value="rw">读写</option>
          </select></label>
          <button class="primary" type="submit" disabled={loading() || saving() || !selected()}>保存授权</button>
        </form>
      </Show>
    </Show>
    <button type="button" disabled={loading() || saving()} onClick={() => void load()}>刷新授权</button>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
  </details>;
}
