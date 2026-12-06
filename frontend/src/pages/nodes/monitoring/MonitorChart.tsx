import { iMap, type MessageKey } from '../../../i18n/locales/generated/iMap';
import { dateFormatter, formatMessage, locale, t } from '../../../i18n/locales';
import { For, Show, createEffect, createMemo, createSignal, onSettled, untrack } from 'solid-js';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import { formatBytes } from '../../../shared/inventory/resources';
import styles from './MonitorWorkspace.module.css';

type MetricKey = 'cpu_percent' | 'memory_bytes' | 'memory_limit_bytes' | 'disk_used_bytes' | 'disk_total_bytes' |
  'rx_bytes_sec' | 'tx_bytes_sec' | 'read_bytes_sec' | 'write_bytes_sec';
export type Point = { at: string } & Partial<Record<MetricKey, number>>;
export type Timeline = { at: string; kind: string; label: string };
export type ChartData = { from: string; until: string; step_seconds: number; points: Point[]; events?: Timeline[] };
type Metric = { title: MessageKey; keys: [MetricKey, MessageKey][]; format: (value: number) => string };
const clock = dateFormatter({ dateStyle: 'short', timeStyle: 'medium' });
const axis = dateFormatter({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const day = dateFormatter({ month: 'numeric', day: 'numeric', hour: '2-digit', hourCycle: 'h23' });
const rate = (value: number) => formatBytes(value) + '/s';
export const metrics: Metric[] = [
  { title: iMap.monitor.cpu, keys: [['cpu_percent', iMap.monitor.cpuSeries]], format: value => value.toLocaleString(locale(), { maximumFractionDigits: 1 }) + '%' },
  { title: iMap.monitor.memory, keys: [['memory_bytes', iMap.monitor.used], ['memory_limit_bytes', iMap.monitor.limit]], format: formatBytes },
  { title: iMap.monitor.disk, keys: [['disk_used_bytes', iMap.monitor.used], ['disk_total_bytes', iMap.monitor.total]], format: formatBytes },
  { title: iMap.monitor.networkRate, keys: [['rx_bytes_sec', iMap.monitor.received], ['tx_bytes_sec', iMap.monitor.sent]], format: rate },
  { title: iMap.monitor.diskIO, keys: [['read_bytes_sec', iMap.monitor.read], ['write_bytes_sec', iMap.monitor.write]], format: rate },
];

export function MonitorChart(props: { metric: Metric; history: ChartData }) {
  const [selected, setSelected] = createSignal<number>();
  const [zoomed, setZoomed] = createSignal(false);
  let plot: uPlot | undefined;
  let surface: HTMLDivElement | undefined;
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

  onSettled(() => {
    if (!surface) return;
    const theme = getComputedStyle(surface);
    const color = (key: string) => theme.getPropertyValue('--color-' + key).trim();
    const colors = [color('chart-primary'), color('chart-secondary')];
    const axisColor = color('muted');
    const eventColor = color('chart-event');
    const observer = new ResizeObserver(entries => {
      const width = Math.round(entries[0]?.contentRect.width || 0);
      if (width > 0 && plot && plot.width !== width) plot.setSize({ width, height: 185 });
    });
    plot = new uPlot({
      width: surface.clientWidth || 500,
      height: 185,
      legend: { show: false },
      cursor: { drag: { x: true, y: false } },
      scales: { x: { time: true, min: from(), max: until(), range: (_chart, min, max) => [min, max] } },
      axes: [
        { size: 32, stroke: axisColor, values: (_plot, ticks) => ticks.map(value => (until() - from() > 86400 ? day : axis).format(value * 1000)) },
        { size: 72, stroke: axisColor, values: (_plot, ticks) => ticks.map(value => props.metric.format(value)) },
      ],
      series: [{}, ...props.metric.keys.map(([, label], index) => ({
        label: t(label), stroke: colors[index % colors.length], width: 2, spanGaps: false, points: { size: 7 },
      }))],
      hooks: {
        setCursor: [u => { setSelected(u.cursor.idx == null ? undefined : u.data[0][u.cursor.idx]); }],
        setScale: [(chart, key) => {
          if (key === 'x') setZoomed(chart.scales.x.min !== from() || chart.scales.x.max !== until());
        }],
        draw: [u => {
          if (!props.history.events?.length) return;
          const { bbox, ctx } = u;
          ctx.save();
          ctx.beginPath();
          ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
          ctx.clip();
          ctx.strokeStyle = eventColor;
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
    return () => { observer.disconnect(); plot?.destroy(); plot = undefined; };
  });

  createEffect(() => [values(), from(), until(), locale()] as const, ([points, start, end]) => {
    if (!plot) return;
    plot.setData(points, false);
    if (!untrack(zoomed)) plot.setScale('x', { min: start, max: end });
    plot.redraw();
  });

  function resetZoom() {
    if (!plot) return;
    setZoomed(false);
    plot.setScale('x', { min: from(), max: until() });
  }

  function readSample(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const [times, ...series] = values();
    const step = event.key === 'ArrowLeft' || event.key === 'End' ? -1 : 1;
    const start = event.key === 'Home' ? -1 : event.key === 'End' ? times.length : sample();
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
    <figcaption>{t(props.metric.title)}</figcaption>
    <div class={styles.plot} ref={surface} tabindex="0" role="group"
      aria-label={formatMessage(iMap.monitor.chartHint, { metric: t(props.metric.title) })} onKeyDown={readSample} onDblClick={resetZoom} />
    <div class={styles.readout} aria-live="polite">
      <Show when={sample() >= 0} fallback={<span>{t(iMap.monitor.noSamples)}</span>}>
        <time>{clock.format(values()[0][sample()] * 1000)}</time>
        <For each={props.metric.keys}>{([, label], index) => {
          const value = () => values()[index() + 1]?.[sample()];
          return <span data-series={index()}>{t(label)} {typeof value() === 'number' ? props.metric.format(value() as number) : '—'}</span>;
        }}</For>
      </Show>
      <Show when={zoomed()}><button type="button" onClick={resetZoom}>{t(iMap.monitor.resetRange)}</button></Show>
    </div>
  </figure>;
}
