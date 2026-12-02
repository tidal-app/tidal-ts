import { assign, enqueueActions, setup } from 'xstate';
import {
  COMPARE_PREFIX,
  isPinnableSymbol,
  pinnedPrefix,
  pinnedSymbolsOf,
  underPrefix,
  sourcePrefix,
  isSourceKey,
  stripOtherSymbol,
  hasPairOp,
  usesCompare,
  deriveId,
  opParams,
  opInputs,
  opNeedsColumns,
  opIsBand,
  opIsMulti,
  outputMark,
  opOutputs,
  TARGET_ROLES,
  opSharesSourceAxis,
  studyTag,
  inputNames,
  isPickedInput,
  isPairOp,
  isValidSpec,
  partStudyLabel,
  readPairParts,
  specUnit,
  studyInputOf,
  studyPick,
  substituteInput,
  withStudyOutput,
  studyColumn,
  withStudyColumn,
  isStudyOp,
  BAR_PRICE_COLUMNS,
  fanPick,
  primaryOutput,
  withFanOutput,
  type DeriveInput,
  type DeriveOp,
  type DeriveSpec,
  type PairOp,
  type PairPart,
} from '@tidal-ts/core';

/**
 * The bar columns each data SOURCE carries — the one fact that decides whether a
 * multi-column study is offerable on a series. Only the price series has bars;
 * 54 of the adopted studies read high/low/close/volume, and on a vol series
 * those columns name nothing. Held here, in the config-only machine, because
 * it is a fact about the vocabulary (what a source key means), not about data —
 * and because the menu AND the guard must agree, so there is exactly one copy.
 */
export const SOURCE_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  price: ['open', 'high', 'low', 'close', 'volume'],
};

/** Whether `op` can run on `source` — every bar column it needs is carried.
 *  The menu filters on it; `canAddStudy` refuses on it. */
export function studyOfferable(source: string | undefined, op: DeriveOp): boolean {
  const have = new Set(SOURCE_COLUMNS[source ?? ''] ?? []);
  return opNeedsColumns(op).every((c) => have.has(c));
}

/** Whether toggling `toggledId`'s eye is about to HIDE the series `pointer`
 *  names — itself, or a study the cascade carries. Showing never clears. */
function hidesPointer(
  context: TerminalContext,
  toggledId: string,
  pointer: string | null,
): boolean {
  if (pointer === null) return false;
  const target = flatConfigs(context.rows).find((c) => c.id === toggledId);
  if (!target?.visible) return false; // hidden → about to show
  const row = context.rows.find((r) => r.configs.some((c) => c.id === toggledId));
  const cascade = row
    ? studiesOn(row.configs, toggledId, isCatalogColumn(context))
    : new Set<string>([toggledId]);
  return cascade.has(pointer);
}
import {
  axisRangeIsEmpty,
  logAllowed,
  type PairLensOp,
  type SeriesGroup,
  isStudySeries,
  readsFrom,
  sourcesOf,
  fanIsBand,
  offersOutputBars,
  publishedColumns,
} from '@tidal-ts/chart';
import {
  configAxisId,
  seriesAxisId,
  sharedAxisId,
  type AxisRange,
  type SeriesAxis,
  type SeriesStyle,
  type SeriesConfig,
} from '@tidal-ts/chart';
import { axisForAdd, canAddUnit, type AxisMember } from './axisPolicy.js';

/**
 * The terminal machine (XState migration, slice 2 — see Tidal's state-architecture note).
 * The **headless product**: it owns the control-panel *configuration* — rows of
 * series, the current selection, the controls-popover flag, and the preset slots
 * — and **never touches data**. Its event union is the host-control API; its
 * snapshot (via the module's selector hooks) is the read API. This is the
 * extraction candidate, so it imports only `@tidal-ts/chart` types + its own
 * `axisPolicy` — never the socket / auth / data layers, never app config
 * directly (the series catalog arrives as `input`).
 *
 * Born **row-general** (Wave A of the indicator design, folded in here): the
 * two fixed panels become `rows: RowState[]`, seeded with today's two. A config
 * names its data `source` by key; rows are viewports. Data-filtering (dropping a
 * series the current feed lacks) stays render-side — the machine holds every
 * configured series regardless of what data is loaded.
 */

/** A viewport row: its committed height + the series configured in it. */
export interface RowState {
  id: string;
  /** Committed px height (updated on splitter drag-end); 0 ⇒ take the remainder. */
  height: number;
  configs: SeriesConfig[];
}

/** A saved control preset — the rows only (never the ticker/range, which live in
 *  the host). Migrated from the old `{ volCfg, priceCfg }` shape by the storage
 *  adapter. */
export interface TerminalPreset {
  rows: RowState[];
  /** The symbol each data source's comparison side is LOCKED to (see
   *  {@link TerminalContext.sourceLocks}). Absent ⇒ none locked. */
  sourceLocks?: SourceLocks;
}

/** A source key (`price`, `vol`) to the symbol its comparison side is locked
 *  to. */
export type SourceLocks = Readonly<Record<string, string>>;

/** The minimal catalog-entry shape the machine needs (host-supplied as `input`;
 *  `seriesCatalog`'s entries satisfy it structurally). Keeps the module free of
 *  an app-config import for extraction. */
export interface MetricEntry {
  id: string;
  label: string;
  color: string;
  unit: string;
  /** Data-source key a config from this entry reads (`'vol'` / `'price'` today). */
  source: string;
  style: SeriesConfig['style'];
  axis: SeriesAxis;
  column?: string;
  /** Tenor-bearing metric metadata (the ATM vols): family name + tenor, carried
   *  onto the config so the controls read it as name + params. */
  family?: string;
  tenor?: number;
  /** Which censor variant this column is, for metrics that take that parameter —
   *  carried onto the config so the controls can show and edit it. */
  censor?: string;
  /** A **derived** metric (e.g. the realized-vol line): its column is induced from
   *  this spec by `applyDerived`, not read from the feed. Absent ⇒ raw. */
  derive?: DeriveSpec;
}

/**
 * The two **preset sets**: `plain` (P1…) for a chart of one symbol, `compare`
 * (C1…) for a chart with a comparison named. Both store the same shape; the
 * host says which one is showing (`preset.useSet`), since only it knows whether
 * a comparison is named.
 */
export type PresetSet = 'plain' | 'compare';
export const PRESET_SETS: readonly PresetSet[] = ['plain', 'compare'];

/** A slot in one set: what the active-preset pointer persists. */
export interface PresetSlot {
  set: PresetSet;
  slot: number;
}

/** Injectable persistence for the preset slots (default: the app's localStorage
 *  keys). A host brings its own storage, or none. */
export interface PresetStorage {
  loadPresets(set: PresetSet): (TerminalPreset | null)[];
  savePresets(set: PresetSet, presets: (TerminalPreset | null)[]): void;
  /** The persisted active-slot pointer — only used to seed `initialRows`. */
  loadActive(): PresetSlot | null;
  saveActive(active: PresetSlot | null): void;
}

/** Slots in each preset set. */
export const PRESET_SLOTS = 6;

/** Whatever storage handed back, as exactly {@link PRESET_SLOTS} slots: a
 *  shorter list (an older build kept fewer) is padded with empty slots, a
 *  longer one is cut, and anything that isn't a list — or an entry that isn't
 *  a preset — reads as empty. */
function toSlots(raw: unknown): (TerminalPreset | null)[] {
  const list = Array.isArray(raw) ? raw : [];
  return Array.from({ length: PRESET_SLOTS }, (_, i) => {
    const p = list[i] as TerminalPreset | null | undefined;
    return p != null && typeof p === 'object' && Array.isArray(p.rows) ? p : null;
  });
}

/** Max viewport rows (the control-panel spec: 1–3, capped at 3 for now). */
export const MAX_ROWS = 3;

/**
 * Whether a new study of `op` on `target` opens on a row of its own
 * (TDL-OSCROW): it reads in its own units (pond's `unit` rule — only `inherit`
 * shares its source's scale), its target is a metric rather than a link in a
 * study chain or a pair leg, and there is room for another row.
 */
const ownsRow = (context: TerminalContext, target: SeriesConfig, op: DeriveOp): boolean =>
  !opSharesSourceAxis(op) &&
  // Only off a METRIC — a raw one, a derived catalog metric (realized vol) or
  // an unsplit pair's spread. A study of a STUDY, or of a pair leg, stays with
  // its chain: a chain is one pipeline the panel reads top-down within a row,
  // and a compare side is one too; split across rows, the panel showed a
  // middle link as the tail and a leg's oscillator fell out of its pair (tidal
  // #212 review). Its own axis still keeps it off its target's scale.
  (!isStudySeries(target) || isCatalogColumn(context)(target.column)) &&
  !target.group &&
  context.rows.length < MAX_ROWS;

/** Committed height (px) a freshly added row gets — a **fixed** strip, not a flex
 *  remainder row (`height: 0`). Exactly one remainder row is kept (the seed's
 *  top/vol panel, which absorbs slack); a second would make dragging any seam
 *  redistribute space to the far panel too, not just its two neighbours. */
const NEW_ROW_HEIGHT = 150;

/**
 * Guarantee EXACTLY-ONE remainder row (`height: 0`) — the row that absorbs slack.
 *
 * The layout has always assumed one; nothing enforced it. `removeRow` could drop
 * the only remainder row, and `addRow` always adds a FIXED row, so
 * remove-the-top-row-then-add-a-row left a stack with none. The renderer's
 * resolver silently promotes the LAST row in that case, while the splitter reads
 * `height === 0` to decide which side of a seam is elastic — so the two
 * disagreed about which row was flexible, and a drag budgeted against a row the
 * resolver was ignoring. Symptom: the seam refused to travel more than
 * `NEW_ROW_HEIGHT − MIN_FIXED` (60px) before it stopped moving.
 *
 * The FIRST row is promoted, matching the seed (the vol panel absorbs slack) and
 * keeping "the big chart is on top" true after any sequence of adds and removes.
 * Applied wherever the row LIST changes shape — add, remove, and preset apply,
 * since a preset saved before this existed can carry a stack with no remainder.
 */
function withRemainder(rows: readonly RowState[]): RowState[] {
  if (rows.length === 0 || rows.some((r) => r.height === 0)) return rows as RowState[];
  return rows.map((r, i) => (i === 0 ? { ...r, height: 0 } : r));
}

/**
 * Drop every row an edit EMPTIED (the control-panel spec: no empty rows), and
 * keep exactly one remainder row. `after` is `before` with configs taken out
 * or moved, row for row. A row that was already empty (a fresh `row.add`)
 * stays: the user made it to fill. At least one row always survives.
 *
 * Shared by every edit that takes configs off rows — remove, group remove and a
 * cross-row move — because an oscillator on its own row (TDL-OSCROW) means
 * one edit can empty a row other than the one it started on.
 */
function pruneEmptied(before: readonly RowState[], after: readonly RowState[]): RowState[] {
  const had = new Set(before.filter((r) => r.configs.length > 0).map((r) => r.id));
  const kept = after.filter((r) => r.configs.length > 0 || !had.has(r.id));
  return withRemainder(kept.length > 0 ? kept : after.slice(0, 1));
}

/**
 * Config identity. A seated config's `id` is minted here and never derived from
 * what it computes: `s-3` keys selection, expansion, the chart theme, axis
 * membership and the user's overrides, and it survives every edit to the
 * config's spec. What the config *computes* lives in `column`
 * (`deriveId(derive)`), which is recomputed on each edit.
 *
 * The prefix is deliberately un-column-like. Nothing may parse an id, and an id
 * used as a column name resolves to nothing — loudly — rather than reading some
 * other series' data (see {@link SeriesConfig}).
 */
const CONFIG_ID_PREFIX = 's-';
export const mintId = (seq: number): string => `${CONFIG_ID_PREFIX}${seq}`;

/** Generated ROW ids share the same monotonic-counter rule (`row-2`). */
const ROW_ID_PREFIX = 'row-';
const mintRowId = (seq: number): string => `${ROW_ID_PREFIX}${seq}`;

/**
 * One past the highest `<prefix><n>` id in `ids` — where a monotonic counter has
 * to restart so it can't re-issue an id that arrived **pre-minted**: a persisted
 * preset was minted in an earlier session and can carry ids well above a fresh
 * actor's counter.
 *
 * Strict digits, capped: `Number('')` is 0 and `Number('1e21')` is enormous, and
 * neither is an id we minted — accepting them would move the counter on
 * something arbitrary, in the second case far enough that `mintId` starts
 * returning the same string every time.
 */
