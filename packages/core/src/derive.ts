import type { Column, SeriesSchema, TimeSeries } from 'pond-ts';
import { joinUnderPrefix } from './join.js';
import {
  ADOPTED_STUDIES,
  BAND_OUTPUTS,
  catalogOp,
  OWN_AXIS_STUDIES,
  PRIMARY_SUFFIX,
  studyNeedsColumns,
} from './studyCatalog.js';
import { bollinger, ema, sma } from '@pond-ts/financial';
import {
  bind,
  columnsOf,
  createRegistry,
  int,
  num,
  run,
  specId,
  explain,
  type OpContext,
  type OpResult,
  type Units,
} from '@pond-ts/process';

/**
 * The **derive seam** — a `SeriesConfig` that *induces* its column instead of
 * only referencing one (a study: `sma(20)` of `iv21`; a spread: `iv21 / hv21`).
 * Since TDL-PROCESS the engine underneath is **`@pond-ts/process`** (the
 * processing graph Tidal's RFC pond#543 argued for): Tidal declares its op
 * vocabulary in a process `Registry`, a spec is a process plan node, the id is
 * the engine's content-addressed `specId`, and the fold is `bind` + `run`.
 * This module remains the thin, pure seam Tidal renders against — React-free,
 * extraction-ready — but it now *configures* an engine rather than being one.
 *
 * Design of record: Tidal's indicator-integration note; the adoption program:
 * Tidal's pairs plan. Consumer positions filed
 * on pond#543 (2026-08-16).
 */

/** The schema-erased series the fold reads/writes (like aggregate.ts): an op
 *  appends a numeric column, callers work in the base schema + name their
 *  column. */
type DerivedSeries = TimeSeries<SeriesSchema>;

/** Derive operators Tidal registers. `sma`/`ema` are windowed trend studies
 *  (bound to `@pond-ts/financial`, param `period`); `realizedVol` is a
 *  pointwise domain transform (√(var·252)) the corpus doesn't carry
 *  (F-charts-11). `diff`/`ratio`/`logRatio` are the **pair** ops (TDL-PAIR):
 *  pointwise two-input transforms — the A-vs-B spread family, where the
 *  derived line is the signal and the legs are context. */
export type TidalOp = 'sma' | 'ema' | 'bollinger' | 'realizedVol' | 'diff' | 'ratio' | 'logRatio';

/**
 * An op name the registry knows.
 *
 * A literal union until TDL-STUDYCAT: the corpus's names arrive as DATA from
 * `@pond-ts/financial/catalog`, so the set is no longer knowable at compile
 * time and pinning it would mean transcribing 109 names — the exact thing
 * F-charts-25 existed to stop. {@link TidalOp} keeps the hand-declared names
 * available where a caller genuinely means one of those (the pair ops), and
 * the registry remains the runtime authority: `specId` throws on an unknown op,
 * so a bad name fails loudly at the seam rather than silently downstream.
 */
export type DeriveOp = TidalOp | (string & {});

/**
 * Column prefix for the **compare role's** columns when the host joins the
 * comparison ticker's series onto the primary (role-bound pair legs,
 * TDL-PAIR stage 1): `cmp_iv21` is "the compare ticker's iv21". A ROLE, not
 * an identity — the column keeps its name when the compare ticker changes,
 * so a spread's id (and the user's overrides on it) survive the swap. The
 * fold joins the comparison with pond's join node, whose own name for these
 * columns is `cmp_:iv21`; {@link applyDerivedReport} turns them back into this
 * prefix, so the rest of Tidal never sees pond's form.
 */
export const COMPARE_PREFIX = 'cmp_';

/**
 * The column prefix for a series of a **locked symbol** — a compare whose
 * other side is a fixed ticker (`SPY`) rather than the bar's comparison:
 * `cmp_@SPY_close`. It starts with {@link COMPARE_PREFIX} on purpose: a
 * locked-symbol column IS another symbol's reading, so everything that treats
 * comparison columns specially (the dashed texture, the refusal to compare a
 * compare, the joins) treats it the same way. The `@` keeps it apart from the
 * comparison's own columns, which never start with one.
 */
export const pinnedPrefix = (symbol: string): string => `${COMPARE_PREFIX}@${symbol}_`;

/**
 * A column with any other-symbol prefix taken off — the comparison's (`cmp_`)
 * or a locked symbol's (`cmp_@SPY_`): `cmp_@SPY_iv21` and `cmp_iv21` both give
 * `iv21`. The name to look up a label or a unit by, which does not depend on
 * whose reading it is. A column with neither prefix comes back as it is.
 */
export function stripOtherSymbol(column: string): string {
  let rest = column;
  if (rest.startsWith(COMPARE_PREFIX)) {
    rest = rest.slice(COMPARE_PREFIX.length);
    if (rest.startsWith('@')) {
      // A pinnable symbol never holds `_`, so the first one ends the prefix.
      const end = rest.indexOf('_');
      if (end > 1) rest = rest.slice(end + 1);
    }
  }
  // Then another source's prefix, which comes after the symbol's.
  return stripSource(rest);
}

/** The start of every other-source prefix: `~vol_`. A source key never starts
 *  a raw column with it, and `~` is not a character a symbol may hold. */
const SOURCE_START = '~';

/**
 * The column prefix for **another data source** of the same symbol — a compare
 * on the price source reading a line of the vol source: `~vol_iv21` is the vol
 * source's `iv21`, joined onto the price source's rows (compare node plan,
 * step 6b). It goes AFTER a symbol's prefix, so the comparison's vol is
 * `cmp_~vol_iv21` and a locked symbol's `cmp_@SPY_~vol_iv21`. Only ever on a
 * raw column: a study over it runs on the rows of the source being folded,
 * not its own, as every compare does.
 */
export const sourcePrefix = (source: string): string => `${SOURCE_START}${source}_`;

/** Whether `source` can name another source's columns: letters and digits
 *  only — never `_`, which ends the prefix. */
export const isSourceKey = (source: string): boolean => /^[A-Za-z0-9]{1,32}$/.test(source);

/** A column with an other-source prefix (`~vol_`) taken off, if it has one. */
function stripSource(column: string): string {
  if (!column.startsWith(SOURCE_START)) return column;
  const end = column.indexOf('_');
  return end > 1 && isSourceKey(column.slice(1, end)) ? column.slice(end + 1) : column;
}

/**
 * The other-reading prefix a column starts with — the longest one: `cmp_` for
 * `cmp_iv21`, `cmp_@SPY_~vol_` for `cmp_@SPY_~vol_iv21`, `~vol_` for
 * `~vol_iv21` — or `null` for a column of this source on this symbol. The fold
 * joins one series per distinct prefix its configs read.
 */
export function otherPrefixOf(column: string): string | null {
  let at = 0;
  if (column.startsWith(COMPARE_PREFIX)) {
    at = COMPARE_PREFIX.length;
    if (column[at] === '@') {
      const end = column.indexOf('_', at);
      if (end > at + 1 && isPinnableSymbol(column.slice(at + 1, end))) at = end + 1;
      else return null;
    }
  }
  if (column.startsWith(SOURCE_START, at)) {
    const end = column.indexOf('_', at);
    if (end > at + 1 && isSourceKey(column.slice(at + 1, end))) at = end + 1;
    else return at > 0 ? column.slice(0, at) : null;
  }
  return at > 0 ? column.slice(0, at) : null;
}

/**
 * An other-reading prefix read apart: the symbol part (`''` for this symbol,
 * {@link COMPARE_PREFIX}, or a {@link pinnedPrefix}) and the source it names
 * (`undefined` for the source being folded). `null` for a string that is not
 * a whole prefix of that shape. The fold's join reads it.
 */
export function parseOtherPrefix(
  prefix: string,
): { symbol: string; source: string | undefined } | null {
  let rest = prefix;
  let symbol = '';
  if (rest.startsWith(COMPARE_PREFIX)) {
    rest = rest.slice(COMPARE_PREFIX.length);
    symbol = COMPARE_PREFIX;
    if (rest.startsWith('@')) {
      const end = rest.indexOf('_');
      if (end < 0 || !isPinnableSymbol(rest.slice(1, end))) return null;
      symbol = `${COMPARE_PREFIX}${rest.slice(0, end + 1)}`;
      rest = rest.slice(end + 1);
    }
  }
  if (rest === '') return symbol ? { symbol, source: undefined } : null;
  if (!rest.startsWith(SOURCE_START) || !rest.endsWith('_')) return null;
  const source = rest.slice(SOURCE_START.length, -1);
  return isSourceKey(source) ? { symbol, source } : null;
}

/** Whether `symbol` can name a locked symbol's columns: letters, digits and
 *  `.` `-` `^` only — never `_`, which ends the prefix. */
export const isPinnableSymbol = (symbol: string): boolean => /^[A-Za-z0-9.^-]{1,32}$/.test(symbol);

/**
 * Rebind an input onto the columns under `prefix`: the prefix lands on the
 * raw column LEAVES, so a nested spec keeps its shape and reads another
 * symbol's columns — `sma(close)` under `cmp_@SPY_` reads `cmp_@SPY_close`.
 * A leaf already reading another symbol (any {@link COMPARE_PREFIX} column)
 * is left alone: prefixing it again would name a column no join carries. So
 * is a leaf already on another source, under a source prefix
 * ({@link sourcePrefix}); a symbol prefix still goes in front of it
 * (`~vol_iv21` under `cmp_` is `cmp_~vol_iv21`).
 */
