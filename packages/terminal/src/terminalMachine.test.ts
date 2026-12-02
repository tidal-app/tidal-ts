import { describe, expect, it } from 'vitest';
import { createActor } from 'xstate';
import {
  configAxisId,
  configColumns,
  configSpecs,
  seriesDrawn,
  sourcesOf,
  type SeriesConfig,
} from '@tidal-ts/chart';
import { deriveId, isPairOp, opParams, studyPick, type DeriveSpec } from '@tidal-ts/core';
import {
  activeSlot,
  validLocks,
  outputAllowed,
  inputAllowed,
  dataColumnsAllowed,
  outputsAllowed,
  studyOutputChoices,
  canonRows,
  axisMoveAllowed,
  respecAllowed,
  studyChainTail,
  rowBlocks,
  terminalMachine,
  type MetricEntry,
  type PresetStorage,
  type RowState,
  type TerminalPreset,
  studyOfferable,
  compareFnAllowed,
  MAX_ROWS,
  PRESET_SLOTS,
  type PresetSet,
} from './terminalMachine.js';

// Ids are the ENGINE's (`specId`, via deriveId) — computed, never hand-written,
// so a format change in @pond-ts/process can't silently diverge these tests
// from the machine. Composition NESTS: a study of a study embeds its parent's
// spec (the machine's studySpec does the same).
const RV_SPEC: DeriveSpec = { op: 'realizedVol', inputs: ['ccVar'] };
const RV = deriveId(RV_SPEC);
const SMA20: DeriveSpec = { op: 'sma', inputs: ['iv21'], params: { period: 20 } };
const SMA50: DeriveSpec = { op: 'sma', inputs: ['iv21'], params: { period: 50 } };
const emaOf = (inner: DeriveSpec, period: number): DeriveSpec => ({
  op: 'ema',
  inputs: [inner],
  params: { period },
});
const RATIO_63_21: DeriveSpec = { op: 'ratio', inputs: ['iv63', 'iv21'] };
const RATIO_21_CMP: DeriveSpec = { op: 'ratio', inputs: ['iv21', 'cmp_iv21'] };

const CATALOG: MetricEntry[] = [
  {
    id: 'iv21',
    label: 'ATM Vol 21D',
    color: 'blue',
    unit: '%',
    source: 'vol',
    style: 'line',
    axis: 'L',
  },
  {
    id: 'iv63',
    label: 'ATM Vol 63D',
    color: 'teal',
    unit: '%',
    source: 'vol',
    style: 'line',
    axis: 'L',
  },
  {
    id: 'iv42',
    label: 'ATM Vol 42D',
    color: 'pink',
    unit: '%',
    source: 'vol',
    style: 'line',
    axis: 'L',
  },
  {
    id: 'price',
    label: 'Price',
    color: 'orange',
    unit: '$',
    source: 'price',
    style: 'line',
    axis: 'R',
    column: 'close',
  },
  {
    // A `variance`-unit vol metric — a different unit from the `%` vols, so a
    // travelling set of {variance source, % study} needs two sides.
    id: 'ccVar',
    label: 'Close-to-Close Variance',
    color: 'green',
    unit: 'variance',
    source: 'vol',
    style: 'line',
    axis: 'R',
  },
  {
    // A `count`-unit metric on the price feed — lets a test fill a row's second
    // side so no axis is free for an incoming `%` series.
    id: 'volume',
    label: 'Volume',
    color: 'teal',
    unit: 'count',
    source: 'price',
    style: 'bar',
    axis: 'L',
    column: 'volume',
  },
  {
    // A derived catalog metric (the realized-vol line): its column is induced from
    // `derive`, not read raw — the spec must reach the live config.
    id: RV,
    label: 'Realized Vol (cc)',
    color: 'rose',
    unit: '%',
    source: 'vol',
    style: 'line',
    axis: 'L',
    column: RV,
    derive: RV_SPEC,
  },
];

/** A seed config named by its COLUMN. Its identity is minted here in a shape the
 *  machine never produces (`seed:iv21` vs `s-3`), which is the point: a test
 *  passes `idOf(column)` when it means identity, so anything that quietly used a
 *  column as an id — or the reverse — fails instead of coincidentally working. */
const cfg = (column: string, over: Partial<SeriesConfig> = {}): SeriesConfig => ({
  id: `seed:${column}`,
  column,
  label: column,
  color: 'blue',
  axis: 'L',
  style: 'line',
  visible: true,
  value: null,
  unit: '%',
  source: 'vol',
  ...over,
});

const initialRows = (): RowState[] => [
  { id: 'top', height: 0, configs: [cfg('iv21')] },
  {
    id: 'bottom',
    height: 150,
    configs: [cfg('price', { unit: '$', axis: 'R', source: 'price', column: 'close' })],
  },
];

function fakeStorage() {
  const saved: (TerminalPreset | null)[][] = [];
  const storage: PresetStorage = {
    loadPresets: () => Array.from({ length: PRESET_SLOTS }, () => null),
    savePresets: (_set, p) => saved.push(p),
    loadActive: () => null,
    saveActive: () => {},
  };
  return { storage, saved };
}

/** The colour keys a host hands out — the machine has no palette of its own
 *  (a host's chart resolves whatever keys it chooses; this is what Tidal's does). */
const PALETTE = ['blue', 'amber', 'teal', 'pink', 'green', 'purple', 'orange', 'rose'] as const;

function start(
  rows: RowState[] = initialRows(),
  palette: readonly string[] = PALETTE,
  spreadColor?: string,
) {
  const { storage, saved } = fakeStorage();
  const actor = createActor(terminalMachine, {
    input: { initialRows: rows, catalog: CATALOG, storage, palette, spreadColor },
  });
  actor.start();
  const ctx = () => actor.getSnapshot().context;
  // What is ON the chart, in draw order — the COLUMNS, since that is what a
  // config computes and what these assertions are about. Identity is minted and
  // opaque (`s-3`), so a test that needs to send an event or check a pointer
  // goes through `idOf`.
  const cols = () => ctx().rows.flatMap((r) => r.configs.map((c) => c.column));
  const idOf = (column: string) =>
    ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === column)?.id ?? `no-config-for:${column}`;
  /** How the PICKER actually names a pair leg (mirrors `pairMetrics` in
   *  TimeSeriesTerminal): a seated DERIVED series by its config id, and a raw metric by
   *  its CATALOG id — raw legs need not be seated at all, so the menu lists the
   *  catalog entry whether or not a config is showing it. The machine is
   *  responsible for resolving that catalog id back to the seat (`legSeat`). */
  const leg = (column: string) => {
    const seated = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === column);
    return seated?.derive ? seated.id : column;
  };
  return { actor, saved, ctx, cols, idOf, leg };
}

/** The seated config computing `column` — the assertion workhorse. Columns name
 *  what a series COMPUTES, which is what these tests are about; identity is
 *  minted and deliberately unreadable. */
const find = (ctx: () => { rows: RowState[] }, column: string) =>
  ctx()
    .rows.flatMap((r) => r.configs)
    .find((c) => c.column === column)!;

