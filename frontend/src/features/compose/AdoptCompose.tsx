import { createFeedback } from '../../i18n/feedback';
import { formatMessage, t } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Show, createSignal, onCleanup } from 'solid-js';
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
  const [issue, setIssue] = createFeedback();
  const [result, setResult] = createSignal<Adopted>();
  const [template, setTemplate] = createSignal<Template>();
  const [deploy, setDeploy] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());

  async function report(cause: unknown) {
    if (lifetime.signal.aborted) return;
    setIssue(() => describeError(cause));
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
          name, description: formatMessage('compose.adoptDescription', { node: props.node.id, project: props.project }),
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
    return owners.length ? [published + '/' + protocol + ' · ' + owners.map(item => item.name).join(t('common.listSeparator'))] : [];
  });

  return <div class={styles.preview}>
    <h3>{t('compose.assessment')}</h3>
    <Show when={!result()}><button type="button" disabled={busy()} onClick={() => void assess()}>{t('compose.assess')}</button></Show>
    <Show when={issue()}><Notice>{issue()}</Notice></Show>
    <Show when={result()}>{adopted => <>
      <Show when={adopted().issues?.length}>
        <h3>{t('compose.conversionChanges')}</h3>
        <ul><For each={adopted().issues}>{item => <li>{item.service ? item.service + ' · ' : ''}{item.message}</li>}</For></ul>
      </Show>
      <Show when={adopted().compose} fallback={<p>{t('compose.noServices')}</p>}>
        <p>{t('compose.convertedServices')} {adopted().services?.join(t('common.listSeparator'))}</p>
        <details><summary>{t('compose.viewConversion')}</summary><pre class={styles.code} tabindex="0">{adopted().compose}</pre></details>
        <ul>
          <For each={adopted().volumes}>{name => <li>{t('compose.volume')} {name} · {props.volumes.some(item => item.name === name) ? t('compose.present') : t('compose.checkBeforeDeploy')}</li>}</For>
          <For each={adopted().networks}>{name => <li>{t('compose.network')} {name} · {props.networks.some(item => item.name === name) ? t('compose.present') : t('compose.checkBeforeDeploy')}</li>}</For>
          <For each={occupied()}>{port => <li>{t('compose.portInUse')} {port}</li>}</For>
        </ul>
        <Show when={template()} fallback={<form class={styles.form} method="post" onSubmit={save}>
          <label>{t('compose.templateName')}<input name="name" required maxlength="128" defaultValue={t('compose.adoptionPrefix') + props.project} disabled={busy()} /></label>
          <label><input type="checkbox" required /> {t('compose.reviewed')}</label>
          <button class="primary" type="submit" disabled={busy()}>{t('compose.saveTemplate')}</button>
        </form>}>{saved =>
          <div>
            <p role="status">{t('compose.adoptedTemplate')} {saved().name} {t('compose.saved')}</p>
            <ol>
              <li>{t('compose.originalTarget')}</li>
              <li>{t('compose.volumeCutover')}</li>
              <li>{t('compose.verifyCutover')}</li>
            </ol>
            <a href={templatesPath}>{t('compose.goTemplates')}</a>
            <Show when={saved().versions[0]}>{version => <>
              <button type="button" onClick={() => setDeploy(!deploy())}>{deploy() ? t('compose.hideDeploy') : t('compose.deploySaved')}</button>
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
