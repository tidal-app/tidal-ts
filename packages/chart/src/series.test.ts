import { describe, expect, it } from 'vitest';
import {
  compareWithInput,
  isStudySeries,
  configBand,
  configColumns,
  configOutputs,
  hasBarOutput,
  dashPattern,
  DOT_PATTERN,
  OUTPUT_DASHES,
  outputLook,
  outputKey,
  type SeriesStyle,
  effectiveSplit,
  formatSeriesValue,
  seriesLineDashArray,
  seriesLineWidth,
  seriesOpacity,
  effectiveAxisBounds,
  clampBoundsToLocks,
  barZeroLock,
  centerOnZero,
  axisFormat,
  fractionTicks,
  logAllowed,
  readsFrom,
  sourcesOf,
  type AxisRange,
  type SeriesConfig,
  guideLevels,
  configAxisId,
} from './series.js';
import { DEFAULT_CHART_SETTINGS, mergeChartSettings, type ChartSettings } from './chartSettings.js';
import { deriveId, withFanOutput, type DeriveSpec } from '@tidal-ts/core';

const cfg = (over: Partial<SeriesConfig>): SeriesConfig => ({
  id: 'x',
  column: 'x',
  label: 'x',
  color: 'blue',
  axis: 'L',
  style: 'line',
  visible: true,
  value: null,
  ...over,
});

describe('formatSeriesValue', () => {
  it('formats with two decimals + unit', () => {
    expect(formatSeriesValue(22.654, '%')).toBe('22.65%');
    expect(formatSeriesValue(-3.9, '%')).toBe('-3.90%');
  });

  it('renders a dash for null', () => {
    expect(formatSeriesValue(null, '%')).toBe('—');
  });

  it('omits the unit when absent', () => {
    expect(formatSeriesValue(1.5)).toBe('1.50');
  });

  it('compacts a count (volume/shares) with no unit suffix', () => {
    expect(formatSeriesValue(1176424, 'count')).toBe('1.18M');
    expect(formatSeriesValue(950, 'count')).toBe('950');
  });

  it('prints a log-ratio bare — `log` is a scale, not a suffix', () => {
    // The unit still does its real job (keeping a log-ratio off a unitless
    // axis); it just isn't something to append to the number. `-0.23log` was
    // what the registry's declared unit produced before this case existed.
    expect(formatSeriesValue(-0.234, 'log')).toBe('-0.23');
  });
});

describe('seriesLineWidth / seriesLineDashArray', () => {
  const STUDY = { op: 'sma', inputs: ['iv21'], params: { period: 20 } } as const;

  it('defaults by category from the settings — metrics 1.5 solid, studies 0.5 solid', () => {
    expect(seriesLineWidth(cfg({ unit: '%' }))).toBe(1.5); // a raw metric
    expect(seriesLineWidth(cfg({ unit: '$' }))).toBe(1.5); // price is a metric too
    expect(seriesLineWidth(cfg({ unit: '%', derive: STUDY }))).toBe(0.5); // a windowed study
    expect(seriesLineDashArray(cfg({ unit: '%' }))).toBeUndefined(); // solid
    expect(seriesLineDashArray(cfg({ unit: '%', derive: STUDY }))).toBeUndefined();
  });

  it('treats a pointwise derived metric (no period) as a metric, not a study', () => {
    expect(
      seriesLineWidth(cfg({ unit: '%', derive: { op: 'realizedVol', inputs: ['ccVar'] } })),
    ).toBe(1.5);
  });

  it('reads custom settings — category weight + dashed style', () => {
    const settings: ChartSettings = {
      ...DEFAULT_CHART_SETTINGS,
      metrics: { dash: 'dashed', weight: 2 },
      derived: { dash: 'solid', weight: 1 },
    };
    expect(seriesLineWidth(cfg({}), settings)).toBe(2);
    expect(seriesLineDashArray(cfg({}), settings)).toEqual([6, 4]);
    expect(seriesLineWidth(cfg({ derive: STUDY }), settings)).toBe(1);
    expect(seriesLineDashArray(cfg({ derive: STUDY }), settings)).toBeUndefined();
  });

  it('honors an explicit per-series override over every default', () => {
    expect(seriesLineWidth(cfg({ unit: '$', lineWidth: 0.5 }))).toBe(0.5);
  });

  it('dashes the other symbol, but not a joined reading of both (TDL-SPREADINK)', () => {
    const RATIO = { op: 'ratio', inputs: ['iv21', 'cmp_iv21'] } as const;
    // The secondary line, raw or studied, is dashed.
    expect(seriesLineDashArray(cfg({ column: 'cmp_iv21' }))).toEqual([6, 4]);
    expect(seriesLineDashArray(cfg({ derive: { ...STUDY, inputs: ['cmp_iv21'] } }))).toEqual([
      6, 4,
    ]);
    // A spread, and a study run on one, draw as a metric and a study.
    expect(seriesLineDashArray(cfg({ derive: RATIO }))).toBeUndefined();
    expect(seriesLineWidth(cfg({ derive: RATIO }))).toBe(1.5);
    const onSpread = { ...STUDY, inputs: [RATIO] };
    expect(seriesLineDashArray(cfg({ derive: onSpread }))).toBeUndefined();
    expect(seriesLineWidth(cfg({ derive: onSpread }))).toBe(0.5);
    // …and take a texture asked for, which the secondary line never does.
    expect(seriesLineDashArray(cfg({ derive: RATIO, lineDash: 'dotted' }))).toEqual([1.5, 3]);
    expect(seriesLineDashArray(cfg({ column: 'cmp_iv21', lineDash: 'solid' }))).toEqual([6, 4]);
  });

  it("a compared line's own compareStyle overrides the comparisons category", () => {
    const cmp = cfg({
      column: 'cmp_iv21',
      lineWidth: 3,
      lineDash: 'solid',
      opacity: 0.8,
      compareStyle: { lineWidth: 2, lineDash: 'dotted', opacity: 0.4 },
    });
    expect(seriesLineWidth(cmp)).toBe(2);
    expect(seriesLineDashArray(cmp)).toEqual([...DOT_PATTERN]);
    expect(seriesOpacity(cmp)).toBe(0.4);
    // A field it leaves out falls back as before: the category's texture, the
    // config's own opacity.
    const partial = cfg({ column: 'cmp_iv21', opacity: 0.8, compareStyle: { lineWidth: 2 } });
    expect(seriesLineDashArray(partial)).toEqual([6, 4]);
    expect(seriesOpacity(partial)).toBe(0.8);
  });

  it("a compared study's outputs take its picked colour unless one names its own", () => {
    const spec = { op: 'macd', inputs: ['cmp_close'] } as const;
    const study = cfg({
      column: 'macd',
      style: 'lines',
      derive: spec,
      compareStyle: { color: '#1f6feb' },
      outputStyles: { Signal: { color: '#00aa00' } },
    });
    expect(outputLook(study, 0).color).toBe('#1f6feb');
    expect(outputLook(study, 1).color).toBe('#00aa00');
  });

  it('ignores compareStyle on a series that does not draw as a comparison', () => {
    // A metric carries it for its compared copy; its own line is untouched.
    const metric = cfg({
      unit: '$',
      compareStyle: { lineWidth: 3, lineDash: 'dotted', opacity: 0.2 },
    });
    expect(seriesLineWidth(metric)).toBe(1.5);
    expect(seriesLineDashArray(metric)).toBeUndefined();
    expect(seriesOpacity(metric)).toBe(1);
  });
});