describe('terminalMachine', () => {
  it('adds a compatible series to its source row, expanding it', () => {
    const { actor, cols, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    // Front→back list ⇒ a fresh add leads its row (visible, not buried).
    expect(cols()).toEqual(['iv63', 'iv21', 'close']);
    expect(ctx().expanded).toBe(idOf('iv63')); // …its controls open for tuning
    expect(ctx().selected).toBeNull(); // …but the app selection is untouched
  });

  it('adds a metric that is ALREADY on the chart, as a second series', () => {
    // This asserted the opposite until 2026-08-25 — "no-op (guard blocks it)" —
    // on the reasoning that two configs reading one column are one line drawn
    // twice. A series now carries an editable censor and an appendable study
    // chain, so a second copy is the first move of a comparison (censored vs
    // uncensored, raw vs its own average) rather than a redundant line.
    const { actor, cols, ctx } = start();
    actor.send({ type: 'series.add', catalogId: 'iv21' }); // already present
    expect(cols()).toEqual(['iv21', 'iv21', 'close']);
    // Distinct IDENTITIES, which is what everything downstream keys on — the
    // column was never the identity.
    const vol = ctx().rows[0]!.configs;
    expect(new Set(vol.map((c) => c.id)).size).toBe(vol.length);
    // ...and distinct COLOURS, or the copy lands invisibly under the original.
    expect(vol[0]!.color).not.toBe(vol[1]!.color);
  });

  it('removes the row when its last metric is removed (keeping ≥1)', () => {
    const { actor, ctx, idOf } = start();
    // The top (vol) row holds only iv21; removing it drops the whole row.
    actor.send({ type: 'series.remove', id: idOf('iv21') });
    expect(ctx().rows.map((r) => r.id)).toEqual(['bottom']);
    // The last row is never removed, even when emptied.
    actor.send({ type: 'series.remove', id: idOf('close') });
    expect(ctx().rows.map((r) => r.id)).toEqual(['bottom']);
    expect(ctx().rows[0]!.configs).toHaveLength(0);
  });

  it('removes a series and clears a selection that pointed at it', () => {
    const { actor, cols, ctx, idOf } = start();
    actor.send({ type: 'select', id: idOf('close') }); // price row survives its removal? no — select price
    actor.send({ type: 'series.remove', id: idOf('iv21') });
    expect(cols()).toEqual(['close']);
    expect(ctx().selected).toBe(idOf('close')); // untouched — a different series was removed
    actor.send({ type: 'series.remove', id: idOf('close') });
    expect(ctx().selected).toBeNull(); // now the selected series is gone
  });

  it('expansion overrides but never replaces the app selection; collapse restores it', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'select', id: idOf('iv21') }); // app selection (legend)
    actor.send({ type: 'expand', id: idOf('close') }); // control-panel row opens
    expect(ctx().selected).toBe(idOf('iv21')); // app selection survives the expansion
    expect(ctx().expanded).toBe(idOf('close'));
    actor.send({ type: 'expand', id: null }); // collapse
    expect(ctx().expanded).toBeNull();
    expect(ctx().selected).toBe(idOf('iv21')); // emphasis falls back to it
    actor.send({ type: 'expand', id: idOf('close') });
    actor.send({ type: 'controls.close' }); // closing the panel drops the expansion
    expect(ctx().expanded).toBeNull();
    expect(ctx().selected).toBe(idOf('iv21'));
  });

  it('patches a series config (INK only — arrangement fields are type-excluded)', () => {
    const { actor, ctx, idOf } = start();
    actor.send({
      type: 'series.patch',
      id: idOf('iv21'),
      patch: { color: 'green', style: 'area' },
    });
    const c = ctx().rows[0]!.configs[0]!;
    expect(c.color).toBe('green');
    expect(c.style).toBe('area');
    // `axis`/`axisGroup` are NOT patchable: they name the axis a series sits on,
    // whose ids key `axisRanges`, so they move only through `axis.swapSide` /
    // `axis.toggleLink`, which keep the pins coherent. The compiler enforces
    // it — `patch: { axis: 'R' }` does not typecheck (PR #136 review, MEDIUM).
    expect(c.axis).toBe('L');
  });

  it('toggles visibility and drops a selection when the selected series is hidden', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'select', id: idOf('iv21') });
    actor.send({ type: 'series.toggleVisible', id: idOf('iv21') }); // hide the selected
    expect(ctx().rows[0]!.configs[0]!.visible).toBe(false);
    expect(ctx().selected).toBeNull();
  });

  it('opens and closes the controls popover', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'controls.open' });
    expect(ctx().controlsOpen).toBe(true);
    actor.send({ type: 'controls.close' });
    expect(ctx().controlsOpen).toBe(false);
  });

  it('saves a preset (persisted) and derives it active; selecting one applies its rows', () => {
    const { actor, saved, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'preset.save', slot: 0 });
    expect(saved.at(-1)?.[0]).toBeTruthy(); // persisted via storage
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0); // live === slot 0

    actor.send({ type: 'series.remove', id: idOf('iv63') }); // diverge → custom
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBeNull();

    actor.send({ type: 'preset.select', slot: 0 }); // re-apply
    expect(ctx().rows.flatMap((r) => r.configs.map((c) => c.column))).toEqual([
      'iv63',
      'iv21',
      'close',
    ]);
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0);
  });

  it("keeps two preset sets: a slot saved under one is not the other set's", () => {
    const writes: { set: PresetSet; presets: (TerminalPreset | null)[] }[] = [];
    const storage: PresetStorage = {
      loadPresets: () => Array.from({ length: PRESET_SLOTS }, () => null),
      savePresets: (set, presets) => writes.push({ set, presets }),
      loadActive: () => null,
      saveActive: () => {},
    };
    const actor = createActor(terminalMachine, {
      input: { initialRows: initialRows(), catalog: CATALOG, storage },
    });
    actor.start();
    const ctx = () => actor.getSnapshot().context;
    expect(ctx().presetSet).toBe('plain');
    expect(ctx().presets.plain).toHaveLength(PRESET_SLOTS);
    expect(ctx().presets.compare).toHaveLength(PRESET_SLOTS);

    actor.send({ type: 'preset.useSet', set: 'compare' });
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'preset.save', slot: 2 });
    expect(writes.at(-1)!.set).toBe('compare');
    expect(ctx().presets.compare[2]).toBeTruthy();
    expect(ctx().presets.plain.every((p) => p == null)).toBe(true);
    expect(activeSlot(ctx().presets.compare, ctx().rows)).toBe(2);

    // Back on the plain set: C3 is not there to apply, and the rows stay put.
    actor.send({ type: 'preset.useSet', set: 'plain' });
    const rows = ctx().rows;
    actor.send({ type: 'preset.select', slot: 2 });
    expect(ctx().rows).toBe(rows);
    // A set the machine does not know is refused.
    actor.send({ type: 'preset.useSet', set: 'other' as PresetSet });
    expect(ctx().presetSet).toBe('plain');
  });

  it('starts on the set the host names', () => {
    const { storage } = fakeStorage();
    const actor = createActor(terminalMachine, {
      input: { initialRows: initialRows(), catalog: CATALOG, storage, initialPresetSet: 'compare' },
    });
    actor.start();
    expect(actor.getSnapshot().context.presetSet).toBe('compare');
  });

  it('commits row heights on drag-end', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'layout.setRowHeights', heights: { bottom: 220 } });
    expect(ctx().rows.find((r) => r.id === 'bottom')?.height).toBe(220);
    expect(ctx().rows.find((r) => r.id === 'top')?.height).toBe(0); // untouched
  });

  it('adds and removes rows (never below one) with non-colliding ids', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'row.add' });
    expect(ctx().rows).toHaveLength(3);
    // A fresh row is a FIXED strip (height > 0), not a second flex/remainder row —
    // so exactly one row (the seed's top) flexes and a seam drag stays local.
    expect(ctx().rows.at(-1)!.height).toBeGreaterThan(0);
    expect(ctx().rows.filter((r) => r.height === 0)).toHaveLength(1);
    actor.send({ type: 'row.remove', id: 'bottom' });
    expect(ctx().rows.map((r) => r.id)).toEqual(['top', 'row-2']);
    // The counter is monotonic — a second add can't reuse `row-2` after a remove.
    actor.send({ type: 'row.add' });
    expect(ctx().rows.map((r) => r.id)).toEqual(['top', 'row-2', 'row-3']);
  });

  it('mints a fresh config id per add — never reused, never a column', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    const first = idOf('iv63');
    expect(first).not.toBe('iv63'); // identity is NOT the catalog id / column
    actor.send({ type: 'series.remove', id: first });
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // same metric again
    expect(idOf('iv63')).not.toBe(first); // monotonic, like the row counter
    const ids = ctx().rows.flatMap((r) => r.configs.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('reads stored presets as exactly PRESET_SLOTS slots, whatever storage holds', () => {
    const kept: TerminalPreset = { rows: initialRows() };
    const storage: PresetStorage = {
      // An older build's five slots, a list that is too long, and junk.
      loadPresets: (set) =>
        (set === 'plain'
          ? [kept, null, null, null, null]
          : 'junk') as unknown as (TerminalPreset | null)[],
      savePresets: () => {},
      loadActive: () => null,
      saveActive: () => {},
    };
    const actor = createActor(terminalMachine, {
      input: { initialRows: initialRows(), catalog: CATALOG, storage },
    });
    actor.start();
    const { presets } = actor.getSnapshot().context;
    expect(presets.plain).toHaveLength(PRESET_SLOTS);
    expect(presets.plain[0]).toBe(kept);
    expect(presets.plain.slice(1).every((p) => p === null)).toBe(true);
    expect(presets.compare).toEqual(Array.from({ length: PRESET_SLOTS }, () => null));

    const long: PresetStorage = {
      ...storage,
      loadPresets: () =>
        [...Array.from({ length: 9 }, () => kept), { nope: 1 }] as unknown as TerminalPreset[],
    };
    const a2 = createActor(terminalMachine, {
      input: { initialRows: initialRows(), catalog: CATALOG, storage: long },
    });
    a2.start();
    expect(a2.getSnapshot().context.presets.plain).toHaveLength(PRESET_SLOTS);
  });

  it('saving into a short stored list leaves no holes', () => {
    const writes: (TerminalPreset | null)[][] = [];
    const storage: PresetStorage = {
      loadPresets: () => [],
      savePresets: (_set, presets) => writes.push(presets),
      loadActive: () => null,
      saveActive: () => {},
    };
    const actor = createActor(terminalMachine, {
      input: { initialRows: initialRows(), catalog: CATALOG, storage },
    });
    actor.start();
    actor.send({ type: 'preset.save', slot: 4 });
    const saved = writes.at(-1)!;
    expect(saved).toHaveLength(PRESET_SLOTS);
    expect(Object.keys(saved)).toHaveLength(PRESET_SLOTS); // no sparse holes
    expect(saved[4]).toBeTruthy();
  });

  it('re-seeds the id counter above an applied preset (no collision with its configs)', () => {
    // A STORED preset was minted in an earlier session, so its ids can sit well
    // above this actor's counter (seeded from two rows here). Applying it must
    // push the counter past them, or the next add hands out an id the applied
    // preset already occupies and two configs share one identity.
    const stored: TerminalPreset = {
      rows: [
        { id: 'top', height: 0, configs: [{ ...cfg('iv21'), id: 's-9' }] },
        { id: 'bottom', height: 150, configs: [] },
      ],
    };
    const storage: PresetStorage = {
      loadPresets: (set) => (set === 'plain' ? [stored, null, null, null, null, null] : []),
      savePresets: () => {},
      loadActive: () => null,
      saveActive: () => {},
    };
    const actor = createActor(terminalMachine, {
      input: { initialRows: initialRows(), catalog: CATALOG, storage },
    });
    actor.start();
    const ctx = () => actor.getSnapshot().context;
    actor.send({ type: 'preset.select', slot: 0 });
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    const ids = ctx().rows.flatMap((r) => r.configs.map((c) => c.id));
    expect(ids).toContain('s-9');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('caps rows at MAX_ROWS (3) — a fourth add is a no-op', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'row.add' }); // 2 → 3
    expect(ctx().rows).toHaveLength(3);
    actor.send({ type: 'row.add' }); // blocked by canAddRow
    expect(ctx().rows).toHaveLength(3);
  });

  it('clears a selection that pointed into a removed row (but spares others)', () => {
    const a = start();
    a.actor.send({ type: 'select', id: a.idOf('close') }); // price lives in the bottom row
    a.actor.send({ type: 'row.remove', id: 'bottom' });
    expect(a.ctx().selected).toBeNull(); // its series is gone for good

    const b = start();
    const iv21 = b.idOf('iv21'); // top row — untouched by the remove
    b.actor.send({ type: 'select', id: iv21 });
    b.actor.send({ type: 'row.remove', id: 'bottom' });
    expect(b.ctx().selected).toBe(iv21);
  });

  it('adds a study of a series (layered on its row, expanded), and a second copy too', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const studyId = deriveId(SMA20);
    // A study reads OVER its source ⇒ directly in front of it in the list.
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([studyId, 'iv21']);
    const study = ctx().rows[0]!.configs.find((c) => c.column === studyId)!;
    expect(study.derive).toEqual(SMA20);
    expect(study.unit).toBe('%'); // inherits the target's unit + axis
    expect(study.column).toBe(studyId); // the column IS the derived output…
    expect(study.id).not.toBe(studyId); // …and the identity is minted, not the spec
    expect(ctx().expanded).toBe(study.id); // opens its controls for tuning
    // The same spec again is a SECOND config, not a no-op (Peter, 2026-09-28:
    // "it's up to them to make it make sense, not us") — each copy can grow a
    // chain of its own. They share the COLUMN, because they compute the same
    // numbers; they are told apart by id, and each records the config it is on.
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const smas = ctx().rows[0]!.configs.filter((c) => c.column === studyId);
    expect(smas).toHaveLength(2);
    expect(new Set(smas.map((c) => c.id)).size).toBe(2);
    for (const s of smas) expect(s.parentIds).toEqual([idOf('iv21')]);
  });

  it('changes a study period in place — the COLUMN moves, the identity does not', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const oldCol = deriveId(SMA20);
    const id = idOf(oldCol); // the identity, captured BEFORE the edit
    actor.send({ type: 'series.patch', id, patch: { color: 'green' } });
    actor.send({ type: 'select', id }); // app-select it as well as expanded
    expect(ctx().expanded).toBe(id);

    actor.send({ type: 'series.setStudyParam', id, name: 'period', value: 50 });
    const newCol = deriveId(SMA50);
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([newCol, 'iv21']);
    const study = ctx().rows[0]!.configs.find((c) => c.derive)!;
    expect(study.derive!.params?.period).toBe(50);
    expect(study.column).toBe(newCol); // the column re-encodes the new spec…
    expect(study.id).toBe(id); // …while the identity stands still (the split)
    expect(study.color).toBe('green'); // user override survives the re-spec
    expect(study.label).toBe('iv21 · SMA(50)'); // base (row config's label) + new op·period
    // Both pointers hold WITHOUT any re-pointing: they name an identity that
    // never moved. Before the split this needed `repointAfterRespec` to chase
    // the new spec id, and anything else keyed to the config (colour, axis
    // membership, range pins) simply lost its entry.
    expect(ctx().expanded).toBe(id);
    expect(ctx().selected).toBe(id);
  });

  it('re-specs a nested study without losing its parent segment from the label', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const a = deriveId(SMA20);
    actor.send({ type: 'series.addStudy', targetId: idOf(a), op: 'ema', period: 20 });
    const b = deriveId(emaOf(SMA20, 20));
    expect(ctx().rows[0]!.configs.find((c) => c.column === b)!.label).toBe(
      'iv21 · SMA(20) · EMA(20)',
    );
    // Re-period the OUTER study — its label keeps the inner `· SMA(20)` segment
    // (the re-spec swaps only its own trailing op·period, not the whole lineage).
    actor.send({ type: 'series.setStudyParam', id: idOf(b), name: 'period', value: 50 });
    const study = ctx().rows[0]!.configs.find((c) => c.column === deriveId(emaOf(SMA20, 50)))!;
    expect(study.label).toBe('iv21 · SMA(20) · EMA(50)');
  });

  it('re-specs a MULTI-PARAM study without dropping the param it did not touch', () => {
    // The single-param version of this test passes whatever `respecPeriod` does
    // to the label, because `OP(period)` and `studyTag` agree when there is only
    // one param. A band is where they diverge: the label says
    // `BOLLINGER(20, 2)`, so a suffix built by hand off `params.period` reads
    // `BOLLINGER(20)`, matches nothing, and the fallback collapses the parent
    // segment AND drops `stdDev` — the exact failure `studyTag` exists to stop,
    // reappearing on the user's next edit.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 10 });
    const sma = deriveId({ op: 'sma', inputs: ['iv21'], params: { period: 10 } });
    actor.send({ type: 'series.addStudy', targetId: idOf(sma), op: 'bollinger', period: 20 });
    const band = {
      op: 'bollinger' as const,
      inputs: [{ op: 'sma' as const, inputs: ['iv21'], params: { period: 10 } }],
      params: { period: 20, stdDev: 2 },
    };
    expect(ctx().rows[0]!.configs.find((c) => c.column === deriveId(band))!.label).toBe(
      'iv21 · SMA(10) · BOLLINGER(20, 2)',
    );

    actor.send({
      type: 'series.setStudyParam',
      id: idOf(deriveId(band)),
      name: 'period',
      value: 30,
    });
    const tuned = { ...band, params: { period: 30, stdDev: 2 } };
    const study = ctx().rows[0]!.configs.find((c) => c.column === deriveId(tuned))!;
    // Both params survive, and so does the parent pipeline segment.
    expect(study.label).toBe('iv21 · SMA(10) · BOLLINGER(30, 2)');
  });

  it('does not re-period a pointwise derived metric (no period to change)', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: RV });
    // The realized-vol line's derive has empty params — the guard must reject a
    // period change (it isn't a windowed study), leaving its id untouched.
    actor.send({ type: 'series.setStudyParam', id: idOf(RV), name: 'period', value: 50 });
    expect(
      ctx()
        .rows.flatMap((r) => r.configs)
        .some((c) => c.column === RV),
    ).toBe(true);
  });

  it('round-trips a derived catalog metric through preset save + re-apply', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: RV });
    actor.send({ type: 'preset.save', slot: 0 });
    actor.send({ type: 'series.remove', id: idOf(RV) }); // diverge → custom
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBeNull();
    actor.send({ type: 'preset.select', slot: 0 }); // re-apply
    const rv = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === RV);
    expect(rv?.derive).toEqual(RV_SPEC);
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0); // identity restored
  });

  it('rejects a period change that is invalid or unchanged — and allows one that coincides', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const id20 = deriveId(SMA20);
    for (const bad of [1, 2.5, 20])
      actor.send({ type: 'series.setStudyParam', id: idOf(id20), name: 'period', value: bad });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([id20, 'iv21']); // untouched

    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 50 });
    const id50 = deriveId(SMA50);
    const fifty = idOf(id50);
    // Retuning it ONTO the other study's period now lands. It used to be
    // refused as a collision — "one column, one config" — and that is the rule
    // TDL-CMPDUP retires: two configs may compute the same thing, and it is the
    // user's to decide whether that makes sense (Peter, 2026-09-28).
    actor.send({ type: 'series.setStudyParam', id: fifty, name: 'period', value: 20 });
    const byId = ctx().rows[0]!.configs.find((c) => c.id === fifty)!;
    expect(byId.column).toBe(id20);
    expect(ctx().rows[0]!.configs.filter((c) => c.column === id20)).toHaveLength(2);
  });

  it("PROPAGATES a period change to the studies built on it (they don't strand)", () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const a = deriveId(SMA20);
    actor.send({ type: 'series.addStudy', targetId: idOf(a), op: 'ema', period: 20 });
    // Each study inserts in front of its target ⇒ the chain stacks outermost-first.
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([
      deriveId(emaOf(SMA20, 20)),
      a,
      'iv21',
    ]);
    const [emaId, smaId] = ctx().rows[0]!.configs.map((c) => c.id);

    // The EMA nests a COPY of the SMA's spec, so re-speccing the SMA moves the
    // column the EMA is built on. It used to be deleted for that; now its spec
    // is rewritten to nest the new one and it follows the edit.
    actor.send({ type: 'series.setStudyParam', id: idOf(a), name: 'period', value: 50 });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([
      deriveId(emaOf(SMA50, 20)),
      deriveId(SMA50),
      'iv21',
    ]);
    // Same configs throughout — nothing was removed and nothing was re-minted,
    // so every override, pin and pointer on them still applies.
    expect(ctx().rows[0]!.configs.map((c) => c.id)).toEqual([emaId, smaId, idOf('iv21')]);
    // The EDITED study's own label is re-read; a DEPENDENT's is not, and goes
    // stale. Patching that text is not recoverable — a source's label is
    // routinely a substring of a sibling's, so the swap lands on the wrong
    // segment (PR #140 review, HIGH). Rebuilding one from its spec is
    // TDL-LINEAGE. Pinned so the day labels become structural, this flips.
    expect(ctx().rows[0]!.configs[1]!.label).toBe('iv21 · SMA(50)');
    expect(ctx().rows[0]!.configs[0]!.label).toBe('iv21 · SMA(20) · EMA(20)');
  });

  it('allows a period change whose propagation makes two chains compute the same', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 50 });
    actor.send({ type: 'series.addStudy', targetId: idOf(deriveId(SMA20)), op: 'ema', period: 20 });
    actor.send({ type: 'series.addStudy', targetId: idOf(deriveId(SMA50)), op: 'ema', period: 20 });
    // Pushing SMA(20) to 50 makes BOTH chains compute the same two things.
    // That was refused — "one column, one config", a considered rule (PR #140
    // review, MEDIUM) — and it is the rule TDL-CMPDUP reverses on Peter's
    // principle that it is the user's to make it make sense (2026-09-28). The
    // two chains stay distinct configs, told apart by id and recorded parent.
    const target = idOf(deriveId(SMA20));
    const scope = ctx();
    expect(respecAllowed(scope, target, 'period', 50)).toBe(true);
    actor.send({ type: 'series.setStudyParam', id: target, name: 'period', value: 50 });
    const cols = ctx().rows[0]!.configs.map((c) => c.column);
    expect(cols.filter((c) => c === deriveId(SMA50))).toHaveLength(2);
    expect(cols.filter((c) => c === deriveId(emaOf(SMA50, 20)))).toHaveLength(2);
    expect(respecAllowed(scope, target, 'period', 100)).toBe(true); // nothing computes that yet
    expect(respecAllowed(scope, target, 'period', 20)).toBe(false); // unchanged
    expect(respecAllowed(scope, target, 'period', 1)).toBe(false); // below the bar-count floor
    expect(respecAllowed(scope, idOf('iv21'), 'period', 50)).toBe(false); // not a windowed study
  });

  it("guards a FRACTIONAL param on its own declared bounds, not on period's", () => {
    // Every existing guard assertion uses `period`, so none of them would notice
    // a rule that only holds for integers. `stdDev` is `num`, legal 0.1–10, and
    // the old check (`Number.isInteger(period) && >= 2`) would have refused all
    // of it (PR #181 review, MEDIUM: verify covered none of the new behaviour).
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'bollinger', period: 20 });
    const band = { op: 'bollinger' as const, inputs: ['iv21'], params: { period: 20, stdDev: 2 } };
    const target = idOf(deriveId(band));
    const scope = ctx();

    expect(respecAllowed(scope, target, 'stdDev', 2.5)).toBe(true); // fractional + legal
    expect(respecAllowed(scope, target, 'stdDev', 2)).toBe(false); // unchanged
    expect(respecAllowed(scope, target, 'stdDev', 0)).toBe(false); // below min
    expect(respecAllowed(scope, target, 'stdDev', 99)).toBe(false); // above max
    expect(respecAllowed(scope, target, 'stdDev', Number.NaN)).toBe(false);
    // A param the op does not DECLARE is not a narrow edit — it is a spec the
    // registry rejects, and must be refused before it can mint an id.
    expect(respecAllowed(scope, target, 'nonesuch', 3)).toBe(false);
    expect(respecAllowed(scope, target, 'stdDev', 2.5)).toBe(true);

    // …and committing it moves the identity and keeps the other param.
    actor.send({ type: 'series.setStudyParam', id: target, name: 'stdDev', value: 2.5 });
    const tuned = deriveId({ ...band, params: { period: 20, stdDev: 2.5 } });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toContain(tuned);
  });

  it('carries a derived catalog metric spec onto its live config (the realized-vol line)', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'series.add', catalogId: RV });
    const rv = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === RV);
    expect(rv?.derive).toEqual(RV_SPEC);
    expect(rv?.column).toBe(RV); // reads its own induced column
  });

  it('cascade-removes dependent studies when their source study is removed (no strand)', () => {
    const { actor, ctx, idOf } = start();
    // A nested strand: SMA of iv21 (A), then EMA of A (B) — B is reachable because
    // A expands + shows its own +Study affordance.
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const a = deriveId(SMA20);
    actor.send({ type: 'series.addStudy', targetId: idOf(a), op: 'ema', period: 20 });
    const b = deriveId(emaOf(SMA20, 20));
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([b, a, 'iv21']);
    expect(ctx().expanded).toBe(idOf(b));
    // Removing A must take B with it — B's source column vanishes with A, so B would
    // otherwise linger invisible + unremovable, pinning the terminal to "custom".
    actor.send({ type: 'series.remove', id: idOf(a) });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual(['iv21']);
    expect(ctx().expanded).toBeNull(); // the phantom expansion is cleared too
  });

  it('keeps a study of a raw column when that raw series is removed (the column persists)', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const a = deriveId(SMA20);
    // iv21 is a raw data column — removing its *config* doesn't drop the column, so
    // sma(iv21) still resolves + draws. Only a study of a *study* cascades.
    actor.send({ type: 'series.remove', id: idOf('iv21') });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual([a]);
  });

  it('tracks split-color fields in preset identity (a rise-color patch reads custom)', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'preset.save', slot: 0 });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0);
    // Patching a split-coloring field diverges from the saved preset — canonRows
    // must see colorMode / riseColor / fallColor.
    actor.send({ type: 'series.patch', id: idOf('close'), patch: { colorMode: 'split' } });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBeNull();
    actor.send({ type: 'preset.select', slot: 0 }); // re-apply restores identity
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0);
    actor.send({ type: 'series.patch', id: idOf('close'), patch: { riseColor: 'teal' } });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBeNull();
  });

  it('orders a series within its row (front/up/down/back), clamped at the ends', () => {
    // Three metrics in the vol row: iv21, iv63, then the realized-vol line.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'series.add', catalogId: RV });
    const rv = RV; // the realized-vol COLUMN — `idOf(rv)` is its identity
    const top = () => ctx().rows[0]!.configs.map((c) => c.column);
    // Adds prepend, so the most recent leads (front→back list).
    expect(top()).toEqual([rv, 'iv63', 'iv21']);

    // index 0 paints on top; `back` sends it under everything.
    actor.send({ type: 'series.order', id: idOf(rv), to: 'back' });
    expect(top()).toEqual(['iv63', 'iv21', rv]);
    actor.send({ type: 'series.order', id: idOf(rv), to: 'up' });
    expect(top()).toEqual(['iv63', rv, 'iv21']);
    actor.send({ type: 'series.order', id: idOf(rv), to: 'down' });
    expect(top()).toEqual(['iv63', 'iv21', rv]);
    actor.send({ type: 'series.order', id: idOf(rv), to: 'front' });
    expect(top()).toEqual([rv, 'iv63', 'iv21']);
    // Clamped, not wrapped: stepping past an end is a no-op.
    actor.send({ type: 'series.order', id: idOf(rv), to: 'up' });
    expect(top()).toEqual([rv, 'iv63', 'iv21']);
    actor.send({ type: 'series.order', id: idOf('iv21'), to: 'down' });
    expect(top()).toEqual([rv, 'iv63', 'iv21']);
  });

  it('reindexes to an absolute slot (the drag drop) and clamps out-of-range', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    const top = () => ctx().rows[0]!.configs.map((c) => c.column);
    actor.send({ type: 'series.reindex', id: idOf('iv63'), index: 0 });
    expect(top()).toEqual(['iv63', 'iv21']);
    actor.send({ type: 'series.reindex', id: idOf('iv63'), index: 99 }); // clamped to last
    expect(top()).toEqual(['iv21', 'iv63']);
  });

  it('order changes preset identity (draw order is part of the saved view)', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'preset.save', slot: 0 });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0);
    actor.send({ type: 'series.order', id: idOf('iv63'), to: 'back' });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBeNull(); // reads custom
    actor.send({ type: 'preset.select', slot: 0 });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual(['iv63', 'iv21']);
  });

  it('moves a series to another row, onto a compatible axis, at the front', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.moveToRow', id: idOf('iv21'), rowId: 'bottom' });
    // The vol row emptied ⇒ pruned (no empty rows); iv21 leads the bottom row.
    expect(ctx().rows.map((r) => r.id)).toEqual(['bottom']);
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual(['iv21', 'close']);
    // Price holds `$` on R, so the `%` vol series takes the free L side.
    expect(ctx().rows[0]!.configs.find((c) => c.column === 'iv21')!.axis).toBe('L');
  });

  it('rejects a cross-row move the target row has no axis for', () => {
    const { actor, ctx, idOf } = start();
    // Fill the bottom row's other side with a second unit so nothing is free:
    // price ($ on R) + volume (count on L) leaves no side for a `%` series.
    actor.send({ type: 'series.add', catalogId: 'volume', rowId: 'bottom' });
    actor.send({ type: 'series.moveToRow', id: idOf('iv21'), rowId: 'bottom' });
    expect(
      ctx()
        .rows.find((r) => r.id === 'top')
        ?.configs.map((c) => c.column),
    ).toEqual(['iv21']);
  });

  it('leaves an independently-added derived catalog metric behind on a move', () => {
    // `realizedVol(ccVar)` reads ccVar's COLUMN but was added on its own — moving
    // ccVar must not drag it to another row (it did, which also demanded a second
    // axis the target lacked and stranded the row; PR #119 review). Only studies
    // travel.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'ccVar' });
    actor.send({ type: 'series.add', catalogId: RV });
    actor.send({ type: 'series.moveToRow', id: idOf('ccVar'), rowId: 'bottom' });
    const top = ctx().rows.find((r) => r.id === 'top')!;
    const bottom = ctx().rows.find((r) => r.id === 'bottom')!;
    expect(bottom.configs.map((c) => c.column)).toContain('ccVar');
    expect(top.configs.map((c) => c.column)).toContain(RV); // stayed
    // …and the target row kept one unit per side (variance L, price $ R).
    expect(bottom.configs.find((c) => c.column === 'ccVar')!.axis).toBe('L');
    expect(bottom.configs.find((c) => c.column === 'close')!.axis).toBe('R');
  });

  it('seats each traveller on its own compatible side (folding members as it goes)', () => {
    // A `%` series + its `%` study both move onto a row holding only `$` on R:
    // both fit on L (same unit shares a side), and neither collides with price.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    actor.send({ type: 'series.moveToRow', id: idOf('iv21'), rowId: 'bottom' });
    const row = ctx().rows.find((r) => r.id === 'bottom')!;
    const axisOf = (column: string) => row.configs.find((c) => c.column === column)!.axis;
    expect(axisOf('iv21')).toBe('L');
    expect(axisOf(deriveId(SMA20))).toBe('L');
    expect(axisOf('close')).toBe('R');
  });

  it('adds a metric at the FRONT and a study in front of its source', () => {
    // Front→back list: a fresh add must be visible, not buried at the back.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual(['iv63', 'iv21']);
    // A study reads OVER its source ⇒ it lands directly in front of it.
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual(['iv63', deriveId(SMA20), 'iv21']);
  });

  it('carries a study along when its source series moves rows', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const study = deriveId(SMA20);
    actor.send({ type: 'series.moveToRow', id: idOf('iv21'), rowId: 'bottom' });
    const bottom = ctx().rows.find((r) => r.id === 'bottom')!;
    // Both travelled — a study must never strand on a row without its source.
    expect(bottom.configs.map((c) => c.column)).toEqual([study, 'iv21', 'close']);
  });

  it('adds a series into a specific row when given a rowId (the per-row [+] Metric)', () => {
    const { actor, ctx } = start();
    // A bare add routes iv63 to its source (vol) row — the top. With an explicit
    // rowId it lands in that row instead (its `%` takes the bottom row's free L
    // axis, beside price on R).
    actor.send({ type: 'series.add', catalogId: 'iv63', rowId: 'bottom' });
    expect(
      ctx()
        .rows.find((r) => r.id === 'bottom')
        ?.configs.map((c) => c.column),
    ).toEqual(['iv63', 'close']);
    expect(
      ctx()
        .rows.find((r) => r.id === 'top')
        ?.configs.map((c) => c.column),
    ).toEqual(['iv21']);
  });
});

describe('series.addPair (TDL-PAIR)', () => {
  it("resolves a leg named by CATALOG id to the config seating it, in that config's row", () => {
    // The picker names a raw leg by its catalog id, which before the identity
    // split happened to equal the seated config's id. Matching only on `c.id`
    // afterwards found no seat, so every raw-leg spread fell through to
    // `rowForSource` — the FIRST row carrying that source (PR #139 review,
    // HIGH). Two vol rows make the difference visible.
    const { actor, ctx } = start([
      { id: 'top', height: 0, configs: [cfg('iv21')] },
      { id: 'middle', height: 150, configs: [cfg('iv63')] },
    ]);
    actor.send({
      type: 'series.addPair',
      a: { metricId: 'iv63' }, // the catalog id, exactly as the picker sends it
      b: { metricId: 'iv21' },
      op: 'ratio',
    });
    const spread = deriveId(RATIO_63_21);
    // In front of leg A, on leg A's OWN row — not at the front of `top`.
    expect(ctx().rows[1]!.configs.map((c) => c.column)).toEqual([spread, 'iv63']);
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toEqual(['iv21']);
    // …and the leg's label comes from the SEAT (the fixture names it by column),
    // not from the catalog entry it was picked from.
    expect(ctx().rows[1]!.configs[0]!.label).toBe('iv63 / iv21');
  });

  it('inserts the spread in front of leg A, unitless, expanded for tuning', () => {
    const { actor, cols, ctx, idOf, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // second % leg
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });

    const id = deriveId(RATIO_63_21);
    // In front of leg A — the spread is the signal and reads over its legs.
    expect(cols()).toEqual([id, 'iv63', 'iv21', 'close']);
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === id)!;
    expect(spread.unit).toBe(''); // a ratio is unitless ⇒ its own scale
    expect(spread.derive).toEqual(RATIO_63_21);
    // Labels come from the LEG CONFIGS (the seed fixture labels iv21 by id).
    expect(spread.label).toBe('ATM Vol 63D / iv21');
    expect(ctx().expanded).toBe(idOf(id));

    // A diff of like units keeps the unit (still reads in %).
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'diff',
    });
    const diff = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === deriveId({ op: 'diff', inputs: ['iv63', 'iv21'] }))!;
    expect(diff.unit).toBe('%');
  });

  it('guards: legs must exist and differ — and a second copy is allowed', () => {
    const { actor, cols, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    const before = cols();

    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv63') },
      op: 'ratio',
    }); // same leg
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('nope') },
      op: 'ratio',
    }); // missing leg
    // (Two sources may meet now — see 'series.addPair across two data sources'.)
    expect(cols()).toEqual(before);

    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    }); // the same spread again — seated twice now, as a study may be
    expect(cols().filter((i) => i === deriveId(RATIO_63_21))).toHaveLength(2);
  });
});

describe('series.addPair with a compare-bound B leg (TDL-PAIR stage 1)', () => {
  it('allows the same metric across entities, prefixes source2, labels the role', () => {
    const { actor, cols, ctx, leg } = start();
    // Same leg twice, same entity: still refused…
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    expect(cols()).toEqual(['iv21', 'close']);
    // …but across entities it is the canonical case (iv21 vs compare's iv21).
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare' },
      op: 'ratio',
    });

    const id = deriveId(RATIO_21_CMP);
    expect(cols()).toEqual([id, 'iv21', 'close']);
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === id)!;
    expect(spread.derive).toEqual(RATIO_21_CMP);
    expect(spread.label).toBe('iv21 / iv21 (cmp)');

    // The role-bound spec is one COLUMN — and a second copy of it is allowed,
    // like any other, because configs are told apart by id.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare' },
      op: 'ratio',
    });
    expect(cols().filter((i) => i === id)).toHaveLength(2);
  });
});