export function underPrefix(input: DeriveInput, prefix: string): DeriveInput {
  if (typeof input === 'string') {
    // A SOURCE prefix onto a leaf already reading another symbol goes after
    // that symbol's prefix (`cmp_close` → `cmp_~price_close`), the order the
    // fold's join reads; left as it was, `cmp_close` would name the comparison
    // of the source being folded instead (PR #56 review).
    if (prefix.startsWith(SOURCE_START) && input.startsWith(COMPARE_PREFIX)) {
      const parsed = parseOtherPrefix(otherPrefixOf(input) ?? '');
      if (!parsed || parsed.source) return input;
      return `${parsed.symbol}${prefix}${input.slice(parsed.symbol.length)}`;
    }
    if (input.startsWith(COMPARE_PREFIX)) return input;
    // A source prefix onto a leaf already on another source would name a
    // source of a source, which nothing joins.
    if (prefix.startsWith(SOURCE_START) && parseOtherPrefix(otherPrefixOf(input) ?? '')?.source)
      return input;
    return `${prefix}${input}`;
  }
  if (isPickedInput(input))
    return { from: underPrefix(input.from, prefix) as DeriveSpec, output: input.output };
  return { ...input, inputs: (input.inputs ?? []).map((i) => underPrefix(i, prefix)) };
}

/** Whether any raw column `spec` reads, at any depth, passes `test`. */
export function readsColumn(spec: DeriveSpec, test: (column: string) => boolean): boolean {
  // `Array.isArray`: persisted state is untyped here, and a stored spec with a
  // non-array `inputs` reads as "reads nothing", never a throw mid-fold.
  if (!isSpecLike(spec) || !Array.isArray(spec.inputs)) return false;
  return spec.inputs.some((i) =>
    typeof i === 'string'
      ? test(i)
      : readsColumn(isPickedInput(i) ? i.from : (i as DeriveSpec), test),
  );
}

/** Whether any raw column `spec` reads, at any depth, starts with `prefix`. */
export const readsPrefix = (spec: DeriveSpec, prefix: string): boolean =>
  readsColumn(spec, (column) => column.startsWith(prefix));

/**
 * The locked symbols an input reads, in first-read order: `['SPY']` for a raw
 * `cmp_@SPY_volume` column, or a spec with one as a leaf at any depth. A host fetches each one's series
 * before folding — a compare with a leg PINNED to a ticker reads its columns
 * whether or not any data source is locked to it.
 */
export function pinnedSymbolsOf(input: DeriveInput): string[] {
  const out: string[] = [];
  const spec: DeriveSpec =
    typeof input === 'string' || isPickedInput(input) ? { op: 'pinned', inputs: [input] } : input;
  readsColumn(spec, (column) => {
    const prefix = otherPrefixOf(column);
    const symbol = prefix ? parseOtherPrefix(prefix)?.symbol : undefined;
    if (symbol && symbol !== COMPARE_PREFIX) {
      const name = symbol.slice(COMPARE_PREFIX.length + 1, -1);
      if (!out.includes(name)) out.push(name);
    }
    return false;
  });
  return out;
}

/** The two-input (pair) subset of {@link DeriveOp}. */
export type PairOp = 'diff' | 'ratio' | 'logRatio';

/** True if `op` takes a second input. */
export const isPairOp = (op: DeriveOp): op is PairOp =>
  op === 'diff' || op === 'ratio' || op === 'logRatio';

/** ONE output of a multi-output spec, named by its declared suffix —
 *  `@pond-ts/process`'s `PickedOutput`, narrowed to Tidal's spec. The engine
 *  names it `${id}#${output}` and folds exactly that column, where a bare
 *  nested multi-output spec reads its FIRST-declared output: `Middle` for
 *  `bollinger`, but `Upper` for `donchian`, with nothing on screen saying so
 *  (TDL-STUDYCHAIN, measured 2026-09-26). */
export interface PickedDeriveOutput {
  readonly from: DeriveSpec;
  /** The output's declared suffix (`'Middle'`, `'Hist'`) — see {@link opOutputs}. */
  readonly output: string;
}

/** An input of a spec: a raw source column name, a **nested spec** (the
 *  engine's own recursion — an id string naming another spec is NOT an input;
 *  the engine reads a string input as a raw column, so composition nests), or
 *  one picked output of a nested multi-output spec. */
export type DeriveInput = string | DeriveSpec | PickedDeriveOutput;

/** True if an input picks one output of a nested spec. Total over persisted
 *  state, like {@link isSpecLike}. */
export function isPickedInput(i: unknown): i is PickedDeriveOutput {
  return (
    typeof i === 'object' &&
    i !== null &&
    typeof (i as PickedDeriveOutput).output === 'string' &&
    isSpecLike((i as PickedDeriveOutput).from)
  );
}

/** A derive spec — structurally a `@pond-ts/process` plan `Spec`, narrowed to
 *  Tidal's op vocabulary. Content-addressed by the engine: params are
 *  defaulted + key-sorted inside `specId`, so an omitted param and its
 *  explicit default are one identity. Absent on a `SeriesConfig` ⇒ a raw
 *  data column. */
export interface DeriveSpec {
  op: DeriveOp;
  params?: Readonly<Record<string, number>>;
  inputs: readonly DeriveInput[];
}

/** The default bar-count period a study uses when none is given. */
export const DEFAULT_PERIOD = 20;

/** The slice of pond's public column API we read: a length + a per-cell read that
 *  yields `undefined` for a gap. (Structural, so an erased-schema series can be
 *  read without fighting the schema-narrowed `column()` signature.) */
export interface NumericColumnReader {
  readonly length: number;
  read(i: number): number | undefined;
}

/**
 * A numeric column off a series by name, or `undefined` if it has none —
 * pond's **columnar** read path (`series.column(name)`), which walks the packed
 * typed array instead of materializing an object per bar. Prefer this to
 * `toObjects()` for any per-bar fold (pond 0.52 made the same change inside its
 * own study kernels; the guidance is "columns, not events").
 */
export function readNumericColumn(
  series: DerivedSeries,
  name: string,
): NumericColumnReader | undefined {
  // `column()` is schema-narrowed; Tidal renders in the erased schema, so reach it
  // structurally (same trust boundary as the study-op casts below).
  const s = series as unknown as { column(n: string): NumericColumnReader | undefined };
  return s.column(name);
}

/** Trading days per year — the standard annualization for a daily variance. */
const ANNUALIZATION_DAYS = 252;

/** A corpus study (`sma`/`ema`) as a process op body: run the financial study
 *  over the op's (already-widened) series, then hand back the one column it
 *  wrote. Cast through `never`: Tidal computes in the erased schema, the
 *  corpus is column-name-typed over a concrete one. */
function corpusStudy(fn: typeof sma) {
  return (ctx: OpContext): OpResult => {
    // No missing-column pre-check: since 0.62.0 the engine rejects an unknown
    // raw input at COMPILE (`UnknownColumnError`, whole spec closure, re-run
    // on the warm path too), so a gone-column spec skips before this op ever
    // runs — the workaround this check was (pond#666 → #667) retired with the
    // bump.
    const out = fn(ctx.series as never, {
      period: ctx.params.period as number,
      column: ctx.inputs.input as never,
      output: '__study',
    }) as unknown as DerivedSeries;
    const col = (out as unknown as { column(n: string): Column | undefined }).column('__study');
    if (!col) throw new Error(`${ctx.id}: corpus study produced no column`);
    return col;
  };
}

/** The output suffixes a band declares, in declaration order — also the order
 *  {@link bollingerRun} returns its columns in. Defined in `studyCatalog.ts`
 *  (the lower layer) so the adoption filter and the band style read ONE list;
 *  re-exported here because this is where consumers already import it from. */
export { BAND_OUTPUTS };

/** A private prefix for the corpus call: we read the three columns straight
 *  back out and hand them to the engine, which names the real ones from the
 *  spec id. Anything unlikely to collide with a feed column will do. */
const BB_PREFIX = '__bb';

/** **Bollinger Bands** — the corpus's `bollinger` (one rolling avg+stdev pass),
 *  surfaced as a THREE-output op. The engine names the columns `${id}Middle` /
 *  `Upper` / `Lower` from the suffixes declared below, which is the corpus's own
 *  `prefix` convention, so no mapping layer sits between them.
 *
 *  Returned in {@link BAND_OUTPUTS} order — positional, per `OpResult`. */
function bollingerRun(ctx: OpContext): OpResult {
  const out = bollinger(ctx.series as never, {
    period: ctx.params.period as number,
    stdDev: ctx.params.stdDev as number,
    column: ctx.inputs.input as never,
    prefix: BB_PREFIX,
  }) as unknown as DerivedSeries;
  const read = out as unknown as { column(n: string): Column | undefined };
  return BAND_OUTPUTS.map((suffix) => {
    const col = read.column(`${BB_PREFIX}${suffix}`);
    if (!col) throw new Error(`${ctx.id}: bollinger produced no ${suffix} column`);
    return col;
  });
}

