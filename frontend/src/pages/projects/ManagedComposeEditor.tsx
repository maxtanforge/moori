import { iMap } from '../../i18n/locales/generated/iMap';
import { useLeaveConfirmation } from '../../app/leaveConfirmation';
import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { projectAPI, projectLink, requestKey } from '../../shared/projects/project';
import type { DeploymentNode } from '../../shared/templates/template';
import styles from '../../shared/templates/Templates.module.css';

type Definition = { services: Record<string, Record<string, unknown>>; [key: string]: unknown };
type Source = { id: string; state: string; release: string; snapshot?: { compose?: Definition; target?: string } };
type Input = { compose: string; force_recreate: boolean; node?: DeploymentNode };
type Plan = { compose: string; snapshot_digest: string; target: string; node: DeploymentNode };
const yamlLimit = 256 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

type Connection = 'ports' | 'volumes' | 'networks';

function structuredConnection(value: unknown) {
  if (Array.isArray(value)) return value.some(entry => typeof entry !== 'string');
  return !!value && typeof value === 'object';
}

function connectionText(value: unknown) {
  if (structuredConnection(value)) return JSON.stringify(value, null, 2);
  return Array.isArray(value) ? value.join('\n') : '';
}

export function ManagedComposeEditor(props: {
  project: string; id: string; recreate: boolean;
  confirmSession: () => Promise<void>; go: (path: string) => void; navigate: (event: MouseEvent, path: string) => void;
}) {
  const [source, setSource] = createSignal<Source>();
  const [draft, setDraft] = createSignal<Definition>();
  const [compose, setCompose] = createSignal('');
  const [mode, setMode] = createSignal<'service' | 'definition'>('service');
  const [service, setService] = createSignal('');
  let dirty = false;
  const [loading, setLoading] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [issue, setIssue] = createFeedback();
  const [plan, setPlan] = createSignal<{ before: Input; preview: Plan; key: string }>();
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  const endpoint = projectAPI(props.project) + '/deployments/' + encodeURIComponent(props.id);
  const back = projectLink(props.project, props.id);
  const selected = () => draft()?.services[service()];

  async function report(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(() => describeError(cause));
    if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
  }

  async function read() {
    if (loading() || busy()) return;
    if (dirty && !window.confirm(t(iMap.compose.reloadSnapshot))) return;
    setLoading(true);
    setIssue('');
    setPlan(undefined);
    try {
      const response = await request<Source>(endpoint, { signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      const definition = response.snapshot?.compose;
      if (response.state !== 'succeeded' || !definition?.services) throw new Error(t(iMap.compose.missingSnapshot));
      setSource(response);
      setDraft(structuredClone(definition));
      setCompose(JSON.stringify(definition, null, 2));
      setService(Object.keys(definition.services)[0] || '');
      dirty = false;
    } catch (cause) {
      await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setLoading(false);
    }
  }

  useLeaveConfirmation(() => dirty, () => t(iMap.compose.leaveUnsubmitted));
  onSettled(() => {
    void read();
  });

  function change() {
    dirty = true;
    setPlan(undefined);
    setIssue('');
  }

  function collect(form: FormData) {
    if (props.recreate) return '';
    if (mode() === 'definition') return compose();
    const previous = draft();
    const current = selected();
    if (!previous || !current) throw new Error(t(iMap.compose.chooseService));
    const text = (name: string) => String(form.get(name) || '');
    function json(name: string, original: unknown, label: string) {
      try {
        const value: unknown = JSON.parse(text(name) || (Array.isArray(original) ? '[]' : '{}'));
        if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(original)) throw new Error();
        return value;
      } catch {
        throw new Error(label + ' · ' + t(Array.isArray(original) ? iMap.compose.jsonArrayRequired : iMap.compose.jsonRequired));
      }
    }
    const serviceConfig = current;
    function connections(name: Connection, label: string) {
      const original = serviceConfig[name];
      if (text(name) === connectionText(original)) return original;
      return structuredConnection(original) ? json(name, original, label) : text(name).split(/\r?\n/).map(value => value.trim()).filter(Boolean);
    }
    const next = {
      ...previous,
      services: {
        ...previous.services,
        [service()]: { ...current, image: text('image').trim(), restart: text('restart'),
          ports: connections('ports', t(iMap.compose.portsPerLine)),
          volumes: connections('volumes', t(iMap.compose.volumesPerLine)),
          networks: connections('networks', t(iMap.compose.networksPerLine)),
          environment: json('environment', current.environment, t(iMap.inventory.env)),
          labels: json('labels', current.labels, t(iMap.inventory.labels)) },
      },
      volumes: json('volumesDefinitions', previous.volumes, t(iMap.compose.volumeDefinitions)),
      networks: json('networksDefinitions', previous.networks, t(iMap.compose.networkDefinitions)),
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
        throw new Error(t(iMap.compose.definitionLimit));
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
      dirty = false;
      props.go(projectLink(props.project, result.id));
    } catch (cause) {
      if (cause instanceof APIError && cause.status === 409) {
        setPlan(undefined);
        setIssue(() => t(iMap.compose.baselineChanged));
      } else await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }


  return <section class="panel" aria-label={t(iMap.compose.managedMaintenance)}>
    <header class="section-heading">
      <h2>{props.recreate ? t(iMap.compose.redeploy) : t(iMap.compose.editManaged)}</h2>
      <a href={back} onClick={event => props.navigate(event, back)}>{t(iMap.compose.backDeployment)}</a>
    </header>
    <Show when={source()}>{current => <p>{t(iMap.deploy.deploymentTarget)} {current().snapshot?.target} {t(iMap.compose.versionSuffix)} {current().release}</p>}</Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={source()} fallback={<p role="status">{loading() ? t(iMap.compose.loadingSnapshot) : t(iMap.compose.noEditableSnapshot)}</p>}>
      <form class={styles.form} method="post" onSubmit={validate} onInput={event => { if (!(event.target instanceof HTMLSelectElement)) change(); }}>
        <Show when={!props.recreate} fallback={<p>{t(iMap.compose.redeployImpact)}</p>}>
          <label>{t(iMap.compose.editMode)}<select value={mode()} disabled={busy()} onChange={event => {
            const next = event.currentTarget.value as 'service' | 'definition';
            if (next === 'definition') {
              try { collect(new FormData(event.currentTarget.form!)); }
              catch (cause) {
                setIssue(() => describeError(cause));
                event.currentTarget.value = mode();
                return;
              }
            }
            if (next === 'service') {
              try {
                const parsed: unknown = JSON.parse(compose());
                if (!record(parsed) || !record(parsed.services) || !Object.values(parsed.services).every(record) ||
                  !Object.keys(parsed.services).length) throw new Error();
                setDraft(parsed as Definition);
                if (!parsed.services[service()]) setService(Object.keys(parsed.services)[0]);
              } catch {
                setIssue(() => t(iMap.compose.yamlMode));
                event.currentTarget.value = mode();
                return;
              }
            }
            setMode(next);
            setPlan(undefined);
          }}>
            <option value="service">{t(iMap.compose.byService)}</option><option value="definition">{t(iMap.compose.fullDefinition)}</option>
          </select></label>
          <Show when={mode() === 'service'} fallback={
            <label>{t(iMap.compose.fullCompose)}<textarea class={styles.yaml} rows="18" required value={compose()} disabled={busy()}
              onInput={event => setCompose(event.currentTarget.value)} /></label>
          }>
            <label>{t(iMap.compose.service)}<select value={service()} disabled={busy()} onChange={event => {
              try {
                const data = new FormData(event.currentTarget.form!);
                collect(data);
                setService(event.currentTarget.value);
                setPlan(undefined);
              } catch (cause) {
                event.currentTarget.value = service();
                setIssue(() => describeError(cause));
              }
            }}><For each={Object.keys(draft()?.services || {})}>{name => <option value={name}>{name}</option>}</For></select></label>
            <Show when={service()} keyed>{name => {
              const current = () => draft()!.services[name];
              return <>
                <label>{t(iMap.compose.imageDigest)}<input name="image" defaultValue={String(current().image || '')} required maxlength="512" disabled={busy()} /></label>
                <label>{t(iMap.compose.restartPolicy)}<input name="restart" defaultValue={String(current().restart || '')} placeholder="unless-stopped" disabled={busy()} /></label>
                <label>{t(structuredConnection(current().ports) ? iMap.compose.portsJson : iMap.compose.portsPerLine)}
                  <textarea name="ports" rows="3" value={connectionText(current().ports)} placeholder={structuredConnection(current().ports) ? undefined : "8080:80/tcp"} disabled={busy()} />
                </label>
                <label>{t(structuredConnection(current().volumes) ? iMap.compose.volumesJson : iMap.compose.volumesPerLine)}
                  <textarea name="volumes" rows="3" value={connectionText(current().volumes)} placeholder={structuredConnection(current().volumes) ? undefined : "data:/data:ro"} disabled={busy()} />
                </label>
                <label>{t(structuredConnection(current().networks) ? iMap.compose.networksJson : iMap.compose.networksPerLine)}
                  <textarea name="networks" rows="3" value={connectionText(current().networks)} placeholder={structuredConnection(current().networks) ? undefined : "frontend"} disabled={busy()} />
                </label>
                <label>{t(Array.isArray(current().environment) ? iMap.compose.environmentListJson : iMap.compose.environmentJson)}<textarea name="environment" rows="4" defaultValue={JSON.stringify(current().environment || {}, null, 2)} disabled={busy()} /></label>
                <label>{t(Array.isArray(current().labels) ? iMap.compose.labelsListJson : iMap.compose.labelsJson)}<textarea name="labels" rows="3" defaultValue={JSON.stringify(current().labels || {}, null, 2)} disabled={busy()} /></label>
                <label>{t(iMap.compose.volumeDefinitions)}<textarea name="volumesDefinitions" rows="3" defaultValue={JSON.stringify(draft()?.volumes || {}, null, 2)} disabled={busy()} /></label>
                <label>{t(iMap.compose.networkDefinitions)}<textarea name="networksDefinitions" rows="3" defaultValue={JSON.stringify(draft()?.networks || {}, null, 2)} disabled={busy()} /></label>
              </>;
            }}</Show>
          </Show>
        </Show>
        <button class="primary" type="submit" disabled={busy() || loading()}>{t(iMap.compose.validate)}</button>
      </form>
    </Show>
    <Show when={plan()}>{value => <div class={styles.preview}>
      <h3>{t(iMap.compose.deploymentPreview)}</h3>
      <p>{t(iMap.pipeline.executor)} {value().preview.node.agent} {t(iMap.compose.targetSuffix)} {value().preview.target}</p>
      <dl class={styles.facts}><div><dt>{t(iMap.deploy.digest)}</dt><dd><code>{value().preview.snapshot_digest}</code></dd></div></dl>
      <details><summary>{t(iMap.compose.viewEffective)}</summary><pre class={styles.code}>{value().preview.compose}</pre></details>
      <button type="button" class="primary" disabled={busy()} onClick={() => void apply()}>{t(iMap.compose.confirmDeploy)}</button>
    </div>}</Show>
  </section>;
}
