/** The config for one plotted series — shared by the legend chips, the controls
 *  popover, and the chart. The chart reads `color`/`axis`/`style`/`visible`; the
 *  chips + controls read `label`/`value`/`unit`. **`id` is identity, `column` is
 *  data** — see {@link SeriesConfig}; they are deliberately two fields. */
export type SeriesAxis = 'L' | 'R';

/** Draw style for the PRIMARY ticker's series. `line`/`area`/`bar` apply to any
 *  series; `candle` (a first-class OHLC candlestick — `@pond-ts/charts`
 *  `<Candlestick>`) needs OHLC columns, so it's offered only on the price series.
 *  `bar`/`candle` bin the series into {@link SeriesConfig.window} windows (pond
 *  aggregates). Note: `dashed` is NOT a style — dashing is
 *  reserved to encode the comparison ticker (texture = primary/compare, color =
 *  series), applied automatically by the chart, never chosen per series. */
export type SeriesStyle = 'line' | 'area' | 'bar' | 'candle' | 'band' | 'lines';

/**
 * The three columns a `band` config reads. Its `column` is the SPEC ID, which
 * for a multi-output op is a PREFIX rather than a column of its own — the
 * engine names `${id}Middle` / `Upper` / `Lower` off it. So a band is the one
 * style whose `column` is not directly readable, and everything that scans a
 * config's data (extent, hover, render) goes through here instead.
 */
export function bandColumns(column: string): { middle: string; upper: string; lower: string } {
  const [middle, upper, lower] = BAND_OUTPUTS.map((suffix) => `${column}${suffix}`);
  return { middle: middle!, upper: upper!, lower: lower! };
}

/**
 * Whether a config draws a bar-marked output — i.e. whether the rise/fall
 * toggle means anything for it.
 *
 * A `lines` config is a multi-output study, and only some of those carry a
 * histogram among their outputs (a MACD does; a stochastic does not). Offering
 * the toggle on a study with nothing to colour would be a control that does
 * nothing.
 */
export function hasBarOutput(
  c: Pick<SeriesConfig, 'style' | 'derive' | 'column' | 'fan' | 'outputBars'>,
): boolean {
  if (c.style !== 'lines' || !c.derive) return false;
  return configOutputs(c).some((o) => o.mark === 'bar');
}

/**
 * Whether {@link SeriesConfig.outputBars} means anything for a config: a
 * `lines` study whose op draws an output as bars (a MACD), however it is drawn
 * now. {@link hasBarOutput} answers "does it draw bars?", which turns false
 * the moment the bars become lines — a host gating its bars/lines control on
 * that would hide the control with no way back.
 */
export function offersOutputBars(
  c: Pick<SeriesConfig, 'style' | 'derive' | 'column' | 'fan'>,
): boolean {
  return hasBarOutput({ ...c, outputBars: undefined });
}

/**
 * The per-output theme key for a `lines` config.
 *
 * One colour, N textures — a study's outputs are ONE series (a MACD is one
 * study), so varying colour across them would fight the "colour = series"
 * encoding. Mirrors the `__cmp` key, which does the same thing for a
 * comparison counterpart.
 */
export const outputKey = (id: string, i: number): string => `${id}__o${i}`;

/**
 * One drawn output of a config — its NAME (the declared suffix, or for a
 * fanned study the source output it runs on), the column it reads, and its
 * mark. Index-aligned with {@link outputKey}.
 */
export interface ConfigOutput {
  /** `''` for a single-output config; `'Upper'`, `'Signal'`, … otherwise. */
  name: string;
  column: string;
  mark: 'line' | 'bar';
}

/**
 * The outputs a config draws, in order — the one answer to "what lines does
 * this config put on the canvas, and what is each called?".
 *
 * Four shapes:
 *
 * - **A multi-column data node** ({@link SeriesConfig.fan} on a raw config):
 *   one output per column of its source it draws, named by the column.
 * - **A fanned study** ({@link SeriesConfig.fan}): one output per source output
 *   it runs on, each its own spec (`withFanOutput`) and so its own column.
 * - **A multi-output op**: one per declared suffix, named off the spec id.
 * - **Anything else**: its one column, unnamed.
 *
 * A config whose `derive` is gone degrades to its bare column rather than
 * throwing (a persisted config can outlive the op that named it).
 */
export function configOutputs(
  c: Pick<SeriesConfig, 'column' | 'derive' | 'fan'> & { outputBars?: boolean },
): ConfigOutput[] {
  // `outputBars: false` draws an op's bar outputs as lines.
  const markOf = (op: string, name: string) =>
    c.outputBars === false ? 'line' : outputMark(op, name);
  if (!c.derive && c.fan && c.fan.length > 0)
    return c.fan.map((column) => ({ name: column, column, mark: 'line' }));
  if (c.derive && c.fan && c.fan.length > 0) {
    const mark = markOf(c.derive.op, '');
    const derive = c.derive;
    return c.fan.map((name) => ({ name, column: deriveId(withFanOutput(derive, name)), mark }));
  }
  if (c.derive) {
    const op = c.derive.op;
    const outs = opOutputs(op);
    if (outs.length > 1)
      return outs.map((name) => ({
        name,
        column: `${c.column}${name}`,
        mark: markOf(op, name),
      }));
  }
  return [{ name: '', column: c.column, mark: 'line' }];
}

/**
 * The columns a `band` config draws between (and its centre line, when it has
 * one). A fanned band — an SMA of a band's `Upper` and `Lower` — may have no
 * centre at all; an op's own band always does (`bandColumns`) unless it is told
 * not to draw it (`bandMiddle: false`). A multi-column data node's band runs
 * between its first two columns, with no centre.
 */
export function configBand(
  c: Pick<SeriesConfig, 'column' | 'derive' | 'fan'> & { bandMiddle?: boolean },
): {
  middle?: string;
  upper: string;
  lower: string;
} {
  const b = bandOf(c);
  if (c.bandMiddle === false && b.middle) return { upper: b.upper, lower: b.lower };
  return b;
}

function bandOf(c: Pick<SeriesConfig, 'column' | 'derive' | 'fan'>): {
  middle?: string;
  upper: string;
  lower: string;
} {
  if (!c.derive && c.fan && c.fan.length > 0)
    return { lower: c.fan[0]!, upper: c.fan[1] ?? c.fan[0]! };
  if (c.derive && c.fan && c.fan.length > 0) {
    const by = new Map(configOutputs(c).map((o) => [o.name, o.column]));
    const middle = by.get('Middle');
    return {
      ...(middle ? { middle } : {}),
      upper: by.get('Upper') ?? c.column,
      lower: by.get('Lower') ?? c.column,
    };
  }
  return bandColumns(c.column);
}

/**
 * Whether a fan over `outputs` draws as a BAND: it runs on a band's two edges.
 * A centre is optional — smoothing a band's bounds is still a band.
 */
export const fanIsBand = (outputs: readonly string[]): boolean =>
  outputs.includes('Upper') && outputs.includes('Lower');

/**
 * The specs a config folds — one, or one per output of a fanned study. The
 * prepare step folds every one of them, so each fanned line has a column.
 */
export function configSpecs(c: Pick<SeriesConfig, 'derive' | 'fan'>): DeriveSpec[] {
  if (!c.derive) return [];
  const derive = c.derive;
  return c.fan && c.fan.length > 0 ? c.fan.map((o) => withFanOutput(derive, o)) : [derive];
}

