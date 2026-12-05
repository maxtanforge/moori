import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup, onSettled } from 'solid-js';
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
    if (dirty && !window.confirm(t('compose.reloadSnapshot'))) return;
    setLoading(true);
    setIssue('');
    setPlan(undefined);
    try {
      const response = await request<Source>(endpoint, { signal: lifetime.signal });
      if (lifetime.signal.aborted) return;
      const definition = response.snapshot?.compose;
      if (response.state !== 'succeeded' || !definition?.services) throw new Error(t('compose.missingSnapshot'));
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

  onSettled(() => {
    void read();
    window.addEventListener('beforeunload', event => {
      if (dirty) { event.preventDefault(); event.returnValue = ''; }
    }, { signal: lifetime.signal });
    window.addEventListener('moori:leave-view', event => {
      if (dirty && !window.confirm(t('compose.leaveUnsubmitted'))) event.preventDefault();
    }, { signal: lifetime.signal });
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
    if (!previous || !current) throw new Error(t('compose.chooseService'));
    const text = (name: string) => String(form.get(name) || '');
    const mapping = (name: string) => {
      try {
        const value: unknown = JSON.parse(text(name) || '{}');
        if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
        return value;
      } catch { throw new Error(name + " " + t('compose.jsonRequired')); }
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
        throw new Error(t('compose.definitionLimit'));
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
        setIssue(() => t('compose.baselineChanged'));
      } else await report(cause);
    } finally {
      if (!lifetime.signal.aborted) setBusy(false);
    }
  }

  function vertical(value: unknown) {
    return Array.isArray(value) ? value.join('\n') : value && typeof value === 'object' ? Object.keys(value).join('\n') : '';
  }

  return <section class="panel" aria-label={t('compose.managedMaintenance')}>
    <header class={styles.heading}>
      <h2>{props.recreate ? t('compose.redeploy') : t('compose.editManaged')}</h2>
      <a href={back} onClick={event => props.navigate(event, back)}>{t('compose.backDeployment')}</a>
    </header>
    <Show when={source()}>{current => <p>{t('deploy.deploymentTarget')} {current().snapshot?.target} {t('compose.versionSuffix')} {current().release}</p>}</Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={source()} fallback={<p role="status">{loading() ? t('compose.loadingSnapshot') : t('compose.noEditableSnapshot')}</p>}>
      <form class={styles.form} method="post" onSubmit={validate} onInput={change}>
        <Show when={!props.recreate} fallback={<p>{t('compose.redeployImpact')}</p>}>
          <label>{t('compose.editMode')}<select value={mode()} disabled={busy()} onChange={event => {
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
                const parsed: Definition = JSON.parse(compose());
                if (!parsed.services || typeof parsed.services !== 'object') throw new Error();
                setDraft(parsed);
                if (!parsed.services[service()]) setService(Object.keys(parsed.services)[0] || '');
              } catch {
                setIssue(() => t('compose.yamlMode'));
                event.currentTarget.value = mode();
                return;
              }
            }
            setMode(next);
            setPlan(undefined);
          }}>
            <option value="service">{t('compose.byService')}</option><option value="definition">{t('compose.fullDefinition')}</option>
          </select></label>
          <Show when={mode() === 'service'} fallback={
            <label>{t('compose.fullCompose')}<textarea class={styles.yaml} rows="18" required value={compose()} disabled={busy()}
              onInput={event => setCompose(event.currentTarget.value)} /></label>
          }>
            <label>{t('compose.service')}<select value={service()} disabled={busy()} onChange={event => {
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
            <Show when={selected()}>{current => <>
              <label>{t('compose.imageDigest')}<input name="image" defaultValue={String(current().image || '')} required maxlength="512" disabled={busy()} /></label>
              <label>{t('compose.restartPolicy')}<input name="restart" defaultValue={String(current().restart || '')} placeholder="unless-stopped" disabled={busy()} /></label>
              <label>{t('compose.portsPerLine')}<textarea name="ports" rows="3" defaultValue={vertical(current().ports)} placeholder="8080:80/tcp" disabled={busy()} /></label>
              <label>{t('compose.volumesPerLine')}<textarea name="volumes" rows="3" defaultValue={vertical(current().volumes)} placeholder="data:/data:ro" disabled={busy()} /></label>
              <label>{t('compose.networksPerLine')}<textarea name="networks" rows="3" defaultValue={vertical(current().networks)} placeholder="frontend" disabled={busy()} /></label>
              <label>{t('compose.environmentJson')}<textarea name="environment" rows="4" defaultValue={JSON.stringify(current().environment || {}, null, 2)} disabled={busy()} /></label>
              <label>{t('compose.labelsJson')}<textarea name="labels" rows="3" defaultValue={JSON.stringify(current().labels || {}, null, 2)} disabled={busy()} /></label>
              <label>{t('compose.volumeDefinitions')}<textarea name="volumesDefinitions" rows="3" defaultValue={JSON.stringify(draft()?.volumes || {}, null, 2)} disabled={busy()} /></label>
              <label>{t('compose.networkDefinitions')}<textarea name="networksDefinitions" rows="3" defaultValue={JSON.stringify(draft()?.networks || {}, null, 2)} disabled={busy()} /></label>
            </>}</Show>
          </Show>
        </Show>
        <button class="primary" type="submit" disabled={busy() || loading()}>{t('compose.validate')}</button>
      </form>
    </Show>
    <Show when={plan()}>{value => <div class={styles.preview}>
      <h3>{t('compose.deploymentPreview')}</h3>
      <p>{t('pipeline.executor')} {value().preview.node.agent} {t('compose.targetSuffix')} {value().preview.target}</p>
      <dl class={styles.facts}><div><dt>{t('deploy.digest')}</dt><dd><code>{value().preview.snapshot_digest}</code></dd></div></dl>
      <details><summary>{t('compose.viewEffective')}</summary><pre class={styles.code}>{value().preview.compose}</pre></details>
      <button type="button" class="primary" disabled={busy()} onClick={() => void apply()}>{t('compose.confirmDeploy')}</button>
    </div>}</Show>
  </section>;
}
