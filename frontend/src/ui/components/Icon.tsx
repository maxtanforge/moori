const paths = {
  start: 'M6 3l14 9-14 9z',
  stop: 'M5 5h14v14H5z',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18z',
  chevron: 'm7 10 5 5 5-5',
  refresh: 'M20 7v5h-5M4 17v-5h5M5 8a8 8 0 0 1 14-1l1 5M4 12l1 5a8 8 0 0 0 14-1',
  edit: 'M4 20l4-1 12-12-3-3L5 16z',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  next: 'M9 5l7 7-7 7',
  terminal: 'M5 7l5 5-5 5M12 17h7',
  deploy: 'M6 5h4l2 2h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 12h8M8 16h5',
  server: 'M4 4h16v7H4zM4 13h16v7H4zM8 8h.1M8 16h.1M13 8h4M13 16h4',
  settings: 'M4 6h4m4 0h8M8 4v4M4 12h9m4 0h3m-7-2v4M4 18h4m4 0h8m-12-2v4',
  image: 'M4 5h16v14H4zM4 15l5-5 5 5 2-2 4 4M15 8h.1',
  compose: 'M12 3 3 8l9 5 9-5-9-5zm-9 9 9 5 9-5m-18 4 9 5 9-5',
  key: 'M14 3a6 6 0 0 0-5.5 8.5L3 17v4h4v-3h3v-2l2.5-2.5A6 6 0 1 0 14 3zM16 7h.01',
  network: 'M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
  pulse: 'M3 12h4l3-6 4 12 3-6h4',
  logs: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6',
  workflow: 'M4 3h5v5H4zM15 9h5v5h-5zM4 16h5v5H4zM6.5 8v8m0-4.5H15',
  home: 'M4 12V4h7v8zM13 4h7v5h-7zM4 14h7v6H4zM13 11h7v9h-7z',
  container: 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3zm0 9v9M4 7.5l8 4.5 8-4.5',
  volume: 'M4 6c0-2 4-3 8-3s8 1 8 3-4 3-8 3-8-1-8-3zm0 0v12c0 2 4 3 8 3s8-1 8-3V6M4 12c0 2 4 3 8 3s8-1 8-3',
  history: 'M3 4v5h5M3.5 9a9 9 0 1 1-.3 5M12 7v5l3 2',
  remote: 'M5 6h14v10H5zM3 19h18M9 10h6M12 7v6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  logout: 'M10 17l5-5-5-5M15 12H3M14 4h5a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-5',
  online: 'M4 12l5 5L20 6',
  offline: 'M6 12h12',
} as const;

export type IconName = keyof typeof paths;

export function Icon(props: { name: IconName }) {
  return <svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24">
    <path d={paths[props.name]} />
  </svg>;
}