/**
 * The columns OTHER configs can be built on — what a study of this one may
 * read. A config's `column`, and for a fanned study each of its lines' too:
 * an EMA of the `Lower` line of a fanned SMA reads that line's column, not
 * the `Upper` one the config is named by.
 */
export function publishedColumns(c: Pick<SeriesConfig, 'column' | 'derive' | 'fan'>): string[] {
  return c.fan && c.fan.length > 0 ? configOutputs(c).map((o) => o.column) : [c.column];
}

/**
 * The columns a config actually reads — one for most styles, two or three for
 * a `band`, and one per output for `lines`.
 *
 * The single place that answers "what data does this config touch?", so a new
 * multi-output study doesn't have to be found in five scanners.
 */
export function configColumns(c: {
  column: string;
  style: SeriesStyle;
  derive?: DeriveSpec;
  fan?: readonly string[];
  bandMiddle?: boolean;
}): string[] {
  if (c.style === 'band') {
    const b = configBand(c);
    return [...(b.middle ? [b.middle] : []), b.upper, b.lower];
  }
  if (c.style === 'lines' || (c.fan && c.fan.length > 0))
    return configOutputs(c).map((o) => o.column);
  return [c.column];
}

// The aggregation window for `bar`/`candle` + the study `DeriveSpec` are owned by
// `@tidal-ts/core` (where the windowing + derive seam live) — imported for
// `SeriesConfig` below and re-exported so UI code has one import site for the
// series vocabulary.
import {
  BAND_OUTPUTS,
  BAR_PRICE_COLUMNS,
  COMPARE_PREFIX,
  deriveId,
  hasPairOp,
  inputNames,
  isPairOp,
  isPickedInput,
  isStudyOp,
  opOutputs,
  opParams,
  outputMark,
  studyLevels,
  usesCompare,
  withFanOutput,
} from '@tidal-ts/core';
import type { DeriveInput, DeriveSpec, PairOp, SeriesWindow } from '@tidal-ts/core';
export type { DeriveSpec, SeriesWindow };

// Candle-only sub-options, straight off `<Candlestick>`: the mark shape and what
// drives its colour. Re-exported so the controls + app share one vocabulary.
import type { CandleVariant, ColorBy } from '@pond-ts/charts';
export type { CandleVariant, ColorBy };

// The app-wide presentation defaults the category resolvers below read.
import {
  DEFAULT_CHART_SETTINGS,
  type CategoryLineStyle,
  type ChartSettings,
  type LineDash,
} from './chartSettings.js';

/**
 * One seated series.
 *
 * **`id` and `column` are two different things, and keeping them apart is the
 * point.** `id` is the config's *identity*: an opaque key its host mints once
 * (`s-3`) and never rewrites — it keys selection, expansion, the chart theme
 * (`as={c.id}`), the tracker, axis membership (`configAxisId`) and every user
 * override. `column` is the *data*: the column this config reads out of its
 * `source`, which for a derived config is `deriveId(derive)` and is therefore
 * **recomputed on every spec edit**.
 *
 * They used to be one string, which meant editing a study's period (or a pair
 * leg, or a tenor) minted a new identity and silently threw away the user's
 * colour, axis and pins. An id is never a column name and must never be used as
 * one — the two are unrelated strings by construction, so a mix-up reads no data
 * at all rather than quietly reading the wrong thing.
 */
