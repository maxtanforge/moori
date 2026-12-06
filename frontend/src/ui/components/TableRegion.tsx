import type { ParentProps } from 'solid-js';

export function TableRegion(props: ParentProps<{ label: string; class?: string; fill?: boolean }>) {
  return <div class={['table-region', props.fill && 'workspace-scroll', props.class].filter(Boolean).join(' ')} role="region" aria-label={props.label} tabindex="0">{props.children}</div>;
}
