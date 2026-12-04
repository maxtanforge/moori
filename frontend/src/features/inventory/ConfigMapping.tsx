import { For, Show, createSignal } from 'solid-js';
import styles from './ContainerEditor.module.css';

export type Mapping = Record<string, string | null>;
type Kind = 'environment' | 'labels';
type Row = { id: number; name: string; value: string; original: boolean; editable: boolean };
const titles: Record<Kind, string> = { environment: '环境变量', labels: '标签' };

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
    if (!key || seen.has(key)) throw new Error(titles[kind] + '名称不能为空或重复。');
    seen.add(key);
    if (modes[index] === 'keep') return;
    if (!valid(key, kind)) throw new Error(titles[kind] + '名称不符合要求。');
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
    <legend>{titles[props.kind]}</legend>
    <For each={rows()}>{row => {
      const [mode, setMode] = createSignal(row.original ? 'keep' : 'set');
      return <div class={styles.mapping}>
        <label>名称<input name={field('name')} value={row.name} readonly={row.original} required maxlength="256" /></label>
        <Show when={row.original} fallback={<input name={field('mode')} value="set" type="hidden" />}>
          <label>处理方式<select name={field('mode')} value={mode()} disabled={!row.editable} onChange={event => setMode(event.currentTarget.value)}>
            <option value="keep">保留</option><option value="set">更新</option><option value="remove">移除</option>
          </select></label>
          <Show when={!row.editable}><input name={field('mode')} value="keep" type="hidden" /></Show>
        </Show>
        <label>值<textarea name={field('value')} rows="1" spellcheck={false} value={row.value} readonly={mode() !== 'set'}
          placeholder={row.original && !row.value ? '未显示' : undefined} /></label>
        <Show when={!row.original}><button type="button" onClick={() => {
          setRows(current => current.filter(item => item.id !== row.id)); props.changed();
        }}>移除</button></Show>
      </div>;
    }}</For>
    <button type="button" onClick={() => {
      setRows(current => [...current, { id: ++count, name: '', value: '', original: false, editable: true }]);
      props.changed();
    }}>{props.kind === 'environment' ? '添加变量' : '添加标签'}</button>
  </fieldset>;
}
