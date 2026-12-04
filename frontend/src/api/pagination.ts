import { request } from './client';

type Page<T> = { items: T[]; next?: string };

export async function readPages<T>(endpoint: string, signal: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let after = '';
  do {
    const page = await request<Page<T>>(`${endpoint}?after=${encodeURIComponent(after)}`, { signal });
    items.push(...page.items);
    after = page.next || '';
  } while (after);
  return items;
}
