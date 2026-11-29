import { describe, expect, it } from 'vitest';
import { TimeSeries, type SeriesSchema } from 'pond-ts';
import {
  applyDerived,
  applyDerivedReport,
  COMPARE_PREFIX,
  deriveId,
  pinnedPrefix,
  type DeriveSpec,
} from './derive.js';

// The fold with other symbols' series joined on (`others`): pond's join node,
// as of each row of the base, named back into Tidal's columns.

type S = TimeSeries<SeriesSchema>;
const MIN = 60_000;
const mk = (minutes: number[], close: number[]): S =>
  TimeSeries.fromColumns({
    name: 's',
    schema: [
      { name: 'time', kind: 'time' },
      { name: 'close', kind: 'number' },
    ] as const,
    columns: { time: minutes.map((m) => m * MIN), close },
  }) as unknown as S;
const read = (s: S, col: string): number[] => {
  const c = s.column(col as never) as unknown as { at(i: number): number | undefined };
  return Array.from({ length: s.length }, (_, i) => c.at(i) ?? NaN);
};
const names = (s: S) => s.schema.slice(1).map((c) => c.name);

const base = mk([1, 2, 3, 4], [10, 12, 15, 20]);
// Prints at minutes 1 and 3 only: an exact-time join pairs rows 2 and 4 with
// nothing.
const cmp = mk([1, 3], [5, 6]);
const spy = mk([0, 2, 4], [100, 200, 400]);

const ratio: DeriveSpec = { op: 'ratio', inputs: ['close', 'cmp_close'] };
const smaRatio: DeriveSpec = { op: 'sma', inputs: [ratio], params: { period: 2 } };
const bandOfRatio: DeriveSpec = { op: 'bollinger', inputs: [ratio], params: { period: 2 } };
const vsSpy: DeriveSpec = { op: 'diff', inputs: ['close', 'cmp_@SPY_close'] };

