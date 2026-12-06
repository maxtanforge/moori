import { iMap, type MessageKey } from '../../../i18n/locales/generated/iMap';
import { t, formatMessage } from '../../../i18n/locales';
import { For, Show, createSignal } from 'solid-js';
import styles from './ContainerEditor.module.css';

export type Mapping = Record<string, string | null>;
type Kind = 'environment' | 'labels';
type Row = { id: number; name: string; value: string; original: boolean; editable: boolean };
const titles: Record<Kind, MessageKey> = { environment: iMap.inventory.env, labels: iMap.inventory.labels };

function valid(key: string, kind: Kind) {
  return kind === 'environment' ? /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) : !!key && !/[ =\t\r\n\x00]/.test(key) &&
    !key.toLowerCase().startsWith('com.docker.');
}

export function mappingChanges(data: FormData, kind: Kind, baseline: Mapping = {}) {
  const all = (field: string) => data.getAll(kind + '.' + field).map(String);
  const names = all('name'), modes = all('mode'), values = all('value');
  const seen = new Set<string>();
  const updates: [string, string | null][] = [];
  names.forEach((name, index) => {
    const key = name.trim();
    if (!key || seen.has(key)) throw new Error(formatMessage(iMap.inventory.keyUnique, { field: t(titles[kind]) }));
    seen.add(key);
    if (modes[index] === 'keep') return;
    if (!valid(key, kind)) throw new Error(formatMessage(iMap.inventory.keyInvalid, { field: t(titles[kind]) }));
    if (modes[index] === 'remove') updates.push([key, null]);
    else if (baseline[key] !== values[index]) updates.push([key, values[index]]);
  });
  return Object.fromEntries(updates);
}

export function ConfigMapping(props: { kind: Kind; current?: Mapping; changed: () => void }) {
  let count = 0;
  const [rows, setRows] = createSignal<Row[]>(Object.entries(props.current || {}).map(([name, value]) => ({
    id: ++count, name, value: value ?? '', original: true, editable: valid(name, props.kind),
  })));
  const field = (key: string) => props.kind + '.' + key;
  return <fieldset class={styles.group}>
    <legend>{t(titles[props.kind])}</legend>
    <For each={rows()}>{row => {
      const [mode, setMode] = createSignal(row.original ? 'keep' : 'set');
      return <div class={styles.mapping}>
        <label>{t(iMap.inventory.name)}<input name={field('name')} defaultValue={row.name} readonly={row.original} required maxlength="256" /></label>
        <label>{t(iMap.inventory.value)}<textarea name={field('value')} rows="1" spellcheck={false} defaultValue={row.value} readonly={mode() !== 'set'}
          placeholder={row.original && !row.value ? t(iMap.inventory.notShown) : undefined} /></label>
        <Show when={row.original} fallback={<input name={field('mode')} value="set" type="hidden" />}>
          <label>{t(iMap.inventory.changeMode)}<select name={field('mode')} value={mode()} disabled={!row.editable} onChange={event => setMode(event.currentTarget.value)}>
            <option value="keep">{t(iMap.inventory.keep)}</option><option value="set">{t(iMap.inventory.update)}</option><option value="remove">{t(iMap.nodes.remove)}</option>
          </select></label>
          <Show when={!row.editable}><input name={field('mode')} value="keep" type="hidden" /></Show>
        </Show>
        <Show when={!row.original}><button type="button" onClick={() => {
          setRows(current => current.filter(item => item.id !== row.id)); props.changed();
        }}>{t(iMap.nodes.remove)}</button></Show>
      </div>;
    }}</For>
    <button type="button" onClick={() => {
      setRows(current => [...current, { id: ++count, name: '', value: '', original: false, editable: true }]);
      props.changed();
    }}>{props.kind === 'environment' ? t(iMap.inventory.addVariable) : t(iMap.inventory.addLabel)}</button>
  </fieldset>;
}
