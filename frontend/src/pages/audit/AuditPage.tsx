import { t } from '../../i18n/locales';
import { iMap } from '../../i18n/locales/generated/iMap';
import { AuditTable } from '../../shared/audit/AuditTable';

export function AuditPage(props: { confirmSession: () => Promise<void> }) {
  return <>
    <h1>{t(iMap.nav.audit)}</h1>
    <section class="panel"><AuditTable endpoint="/api/v1/audit" title={t(iMap.nav.audit)} confirmSession={props.confirmSession} /></section>
  </>;
}
