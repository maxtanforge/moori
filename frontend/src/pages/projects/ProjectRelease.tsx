import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../api/client';
import { readPages } from '../../api/pagination';
import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { iMap } from '../../i18n/locales/generated/iMap';
import { environmentLink, pipelinePath } from '../../shared/pipelines/data';
import { projectAPI, requestKey, type CatalogItem } from '../../shared/projects/project';
import { Modal, ModalActions } from '../../ui/components/Modal';
import { Notice } from '../../ui/components/Notice';
import styles from '../../shared/projects/Projects.module.css';

type Selection = { target: string; release: string };

export function ProjectRelease(props: {
  project: string; refreshKey: number; platformAdmin: boolean; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void; accepted: (id: string) => void;
}) {
  const [targets, setTargets] = createSignal<CatalogItem[]>([]);
  const [releases, setReleases] = createSignal<CatalogItem[]>([]);
  const [target, setTarget] = createSignal('');
  const [release, setRelease] = createSignal('');
  const [readingTargets, setReadingTargets] = createSignal(true);
  const [readingReleases, setReadingReleases] = createSignal(false);
  const [targetIssue, setTargetIssue] = createFeedback();
  const [releaseIssue, setReleaseIssue] = createFeedback();
  const [submitIssue, setSubmitIssue] = createFeedback();
  const [review, setReview] = createSignal<Selection>();
  const [submitting, setSubmitting] = createSignal(false);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());

  const endpoint = projectAPI(props.project);
  const composeTargets = () => targets().filter(item => item.state !== 'container');
  const containers = () => targets().filter(item => item.state === 'container');
  const environment = () => containers().length === 1
    ? environmentLink({ project: props.project, target: containers()[0].id })
    : pipelinePath + '?' + new URLSearchParams({ project: props.project });
  const selectedRelease = () => releases().find(item => item.id === release());
  let targetRead: AbortController | undefined;
  let releaseRead: AbortController | undefined;
  let delivery: { target: string; release: string; key: string } | undefined;

  async function loadTargets(refreshVersions = false) {
    targetRead?.abort();
    const controller = new AbortController();
    targetRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    setReadingTargets(true);
    setTargetIssue('');
    try {
      const items = await readPages<CatalogItem>(endpoint + '/targets', signal);
      if (signal.aborted) return;
      setTargets(items);
      const available = items.filter(item => item.state !== 'container');
      const selected = target();
      if (!available.some(item => item.id === selected)) setTarget(available.length === 1 ? available[0].id : '');
      else if (refreshVersions) await loadReleases(selected, true);
    } catch (cause) {
      if (signal.aborted) return;
      setTargetIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!signal.aborted) setReadingTargets(false);
    }
  }

  async function loadReleases(id: string, preserve = false) {
    releaseRead?.abort();
    const previous = preserve ? release() : '';
    setReleaseIssue('');
    setReleases([]);
    setRelease('');
    setReadingReleases(!!id);
    if (!id) return;
    const controller = new AbortController();
    releaseRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    try {
      const items = await readPages<CatalogItem>(endpoint + '/targets/' + encodeURIComponent(id) + '/releases', signal);
      if (signal.aborted) return;
      const visible = items.filter(item => !item.id.startsWith('console-template-'));
      setReleases(visible);
      setRelease(visible.some(item => item.id === previous) ? previous : visible.length === 1 ? visible[0].id : '');
    } catch (cause) {
      if (signal.aborted) return;
      setReleaseIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!signal.aborted) setReadingReleases(false);
    }
  }

  createEffect(target, id => void loadReleases(id));
  createEffect(() => props.refreshKey, () => void loadTargets());

  function openReview() {
    if (!target() || !selectedRelease() || readingTargets() || readingReleases()) return;
    setSubmitIssue('');
    setReview({ target: target(), release: release() });
  }

  async function submit(selection: Selection) {
    if (submitting()) return;
    if (delivery?.target !== selection.target || delivery.release !== selection.release) {
      delivery = { ...selection, key: requestKey() };
    }
    setSubmitting(true);
    setSubmitIssue('');
    try {
      const accepted = await request<{ id: string }>(endpoint + '/deployments', {
        method: 'POST', body: selection, idempotencyKey: delivery.key, signal: lifetime.signal,
      });
      if (lifetime.signal.aborted) return;
      delivery = undefined;
      setReview(undefined);
      props.accepted(accepted.id);
    } catch (cause) {
      if (lifetime.signal.aborted) return;
      setSubmitIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    } finally {
      if (!lifetime.signal.aborted) setSubmitting(false);
    }
  }

  return <section class={'panel ' + styles.group} aria-labelledby="deploy-release">
    <div class="section-heading">
      <h2 id="deploy-release">{t(iMap.deploy.deployRelease)}</h2>
      <button type="button" disabled={readingTargets() || readingReleases()} onClick={() => void loadTargets(true)}>
        {t(target() ? iMap.deploy.refreshCatalog : iMap.deploy.refreshTargets)}
      </button>
    </div>
    <Show when={targetIssue()}><Notice>{targetIssue()}</Notice></Show>
    <Show when={!composeTargets().length && !targetIssue()}>
      <div class={styles.empty}>
        <p role="status">{readingTargets() ? t(iMap.deploy.loadingTargets) :
          containers().length ? t(iMap.deploy.containerTargetsHint) : t(iMap.deploy.missingTargetHint)}</p>
        <Show when={!readingTargets() && props.platformAdmin && containers().length}>
          <a href={environment()} onClick={event => props.navigate(event, environment())}>{t(iMap.deploy.openEnvironment)}</a>
        </Show>
      </div>
    </Show>
    <Show when={composeTargets().length}>
      <p class="muted">{t(iMap.deploy.releaseHelp)}</p>
      <form class={styles.releaseForm} method="post" onSubmit={event => { event.preventDefault(); openReview(); }}>
        <label>{t(iMap.deploy.deploymentTarget)}
          <select name="target" required value={target()} disabled={readingTargets()} onChange={event => setTarget(event.currentTarget.value)}>
            <Show when={composeTargets().length > 1}><option value="">{t(iMap.deploy.chooseTarget)}</option></Show>
            <For each={composeTargets()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select>
        </label>
        <label>{t(iMap.deploy.version)}
          <select name="release" required value={release()} disabled={!target() || readingReleases() || !releases().length}
            onChange={event => setRelease(event.currentTarget.value)}>
            <Show when={releases().length !== 1}>
              <option value="">{readingReleases() ? t(iMap.deploy.loadingReleases) :
                target() && !releases().length && !releaseIssue() ? t(iMap.deploy.noReleases) : t(iMap.deploy.chooseVersion)}</option>
            </Show>
            <For each={releases()}>{item => <option value={item.id}>{item.id}</option>}</For>
          </select>
        </label>
        <button type="submit" class="primary" disabled={readingTargets() || readingReleases() || !selectedRelease()}>{t(iMap.deploy.releaseAction)}</button>
      </form>
      <Show when={releaseIssue()}><Notice>{releaseIssue()}</Notice></Show>
      <Show when={target() && !readingReleases() && !releases().length && !releaseIssue()}>
        <div class={styles.empty}>
          <p role="status">{t(iMap.deploy.noReleaseHint)}</p>
          <Show when={props.platformAdmin}>
            <a href={pipelinePath + '?' + new URLSearchParams({ project: props.project })}
              onClick={event => props.navigate(event, event.currentTarget.getAttribute('href')!)}>{t(iMap.deploy.openEnvironment)}</a>
          </Show>
        </div>
      </Show>
      <Show when={containers().length}>
        <p class={styles.context}>{t(iMap.deploy.historyScope)}{' '}
          <Show when={props.platformAdmin}><a href={environment()} onClick={event => props.navigate(event, environment())}>{t(iMap.deploy.openEnvironment)}</a></Show>
        </p>
      </Show>
    </Show>
    <Show when={review()}>{selection =>
      <Modal open heading="confirm-project-deployment" pending={submitting()} dismiss={() => setReview(undefined)}>
        <h2 id="confirm-project-deployment">{t(iMap.deploy.confirmDeployment)}</h2>
        <dl class={styles.confirmFacts}>
          <div><dt>{t(iMap.deploy.project)}</dt><dd>{props.project}</dd></div>
          <div><dt>{t(iMap.deploy.deploymentTarget)}</dt><dd>{selection().target}</dd></div>
          <div><dt>{t(iMap.deploy.version)}</dt><dd>{selection().release}</dd></div>
          <Show when={selectedRelease()?.digest}>{digest => <div><dt>{t(iMap.deploy.digest)}</dt><dd><code>{digest()}</code></dd></div>}</Show>
        </dl>
        <Show when={submitIssue()}><Notice>{submitIssue()}</Notice></Show>
        <ModalActions>
          <button type="button" autofocus disabled={submitting()} onClick={() => setReview(undefined)}>{t(iMap.common.cancel)}</button>
          <button type="button" class="primary" disabled={submitting()} onClick={() => void submit(selection())}>
            {t(submitting() ? iMap.deploy.submitting : iMap.deploy.submit)}
          </button>
        </ModalActions>
      </Modal>
    }</Show>
  </section>;
}