/** Annualized realized volatility from a **daily variance** column: √(var·252),
 *  scaled to a percent. Pointwise (no window); a non-finite or negative input
 *  reads as a gap, and the RESULT is guarded finite too (a huge-but-finite
 *  variance can overflow — that cell becomes a gap, not a dropped column). */
function realizedVolRun(ctx: OpContext): OpResult {
  const col = readNumericColumn(ctx.series, ctx.inputs.input!);
  if (!col) throw new Error(`realizedVol: no such column "${ctx.inputs.input}"`);
  const values = new Array<number | undefined>(col.length);
  for (let i = 0; i < col.length; i += 1) {
    const v = col.read(i);
    if (v == null || !Number.isFinite(v) || v < 0) continue; // gap / negative → gap
    const rv = Math.sqrt(v * ANNUALIZATION_DAYS) * 100;
    if (Number.isFinite(rv)) values[i] = rv;
  }
  return values;
}

/** A pointwise pair transform: `output[i] = a[i] op b[i]`. Gap rules per op —
 *  a gap in either leg is a gap; `ratio` gaps on a zero denominator; `logRatio`
 *  gaps unless both legs are positive. Result guarded finite, like
 *  `realizedVol`. */
const pairRun =
  (op: PairOp) =>
  (ctx: OpContext): OpResult => {
    const colA = readNumericColumn(ctx.series, ctx.inputs.a!);
    const colB = readNumericColumn(ctx.series, ctx.inputs.b!);
    if (!colA || !colB)
      throw new Error(`${op}: missing column "${!colA ? ctx.inputs.a : ctx.inputs.b}"`);
    const n = Math.min(colA.length, colB.length);
    const values = new Array<number | undefined>(colA.length);
    for (let i = 0; i < n; i += 1) {
      const va = colA.read(i);
      const vb = colB.read(i);
      if (va == null || vb == null || !Number.isFinite(va) || !Number.isFinite(vb)) continue;
      let v: number;
      if (op === 'diff') v = va - vb;
      else if (op === 'ratio') {
        if (vb === 0) continue;
        v = va / vb;
      } else {
        if (va <= 0 || vb <= 0) continue;
        v = Math.log(va / vb);
      }
      if (Number.isFinite(v)) values[i] = v;
    }
    return values;
  };

/** The study period's legal range — the SINGLE source both the registry param
 *  and every gate (machine guards, the UI period input) read, so no caller can
 *  mint a spec the registry will reject (`specId` THROWS on out-of-range
 *  params — an ungated value killed the terminal actor; PR #130 review). */
export const PERIOD_BOUNDS = { min: 2, max: 5000 } as const;

/** The study period param, shared by the windowed ops. `suggest` is the
 *  picker's useful range. */
const PERIOD = int({ default: DEFAULT_PERIOD, ...PERIOD_BOUNDS, suggest: [5, 200] });

/** Band half-width in standard deviations. `num`, not `int` — 2.5 is an
 *  ordinary choice, and the corpus takes a float. `0` would collapse the bands
 *  onto the middle, so the legal floor is above it; the useful range is the
 *  1–3 every chartist actually picks. */
const STD_DEV = num({ default: 2, min: 0.1, max: 10, suggest: [1, 3] });

/**
 * Tidal's op vocabulary as a **process registry** — the single declaration the
 * engine validates against, `specId` names from, `explain` derives lineage
 * from, and (TDL-STUDYMENU) a picker will be generated from. Locally defined
 * ops are citizens, per the RFC; the pair ops are the multi-input workload
 * posted as position 5 on pond#543.
 *
 * Unit notes: `ratio` is unitless (`''`), `logRatio` is `'log'`. `diff`
 * declares `'inherit'`, which reads input 0 unconditionally — WRONG when the
 * legs' units differ, which is exactly the `'inheritCommon'` ask in position 2
 * on pond#543. Until that lands the graph's unit answer for an unlike-unit
 * diff is untrusted: the CONFIG layer computes the displayed unit itself
 * (`pairConfig`: a like-unit diff keeps the unit, anything else reads `''`).
 */
// `folds: false`: the standard folds (last/extremes/percentileRank/shape) stay
// out until Tidal consumes facts (TDL-GAUGE) — the registry IS the future study
// menu (`byFamily()`), and it should list exactly what the product exposes.
const HAND_OPS = createRegistry({ folds: false })
  .define({
    name: 'sma',
    family: 'trend',
    summary: 'Simple moving average',
    params: { period: PERIOD },
    inputs: [{ role: 'input' }],
    outputs: [{ id: '', unit: 'inherit' }],
    lookback: (p) => (p.period as number) - 1,
    label: (p, inputs) => `SMA(${p.period}) of ${inputs}`,
    run: corpusStudy(sma),
  })
  .define({
    name: 'ema',
    family: 'trend',
    summary: 'Exponential moving average',
    params: { period: PERIOD },
    inputs: [{ role: 'input' }],
    outputs: [{ id: '', unit: 'inherit' }],
    // An IIR has no exact finite warm-up; 4·period is the standard engineering
    // answer (and the multiplier is OUR claim about acceptable error).
    lookback: (p) => 4 * (p.period as number),
    label: (p, inputs) => `EMA(${p.period}) of ${inputs}`,
    run: corpusStudy(ema),
  })
  .define({
    name: 'bollinger',
    family: 'trend',
    summary: 'Bollinger Bands — an SMA with bands at ±k standard deviations',
    params: { period: PERIOD, stdDev: STD_DEV },
    inputs: [{ role: 'input' }],
    // THREE outputs, one spec. The suffixes name the columns off the spec id,
    // so the band moves, hides, recolours and deletes as a unit — which is what
    // it is. `inherit` throughout: a band is in its input's unit.
    outputs: BAND_OUTPUTS.map((id) => ({ id, unit: 'inherit' as const })),
    // Same finite window as SMA — the middle band IS an SMA, and the stdev is
    // taken over the same bars.
    lookback: (p) => (p.period as number) - 1,
    label: (p, inputs) => `BB(${p.period}, ${p.stdDev}) of ${inputs}`,
    run: bollingerRun,
  })
  .define({
    name: 'realizedVol',
    family: 'volatility',
    summary: 'Annualized realized vol from a daily variance: √(var·252), in percent',
    params: {},
    inputs: [{ role: 'input' }],
    outputs: [{ id: '', unit: '%' }],
    lookback: () => 0,
    label: (_p, inputs) => `Realized vol of ${inputs}`,
    run: realizedVolRun,
  })
  .define({
    name: 'diff',
    family: 'pair',
    summary: 'A − B, pointwise',
    params: {},
    inputs: [{ role: 'a' }, { role: 'b' }],
    outputs: [{ id: '', unit: 'inherit' }],
    lookback: () => 0,
    label: (_p, inputs) => `Spread of ${inputs}`,
    run: pairRun('diff'),
  })
  .define({
    name: 'ratio',
    family: 'pair',
    summary: 'A / B, pointwise (gaps on a zero denominator)',
    params: {},
    inputs: [{ role: 'a' }, { role: 'b' }],
    outputs: [{ id: '', unit: '' }],
    lookback: () => 0,
    label: (_p, inputs) => `Ratio of ${inputs}`,
    run: pairRun('ratio'),
  })
  .define({
    name: 'logRatio',
    family: 'pair',
    summary: 'log(A / B), pointwise (gaps unless both legs are positive)',
    params: {},
    inputs: [{ role: 'a' }, { role: 'b' }],
    outputs: [{ id: '', unit: 'log' }],
    lookback: () => 0,
    label: (_p, inputs) => `Log ratio of ${inputs}`,
    run: pairRun('logRatio'),
  });

/** The registry's type tracks its defs, which is what gives `define` its
 *  compile-time checking — but the corpus arrives as DATA, so the folded-in
 *  studies cannot appear in that type. The cast is the honest statement of
 *  that boundary: below it the registry is the runtime authority (`specId`
 *  throws on an unknown op), and above it only the hand-declared names are
 *  known statically. See {@link DeriveOp}. */
type OpRegistry = typeof HAND_OPS;

/**
 * Tidal's op vocabulary: the hand-declared ops above, then **the corpus**,
 * folded in from `@pond-ts/financial`'s runtime catalog rather than transcribed
 * (F-charts-25, asked for and delivered).
 *
 * `ADOPTED_STUDIES` is narrow on purpose. A study that reaches this registry
 * reaches the picker, the param controls, the labels and band detection — all
 * of which generate themselves from here — so the filter is the only gate, and
 * `adoptable` says why for each exclusion. TDL-STUDYCAT.
 */
export const TIDAL_OPS: OpRegistry = ADOPTED_STUDIES.reduce<OpRegistry>(
  (reg, d) => reg.define(catalogOp(d)) as unknown as OpRegistry,
  HAND_OPS,
);

/** The prefix the engine puts on the id of a spec that FAILS validation
 *  (`specId` under `validate: false`, 0.62.0) — a valid spec's id is
 *  byte-identical to the strict form, so nothing persisted moves. Treat ids as
 *  opaque otherwise; this prefix is the one sanctioned peek (the cheap
 *  "compilable?" test, and 4b's broken-chip discriminator). */
const BROKEN_ID_PREFIX = 'p1?:';

/** True if an id names a spec the registry REJECTS (bad params, wrong shape —
 *  a persisted-garbage spec). Such a spec can never fold, anywhere — distinct
 *  from a valid spec whose column merely isn't in the current feed. */