function seqAfter(ids: Iterable<string>, prefix: string): number {
  const re = new RegExp(`^${prefix}(\\d{1,9})$`);
  let max = -1;
  for (const id of ids) {
    const m = re.exec(id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

const configIds = (rows: readonly RowState[]): string[] => flatConfigs(rows).map((c) => c.id);
const cfgSeqAfter = (rows: readonly RowState[]): number =>
  seqAfter(configIds(rows), CONFIG_ID_PREFIX);
const rowSeqAfter = (rows: readonly RowState[]): number =>
  seqAfter(
    rows.map((r) => r.id),
    ROW_ID_PREFIX,
  );

interface TerminalContext {
  /**
   * The symbol each data source's COMPARISON side is locked to, by source key
   * (`{ price: 'SPY' }`): every line of that source then reads the locked
   * symbol as its other side instead of the bar's comparison, comparison named
   * or not. A property of the source, not of a line (Peter, 2026-12-02): the
   * host stamps it onto each line it draws as {@link SeriesConfig.compareOn}.
   * Saved in a preset with the rows, and part of what makes a preset match
   * (`activeSlot`) even while no line of that source is on the chart: the lock
   * is a setting of the source, and comes back with its lines.
   */
  sourceLocks: SourceLocks;
  /** The host's colour keys for new series, in hand-out order. */
  palette: readonly string[];
  /** What a new spread draws in, when the host reserves a colour for one. */
  spreadColor: string | undefined;
  rows: RowState[];
  /** Per-axis range state, keyed by axis id (`configAxisId` — `rowId:side` for a
   *  shared axis, `rowId:side:configId` for an unlinked series' own axis). No
   *  entry ⇒ an untouched auto axis; `mode:'auto'` WITH values is the preserved
   *  manual memory. Entries are never pruned (a stale id simply never renders,
   *  and an unlink/re-add that resurrects the id gets its manual range back) —
   *  except on `preset.select`, which resets the lot: an applied preset must
   *  restore a known look, and a leftover manual range under different rows
   *  reads as a broken chart with no visible cause. */
  axisRanges: Record<string, AxisRange>;
  /** Monotonic counter for generated row ids — never reset on remove, so an
   *  `add → remove → add` sequence can't reuse an id (`row-2` twice). */
  rowSeq: number;
  /** Monotonic counter for minted CONFIG ids (see {@link mintId}). Same rule as
   *  `rowSeq`, plus one more: applying a preset re-seeds it above the ids that
   *  preset restored. */
  cfgSeq: number;
  /** The **app** selection — the series emphasised on the chart from a legend
   *  click. Persists under a control-panel expansion + closing the panel. */
  selected: string | null;
  /** The **control-panel** expansion — the row whose controls are open. While set
   *  it overrides `selected` for chart emphasis (but doesn't replace it); cleared
   *  on collapse or closing the panel, so emphasis falls back to `selected`. */
  expanded: string | null;
  controlsOpen: boolean;
  /** Each set's slots, {@link PRESET_SLOTS} long. */
  presets: Record<PresetSet, (TerminalPreset | null)[]>;
  /** The set the host is showing — `compare` while a comparison is named. The
   *  slot events and the active slot read this one. */
  presetSet: PresetSet;
  catalog: readonly MetricEntry[];
  storage: PresetStorage;
}

/** Public command surface — the host-control API + the reference SeriesControls'
 *  event union (the pre-paid bus contract). */
export type TerminalEvent =
  | { type: 'series.add'; catalogId: string; rowId?: string }
  /** Add a study of `targetId`. `outputs` names which outputs of a
   *  MULTI-OUTPUT target it runs on ({@link studyOutputsOf}); several make one
   *  study FANNED over them (`SeriesConfig.fan`). Omitted ⇒ the target's
   *  default ({@link defaultStudyOutputs}). Ignored for a single-output target. */
  | {
      type: 'series.addStudy';
      targetId: string;
      op: DeriveOp;
      period: number;
      outputs?: readonly string[];
    }
  /** Add an A-vs-B spread. `rowId` names the row to seat it on — the per-row
   *  `+Pair` affordance, and an EXPLICIT choice, so it wins over the default
   *  (in front of leg A, which is only a guess about where you want it). */
  | { type: 'series.addPair'; a: PairLegInput; b: PairLegInput; op: PairLensOp; rowId?: string }
  /** Pair EVERY visible plain metric against the comparison symbol, in one
   *  gesture — the bar's bulk compare. Deliberately an ACTION and not a mode:
   *  it writes ordinary pairs and then has nothing left to remember, so there is
   *  no state to flip back and no ownership to track (Peter, 2026-08-25). */
  | { type: 'series.compareAll' }
  /** Retune ONE declared param of a study. `name` because a study is tuned by
   *  whatever its op declares — a band carries `period` AND `stdDev` — so the
   *  event names the knob rather than assuming there is only one. */
  | { type: 'series.setStudyParam'; id: string; name: string; value: number }
  /** Which output of a multi-output source a study reads (`Middle`, `Hist`) —
   *  the output picker. `output` is one of the source op's declared suffixes. */
  | { type: 'series.setStudyOutput'; id: string; output: string }
  /** Which COLUMN of its source a study reads straight off it (`close` →
   *  `high`) — the data node's output picker. The study stays under the data
   *  node it is built on, which offers every column of its source. */
  | { type: 'series.setStudyInput'; id: string; column: string }
  /** Which columns of its bar a DATA node draws — one (the price drawn from
   *  the low), or several (its open and close, as lines or a band between
   *  them). The first is the node's `column`; more than one is its `fan`. */
  | { type: 'series.setDataColumns'; id: string; columns: readonly string[] }
  /** Which outputs of its multi-output source a study runs on — one, several
   *  (a FAN: one study drawing a line per output), or all. Generalises
   *  `series.setStudyOutput`, and reaches a study of a fanned study too. */
  | { type: 'series.setStudyOutputs'; id: string; outputs: readonly string[] }
  /** Draw-order (z) within the series' own row. The row's config list is
   *  **front→back** — index 0 paints on top (the render reverses for
   *  `<Layers>`), so `up` moves toward the front. */
  | { type: 'series.order'; id: string; to: 'front' | 'up' | 'down' | 'back' }
  /** Reposition a series **to a target index** in its row (the drag gesture). */
  | { type: 'series.reindex'; id: string; index: number }
  /** Move a series to another row (keeping its relative front position). */
  | { type: 'series.moveToRow'; id: string; rowId: string }
  | { type: 'series.remove'; id: string }
  /** Patch a series' INK (colour, style, width, window, visibility …). The
   *  arrangement fields are excluded by type: `axis`/`axisGroup` name the axis a
   *  series sits on, whose ids key `axisRanges`, so they move only through
   *  `axis.swapSide` / `axis.toggleLink`, which keep the pins coherent. */
  | {
      type: 'series.patch';
      id: string;
      patch: Partial<
        Omit<SeriesConfig, 'axis' | 'axisGroup' | 'parentIds' | 'compareFn' | 'compareOn'>
      >;
    }
  | { type: 'series.toggleVisible'; id: string }
  /** Set or clear the function a compare applies to a metric
   *  ({@link SeriesConfig.compareFn}) — `null` clears it, so the metric draws
   *  once per symbol again. Refused for anything {@link compareFnAllowed}
   *  refuses. Allowed with no comparison named: the function sleeps until
   *  there is one, and the machine cannot see whether there is. */
  | { type: 'series.setCompareFn'; id: string; fn: PairOp | null }
  /** Set a compare's Out: a function (re-specs the spread, and everything
   *  built on it) or `'none'`, Pass through (draws its two inputs;
   *  {@link SeriesConfig.passThrough}). Refused for anything that is not a
   *  compare, and for a function the spread's dependents cannot take. */
  | { type: 'series.setPairOut'; id: string; out: PairLensOp }
  /** Lock a data source's comparison side to a symbol, or `null` to read the
   *  bar's comparison again ({@link TerminalContext.sourceLocks}). Refused for
   *  a name {@link isPinnableSymbol} refuses. */
  | { type: 'source.setLock'; source: string; symbol: string | null }
  /** The PAIR's own eye — hides both legs at once. Each leg keeps its own
   *  `visible`, so unhiding the pair restores what each leg was rather than
   *  switching everything on (Peter, 2026-08-18). */
  | { type: 'group.toggleVisible'; groupId: string }
  /** Remove a whole pair — both legs and anything layered on them. */
  | { type: 'group.remove'; groupId: string }
  | { type: 'select'; id: string | null }
  | { type: 'expand'; id: string | null }
  | { type: 'controls.open' }
  | { type: 'controls.close' }
  | { type: 'preset.select'; slot: number }
  | { type: 'preset.save'; slot: number }
  /** Show the other preset set: the host sends `compare` when a comparison is
   *  named and `plain` when it is cleared. The rows are left alone. */
  | { type: 'preset.useSet'; set: PresetSet }
  | { type: 'layout.setRowHeights'; heights: Record<string, number> }
  | { type: 'row.add' }
  | { type: 'row.remove'; id: string }
  /** Toggle a series' axis membership (the panel's chain icon): unlink to its
   *  own axis, or re-link into its side's shared axis (unit-gated). See
   *  {@link linkToggleAllowed} for the exact semantics, merge rule included. */
  | { type: 'axis.toggleLink'; id: string }
  /** Pin an axis to `[min, max]` (implies MANUAL). The host seeds the values —
   *  from the preserved memory when it exists, else the current auto fit —
   *  and names the `unit` the axis reads in, so the pin suspends if the axis
   *  is later re-bound to a different unit (see `AxisRange.unit`). */
  | { type: 'axis.setRange'; axisId: string; min: number; max: number; unit: string }
  /** Back to AUTO, keeping the manual values as memory (the preserved triple). */
  | { type: 'axis.setAuto'; axisId: string }
  /** REPLACE this axis's hard bound locks. Both fields are the new truth, so an
   *  omitted one CLEARS that lock — which is what lets the derived bar default
   *  (`barZeroLock`) be re-seeded wholesale when an axis's membership changes.
   *  `unit` stamps a freshly created entry, exactly as `axis.setRange` does. */
  | { type: 'axis.setLocks'; axisId: string; lockMin?: number; lockMax?: number; unit: string }
  /** The AUTO-mode options: what the fit is taken over, and whether it is
   *  mirrored about zero. Both are sent every time (the panel knows the current
   *  pair), so there is no clearing ambiguity. */
  | {
      type: 'axis.setAutoOpts';
      axisId: string;
      autoBasis: 'metric' | 'viewport';
      centerZero: boolean;
      unit: string;
    }
  /** The axis's FORMAT and SCALE. Both sent every time, as for setAutoOpts.
   *  `scaleType: 'log'` is refused while a bound is locked at 0 — the guard is
   *  `logAllowed`, and the panel disables the choice rather than relying on it. */
  | {
      type: 'axis.setFormat';
      axisId: string;
      precision?: number;
      scaleType: 'linear' | 'log';
      unit: string;
    }
  /** Move a whole AXIS to the other side of its row (the panel's ⇄): every
   *  member travels together, so the axis keeps its identity as a scale and
   *  only its gutter moves. `memberId` names any member — the axis is "the
   *  one that config sits on" (own axis, or the side's shared axis). */
  | { type: 'axis.swapSide'; memberId: string }
  /** Move one member onto another axis on its side — the panel's DRAG.
   *  `axisGroup` names the destination: a group key, or undefined for the
   *  side's shared axis (which is the same thing the chain does). */
  | { type: 'axis.moveTo'; id: string; axisGroup?: string };

export interface TerminalInput {
  initialRows: RowState[];
  /** The source locks to start with (the stored active preset's, on a
   *  reload). Default: none. */
  initialSourceLocks?: SourceLocks;
  catalog: readonly MetricEntry[];
  storage: PresetStorage;
  /** The preset set showing at start (the host's comparison, on a reload).
   *  Default `plain`. */
  initialPresetSet?: PresetSet;
  /** The colour keys the host hands a new series, in order — see
   *  `TerminalProviderProps.palette`. Default: none (a leg keeps its pair's). */
  palette?: readonly string[];
  /** What a new SPREAD draws in, when the host reserves a colour for one (a
   *  palette key its chart resolves, or a CSS colour). A spread is a different
   *  KIND of line from the series it is built from, and a palette that means
   *  something — a hue reserved for comparison, say — cannot express that by
   *  position. Absent ⇒ the first free palette key. */
  spreadColor?: string;
}

// --- pure helpers (shared with selectors; exported for tests) ----------------

const flatConfigs = (rows: readonly RowState[]): SeriesConfig[] => rows.flatMap((r) => r.configs);

/** `rootId` plus every **study** that (transitively) derives from it — so removing
 *  a series cascades to its dependent studies. Only follows STUDY sources: a
 *  study's output column is folded per-config and vanishes when the study is
 *  removed (its dependents would strand invisible + unremovable), whereas a raw
 *  data column persists, so a study of a raw column keeps resolving after that
 *  raw series is removed. */
function derivedClosure(configs: readonly SeriesConfig[], rootId: string): Set<string> {
  const doomed = new Set([rootId]);
  // The set holds IDS, because that is what callers filter configs and re-point
  // pointers by — and the edges now resolve by id too (`sourcesOf`). They used
  // to go through a `Map` keyed by column, which with a metric seated twice
  // kept only the LAST config per column: removing one copy cascaded through
  // the other's studies.
  for (let grew = true; grew;) {
    grew = false;
    for (const c of configs) {
      if (doomed.has(c.id) || !c.derive) continue;
      // EVERY input is an edge — a pair's B leg is as load-bearing as its A leg
      // (PR #128 review, HIGH).
      const srcs = sourcesOf(configs, c);
      if (srcs.some((src) => src?.derive && doomed.has(src.id))) {
        doomed.add(c.id); // derives from a doomed study ⇒ its source column will vanish
        grew = true;
      }
    }
  }
  return doomed;
}

/**
 * `rootId` plus the **studies layered on it** within this row — the travel set for
 * a cross-row move. A study that shares its target's scale sits on its target's
 * row, so moving the target takes its studies along rather than leaving
 * `Price · SMA(20)` behind. A study on a row of its own (an RSI, TDL-OSCROW)
 * stays where it is: its row is its place, not its target's.
 *
 * Only **studies** travel, never a derived **catalog** metric (`isCatalogId`): a
 * study exists solely as a layer on the series it was added to, whereas the
 * realized-vol line is added independently and merely happens to read `ccVar`'s
 * column — dragging it along when the user moved ccVar was a surprise, and since
 * their units differ it could demand two axes the target row didn't have (PR #119
 * review). Every study inherits its target's unit, so a travel set is single-unit
 * by construction.
 *
 * Distinct from {@link derivedClosure} (removal), which follows only study→study
 * edges because a raw data column outlives the config that displayed it.
 */
/**
 * `rootId` plus the **studies built on it** — the set an eye cascades over.
 *
 * Deliberately NOT {@link layeredOn}, which is the travel set and also carries a
 * leg's GROUP SIBLINGS, because a pair must move whole. Visibility is the one
 * case where that rule inverts: a pair's own eye hides both legs
 * (`group.toggleVisible`), but a LEG's eye must leave its partner alone — each
 * leg keeps its own state, which is the point of the pair eye being a separate
 * control. Sharing `layeredOn` here made one leg's eye hide the other.
 *
 * A study is subordinate to what it is built on; a leg is a peer of its partner.
 * Same graph, opposite rule, so they get their own walks.
 */
/** Whether a study already has a study built on it — the no-branching test. */
function hasStudyChild(configs: readonly SeriesConfig[], target: SeriesConfig): boolean {
  return configs.some((c) => c.id !== target.id && readsFrom(configs, c, target));
}

function studiesOn(
  configs: readonly SeriesConfig[],
  rootId: string,
  isCatalogColumn: (column: string) => boolean,
): Set<string> {
  const set = new Set([rootId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of configs) {
      if (set.has(c.id) || !c.derive || isCatalogColumn(c.column)) continue;
      if (configs.some((p) => set.has(p.id) && readsFrom(configs, c, p))) {
        set.add(c.id);
        grew = true;
      }
    }
  }
  return set;
}

function layeredOn(
  configs: readonly SeriesConfig[],
  rootId: string,
  isCatalogColumn: (column: string) => boolean,
): Set<string> {
  const set = new Set([rootId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const c of configs) {
      if (set.has(c.id)) continue;
      // A LEG GROUP travels whole: the panel renders it per row, so a group
      // with a leg in each row would draw as two one-legged pairs that nothing
      // can re-join (PR #144 review, MEDIUM).
      const sibling =
        !!c.group && configs.some((p) => set.has(p.id) && p.group?.id === c.group!.id);
      if (sibling) {
        set.add(c.id);
        grew = true;
        continue;
      }
      if (!c.derive || isCatalogColumn(c.column)) continue;
      // A study's SPEC names its sources by column, which is the data; which
      // CONFIG it travels with is its recorded parent (`sourcesOf`). With one
      // config per column those were the same answer, and with a metric seated
      // twice they are not.
      if (configs.some((p) => set.has(p.id) && readsFrom(configs, c, p))) {
        set.add(c.id);
        grew = true;
      }
    }
  }
  return set;
}

/**
 * Place a whole travelling set onto a target row's axes, or `null` if ANY of them
 * can't go. Members are folded **incrementally** — each mover is placed against
 * the target's configs *plus the movers already placed* — so a `%` study
 * following a `variance` source can't silently land on the same side as its
 * source and strand the row with two units on one axis (originally: both L/R
 * chips then read disabled and the row was unrecoverable through the UI —
 * PR #119 review; the chip is gone, but a mixed-unit shared axis is still a
 * state nothing should be able to create). All-or-nothing, so the guard and
 * the action can never disagree.
 */
function placeOnRow(
  target: readonly SeriesConfig[],
  movers: readonly SeriesConfig[],
): SeriesConfig[] | null {
  const seated: AxisMember[] = members(target);
  const placed: SeriesConfig[] = [];
  for (const c of movers) {
    // An UNLINKED mover brings its own axis: it keeps its side, binds no unit,
    // and can never fail to seat (the whole point of "arrives unlinked").
    if (c.axisGroup) {
      placed.push({ ...c });
      continue;
    }
    const axis = axisForAdd(seated, c.unit ?? '', c.axis);
    if (!axis) return null;
    seated.push({ unit: c.unit ?? '', axis });
    placed.push({ ...c, axis });
  }
  return placed;
}

/**
 * The row's configs as **blocks** — each root with the studies layered on it,
 * studies FIRST (a study paints over its source, and index 0 is the top).
 *
 * Draw order is a sequence of blocks, not of loose configs, because that is
 * what the control tree shows: a study is a child of the metric it derives
 * from, so moving the metric must carry its studies. Before this, ordering
 * stepped the flat list — and since a study sits directly in front of its
 * target, "move higher" on a metric that owned one swapped it with its own
 * hidden study: nothing moved on screen, and the study silently fell behind
 * its source on the canvas (PR #137 review, HIGH).
 *
 * A study whose target is elsewhere (another row, or removed) heads its own
 * block, so every config appears exactly once.
 */
export function rowBlocks(configs: readonly SeriesConfig[]): SeriesConfig[][] {
  const parentOf = new Map<string, string>();
  for (const c of configs) {
    // Only a STUDY attaches to a parent (`isStudyOp` — the test `isStudySeries`
    // uses, so the panel's parenting and these blocks agree); a derived catalog
    // metric and a pair stand alone. "Has params?" left a parameterless study
    // (a Typical Price) out of its chain (tidal-ts#34 review, HIGH).
    if (!c.derive || !isStudyOp(c.derive.op)) continue;
    const parent = sourcesOf(configs, c)[0];
    if (parent) parentOf.set(c.id, parent.id);
  }
  // A block is keyed by the chain's ROOT, not the immediate parent: studies are
  // a PIPELINE (metric → first → second → …), so the whole chain travels as one
  // block. Keying on the parent put a 2-deep study in a block of its own,
  // appended last — so one "Move lower" on the metric sent the EMA from the
  // front of the row to the back, behind the SMA it derives from (PR #143
  // review, MEDIUM; the panel-side half of this was fixed in #137).
  const rootOf = (id: string): string => {
    const seen = new Set<string>([id]);
    let cur = id;
    for (;;) {
      const parent = parentOf.get(cur);
      // No parent, or a cycle from corrupt persisted state: stop where we are.
      if (parent == null || seen.has(parent)) return cur;
      seen.add(parent);
      cur = parent;
    }
  };
  // ONE pass in list order, so a block's members keep the positions they
  // already had — grouping must not silently reorder the row. (Placing roots
  // first and unshifting children onto them reverses a 2-deep chain.) A chain
  // whose root isn't in this row has no parent HERE, so it heads its own block
  // and is never dropped.
  const at = new Map<string, number>();
  const out: SeriesConfig[][] = [];
  for (const c of configs) {
    const root = rootOf(c.id);
    let bi = at.get(root);
    if (bi == null) {
      bi = out.length;
      at.set(root, bi);
      out.push([]);
    }
    out[bi]!.push(c);
  }
  return out;
}

/**
 * The END of `rootId`'s study chain — what `+ Study` extends.
 *
 * Studies are a pipeline the panel renders as a flat list, so adding one must
 * APPEND (read the current output) rather than branch off the root. The host
 * resolves the tail at PICK time rather than at open time: the study picker
 * stays open across picks, and a target captured when it opened is stale the
 * moment the first study lands — which silently built a branch the panel then
 * printed as a pipeline (PR #143 review, HIGH).
 *
 * Follows the same edge the panel groups by: a study's spec input names its
 * target's column. Returns `rootId` itself when nothing is layered on it.
 */
export function studyChainTail(configs: readonly SeriesConfig[], rootId: string): string {
  const seen = new Set<string>([rootId]);
  let cur = configs.find((c) => c.id === rootId);
  if (!cur) return rootId;
  for (;;) {
    const next = configs.find(
      (c) =>
        c.id !== cur!.id &&
        !seen.has(c.id) &&
        !!c.derive &&
        isStudyOp(c.derive.op) &&
        readsFrom(configs, c, cur!),
    );
    if (!next) return cur.id;
    seen.add(next.id);
    cur = next;
  }
}

/** Move `from` to `to` in a copy of `list` (a splice-move, not a swap — so the
 *  items in between shift by one, which is what a layers list does). */
function reindex<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, item!);
  return out;
}

/** The target index for an `order` step within a row of `n` items. Clamped, so
 *  an already-front item's `up` is a no-op rather than a wrap. */
function orderTarget(i: number, n: number, to: 'front' | 'up' | 'down' | 'back'): number {
  if (to === 'front') return 0;
  if (to === 'back') return n - 1;
  return to === 'up' ? Math.max(0, i - 1) : Math.min(n - 1, i + 1);
}

/** The row a config with `source` belongs to: the one already holding that
 *  source, else an **empty** row (a viewport with no series is a natural home —
 *  this is what returns a re-added vol series to the emptied vol row instead of
 *  dumping it in the price row), else the last row. Wave A keeps the two-row
 *  shape, so a vol metric lands in the vol row and a price metric in the price. */
function rowForSource(rows: readonly RowState[], source: string): RowState | undefined {
  return (
    rows.find((r) => r.configs.some((c) => c.source === source)) ??
    rows.find((r) => r.configs.length === 0) ??
    rows.at(-1)
  );
}

/** The data column a catalog entry reads. Unlike a seated config, a catalog
 *  entry IS its computation — so its id doubles as its column name when it
 *  doesn't name one (`iv21`), and a derived entry names its folded output. */
export const entryColumn = (e: Pick<MetricEntry, 'id' | 'column'>): string => e.column ?? e.id;

/** A config from a catalog entry — present + visible, on its preferred axis.
 *  `id` is the freshly minted identity; the catalog id survives as the
 *  `column`, which is what the entry actually contributed. */
function toConfig(e: MetricEntry, id: string, axis: SeriesAxis = e.axis): SeriesConfig {
  return {
    id,
    label: e.label,
    color: e.color,
    axis,
    style: e.style,
    visible: true,
    column: entryColumn(e),
    source: e.source,
    value: null,
    unit: e.unit,
    family: e.family,
    tenor: e.tenor,
    censor: e.censor,
    derive: e.derive,
  };
}

/**
 * The outputs a study of `target` may run on — the choices the add-study
 * picker and the properties' "Reads" control offer.
 *
 * A MULTI-OUTPUT study offers its declared outputs (a MACD's Line, Signal,
 * Hist); a FANNED study offers the outputs it runs on, because a study of it
 * continues each of its lines (an EMA of a smoothed band's edges). Anything
 * else offers none: it is one line, and a study of it reads that.
 */
export function studyOutputsOf(target: Pick<SeriesConfig, 'derive' | 'fan'>): string[] {
  // A DATA node's fan is columns, not outputs: a study of it reads its column.
  if (target.derive && target.fan && target.fan.length > 0) return [...target.fan];
  if (target.derive && opOutputs(target.derive.op).length > 1) return opOutputs(target.derive.op);
  return [];
}

/**
 * What a study of `target` runs on when nothing says otherwise: a fanned
 * study's every line (so smoothing a smoothed band gives a band), else a
 * multi-output study's PRIMARY (`primaryOutput`) — the one reading it was
 * named for. Empty for a single-output target.
 */
export function defaultStudyOutputs(target: Pick<SeriesConfig, 'derive' | 'fan'>): string[] {
  if (target.derive && target.fan && target.fan.length > 0) return [...target.fan];
  const primary = target.derive ? primaryOutput(target.derive.op) : undefined;
  return primary ? [primary] : [];
}

/** `outputs` in the order `offered` lists them, duplicates dropped — so a fan's
 *  first output (the one `derive` reads) does not depend on click order. */
const inOfferedOrder = (offered: readonly string[], outputs: readonly string[]): string[] =>
  offered.filter((o) => outputs.includes(o));

/**
 * The input a study of `target` reads for one of its outputs: the target's own
 * column or spec, a PICK of one output of a multi-output target, or — for a
 * fanned target — the chain that computes that one of its lines.
 */
function studyInputFor(target: SeriesConfig, output?: string): DeriveInput {
  if (output !== undefined && target.derive) {
    if (target.fan && target.fan.includes(output)) return withFanOutput(target.derive, output);
    if (opOutputs(target.derive.op).includes(output)) return { from: target.derive, output };
  }
  return studyInputOf(target.derive ?? target.column);
}

/** The spec a study of `target` at `(op, period)` induces — reads the target's
 *  DATA column, or **nests** the target's own spec when the target is derived
 *  (the engine reads a string input as a raw column, so composition nests;
 *  content-addressing makes the seated copy and the nested copy one node). A
 *  MULTI-OUTPUT target is nested as one PICKED output, its primary
 *  (`studyInputOf`) — never bare, which would read whichever output it happens
 *  to declare first (TDL-STUDYCHAIN). */
const studySpec = (
  target: SeriesConfig,
  op: DeriveOp,
  period: number,
  output?: string,
): DeriveSpec => {
  // Params come from the REGISTRY, not from a list here: an op is tuned by
  // exactly what it declares, so a two-param study (a band's `period` +
  // `stdDev`) is complete on arrival without this function knowing it exists.
  // `period` is the one the picker sends; every other param seeds from its
  // declared default and is tuned afterwards in the controls.
  //
  // Stamping a param onto an op that declares none mints a spec the registry
  // rejects, and the guard then refuses the add with no feedback (PR #137
  // review, MEDIUM) — which is why this is a filter over declared params and
  // not a spread of whatever the caller had.
  const declared = opParams(op);
  const params: Record<string, number> = {};
  for (const p of declared) params[p.name] = p.name === 'period' ? period : p.default;
  // Inputs are bound POSITIONALLY against the op's declared roles. The single
  // `column` role takes the target — which is what makes composition nest (an
  // SMA of an SMA embeds its parent's spec). Every other role names a bar
  // column and binds to its own declared default, because a multi-input study
  // is a study of a SERIES rather than of a column: an ATR reads high, low and
  // close directly, and its target only decides which row it lands in.
  //
  // A consequence worth knowing: two ATR(14)s added from different targets on
  // the same source resolve to the SAME spec, so the engine folds one column
  // and `deriveId` dedupes them. That is correct — ATR(14) of the bars is one
  // series — and it is why the picker has to refuse the op where its columns
  // are absent (`opNeedsColumns`) rather than let the fold skip it silently.
  const self = studyInputFor(target, output);
  const inputs = opInputs(op).map((r) =>
    // A target role takes the target; a bar role takes its own column. No
    // default and not a target role should be unreachable (a benchmark role is
    // refused at adoption), so fall back to the target rather than emit an
    // `undefined` input that throws inside `specId`.
    TARGET_ROLES.has(r.role) ? self : (r.default ?? self),
  );
  return {
    op,
    ...(declared.length > 0 ? { params } : {}),
    inputs: inputs.length > 0 ? inputs : [self],
  };
};

/** A study `SeriesConfig` layered on a target — same source, and the same axis
 *  and unit WHEN the op reads in its source's units; its
 *  column is induced by `applyDerived` from the spec, so `column ===
 *  deriveId(spec)` while `id` is minted. It reads as **its source** (name + the
 *  source's params) with the op·period appended — e.g. `Price · SMA · 20`,
 *  `ATM Vol · 21D · SMA · 20` — so the lineage is legible. Warm default colour so
 *  it reads over its source; the user recolours. */
function studyConfig(
  target: SeriesConfig,
  op: DeriveOp,
  period: number,
  id: string,
  unitOf: (column: string) => string,
  requested?: readonly string[],
): SeriesConfig {
  const outputs = chosenOutputs(target, requested);
  const derive = studySpec(target, op, period, outputs[0]);
  // Several outputs make one study FANNED over them: `derive` reads the first,
  // and each other line is the same chain with its pick swapped.
  const fan = outputs.length > 1 ? outputs : undefined;
  // Only an `inherit` op may share its source's scale (pond's rule, shipped
  // with the catalog's `unit`). An RSI is bounded 0..100 and a vol reading is
  // ~20, so sharing stretches the axis five times and squashes the very series
  // the study was added to explain — which is exactly what it did on a running
  // render before this. A study that reads in its own units gets its own axis
  // group, keyed by its own id, and its own unit for the labels.
  const shares = opSharesSourceAxis(op);
  // The target's own unit for its column, and the scope's for everything else
  // (a bar's high/low read as its close) — the SAME resolution a re-spec uses,
  // so adding a study and retuning it can never disagree about its unit.
  const own = specUnit(derive, (col) =>
    col === target.column ? (target.unit ?? '') : unitOf(col),
  );
  // Which output(s) of a multi-output target this study reads, named in the
  // label (`Price · DONCHIAN(20) · Middle · SMA(10)`) so the choice is never
  // silent — except where it says nothing new: a study of a fanned study run
  // on every one of its lines reads exactly what its parent's label says.
  const segment = outputsSegment(target, outputs);
  return {
    id,
    // Sharing means sharing the SOURCE's scale — which is the source's own axis
    // group when it has one. An SMA of a MACD (or of an RSI) left out of that
    // group landed on the row's shared axis instead, a line near zero drawn on
    // the price's scale.
    ...(shares ? (target.axisGroup ? { axisGroup: target.axisGroup } : {}) : { axisGroup: id }),
    label: `${studyBaseLabel(target, derive)}${segment ? ` · ${segment}` : ''} · ${studyTag(derive)}`, // legend chip
    family: target.family ?? target.label, // main line = the source's name
    tenor: target.tenor, // carry the source's tenor into the params sub-line
    // A study is the same reading, smoothed — so it takes its metric's COLOUR
    // and is told apart by its STYLE (weight/dash from `settings.derived`).
    // A fixed amber made every study on the chart one colour, which said
    // nothing about which metric it belonged to (Peter, 2026-08-18).
    color: target.color,
    axis: target.axis,
    // A multi-output op can only draw as a multi-output style: its `column` is
    // a spec id naming SEVERAL columns, so every single-column style would read
    // nothing and draw an empty layer. A band is the Middle/Upper/Lower wash;
    // anything else is N lines off one spec, one per declared output. A
    // single-output study whose one output is a histogram (an Awesome
    // Oscillator) opens as bars; the user can still restyle it.
    style: fan
      ? fanIsBand(fan)
        ? 'band'
        : 'lines'
      : opIsBand(op)
        ? 'band'
        : opIsMulti(op)
          ? 'lines'
          : outputMark(op, '') === 'bar'
            ? 'bar'
            : 'line',
    visible: true,
    source: target.source,
    column: deriveId(derive),
    value: null,
    unit: shares ? target.unit : own,
    derive,
    ...(fan ? { fan } : {}),
    // WHICH config this study is on — recorded now, because this is the one
    // moment it is known for certain: the user pressed THIS config's button.
    // The spec above names the target by column, which is the data; this
    // names it by id, which is the graph (`sourcesOf`). Index-ALIGNED with the
    // spec's inputs, and only where an input actually reads the target: an
    // ATR's inputs are the bar's high/low/close, whatever it was added from,
    // and recording the target there made an ATR added from an SMA read as
    // that SMA's child (PR #16 review, MEDIUM).
    ...recordParents(derive, [target]),
  };
}

/** The outputs a new study of `target` runs on: what was asked for, in the
 *  target's own order and limited to what it offers, else its default. Empty
 *  for a single-output target. */
function chosenOutputs(target: SeriesConfig, requested?: readonly string[]): string[] {
  const offered = studyOutputsOf(target);
  if (offered.length === 0) return [];
  const asked = requested ? inOfferedOrder(offered, requested) : [];
  return asked.length > 0 ? asked : defaultStudyOutputs(target);
}

/** The label segment naming which outputs a study of `parent` reads, or
 *  `undefined` when there is nothing to say: a single-output parent, or a
 *  fanned parent continued on every one of its lines. */
function outputsSegment(
  parent: Pick<SeriesConfig, 'derive' | 'fan'> | undefined,
  outputs: readonly string[],
): string | undefined {
  if (outputs.length === 0) return undefined;
  const fan = parent?.fan;
  if (fan && fan.length === outputs.length && fan.every((o) => outputs.includes(o)))
    return undefined;
  return outputs.join(', ');
}

/** Legend label per pair op — the spread reads as its construction. */
const PAIR_LABEL: Record<PairOp, (a: string, b: string) => string> = {
  diff: (a, b) => `${a} \u2212 ${b}`,
  ratio: (a, b) => `${a} / ${b}`,
  logRatio: (a, b) => `log(${a} / ${b})`,
};

/** A pair leg, resolved: what the spec needs of it, however it was named. */
interface PairLeg {
  label: string;
  unit: string;
  column: string;
  source: string;
  /** The SEATED config this leg resolved to, if any — recorded on the spread
   *  as its parent (`parentIds`), so a spread over one of two copies stays on
   *  that copy. */
  seatId?: string;
  /** The leg's own spec when it is derived — nested into the pair spec, so a
   *  spread of a study carries its leg's derivation with it. */
  spec?: DeriveSpec;
}

/**
 * The seated config a leg names — **the one lookup for "is this leg on the
 * chart"**, because the picker names a leg two different ways: a seated derived
 * series by its config id, and a raw metric by its CATALOG id (a raw leg needn't
 * be seated at all, so the catalog entry is what the menu lists).
 *
 * A catalog id therefore has to resolve to the seat when one exists. Before the
 * identity split that was automatic — a seated raw config's id WAS the catalog
 * id — and matching only on `c.id` afterwards silently stopped finding those
 * seats, which sent every raw-leg spread to `rowForSource`'s row instead of in
 * front of its leg A (PR #139 review, HIGH).
 */
function legSeat(context: TerminalContext, metricId: string): SeriesConfig | undefined {
  const all = flatConfigs(context.rows);
  const byId = all.find((c) => c.id === metricId);
  if (byId) return byId;
  const entry = context.catalog.find((e) => e.id === metricId);
  return entry ? all.find((c) => c.column === entryColumn(entry)) : undefined;
}

/**
 * Resolve a pair-leg id: a SEATED config first (so studies and spreads
 * compose, and so a seated metric contributes its own label + overrides), else
 * a CATALOG metric — a leg does not need to be on the chart, because every raw
 * catalog column is already carried by its source series (Peter's call,
 * 2026-08-16). An unseated DERIVED catalog metric is refused: its column exists
 * only once its spec is folded, and specs are config-borne.
 */
const resolveLeg = (context: TerminalContext, id: string): PairLeg | null => {
  const cfg = legSeat(context, id);
  // A FANNED study is several lines, like a multi-output one: no single leg.
  if (cfg?.fan && cfg.fan.length > 0) return null;
  if (cfg)
    return {
      seatId: cfg.id,
      label: cfg.label,
      unit: cfg.unit ?? '',
      column: cfg.column,
      source: cfg.source ?? '',
      spec: cfg.derive,
    };
  const entry = context.catalog.find((e) => e.id === id);
  if (entry && !entry.derive)
    return {
      label: entry.label,
      unit: entry.unit,
      column: entryColumn(entry),
      source: entry.source,
    };
  return null;
};

/** Rebind an input to the **compare role**: the prefix lands on the raw-column
 *  LEAVES (a nested spec keeps its shape but reads `cmp_` columns), so a
 *  derived compare-bound leg folds against the joined series like any other —
 *  the role is column-addressed all the way down. */
const underCompare = (input: DeriveInput): DeriveInput =>
  typeof input === 'string'
    ? // IDEMPOTENT at the leaf: in a two-entity world "the compare of a
      // compare-reading leg" is the compare — double-prefixing minted a
      // `cmp_cmp_*` column no join ever carries (PR #131 review).
      input.startsWith(COMPARE_PREFIX)
      ? input
      : `${COMPARE_PREFIX}${input}`
    : isPickedInput(input)
      ? { from: underCompare(input.from) as DeriveSpec, output: input.output }
      : { ...input, inputs: input.inputs.map(underCompare) };

/** One side of a pair as the PICKER states it (the two-sided grammar, TDL-PAIR
 *  stage 2): a metric, the workspace ROLE the leg reads — `'primary'` (default)
 *  or `'compare'`, re-resolving when the ticker bar changes, which is what
 *  makes a preset safe — and an optional per-leg study that smooths the leg
 *  WITHOUT seating it (a nested graph input; the engine dedupes it against a
 *  seated copy by content-addressing). The third binding, a PINNED symbol (a
 *  fixed ticker), is `symbol` on a comparison-side leg; the host fetches it
 *  (see `pinnedSymbolsOf`).
 */
export interface PairLegInput {
  metricId: string;
  entity?: 'primary' | 'compare';
  /** With `entity: 'compare'`: read on this PINNED symbol (`SPY`) instead of
   *  the bar's comparison — the leg's columns are `cmp_@SPY_*`, which the host
   *  fetches as it does a locked source. Refused for a name
   *  {@link isPinnableSymbol} refuses. */
  symbol?: string;
  study?: { op: 'sma' | 'ema'; period: number };
}

/** "Is this column a catalog metric's?" — {@link layeredOn}'s test for the
 *  derived metrics that stand alone instead of travelling with a source. A
 *  seated config's id no longer says where it came from, so catalog-ness is
 *  read off what it computes. */
const isCatalogColumn = (context: { catalog: EditScope['catalog'] }) => {
  const cols = new Set(context.catalog.map(entryColumn));
  return (column: string) => cols.has(column);
};

/**
 * What the pure edit-permission helpers need to answer a question: the seated
 * rows and the catalog (which declares each metric's unit). `TerminalContext`
 * satisfies it structurally, so a **guard passes `context` itself** and the
 * host passes its own two — one shape, no chance of the panel's disabled state
 * and the guard disagreeing because they were handed different inputs.
 */
export interface EditScope {
  rows: readonly RowState[];
  /** Only what naming + units need, so the HOST's own catalog type satisfies it
   *  too — these helpers are called from the panel as well as the guards. */
  catalog: readonly Pick<MetricEntry, 'id' | 'label' | 'unit' | 'column'>[];
  /** The host's colour keys for a new series, in hand-out order (a split leg
   *  takes the first its row is not using). Optional: a host that edits without
   *  a palette lets a new leg keep its pair's colour. */
  palette?: readonly string[];
}

/**
 * What unit a RAW column reads in — {@link specUnit}'s leaf resolver, so a
 * spec's unit can be recomputed from its structure alone.
 *
 * The catalog is the authority (it declares each metric's unit); seated configs
 * fill in anything folded rather than fed. A `cmp_`-prefixed leaf is the same
 * metric read for the comparison symbol, so it falls back to the bare column
 * rather than reading unitless.
 */
export const columnUnits = (
  catalog: EditScope['catalog'],
  configs: readonly SeriesConfig[] = [],
) => {
  const units = new Map<string, string>();
  for (const c of configs) units.set(c.column, c.unit ?? '');
  for (const e of catalog) units.set(entryColumn(e), e.unit);
  // A bar's open/high/low are prices like its close, but no catalog entry
  // names them — they are inputs, never series. Unknown, they read unitless,
  // so every study reading high/low (a Donchian, an ATR band) computed its unit
  // as '' on a RE-spec while it was seated as '$': the unit gate then refused
  // every retune of it, silently (found building the output picker).
  for (const part of BAR_PRICE_PARTS)
    if (!units.has(part)) units.set(part, units.get('close') ?? '');
  return (column: string): string =>
    // Another symbol's reading — the comparison's or a locked symbol's — is in
    // the unit of the same column on the primary.
    units.get(column) ?? units.get(stripOtherSymbol(column)) ?? '';
};

/** The bar columns that read in the same unit as the bar's `close`. */
const BAR_PRICE_PARTS = ['open', 'high', 'low'] as const;

const unitOfColumn = (scope: EditScope) => columnUnits(scope.catalog, flatConfigs(scope.rows));

/** A resolved+bound leg: the graph input the pair spec takes, and the
 *  decorated label the spread reads by. Order matters: the study wraps the
 *  metric, then the compare rebind rewrites the LEAVES — so a compare-bound
 *  studied leg computes the study over the compare columns. */
const boundLeg = (
  leg: PairLeg,
  input: PairLegInput,
  /** The data source the compare is folded on (leg A's). A leg of ANOTHER
   *  source reads its columns joined onto that one's rows (`~vol_iv21`); a
   *  study in it runs on those rows, as every compare does. */
  home: string = leg.source,
): { graph: DeriveInput; label: string } => {
  // A multi-output leg (a band) reads its PRIMARY output, picked, exactly as a
  // study of it does — nested bare it read whichever output was declared first,
  // so `Donchian − Price` was silently the TOP edge minus the price.
  let graph: DeriveInput = studyInputOf(leg.spec ?? leg.column);
  let label = leg.label;
  if (input.study) {
    graph = { op: input.study.op, params: { period: input.study.period }, inputs: [graph] };
    label = `${label} · ${input.study.op.toUpperCase()}(${input.study.period})`;
  }
  // The source prefix goes on first: a symbol's prefix then lands in front of
  // it (`cmp_@SPY_~vol_iv21`), the order the fold's join reads.
  if (leg.source && home && leg.source !== home)
    graph = underPrefix(graph, sourcePrefix(leg.source));
  if (input.entity === 'compare' && input.symbol) {
    // A PINNED leg names its ticker: it does not follow the bar.
    graph = underPrefix(graph, pinnedPrefix(input.symbol));
    label = `${label} (${input.symbol})`;
  } else if (input.entity === 'compare') {
    graph = underCompare(graph);
    // Role-bound legs print the ROLE, never a ticker — a ticker in a chip is
    // reserved for a PINNED leg (the binding-legibility rule, Tidal's pairs plan).
    label = `${label} (cmp)`;
  }
  return { graph, label };
};

/** The spec a pair induces — a two-input node whose legs are bound graph
 *  inputs (raw columns, nested leg specs, per-leg studies, compare rebinds). */
const pairSpec = (a: PairLeg, aIn: PairLegInput, b: PairLeg, bIn: PairLegInput, op: PairOp) => {
  const spec: DeriveSpec = {
    op,
    inputs: [boundLeg(a, aIn).graph, boundLeg(b, bIn, a.source).graph],
  };
  return spec;
};

/** A pair `SeriesConfig` — the A-vs-B spread (TDL-PAIR). The derived line is
 *  the signal (George's gauge feedback: the diff/ratio is more stable than
 *  either leg), so it inserts IN FRONT of leg A on A's row. **A spread arrives
 *  UNLINKED** (its own `axisGroup`, on the right side): its regime differs by
 *  construction (oscillates about 0 or 1), so it starts on its own scale and
 *  binds no side's unit — one re-link click away from sharing if wanted (the
 *  axis panel). Unit rules still matter for that re-link: a diff of like units
 *  reads in that unit; a ratio/log-ratio is unitless. Its colour is the host's
 *  {@link TerminalInput.spreadColor} when set — a spread should read
 *  distinctly from the series it is built from, and only the host knows what
 *  its palette reserves for what; the user recolours either way. */
/** The spread's colour when the host names neither a `spreadColor` nor a
 *  palette — a plain CSS colour (a soft violet) any `resolveColor` passes
 *  through unchanged. */
export const DEFAULT_SPREAD_COLOR = '#8b7cf6';

function pairConfig(
  a: PairLeg,
  aIn: PairLegInput,
  b: PairLeg,
  bIn: PairLegInput,
  op: PairOp,
  id: string,
  unitOf: (column: string) => string,
  /** What the host reserves for a spread, if anything; else its colour keys and
   *  the colours already drawn — the spread takes `spreadColor`, else the first
   *  key not in use, else the palette's first, else {@link DEFAULT_SPREAD_COLOR}.
   *  A config needs SOME colour, and a host that names neither gets a plain CSS
   *  one its resolver passes through. */
  palette: readonly string[] = [],
  taken: readonly string[] = [],
  spreadColor?: string,
): SeriesConfig {
  const la = boundLeg(a, aIn);
  const lb = boundLeg(b, bIn, a.source);
  const derive: DeriveSpec = { op, inputs: [la.graph, lb.graph] };
  return {
    id,
    label: PAIR_LABEL[op](la.label, lb.label),
    color:
      spreadColor ?? palette.find((k) => !taken.includes(k)) ?? palette[0] ?? DEFAULT_SPREAD_COLOR,
    axis: 'R',
    axisGroup: id, // its own scale — the key IS its id, so the axis id is stable
    style: 'line',
    visible: true,
    source: a.source,
    column: deriveId(derive),
    value: null,
    // From the registry's declared output unit, so the lens and the add path
    // can never disagree about what a spread reads in (`specUnit`): a like-unit
    // diff keeps the unit, a ratio is unitless, a log-ratio reads `log`.
    unit: specUnit(derive, unitOf),
    derive,
    // A leg that resolved to a seated config is that config's child. Only an
    // input that reads the seat AS IS is recorded: a per-leg study or a compare
    // rebind makes the input its own computation, which no seated config
    // publishes.
    ...recordParents(
      derive,
      [a, b].flatMap((l) => (l.seatId ? [{ id: l.seatId, column: l.column }] : [])),
    ),
  };
}

/**
 * `parentIds` for a derived config about to be minted: at each input position,
 * the id of the `seat` that publishes that input's column, else nothing.
 * Returns `{}` when nothing was recorded, so a config with no seated parents
 * carries no empty array.
 */
function recordParents(
  derive: DeriveSpec,
  seats: readonly Pick<SeriesConfig, 'id' | 'column' | 'derive' | 'fan'>[],
): Pick<SeriesConfig, 'parentIds'> {
  // `publishedColumns`: a study of ONE line of a fanned study reads that
  // line's column, which is not the column the fanned config is named by.
  const parentIds = inputNames(derive).map(
    (name) =>
      seats.find((s) => s.column === name || (!!s.fan && publishedColumns(s).includes(name)))?.id,
  );
  return parentIds.some((id) => id != null) ? { parentIds } : {};
}

/**
 * A pair PART's display name, rebuilt from the spec — the same construction
 * `boundLeg` writes, read back the other way: the metric's catalog name, its
 * studies in application order, and `(cmp)` for a compare-bound leg (never a
 * ticker; a ticker in a label is reserved for a pinned leg — the
 * binding-legibility rule in Tidal's pairs plan).
 */
function partLabel(scope: EditScope, part: PairPart): string {
  const studied = part.studies.reduce(
    (acc, st) => `${acc} · ${partStudyLabel(st)}`,
    columnLabel(scope, part.base),
  );
  if (part.entity !== 'compare') return studied;
  // A leg pinned to a ticker names it; one bound to the comparison names the
  // role (the binding-legibility rule, as in `boundLeg`).
  const pinned = pinnedSymbolsOf(part.metric);
  return pinned.length === 1 ? `${studied} (${pinned[0]})` : `${studied} (cmp)`;
}

/** The display name of a column — its catalog entry's, else a seated config's,
 *  else the raw column. Exported because the PANEL names pair parts too (it
 *  renders each leg as its own row), and two spellings of "what is this column
 *  called" would drift. */
export function columnLabel(scope: EditScope, column: string): string {
  return (
    scope.catalog.find((e) => entryColumn(e) === column)?.label ??
    flatConfigs(scope.rows).find((c) => c.column === column)?.label ??
    column
  );
}

/**
 * The label a pair reads by, **rebuilt from its spec** rather than patched.
 *
 * This is the scoped answer to the label problem propagation ran into: a
 * composed label can't be edited textually (a leg's label is routinely a
 * substring of its sibling's — PR #140 review), but it CAN be regenerated,
 * because the spec says exactly what the pair is. Returns undefined when the
 * spec doesn't decompose into two named parts (a spread of spreads), in which
 * case the caller keeps the existing label rather than inventing one. The
 * general version of this is `TDL-LINEAGE`.
 */
function pairLabel(scope: EditScope, spec: DeriveSpec): string | undefined {
  const parts = readPairParts(spec);
  if (!parts || !isPairOp(spec.op)) return undefined;
  return PAIR_LABEL[spec.op](partLabel(scope, parts[0]), partLabel(scope, parts[1]));
}

/**
 * An `addPair` whose fn() is `Unjoined` — the pair is a LEG GROUP from the
 * start, so no spread is ever seated and immediately taken apart.
 *
 * Composed from the same `planSplit` the fn() lens runs, against the pair
 * config the join path WOULD have built: one description of "what are this
 * pair's legs, and which of them already exist", not two.
 */
function planAddGroup(
  context: TerminalContext,
  event: Extract<TerminalEvent, { type: 'series.addPair' }>,
  row: RowState,
): SplitPlan | null {
  const a = resolveLeg(context, event.a.metricId);
  const b = resolveLeg(context, event.b.metricId);
  if (!a || !b) return null;
  // `planSplit` is written against a join, so an unjoined pair still needs one
  // to build its plan with. It is scaffolding, not memory: f() is fixed at
  // creation, and nothing reads this back or restores it.
  const join: PairOp = event.op === 'none' ? 'diff' : event.op;
  const pair = pairConfig(
    a,
    event.a,
    b,
    event.b,
    join,
    mintId(context.cfgSeq),
    unitOfColumn(context),
    context.palette,
    row.configs.map((c) => c.color),
    context.spreadColor,
  );
  return planSplit(context, pair, row.configs, context.cfgSeq + 1, true);
}

/** Whether an `addPair` will actually seat a config — the same early returns the
 *  `rows` assigner makes. Its sibling assigners (`expanded`, `cfgSeq`) must
 *  agree with it about whether an id was consumed, or the counter drifts and
 *  the expansion points at a config that was never created. */
/** The row an `addPair` lands on — a named one, else leg A's, else A's source
 *  row. ONE chooser, read by the guard and every assigner, so they cannot
 *  disagree about whether (and where) a pair was created. */
function pairRow(
  context: TerminalContext,
  event: Extract<TerminalEvent, { type: 'series.addPair' }>,
): RowState | undefined {
  const a = resolveLeg(context, event.a.metricId);
  if (!a || !resolveLeg(context, event.b.metricId)) return undefined;
  if (event.rowId) return context.rows.find((r) => r.id === event.rowId);
  const seat = legSeat(context, event.a.metricId);
  return (
    (seat && context.rows.find((r) => r.configs.some((c) => c.id === seat.id))) ??
    rowForSource(context.rows, a.source)
  );
}

function pairSeats(
  context: TerminalContext,
  event: Extract<TerminalEvent, { type: 'series.addPair' }>,
): boolean {
  return !!pairRow(context, event);
}

/** The column a study takes if one of its params changes — its spec re-encoded.
 *  The identity does NOT change with it; this only tells a real edit from a
 *  no-op (the same column back). */
const restudyColumn = (study: SeriesConfig, name: string, value: number): string =>
  deriveId({ ...study.derive!, params: { ...study.derive!.params, [name]: value } });

/**
 * Whether a study's param `name` can move to `value` — shared by the guard and
 * the host, so a refused edit renders **disabled** instead of dead-clicking (the
 * same contract as `linkToggleAllowed` / `swapAllowed`).
 *
 * It has to run the whole propagation, because an edit is refusable for a
 * reason that isn't visible on the study itself: re-speccing it rewrites
 * everything built on it, and one of THOSE rewrites can be a spec the registry
 * rejects, or move a unit incoherently. (Landing on a column another config
 * already computes used to be a reason too; it is not since `TDL-CMPDUP` — two
 * configs may compute the same thing.) Before this was exported,
 * such an edit simply did nothing when clicked, with no way to find out why
 * (PR #140 review, MEDIUM).
 */
export function respecAllowed(scope: EditScope, id: string, name: string, value: number): boolean {
  const configs = flatConfigs(scope.rows);
  const target = configs.find((c) => c.id === id);
  if (!target?.derive) return false;
  // The op must actually DECLARE this param — a `stdDev` sent to an `sma` is
  // not a narrow edit, it is a spec the registry rejects.
  if (!opParams(target.derive.op).some((p) => p.name === name)) return false;
  // Bounds and integer-ness come from the REGISTRY, via the spec it would mint,
  // rather than from a `period`-shaped test here. A band's `stdDev` is
  // fractional and legal; the old `Number.isInteger` would have refused every
  // value of it.
  const candidate: DeriveSpec = {
    ...target.derive,
    params: { ...target.derive.params, [name]: value },
  };
  if (!isValidSpec(candidate)) return false;
  if (restudyColumn(target, name, value) === target.column) return false;
  const next = propagateRespec(configs, id, respecParam(target, name, value), unitOfColumn(scope));
  // A period can't change a unit by itself — but the apply path RECOMPUTES
  // units structurally, so a config whose stored unit had drifted from its spec
  // (a preset written before an op's declared unit changed) moves on the first
  // edit that touches it. Same coherence gate as the lens, or the two paths
  // could disagree about the very thing they now both write (PR #141 review).
  return next !== null && unitsStayCoherent(scope.rows, next);
}

/**
 * Whether a study can switch to reading `output` of its multi-output source —
 * shared by the guard and the host, so a refused choice renders disabled (the
 * {@link respecAllowed} contract). Refused when the study reads no such source
 * (a pair's legs included: see `studyPick`), the source does not declare
 * `output`, it is already the one read, or the rewrite would be incoherent: a
 * spec the registry rejects, a shared axis left holding two units, or a study
 * on its SOURCE's axis changing unit — an SMA of a regression's `R2` is
 * unitless and would be drawn on the regression's `$` scale.
 *
 * Total: it runs in a guard, where a throw kills the actor.
 */
export function outputAllowed(scope: EditScope, id: string, output: string): boolean {
  try {
    const configs = flatConfigs(scope.rows);
    const target = configs.find((c) => c.id === id);
    if (!target?.derive) return false;
    // A fanned study moves its outputs with `series.setStudyOutputs`, which
    // keeps the fan and the spec in step; this event would move only the spec.
    if (target.fan && target.fan.length > 0) return false;
    const pick = studyPick(target.derive);
    if (!pick || !opOutputs(pick.from.op).includes(output)) return false;
    if (pick.explicit && pick.output === output) return false;
    if (!isValidSpec(withStudyOutput(target.derive, output))) return false;
    const next = propagateRespec(configs, id, respecOutput(target, output), unitOfColumn(scope));
    if (next === null || !unitsStayCoherent(scope.rows, next)) return false;
    const borrowed = target.axisGroup != null && target.axisGroup !== target.id;
    return !(borrowed && next.get(id)!.unit !== (target.unit ?? ''));
  } catch {
    return false;
  }
}

/**
 * Whether study `id` can be re-pointed to read `column` of its source — the
 * data node's output picker (`series.setStudyInput`).
 *
 * Narrow on purpose (PR #33 review): only a study whose TARGET is one of a
 * bar's price columns ({@link studyColumn} — an ATR's bar roles are not a
 * target), re-pointed at another of them, off a seated price data node on its
 * own source. So not a catalog metric (a derived vol is a metric, not a study
 * of a column), not a vol source's columns (each is its own metric node), not
 * the column already read, not a fanned study; and never a rewrite the spec or
 * unit gates of {@link outputAllowed} refuse.
 *
 * Total: it runs in a guard, where a throw kills the actor.
 */
export function inputAllowed(scope: EditScope, id: string, column: string): boolean {
  try {
    const configs = flatConfigs(scope.rows);
    const target = configs.find((c) => c.id === id);
    if (!target?.derive || (target.fan && target.fan.length > 0)) return false;
    if (isCatalogColumn(scope)(target.column)) return false;
    const at = studyColumn(target.derive);
    if (!at || at.column === column) return false;
    if (!BAR_PRICE_COLUMNS.includes(at.column) || !BAR_PRICE_COLUMNS.includes(column)) return false;
    const home = dataParent(configs, target);
    if (!home || !BAR_PRICE_COLUMNS.includes(home.column)) return false;
    if (!isValidSpec(withStudyColumn(target.derive, column))) return false;
    const next = propagateRespec(
      configs,
      id,
      respecInput(target, column, barHome(home)),
      unitOfColumn(scope),
    );
    if (next === null || !unitsStayCoherent(scope.rows, next)) return false;
    const borrowed = target.axisGroup != null && target.axisGroup !== target.id;
    return !(borrowed && next.get(id)!.unit !== (target.unit ?? ''));
  } catch {
    return false;
  }
}

/**
 * Whether data node `id` can draw `columns` of its bar (`series.setDataColumns`).
 *
 * A seated DATA node (no `derive`, not a pair leg's group) drawing one of a
 * bar's price columns, re-pointed at one or more of them, distinct, and not
 * already exactly those. Which columns a source HAS is the host's to offer; the
 * machine knows a bar's price columns and nothing else of a series' schema.
 */
export function dataColumnsAllowed(
  scope: EditScope,
  id: string,
  columns: readonly string[],
): boolean {
  try {
    const node = flatConfigs(scope.rows).find((c) => c.id === id);
    if (!node || node.derive || node.group) return false;
    if (!BAR_PRICE_COLUMNS.includes(node.column)) return false;
    if (columns.length === 0 || new Set(columns).size !== columns.length) return false;
    if (!columns.every((c) => BAR_PRICE_COLUMNS.includes(c))) return false;
    // In the bar's own order, so `['close', 'open']` is the same as
    // `['open', 'close']` and not a change that swaps the band's edges.
    const now = node.fan && node.fan.length > 0 ? node.fan : [node.column];
    const next = barOrder(columns);
    return !(now.length === next.length && now.every((c, i) => c === next[i]));
  } catch {
    return false;
  }
}

/**
 * A config patched, kept drawable (PR #35 review): a DATA node's `fan` means
 * something only as `lines` or a `band`, so a patch to another style drops it
 * (the node keeps its first column); a `band` needs a band to draw, so a
 * one-column data node keeps its style. `parentIds` is the graph, not a
 * presentation field: a patch may not rewrite which config a study is on.
 */
function coherentPatch(c: SeriesConfig, patch: Partial<SeriesConfig>): SeriesConfig {
  // `compareFn` is set only through `series.setCompareFn` and its guard, and
  // `passThrough` only through `series.setPairOut`; a patch that names either
  // (an untyped caller) is not let around those guards.
  const { compareFn: _ignored, compareOn: _locked, passThrough: _pass, ...asked } = patch;
  return keepCompareFnCoherent(drawablePatch(c, asked));
}

function drawablePatch(c: SeriesConfig, patch: Partial<SeriesConfig>): SeriesConfig {
  const next: SeriesConfig = { ...c, ...patch, parentIds: c.parentIds };
  if (next.derive) return next;
  const fanned = !!next.fan && next.fan.length > 0;
  if (fanned && next.style !== 'lines' && next.style !== 'band') {
    const { fan: _fan, ...rest } = next;
    return rest;
  }
  if (!fanned && next.style === 'band')
    return { ...next, style: c.style === 'band' ? 'line' : c.style };
  return next;
}

/**
 * A config that has stopped being one a compare function may sit on — it
 * joined a pair as a leg, took a fan, took a band style — drops the function,
 * so a saved config never carries one {@link compareFnAllowed} refuses (PR #45
 * review). Everything else passes through unchanged.
 */
function keepCompareFnCoherent(c: SeriesConfig): SeriesConfig {
  if ((!c.compareFn && !c.compareOn) || compareFnAllowed(c)) return c;
  const { compareFn: _drop, compareOn: _dropOn, ...rest } = c;
  return rest;
}

/** Bar price columns in the bar's own order. */
const barOrder = (columns: readonly string[]): string[] =>
  [...columns].sort((a, b) => BAR_PRICE_COLUMNS.indexOf(a) - BAR_PRICE_COLUMNS.indexOf(b));

/**
 * A data node drawing `columns`: the first is its `column`, more than one its
 * `fan`. The style follows what the columns can draw — several draw as `lines`
 * unless two are a `band`; one draws as it did, or as a `line` if it was drawing
 * several. The label names the columns off the close (`Price · Open, Close`).
 */
function dataColumnsConfig(node: SeriesConfig, wanted: readonly string[]): SeriesConfig {
  const columns = barOrder(wanted);
  const many = columns.length > 1;
  // A candle draws the whole bar whatever `column` says, so drawn from one
  // other column it becomes that column's line — or the change shows nothing.
  const style: SeriesStyle = many
    ? node.style === 'band' && columns.length === 2
      ? 'band'
      : 'lines'
    : node.style === 'band' || node.style === 'lines'
      ? 'line'
      : node.style === 'candle' && columns[0] !== 'close'
        ? 'line'
        : node.style;
  const label = typeof node.label === 'string' ? node.label : '';
  const base = label.replace(BAR_SEGMENT, '');
  const named = columns.length === 1 && columns[0] === 'close';
  const { fan: _fan, ...rest } = node;
  return {
    ...rest,
    column: columns[0]!,
    ...(many ? { fan: [...columns] } : {}),
    style,
    label: named ? base : `${base} · ${columns.map(columnSegment).join(', ')}`,
  };
}

/** The column a bar data node's label is named off — its close; a study of
 *  any other of its columns names that column (`Price · High · SMA(20)`). A
 *  non-bar node's own column. */
const barHome = (node: Pick<SeriesConfig, 'column'>): string =>
  BAR_PRICE_COLUMNS.includes(node.column) ? 'close' : node.column;

/** A label with its bar-column segment (`· Low`, `· Open, Close`) removed. */
const BAR_SEGMENT = / · (Open|High|Low|Close)(, (Open|High|Low|Close))*$/;

/**
 * What a new study's label starts with: its target's label — except on a bar
 * data node, whose label names the columns IT draws: the study names the column
 * IT reads, off the close (a study added on `Price · Open, Close` reading the
 * open is `Price · Open · SMA(20)`, not `Price · Open, Close · SMA(20)`).
 */
function studyBaseLabel(target: SeriesConfig, derive: DeriveSpec): string {
  const label = typeof target.label === 'string' ? target.label : '';
  if (target.derive || !BAR_PRICE_COLUMNS.includes(target.column)) return label;
  const read = studyColumn(derive)?.column;
  const base = label.replace(BAR_SEGMENT, '');
  return read && read !== 'close' ? `${base} · ${columnSegment(read)}` : base;
}

/** The seated DATA node a study reads its raw column off — a node with no
 *  derive of its own, on the study's source. */
function dataParent(
  configs: readonly SeriesConfig[],
  study: SeriesConfig,
): SeriesConfig | undefined {
  return sourcesOf(configs, study).find((p) => !p.derive && p.source === study.source);
}

/**
 * The outputs a study can be set to run on — its PARENT's
 * ({@link studyOutputsOf}), or, with no seated parent, every output its chain's
 * multi-output source declares. Empty when it reads no multi-output source.
 */
export function studyOutputChoices(scope: EditScope, id: string): string[] {
  const configs = flatConfigs(scope.rows);
  const study = configs.find((c) => c.id === id);
  if (!study?.derive) return [];
  const pick = fanPick(study.derive);
  if (!pick) return [];
  const parent = sourcesOf(configs, study)[0];
  const offered = parent ? studyOutputsOf(parent) : [];
  return offered.length > 0 ? offered : opOutputs(pick.from.op);
}

/** The outputs a study runs on now: its fan, else the one its chain picks. */
export function studyOutputsRead(study: Pick<SeriesConfig, 'derive' | 'fan'>): string[] {
  // A DATA node's fan is columns, not outputs of a source.
  if (study.derive && study.fan && study.fan.length > 0) return [...study.fan];
  const pick = study.derive ? fanPick(study.derive) : undefined;
  return pick ? [pick.output] : [];
}

/**
 * A study re-pointed to run on `outputs` — its spec, fan, style and label;
 * `null` when the set is not one it can take.
 *
 * The identity stands, as for every retune. The spec reads the FIRST output
 * (so `column` and every one-spec reader keep working); more than one makes it
 * a fan, drawn as a band over a band's two edges and as lines otherwise. Going
 * back to one output gives back a single line — unless the study was already
 * drawing as something single-column the user chose (an area), which it keeps.
 */
function respecOutputs(
  scope: EditScope,
  study: SeriesConfig,
  outputs: readonly string[],
): SeriesConfig | null {
  if (!study.derive) return null;
  const offered = studyOutputChoices(scope, study.id);
  if (offered.length === 0 || outputs.length === 0) return null;
  if (!outputs.every((o) => offered.includes(o))) return null;
  const next = inOfferedOrder(offered, outputs);
  // A fan runs a SINGLE-output study once per output (see `canAddStudy`).
  if (next.length > 1 && opOutputs(study.derive.op).length > 1) return null;
  const derive = withFanOutput(study.derive, next[0]!);
  const fan = next.length > 1 ? next : undefined;
  const configs = flatConfigs(scope.rows);
  const parent = sourcesOf(configs, study)[0];
  // Swap the label's output segment, keeping whatever precedes it.
  const tag = ` · ${studyTag(study.derive)}`;
  const was = outputsSegment(parent, studyOutputsRead(study));
  const label = typeof study.label === 'string' ? study.label : '';
  const named = was ? ` · ${was}${tag}` : tag;
  const base = label.endsWith(named)
    ? label.slice(0, -named.length)
    : label.endsWith(tag)
      ? label.slice(0, -tag.length)
      : (study.family ?? label);
  const segment = outputsSegment(parent, next);
  const single = study.style === 'band' || study.style === 'lines' ? 'line' : study.style;
  return {
    ...study,
    derive,
    column: deriveId(derive),
    fan,
    style: fan ? (fanIsBand(fan) ? 'band' : 'lines') : opIsBand(study.derive.op) ? 'band' : single,
    label: `${base}${segment ? ` · ${segment}` : ''}${tag}`,
  };
}

/**
 * Whether a study can be set to run on `outputs` — shared by the guard and the
 * host, so a refused set renders disabled. Beyond {@link respecOutputs}'s own
 * refusals: nothing may change while the SAME set is asked for; a study with a
 * study built on it may only move between single outputs (its child reads one
 * of its lines, and a fan change would leave it reading a line no longer
 * drawn); and the result must stay coherent like any retune.
 *
 * Total: it runs in a guard.
 */
export function outputsAllowed(scope: EditScope, id: string, outputs: readonly string[]): boolean {
  try {
    const configs = flatConfigs(scope.rows);
    const study = configs.find((c) => c.id === id);
    if (!study?.derive) return false;
    const now = studyOutputsRead(study);
    const next = respecOutputs(scope, study, outputs);
    if (!next) return false;
    const want = studyOutputsRead(next);
    if (want.length === now.length && want.every((o, i) => o === now[i])) return false;
    if (hasStudyChild(configs, study) && (want.length > 1 || now.length > 1)) return false;
    const re = propagateRespec(configs, id, next, unitOfColumn(scope));
    if (re === null || !unitsStayCoherent(scope.rows, re)) return false;
    const borrowed = study.axisGroup != null && study.axisGroup !== study.id;
    return !(borrowed && re.get(id)!.unit !== (study.unit ?? ''));
  } catch {
    return false;
  }
}

// --- fn() = None: the LEG GROUP ----------------------------------------------
// With no transform a pair has no single line and therefore no single ink, so
// it stops being one config and becomes TWO — each an ordinary series with its
// own colour, axis, eye and study pipeline, tied together by `SeriesGroup`.
// Splitting and re-joining are one edit read in two directions.

/** A leg's graph input as a seated config would carry it: a raw column has no
 *  spec, a derived leg carries its own, and a PICKED leg is its source study —
 *  the config that publishes the output (a band leg splits out as the band). */
const legParts = (leg: DeriveInput): Pick<SeriesConfig, 'column' | 'derive'> => {
  if (typeof leg === 'string') return { column: leg };
  const spec = isPickedInput(leg) ? leg.from : leg;
  return { column: deriveId(spec), derive: spec };
};

/** The colour leg B takes when a pair splits — the first palette key neither
 *  leg A nor anything else in the row is already using, so two fresh lines are
 *  never the same colour. Falls back to leg A's if the palette is exhausted. */
function freeColor(
  row: readonly SeriesConfig[],
  taken: string,
  palette: readonly string[],
): string {
  const used = new Set([taken, ...row.map((c) => c.color)]);
  return palette.find((k) => !used.has(k)) ?? taken;
}

/**
 * What splitting a pair into a leg group actually does — computed once so the
 * `rows` assigner, the `cfgSeq` counter and the guard all read the same plan.
 *
 * A leg whose column is ALREADY seated in the pair's row is **adopted** rather
 * than duplicated — the recorded leg (`parentIds`) first, else the first config
 * on that column: splitting `iv63 − iv21` while `iv21` is seated in its own
 * right makes that series leg B. A column seated only on another row gets a leg
 * of its own here. Everything else is created,
 * and leg A reuses the pair's own id when it can — so the thing you were
 * looking at stays the thing you are looking at, ink, axis and pins included.
 */
interface SplitPlan {
  /** Configs to seat (ids already assigned). */
  create: SeriesConfig[];
  /** Existing configs to tag into the group, by id. */
  adopt: { id: string; group: SeriesGroup }[];
  /** Ids consumed from the counter. */
  mints: number;
}

function planSplit(
  scope: EditScope,
  pair: SeriesConfig,
  row: readonly SeriesConfig[],
  nextSeq: number,
  /** ADD path: the pair isn't seated yet, so there is no identity to strand
   *  and "both legs already drawn" is a fine outcome — it just groups them. */
  adding = false,
): SplitPlan | null {
  const spec = pair.derive;
  if (!spec || !isPairOp(spec.op)) return null;
  const parts = readPairParts(spec);
  const inputs = spec.inputs ?? [];
  if (!parts || inputs.length !== 2) return null;
  // A study built ON the spread has nowhere to point once the spread stops
  // being a single line, so splitting would strand it — configured, computing a
  // column nothing folds. Refuse rather than delete the user's work silently
  // (PR #144 review, MEDIUM).
  if (derivedClosure(flatConfigs(scope.rows), pair.id).size > 1) return null;
  const legCols = inputs.map((i) => legParts(i).column);
  // Two legs computing the same thing is a constant, not a pair — and would be
  // one config either way. (`canAddPair` refuses to build one; a persisted
  // preset could still carry it.)
  if (legCols[0] === legCols[1]) return null;

  const configs = flatConfigs(scope.rows);
  const unitOf = unitOfColumn(scope);
  const plan: SplitPlan = { create: [], adopt: [], mints: 0 };
  let seq = nextSeq;
  let pairIdFree = true;
  let refuse = false;

  inputs.forEach((input, i) => {
    const side: 'A' | 'B' = i === 0 ? 'A' : 'B';
    const { column, derive } = legParts(input);
    // Adoption looks only in the pair's OWN row: a group whose legs sit in two
    // rows has no single Pair node to render (the panel is per-row), so it
    // would draw as two one-legged pairs. The RECORDED leg first: with a metric
    // seated twice in one row, a compare added from the second copy must adopt
    // the second copy, not whichever the column finds first (PR #16 review).
    const byId = pair.parentIds?.[i];
    const seated =
      (byId != null ? row.find((c) => c.id === byId && c.column === column) : undefined) ??
      row.find((c) => c.id !== pair.id && c.column === column);
    if (seated) {
      // …and never STEAL a leg from another pair. Two pairs sharing a leg
      // column would leave the first group with one member, which nothing can
      // re-join and nothing can un-group (PR #144 review, HIGH).
      if (seated.group) refuse = true;
      else plan.adopt.push({ id: seated.id, group: { id: pair.id, side } });
      return;
    }
    // The column may be seated on ANOTHER row already, and a leg is created
    // here regardless: two configs on one column is legal now that the walks
    // resolve by recorded parent. This refusal is what made an unjoined
    // compare from Bottom silently do nothing when its metric lived on Top
    // (Peter, 2026-09-28: "why can't I add this compare?").
    const id = pairIdFree ? ((pairIdFree = false), pair.id) : mintId(seq++);
    if (id !== pair.id) plan.mints += 1;
    const unit = derive ? specUnit(derive, unitOf) : unitOf(column);
    // A spread arrives UNLINKED because it oscillates; its LEGS do not — they
    // are the raw metrics, and the whole point of drawing both is comparing
    // them, which needs ONE scale. So a created leg is placed like any new
    // metric (`axisForAdd`), and only falls back to its own axis when no side
    // can take its unit. Inheriting the pair's own axis put the two legs of an
    // AAPL/MSFT price compare on two separately-fitted axes — two lines you
    // cannot read against each other, which is the one thing they are for.
    const side2 = axisForAdd(members(row), unit, pair.axis);
    plan.create.push({
      ...pair,
      id,
      column,
      derive,
      axis: side2 ?? pair.axis,
      axisGroup: side2 == null ? id : undefined,
      color: id === pair.id ? pair.color : freeColor(row, pair.color, scope.palette ?? []),
      label: partLabel(scope, parts[i]!),
      unit,
      value: null,
      group: { id: pair.id, side },
      // A leg is not a child of the pair's parents: they were the pair's
      // inputs, and a leg's own inputs (if it is derived) are its spec's.
      parentIds: undefined,
    });
  });
  // Both legs adopted ⇒ the pair's own config has nothing left to be, and
  // dropping it would take its identity with it. Refuse: there is nothing to
  // split that isn't already drawn.
  return refuse || (!adding && plan.create.length === 0) ? null : plan;
}

/** A pointer (selection / expansion) after a re-join: a config the merge
 *  ABSORBS is gone, so anything aimed at it must land on the pair it became
 *  rather than dangle. */
/** Every config a `group.remove` takes: both legs and everything layered on
 *  them — the same cascade a single remove does, run over the pair. */
function groupDoomed(rows: readonly RowState[], groupId: string): Set<string> {
  const all = flatConfigs(rows);
  const doomed = new Set<string>();
  for (const m of groupMembers(all, groupId))
    for (const id of derivedClosure(all, m.id)) doomed.add(id);
  return doomed;
}

/** What `row.remove` takes: the row's configs, each with the same cascade a
 *  single `series.remove` runs (`derivedClosure`), wherever the cascade lands.
 *  So removing a row and removing its series one by one agree: a study of a
 *  STUDY on the row goes with it on any row, and a study of a raw metric (an
 *  RSI of the price on its own row) outlives it, because it reads the data,
 *  not the config. */
function rowDoomed(rows: readonly RowState[], rowId: string): Set<string> {
  const all = flatConfigs(rows);
  const doomed = new Set<string>();
  for (const c of rows.find((r) => r.id === rowId)?.configs ?? [])
    for (const id of derivedClosure(all, c.id)) doomed.add(id);
  return doomed;
}

export const groupMembers = (configs: readonly SeriesConfig[], groupId: string): SeriesConfig[] =>
  configs
    .filter((c) => c.group?.id === groupId)
    .sort((a, b) => (a.group!.side === b.group!.side ? 0 : a.group!.side === 'A' ? -1 : 1));

/**
 * Re-join a leg group into one pair — fn() leaving `None`.
 *
 * Each leg contributes the output of its own PIPELINE, not its metric: a study
 * seated on a leg while the pair was split folds INTO the join, which is what
 * "each part is a pipeline, the combined parts are then a final pipeline" means.
 * Those study configs are absorbed (they become nested spec, exactly as a
 * per-leg study from the picker always has been) — the computation is preserved
 * exactly; what it loses is the study's own row and ink.
 *
 * The joined pair keeps **leg A's identity**, so a split/join round-trip returns
 * the ink and axis you started with.
 */

/**
 * Whether a side's SHARED axis would be left holding two different units — the
 * axis policy, re-checked after an edit that moves units.
 *
 * A lens change is the first edit that can do this: `diff` of two `%` legs
 * reads `%`, its ratio reads unitless, and a study of that spread inherits
 * whatever it now is. Only a side we would BREAK counts — a side already
 * holding mixed units (an old preset, say) is not made worse by this edit, and
 * refusing there would strand the user with no way to change the lens at all.
 */
function unitsStayCoherent(rows: readonly RowState[], next: Map<string, Respec>): boolean {
  const unitsOn = (configs: readonly SeriesConfig[], side: SeriesAxis, after: boolean) =>
    new Set(
      configs
        .filter((c) => !c.axisGroup && c.axis === side)
        .map((c) => (after ? (next.get(c.id)?.unit ?? c.unit ?? '') : (c.unit ?? ''))),
    );
  for (const row of rows) {
    for (const side of ['L', 'R'] as const) {
      if (unitsOn(row.configs, side, true).size > 1 && unitsOn(row.configs, side, false).size <= 1)
        return false;
    }
  }
  return true;
}

/** Re-spec a study to a new period **in place**. The period is baked into the
 *  spec, so the COLUMN moves — the identity stands still, which is what keeps
 *  the user's colour, axis, pins, selection and expansion across the edit. */
function respecParam(study: SeriesConfig, name: string, value: number): SeriesConfig {
  const prev = study.derive!;
  const derive: DeriveSpec = { ...prev, params: { ...prev.params, [name]: value } };
  // Swap only the study's OWN trailing ` · OP(params)` on its current label, so a
  // nested study keeps its parent's segment (which `studyConfig` folded into
  // `target.label`) rather than collapsing to the root identity.
  //
  // BOTH halves go through `studyTag`, which is what `studyConfig` wrote the
  // label with. Built by hand off `params.period` the suffix read
  // `BOLLINGER(20)` where the label says `BOLLINGER(20, 2)` — so it matched
  // nothing, `base` fell back to the root identity, and a param edit both
  // dropped `stdDev` and collapsed the parent's pipeline segment. The existing
  // nested-label test never caught it because every op it uses has one param.
  const suffix = ` · ${studyTag(prev)}`;
  const base = study.label.endsWith(suffix)
    ? study.label.slice(0, -suffix.length)
    : (study.family ?? study.label);
  return {
    ...study,
    column: deriveId(derive),
    derive,
    label: `${base} · ${studyTag(derive)}`,
  };
}

/** Re-spec a study to read another output of its source, **in place** — the
 *  identity stands, like {@link respecParam}. The label's output segment is
 *  swapped (`… · Line · SMA(10)` → `… · Hist · SMA(10)`); a study saved before
 *  its label named one gains it. */
function respecOutput(study: SeriesConfig, output: string): SeriesConfig {
  const prev = study.derive!;
  const pick = studyPick(prev)!;
  const derive = withStudyOutput(prev, output);
  const tag = ` · ${studyTag(prev)}`;
  const named = ` · ${pick.output}${tag}`;
  // `label` is untyped persisted state; a missing one must not throw here.
  const label = typeof study.label === 'string' ? study.label : '';
  const base = label.endsWith(named)
    ? label.slice(0, -named.length)
    : label.endsWith(tag)
      ? label.slice(0, -tag.length)
      : (study.family ?? label);
  return { ...study, column: deriveId(derive), derive, label: `${base} · ${output}${tag}` };
}

/** Re-spec a study to read another column of its source, **in place** — the
 *  identity stands, like {@link respecParam}. Off its data node's own column
 *  the label names the column it reads (`Price · High · BOLLINGER(20, 2)`);
 *  back on it, the segment goes. */
function respecInput(study: SeriesConfig, column: string, home: string): SeriesConfig {
  const prev = study.derive!;
  const was = studyColumn(prev)!.column;
  const derive = withStudyColumn(prev, column);
  const tag = ` · ${studyTag(prev)}`;
  const named = ` · ${columnSegment(was)}${tag}`;
  // `label` is untyped persisted state; a missing one must not throw here.
  const label = typeof study.label === 'string' ? study.label : '';
  const base =
    was !== home && label.endsWith(named)
      ? label.slice(0, -named.length)
      : label.endsWith(tag)
        ? label.slice(0, -tag.length)
        : (study.family ?? label);
  const segment = column === home ? '' : ` · ${columnSegment(column)}`;
  return { ...study, column: deriveId(derive), derive, label: `${base}${segment}${tag}` };
}

/** `high` → `High`: a raw column as a label segment says it. */
const columnSegment = (column: string): string => column.charAt(0).toUpperCase() + column.slice(1);

/**
 * **Edit propagation** — re-spec `rootId` and carry everything built on it.
 *
 * A dependent names its source by column (a raw string, or a nested copy of the
 * source's spec — composition nests). Re-speccing the source moves that column,
 * so before stable identity the only honest option was to *cascade the
 * dependents away*: change an SMA's period and the EMA laid on it silently
 * vanished, as did any spread using it as a leg. Now the whole subtree can be
 * rewritten in place, which is what the control tree looks like it does and
 * what a pair's leg edits will need (Tidal's pairs plan).
 *
 * Returns the new `{derive, column, label}` per changed config — the root
 * included — or **null if the result would be incoherent**: two configs on one
 * column (the one-column-one-config invariant every dependency walk relies on),
 * a spec the registry rejects, or a rewrite that didn't settle. Guards call this
 * and refuse; the action applies exactly what the guard proved.
 *
 * **A dependent's LABEL is not rewritten** — only the root's own is (it knows
 * its own edit). A label is composed once at creation from its source's label
 * (`studyConfig`, `PAIR_LABEL`), and patching that text back out is not
 * recoverable: a source's label is routinely a substring of a sibling's, so the
 * swap lands on the wrong segment — a spread reading `A · SMA(20) / A · SMA(50)`
 * with its own legs' chips saying otherwise, and with a compare-bound leg the
 * text moved on the leg that did NOT change (PR #140 review, HIGH). So a
 * dependent's label can go stale after an edit, which is honest about what a
 * label currently is: a snapshot. Rebuilding one from its spec is `TDL-LINEAGE`,
 * and the Pair node needs it anyway (a pair's label composes from its legs).
 */
type Respec = { derive: DeriveSpec; column: string; unit: string; label?: string };

function propagateRespec(
  configs: readonly SeriesConfig[],
  rootId: string,
  root: Pick<SeriesConfig, 'derive' | 'label'>,
  unitOf: (column: string) => string,
): Map<string, Respec> | null {
  const rootCfg = configs.find((c) => c.id === rootId);
  if (!rootCfg?.derive || !root.derive) return null;
  if (!isValidSpec(root.derive)) return null;
  const next = new Map<string, Respec>([
    [
      rootId,
      {
        derive: root.derive,
        column: deriveId(root.derive),
        unit: specUnit(root.derive, unitOf),
        label: root.label,
      },
    ],
  ]);
  // Fixpoint: each pass re-points every config at whatever has moved so far. A
  // config can depend on more than one changed source (a pair whose legs both
  // moved), so this can't be a single walk. It settles because a substitution
  // replaces a name with a dependent's CURRENT spec — which may itself still be
  // intermediate, but each pass heals one more level and no name comes back
  // once every level has.
  let settled = false;
  // `substituteInput` walks persisted spec shapes, and a pathological one
  // (`inputs: [null]`, the case `applyDerivedReport` already belts) throws. This
  // runs inside a GUARD, where a throw kills the actor — so it is total, like
  // every other naming call on this path (PR #130 review).
  try {
    for (let pass = 0; pass <= configs.length && !settled; pass++) {
      settled = true;
      for (const c of configs) {
        if (!c.derive) continue;
        const before = next.get(c.id)?.derive ?? c.derive;
        let spec = before;
        for (const dep of configs) {
          const moved = dep.id === c.id ? undefined : next.get(dep.id);
          if (!moved || moved.column === dep.column) continue;
          // Only a config BUILT ON `dep` follows its retune. The substitution
          // itself is by column, and with a metric seated twice the other copy's
          // studies read that same column: without this, retuning one SMA
          // re-pointed the OTHER copy's children at it, silently changing what a
          // line the user never touched computes.
          if (!readsFrom(configs, c, dep)) continue;
          // A FANNED source publishes one column per line, and a dependent
          // may read any of them: re-point each at the same line of the
          // retuned chain. Its fan itself does not move with a retune.
          if (dep.fan && dep.fan.length > 0 && dep.derive) {
            for (const o of dep.fan)
              spec = substituteInput(
                spec,
                deriveId(withFanOutput(dep.derive, o)),
                withFanOutput(moved.derive, o),
              );
          } else spec = substituteInput(spec, dep.column, moved.derive);
        }
        if (spec === before) continue;
        if (!isValidSpec(spec)) return null;
        // The UNIT travels with the spec: a lens change can turn a `%` spread
        // unitless, and a study of that spread reads in whatever its source
        // now does. Recomputed structurally (`specUnit`), never inherited from
        // the stale config, so it is right at any depth.
        next.set(c.id, { derive: spec, column: deriveId(spec), unit: specUnit(spec, unitOf) });
        settled = false;
      }
    }
  } catch {
    return null;
  }
  // Out of passes with rewrites still landing: the result would be a graph part
  // way through an edit. Refuse rather than apply it.
  if (!settled) return null;
  // There used to be a check here that every column on the chart is unique
  // after the edit — "one column, one config". It encoded the model this
  // function no longer has, and it was wrong in the worst way: `canAdd` has
  // allowed a metric to be seated twice for a while, and the moment one was,
  // this refused EVERY retune on the chart, silently, including of studies with
  // nothing to do with the duplicate (verified against the released machine,
  // 2026-09-28). Two configs may share a column now; they are told apart by id
  // and by recorded parent (`sourcesOf`), and the substitution above only
  // follows a config's own children.
  return next;
}

/**
 * Run a re-spec and write it into the rows — the one apply path, shared by
 * every edit that rewrites a spec in place (a study's period, a pair's lens).
 *
 * Returns the rows UNCHANGED when the propagation refuses, so an action can
 * never half-apply what its guard proved coherent. Only the fields the edit
 * actually moves are written: nothing here touches `axis`/`axisGroup`/colour, and
 * an absent label is not spread (only the root carries one — see
 * {@link propagateRespec} — and `label: undefined` would blank a chip).
 */
function applyRespec(
  context: TerminalContext,
  rootId: string,
  root: Pick<SeriesConfig, 'derive' | 'label'>,
): RowState[] {
  const rows = context.rows;
  const next = propagateRespec(flatConfigs(rows), rootId, root, unitOfColumn(context));
  if (!next) return rows;
  return rows.map((r) => ({
    ...r,
    configs: r.configs.map((c) => {
      const re = next.get(c.id);
      return re
        ? {
            ...c,
            derive: re.derive,
            column: re.column,
            unit: re.unit,
            ...(re.label ? { label: re.label } : {}),
          }
        : c;
    }),
  }));
}

/** The SHARED-axis members of a row — the unit gate's input. An unlinked
 *  (non-shared) config scales on its own axis and binds no side, so it is
 *  invisible to axis compatibility (it still costs gutter width, which is the
 *  panel's pressure to re-link, not a hard gate). */
const members = (configs: readonly SeriesConfig[]): AxisMember[] =>
  configs.filter((c) => !c.axisGroup).map((c) => ({ unit: c.unit ?? '', axis: c.axis }));

/**
 * Whether `id` can move onto the axis keyed by `axisGroup` (undefined = the
 * side's shared axis) — the panel's drag, gated exactly like every other
 * membership change.
 *
 * A destination that already carries series must read in the SAME unit: an
 * axis is one scale, and two units on one scale is the thing the whole axis
 * policy exists to prevent. An EMPTY destination (or one holding only the
 * mover) is always fine — that is just the mover keeping its own scale.
 */
export function axisMoveAllowed(
  configs: readonly SeriesConfig[],
  id: string,
  axisGroup?: string,
): boolean {
  const c = configs.find((x) => x.id === id);
  if (!c) return false;
  if ((c.axisGroup ?? undefined) === (axisGroup ?? undefined)) return false; // already there
  // The destination is drawn from the MOVER'S SIDE only. An axis id is
  // side-qualified (`row:side` / `row:side:group`), so the same key on the other
  // side is a different axis and none of its members belong to this decision.
  // Testing them was worse than redundant for the SHARED destination, where the
  // key is `undefined`: both sides' shared members carry it, so one series on
  // the far side refused every drop onto this side's shared axis — while the
  // chain toggle allowed the identical move (PR #149 review, MEDIUM).
  const into = configs.filter(
    (x) => x.id !== id && x.axis === c.axis && (x.axisGroup ?? undefined) === axisGroup,
  );
  const unit = c.unit ?? '';
  return into.every((x) => (x.unit ?? '') === unit);
}

/**
 * Whether the panel's chain toggle can act on `id` — shared by the guard and the
 * host (the panel renders a refused toggle disabled). The semantics follow the
 * icon exactly:
 *
 * - **On the side's shared axis** (LINKED, with or without company): unlink to
 *   an own axis — **always allowed**. Alone on the shared axis this is a
 *   visual no-op, but it is not a semantic one: an own axis binds no unit, so
 *   it can always ⇄ to the other side, and a later same-unit arrival joins the
 *   *shared* axis rather than silently merging with it. Refusing it here
 *   stranded a lone member whose far side was occupied — both controls
 *   disabled, no way out but delete-and-re-add (PR #136 review, HIGH).
 * - **On an own axis** (BLINK): JOIN — allowed only when a same-unit companion
 *   exists on the side, and no different-unit series holds the side's shared
 *   axis (the axis policy, applied at link time). Joining needs something to
 *   join, so a lone series can never bind a FREE side by toggling and a spread
 *   can't accidentally claim a side's unit.
 */
export function linkToggleAllowed(configs: readonly SeriesConfig[], id: string): boolean {
  const c = configs.find((x) => x.id === id);
  if (!c) return false;
  if (!c.axisGroup) return true; // LINKED → unlink, company or not
  const side = configs.filter((x) => x.id !== id && x.axis === c.axis);
  const unit = c.unit ?? '';
  const shared = side.filter((x) => !x.axisGroup);
  if (shared.some((x) => (x.unit ?? '') !== unit)) return false; // side bound elsewhere
  return side.some((x) => (x.unit ?? '') === unit); // something to join
}

/**
 * Point axis id `to` at whatever `from` held, and vacate `from`. With no
 * `from`, the destination is a **newly formed** axis and must start clean.
 *
 * The invariant every axis operation preserves: **an id's range entry
 * describes the axis occupying that id now, or there is no entry.** Entries
 * are otherwise never pruned (a stale id is inert), but membership and side
 * changes make stale ids live again — so an arriving axis with no pin must
 * CLEAR its destination rather than inherit whatever scale used to sit there
 * (PR #133/#135 reviews).
 */
function moveRange(
  ranges: Record<string, AxisRange>,
  to: string,
  from?: string,
): Record<string, AxisRange> {
  const next = { ...ranges };
  const entry = from ? next[from] : undefined;
  if (from) delete next[from];
  if (entry) next[to] = entry;
  else delete next[to];
  return next;
}

/** The configs sharing ONE axis with `id`: just itself when it is unlinked,
 *  else every shared-axis config on its side. The unit of travel for a
 *  side swap — an axis moves as a scale, not as loose series. */
function axisMembers(configs: readonly SeriesConfig[], id: string): SeriesConfig[] {
  const c = configs.find((x) => x.id === id);
  if (!c) return [];
  return c.axisGroup
    ? configs.filter((x) => x.axisGroup === c.axisGroup && x.axis === c.axis)
    : configs.filter((x) => !x.axisGroup && x.axis === c.axis);
}

/**
 * Whether the panel's ⇄ can move `id`'s axis to the other side — shared by the
 * guard and the host (a refused swap renders disabled).
 *
 * An UNLINKED axis may always swap: it binds no unit, so it just changes which
 * gutter it occupies. A SHARED axis may swap only when the other side has **no
 * shared axis** — otherwise the move would silently merge two scales (possibly
 * of different units) into one, which is a link operation, and linking has its
 * own control. Own axes already on the far side never block: they are separate
 * gutters.
 */
export function swapAllowed(configs: readonly SeriesConfig[], id: string): boolean {
  const c = configs.find((x) => x.id === id);
  if (!c) return false;
  if (c.axisGroup) return true;
  const other: SeriesAxis = c.axis === 'R' ? 'L' : 'R';
  return !configs.some((x) => !x.axisGroup && x.axis === other);
}

/** Apply the chain toggle to a row's configs (see {@link linkToggleAllowed} —
 *  the guard has already vetted it). */
function toggleLink(configs: readonly SeriesConfig[], id: string): SeriesConfig[] {
  const c = configs.find((x) => x.id === id);
  if (!c) return [...configs];
  // UNLINK — the LINKED icon always means "leave the shared scale".
  if (!c.axisGroup) return configs.map((x) => (x.id === id ? { ...x, axisGroup: id } : x));
  // JOIN. With a shared scale present, the clicked series joins it alone
  // (other own axes were unlinked deliberately — they stay). With none, every
  // same-unit lone axis on the side merges into one (the sketch's
  // two-lone-axes state: clicking a broken chain re-joins them).
  const side = configs.filter((x) => x.id !== id && x.axis === c.axis);
  const unit = c.unit ?? '';
  if (side.some((x) => !x.axisGroup))
    return configs.map((x) => (x.id === id ? { ...x, axisGroup: undefined } : x));
  return configs.map((x) =>
    x.axis === c.axis && (x.unit ?? '') === unit && (x.id === id || x.axisGroup)
      ? { ...x, axisGroup: undefined }
      : x,
  );
}

/**
 * Value-free projection of the rows for deep comparison (live `value` excluded —
 * it's data, so a ticking quote must not make an applied preset read "custom").
 *
 * **The config `id` is excluded on purpose**, even though it is now persisted:
 * a preset is a *look*, and identity is per-instance bookkeeping. `column`
 * carries everything the id used to contribute here (it is the computation),
 * so this comparison means exactly what it meant before the identity split —
 * whereas folding in a minted counter would make a hand-rebuilt copy of a saved
 * preset read as "custom" purely because its configs were minted later.
 */
/**
 * Whether a seated config is a plain metric that could be paired against the
 * comparison — the bulk gesture's target test. Mirrors the panel's per-row
 * `canCompare` MINUS the "is there a comparison at all" check, which is
 * workspace state the terminal cannot see: the caller offers the action only
 * when a comparison is named.
 *
 * Excluded: a hidden series (the gesture says *visible*), a leg already in a
 * group, a spread, and anything already reading the comparison — each of those
 * states its symbols already.
 */
function comparableMetric(c: SeriesConfig): boolean {
  if (!c.visible || c.group) return false;
  if (c.derive ? hasPairOp(c.derive) || usesCompare(c.derive) : false) return false;
  // A multi-output study cannot be a leg (see `canAddPair`), so "Pair all
  // visible" must not try — it would raise an `addPair` the guard then refuses,
  // which reads as the button silently skipping things.
  if (c.derive && opIsMulti(c.derive.op)) return false;
  if (c.fan && c.fan.length > 0) return false; // a fan is several lines too
  return !c.column.startsWith(COMPARE_PREFIX);
}

/**
 * Whether a seated config can carry a compare function
 * ({@link SeriesConfig.compareFn}).
 *
 * Only the ROOT of a chain — a metric, raw or a derived catalog metric, never
 * a study: the function sits straight after the metric and every study on it
 * runs on the joined line, so a study carrying its own would be a second join
 * inside the first. And only something that has one reading per symbol:
 * refused for anything that already states its own symbols (a leg of a leg
 * group, a spread, anything reading the comparison) and for anything that
 * draws several lines (a band, a multi-output metric, a fan), which has no
 * single line to divide by another.
 */
export function compareFnAllowed(c: SeriesConfig): boolean {
  if (c.group) return false;
  if (c.column.startsWith(COMPARE_PREFIX)) return false;
  if (c.style === 'band' || c.style === 'lines') return false;
  if (c.fan && c.fan.length > 0) return false;
  if (c.derive) {
    if (isStudyOp(c.derive.op)) return false;
    if (hasPairOp(c.derive) || usesCompare(c.derive)) return false;
    if (opIsMulti(c.derive.op) || opIsBand(c.derive.op)) return false;
  }
  return true;
}

export function canonRows(rows: readonly RowState[]): string {
  return JSON.stringify(
    rows.map((r) => {
      // Axis membership is preset identity — but `axisGroup` is a MINTED config
      // id, and hashing it would make a hand-rebuilt copy of a saved preset read
      // as "custom" purely because its configs were minted later: exactly the
      // trap the `id` exclusion above exists to avoid. So hash the SHAPE. Each
      // distinct non-shared axis becomes its position in the row, and the shared
      // axis stays `null`, so "these two share a scale, that one is alone"
      // compares equal across mints (PR #149 review, LOW).
      // Both keys below are MINTED ids, so both get slotted, not hashed.
      const slotter = () => {
        const keys: string[] = [];
        return (g?: string): number | null => {
          if (!g) return null;
          const i = keys.indexOf(g);
          return i >= 0 ? i : keys.push(g) - 1;
        };
      };
      const axisSlot = slotter();
      const groupSlot = slotter();
      return [
        r.id,
        r.configs.map((c) => [
          c.column,
          c.label,
          c.color,
          c.axis,
          axisSlot(c.axisGroup),
          c.style,
          c.window ?? null,
          c.candleVariant ?? null,
          c.candleColorBy ?? null,
          c.visible,
          c.source ?? null,
          c.unit ?? null,
          c.lineWidth ?? null,
          c.colorMode ?? null,
          c.riseColor ?? null,
          c.fallColor ?? null,
          // A leg group is composition, not decoration: two legs with no join are
          // a different preset from the same two joined, or from two unrelated
          // metrics that happen to be seated together.
          c.group ? [groupSlot(c.group.id), c.group.side, c.group.hidden ?? false] : null,
          c.lineDash ?? null,
          c.opacity ?? null,
          c.bandMiddle ?? null,
          // Identity only where it draws something different: `true` is the
          // default, and `false` on a study with no bars changes nothing.
          c.outputBars === false && offersOutputBars(c) ? false : null,
          // Per-output ink, key-sorted so two equal maps written in different
          // orders hash alike. A fan is composition: which lines a study draws.
          c.outputStyles
            ? Object.keys(c.outputStyles)
                .sort()
                .map((k) => [k, c.outputStyles![k]])
            : null,
          c.fan ?? null,
          // How the metric reads under a comparison, appended only when any of
          // it is set, so a config without it hashes exactly as it did before
          // these fields existed and a saved preset still matches: one joined
          // line or two (`compareFn`) and how its compared line draws
          // (`compareStyle`). Each takes its slot, an absent one a `null`, and
          // the tail is cut after the last one present.
          ...trimNulls([
            c.compareFn || null,
            styleEntries(c.compareStyle),
            c.passThrough === true ? 'pass' : null,
          ]),
        ]),
      ];
    }),
  );
}

/** A style's set fields as key-sorted pairs, or `null` when none is set: a
 *  field cleared to `undefined` hashes as absent, as it reads after a JSON
 *  round-trip (PR #53 review). */
const styleEntries = (st: object | undefined): [string, unknown][] | null => {
  const set = Object.entries(st ?? {})
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return set.length > 0 ? set : null;
};

/** `xs` without its trailing `null`s. */
const trimNulls = (xs: readonly unknown[]): unknown[] => {
  let n = xs.length;
  while (n > 0 && xs[n - 1] === null) n--;
  return xs.slice(0, n);
};

/** The active slot: first saved preset whose rows deep-equal the live rows, else
 *  null (custom). The single derivation behind the filled circle + the seed. */
export function activeSlot(
  presets: readonly (TerminalPreset | null)[],
  rows: readonly RowState[],
  sourceLocks: SourceLocks = {},
): number | null {
  const live = canonRows(rows) + canonLocks(sourceLocks);
  const i = presets.findIndex(
    (p) => p != null && canonRows(p.rows) + canonLocks(validLocks(p.sourceLocks)) === live,
  );
  return i === -1 ? null : i;
}

/** Source locks as a key, in source order; empty for none, so a preset with no
 *  locks matches exactly as it did before locks existed. */
const canonLocks = (locks: SourceLocks): string => {
  const keys = Object.keys(locks).sort();
  return keys.length ? JSON.stringify(keys.map((k) => [k, locks[k]])) : '';
};

/** A stored preset's locks, keeping only entries the lock guard would take. */
export function validLocks(raw: unknown): SourceLocks {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw as Record<string, unknown>).filter(
      (e): e is [string, string] =>
        e[0] !== '' && typeof e[1] === 'string' && isPinnableSymbol(e[1]),
    ),
  );
}