export interface SeriesConfig {
  /** Stable identity — opaque, minted by the host, **never** parsed or used as a
   *  data column. Survives every edit to the config's spec. */
  id: string;
  /** The data column to read from the config's `source`. A raw metric names a
   *  feed column (`iv21`, `close`); a derived one names its folded output
   *  (`deriveId(derive)`), which changes whenever the spec does. */
  column: string;
  label: string;
  /** A curated palette **key** (`'blue'`, resolved by the host's palette) or a raw custom
   *  CSS color from the controls' escape hatch. DOM resolves it via
   *  `seriesStrokeVar`, the canvas via `chartTheme.resolveSeriesColor`. */
  color: string;
  axis: SeriesAxis;
  /**
   * Which y-axis on its side this series scales on — the axis panel's
   * membership.
   *
   * Absent ⇒ the side's SHARED axis. A string names a separate axis on that
   * side, and series naming the same one **share a scale** — which a boolean
   * `ownAxis` could not express: two unlinked series each got a private axis
   * with no way to put them together (Peter, 2026-08-18, wanting to drag one
   * member onto another's axis).
   *
   * Unlinking mints the config's own id as the key, so an own axis keeps the
   * id it always had (`rowId:side:configId`) and its range pin with it. A
   * non-shared axis never binds the side's unit (the unit gate applies to
   * shared members only), which is what lets a unitless spread arrive on a
   * bound side.
   */
  axisGroup?: string;
  style: SeriesStyle;
  /** Aggregation window for `bar`/`candle`. Defaults to `'1d'` (the native bar) —
   *  ignored by `line`/`area`, which draw the raw series. */
  window?: SeriesWindow;
  /** Candle-only: the mark shape (`<Candlestick variant>`). Default `'candle'`. */
  candleVariant?: CandleVariant;
  /** Candle-only: `'series'` (one colour — the series' `color`) or `'direction'`
   *  (market green/red off open-vs-close). Default `'series'`. */
  candleColorBy?: ColorBy;
  visible: boolean;
  /** Which keyed data source this series reads (`'vol'` / `'price'`) in the
   *  rows model — rows are viewports, sources are a separate axis. Defaults to
   *  the row's source at the render boundary. */
  source?: string;
  /** Latest value for the chip/controls readout (null until data). */
  value: number | null;
  /** Value suffix, e.g. `%`. */
  unit?: string;
  /** For a tenor-bearing metric: the family name (`ATM Vol`) + its tenor. The
   *  controls show the family on the main row and the tenor on a params sub-line
   *  (`21D`), so the identity reads as name + params rather than one long label. */
  family?: string;
  tenor?: number;
  /** Which censor variant this series reads, when its metric takes that
   *  parameter (`'i'` / `'h'` / `'on'` / `'off'` — the host's censor vocabulary).
   *  Shown on the params sub-line beside the tenor, and editable there.
   *
   *  The `column` is the truth and this follows it; it is carried on the config
   *  so the controls can render the current choice without a catalog lookup, the
   *  same way `family`/`tenor` are. */
  censor?: string;
  /** A **leg group** member — one leg of an unjoined pair. Absent for every
   *  ordinary series and for a JOINED pair (which is a single config).
   *  See {@link SeriesGroup}. */
  group?: SeriesGroup;
  /** A **study**: this series induces its column (`sma(20)` of another) rather
   *  than reading raw data — so `column === deriveId(derive)` and moves with the
   *  spec, while `id` stands still. The render folds the op onto the source
   *  series via `applyDerived`. Absent ⇒ raw. */
  derive?: DeriveSpec;
  /**
   * The configs this one is BUILT ON, index-aligned with its spec's inputs
   * (`inputNames(derive)`) — a study's one parent, a joined pair's two legs.
   *
   * The spec names its inputs by COLUMN, and that stays: the column is the
   * DATA, content-addressed, computed once however many configs read it. What
   * a column cannot say is WHICH config a derived one belongs to, and once the
   * same metric can be seated twice — price on two rows, each with its own
   * chain of studies — two configs share a column and "which one is this
   * study on" has two answers. This is the answer, recorded when it was known:
   * at the moment the study was added from one particular config's button.
   *
   * An entry is honoured only while it still names a config that PUBLISHES
   * that input's column. An entry absent, or naming a config that computes
   * something else now (a stale record), falls back to the column — which is
   * how every config written before this field is read. An entry naming a
   * config that is GONE resolves to nothing: the parent was removed, and
   * re-binding its orphan to whichever other config shares the column would
   * hand it to a copy it was never on.
   */
  parentIds?: readonly (string | undefined)[];
  /** Stroke width (px) for `line`/`area`. Omitted ⇒ the category default from
   *  the chart settings (see {@link seriesLineWidth}). */
  lineWidth?: number;
  /** Direction coloring for a `bar`/`candle` series: `'split'` (rise/fall pair)
   *  vs `'single'` (the series' own `color`). Omitted ⇒ the chart settings'
   *  default for that mark (legacy `candleColorBy` respected as a fallback). */
  colorMode?: 'single' | 'split';
  /** Split-mode rise/fall color keys (palette / `positive`·`negative` market
   *  keys / raw CSS). Omitted ⇒ the chart settings' defaults. */
  riseColor?: string;
  fallColor?: string;
  /** The line's texture. Omitted ⇒ the category default from the chart
   *  settings (see {@link seriesLineDashArray}). A comparison-reading series
   *  keeps its own texture: there, dashing is what says "the other symbol". */
  lineDash?: LineDash;
  /** How opaque the series draws, `0..1`. Omitted ⇒ `1`. Multiplies with the
   *  chart's own dimming and with a fill's own translucency, so a half-opaque
   *  band is half as strong a wash, not an opaque one. A LINE fades only when
   *  its colour resolves to hex or `rgb()`/`rgba()`; another form (`hsl()`, a
   *  named colour, `var()`) draws at full strength — resolve to hex to fade. */
  opacity?: number;
  /**
   * Per-OUTPUT ink for a config that draws several lines (a MACD's `Signal`, a
   * band's `Middle`, one line of a fanned study), keyed by the output's name
   * ({@link ConfigOutput.name}). Every field falls back to the config's own,
   * then to the output's default texture — so an empty entry changes nothing,
   * and a study recoloured as a whole still recolours every output it has not
   * been told otherwise about.
   */
  outputStyles?: Readonly<Record<string, OutputStyle>>;
  /**
   * How this config draws when it draws AS a comparison ({@link drawsAsCompare}
   * — the dashed copy of a metric on the other symbol, or a study on it). Each
   * field overrides that one line's default and nothing else: its weight and
   * texture (else the config's own `lineWidth` for the weight, then the
   * settings' `comparisons` category), its colour (else
   * {@link TimeSeriesChartProps.compareInk} on the compared side, else the
   * config's own) and its opacity (else the config's own). An empty entry
   * changes nothing. Ignored on a series that does not draw as a comparison,
   * so a host may keep it on a metric whose copy it builds by spreading the
   * metric, and the copy picks it up.
   */
  compareStyle?: OutputStyle;
  /**
   * The outputs of its multi-output source this study runs on, when it runs on
   * MORE than one — an SMA of a band's `Upper` and `Lower` is one study drawing
   * two smoothed edges, not two studies.
   *
   * `derive` reads the first of them, so `column` and every single-spec reader
   * (params, labels, the panel) keep working unchanged; each other output's
   * spec is the same chain with the bottom pick swapped (`withFanOutput`), so a
   * retune moves every line together. Absent ⇒ the one output `derive` picks.
   * A fan over a band's two edges draws as a `band`; anything else as `lines`.
   *
   * On a DATA node (no `derive`) it is the columns of its source it draws —
   * a price's `open` and `close` — `column` being the first: two may draw as a
   * `band` between them, any number as `lines`.
   */
  fan?: readonly string[];
  /**
   * Whether a `band` draws its centre line. `false` draws the wash alone (a
   * Bollinger as just its band); omitted ⇒ the centre is drawn when the band
   * has one.
   */
  bandMiddle?: boolean;
  /**
   * Whether a `lines` study draws the outputs its op draws as BARS (a MACD's
   * `Hist`) as bars. `false` draws every output as a line; omitted ⇒ each
   * output takes its op's own mark (`outputMark`). Only a `lines` study reads
   * it ({@link offersOutputBars}): a single-output histogram (an Awesome
   * Oscillator) is `style: 'bar'`, and becomes a line by its `style`.
   */
  outputBars?: boolean;
  /**
   * The function a **compare** applies to this metric and the same metric on
   * the comparison symbol — `ratio` reads `A / B`. Set on the ROOT of a chain
   * (a metric, never a study), it joins the two into ONE line and every study
   * on the metric runs on that joined line: `sma(close)` draws as
   * `sma(ratio(close, cmp_close))`.
   *
   * It is a setting about how to read a comparison, so with no comparison named
   * it SLEEPS: the chain draws on the primary alone, and the function comes
   * back with the next comparison. Absent ⇒ no function: under a comparison the
   * metric draws twice, once per symbol. The host does the rewriting at render
   * time; the config itself keeps its own spec, so clearing the function, or
   * the comparison, has nothing to restore.
   */
  compareFn?: PairOp;
  /**
   * What a compare reads as its other side (inB), when it is **wired by hand**
   * rather than automatic. Absent ⇒ automatic: the same chain on the
   * comparison symbol. Set ⇒ the output of the config `id`, read on the
   * primary symbol or on the comparison (`side`) — `iv21` against `hv21`, or
   * against `close` with a `ratio`. Set on the ROOT of a chain, like
   * {@link compareFn}; the studies on the metric mirror onto this input, and a
   * function joins the metric with it.
   *
   * Saved with the config, and kept when the comparison goes away: like the
   * function, it sleeps until there is a comparison again. The host does the
   * wiring at render time and treats an `id` that no longer exists as
   * automatic. The terminal machine drops a wiring as soon as the other side
   * is removed or the line it reads stops being drawn: it joins a pair, or a
   * wiring with no {@link CompareWith.output} finds it drawing several lines,
   * or the named line is no longer one of its lines.
   *
   * The other side is read as its own PLAIN output, never its compare — so
   * two metrics wired to each other, or a metric wired to its own study, form
   * no cycle.
   *
   * The other config may be on **another source** (ATM vol against realized
   * vol on price). The host rebinds its input under `sourcePrefix(source)`
   * (`~price_close`) before any symbol prefix, and the fold joins that
   * source's raw columns onto the metric's rows; its spec runs there, on the
   * metric's rows, like every other part of a compare.
   */
  compareWith?: CompareWith;
  /**
   * The symbol a compare's other side (inB) is **locked** to — `SPY` — in
   * place of the bar's comparison. Absent ⇒ inB reads the comparison, as
   * before. Set on the ROOT of a chain, like {@link compareFn}. What it means,
   * which the HOST builds at render time as it does the rest of a compare: the
   * automatic other side is the same chain on this symbol, and a wiring with
   * `side: 'comparison'` reads the wired config on this symbol. A wiring with
   * `side: 'primary'` reads no other symbol, so the lock changes nothing there.
   *
   * Unlike the rest of a compare it never SLEEPS: it does not depend on the
   * bar, so it draws with no comparison named. The host fetches the symbol,
   * hands it to the fold as `SourceInput.pinned`, and rebinds the chain onto
   * its columns with `underPrefix(input, pinnedPrefix(symbol))`
   * (`cmp_@SPY_close`). Saved with the config and
   * carried by a preset, the one symbol a preset carries.
   */
  compareOn?: string;
}

