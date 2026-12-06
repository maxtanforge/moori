export const sections = ['overview', 'containers', 'compose', 'images', 'networks', 'volumes', 'host', 'monitor', 'operations', 'upgrades'] as const;
export type Section = typeof sections[number];

import { locale } from '../../i18n/locales';

export type Image = { id: string; full_id?: string; tags?: string[]; digests?: string[]; container_count?: number; size: number; created?: number; version?: string };
export type Compose = { name: string; services?: string[] };
export type Network = {
  id?: string; name: string; driver: string; subnets?: string[]; gateways?: string[];
  scope?: string; internal?: boolean; protected?: boolean; compose_project?: string; ref_count?: number;
};
export type Volume = {
  name: string; driver: string; ref_count?: number; scope?: string; mountpoint?: string; tmpfs?: boolean; known?: boolean; size?: number; capacity_bytes?: number;
};
export type Reference = { id: string; name?: string; state?: string; ipv4_address?: string; ipv6_address?: string };
export type ComposeFile = { path: string; content: string };
export type ComposeSource = { files?: ComposeFile[]; revision?: string; before?: string[]; after?: string[] };
export type ResourceResult = {
  resource_observed_at?: string; image_removed_at?: string; image_id?: string; image?: string; current_image_id?: string;
  image_references?: { tags?: string[]; digests?: string[] };
  volume?: Volume & { references?: Reference[] };
  network?: Network & { references?: Reference[] };
  compose_source?: ComposeSource; log?: string;
};
export type ResourceSection = 'images' | 'networks' | 'volumes' | 'compose';
export type Resource = Image | Network | Volume | Compose;
export type Change = { section: ResourceSection; key: string; value?: Resource; observed?: string };
export const imageKey = (image: Image) => image.full_id || image.id;
export const networkKey = (network: Network) => network.id || network.name;
export const resourceNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
export const fullID = /^[a-f0-9]{64}$/;
export const digestID = /^sha256:[a-f0-9]{64}$/;
export const composeNamePattern = /^[a-z0-9][a-z0-9_-]{0,127}$/;
export const managedCompose = /^moori-[a-f0-9]{32}$/;
export const builtInNetworks = new Set(['bridge', 'default', 'host', 'none', 'nat', 'ingress', 'docker_gwbridge']);

export function formatCPU(value?: number | null) {
  return value == null ? '—' : (value / 100).toLocaleString(locale(), { style: 'percent', maximumFractionDigits: 2 });
}

export function formatBytes(value?: number) {
  if (value === undefined) return '—';
  const unit = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const scale = value > 0 ? Math.max(0, Math.min(Math.floor(Math.log(value) / Math.log(1024)), unit.length - 1)) : 0;
  return `${(value / 1024 ** scale).toLocaleString(locale(), { maximumFractionDigits: 1 })} ${unit[scale]}`;
}
