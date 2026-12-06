import { For, type ParentProps } from 'solid-js';
import { type MessageKey } from '../../i18n/locales/generated/iMap';
import { t } from '../../i18n/locales';
import { TableRegion } from './TableRegion';

export function SettingsTable(props: ParentProps<{ title: MessageKey; columns: MessageKey[]; class?: string }>) {
  return <TableRegion fill label={t(props.title)} class={props.class ? 'settings-table ' + props.class : 'settings-table'}><table>
    <thead><tr><For each={props.columns}>{key => <th scope="col">{t(key)}</th>}</For></tr></thead>
    <tbody>{props.children}</tbody>
  </table></TableRegion>;
}