describe('effectiveSplit', () => {
  it('defaults a bar/candle to the settings (split, market green/red); line stays single', () => {
    expect(effectiveSplit(cfg({ style: 'bar' }))).toEqual({
      mode: 'split',
      rise: 'positive',
      fall: 'negative',
    });
    expect(effectiveSplit(cfg({ style: 'candle' })).mode).toBe('split');
    expect(effectiveSplit(cfg({ style: 'line' })).mode).toBe('single');
  });

  it('follows the settings default when single-color is chosen there', () => {
    const settings: ChartSettings = {
      ...DEFAULT_CHART_SETTINGS,
      bars: { split: false, rise: 'positive', fall: 'negative' },
    };
    expect(effectiveSplit(cfg({ style: 'bar' }), settings).mode).toBe('single');
    expect(effectiveSplit(cfg({ style: 'candle' }), settings).mode).toBe('split'); // candles unchanged
  });

  it("keeps a study drawn as bars in its own colour until asked, whatever the app's bar default", () => {
    const ao = cfg({ style: 'bar', derive: { op: 'awesomeOscillator', inputs: ['high', 'low'] } });
    expect(effectiveSplit(ao).mode).toBe('single');
    expect(effectiveSplit({ ...ao, colorMode: 'split' }).mode).toBe('split');
    // A derived METRIC drawn as bars is not an indicator histogram: it keeps
    // the app's bar default.
    const rv = cfg({
      style: 'bar',
      derive: { op: 'realizedVol', inputs: ['close'], params: { period: 21 } },
    });
    expect(effectiveSplit(rv).mode).toBe('split');
  });

  it('per-series overrides beat the settings — mode and colors', () => {
    const s = cfg({ style: 'bar', colorMode: 'single' });
    expect(effectiveSplit(s).mode).toBe('single');
    const t = cfg({ style: 'candle', colorMode: 'split', riseColor: 'teal', fallColor: 'pink' });
    expect(effectiveSplit(t)).toEqual({ mode: 'split', rise: 'teal', fall: 'pink' });
  });

  it('maps a legacy candleColorBy (old presets) when no colorMode is set', () => {
    expect(effectiveSplit(cfg({ style: 'candle', candleColorBy: 'direction' })).mode).toBe('split');
    expect(effectiveSplit(cfg({ style: 'candle', candleColorBy: 'series' })).mode).toBe('single');
    // An explicit colorMode wins over the legacy field.
    expect(
      effectiveSplit(cfg({ style: 'candle', candleColorBy: 'series', colorMode: 'split' })).mode,
    ).toBe('split');
  });
});