const cloneRows = (rows: readonly RowState[]): RowState[] =>
  rows.map((r) => ({
    ...r,
    configs: r.configs.map((c) => ({ ...withoutLineLock(c), value: null })),
  }));

/**
 * A config without the per-line compare fields an older build saved: a lock
 * on the line (`compareOn`, now the source's and stamped by the host) and a
 * hand wiring (`compareWith`, removed). Applied to every row the machine takes
 * in — seeded or from a preset — so a stale one cannot draw a lock the
 * source does not have.
 */
function withoutLineLock(c: SeriesConfig): SeriesConfig {
  const {
    compareOn: _lock,
    compareWith: _wire,
    ...rest
  } = c as SeriesConfig & {
    compareWith?: unknown;
  };
  return keepPassCoherent(rest);
}

/** `passThrough` only as `true`, and only on a compare: anything else a
 *  stored or patched config carries is dropped (PR #57 review). */
function keepPassCoherent(c: SeriesConfig): SeriesConfig {
  if (!('passThrough' in c)) return c;
  if (c.passThrough === true && c.derive && isPairOp(c.derive.op)) return c;
  const { passThrough: _drop, ...rest } = c;
  return rest;
}

/** A compare's input named for a label: a seated line's own label when one
 *  computes it, else its column's name. The fallback when `pairLabel` cannot
 *  read the compare as two parts (a compare of a compare). */
