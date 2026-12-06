import { createEffect, createMemo, createSignal } from 'solid-js';
import { iMap } from '../../i18n/locales/generated/iMap';
import { formatMessage, t } from '../../i18n/locales';

type Pages = { page: () => number; total: () => number | undefined; loading?: () => boolean;
  previous: () => void; next: () => void; hasNext: () => boolean };

export function Pagination(props: { pages: Pages }) {
  const pages = props.pages;
  return <div class="pagination">
    <button type="button" disabled={pages.loading?.() || pages.page() <= 1} onClick={pages.previous}>{t(iMap.operation.previous)}</button>
    <span aria-live="polite">{pages.total() ? formatMessage(iMap.operation.pageTotal, { page: pages.page(), total: pages.total()! }) :
      formatMessage(iMap.operation.page, { page: pages.page() })}</span>
    <button type="button" disabled={pages.loading?.() || !pages.hasNext()} onClick={pages.next}>{t(iMap.operation.next)}</button>
  </div>;
}

export function createListPages<T>(items: () => T[], filter: () => string) {
  const [position, setPosition] = createSignal(1);
  createEffect(filter, () => { setPosition(1); });
  const total = () => Math.max(1, Math.ceil(items().length / 20));
  const page = () => Math.min(position(), total());
  const go = (offset: number) => setPosition(page() + offset);
  return { items: createMemo(() => items().slice((page() - 1) * 20, page() * 20)), page, total,
    previous: () => go(-1), next: () => go(1), hasNext: () => page() < total() };
}