describe('mergeChartSettings', () => {
  it('returns the defaults for garbage and fills partial blobs section by section', () => {
    expect(mergeChartSettings(null)).toEqual(DEFAULT_CHART_SETTINGS);
    expect(mergeChartSettings('nope')).toEqual(DEFAULT_CHART_SETTINGS);
    const merged = mergeChartSettings({
      metrics: { weight: 2 },
      bars: { split: false },
      junk: { anything: true },
    });
    expect(merged.metrics).toEqual({ dash: 'solid', weight: 2 });
    expect(merged.bars).toEqual({ split: false, rise: 'positive', fall: 'negative' });
    expect(merged.derived).toEqual(DEFAULT_CHART_SETTINGS.derived);
    expect('junk' in merged).toBe(false);
  });

  it('rejects out-of-vocabulary values field by field', () => {
    const merged = mergeChartSettings({
      metrics: { dash: 'wavy', weight: 'fat' },
      candles: { split: 'yes', rise: 7 },
    });
    expect(merged.metrics).toEqual(DEFAULT_CHART_SETTINGS.metrics);
    expect(merged.candles).toEqual(DEFAULT_CHART_SETTINGS.candles);
  });

  it('rejects a zero/negative/absurd stored weight (would draw nothing)', () => {
    expect(mergeChartSettings({ metrics: { weight: 0 } }).metrics.weight).toBe(1.5);
    expect(mergeChartSettings({ metrics: { weight: -1 } }).metrics.weight).toBe(1.5);
    expect(mergeChartSettings({ metrics: { weight: 99 } }).metrics.weight).toBe(1.5);
    expect(mergeChartSettings({ metrics: { weight: 2 } }).metrics.weight).toBe(2);
  });

  // The annotations section is an OPEN map — its keys are the app's catalog ids,
  // which this package cannot enumerate. So it is validated by value, not by key,
  // and the absence of a field is meaningful rather than a hole to fill.
  describe('the annotations section', () => {
    it('defaults to empty, which means "every annotation as shipped"', () => {
      // NOT "everything off". The catalog owns each default and this map records
      // only overrides — so a settings blob written before an annotation existed
      // must not read as that annotation being disabled.
      expect(mergeChartSettings(null).annotations).toEqual({});
      expect(mergeChartSettings({ metrics: { weight: 2 } }).annotations).toEqual({});
    });

    it("keeps unknown keys, because the catalog is the app's to grow", () => {
      // The opposite policy to every other section: an id this package has never
      // heard of is a *newer app*, not corruption. Dropping it would silently undo
      // a user's choice on any annotation added after the stored blob was written.
      const merged = mergeChartSettings({
        annotations: { earnings: { on: false }, whatever: { color: 'teal' } },
      });
      expect(merged.annotations).toEqual({ earnings: { on: false }, whatever: { color: 'teal' } });
    });

    it('migrates a legacy bare boolean to `{ on }`', () => {
      // The shape this section shipped with before colours existed. Reading it
      // rather than dropping it means an existing toggle does not silently reset.
      expect(mergeChartSettings({ annotations: { earnings: false } }).annotations).toEqual({
        earnings: { on: false },
      });
      expect(mergeChartSettings({ annotations: { expirations: true } }).annotations).toEqual({
        expirations: { on: true },
      });
    });

    it('drops a non-boolean `on`, which would otherwise read as ON', () => {
      // The specific hazard: consumers resolve with `over?.on ?? entry.default`,
      // so a stored `"false"` would bypass the default and then be evaluated for
      // truthiness — and `"false"` is truthy.
      const merged = mergeChartSettings({
        annotations: { a: { on: 'false' }, b: { on: 0 }, ok: { on: false } },
      });
      expect(merged.annotations).toEqual({ ok: { on: false } });
    });

    it('drops a colour that is not a non-empty string', () => {
      // `''` would resolve to no stroke and draw an invisible marker, which reads
      // as the annotation being broken rather than uncoloured.
      const merged = mergeChartSettings({
        annotations: { a: { color: '' }, b: { color: 7 }, ok: { color: 'amber' } },
      });
      expect(merged.annotations).toEqual({ ok: { color: 'amber' } });
    });

    it('drops an entry that overrides nothing, rather than accumulating `{}`', () => {
      const merged = mergeChartSettings({
        annotations: { empty: {}, junk: { nope: 1 }, real: { on: true } },
      });
      expect(merged.annotations).toEqual({ real: { on: true } });
    });

    it('keeps on and colour independent — setting one must not imply the other', () => {
      const merged = mergeChartSettings({ annotations: { earnings: { color: 'rose' } } });
      expect(merged.annotations.earnings).toEqual({ color: 'rose' });
      expect(merged.annotations.earnings!.on).toBeUndefined(); // still "as shipped"
    });

    it('ignores a non-object annotations blob', () => {
      expect(mergeChartSettings({ annotations: 'earnings' }).annotations).toEqual({});
      expect(mergeChartSettings({ annotations: null }).annotations).toEqual({});
    });
  });
});

// --- TDL-AXISLOCK: per-bound hard limits -------------------------------------

const range = (over: Partial<AxisRange>): AxisRange => ({
  mode: 'auto',
  min: 10,
  max: 90,
  unit: '$',
  ...over,
});