describe('series.addPair with a leg PINNED to a symbol', () => {
  it('reads the leg on that symbol, studies included, and names it', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const sma = idOf(deriveId(SMA20));
    actor.send({
      type: 'series.addPair',
      a: { metricId: sma },
      b: { metricId: sma, entity: 'compare', symbol: 'SPY' },
      op: 'ratio',
    });
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'ratio')!;
    expect(spread.derive!.inputs).toEqual([SMA20, { ...SMA20, inputs: ['cmp_@SPY_iv21'] }]);
    expect(spread.label).toMatch(/\(SPY\)$/);
  });

  it('an unjoined pinned leg is named by its ticker, not the role', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare', symbol: 'SPY' },
      op: 'none',
    });
    const b = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === 'cmp_@SPY_iv21')!;
    expect(b.label).toMatch(/\(SPY\)$/);
  });

  it('refuses to pin a leg that already reads the comparison', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare' },
      op: 'ratio',
    });
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'ratio')!;
    const before = ctx().rows;
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: spread.id, entity: 'compare', symbol: 'SPY' },
      op: 'diff',
    });
    expect(ctx().rows).toBe(before);
  });

  it('refuses a name a column cannot carry, and a pinned primary leg', () => {
    const { actor, ctx, leg } = start();
    const before = ctx().rows;
    for (const b of [
      { metricId: leg('iv21'), entity: 'compare' as const, symbol: 'A_B' },
      { metricId: leg('iv21'), symbol: 'SPY' },
    ])
      actor.send({ type: 'series.addPair', a: { metricId: leg('iv21') }, b, op: 'ratio' });
    expect(ctx().rows).toBe(before);
  });
});

describe('series.addPair with unseated catalog legs', () => {
  it('builds a spread from two metrics that are not on the chart', () => {
    const { actor, cols, leg } = start();
    // iv63 is in the CATALOG but not seated; iv21 is seated. Neither needs to
    // be: the source series carries every raw catalog column.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    // The spread lands at the front of leg A's SOURCE row; the legs are NOT
    // auto-added.
    expect(cols()).toEqual([deriveId(RATIO_63_21), 'iv21', 'close']);
  });

  it('refuses an unseated DERIVED catalog leg (its column is config-borne)', () => {
    const { actor, cols, leg } = start([
      { id: 'top', height: 0, configs: [] },
      { id: 'bottom', height: 150, configs: [] },
    ]);
    // No configs at all: raw catalog legs still resolve…
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'diff',
    });
    expect(cols()).toContain(deriveId({ op: 'diff', inputs: ['iv63', 'iv21'] }));
    // …but an id that is neither seated nor a raw catalog entry does not.
    const before = cols();
    actor.send({
      type: 'series.addPair',
      a: { metricId: deriveId(SMA20) },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    expect(cols()).toEqual(before); // the guard refused it — nothing added
  });
});

describe('series.addPair — the two-sided grammar (per-leg bindings + studies)', () => {
  it('builds a spread whose leg carries a per-leg study WITHOUT seating it', () => {
    const { actor, cols, ctx, leg } = start();
    // iv21 / SMA(20) of iv21 — the mean-reversion read; the SMA is NOT a
    // seated series, it nests inside the pair spec.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), study: { op: 'sma', period: 20 } },
      op: 'ratio',
    });
    const spreadId = deriveId({ op: 'ratio', inputs: ['iv21', SMA20] });
    expect(cols()).toContain(spreadId);
    expect(cols()).not.toContain(deriveId(SMA20)); // the study is nested, not seated
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === spreadId)!;
    // The seed fixture labels iv21 by id (resolveLeg prefers the SEATED config).
    expect(spread.label).toBe('iv21 / iv21 · SMA(20)');
    // Ratio of like units is unitless — its own scale.
    expect(spread.unit).toBe('');
  });

  it('binds side A to the compare role (MSFT iv21 / AAPL iv21)', () => {
    const { actor, cols, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21'), entity: 'compare' },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    const spreadId = deriveId({ op: 'ratio', inputs: ['cmp_iv21', 'iv21'] });
    expect(cols()).toContain(spreadId);
  });

  it('a compare-bound STUDIED leg rewrites the study leaf under the role', () => {
    const { actor, cols, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare', study: { op: 'sma', period: 20 } },
      op: 'diff',
    });
    // The study computes OVER the compare columns: sma(cmp_iv21).
    const cmpSma: DeriveSpec = { op: 'sma', inputs: ['cmp_iv21'], params: { period: 20 } };
    expect(cols()).toContain(deriveId({ op: 'diff', inputs: ['iv21', cmpSma] }));
  });

  it('seats the spread on the NAMED row — the per-row +Pair beats leg A', () => {
    // A pair belongs to a row like any other series (Peter, 2026-08-17), so the
    // row the user pointed at wins over the default "in front of leg A", which
    // is only a guess.
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') }, // seated on TOP
      b: { metricId: leg('iv63') },
      op: 'ratio',
      rowId: 'bottom',
    });
    const spread = deriveId({ op: 'ratio', inputs: ['iv21', 'iv63'] });
    expect(ctx().rows.find((r) => r.id === 'bottom')!.configs[0]!.column).toBe(spread);
    expect(
      ctx()
        .rows.find((r) => r.id === 'top')!
        .configs.some((c) => c.column === spread),
    ).toBe(false);
  });

  it('refuses a named row that does not exist, without burning an id', () => {
    // The guard, the rows assigner and the id counter all read `pairSeats`, so
    // they cannot disagree about whether a config was created.
    const { actor, ctx, cols, leg } = start();
    const before = { cols: cols(), seq: ctx().cfgSeq };
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv63') },
      op: 'ratio',
      rowId: 'nope',
    });
    expect(cols()).toEqual(before.cols);
    expect(ctx().cfgSeq).toBe(before.seq);
  });

  it('refuses identical bound legs, whatever the spelling', () => {
    const { actor, cols, leg } = start();
    const before = cols();
    // Same metric, same role, same study — a constant.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21'), study: { op: 'sma', period: 20 } },
      b: { metricId: leg('iv21'), study: { op: 'sma', period: 20 } },
      op: 'ratio',
    });
    expect(cols()).toEqual(before);
    // But the same metric under DIFFERENT studies differs after binding.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21'), study: { op: 'sma', period: 20 } },
      b: { metricId: leg('iv21'), study: { op: 'sma', period: 50 } },
      op: 'ratio',
    });
    expect(cols()).toContain(deriveId({ op: 'ratio', inputs: [SMA20, SMA50] }));
  });

  it('compare-rebinding an already-compare-reading leg is idempotent (no cmp_cmp_)', () => {
    const { actor, cols, leg } = start();
    // Seat a compare-bound spread, then use IT as a compare-bound leg: the
    // rebind must not double-prefix its leaves.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare' },
      op: 'ratio',
    });
    const seated = deriveId(RATIO_21_CMP);
    expect(cols()).toContain(seated);
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg(seated), entity: 'compare' },
      op: 'diff',
    });
    // The nested leg's leaves read cmp_iv21 (once) — never cmp_cmp_iv21: the
    // iv21 leaf gains the prefix; the cmp_iv21 leaf keeps it.
    const expected = deriveId({
      op: 'diff',
      inputs: ['iv21', { op: 'ratio', inputs: ['cmp_iv21', 'cmp_iv21'] }],
    });
    expect(cols()).toContain(expected);
    expect(cols().some((i) => i.includes('cmp_cmp_'))).toBe(false);
  });

  it('refuses an out-of-range per-leg study period without killing the actor', () => {
    const { actor, cols, leg } = start();
    const before = cols();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), study: { op: 'sma', period: 10000 } },
      op: 'ratio',
    });
    expect(cols()).toEqual(before);
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // still alive
    expect(cols()).toContain('iv63');
  });
});

describe('an UNJOINED pair — the leg group', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('seats two LEGS and no spread', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'none',
    });
    const members = all(ctx).filter((c) => c.group);
    expect(members.map((m) => m.column).sort()).toEqual(['iv42', 'iv63']);
    // No transform, so no spread column anywhere — that is the whole point.
    expect(all(ctx).some((c) => c.derive && isPairOp(c.derive.op))).toBe(false);
    // Both legs share one group and are named A / B.
    expect(new Set(members.map((m) => m.group!.id)).size).toBe(1);
    expect(members.map((m) => m.group!.side).sort()).toEqual(['A', 'B']);
    // Two fresh lines are never one colour.
    expect(members[0]!.color).not.toBe(members[1]!.color);
  });

  it('ADOPTS a leg already on the chart rather than drawing it twice', () => {
    // iv21 is seeded, so the pair takes THAT series as its leg — one column,
    // one config. Without adoption this add is impossible, which is the common
    // case (pairing a metric that is also on the chart).
    const { actor, ctx, idOf, leg } = start();
    const seated = idOf('iv21');
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'none',
    });
    expect(all(ctx).filter((c) => c.column === 'iv21')).toHaveLength(1);
    expect(all(ctx).find((c) => c.id === seated)!.group).toBeDefined();
  });

  it('the pair EYE hides both legs, and each keeps its own state', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'none',
    });
    const gid = all(ctx).find((c) => c.group)!.group!.id;
    const legB = all(ctx).find((c) => c.group?.side === 'B')!;
    // Turn ONE leg off first, so we can prove it survives the pair's eye.
    actor.send({ type: 'series.toggleVisible', id: legB.id });

    actor.send({ type: 'group.toggleVisible', groupId: gid });
    const hidden = all(ctx).filter((c) => c.group);
    expect(hidden.every((c) => c.group!.hidden)).toBe(true);
    expect(hidden.every((c) => !seriesDrawn(c))).toBe(true);
    // …their OWN eyes are untouched.
    expect(hidden.find((c) => c.group!.side === 'A')!.visible).toBe(true);
    expect(hidden.find((c) => c.group!.side === 'B')!.visible).toBe(false);

    actor.send({ type: 'group.toggleVisible', groupId: gid });
    const shown = all(ctx).filter((c) => c.group);
    // Unhiding restores what each leg WAS — it does not switch both on.
    expect(seriesDrawn(shown.find((c) => c.group!.side === 'A')!)).toBe(true);
    expect(seriesDrawn(shown.find((c) => c.group!.side === 'B')!)).toBe(false);
  });

  it('Remove pair clears BOTH pointers, like a single remove does', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'none',
    });
    const gid = all(ctx).find((c) => c.group)!.group!.id;
    const legA = all(ctx).find((c) => c.group?.side === 'A')!;
    actor.send({ type: 'select', id: legA.id });
    actor.send({ type: 'expand', id: legA.id });
    expect(ctx().selected).toBe(legA.id);
    expect(ctx().expanded).toBe(legA.id);

    // `removeSeries` states the invariant — neither pointer may name a removed
    // series — and `removeGroup` used to honour neither, so `emphasis`
    // (`expanded ?? selected`) went on naming a config that no longer existed
    // and masked the live selection (PR #149 review, LOW).
    actor.send({ type: 'group.remove', groupId: gid });
    expect(ctx().selected).toBeNull();
    expect(ctx().expanded).toBeNull();
  });

  it('Remove pair takes both legs, cascading exactly as a single remove does', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'none',
    });
    const gid = all(ctx).find((c) => c.group)!.group!.id;
    const legA = all(ctx).find((c) => c.group?.side === 'A')!;
    actor.send({ type: 'series.addStudy', targetId: legA.id, op: 'sma', period: 20 });
    expect(all(ctx)).toHaveLength(5); // iv21, close, legA, legB, the study

    actor.send({ type: 'group.remove', groupId: gid });
    // Both legs go. The study of leg A does NOT: its source is a RAW feed
    // column, which still folds — the same rule `series.remove` follows on a
    // plain metric, so "Remove pair" is not a special kind of delete. It
    // becomes a standalone study, which is what it now is.
    expect(all(ctx).filter((c) => c.group)).toHaveLength(0);
    expect(
      all(ctx)
        .map((c) => c.column)
        .sort(),
    ).toEqual(['close', 'iv21', deriveId({ op: 'sma', inputs: ['iv63'], params: { period: 20 } })]);
  });

  it('a study takes its metric’s COLOUR, so it reads as the same series', () => {
    const { actor, ctx, idOf } = start();
    const target = all(ctx).find((c) => c.column === 'iv21')!;
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    expect(all(ctx).find((c) => c.column === deriveId(SMA20))!.color).toBe(target.color);
  });
});

describe('guard totality — review regressions (PR #130)', () => {
  it('a spread travels with EITHER leg on a cross-row move (inputNames walks both)', () => {
    // Deliberate behavior (noted unpinned in the #130 review): the travel set
    // follows every input edge, so moving leg A takes the spread along.
    const { actor, ctx, idOf, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    // An EMPTY target row: the spread's unitless axis has a free side there.
    // (Onto the price row the whole move is refused — placeOnRow is
    // all-or-nothing and '' can't share the \$ side; that guard is pinned
    // elsewhere.)
    actor.send({ type: 'row.add' });
    const newRow = ctx().rows.at(-1)!.id;
    actor.send({ type: 'series.moveToRow', id: idOf('iv63'), rowId: newRow });
    const target = ctx().rows.find((r) => r.id === newRow)!;
    expect(target.configs.map((c) => c.column)).toContain(deriveId(RATIO_63_21));
    expect(target.configs.map((c) => c.column)).toContain('iv63');
  });

  it('rejects an out-of-range period without killing the actor', () => {
    const { actor, ctx, cols, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const before = cols();
    // Above the registry max (PERIOD_BOUNDS.max = 5000): deriveId THROWS on
    // this spec, so the guard must refuse it before naming — a guard that
    // throws errors the whole actor and every later event drops.
    actor.send({ type: 'series.setStudyParam', id: deriveId(SMA20), name: 'period', value: 10000 });
    expect(cols()).toEqual(before); // rejected, unchanged
    // The actor is still alive: a normal event still lands.
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    expect(cols()).toContain('iv63');
    expect(ctx().rows.length).toBeGreaterThan(0);
  });

  it('rejects an invalid addStudy period (host-driven, no UI gate) and stays alive', () => {
    const { actor, cols, idOf } = start();
    const before = cols();
    for (const period of [1, 2.5, NaN, 10000])
      actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period });
    expect(cols()).toEqual(before);
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // still alive
    expect(cols()).toContain('iv63');
  });
});

describe('series.addPair — review regressions (PR #128)', () => {
  it('arrives UNLINKED (own axis) and never poisons a side another unit holds', () => {
    // Bottom row seeds price ($ on R). A price/volume ratio is unitless ('') —
    // seating it on a shared axis beside `$` would mis-scale it against the
    // price axis and poison the side for every future add. It arrives on its
    // OWN right-side axis instead (the axis panel's "spreads arrive unlinked"),
    // binding no unit at all.
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('price') },
      b: { metricId: leg('volume') },
      op: 'ratio',
    });
    const bottom = ctx().rows.find((r) => r.id === 'bottom')!;
    const spread = bottom.configs.find(
      (c) => c.column === deriveId({ op: 'ratio', inputs: ['close', 'volume'] }),
    )!;
    expect(spread.axisGroup).toBeDefined();
    expect(spread.axis).toBe('R');
    // The $ binding is untouched: the SHARED R axis still holds exactly one unit.
    const rUnits = new Set(
      bottom.configs.filter((c) => c.axis === 'R' && !c.axisGroup).map((c) => c.unit ?? ''),
    );
    expect(rUnits).toEqual(new Set(['$']));
  });

  it('cascade-removes a spread when its B-leg study is removed', () => {
    const { actor, cols, idOf, leg } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const smaId = deriveId(SMA20);
    // The pair NESTS its derived B leg, so the spread's id embeds the spec.
    const spreadId = deriveId({ op: 'ratio', inputs: ['iv21', SMA20] });
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg(smaId) },
      op: 'ratio',
    });
    expect(cols()).toContain(spreadId);
    // Removing the study must take the spread with it — its B column vanishes,
    // so the spread would otherwise strand invisible + unremovable.
    actor.send({ type: 'series.remove', id: idOf(smaId) });
    expect(cols()).not.toContain(spreadId);
    expect(cols()).not.toContain(smaId);
  });

  it('PROPAGATES a period change into the spread whose B leg it is', () => {
    const { actor, cols, ctx, idOf, leg } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const smaId = deriveId(SMA20);
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg(smaId) },
      op: 'ratio',
    });
    const spreadId = deriveId({ op: 'ratio', inputs: ['iv21', SMA20] });
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === spreadId)!;

    actor.send({ type: 'series.setStudyParam', id: idOf(smaId), name: 'period', value: 50 });
    // The spread's B leg follows its study: same spread (same id, so its purple,
    // its own axis and any pin stand), now reading the re-spec'd leg. It used to
    // be deleted out from under the user for this (PR #128 regression test —
    // the strand it guarded against is now repaired instead of removed).
    expect(cols()).toContain(deriveId(SMA50));
    expect(cols()).not.toContain(spreadId);
    const after = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.id === spread.id)!;
    expect(after.column).toBe(deriveId({ op: 'ratio', inputs: ['iv21', SMA50] }));
    expect(after.axisGroup).toBeDefined();
  });
});

describe('axis membership — link/unlink (the axis panel)', () => {
  it('unlinks a shared member to its own axis; the panel toggle re-links it', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // iv21 + iv63 share top:L
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') });
    expect(find(ctx, 'iv63').axisGroup).toBeDefined();
    expect(find(ctx, 'iv21').axisGroup).toBeUndefined(); // untouched
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') }); // BLINK → re-link
    expect(find(ctx, 'iv63').axisGroup).toBeUndefined();
  });

  it('unlinks a LONE shared member — the escape route off a stranded side', () => {
    // Visually a no-op (it is already the only member), but semantically the
    // difference between a shared scale and an own one: an own axis binds no
    // unit, so it can always ⇄. Refusing this stranded a lone series whose far
    // side was occupied — both controls disabled, no way out (PR #136 review,
    // HIGH).
    const { actor, ctx, idOf } = start(); // iv21 alone on top:L
    actor.send({ type: 'axis.toggleLink', id: idOf('iv21') });
    expect(find(ctx, 'iv21').axisGroup).toBeDefined();
  });

  it('has no dead end: a lone series on an occupied-far-side row can still cross', () => {
    // The reviewer's exact trap: ⇄ the vol axis right, then add a second %
    // metric — it seats alone on the now-free left, with the far side holding
    // a shared axis. Unlink → ⇄ → link must reunite the two % scales.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv21') }); // top:R holds iv21
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // iv63 seats alone on top:L
    expect(find(ctx, 'iv63').axis).toBe('L');
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') }); // own axis ⇒ mobile
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv63') }); // own axes always swap
    expect(find(ctx, 'iv63').axis).toBe('R');
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') }); // join iv21's scale
    expect(find(ctx, 'iv63').axisGroup).toBeUndefined();
    expect(find(ctx, 'iv21').axisGroup).toBeUndefined();
    // Both % series share one axis again — the arrangement is reachable.
    expect(find(ctx, 'iv63').axis).toBe('R');
  });

  it("merges two lone axes from either BROKEN chain (the sketch's split state)", () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') }); // split: iv21 lone-shared, iv63 own
    // Clicking the LINKED one unlinks it (the icon means what it says), so the
    // side now holds two lone axes and no shared scale…
    actor.send({ type: 'axis.toggleLink', id: idOf('iv21') });
    expect(find(ctx, 'iv21').axisGroup).toBeDefined();
    expect(find(ctx, 'iv63').axisGroup).toBeDefined();
    // …and clicking either broken chain merges the same-unit ones into one.
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') });
    expect(find(ctx, 'iv63').axisGroup).toBeUndefined();
    expect(find(ctx, 'iv21').axisGroup).toBeUndefined();
  });

  it('gates the re-link: nothing to join on a free side, unit mismatch on a bound one', () => {
    const { actor, ctx, idOf, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    const spreadId = deriveId(RATIO_63_21);
    const spread = find(ctx, spreadId);
    expect(spread.axisGroup).toBeDefined(); // arrives unlinked…
    expect(spread.axis).toBe('R'); // …on the right side of leg A's row
    // top:R is FREE — joining needs something to join, so the toggle refuses
    // (a lone series can never bind a free side; unlink/re-link stays symmetric).
    actor.send({ type: 'axis.toggleLink', id: idOf(spreadId) });
    expect(find(ctx, spreadId).axisGroup).toBeDefined();
    // And once a % series binds R, the join is refused on unit grounds too.
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv21') });
    actor.send({ type: 'axis.toggleLink', id: idOf(spreadId) });
    expect(find(ctx, spreadId).axisGroup).toBeDefined(); // still unlinked
  });

  it('one click joins two lone same-unit spreads onto one scale', () => {
    const { actor, ctx, idOf, leg } = start();
    // Two RATIOS (both unitless) — not a ratio and a log-ratio, which read in
    // different units (`''` vs `'log'`, per the registry) and so are correctly
    // refused a shared scale.
    for (const [a, b] of [
      ['iv63', 'iv21'],
      ['iv21', 'iv63'],
    ] as const)
      actor.send({
        type: 'series.addPair',
        a: { metricId: leg(a) },
        b: { metricId: leg(b) },
        op: 'ratio',
      });
    const ratioId = deriveId(RATIO_63_21);
    const invId = deriveId({ op: 'ratio', inputs: ['iv21', 'iv63'] });
    expect(find(ctx, ratioId).axisGroup).toBeDefined();
    expect(find(ctx, invId).axisGroup).toBeDefined();
    // Both are lone unitless axes on top:R — either broken chain joins them.
    actor.send({ type: 'axis.toggleLink', id: idOf(ratioId) });
    expect(find(ctx, ratioId).axisGroup).toBeUndefined();
    expect(find(ctx, invId).axisGroup).toBeUndefined();
  });

  it('a log-ratio reads in `log`, so it cannot share a unitless spread’s scale', () => {
    // The registry declares each op's output unit and `specUnit` is the one
    // reader, so the add path and the lens can never disagree about this.
    const { actor, ctx, idOf, leg } = start();
    for (const op of ['ratio', 'logRatio'] as const)
      actor.send({
        type: 'series.addPair',
        a: { metricId: leg('iv63') },
        b: { metricId: leg('iv21') },
        op,
      });
    const ratioId = deriveId(RATIO_63_21);
    const logId = deriveId({ op: 'logRatio', inputs: ['iv63', 'iv21'] });
    expect(find(ctx, ratioId).unit).toBe('');
    expect(find(ctx, logId).unit).toBe('log');
    actor.send({ type: 'axis.toggleLink', id: idOf(ratioId) });
    expect(find(ctx, ratioId).axisGroup).toBeDefined(); // nothing same-unit to join
  });

  it('an unlinked spread can be added even when both sides are unit-bound', () => {
    // Both bottom sides bound to different units — the pre-panel guard refused
    // this add outright; unlinked, it just works.
    const { actor, cols, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'volume' }); // count on bottom:L
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('price') },
      b: { metricId: leg('volume') },
      op: 'logRatio',
    });
    expect(cols()).toContain(deriveId({ op: 'logRatio', inputs: ['close', 'volume'] }));
  });

  it('moves an unlinked spread to a row whose sides could not seat its unit', () => {
    const { actor, ctx, idOf, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'volume' }); // bottom: count(L) + $(R)
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    const spreadId = deriveId(RATIO_63_21);
    actor.send({ type: 'series.moveToRow', id: idOf(spreadId), rowId: 'bottom' });
    const bottom = ctx().rows.find((r) => r.id === 'bottom')!;
    expect(bottom.configs.map((c) => c.column)).toContain(spreadId);
    expect(bottom.configs.find((c) => c.column === spreadId)!.axisGroup).toBeDefined();
  });
});