function inputLabel(scope: EditScope, input: DeriveInput): string {
  const column =
    typeof input === 'string'
      ? input
      : isPickedInput(input)
        ? `${deriveId(input.from)}#${input.output}`
        : deriveId(input);
  return (
    flatConfigs(scope.rows).find((c) => c.column === column)?.label ?? columnLabel(scope, column)
  );
}

// --- the machine -------------------------------------------------------------

export const terminalMachine = setup({
  types: {
    context: {} as TerminalContext,
    events: {} as TerminalEvent,
    input: {} as TerminalInput,
  },
  guards: {
    // A series may be added only if its unit fits a free or matching axis in its
    // target row (the two-axis policy). That is now the ONLY gate.
    //
    // **The add-once rule was dropped on 2026-08-25** (Peter). It refused a second
    // config reading a column already on the chart, reasoning that "two configs
    // reading one column are the same line twice" — true while a seated series had
    // nothing you could change about it. It no longer is: a series carries editable
    // params (the censor) and an appendable study chain, so a second copy of ATM
    // Vol 21D is the *starting point* for the comparison you actually want —
    // censored against uncensored, raw against its own moving average. The rule was
    // forbidding the reason to do it.
    //
    // Nothing downstream assumed uniqueness: a config's `id` is minted and opaque,
    // and the render, axis policy and study chain all key on it rather than on the
    // column (`entryColumn` exists precisely because a seated config's id does not
    // say what it reads).
    canAdd: ({ context, event }) => {
      if (event.type !== 'series.add') return false;
      const entry = context.catalog.find((e) => e.id === event.catalogId);
      if (!entry) return false;
      // A row's own `[+] Metric` targets that row (`rowId`); the bare add routes
      // by source (its row, else an empty row, else the last).
      const row = event.rowId
        ? context.rows.find((r) => r.id === event.rowId)
        : rowForSource(context.rows, entry.source);
      return !!row && canAddUnit(members(row.configs), entry.unit);
    },
    // Row cap (the control-panel spec: 1–3). The UI also gates on "current bottom has
    // content"; this is the hard invariant.
    canAddRow: ({ context }) => context.rows.length < MAX_ROWS,
    // A study may be added if its target exists and can take it. The same spec
    // may already be on the chart — on another copy of the metric, or on this
    // one (see the end of the guard).
    canAddStudy: ({ context, event }) => {
      if (event.type !== 'series.addStudy') return false;
      const target = flatConfigs(context.rows).find((c) => c.id === event.targetId);
      if (!target) return false;
      // The op's bar columns must exist on the target's SOURCE. An ATR on a vol
      // series names `high`/`low`/`close` that the series does not carry: the
      // spec is well-formed, the engine rejects it at compile, the fold skips
      // it, and the config sits in the panel computing silence. The menu hides
      // such ops (`studyOfferable`), but the picker stays open across picks and
      // a preset can replay an add, so the machine is where the refusal has to
      // live — the same move `b544480` made for multi-output targets.
      if (!studyOfferable(target.source, event.op)) return false;
      // A MULTI-OUTPUT target is fine: `studySpec` reads ONE of its outputs,
      // picked by name (its primary), so the study has a column to read and the
      // label says which. This used to refuse a MACD, because a bare nested
      // multi-output spec read "output 0" — and let a band through, where the
      // same rule silently smoothed a Donchian's top edge (TDL-STUDYCHAIN).
      // A study takes at most ONE study of its own: a metric may carry several
      // study CHAINS, but a chain never branches (Peter, 2026-09-12). The panel
      // reads a chain top-down as a pipeline, and a branch has no reading in
      // that grammar — two studies of one study are two pipelines claiming the
      // same middle. Adding from the metric starts a new chain instead, which is
      // what the metric's own study button does.
      if (target.derive && hasStudyChild(flatConfigs(context.rows), target)) return false;
      // Gate BEFORE naming: `deriveId` throws on a spec the registry rejects
      // (out-of-range period, malformed nested input), and a guard that throws
      // errors the whole actor (PR #130 review, HIGH). The machine is
      // host-driven — this guard IS the validation.
      // A requested output set must be one the target offers, and a FAN —
      // more than one — runs a single-output study once per output: fanning a
      // multi-output study (a MACD of each band edge) would draw a grid of
      // lines nothing can key, so it is refused rather than guessed at.
      const outputs = chosenOutputs(target, event.outputs);
      const offered = studyOutputsOf(target);
      if (offered.length > 0 && event.outputs && event.outputs.length > 0) {
        if (!event.outputs.every((o) => offered.includes(o))) return false;
      }
      if (outputs.length > 1 && opOutputs(event.op).length > 1) return false;
      const spec = studySpec(target, event.op, event.period, outputs[0]);
      // The same study may sit on two configs — an SMA on the price in each of
      // two rows, each copy then growing its own chain. That was refused
      // because every walk resolved by column and could not tell the two
      // apart; they resolve by recorded parent now (`sourcesOf`), so it is the
      // user's to decide whether two of something makes sense (Peter,
      // 2026-09-28: "It's up to them to make it make sense, not us").
      return isValidSpec(spec);
    },
    // A pair may be added if both legs exist and differ. Legs of two data
    // sources meet on A's: B's columns are read under a source prefix, which
    // the fold joins onto A's rows. The spread arrives UNLINKED (its own axis), so there is
    // no unit gate — only a target row must exist. The same spec may already be
    // on the chart (`TDL-CMPDUP`).
    canAddPair: ({ context, event }) => {
      if (event.type !== 'series.addPair') return false;
      const a = resolveLeg(context, event.a.metricId);
      const b = resolveLeg(context, event.b.metricId);
      if (!a || !b) return false;
      // Two sources meet in one compare, folded on A's (B's columns joined
      // onto A's rows), when both are named sources a column prefix can carry.
      // Not unjoined: two lines of two sources are each their own source's.
      if (
        a.source !== b.source &&
        (event.op === 'none' || !isSourceKey(a.source) || !isSourceKey(b.source))
      )
        return false;
      // A pinned leg names a symbol a column prefix can carry, and only on
      // the comparison side.
      for (const leg of [event.a, event.b])
        if (
          leg.symbol !== undefined &&
          (leg.entity !== 'compare' ||
            typeof leg.symbol !== 'string' ||
            !isPinnableSymbol(leg.symbol))
        )
          return false;
      // …and a leg pinned to a ticker must not already read the comparison:
      // the pin rewrites only this symbol's leaves, so the leg would read two
      // other symbols at once (PR #55 review).
      for (const [leg, input] of [
        [a, event.a],
        [b, event.b],
      ] as const)
        if (
          input.symbol !== undefined &&
          (leg.column.startsWith(COMPARE_PREFIX) || (leg.spec && usesCompare(leg.spec)))
        )
          return false;
      // A MULTI-OUTPUT study cannot be a pair LEG either, and for the same
      // reason it cannot be a study target: its column is a spec id naming none
      // of its own columns, so the spread would read nothing. Refusing here is
      // what takes `+Compare` off a MACD — the verb was offered and meant
      // nothing, which is worse than it being absent.
      if ((a.spec && opIsMulti(a.spec.op)) || (b.spec && opIsMulti(b.spec.op))) return false;
      // A leg's nested spec can arrive from persisted state, and a study's
      // period from the picker — gate before naming (throwing guard = dead
      // actor; PR #130 review).
      // Name the legs with SOME join — an unjoined pair still has to have two
      // distinct, valid legs, and `pairSpec` is where that is decided.
      const spec = pairSpec(a, event.a, b, event.b, event.op === 'none' ? 'diff' : event.op);
      if (!isValidSpec(spec)) return false;
      // IDENTICAL bound inputs are a constant (ratio 1 / diff 0) — meaningless
      // whatever the bindings, and two legs drawing one line if unjoined. The
      // same metric ACROSS roles (or under different studies) differs after
      // binding, so George's canonical case passes.
      const name = (i: DeriveInput) =>
        typeof i === 'string'
          ? i
          : isPickedInput(i)
            ? `${deriveId(i.from)}#${i.output}`
            : deriveId(i);
      if (name(spec.inputs[0]!) === name(spec.inputs[1]!)) return false;
      // UNJOINED: no spread is ever seated, so the test is whether the two legs
      // can be — `planAddGroup` answers that (a leg already in another group
      // refuses, one already drawn is adopted).
      if (event.op === 'none') {
        const row = pairRow(context, event);
        return !!(row && planAddGroup(context, event, row));
      }
      // The same spread may be seated twice, on two rows — see `canAddStudy`.
      // …and a row to land on. Delegated to `pairSeats` — which the sibling
      // assigners already use — so the guard, the rows assigner and the id
      // counter cannot disagree about where a spread goes (a named row, else
      // leg A's, else A's source row).
      return pairSeats(context, event);
    },
    // A study's period may change if the target is a study, the period is a
    // valid bar count (≥2), it actually changes, and the whole PROPAGATED
    // rewrite is coherent — the target's dependents move with it, so the guard
    // has to vet the subtree, not just the target's own column.
    // Delegated to the shared pure helper so the panel's disabled state and the
    // guard can never disagree. `respecAllowed` is total — it validates every
    // rewritten spec and returns false rather than throwing — which also covers
    // the actor-killing hazard `canAddStudy` guards (a throwing guard kills the
    // actor, and the `>= 2` pre-check does not cover the registry's max).
    canSetStudyOutput: ({ context, event }) =>
      event.type === 'series.setStudyOutput' && outputAllowed(context, event.id, event.output),
    canSetStudyInput: ({ context, event }) =>
      event.type === 'series.setStudyInput' && inputAllowed(context, event.id, event.column),
    canSetDataColumns: ({ context, event }) =>
      event.type === 'series.setDataColumns' &&
      dataColumnsAllowed(context, event.id, event.columns),
    canSetStudyOutputs: ({ context, event }) =>
      event.type === 'series.setStudyOutputs' && outputsAllowed(context, event.id, event.outputs),
    canSetCompareFn: ({ context, event }) => {
      if (event.type !== 'series.setCompareFn') return false;
      const target = flatConfigs(context.rows).find((c) => c.id === event.id);
      if (!target) return false;
      // Clearing is always allowed: a function persisted on something that
      // can no longer carry one must still be removable.
      return event.fn === null || (isPairOp(event.fn) && compareFnAllowed(target));
    },
    canSetPairOut: ({ context, event }) => {
      if (event.type !== 'series.setPairOut') return false;
      const target = flatConfigs(context.rows).find((c) => c.id === event.id);
      if (!target?.derive || !isPairOp(target.derive.op)) return false;
      if (event.out === 'none') return true;
      if (!isPairOp(event.out) || event.out === target.derive.op) return isPairOp(event.out);
      // A new function moves the compare's unit (a diff of `%` reads `%`, a
      // ratio reads none), so it is gated like every other re-spec: the whole
      // propagation, and no shared axis left holding two units (PR #57 review).
      const next = propagateRespec(
        flatConfigs(context.rows),
        target.id,
        { derive: { ...target.derive, op: event.out }, label: target.label },
        unitOfColumn(context),
      );
      return next !== null && unitsStayCoherent(context.rows, next);
    },
    canSetSourceLock: ({ event }) => {
      if (event.type !== 'source.setLock') return false;
      if (typeof event.source !== 'string' || event.source === '') return false;
      return (
        event.symbol === null ||
        (typeof event.symbol === 'string' && isPinnableSymbol(event.symbol))
      );
    },
    canSetStudyParam: ({ context, event }) =>
      event.type === 'series.setStudyParam' &&
      respecAllowed(context, event.id, event.name, event.value),
    // The chain toggle — delegated to the shared pure helper so the panel's
    // disabled state and the guard can never disagree.
    canToggleLink: ({ context, event }) => {
      if (event.type !== 'axis.toggleLink') return false;
      const row = context.rows.find((r) => r.configs.some((c) => c.id === event.id));
      return !!row && linkToggleAllowed(row.configs, event.id);
    },
    // The ⇄ — delegated to the shared pure helper, like the chain.
    canMoveAxis: ({ context, event }) => {
      if (event.type !== 'axis.moveTo') return false;
      const row = context.rows.find((r) => r.configs.some((c) => c.id === event.id));
      return !!row && axisMoveAllowed(row.configs, event.id, event.axisGroup);
    },
    canSwapSide: ({ context, event }) => {
      if (event.type !== 'axis.swapSide') return false;
      const row = context.rows.find((r) => r.configs.some((c) => c.id === event.memberId));
      return !!row && swapAllowed(row.configs, event.memberId);
    },
    // A manual range must be a real, ordered interval (the panel's fields can
    // transiently hold anything).
    canSetAxisRange: ({ event }) =>
      event.type === 'axis.setRange' &&
      Number.isFinite(event.min) &&
      Number.isFinite(event.max) &&
      event.min < event.max,
    // A cross-row move needs the target row to exist, to not already be the
    // series' row, and to have axes for EVERY travelling config (the series plus
    // any studies layered on it — each may carry a different unit). Same policy as
    // Add, folded across the set by `placeOnRow`.
    canMoveToRow: ({ context, event }) => {
      if (event.type !== 'series.moveToRow') return false;
      const from = context.rows.find((r) => r.configs.some((c) => c.id === event.id));
      const to = context.rows.find((r) => r.id === event.rowId);
      if (!from || !to || from.id === to.id) return false;
      const travelling = layeredOn(from.configs, event.id, isCatalogColumn(context));
      const movers = from.configs.filter((c) => travelling.has(c.id));
      return placeOnRow(to.configs, movers) !== null;
    },
  },
  actions: {
    addStudy: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.addStudy') return context.rows;
        const target = flatConfigs(context.rows).find((c) => c.id === event.targetId);
        if (!target) return context.rows;
        // Every assigner in this `assign` sees the SAME pre-update context, so
        // the id minted here and the one `expanded`/`cfgSeq` compute below all
        // agree without threading a value between them.
        const cfg = studyConfig(
          target,
          event.op,
          event.period,
          mintId(context.cfgSeq),
          unitOfColumn(context),
          event.outputs,
        );
        // A study in its OWN units (an RSI, a MACD, an ATR) opens on a row of
        // its own, directly under its target's row (TDL-OSCROW). On the target's
        // row it drew over the price on a second scale, which is what the
        // drawing plan measured for 63 of the addable studies. With the row cap
        // reached it overlays as before, on its own axis, and can be moved later.
        if (ownsRow(context, target, event.op)) {
          // Under the target's row — and under any own-row study of the same
          // target already there, so oscillators stack in the order added.
          const built = studiesOn(flatConfigs(context.rows), target.id, isCatalogColumn(context));
          const at = context.rows.reduce(
            (last, r, i) => (r.configs.some((c) => built.has(c.id)) ? i : last),
            -1,
          );
          const row: RowState = {
            id: mintRowId(context.rowSeq),
            height: NEW_ROW_HEIGHT,
            configs: [cfg],
          };
          return withRemainder([
            ...context.rows.slice(0, at + 1),
            row,
            ...context.rows.slice(at + 1),
          ]);
        }
        // Otherwise overlay on the target's row, inserted directly IN FRONT of
        // its target — the list is front→back, so that's the target's own
        // index. A study must read over its source (see `studyConfig`);
        // appending would bury it at the very back.
        return context.rows.map((r) => {
          const at = r.configs.findIndex((c) => c.id === target.id);
          return at < 0 ? r : { ...r, configs: reindex([...r.configs, cfg], r.configs.length, at) };
        });
      },
      rowSeq: ({ context, event }) => {
        if (event.type !== 'series.addStudy') return context.rowSeq;
        const target = flatConfigs(context.rows).find((c) => c.id === event.targetId);
        return target && ownsRow(context, target, event.op) ? context.rowSeq + 1 : context.rowSeq;
      },
      // Expand the new study so its controls (period, colour) open for tuning.
      expanded: ({ context, event }) => {
        if (event.type !== 'series.addStudy') return context.expanded;
        const target = flatConfigs(context.rows).find((c) => c.id === event.targetId);
        return target ? mintId(context.cfgSeq) : context.expanded;
      },
      cfgSeq: ({ context, event }) => {
        if (event.type !== 'series.addStudy') return context.cfgSeq;
        return flatConfigs(context.rows).some((c) => c.id === event.targetId)
          ? context.cfgSeq + 1
          : context.cfgSeq;
      },
    }),
    addPair: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.addPair') return context.rows;
        const a = resolveLeg(context, event.a.metricId);
        const b = resolveLeg(context, event.b.metricId);
        if (!a || !b) return context.rows;
        // A named row is the user pointing at one (the per-row `+Pair`), so it
        // beats the leg-A default outright — including its "in front of leg A"
        // placement, which is a guess about where the spread belongs.
        const asked = event.rowId ? context.rows.find((r) => r.id === event.rowId) : undefined;
        // A named row that doesn't exist is a REFUSAL, not a reason to fall
        // back to leg A's row — `pairSeats` says so, and the two must agree
        // even where the guard makes it unreachable (PR #142 review, LOW).
        if (event.rowId && !asked) return context.rows;
        const seat = asked ? undefined : legSeat(context, event.a.metricId);
        const seatedAt = seat && context.rows.find((r) => r.configs.some((c) => c.id === seat.id));
        const row = asked ?? seatedAt ?? rowForSource(context.rows, a.source);
        if (!row) return context.rows;

        // UNJOINED: seat the two LEGS, never a spread. `Unjoined` is a
        // first-class fn() choice (Peter, 2026-08-18), so two lines under one
        // pair no longer means adding a transform you did not want and taking
        // it straight off again.
        if (event.op === 'none') {
          const plan = planAddGroup(context, event, row);
          if (!plan) return context.rows;
          const tag = new Map(plan.adopt.map((x) => [x.id, x.group]));
          return context.rows.map((r) => ({
            ...r,
            configs: (r.id === row.id ? [...plan.create, ...r.configs] : r.configs).map((c) => {
              const group = tag.get(c.id);
              return group ? keepCompareFnCoherent({ ...c, group }) : c;
            }),
          }));
        }
        // No axis seating: the spread arrives UNLINKED on its own right-side
        // axis (pairConfig), binding no unit — the old `axisForAdd` dance (and
        // its guard/action-agreement hazard, PR #128) retires with it.
        const cfg = pairConfig(
          a,
          event.a,
          b,
          event.b,
          event.op as PairOp, // 'none' returned above
          mintId(context.cfgSeq),
          unitOfColumn(context),
          context.palette,
          flatConfigs(context.rows).map((c) => c.color),
          context.spreadColor,
        );
        // In front of leg A when it is seated — the spread is the signal and
        // must read over its legs (a study's insertion rule). An UNSEATED leg
        // adds nothing: the spread lands alone at the front of A's source row.
        if (seatedAt) {
          return context.rows.map((r) => {
            const at = r.configs.findIndex((c) => c.id === seat!.id);
            return at < 0
              ? r
              : { ...r, configs: reindex([...r.configs, cfg], r.configs.length, at) };
          });
        }
        return context.rows.map((r) =>
          r.id === row.id ? { ...r, configs: [cfg, ...r.configs] } : r,
        );
      },
      // Expand the new node so its controls open for tuning — the spread, or
      // (unjoined) whichever leg took the group's first minted id. Nothing to
      // expand when BOTH legs were adopted: no config was created.
      expanded: ({ context, event }) => {
        if (event.type !== 'series.addPair' || !pairSeats(context, event)) return context.expanded;
        if (event.op !== 'none') return mintId(context.cfgSeq);
        const row = pairRow(context, event)!;
        return planAddGroup(context, event, row)?.create[0]?.id ?? context.expanded;
      },
      // A joined add consumes one id. An UNJOINED one consumes the group's key
      // plus whatever legs it had to create.
      cfgSeq: ({ context, event }) => {
        if (event.type !== 'series.addPair' || !pairSeats(context, event)) return context.cfgSeq;
        if (event.op !== 'none') return context.cfgSeq + 1;
        const row = pairRow(context, event)!;
        return context.cfgSeq + 1 + (planAddGroup(context, event, row)?.mints ?? 0);
      },
    }),
    // A period change re-specs the study AND everything built on it — the guard
    // has already proved the whole rewrite is coherent. Nothing is removed and
    // no pointer moves: every config keeps its identity, so selection,
    // expansion, ink, axis membership and range pins all survive (they used to
    // be destroyed, and the dependents deleted outright).
    setStudyOutput: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setStudyOutput') return context.rows;
        const target = flatConfigs(context.rows).find((c) => c.id === event.id);
        if (!target?.derive) return context.rows;
        return applyRespec(context, event.id, respecOutput(target, event.output));
      },
    }),
    setStudyInput: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setStudyInput') return context.rows;
        const configs = flatConfigs(context.rows);
        const target = configs.find((c) => c.id === event.id);
        const home = target && dataParent(configs, target);
        const at = target?.derive && studyColumn(target.derive);
        if (!target || !home || !at) return context.rows;
        const rows = applyRespec(
          context,
          event.id,
          respecInput(target, event.column, barHome(home)),
        );
        if (rows === context.rows) return rows; // refused: never half-apply
        // Off its home column the study finds its data node only through
        // `parentIds`. A study that already records one keeps it; one saved
        // before studies recorded their parents gains it — but only when the
        // node it was found on is the ONE seated node drawing that column, so a
        // guess is never written down as a fact (PR #33 review).
        if (target.parentIds?.[at.index] != null) return rows;
        const homes = configs.filter(
          (c) => !c.derive && c.source === target.source && c.column === at.column,
        );
        if (homes.length !== 1) return rows;
        return rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) => {
            if (c.id !== event.id) return c;
            const parentIds = [...(c.parentIds ?? [])];
            parentIds[at.index] = home.id;
            return { ...c, parentIds };
          }),
        }));
      },
    }),
    setDataColumns: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setDataColumns') return context.rows;
        const configs = flatConfigs(context.rows);
        const node = configs.find((c) => c.id === event.id);
        if (!node) return context.rows;
        // What is built on this node finds it by COLUMN unless it records it;
        // the column is about to move, so record it first — where the match
        // is unambiguous (one seated node draws that column).
        const sameColumn = configs.filter(
          (c) =>
            !c.derive &&
            c.source === node.source &&
            (c.column === node.column || !!c.fan?.includes(node.column)),
        );
        const orphans = new Map<string, number>();
        if (sameColumn.length === 1)
          for (const c of configs) {
            if (!c.derive || c.source !== node.source) continue;
            const i = inputNames(c.derive).findIndex(
              (n, k) => n === node.column && typeof c.derive!.inputs[k] === 'string',
            );
            if (i >= 0 && c.parentIds?.[i] == null) orphans.set(c.id, i);
          }
        const next = keepCompareFnCoherent(dataColumnsConfig(node, event.columns));
        return context.rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) => {
            if (c.id === event.id) return next;
            const i = orphans.get(c.id);
            if (i == null) return c;
            const parentIds = [...(c.parentIds ?? [])];
            parentIds[i] = node.id;
            return { ...c, parentIds };
          }),
        }));
      },
    }),
    setStudyOutputs: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setStudyOutputs') return context.rows;
        const study = flatConfigs(context.rows).find((c) => c.id === event.id);
        if (!study) return context.rows;
        const next = respecOutputs(context, study, event.outputs);
        if (!next) return context.rows;
        const rows = applyRespec(context, event.id, next);
        if (rows === context.rows) return rows; // refused: never half-apply
        // The spec moved through the one apply path; the fan and the style are
        // this edit's own and are written beside it.
        return rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) =>
            c.id === event.id ? { ...c, fan: next.fan, style: next.style } : c,
          ),
        }));
      },
    }),
    setStudyParam: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setStudyParam') return context.rows;
        const target = flatConfigs(context.rows).find((c) => c.id === event.id);
        if (!target?.derive) return context.rows;
        return applyRespec(context, event.id, respecParam(target, event.name, event.value));
      },
    }),
    addSeries: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.add') return context.rows;
        const entry = context.catalog.find((e) => e.id === event.catalogId);
        const row = event.rowId
          ? context.rows.find((r) => r.id === event.rowId)
          : rowForSource(context.rows, entry?.source ?? '');
        if (!entry || !row) return context.rows;
        const axis = axisForAdd(members(row.configs), entry.unit, entry.axis) ?? entry.axis;
        const cfg = toConfig(entry, mintId(context.cfgSeq), axis);
        // A metric may now be added twice (see `canAdd`), and the second copy
        // would otherwise arrive in the first's colour — two identical lines,
        // identically labelled, exactly on top of each other, which reads as a
        // no-op rather than as the thing you just asked for. Take a free palette
        // key instead, the same rule a splitting pair's leg B follows.
        if (row.configs.some((c) => c.color === cfg.color)) {
          cfg.color = freeColor(row.configs, cfg.color, context.palette);
        }
        // PREPEND: the list is front→back, so a freshly added metric lands on top
        // where the user can see what they just asked for (appending would bury it
        // behind everything already on the row).
        return context.rows.map((r) =>
          r.id === row.id ? { ...r, configs: [cfg, ...r.configs] } : r,
        );
      },
      // Expand the freshly added series so its controls open for immediate
      // tuning — at its MINTED id, not the catalog id it was added from. This is
      // a control-panel expansion, not the app selection: the emphasised series
      // survives the add.
      expanded: ({ context, event }) =>
        event.type === 'series.add' ? mintId(context.cfgSeq) : null,
      cfgSeq: ({ context, event }) =>
        event.type === 'series.add' ? context.cfgSeq + 1 : context.cfgSeq,
    }),
    toggleGroupVisible: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'group.toggleVisible') return context.rows;
        const members = groupMembers(flatConfigs(context.rows), event.groupId);
        const hidden = !members.some((m) => m.group?.hidden);
        return context.rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) =>
            c.group?.id === event.groupId ? { ...c, group: { ...c.group, hidden } } : c,
          ),
        }));
      },
    }),
    removeGroup: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'group.remove') return context.rows;
        const doomed = groupDoomed(context.rows, event.groupId);
        const mapped = context.rows.map((r) => ({
          ...r,
          configs: r.configs.filter((c) => !doomed.has(c.id)),
        }));
        return pruneEmptied(context.rows, mapped);
      },
      // The same invariant `removeSeries` states: neither pointer may point at a
      // removed series. Sibling assigners read the PRE-update context, so both
      // recompute the doomed set rather than reading the new rows (PR #149
      // review, LOW).
      selected: ({ context, event }) =>
        event.type === 'group.remove' &&
        context.selected != null &&
        groupDoomed(context.rows, event.groupId).has(context.selected)
          ? null
          : context.selected,
      expanded: ({ context, event }) =>
        event.type === 'group.remove' &&
        context.expanded != null &&
        groupDoomed(context.rows, event.groupId).has(context.expanded)
          ? null
          : context.expanded,
    }),
    moveAxis: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'axis.moveTo') return context.rows;
        return context.rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) =>
            c.id === event.id ? { ...c, axisGroup: event.axisGroup } : c,
          ),
        }));
      },
      /**
       * `moveRange`'s invariant, which every other axis op honours: an id's
       * range entry describes the axis occupying that id NOW, or there is no
       * entry. This one moves a MEMBER between axes rather than moving an axis,
       * so it is the two ends that matter, not a single hand-off:
       *
       * - the source id is cleaned only if the mover was its LAST member;
       * - an arriving member joins an EXISTING axis untouched — that axis's pin
       *   is still true of it;
       * - forming a NEW axis carries the mover's own pin when it vacated one,
       *   and otherwise starts CLEAN, because a stale id going live must never
       *   inherit whatever scale used to sit there (PR #133/#135 reviews).
       */
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.moveTo') return context.axisRanges;
        const row = context.rows.find((r) => r.configs.some((x) => x.id === event.id));
        const c = row?.configs.find((x) => x.id === event.id);
        if (!row || !c) return context.axisRanges;
        const from = configAxisId(row.id, c);
        const to = configAxisId(row.id, { axis: c.axis, axisGroup: event.axisGroup });
        if (from === to) return context.axisRanges;
        const others = row.configs.filter((x) => x.id !== c.id);
        const sourceKeeps = others.some((x) => configAxisId(row.id, x) === from);
        const destHas = others.some((x) => configAxisId(row.id, x) === to);
        const next = { ...context.axisRanges };
        if (!sourceKeeps) delete next[from];
        if (!destHas) {
          const carried = sourceKeeps ? undefined : context.axisRanges[from];
          if (carried) next[to] = carried;
          else delete next[to];
        }
        return next;
      },
    }),
    removeSeries: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.remove') return context.rows;
        // Cascade to dependent studies so a nested study can't strand invisible +
        // unremovable when its source study is removed.
        const doomed = derivedClosure(flatConfigs(context.rows), event.id);
        // Removing one leg of a group leaves the other standing ALONE, which is
        // no longer a pair — it becomes an ordinary metric rather than a
        // one-legged group nothing can re-join.
        const orphaned = new Set(
          flatConfigs(context.rows)
            .filter((c) => c.group && doomed.has(c.id))
            .map((c) => c.group!.id),
        );
        const mapped = context.rows.map((r) => ({
          ...r,
          configs: r.configs
            .filter((c) => !doomed.has(c.id))
            .map((c) => (c.group && orphaned.has(c.group.id) ? { ...c, group: undefined } : c)),
        }));
        // Not only the host row: an oscillator on its own row is in the
        // cascade, and its row must not stay behind as an empty pane.
        return pruneEmptied(context.rows, mapped);
      },
      // Neither pointer may point at a removed series (or a cascaded dependent).
      selected: ({ context, event }) =>
        event.type === 'series.remove' &&
        context.selected != null &&
        derivedClosure(flatConfigs(context.rows), event.id).has(context.selected)
          ? null
          : context.selected,
      expanded: ({ context, event }) =>
        event.type === 'series.remove' &&
        context.expanded != null &&
        derivedClosure(flatConfigs(context.rows), event.id).has(context.expanded)
          ? null
          : context.expanded,
    }),
    // Draw order within a row: `order` steps (front/up/down/back) and `reindex`
    // (a drag's absolute drop). Both splice-move within the series' own row; the
    // list is front→back, so index 0 is topmost on the canvas.
    orderSeries: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.order' && event.type !== 'series.reindex') return context.rows;
        return context.rows.map((r) => {
          if (!r.configs.some((c) => c.id === event.id)) return r;
          // Order is over BLOCKS (a metric with its studies) — the unit the
          // control tree shows and the user therefore aims at. `index` on a
          // reindex is a block index for the same reason: the panel lists
          // roots, so the slot the user dropped on IS the block.
          const blocks = rowBlocks(r.configs);
          const i = blocks.findIndex((b) => b.some((c) => c.id === event.id));
          if (i < 0) return r;
          const to =
            event.type === 'series.order'
              ? orderTarget(i, blocks.length, event.to)
              : Math.max(0, Math.min(event.index, blocks.length - 1));
          return to === i ? r : { ...r, configs: reindex(blocks, i, to).flat() };
        });
      },
    }),
    // Cross-row move: the series leaves its row (pruned if that empties it, as
    // with remove) and lands at the FRONT of the target row, on an axis its unit
    // can take there (the guard already proved one exists). Studies layered on it
    // travel with it, so a study can't strand on a row without its source.
    moveSeriesToRow: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.moveToRow') return context.rows;
        const from = context.rows.find((r) => r.configs.some((c) => c.id === event.id));
        const to = context.rows.find((r) => r.id === event.rowId);
        if (!from || !to || from.id === to.id) return context.rows;
        const travelling = layeredOn(from.configs, event.id, isCatalogColumn(context));
        const moving = from.configs.filter((c) => travelling.has(c.id));
        const movingIds = new Set(moving.map((c) => c.id));
        // All-or-nothing placement (the guard already proved it fits; bail rather
        // than half-move if it somehow doesn't).
        const placed = placeOnRow(to.configs, moving);
        if (!placed) return context.rows;
        const mapped = context.rows.map((r) => {
          if (r.id === from.id)
            return { ...r, configs: r.configs.filter((c) => !movingIds.has(c.id)) };
          if (r.id === to.id) return { ...r, configs: [...placed, ...r.configs] };
          return r;
        });
        // An emptied source row goes away; the remainder row is kept.
        return pruneEmptied(context.rows, mapped);
      },
    }),
    setPairOut: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setPairOut') return context.rows;
        const target = flatConfigs(context.rows).find((c) => c.id === event.id);
        if (!target?.derive) return context.rows;
        // The flag first: set for Pass through, REMOVED otherwise, so a
        // cleared config persists like one that never had it.
        const flagged = context.rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) => {
            if (c.id !== event.id) return c;
            const { passThrough: _drop, ...rest } = c;
            return event.out === 'none' ? { ...rest, passThrough: true as const } : rest;
          }),
        }));
        if (event.out === 'none' || event.out === target.derive.op) return flagged;
        // A new function: the spread is re-specced like a study's period, and
        // everything built on it follows.
        const derive: DeriveSpec = { ...target.derive, op: event.out };
        return applyRespec({ ...context, rows: flagged }, target.id, {
          derive,
          label:
            pairLabel(context, derive) ??
            PAIR_LABEL[event.out](
              inputLabel(context, derive.inputs[0]!),
              inputLabel(context, derive.inputs[1]!),
            ),
        });
      },
    }),
    setCompareFn: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.setCompareFn') return context.rows;
        return context.rows.map((r) =>
          r.configs.some((c) => c.id === event.id)
            ? {
                ...r,
                configs: r.configs.map((c) => {
                  if (c.id !== event.id) return c;
                  // Cleared by REMOVING the key, so a cleared config and one
                  // that never had a function persist the same shape.
                  const { compareFn: _drop, ...rest } = c;
                  return event.fn ? { ...rest, compareFn: event.fn } : rest;
                }),
              }
            : r,
        );
      },
    }),
    setSourceLock: assign({
      sourceLocks: ({ context, event }) => {
        if (event.type !== 'source.setLock') return context.sourceLocks;
        // Unlocked by REMOVING the key, so an unlocked source saves no entry.
        const { [event.source]: _drop, ...rest } = context.sourceLocks;
        return event.symbol ? { ...rest, [event.source]: event.symbol } : rest;
      },
    }),
    patchSeries: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.patch') return context.rows;
        // A study's colour is its parent's until the user says otherwise
        // (Peter, 2026-10-11): recolouring a series recolours every study built
        // on it that still wears the colour it had — and leaves alone one that
        // was given its own. Matching on the OLD colour is what tells the two
        // apart without a second field to keep in step.
        // The walk goes study by study down from the recoloured series and
        // stops at a link that does not follow, so a grandchild under a study
        // given its own colour keeps its colour even if it matches the root's.
        // A pair is never a study of one leg, so it never follows.
        const follow = new Set<string>();
        const configs = flatConfigs(context.rows);
        const target = configs.find((c) => c.id === event.id);
        const color = event.patch.color;
        if (target && typeof color === 'string' && color !== target.color) {
          const catalog = isCatalogColumn(context);
          const reached = [target];
          while (reached.length > 0) {
            const from = reached.pop()!;
            for (const c of configs) {
              if (c.id === target.id || follow.has(c.id) || !c.derive) continue;
              if (catalog(c.column) || readPairParts(c.derive) !== null) continue;
              if (c.color !== target.color || !readsFrom(configs, c, from)) continue;
              follow.add(c.id);
              reached.push(c);
            }
          }
        }
        return context.rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) =>
            // `parentIds` is the graph, not a presentation field: a patch
            // may not rewrite which config a study is on (an untyped host
            // could still send one).
            c.id === event.id
              ? coherentPatch(c, event.patch)
              : follow.has(c.id)
                ? { ...c, color: color! }
                : c,
          ),
        }));
      },
    }),
    toggleVisible: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'series.toggleVisible') return context.rows;
        const target = flatConfigs(context.rows).find((c) => c.id === event.id);
        if (!target) return context.rows;
        const next = !target.visible;
        // Hiding a metric hides what is BUILT ON it (Peter, 2026-09-12): a
        // `Price · MACD` left drawing over a hidden Price read as the eye not
        // working. `layeredOn` is the same set a cross-row move carries, which
        // is the right one — studies only, never a derived catalog metric that
        // merely happens to read the same column.
        //
        // It WRITES each study's `visible` rather than gating on the parent,
        // and that is the difference that matters: a gate would make the
        // parent's state final, where the point is that you can then click a
        // study back on underneath a hidden parent. The cost is that showing a
        // parent also shows a study you had hidden individually — the opposite
        // trade from the pair eye, which keeps each leg's own state behind a
        // separate `group.hidden` flag. A pair's legs are peers; a study is
        // subordinate, so following its parent is the better default.
        // Across EVERY row: an oscillator on its own row is still built on
        // this series (TDL-OSCROW).
        const cascade = studiesOn(flatConfigs(context.rows), event.id, isCatalogColumn(context));
        return context.rows.map((r) => ({
          ...r,
          configs: r.configs.map((c) => (cascade.has(c.id) ? { ...c, visible: next } : c)),
        }));
      },
      // A hidden series can't stay emphasised/expanded — its legend chip is gone,
      // so nothing could re-select it and the chart would strand others dimmed.
      // The SAME cascade as `rows`: hiding a metric hides its studies, and a
      // study that was the selected/expanded one goes with it (#182 re-cut
      // review, M1 — the pointers used to clear on `event.id` alone, leaving a
      // hidden study selected and expanded in the panel).
      selected: ({ context, event }) =>
        event.type === 'series.toggleVisible' && hidesPointer(context, event.id, context.selected)
          ? null
          : context.selected,
      expanded: ({ context, event }) =>
        event.type === 'series.toggleVisible' && hidesPointer(context, event.id, context.expanded)
          ? null
          : context.expanded,
    }),
    setSelected: assign({
      selected: ({ event }) => (event.type === 'select' ? event.id : null),
    }),
    setExpanded: assign({
      expanded: ({ event }) => (event.type === 'expand' ? event.id : null),
    }),
    openControls: assign({ controlsOpen: true }),
    // Closing the panel drops the expansion (emphasis falls back to the app
    // selection) and prunes any empty row left by a "+ Add row" — keep ≥1.
    closeControls: assign({
      controlsOpen: false,
      expanded: null,
      rows: ({ context }) => {
        const nonEmpty = context.rows.filter((r) => r.configs.length > 0);
        return nonEmpty.length ? nonEmpty : context.rows.slice(0, 1);
      },
    }),
    applyPreset: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'preset.select') return context.rows;
        const p = context.presets[context.presetSet][event.slot];
        // A preset saved before the invariant existed can carry a stack with no
        // remainder row, which would reproduce the stuck-seam bug on apply.
        return p ? withRemainder(cloneRows(p.rows)) : context.rows;
      },
      // The preset's locks, or none: a preset restores the whole look.
      sourceLocks: ({ context, event }) => {
        if (event.type !== 'preset.select') return context.sourceLocks;
        const p = context.presets[context.presetSet][event.slot];
        return p ? validLocks(p.sourceLocks) : context.sourceLocks;
      },
      // The applied rows are a fresh config — neither pointer necessarily survives.
      selected: null,
      expanded: null,
      // A preset restores MINTED ids, so BOTH counters must move above them or
      // the next add would hand out an id the applied preset already occupies —
      // two configs (or two rows) sharing one identity. The row counter has the
      // same hole and it predates the config one (PR #139 review, MEDIUM):
      // duplicate row ids collide in `setRowHeights`, in `configAxisId`, and in
      // every find-by-rowId.
      cfgSeq: ({ context, event }) => {
        const p =
          event.type === 'preset.select' ? context.presets[context.presetSet][event.slot] : null;
        return p ? Math.max(context.cfgSeq, cfgSeqAfter(p.rows)) : context.cfgSeq;
      },
      rowSeq: ({ context, event }) => {
        const p =
          event.type === 'preset.select' ? context.presets[context.presetSet][event.slot] : null;
        return p ? Math.max(context.rowSeq, rowSeqAfter(p.rows)) : context.rowSeq;
      },
      // Presets are COMPOSITION; per-axis ranges are ARRANGEMENT and aren't
      // saved in them (yet — TDL-VIEWS serializes both). Reset rather than
      // leak: a manual range pinned under different rows reads as a broken
      // chart with no visible cause. Membership (`axisGroup`) DOES restore — it
      // lives on the configs.
      axisRanges: ({ context, event }) =>
        event.type === 'preset.select' && context.presets[context.presetSet][event.slot]
          ? {}
          : context.axisRanges,
    }),
    savePreset: assign({
      presets: ({ context, event }) => {
        if (event.type !== 'preset.save') return context.presets;
        const set = context.presetSet;
        const next = context.presets[set].slice();
        next[event.slot] = {
          rows: cloneRows(context.rows),
          ...(Object.keys(context.sourceLocks).length
            ? { sourceLocks: { ...context.sourceLocks } }
            : {}),
        };
        context.storage.savePresets(set, next);
        return { ...context.presets, [set]: next };
      },
    }),
    usePresetSet: assign({
      presetSet: ({ context, event }) =>
        event.type === 'preset.useSet' && PRESET_SETS.includes(event.set)
          ? event.set
          : context.presetSet,
    }),
    setRowHeights: assign({
      rows: ({ context, event }) =>
        event.type === 'layout.setRowHeights'
          ? // `withRemainder` because a commit is a full height map: a drag that
            // gave every row a fixed height would strand the stack with nothing
            // to absorb slack, which is the state the seam gets stuck in.
            withRemainder(
              context.rows.map((r) => ({ ...r, height: event.heights[r.id] ?? r.height })),
            )
          : context.rows,
    }),
    addRow: assign({
      rows: ({ context }) =>
        withRemainder([
          ...context.rows,
          { id: mintRowId(context.rowSeq), height: NEW_ROW_HEIGHT, configs: [] },
        ]),
      rowSeq: ({ context }) => context.rowSeq + 1,
    }),
    toggleAxisLink: assign({
      rows: ({ context, event }) =>
        event.type === 'axis.toggleLink'
          ? context.rows.map((r) =>
              r.configs.some((c) => c.id === event.id)
                ? { ...r, configs: toggleLink(r.configs, event.id) }
                : r,
            )
          : context.rows,
      // Membership changes which axis ids EXIST, so the pins follow (see
      // `moveRange`'s invariant).
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.toggleLink') return context.axisRanges;
        const row = context.rows.find((r) => r.configs.some((c) => c.id === event.id));
        const c = row?.configs.find((x) => x.id === event.id);
        if (!row || !c) return context.axisRanges;
        const sharedId = sharedAxisId(row.id, c.axis);
        const ownId = seriesAxisId(row.id, c.axis, c.id);
        const sideShared = row.configs.filter(
          (x) => x.id !== c.id && !x.axisGroup && x.axis === c.axis,
        );
        if (!c.axisGroup) {
          // UNLINK. Alone, the shared axis CEASES — same single-member scale,
          // new id, so its pin travels. With company it persists and keeps
          // its pin, while the fresh own axis starts clean.
          return moveRange(context.axisRanges, ownId, sideShared.length ? undefined : sharedId);
        }
        // JOIN. This own axis ceases; its pin does not follow — it is joining
        // a scale that owns its own range.
        const next = { ...context.axisRanges };
        delete next[ownId];
        if (sideShared.length === 0) {
          // A MERGE forms a new shared scale here out of the same-unit lone
          // axes: every one of them ceases, and the destination starts clean.
          for (const x of row.configs)
            if (x.axisGroup && x.axis === c.axis && (x.unit ?? '') === (c.unit ?? ''))
              delete next[seriesAxisId(row.id, x.axis, x.id)];
          delete next[sharedId];
        }
        return next;
      },
    }),
    // ⇄: the whole axis changes side — every member flips together, so the
    // scale keeps its membership and only its gutter moves.
    swapAxisSide: assign({
      rows: ({ context, event }) => {
        if (event.type !== 'axis.swapSide') return context.rows;
        const row = context.rows.find((r) => r.configs.some((c) => c.id === event.memberId));
        if (!row) return context.rows;
        const moving = new Set(axisMembers(row.configs, event.memberId).map((c) => c.id));
        return context.rows.map((r) =>
          r.id !== row.id
            ? r
            : {
                ...r,
                configs: r.configs.map((c) =>
                  moving.has(c.id) ? { ...c, axis: c.axis === 'R' ? 'L' : ('R' as SeriesAxis) } : c,
                ),
              },
        );
      },
      // The axis id embeds the side, so a swap RE-KEYS the range state — a
      // pin belongs to the scale, not to the gutter it happens to occupy.
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.swapSide') return context.axisRanges;
        const row = context.rows.find((r) => r.configs.some((c) => c.id === event.memberId));
        const member = row?.configs.find((c) => c.id === event.memberId);
        if (!row || !member) return context.axisRanges;
        const from = configAxisId(row.id, member);
        const to = configAxisId(row.id, { ...member, axis: member.axis === 'R' ? 'L' : 'R' });
        // BOTH ends move, always — see `moveRange`'s invariant (an arriving
        // axis with no pin CLEARS its destination rather than inheriting a
        // stale one; PR #135 review, MEDIUM).
        return moveRange(context.axisRanges, to, from);
      },
    }),
    setAxisRange: assign({
      axisRanges: ({ context, event }) =>
        event.type === 'axis.setRange'
          ? {
              ...context.axisRanges,
              [event.axisId]: {
                // CARRY THE LOCKS. A pin sets the manual range; it does not
                // repeal the axis's hard limits. Rebuilding the entry from
                // scratch here silently dropped a bar's zero floor on the first
                // gesture, so the floor held for exactly one wheel notch and
                // drifted from then on.
                ...context.axisRanges[event.axisId],
                mode: 'manual' as const,
                min: event.min,
                max: event.max,
                unit: event.unit,
              },
            }
          : context.axisRanges,
    }),
    // Hard bound locks. Replacement semantics (see the event): the pair given
    // IS the axis's locks afterwards. Returns the SAME map when nothing changed,
    // because the host re-seeds these from a membership signature and an
    // identity change there would loop the memoized chart.
    setAxisLocks: assign({
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.setLocks') return context.axisRanges;
        const cur = context.axisRanges[event.axisId];
        if (cur?.lockMin === event.lockMin && cur?.lockMax === event.lockMax)
          return context.axisRanges;
        const next: AxisRange = {
          mode: cur?.mode ?? 'auto',
          min: cur?.min,
          max: cur?.max,
          unit: cur?.unit ?? event.unit,
          lockMin: event.lockMin,
          lockMax: event.lockMax,
          autoBasis: cur?.autoBasis,
          centerZero: cur?.centerZero,
          precision: cur?.precision,
          scaleType: cur?.scaleType,
        };
        // An entry holding neither a lock nor a pin nor a memory says nothing —
        // drop it rather than accumulate empties keyed by every axis ever seen.
        if (axisRangeIsEmpty(next)) {
          if (!cur) return context.axisRanges;
          const { [event.axisId]: _drop, ...rest } = context.axisRanges;
          return rest;
        }
        return { ...context.axisRanges, [event.axisId]: next };
      },
    }),
    setAxisAutoOpts: assign({
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.setAutoOpts') return context.axisRanges;
        const cur = context.axisRanges[event.axisId];
        // Store only what differs from the defaults, so an untouched axis keeps
        // no entry at all and a preset round-trips to the same shape.
        const autoBasis = event.autoBasis === 'metric' ? ('metric' as const) : undefined;
        const centerZero = event.centerZero ? true : undefined;
        if (cur?.autoBasis === autoBasis && cur?.centerZero === centerZero)
          return context.axisRanges;
        const next: AxisRange = {
          mode: cur?.mode ?? 'auto',
          min: cur?.min,
          max: cur?.max,
          unit: cur?.unit ?? event.unit,
          lockMin: cur?.lockMin,
          lockMax: cur?.lockMax,
          autoBasis,
          centerZero,
          precision: cur?.precision,
          scaleType: cur?.scaleType,
        };
        if (axisRangeIsEmpty(next)) {
          if (!cur) return context.axisRanges;
          const { [event.axisId]: _drop, ...rest } = context.axisRanges;
          return rest;
        }
        return { ...context.axisRanges, [event.axisId]: next };
      },
    }),
    setAxisFormat: assign({
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.setFormat') return context.axisRanges;
        const cur = context.axisRanges[event.axisId];
        // Clamp to the offered 0–4, and refuse anything that is not one of them:
        // `NaN` used to pass the clamp untouched and reach
        // `Intl.NumberFormat({ maximumFractionDigits: NaN })`, which throws (PR
        // #173 review).
        const precision =
          event.precision === undefined || !Number.isInteger(event.precision)
            ? undefined
            : Math.max(0, Math.min(4, event.precision));
        const scaleType = event.scaleType === 'log' ? ('log' as const) : undefined;
        // Belt and braces behind the panel's own guard, using the SAME rule the
        // panel greys the control with — a log axis cannot reach zero, so never
        // store the pair even if something asks for it.
        const scale = logAllowed(cur)[0] ? scaleType : undefined;
        if (cur?.precision === precision && cur?.scaleType === scale) return context.axisRanges;
        const next: AxisRange = {
          mode: cur?.mode ?? 'auto',
          min: cur?.min,
          max: cur?.max,
          unit: cur?.unit ?? event.unit,
          lockMin: cur?.lockMin,
          lockMax: cur?.lockMax,
          autoBasis: cur?.autoBasis,
          centerZero: cur?.centerZero,
          precision,
          scaleType: scale,
        };
        if (axisRangeIsEmpty(next)) {
          if (!cur) return context.axisRanges;
          const { [event.axisId]: _drop, ...rest } = context.axisRanges;
          return rest;
        }
        return { ...context.axisRanges, [event.axisId]: next };
      },
    }),
    // Back to auto KEEPS the values (the preserved-manual memory) — a later
    // re-manual restores them. A never-touched axis has no entry to flip.
    setAxisAuto: assign({
      axisRanges: ({ context, event }) => {
        if (event.type !== 'axis.setAuto') return context.axisRanges;
        const cur = context.axisRanges[event.axisId];
        if (!cur || cur.mode === 'auto') return context.axisRanges;
        return { ...context.axisRanges, [event.axisId]: { ...cur, mode: 'auto' as const } };
      },
    }),
    removeRow: assign({
      // Removing a row is removing each of its series (`rowDoomed`), so a
      // study of one of its STUDIES goes too, on whatever row it sits.
      rows: ({ context, event }) => {
        if (event.type !== 'row.remove' || context.rows.length <= 1) return context.rows;
        const doomed = rowDoomed(context.rows, event.id);
        const after = context.rows
          .filter((r) => r.id !== event.id)
          .map((r) => ({ ...r, configs: r.configs.filter((c) => !doomed.has(c.id)) }));
        // Removing the remainder row would leave the stack with none, so the
        // first survivor takes over as the one that absorbs slack.
        return pruneEmptied(context.rows, after);
      },
      // Removing a row drops its series for good, so a pointer into it can't return
      // (unlike a ticker switch) — clear both (mirrors removeSeries).
      selected: ({ context, event }) => {
        if (event.type !== 'row.remove' || context.rows.length <= 1) return context.selected;
        return context.selected != null && rowDoomed(context.rows, event.id).has(context.selected)
          ? null
          : context.selected;
      },
      expanded: ({ context, event }) => {
        if (event.type !== 'row.remove' || context.rows.length <= 1) return context.expanded;
        return context.expanded != null && rowDoomed(context.rows, event.id).has(context.expanded)
          ? null
          : context.expanded;
      },
    }),
  },
}).createMachine({
  id: 'terminal',
  context: ({ input }) => ({
    // Seeded rows go through the invariant too. The host builds them (and on a
    // reload re-seeds from the stored ACTIVE preset), so a blob written before
    // `withRemainder` existed — or any future host that forgets — would boot
    // straight into the stuck-seam state rather than being healed on first edit.
    rows: withRemainder(
      input.initialRows.map((r) => ({ ...r, configs: r.configs.map(withoutLineLock) })),
    ),
    sourceLocks: validLocks(input.initialSourceLocks),
    palette: input.palette ?? [],
    spreadColor: input.spreadColor,
    axisRanges: {},
    // Past every seeded `row-N`, not just the row count: a host re-seeds from a
    // stored preset whose rows were minted in an earlier session, and a count
    // would mint one of their ids again.
    rowSeq: Math.max(input.initialRows.length, rowSeqAfter(input.initialRows)),
    cfgSeq: cfgSeqAfter(input.initialRows),
    selected: null,
    expanded: null,
    controlsOpen: false,
    presets: {
      plain: toSlots(input.storage.loadPresets('plain')),
      compare: toSlots(input.storage.loadPresets('compare')),
    },
    presetSet: input.initialPresetSet ?? 'plain',
    catalog: input.catalog,
    storage: input.storage,
  }),
  on: {
    'series.add': { guard: 'canAdd', actions: 'addSeries' },
    'series.addStudy': { guard: 'canAddStudy', actions: 'addStudy' },
    'series.addPair': { guard: 'canAddPair', actions: 'addPair' },
    'series.compareAll': {
      actions: enqueueActions(({ context, enqueue }) => {
        // Targets are read from the context as it stands NOW, before any add
        // lands — "pair all visible" means the metrics visible when you asked.
        for (const row of context.rows) {
          for (const c of row.configs) {
            if (!comparableMetric(c)) continue;
            enqueue.raise({
              type: 'series.addPair',
              a: { metricId: c.id, entity: 'primary' },
              b: { metricId: c.id, entity: 'compare' },
              op: 'none',
              rowId: row.id,
            });
          }
        }
      }),
    },
    'series.setStudyParam': { guard: 'canSetStudyParam', actions: 'setStudyParam' },
    'series.setStudyOutput': { guard: 'canSetStudyOutput', actions: 'setStudyOutput' },
    'series.setStudyInput': { guard: 'canSetStudyInput', actions: 'setStudyInput' },
    'series.setDataColumns': { guard: 'canSetDataColumns', actions: 'setDataColumns' },
    'series.setStudyOutputs': { guard: 'canSetStudyOutputs', actions: 'setStudyOutputs' },
    'series.order': { actions: 'orderSeries' },
    'series.reindex': { actions: 'orderSeries' },
    'series.moveToRow': { guard: 'canMoveToRow', actions: 'moveSeriesToRow' },
    'series.remove': { actions: 'removeSeries' },
    'series.patch': { actions: 'patchSeries' },
    'series.setCompareFn': { guard: 'canSetCompareFn', actions: 'setCompareFn' },
    'series.setPairOut': { guard: 'canSetPairOut', actions: 'setPairOut' },
    'source.setLock': { guard: 'canSetSourceLock', actions: 'setSourceLock' },
    'series.toggleVisible': { actions: 'toggleVisible' },
    'group.toggleVisible': { actions: 'toggleGroupVisible' },
    'group.remove': { actions: 'removeGroup' },
    select: { actions: 'setSelected' },
    expand: { actions: 'setExpanded' },
    'controls.open': { actions: 'openControls' },
    'controls.close': { actions: 'closeControls' },
    'preset.select': { actions: 'applyPreset' },
    'preset.save': { actions: 'savePreset' },
    'preset.useSet': { actions: 'usePresetSet' },
    'layout.setRowHeights': { actions: 'setRowHeights' },
    'row.add': { guard: 'canAddRow', actions: 'addRow' },
    'row.remove': { actions: 'removeRow' },
    'axis.toggleLink': { guard: 'canToggleLink', actions: 'toggleAxisLink' },
    'axis.swapSide': { guard: 'canSwapSide', actions: 'swapAxisSide' },
    'axis.moveTo': { guard: 'canMoveAxis', actions: 'moveAxis' },
    'axis.setLocks': { actions: 'setAxisLocks' },
    'axis.setAutoOpts': { actions: 'setAxisAutoOpts' },
    'axis.setFormat': { actions: 'setAxisFormat' },
    'axis.setRange': { guard: 'canSetAxisRange', actions: 'setAxisRange' },
    'axis.setAuto': { actions: 'setAxisAuto' },
  },
});