export const isBrokenId = (id: string): boolean => id.startsWith(BROKEN_ID_PREFIX);

/**
 * Deterministic id / output-column name for a spec — the engine's
 * content-addressed `specId` (`p1:op(inputs;params)`: versioned, params
 * defaulted + key-sorted, separators escaped, nested inputs inlined by their
 * own id). It doubles as the chart theme id, tracker label key, and selection
 * id (every role `SeriesConfig.id` plays), and it is a stable **persisted**
 * key: a preset spec and a freshly composed one land on the same identity by
 * construction.
 *
 * TOTAL since 0.62.0 (`validate: false`): a spec the registry rejects gets a
 * distinct `p1?:`-prefixed id (type-preserving param encoding) instead of a
 * throw — a broken persisted spec can no longer name (and key onto) the
 * working node, and naming never kills a caller (the old guard-totality
 * hazard). Validity itself is {@link isValidSpec}.
 */
export function deriveId(spec: DeriveSpec): string {
  return specId(TIDAL_OPS, spec, { validate: false });
}

/** Human lineage for a spec, derived from the registry (`explain`) — never
 *  hand-built, so `ema(sma(x))` keeps its inner study. The `TDL-LINEAGE`
 *  sub-line reads this. */
export function deriveLineage(spec: DeriveSpec): string {
  return explain(TIDAL_OPS, spec);
}

/** The **column names** a spec's top-level inputs resolve to: a string input
 *  is a raw column, a nested spec's column is its id. The machine's dependency
 *  walks (removal closure, travel sets) match configs against these. */
export function inputNames(spec: DeriveSpec): string[] {
  // `?? []`: persisted state is untyped at this boundary — an old-shape spec
  // (pre-`inputs`) must degrade to "no edges", never a TypeError mid-render.
  return (spec.inputs ?? []).map(inputName);
}

/** The column one input names for the dependency walks. A PICKED output names
 *  its source's column — a multi-output config's `column` is its spec id (the
 *  prefix its outputs hang off), and that config is the parent being walked,
 *  whichever of its outputs is read. */
function inputName(i: DeriveInput): string {
  if (typeof i === 'string') return i;
  return deriveId(isPickedInput(i) ? i.from : i);
}

/**
 * Rewrite every reference to the column `from`, at any depth, to `to` — the
 * substitution behind **edit propagation**: when a config's spec changes, the
 * column it publishes moves, and everything built on it must be re-pointed at
 * the new computation rather than left naming a column that no longer folds.
 *
 * Both ways a spec can name another are handled: a raw string input, and a
 * NESTED spec (composition nests, so a seated dependent carries a copy of its
 * source's spec — matched by its id, which is that source's column).
 *
 * Returns the SAME object when nothing matched, so callers can use identity as
 * a cheap "did this change" test.
 */
export function substituteInput(spec: DeriveSpec, from: string, to: DeriveInput): DeriveSpec {
  let changed = false;
  const inputs = (spec.inputs ?? []).map((i): DeriveInput => {
    if (typeof i === 'string') {
      if (i !== from) return i;
      changed = true;
      return to;
    }
    // A pick follows its source and KEEPS its output: retuning a band re-points
    // a study of its `Lower` at the new band's `Lower`. Only a spec can be
    // picked from, so a replacement that isn't one takes the input whole.
    if (isPickedInput(i)) {
      if (deriveId(i.from) === from) {
        changed = true;
        return typeof to === 'string' || isPickedInput(to) ? to : { from: to, output: i.output };
      }
      const sub = substituteInput(i.from, from, to);
      if (sub === i.from) return i;
      changed = true;
      return { from: sub, output: i.output };
    }
    if (deriveId(i) === from) {
      changed = true;
      return to;
    }
    const sub = substituteInput(i, from, to);
    if (sub !== i) changed = true;
    return sub;
  });
  return changed ? { ...spec, inputs } : spec;
}

/**
 * True if the registry accepts this spec — the op exists, the shape is sound,
 * and every param is in range. Since 0.62.0 this reads the lenient id's
 * `p1?:` marker ({@link deriveId} is total), so it can never throw — but the
 * machine's guards still gate on it before ACTING: an invalid spec must be
 * refused, not seated (the try/catch stays as a belt for pathological
 * persisted shapes the totality claim was never made about).
 */
export function isValidSpec(spec: DeriveSpec): boolean {
  try {
    return !isBrokenId(deriveId(spec)) && picksDeclared(spec);
  } catch {
    return false;
  }
}

/** True if every pick, at any depth, names an output its op DECLARES. The
 *  engine only finds out at run time (a generic error, not a plan-layer code),
 *  so a persisted pick of `Nope` would otherwise pass as valid and then skip
 *  with nothing for a chip to classify it by. */
function picksDeclared(spec: DeriveSpec): boolean {
  return (spec.inputs ?? []).every((i) => {
    if (typeof i === 'string') return true;
    if (isPickedInput(i)) return opOutputs(i.from.op).includes(i.output) && picksDeclared(i.from);
    return picksDeclared(i);
  });
}

/**
 * True if the value is a readable spec node — an object naming an op.
 *
 * **Every reader below is TOTAL over persisted state**, and this is how. A spec
 * arrives from localStorage with no shape validation (`storedConfig` spreads it
 * straight through), so `inputs: [null]`, a missing `inputs`, and a non-object
 * where a node should be are all reachable. These readers run inside XState
 * GUARDS, where a throw kills the whole terminal actor — the hazard
 * `propagateRespec` belts with a try/catch (PR #130 review, and again in #141
 * for the readers that run *before* it).
 */
function isSpecLike(i: unknown): i is DeriveSpec {
  return typeof i === 'object' && i !== null && typeof (i as DeriveSpec).op === 'string';
}

/**
 * True if a spec is, or is built on, a **pair** — the test for "this series
 * states its own symbols".
 *
 * A pair names a symbol per leg, so the blanket compare counterpart (a dashed
 * second copy of every series on the comparison symbol) is meaningless for it:
 * `A − B` on the primary does not imply you wanted `A − B` on the comparison —
 * that is a different pair, and the grammar says to ask for it as one. Recursive
 * because a STUDY of a spread inherits the same argument (Peter, 2026-08-18).
 */
export function hasPairOp(spec: DeriveSpec): boolean {
  if (!isSpecLike(spec)) return false;
  return (
    isPairOp(spec.op) ||
    (spec.inputs ?? []).some(
      (i) => typeof i !== 'string' && hasPairOp(isPickedInput(i) ? i.from : (i as DeriveSpec)),
    )
  );
}

/** True if any input (recursively) reads a compare-role column — the host
 *  must join the comparison series on before folding such a spec. */
export function usesCompare(spec: DeriveSpec): boolean {
  if (!isSpecLike(spec)) return false;
  return (spec.inputs ?? []).some((i) =>
    typeof i === 'string'
      ? i.startsWith(COMPARE_PREFIX)
      : usesCompare(isPickedInput(i) ? i.from : (i as DeriveSpec)),
  );
}

// --- Reading a spec back as a TREE --------------------------------------------
// Composition writes a spec; the control panel has to read one back. A pair's
// parts are not seated configs — they exist only as structure inside the pair's
// own spec — so the Pair node's sub-rows are projected from the spec rather than
// looked up (Tidal's pairs plan, "the control panel expresses the tree").

/** One study wrapping a part, as read off the spec. */
export interface PartStudy {
  op: DeriveOp;
  params?: Readonly<Record<string, number>>;
  /** The ONE output of this study the next step reads, when it has several
   *  (a picked input — `sma` of a band's `Middle`). Absent for a single-output
   *  study, whose only column is read. */
  output?: string;
}

/**
 * One leg of a pair, read back OUT of the pair's spec — the Metric/Part node.
 *
 * A leg is written by `boundLeg` as: the metric, wrapped in an optional study,
 * with a compare rebind pushed down to the LEAVES. Reading it back inverts
 * exactly that, which is why `entity` is decided at the leaf and not at the top.
 */
export interface PairPart {
  /** The metric this leg reads, compare prefix INTACT — the spec node to keep
   *  when rebuilding the leg (a raw column, or a derived metric's own spec). */
  metric: DeriveInput;
  /** {@link metric}'s published column with the compare prefix stripped: the
   *  name to look up for a display label, which is role-independent. */
  base: string;
  /** Which symbol the leg reads — `compare` when its leaves are prefixed. */
  entity: 'primary' | 'compare';
  /** The studies wrapping the metric, **innermost first** (application order). */
  studies: readonly PartStudy[];
}

/** Strip the compare rebind from an input's leaves — the inverse of the host's
 *  `underCompare`, used to name a leg independently of the role it reads. */
function unCompare(input: DeriveInput): DeriveInput {
  if (typeof input === 'string') return stripOtherSymbol(input);
  if (isPickedInput(input))
    return { from: unCompare(input.from) as DeriveSpec, output: input.output };
  if (!isSpecLike(input)) return input; // pathological persisted node — leave it
  return { ...input, inputs: (input.inputs ?? []).map(unCompare) };
}

