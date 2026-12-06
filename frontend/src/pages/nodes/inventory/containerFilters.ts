import { useSearchParams } from '@solidjs/router';

export function useContainerFilters() {
  const [params, setParams] = useSearchParams<{ q?: string; state?: string }>();
  function link(path: string) {
    const search = new URLSearchParams();
    if (params.q) search.set('q', params.q);
    if (params.state) search.set('state', params.state);
    return search.size ? path + '?' + search.toString() : path;
  }
  function update(name: 'q' | 'state', value: string) {
    setParams({ [name]: value || undefined }, { replace: true, scroll: false });
  }
  return { params, link, update };
}