describe('axis membership is a KEY, so members can share a non-shared axis', () => {
  const find = (ctx: () => { rows: RowState[] }, column: string) =>
    ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.column === column)!;

  it('two unlinked series can be dragged onto ONE axis', () => {
    // The thing a boolean `ownAxis` could not express: unlink both and they got
    // a private axis each, with no way to put them together (Peter, 2026-08-18).
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'axis.toggleLink', id: idOf('iv21') });
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') });
    const a = find(ctx, 'iv21');
    const b = find(ctx, 'iv63');
    expect(a.axisGroup).toBeDefined();
    expect(b.axisGroup).toBeDefined();
    expect(a.axisGroup).not.toBe(b.axisGroup); // two axes

    actor.send({ type: 'axis.moveTo', id: b.id, axisGroup: a.axisGroup });
    expect(find(ctx, 'iv63').axisGroup).toBe(a.axisGroup); // …now one
    // …and the axis they share is the one A already had, so A's range pin
    // (keyed by axis id) is untouched.
    expect(configAxisId('top', find(ctx, 'iv63'))).toBe(configAxisId('top', find(ctx, 'iv21')));
  });

  it('dragging to the shared axis is the same as re-linking', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') });
    expect(find(ctx, 'iv63').axisGroup).toBeDefined();
    actor.send({ type: 'axis.moveTo', id: idOf('iv63'), axisGroup: undefined });
    expect(find(ctx, 'iv63').axisGroup).toBeUndefined();
  });

  it('refuses a destination reading a different unit — one axis, one scale', () => {
    // Built by hand: the add path's own unit gate keeps two units off one side,
    // so this is the guard's job to refuse if state ever gets there anyway.
    const pct = cfg('iv21', { axis: 'L', unit: '%' });
    const usd = cfg('close', { axis: 'L', unit: '$', axisGroup: 'own' });
    expect(axisMoveAllowed([pct, usd], pct.id, 'own')).toBe(false);
    // …and the same unit is fine.
    const pct2 = cfg('iv63', { axis: 'L', unit: '%', axisGroup: 'own' });
    expect(axisMoveAllowed([pct, pct2], pct.id, 'own')).toBe(true);
  });

  it("a drop onto this side's shared axis ignores the OTHER side's members", () => {
    // What this replaces: the destination was drawn from the whole row, and
    // `undefined` is not a key — BOTH sides' shared members carry it. So one
    // series on the far side refused every drop onto this side's shared axis,
    // while the chain toggle allowed the identical move. An axis id is
    // side-qualified, so the far side is a different axis and none of its
    // members belong to this decision (PR #149 review, MEDIUM).
    const mover = cfg('iv21', { axis: 'L', unit: '%', axisGroup: 'own' });
    const home = cfg('iv63', { axis: 'L', unit: '%' });
    const far = cfg('ccVar', { axis: 'R', unit: 'variance' });
    expect(axisMoveAllowed([mover, home, far], mover.id, undefined)).toBe(true);
  });

  it('still refuses a destination on this side carrying another unit', () => {
    const mover = cfg('iv21', { axis: 'L', unit: '%', axisGroup: 'own' });
    const home = cfg('volume', { axis: 'L', unit: 'count' });
    expect(axisMoveAllowed([mover, home], mover.id, undefined)).toBe(false);
  });

  it('a move maintains the range invariant at BOTH ends', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // iv21 + iv63 share top:L
    const iv = idOf('iv21');
    // Unlink iv21 to its own axis and pin that axis.
    actor.send({ type: 'axis.toggleLink', id: iv });
    const own = `top:L:${iv}`;
    actor.send({ type: 'axis.setRange', axisId: own, min: 0, max: 60, unit: '%' });
    expect(ctx().axisRanges[own]).toMatchObject({ mode: 'manual', min: 0, max: 60 });

    // Move it onto a NEW key. It was alone, so its own id is vacated and the
    // pin travels with it — the axis is the same axis under a new id.
    actor.send({ type: 'axis.moveTo', id: iv, axisGroup: 'pair' });
    expect(ctx().axisRanges[own]).toBeUndefined();
    expect(ctx().axisRanges[`top:L:pair`]).toMatchObject({ mode: 'manual', min: 0, max: 60 });

    // Move it onto the SHARED axis, which already holds iv63. An arriving
    // member joins an existing axis; it does not carry its scale onto it.
    actor.send({ type: 'axis.moveTo', id: iv, axisGroup: undefined });
    expect(ctx().axisRanges['top:L:pair']).toBeUndefined();
    expect(ctx().axisRanges['top:L']).toBeUndefined(); // shared was never pinned
  });

  it('an empty destination is always fine, and moving nowhere is a no-op', () => {
    const { actor, ctx, idOf } = start();
    const iv = idOf('iv21');
    expect(axisMoveAllowed(ctx().rows[0]!.configs, iv, undefined)).toBe(false); // already shared
    expect(axisMoveAllowed(ctx().rows[0]!.configs, iv, 'brand-new')).toBe(true);
    actor.send({ type: 'axis.moveTo', id: iv, axisGroup: 'brand-new' });
    expect(find(ctx, 'iv21').axisGroup).toBe('brand-new');
  });
});

describe('row layout keeps exactly one remainder row', () => {
  /** The row that absorbs slack. The renderer resolves `height: 0` as "take what
   *  is left", and the splitter reads the same flag to decide which side of a
   *  seam is elastic — so if these two ever disagree, a drag budgets against a
   *  row the resolver is ignoring and the seam sticks. */
  const remainders = (rows: readonly RowState[]) => rows.filter((r) => r.height === 0).length;

  it("survives Peter's sequence: remove the top row, add one, and the seam still moves", () => {
    const { actor, ctx } = start();
    // The seed: the vol row absorbs slack, the price row is fixed.
    expect(remainders(ctx().rows)).toBe(1);
    expect(ctx().rows[0]!.height).toBe(0);

    // Remove the remainder row itself. The survivor has to take over, or the
    // stack has nothing elastic in it.
    actor.send({ type: 'row.remove', id: ctx().rows[0]!.id });
    expect(ctx().rows).toHaveLength(1);
    expect(remainders(ctx().rows)).toBe(1);

    // Adding a row adds a FIXED one — which is right, a new row wants a definite
    // size — and must not cost the stack its remainder.
    actor.send({ type: 'row.add' });
    expect(ctx().rows).toHaveLength(2);
    expect(remainders(ctx().rows)).toBe(1);
    // This was the bug: two fixed rows, and the renderer silently treating the
    // LAST as elastic while the splitter believed neither was. The seam then
    // refused to travel more than NEW_ROW_HEIGHT − MIN_FIXED.
    expect(ctx().rows.map((r) => r.height === 0)).toEqual([true, false]);
  });

  it('a height commit cannot write the remainder away', () => {
    const { actor, ctx } = start();
    const ids = ctx().rows.map((r) => r.id);
    // A drag commits a full map; one that gives every row a fixed height would
    // strand the stack with nothing to absorb slack.
    actor.send({
      type: 'layout.setRowHeights',
      heights: { [ids[0]!]: 200, [ids[1]!]: 150 },
    });
    expect(remainders(ctx().rows)).toBe(1);
  });

  it('a preset saved without a remainder row is healed on apply', () => {
    // The pre-invariant shape: every row fixed. `setRowHeights` heals that now,
    // so it cannot be reached through an event — seed the actor with it instead,
    // which is also how a blob saved before the invariant existed arrives.
    const legacy: RowState[] = initialRows().map((r) => ({ ...r, height: 150 }));
    expect(remainders(legacy)).toBe(0);
    const { actor, ctx } = start(legacy);
    // Healed at BOOT, not merely on the next edit: the host seeds these rows,
    // and on a reload re-seeds them from the stored active preset.
    expect(remainders(ctx().rows)).toBe(1);

    // …and a preset saved from an already-healed stack round-trips.
    actor.send({ type: 'preset.save', slot: 0 });
    actor.send({ type: 'preset.select', slot: 0 });
    expect(remainders(ctx().rows)).toBe(1);
  });
});

describe('canonRows is mint-independent', () => {
  it('hashes the axis-membership SHAPE, not the minted keys', () => {
    // A preset is a LOOK. `axisGroup` and `group.id` are both minted config
    // ids, so hashing them made a hand-rebuilt copy of a saved chart read as
    // "custom" purely because its configs were minted later — the exact trap
    // excluding `c.id` exists to avoid (PR #149 review, LOW).
    const mk = (mint: string) => [
      {
        id: 'top',
        height: 0,
        configs: [
          cfg('iv21', { id: `${mint}-1`, axisGroup: `${mint}-1` }),
          cfg('iv63', { id: `${mint}-2`, axisGroup: `${mint}-1` }),
          cfg('iv42', { id: `${mint}-3` }),
        ],
      },
    ];
    expect(canonRows(mk('s'))).toBe(canonRows(mk('t')));
  });

  it('still separates charts whose membership genuinely differs', () => {
    const shared = [{ id: 'top', height: 0, configs: [cfg('iv21'), cfg('iv63')] }];
    const split = [
      {
        id: 'top',
        height: 0,
        configs: [cfg('iv21', { axisGroup: 'a' }), cfg('iv63', { axisGroup: 'b' })],
      },
    ];
    expect(canonRows(shared)).not.toBe(canonRows(split));
  });
});

describe('canonRows: how a metric reads under a comparison', () => {
  const one = (extra: Parameters<typeof cfg>[1]) => [
    { id: 'top', height: 0, configs: [cfg('iv21', extra)] },
  ];
  // The compare fields hash as a tail cut after the last one present, which
  // is exactly what each was appended as when it arrived — so a preset saved
  // before `compareStyle` existed still matches the live chart it saved.
  it('hashes the compare tail as before for each mix of the older fields', () => {
    const tail = (extra: Parameters<typeof cfg>[1]) =>
      JSON.parse(canonRows(one(extra)))[0][1][0].slice(
        JSON.parse(canonRows(one({})))[0][1][0].length,
      );
    expect(tail({})).toEqual([]);
    expect(tail({ compareFn: 'ratio' })).toEqual(['ratio']);
    // A line's lock is stamped by the host from its source; it is no part of
    // the row's hash (the source locks are, beside it).
    expect(tail({ compareOn: 'SPY' })).toEqual([]);
    expect(tail({ compareFn: 'ratio', compareOn: 'SPY' })).toEqual(['ratio']);
  });

  it("separates a compared line's own style, key order aside", () => {
    expect(canonRows(one({ compareStyle: { lineWidth: 2 } }))).not.toBe(canonRows(one({})));
    expect(canonRows(one({ compareStyle: {} }))).toBe(canonRows(one({})));
    // A field cleared to undefined is absent, as after a JSON round-trip.
    expect(canonRows(one({ compareStyle: { lineWidth: undefined } }))).toBe(canonRows(one({})));
    expect(canonRows(one({ compareStyle: { lineWidth: 2, opacity: 0.5 } }))).toBe(
      canonRows(one({ compareStyle: { opacity: 0.5, lineWidth: 2 } })),
    );
  });
});

describe('axis side swap (the panel ⇄)', () => {
  it('moves a whole SHARED axis to the free side — every member travels', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // iv21 + iv63 share top:L
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv21') });
    expect(find(ctx, 'iv21').axis).toBe('R');
    expect(find(ctx, 'iv63').axis).toBe('R'); // the axis moved, not one series
  });

  it('refuses a shared-axis swap when the far side already has a shared axis', () => {
    // bottom holds price ($, R) — moving a shared L axis there would merge two
    // scales of different units into one, which is a LINK, not a move.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'volume' }); // count on bottom:L
    actor.send({ type: 'axis.swapSide', memberId: idOf('volume') });
    expect(find(ctx, 'volume').axis).toBe('L'); // unchanged
    expect(find(ctx, 'close').axis).toBe('R');
  });

  it('always allows an UNLINKED axis to swap — it binds no unit', () => {
    const { actor, ctx, idOf, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'volume' }); // both bottom sides bound
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('price') },
      b: { metricId: leg('volume') },
      op: 'ratio',
    });
    const spreadId = deriveId({ op: 'ratio', inputs: ['close', 'volume'] });
    expect(find(ctx, spreadId).axis).toBe('R'); // arrives unlinked on the right
    actor.send({ type: 'axis.swapSide', memberId: idOf(spreadId) });
    expect(find(ctx, spreadId).axis).toBe('L');
    expect(find(ctx, spreadId).axisGroup).toBeDefined(); // still its own scale
    // …and the bound sides are untouched by its passage.
    expect(find(ctx, 'volume').axis).toBe('L');
    expect(find(ctx, 'close').axis).toBe('R');
  });

  it('carries the manual pin with the axis (the id re-keys on the side change)', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 10, max: 40, unit: '%' });
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv21') });
    // A pin belongs to the SCALE, not the gutter it occupied.
    expect(ctx().axisRanges['top:L']).toBeUndefined();
    expect(ctx().axisRanges['top:R']).toEqual({ mode: 'manual', min: 10, max: 40, unit: '%' });
  });

  it('an UNPINNED axis clears the destination — it never inherits a stale pin', () => {
    const { actor, ctx, idOf } = start();
    // A same-unit pin is left behind at top:R by a scale that has since gone
    // (entries are deliberately never pruned — normally inert).
    actor.send({ type: 'axis.setRange', axisId: 'top:R', min: 0, max: 99, unit: '%' });
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv21') }); // the L axis arrives, unpinned
    // Without the destination clear it would silently adopt [0, 99] and the
    // chart would re-scale with the lock reading open (PR #135 review).
    expect(ctx().axisRanges['top:R']).toBeUndefined();
    expect(ctx().axisRanges['top:L']).toBeUndefined();
  });
});

describe('axis ranges — AUTO | manual with memory', () => {
  it('pins a manual range (unit-stamped), flips back to auto keeping the memory, re-manuals', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 10, max: 40, unit: '%' });
    // The pin carries the unit it was set FOR — the render side treats a
    // unit-mismatched entry as absent (a shared axis id can be re-bound).
    expect(ctx().axisRanges['top:L']).toEqual({ mode: 'manual', min: 10, max: 40, unit: '%' });
    actor.send({ type: 'axis.setAuto', axisId: 'top:L' });
    // Auto with values = the preserved manual memory ("Auto fit was …").
    expect(ctx().axisRanges['top:L']).toEqual({ mode: 'auto', min: 10, max: 40, unit: '%' });
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 10, max: 40, unit: '%' });
    expect(ctx().axisRanges['top:L']!.mode).toBe('manual');
  });

  it("a study's own-axis pin survives a period edit (the identity split's payoff)", () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const id = idOf(deriveId(SMA20));
    actor.send({ type: 'axis.toggleLink', id }); // onto its own axis…
    const ownAxis = `top:L:${id}`;
    actor.send({ type: 'axis.setRange', axisId: ownAxis, min: 0, max: 60, unit: '%' });

    actor.send({ type: 'series.setStudyParam', id, name: 'period', value: 50 });
    // The axis id embeds the CONFIG id, which the edit didn't touch — so the
    // scale the user locked is still the scale the re-spec'd study draws on.
    // When the id was the spec, this pin was orphaned by every period change.
    expect(ctx().axisRanges[ownAxis]).toEqual({ mode: 'manual', min: 0, max: 60, unit: '%' });
    expect(ctx().rows[0]!.configs.find((c) => c.id === id)!.axisGroup).toBeDefined();
  });

  it('refuses a degenerate or non-finite range (and setAuto on an untouched axis no-ops)', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 40, max: 10, unit: '%' });
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 5, max: 5, unit: '%' });
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: NaN, max: 10, unit: '%' });
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 0, max: Infinity, unit: '%' });
    actor.send({ type: 'axis.setAuto', axisId: 'top:L' });
    expect(ctx().axisRanges['top:L']).toBeUndefined();
    // The actor survived all of it.
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    expect(ctx().rows[0]!.configs.map((c) => c.column)).toContain('iv63');
  });

  it('applying a preset resets the ranges (composition restores, arrangement clears)', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'preset.save', slot: 0 });
    actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 10, max: 40, unit: '%' });
    actor.send({ type: 'preset.select', slot: 0 });
    expect(ctx().axisRanges).toEqual({});
  });

  it('membership is preset identity: an unlinked member reads as a different state', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'preset.save', slot: 0 });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0);
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBeNull(); // custom now
    // Re-linking DROPS `axisGroup` — which must read IDENTICAL to the saved
    // (fieldless) state, or a round-trip could never light its slot again.
    actor.send({ type: 'axis.toggleLink', id: idOf('iv63') });
    expect(activeSlot(ctx().presets.plain, ctx().rows)).toBe(0);
  });
});