describe('effectiveAxisBounds', () => {
  it('an untouched axis hands the library nothing — it auto-fits', () => {
    expect(effectiveAxisBounds(undefined)).toEqual({ min: undefined, max: undefined });
    expect(effectiveAxisBounds(range({}))).toEqual({ min: undefined, max: undefined });
  });

  it('a manual pin supplies both bounds', () => {
    expect(effectiveAxisBounds(range({ mode: 'manual' }))).toEqual({ min: 10, max: 90 });
  });

  it('auto keeps the pin as MEMORY only — it must not reach the axis', () => {
    // `mode:'auto'` with values is the preserved manual memory ("Auto fit
    // was…"), so handing them to <YAxis> would make Back-to-auto a no-op.
    expect(effectiveAxisBounds(range({ mode: 'auto' })).min).toBeUndefined();
  });

  it('resolves the two bounds INDEPENDENTLY — a hard floor under a free top', () => {
    // The shape a bar axis normally runs in.
    expect(effectiveAxisBounds(range({ lockMin: 0 }))).toEqual({ min: 0, max: undefined });
    expect(effectiveAxisBounds(range({ lockMax: 0 }))).toEqual({ min: undefined, max: 0 });
  });

  it('a lock beats the manual pin on that bound, and only that bound', () => {
    const r = range({ mode: 'manual', lockMin: 0 });
    expect(effectiveAxisBounds(r)).toEqual({ min: 0, max: 90 });
  });
});

describe('clampBoundsToLocks', () => {
  it('passes a gesture through untouched when nothing is locked', () => {
    expect(clampBoundsToLocks(range({}), [12, 88])).toEqual([12, 88]);
  });

  it('refuses to let a gesture move a locked floor — the unpannable baseline', () => {
    expect(clampBoundsToLocks(range({ lockMin: 0 }), [63.8, 191.3])).toEqual([0, 191.3]);
  });

  it('holds a locked ceiling for an all-negative axis', () => {
    expect(clampBoundsToLocks(range({ lockMax: 0 }), [-120, -5])).toEqual([-120, 0]);
  });

  it('a doubly-locked axis ignores the gesture entirely', () => {
    expect(clampBoundsToLocks(range({ lockMin: 0, lockMax: 100 }), [40, 60])).toEqual([0, 100]);
  });
});

describe('barZeroLock', () => {
  const bar = (over: Partial<SeriesConfig> = {}) => cfg({ style: 'bar', ...over });

  it('locks the FLOOR to zero for all-positive bars', () => {
    expect(barZeroLock([bar()], 0, 184.65)).toEqual({ lockMin: 0 });
    expect(barZeroLock([bar()], 12, 184.65)).toEqual({ lockMin: 0 });
  });

  it('locks the CEILING to zero for all-negative bars', () => {
    expect(barZeroLock([bar()], -180, -4)).toEqual({ lockMax: 0 });
    expect(barZeroLock([bar()], -180, 0)).toEqual({ lockMax: 0 });
  });

  it('leaves bars that STRADDLE zero unlocked', () => {
    // The baseline is mid-plot; no bound lock can hold it, so locking `min`
    // would pin the wrong thing (Peter, 2026-08-29).
    expect(barZeroLock([bar()], -50, 100)).toEqual({});
  });

  it('a non-bar member removes the lock — a line inherits no floor', () => {
    expect(barZeroLock([bar({ id: 'a' }), cfg({ id: 'b', style: 'line' })], 0, 100)).toEqual({});
    for (const style of ['line', 'area', 'candle'] as const)
      expect(barZeroLock([cfg({ style })], 0, 100)).toEqual({});
  });

  it('a split bar stays unanimous — both halves are bars', () => {
    expect(barZeroLock([bar({ id: 'a' }), bar({ id: 'b' })], 0, 100)).toEqual({ lockMin: 0 });
  });

  it('locks nothing without data to judge the sign by, or with no members', () => {
    expect(barZeroLock([bar()], null, null)).toEqual({});
    expect(barZeroLock([], 0, 100)).toEqual({});
  });
});

describe('centerOnZero', () => {
  it('mirrors the larger side, so a signed series reads honestly', () => {
    expect(centerOnZero({ min: -3, max: 12 })).toEqual({ min: -12, max: 12 });
    expect(centerOnZero({ min: -40, max: 5 })).toEqual({ min: -40, max: 40 });
  });

  it('centres an all-positive fit too — zero becomes the floor', () => {
    expect(centerOnZero({ min: 4, max: 20 })).toEqual({ min: -20, max: 20 });
  });

  it('declines a degenerate fit rather than emitting [0, 0]', () => {
    // No magnitude to mirror; an axis cannot draw a zero-width domain, so the
    // library's own fit is the better answer.
    expect(centerOnZero({ min: 0, max: 0 })).toBeNull();
    expect(centerOnZero(null)).toBeNull();
    expect(centerOnZero(undefined)).toBeNull();
  });
});

describe('effectiveAxisBounds with a host-computed AUTO fit', () => {
  it('uses the fit while auto', () => {
    expect(effectiveAxisBounds(range({}), { min: -20, max: 20 })).toEqual({ min: -20, max: 20 });
  });

  it('a MANUAL pin outranks the fit — the user has already answered', () => {
    expect(effectiveAxisBounds(range({ mode: 'manual' }), { min: -20, max: 20 })).toEqual({
      min: 10,
      max: 90,
    });
  });

  it('a LOCK outranks the fit, per bound', () => {
    // The bar case with centre-zero also on: the floor stays nailed, the top
    // still comes from the fit.
    expect(effectiveAxisBounds(range({ lockMin: 0 }), { min: -20, max: 20 })).toEqual({
      min: 0,
      max: 20,
    });
  });

  it('no fit ⇒ nothing declared, and the library fits as before', () => {
    expect(effectiveAxisBounds(range({}), null)).toEqual({ min: undefined, max: undefined });
  });
});

