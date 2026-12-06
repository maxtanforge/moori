import { DigestReferences } from '../../ui/components/DigestReferences';
import { SettingsTable } from '../../ui/components/SettingsTable';
import { createListPages, Pagination } from '../../ui/components/Pagination';
import { iMap } from '../../i18n/locales/generated/iMap';
import { useLocation } from '@solidjs/router';
import { useLeaveConfirmation } from '../../app/leaveConfirmation';
import { createFeedback } from '../../i18n/feedback';
import { PageHeader } from '../../ui/components/PageHeader';
import { dateFormatter, formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, Switch, Match, createMemo, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { TemplateDeploy } from '../../shared/templates/TemplateDeploy';
import { templateVersionPath, templatesAPI, templatesPath, type Template, type TemplateInput, type TemplateParameters, type TemplateRoute, type TemplateSource } from '../../shared/templates/template';
import styles from '../../shared/templates/Templates.module.css';

const maxCompose = 256 * 1024;
const date = dateFormatter({ dateStyle: 'medium', timeStyle: 'short' });

function TemplateEditor(props: {
  item?: Template; source?: TemplateSource; saved: (item: Template) => void; confirmSession: () => Promise<void>;
}) {
  const [yaml, setYAML] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  let dirty = false;
  const [issue, setIssue] = createFeedback();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  useLeaveConfirmation(() => dirty, () => t(iMap.compose.leaveTemplate));

  async function upload(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    setIssue('');
    if (file.size > maxCompose) {
      setIssue(() => t(iMap.compose.fileLimit));
      input.value = '';
      return;
    }
    const previous = yaml();
    try {
      const text = await file.text();
      if (lifetime.signal.aborted || input.files?.[0] !== file || yaml() !== previous) return;
      setYAML(text);
      dirty = true;
    } catch (cause) {
      if (!lifetime.signal.aborted) setIssue(() => describeError(cause));
    }
  }

  const save: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (saving()) return;
    const data = new FormData(event.currentTarget);
    const content = String(data.get('compose') || '');
    const field = (name: string) => String(data.get(name) || '').trim();
    const lines = (name: string) => field(name).split(/\r?\n/).map(text => text.trim()).filter(Boolean);
    const pairs = (name: string) => lines(name).map(text => {
      const fields = text.split(':').map(part => part.trim());
      if (fields.length !== 2 || !fields[0] || !fields[1]) throw new Error(t(iMap.compose.parameterFormat) + " " + text);
      return fields;
    });
    setSaving(true);
    setIssue('');
    try {
      const parameters: TemplateParameters = {
        ports: pairs('ports').map(([service, port]) => {
          if (!/^\d+$/.test(port) || !Number.isSafeInteger(Number(port))) throw new Error(t(iMap.compose.portIndex));
          return { service, port: Number(port) };
        }),
        environment: pairs('environment').map(([service, key]) => ({ service, key })),
        volumes: lines('volumes').map(key => ({ key })),
        networks: lines('networks').map(key => ({ key })),
      };
      if (!props.source && (!content.trim() || new TextEncoder().encode(content).length > maxCompose)) {
        throw new Error(t(iMap.compose.yamlLimit));
      }
      const body: TemplateInput = { parameters, ...(props.source ? { source: props.source } : { compose: content }) };
      if (!props.item) Object.assign(body, { name: field('name'), description: field('description') });
      const path = props.item ? templatesAPI + '/' + encodeURIComponent(props.item.id) + '/versions' : templatesAPI;
      const item = await request<Template>(path, { method: 'POST', body, signal: lifetime.signal });
      if (!lifetime.signal.aborted) {
        dirty = false;
        props.saved(item);
      }
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSaving(false);
    }
  };

  return <section class="panel">
    <h2>{props.item ? t(iMap.compose.uploadFor) + " " + props.item.name : t(iMap.compose.newTemplate)}</h2>
    <form class={styles.form} method="post" onSubmit={save} onInput={() => dirty = true}>
      <Show when={!props.item}>
        <label>{t(iMap.compose.templateName)}<input name="name" required maxlength="128" disabled={saving()} /></label>
        <label>{t(iMap.compose.description)}<input name="description" maxlength="2048" disabled={saving()} /></label>
      </Show>
      <Show when={props.source} fallback={<>
        <label>{t(iMap.compose.yamlDigest)}<textarea name="compose" class={styles.yaml} rows="14" value={yaml()} required
          disabled={saving()} spellcheck={false} onInput={event => setYAML(event.currentTarget.value)} /></label>
        <label>{t(iMap.compose.uploadFile)}<input type="file" accept=".yml,.yaml,.json" disabled={saving()} onChange={event => void upload(event.currentTarget)} /></label>
      </>}>{source => <p>{formatMessage(iMap.compose.fromDeployment, { deployment: source().deployment })}</p>}</Show>
      <details><summary>{t(iMap.compose.parameters)}</summary>
        <label>{t(iMap.compose.portParameters)}<textarea name="ports" placeholder="web:0" rows="2" disabled={saving()} /></label>
        <label>{t(iMap.compose.environmentParameters)}<textarea name="environment" placeholder="web:APP_URL" rows="2" disabled={saving()} /></label>
        <label>{t(iMap.compose.volumeParameters)}<textarea name="volumes" placeholder="data" rows="2" disabled={saving()} /></label>
        <label>{t(iMap.compose.networkParameters)}<textarea name="networks" placeholder="frontend" rows="2" disabled={saving()} /></label>
      </details>
      <Show when={issue()}><Notice>{issue()}</Notice></Show>
      <button type="submit" class="primary" disabled={saving()}>{t(iMap.compose.save)}</button>
    </form>
  </section>;
}

