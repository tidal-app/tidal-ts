import { describe, expect, it } from 'vitest';
import { TimeSeries, type SeriesSchema } from 'pond-ts';
import {
  isSourceKey,
  otherPrefixOf,
  parseOtherPrefix,
  sourcePrefix,
  stripOtherSymbol,
  underPrefix,
} from './derive.js';
import { lastInEachGrain } from './regrid.js';

describe('other-reading prefixes (another symbol, another source)', () => {
  it('otherPrefixOf takes the longest prefix a column starts with', () => {
    expect(otherPrefixOf('iv21')).toBeNull();
    expect(otherPrefixOf('cmp_iv21')).toBe('cmp_');
    expect(otherPrefixOf('cmp_@SPY_iv21')).toBe('cmp_@SPY_');
    expect(otherPrefixOf('~vol_iv21')).toBe('~vol_');
    expect(otherPrefixOf('cmp_~vol_iv21')).toBe('cmp_~vol_');
    expect(otherPrefixOf('cmp_@SPY_~vol_iv21')).toBe('cmp_@SPY_~vol_');
    // Not a whole prefix: a bad symbol is no reading at all, a bad source
    // leaves the symbol's.
    expect(otherPrefixOf('cmp_@_iv21')).toBeNull();
    expect(otherPrefixOf('~_iv21')).toBeNull();
    expect(otherPrefixOf('cmp_~_iv21')).toBe('cmp_');
  });

  it('parseOtherPrefix reads a prefix apart, and refuses anything else', () => {
    expect(parseOtherPrefix('cmp_')).toEqual({ symbol: 'cmp_', source: undefined });
    expect(parseOtherPrefix('~vol_')).toEqual({ symbol: '', source: 'vol' });
    expect(parseOtherPrefix('cmp_@SPY_~vol_')).toEqual({ symbol: 'cmp_@SPY_', source: 'vol' });
    for (const bad of ['', 'cmp', '~vol', '~v_l_', 'other_', 'cmp_@bad sym_', 'cmp_x'])
      expect(parseOtherPrefix(bad)).toBeNull();
  });

  it('stripOtherSymbol takes off a symbol prefix and a source prefix', () => {
    expect(stripOtherSymbol('cmp_~vol_iv21')).toBe('iv21');
    expect(stripOtherSymbol('cmp_@SPY_~vol_iv21')).toBe('iv21');
    expect(stripOtherSymbol('~vol_iv21')).toBe('iv21');
    expect(stripOtherSymbol('iv21')).toBe('iv21');
    // A key that is not a source is no prefix, as `otherPrefixOf` says too.
    expect(stripOtherSymbol('cmp_~bad-k_x')).toBe('~bad-k_x');
    expect(otherPrefixOf('cmp_~bad-k_x')).toBe('cmp_');
  });

  it('underPrefix puts a symbol prefix before a source prefix, never a source on a source', () => {
    expect(underPrefix('~vol_iv21', 'cmp_')).toBe('cmp_~vol_iv21');
    expect(underPrefix('~vol_iv21', '~price_')).toBe('~vol_iv21');
    expect(underPrefix('iv21', '~vol_')).toBe('~vol_iv21');
  });

  it('sourcePrefix / isSourceKey', () => {
    expect(sourcePrefix('vol')).toBe('~vol_');
    expect(isSourceKey('vol')).toBe(true);
    expect(isSourceKey('a_b')).toBe(false);
    expect(isSourceKey('')).toBe(false);
  });
});

describe('lastInEachGrain', () => {
  const MIN = 60_000;
  const DAY = 86_400_000;
  const fine = TimeSeries.fromColumns({
    name: 'f',
    schema: [
      { name: 'time', kind: 'time' },
      { name: 'close', kind: 'number' },
    ] as const,
    // Day 0 at minutes 600 and 601, nothing on day 1, day 2 at minute 5.
    columns: { time: [600 * MIN, 601 * MIN, 2 * DAY + 5 * MIN], close: [1, 2, 3] },
  }) as unknown as TimeSeries<SeriesSchema>;
  const read = (s: TimeSeries<SeriesSchema>) => {
    const c = s.column('close' as never) as unknown as { at(i: number): number | undefined };
    return Array.from({ length: s.length }, (_, i) => c.at(i) ?? NaN);
  };

  it('gives each key the last row inside its grain, keyed at the key', () => {
    const out = lastInEachGrain(fine, [0, DAY, 2 * DAY], DAY);
    expect(read(out)).toEqual([2, NaN, 3]);
    const keys = (out.keyColumn() as unknown as { begin: Float64Array }).begin;
    expect(Array.from(keys.subarray(0, out.length))).toEqual([0, DAY, 2 * DAY]);
  });

  it('a row exactly at the end of a grain belongs to the next one', () => {
    const edge = TimeSeries.fromColumns({
      name: 'e',
      schema: [
        { name: 'time', kind: 'time' },
        { name: 'close', kind: 'number' },
        { name: 'tag', kind: 'string' },
      ] as const,
      columns: { time: [5 * MIN, DAY, DAY + MIN], close: [1, NaN, 3], tag: ['a', 'b', 'c'] },
    }) as unknown as TimeSeries<SeriesSchema>;
    const out = lastInEachGrain(edge, [0, DAY], DAY);
    expect(read(out)).toEqual([1, 3]);
    const tag = out.column('tag' as never) as unknown as { at(i: number): unknown };
    expect([tag.at(0), tag.at(1)]).toEqual(['a', 'c']);
    // A missing cell in the picked row stays missing, never reaches back.
    const gap = lastInEachGrain(edge, [DAY / 2], DAY / 2 + 1);
    expect(read(gap)).toEqual([NaN]);
  });

  it('refuses keys out of order', () => {
    expect(() => lastInEachGrain(fine, [DAY, 0], DAY)).toThrow(/ascending/);
  });
});
