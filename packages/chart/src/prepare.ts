import {
  applyDerivedReport,
  COMPARE_PREFIX,
  holdAcrossGrid,
  lastInEachGrain,
  otherPrefixOf,
  parseOtherPrefix,
  pinnedPrefix,
  readsColumn,
} from '@tidal-ts/core';
import type { DeriveNodeTiming, DeriveSkip, DeriveSpec } from '@tidal-ts/core';
import { configColumns, configSpecs, type SeriesConfig } from './series.js';
import type { ChartSeries } from './types.js';
import { finiteColumns, lastRow } from './seriesFacts.js';

/**
 * The **prepare step**: from the host's raw series and its seated configs to
 * what the chart eats. Pure functions, so a host memoises each at the grain it
 * needs — the fold is the expensive one and must not re-run on a recolour; the
 * row assembly is cheap and re-runs whenever the configs do.
 *
 * Three moves, in order:
 *
 * 1. {@link foldSources} — join the other symbols' series (the comparison, a
 *    locked symbol) where a config asks for them, then fold every study spec
 *    onto its source so
 *    the derived columns exist before the chart reads them. A source coarser
 *    than the axis is folded at its own grain and then held across the axis
 *    ({@link SourceHold}).
 * 2. {@link sourceFacts} — read, columnar, which columns actually carry data
 *    and what the latest bar holds.
 * 3. {@link assembleRows} — per row, the configs the data can honour (plus the
 *    ones that must stay listed even when it cannot), each stamped with its
 *    latest value.
 *
 * {@link prepareChart} is the three in one call for a host that does not need
 * the memo split.
 */

/** One keyed source as the host holds it: the primary series, and the
 *  comparison entity's series when a comparison is on. */
export interface SourceInput {
  series: ChartSeries;
  compare?: ChartSeries | null;
  /**
   * The series of each **locked symbol** a compare on this source reads
   * (`SeriesConfig.compareOn`), keyed by the symbol: `{ SPY: … }`. Each is
   * joined like the comparison, under `pinnedPrefix(symbol)` (`cmp_@SPY_close`),
   * and only when a config on the source reads that prefix. Same grain and
   * keys as `series`, as for `compare`; a key `isPinnableSymbol` refuses is
   * never joined.
   */
  pinned?: Readonly<Record<string, ChartSeries>>;
  // Another SOURCE's columns (`~vol_iv21`, `cmp_~vol_iv21`) need nothing
  // here: the fold reads them from that source's own entry in the inputs.
  /** Set when `series` (and `compare`) are coarser than the axis: a daily
   *  curve on an intraday chart. Pass them at their own grain. */
  hold?: SourceHold;
}

/**
 * How a source **coarser than the axis** meets it: a daily curve on a
 * one-minute chart.
 *
 * The fold runs at the source's own grain, and its result (the raw columns,
 * the joined comparison's, every study's) is then held across `grid`
 * (`holdAcrossGrid`). The order is the point. A study of a daily series is a
 * study of days: a 20-bar average of the curve held across minutes would be a
 * 20-minute window over one flat day. And a comparison joined at the source's
 * grain is ~250 rows a year where the same join after the hold is ~100,000.
 *
 * A host passes the source and its comparison **unheld**. The chart's
 * `coarseSources` names the same keys, for drawing. Four things follow:
 *
 * - **A restated row wins before anything reads it.** Rows sharing a key are
 *   reduced to the last one before the join and the studies, so a study never
 *   counts a restatement as an extra bar.
 * - **The comparison joins on the coarse keys**, exactly as it does unheld:
 *   each source row takes the comparison's latest row at or before it, so a
 *   day the comparison has no row for carries its previous day. That is also
 *   why both must be keyed the same way: a comparison keyed at another time of
 *   day (04:00 against 00:00) would pair every day with the comparison's day
 *   BEFORE, with nothing to show it. Pass both at the same grain, keyed the
 *   same way.
 * - **Warm-up comes from the coarse rows.** A 20-day study needs 20 coarse
 *   rows before the grid starts; rows before the grid cost nothing in the
 *   result. Pass the source with the look-back its longest study needs.
 * - **The hold throws** on a value column it cannot carry (anything but
 *   `number` and `string`), where a study that cannot fold is skipped. No
 *   study emits such a column today.
 */
export interface SourceHold {
  /** The axis's timestamps, ascending: the fine source's keys.
   *  `series.keyColumn().begin.subarray(0, series.length)` hands them over
   *  without a copy (a key buffer may be longer than its series). */
  grid: ArrayLike<number>;
  /** The coarse source's bar length in ms. A row holds from its key for this
   *  long, or until the next row starts; past that a grid point is a gap. */
  grainMs: number;
}
export type SourceInputs = Record<string, SourceInput>;

