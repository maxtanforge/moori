import { Show, createEffect, onCleanup, type ParentProps } from 'solid-js';

type Props = ParentProps<{
  open: boolean;
  heading: string;
  title?: string;
  subject?: string;
  description?: string;
  pending?: boolean;
  dismiss: () => void;
}>;

export function Modal(props: Props) {
  let dialog!: HTMLDialogElement;
  let opener: HTMLElement | undefined;
  function restoreFocus() {
    if (opener?.isConnected) opener.focus();
    opener = undefined;
  }

  createEffect(() => props.open, open => {
    if (open && !dialog.open) {
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      queueMicrotask(() => {
        if (dialog.isConnected && props.open && !dialog.open) dialog.showModal();
      });
    } else if (!open && dialog.open) {
      dialog.close();
      restoreFocus();
    }
  });
  onCleanup(() => { if (dialog.open) dialog.close(); restoreFocus(); });

  const descriptionId = () => props.heading + '-description';
  return <dialog ref={dialog} class="modal" aria-labelledby={props.heading}
    aria-describedby={props.description ? descriptionId() : undefined}
    onCancel={event => { event.preventDefault(); if (!props.pending) props.dismiss(); }}
    onClose={() => { if (dialog.isConnected && !dialog.open && props.open) { restoreFocus(); props.dismiss(); } }}>
    <Show when={props.title}>{title => <header class="modal-heading">
      <h2 id={props.heading}>{title()}</h2>
      <Show when={props.subject}>{subject => <code class="modal-subject">{subject()}</code>}</Show>
      <Show when={props.description}>{description => <p id={descriptionId()} class="modal-description">{description()}</p>}</Show>
    </header>}</Show>
    {props.children}
  </dialog>;
}

export function ModalActions(props: ParentProps) {
  return <div class="modal-actions">{props.children}</div>;
}
