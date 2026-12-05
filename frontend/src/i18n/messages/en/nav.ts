import type chinese from '../zh-CN/nav';

export default {
  "nav.nodes": "Docker nodes",
  "nav.targets": "Deployment environments",
  "nav.tokens": "Pipeline tokens",
  "nav.registries": "Image registries",
  "nav.projects": "Project deployments",
  "nav.users": "Users",
  "nav.audit": "Audit log",
  "nav.alerts": "Alert notifications",
  "nav.webhooks": "Webhooks",
  "nav.templates": "Compose templates",
  "nav.menu": "Menu",
  "nav.logout": "Sign out",
  "nav.skip": "Skip to content",
  "nav.console": "Console",
  "nav.runtime": "Infrastructure",
  "nav.delivery": "Delivery",
  "nav.system": "System",
  "nav.server": "Server",
  "nav.pageMissing": "Page not found"
} as const satisfies Record<keyof typeof chinese, string>;