/** A row of seated configs — the shape the terminal machine holds. */
export interface ConfigRow {
  id: string;
  configs: readonly SeriesConfig[];
}

/** A prepared row: the configs the chart and the chips should see, valued. */
export interface PreparedRow {
  id: string;
  configs: SeriesConfig[];
}

/** What the folded sources carry, read columnar (never `toObjects()`). */
export interface SourceFacts {
  /** Per source: the columns with at least one finite value. */
  columns: Record<string, ReadonlySet<string>>;
  /** Per source: the last bar, as a plain row. Absent for an empty series. */
  last: Record<string, Readonly<Record<string, number>>>;
}

/** The series with one row per key, the last of each run: a restatement
 *  replaces the row before it. The key scan is cheap, so a series without
 *  duplicates, which is nearly all of them, is returned as it is. */
const lastPerKey = (series: ChartSeries): ChartSeries => {
  const keys = (series.keyColumn() as unknown as { begin: Float64Array }).begin;
  for (let i = 1; i < series.length; i += 1)
    if (keys[i] === keys[i - 1]) return series.dedupe({ keep: 'last' }) as unknown as ChartSeries;
  return series;
};

const specsBySource = (configs: readonly SeriesConfig[]): Record<string, DeriveSpec[]> => {
  const m: Record<string, DeriveSpec[]> = {};
  // `configSpecs`: a FANNED study folds one spec per output it runs on.
  for (const c of configs) if (c.derive && c.source) (m[c.source] ??= []).push(...configSpecs(c));
  return m;
};

/** Per source, the RAW columns its configs read on another reading (another
 *  symbol, another source; `otherPrefixOf`), sorted: what decides which joins
 *  a spec-less config needs. A split pair's leg carries no spec at all but
 *  needs the compare join exactly as a compare-bound spec does. (Asking only
 *  the specs left such a leg reading a column nothing ever joined on: it drew
 *  nothing and, having no `derive`, was filtered out of the panel too — an
 *  invisible, unremovable leg.) */
const rawOtherColumns = (configs: readonly SeriesConfig[]): Record<string, string[]> => {
  const m: Record<string, Set<string>> = {};
  for (const c of configs)
    if (c.source && !c.derive && otherPrefixOf(c.column) !== null)
      (m[c.source] ??= new Set()).add(c.column);
  return Object.fromEntries(
    Object.keys(m)
      .sort()
      .map((k) => [k, [...m[k]!].sort()]),
  );
};

/** The other readings a source's configs read, by the prefix their columns
 *  carry: one join each. */
function prefixesRead(raw: readonly string[], specs: readonly DeriveSpec[]): string[] {
  const asked = new Set<string>();
  const note = (column: string) => {
    const prefix = otherPrefixOf(column);
    if (prefix) asked.add(prefix);
    return false;
  };
  for (const column of raw) note(column);
  // `readsColumn` visits every leaf while the test answers false.
  for (const spec of specs) readsColumn(spec, note);
  return [...asked].sort();
}

/**
 * The series an other-reading prefix names, for source `key`'s fold: a symbol's
 * series (`cmp_`, `cmp_@SPY_`) of this source or of another one (`~vol_`,
 * `cmp_~vol_`), or `undefined` when the host did not hand it over.
 *
 * Another source at another grain is first put on this source's keys, so the
 * as-of join pairs rows exactly:
 *
 * - **Coarser** (daily vol read on one-minute price rows): held across the
 *   rows (`holdAcrossGrid`), as it draws. Each minute gets its day, and a day
 *   with no row is a gap, where a bare as-of join would carry the last day
 *   forward for ever.
 * - **Finer** (one-minute price read on the daily vol rows): its last row in
 *   each row's grain (`lastInEachGrain`). Joined at the day's midnight key
 *   as it is, each day would take the last minute BEFORE it, the previous
 *   day's.
 *
 * At the same grain, or reading itself, it joins as it is.
 */
function otherSeries(
  inputs: SourceInputs,
  key: string,
  base: ChartSeries,
  prefix: string,
): ChartSeries | undefined {
  const parsed = parseOtherPrefix(prefix);
  if (!parsed) return undefined;
  const input = inputs[key]!;
  const from = parsed.source === undefined ? input : inputs[parsed.source];
  if (!from) return undefined;
  const { symbol } = parsed;
  const series =
    symbol === ''
      ? from.series
      : symbol === COMPARE_PREFIX
        ? (from.compare ?? undefined)
        : from.pinned?.[symbol.slice(PINNED_ANY.length, -1)];
  if (!series) return undefined;
  if (parsed.source === undefined || from === input) return series;
  // Two sources at different grains meet on this source's own keys, so the
  // join matches them exactly. `undefined` grain = the axis's, the finest.
  const mine = input.hold?.grainMs;
  const theirs = from.hold?.grainMs;
  if (mine === theirs) return series;
  const keys = (base.keyColumn() as unknown as { begin: Float64Array }).begin.subarray(
    0,
    base.length,
  );
  // Coarser: held across these rows for one of ITS grains, as it draws, so a
  // source that stops leaves a gap rather than its last value for ever.
  if (theirs !== undefined && (mine === undefined || theirs > mine))
    return holdAcrossGrid(series, keys, theirs) as unknown as ChartSeries;
  // Finer: its last row in each of these rows' grains.
  return lastInEachGrain(series, keys, mine!);
}

