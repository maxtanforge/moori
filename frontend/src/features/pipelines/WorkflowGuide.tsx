import { Show, createMemo, createSignal } from 'solid-js';
import type { Environment } from './data';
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
  const [notice, setNotice] = createSignal('');
  let code: HTMLPreElement | undefined;
  async function copy() {
    try {
      await navigator.clipboard.writeText(props.code);
      setNotice('已复制。');
    } catch {
      if (!code?.isConnected) return;
      code.focus();
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      setNotice('已选中内容，请使用复制快捷键。');
    }
  }
  return <div class={styles.workflow}>
    <div class={styles.actions}><strong>{props.title}</strong><button type="button" onClick={() => void copy()}>复制</button></div>
    <pre class={styles.code} ref={code} tabindex="0">{props.code}</pre>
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
    return '# 设置 MOORI_URL、MOORI_TOKEN、MOORI_DELIVERY_KEY 及推送后的镜像摘要。\n' +
      body.split('\n').map(line => line.slice(4)).join('\n');
  };

  return <div class={styles.workflow}>
    <h2>流水线部署</h2>
    <p>将 Moori 地址和令牌保存为 CI Secret <code>MOORI_URL</code> 和 <code>MOORI_TOKEN</code>，在镜像推送之后运行部署步骤。Runner 需要 curl、jq 和 sha256sum。</p>
    <Show when={isDeclaration()} fallback={<>
      <p>{props.target?.kind === 'compose' ?
        '流水线令牌需要此环境的发布并部署权限。默认读取 compose.yaml，镜像摘要通过 MOORI_IMAGE 或 MOORI_IMAGES 提供。' :
        '流水线令牌需要此环境的部署权限。将推送后的完整镜像引用和摘要写入 MOORI_IMAGE。可用 MOORI_ENVIRONMENT_JSON 和 MOORI_LABELS_JSON 更新容器配置。'}</p>
      <label>流水线平台<select value={provider()} onChange={event => setProvider(event.currentTarget.value)}>
        <option value="actions">GitHub 或 Gitea Actions</option><option value="shell">其他 CI（Shell）</option>
      </select></label>
      <p>其他 CI 应为每次发布设置稳定的 MOORI_DELIVERY_KEY。网络重试沿用原键。</p>
      <CopyBlock title="部署步骤" code={snippet()} />
    </>}>
      <p>为流水线令牌授予执行节点权限。将配置和脚本保存到应用仓库，首次发布后可在控制台查看环境与记录。</p>
      <Show when={!props.target}>
        <label>部署方式<select value={kind()} onChange={event => setKind(event.currentTarget.value as Environment['kind'])}>
          <option value="container">独立容器</option><option value="compose">Compose</option>
        </select></label>
      </Show>
      <CopyBlock title="deploy/moori.json" code={declaration()} />
      <a href="/moori-declare.sh" download="moori-declare.sh">下载部署脚本 moori-declare.sh</a>
      <CopyBlock title="Actions 部署步骤" code={declarationStep} />
      <p>Compose 默认读取 compose.yaml 的 web 服务。可通过 MOORI_COMPOSE_FILE 和 MOORI_SERVICE 调整，多服务的镜像摘要通过 MOORI_IMAGES 提供。</p>
    </Show>
  </div>;
}
