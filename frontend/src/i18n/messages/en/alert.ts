import type chinese from '../zh-CN/alert';

export default {
  "alert.cpuThreshold": "CPU threshold (%)",
  "alert.memoryThreshold": "Memory threshold (%)",
  "alert.sustainedFor": "Time above threshold (seconds)",
  "alert.savedThresholds": "Alert thresholds saved.",
  "alert.resetPrompt": "Restore default alert thresholds?",
  "alert.resetDone": "Default thresholds restored.",
  "alert.removedTarget": "Notification target removed.",
  "alert.urlRule": "Enter an HTTP or HTTPS URL without credentials or a fragment.",
  "alert.addedTarget": "Notification target added.",
  "alert.loading": "Loading alert settings…",
  "alert.thresholds": "Alert thresholds",
  "alert.custom": "Using custom thresholds.",
  "alert.defaults": "Using default thresholds.",
  "alert.disabled": "Node monitoring is disabled. Notifications are inactive.",
  "alert.saveThresholds": "Save thresholds",
  "alert.restoreThresholds": "Restore default thresholds",
  "alert.addTarget": "Add notification target",
  "alert.empty": "No notification targets configured.",
  "alert.migrated": "Imported from environment",
  "alert.deleteTarget": "Delete notification target",
  "alert.url": "Webhook URL",
  "alert.stopReceiving": "will no longer receive alerts.",
  "alert.add": "Add",
  "alert.countTargets": "Notification targets ({count} / {limit})"
} as const satisfies Record<keyof typeof chinese, string>;
