import { For, Show, Switch, Match, createMemo, createSignal, onCleanup, onMount, type JSX } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { TemplateDeploy } from './TemplateDeploy';
import { templateVersionPath, templatesAPI, templatesPath, type Template, type TemplateInput, type TemplateParameters, type TemplateRoute, type TemplateSource } from './template';
import styles from './Templates.module.css';

const maxCompose = 256 * 1024;
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function TemplateEditor(props: {
  item?: Template; source?: TemplateSource; saved: (item: Template) => void; confirmSession: () => Promise<void>;
}) {
  const [yaml, setYAML] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [dirty, setDirty] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  onMount(() => {
    window.addEventListener('beforeunload', event => {
      if (dirty()) { event.preventDefault(); event.returnValue = ''; }
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (dirty() && !window.confirm('离开页面会丢弃尚未保存的模板。继续离开？')) event.preventDefault();
    }, { signal: lifetime.signal });
  });

  async function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    setIssue('');
    if (file.size > maxCompose) {
      setIssue('Compose 文件超过 256 KiB。');
      input.value = '';
      return;
    }
    const previous = yaml();
    try {
      const text = await file.text();
      if (lifetime.signal.aborted || input.files?.[0] !== file || yaml() !== previous) return;
      setYAML(text);
      setDirty(true);
    } catch (cause) {
      if (!lifetime.signal.aborted) setIssue(describeError(cause));
    }
  }

  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (saving()) return;
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) || '').trim();
    const lines = (name: string) => field(name).split(/\r?\n/).map(text => text.trim()).filter(Boolean);
    const pairs = (name: string) => lines(name).map(text => {
      const fields = text.split(':').map(part => part.trim());
      if (fields.length !== 2 || !fields[0] || !fields[1]) throw new Error('请检查参数格式 ' + text);
      return fields;
    });
    setSaving(true);
    setIssue('');
    try {
      const parameters: TemplateParameters = {
        ports: pairs('ports').map(([service, port]) => {
          if (!/^\d+$/.test(port) || !Number.isSafeInteger(Number(port))) throw new Error('端口索引须为非负整数。');
          return { service, port: Number(port) };
        }),
        environment: pairs('environment').map(([service, key]) => ({ service, key })),
        volumes: lines('volumes').map(key => ({ key })),
        networks: lines('networks').map(key => ({ key })),
      };
      if (!props.source && (!yaml().trim() || new TextEncoder().encode(yaml()).length > maxCompose)) {
        throw new Error('请输入 Compose YAML，内容上限为 256 KiB。');
      }
      const body: TemplateInput = { parameters, ...(props.source ? { source: props.source } : { compose: yaml() }) };
      if (!props.item) Object.assign(body, { name: field('name'), description: field('description') });
      const path = props.item ? templatesAPI + '/' + encodeURIComponent(props.item.id) + '/versions' : templatesAPI;
      const item = await request<Template>(path, { method: 'POST', body, signal: lifetime.signal });
      if (!lifetime.signal.aborted) {
        setDirty(false);
        props.saved(item);
      }
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <section class="panel">
    <h2>{props.item ? '上传新版本 · ' + props.item.name : '创建 Compose 模板'}</h2>
    <form class={styles.form} method="post" onSubmit={save} onInput={() => setDirty(true)}>
      <Show when={!props.item}>
        <label>模板名称<input name="name" required maxlength="128" disabled={saving()} /></label>
        <label>说明<input name="description" maxlength="2048" disabled={saving()} /></label>
      </Show>
      <Show when={props.source} fallback={<>
        <label>Compose YAML（镜像使用摘要）<textarea class={styles.yaml} rows="14" value={yaml()} required
          disabled={saving()} spellcheck={false} onInput={event => setYAML(event.currentTarget.value)} /></label>
        <label>或上传 Compose 文件<input type="file" accept=".yml,.yaml,.json" disabled={saving()} onChange={event => void upload(event.currentTarget)} /></label>
      </>}>{source => <p>从部署记录 {source().deployment} 读取 Compose。</p>}</Show>
      <details><summary>声明部署参数</summary>
        <label>端口，每行填写服务:索引（从 0 开始）<textarea name="ports" placeholder="web:0" rows="2" disabled={saving()} /></label>
        <label>环境变量，每行填写服务:变量名<textarea name="environment" placeholder="web:APP_URL" rows="2" disabled={saving()} /></label>
        <label>可绑定的卷，每行填写一个卷键<textarea name="volumes" placeholder="data" rows="2" disabled={saving()} /></label>
        <label>可绑定的网络，每行填写一个网络键<textarea name="networks" placeholder="frontend" rows="2" disabled={saving()} /></label>
      </details>
      <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
      <button type="submit" class="primary" disabled={saving()}>保存模板</button>
    </form>
  </section>;
}