describe('studies are a pipeline', () => {
  it('a study with nothing to tune is in the chain too (tidal-ts#34 review)', () => {
    // Typical Price declares no params; "has params?" left it out of both walks
    // — + Study on its chain branched instead of appending.
    const { actor, ctx, idOf } = start();
    const all = () => ctx().rows.flatMap((r) => r.configs);
    const close = idOf('close');
    actor.send({ type: 'series.addStudy', targetId: close, op: 'typicalPrice', period: 20 });
    const tp = all().find((c) => c.derive?.op === 'typicalPrice')!;
    expect(tp).toBeDefined();
    expect(studyChainTail(all(), close)).toBe(tp.id);
    const row = ctx().rows.find((r) => r.configs.some((c) => c.id === tp.id))!;
    if (row.configs.some((c) => c.id === close)) {
      // Same row: ONE block holds the price and its study (it used to be two).
      const blocks = rowBlocks(row.configs).map((b) => b.map((c) => c.id));
      expect(blocks.find((b) => b.includes(close))).toContain(tp.id);
    }
  });

  it('studyChainTail walks to the END of the chain, so + Study appends', () => {
    const { actor, ctx, idOf } = start();
    const root = idOf('iv21');
    const all = () => ctx().rows.flatMap((r) => r.configs);
    // Nothing layered on it yet — the root IS the tail.
    expect(studyChainTail(all(), root)).toBe(root);

    actor.send({ type: 'series.addStudy', targetId: root, op: 'sma', period: 20 });
    const sma = idOf(deriveId(SMA20));
    expect(studyChainTail(all(), root)).toBe(sma);

    // Appending targets the tail — which is how the panel avoids branching.
    actor.send({
      type: 'series.addStudy',
      targetId: studyChainTail(all(), root),
      op: 'ema',
      period: 20,
    });
    const ema = idOf(deriveId(emaOf(SMA20, 20)));
    expect(studyChainTail(all(), root)).toBe(ema);
    // …and the chain really is a chain: the EMA reads the SMA, not iv21.
    expect(all().find((c) => c.id === ema)!.derive).toEqual(emaOf(SMA20, 20));
  });

  it('a whole CHAIN travels as one block when the row is reordered', () => {
    // rowBlocks keyed on the immediate parent, so a 2-deep study headed its own
    // block appended last — one "move lower" on the metric sent the EMA behind
    // the SMA it derives from (PR #143 review, MEDIUM).
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' }); // something to move past
    const root = idOf('iv21');
    actor.send({ type: 'series.addStudy', targetId: root, op: 'sma', period: 20 });
    const all = () => ctx().rows.flatMap((r) => r.configs);
    actor.send({
      type: 'series.addStudy',
      targetId: studyChainTail(all(), root),
      op: 'ema',
      period: 20,
    });
    const chain = [deriveId(emaOf(SMA20, 20)), deriveId(SMA20), 'iv21'];
    const top = () => ctx().rows[0]!.configs.map((c) => c.column);
    expect(top()).toEqual(['iv63', ...chain]);

    // Step the OTHER metric down one. The chain must travel as one block and
    // stay contiguous. Keyed on the immediate parent, the 2-deep EMA was its
    // own block appended LAST, so this single step stranded it at the back of
    // the row — behind the SMA it derives from.
    actor.send({ type: 'series.order', id: idOf('iv63'), to: 'down' });
    expect(top()).toEqual([...chain, 'iv63']);
  });

  // The three axis-option writers each rebuild the axis's entry, so each one can
  // silently DROP a field it does not know about. They had no coverage, which is
  // how two of them shipped with an "is this empty?" test that had fallen behind
  // the type — the review that found it is the reason these exist.
  describe("the axis option writers keep each other's state", () => {
    it('clearing the locks keeps precision and scale', () => {
      const { actor, ctx } = start();
      actor.send({
        type: 'axis.setFormat',
        axisId: 'top:L',
        precision: 3,
        scaleType: 'log',
        unit: '%',
      });
      // A membership change re-seeds the derived bar lock — here, to none.
      actor.send({ type: 'axis.setLocks', axisId: 'top:L', unit: '%' });
      expect(ctx().axisRanges['top:L']?.precision).toBe(3);
      expect(ctx().axisRanges['top:L']?.scaleType).toBe('log');
    });

    it('turning centre-zero back off keeps precision and scale', () => {
      const { actor, ctx } = start();
      actor.send({
        type: 'axis.setFormat',
        axisId: 'top:L',
        precision: 2,
        scaleType: 'log',
        unit: '%',
      });
      actor.send({
        type: 'axis.setAutoOpts',
        axisId: 'top:L',
        autoBasis: 'viewport',
        centerZero: true,
        unit: '%',
      });
      actor.send({
        type: 'axis.setAutoOpts',
        axisId: 'top:L',
        autoBasis: 'viewport',
        centerZero: false,
        unit: '%',
      });
      expect(ctx().axisRanges['top:L']?.precision).toBe(2);
      expect(ctx().axisRanges['top:L']?.scaleType).toBe('log');
    });

    it('setting a lock keeps the fit options', () => {
      const { actor, ctx } = start();
      actor.send({
        type: 'axis.setAutoOpts',
        axisId: 'top:L',
        autoBasis: 'metric',
        centerZero: true,
        unit: '%',
      });
      actor.send({ type: 'axis.setLocks', axisId: 'top:L', lockMin: 0, unit: '%' });
      expect(ctx().axisRanges['top:L']?.autoBasis).toBe('metric');
      expect(ctx().axisRanges['top:L']?.centerZero).toBe(true);
      expect(ctx().axisRanges['top:L']?.lockMin).toBe(0);
    });

    it('a pin carries the locks forward — the bug that let a gesture erase the floor', () => {
      const { actor, ctx } = start();
      actor.send({ type: 'axis.setLocks', axisId: 'top:L', lockMin: 0, unit: '%' });
      // What a gutter gesture writes.
      actor.send({ type: 'axis.setRange', axisId: 'top:L', min: 0, max: 176.6, unit: '%' });
      expect(ctx().axisRanges['top:L']?.lockMin).toBe(0);
    });

    it('drops an entry only once it truly says nothing', () => {
      const { actor, ctx } = start();
      actor.send({
        type: 'axis.setFormat',
        axisId: 'top:L',
        precision: 1,
        scaleType: 'linear',
        unit: '%',
      });
      expect(ctx().axisRanges['top:L']).toBeDefined();
      actor.send({ type: 'axis.setFormat', axisId: 'top:L', scaleType: 'linear', unit: '%' });
      expect(ctx().axisRanges['top:L']).toBeUndefined();
    });

    it('refuses a log scale beside a zero bound, whatever asks for it', () => {
      const { actor, ctx } = start();
      actor.send({ type: 'axis.setLocks', axisId: 'top:L', lockMin: 0, unit: '%' });
      actor.send({ type: 'axis.setFormat', axisId: 'top:L', scaleType: 'log', unit: '%' });
      // log(0) is undefined; the machine holds the line independently of the UI.
      expect(ctx().axisRanges['top:L']?.scaleType).toBeUndefined();
    });

    it('refuses log beside a bound locked BELOW zero, on the same rule the panel greys', () => {
      // The guard used to test `=== 0` here and in `logAllowed`, so a
      // hand-locked negative floor slipped through both (PR #173 review, LOW).
      const { actor, ctx } = start();
      actor.send({ type: 'axis.setLocks', axisId: 'top:L', lockMin: -5, unit: '%' });
      actor.send({ type: 'axis.setFormat', axisId: 'top:L', scaleType: 'log', unit: '%' });
      expect(ctx().axisRanges['top:L']?.scaleType).toBeUndefined();
    });

    it('refuses a precision that is not one of the offered 0–4', () => {
      // `NaN` used to pass the clamp untouched and reach
      // `Intl.NumberFormat({ maximumFractionDigits: NaN })`, which throws.
      const { actor, ctx } = start();
      for (const precision of [Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
        actor.send({
          type: 'axis.setFormat',
          axisId: 'top:L',
          precision,
          scaleType: 'linear',
          unit: '%',
        });
        expect(ctx().axisRanges['top:L']?.precision).toBeUndefined();
      }
    });

    it('clamps an out-of-range integer precision into 0–4 rather than dropping it', () => {
      const { actor, ctx } = start();
      actor.send({
        type: 'axis.setFormat',
        axisId: 'top:L',
        precision: 9,
        scaleType: 'linear',
        unit: '%',
      });
      expect(ctx().axisRanges['top:L']?.precision).toBe(4);
      actor.send({
        type: 'axis.setFormat',
        axisId: 'top:L',
        precision: -2,
        scaleType: 'linear',
        unit: '%',
      });
      expect(ctx().axisRanges['top:L']?.precision).toBe(0);
    });
  });
});

/**
 * "Pair all visible" — the bar's one batch action. It raises N `series.addPair`
 * events rather than reimplementing the seating, so what is worth pinning here
 * is the SELECTION (which configs it decides are comparable) and the fact that
 * the batch is safe to press twice.
 */
describe('series.compareAll ("Pair all visible")', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('pairs every visible plain metric with its own compare twin, in its own row', () => {
    const { actor, ctx } = start([
      { id: 'top', height: 0, configs: [cfg('iv21'), cfg('iv63')] },
      {
        id: 'bottom',
        height: 150,
        configs: [cfg('price', { unit: '$', axis: 'R', source: 'price', column: 'close' })],
      },
    ]);
    actor.send({ type: 'series.compareAll' });

    // Three metrics in, three PAIRS out — six legs, and no spread anywhere: the
    // action joins nothing, it only sets each metric beside its comparison.
    const members = all(ctx).filter((c) => c.group);
    expect(members.map((m) => m.column).sort()).toEqual([
      'close',
      'cmp_close',
      'cmp_iv21',
      'cmp_iv63',
      'iv21',
      'iv63',
    ]);
    expect(all(ctx).some((c) => c.derive && isPairOp(c.derive.op))).toBe(false);
    // One group per metric — never one group of six.
    expect(new Set(members.map((m) => m.group!.id)).size).toBe(3);
    // Each pair stays on the row its metric already sat on (`rowId` is passed),
    // so pairing everything never reshuffles the stack.
    expect(ctx().rows[0]!.configs.filter((c) => c.group)).toHaveLength(4);
    expect(ctx().rows[1]!.configs.filter((c) => c.group)).toHaveLength(2);
  });

  it('skips the three kinds it cannot pair, and mints nothing for them', () => {
    const { actor, ctx } = start([
      {
        id: 'top',
        height: 0,
        configs: [
          cfg('iv21'), // eligible
          cfg('iv42', { visible: false }), // hidden — "all VISIBLE"
          cfg('cmp_iv63'), // already reads the comparison
        ],
      },
      { id: 'bottom', height: 150, configs: [] },
    ]);
    actor.send({ type: 'series.compareAll' });

    expect(
      all(ctx)
        .filter((c) => c.group)
        .map((c) => c.column)
        .sort(),
    ).toEqual(['cmp_iv21', 'iv21']);
    // The skipped two are untouched, and neither grew a twin — a cmp_cmp_ column
    // is the failure this guard exists to prevent.
    expect(all(ctx).find((c) => c.column === 'iv42')!.group).toBeUndefined();
    expect(all(ctx).find((c) => c.column === 'cmp_iv63')!.group).toBeUndefined();
    expect(all(ctx).some((c) => c.column === 'cmp_iv42')).toBe(false);
    expect(all(ctx).some((c) => c.column === 'cmp_cmp_iv63')).toBe(false);
  });

  it('is idempotent — every metric is a LEG afterwards, so a second press is a no-op', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'series.compareAll' });
    const after = all(ctx)
      .map((c) => c.column)
      .sort();
    expect(after).toEqual(['close', 'cmp_close', 'cmp_iv21', 'iv21']);

    actor.send({ type: 'series.compareAll' });
    // `comparableMetric` rejects a config that already carries a group, which is
    // what makes the button safe to lean on rather than a doubling machine.
    expect(
      all(ctx)
        .map((c) => c.column)
        .sort(),
    ).toEqual(after);
  });
});

/**
 * Pond's rule, shipped with the catalog's `unit` field: only an `'inherit'` op
 * may draw on its source's axis. These pin the consequence, because it is
 * invisible in a unit test and glaring on a render — an RSI that shares the vol
 * axis stretches it from ~20 to 100 and flattens every series under it.
 */
describe("a study's axis follows its UNIT, not its source", () => {
  it("keeps an inherit-unit study on its source's axis, in its source's unit", () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const sma = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'sma')!;
    const source = find(ctx, 'iv21');
    // An SMA of a vol IS a vol — same scale, same unit, no unlink.
    expect(sma.axisGroup).toBeUndefined();
    expect(sma.axis).toBe(source.axis);
    expect(sma.unit).toBe(source.unit);
    expect(configAxisId('top', sma)).toBe(configAxisId('top', source));
  });

  it('UNLINKS a study that reads in its own units, and takes its own unit', () => {
    const { actor, ctx, idOf } = start();
    // `rsi` is `unit: 'percent'` in the catalog — bounded 0..100, which is five
    // times a vol reading. It must not land on the vol axis.
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'rsi', period: 20 });
    const rsi = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'rsi')!;
    const source = find(ctx, 'iv21');
    expect(rsi.axisGroup).toBe(rsi.id); // its own scale, keyed by its own identity
    expect(configAxisId('top', rsi)).not.toBe(configAxisId('top', source));
    // …on a row of its OWN, directly under its source's (TDL-OSCROW).
    expect(ctx().rows.map((r) => r.configs.map((c) => c.id))).toEqual([
      [source.id],
      [rsi.id],
      [idOf('close')],
    ]);
  });

  it("unlinks a DELTA study too, though it formats in its source's unit", () => {
    const { actor, ctx, idOf } = start();
    // `rollingStdev` is `unit: 'delta'`: a σ of a vol reads in vol units, so it
    // FORMATS like one — but its magnitude is nothing like the level, so it
    // still needs its own scale. The two questions are separate and this is the
    // case that proves it.
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'rollingStdev', period: 20 });
    const sd = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'rollingStdev')!;
    expect(sd.axisGroup).toBe(sd.id);
    expect(sd.unit).toBe(find(ctx, 'iv21').unit); // formats as a vol
  });
});

describe('a study of a multi-output study reads ONE named output (TDL-STUDYCHAIN)', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('a study OF a MACD reads its Line, picked, and says so in the label', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    const macd = all(ctx).find((c) => c.derive?.op === 'macd')!;
    expect(macd.style).toBe('lines');

    const before = all(ctx).length;
    actor.send({ type: 'series.addStudy', targetId: macd.id, op: 'sma', period: 10 });
    expect(all(ctx)).toHaveLength(before + 1);
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    // Never a bare nested multi-output spec: the pick is IN the spec…
    expect(sma.derive!.inputs).toEqual([{ from: macd.derive, output: 'Line' }]);
    // …so the column is its own (the engine names a pick `…#Line`)…
    expect(sma.column).toBe(deriveId(sma.derive!));
    expect(sma.column).toContain('#Line');
    // …and the label names the output it reads.
    expect(sma.label).toBe(`${macd.label} · Line · SMA(10)`);
    // Recorded as the MACD's child, so the chain reads as one pipeline.
    expect(sma.parentIds).toEqual([macd.id]);
  });

  it('a study of a Donchian reads its MIDDLE — not the Upper it declares first', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'donchian', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'donchian')!;
    expect(band.style).toBe('band');
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 10 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.derive!.inputs).toEqual([{ from: band.derive, output: 'Middle' }]);
    expect(sma.label).toContain(' · Middle · SMA(10)');
  });

  it('a single-output target is still nested bare, with no output in the label', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 10 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    expect(ema.derive!.inputs).toEqual([sma.derive]);
    expect(ema.label).toBe(`${sma.label} · EMA(10)`);
  });

  it("an axis-sharing study of an OWN-axis study joins its source's axis, not the row's", () => {
    // An SMA shares its source's scale. Its source here, a MACD, is on its own
    // axis (a MACD is a price MOVE, nowhere near the price's level) — so the
    // SMA belongs on THAT axis. Landing on the row's shared axis put a line
    // hovering near zero on the price's scale.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    const macd = all(ctx).find((c) => c.derive?.op === 'macd')!;
    expect(macd.axisGroup).toBe(macd.id);
    actor.send({ type: 'series.addStudy', targetId: macd.id, op: 'sma', period: 10 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.axisGroup).toBe(macd.axisGroup);
    expect(configAxisId('bottom', sma)).toBe(configAxisId('bottom', macd));
  });

  it('retuning the MACD carries the pick: the SMA follows, still reading Line', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    const macd = all(ctx).find((c) => c.derive?.op === 'macd')!;
    actor.send({ type: 'series.addStudy', targetId: macd.id, op: 'sma', period: 10 });
    const param = opParams('macd')[0]!.name;
    actor.send({ type: 'series.setStudyParam', id: macd.id, name: param, value: 7 });
    const macd2 = all(ctx).find((c) => c.id === macd.id)!;
    expect(macd2.derive!.params![param]).toBe(7);
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.derive!.inputs).toEqual([{ from: macd2.derive, output: 'Line' }]);
  });

  it('a BAND as a pair leg reads its Middle — a Donchian spread is not its top edge', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'donchian', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'donchian')!;
    actor.send({
      type: 'series.addPair',
      a: { metricId: band.id },
      b: { metricId: 'price' },
      op: 'diff',
    });
    const spread = all(ctx).find((c) => c.derive?.op === 'diff')!;
    expect(spread).toBeDefined();
    expect(spread.derive!.inputs[0]).toEqual({ from: band.derive, output: 'Middle' });
  });

  it('a study of a band still decomposes as a pair leg (unjoined legs group)', () => {
    // PR #18 review, MEDIUM: the picked shape `sma(bollinger#Middle)` stopped
    // decomposing in `readPart`, so an unjoined pair over it was refused.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'bollinger', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'bollinger')!;
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 5 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({
      type: 'series.addPair',
      a: { metricId: sma.id },
      b: { metricId: 'price' },
      op: 'none',
    });
    expect(all(ctx).filter((c) => c.group)).toHaveLength(2);
  });

  it('an unjoined pair over a BAND groups the band itself', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'bollinger', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'bollinger')!;
    actor.send({
      type: 'series.addPair',
      a: { metricId: band.id },
      b: { metricId: 'price' },
      op: 'none',
    });
    const grouped = all(ctx).filter((c) => c.group);
    expect(grouped).toHaveLength(2);
    expect(grouped.some((c) => c.id === band.id)).toBe(true);
  });

  it('refuses a multi-output study as a pair LEG', () => {
    // Same prefix problem as a study target: the spread would read a column
    // that does not exist. `+Compare` was offered on a MACD and meant nothing.
    const { actor, ctx, idOf, leg } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    const macd = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'macd')!;
    const before = ctx().rows.flatMap((r) => r.configs).length;
    actor.send({
      type: 'series.addPair',
      a: { metricId: macd.id },
      b: { metricId: leg('iv21') },
      op: 'ratio',
    });
    expect(ctx().rows.flatMap((r) => r.configs)).toHaveLength(before);
  });

  it('"Pair all visible" SKIPS a multi-output study rather than raising a refused add', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    actor.send({ type: 'series.compareAll' });
    const macd = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'macd')!;
    // Not a leg, and no `cmp_` twin was minted for it…
    expect(macd.group).toBeUndefined();
    expect(
      ctx()
        .rows.flatMap((r) => r.configs)
        .some((c) => c.column.includes('cmp_') && c.derive?.op === 'macd'),
    ).toBe(false);
    // …while the ordinary metrics around it did pair.
    expect(
      ctx()
        .rows.flatMap((r) => r.configs)
        .filter((c) => c.group).length,
    ).toBeGreaterThan(0);
  });
});

describe("a data node draws one or several of its bar's columns (series.setDataColumns)", () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);
  it('re-points to one column, and the label names it off the close', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    const base = all(ctx).find((c) => c.id === price)!.label;
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['low'] });
    const p = all(ctx).find((c) => c.id === price)!;
    expect(p.column).toBe('low');
    expect(p.fan).toBeUndefined();
    expect(p.label).toBe(`${base} · Low`);
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['close'] });
    expect(all(ctx).find((c) => c.id === price)!.label).toBe(base);
  });

  it('draws several as lines (a band from two), and back to one line', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    const base = all(ctx).find((c) => c.id === price)!.label;
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['open', 'close'] });
    let p = all(ctx).find((c) => c.id === price)!;
    expect([p.column, p.fan, p.style, p.label]).toEqual([
      'open',
      ['open', 'close'],
      'lines',
      `${base} · Open, Close`,
    ]);
    actor.send({ type: 'series.patch', id: price, patch: { style: 'band' } });
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['open', 'high', 'close'] });
    p = all(ctx).find((c) => c.id === price)!;
    expect(p.style).toBe('lines'); // three cannot be a band
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['close'] });
    p = all(ctx).find((c) => c.id === price)!;
    expect([p.column, p.fan, p.style]).toEqual(['close', undefined, 'line']);
  });

  it('keeps a study built on it, recording the node where it was found by column', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.addStudy', targetId: price, op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    const legacy = ctx().rows.map((r) => ({
      ...r,
      configs: r.configs.map((c) => (c.id === sma.id ? { ...c, parentIds: undefined } : c)),
    }));
    const h = start(legacy);
    h.actor.send({ type: 'series.setDataColumns', id: price, columns: ['low'] });
    const after = all(h.ctx).find((c) => c.id === sma.id)!;
    expect(after.parentIds?.[0]).toBe(price);
    expect(sourcesOf(all(h.ctx), after).map((p) => p.id)).toEqual([price]);
  });

  it('refuses a non-bar node, a study, duplicates, nothing, and no change', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.addStudy', targetId: price, op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(dataColumnsAllowed(ctx(), idOf('iv21'), ['iv63'])).toBe(false);
    expect(dataColumnsAllowed(ctx(), sma.id, ['low'])).toBe(false);
    expect(dataColumnsAllowed(ctx(), price, ['low', 'low'])).toBe(false);
    expect(dataColumnsAllowed(ctx(), price, [])).toBe(false);
    expect(dataColumnsAllowed(ctx(), price, ['close'])).toBe(false);
    expect(dataColumnsAllowed(ctx(), price, ['volume'])).toBe(false);
  });

  it('study labels name the column the study reads, off the close (#35 review)', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    const base = all(ctx).find((c) => c.id === price)!.label;
    actor.send({ type: 'series.addStudy', targetId: price, op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.setStudyInput', id: sma.id, column: 'low' });
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['low'] });
    actor.send({ type: 'series.setStudyInput', id: sma.id, column: 'high' });
    expect(all(ctx).find((c) => c.id === sma.id)!.label).toBe(`${base} · High · SMA(20)`);
    // A study added on a node drawing two columns names the one it reads.
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['open', 'close'] });
    actor.send({ type: 'series.addStudy', targetId: price, op: 'ema', period: 20 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    expect(ema.label).toBe(`${base} · Open · EMA(20)`);
  });

  it('keeps the bar order, so a reordered pick is no change (#35 review)', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['close', 'open'] });
    expect(all(ctx).find((c) => c.id === price)!.fan).toEqual(['open', 'close']);
    expect(dataColumnsAllowed(ctx(), price, ['close', 'open'])).toBe(false);
  });

  it('a candle drawn from another single column becomes its line; a patch keeps the node drawable', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.patch', id: price, patch: { style: 'candle' } });
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['low'] });
    expect(all(ctx).find((c) => c.id === price)!.style).toBe('line');
    // A band needs a band: a one-column node keeps a drawable style.
    actor.send({ type: 'series.patch', id: price, patch: { style: 'band' } });
    expect(all(ctx).find((c) => c.id === price)!.style).toBe('line');
    // A fan means something only as lines or a band.
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['open', 'close'] });
    actor.send({ type: 'series.patch', id: price, patch: { style: 'line' } });
    const p = all(ctx).find((c) => c.id === price)!;
    expect([p.style, p.fan, p.column]).toEqual(['line', undefined, 'open']);
  });

  it('bandMiddle is preset identity', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'bollinger', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'bollinger')!;
    const before = canonRows(ctx().rows);
    actor.send({ type: 'series.patch', id: band.id, patch: { bandMiddle: false } });
    expect(canonRows(ctx().rows)).not.toBe(before);
  });

  it('outputBars: false is preset identity only where it draws differently', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    const macd = all(ctx).find((c) => c.derive?.op === 'macd')!;
    const before = canonRows(ctx().rows);
    // `true` is the default: the same preset.
    actor.send({ type: 'series.patch', id: macd.id, patch: { outputBars: true } });
    expect(canonRows(ctx().rows)).toBe(before);
    actor.send({ type: 'series.patch', id: macd.id, patch: { outputBars: false } });
    const lines = canonRows(ctx().rows);
    expect(lines).not.toBe(before);
    // A study with no bars draws the same either way.
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'stochastic', period: 20 });
    const sto = all(ctx).find((c) => c.derive?.op === 'stochastic')!;
    const withSto = canonRows(ctx().rows);
    actor.send({ type: 'series.patch', id: sto.id, patch: { outputBars: false } });
    expect(canonRows(ctx().rows)).toBe(withSto);
  });

  it('records a parent only on its own source', () => {
    const rows = initialRows();
    rows[1]!.configs.push(
      cfg('price2', { unit: '$', axis: 'R', source: 'price2', column: 'close' }),
      cfg('sma2', {
        unit: '$',
        axis: 'R',
        source: 'price2',
        column: 'p1:sma(close;period=20)',
        derive: { op: 'sma', inputs: ['close'], params: { period: 20 } },
      }),
    );
    const { actor, ctx, idOf } = start(rows);
    const price = all(ctx).find((c) => c.source === 'price')!.id;
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['low'] });
    const other = all(ctx).find((c) => c.source === 'price2' && c.derive);
    expect(other).toBeDefined();
    expect(other!.parentIds?.[0]).not.toBe(price);
    void idOf;
  });

  it('a study added on a multi-column node reads its column, not a fan', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['open', 'close'] });
    actor.send({ type: 'series.addStudy', targetId: price, op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.fan).toBeUndefined();
    expect(sma.derive!.inputs).toEqual(['open']);
  });
});

