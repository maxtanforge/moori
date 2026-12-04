import { For, Show, createSignal, onCleanup, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import type { Container } from '../inventory/container';
import { imageKey, type Image, type Network, type Volume } from '../inventory/resources';
import type { NodeIdentity } from '../operations/nodeOperations';
import { TemplateDeploy } from './TemplateDeploy';
import { templatesAPI, templatesPath, type Template, type TemplatePort } from './template';
import styles from './Templates.module.css';

type Adopted = {
  compose: string; services: string[]; volumes?: string[]; networks?: string[];
  issues?: { service?: string; message: string }[]; ports?: TemplatePort[];
  volume_bindings?: Record<string, string>; network_bindings?: Record<string, string>;
};

export function AdoptCompose(props: {
  project: string; node: NodeIdentity; content: string; containers: Container[]; images: Image[]; volumes: Volume[]; networks: Network[];
  confirmSession: () => Promise<void>;
}) {
  const [busy, setBusy] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [result, setResult] = createSignal<Adopted>();
  const [template, setTemplate] = createSignal<Template>();
  const [deploy, setDeploy] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());

  async function report(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function assess() {
    if (busy()) return;
    const digest = new Map(props.images.map(item => [imageKey(item), item.digests || []]));
    const pins = new Map<string, Set<string>>();
    for (const item of props.containers) {
      if (item.compose_project !== props.project || !item.compose_service || !item.image_id) continue;
      const references = digest.get(item.image_id);
      if (references?.length) pins.set(item.compose_service, new Set([...(pins.get(item.compose_service) || []), ...references]));
    }
    setBusy(true);
    setIssue('');
    try {
      const adopted = await request<Adopted>('/api/v1/compose-adopt', {
        method: 'POST', signal: lifetime.signal, body: {
          project: props.project, compose: props.content, pins: Object.fromEntries([...pins].map(([service, digests]) => [service, [...digests]])),
        },
      });
      if (!lifetime.signal.aborted) setResult(adopted);
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    const adopted = result();
    if (!adopted?.compose || busy()) return;
    const name = String(new FormData(event.currentTarget).get('name') || '').trim();
    setBusy(true);
    setIssue('');
    try {
      const stored = await request<Template>(templatesAPI, {
        method: 'POST', signal: lifetime.signal,
        body: {
          name, description: '从节点 ' + props.node.id + ' 纳管的 Compose 项目 ' + props.project,
          compose: adopted.compose, parameters: { ports: (adopted.ports || []).length <= 64 ?
            adopted.ports?.map(({ service, port }) => ({ service, port })) : [] },
        },
      });
      if (!lifetime.signal.aborted) setTemplate(stored);
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  };

  const occupied = () => (result()?.ports || []).flatMap(port => {
    const [spec, protocol = 'tcp'] = (port.value || '').split('/');
    const published = Number(spec.split(':').at(-2));
    if (!published) return [];
    const owners = props.containers.filter(item => item.state === 'running' && item.ports?.some(entry =>
      entry.public === published && entry.protocol === protocol));
    return owners.length ? [published + '/' + protocol + ' · ' + owners.map(item => item.name).join('、')] : [];
  });

  return <div class={styles.preview}>
    <h3>纳管评估</h3>
    <Show when={!result()}><button type="button" disabled={busy()} onClick={() => void assess()}>评估纳管</button></Show>
    <Show when={issue()}><p class="error" role="alert">{issue()}</p></Show>
    <Show when={result()}>{adopted => <>
      <Show when={adopted().issues?.length}>
        <h3>需要核对的转换差异</h3>
        <ul><For each={adopted().issues}>{item => <li>{item.service ? item.service + ' · ' : ''}{item.message}</li>}</For></ul>
      </Show>
      <Show when={adopted().compose} fallback={<p>当前定义没有可纳管的服务。请依据评估结果调整项目后重试。</p>}>
        <p>已转换服务 {adopted().services?.join('、')}</p>
        <details><summary>查看转换后的 Compose 定义</summary><pre class={styles.code} tabindex="0">{adopted().compose}</pre></details>
        <ul>
          <For each={adopted().volumes}>{name => <li>卷 {name} · {props.volumes.some(item => item.name === name) ? '节点上存在' : '部署前需核对'}</li>}</For>
          <For each={adopted().networks}>{name => <li>网络 {name} · {props.networks.some(item => item.name === name) ? '节点上存在' : '部署前需核对'}</li>}</For>
          <For each={occupied()}>{port => <li>宿主机端口已占用 {port}</li>}</For>
        </ul>
        <Show when={template()} fallback={<form class={styles.form} method="post" onSubmit={save}>
          <label>模板名称<input name="name" required maxlength="128" value={'纳管-' + props.project} disabled={busy()} /></label>
          <label><input type="checkbox" required /> 已核对转换差异、资源绑定和切换步骤</label>
          <button class="primary" type="submit" disabled={busy()}>保存为 Compose 模板</button>
        </form>}>{saved =>
          <div>
            <p role="status">纳管模板 {saved().name} 已保存。</p>
            <ol>
              <li>选择绑定到原节点的部署目标，并核对卷、网络及宿主机端口。</li>
              <li>共享卷的服务应避免同时写入。正式切换时先停止旧项目并保留容器，再部署新版本。</li>
              <li>验证新服务和数据后再清理旧项目。若切换失败，先释放新项目端口，再启动原项目。</li>
            </ol>
            <a href={templatesPath}>前往模板列表</a>
            <Show when={saved().versions[0]}>{version => <>
              <button type="button" onClick={() => setDeploy(!deploy())}>{deploy() ? '收起部署表单' : '部署刚保存的版本'}</button>
              <Show when={deploy()}><TemplateDeploy item={saved()} version={version()} confirmSession={props.confirmSession}
                adoption={{ node: { agent: props.node.id, generation: props.node.generation },
                  volumes: adopted().volume_bindings, networks: adopted().network_bindings }}
                go={path => location.assign(path)} /></Show>
            </>}</Show>
          </div>
        }</Show>
      </Show>
    </>}</Show>
  </div>;
}
