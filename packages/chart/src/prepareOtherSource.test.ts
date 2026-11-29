import { describe, expect, it } from 'vitest';
import { TimeSeries } from 'pond-ts';
import { deriveId, pinnedPrefix, sourcePrefix } from '@tidal-ts/core';
import type { DeriveSpec } from '@tidal-ts/core';
import type { SeriesConfig } from './series.js';
import type { ChartSeries } from './types.js';
import { foldKey, foldSources } from './prepare.js';

// A compare reading a line of ANOTHER data source (compare node plan, step
// 6b): the vol source's columns joined onto the price source's rows, under
// `~vol_`, and the other way round.

const DAY = 86_400_000;
const MIN = 60_000;
const day0 = Date.UTC(2026, 0, 5);
const cfg = (over: Partial<SeriesConfig> & Pick<SeriesConfig, 'id' | 'column'>): SeriesConfig => ({
  label: over.id,
  color: 'blue',
  axis: 'L',
  style: 'line',
  visible: true,
  value: null,
  source: 'price',
  ...over,
});
const series = (name: string, col: string, times: number[], values: number[]): ChartSeries =>
  TimeSeries.fromColumns({
    name,
    schema: [
      { name: 'time', kind: 'time' },
      { name: col, kind: 'number' },
    ] as const,
    columns: { time: times, [col]: values },
  } as never) as unknown as ChartSeries;
const read = (s: ChartSeries, col: string): number[] => {
  const c = s.column(col) as unknown as { at(i: number): number | undefined };
  return Array.from({ length: s.length }, (_, i) => c.at(i) ?? NaN);
};
const names = (s: ChartSeries) => s.schema.slice(1).map((c) => c.name);

// Three sessions of three minutes each (13:30, 13:31, 13:32 UTC).
const minutes = [0, 1, 2].flatMap((d) =>
  [0, 1, 2].map((m) => day0 + d * DAY + (13 * 60 + 30 + m) * MIN),
);
const price = series(
  'price',
  'close',
  minutes,
  minutes.map((_, i) => 100 + i),
);
const cmpPrice = series(
  'cmp',
  'close',
  minutes,
  minutes.map((_, i) => 50 + i),
);
const days = [0, 1, 2].map((d) => day0 + d * DAY);
const vol = series('vol', 'iv21', days, [20, 21, 22]);
const cmpVol = series('cmpvol', 'iv21', days, [30, 31, 32]);
const spyVol = series('spyvol', 'iv21', days, [10, 11, 12]);
const dayOf = (i: number) => Math.floor(i / 3);

const VOL = sourcePrefix('vol');
const PRICE = sourcePrefix('price');

