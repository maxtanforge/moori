import { ContainerStatusBadge } from '../../../shared/inventory/ContainerStatusBadge';
import { DigestReferences } from '../../../ui/components/DigestReferences';
import { iMap, type MessageKey } from '../../../i18n/locales/generated/iMap';
import { createFeedback } from '../../../i18n/feedback';
import { TableRegion } from '../../../ui/components/TableRegion';
import { t, formatMessage, dateFormatter } from '../../../i18n/locales';
import { Modal, ModalActions } from '../../../ui/components/Modal';
import { Notice } from '../../../ui/components/Notice';
import type { JSX } from '@solidjs/web';
import { For, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { APIError, describeError, request } from '../../../api/client';
import { readPages } from '../../../api/pagination';
import { createNodeJob, type NodeCommand } from '../../../shared/operations/createNodeJob';
import { operationLabel, pending, submit, waitForOperation, type NodeIdentity } from '../../../shared/operations/nodeOperations';
import { matchingRegistries, type Registry } from '../../../shared/registries/registryScope';
import type { Container } from '../../../shared/inventory/container';
import { builtInNetworks, digestID, formatBytes, fullID, imageKey, managedCompose, networkKey, type Change, type Compose, type Image, type Network, type ResourceResult, type ResourceSection, type Volume } from '../../../shared/inventory/resources';
import { projectLink } from '../../../shared/projects/project';
import { VolumeGrants } from './VolumeGrants';
import { ImageTools } from './ImageTools';
import styles from './ResourceWorkspace.module.css';

const labels: Record<ResourceSection, MessageKey> = { images: iMap.inventory.image, networks: iMap.compose.network, volumes: iMap.compose.volume, compose: iMap.inventory.composeProject };

const deleteLabels: Record<ResourceSection, MessageKey> = {
  images: iMap.operation.deleteImage, networks: iMap.operation.deleteNetwork,
  volumes: iMap.operation.deleteVolume, compose: iMap.operation.deleteCompose,
};

const timestamp = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });

type Row = { key: string; name: string; cells: string[]; digests?: string[]; blocked: string; removal?: NodeCommand };
type Draft = { title: string; subject?: string; note?: string; mounts?: string[]; create?: 'network' | 'volume' | 'image'; command?: NodeCommand };

