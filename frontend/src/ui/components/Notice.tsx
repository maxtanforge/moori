import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

export function Notice(props: { children: JSX.Element; title?: string; tone?: 'error' | 'status' }) {
  return <p class={props.tone === 'status' ? 'muted' : 'error'}
    role={props.tone === 'status' ? 'status' : 'alert'}>
    <Show when={props.title}><strong class="notice-title">{props.title}</strong></Show>
    {props.children}
  </p>;
}
