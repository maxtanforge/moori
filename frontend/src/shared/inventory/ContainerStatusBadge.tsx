import { containerState, containerStatus, type Container } from './container';
import styles from './ContainerStatusBadge.module.css';

export function ContainerStatusBadge(props: { item: Pick<Container, 'state' | 'health'> }) {
  const status = () => containerStatus(props.item);
  return <span class={styles.badge} data-status={status().code} title={containerState(props.item)}>{status().label}</span>;
}