/**
 * Decompose one pair leg into metric + binding + study chain, or **null** when
 * the leg isn't that shape — a leg can be any graph input, including a nested
 * PAIR (a spread of spreads is legal: `resolveLeg` accepts a seated spread).
 * Such a leg has no single metric to name, so the panel degrades to rendering
 * it flat rather than inventing a decomposition.
 *
 * "Study" here is {@link isStudyOp} — the same discriminator the config layer
 * uses (`isStudySeries`). A derived METRIC (`realizedVol`) terminates the walk,
 * so `RV · SMA(20)` reads as one metric with one study rather than two studies.
 */
export function readPart(input: DeriveInput): PairPart | null {
  const studies: PartStudy[] = [];
  let cur = input;
  for (;;) {
    // A PICK is one output of a study: step through it as that study, noting
    // which output the chain reads on from it (`BOLLINGER(20, 2) · Middle`).
    const picked = isPickedInput(cur) ? cur : undefined;
    const node = picked ? picked.from : cur;
    // A PICKED source is a study whether or not it declares a `period`: only a
    // multi-output study can be picked from, and a MACD's knobs are
    // `fastPeriod`/`slowPeriod`/`signalPeriod`. Requiring `period` left a pair
    // over an SMA of a MACD's Line rendering flat (tidal #210 review).
    if (!isSpecLike(node) || (!picked && !isStudyOp(node.op))) {
      if (picked) return null; // a pick of garbage: refuse, as below
      break;
    }
    const inputs = node.inputs ?? [];
    if (inputs.length !== 1) return null; // windowed but multi-input: not a chain
    studies.unshift({
      op: node.op,
      params: node.params,
      ...(picked ? { output: picked.output } : {}),
    });
    cur = inputs[0]!;
  }
  // Anything that isn't a plain column or a single-input metric node has no
  // name to give: a nested pair, the wrong arity, or a pathological persisted
  // node (`null`). Refuse rather than guess — or throw.
  if (typeof cur !== 'string') {
    if (!isSpecLike(cur) || isPairOp(cur.op) || (cur.inputs ?? []).length !== 1) return null;
  }
  const bare = unCompare(cur);
  // Another SYMBOL's reading, not merely another source's: `~price_close` is
  // this symbol's price, read across sources (PR #56 review).
  const compare = typeof cur === 'string' ? cur.startsWith(COMPARE_PREFIX) : usesCompare(cur);
  return {
    metric: cur,
    base: typeof bare === 'string' ? bare : deriveId(bare as DeriveSpec),
    entity: compare ? 'compare' : 'primary',
    studies,
  };
}

/**
 * How a part's study prints — `SMA(20)`.
 *
 * An OMITTED period is the default, not an absent one: `deriveId` defaults and
 * key-sorts params, so `sma(x)` and `sma(x;period=20)` are one identity. Printed
 * naively that spec read `SMA(undefined)` (PR #141 review, LOW). One helper so
 * the pair's label and the panel's part row can't spell it differently.
 */
export const partStudyLabel = (st: PartStudy): string =>
  // `studyTag`, which reads the op's DECLARED params in order and defaults each
  // — so a band leg reads `BOLLINGER(20, 2)`. Hand-built off `params.period` it
  // read `BOLLINGER(20)`, and two bands differing only in `stdDev` produced
  // identical leg rows (PR #181 review, HIGH). A picked output follows it, the
  // same way a study's label names it.
  studyTag({ op: st.op, inputs: [], params: st.params }) + (st.output ? ` · ${st.output}` : '');

/** A pair spec's two legs as parts, or **null** if this isn't a pair op or
 *  either leg doesn't decompose. Pairs are strictly binary, so anything else
 *  is a shape we didn't write. */
export function readPairParts(spec: DeriveSpec): readonly [PairPart, PairPart] | null {
  if (!isSpecLike(spec) || !isPairOp(spec.op)) return null;
  const inputs = spec.inputs ?? [];
  if (inputs.length !== 2) return null;
  const a = readPart(inputs[0]!);
  const b = readPart(inputs[1]!);
  return a && b ? [a, b] : null;
}

/**
 * The unit a spec's output reads in, from the registry's own declaration —
 * `unitOf` resolves a RAW column's unit (the host's catalog).
 *
 * `'inherit'` is resolved as **inheritCommon**: the shared unit of the inputs,
 * else unitless. That distinction only bites on a pair — `diff` declares
 * `inherit` and the engine reads input 0 unconditionally, which is wrong for
 * unlike legs (`%` − `$` is not `%`). Computing it here is the local stand-in
 * for the `inheritCommon` ask on pond#543 position 2; when the engine gains it
 * this collapses to reading the graph's answer.
 */
export function specUnit(spec: DeriveSpec, unitOf: (column: string) => string): string {
  return outputUnit(spec, 0, unitOf);
}

/** {@link specUnit} for one declared output, by index — a PICKED input reads
 *  in its own output's unit, which need not be output 0's. */
function outputUnit(spec: DeriveSpec, index: number, unitOf: (column: string) => string): string {
  if (!isSpecLike(spec)) return ''; // total over persisted garbage — see isSpecLike
  const declared = TIDAL_OPS.describe().find((d) => d.name === spec.op)?.outputs?.[index]?.unit;
  if (declared == null) return '';
  if (declared !== 'inherit') return declared;
  const units = (spec.inputs ?? []).map((i) => {
    if (typeof i === 'string') return unitOf(i);
    if (isPickedInput(i)) {
      const at = opOutputs(i.from.op).indexOf(i.output);
      return at < 0 ? '' : outputUnit(i.from, at, unitOf);
    }
    return specUnit(i, unitOf);
  });
  const first = units[0];
  return first != null && units.every((u) => u === first) ? first : '';
}

/** One spec the fold could not compute, keyed by the spec's own id (a broken
 *  spec's id carries the `p1?:` prefix — see {@link isBrokenId}). `code` is
 *  the engine's per-class literal (`'UnknownColumnError'` = the column isn't
 *  in this feed, could fold elsewhere → a dimmed-removable chip;
 *  `'ParamError'` = the spec itself is garbage → a broken chip;
 *  `'ArityError'` (process 0.70.0) = the wrong number of inputs, or none →
 *  also a broken chip); ABSENT code means the throw came from op code, not
 *  the plan layer. Compare the string literal, never `err.name` — bundlers
 *  rename classes. */
export interface DeriveSkip {
  id: string;
  code?: string;
  reason: string;
}

/**
 * One step of a fold as the engine ran it — `@pond-ts/process`'s per-node
 * report (`RunResult.nodes`), passed through so a host can show what each
 * step cost and whether it was served warm (a pipeline view's badges).
 *
 * How it relates to `skipped`: a spec that fails BEFORE it compiles (an
 * unknown column or op, a bad param, the wrong inputs) is in `skipped` only —
 * a view that draws `nodes` alone loses it. A spec that ran but whose column
 * could not be appended (refolding a folded series) is in both: here with a
 * real `ms`, and in `skipped`.
 */
export interface DeriveNodeTiming {
  /** The step's id — the same string as `deriveId(spec)`. */
  id: string;
  /** Whether this fold read the step's value. The engine reports a compiled
   *  spec nothing selected as not pulled (its `ms` then says nothing);
   *  {@link applyDerivedReport} selects every spec, so here it is always
   *  true. */
  pulled: boolean;
  /** Served from the engine's cache rather than computed this fold. Under the
   *  cold bind {@link applyDerivedReport} does today, always false. */
  cached: boolean;
  /** Milliseconds attributable to the step, to 3 decimal places. */
  ms: number;
  /** Upstream ids in input order: a step's `deriveId`, or a raw column. A
   *  PICKED input (`{ from, output }`) is its source step's id alone — which
   *  output it read is not said, so two picks of one step read the same. */
  inputs: readonly string[];
}

/**
 * Fold a set of derive specs onto a series, appending each spec's output
 * column (`deriveId(spec)`) and REPORTING what didn't fold — `bind` + `run`
 * over {@link TIDAL_OPS} with `onError: 'skip'`: a spec that can't resolve
 * (unknown column, bad params — a preset can reference a column that no
 * longer exists) is skipped rather than thrown, its dependents skip with it,
 * and each lands in `skipped` exactly once (the engine reports a failing spec
 * per pass — plan + selector — so entries dedupe on the spec's id). `nodes`
 * is the engine's per-step report: what each step cost, and whether it was
 * served warm ({@link DeriveNodeTiming}). Since
 * 0.62.0 nothing is pre-filtered: broken specs flow through and report, which
 * is what the chip UI reads (Tidal's pairs plan, the ghost-spread debt).
 * Duplicate specs in the set are one node by content-addressing. `series`
 * and `skipped` are pure + deterministic (memo-friendly); the `ms` in `nodes`
 * is wall-clock.
 *
 * **Other symbols' series** (`others`) are joined on by `@pond-ts/process`'s
 * join node, as of each of `series`' rows: for every row the latest row of the
 * other series at or before it, so two symbols that print at different minutes
 * still pair (an exact-time join left those cells empty). Each is keyed by the
 * column prefix its columns carry here — {@link COMPARE_PREFIX} for the bar's
 * comparison, {@link pinnedPrefix} for a locked symbol, {@link sourcePrefix}
 * for another data source, after a symbol's prefix for that source on another
 * symbol — and comes out under it: `cmp_close`, `cmp_@SPY_close`, `~vol_iv21`,
 * `cmp_~vol_iv21`. A key of any other shape is ignored.
 *
 * Deliberately a **cold bind per fold** for now — same cost shape as the local
 * fold it replaced, kept simple while semantics settle. The warm long-lived
 * graph (a `Host` keyed by source, `setSourceFrom` on live appends, ranged
 * recompute) is the follow-up where the engine's caching starts paying.
 */