describe("the data node's output picker: which column a study reads (series.setStudyInput)", () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);
  const bandOnClose = () => {
    const h = start();
    const close = all(h.ctx).find((c) => c.column === 'close')!;
    h.actor.send({ type: 'series.addStudy', targetId: close.id, op: 'bollinger', period: 20 });
    const band = all(h.ctx).find((c) => c.derive?.op === 'bollinger')!;
    return { ...h, close, band };
  };

  it('switches the column in place, and the study stays under its price', () => {
    const { actor, ctx, close, band } = bandOnClose();
    expect(inputAllowed(ctx(), band.id, 'high')).toBe(true);
    actor.send({ type: 'series.setStudyInput', id: band.id, column: 'high' });
    const after = all(ctx).find((c) => c.id === band.id)!;
    expect(after.derive!.inputs).toEqual(['high']);
    expect(after.column).toBe(deriveId(after.derive!));
    expect(after.label).toBe(`${close.label} · High · BOLLINGER(20, 2)`);
    expect(after.color).toBe(band.color); // identity kept
    // Off the price's own column, the price still parents it — recorded.
    expect(sourcesOf(all(ctx), after).map((p) => p.id)).toEqual([close.id]);
    expect(after.parentIds?.[0]).toBe(close.id);
  });

  it("back on the data node's own column, the label loses the segment", () => {
    const { actor, ctx, close, band } = bandOnClose();
    actor.send({ type: 'series.setStudyInput', id: band.id, column: 'high' });
    actor.send({ type: 'series.setStudyInput', id: band.id, column: 'close' });
    const after = all(ctx).find((c) => c.id === band.id)!;
    expect(after.derive!.inputs).toEqual(['close']);
    expect(after.label).toBe(`${close.label} · BOLLINGER(20, 2)`);
  });

  it('carries what is built on the study', () => {
    const { actor, ctx, band } = bandOnClose();
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 10 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.setStudyInput', id: band.id, column: 'low' });
    const band2 = all(ctx).find((c) => c.id === band.id)!;
    const sma2 = all(ctx).find((c) => c.id === sma.id)!;
    expect(studyPick(sma2.derive!)?.from).toEqual(band2.derive);
    expect(sma2.column).toBe(deriveId(sma2.derive!));
  });

  it("refuses a study of a SERIES: an ATR's bar roles are not a target", () => {
    const { actor, ctx, close } = bandOnClose();
    actor.send({ type: 'series.addStudy', targetId: close.id, op: 'atr', period: 14 });
    const atr = all(ctx).find((c) => c.derive?.op === 'atr')!;
    for (const col of ['open', 'high', 'low', 'close'])
      expect(inputAllowed(ctx(), atr.id, col)).toBe(false);
  });

  it("refuses a vol source's columns and a catalog metric", () => {
    const h = start();
    const iv21 = all(h.ctx).find((c) => c.column === 'iv21')!;
    h.actor.send({ type: 'series.addStudy', targetId: iv21.id, op: 'sma', period: 20 });
    const sma = all(h.ctx).find((c) => c.derive?.op === 'sma')!;
    expect(inputAllowed(h.ctx(), sma.id, 'iv63')).toBe(false); // each is its own metric
    h.actor.send({ type: 'series.add', catalogId: RV, rowId: 'top' });
    const rv = all(h.ctx).find((c) => c.column === RV)!;
    expect(rv).toBeDefined();
    expect(inputAllowed(h.ctx(), rv.id, 'iv21')).toBe(false); // a metric, not a study
  });

  it('records the price node for a study saved before studies recorded parents', () => {
    const { ctx, close, band } = bandOnClose();
    // Strip the record, as a layout from before `parentIds` would carry it.
    const legacy = ctx().rows.map((r) => ({
      ...r,
      configs: r.configs.map((c) => (c.id === band.id ? { ...c, parentIds: undefined } : c)),
    }));
    const h = start(legacy);
    expect(all(h.ctx).find((c) => c.id === band.id)!.parentIds).toBeUndefined();
    h.actor.send({ type: 'series.setStudyInput', id: band.id, column: 'high' });
    const after = all(h.ctx).find((c) => c.id === band.id)!;
    expect(after.parentIds?.[0]).toBe(close.id);
    expect(sourcesOf(all(h.ctx), after).map((p) => p.id)).toEqual([close.id]);
  });

  it('refuses the current column, a study of a study, and a data node itself', () => {
    const { actor, ctx, close, band } = bandOnClose();
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 10 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(inputAllowed(ctx(), band.id, 'close')).toBe(false); // already read
    expect(inputAllowed(ctx(), sma.id, 'high')).toBe(false); // reads a study, not a column
    expect(inputAllowed(ctx(), close.id, 'high')).toBe(false); // not a study
    expect(inputAllowed(ctx(), band.id, '')).toBe(false);
    const before = all(ctx).find((c) => c.id === sma.id)!;
    actor.send({ type: 'series.setStudyInput', id: sma.id, column: 'high' });
    expect(all(ctx).find((c) => c.id === sma.id)).toEqual(before);
  });
});

describe('the output picker: which output a study reads (TDL-STUDYCHAIN step 2)', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);
  const macdWithSma = () => {
    const h = start();
    h.actor.send({ type: 'series.addStudy', targetId: h.idOf('close'), op: 'macd', period: 20 });
    const macd = all(h.ctx).find((c) => c.derive?.op === 'macd')!;
    h.actor.send({ type: 'series.addStudy', targetId: macd.id, op: 'sma', period: 10 });
    const sma = all(h.ctx).find((c) => c.derive?.op === 'sma')!;
    return { ...h, macd, sma };
  };

  it('switches the output in place: same identity, new column, label follows', () => {
    const { actor, ctx, macd, sma } = macdWithSma();
    expect(outputAllowed(ctx(), sma.id, 'Hist')).toBe(true);
    actor.send({ type: 'series.setStudyOutput', id: sma.id, output: 'Hist' });
    const after = all(ctx).find((c) => c.id === sma.id)!;
    expect(after.derive!.inputs).toEqual([{ from: macd.derive, output: 'Hist' }]);
    expect(after.column).toContain('#Hist');
    expect(after.label).toBe(`${macd.label} · Hist · SMA(10)`);
    expect(after.color).toBe(sma.color); // identity kept: ink, axis, everything
    expect(after.axisGroup).toBe(sma.axisGroup);
  });

  it('refuses an output the source does not declare, the current one, and a non-pick', () => {
    const { actor, ctx, sma, idOf } = macdWithSma();
    expect(outputAllowed(ctx(), sma.id, 'Nope')).toBe(false);
    expect(outputAllowed(ctx(), sma.id, 'Line')).toBe(false); // already read
    expect(outputAllowed(ctx(), idOf('close'), 'Line')).toBe(false); // raw column
    const before = all(ctx).find((c) => c.id === sma.id)!;
    actor.send({ type: 'series.setStudyOutput', id: sma.id, output: 'Nope' });
    expect(all(ctx).find((c) => c.id === sma.id)).toEqual(before);
  });

  it('carries what is built on the study: an EMA of the SMA follows the switch', () => {
    const { actor, ctx, sma } = macdWithSma();
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 5 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    actor.send({ type: 'series.setStudyOutput', id: sma.id, output: 'Signal' });
    const sma2 = all(ctx).find((c) => c.id === sma.id)!;
    const ema2 = all(ctx).find((c) => c.id === ema.id)!;
    expect(ema2.derive!.inputs).toEqual([sma2.derive]);
    expect(ema2.column).toBe(deriveId(ema2.derive!));
  });

  it('a study reading high/low can be RETUNED (its unit no longer drifts to unitless)', () => {
    // A Donchian reads high/low, which no catalog entry names. Their unit read
    // as '', so the re-spec computed '' against a seated '$' and the unit gate
    // refused every period change of it, and of anything built on it.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'donchian', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'donchian')!;
    expect(respecAllowed(ctx(), band.id, 'period', 30)).toBe(true);
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 10 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(respecAllowed(ctx(), sma.id, 'period', 30)).toBe(true);
    expect(outputAllowed(ctx(), sma.id, 'Upper')).toBe(true);
    actor.send({ type: 'series.setStudyParam', id: band.id, name: 'period', value: 30 });
    expect(all(ctx).find((c) => c.id === band.id)!.derive!.params!.period).toBe(30);
    expect(all(ctx).find((c) => c.id === band.id)!.unit).toBe('$');
  });

  it('a study of a LOCKED symbol can be retuned: its unit is the column’s (review on #50)', () => {
    const spec = { op: 'sma', inputs: ['cmp_@SPY_close'], params: { period: 20 } };
    const rows: RowState[] = [
      {
        id: 'top',
        height: 0,
        configs: [cfg(deriveId(spec), { derive: spec, unit: '$', source: 'price' })],
      },
    ];
    const { actor, ctx, idOf } = start(rows);
    const id = idOf(deriveId(spec));
    expect(respecAllowed(ctx(), id, 'period', 30)).toBe(true);
    actor.send({ type: 'series.setStudyParam', id, name: 'period', value: 30 });
    const after = all(ctx).find((c) => c.id === id)!;
    expect(after.derive!.params!.period).toBe(30);
    // Recomputed from the column it reads, which is a price on another symbol.
    expect(after.unit).toBe('$');
  });

  it('a PAIR is not offered the picker, even with a picked band leg', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'donchian', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'donchian')!;
    actor.send({
      type: 'series.addPair',
      a: { metricId: band.id },
      b: { metricId: 'price' },
      op: 'diff',
    });
    const pair = all(ctx).find((c) => c.derive?.op === 'diff')!;
    expect(outputAllowed(ctx(), pair.id, 'Upper')).toBe(false);
    actor.send({ type: 'series.setStudyOutput', id: pair.id, output: 'Upper' });
    expect(all(ctx).find((c) => c.id === pair.id)).toEqual(pair);
  });

  it('a study on its SOURCE axis may not switch to an output in another unit', () => {
    const { actor, ctx, idOf } = start();
    actor.send({
      type: 'series.addStudy',
      targetId: idOf('close'),
      op: 'linearRegression',
      period: 20,
    });
    const reg = all(ctx).find((c) => c.derive?.op === 'linearRegression')!;
    actor.send({ type: 'series.addStudy', targetId: reg.id, op: 'sma', period: 10 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.axisGroup).toBe(reg.axisGroup);
    expect(outputAllowed(ctx(), sma.id, 'R2')).toBe(false); // unitless on a $ scale
    expect(outputAllowed(ctx(), sma.id, 'Slope')).toBe(true); // same unit
  });

  it('a seated study with no label (persisted garbage) is refused, never kills the actor', () => {
    const { ctx, sma } = macdWithSma();
    const rows = ctx().rows.map((r) => ({
      ...r,
      configs: r.configs.map((c) => (c.id === sma.id ? ({ ...c, label: undefined } as never) : c)),
    }));
    const h = start(rows);
    h.actor.send({ type: 'series.setStudyOutput', id: sma.id, output: 'Hist' });
    expect(h.actor.getSnapshot().status).toBe('active');
  });

  it('adding a study of high/low and retuning it agree about its unit', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'atr', period: 14 });
    const atr = all(ctx).find((c) => c.derive?.op === 'atr')!;
    expect(atr.unit).toBe('$');
    actor.send({ type: 'series.setStudyParam', id: atr.id, name: 'period', value: 20 });
    expect(all(ctx).find((c) => c.id === atr.id)!.unit).toBe('$');
  });

  it('a study saved BARE (before picks) reads output 0, and switching writes a pick', () => {
    const band: DeriveSpec = { op: 'donchian', inputs: ['high', 'low'], params: { period: 20 } };
    const bare: DeriveSpec = { op: 'sma', inputs: [band], params: { period: 10 } };
    const rows: RowState[] = [
      {
        id: 'bottom',
        height: 0,
        configs: [
          cfg(deriveId(bare), {
            derive: bare,
            label: 'Price · DONCHIAN(20) · SMA(10)',
            unit: '$',
            axis: 'R',
            source: 'price',
          }),
          cfg('price', { unit: '$', axis: 'R', source: 'price', column: 'close' }),
        ],
      },
    ];
    const { actor, ctx } = start(rows);
    const old = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(studyPick(old.derive!)).toMatchObject({ output: 'Upper', explicit: false });
    // Picking Upper explicitly is a real edit (it names what was silent)…
    expect(outputAllowed(ctx(), old.id, 'Upper')).toBe(true);
    actor.send({ type: 'series.setStudyOutput', id: old.id, output: 'Middle' });
    const fixed = all(ctx).find((c) => c.id === old.id)!;
    expect(fixed.derive!.inputs).toEqual([{ from: band, output: 'Middle' }]);
    expect(fixed.label).toBe('Price · DONCHIAN(20) · Middle · SMA(10)');
  });
});

describe('hiding a metric hides what is built on it', () => {
  it('cascades the eye to its studies, and to studies of those studies', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const sma = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 10 });
    const at = (col: string) =>
      ctx()
        .rows.flatMap((r) => r.configs)
        .find((c) => c.column === col)!;
    const smaCol = sma.column;
    const emaCol = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'ema')!.column;

    actor.send({ type: 'series.toggleVisible', id: idOf('iv21') });
    // A `Price · SMA` left drawing over a hidden Price read as the eye not
    // working. The whole pipeline follows, transitively.
    expect(at('iv21').visible).toBe(false);
    expect(at(smaCol).visible).toBe(false);
    expect(at(emaCol).visible).toBe(false);
  });

  it('lets a study be clicked back on UNDER a hidden metric', () => {
    // The point of writing the studies' `visible` rather than gating on the
    // parent: the parent's state is a default, not a veto (Peter, 2026-09-12).
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const smaId = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'sma')!.id;

    actor.send({ type: 'series.toggleVisible', id: idOf('iv21') });
    actor.send({ type: 'series.toggleVisible', id: smaId });
    const flat = () => ctx().rows.flatMap((r) => r.configs);
    expect(flat().find((c) => c.id === idOf('iv21'))!.visible).toBe(false); // still ghosted
    expect(flat().find((c) => c.id === smaId)!.visible).toBe(true); // …and drawing
  });

  it('clears a SELECTED or EXPANDED study when its parent is hidden (re-cut review, M1)', () => {
    // The pointers used to clear on `event.id` alone: hide the parent and its
    // study stayed selected + expanded with no chip to un-select it from.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const smaId = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'sma')!.id;
    actor.send({ type: 'select', id: smaId });
    actor.send({ type: 'expand', id: smaId });
    expect(ctx().selected).toBe(smaId);
    expect(ctx().expanded).toBe(smaId);

    actor.send({ type: 'series.toggleVisible', id: idOf('iv21') });
    expect(ctx().selected).toBeNull();
    expect(ctx().expanded).toBeNull();

    // Showing the parent again never clears — and never re-selects.
    actor.send({ type: 'select', id: smaId });
    actor.send({ type: 'series.toggleVisible', id: idOf('iv21') });
    expect(ctx().selected).toBe(smaId);
  });

  it('leaves a derived CATALOG metric alone — it is not built on the metric', () => {
    // The realized-vol line reads `ccVar` and is added independently; dragging
    // it along was already the wrong call for a move, and it is wrong here too.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: RV });
    actor.send({ type: 'series.toggleVisible', id: idOf('iv21') });
    expect(
      ctx()
        .rows.flatMap((r) => r.configs)
        .find((c) => c.column === RV)!.visible,
    ).toBe(true);
  });

  it("a LEG's eye still leaves its partner alone", () => {
    // The one place the cascade must NOT follow: legs are peers, and the pair's
    // own eye is the control that hides both. Sharing the travel set here made
    // one leg's eye hide the other.
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'none',
    });
    const members = ctx()
      .rows.flatMap((r) => r.configs)
      .filter((c) => c.group);
    const b = members.find((m) => m.group!.side === 'B')!;
    actor.send({ type: 'series.toggleVisible', id: b.id });
    const after = ctx()
      .rows.flatMap((r) => r.configs)
      .filter((c) => c.group);
    expect(after.find((m) => m.group!.side === 'B')!.visible).toBe(false);
    expect(after.find((m) => m.group!.side === 'A')!.visible).toBe(true);
  });
});

describe('a study needing bar columns is refused on a source without them (re-cut review, M2)', () => {
  it('refuses `atr` on the vol series, and accepts it on price', () => {
    // The menu already hid such ops; the picker stays open across picks and a
    // preset can replay an add, so the GUARD is where the refusal must live —
    // else the config seats, the fold skips it, and it computes silence.
    const { actor, cols, idOf } = start();
    const before = cols();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'atr', period: 14 });
    expect(cols()).toEqual(before);
    expect(studyOfferable('vol', 'atr')).toBe(false);
    expect(studyOfferable('price', 'atr')).toBe(true);
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'atr', period: 14 });
    expect(cols().length).toBe(before.length + 1);
  });
});

describe("the palette is the host's (TerminalInput.palette)", () => {
  it('hands a second copy of a metric the first key its row is not using', () => {
    // The fixture's iv21 is 'blue'; the host's palette does not contain blue, so
    // the first FREE key is the palette's first — the copy never shares an ink.
    const { actor, ctx } = start(initialRows(), ['red', 'green']);
    actor.send({ type: 'series.add', catalogId: 'iv21' });
    const vol = ctx().rows[0]!.configs;
    expect(vol.map((c) => c.color).sort()).toEqual(['blue', 'red']);
  });

  it("with no palette, a SPLIT pair's legs keep the pair's colour on the split path too", () => {
    // The same default on the other path that hands out colours: splitting a
    // joined pair into a leg group. With nothing to draw from, leg B keeps the
    // pair's ink rather than a colour the machine invented.
    const { actor, ctx, leg } = start(initialRows(), []);
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'none',
    });
    const members = ctx()
      .rows.flatMap((r) => r.configs)
      .filter((c) => c.group);
    expect(members).toHaveLength(2);
    expect(new Set(members.map((m) => m.color)).size).toBe(1);
  });

  it("with no palette, a copy keeps the original's colour rather than inventing one", () => {
    // The documented default: a host that supplies no palette gets no colour the
    // machine made up — the chart draws exactly what it was given.
    const { actor, ctx } = start(initialRows(), []);
    actor.send({ type: 'series.add', catalogId: 'iv21' });
    const vol = ctx().rows[0]!.configs;
    expect(vol).toHaveLength(2);
    expect(vol.map((c) => c.color)).toEqual(['blue', 'blue']);
  });
});

describe('a spread draws in the colour the host reserves for one', () => {
  const pair = (actor: ReturnType<typeof start>['actor'], leg: (c: string) => string) =>
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv42') },
      op: 'diff',
    });

  it('takes `spreadColor` over the first free palette key', () => {
    // A spread is a different KIND of line from its legs, and a palette whose
    // hues MEAN something (one reserved for comparison, say) cannot say that by
    // position — so the host names it.
    const { actor, ctx, leg } = start(initialRows(), ['blue', 'amber', 'teal'], 'purple');
    pair(actor, leg);
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive && isPairOp(c.derive.op))!;
    expect(spread.color).toBe('purple');
  });

  it('falls back to the first key its row is not using when the host names none', () => {
    const { actor, ctx, leg } = start(initialRows(), ['blue', 'amber', 'teal']);
    pair(actor, leg);
    const spread = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive && isPairOp(c.derive.op))!;
    expect(spread.color).toBe('amber'); // blue is the seeded iv21
  });
});

/**
 * **A metric seated twice** (`TDL-CMPDUP`) — price on two rows, each growing its
 * own chain of studies (Peter, 2026-09-28).
 *
 * The two copies' studies SHARE A COLUMN — they compute the same numbers — so
 * nothing a spec names can tell them apart. Every walk here resolves by the
 * parent a study recorded when it was added (`parentIds`), and each test below
 * is aimed at one of the places the old by-column answer went wrong: a removal
 * cascading through the other copy, a retune re-pointing the other copy's
 * chain, and the no-branching rule seeing the other copy's child as its own.
 */
