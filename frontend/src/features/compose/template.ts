export type TemplatePort = { service: string; port: number; value?: string };
export type TemplateEnv = { service: string; key: string; value?: string };
export type TemplateResource = { key: string; name?: string; required?: boolean };
export type TemplateParameters = { ports?: TemplatePort[]; environment?: TemplateEnv[]; volumes?: TemplateResource[]; networks?: TemplateResource[] };
export type Version = { version: number; digest: string; createdAt: string; parameters: TemplateParameters; secretServices?: Record<string, string[]> };
export type Template = { id: string; name: string; description: string; versions: Version[] };
export type TemplateSource = { project: string; deployment: string };
export type TemplateInput = { name?: string; description?: string; compose?: string; source?: TemplateSource; parameters: TemplateParameters };
export type TemplateRoute = { kind: 'create' } | { kind: 'version'; id: string } | { kind: 'deploy'; id: string; version: number };
export type DeploymentNode = { agent: string; generation: number };
export type Adoption = { node: DeploymentNode; volumes?: Record<string, string>; networks?: Record<string, string> };
export const templatesPath = '/ui/templates';
export const templatesAPI = '/api/v1/compose-templates';
export const templateVersionPath = (item: Template, version: Version) =>
  templatesPath + '/' + encodeURIComponent(item.id) + '/versions/' + version.version + '/deploy';
