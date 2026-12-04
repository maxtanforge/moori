import { For, Show, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { projectAPI, projectLink, requestKey } from '../deployments/project';
import type { DeploymentNode } from './template';
import styles from './Templates.module.css';

type Definition = { services: Record<string, Record<string, unknown>>; [key: string]: unknown };
type Source = { id: string; state: string; release: string; snapshot?: { compose?: Definition; target?: string } };
type Input = { compose: string; force_recreate: boolean; node?: DeploymentNode };
type Plan = { compose: string; snapshot_digest: string; target: string; node: DeploymentNode };
const yamlLimit = 256 * 1024;

export function ManagedComposeEditor(props: {
  project: string; id: string; recreate: boolean;
  confirmSession: () => Promise<void>; go: (path: string) => void; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [source, setSource] = createSignal<Source>();
  const [draft, setDraft] = createSignal<Definition>();
  const [compose, setCompose] = createSignal('');
  const [mode, setMode] = createSignal<'service' | 'definition'>('service');
  const [service, setService] = createSignal('');
  const [dirty, setDirty] = createSignal(false);
  const [loading, setLoading] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [plan, setPlan] = createSignal<{ before: Input; preview: Plan; key: string }>();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const endpoint = projectAPI(props.project) + '/deployments/' + encodeURIComponent(props.id);
  const back = projectLink(props.project, props.id);
  const selected = () => draft()?.services[service()];

  async function report(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function read() {
    if (loading() || busy()) return;
    if (dirty() && !window.confirm('丢弃草稿并重新读取部署快照？')) return;
    setLoading(true);
    setIssue('');
    setPlan(undefined);
    try {
      const response = await request<Source>(endpoint, { signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      const definition = response.snapshot?.compose;
      if (response.state !== 'succeeded' || !definition?.services) throw new Error('没有可用的成功部署快照。');
      setSource(response);
      setDraft(structuredClone(definition));
      setCompose(JSON.stringify(definition, null, 2));
      setService(Object.keys(definition.services)[0] || '');
      setDirty(false);
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  onMount(() => {
    void read();
    window.addEventListener('beforeunload', event => {
      if (dirty()) { event.preventDefault(); event.returnValue = ''; }
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (dirty() && !window.confirm('离开页面会丢弃尚未提交的 Compose 修改。继续离开？')) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  function change() {
    setDirty(true);
    setPlan(undefined);
    setIssue('');
  }

  function collect(form: FormData) {
    if (props.recreate) return '';
    if (mode() === 'definition') return compose();
    const previous = draft();
    const current = selected();
    if (!previous || !current) throw new Error('请选择要编辑的 Compose 服务。');
    const text = (name: string) => String(form.get(name) || '');
    const mapping = (name: string) => {
      try {
        const value: unknown = JSON.parse(text(name) || '{}');
        if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
        return value;
      } catch { throw new Error(name + ' 请填写 JSON 对象。'); }
    };
    const values = (name: string) => text(name).split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    const next = {
      ...previous,
      services: {
        ...previous.services,
        [service()]: { ...current, image: text('image').trim(), restart: text('restart'),
          ports: values('ports'), volumes: values('volumes'), networks: values('networks'),
          environment: mapping('environment'), labels: mapping('labels') },
      },
      volumes: mapping('volumesDefinitions'), networks: mapping('networksDefinitions'),
    };
    if (!text('restart')) delete (next.services[service()] as Record<string, unknown>).restart;
    setDraft(next);
    const content = JSON.stringify(next, null, 2);
    setCompose(content);
    return content;
  }

  const validate: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (!source() || busy() || loading()) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setIssue('');
    setPlan(undefined);
    try {
      const content = collect(data);
      if (!props.recreate && (!content.trim() || new TextEncoder().encode(content).length > yamlLimit)) {
        throw new Error('请输入 Compose 定义，内容上限为 256 KiB。');
      }
      const before: Input = { compose: content, force_recreate: props.recreate };
      const preview = await request<Plan>(endpoint + '/compose-preview', { method: 'POST', body: before, signal: lifetime.signal });
      if (!lifetime.signal.aborted) setPlan({ before, preview, key: requestKey() });
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  };

  async function apply() {
    const value = plan();
    if (!value || busy()) return;
    setBusy(true);
    setIssue('');
    try {
      const result = await request<{ id: string }>(endpoint + '/compose-apply', {
        method: 'POST', idempotencyKey: value.key, signal: lifetime.signal,
        body: { ...value.before, node: value.preview.node, snapshot_digest: value.preview.snapshot_digest },
      });
      if (lifetime.signal.aborted) return;
      setDirty(false);
      props.go(projectLink(props.project, result.id));
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) {
        setPlan(undefined);
        setIssue('部署基线或目标节点已经变化。请返回部署记录核对最新成功版本。');
      } else await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  function vertical(value: unknown) {
    return Array.isArray(value) ? value.join('\n') : value && typeof value === 'object' ? Object.keys(value).join('\n') : '';
  }

  return <section class="panel" aria-label="受管 Compose 维护">
    <header class={styles.heading}>
      <h2>{props.recreate ? '重新部署 Compose' : '编辑受管 Compose'}</h2>
      <a href={back} onClick={event => props.navigate(event, back)}>返回部署详情</a>
    </header>
    <Show when={source()}>{current => <p>部署目标 {current().snapshot?.target} · 版本 {current().release}</p>}</Show>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Show when={source()} fallback={<p role="status">{loading() ? '正在读取部署快照…' : '未找到可维护的部署快照。'}</p>}>
      <form class={styles.form} method="post" onSubmit={validate} onInput={change}>
        <Show when={!props.recreate} fallback={<p>使用当前 Compose 定义重新部署，运行中的服务可能短暂中断。</p>}>
          <label>编辑方式<select value={mode()} disabled={busy()} onChange={event => {
            const next = event.currentTarget.value as 'service' | 'definition';
            if (next === 'definition') {
              try { collect(new FormData(event.currentTarget.form!)); }
              catch (cause) {
                setIssue(describeError(cause));
                event.currentTarget.value = mode();
                return;
              }
            }
            if (next === 'service') {
              try {
                const parsed: Definition = JSON.parse(compose());
                if (!parsed.services || typeof parsed.services !== 'object') throw new Error();
                setDraft(parsed);
                if (!parsed.services[service()]) setService(Object.keys(parsed.services)[0] || '');
              } catch {
                setIssue('完整定义采用 YAML 时，请在完整定义模式下预览和部署。');
                event.currentTarget.value = mode();
                return;
              }
            }
            setMode(next);
            setPlan(undefined);
          }}>
            <option value="service">按服务编辑</option><option value="definition">完整定义</option>
          </select></label>
          <Show when={mode() === 'service'} fallback={
            <label>完整 Compose 定义<textarea class={styles.yaml} rows="18" required value={compose()} disabled={busy()}
              onInput={event => setCompose(event.currentTarget.value)} /></label>
          }>
            <label>服务<select value={service()} disabled={busy()} onChange={event => {
              try {
                const data = new FormData(event.currentTarget.form!);
                collect(data);
                setService(event.currentTarget.value);
                setPlan(undefined);
              } catch (cause) {
                event.currentTarget.value = service();
                setIssue(describeError(cause));
              }
            }}><For each={Object.keys(draft()?.services || {})}>{name => <option value={name}>{name}</option>}</For></select></label>
            <Show when={selected()}>{current => <>
              <label>镜像摘要<input name="image" value={String(current().image || '')} required maxlength="512" disabled={busy()} /></label>
              <label>重启策略<input name="restart" value={String(current().restart || '')} placeholder="unless-stopped" disabled={busy()} /></label>
              <label>端口映射，每行一条<textarea name="ports" rows="3" value={vertical(current().ports)} placeholder="8080:80/tcp" disabled={busy()} /></label>
              <label>服务卷，每行一条<textarea name="volumes" rows="3" value={vertical(current().volumes)} placeholder="data:/data:ro" disabled={busy()} /></label>
              <label>服务网络，每行一条<textarea name="networks" rows="3" value={vertical(current().networks)} placeholder="frontend" disabled={busy()} /></label>
              <label>环境变量（JSON 对象）<textarea name="environment" rows="4" value={JSON.stringify(current().environment || {}, null, 2)} disabled={busy()} /></label>
              <label>标签（JSON 对象）<textarea name="labels" rows="3" value={JSON.stringify(current().labels || {}, null, 2)} disabled={busy()} /></label>
              <label>卷声明（JSON 对象）<textarea name="volumesDefinitions" rows="3" value={JSON.stringify(draft()?.volumes || {}, null, 2)} disabled={busy()} /></label>
              <label>网络声明（JSON 对象）<textarea name="networksDefinitions" rows="3" value={JSON.stringify(draft()?.networks || {}, null, 2)} disabled={busy()} /></label>
            </>}</Show>
          </Show>
        </Show>
        <button class="primary" type="submit" disabled={busy() || loading()}>校验并预览</button>
      </form>
    </Show>
    <Show when={plan()}>{value => <div class={styles.preview}>
      <h3>部署预览</h3>
      <p>执行节点 {value().preview.node.agent} · 目标 {value().preview.target}</p>
      <dl class={styles.facts}><div><dt>部署摘要</dt><dd><code>{value().preview.snapshot_digest}</code></dd></div></dl>
      <details><summary>查看将应用的 Compose 定义</summary><pre class={styles.code}>{value().preview.compose}</pre></details>
      <button type="button" class="primary" disabled={busy()} onClick={() => void apply()}>确认部署</button>
    </div>}</Show>
  </section>;
}