export function ResourceWorkspace(props: {
  section: ResourceSection; resource?: string; node: NodeIdentity; root: string;
  management: boolean; capabilities?: string[];
  containers: Container[]; volumes: Volume[]; networks: Network[]; images: Image[]; compose: Compose[];
  changed: (changes: Change[]) => void; confirmSession: () => Promise<void>;
  navigate: (event: MouseEvent, path: string) => void;
}) {
  const [query, setQuery] = createSignal('');
  const [draft, setDraft] = createSignal<Draft>();
  const [inspection, setInspection] = createSignal<ResourceResult>();
  const [inspectionError, setInspectionError] = createFeedback();
  const [inspecting, setInspecting] = createSignal(false);
  const [registries, setRegistries] = createSignal<Registry[]>([]);
  const [registryMessage, setRegistryMessage] = createSignal('');
  const [registryLoading, setRegistryLoading] = createSignal(false);
  const [image, setImage] = createSignal('');
  const [choice, setChoice] = createSignal('');
  const [tmpfs, setTmpfs] = createSignal(false);
  const [peer, setPeer] = createSignal('');
  const [formError, setFormError] = createFeedback();
  const [managedLink, setManagedLink] = createSignal('');
  const [managedIssue, setManagedIssue] = createFeedback();
  const job = createNodeJob<ResourceResult>(() => props.node, props.confirmSession);
  const lifetime = new AbortController();
  onCleanup(() => lifetime.abort());
  let registryRead: AbortController | undefined;
  let inspectRead: AbortController | undefined;

  const path = () => props.root + '/' + props.section;
  const enabled = (action: string) => props.management &&
    (props.node.id === 'local' || !!props.capabilities?.includes(action + '/1'));
  const attachedTo = (network: Network) => props.containers.filter(container => container.networks?.includes(network.name));
  const mountsVolume = (container: Container, volume: Volume) => container.mounts?.some(mount =>
    mount.type === 'volume' && (mount.name === volume.name || !mount.name && !!volume.mountpoint && mount.source === volume.mountpoint));
  const usesVolume = (volume: Volume) => props.containers.some(item => mountsVolume(item, volume));

  const rows = createMemo((): Row[] => {
    switch (props.section) {
      case 'images': return props.images.map(item => {
        const key = imageKey(item);
        const count = item.container_count;
        const used = props.containers.some(container => container.image_id === key);
        const status = used || count ? (count ? formatMessage(iMap.inventory.inUseCount, { count }) : t(iMap.inventory.inUse)) : count === 0 ? t(iMap.inventory.unused) : t(iMap.inventory.unconfirmed);
        const blocked = used || count ? t(iMap.inventory.imageInUse) :
          count === undefined ? t(iMap.inventory.imageUnknown) :
          (item.tags?.length || 0) > 1 ? t(iMap.inventory.extraTags) : '';
        return { key, name: item.tags?.[0] || item.id, digests: item.digests, cells: [item.id, item.digests?.join(t(iMap.common.listSeparator)) || '—', formatBytes(item.size), status, item.created ? timestamp.format(item.created * 1000) : '—'], blocked,
          removal: digestID.test(key) ? { action: 'image.delete', image_id: key } : undefined };
      });
      case 'networks': return props.networks.map(item => {
        const key = networkKey(item);
        const blocked = item.protected || builtInNetworks.has(item.name) || item.scope !== 'local' || item.driver !== 'bridge' ?
          t(iMap.inventory.bridgeOnly) : attachedTo(item).length ? t(iMap.inventory.networkInUse) : '';
        return { key, name: item.name, cells: [item.driver, item.scope || '—', item.subnets?.join(t(iMap.common.listSeparator)) || '—', item.gateways?.join(t(iMap.common.listSeparator)) || '—', item.internal === undefined ? '—' : t(item.internal ? iMap.inventory.yes : iMap.inventory.no)], blocked,
          removal: fullID.test(key) ? { action: 'network.delete', target: key } : undefined };
      });
      case 'volumes': return props.volumes.map(item => ({
        key: item.name, name: item.name, cells: [item.tmpfs ? 'tmpfs / ' + item.driver : item.driver, item.scope || '—', item.mountpoint || '—', formatBytes(item.known ? item.size : undefined), formatBytes(item.capacity_bytes), item.ref_count?.toString() || '—'],
        blocked: item.scope && item.scope !== 'local' ? t(iMap.inventory.localVolumesOnly) :
          item.ref_count || usesVolume(item) ? t(iMap.inventory.volumeInUse) : '',
        removal: { action: 'volume.delete', target: item.name },
      }));
      case 'compose': return props.compose.map(item => ({
        key: item.name, name: item.name, cells: [t(managedCompose.test(item.name) ? iMap.inventory.managedByMoori : iMap.inventory.sourceProject), item.services?.join(t(iMap.common.listSeparator)) || '—'],
        blocked: managedCompose.test(item.name) ? t(iMap.inventory.managedProject) : '',
        removal: { action: 'compose.remove', target: item.name },
      }));
    }
  });

  const filters = createMemo(() => {
    const text = query().trim().toLowerCase();
    return rows().filter(row => [row.key, row.name, ...row.cells].some(value => value.toLowerCase().includes(text)));
  });
  const selected = () => rows().find(row => row.key === props.resource);
  const selectedImage = () => props.images.find(item => imageKey(item) === props.resource);
  const selectedNetwork = () => props.networks.find(item => networkKey(item) === props.resource);
  const related = createMemo(() => {
    const id = props.resource;
    const inspected = inspection()?.network || inspection()?.volume;
    const key = (item: Container) => item.full_id || item.id;
    if (inspected) {
      const known = new Map(props.containers.map(item => [key(item), item]));
      return (inspected.references || []).map(ref => {
        const item = known.get(ref.id);
        return { id: ref.id, name: ref.name || item?.name || ref.id, state: ref.state || item?.state || '',
          health: item?.health, service: item?.compose_service, image: item?.image, ip: [ref.ipv4_address, ref.ipv6_address].filter(Boolean).join(' · ') };
      });
    }
    const volume = props.volumes.find(item => item.name === id);
    return props.containers.filter(item => {
      if (props.section === 'images') return item.image_id === id || !item.image_id && selectedImage()?.tags?.includes(item.image);
      if (props.section === 'compose') return item.compose_project === id;
      if (props.section === 'networks') return item.networks?.includes(selectedNetwork()?.name || '');
      return volume && mountsVolume(item, volume);
    }).map(item => ({ id: key(item), name: item.name, state: item.state, health: item.health, service: item.compose_service, image: item.image, ip: '' }));
  });
  const headers: Record<ResourceSection, MessageKey[]> = {
    images: [iMap.inventory.identifier, iMap.compose.imageDigest, iMap.inventory.size, iMap.inventory.usage, iMap.inventory.createdTime],
    networks: [iMap.inventory.driver, iMap.inventory.scope, iMap.inventory.subnet, iMap.inventory.gateway, iMap.inventory.internal],
    volumes: [iMap.inventory.driver, iMap.inventory.scope, iMap.inventory.mountpoint, iMap.inventory.usedSpace, iMap.inventory.capacity, iMap.inventory.references],
    compose: [iMap.inventory.management, iMap.compose.service],
  };
  const flexible = new Set<MessageKey>([iMap.inventory.mountpoint, iMap.inventory.subnet, iMap.inventory.gateway, iMap.compose.service, iMap.inventory.driver]);
  const columns = () => headers[props.section].map(key => t(key));

  const matches = createMemo(() => matchingRegistries(registries(), image()));
  const preferredRegistry = () => {
    const [first, second] = matches();
    return first && (!second || first.repository_prefix !== second.repository_prefix) ? first.id : '';
  };
  const registry = () => matches().some(item => item.id === choice()) ? choice() : preferredRegistry();
  const networkMutable = () => {
    const item = selectedNetwork();
    return item && !item.protected && !builtInNetworks.has(item.name) && item.scope === 'local' &&
      item.driver === 'bridge' && !!item.id && fullID.test(item.id);
  };
  const networkPeers = () => props.containers.filter(item => !item.compose_project && item.full_id && fullID.test(item.full_id));

  function resourceLink(id: string) {
    return path() + '/' + encodeURIComponent(id);
  }

  function open(value: Draft) {
    if (job.blocked()) return;
    job.clear();
    setDraft(value);
    setFormError('');
    setTmpfs(false);
  }

  function close() {
    registryRead?.abort();
    setDraft(undefined);
  }

  function openPull() {
    setImage('');
    setChoice('');
    setRegistryMessage('');
    open({ title: t(iMap.inventory.pullImage), create: 'image', note: t(iMap.inventory.pullTracking) });
    registryRead?.abort();
    const controller = new AbortController();
    registryRead = controller;
    setRegistryLoading(true);
    void readPages<Registry>('/api/v1/registries', AbortSignal.any([controller.signal, lifetime.signal])).then(next => {
      if (!controller.signal.aborted) setRegistries(next);
    }).catch(async error => {
      if (controller.signal.aborted || lifetime.signal.aborted) return;
      setRegistries([]);
      setRegistryMessage(t(iMap.inventory.sharedRegistryFailure));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    }).finally(() => { if (!controller.signal.aborted) setRegistryLoading(false); });
  }

  function openRemove(row: Row) {
    if (!row.removal || effectiveBlock(row) || !enabled(row.removal.action)) return;
    open({ title: t(deleteLabels[props.section]), subject: row.name, command: row.removal,
      mounts: props.section === 'compose' ? [...new Set(props.containers.filter(item => item.compose_project === row.key).flatMap(item => item.mounts || []).map(mount => mount.name || mount.source).filter((value): value is string => !!value))] : undefined,
      note: props.section === 'compose' ? t(iMap.inventory.removeProjectImpact) :
        props.section === 'volumes' ? t(iMap.inventory.removeVolumeImpact) : t(iMap.inventory.removeResourceImpact),
    });
  }

  async function inspect() {
    const selected = props.resource;
    const action = props.section === 'networks' ? 'network.inspect' : 'volume.inspect';
    if (!selected || !enabled(action)) return;
    inspectRead?.abort();
    const controller = new AbortController();
    inspectRead = controller;
    const signal = AbortSignal.any([controller.signal, lifetime.signal, AbortSignal.timeout(45000)]);
    setInspection(undefined);
    setInspectionError('');
    setInspecting(true);
    try {
      const initial = await submit<ResourceResult>(props.node, { action, target: selected }, signal);
      const result = await waitForOperation(props.node, initial, signal);
      if (result.state !== 'succeeded') throw new Error(result.error || t(iMap.inventory.readFailed));
      signal.throwIfAborted();
      setInspection(result.result);
    } catch (error) {
      if (controller.signal.aborted || lifetime.signal.aborted) return;
      setInspectionError(() => describeError(error));
      if (error instanceof APIError && error.status === 401) await props.confirmSession();
    } finally {
      if (inspectRead === controller && !controller.signal.aborted) setInspecting(false);
    }
  }

  createEffect(() => [props.resource, props.node.generation, props.section] as const, ([resource]) => {
    inspectRead?.abort();
    setInspection(undefined);
    setInspectionError('');
    setInspecting(false);
    setPeer('');
    if (resource && (props.section === 'networks' || props.section === 'volumes')) {
      void inspect();
    }
  });

  function changed(command: NodeCommand, result?: ResourceResult) {
    const observed = result?.resource_observed_at;
    const imageID = command.image_id;
    const imageResult = result?.image_references;
    const applied: Change[] = [];
    switch (command.action) {
      case 'image.delete':
      case 'image.untag':
        if (imageID && (command.action === 'image.delete' || result?.image_removed_at)) {
          applied.push({ section: 'images', key: imageID, observed: result?.image_removed_at });
        } else if (imageID && imageResult) {
          const previous = props.images.find(item => imageKey(item) === imageID);
          if (previous) applied.push({ section: 'images', key: imageID, value: { ...previous, tags: imageResult.tags, digests: imageResult.digests }, observed });
        }
        break;
      case 'image.tag': {
        const previous = props.images.find(item => imageKey(item) === imageID);
        if (previous && imageID && imageResult) applied.push({ section: 'images', key: imageID, value: { ...previous, tags: imageResult.tags, digests: imageResult.digests }, observed });
        break;
      }
      case 'compose.remove':
      case 'network.delete':
      case 'volume.delete':
        if (command.target) applied.push({ section: props.section, key: command.target, observed });
        break;
      case 'network.create':
        if (result?.network) applied.push({ section: 'networks', key: networkKey(result.network), value: result.network, observed });
        break;
      case 'volume.create':
        if (result?.volume) applied.push({ section: 'volumes', key: result.volume.name, value: result.volume, observed });
        break;
    }
    props.changed(applied);
    if (command.action === 'network.connect' || command.action === 'network.disconnect') void inspect();
  }

  async function readManaged(name: string) {
    setManagedIssue('');
    setManagedLink('');
    try {
      const source = await request<{ project: string; deployment: string }>(
        '/api/v1/nodes/' + encodeURIComponent(props.node.id) + '/compose-projects/' + encodeURIComponent(name),
        { signal: lifetime.signal },
      );
      if (!lifetime.signal.aborted && props.resource === name) setManagedLink(projectLink(source.project, source.deployment));
    } catch (cause) {
      if (lifetime.signal.aborted || props.resource !== name) return;
      setManagedIssue(() => describeError(cause));
      if (cause instanceof APIError && cause.status === 401) await props.confirmSession();
    }
  }

  const send: JSX.EventHandler<HTMLFormElement, SubmitEvent> = event => {
    event.preventDefault();
    const value = draft();
    if (!value || job.blocked()) return;
    if (value.command?.action.endsWith('.delete') || value.command?.action === 'compose.remove') {
      const row = rows().find(row => row.removal?.target === value.command?.target && row.removal?.image_id === value.command?.image_id);
      if (!row || effectiveBlock(row)) {
        setFormError(row ? effectiveBlock(row) : t(iMap.inventory.gone));
        return;
      }
    }
    const fields = new FormData(event.currentTarget);
    const name = String(fields.get('name') || '').trim();
    let command = value.command;
    if (value.create === 'network') command = { action: 'network.create', name };
    if (value.create === 'volume') command = { action: 'volume.create', name, ...(tmpfs() ? { tmpfs_size_mib: Number(fields.get('size')) } : {}) };
    if (value.create === 'image') {
      if (matches().length && !registry()) {
        setFormError(() => t(iMap.inventory.requireRegistry));
        return;
      }
      command = { action: 'image.pull', image: image().trim(), ...(registry() ? { registry_id: registry() } : {}) };
    }
    if (!command || !enabled(command.action)) return;
    const confirmed = command;
    close();
    void job.execute(confirmed, result => changed(confirmed, result),
      confirmed.action === 'image.pull' ? 21600000 : 240000);
  };

  const peerAttached = () => {
    const network = inspection()?.network;
    return network ? !!network.references?.some(item => item.id === peer()) :
      !!networkPeers().find(item => item.full_id === peer())?.networks?.includes(selectedNetwork()?.name || '');
  };

  const launchPeer = (connect: boolean) => {
    const item = selectedNetwork();
    const container = networkPeers().find(entry => entry.full_id === peer());
    if (!item?.id || !networkMutable() || !container || peerAttached() === connect) return;
    open({ title: connect ? t(iMap.inventory.attach) : t(iMap.inventory.detach), subject: container.name + ' · ' + item.name,
      command: { action: connect ? 'network.connect' : 'network.disconnect', target: item.id, container: container.full_id },
    });
  };
  const effectiveBlock = (row: Row) => {
    if (props.resource === row.key && (inspection()?.network?.ref_count || inspection()?.volume?.ref_count)) return t(iMap.inventory.resourceInUse);
    return row.blocked;
  };

  const removeControl = (row: Row) => <Show when={row.removal}>
    <button class={styles.danger} type="button" disabled={!!effectiveBlock(row) || !enabled(row.removal!.action) || job.blocked()}
      aria-label={t(iMap.inventory.delete) + " " + row.name} title={effectiveBlock(row) || undefined} onClick={() => openRemove(row)}>{t(iMap.inventory.delete)}</button>
  </Show>;

  return <section class={props.resource ? "panel" : "panel " + styles.catalog} aria-label={t(labels[props.section])}>
    <Show when={!props.resource} fallback={<>
      <a href={path()} onClick={event => props.navigate(event, path())}>{formatMessage(iMap.inventory.backList, { resource: t(labels[props.section]) })}</a>
      <Show when={selected()} fallback={<p role="status">{t(iMap.inventory.noResource)}</p>}>
        {row => <>
          <div class={styles.heading}><strong>{t(labels[props.section])}</strong>{removeControl(row())}</div>
          <Show when={effectiveBlock(row())}><p class="muted">{effectiveBlock(row())}</p></Show>
          <dl class={styles.facts}>
            <For each={columns()}>{(label, index) => <div><dt>{label}</dt><dd>{row().cells[index()]}</dd></div>}</For>
            <div><dt>{t(iMap.inventory.identifier)}</dt><dd><code>{row().key}</code></dd></div>
          </dl>
          <Switch>
            <Match when={props.section === 'images'}>
              <ImageTools image={selectedImage()} node={props.node} root={props.root} supports={enabled}
                changed={changed} navigate={props.navigate} confirmSession={props.confirmSession} />
              <Show when={selectedImage()?.digests?.length}><h3>{t(iMap.compose.imageDigest)}</h3>
                <ul><For each={selectedImage()?.digests}>{digest => <li><code>{digest}</code></li>}</For></ul>
              </Show>
            </Match>
            <Match when={props.section === 'compose'}>
              <Show when={managedCompose.test(row().key)}>
                <button type="button" onClick={() => void readManaged(row().key)}>{t(iMap.inventory.findDeployment)}</button>
                <a href={path() + '/' + encodeURIComponent(row().key) + '/deployments'}
                  onClick={event => props.navigate(event, path() + '/' + encodeURIComponent(row().key) + '/deployments')}>{t(iMap.deploy.history)}</a>
                <Show when={managedIssue()}><Notice>{managedIssue()}</Notice></Show>
                <Show when={managedLink()}>{path => <a href={path()} onClick={event => props.navigate(event, path())}>{t(iMap.inventory.openDeployment)}</a>}</Show>
              </Show>
              <Show when={!managedCompose.test(row().key)}>
                <a href={resourceLink(row().key) + '/edit'} onClick={event => props.navigate(event, resourceLink(row().key) + '/edit')}>{t(iMap.inventory.manageCompose)}</a>
              </Show>
            </Match>
            <Match when={props.section === 'networks' || props.section === 'volumes'}>
              <div class={styles.heading}><button type="button" disabled={inspecting() || !enabled(props.section === 'networks' ? 'network.inspect' : 'volume.inspect')} onClick={() => void inspect()}>{t(iMap.inventory.recheck)}</button></div>
              <Show when={inspectionError()}><Notice>{inspectionError()}</Notice></Show>
              <Show when={props.section === 'volumes' && !!props.node.generation && row().key + '/' + props.node.generation} keyed>{key =>
                <VolumeGrants node={props.node} volume={key.slice(0, key.lastIndexOf('/'))} confirmSession={props.confirmSession} />
              }</Show>
              <Show when={networkMutable() && networkPeers().length}>
                <div class={styles.toolbar}>
                  <label>{t(iMap.pipeline.standalone)}<select value={peer()} onChange={event => setPeer(event.currentTarget.value)}>
                    <option value="">{t(iMap.inventory.chooseContainer)}</option><For each={networkPeers()}>{item => <option value={item.full_id}>{item.name}</option>}</For>
                  </select></label>
                  <Show when={peer()}><Show when={peerAttached()}
                    fallback={<button type="button" disabled={!enabled('network.connect') || job.blocked()} onClick={() => launchPeer(true)}>{t(iMap.inventory.connect)}</button>}>
                    <button type="button" disabled={!enabled('network.disconnect') || job.blocked()} onClick={() => launchPeer(false)}>{t(iMap.inventory.disconnect)}</button>
                  </Show></Show>
                </div>
              </Show>
            </Match>
          </Switch>
          <section>
            <h3>{t(iMap.inventory.linkedContainers)}</h3>
            <TableRegion class={styles.table} label={t(iMap.inventory.linkedContainers)}>
              <table><thead><tr><th>{t(iMap.inventory.name)}</th><th>{t(iMap.pipeline.status)}</th><th>{t(iMap.compose.service)}</th><th>{t(iMap.inventory.image)}</th>
                <Show when={props.section === 'compose'}><th>{t(iMap.access.logs)}</th></Show></tr></thead>
                <tbody><For each={related()} fallback={<tr><td colspan={props.section === 'compose' ? 5 : 4}>{t(inspecting() ? iMap.inventory.inspecting : iMap.inventory.noReferences)}</td></tr>}>{item => {
                  const href = props.root + '/containers/' + item.id;
                  return <tr><td><Show when={fullID.test(item.id)} fallback={item.name}>
                    <a href={href} onClick={event => props.navigate(event, href)}>{item.name}</a></Show>
                    <Show when={item.ip}><small>{item.ip}</small></Show></td>
                    <td class="table-compact"><ContainerStatusBadge item={item} /></td><td>{item.service || '—'}</td><td class="table-text"><span class="table-value">{item.image || '—'}</span></td>
                    <Show when={props.section === 'compose'}><td class="table-compact"><Show when={fullID.test(item.id)}>
                      <a href={href + '/logs'} onClick={event => props.navigate(event, href + '/logs')}>{t(iMap.deploy.viewLogs)}</a></Show></td></Show></tr>;
                }}</For></tbody>
              </table>
            </TableRegion>
          </section>
        </>}
      </Show>
    </>}>
      <div class={styles.toolbar}>
        <label class={styles.filter}><input type="search" aria-label={formatMessage(iMap.inventory.searchResource, { resource: t(labels[props.section]) })} placeholder={formatMessage(iMap.inventory.searchResource, { resource: t(labels[props.section]) })} value={query()} onInput={event => setQuery(event.currentTarget.value)} /></label>
        <Switch>
          <Match when={props.section === 'images'}>
            <button class="primary" disabled={!enabled('image.pull') || job.blocked()} onClick={openPull}>{t(iMap.inventory.pullImage)}</button>
            <ImageTools node={props.node} root={props.root} supports={enabled}
              changed={changed} navigate={props.navigate} confirmSession={props.confirmSession} />
          </Match>
          <Match when={props.section === 'volumes'}><button class="primary" disabled={!enabled('volume.create') || job.blocked()} onClick={() => open({ title: t(iMap.inventory.createVolume), create: 'volume' })}>{t(iMap.inventory.createVolume)}</button></Match>
          <Match when={props.section === 'networks'}><button class="primary" disabled={!enabled('network.create') || job.blocked()} onClick={() => open({ title: t(iMap.inventory.createBridge), create: 'network' })}>{t(iMap.inventory.createNetwork)}</button></Match>
          <Match when={props.section === 'compose'}><a class="primary action-link" href={path() + '/new/create'} onClick={event => props.navigate(event, path() + '/new/create')}>{t(iMap.compose.newProject)}</a></Match>
        </Switch>
      </div>
      <TableRegion fill class={styles.table} label={formatMessage(iMap.inventory.resourceList, { resource: t(labels[props.section]) })}>
        <table data-catalog={props.section}><thead><tr><th>{t(labels[props.section])}</th><For each={columns()}>{heading => <th>{heading}</th>}</For><th>{t(iMap.pipeline.actions)}</th></tr></thead>
          <tbody><For each={filters()} fallback={<tr><td colspan={columns().length + 2}>{t(iMap.inventory.noResources)}</td></tr>}>
            {row => <tr>
              <td class="table-text"><a class="table-value" href={resourceLink(row.key)} onClick={event => props.navigate(event, resourceLink(row.key))}>{row.name}</a>
                <Show when={props.section === 'images'}><small class={styles.mobileSize}>{row.cells[2]}</small></Show>
              </td>
              <For each={row.cells}>{(cell,index) => {
                const field = () => headers[props.section][index()];
                return <td class={field() === iMap.compose.imageDigest ? styles.digestCell : flexible.has(field()) ? undefined : 'table-compact'}>
                  <Switch fallback={cell}>
                    <Match when={field() === iMap.inventory.identifier && digestID.test(row.key)}>
                      <code title={row.key}>{row.key.slice(7,19)}</code>
                    </Match>
                    <Match when={field() === iMap.compose.imageDigest}>
                      <DigestReferences values={row.digests} />
                    </Match>
                  </Switch>
                </td>;
              }}</For><td class="table-compact">{removeControl(row)}</td>
            </tr>}
          </For></tbody>
        </table>
      </TableRegion>
    </Show>
    <Show when={job.operation()}>{op => <div class={styles.job} role="status">
      <span>{operationLabel(op().state)} {op().waiting_reason}</span>
      <a href={props.root + '/operations/' + op().id} onClick={event => props.navigate(event, props.root + '/operations/' + op().id)}>{t(iMap.inventory.viewOperation)} <code>{op().id}</code></a>
      <Show when={pending(op()) && !job.busy()}><button type="button" onClick={job.resume}>{t(iMap.compose.resume)}</button></Show>
    </div>}</Show>
    <Show when={job.error()}><Notice>{job.error()}</Notice></Show>
    <Modal open={!!draft()} heading="resource-operation-heading" title={draft()?.title}
      subject={draft()?.subject} description={draft()?.note} dismiss={close}>
      <form onSubmit={send}>
        <Show when={draft()?.mounts?.length}><ul><For each={draft()?.mounts}>{mount => <li><code>{mount}</code> {t(iMap.inventory.keepSuffix)}</li>}</For></ul></Show>
        <Show when={draft()?.create === 'image'}>
          <label>{t(iMap.inventory.imageReference)}<input required maxlength="512" placeholder="docker.io/library/nginx:stable" value={image()}
            onInput={event => { setImage(event.currentTarget.value); setChoice(''); }} /></label>
          <Show when={registryMessage()}><p role="status" class="muted">{registryMessage()}</p></Show>
          <Show when={matches().length}>
            <label>{t(iMap.nav.registries)}<select value={registry()} required onChange={event => setChoice(event.currentTarget.value)}>
              <option value="">{t(iMap.inventory.sharedRegistry)}</option>
              <For each={matches()}>{item => <option value={item.id}>{item.name} · {item.host}{item.repository_prefix ? '/' + item.repository_prefix : ''} · {item.id}</option>}</For>
            </select></label>
          </Show>
        </Show>
        <Show when={draft()?.create === 'network' || draft()?.create === 'volume'}>
          <label>{t(iMap.inventory.name)}<input name="name" required maxlength="128" pattern="[A-Za-z0-9][A-Za-z0-9_.\-]*" /></label>
        </Show>
        <Show when={draft()?.create === 'volume'}>
          <label>{t(iMap.pipeline.type)}<select value={tmpfs() ? 'tmpfs' : 'local'} onChange={event => setTmpfs(event.currentTarget.value === 'tmpfs')}>
            <option value="local">{t(iMap.inventory.localVolume)}</option><option value="tmpfs">{t(iMap.inventory.memoryVolume)}</option>
          </select></label>
          <Show when={tmpfs()}><label>{t(iMap.inventory.sizeMiB)}<input name="size" type="number" min="1" max="1048576" step="1" required /></label></Show>
        </Show>
        <Show when={formError()}><Notice>{formError()}</Notice></Show>
        <ModalActions>
          <button type="button" autofocus onClick={close}>{t(iMap.common.cancel)}</button>
          <button type="submit" class={draft()?.command?.action.endsWith('delete') || draft()?.command?.action === 'compose.remove' ? 'danger' : 'primary'}
            disabled={registryLoading() && draft()?.create === 'image'}>{draft()?.create === 'image' ? t(iMap.inventory.confirmPull) : draft()?.create ? t(iMap.inventory.confirmCreate) :
              draft()?.command?.action.startsWith('network.') && !draft()?.command?.action.endsWith('delete') ? t(iMap.inventory.confirmOperation) : t(iMap.pipeline.confirmDelete)}</button>
        </ModalActions>
      </form>
    </Modal>
  </section>;
}