describe('a metric seated twice (TDL-CMPDUP)', () => {
  /** Every seated config computing `column`, in row order. */
  const allOf = (ctx: () => { rows: RowState[] }, column: string) =>
    ctx()
      .rows.flatMap((r) => r.configs)
      .filter((c) => c.column === column);
  const rowOf = (ctx: () => { rows: RowState[] }, id: string) =>
    ctx().rows.find((r) => r.configs.some((c) => c.id === id))?.id;

  /** iv21 on BOTH rows, an SMA(20) on each. */
  const twoCopies = () => {
    const h = start();
    h.actor.send({ type: 'series.add', catalogId: 'iv21', rowId: 'bottom' });
    const [topIv, botIv] = allOf(h.ctx, 'iv21');
    expect(topIv && botIv).toBeTruthy();
    h.actor.send({ type: 'series.addStudy', targetId: topIv!.id, op: 'sma', period: 20 });
    h.actor.send({ type: 'series.addStudy', targetId: botIv!.id, op: 'sma', period: 20 });
    const smas = allOf(h.ctx, deriveId(SMA20));
    const topSma = smas.find((s) => s.parentIds?.[0] === topIv!.id)!;
    const botSma = smas.find((s) => s.parentIds?.[0] === botIv!.id)!;
    return { ...h, topIv: topIv!, botIv: botIv!, topSma, botSma };
  };

  it('seats the same study on each copy, each on its OWN row and parent', () => {
    const { ctx, topIv, botIv, topSma, botSma } = twoCopies();
    expect(allOf(ctx, deriveId(SMA20))).toHaveLength(2);
    expect(topSma.id).not.toBe(botSma.id);
    // Each study lands beside the config it was added from — not both beside
    // whichever copy a column lookup happened to find first.
    expect(rowOf(ctx, topSma.id)).toBe(rowOf(ctx, topIv.id));
    expect(rowOf(ctx, botSma.id)).toBe(rowOf(ctx, botIv.id));
  });

  it('removing one copy’s study takes ITS chain and leaves the other', () => {
    const { actor, ctx, topSma, botSma } = twoCopies();
    actor.send({ type: 'series.addStudy', targetId: topSma.id, op: 'ema', period: 10 });
    actor.send({ type: 'series.addStudy', targetId: botSma.id, op: 'ema', period: 10 });
    const ema = deriveId(emaOf(SMA20, 10));
    expect(allOf(ctx, ema)).toHaveLength(2);

    actor.send({ type: 'series.remove', id: botSma.id });

    // The BOTTOM chain is gone — the SMA and the EMA built on it.
    const left = ctx().rows.flatMap((r) => r.configs);
    expect(left.some((c) => c.id === botSma.id)).toBe(false);
    expect(allOf(ctx, ema)).toHaveLength(1);
    // …and the top chain is whole. The old walk kept ONE config per column in a
    // Map, so this removal could cascade through whichever copy it kept.
    expect(left.some((c) => c.id === topSma.id)).toBe(true);
    expect(allOf(ctx, ema)[0]!.parentIds).toEqual([topSma.id]);
  });

  it('retuning one copy leaves the OTHER copy’s chain computing what it did', () => {
    const { actor, ctx, topSma, botSma } = twoCopies();
    actor.send({ type: 'series.addStudy', targetId: topSma.id, op: 'ema', period: 10 });
    actor.send({ type: 'series.addStudy', targetId: botSma.id, op: 'ema', period: 10 });

    actor.send({ type: 'series.setStudyParam', id: topSma.id, name: 'period', value: 50 });

    const byId = (id: string) =>
      ctx()
        .rows.flatMap((r) => r.configs)
        .find((c) => c.id === id)!;
    const children = (id: string) =>
      ctx()
        .rows.flatMap((r) => r.configs)
        .filter((c) => c.parentIds?.[0] === id);
    // The retuned copy, and the EMA on it, follow the new period…
    expect(byId(topSma.id).column).toBe(deriveId(SMA50));
    expect(children(topSma.id)[0]!.column).toBe(deriveId(emaOf(SMA50, 10)));
    // …and the untouched copy's chain does NOT. The substitution is by column,
    // and both EMAs read the same one; without the parent check, retuning the
    // top SMA silently re-pointed the bottom EMA at it.
    expect(byId(botSma.id).column).toBe(deriveId(SMA20));
    expect(children(botSma.id)[0]!.column).toBe(deriveId(emaOf(SMA20, 10)));
  });

  it('the no-branching rule is PER COPY', () => {
    const { actor, ctx, topSma, botSma } = twoCopies();
    actor.send({ type: 'series.addStudy', targetId: topSma.id, op: 'ema', period: 10 });
    // The bottom SMA has no study of its own, so one may be built on it — the
    // top SMA's EMA reads the same column, and by column that looked like the
    // bottom SMA already had a child.
    actor.send({ type: 'series.addStudy', targetId: botSma.id, op: 'ema', period: 10 });
    expect(allOf(ctx, deriveId(emaOf(SMA20, 10)))).toHaveLength(2);
    // …and a SECOND study on the top one is still a branch, still refused.
    actor.send({ type: 'series.addStudy', targetId: topSma.id, op: 'ema', period: 30 });
    expect(allOf(ctx, deriveId(emaOf(SMA20, 30)))).toHaveLength(0);
  });

  // --- PR #16 review ---------------------------------------------------------
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);
  const byId = (ctx: () => { rows: RowState[] }, id: string) => all(ctx).find((c) => c.id === id);

  it('a spread over one copy’s study stays on THAT copy (HIGH)', () => {
    const { actor, ctx, topSma, botSma, botIv } = twoCopies();
    actor.send({
      type: 'series.addPair',
      a: { metricId: botSma.id },
      b: { metricId: botIv.id },
      op: 'ratio',
    });
    const spread = all(ctx).find((c) => c.derive?.op === 'ratio')!;
    expect(spread.parentIds).toEqual([botSma.id, botIv.id]);

    // Retuning the OTHER copy's SMA does not move the spread…
    actor.send({ type: 'series.setStudyParam', id: topSma.id, name: 'period', value: 50 });
    expect(byId(ctx, spread.id)!.column).toBe(spread.column);
    // …retuning its own does…
    actor.send({ type: 'series.setStudyParam', id: botSma.id, name: 'period', value: 30 });
    expect(byId(ctx, spread.id)!.column).not.toBe(spread.column);
    // …and removing the other copy's SMA leaves it seated. With no recorded
    // parents the spread resolved to the FIRST SMA by column — the top one —
    // and all three of these went to the wrong copy.
    actor.send({ type: 'series.remove', id: topSma.id });
    expect(byId(ctx, spread.id)).toBeDefined();
  });

  it('a study reading the BAR columns is not the child of what it was added from', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    // An ATR from the SMA's button reads high/low/close — nothing the SMA
    // publishes — so nothing about it is recorded as the SMA's.
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'atr', period: 14 });
    const atr = all(ctx).find((c) => c.derive?.op === 'atr')!;
    expect(atr).toBeDefined();
    expect(atr.parentIds).toBeUndefined();
    // So the SMA has no child yet, and may take one (no-branching)…
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 10 });
    expect(all(ctx).some((c) => c.derive?.op === 'ema')).toBe(true);
    // …and removing it does not take the ATR, which never read it.
    actor.send({ type: 'series.remove', id: sma.id });
    expect(byId(ctx, atr.id)).toBeDefined();
  });

  it('an orphan whose recorded parent is gone does not re-bind to the other copy', () => {
    const { actor, ctx, idOf } = start();
    const first = idOf('iv21');
    actor.send({ type: 'series.add', catalogId: 'iv21', rowId: rowOf(ctx, first) });
    const second = allOf(ctx, 'iv21').find((c) => c.id !== first)!;
    expect(rowOf(ctx, second.id)).toBe(rowOf(ctx, first));
    actor.send({ type: 'series.addStudy', targetId: second.id, op: 'sma', period: 20 });
    const sma = allOf(ctx, deriveId(SMA20))[0]!;

    // A raw column outlives the config that displayed it, so removing the
    // second copy leaves its study seated…
    actor.send({ type: 'series.remove', id: second.id });
    expect(byId(ctx, sma.id)).toBeDefined();
    // …but not adopted by the FIRST copy: its eye does not carry the orphan.
    actor.send({ type: 'series.toggleVisible', id: first });
    expect(byId(ctx, first)!.visible).toBe(false);
    expect(byId(ctx, sma.id)!.visible).toBe(true);
  });

  it('a compare from the SECOND copy in one row pairs that copy', () => {
    const { actor, ctx, idOf } = start();
    const first = idOf('iv21');
    const row = rowOf(ctx, first)!;
    actor.send({ type: 'series.add', catalogId: 'iv21', rowId: row });
    // The copy LATER in the row, whichever that is — a lookup by column finds
    // the earlier one, so this is the copy it would get wrong.
    const [earlier, later] = allOf(ctx, 'iv21');
    actor.send({
      type: 'series.addPair',
      a: { metricId: later!.id, entity: 'primary' },
      b: { metricId: later!.id, entity: 'compare' },
      op: 'none',
      rowId: row,
    });
    expect(byId(ctx, later!.id)!.group).toBeDefined();
    expect(byId(ctx, earlier!.id)!.group).toBeUndefined();
  });

  it('a patch cannot rewrite which config a study is on', () => {
    const { actor, ctx, topSma, botIv } = twoCopies();
    actor.send({
      type: 'series.patch',
      id: topSma.id,
      patch: { parentIds: [botIv.id] } as never,
    });
    expect(byId(ctx, topSma.id)!.parentIds).toEqual(topSma.parentIds);
  });

  it('a config written before `parentIds` still finds its parent by column', () => {
    // A persisted chain with no recorded parents — what every preset saved
    // before this change looks like. One config per column, so the column
    // fallback is unambiguous for it.
    const rows = initialRows();
    const iv = rows[0]!.configs.find((c) => c.column === 'iv21')!;
    const sma: SeriesConfig = {
      ...iv,
      id: 's-legacy-sma',
      column: deriveId(SMA20),
      label: 'SMA',
      derive: SMA20,
    };
    const ema: SeriesConfig = {
      ...iv,
      id: 's-legacy-ema',
      column: deriveId(emaOf(SMA20, 10)),
      label: 'EMA',
      derive: emaOf(SMA20, 10),
    };
    rows[0] = { ...rows[0]!, configs: [ema, sma, ...rows[0]!.configs] };
    const { actor, ctx } = start(rows);
    // Removing the SMA still cascades to the EMA on it.
    actor.send({ type: 'series.remove', id: 's-legacy-sma' });
    const left = ctx()
      .rows.flatMap((r) => r.configs)
      .map((c) => c.id);
    expect(left).not.toContain('s-legacy-sma');
    expect(left).not.toContain('s-legacy-ema');
  });
});

describe('a study in its own units opens on its own row (TDL-OSCROW)', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);
  const rowOf = (ctx: () => { rows: RowState[] }, id: string) =>
    ctx().rows.findIndex((r) => r.configs.some((c) => c.id === id));

  it('opens an RSI on a fresh fixed-height row under its target, expanded', () => {
    const { actor, ctx, idOf } = start();
    const seq = ctx().rowSeq;
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    expect(ctx().rows).toHaveLength(3);
    expect(rowOf(ctx, rsi.id)).toBe(2); // under the price's row (the last one)
    const row = ctx().rows[2]!;
    expect(row.configs).toHaveLength(1);
    expect(row.height).toBeGreaterThan(0); // a fixed strip; the top row keeps the slack
    expect(ctx().rows.filter((r) => r.height === 0)).toHaveLength(1);
    expect(ctx().rowSeq).toBe(seq + 1);
    expect(ctx().expanded).toBe(rsi.id);
  });

  it('keeps a study that reads in its source units (an SMA) on the source row', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'sma', period: 20 });
    expect(ctx().rows).toHaveLength(2);
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(rowOf(ctx, sma.id)).toBe(rowOf(ctx, idOf('close')));
  });

  it('a study OF an own-row study shares its row and its scale', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    actor.send({ type: 'series.addStudy', targetId: rsi.id, op: 'sma', period: 5 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(rowOf(ctx, sma.id)).toBe(rowOf(ctx, rsi.id));
    expect(sma.axisGroup).toBe(rsi.axisGroup);
  });

  it('at the row cap, overlays on its own axis as before', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'row.add' });
    expect(ctx().rows).toHaveLength(MAX_ROWS);
    const seq = ctx().rowSeq;
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    expect(ctx().rows).toHaveLength(MAX_ROWS);
    expect(rowOf(ctx, rsi.id)).toBe(rowOf(ctx, idOf('close')));
    expect(rsi.axisGroup).toBe(rsi.id);
    expect(ctx().rowSeq).toBe(seq);
  });

  it('a study in its own units OF A STUDY stays with its chain, on its own axis', () => {
    // A chain is one pipeline the panel reads within a row; split across rows,
    // a middle link showed as the tail (tidal #212 review).
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    expect(ctx().rows).toHaveLength(2);
    expect(rowOf(ctx, rsi.id)).toBe(rowOf(ctx, sma.id));
    expect(rsi.axisGroup).toBe(rsi.id);
  });

  it('a study in its own units OF A PAIR LEG stays with its pair', () => {
    // A compare side is one pipeline; on another row its oscillator fell out
    // of the pair (tidal #212 review, HIGH).
    const { actor, ctx, idOf } = start([{ id: 'top', height: 0, configs: [cfg('iv21')] }]);
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({
      type: 'series.addPair',
      a: { metricId: 'iv63' },
      b: { metricId: 'iv21' },
      op: 'none',
    });
    const legA = all(ctx).find((c) => c.group?.side === 'A')!;
    actor.send({ type: 'series.addStudy', targetId: legA.id, op: 'rsi', period: 14 });
    expect(ctx().rows).toHaveLength(1);
  });

  it('a derived catalog metric (realized vol) is a metric: its RSI gets a row', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.add', catalogId: RV });
    actor.send({ type: 'series.addStudy', targetId: idOf(RV), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    expect(ctx().rows).toHaveLength(3);
    expect(ctx().rows[rowOf(ctx, rsi.id)]!.configs).toHaveLength(1);
  });

  it("removing a row is removing its series: a raw metric's own-row RSI stays", () => {
    // The same rule `series.remove` keeps (a study of a raw metric reads the
    // data, not the config), so the two ways of removing agree.
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    actor.send({ type: 'row.remove', id: 'bottom' });
    expect(ctx().rows.map((r) => r.configs.map((c) => c.id))).toEqual([[idOf('iv21')], [rsi.id]]);
    expect(ctx().rows.filter((r) => r.height === 0)).toHaveLength(1);
  });

  it('removing a row takes a study of one of its STUDIES, on any row', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 5 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    actor.send({ type: 'series.moveToRow', id: ema.id, rowId: 'top' });
    actor.send({ type: 'select', id: ema.id });
    actor.send({ type: 'row.remove', id: 'bottom' });
    expect(ctx().rows.map((r) => r.configs.map((c) => c.column))).toEqual([['iv21']]);
    expect(ctx().selected).toBeNull();
  });

  it('removing a row keeps a spread on another row that reads one of its metrics', () => {
    const { actor, ctx } = start([
      { id: 'top', height: 0, configs: [cfg('iv21')] },
      { id: 'mid', height: 150, configs: [cfg('iv63')] },
    ]);
    actor.send({
      type: 'series.addPair',
      a: { metricId: 'iv63' },
      b: { metricId: 'iv21' },
      op: 'ratio',
    });
    actor.send({ type: 'row.remove', id: 'top' });
    expect(ctx().rows.map((r) => r.configs.map((c) => c.column))).toEqual([
      [deriveId(RATIO_63_21), 'iv63'],
    ]);
  });

  it('removing a raw metric keeps its own-row study (it reads the data), and prunes its row', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    actor.send({ type: 'series.remove', id: idOf('iv21') });
    // The vol row emptied and went; the RSI's row is now on top and absorbs slack.
    expect(ctx().rows.map((r) => r.configs.map((c) => c.id))).toEqual([[rsi.id], [idOf('close')]]);
    expect(ctx().rows[0]!.height).toBe(0);
  });

  it('hiding the source hides its study on the other row', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    actor.send({ type: 'series.toggleVisible', id: idOf('close') });
    expect(all(ctx).find((c) => c.id === rsi.id)!.visible).toBe(false);
    actor.send({ type: 'series.toggleVisible', id: idOf('close') });
    expect(all(ctx).find((c) => c.id === rsi.id)!.visible).toBe(true);
  });

  it('moving the source to another row leaves its own-row study where it is', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    const rsiRow = ctx().rows[rowOf(ctx, rsi.id)]!.id;
    actor.send({ type: 'series.moveToRow', id: idOf('close'), rowId: 'top' });
    expect(rowOf(ctx, idOf('close'))).toBe(0);
    expect(ctx().rows[rowOf(ctx, rsi.id)]!.id).toBe(rsiRow);
  });

  it('moving the study back onto its source row removes the row it leaves', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    const rsi = all(ctx).find((c) => c.derive?.op === 'rsi')!;
    actor.send({ type: 'series.moveToRow', id: rsi.id, rowId: 'bottom' });
    expect(ctx().rows).toHaveLength(2);
    expect(rowOf(ctx, rsi.id)).toBe(rowOf(ctx, idOf('close')));
  });
});

describe('row bookkeeping around own-row studies (TDL-OSCROW, PR #21 review)', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('group.remove never leaves the terminal with no rows', () => {
    const { actor, ctx, idOf } = start([{ id: 'top', height: 0, configs: [cfg('iv21')] }]);
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const a = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 50 });
    const b = all(ctx).find((c) => c.derive?.op === 'sma' && c.id !== a.id)!;
    actor.send({
      type: 'series.addPair',
      a: { metricId: a.id },
      b: { metricId: b.id },
      op: 'none',
    });
    const groupId = all(ctx).find((c) => c.id === a.id)!.group!.id;
    actor.send({ type: 'series.remove', id: idOf('iv21') });
    actor.send({ type: 'group.remove', groupId });
    expect(ctx().rows).toHaveLength(1);
    expect(ctx().rows[0]!.height).toBe(0);
  });

  it('a re-seeded stack mints row ids past the ones it already holds', () => {
    const { actor, ctx, idOf } = start([
      { id: 'top', height: 0, configs: [cfg('iv21')] },
      { id: 'row-2', height: 150, configs: [cfg('iv63')] },
    ]);
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'rsi', period: 14 });
    const ids = ctx().rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a cross-row move that empties the remainder row hands the slack on', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'rsi', period: 14 });
    actor.send({ type: 'series.moveToRow', id: idOf('iv21'), rowId: 'bottom' });
    expect(ctx().rows).toHaveLength(2);
    expect(ctx().rows.filter((r) => r.height === 0)).toHaveLength(1);
  });

  it('oscillators of one target stack in the order added', () => {
    const { actor, ctx, idOf } = start([{ id: 'top', height: 0, configs: [cfg('iv21')] }]);
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'rsi', period: 14 });
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'macd', period: 20 });
    expect(ctx().rows.map((r) => r.configs.map((c) => c.derive?.op ?? c.column))).toEqual([
      ['iv21'],
      ['rsi'],
      ['macd'],
    ]);
  });
});

describe('a single-output histogram study opens as bars', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('an Awesome Oscillator is bars; an RSI stays a line', () => {
    const { actor, ctx, idOf } = start();
    actor.send({
      type: 'series.addStudy',
      targetId: idOf('close'),
      op: 'awesomeOscillator',
      period: 5,
    });
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'rsi', period: 14 });
    expect(all(ctx).find((c) => c.derive?.op === 'awesomeOscillator')?.style).toBe('bar');
    expect(all(ctx).find((c) => c.derive?.op === 'rsi')?.style).toBe('line');
  });
});

describe('a study run on SEVERAL outputs of its parent (a fan)', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);
  const withBand = () => {
    const h = start();
    h.actor.send({
      type: 'series.addStudy',
      targetId: h.idOf('close'),
      op: 'bollinger',
      period: 20,
    });
    const band = all(h.ctx).find((c) => c.derive?.op === 'bollinger')!;
    return { ...h, band };
  };

  it("an SMA of a band's two edges is ONE study drawing a band of smoothed edges", () => {
    const { actor, ctx, band } = withBand();
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'sma',
      period: 5,
      outputs: ['Lower', 'Upper'], // click order: the fan follows the band's own
    });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.fan).toEqual(['Upper', 'Lower']);
    expect(sma.style).toBe('band');
    expect(sma.derive!.inputs).toEqual([{ from: band.derive, output: 'Upper' }]);
    expect(sma.column).toBe(deriveId(sma.derive!));
    expect(sma.label).toBe(`${band.label} · Upper, Lower · SMA(5)`);
    // One spec folded per edge, and the band reads both of them.
    const specs = configSpecs(sma);
    expect(specs.map((x) => x.inputs[0])).toEqual([
      { from: band.derive, output: 'Upper' },
      { from: band.derive, output: 'Lower' },
    ]);
    expect(configColumns(sma)).toEqual(specs.map(deriveId));
    expect(sma.color).toBe(band.color);
  });

  it('all three outputs is a band with a centre; two non-edge outputs are lines', () => {
    const { actor, ctx, band, idOf } = withBand();
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'sma',
      period: 5,
      outputs: ['Middle', 'Upper', 'Lower'],
    });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.style).toBe('band');
    expect(configColumns(sma)).toHaveLength(3);
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'macd', period: 20 });
    const macd = all(ctx).find((c) => c.derive?.op === 'macd')!;
    actor.send({
      type: 'series.addStudy',
      targetId: macd.id,
      op: 'ema',
      period: 5,
      outputs: ['Line', 'Signal'],
    });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    expect(ema.style).toBe('lines');
    expect(ema.fan).toEqual(['Line', 'Signal']);
  });

  it('refuses outputs the parent does not offer, and a fan of a multi-output study', () => {
    const { actor, ctx, band } = withBand();
    const before = all(ctx).length;
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'sma',
      period: 5,
      outputs: ['Nope'],
    });
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'macd',
      period: 12,
      outputs: ['Upper', 'Lower'],
    });
    expect(all(ctx)).toHaveLength(before);
  });

  it('a study of a fanned study continues every line by default, and retunes with it', () => {
    const { actor, ctx, band } = withBand();
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'sma',
      period: 5,
      outputs: ['Upper', 'Lower'],
    });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 3 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    expect(ema.fan).toEqual(['Upper', 'Lower']);
    expect(ema.style).toBe('band');
    // The label does not repeat what its parent's already says.
    expect(ema.label).toBe(`${sma.label} · EMA(3)`);
    expect(sourcesOf(all(ctx), ema).map((c) => c.id)).toEqual([sma.id]);
    // Retune the SMA: the EMA's every line follows.
    actor.send({ type: 'series.setStudyParam', id: sma.id, name: 'period', value: 8 });
    const ema2 = all(ctx).find((c) => c.id === ema.id)!;
    const sma2 = all(ctx).find((c) => c.id === sma.id)!;
    expect(configSpecs(ema2).map((x) => x.inputs[0])).toEqual(configSpecs(sma2));
  });

  it('a study of ONE line of a fanned study is built on it', () => {
    const { actor, ctx, band } = withBand();
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'sma',
      period: 5,
      outputs: ['Upper', 'Lower'],
    });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({
      type: 'series.addStudy',
      targetId: sma.id,
      op: 'ema',
      period: 3,
      outputs: ['Lower'],
    });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    expect(ema.fan).toBeUndefined();
    expect(ema.style).toBe('line');
    expect(ema.parentIds).toEqual([sma.id]);
    expect(ema.label).toBe(`${sma.label} · Lower · EMA(3)`);
    expect(sourcesOf(all(ctx), ema).map((c) => c.id)).toEqual([sma.id]);
    // Retune the SMA: the EMA keeps reading the Lower line.
    actor.send({ type: 'series.setStudyParam', id: sma.id, name: 'period', value: 8 });
    const sma2 = all(ctx).find((c) => c.id === sma.id)!;
    expect(all(ctx).find((c) => c.id === ema.id)!.derive!.inputs).toEqual([configSpecs(sma2)[1]]);
    // Removing the SMA takes the EMA with it.
    actor.send({ type: 'series.remove', id: sma.id });
    expect(all(ctx).some((c) => c.id === ema.id)).toBe(false);
  });

  it('switches outputs in place: one to many, many to one', () => {
    const { actor, ctx, band } = withBand();
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 5 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(sma.fan).toBeUndefined();
    expect(studyOutputChoices(ctx(), sma.id)).toEqual(['Middle', 'Upper', 'Lower']);
    expect(outputsAllowed(ctx(), sma.id, ['Middle'])).toBe(false); // already
    expect(outputsAllowed(ctx(), sma.id, ['Upper', 'Lower'])).toBe(true);
    actor.send({ type: 'series.setStudyOutputs', id: sma.id, outputs: ['Upper', 'Lower'] });
    const fanned = all(ctx).find((c) => c.id === sma.id)!;
    expect(fanned.fan).toEqual(['Upper', 'Lower']);
    expect(fanned.style).toBe('band');
    expect(fanned.label).toBe(`${band.label} · Upper, Lower · SMA(5)`);
    actor.send({ type: 'series.setStudyOutputs', id: sma.id, outputs: ['Lower'] });
    const one = all(ctx).find((c) => c.id === sma.id)!;
    expect(one.fan).toBeUndefined();
    expect(one.style).toBe('line');
    expect(one.derive!.inputs).toEqual([{ from: band.derive, output: 'Lower' }]);
    expect(one.label).toBe(`${band.label} · Lower · SMA(5)`);
  });

  it('refuses a fan change under a study built on it', () => {
    const { actor, ctx, band } = withBand();
    actor.send({ type: 'series.addStudy', targetId: band.id, op: 'sma', period: 5 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 3 });
    expect(outputsAllowed(ctx(), sma.id, ['Upper', 'Lower'])).toBe(false);
    expect(outputsAllowed(ctx(), sma.id, ['Upper'])).toBe(true); // one to one still follows
  });
});

