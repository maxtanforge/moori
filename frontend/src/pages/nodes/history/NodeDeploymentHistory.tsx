import { createHistoryPage } from '../../../api/historyPage';
import { TableRegion } from '../../../ui/components/TableRegion';
import { Pagination } from '../../../ui/components/Pagination';
import { iMap } from '../../../i18n/locales/generated/iMap';
import { dateFormatter, t, translateCode } from '../../../i18n/locales';
import { Notice } from '../../../ui/components/Notice';
import { For, Show } from 'solid-js';
import { operationLabel } from '../../../shared/operations/nodeOperations';
import { deploymentLabel, projectLink } from '../../../shared/projects/project';
import styles from '../../../shared/projects/Projects.module.css';

type Run = { id: string; state: string; source: string; kind: string; created_at: string; image: string; release?: string; error?: string };
const sourceLabels = { ci: iMap.deploy.pipeline, webhook: iMap.nav.webhooks, manual: iMap.deploy.manual } as const;
const time = dateFormatter({ dateStyle: 'medium', timeStyle: 'medium' });

export function NodeDeploymentHistory(props: {
  endpoint: string; back: string; root: string; title: string; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const pages = createHistoryPage<Run>(() => props.endpoint, props.confirmSession);
  const { issue: error, loading: busy, load } = pages;
  const project = () => pages.records().project;
  const items = () => pages.records().items;

  return <section class="panel">
    <div class={'section-heading ' + styles.historyHeading}>
      <div>
        <a href={props.back} onClick={event => props.navigate(event, props.back)}>{t(iMap.deploy.backDetails)}</a>
        <h2>{props.title} · {t(iMap.deploy.history)}</h2>
      </div>
      <button type="button" disabled={busy()} onClick={() => void load()}>{t(iMap.pipeline.refreshHistory)}</button>
    </div>
    <Show when={error()}><Notice>{error()}</Notice></Show>
    <TableRegion fill class={styles.table + ' ' + styles.nodeHistory} label={t(iMap.deploy.history)}>
      <table><thead><tr><th>{t(iMap.operation.number)}</th><th>{t(iMap.inventory.image)}</th><th>{t(iMap.pipeline.source)}</th>
        <th>{t(iMap.pipeline.status)}</th><th>{t(iMap.operation.submitted)}</th></tr></thead>
        <tbody><For each={items()} fallback={<tr><td colspan="5">{busy() ? t(iMap.deploy.loadingHistory) : t(iMap.deploy.noHistory)}</td></tr>}>{run => {
          const link = () => run.kind === 'compose' && project() ? projectLink(project()!, run.id) : props.root + '/operations/' + encodeURIComponent(run.id);
          return <tr><td><a href={link()} title={run.id} aria-label={run.id} onClick={event => props.navigate(event, link())}>
            <code class={styles.historyFullID}>{run.id}</code><code class={styles.historyShortID}>{run.id.slice(-8)}</code>
          </a></td>
            <td class="table-text"><code class="table-value">{run.image || run.release || '—'}</code>
              <small class={styles.historyMetadata}>{translateCode(sourceLabels, run.source)} · {time.format(new Date(run.created_at))}</small>
            </td><td class="table-compact">{translateCode(sourceLabels, run.source)}</td>
            <td><span class="table-status">{run.kind === 'compose' ? deploymentLabel(run.state) : operationLabel(run.state)}</span>
              <Show when={run.error}><p class="error">{run.error}</p></Show></td>
            <td class="table-compact">{time.format(new Date(run.created_at))}</td></tr>;
        }}</For></tbody>
      </table>
    </TableRegion>
    <Pagination pages={pages} />
  </section>;
}
