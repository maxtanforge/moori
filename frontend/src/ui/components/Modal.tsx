import { createEffect, onCleanup, type ParentProps } from 'solid-js';

type Props = ParentProps<{
  open: boolean;
  heading: string;
  class?: string;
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
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
      restoreFocus();
    }
  });
  onCleanup(() => { if (dialog.open) dialog.close(); restoreFocus(); });

  return <dialog ref={dialog} class={props.class || 'modal'} aria-labelledby={props.heading}
    onCancel={event => { event.preventDefault(); if (!props.pending) props.dismiss(); }}>
    {props.children}
  </dialog>;
}