describe('axisFormat', () => {
  it('keeps each unit as it was when no precision is set', () => {
    expect(axisFormat('$')(161.76)).toBe('$162');
    expect(axisFormat('%')(20.36)).toBe('20.4%');
    expect(axisFormat('variance')(0.000123)).toBe('1.2e-4');
    expect(axisFormat('count')(1176424)).toBe('1.2M');
    expect(axisFormat(undefined)(20.36)).toBe('20.4');
  });

  it('overrides the DECIMALS while the unit keeps its identity', () => {
    expect(axisFormat('$', 0)(161.76)).toBe('$162');
    expect(axisFormat('$', 2)(161.76)).toBe('$161.76');
    expect(axisFormat('$', 4)(161.76)).toBe('$161.7600');
    expect(axisFormat('%', 0)(20.36)).toBe('20%');
    expect(axisFormat('%', 3)(20.36)).toBe('20.360%');
  });

  it('reaches the compact and exponential units too', () => {
    expect(axisFormat('count', 2)(1176424)).toBe('1.18M');
    expect(axisFormat('count', 0)(1176424)).toBe('1M');
    expect(axisFormat('variance', 3)(0.000123)).toBe('1.230e-4');
  });

  it('tunes the unitless axis without losing its compact-above-10k rule', () => {
    expect(axisFormat(undefined, 2)(20.361)).toBe('20.36');
    expect(axisFormat(undefined, 2)(1176424)).toBe('1.18M');
  });
});

describe('logAllowed', () => {
  it('permits log on an ordinary axis', () => {
    expect(logAllowed(undefined)[0]).toBe(true);
    expect(logAllowed(range({}))[0]).toBe(true);
    expect(logAllowed(range({ lockMin: 12 }))[0]).toBe(true);
  });

  it('refuses log while a bound is locked at ZERO, and says why', () => {
    // log(0) is undefined, so the two cannot both hold. Refusing is the honest
    // move: silently dropping the lock would move a bar's baseline, which is
    // the one thing the lock exists to prevent.
    const [ok, why] = logAllowed(range({ lockMin: 0 }));
    expect(ok).toBe(false);
    expect(why).toContain('cannot reach 0');
    expect(logAllowed(range({ lockMax: 0 }))[0]).toBe(false);
  });

  it('refuses a bound locked BELOW zero too, not just at it', () => {
    // An all-negative bar axis locks its MAX at 0; the user can then hand-lock
    // the min at -5, and a domain reaching -5 contains zero just as surely.
    // The old test was `=== 0` and let this through (PR #173 review, LOW).
    expect(logAllowed(range({ lockMin: -5 }))[0]).toBe(false);
    expect(logAllowed(range({ lockMax: -5 }))[0]).toBe(false);
  });

  it('refuses a MANUAL pin that reaches zero, and ignores the same numbers in AUTO', () => {
    // A pin is a stated domain, so a non-positive one is stated too. An AUTO
    // fit that happens to span zero is a property of the DATA, not of this
    // record — the chart's to handle, not this function's.
    const [ok, why] = logAllowed(range({ mode: 'manual', min: -20, max: 90 }));
    expect(ok).toBe(false);
    expect(why).toContain('manual bounds');
    expect(logAllowed(range({ mode: 'auto', min: -20, max: 90 }))[0]).toBe(true);
  });
});

describe('axisFormat memoisation', () => {
  it('returns the SAME function for the same unit + precision', () => {
    // `<YAxis format>` is the one axis prop the library cannot value-compare, and
    // the call site is an inline prop, so a fresh reference each render
    // re-registers the axis every frame (PR #173 review, MEDIUM).
    expect(axisFormat('%', 2)).toBe(axisFormat('%', 2));
    expect(axisFormat(undefined)).toBe(axisFormat(undefined));
    expect(axisFormat('count')).toBe(axisFormat('count'));
  });

  it('still distinguishes the pairs it caches', () => {
    expect(axisFormat('%', 2)).not.toBe(axisFormat('%', 3));
    expect(axisFormat('%', 2)).not.toBe(axisFormat('$', 2));
    expect(axisFormat('%')).not.toBe(axisFormat('%', 1));
    // …and the cached functions still format as their own tests assert.
    expect(axisFormat('%', 3)(20.36)).toBe('20.360%');
  });
});

/**
 * A multi-output study reads N columns off ONE spec id — the thing every data
 * scanner (extent, hover, render, the dependency walk) has to go through
 * `configColumns` for. A band was the only such style; `lines` generalises it.
 */
