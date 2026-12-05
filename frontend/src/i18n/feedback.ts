import { createSignal } from 'solid-js';

// Resolve retained feedback at render time so switching language keeps the same operation and draft.
export function createFeedback() {
  const [feedback, setFeedback] = createSignal<{ render: () => string }>({ render: () => '' });
  function write(message: string | (() => string)) {
    setFeedback({ render: typeof message === 'string' ? () => message : message });
  }
  return [() => feedback().render(), write] as const;
}
