import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { dateFormatter, t, translateCode } from '../../i18n/locales';
import { Notice } from '../../ui/components/Notice';
import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { operationLabel } from '../operations/nodeOperations';
import { deploymentLabel, projectLink } from './project';
import styles from './Projects.module.css';

type Run = { id: string; state: string; source: string; kind: string; created_at: string; image: string; release?: string; error?: string };
type Page = { items: Run[]; next?: string; project?: string };
const sourceLabels = { ci: iMap.deploy.pipeline, webhook: iMap.nav.webhooks, manual: iMap.deploy.manual } as const;
const time = dateFormatter({ dateStyle: 'medium', timeStyle: 'medium' });

export function NodeDeploymentHistory(props: {
  endpoint: string; back: string; root: string; title: string; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const [items, setItems] = createSignal<Run[]>([]);
  const [cursor, setCursor] = createSignal('');
  const [project, setProject] = createSignal('');
  const [error, setError] = createFeedback();
  const [busy, setBusy] = createSignal(false);
  let reader: AbortController | undefined;
  onCleanup(() => reader?.abort());

  async function load(endpoint: string, after = '') {
    reader?.abort();
    const controller = new AbortController();
    reader = controller;
    setBusy(true);
    setError('');
    try {
      const url = new URL(endpoint, location.origin);
      url.searchParams.set('after', after);
      const page = await request<Page>(url.pathname + url.search, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setItems(prior => after ? [...prior, ...page.items] : page.items);
      setCursor(page.next || '');
      setProject(page.project || '');
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  createEffect(() => props.endpoint, endpoint => {
    setItems([]);
    setCursor('');
    setProject('');
    void load(endpoint);
  });

  return <section class="panel">
    <a href={props.back} onClick={event => props.navigate(event, props.back)}>{t(iMap.deploy.backDetails)}</a>
    <h2>{props.title} · {t(iMap.deploy.history)}</h2>
    <button type="button" disabled={busy()} onClick={() => void load(props.endpoint)}>{t(iMap.pipeline.refreshHistory)}</button>
    <Show when={error()}><Notice>{error()}</Notice></Show>
    <ul class={styles.entries}>
      <For each={items()} fallback={<li>{busy() ? t(iMap.deploy.loadingHistory) : t(iMap.deploy.noHistory)}</li>}>{run => {
        const link = () => run.kind === 'compose' && project() ? projectLink(project(), run.id) : props.root + '/operations/' + encodeURIComponent(run.id);
        return <li>
          <a href={link()} onClick={event => props.navigate(event, link())}><code>{run.id}</code></a>
          <span>{run.kind === 'compose' ? deploymentLabel(run.state) : operationLabel(run.state)} · {translateCode(sourceLabels, run.source)} · {time.format(new Date(run.created_at))}</span>
          <Show when={run.image || run.release}><code>{run.image || run.release}</code></Show>
          <Show when={run.error}><p class="error">{run.error}</p></Show>
        </li>;
      }}</For>
    </ul>
    <Show when={cursor()}><button type="button" disabled={busy()} onClick={() => void load(props.endpoint, cursor())}>{t(iMap.common.more)}</button></Show>
  </section>;
}