describe('configColumns — multi-output studies', () => {
  const cfg = (style: SeriesStyle, derive?: DeriveSpec) => ({
    column: derive ? deriveId(derive) : 'iv21',
    style,
    ...(derive ? { derive } : {}),
  });

  it('reads one column for an ordinary series', () => {
    expect(configColumns(cfg('line'))).toEqual(['iv21']);
  });

  it('reads the three band columns off a band spec', () => {
    const derive: DeriveSpec = {
      op: 'bollinger',
      inputs: ['iv21'],
      params: { period: 20, stdDev: 2 },
    };
    const id = deriveId(derive);
    expect(configColumns(cfg('band', derive))).toEqual([`${id}Middle`, `${id}Upper`, `${id}Lower`]);
  });

  it("reads one column per declared output for a MACD's lines", () => {
    const derive: DeriveSpec = { op: 'macd', inputs: ['close'] };
    const id = deriveId(derive);
    // MACD names all three of its outputs, so the columns are its own suffixes.
    expect(configColumns(cfg('lines', derive))).toEqual([`${id}Line`, `${id}Signal`, `${id}Hist`]);
  });

  it('names an UNNAMED primary output, because the registry refuses an empty one', () => {
    // `trix` is `['', 'Signal']` in the catalog, and `@pond-ts/process` rejects
    // an empty suffix on a multi-output op ("'' would collide with the spec
    // id") — correctly, since with two outputs one of them cannot also BE the
    // id. So it is declared `Value`/`Signal`, and the DECLARED name is what the
    // engine writes and therefore what must be read back. Twelve studies have
    // this shape; F-charts-27.
    const derive2: DeriveSpec = { op: 'trix', inputs: ['close'] };
    const id2 = deriveId(derive2);
    expect(configColumns(cfg('lines', derive2))).toEqual([`${id2}Value`, `${id2}Signal`]);
  });

  it('degrades a `lines` config with no spec to its bare column', () => {
    // A persisted config can outlive the op that named it; reading nothing is
    // better than throwing inside a render.
    expect(configColumns({ column: 'orphan', style: 'lines' })).toEqual(['orphan']);
  });

  it('gives each output its own theme key, so one colour can carry N textures', () => {
    expect(outputKey('s-3', 0)).toBe('s-3__o0');
    expect(outputKey('s-3', 2)).toBe('s-3__o2');
    // Distinct per index — the whole point, since they share a colour.
    expect(new Set([0, 1, 2].map((i) => outputKey('s-3', i))).size).toBe(3);
  });
});

describe('currency reads in the accounting convention', () => {
  it('wraps a negative amount rather than wedging a minus after the symbol', () => {
    // `$-2.75` is not how money is written anywhere in finance. This stopped
    // being hypothetical when a `delta`-unit study — a MACD of a price — put
    // negative dollars on screen for the first time.
    expect(formatSeriesValue(-2.75, '$')).toBe('($2.75)');
    expect(formatSeriesValue(161.76, '$')).toBe('$161.76');
    expect(formatSeriesValue(0, '$')).toBe('$0.00');
  });

  it('formats axis ticks the same way, so a chip and its axis agree', () => {
    // A MACD axis ran `$5 / $0 / $-5` before this.
    const fmt = axisFormat('$');
    expect(fmt(-5)).toBe('($5)');
    expect(fmt(5)).toBe('$5');
    expect(fmt(0)).toBe('$0');
    // …and with explicit precision.
    expect(axisFormat('$', 2)(-2.5)).toBe('($2.50)');
  });

  it('leaves every other unit alone — only currency takes parentheses', () => {
    expect(formatSeriesValue(-2.75, '%')).toBe('-2.75%');
    expect(formatSeriesValue(-2.75, '')).toBe('-2.75');
    expect(formatSeriesValue(-0.23, 'log')).toBe('-0.23');
    expect(axisFormat('%')(-5)).toBe('-5.0%');
  });
});

describe('fractionTicks — stacked axes agree on their rows by construction', () => {
  const pct = axisFormat('%', 0);

  it('lands one tick at each fraction of the domain, both ends included', () => {
    expect(fractionTicks(10, 20, 3, pct)).toEqual([
      { at: 10, label: '10%' },
      { at: 15, label: '15%' },
      { at: 20, label: '20%' },
    ]);
  });

  it('puts the same FRACTIONS on two axes with different domains', () => {
    const a = fractionTicks(0, 100, 5, pct).map((t) => t.at / 100);
    const b = fractionTicks(-3, 3, 5, pct).map((t) => (t.at + 3) / 6);
    expect(a).toEqual(b);
  });

  it('draws nothing for fewer than two ticks or an inverted domain', () => {
    expect(fractionTicks(0, 1, 1, pct)).toEqual([]);
    expect(fractionTicks(5, 5, 3, pct)).toEqual([]);
    expect(fractionTicks(9, 1, 3, pct)).toEqual([]);
  });
});

