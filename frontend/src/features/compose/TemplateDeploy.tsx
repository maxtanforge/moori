import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createEffect, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { projectAPI, projectLink, requestKey, type CatalogItem, type Project } from '../deployments/project';
import { templatesAPI, type Adoption, type DeploymentNode, type Template, type TemplateParameters, type Version } from './template';
import styles from './Templates.module.css';

type Body = TemplateParameters & { project: string; target: string; node?: DeploymentNode };
type Preview = { compose: string; digest: string; snapshot_digest: string };
type ResourceCatalog = { volumes: string[]; networks: string[] };
type Inventory = {
  generation: number; overview?: {
    available: boolean; volumes?: { name: string; driver: string; scope?: string }[];
    networks?: { name: string; driver: string; scope?: string; protected?: boolean }[];
  };
};

export function TemplateDeploy(props: {
  item: Template; version: Version; adoption?: Adoption;
  confirmSession: () => Promise<void>; go: (path: string) => void;
}) {
  const [projects, setProjects] = createSignal<Project[]>([]);
  const [targets, setTargets] = createSignal<CatalogItem[]>([]);
  const [project, setProject] = createSignal('');
  const [target, setTarget] = createSignal('');
  const [node, setNode] = createSignal<DeploymentNode>();
  const [catalog, setCatalog] = createSignal<ResourceCatalog>();
  const [loadingResources, setLoadingResources] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [bindingIssue, setBindingIssue] = createFeedback();
  const [preview, setPreview] = createSignal<{ body: Body; result: Preview; key: string }>();
  const lifecycle = new AbortController();
  onCleanup(() => lifecycle.abort());
  const params = props.version.parameters;
  const resources = () => (params?.volumes?.length || 0) + (params?.networks?.length || 0);
  const endpoint = templatesAPI + '/' + encodeURIComponent(props.item.id) + '/versions/' + props.version.version;
  const adoptedNodeAvailable = () => !props.adoption || (node()?.agent === props.adoption.node.agent && node()?.generation === props.adoption.node.generation);
  let editing = 0;

  function invalidate() {
    editing++;
    setPreview(undefined);
    setIssue('');
  }

  async function report(cause: unknown, display: (text: string) => void = setIssue) {
    if (lifecycle.signal.aborted) return;
    display(describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  onSettled(() => {
    void readPages<Project>('/api/v1/projects', lifecycle.signal).then(items => {
      if (lifecycle.signal.aborted) return;
      setProjects(items);
      if (items.length === 1) setProject(items[0].id);
    }).catch(cause => report(cause));
  });

  createEffect(project, current => {
    setTargets([]);
    setTarget('');
    invalidate();
    if (!current) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const signal = AbortSignal.any([controller.signal, lifecycle.signal]);
    void readPages<CatalogItem>(projectAPI(current) + '/targets', signal).then(items => {
      if (signal.aborted) return;
      const valid = items.filter(item => item.state !== 'container');
      setTargets(valid);
      if (valid.length === 1) setTarget(valid[0].id);
    }).catch(cause => { if (!signal.aborted) void report(cause); });
  });

  createEffect(() => [project(), target()] as const, ([selectedProject, selectedTarget]) => {
    setNode(undefined);
    setCatalog(undefined);
    setBindingIssue('');
    setLoadingResources(false);
    invalidate();
    if (!selectedProject || !selectedTarget) return;
    const controller = new AbortController();
    onCleanup(() => controller.abort());
    const signal = AbortSignal.any([controller.signal, lifecycle.signal, AbortSignal.timeout(15000)]);
    setLoadingResources(true);
    void (async () => {
      try {
        const identity = await request<DeploymentNode>(projectAPI(selectedProject) + '/targets/' + encodeURIComponent(selectedTarget) + '/node', { signal });
        if (signal.aborted) return;
        setNode(identity);
        if (!adoptedNodeAvailable()) {
          setBindingIssue(() => t(iMap.compose.chooseOriginalNode));
          return;
        }
        if (!resources()) return;
        const inventory = await request<Inventory>('/api/v1/nodes/' + encodeURIComponent(identity.agent) + '/resources', { signal });
        if (signal.aborted) return;
        if (inventory.generation !== identity.generation || !inventory.overview?.available) {
          setBindingIssue(() => t(iMap.compose.noInventory));
          return;
        }
        setCatalog({
          volumes: (inventory.overview.volumes || []).filter(item => item.driver === 'local' && (!item.scope || item.scope === 'local')).map(item => item.name),
          networks: (inventory.overview.networks || []).filter(item => item.driver === 'bridge' && (!item.scope || item.scope === 'local') &&
            !item.protected && !['bridge', 'host', 'none'].includes(item.name)).map(item => item.name),
        });
      } catch (cause) {
        if (!controller.signal.aborted) await report(cause, setBindingIssue);
      } finally {
        if (!controller.signal.aborted && !lifecycle.signal.aborted) setLoadingResources(false);
      }
    })();
  });

  const validate: JSX.EventHandler<HTMLFormElement, SubmitEvent> = async event => {
    event.preventDefault();
    if (busy() || !project() || !target() || !adoptedNodeAvailable() || loadingResources()) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) || '');
    for (const kind of ['volumes', 'networks'] as const) {
      if ((params[kind] || []).some((item, index) => (item.required || props.adoption?.[kind]?.[item.key]) && !field(kind + index))) {
        setIssue(() => t(iMap.compose.checkResources));
        return;
      }
    }
    const makeResources = (kind: 'volumes' | 'networks') => (params[kind] || []).flatMap((item, index) => {
      const name = field(kind + index);
      return name ? [{ key: item.key, name }] : [];
    });
    const body: Body = {
      project: project(), target: target(),
      ports: (params.ports || []).flatMap((item, index) => {
        const value = field('port' + index).trim();
        return value ? [{ service: item.service, port: item.port, value }] : [];
      }),
      environment: (params.environment || []).flatMap((item, index) => {
        const value = field('env' + index);
        return value ? [{ service: item.service, key: item.key, value }] : [];
      }),
      volumes: makeResources('volumes'), networks: makeResources('networks'),
    };
    if (body.volumes?.length || body.networks?.length) body.node = node();
    invalidate();
    const revision = editing;
    setBusy(true);
    try {
      const result = await request<Preview>(endpoint + '/preview', { method: 'POST', body, signal: lifecycle.signal });
      if (lifecycle.signal.aborted || editing !== revision) return;
      if (!result.snapshot_digest) throw new Error(t(iMap.compose.noDigest));
      setPreview({ body, result, key: requestKey() });
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifecycle.signal.aborted) setBusy(false);
    }
  };

  async function deploy() {
    const plan = preview();
    if (!plan || busy()) return;
    setBusy(true);
    setIssue('');
    try {
      const result = await request<{ id: string }>(endpoint + '/deploy', {
        method: 'POST', idempotencyKey: plan.key, body: { ...plan.body, snapshot_digest: plan.result.snapshot_digest },
        signal: lifecycle.signal,
      });
      if (!lifecycle.signal.aborted) props.go(projectLink(plan.body.project, result.id));
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) {
        setPreview(undefined);
        setIssue(() => t(iMap.compose.targetChanged));
      } else await report(cause);
    } finally {
      if (!lifecycle.signal.aborted) setBusy(false);
    }
  }

  return <section class="panel" aria-label={t(iMap.compose.deployTemplate)}>
    <h2>{props.item.name} {t(iMap.compose.deployVersionSuffix)} {props.version.version}</h2>
    <form class={styles.form} method="post" onSubmit={validate} onInput={invalidate} onChange={invalidate}>
      <div class={styles.toolbar}>
        <label>{t(iMap.deploy.project)}<select name="project" required value={project()} disabled={busy()} onChange={event => setProject(event.currentTarget.value)}>
          <option value="">{t(iMap.compose.chooseProject)}</option><For each={projects()}>{item => <option value={item.id}>{item.id}</option>}</For>
        </select></label>
        <label>{t(iMap.deploy.deploymentTarget)}<select name="target" required value={target()} disabled={busy()} onChange={event => setTarget(event.currentTarget.value)}>
          <option value="">{t(iMap.compose.chooseTarget)}</option><For each={targets()}>{item => <option value={item.id}>{item.id}</option>}</For>
        </select></label>
      </div>
      <Show when={node()}>{bound => <p>{t(iMap.pipeline.executor)} {bound().agent} · {formatMessage(iMap.pipeline.nodeGeneration, { generation: bound().generation })}</p>}</Show>
      <Show when={bindingIssue()}><Notice>{bindingIssue()}</Notice></Show>
      <For each={params.ports}>{(item, index) =>
        <label>{item.service} {t(iMap.compose.portMapping)}<input name={'port' + index()} defaultValue={item.value || ''} maxlength="128" disabled={busy()} /></label>
      }</For>
      <For each={params.environment}>{(item, index) =>
        <label>{item.service} · {item.key}<input name={'env' + index()} maxlength="4096" autocomplete="off" disabled={busy()} /></label>
      }</For>
      <For each={['volumes', 'networks'] as const}>{kind => <For each={params[kind]}>{(item, index) => {
        const names = () => catalog()?.[kind] || [];
        const expected = props.adoption?.[kind]?.[item.key] || '';
        const required = item.required || !!expected;
        return <label>{kind === 'volumes' ? t(iMap.compose.existingVolume) : t(iMap.compose.existingNetwork)} · {item.key}
          <select name={kind + index()} required={required} disabled={busy() || !catalog()}
            value={names().includes(expected) ? expected : ''}>
            <option value="">{required ? t(iMap.compose.chooseResource) : t(iMap.compose.declaredResource)}</option>
            <For each={names()}>{name => <option value={name}>{name}</option>}</For>
          </select>
        </label>;
      }}</For>}</For>
      <Show when={props.version.secretServices && Object.keys(props.version.secretServices).length}>
        <p class="muted">{t(iMap.compose.secretsRequired)}</p>
      </Show>
      <button class="primary" type="submit" disabled={busy() || !project() || !target() || !adoptedNodeAvailable() || loadingResources()}>{t(iMap.compose.validate)}</button>
    </form>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={preview()}>{draft => <div class={styles.preview}>
      <h3>{t(iMap.compose.deploymentPreview)}</h3><p>{t(iMap.deploy.digest)} <code>{draft().result.snapshot_digest}</code></p>
      <pre class={styles.code} tabindex="0">{draft().result.compose}</pre>
      <button class="primary" type="button" disabled={busy()} onClick={() => void deploy()}>{t(iMap.compose.confirmDeploy)}</button>
    </div>}</Show>
  </section>;
}