/** A compare's hand-wired other side — see {@link SeriesConfig.compareWith}. */
export interface CompareWith {
  /** The config whose output is the other side. */
  id: string;
  /** Read on the primary symbol, or on the comparison. */
  side: 'primary' | 'comparison';
  /**
   * Which of its lines, when the other config draws several — a Bollinger's
   * `Upper`, one column of a data node drawing open and close, one output of
   * a fanned study — by the name {@link configOutputs} gives it. Absent for a
   * config with one line.
   */
  output?: string;
}

/**
 * What a compare reads as its other side from `other` — the input a spec
 * names it by ({@link CompareWith}): its spec or its raw column for one line;
 * for one line of several, the column, the fanned spec or the PICKED output
 * that is that line. Only a line the config DRAWS ({@link configColumns}):
 * not a Bollinger's hidden middle, nor a third column of a two-line band.
 *
 * `null` when `output` names none of its drawn lines, or is missing for a
 * config that draws several. A data node back to ONE column still answers to
 * that column's name, so a wiring on `close` survives the node dropping
 * `open`.
 */
export function compareWithInput(
  other: Pick<SeriesConfig, 'column' | 'derive' | 'fan' | 'style' | 'bandMiddle'>,
  output?: string,
): DeriveInput | null {
  const drawn = new Set(configColumns(other));
  const lines = configOutputs(other).filter((o) => drawn.has(o.column));
  const several = lines.length > 1 || other.style === 'band' || other.style === 'lines';
  if (output === undefined) return several ? null : (other.derive ?? other.column);
  if (!several) return !other.derive && output === other.column ? other.column : null;
  if (!lines.some((o) => o.name === output)) return null;
  if (other.fan && other.fan.length > 0)
    return other.derive ? withFanOutput(other.derive, output) : output;
  return other.derive ? { from: other.derive, output } : null;
}

/** The textures in display order. */
export const LINE_DASHES: readonly LineDash[] = ['solid', 'dashed', 'dotted'];

/** Ink for ONE output of a multi-output config — see
 *  {@link SeriesConfig.outputStyles}. Every field is an override. */
export interface OutputStyle {
  color?: string;
  lineWidth?: number;
  lineDash?: LineDash;
  opacity?: number;
}

// --- Axis identity ------------------------------------------------------------
// One vocabulary for the chart (renders the axes), the machine (keys the range
// state), and the host (builds the panel model). A row-side's SHARED axis is
// `rowId:side`; an unlinked series' OWN axis appends its config id. Config ids
// (engine specIds) contain `:`/parens, so these ids are built here and never
// parsed — carry `rowId`/`side` alongside wherever they're needed.

/** A row-side's shared axis id (once the chart's private `rowAxis`). */
export const sharedAxisId = (rowId: string, side: SeriesAxis): string =>
  `${rowId}:${side === 'R' ? 'R' : 'L'}`;

/** A non-shared axis's id on a row side, keyed by its group. */
export const seriesAxisId = (rowId: string, side: SeriesAxis, group: string): string =>
  `${sharedAxisId(rowId, side)}:${group}`;

/** The axis a config actually scales on: its own when unlinked, else the shared. */
export const configAxisId = (rowId: string, c: Pick<SeriesConfig, 'axis' | 'axisGroup'>): string =>
  c.axisGroup ? seriesAxisId(rowId, c.axis, c.axisGroup) : sharedAxisId(rowId, c.axis);

/** The guide levels a row draws: each drawn study's {@link studyLevels} on its
 *  own axis, once per (axis, value) — two RSIs sharing an axis draw one 30
 *  and one 70. Drawn as `<Baseline role="guide">`; a host styles the role. */
export function guideLevels(
  drawn: readonly SeriesConfig[],
  rowId: string,
  isLog: (axisId: string) => boolean = () => false,
): { key: string; axis: string; value: number }[] {
  const out = new Map<string, { key: string; axis: string; value: number }>();
  for (const c of drawn) {
    if (!c.derive) continue;
    const axis = configAxisId(rowId, c);
    for (const value of studyLevels(c.derive.op)) {
      // A log scale has no 0 or below (%B's 0, a zero line): skip, not NaN.
      if (value <= 0 && isLog(axis)) continue;
      const key = `guide:${axis}:${value}`;
      if (!out.has(key)) out.set(key, { key, axis, value });
    }
  }
  return [...out.values()];
}

/** Per-axis range state (the terminal machine's `axisRanges` values): `manual`
 *  pins the axis to `[min, max]`; `auto` with values present is the **preserved
 *  manual memory** (the legacy triple — "Auto fit was …" / re-manual restores).
 *  An axis with no entry at all has simply never been touched. `unit` is the
 *  unit the pin was set FOR: a shared axis id (`rowId:side`) can be re-bound
 *  to a different unit later (remove the old series, move a new one over), and
 *  a pin only applies while the axis still reads in its unit — a mismatched
 *  entry is treated as absent everywhere (PR #132 review, MEDIUM). */
export interface AxisRange {
  mode: 'auto' | 'manual';
  /** The manual pin, and its preserved memory once `mode` is back to `auto`.
   *  **Optional**, because an axis can carry a {@link AxisRange.lockMin} without
   *  ever having been pinned — a bar's zero floor is not a manual range, and
   *  fabricating one would put a bogus "Auto fit was …" memory behind it. */
  min?: number;
  max?: number;
  unit: string;
  /**
   * HARD LIMITS on each bound, independent of {@link mode}. A number fixes that
   * bound against **both** auto-fit and gestures; absent leaves it free.
   *
   * Deliberately separate fields from `min`/`max`: those are the manual pin (and
   * its preserved memory when `mode` is back to `auto`), which is a different
   * thing — an axis can be auto-fitting its top while its floor is nailed to
   * zero, and one pair of numbers cannot say that.
   *
   * The reason they exist: a bar rests on a baseline, and a baseline that slides
   * under a pan reads as the data moving. Locking `min` to `0` states that as a
   * constraint on the axis rather than as a special mode for the gesture — so
   * there is no "is this axis in bar mode?" question to get wrong at gesture
   * time, and the user can see the lock and switch it off (`TDL-AXISLOCK`).
   */
  lockMin?: number;
  lockMax?: number;
  /**
   * What an AUTO axis fits to: `'viewport'` (the default, and what the library
   * has always done — the extent of what is on screen) or `'metric'` (the whole
   * series, so the scale holds still while you pan across it).
   *
   * Only consulted while `mode` is `auto`; a manual pin has already answered the
   * question. Ignored per-bound wherever a lock has.
   */
  autoBasis?: 'metric' | 'viewport';
  /**
   * Fit symmetrically about zero — `[-m, +m]` for `m` the larger absolute
   * bound. The honest scale for a signed series (a spread, a change), where an
   * asymmetric fit makes a small move look like a large one on whichever side
   * happens to be tighter.
   */
  centerZero?: boolean;
  /**
   * Decimal places for this axis's tick labels, 0–4. Absent keeps each unit's
   * own default (`%` one place, `$` whole dollars, a count compacted to
   * `1.2M`). It overrides the DECIMALS only — the unit keeps its symbol and
   * placement, so `$` at 0 reads `$162` and at 3 reads `$161.760`.
   */
  precision?: number;
  /**
   * The scale this axis draws on. `log` is base-10, for data spanning orders of
   * magnitude.
   *
   * **`log` and a `0` bound lock are mutually exclusive** — log(0) is undefined,
   * so an axis cannot both be logarithmic and contain zero. The panel refuses
   * `log` while either bound is locked at 0 rather than silently dropping the
   * lock (which would move a bar's baseline, the exact failure the lock exists
   * to prevent). Unlock the bound first.
   *
   * `symlog` — linear through zero, logarithmic beyond — is the scale that CAN
   * hold both, and charts supports it; it is deliberately not offered yet
   * (Peter asked for linear|log).
   */
  scaleType?: 'linear' | 'log';
}