describe('sourcesOf / readsFrom (TDL-CMPDUP)', () => {
  const cfg = (id: string, column: string, extra: Partial<SeriesConfig> = {}): SeriesConfig => ({
    id,
    label: id,
    color: 'blue',
    axis: 'L',
    style: 'line',
    visible: true,
    column,
    value: null,
    ...extra,
  });
  const sma = { op: 'sma', inputs: ['iv21'], params: { period: 20 } } as const;
  const a = cfg('a', 'iv21');
  const b = cfg('b', 'iv21'); // the same column seated twice

  it('a recorded parent wins over the column', () => {
    const s = cfg('s', 'sma', { derive: sma, parentIds: ['b'] });
    expect(sourcesOf([a, b, s], s).map((x) => x.id)).toEqual(['b']);
    expect(readsFrom([a, b, s], s, a)).toBe(false);
    expect(readsFrom([a, b, s], s, b)).toBe(true);
  });

  it('with nothing recorded, the first config publishing the column', () => {
    const s = cfg('s', 'sma', { derive: sma });
    expect(sourcesOf([a, b, s], s).map((x) => x.id)).toEqual(['a']);
  });

  it("a recorded PRICE node keeps a study of another of its bar's columns", () => {
    const price = cfg('p', 'close', { source: 'price' });
    const band = { op: 'bollinger', inputs: ['high'], params: { period: 20 } } as const;
    const s = cfg('s', 'band', { derive: band, source: 'price', parentIds: ['p'] });
    expect(sourcesOf([price, s], s).map((x) => x.id)).toEqual(['p']);
  });

  it("…but a vol node does not offer its source's other metrics, nor a pair its legs", () => {
    // Each vol column is its own metric node: a study of iv63 recorded on the
    // iv21 node is stale, and finds the iv63 node by its column.
    const iv63 = cfg('c', 'iv63', { source: 'vol' });
    const onA = { op: 'sma', inputs: ['iv63'], params: { period: 20 } } as const;
    const s = cfg('s', 'sma', { derive: onA, source: 'vol', parentIds: ['a'] });
    const a2 = cfg('a', 'iv21', { source: 'vol' });
    expect(sourcesOf([a2, iv63, s], s).map((x) => x.id)).toEqual(['c']);
  });

  it('a STALE record (the parent computes something else now) falls back to the column', () => {
    const moved = cfg('b', 'iv63');
    const s = cfg('s', 'sma', { derive: sma, parentIds: ['b'] });
    expect(sourcesOf([a, moved, s], s).map((x) => x.id)).toEqual(['a']);
  });

  it('a record naming a config that is GONE resolves to nothing, not the other copy', () => {
    const s = cfg('s', 'sma', { derive: sma, parentIds: ['b'] });
    expect(sourcesOf([a, s], s)).toEqual([]);
  });

  it('never itself, and nothing for a raw config', () => {
    const s = cfg('s', 'iv21', { derive: sma, parentIds: ['s'] });
    expect(sourcesOf([s, a], s).map((x) => x.id)).toEqual(['a']);
    expect(sourcesOf([a, b], a)).toEqual([]);
  });
});

describe('guideLevels', () => {
  const rsi = (id: string, over: Partial<SeriesConfig> = {}) =>
    cfg({ id, derive: { op: 'rsi', inputs: ['close'], params: { period: 14 } }, ...over });

  it("draws a study's levels on its own axis", () => {
    expect(guideLevels([rsi('a')], 'r1')).toEqual([
      { key: 'guide:r1:L:30', axis: 'r1:L', value: 30 },
      { key: 'guide:r1:L:70', axis: 'r1:L', value: 70 },
    ]);
  });

  it('draws a shared level once per axis', () => {
    const two = guideLevels(
      [rsi('a'), rsi('b', { derive: { op: 'rsi', inputs: ['close'], params: { period: 20 } } })],
      'r1',
    );
    expect(two.map((g) => g.value)).toEqual([30, 70]);
  });

  it('keeps the same level apart on two axes', () => {
    const split = guideLevels([rsi('a'), rsi('b', { axis: 'R' })], 'r1');
    expect(split.map((g) => g.axis)).toEqual(['r1:L', 'r1:L', 'r1:R', 'r1:R']);
  });

  it('draws on a grouped own axis', () => {
    expect(guideLevels([rsi('a', { axisGroup: 'g1' })], 'r1').map((g) => g.axis)).toEqual([
      configAxisId('r1', { axis: 'L', axisGroup: 'g1' }),
      configAxisId('r1', { axis: 'L', axisGroup: 'g1' }),
    ]);
  });

  it('skips a level at or below zero on a log axis', () => {
    const pctB = cfg({ id: 'b', derive: { op: 'bollingerPercentB', inputs: ['close'] } });
    expect(guideLevels([pctB], 'r1', () => true).map((g) => g.value)).toEqual([1]);
    expect(guideLevels([pctB], 'r1').map((g) => g.value)).toEqual([0, 1]);
  });

  it('skips raw metrics and studies with no levels', () => {
    const sma = cfg({ id: 's', derive: { op: 'sma', inputs: ['close'], params: { period: 20 } } });
    expect(guideLevels([cfg({ id: 'p' }), sma], 'r1')).toEqual([]);
  });
});

describe('outputLook — the ink each output of a multi-output config draws with', () => {
  const macd: SeriesConfig = {
    id: 's-m',
    column: 'm',
    label: 'MACD',
    color: 'blue',
    axis: 'L',
    style: 'lines',
    visible: true,
    value: null,
    derive: { op: 'macd', inputs: ['close'] },
  };

  it('defaults to one colour and a texture ladder, the first output solid', () => {
    expect(outputLook(macd, 0).dash).toBeUndefined();
    expect(outputLook(macd, 1).dash).toEqual(OUTPUT_DASHES[0]);
    expect(outputLook(macd, 1).color).toBe('blue');
    expect(outputLook(macd, 0).opacity).toBe(1);
  });

  it('takes per-output overrides by output NAME, falling back to the config', () => {
    const names = configOutputs(macd).map((o) => o.name);
    const styled: SeriesConfig = {
      ...macd,
      opacity: 0.5,
      outputStyles: { [names[1]!]: { color: 'amber', lineDash: 'dotted', lineWidth: 2 } },
    };
    expect(outputLook(styled, 1)).toEqual({
      color: 'amber',
      width: 2,
      dash: DOT_PATTERN,
      opacity: 0.5,
    });
    expect(outputLook(styled, 0).color).toBe('blue');
  });

  it('draws the histogram as bars — or, outputBars: false, as a third line', () => {
    expect(configOutputs(macd).map((o) => o.mark)).toEqual(['line', 'line', 'bar']);
    expect(hasBarOutput(macd)).toBe(true);
    const lines = { ...macd, outputBars: false };
    expect(configOutputs(lines).map((o) => o.mark)).toEqual(['line', 'line', 'line']);
    // Nothing drawn as bars, so the rise/fall toggle has nothing to colour.
    expect(hasBarOutput(lines)).toBe(false);
  });

  it("a series' own texture overrides its category, but never a comparison's", () => {
    const line: SeriesConfig = { ...macd, style: 'line', derive: undefined, lineDash: 'dashed' };
    expect(seriesLineDashArray(line)).toEqual(dashPattern('dashed'));
    expect(seriesLineDashArray({ ...line, column: 'cmp_close' })).toEqual(
      dashPattern(DEFAULT_CHART_SETTINGS.comparisons.dash),
    );
  });
});

