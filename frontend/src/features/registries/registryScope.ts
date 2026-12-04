export type Registry = { id: string; name: string; host: string; repository_prefix?: string; enabled: boolean };

export function repositoryScope(reference: string) {
  let path = reference?.trim().split('@', 1)[0];
  if (!path || /^(sha256:)?[a-f0-9]{64}$/.test(path)) return;
  const slash = path.indexOf('/');
  const first = slash > 0 ? path.slice(0, slash).toLowerCase() : '';
  let host = 'docker.io';
  if (first === 'localhost' || /[.:]/.test(first)) {
    host = ['index.docker.io', 'registry-1.docker.io'].includes(first) ? 'docker.io' : first;
    path = path.slice(slash + 1);
  }
  path = path.replace(/:[^/]*$/, '');
  if (!path) return;
  if (host === 'docker.io' && !path.includes('/')) path = 'library/' + path;
  return { host, path };
}

export function matchingRegistries(registries: Registry[], reference: string) {
  const scope = repositoryScope(reference);
  if (!scope) return [];
  const { host, path } = scope;
  return registries.filter(item => item.enabled && item.host.toLowerCase() === host &&
    (!item.repository_prefix || path === item.repository_prefix || path.startsWith(item.repository_prefix + '/')),
  ).sort((a, b) => (b.repository_prefix?.length || 0) - (a.repository_prefix?.length || 0));
}