/**
 * Whether an axis's entry says nothing — no lock, no pin, no memory, no format
 * or fit choice — and can therefore be dropped rather than accumulate an empty
 * per axis ever touched.
 *
 * **One definition on purpose.** Each writer used to carry its own copy of this
 * test, and two of the three had fallen behind the fields the type had grown:
 * clearing a lock deleted the axis's `precision` and `scaleType` with it, and
 * toggling centre-zero off did the same. A predicate that lives beside the type
 * cannot drift from it that way.
 */
export function axisRangeIsEmpty(r: AxisRange): boolean {
  return (
    r.mode === 'auto' &&
    r.min === undefined &&
    r.max === undefined &&
    r.lockMin === undefined &&
    r.lockMax === undefined &&
    r.autoBasis === undefined &&
    r.centerZero === undefined &&
    r.precision === undefined &&
    r.scaleType === undefined
  );
}

/** The 0–4 precision choices an axis offers. */
export const AXIS_PRECISIONS = [0, 1, 2, 3, 4] as const;

/**
 * Whether `log` may be chosen for an axis. A log scale cannot contain zero or
 * anything below it, so any bound the STATE nails at or under `0` — a hard lock
 * or a manual pin — refuses it. The reason is the second element, for the
 * disabled control's tooltip.
 *
 * Only what the range can state is checked. An AUTO fit that happens to span
 * zero is a property of the data, not of this record, so it is the chart's to
 * handle (PR #173 review, LOW: the old test was `=== 0` on the two locks, which
 * let a hand-locked `-5` floor through while the doc claimed the stronger
 * property).
 */
export function logAllowed(range: AxisRange | undefined): [boolean, string?] {
  if (!range) return [true];
  const nonPositive = (v: number | undefined) => v !== undefined && v <= 0;
  if (nonPositive(range.lockMin) || nonPositive(range.lockMax))
    return [false, 'A log axis cannot reach 0 — unlock the bound pinned there first'];
  if (range.mode === 'manual' && (nonPositive(range.min) || nonPositive(range.max)))
    return [false, 'A log axis cannot reach 0 — raise the manual bounds above it first'];
  return [true];
}

/**
 * An axis tick formatter: the unit's own format, with `precision` overriding
 * how many decimals it carries.
 *
 * Precision changes the DECIMALS, never the unit's identity — `$` keeps its
 * symbol in front, `%` its sign behind, a count its compact `M`/`K` suffix, and
 * a variance its exponential form (where the precision is the mantissa's).
 * Omitted, every unit formats exactly as it did before this existed.
 *
 * The returned function is MEMOISED on `(unit, precision)`. `<YAxis format>` is
 * the one axis prop the library cannot value-compare (`YAxis.d.ts`: a fresh
 * function reference re-registers the axis every render), and the call site is
 * an inline prop inside a render, so a stable identity has to come from here.
 * The cache is bounded by the unit vocabulary × six precisions.
 */
const AXIS_FORMATS = new Map<string, (v: number) => string>();

/**
 * Ticks at the same FRACTIONS of an axis's own domain — `i / (count - 1)` of the
 * way from `min` to `max`, labelled by `format`.
 *
 * Several own-axes stacked on one side each nice their ticks independently, so
 * their rows land at different heights and the one grid the row draws (from the
 * first axis) lines up with exactly one of them. Pinning every axis to explicit
 * bounds and to these ticks makes the rows agree by construction, and the
 * gridlines then read as every axis's grid. Only meaningful when both bounds are
 * fixed, which is why the chart takes the count through `axisOptions` and
 * ignores it when either bound is free. Fewer than two ticks, or an inverted
 * domain, is nothing to draw.
 */
export function fractionTicks(
  min: number,
  max: number,
  count: number,
  format: (v: number) => string,
): Array<{ at: number; label: string }> {
  if (!(count >= 2) || !(max > min)) return [];
  return Array.from({ length: count }, (_, i) => {
    const at = min + ((max - min) * i) / (count - 1);
    return { at, label: format(at) };
  });
}

export function axisFormat(unit: string | undefined, precision?: number): (v: number) => string {
  const key = `${unit ?? ''}|${precision ?? ''}`;
  const memo = AXIS_FORMATS.get(key);
  if (memo) return memo;
  const built = buildAxisFormat(unit, precision);
  AXIS_FORMATS.set(key, built);
  return built;
}

function buildAxisFormat(unit: string | undefined, precision?: number): (v: number) => string {
  const p = precision;
  // Same accounting convention as the chips: a MACD axis ran `$5 / $0 / $-5`
  // before this, where the tick beside it now reads `($5)`.
  if (unit === '$') return (v) => formatCurrency(v, p === undefined ? 0 : p);
  if (unit === '%') return (v) => `${v.toFixed(p ?? 1)}%`;
  if (unit === 'variance') return (v) => v.toExponential(p ?? 1);
  if (unit === 'count') {
    const fmt = new Intl.NumberFormat('en', {
      notation: 'compact',
      maximumFractionDigits: p ?? 1,
    });
    return (v) => fmt.format(v);
  }
  // The unitless default keeps its "compact above 10k" rule, which is about
  // legibility rather than decimals, so precision tunes only the plain branch.
  const compact = new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: p ?? 1,
  });
  return (v) => (Math.abs(v) >= 10_000 ? compact.format(v) : v.toFixed(p ?? 1));
}

/** Make a fitted extent symmetric about zero — `[-m, +m]`. `null` when there is
 *  nothing to centre (no data), so the caller falls back to the library's fit. */
export function centerOnZero(
  fit: { min: number; max: number } | null | undefined,
): { min: number; max: number } | null {
  if (!fit) return null;
  const m = Math.max(Math.abs(fit.min), Math.abs(fit.max));
  // An all-zero series has no magnitude to mirror; leave it to the library
  // rather than emitting the degenerate [0, 0] no axis can draw.
  return m > 0 ? { min: -m, max: m } : null;
}

/**
 * What to hand `<YAxis min|max>` for an axis — a lock first, then the manual
 * pin, else `undefined` for the library's auto fit.
 *
 * The two bounds resolve independently, which is the point: a bar axis normally
 * runs with a hard `0` floor and a free, auto-fitting top.
 */