export function applyDerivedReport(
  input: DerivedSeries,
  specs: readonly DeriveSpec[],
  units?: Units,
  others?: Readonly<Record<string, DerivedSeries>>,
): { series: DerivedSeries; skipped: DeriveSkip[]; nodes: DeriveNodeTiming[] } {
  let series = input;
  const prefixes = Object.keys(others ?? {}).filter(isOtherPrefix);
  if (prefixes.length > 0) {
    const joined = applyJoinedReport(series, specs, units, others!, prefixes);
    if (joined) return joined;
    // Pond refused the join (a column kind it cannot carry, on either side) or
    // its columns would not name back without colliding (a refold of a folded
    // series). Join exactly instead, as before 0.27.0, so the other symbols
    // still arrive; the fold below then skips what cannot fold.
    for (const prefix of [...prefixes].sort()) {
      try {
        series = joinUnderPrefix(series, others![prefix]!, prefix);
      } catch {
        // Already carries that symbol's columns (a refold): read those.
      }
    }
  }
  if (specs.length === 0) return { series, skipped: [], nodes: [] };
  // NOT idempotent over an already-folded series: an output column that
  // already exists collides at assembly, that spec skips, and any spec
  // NESTING it skips with it (pinned by test). No render path refolds today
  // (sources are raw/joined); the warm-Host stage binds raw sources only,
  // which retires the hazard. Fold RAW series.
  const graph = bind(series, { registry: TIDAL_OPS, units });
  const result = run(graph, {
    plan: [...specs],
    select: specs.map((s) => ({ on: s })),
    onError: 'skip',
  });
  const skipped = new Map<string, DeriveSkip>();
  for (const s of result.skipped) {
    // The plan pass echoes `spec`; the selector pass carries it as the
    // select's `on`. Either names the same node — the id dedupes the pair.
    const spec = (s.spec ?? (s.select as { on?: unknown } | undefined)?.on) as
      DeriveSpec | undefined;
    if (!spec) continue;
    // BELT: even lenient `specId` still TypeErrors on pathological persisted
    // shapes (`params: null`, `inputs: [null]`) that the ENGINE itself
    // survives under skip — naming the report entry must not out-crash the
    // fold it reports on (PR #133 review, MEDIUM). Such a shape gets a
    // synthetic broken-prefixed key; identical echoes still dedupe. (Known
    // upstream wrinkle, reported: the PLAN pass normalizes `params: null` to
    // `{}` in its echo, so that shape's entry can key onto the DEFAULTED
    // spec's valid id — inert until chip states consume `skipped`.)
    let id: string;
    try {
      id = deriveId(spec);
    } catch {
      id = `${BROKEN_ID_PREFIX}${JSON.stringify(spec) ?? 'unnameable'}`;
    }
    if (!skipped.has(id)) skipped.set(id, { id, code: s.code, reason: s.reason });
  }
  const nodes = result.nodes.map(({ id, pulled, cached, ms, inputs }) => ({
    id,
    pulled,
    cached,
    ms,
    inputs,
  }));
  return { series: result.series ?? series, skipped: [...skipped.values()], nodes };
}

/** Whether `prefix` names another reading's columns: the comparison's, a
 *  locked symbol's, another source's, or another source's on either symbol
 *  ({@link parseOtherPrefix}). */
const isOtherPrefix = (prefix: string): boolean => parseOtherPrefix(prefix) !== null;

/** The join's key for this symbol's own series. Pond names a joined column
 *  `<key>:<column>`, this one included (CHARTS_FRICTION F-charts-45). */
const BASE_KEY = 'p';

/** The join's key for another reading's prefix: the prefix itself, which
 *  never holds `:` and is never {@link BASE_KEY} (every one ends in `_`). */
const keyOfPrefix = (prefix: string): string => prefix;

/** Rewrite every raw column leaf of a spec, at any depth. A shape that is not
 *  a spec (untyped persisted state) passes through untouched, for the engine
 *  to skip and report as it would have. */
function mapLeaves(input: DeriveInput, leaf: (column: string) => string): DeriveInput {
  if (typeof input === 'string') return leaf(input);
  if (isPickedInput(input))
    return { from: mapLeaves(input.from, leaf) as DeriveSpec, output: input.output };
  if (!isSpecLike(input) || !Array.isArray(input.inputs)) return input;
  return { ...input, inputs: input.inputs.map((i) => mapLeaves(i, leaf)) };
}

/** Every spec in `spec`, nested ones included, outermost first. */
function specsWithin(spec: DeriveSpec, out: DeriveSpec[] = []): DeriveSpec[] {
  if (!isSpecLike(spec)) return out;
  out.push(spec);
  if (!Array.isArray(spec.inputs)) return out;
  for (const i of spec.inputs) {
    if (typeof i === 'string') continue;
    specsWithin(isPickedInput(i) ? i.from : (i as DeriveSpec), out);
  }
  return out;
}

/** `deriveId`, never throwing — the BELT in {@link applyDerivedReport}. */
function safeId(spec: DeriveSpec): string {
  try {
    return deriveId(spec);
  } catch {
    return `${BROKEN_ID_PREFIX}${JSON.stringify(spec) ?? 'unnameable'}`;
  }
}

/**
 * {@link applyDerivedReport} over a joined binding: `series` and the other
 * symbols' series behind one as-of join node, `series` the base.
 *
 * Pond qualifies every joined column with its source's key, the base's too
 * (`p:close`, `cmp_:close`), and a spec id names the columns it reads, so the
 * fold works in pond's names and hands back Tidal's: going in, every raw
 * leaf is rewritten (`close` → `p:close`, `cmp_close` → `cmp_:close`,
 * `cmp_@SPY_close` → `cmp_@SPY_:close`); coming out, the columns, the node report
 * and the skips are named back, so a caller sees exactly the columns and ids
 * a single-series fold would give. This is the one place the two naming
 * schemes meet; it shrinks to the other symbols alone if pond leaves the
 * base's names unqualified (F-charts-45).
 *
 * `undefined` when pond refuses the binding (a column of a kind a join cannot
 * carry, on the base as much as on another symbol) or when the columns would
 * not name back without two colliding (refolding a folded series): the caller
 * then joins exactly, as before, and folds that.
 */
function applyJoinedReport(
  series: DerivedSeries,
  specs: readonly DeriveSpec[],
  units: Units | undefined,
  others: Readonly<Record<string, DerivedSeries>>,
  prefixes: readonly string[],
): { series: DerivedSeries; skipped: DeriveSkip[]; nodes: DeriveNodeTiming[] } | undefined {
  // Longest first, so `cmp_@SPY_close` is SPY's even with the comparison
  // joined too. A leaf under no joined prefix is the base's — a comparison
  // column with no comparison joined then names a column that is not there,
  // and skips, as it did before.
  const byLength = [...prefixes].sort((a, b) => b.length - a.length);
  const toPond = (column: string): string => {
    const prefix = byLength.find((p) => column.startsWith(p));
    return prefix
      ? `${keyOfPrefix(prefix)}:${column.slice(prefix.length)}`
      : `${BASE_KEY}:${column}`;
  };
  const back = new Map<string, string>([[BASE_KEY, '']]);
  for (const prefix of prefixes) back.set(keyOfPrefix(prefix), prefix);

  let graph: ReturnType<typeof bind>;
  try {
    const sources: Record<string, DerivedSeries> = { [BASE_KEY]: series };
    for (const prefix of prefixes) sources[keyOfPrefix(prefix)] = others[prefix]!;
    const pondUnits = units
      ? Object.fromEntries(Object.entries(units).map(([col, unit]) => [toPond(col), unit]))
      : undefined;
    graph = bind(sources, {
      registry: TIDAL_OPS,
      units: pondUnits,
      join: { how: 'asof', base: BASE_KEY },
    });
  } catch {
    return undefined;
  }

  // Each spec in pond's names, and the id map back. Nested specs too: the
  // node report names every step, and a nested id is a column a later step
  // reads.
  const translated = specs.map((s) => mapLeaves(s, toPond) as DeriveSpec);
  const ids = new Map<string, string>();
  for (const spec of specs)
    for (const inner of specsWithin(spec))
      ids.set(safeId(mapLeaves(inner, toPond) as DeriveSpec), safeId(inner));
  // Longest first, so an id that starts another id is not taken for it.
  const pondIds = [...ids.keys()].sort((a, b) => b.length - a.length);
  const fromPond = (column: string): string => {
    const exact = ids.get(column);
    if (exact !== undefined) return exact;
    // A multi-output step's columns are its id plus the output's suffix.
    const id = pondIds.find((i) => column.startsWith(i));
    if (id !== undefined) return `${ids.get(id)!}${column.slice(id.length)}`;
    const at = column.indexOf(':');
    const prefix = at > 0 ? back.get(column.slice(0, at)) : undefined;
    return prefix === undefined ? column : `${prefix}${column.slice(at + 1)}`;
  };
  const named = (s: DerivedSeries): DerivedSeries => {
    const mapping: Record<string, string> = {};
    for (const col of s.schema.slice(1)) {
      const name = fromPond(col.name);
      if (name !== col.name) mapping[col.name] = name;
    }
    return (s as unknown as { rename(m: Record<string, string>): DerivedSeries }).rename(mapping);
  };

  if (specs.length === 0) {
    try {
      return { series: named(graph.series), skipped: [], nodes: [] };
    } catch {
      return undefined;
    }
  }
  const result = run(graph, {
    plan: translated,
    select: translated.map((s) => ({ on: s })),
    onError: 'skip',
  });
  const skipped = new Map<string, DeriveSkip>();
  for (const s of result.skipped) {
    const spec = (s.spec ?? (s.select as { on?: unknown } | undefined)?.on) as
      DeriveSpec | undefined;
    if (!spec) continue;
    const pondId = safeId(spec);
    const id = ids.get(pondId) ?? pondId;
    if (!skipped.has(id)) skipped.set(id, { id, code: s.code, reason: s.reason });
  }
  const nodes = result.nodes.map(({ id, pulled, cached, ms, inputs }) => ({
    id: fromPond(id),
    pulled,
    cached,
    ms,
    inputs: inputs.map(fromPond),
  }));
  let out: DerivedSeries;
  try {
    out = named(result.series ?? graph.series);
  } catch {
    return undefined;
  }
  return { series: out, skipped: [...skipped.values()], nodes };
}

