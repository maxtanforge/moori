import type { ParentProps } from 'solid-js';

export function TableRegion(props: ParentProps<{ label: string; class?: string }>) {
  return <div class={props.class} role="region" aria-label={props.label} tabindex="0">{props.children}</div>;
}