export function effectiveAxisBounds(
  range: AxisRange | undefined,
  /** The host's computed AUTO fit for this axis, when its `autoBasis` /
   *  `centerZero` ask for one the library would not produce by itself. Consulted
   *  only under `mode: 'auto'`, and only where no lock has already spoken. */
  fitted?: { min: number; max: number } | null,
): {
  min?: number;
  max?: number;
} {
  if (!range) return {};
  const manual = range.mode === 'manual';
  const auto = manual ? undefined : (fitted ?? undefined);
  return {
    min: range.lockMin ?? (manual ? range.min : auto?.min),
    max: range.lockMax ?? (manual ? range.max : auto?.max),
  };
}

/**
 * Apply an axis's locks to bounds a GESTURE reported — the enforcement half of
 * "a lock is a hard limit".
 *
 * The axes are controlled: charts reports where a drag or wheel would take the
 * axis and the host decides what to write back. So a locked bound is simply not
 * taken from the gesture, which is what makes the zero floor unpannable rather
 * than merely re-drawn.
 */
export function clampBoundsToLocks(
  range: AxisRange | undefined,
  bounds: readonly [number, number],
): [number, number] {
  return [range?.lockMin ?? bounds[0], range?.lockMax ?? bounds[1]];
}

/**
 * The DEFAULT locks for an axis, from what it carries — the rule that gives a
 * bar its baseline for free.
 *
 * All-positive bars lock `min` to `0`; all-negative lock `max` to `0`. Any
 * non-bar member removes the lock: a line has no baseline to protect, and it
 * should not inherit a floor it never asked for.
 *
 * **Bars that straddle zero get no lock** (Peter, 2026-08-29). Their baseline
 * sits inside the plot, where neither bound can hold it — locking `min` would
 * pin the wrong thing. Better to leave it free than invent a rule.
 *
 * A derived default, re-seeded when an axis's membership changes, so an axis
 * that returns to all-bars gets its floor back.
 *
 * @param autoMin the axis's auto fit — the sign test. `null` (no data) yields no
 *   lock, so an empty axis is never nailed to a floor it cannot justify.
 */
export function barZeroLock(
  cfgs: readonly SeriesConfig[],
  autoMin: number | null,
  autoMax: number | null,
): { lockMin?: number; lockMax?: number } {
  if (cfgs.length === 0 || !cfgs.every((c) => c.style === 'bar')) return {};
  if (autoMin == null || autoMax == null) return {};
  if (autoMin >= 0) return { lockMin: 0 };
  if (autoMax <= 0) return { lockMax: 0 };
  return {};
}

/**
 * Which symbol a seated series reads — the control panel's binding chip.
 *
 * - `primary` — the ticker bar's main symbol; the chip is **outlined**.
 * - `compare` — the comparison ROLE, so it re-resolves when the compare ticker
 *   changes; the chip is **dashed-outlined**, matching the dashed ink that
 *   encodes compare on the canvas.
 * - `pinned` — fixed to one named symbol whatever the bar says; the chip is
 *   **grey-filled**, the heaviest of the three because it is the one binding
 *   that does NOT follow the workspace (the binding-legibility rule in
 *   Tidal's pairs plan: a ticker that doesn't track the bar must be visible).
 */
export interface SeriesBinding {
  kind: 'primary' | 'compare' | 'pinned';
  /** The resolved symbol to print (`AAPL`). */
  symbol: string;
}

// --- Pairs: the fn() vocabulary and the node's projected tree -----------------

/** The pair transforms (TDL-PAIR). Local literal union — this presentational
 *  package doesn't depend on the core seam's types. */
export type PairJoinOp = 'diff' | 'ratio' | 'logRatio';

/** What fn() can be set to — a join, or **`'none'`**: no transform, so the pair
 *  draws its two legs as separate inks instead of one spread (the LEG GROUP).
 *  George's taxonomy maps onto exactly this: `none` pairs are the "2–4 overlaid
 *  spaghetti", joined pairs are the spread reads. */
export type PairLensOp = PairJoinOp | 'none';

/** The JOINS — what the pair PICKER offers at add time (a pair is built by
 *  choosing a transform), and the subset of fn() that yields one line. One
 *  list, so the picker and the fn() node can't drift on naming or order. */
export const PAIR_JOINS: readonly { op: PairJoinOp; glyph: string; hint: string }[] = [
  { op: 'diff', glyph: 'A − B', hint: 'difference' },
  { op: 'ratio', glyph: 'A / B', hint: 'ratio' },
  { op: 'logRatio', glyph: 'log(A/B)', hint: 'log ratio' },
];

/** Every fn() option, in display order — the joins plus `None`, which leads
 *  because it is the least of them: no transform at all. */
export const PAIR_LENSES: readonly { op: PairLensOp; glyph: string; hint: string }[] = [
  { op: 'none', glyph: 'None', hint: 'draw both legs, no transform' },
  ...PAIR_JOINS,
];

/**
 * A **leg group** member: one leg of an UNJOINED pair.
 *
 * With no transform there is no single line and therefore no single ink, so an
 * unjoined pair is not one config but two — each an ordinary series with its
 * own colour, axis, eye and study pipeline — tied together by this group.
 *
 * A pair's fn() is fixed when it is created (Peter, 2026-08-18), so there is no
 * join to remember and no way back to a spread: a group is simply what an
 * unjoined pair IS. That is what keeps every downstream reader honest — one
 * config still means one column, so the render, the axis policy, the extents
 * and the dependency walks work on a leg with no special case.
 */
export interface SeriesGroup {
  /** Shared by both legs — the pair's identity. */
  id: string;
  /** Which leg this is: the pair row names them in A-then-B order. */
  side: 'A' | 'B';
  /** The pair's own eye: set on BOTH members together. A leg keeps its own
   *  `visible` while an ancestor hides it, so unhiding the pair restores what
   *  each leg was, rather than turning everything on. */
  hidden?: boolean;
}

/**
 * One leg of a seated pair, as the control panel shows it — the **Metric/Part**
 * node of the control tree.
 *
 * A part is not a seated config: it exists only as structure inside the pair's
 * spec, so the host projects it (it owns the catalog that turns a column into a
 * name). Same node type as a top-level metric, which is the unification the
 * tree design rests on: "a part is just a metric which is part of a pair".
 */
export interface PairPartView {
  /** The leg's side, as the fn() glyphs name it. */
  side: 'A' | 'B';
  /** The metric's display name — no studies, no role suffix (both are their
   *  own affordances on the row). */
  label: string;
  /** Which symbol this leg reads. A ticker prints only for a PINNED leg. */
  binding?: SeriesBinding;
  /** The studies wrapping the metric, in application order (`SMA(20)`). */
  studies: readonly string[];
}

/** A seated pair, projected for the panel: its current lens and its two parts. */
export interface PairView {
  op: PairLensOp;
  parts: readonly PairPartView[];
}

/**
 * Whether a series actually DRAWS — its own eye, and every ancestor's.
 *
 * A leg keeps its own `visible` while the pair above it is hidden, so unhiding
 * the pair restores what each leg was rather than switching everything on. The
 * panel therefore shows the leg's OWN eye (dimmed, because something above it
 * is doing the hiding); the chart asks this.
 */
export const seriesDrawn = (c: Pick<SeriesConfig, 'visible' | 'group'>): boolean =>
  c.visible && !c.group?.hidden;

/** The stroke widths offered in the controls + settings (px). */
export const LINE_WIDTHS = [0.5, 1, 1.5, 2] as const;