export function TemplatesWorkspace(props: {
  route?: TemplateRoute; go: (path: string, replace?: boolean) => void; navigate: (event: MouseEvent, path: string) => void;
  confirmSession: () => Promise<void>;
}) {
  const [templates, setTemplates] = createSignal<Template[]>([]);
  const [loading, setLoading] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [notice, setNotice] = createFeedback();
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
  const location = useLocation();
  const source = (search: string) => {
    const params = new URLSearchParams(search);
    const project = params.get('project');
    const deployment = params.get('deployment');
    return project && deployment ? { project, deployment } : undefined;
  };
  async function refresh() {
    if (loading()) return;
    setLoading(true);
    setIssue('');
    try {
      const response = await request<{ items: Template[] }>(templatesAPI, { signal: lifetime.signal });
      if (!lifetime.signal.aborted) setTemplates(response.items);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }
  onSettled(() => void refresh());

  function saved(item: Template) {
    setTemplates(old => [...old.filter(current => current.id !== item.id), item]);
    setNotice(() => t(iMap.compose.templateSaved));
    props.go(templatesPath, true);
  }

  const filteredPages = createListPages(filtered, query);
  return <>
    <PageHeader icon="compose" class={styles.heading} title={t(iMap.nav.templates)}>
      <Show when={props.route}>
        <a href={templatesPath} onClick={event => props.navigate(event, templatesPath)}>{t(iMap.compose.backTemplates)}</a>
      </Show>
    </PageHeader>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Switch fallback={<section class="panel">
      <div class="settings-list-tools">
        <input class="settings-resource-search" type="search" value={query()} aria-label={t(iMap.compose.searchTemplates)}
          placeholder={t(iMap.compose.searchTemplates)} onInput={event => setQuery(event.currentTarget.value)} />
        <div class="settings-list-actions">
          <button type="button" disabled={loading()} onClick={() => void refresh()}>{t(iMap.pipeline.refresh)}</button>
          <a class="primary action-link" href={templatesPath + '/new'} onClick={event => props.navigate(event, templatesPath + '/new')}>{t(iMap.compose.createTemplate)}</a>
        </div>
      </div>
      <SettingsTable class={styles.catalog} title={iMap.nav.templates} columns={[iMap.nav.templates, iMap.deploy.version, iMap.pipeline.actions]}>
        <For each={filteredPages.items()} fallback={<tr><td colspan="3">{loading() ? t(iMap.compose.loadingTemplates) : t(iMap.compose.noMatch)}</td></tr>}>{item => {
          const add = templatesPath + '/' + encodeURIComponent(item.id) + '/versions/new';
          return <tr><td>
            <div class="table-value"><strong>{item.name}</strong><Show when={item.description}><small>{item.description}</small></Show></div></td><td>
            <Show when={item.versions.length} fallback="—"><ul class={styles.catalogVersions}><For each={item.versions}>{version => {
              const path = templateVersionPath(item, version);
              return <li><a href={path} onClick={event => props.navigate(event, path)}>{t(iMap.compose.deployVersion)}{version.version}</a>
                <small>{date.format(new Date(version.createdAt))}</small><DigestReferences values={[version.digest]} /></li>;
            }}</For></ul></Show></td><td><a href={add} onClick={event => props.navigate(event, add)}>{t(iMap.compose.uploadVersion)}</a></td>
          </tr>;
        }}</For>
      </SettingsTable>
      <Show when={filteredPages.total() > 1}><Pagination pages={filteredPages} /></Show>
    </section>}>
      <Match when={props.route?.kind === 'create'}><Show when={{ search: location.search }} keyed>{entry =>
          <TemplateEditor source={source(entry.search)} saved={saved} confirmSession={props.confirmSession} />
        }</Show></Match>
      <Match when={props.route?.kind === 'version'}>
        <Show when={selected()} fallback={<p role="status">{loading() ? t(iMap.compose.loadingTemplates) : t(iMap.compose.missingTemplate)}</p>}>
          {item => <TemplateEditor item={item()} saved={saved} confirmSession={props.confirmSession} />}
        </Show>
      </Match>
      <Match when={props.route?.kind === 'deploy'}>
        <Show when={version()} fallback={<p role="status">{loading() ? t(iMap.compose.loadingTemplates) : t(iMap.compose.missingVersion)}</p>}>{entry =>
          <TemplateDeploy item={selected()!} version={entry()} go={props.go} confirmSession={props.confirmSession} />
        }</Show>
      </Match>
    </Switch>
  </>;
}