/** The prefix every locked symbol's columns share (`cmp_@`), which the
 *  comparison's own columns never start with. */
const PINNED_ANY = pinnedPrefix('').slice(0, -1);

/**
 * A stable string of everything {@link foldSources} depends on in the configs —
 * the specs per source and the raw-compare set — so a host can key its fold
 * memo on this rather than on the configs' identity, and a recolour, a
 * reorder, a visibility toggle never re-fold. Two config lists that differ only
 * in presentation or order yield the same key: the fold is dependency-ordered
 * inside the engine, so the order the specs arrive in cannot change its result,
 * and the key sorts them (by content) so a reorder cannot change the key either.
 */
export function foldKey(configs: readonly SeriesConfig[]): string {
  const bySource = specsBySource(configs);
  const sorted = Object.fromEntries(
    Object.keys(bySource)
      .sort()
      .map((source) => [source, bySource[source]!.map((spec) => JSON.stringify(spec)).sort()]),
  );
  // The raw compare COLUMNS, not just the sources: a raw leg reading a locked
  // symbol (`cmp_@SPY_close`) needs that symbol's join, which a source already
  // joining the comparison would not otherwise re-fold for.
  return JSON.stringify([sorted, rawOtherColumns(configs)]);
}

/**
 * The fold: each source, joined with the other symbols' series it reads (its
 * comparison under the compare prefix when a compare-bound spec or a raw
 * compare leg asks, each locked symbol under its own), as of each row, then
 * every study spec on it applied so the derived columns exist, then, for a
 * source with a {@link SourceHold}, held across the axis. A spec whose
 * inputs are missing is skipped by the engine and simply yields no column — the
 * chart's column-absence handling is the render half of that contract, and
 * {@link assembleRows} keeps the config listed so the user can still remove it.
 *
 * Only sources present in `inputs` are produced; a config naming an absent
 * source is the caller's affair (it will not be carried).
 */
export function foldSources(
  inputs: SourceInputs,
  configs: readonly SeriesConfig[],
): Record<string, ChartSeries> {
  return foldSourcesReport(inputs, configs).sources;
}

/** What a fold did to one source — {@link foldSourcesReport}. */
export interface SourceFoldReport {
  /** Rows in the series as the chart gets it: for a held source (`hold`),
   *  the grid's length, not the source's own. */
  rows: number;
  /** The specs the engine could not run, once each (`applyDerivedReport`). */
  skipped: DeriveSkip[];
  /** Each step as the engine ran it: cost, and whether it was served warm. */
  nodes: DeriveNodeTiming[];
  /** The whole fold of this source, join and hold included, in ms. */
  ms: number;
}

/**
 * {@link foldSources} with the report: per source, what the engine skipped and
 * what each step cost — what a pipeline view shows on its nodes. The same fold;
 * `foldSources` is this without the report.
 */
export function foldSourcesReport(
  inputs: SourceInputs,
  configs: readonly SeriesConfig[],
): { sources: Record<string, ChartSeries>; reports: Record<string, SourceFoldReport> } {
  const specs = specsBySource(configs);
  const rawColumns = rawOtherColumns(configs);
  const sources: Record<string, ChartSeries> = {};
  const reports: Record<string, SourceFoldReport> = {};
  for (const [key, input] of Object.entries(inputs)) {
    const t0 = performance.now();
    const mine = specs[key] ?? [];
    // A coarse source is folded before it is held, so a restated row has to go
    // first, or the join pairs it with nothing and a study counts it as a bar
    // (the hold alone would only pick the later row after both had happened).
    const series = input.hold ? lastPerKey(input.series) : input.series;
    // The other readings this source's configs read (another symbol, another
    // source, or both), keyed by the prefix their columns carry, for the
    // engine's as-of join (core's `applyDerivedReport`). Each only when asked:
    // the comparison when a compare-bound spec or a raw compare leg reads it
    // (otherwise the fold's own skip leaves the spread as a gap — compare off
    // ⇒ not drawn), a locked symbol or another source when a config reads its
    // prefix, so a series the host still holds but nothing reads any more
    // costs no join. The as-of join takes the latest row at or before each of
    // this source's rows, so a restated row on the other side resolves to its
    // last version with no `lastPerKey` of its own.
    const others: Record<string, ChartSeries> = {};
    for (const prefix of prefixesRead(rawColumns[key] ?? [], mine)) {
      const other = otherSeries(inputs, key, series, prefix);
      if (other) others[prefix] = other;
    }
    const folded = applyDerivedReport(series, mine, undefined, others);
    const out = input.hold
      ? holdAcrossGrid(folded.series, input.hold.grid, input.hold.grainMs)
      : folded.series;
    sources[key] = out;
    reports[key] = {
      rows: out.length,
      skipped: folded.skipped,
      nodes: folded.nodes,
      ms: Math.round((performance.now() - t0) * 1000) / 1000,
    };
  }
  return { sources, reports };
}