describe('applyDerivedReport with other symbols joined', () => {
  it('pairs each row with the latest row of the other series at or before it', () => {
    const out = applyDerived(base, [ratio], undefined, { [COMPARE_PREFIX]: cmp });
    expect(read(out, 'cmp_close')).toEqual([5, 5, 6, 6]);
    expect(read(out, 'close')).toEqual([10, 12, 15, 20]);
    expect(read(out, deriveId(ratio))).toEqual([2, 2.4, 2.5, 20 / 6]);
  });

  it('names every column as a single-series fold would: no pond key is left', () => {
    const out = applyDerived(base, [ratio, smaRatio, bandOfRatio], undefined, {
      [COMPARE_PREFIX]: cmp,
    });
    expect(names(out).sort()).toEqual(
      [
        'close',
        'cmp_close',
        deriveId(ratio),
        deriveId(smaRatio),
        `${deriveId(bandOfRatio)}Middle`,
        `${deriveId(bandOfRatio)}Upper`,
        `${deriveId(bandOfRatio)}Lower`,
      ].sort(),
    );
    expect(read(out, deriveId(smaRatio))).toEqual([NaN, 2.2, 2.45, (2.5 + 20 / 6) / 2]);
  });

  it('the node report names the steps and their inputs in Tidal columns', () => {
    const { nodes } = applyDerivedReport(base, [smaRatio], undefined, { [COMPARE_PREFIX]: cmp });
    const byId = new Map(nodes.map((n) => [n.id, n.inputs]));
    expect(byId.get(deriveId(smaRatio))).toEqual([deriveId(ratio)]);
    expect(byId.get(deriveId(ratio))).toEqual(['close', 'cmp_close']);
  });

  it('a locked symbol and the comparison join side by side, each under its own prefix', () => {
    const out = applyDerived(base, [ratio, vsSpy], undefined, {
      [COMPARE_PREFIX]: cmp,
      [pinnedPrefix('SPY')]: spy,
    });
    expect(read(out, 'cmp_@SPY_close')).toEqual([100, 200, 200, 400]);
    expect(read(out, 'cmp_close')).toEqual([5, 5, 6, 6]);
    expect(read(out, deriveId(vsSpy))).toEqual([-90, -188, -185, -380]);
  });

  it('a spec reading an other symbol that is not joined skips under its own id', () => {
    const { series, skipped } = applyDerivedReport(base, [ratio, vsSpy], undefined, {
      [COMPARE_PREFIX]: cmp,
    });
    expect(skipped.map((s) => s.id)).toEqual([deriveId(vsSpy)]);
    expect(names(series)).toContain(deriveId(ratio));
  });

  it('joins with no specs at all, for a raw compare leg', () => {
    const { series, nodes } = applyDerivedReport(base, [], undefined, { [COMPARE_PREFIX]: cmp });
    expect(names(series).sort()).toEqual(['close', 'cmp_close']);
    expect(read(series, 'cmp_close')).toEqual([5, 5, 6, 6]);
    expect(nodes).toEqual([]);
  });

  it('a study of the base alone gives what it gives with nothing joined', () => {
    const sma: DeriveSpec = { op: 'sma', inputs: ['close'], params: { period: 2 } };
    const alone = applyDerived(base, [sma]);
    const joined = applyDerived(base, [sma], undefined, { [COMPARE_PREFIX]: cmp });
    expect(read(joined, deriveId(sma))).toEqual(read(alone, deriveId(sma)));
  });

  it('ignores a key that is not an other-symbol prefix', () => {
    const out = applyDerived(base, [ratio], undefined, { other_: cmp, 'cmp_@bad_sym_': cmp });
    expect(names(out)).toEqual(['close']);
  });

  it('reads one output of a multi-output step through the join', () => {
    const upper: DeriveSpec = {
      op: 'sma',
      inputs: [{ from: bandOfRatio, output: 'Upper' }],
      params: { period: 2 },
    };
    const joined = applyDerived(base, [upper], undefined, { [COMPARE_PREFIX]: cmp });
    // The id names the pick in Tidal's columns, and its values are the SMA of
    // the band's upper line, folded on its own.
    expect(names(joined)).toContain(deriveId(upper));
    expect(deriveId(upper)).toContain('ratio(close+cmp_close;)');
    const band = applyDerived(base, [bandOfRatio], undefined, { [COMPARE_PREFIX]: cmp });
    const up = read(band, `${deriveId(bandOfRatio)}Upper`);
    const got = read(joined, deriveId(upper));
    expect(got[2]).toBeCloseTo((up[1]! + up[2]!) / 2, 12);
    expect(got[3]).toBeCloseTo((up[2]! + up[3]!) / 2, 12);
  });

  it('a base the join refuses still gets the other symbols, joined exactly', () => {
    // A boolean column on the BASE: pond checks every source.
    const odd = new TimeSeries({
      name: 'odd',
      schema: [
        { name: 'time', kind: 'time' },
        { name: 'close', kind: 'number' },
        { name: 'flag', kind: 'boolean' },
      ] as const,
      rows: [
        [1 * MIN, 10, true],
        [3 * MIN, 15, false],
      ],
    }) as unknown as S;
    const out = applyDerived(odd, [ratio], undefined, { [COMPARE_PREFIX]: cmp });
    expect(read(out, 'cmp_close')).toEqual([5, 6]);
    expect(read(out, deriveId(ratio))).toEqual([2, 2.5]);
  });

  it('a refold whose columns would collide skips as it did before, never throws', () => {
    const once = applyDerived(base, [ratio], undefined, { [COMPARE_PREFIX]: cmp });
    const { skipped } = applyDerivedReport(once, [ratio], undefined, { [COMPARE_PREFIX]: cmp });
    expect(skipped.map((s) => s.id)).toEqual([deriveId(ratio)]);
  });

  it('falls back to an exact join when the join refuses a source', () => {
    // A join carries number and string columns only.
    const odd = new TimeSeries({
      name: 'odd',
      schema: [
        { name: 'time', kind: 'time' },
        { name: 'flag', kind: 'boolean' },
      ] as const,
      rows: [[MIN, true]],
    }) as unknown as S;
    const sma: DeriveSpec = { op: 'sma', inputs: ['close'], params: { period: 2 } };
    const { series, skipped } = applyDerivedReport(base, [sma, ratio], undefined, {
      [COMPARE_PREFIX]: odd,
    });
    expect(names(series)).toContain(deriveId(sma));
    expect(names(series)).toContain('cmp_flag');
    expect(skipped.map((s) => s.id)).toEqual([deriveId(ratio)]);
  });
});
