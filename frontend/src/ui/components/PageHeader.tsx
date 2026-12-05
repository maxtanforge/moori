import { Show, type ParentProps } from 'solid-js';

export function PageHeader(props: ParentProps<{ title: string; description?: string; class?: string }>) {
  return <header class={props.class}>
    <div><h1>{props.title}</h1><Show when={props.description}>{text => <p class="muted">{text()}</p>}</Show></div>
    {props.children}
  </header>;
}
