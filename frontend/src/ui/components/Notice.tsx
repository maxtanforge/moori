import type { JSX } from '@solidjs/web';

export function Notice(props: { children: JSX.Element; tone?: 'error' | 'status' }) {
  return <p class={props.tone === 'status' ? 'muted' : 'error'}
    role={props.tone === 'status' ? 'status' : 'alert'}>{props.children}</p>;
}