describe('isStudySeries', () => {
  const base = {
    id: 's',
    label: 'Price',
    color: 'blue',
    axis: 'L',
    style: 'line',
    visible: true,
    value: null,
  } as const;
  it('a parameterless corpus study (a PMO) is a study, so it is named and nested as one', () => {
    const pmo = {
      ...base,
      column: 'pmo',
      derive: { op: 'priceMomentumOscillator', inputs: ['close'] },
    };
    expect(isStudySeries(pmo as never)).toBe(true);
  });
  it('a derived metric and a raw column are not', () => {
    const rv = { ...base, column: 'rv', derive: { op: 'realizedVol', inputs: ['ccVar'] } };
    expect(isStudySeries(rv as never)).toBe(false);
    expect(isStudySeries({ ...base, column: 'close' } as never)).toBe(false);
  });
});

describe('a multi-column data node, and a band without its middle', () => {
  const base = {
    id: 'p',
    label: 'Price',
    color: 'blue',
    axis: 'L',
    visible: true,
    value: null,
  } as const;
  it('draws one output per column, and a band between its first two', () => {
    const p = { ...base, style: 'band', column: 'open', fan: ['open', 'close'] } as const;
    expect(configOutputs(p as never).map((o) => [o.name, o.column])).toEqual([
      ['open', 'open'],
      ['close', 'close'],
    ]);
    expect(configBand(p as never)).toEqual({ lower: 'open', upper: 'close' });
    expect(configColumns(p as never).sort()).toEqual(['close', 'open']);
  });
  it('bandMiddle: false drops the centre a band would otherwise draw', () => {
    const band = { op: 'bollinger', inputs: ['close'], params: { period: 20 } } as const;
    const col = 'p1:bollinger(close;period=20)';
    const on = { ...base, style: 'band', column: col, derive: band } as const;
    expect(configBand(on as never).middle).toBeDefined();
    expect(configBand({ ...on, bandMiddle: false } as never).middle).toBeUndefined();
  });
});

describe('compareWithInput — what a hand-wired compare reads from the other side', () => {
  const BB: DeriveSpec = { op: 'bollinger', inputs: ['iv21'], params: { period: 20, stdDev: 2 } };
  const SMA: DeriveSpec = { op: 'sma', inputs: ['close'], params: { period: 20 } };

  it('one line: its spec or its column, and no output may be named', () => {
    expect(compareWithInput({ column: 'close', style: 'line' })).toBe('close');
    expect(compareWithInput({ column: deriveId(SMA), derive: SMA, style: 'line' })).toEqual(SMA);
    expect(compareWithInput({ column: deriveId(SMA), derive: SMA, style: 'line' }, 'x')).toBeNull();
  });

  it('a multi-output study: the picked output, and only one it draws', () => {
    const bb = { column: deriveId(BB), derive: BB, style: 'band' as const };
    expect(compareWithInput(bb)).toBeNull();
    expect(compareWithInput(bb, 'Upper')).toEqual({ from: BB, output: 'Upper' });
    expect(compareWithInput(bb, 'Nonesuch')).toBeNull();
  });

  it('a band hiding its middle does not offer it', () => {
    const bb = { column: deriveId(BB), derive: BB, style: 'band' as const, bandMiddle: false };
    expect(compareWithInput(bb, 'Upper')).toEqual({ from: BB, output: 'Upper' });
    expect(compareWithInput(bb, 'Middle')).toBeNull();
  });

  it('a fanned study: the spec on that output', () => {
    const fanned = {
      column: deriveId(BB),
      derive: {
        op: 'sma' as const,
        inputs: [{ from: BB, output: 'Upper' }],
        params: { period: 5 },
      },
      fan: ['Upper', 'Lower'],
      style: 'lines' as const,
    };
    const lower = compareWithInput(fanned, 'Lower');
    expect(lower).toEqual(withFanOutput(fanned.derive, 'Lower'));
    expect(compareWithInput(fanned, 'Middle')).toBeNull();
  });

  it('a data node drawing several columns: the column itself', () => {
    const fan = { column: 'open', fan: ['open', 'close'], style: 'lines' as const };
    expect(compareWithInput(fan)).toBeNull();
    expect(compareWithInput(fan, 'close')).toBe('close');
    expect(compareWithInput(fan, 'high')).toBeNull();
    expect(compareWithInput(fan, '')).toBeNull();
    // Back to one column, it still answers to that column's name.
    expect(compareWithInput({ column: 'close', style: 'line' }, 'close')).toBe('close');
  });
});
