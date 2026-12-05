import { Icon, type IconName } from './Icon';
import { Show, type ParentProps } from 'solid-js';

export function PageHeader(props: ParentProps<{ icon: IconName; title: string; description?: string; class?: string }>) {
  return <header class={props.class}>
    <div class="page-title"><span class="workspace-glyph"><Icon name={props.icon} /></span><div><h1>{props.title}</h1><Show when={props.description}>{text => <p class="muted">{text()}</p>}</Show></div></div>
    {props.children}
  </header>;
}