/** The dash pattern a `'dashed'` category draws with (also the compare texture). */
export const DASH_PATTERN: readonly [number, number] = [6, 4];

/** Whether a series is a **study** (an SMA overlay, an oscillator — the
 *  "Derived" style category). A derived metric (the realized-vol line) and
 *  every raw column read as **metrics**. Asked of the op ({@link isStudyOp}),
 *  so a study with nothing to tune is still a study. */
export function isStudySeries(s: SeriesConfig): boolean {
  return s.derive ? isStudyOp(s.derive.op) : false;
}

/** True if a series reads the COMPARISON symbol — a spec whose leaves are
 *  `cmp_`-prefixed, or (an unjoined pair's leg) a raw `cmp_` column. */
export function readsCompare(s: Pick<SeriesConfig, 'derive' | 'column'>): boolean {
  return s.derive ? usesCompare(s.derive) : s.column.startsWith(COMPARE_PREFIX);
}

/**
 * True if a series draws in the **comparison texture** — it reads the
 * comparison symbol and is not a JOINED reading of both. A spread such as
 * `ratio(iv21, cmp_iv21)`, and any study run on one, is one derived reading OF
 * both symbols rather than the secondary line, so it draws as an ordinary
 * metric or study: the dash says "the other symbol", and a spread is not that
 * (TDL-SPREADINK).
 */
export function drawsAsCompare(s: Pick<SeriesConfig, 'derive' | 'column'>): boolean {
  return readsCompare(s) && !(s.derive && hasPairOp(s.derive));
}

/**
 * True if a series is the **compared side** of a comparison: every leaf it
 * reads is on the comparison symbol (a raw `cmp_` column, or a study whose
 * inputs are all `cmp_`). Narrower than {@link readsCompare}: a joined pair
 * such as `ratio(iv21, cmp_iv21)` reads both symbols, so it is the ANSWER of
 * the comparison, not its "before" — it is dashed (it reads the compare) but
 * keeps its own colour under {@link TimeSeriesChartProps.compareInk}.
 */
export function isCompareSide(s: Pick<SeriesConfig, 'derive' | 'column'>): boolean {
  return s.derive ? onlyCompare(s.derive) : s.column.startsWith(COMPARE_PREFIX);
}

/** Every leaf of a spec is on the comparison symbol (and it has one) — the
 *  "all" twin of core's `usesCompare`, walked the same way. */
function onlyCompare(spec: DeriveSpec): boolean {
  // Safe on any persisted shape, as `usesCompare` is.
  if (!spec || typeof spec !== 'object') return false;
  const leaves = (spec.inputs ?? []).filter(
    (i) => typeof i === 'string' || (typeof i === 'object' && i !== null),
  );
  return (
    leaves.length > 0 &&
    leaves.every((i) =>
      typeof i === 'string'
        ? i.startsWith(COMPARE_PREFIX)
        : onlyCompare(isPickedInput(i) ? i.from : (i as DeriveSpec)),
    )
  );
}

/** The style category a series' line defaults come from. A comparison-reading
 *  series takes the `comparisons` category (dashed) whatever else it is — the
 *  texture encodes the SYMBOL, so a study of a compare leg is dashed too. */
export function seriesCategoryStyle(s: SeriesConfig, settings: ChartSettings): CategoryLineStyle {
  if (drawsAsCompare(s)) return settings.comparisons;
  return isStudySeries(s) ? settings.derived : settings.metrics;
}

/** A series' stroke width: its explicit `lineWidth` override, else its category
 *  default from the settings (metrics vs studies). */
export function seriesLineWidth(
  s: SeriesConfig,
  settings: ChartSettings = DEFAULT_CHART_SETTINGS,
): number {
  return compareStyleOf(s)?.lineWidth ?? s.lineWidth ?? seriesCategoryStyle(s, settings).weight;
}

/** A comparison-drawing series' own {@link SeriesConfig.compareStyle}, or
 *  `undefined` on any other series (where the field is ignored). */
export function compareStyleOf(s: SeriesConfig): OutputStyle | undefined {
  return s.compareStyle && drawsAsCompare(s) ? s.compareStyle : undefined;
}

/** A series' opacity, `0..1`: a comparison's own (`compareStyle.opacity`),
 *  else the config's, else full strength. */
export function seriesOpacity(s: SeriesConfig): number {
  return compareStyleOf(s)?.opacity ?? s.opacity ?? 1;
}

/** The dash pattern a `'dotted'` line draws with — short enough to read as
 *  dots at every weight the panel offers, spaced so it never reads as a dash. */
export const DOT_PATTERN: readonly [number, number] = [1.5, 3];

/** A texture as a dash pattern — `undefined` for solid. */
export function dashPattern(dash: LineDash | undefined): readonly [number, number] | undefined {
  return dash === 'dashed' ? DASH_PATTERN : dash === 'dotted' ? DOT_PATTERN : undefined;
}

/** A series' dash pattern (`undefined` = solid): its own `lineDash`, else its
 *  category's style. A comparison-reading series ignores `lineDash` — there the
 *  texture is the symbol it reads, and a copy built by spreading its metric
 *  would otherwise inherit the metric's — and takes its category's unless its
 *  own `compareStyle` names one: a texture picked for that one line. */
export function seriesLineDashArray(
  s: SeriesConfig,
  settings: ChartSettings = DEFAULT_CHART_SETTINGS,
): readonly [number, number] | undefined {
  if (drawsAsCompare(s))
    return dashPattern(compareStyleOf(s)?.lineDash ?? seriesCategoryStyle(s, settings).dash);
  if (s.lineDash) return dashPattern(s.lineDash);
  return dashPattern(seriesCategoryStyle(s, settings).dash);
}

/** Dash ladders for a multi-output config's 2nd..Nth line, by default.
 *  Distinguishable at a glance and ordered so a longer dash reads as "further
 *  from the main output". Cycles past the end — a 12-output ribbon (`guppy`)
 *  wants a colour ramp rather than twelve dashes, which is a named
 *  TDL-STUDYDRAW case. Exported so a host's key draws the same textures. */
export const OUTPUT_DASHES: readonly (readonly number[])[] = [
  [6, 3],
  [2, 2],
  [9, 3, 2, 3],
  [1, 3],
];

/** How one output of a config draws — see {@link outputLook}. */
export interface OutputLook {
  /** A palette key or raw CSS colour, unresolved — as `SeriesConfig.color`. */
  color: string;
  width: number;
  /** `undefined` = solid. */
  dash?: readonly number[];
  /** `0..1`, before the chart's own dimming. */
  opacity: number;
}

/**
 * The ink one output of a config draws with — its {@link OutputStyle}
 * overrides, else the config's own, else the output's default.
 *
 * The defaults are what a multi-output study has always drawn: ONE colour, N
 * textures. The first output is the config's own line; each later one takes a
 * longer dash and a hair less weight, so the stack reads as primary-and-derived
 * rather than as peers. One function for the chart and for any key a host
 * draws, so the two cannot disagree about which line is which.
 */
