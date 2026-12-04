import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from 'solid-js';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { formatBytes } from '../inventory/resources';
import styles from './MonitorWorkspace.module.css';

type MetricKey = 'cpu_percent' | 'memory_bytes' | 'memory_limit_bytes' | 'disk_used_bytes' | 'disk_total_bytes' |
  'rx_bytes_sec' | 'tx_bytes_sec' | 'read_bytes_sec' | 'write_bytes_sec';
export type Point = { at: string } & Partial<Record<MetricKey, number>>;
export type Timeline = { at: string; kind: string; label: string };
export type ChartData = { from: string; until: string; step_seconds: number; points: Point[]; events?: Timeline[] };
type Metric = { title: string; keys: [MetricKey, string][]; format: (value: number) => string };
const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });
const axis = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const rate = (value: number) => formatBytes(value) + '/s';
export const metrics: Metric[] = [
  { title: 'CPU 使用率', keys: [['cpu_percent', 'CPU']], format: value => value.toLocaleString('zh-CN', { maximumFractionDigits: 1 }) + '%' },
  { title: '内存', keys: [['memory_bytes', '使用'], ['memory_limit_bytes', '上限']], format: formatBytes },
  { title: '磁盘', keys: [['disk_used_bytes', '使用'], ['disk_total_bytes', '总容量']], format: formatBytes },
  { title: '网络速率', keys: [['rx_bytes_sec', '接收'], ['tx_bytes_sec', '发送']], format: rate },
  { title: '磁盘 I/O', keys: [['read_bytes_sec', '读'], ['write_bytes_sec', '写']], format: rate },
];

export function MonitorChart(props: { metric: Metric; history: ChartData }) {
  const [selected, setSelected] = createSignal<number>();
  const [zoomed, setZoomed] = createSignal(false);
  let plot: uPlot | undefined;
  let surface: HTMLDivElement | undefined;
  let updating = false;
  const colors = ['#06795c', '#7653a3'] as const;
  const from = () => Date.parse(props.history.from) / 1000;
  const until = () => Date.parse(props.history.until) / 1000;
  const values = createMemo(() => {
    const all = props.history.points.map(item => ({ ...item, time: Date.parse(item.at) / 1000 }))
      .filter(item => item.time >= from() && item.time <= until())
      .sort((first, second) => first.time - second.time);
    const gap = Math.max(45, props.history.step_seconds * 1.5);
    const times: number[] = [];
    const series: (number | null)[][] = props.metric.keys.map(() => []);
    let last = 0;
    for (const item of all) {
      if (last && item.time - last > gap) {
        times.push((last + item.time) / 2);
        series.forEach(column => column.push(null));
      }
      times.push(item.time);
      props.metric.keys.forEach(([key], index) => {
        const value = item[key];
        series[index].push(typeof value === 'number' && Number.isFinite(value) ? value : null);
      });
      last = item.time;
    }
    return [times, ...series] as uPlot.AlignedData;
  });
  const sample = () => {
    const [times, ...series] = values();
    const index = selected();
    if (index !== undefined) {
      const matching = times.indexOf(index);
      if (matching >= 0) return matching;
    }
    for (let i = times.length - 1; i >= 0; i--) {
      if (series.some(column => column[i] != null)) return i;
    }
    return -1;
  };

  onMount(() => {
    if (!surface) return;
    const observer = new ResizeObserver(entries => {
      const width = Math.round(entries[0]?.contentRect.width || 0);
      if (width > 0 && plot && plot.width !== width) plot.setSize({ width, height: 185 });
    });
    plot = new uPlot({
      width: surface.clientWidth || 500,
      height: 185,
      legend: { show: false },
      cursor: { drag: { x: true, y: false } },
      scales: { x: { time: true, range: () => [from(), until()] } },
      axes: [
        { size: 32, stroke: '#586779', values: (_plot, ticks) => ticks.map(value => axis.format(value * 1000)) },
        { size: 72, stroke: '#586779', values: (_plot, ticks) => ticks.map(value => props.metric.format(value)) },
      ],
      series: [{}, ...props.metric.keys.map(([, label], index) => ({
        label, stroke: colors[index % colors.length], width: 2, spanGaps: false, points: { size: 7 },
      }))],
      hooks: {
        setCursor: [u => { setSelected(u.cursor.idx == null ? undefined : u.data[0][u.cursor.idx]); }],
        setScale: [(_u, key) => { if (key === 'x' && !updating) setZoomed(true); }],
        draw: [u => {
          if (!props.history.events?.length) return;
          const { bbox, ctx } = u;
          ctx.save();
          ctx.beginPath();
          ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
          ctx.clip();
          ctx.strokeStyle = '#b17730';
          ctx.lineWidth = uPlot.pxRatio;
          ctx.setLineDash([3 * uPlot.pxRatio, 3 * uPlot.pxRatio]);
          for (const event of props.history.events) {
            const x = u.valToPos(Date.parse(event.at) / 1000, 'x', true);
            if (!Number.isFinite(x) || x < bbox.left || x > bbox.left + bbox.width) continue;
            ctx.beginPath();
            ctx.moveTo(x, bbox.top);
            ctx.lineTo(x, bbox.top + bbox.height);
            ctx.stroke();
          }
          ctx.restore();
        }],
      },
    }, values(), surface);
    setZoomed(false);
    observer.observe(surface);
    onCleanup(() => { observer.disconnect(); plot?.destroy(); plot = undefined; });
  });

  createEffect(() => {
    const points = values();
    const start = from();
    const end = until();
    if (!plot) return;
    updating = true;
    plot.setData(points, false);
    if (!untrack(zoomed)) plot.setScale('x', { min: start, max: end });
    plot.redraw();
    updating = false;
  });

  function resetZoom() {
    if (!plot) return;
    setZoomed(false);
    updating = true;
    plot.setScale('x', { min: from(), max: until() });
    updating = false;
  }

  function readSample(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const [times, ...series] = values();
    const step = event.key === 'ArrowLeft' ? -1 : 1;
    const start = sample();
    for (let index = start + step; index >= 0 && index < times.length; index += step) {
      if (!series.some(column => column[index] != null)) continue;
      const time = times[index];
      const x = plot?.valToPos(time, 'x');
      if (plot && x !== undefined && time >= (plot.scales.x.min ?? from()) && time <= (plot.scales.x.max ?? until())) {
        plot.setCursor({ left: x, top: plot.height / 2 });
        setSelected(time);
        break;
      }
    }
  }

  return <figure class={styles.chart}>
    <figcaption>{props.metric.title}</figcaption>
    <div class={styles.plot} ref={surface} tabindex="0" role="group"
      aria-label={props.metric.title + '时间序列，使用左右方向键查看采样'} onKeyDown={readSample} onDblClick={resetZoom} />
    <div class={styles.readout} aria-live="polite">
      <Show when={sample() >= 0} fallback={<span>无采样</span>}>
        <time>{clock.format(values()[0][sample()] * 1000)}</time>
        <For each={props.metric.keys}>{([, label], index) => {
          const value = () => values()[index() + 1]?.[sample()];
          return <span data-series={index()}>{label} {typeof value() === 'number' ? props.metric.format(value() as number) : '—'}</span>;
        }}</For>
      </Show>
      <Show when={zoomed()}><button type="button" onClick={resetZoom}>重置时间范围</button></Show>
    </div>
  </figure>;
}