export function TemplatesWorkspace(props: {
  route?: TemplateRoute; go: (path: string, replace?: boolean) => void; navigate: (event: MouseEvent, path: string) => void;
  confirmSession: () => Promise<void>;
}) {
  const [templates, setTemplates] = createSignal<Template[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [notice, setNotice] = createSignal('');
  const [query, setQuery] = createSignal('');
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const selected = () => {
    const route = props.route;
    return route && route.kind !== 'create' ? templates().find(item => item.id === route.id) : undefined;
  };
  const version = () => {
    const route = props.route;
    return route?.kind === 'deploy' ? selected()?.versions.find(item => item.version === route.version) : undefined;
  };
  const filtered = createMemo(() => templates().filter(item => [item.name, item.description].some(value => value.toLowerCase().includes(query().trim().toLowerCase()))));
  const requested = new URLSearchParams(location.search);
  const source = requested.get('project') && requested.get('deployment') ? {
    project: requested.get('project')!, deployment: requested.get('deployment')!,
  } : undefined;
  async function refresh() {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const response = await request<{ items: Template[] }>(templatesAPI, { signal: lifetime.signal });
      if (!lifetime.signal.aborted) setTemplates(response.items);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }
  onMount(() => void refresh());

  function saved(item: Template) {
    setTemplates(old => [...old.filter(current => current.id !== item.id), item]);
    setNotice('模板已保存。');
    props.go(templatesPath, true);
  }

  return <>
    <header class={styles.heading}>
      <h1>Compose 模板</h1>
      <Show when={props.route} fallback={<a href={templatesPath + '/new'} onClick={event => props.navigate(event, templatesPath + '/new')}>创建模板</a>}>
        <a href={templatesPath} onClick={event => props.navigate(event, templatesPath)}>返回模板列表</a>
      </Show>
    </header>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={issue()}><p role="alert" class="error">{issue()}</p></Show>
    <Switch fallback={<section class="panel">
      <div class={styles.toolbar}>
        <label>搜索模板<input type="search" value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
        <button type="button" disabled={loading()} onClick={() => void refresh()}>刷新</button>
      </div>
      <ul class={styles.versions}>
        <For each={filtered()} fallback={<li>{loading() ? '正在读取模板…' : '没有匹配的模板。'}</li>}>{item => {
          const add = templatesPath + '/' + encodeURIComponent(item.id) + '/versions/new';
          return <li>
            <strong>{item.name}</strong><p>{item.description}</p>
            <a href={add} onClick={event => props.navigate(event, add)}>上传新版本</a>
            <ol><For each={item.versions}>{version => {
              const path = templateVersionPath(item, version);
              return <li><a href={path} onClick={event => props.navigate(event, path)}>部署 v{version.version}</a>
                {' · '}{date.format(new Date(version.createdAt))}{' · '}<code>{version.digest}</code></li>;
            }}</For></ol>
          </li>;
        }}</For>
      </ul>
    </section>}>
      <Match when={props.route?.kind === 'create'}><TemplateEditor source={source} saved={saved} confirmSession={props.confirmSession} /></Match>
      <Match when={props.route?.kind === 'version'}>
        <Show when={selected()} fallback={<p role="status">{loading() ? '正在读取模板…' : '找不到模板。'}</p>}>
          {item => <TemplateEditor item={item()} saved={saved} confirmSession={props.confirmSession} />}
        </Show>
      </Match>
      <Match when={props.route?.kind === 'deploy'}>
        <Show when={version()} fallback={<p role="status">{loading() ? '正在读取模板…' : '找不到模板版本。'}</p>}>{entry =>
          <TemplateDeploy item={selected()!} version={entry()} go={props.go} confirmSession={props.confirmSession} />
        }</Show>
      </Match>
    </Switch>
  </>;
}
