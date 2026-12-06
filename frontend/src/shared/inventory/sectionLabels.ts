import type { IconName } from '../../ui/components/Icon';
import { iMap, type MessageKey } from '../../i18n/locales/generated/iMap';
import type { Section } from './resources';

export const sectionLabels: Record<Section, MessageKey> = {
  overview: iMap.inventory.nodeOverview, containers: iMap.pipeline.container, compose: iMap.inventory.composeProject, images: iMap.inventory.image,
  networks: iMap.compose.network, volumes: iMap.compose.volume, host: iMap.inventory.hostDocker, monitor: iMap.inventory.monitor, operations: iMap.inventory.history, upgrades: iMap.inventory.agentUpgrade,
};

export const sectionIcons: Record<Section, IconName> = {
  overview: 'home', containers: 'container', compose: 'compose', images: 'image', networks: 'network',
  volumes: 'volume', host: 'server', monitor: 'pulse', operations: 'history', upgrades: 'remote',
};

export const connectionLabels: Record<string, MessageKey> = {
  online: iMap.nodes.online, offline: iMap.nodes.offline, never_seen: iMap.nodes.neverSeen, disabled: iMap.nodes.disabled,
};