describe('another source joined onto a source (step 6b)', () => {
  const unheld = {
    price: { series: price, compare: cmpPrice },
    vol: { series: vol, compare: cmpVol, pinned: { SPY: spyVol } },
  };

  it('gives each one-minute price row its day of the daily vol', () => {
    const mirror = cfg({ id: 'm', column: `${VOL}iv21` });
    const out = foldSources(unheld, [mirror]).price!;
    expect(read(out, '~vol_iv21')).toEqual(minutes.map((_, i) => 20 + dayOf(i)));
  });

  it('a spec reads the other source beside the source itself', () => {
    const spread: DeriveSpec = { op: 'diff', inputs: ['close', `${VOL}iv21`] };
    const out = foldSources(unheld, [
      cfg({ id: 's', column: deriveId(spread), derive: spread }),
    ]).price!;
    expect(read(out, deriveId(spread))).toEqual(minutes.map((_, i) => 100 + i - (20 + dayOf(i))));
  });

  it('reads the other source on the comparison, and on a locked symbol', () => {
    const out = foldSources(unheld, [
      cfg({ id: 'c', column: `cmp_${VOL}iv21` }),
      cfg({ id: 'l', column: `${pinnedPrefix('SPY')}${VOL}iv21` }),
    ]).price!;
    expect(read(out, 'cmp_~vol_iv21')).toEqual(minutes.map((_, i) => 30 + dayOf(i)));
    expect(read(out, 'cmp_@SPY_~vol_iv21')).toEqual(minutes.map((_, i) => 10 + dayOf(i)));
    // Neither pulls the price source's own comparison in.
    expect(names(out)).not.toContain('cmp_close');
  });

  it('joins nothing when nothing reads the other source', () => {
    const out = foldSources(unheld, [cfg({ id: 'p', column: 'close' })]).price!;
    expect(names(out)).toEqual(['close']);
  });

  it('a source the host did not hand over leaves the reader a gap, not an error', () => {
    const spread: DeriveSpec = { op: 'diff', inputs: ['close', `${sourcePrefix('earnings')}x`] };
    const out = foldSources(unheld, [
      cfg({ id: 's', column: deriveId(spread), derive: spread }),
    ]).price!;
    expect(names(out)).not.toContain(deriveId(spread));
  });

  it('a held (daily) source reads a finer one at its own keys: each day its own last minute', () => {
    const grid = Float64Array.from(minutes);
    const held = {
      price: { series: price },
      vol: { series: vol, hold: { grid, grainMs: DAY } },
    };
    const ratio: DeriveSpec = { op: 'ratio', inputs: ['iv21', `${PRICE}close`] };
    const out = foldSources(held, [
      cfg({ id: 'r', source: 'vol', column: deriveId(ratio), derive: ratio }),
    ]).vol!;
    // Day d's last minute is price index 3d + 2. Joined as of the day's
    // midnight key instead, day d would take day d-1's last minute, and day 0
    // none at all.
    const lastClose = (d: number) => 100 + 3 * d + 2;
    expect(read(out, '~price_close')).toEqual(minutes.map((_, i) => lastClose(dayOf(i))));
    expect(read(out, deriveId(ratio))).toEqual(
      minutes.map((_, i) => (20 + dayOf(i)) / lastClose(dayOf(i))),
    );
  });

  it('the fold key changes when a raw config starts reading another source', () => {
    const a = foldKey([cfg({ id: 'p', column: 'close' })]);
    const b = foldKey([cfg({ id: 'p', column: 'close' }), cfg({ id: 'm', column: `${VOL}iv21` })]);
    expect(a).not.toEqual(b);
  });

  it('an unheld source reading a held one holds it for one grain: a missing day is a gap', () => {
    const grid = Float64Array.from(minutes);
    // Vol has day 0 only: it stopped.
    const stopped = series('vol', 'iv21', [days[0]!], [20]);
    const out = foldSources(
      { price: { series: price }, vol: { series: stopped, hold: { grid, grainMs: DAY } } },
      [cfg({ id: 'm', column: `${VOL}iv21` })],
    ).price!;
    expect(read(out, '~vol_iv21')).toEqual(minutes.map((_, i) => (dayOf(i) === 0 ? 20 : NaN)));
  });

  it("two held sources at different grains meet on the reader's keys", () => {
    const grid = Float64Array.from(minutes);
    // A three-day source, one row on day 0, read by the daily vol: each day
    // takes it (coarser, held for its grain).
    const slow = series('slow', 'x', [days[0]!], [7]);
    const ratio: DeriveSpec = { op: 'ratio', inputs: ['iv21', `${sourcePrefix('slow')}x`] };
    const out = foldSources(
      {
        price: { series: price },
        vol: { series: vol, hold: { grid, grainMs: DAY } },
        slow: { series: slow, hold: { grid, grainMs: 3 * DAY } },
      },
      [cfg({ id: 'r', source: 'vol', column: deriveId(ratio), derive: ratio })],
    );
    expect(read(out.vol!, '~slow_x')).toEqual(minutes.map(() => 7));
    // The other way: the three-day source reads the daily vol, and takes the
    // last day inside its grain, day 2.
    const back: DeriveSpec = { op: 'ratio', inputs: ['x', `${VOL}iv21`] };
    const out2 = foldSources(
      {
        vol: { series: vol, hold: { grid, grainMs: DAY } },
        slow: { series: slow, hold: { grid, grainMs: 3 * DAY } },
      },
      [cfg({ id: 'b', source: 'slow', column: deriveId(back), derive: back })],
    );
    expect(read(out2.slow!, '~vol_iv21')).toEqual(minutes.map(() => 22));
  });

  it('a source reading itself reads its own columns', () => {
    const out = foldSources(unheld, [cfg({ id: 'self', column: `${PRICE}close` })]).price!;
    expect(read(out, '~price_close')).toEqual(read(out, 'close'));
  });
});