export function outputLook(
  c: SeriesConfig,
  index: number,
  settings: ChartSettings = DEFAULT_CHART_SETTINGS,
): OutputLook {
  const name = configOutputs(c)[index]?.name ?? '';
  const own = c.outputStyles?.[name];
  const width = seriesLineWidth(c, settings);
  // A band draws ONE line (its centre) over its wash, so that line is the
  // config's own and takes the config's own texture; the ladder is for stacks.
  const lead = index === 0 || c.style === 'band';
  const dash = own?.lineDash
    ? dashPattern(own.lineDash)
    : c.style === 'band'
      ? seriesLineDashArray(c, settings)
      : index === 0
        ? c.lineDash
          ? dashPattern(c.lineDash)
          : undefined
        : OUTPUT_DASHES[(index - 1) % OUTPUT_DASHES.length];
  return {
    color: own?.color ?? compareStyleOf(c)?.color ?? c.color,
    width: own?.lineWidth ?? (lead ? width : Math.max(1, width - 0.5)),
    ...(dash ? { dash } : {}),
    opacity: own?.opacity ?? seriesOpacity(c),
  };
}

/** The effective direction-coloring of a `bar`/`candle` series: the per-series
 *  override, else the legacy candle `candleColorBy` (old presets), else the
 *  settings default for that mark kind. Rise/fall fall back to the settings'
 *  colors. Meaningless (single) for a `line`/`area` series. */
export function effectiveSplit(
  s: SeriesConfig,
  settings: ChartSettings = DEFAULT_CHART_SETTINGS,
): { mode: 'single' | 'split'; rise: string; fall: string } {
  const def = s.style === 'candle' ? settings.candles : settings.bars;
  const legacy =
    s.style === 'candle' && s.candleColorBy != null
      ? s.candleColorBy === 'direction'
        ? 'split'
        : 'single'
      : undefined;
  const mode =
    s.style === 'lines'
      ? // A study's histogram is OPT-IN, and never inherits the app's bar
        // default: a MACD keeps the study's own colour until asked otherwise,
        // because green/red is reserved for market data and an indicator is not
        // that. The toggle is the asking.
        (s.colorMode ?? 'single')
      : s.style === 'bar' && s.derive && outputMark(s.derive.op, '') === 'bar'
        ? // The same rule for a histogram study (an Awesome Oscillator): an
          // indicator, so its own colour until asked. Only those: a derived
          // metric drawn as bars (realized vol) keeps the app's bar default.
          (s.colorMode ?? 'single')
        : s.style === 'bar' || s.style === 'candle'
          ? (s.colorMode ?? legacy ?? (def.split ? 'split' : 'single'))
          : 'single';
  return { mode, rise: s.riseColor ?? def.rise, fall: s.fallColor ?? def.fall };
}

const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });

/**
 * A negative currency amount in the accounting convention: `($2.75)`, not
 * `$-2.75`.
 *
 * The sign belongs to the AMOUNT, so it wraps the whole thing rather than
 * wedging a minus between the symbol and the digits — which is how every
 * finance surface writes it, and which stopped being a hypothetical the moment
 * a `delta`-unit study (a MACD of a price) put negative dollars on screen.
 * Applies to the axis ticks too, so a chip and the axis beside it agree.
 */
export const formatCurrency = (v: number, digits: number): string =>
  v < 0 ? `($${Math.abs(v).toFixed(digits)})` : `$${v.toFixed(digits)}`;

/** Format a series value for a chip/row. Currency (`$`) leads the value
 *  (`$161.76`), and a negative reads `($2.75)` — see {@link formatCurrency};
 *  `count` (volume/shares) compacts to `1.18M` with no suffix;
 *  `log` is a SCALE rather than a suffix, so a log-ratio reads `-0.23`, not
 *  `-0.23log` (the unit still keeps it off a unitless axis); a percent /
 *  unitless suffix trails the value (`22.65%`). */
export function formatSeriesValue(value: number | null, unit = ''): string {
  if (value == null) return '—';
  if (unit === 'count') return COMPACT.format(value);
  if (unit === 'variance') return value.toExponential(1); // tiny raw decimal
  if (unit === 'log') return value.toFixed(2);
  if (unit === '$') return formatCurrency(value, 2);
  return `${value.toFixed(2)}${unit}`;
}

/**
 * The configs `c` is BUILT ON — the one question every dependency walk asks,
 * in the machine and in any host that draws the graph, answered in one place.
 *
 * By RECORDED PARENT first (`parentIds`, index-aligned with the spec's
 * inputs), and by COLUMN only where no parent was recorded. The spec names its
 * inputs by column, and for the data that is exactly right — but the column
 * cannot say which config a study belongs to once a metric is seated twice,
 * and every walk used to answer by column: removal cascaded through whichever
 * copy a Map kept last, and retuning one study re-pointed the OTHER copy's
 * children at it (`TDL-CMPDUP`). The column fallback is kept for configs
 * written before `parentIds` and for inputs no config was recorded for (a
 * study's bar columns, a pair leg that was not seated). It is a best guess
 * where a column is seated twice — the first config publishing it wins —
 * which is exactly the ambiguity recording a parent exists to remove.
 *
 * A recorded parent that is gone resolves to NOTHING rather than re-binding
 * by column: see {@link SeriesConfig.parentIds}.
 *
 * An input with no config behind it (a raw feed column no one displays)
 * contributes nothing, as before.
 */
export function sourcesOf(configs: readonly SeriesConfig[], c: SeriesConfig): SeriesConfig[] {
  if (!c.derive) return [];
  const out: SeriesConfig[] = [];
  inputNames(c.derive).forEach((name, i) => {
    const byId = c.parentIds?.[i];
    if (byId != null && byId !== c.id) {
      const recorded = configs.find((x) => x.id === byId);
      if (!recorded) return; // its parent is gone — an orphan, not a re-bind
      // A DATA node offers every column of its source, not only the one it
      // draws: a Bollinger of a price's HIGH is still built on that price
      // (Peter, 2026-10-12). Only through the recorded parent, so a study is
      // never re-bound to some other node on the same source.
      if (publishes(recorded, name) || offersRaw(recorded, c, i)) {
        out.push(recorded);
        return;
      }
      // Stale: that config computes something else now. Fall through.
    }
    const src = configs.find((x) => x.id !== c.id && publishes(x, name));
    if (src) out.push(src);
  });
  return out;
}

/** Whether data node `p` feeds study `c`'s raw input `i`: `p` draws one of a
 *  bar's price columns on the study's own source, and the input reads another.
 *  Only a BAR offers its siblings — a vol source's `iv21` and `iv63` are two
 *  metrics, each its own node, not two columns of one. */
const offersRaw = (p: SeriesConfig, c: SeriesConfig, i: number): boolean => {
  if (p.derive || p.source == null || p.source !== c.source || !c.derive) return false;
  if (isPairOp(c.derive.op)) return false;
  const input = c.derive.inputs[i];
  return (
    typeof input === 'string' &&
    BAR_PRICE_COLUMNS.includes(p.column) &&
    BAR_PRICE_COLUMNS.includes(input)
  );
};

/** Whether `c` computes the column `name` — its own, or one of its fanned
 *  lines' ({@link publishedColumns}). The cheap test first: a fan is rare. */
const publishes = (c: SeriesConfig, name: string): boolean =>
  c.column === name || (!!c.fan && publishedColumns(c).includes(name));

/** Whether `c` is built on `p` — `sourcesOf`, asked the other way round. */
export const readsFrom = (
  configs: readonly SeriesConfig[],
  c: SeriesConfig,
  p: SeriesConfig,
): boolean => sourcesOf(configs, c).some((s) => s.id === p.id);