/** {@link applyDerivedReport} without the report — the fold most render paths
 *  want (the chart's column-absence handling is the render half of the skip
 *  contract). */
export function applyDerived(
  series: DerivedSeries,
  specs: readonly DeriveSpec[],
  units?: Units,
  others?: Readonly<Record<string, DerivedSeries>>,
): DerivedSeries {
  return applyDerivedReport(series, specs, units, others).series;
}

/** One op the study menu can offer, straight from the registry — so a new op
 *  appears in the picker by being defined, never by being listed twice. */
export interface StudyOption {
  op: DeriveOp;
  /** Display name (`SMA`, `Realized vol`). */
  label: string;
  /** The registry's one-line summary — the picker's muted description. */
  summary: string;
  family: string;
}

/** Whether an op declares a `period` param — i.e. whether it is WINDOWED, and
 *  so whether a study of it should carry one. Stamping `{period}` onto an op
 *  that declares no params mints a spec the registry rejects, and the machine's
 *  guard then refuses the add with no feedback (PR #137 review, MEDIUM). */
export function opHasPeriod(op: DeriveOp): boolean {
  return TIDAL_OPS.describe().some((d) => d.name === op && 'period' in d.params);
}

/** One tunable param of an op, as the registry declares it — the study controls
 *  are generated from these rather than from a hardcoded list, so a new op with
 *  a second param gets a control by being defined. */
export interface OpParam {
  name: string;
  /** `'integer'` steps whole; `'number'` accepts fractions (a band's `stdDev`). */
  kind: 'number' | 'integer';
  default: number;
  /** Legal bounds — outside them the registry REJECTS the spec. */
  min?: number;
  max?: number;
  /** The useful range a control should be drawn on, when narrower than legal. */
  suggest?: readonly [number, number];
}

/**
 * Whether an op is a STUDY — something laid on a series and read as such —
 * rather than a derived METRIC (the realized-vol line, a catalog entry).
 *
 * A corpus study is a study even with nothing to tune. "Has it params?" was the
 * test, and it read the twelve parameterless corpus studies (a Price Momentum
 * Oscillator, an OBV, Typical Price…) as metrics: named after their family
 * ("Price"), never nested under the series they study, and offered nothing in
 * their properties but "Nothing to set on Price" (Peter, 2026-10-13).
 */
export function isStudyOp(op: DeriveOp): boolean {
  return opParams(op).length > 0 || CORPUS_OPS.has(op);
}
const CORPUS_OPS: ReadonlySet<string> = new Set(ADOPTED_STUDIES.map((d) => d.name));

/**
 * An op's numeric params, in declaration order.
 *
 * The registry is the single source of truth for what a study can be tuned by
 * — `sma` has one param, a band has two — so anything that offers those knobs
 * reads them from here. Non-numeric params (none today) are skipped rather
 * than coerced.
 */
export function opParams(op: DeriveOp): OpParam[] {
  const def = TIDAL_OPS.describe().find((d) => d.name === op);
  if (!def) return [];
  const out: OpParam[] = [];
  for (const [name, p] of Object.entries(def.params)) {
    if (p.kind !== 'number' && p.kind !== 'integer') continue;
    out.push({
      name,
      kind: p.kind,
      default: p.default,
      ...(p.min === undefined ? {} : { min: p.min }),
      ...(p.max === undefined ? {} : { max: p.max }),
      ...(p.suggest === undefined ? {} : { suggest: p.suggest }),
    });
  }
  return out;
}

/**
 * How a study names itself — the op, then the params it was actually tuned
 * with, in the registry's declared order: `SMA(20)`, `BOLLINGER(20, 2)`.
 *
 * Read off the spec against the registry rather than off a known field, so a
 * study with a second param cannot lose half its name to a reader that only
 * knew about `period`.
 */
export function studyTag(spec: DeriveSpec): string {
  const vals = opParams(spec.op).map((p) => spec.params?.[p.name] ?? p.default);
  return vals.length === 0 ? spec.op.toUpperCase() : `${spec.op.toUpperCase()}(${vals.join(', ')})`;
}

/**
 * Whether a study of this op may draw on its SOURCE's axis.
 *
 * Pond's rule, shipped with the catalog's `unit` field: only `'inherit'` may
 * share. A study that reads in its own units needs its own scale, or it
 * stretches the axis it landed on — an RSI (0..100) beside a vol reading (~20)
 * is the case that made this visible.
 *
 * The hand-declared ops answer from the registry (`sma`/`ema`/`bollinger` are
 * `inherit` and do share); the corpus answers from the catalog, because the
 * registry holds a TRANSLATED unit in which `delta` reads as `inherit` — it
 * formats like its source but must not sit on its axis.
 */
export function opSharesSourceAxis(op: DeriveOp): boolean {
  if (OWN_AXIS_STUDIES.has(op)) return false;
  const def = TIDAL_OPS.describe().find((d) => d.name === op);
  return (def?.outputs ?? []).every((o) => o.unit === 'inherit');
}

/**
 * An op's declared input ROLES, in declaration order — what a spec's `inputs`
 * array must line up with positionally.
 *
 * `[{ role: 'column' }]` for a study of one column, which is what composes (an
 * SMA of an SMA nests). A multi-input study names bar columns instead
 * (`high`/`low`/`close`), because it is a study of a SERIES rather than of a
 * column, and its `default` is the column to bind.
 */
export function opInputs(op: DeriveOp): { role: string; default?: string }[] {
  // From the CATALOG, not the registry: `@pond-ts/process`'s `InputDef` is
  // `{ role, unit? }` and has nowhere to carry a default, so `catalogOp` cannot
  // round-trip one. Reading the registry back gave every role
  // `default: undefined`, which bound an ATR's `high` to nothing and threw
  // inside `specId` — caught by the fold test, which is exactly what it is for.
  const d = ADOPTED_STUDIES.find((x) => x.name === op);
  if (d) {
    return d.inputs.map((i) => ({
      role: i.role,
      ...(typeof i.default === 'string' ? { default: i.default } : {}),
    }));
  }
  const def = TIDAL_OPS.describe().find((x) => x.name === op);
  return (def?.inputs ?? []).map((i) => ({ role: i.role }));
}

/**
 * Input roles that bind to the study's TARGET rather than to a bar column.
 *
 * Two spellings for one idea: the corpus calls it `column` and Tidal's
 * hand-declared ops call it `input`. Everything else names the bar column it
 * wants (`high`, `low`, `close`, `volume`), and a multi-input study has no
 * target role at all — an ATR is of a SERIES, not of a column.
 */
export const TARGET_ROLES: ReadonlySet<string> = new Set(['column', 'input']);

/**
 * The raw bar columns a study of this op needs beyond its target's own column
 * — empty for a single-column study.
 *
 * The picker asks this to decide whether an op is offerable on a given series:
 * only the PRICE series carries bars, so an ATR is offerable there and not on a
 * vol series, where `high` names nothing and the fold would skip the spec.
 */
export function opNeedsColumns(op: DeriveOp): string[] {
  const d = ADOPTED_STUDIES.find((x) => x.name === op);
  if (d) return studyNeedsColumns(d);
  // Hand-declared ops: their roles are `input`/`a`/`b`, bound by the caller.
  return [];
}

/**
 * An op's declared output SUFFIXES, in declaration order — the engine names one
 * column per entry off the spec id, and a runner returns them in this order.
 *
 * `['']` for a single-output op, whose column IS the id. More than one entry
 * makes the config's `column` a PREFIX rather than a readable column, which is
 * the thing every data scanner has to go through `configColumns` for.
 */
export function opOutputs(op: DeriveOp): string[] {
  const def = TIDAL_OPS.describe().find((d) => d.name === op);
  // `suffix` on the way OUT, `id` on the way in: `define`'s `OutputDef` calls it
  // `id` and `describe`'s descriptor renames it `suffix`. Nothing read the field
  // until now — `specUnit` reads `unit` and `opIsBand` read `length` — so the
  // divergence surfaced here first.
  if (!def) return [''];
  return def.outputs.map((o) => o.suffix);
}