/** Per-source data facts, read columnar: which columns carry real (finite)
 *  values ("show only what the data carries") and the latest bar (the chip /
 *  controls value readout). One `toObjects()` pass per source here was the
 *  single largest cost of a range change at intraday scale (`seriesFacts.ts`
 *  has the measurements). */
export function sourceFacts(sources: Record<string, ChartSeries>): SourceFacts {
  const columns: Record<string, ReadonlySet<string>> = {};
  const last: Record<string, Readonly<Record<string, number>>> = {};
  for (const [key, series] of Object.entries(sources)) {
    columns[key] = finiteColumns(series);
    const row = lastRow(series);
    if (row) last[key] = row;
  }
  return { columns, last };
}

/** Whether a config's columns exist in its folded source — the "this config
 *  draws" predicate. A derived spec that did not fold is CONFIGURED but not
 *  CARRIED: anything reading "what is on the canvas" (dimming, the price pill,
 *  an axis panel's drawn set) tests this, not mere visibility.
 *
 *  `configColumns`, not `c.column`: a multi-output config's column is a spec id
 *  naming NONE of its own columns, so testing it directly said "not carried" for
 *  every band and every multi-output study — a MACD's chip sat blank while the
 *  hover readout, which reads the series itself, showed a value. `every`,
 *  because one op's fold either produces all its outputs or none. */
export function carries(
  facts: SourceFacts,
  c: Pick<SeriesConfig, 'source' | 'column' | 'style' | 'derive' | 'fan' | 'bandMiddle'>,
): boolean {
  const cols = c.source ? facts.columns[c.source] : undefined;
  if (!cols) return false;
  return configColumns(c).every((col) => cols.has(col));
}

/**
 * Per row, the configs to show, each stamped with its latest value (or `null`).
 *
 * A raw metric is kept only when the data carries its column — a feed lacking
 * a column hides the series rather than drawing nothing. A DERIVED config is
 * kept even when its spec did not fold (compare off, a leg's column gone): its
 * value reads `—` and the chart just does not draw it. Silently dropping it was
 * the "ghost spread" debt — a seated series with no visible trace that nothing
 * could remove. A LEG-GROUP member is kept for the same reason even when raw:
 * it is half of a pair the user built, so it stays listed (dimmed, by the
 * host) rather than vanishing.
 *
 * The raw-metric test is {@link carries} (every declared output), where the
 * terminal used to test the bare `column`. Equivalent for every reachable
 * config — a band or multi-output study always carries `derive`, which keeps
 * it listed regardless — and one predicate rather than two for "does the data
 * carry this", so the chip and the canvas cannot disagree.
 */
export function assembleRows(rows: readonly ConfigRow[], facts: SourceFacts): PreparedRow[] {
  return rows.map((row) => ({
    id: row.id,
    configs: row.configs
      .filter((c) => carries(facts, c) || !!c.derive || !!c.group)
      .map((c) => ({
        ...c,
        // The PRIMARY output's column, not `c.column`: a multi-output config's
        // column is a spec id naming none of its columns, so reading it directly
        // left the chip blank. `configColumns` returns the declared outputs in
        // order, so `[0]` is the reading the study is named for (a band's
        // centre, a MACD's line).
        value:
          (c.source ? facts.last[c.source] : undefined)?.[configColumns(c)[0] ?? c.column] ?? null,
      })),
  }));
}

/** The whole prepare step in one call, for a host that does not need the memo
 *  split: fold, read the facts, assemble the rows. */
export function prepareChart(
  inputs: SourceInputs,
  rows: readonly ConfigRow[],
): { sources: Record<string, ChartSeries>; facts: SourceFacts; rows: PreparedRow[] } {
  const sources = foldSources(
    inputs,
    rows.flatMap((r) => r.configs),
  );
  const facts = sourceFacts(sources);
  return { sources, facts, rows: assembleRows(rows, facts) };
}
