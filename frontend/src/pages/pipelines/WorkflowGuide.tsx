import { iMap } from '../../i18n/locales/generated/iMap';
import { createFeedback } from '../../i18n/feedback';
import { t } from '../../i18n/locales';
import { Show, createMemo, createSignal } from 'solid-js';
import type { Environment } from '../../shared/pipelines/data';
import { actionsDeployStep } from './workflow';
import styles from './PipelineEnvironment.module.css';

const declarationStep = [
  '- name: Deploy with Moori',
  '  env:',
  '    MOORI_URL: ${{ secrets.MOORI_URL }}',
  '    MOORI_TOKEN: ${{ secrets.MOORI_TOKEN }}',
  '    MOORI_ENVIRONMENT_JSON: ${{ secrets.MOORI_ENVIRONMENT_JSON }}',
  '    MOORI_LABELS_JSON: ${{ secrets.MOORI_LABELS_JSON }}',
  '  run: sh deploy/moori-declare.sh',
].join('\n');

function CopyBlock(props: { title: string; code: string }) {
  const [notice, setNotice] = createFeedback();
  let disclosure: HTMLDetailsElement | undefined;
  let code: HTMLPreElement | undefined;
  async function copy() {
    try {
      await navigator.clipboard.writeText(props.code);
      setNotice(() => t(iMap.pipeline.copied));
    } catch {
      if (!code?.isConnected) return;
      if (disclosure) disclosure.open = true;
      code.focus();
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      setNotice(() => t(iMap.pipeline.copySelected));
    }
  }
  return <div class={styles.workflow}>
    <div class={styles.snippet}><details ref={disclosure}><summary>{props.title}</summary>
      <pre class={styles.code} ref={code} tabindex="0">{props.code}</pre></details>
      <button type="button" aria-label={t(iMap.pipeline.copy) + ' · ' + props.title} onClick={() => void copy()}>{t(iMap.pipeline.copy)}</button></div>
    <Show when={notice()}><p role="status">{notice()}</p></Show>
  </div>;
}

export function WorkflowGuide(props: { target?: Environment }) {
  const [provider, setProvider] = createSignal('actions');
  const [kind, setKind] = createSignal<Environment['kind']>(props.target?.kind || 'container');
  const isDeclaration = () => !props.target || !!props.target.declaration_source;
  const declaration = createMemo(() => {
    const target = props.target;
    return JSON.stringify({
      project: target?.project || 'my-app',
      target: target?.target || 'my-app-production',
      node: target?.node || 'local',
      kind: kind(),
      ...(kind() === 'container' ? { container: target?.container || 'my-app', repository: target?.repository || 'ghcr.io' } : {}),
    }, null, 2);
  });
  const snippet = () => {
    if (!props.target) return '';
    const actions = actionsDeployStep(props.target);
    if (provider() !== 'shell') return actions;
    const body = actions.split('  run: |\n')[1];
    return '# ' + t(iMap.pipeline.shellComment) + '\n' +
      body.split('\n').map(line => line.slice(4)).join('\n');
  };

  return <div class={styles.workflow}>
    <h2>{t(iMap.pipeline.deployPipeline)}</h2>
    <p>{t(iMap.pipeline.ciVariables)}</p>
    <Show when={isDeclaration()} fallback={<>
      <p>{props.target?.kind === 'compose' ?
        t(iMap.pipeline.composeSecrets) :
        t(iMap.pipeline.containerSecrets)}</p>
      <label>{t(iMap.pipeline.provider)}<select value={provider()} onChange={event => setProvider(event.currentTarget.value)}>
        <option value="actions">{t(iMap.pipeline.actionsProvider)}</option><option value="shell">{t(iMap.pipeline.shellProvider)}</option>
      </select></label>
      <p>{t(iMap.pipeline.deliveryKeyHint)}</p>
      <CopyBlock title={t(iMap.pipeline.steps)} code={snippet()} />
    </>}>
      <p>{t(iMap.pipeline.declarationHelp)}</p>
      <Show when={!props.target}>
        <label>{t(iMap.pipeline.deploymentKind)}<select value={kind()} onChange={event => setKind(event.currentTarget.value as Environment['kind'])}>
          <option value="container">{t(iMap.pipeline.standalone)}</option><option value="compose">Compose</option>
        </select></label>
      </Show>
      <CopyBlock title="deploy/moori.json" code={declaration()} />
      <a href="/moori-declare.sh" download="moori-declare.sh">{t(iMap.pipeline.downloadScript)}</a>
      <CopyBlock title={t(iMap.pipeline.actionsSteps)} code={declarationStep} />
      <p>{t(iMap.pipeline.composeFilesHint)}</p>
    </Show>
  </div>;
}