/**
 * Whether an op's outputs are a BAND — the exact `Middle`/`Upper`/`Lower`
 * triple, in any order.
 *
 * This was "more than one output", which was true only while a band was the
 * only wide mark Tidal could draw. It is not any more: a MACD is three outputs
 * and no band, and `bandColumns` would have looked for a `…Middle` column that
 * does not exist. The shape is the test, and it agrees with the adoption
 * filter's by reading the same {@link BAND_OUTPUTS} list.
 */
export function opIsBand(op: DeriveOp): boolean {
  const ids = opOutputs(op);
  return ids.length === BAND_OUTPUTS.length && BAND_OUTPUTS.every((b) => ids.includes(b));
}

/** Whether an op produces SEVERAL columns that are not a band — drawn as N
 *  lines off one spec (`style: 'lines'`), one per declared output. */
export function opIsMulti(op: DeriveOp): boolean {
  return opOutputs(op).length > 1 && !opIsBand(op);
}

/**
 * The output a study OF this op reads unless told otherwise — its PRIMARY, or
 * `undefined` for a single-output op (whose column is the input as it stands).
 *
 * `Middle` for a band; else the output the catalog left unnamed (declared as
 * {@link PRIMARY_SUFFIX} — `trix`'s line, not its `Signal`); else the first
 * declared (`macd`'s `Line`, `stochastic`'s `K`). Some studies have no primary
 * at all (`vortex`'s Plus/Minus, `elderRay`'s Bull/Bear, `atrBands`'
 * Upper/Lower): they take the first, and the study's label names the output
 * either way, so the choice is never silent. The rule is ours, not the
 * catalog's — a declared primary is asked for as F-charts-29 (2).
 */
export function primaryOutput(op: DeriveOp): string | undefined {
  const outs = opOutputs(op);
  if (outs.length < 2) return undefined;
  if (outs.includes('Middle')) return 'Middle';
  if (outs.includes(PRIMARY_SUFFIX)) return PRIMARY_SUFFIX;
  return outs[0];
}

/** Where a study's pick sits: the input's position and the output it reads. */
export interface StudyPick {
  /** Index into the spec's top-level `inputs`. */
  index: number;
  /** The multi-output spec the output belongs to. */
  from: DeriveSpec;
  /** The output read — a declared suffix of `from.op`. */
  output: string;
  /** False when the input is a BARE nested multi-output spec (a layout saved
   *  before 0.3.0): it reads its first-declared output, said here, and
   *  {@link withStudyOutput} turns it into a pick. */
  explicit: boolean;
}

/**
 * Which output of a multi-output source a study reads, or `undefined` when it
 * reads no multi-output source (a raw column, a single-output study). The
 * output picker's question: the choices are `opOutputs(pick.from.op)`.
 */
export function studyPick(spec: DeriveSpec): StudyPick | undefined {
  // A PAIR is not a study: its legs may be picks (a band leg reads its
  // Middle), but which output a leg reads is the pair's construction, and one
  // picker over two legs would only ever reach the first.
  if (!isSpecLike(spec) || isPairOp(spec.op)) return undefined;
  const inputs = spec.inputs ?? [];
  for (let index = 0; index < inputs.length; index++) {
    const i = inputs[index];
    if (isPickedInput(i)) return { index, from: i.from, output: i.output, explicit: true };
    if (isSpecLike(i) && opOutputs(i.op).length > 1)
      return { index, from: i, output: opOutputs(i.op)[0]!, explicit: false };
  }
  return undefined;
}

/** `spec` reading `output` of its multi-output source instead — the same spec
 *  when it has none ({@link studyPick}). A bare nested source becomes a pick. */
export function withStudyOutput(spec: DeriveSpec, output: string): DeriveSpec {
  const pick = studyPick(spec);
  if (!pick) return spec;
  const inputs = [...spec.inputs];
  inputs[pick.index] = { from: pick.from, output };
  return { ...spec, inputs };
}

/** A bar's price columns — what a price DATA node offers a study besides the
 *  one it draws: a Bollinger of the high is still a study of that price. */
export const BAR_PRICE_COLUMNS: readonly string[] = ['open', 'high', 'low', 'close'];

/**
 * The raw COLUMN a study reads as its TARGET — `close` for a Bollinger of the
 * close — or `undefined` when it has none to switch: a study of a study, a
 * pair, or a study of a SERIES (an ATR's `high`/`low`/`close` are bar roles,
 * not a target — re-pointing one would compute nonsense under the same name).
 * The data node's output picker's question: which column drives the chain.
 */
export function studyColumn(spec: DeriveSpec): { index: number; column: string } | undefined {
  if (!isSpecLike(spec) || isPairOp(spec.op)) return undefined;
  const roles = opInputs(spec.op);
  const index = (spec.inputs ?? []).findIndex(
    (i, k) => typeof i === 'string' && TARGET_ROLES.has(roles[k]?.role ?? ''),
  );
  return index < 0 ? undefined : { index, column: spec.inputs[index] as string };
}

/** `spec` reading `column` of its source instead — the same spec when it reads
 *  no raw column ({@link studyColumn}). */
export function withStudyColumn(spec: DeriveSpec, column: string): DeriveSpec {
  const at = studyColumn(spec);
  if (!at) return spec;
  const inputs = [...spec.inputs];
  inputs[at.index] = column;
  return { ...spec, inputs };
}

/**
 * The pick at the BOTTOM of a study chain — the multi-output source a chain
 * of single-output studies ultimately reads, and which of its outputs.
 *
 * {@link studyPick} answers for a study OF a multi-output study; a study of
 * THAT study nests it, so its pick is one level down, and so on. A study
 * **fanned** over several outputs (`SeriesConfig.fan`) is one chain per output,
 * identical except at this pick, which is why this is the one place the
 * outputs are read from. Follows the first input that leads to a pick; a pair
 * stops the walk, as it does for `studyPick`. `undefined` when the chain reads
 * no multi-output source.
 */
export function fanPick(spec: DeriveSpec): StudyPick | undefined {
  if (!isSpecLike(spec) || isPairOp(spec.op)) return undefined;
  const own = studyPick(spec);
  if (own) return own;
  for (const i of spec.inputs ?? []) {
    if (isSpecLike(i) && !isPickedInput(i)) {
      const deep = fanPick(i);
      if (deep) return deep;
    }
  }
  return undefined;
}

/**
 * `spec` with the pick at the bottom of its chain ({@link fanPick}) reading
 * `output` instead — the same chain, run on another output of its source. The
 * spec unchanged when it reads no multi-output source.
 *
 * This is how a fanned study names each of its lines: `sma(Upper)` and
 * `sma(Lower)` are the same SMA with the pick swapped, so a retune of the SMA
 * moves every line together without a list of specs to keep in step.
 */
export function withFanOutput(spec: DeriveSpec, output: string): DeriveSpec {
  if (!isSpecLike(spec) || isPairOp(spec.op)) return spec;
  if (studyPick(spec)) return withStudyOutput(spec, output);
  const inputs = spec.inputs ?? [];
  for (let index = 0; index < inputs.length; index++) {
    const i = inputs[index];
    if (isSpecLike(i) && !isPickedInput(i) && fanPick(i)) {
      const next = [...inputs];
      next[index] = withFanOutput(i, output);
      return { ...spec, inputs: next };
    }
  }
  return spec;
}

/**
 * What a study of `source` reads: the source itself, or — for a multi-output
 * source — its {@link primaryOutput}, PICKED. Never a bare nested multi-output
 * spec, whose reading is whichever output happens to be declared first.
 */
export function studyInputOf(source: string | DeriveSpec): DeriveInput {
  if (typeof source === 'string') return source;
  const output = primaryOutput(source.op);
  return output === undefined ? source : { from: source, output };
}

/** `sma` → `SMA`; `realizedVol` → `Realized vol`. Acronym-ish short names go
 *  upper, longer camelCase names read as a sentence. */
function opLabel(name: string): string {
  if (name.length <= 4 && name === name.toLowerCase()) return name.toUpperCase();
  const spaced = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * The ops offerable as a **study** of one series: every single-input,
 * column-producing op in {@link TIDAL_OPS}. Generated from the registry's own
 * descriptors (`describe()`), which is the point of declaring a vocabulary —
 * the picker's names, groups and descriptions cannot drift from what the
 * engine will actually run (`TDL-STUDYMENU`).
 *
 * Pair ops are excluded by arity (they take two inputs and are built through
 * the pair picker instead). NOTE: the registry cannot yet declare what UNIT an
 * input expects, so a domain transform like `realizedVol` (which wants a
 * variance) is offered on any series — see the unit-expectation ask logged in
 * CHARTS_FRICTION.
 */
export function studyCatalog(): StudyOption[] {
  return (
    TIDAL_OPS.describe()
      // Arity used to be the discriminator ("one input ⇒ a study"), which stopped
      // working the moment a study could read high/low/close. The PAIR ops are
      // what this excludes, and they are excluded by being pair ops — they take
      // two SUBJECTS and are built through the pair picker, where a multi-input
      // study takes one subject and several of its columns.
      .filter((d) => d.kind === 'op' && !isPairOp(d.name))
      .map((d) => ({
        op: d.name as DeriveOp,
        label: opLabel(d.name),
        summary: d.summary,
        family: d.family,
      }))
  );
}