describe('the review fixes for a fan (tidal-ts #30)', () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('the single-output event is refused on a fanned study, so the spec and fan stay in step', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('close'), op: 'bollinger', period: 20 });
    const band = all(ctx).find((c) => c.derive?.op === 'bollinger')!;
    actor.send({
      type: 'series.addStudy',
      targetId: band.id,
      op: 'sma',
      period: 5,
      outputs: ['Upper', 'Lower'],
    });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    expect(outputAllowed(ctx(), sma.id, 'Middle')).toBe(false);
    actor.send({ type: 'series.setStudyOutput', id: sma.id, output: 'Middle' });
    expect(all(ctx).find((c) => c.id === sma.id)).toEqual(sma);
  });

  it('outputs passed for a single-output target are ignored, as documented', () => {
    const { actor, ctx, idOf } = start();
    const before = all(ctx).length;
    actor.send({
      type: 'series.addStudy',
      targetId: idOf('close'),
      op: 'sma',
      period: 20,
      outputs: ['Upper'],
    });
    expect(all(ctx).length).toBe(before + 1);
    expect(all(ctx).find((c) => c.derive?.op === 'sma')!.fan).toBeUndefined();
  });
});

describe("a study's colour follows its parent's", () => {
  const all = (ctx: () => { rows: RowState[] }) => ctx().rows.flatMap((r) => r.configs);

  it('recolouring a metric recolours the chain built on it, unless one was given its own', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.addStudy', targetId: price, op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 5 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    expect(sma.color).toBe(find(ctx, 'close').color);
    expect(ema.color).toBe(sma.color);
    actor.send({ type: 'series.patch', id: price, patch: { color: 'pink' } });
    expect(all(ctx).find((c) => c.id === sma.id)!.color).toBe('pink');
    expect(all(ctx).find((c) => c.id === ema.id)!.color).toBe('pink');
    // Give the EMA its own colour: the next recolour leaves it alone.
    actor.send({ type: 'series.patch', id: ema.id, patch: { color: 'green' } });
    actor.send({ type: 'series.patch', id: price, patch: { color: 'teal' } });
    expect(all(ctx).find((c) => c.id === sma.id)!.color).toBe('teal');
    expect(all(ctx).find((c) => c.id === ema.id)!.color).toBe('green');
  });

  it('stops at a study given its own colour, even when one below it matches the root', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    const root = find(ctx, 'close').color;
    actor.send({ type: 'series.addStudy', targetId: price, op: 'sma', period: 20 });
    const sma = all(ctx).find((c) => c.derive?.op === 'sma')!;
    actor.send({ type: 'series.addStudy', targetId: sma.id, op: 'ema', period: 5 });
    const ema = all(ctx).find((c) => c.derive?.op === 'ema')!;
    // The SMA is given its own colour; the EMA under it keeps the root's colour
    // (now a choice made under the SMA, not an inherited one).
    actor.send({ type: 'series.patch', id: sma.id, patch: { color: 'green' } });
    actor.send({ type: 'series.patch', id: ema.id, patch: { color: root } });
    actor.send({ type: 'series.patch', id: price, patch: { color: 'pink' } });
    expect(all(ctx).find((c) => c.id === sma.id)!.color).toBe('green');
    expect(all(ctx).find((c) => c.id === ema.id)!.color).toBe(root);
  });
});

describe("a data source's comparison side locked to a symbol (source.setLock)", () => {
  it('locks and unlocks a source, and only that source', () => {
    const { actor, ctx } = start();
    actor.send({ type: 'source.setLock', source: 'price', symbol: 'SPY' });
    expect(ctx().sourceLocks).toEqual({ price: 'SPY' });
    actor.send({ type: 'source.setLock', source: 'vol', symbol: 'QQQ' });
    actor.send({ type: 'source.setLock', source: 'price', symbol: 'DIA' });
    expect(ctx().sourceLocks).toEqual({ price: 'DIA', vol: 'QQQ' });
    actor.send({ type: 'source.setLock', source: 'price', symbol: null });
    expect(ctx().sourceLocks).toEqual({ vol: 'QQQ' });
  });

  it('refuses a name that would break the column prefix, and an empty source', () => {
    const { actor, ctx } = start();
    for (const bad of ['', 'A_B', 'S P Y', 42 as never])
      actor.send({ type: 'source.setLock', source: 'price', symbol: bad });
    actor.send({ type: 'source.setLock', source: '', symbol: 'SPY' });
    expect(ctx().sourceLocks).toEqual({});
  });

  it('a preset carries its locks, and a preset without them unlocks', () => {
    const { actor, ctx, saved } = start();
    actor.send({ type: 'preset.save', slot: 0 });
    expect(saved.at(-1)![0]).not.toHaveProperty('sourceLocks');
    actor.send({ type: 'source.setLock', source: 'price', symbol: 'SPY' });
    // The lock is part of the look: the live chart no longer matches slot 0.
    expect(activeSlot(ctx().presets.plain, ctx().rows, ctx().sourceLocks)).toBeNull();
    actor.send({ type: 'preset.save', slot: 1 });
    expect(saved.at(-1)![1]!.sourceLocks).toEqual({ price: 'SPY' });
    expect(activeSlot(ctx().presets.plain, ctx().rows, ctx().sourceLocks)).toBe(1);
    actor.send({ type: 'preset.select', slot: 0 });
    expect(ctx().sourceLocks).toEqual({});
    actor.send({ type: 'preset.select', slot: 1 });
    expect(ctx().sourceLocks).toEqual({ price: 'SPY' });
  });

  it('starts from the locks the host seeds', () => {
    const { storage } = fakeStorage();
    const actor = createActor(terminalMachine, {
      input: {
        initialRows: initialRows(),
        initialSourceLocks: { vol: 'SPY' },
        catalog: CATALOG,
        storage,
      },
    });
    actor.start();
    expect(actor.getSnapshot().context.sourceLocks).toEqual({ vol: 'SPY' });
  });

  it('drops a per-line lock or wiring an older build saved, seeded or from a preset', () => {
    const stale = initialRows().map((r) => ({
      ...r,
      configs: r.configs.map(
        (c) => ({ ...c, compareOn: 'SPY', compareWith: { id: 'x' } }) as never,
      ),
    }));
    const { storage } = fakeStorage();
    storage.loadPresets = () => [
      { rows: stale },
      ...Array.from({ length: PRESET_SLOTS - 1 }, () => null),
    ];
    const actor = createActor(terminalMachine, {
      input: { initialRows: stale, catalog: CATALOG, storage },
    });
    actor.start();
    const lines = () => actor.getSnapshot().context.rows.flatMap((r) => r.configs);
    expect(lines().some((c) => 'compareOn' in c || 'compareWith' in c)).toBe(false);
    actor.send({ type: 'preset.select', slot: 0 });
    expect(lines().some((c) => 'compareOn' in c || 'compareWith' in c)).toBe(false);
  });

  it('cleans the seeded locks as it does a stored set', () => {
    const { storage } = fakeStorage();
    const actor = createActor(terminalMachine, {
      input: {
        initialRows: initialRows(),
        initialSourceLocks: { vol: 'A_B', price: 'SPY' },
        catalog: CATALOG,
        storage,
      },
    });
    actor.start();
    expect(actor.getSnapshot().context.sourceLocks).toEqual({ price: 'SPY' });
  });

  it("reads a stored preset's locks, keeping only names the guard would take", () => {
    expect(validLocks({ price: 'SPY', vol: 'A_B', x: 3, '': 'QQQ' })).toEqual({ price: 'SPY' });
    expect(validLocks(null)).toEqual({});
    expect(validLocks(['SPY'])).toEqual({});
  });
});

describe('a compare function on a metric (series.setCompareFn)', () => {
  it('sets and clears the function on a metric, and a preset tells them apart', () => {
    const { actor, ctx, idOf } = start();
    const iv = idOf('iv21');
    const before = canonRows(ctx().rows);
    actor.send({ type: 'series.setCompareFn', id: iv, fn: 'ratio' });
    expect(find(ctx, 'iv21').compareFn).toBe('ratio');
    // A function is composition: the same rows with and without it are two looks.
    expect(canonRows(ctx().rows)).not.toBe(before);
    actor.send({ type: 'series.setCompareFn', id: iv, fn: 'diff' });
    expect(find(ctx, 'iv21').compareFn).toBe('diff');
    actor.send({ type: 'series.setCompareFn', id: iv, fn: null });
    // Cleared by removing the key, so it persists like a config that never had one.
    expect('compareFn' in find(ctx, 'iv21')).toBe(false);
    expect(canonRows(ctx().rows)).toBe(before);
  });

  it('is not set by a patch, which would go around the guard (PR #45 review)', () => {
    const { actor, ctx, idOf } = start();
    const iv = idOf('iv21');
    actor.send({
      type: 'series.patch',
      id: iv,
      // An untyped caller: the patch type leaves the field out.
      patch: { compareFn: 'ratio' } as never,
    });
    expect('compareFn' in find(ctx, 'iv21')).toBe(false);
    // …and a patch that names something else keeps a function set the right way.
    actor.send({ type: 'series.setCompareFn', id: iv, fn: 'ratio' });
    actor.send({ type: 'series.patch', id: iv, patch: { color: 'green' } });
    expect(find(ctx, 'iv21').compareFn).toBe('ratio');
  });

  it('is dropped when the metric becomes a pair leg (PR #45 review)', () => {
    const { actor, ctx, idOf, leg } = start();
    actor.send({ type: 'series.add', catalogId: 'iv63' });
    actor.send({ type: 'series.setCompareFn', id: idOf('iv63'), fn: 'ratio' });
    expect(find(ctx, 'iv63').compareFn).toBe('ratio');
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv63') },
      b: { metricId: leg('iv21') },
      op: 'none',
    });
    const leg63 = find(ctx, 'iv63');
    expect(leg63.group).toBeDefined();
    expect('compareFn' in leg63).toBe(false);
  });

  it('is dropped when a data node fans out to several columns (PR #45 review)', () => {
    const { actor, ctx, idOf } = start();
    const price = idOf('close');
    actor.send({ type: 'series.setCompareFn', id: price, fn: 'ratio' });
    expect(find(ctx, 'close').compareFn).toBe('ratio');
    actor.send({ type: 'series.setDataColumns', id: price, columns: ['open', 'close'] });
    const p = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.id === price)!;
    expect(p.fan).toBeDefined();
    expect('compareFn' in p).toBe(false);
  });

  it('hashes a config with no function exactly as before the field existed', () => {
    // A saved preset must still light its slot after the upgrade.
    const rows = initialRows();
    const json = JSON.parse(canonRows(rows));
    expect(json[0][1][0]).toHaveLength(23); // the 0.21 shape
  });

  it('leaves the spec, the column and the studies alone: the host rewrites at render', () => {
    const { actor, ctx, idOf } = start();
    const iv = idOf('iv21');
    actor.send({ type: 'series.addStudy', targetId: iv, op: 'sma', period: 20 });
    actor.send({ type: 'series.setCompareFn', id: iv, fn: 'ratio' });
    expect(find(ctx, 'iv21').derive).toBeUndefined();
    expect(find(ctx, deriveId(SMA20)).derive).toEqual(SMA20);
    expect(find(ctx, deriveId(SMA20)).compareFn).toBeUndefined();
  });

  it('is refused on a study: the function sits straight after the metric', () => {
    const { actor, ctx, idOf } = start();
    actor.send({ type: 'series.addStudy', targetId: idOf('iv21'), op: 'sma', period: 20 });
    const sma = idOf(deriveId(SMA20));
    actor.send({ type: 'series.setCompareFn', id: sma, fn: 'ratio' });
    expect(find(ctx, deriveId(SMA20)).compareFn).toBeUndefined();
  });

  it('is allowed on a derived catalog metric, which is a root, not a study', () => {
    const rows: RowState[] = [
      { id: 'top', height: 0, configs: [cfg(RV, { derive: RV_SPEC, unit: 'variance' })] },
    ];
    const { actor, ctx, idOf } = start(rows);
    actor.send({ type: 'series.setCompareFn', id: idOf(RV), fn: 'logRatio' });
    expect(find(ctx, RV).compareFn).toBe('logRatio');
  });

  it('refuses whatever already states its symbols or draws several lines', () => {
    expect(compareFnAllowed(cfg('iv21'))).toBe(true);
    expect(compareFnAllowed(cfg('cmp_iv21'))).toBe(false);
    expect(compareFnAllowed(cfg(deriveId(RATIO_21_CMP), { derive: RATIO_21_CMP }))).toBe(false);
    expect(compareFnAllowed(cfg(deriveId(RATIO_63_21), { derive: RATIO_63_21 }))).toBe(false);
    expect(compareFnAllowed(cfg('iv21', { group: { id: 'g', side: 'A' } }))).toBe(false);
    expect(compareFnAllowed(cfg('iv21', { style: 'band' }))).toBe(false);
    expect(compareFnAllowed(cfg('close', { fan: ['open', 'close'] }))).toBe(false);
    expect(compareFnAllowed(cfg(deriveId(SMA20), { derive: SMA20 }))).toBe(false);
  });

  it('can always be cleared, and an unknown function is refused', () => {
    const rows: RowState[] = [
      // Persisted on something that can no longer carry one: still removable.
      { id: 'top', height: 0, configs: [cfg('iv21', { style: 'band', compareFn: 'ratio' })] },
    ];
    const { actor, ctx, idOf } = start(rows);
    actor.send({ type: 'series.setCompareFn', id: idOf('iv21'), fn: null });
    expect(find(ctx, 'iv21').compareFn).toBeUndefined();
    const fresh = start();
    actor.stop();
    fresh.actor.send({
      type: 'series.setCompareFn',
      id: fresh.idOf('iv21'),
      fn: 'sma' as unknown as 'ratio',
    });
    expect(find(fresh.ctx, 'iv21').compareFn).toBeUndefined();
  });
});

describe('series.addPair across two data sources', () => {
  const spreadOf = (ctx: () => { rows: RowState[] }) =>
    ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'ratio');

  it("folds on A's source, reading B's columns under its source prefix", () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('price') },
      op: 'ratio',
    });
    const spread = spreadOf(ctx)!;
    expect(spread.source).toBe('vol');
    expect(spread.derive!.inputs).toEqual(['iv21', '~price_close']);
  });

  it('a symbol prefix goes in front of the source prefix', () => {
    const { actor, ctx, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('price'), entity: 'compare', symbol: 'SPY' },
      op: 'ratio',
    });
    expect(spreadOf(ctx)!.derive!.inputs).toEqual(['iv21', 'cmp_@SPY_~price_close']);
  });

  it('a B already reading the comparison reads it on its own source', () => {
    const { actor, ctx, leg, idOf } = start();
    // A price-source spread over the comparison, then that spread as B.
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('price') },
      b: { metricId: leg('price'), entity: 'compare' },
      op: 'diff',
    });
    const priceSpread = idOf('p1:diff(close+cmp_close;)');
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: priceSpread },
      op: 'ratio',
    });
    expect(spreadOf(ctx)!.derive!.inputs).toEqual([
      'iv21',
      { op: 'diff', inputs: ['~price_close', 'cmp_~price_close'] },
    ]);
  });

  it("refuses two sources unjoined: each line is its own source's", () => {
    const { actor, ctx, leg } = start();
    const before = ctx().rows;
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('price') },
      op: 'none',
    });
    expect(ctx().rows).toBe(before);
  });
});

describe("series.setPairOut: a compare's Out", () => {
  const pair = () => {
    const { actor, ctx, leg, idOf } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv21'), entity: 'compare' },
      op: 'ratio',
    });
    return { actor, ctx, idOf, id: idOf('p1:ratio(iv21+cmp_iv21;)') };
  };
  const find = (ctx: () => { rows: RowState[] }, id: string) =>
    ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.id === id)!;

  it('Pass through flags it and keeps the function; a function clears the flag', () => {
    const { actor, ctx, id } = pair();
    actor.send({ type: 'series.setPairOut', id, out: 'none' });
    expect(find(ctx, id).passThrough).toBe(true);
    expect(find(ctx, id).derive!.op).toBe('ratio');
    actor.send({ type: 'series.setPairOut', id, out: 'ratio' });
    expect('passThrough' in find(ctx, id)).toBe(false);
  });

  it('another function re-specs the compare and what is built on it', () => {
    const { actor, ctx, id, idOf } = pair();
    actor.send({ type: 'series.addStudy', targetId: id, op: 'sma', period: 20 });
    actor.send({ type: 'series.setPairOut', id, out: 'diff' });
    const c = find(ctx, id);
    expect(c.derive!.op).toBe('diff');
    expect(c.column).toBe('p1:diff(iv21+cmp_iv21;)');
    expect(c.label).toMatch(/−|-/);
    expect(idOf('p1:sma(p1:diff(iv21+cmp_iv21;);period=20)')).not.toMatch(/^no-config/);
  });

  it('refuses anything that is not a compare', () => {
    const { actor, ctx, idOf } = pair();
    const before = ctx().rows;
    actor.send({ type: 'series.setPairOut', id: idOf('iv21'), out: 'none' });
    expect(ctx().rows).toBe(before);
  });

  it('refuses a function that would leave a shared axis holding two units', () => {
    const { actor, ctx, idOf, leg } = start();
    actor.send({
      type: 'series.addPair',
      a: { metricId: leg('iv21') },
      b: { metricId: leg('iv63') },
      op: 'diff',
    });
    const id = idOf('p1:diff(iv21+iv63;)');
    // Put the spread (still in %) on iv21's scale.
    actor.send({ type: 'axis.swapSide', memberId: idOf('iv21') });
    actor.send({ type: 'axis.toggleLink', id });
    expect(find(ctx, id).axisGroup).toBeUndefined();
    // A ratio has no unit, so it cannot share iv21's % scale: refused.
    const before = ctx().rows;
    actor.send({ type: 'series.setPairOut', id, out: 'ratio' });
    expect(ctx().rows).toBe(before);
    // Pass through keeps the function, so nothing about the axis changes.
    actor.send({ type: 'series.setPairOut', id, out: 'none' });
    expect(find(ctx, id).passThrough).toBe(true);
  });

  it('a compare built on a compare keeps a readable name when its function changes', () => {
    const { actor, ctx, id } = pair();
    actor.send({
      type: 'series.addPair',
      a: { metricId: id },
      b: { metricId: 'iv63' },
      op: 'ratio',
    });
    const outer = ctx()
      .rows.flatMap((r) => r.configs)
      .find((c) => c.derive?.op === 'ratio' && c.id !== id)!;
    actor.send({ type: 'series.setPairOut', id: outer.id, out: 'diff' });
    const label = find(ctx, outer.id).label;
    expect(label).toContain(find(ctx, id).label);
    expect(label).not.toMatch(/undefined|p1:/);
  });

  it('a patch cannot set the flag', () => {
    const { actor, ctx, id } = pair();
    actor.send({
      type: 'series.patch',
      id,
      patch: { passThrough: true } as Partial<SeriesConfig>,
    });
    expect('passThrough' in find(ctx, id)).toBe(false);
  });

  it('drops a stored flag on anything that is not a compare', () => {
    const rows = initialRows();
    rows[0]!.configs = [cfg('iv21', { passThrough: true } as Partial<SeriesConfig>)];
    const { ctx } = start(rows);
    expect('passThrough' in ctx().rows[0]!.configs[0]!).toBe(false);
  });

  it('Pass through reads as a different look', () => {
    const { actor, ctx, id } = pair();
    const fn = canonRows(ctx().rows);
    actor.send({ type: 'series.setPairOut', id, out: 'none' });
    expect(canonRows(ctx().rows)).not.toBe(fn);
    actor.send({ type: 'series.setPairOut', id, out: 'ratio' });
    expect(canonRows(ctx().rows)).toBe(fn);
  });
});
