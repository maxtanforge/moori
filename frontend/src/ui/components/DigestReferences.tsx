import { Show } from 'solid-js';
import styles from './DigestReferences.module.css';

export function DigestReferences(props: { values?: string[] }) {
  const text = () => props.values?.join('\n') || '';
  return <Show when={text()} fallback="—">{value =>
    <code class={styles.digests} title={value()}>{value()}</code>
  }</Show>;
}
