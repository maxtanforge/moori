import type chinese from '../zh-CN/common';

export default {
  "common.cancel": "Cancel",
  "common.back": "Back",
  "common.save": "Save",
  "common.saved": "Saved",
  "common.unknown": "Unknown",
  "common.more": "Load more",
  "common.listSeparator": ", "
} as const satisfies Record<keyof typeof chinese, string>;
