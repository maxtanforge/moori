import { createContext, onCleanup, useContext } from 'solid-js';

export const LeaveConfirmations = createContext<Set<() => boolean>>();

export function useLeaveConfirmation(
  shouldConfirm: () => boolean,
  message: () => string,
  shouldWarnOnUnload = shouldConfirm,
) {
  const confirmations = useContext(LeaveConfirmations)!;
  const confirm = () => !shouldConfirm() || window.confirm(message());
  function beforeUnload(event: BeforeUnloadEvent) {
    if (!shouldWarnOnUnload()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  confirmations.add(confirm);
  window.addEventListener('beforeunload', beforeUnload);
  onCleanup(() => {
    confirmations.delete(confirm);
    window.removeEventListener('beforeunload', beforeUnload);
  });
}
