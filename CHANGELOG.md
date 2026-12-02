# Changelog

All packages release together on one version.

## 0.33.0 — 2026-12-02

A compare's **Out** can be changed after it is made, Pass through included
(Peter: a host's "add compare" dialog lists only the functions, but the node
still passes through).

- **`SeriesConfig.passThrough`** (chart): on a compare, draw its two inputs
  (A solid, B dashed) instead of the function's one line. The spec keeps its
  function. The host does the drawing.
- **`series.setPairOut { id, out }`** (terminal) and **`useSetPairOut()`**:
  `'none'` sets Pass through; a function clears it and, when it differs,
  re-specs the compare and everything built on it (as a study's period
  does), relabelled. Refused for anything that is not a compare, for a
  function its dependents cannot take, and for one that would leave a shared
  axis holding two units. `passThrough` is part of a preset's look; a patch
  cannot set it, and a stored value other than `true`, or one on anything
  but a compare, is dropped.

## 0.32.0 — 2026-12-02

A compare's two series may come from **two data sources** (a vol line against
a price line).

- **`series.addPair`** (terminal) no longer refuses legs of different
  sources. The compare is folded on leg A's source, and leg B reads its
  columns under ITS OWN source's prefix (`~price_close`), which the fold joins
  onto A's rows; a symbol's prefix goes in front (`cmp_@SPY_~price_close`).
  A study in leg B (its own, or a seated one it copies) runs on A's rows, as
  every compare does, and like a comparison-bound leg it is a copy: retuning
  the seated study does not reach it. So a host whose two sources arrive at
  different grains should not offer a windowed study there.
- **`underPrefix`** (core): a source prefix onto a leaf already reading
  another symbol goes after that symbol's prefix (`cmp_close` →
  `cmp_~price_close`) instead of leaving the leaf alone.
- **`readPart`** (core): a leaf of another source of this symbol
  (`~price_close`) reads as `entity: 'primary'`, not `'compare'`. Still refused: an unjoined pair across sources (each line belongs
  on its own source), and a source name a prefix cannot carry.

## 0.31.0 — 2026-12-02

A compare can read one of its two series on a **fixed ticker**, for a host's
"compare two lines" dialog (SMA of this symbol's volume ÷ SMA of SPY's).

- **`PairLegInput.symbol`** (terminal): with `entity: 'compare'`, the leg reads
  that symbol's columns (`cmp_@SPY_volume`) instead of the bar's comparison,
  and its label names the ticker (`Volume (SPY)`). `series.addPair` refuses a
  `symbol` on a leg that is not on the comparison side, or one
  `isPinnableSymbol` refuses, or one on a leg that already reads the
  comparison. A pinned leg of an unjoined or split pair is named by its ticker
  too, not `(cmp)`.
- **`pinnedSymbolsOf(input)`** (core): the fixed tickers a raw column or a
  spec reads at any depth, so a host knows which symbols to fetch before
  folding.

## 0.30.0 — 2026-12-02

A compare's lock belongs to a **data source**, and hand wiring is gone
(Peter's simpler compare design, 2026-12-02). Breaking: presets that carried a
per-line lock or a wiring lose them.

- **`TerminalContext.sourceLocks`** (terminal): the symbol each data source's
  comparison side is locked to (`{ price: 'SPY' }`). Set with the new
  `source.setLock { source, symbol | null }` event (refused for a name
  `isPinnableSymbol` refuses), read with `useSourceLocks()`, set with
  `useSetSourceLock()`. Saved in a preset (`TerminalPreset.sourceLocks`) and
  restored when one is applied; `activeSlot` takes the live locks as a third
  argument, so a lock is part of the look. `TerminalInput.initialSourceLocks`
  / `TerminalProvider`'s `initialSourceLocks` seed them; `validLocks` cleans a
  stored set.
- **`SeriesConfig.compareOn`** (chart) stays, as a value the HOST stamps at
  render time from its source's lock; it is no longer set by the machine or
  hashed by `canonRows`.
- **Removed:** `SeriesConfig.compareWith`, `CompareWith`,
  `series.setCompareWith` / `useSetCompareWith`, `compareWithAllowed`,
  `series.setCompareOn` / `useSetCompareOn`. A compare of two different lines
  is now a line of its own (a pair), not a wiring on a metric.
- **Renamed:** `compareWithInput` → **`lineInput`** (chart): the input that
  reads one drawn line of a config.

## 0.29.0 — 2026-12-01

A compared line can be styled on its own: its weight, texture, colour and
opacity, each overriding the default it otherwise takes.

- **`SeriesConfig.compareStyle`** (chart): how a config draws when it draws as
  a comparison (`drawsAsCompare`). Each field overrides that one line's
  default: weight and texture (else the config's own `lineWidth` for the
  weight, then the settings' `comparisons` category),
  colour (else `compareInk` on the compared side, else the config's own) and
  opacity (else the config's own). Ignored on any other series, so a host
  that builds the compared copy by spreading its metric can keep the field on
  the metric and the copy picks it up.
- **`seriesOpacity(s)`** and **`compareOwn(s)`** (chart): a series' effective
  opacity, and a comparison-drawing series' own `compareStyle`.
  `seriesLineWidth`, `seriesLineDashArray` and `outputLook` read it.
- `canonRows` (terminal) hashes `compareStyle`, key order aside, after the
  other compare fields. A config without it hashes as before, so saved
  presets still match.

## 0.28.0 — 2026-11-29

A compare's other side can come from **another data source**: ATM vol against
realized vol computed on price (compare node plan, step 6b).

- **`sourcePrefix(source)`**, **`isSourceKey`** (core): another source's
  columns are `~vol_iv21`. The prefix goes after a symbol's, so the
  comparison's vol is `cmp_~vol_iv21` and a locked symbol's
  `cmp_@SPY_~vol_iv21`. `stripOtherSymbol` now takes off a source prefix too.
  `otherPrefixOf(column)` and `parseOtherPrefix(prefix)` read these names.
- **The fold joins another source when a config reads it** (chart). It reads
  that source's series from its own entry in the inputs and puts it on the
  reading source's keys first, so the join pairs rows exactly. A coarser
  source (daily vol read on one-minute price) is held across the rows for one
  of its grains, as it draws: each minute gets its day, and a day with no row
  is a gap. A finer one (price read on held daily vol) gives each row its
  last row inside that row's grain (**`lastInEachGrain`**, core): each day
  takes its own last minute, not the previous day's. A study on the other
  side runs on the metric's rows, like every part of a compare.
- `underPrefix` leaves a leaf already on another source alone under a source
  prefix; a symbol prefix still goes in front (`cmp_~vol_iv21`).
- `applyDerivedReport`'s `others` takes any of these prefixes. The engine's
  key for each is now the prefix itself, which only shows in a skip's
  `reason` text.

## 0.27.0 — 2026-11-29

The fold joins other symbols' series with `@pond-ts/process`'s join node, as
of each row, instead of an exact-time join of its own.

- **Other symbols pair as of each row** (chart, core). The comparison and each
  locked symbol now take, for every row of the source, their latest row at or
  before it. Two symbols that print at different minutes now pair, where the
  exact-time join left most intraday cells empty. **Behaviour change:** once
  the other symbol has printed, its latest row carries forward with no limit
  on age. A row it has no row for (an outage, a holiday in its market, a
  series that ends early) shows its previous value instead of a gap, and a
  comparison keyed at another time of day (04:00 against 00:00) pairs each
  day with the comparison's day before, with nothing to show it. Key both the
  same way (`SourceHold` says so).
- **`applyDerivedReport` / `applyDerived` take `others`** (core), the other
  symbols' series keyed by the prefix their columns carry (`COMPARE_PREFIX`,
  `pinnedPrefix(symbol)`); any other key is ignored. Columns, step ids, the
  node report and the skips come back in Tidal's names (`cmp_close`, not
  `c:close`), so nothing downstream changes. If the engine refuses the join (a
  column kind it cannot carry, on the source as much as on the other symbol)
  or its columns would not name back without colliding (a refold), the fold
  joins exactly, as before 0.27.0. A skip's `reason` text is pond's and
  may name pond's column form (`p:close`).
- `joinUnderPrefix` stays exported; the fold uses it only in that fallback.

## 0.26.0 — 2026-11-29

A compare's other side can be locked to a symbol (`SPY`) instead of reading
the bar's comparison.

- **`SeriesConfig.compareOn`** (chart): the locked symbol. Set on the root of a
  chain, like `compareFn`: the automatic other side becomes the same chain on
  this symbol, and a wiring with `side: 'comparison'` reads on it. Unlike the
  rest of a compare it never sleeps, since it does not depend on the bar.
- **`SourceInput.pinned`** (chart): the locked symbols' series, keyed by
  symbol. The fold joins each one under its own prefix, only when a config on
  the source reads it. A spec that reads only a locked symbol no longer pulls
  the bar's comparison onto the series. `foldKey` now changes with the raw
  compare columns, not only the sources that have one, so a raw leg on a new
  locked symbol re-folds. (Every key changes shape, so a host's memo re-folds
  once on upgrade.)
- **`pinnedPrefix(symbol)`**, **`isPinnableSymbol`**, **`underPrefix`**,
  **`readsPrefix`**, **`readsColumn`** (core): a locked symbol's columns are
  `cmp_@SPY_close`. They start with `cmp_` on purpose, so everything that
  treats another symbol's columns specially (dashing, the refusal to compare a
  compare) treats them the same. `underPrefix` moves an input's raw columns
  onto a prefix and keeps a nested spec's shape. `stripOtherSymbol` takes off
  either prefix, so a pair part reading a locked symbol is named by its base
  (`iv21`, not `@SPY_iv21`) and the terminal finds its unit.
- **`series.setCompareOn`** (terminal), with the hook `useSetCompareOn`:
  `null` unlocks. Refused where `compareFnAllowed` refuses and for a name
  `isPinnableSymbol` refuses; unlocking is always allowed. A patch cannot set
  it, and a metric that stops being able to carry a compare drops it. Preset
  identity includes the symbol, the one symbol a preset carries.

## 0.25.0 — 2026-11-29

A compare can be wired to ONE line of a config that draws several.

- **`CompareWith.output`** (chart): which line, by the name `configOutputs`
  gives it, when the other config draws several: a Bollinger's `Upper`, one
  column of a data node drawing open and close, one output of a fanned study.
  Absent for a config with one line, so every existing wiring reads as before.
- **`compareWithInput(other, output?)`** (chart): what a compare reads from the
  other side, as an input a spec can name: its spec or column for one line;
  the column, the fanned spec or the picked output for one of several. Only a
  line the config draws: not a Bollinger's hidden middle, nor a third column of
  a two-line band. `null` otherwise, or when `output` is missing for a config
  that draws several.
- **`compareWithAllowed(target, other, output?)`** (terminal) takes the line,
  and `series.setCompareWith` stores it (an empty name is refused). A wiring
  whose line stops being drawn goes back to automatic, like one whose config
  goes away; a data node going back to the one column a wiring names keeps it.
  A wiring with no line named still drops when its config starts drawing
  several, since it no longer says which. Preset identity includes the line
  when one is named.

## 0.24.0 — 2026-11-29

A compare's other side can be wired by hand.

- **`SeriesConfig.compareWith`** (chart), with the type `CompareWith`
  (`{ id, side }`): what a compare reads as its other side when it is not
  automatic. It names another config's output, read on the primary symbol or on
  the comparison: `iv21` against `hv21`, or against `close` with a `ratio`. Set
  on the root of a chain, like `compareFn`, it is saved, and like the function
  it sleeps while no comparison is named. The host does the wiring at render
  time.
- **`series.setCompareWith`** (terminal), with the hook `useSetCompareWith`
  and the guard `compareWithAllowed`: `null` makes the other side automatic
  again. Refused on a study, on itself, and for an other side with no single
  line to read. A study is a fine other side (price against its own SMA). A
  patch cannot set it.
- A compare goes back to automatic when the config it is wired to is removed
  (by itself, with its pair or with its row) or stops being one line to read
  (it joins a pair as a leg, draws several columns, or takes a fan).
- Preset identity includes the wiring, by what the other side draws (its
  column) and its side, not by its minted id. A config with no wiring hashes
  exactly as before.

## 0.23.0 — 2026-11-28

Two preset sets: one for a chart of one symbol, one for a chart with a
comparison named.

- **Breaking: `PresetStorage` takes a set** (terminal). `loadPresets(set)` and
  `savePresets(set, presets)` read and write one set (`'plain'` or
  `'compare'`), and the active pointer is a `PresetSlot` (`{ set, slot }`)
  rather than an index. A host's stored slots are its own to migrate or wipe.
- **`PRESET_SLOTS` is 6** per set (was 5). New `PresetSet`, `PRESET_SETS`,
  `PresetSlot`.
- **`preset.useSet`** (terminal), with the hooks `useSetPresetSet` and
  `usePresetSet`: the host says which set is showing, since only it knows
  whether a comparison is named. `preset.select`, `preset.save`,
  `usePresetSaved` and `useActiveSlot` act on the showing set; switching sets
  leaves the rows alone. `TerminalProvider` takes `initialPresetSet` (and
  `TerminalInput` the same field) for the set to start on; it is read once, at
  mount.
- Stored slots are read as exactly `PRESET_SLOTS`: a shorter list (an older
  build's five) is padded with empty slots, a longer one is cut, and anything
  that is not a list of presets reads as empty.
- The provider writes the active pointer only when it changes, never at mount,
  so a host whose set arrives a moment late does not overwrite the stored
  pointer with null.

## 0.22.0 — 2026-11-27

A metric can carry the function its compare applies, so a comparison can read
as one joined line with the metric's studies running on it.

- **`SeriesConfig.compareFn`** (chart): `diff`, `ratio` or `logRatio`, set on
  the root of a chain (a metric, never a study). Under a comparison the host
  joins the metric with the same metric on the comparison symbol through it,
  and every study on the metric runs on the joined line: `sma(close)` draws as
  `sma(ratio(close, cmp_close))`. With no comparison named it sleeps. The
  config keeps its own spec; the rewriting is the host's, at render time.
- **`series.setCompareFn`** (terminal), with the hook `useSetCompareFn` and the
  predicate `compareFnAllowed`: sets or clears (`null`) the function. Refused
  on a study, on anything that already states its symbols (a leg, a spread,
  anything reading the comparison) and on anything drawing several lines (a
  band, a multi-output metric, a fan). Clearing is always allowed.
  `series.patch` cannot set it, and a metric that stops being eligible (it
  becomes a pair leg, takes a fan or a band style) drops it.
- **`canonRows` hashes `compareFn`**: the same rows with and without a function
  are different presets.
- **Behaviour change: a spread is no longer dashed** (chart, TDL-SPREADINK).
  The comparison texture now means "the other symbol" only: a series that
  reads the comparison through a pair op (`ratio(iv21, cmp_iv21)`, or a study
  run on one) draws in the metrics or studies category, solid by default, and
  takes a `lineDash` it is given. New predicate `drawsAsCompare`.

## 0.21.0 — 2026-11-23

On pond-ts 0.78.0. An area's outline can be dashed, so a compared area keeps
its shape.

- **pond-ts family 0.78.0** (all packages). `pond-ts`, `@pond-ts/financial`,
  `@pond-ts/react`, `@pond-ts/charts` and `@pond-ts/process` (exact) move from
  0.77.0 to 0.78.0. Nothing in tidal-ts needed to change for it.
- **An area's outline takes the series' dash** (chart), exactly as a line does,
  on charts' new `AreaStyle.dash`. A comparison-reading area gets the
  `comparisons` texture (dashed by default), so a host can keep an area as an
  area under comparison: the compared side is the same shape with a dashed rim.
  The fill is never dashed.
- **Behaviour change: every area now draws its line texture.** An area takes
  its dash from the same place a line does, so a user-picked `lineDash` on an
  area (ignored before, including in saved layouts) now shows, and so does a
  dashed or dotted `metrics.dash` / `derived.dash` setting, which now dashes
  the outline of every area in that category as well as every line.

## 0.20.0 — 2026-11-20

On pond-ts 0.77.0. A host level can be drawn thicker, at its own strength, and
its label stays inside its row.

- **pond-ts family 0.77.0** (all packages). `pond-ts`, `@pond-ts/financial`,
  `@pond-ts/react`, `@pond-ts/charts` and `@pond-ts/process` (exact) move from
  0.75.0 to 0.77.0. Consumers should move with it: `@pond-ts/process` 0.77
  changes `shape`'s ids (it takes `how`), so a saved id with `shape` in it no
  longer matches.
- **`ChartLevel` takes `lineWidth`** (chart), the stroke in px for a level or
  both edges of a range. Omitted, the theme's annotation `lineWidth` (else 1px)
  applies. Built on charts' new `lineWidth`, set through the level's role.
- **A level's `opacity` is the line's opacity** (chart). Each level's role now
  sets `depth: [1, 1, 1]`, so an inert level no longer reads at `opacity` times
  the register's resting depth (0.4 in charts' themes). **A level with no
  `opacity` draws at full strength**, where 0.19 drew it at 0.4: pass
  `opacity: 0.4` for the old look. `LevelRoleStyle` gains `depth` and
  `lineWidth`.
- **A labelled level panned off its axis no longer prints its chip outside the
  row.** Charts 0.77 hides a `<Baseline>` whose value is off the visible
  y-range, and keeps a chip near the edge inside the row. No API change.
- **A theme with no annotation register gets only the level roles** (chart),
  and charts fills the rest from its now exported `defaultAnnotation`. Same
  ink as before; the private copy of that register is gone.
- **Charts 0.77 changes two fallbacks for a theme with no annotation colour**
  (from pond, not this package): the cross-row guides move from the grid colour
  to the default annotation colour, and the x-axis marker pill takes that
  colour too. A host theme that sets `annotation.color` is unaffected.

## 0.19.0 — 2026-11-18

A host can draw its own levels on a row: a value, or a low and a high.

- **`TimeSeriesChartRow` takes `levels`** (chart). Each is a `ChartLevel`:
  `kind: 'level'` (one `value`) or `kind: 'range'` (`low` and `high`, and an
  optional `fill`, the opacity of a wash between them). A level names the
  `series` in its row whose axis it rides on, so it scales with that series and
  hides with it. Its ink is `color` (a palette key or CSS), `lineDash` and
  `opacity`, plus an optional chip (`label`, or `labels.low` / `labels.high` on
  a range). Levels never move an axis: like the study guides, they read the
  scale and do not feed its extent, so the line of a level outside the window
  is off the plot. Its chip is not: charts' `<Baseline>` does not cull a label,
  so a labelled level panned off the axis prints its chip outside the row
  (recorded as friction). On a log axis a value at or below zero is skipped. Drawn with charts'
  `<Baseline>` and `<Zone>`, inert, beside the study guides.
- **No `lineWidth` yet, and a level reads at the register's resting depth.**
  Charts' baseline is always 1px, and an inert mark always paints at
  `theme.annotation.depth[2]`, so `opacity` composes with it. Both are recorded
  as library friction (`levels.ts`) and asked for upstream.
- **A theme with no annotation register keeps its ink.** The level roles need a
  register to live in. When the base theme has none, the chart adds a copy of
  charts' own default register, so the study guides and date markers draw in
  the colour they had before a level was added.
- **`rowLevelMarks`, `levelRoles`, `levelRole`** (chart). The pure steps
  behind the above, exported with their types: which marks a row draws, and
  the theme role each level draws in.

## 0.18.0 — 2026-11-18

A comparison can draw as "before / after": the compared side in a muted ink of
the host's choosing, the reference in its own colour.

- **`TimeSeriesChart` takes `compareInk`** (chart). A concrete canvas colour.
  When set, the compared side of a comparison (a raw `cmp_` column, or a study
  whose every input is on the comparison symbol) draws its line, area fill and
  outputs in it. Every other series keeps its own colour. The configs are not
  touched, so an axis shared by a series and its comparison still takes their
  colour, and a host's legend and swatches are unchanged. A joined pair
  (`ratio(a, cmp_b)`) reads both symbols and keeps its colour. A split mark
  (bars, candles, a split histogram) keeps its rise / fall colours: direction
  is market data, not "which symbol". Absent (the default), nothing changes.
- **`isCompareSide(config)`** (chart). The test above, exported. Narrower than
  `readsCompare`, which is true for anything that reads the comparison symbol
  at all.

## 0.17.0 — 2026-10-20

A chart inside a scrolling container can let the wheel scroll it.

- **`TimeSeriesChart` takes `panZoom`** (chart). It goes straight to charts'
  `ChartContainer`, with the same values. The default `true` is unchanged:
  drag pans the window and the wheel zooms it. `'none'` or `'pan'` leaves the
  wheel alone. A chart that takes every wheel for zoom can never scroll the page
  or pane around it. A stack of short charts that scrolls in its own box is the
  case: a two-finger swipe over any row zoomed that row's window instead of
  moving the stack. The y gutters' gesture is unchanged and still follows
  `onAxisBounds`.

## 0.16.0 — 2026-10-19

Moves the pond-ts family to 0.75.0. No API change here.

- **pond-ts 0.75.0** (every package). The peer ranges move to `^0.75.0`, and
  `@pond-ts/process` is pinned to `0.75.0` — install that exact version beside
  this release. What the move brings: a streaming chart no longer rebuilds its
  canvas on every update (charts); rolling `sum` / `avg` / `stdev` no longer
  drift, so their results can differ from before in the last digits; and
  `filter`, `shift`, `fill` and `mapColumns` are several times faster. pond-ts
  0.74.0 has nothing that reaches these packages.

## 0.15.0 — 2026-10-14

A fold says what it did: per step, what it cost and whether it was served warm.

- **`applyDerivedReport` returns `nodes`** (core). The engine's per-step report
  (`@pond-ts/process`'s `RunResult.nodes`) passed through as
  `DeriveNodeTiming`: the step's id (the same string as `deriveId`), whether
  this fold pulled it, whether it was served from cache, its cost in ms, and
  its upstream ids. Under today's cold bind per fold `pulled` is always true
  and `cached` always false; the warm long-lived graph is where `cached`
  starts saying `true`. A spec that fails before it compiles is in `skipped`
  only, not in `nodes`. A picked input is its source step's id, without the
  output it read. `ms` is wall-clock: `series` and `skipped` stay pure.
- **`foldSourcesReport`** (chart). `foldSources` with the report: per source,
  the row count the chart gets (after a hold, the grid's), the specs the engine skipped, each step's timing, and
  the whole fold's cost (join and hold included). `foldSources` is it without
  the report. Type: `SourceFoldReport`.

## 0.14.0 — 2026-10-13

A study that draws an output as bars can draw it as a line instead.

- **`SeriesConfig.outputBars`** (chart). `false` draws every output of a `lines`
  study as a line — a MACD's `Hist` as a third line (the next texture in the
  ladder) rather than a histogram. `configOutputs` marks every output `line`,
  so `hasBarOutput` is false and the rise/fall toggle drops away. Omitted ⇒
  each output takes its op's own mark (`outputMark`). Only a `lines` study
  reads it: a single-output histogram (an Awesome Oscillator) is `style: 'bar'`
  and becomes a line by its style. In the preset hash only where it draws
  differently (`false` on a study with bars).
- **`offersOutputBars`** (chart). Whether `outputBars` means anything for a
  config — its op draws bars, however it is drawn now (`hasBarOutput` turns
  false once they are lines, so it cannot gate a bars/lines control).
- The chart's theme rebuilds when an output's mark changes, so a live switch
  draws the output in the study's ink rather than the theme's default.

## 0.13.0 — 2026-10-13

A data node can draw several of its bar's columns, and a band can draw without
its middle.

- **A multi-column data node** (chart). `SeriesConfig.fan` on a DATA node (no
  `derive`) names the columns of its source it draws — a price's `open` and
  `close` — with `column` the first. `configOutputs` gives one output per
  column (named by it); `style: 'lines'` draws one line per column (one colour,
  the output texture ladder) and `style: 'band'` fills between the first two.
  `publishedColumns` includes them, so a study of any of those columns is built
  on the node.
- **`series.setDataColumns`** (terminal). Which of its bar's price columns a
  data node draws — one (the price drawn from the low) or several. Guard
  `dataColumnsAllowed`: a seated data node drawing a bar price column, onto
  distinct bar price columns, as a change. The style follows: several draw as
  `lines` unless two were a `band`; back to one, a `line`. The label names the
  columns off the close (`Price · Open, Close`; `Price` on the close alone). A
  study found on the node only by its column records the node first, so the
  move cannot orphan it. Hook: `useSetDataColumns`.
- **`SeriesConfig.bandMiddle`** (chart). `false` draws a band's wash without its
  centre line — a Bollinger as just its band. `configBand` (and with it
  `configColumns`) leaves the middle out.
- Studies of a bar data node are labelled for the column THEY read, off the
  close (`Price · High · SMA(20)`), whatever the node draws: a study added on
  `Price · Open, Close` reading the open is `Price · Open · SMA(20)`.
- `series.patch` keeps a data node drawable: away from `lines`/`band` it drops
  the node's `fan`; a one-column node is not made a `band`. A candle drawn from
  one other column becomes that column's line. Columns are kept in the bar's
  order. `bandMiddle` is preset identity (`canonRows`).
- A multi-column node's resting value is its first column (`lines`) or its
  upper edge (`band`); with `bandMiddle: false` a Bollinger's is its upper edge.
- A study added on a multi-column data node reads its `column`; it is not
  fanned over the node's columns (`studyOutputsOf` / `defaultStudyOutputs` are
  a study's fan only).
- Stories: `PriceOpenCloseBand`, `PriceOpenCloseLines`, `BandWithoutMiddle`.

## 0.12.1 — 2026-10-13

- **A study with nothing to tune is still a study** (core, chart). `isStudySeries`
  asked "does the op declare params?", so the twelve parameterless corpus
  studies — a Price Momentum Oscillator, OBV, Accumulation/Distribution,
  Typical Price, Special K, … — read as metrics: a host named them after their
  family (a PMO on the price read "Price"), never nested them under the series
  they study, and gave them a metric's style category. New `isStudyOp` (core):
  an op with params, or any corpus study. A derived metric (`realizedVol`) is
  still a metric. Every "is this a study?" walk now asks the same question:
  - the terminal's `rowBlocks` and `studyChainTail` (a Typical Price stays in
    its price's block, and + Study on its chain appends rather than branching);
  - `ownsRow` follows: a study laid on one of these opens in that study's row,
    as on any other study;
  - `readPart`, the pair-leg walk, moves from `opHasPeriod` to `isStudyOp` —
    that also reclassifies the 20 TUNABLE corpus studies with no `period`
    (`macd`, `percentChange`, `kst`, …): a `percentChange(close)` leg now reads
    as `close` plus a study, so a saved pair's part label can change.
  - Their lines take the `derived` style category (a study's default weight).

## 0.12.0 — 2026-10-12

A study can be switched to read another column of its source, and stays under
the data node it is built on.

- **`series.setStudyInput`** (terminal). Re-points a study whose TARGET is one
  of a bar's price columns — a Bollinger of the close — at another of them
  (`high`), in place, like `series.setStudyOutput`: the identity stands (colour,
  axis, selection), everything built on it follows, and the spec and unit gates
  refuse an incoherent rewrite. Deliberately narrow: not a study of a SERIES (an
  ATR's `high`/`low`/`close` are bar roles, not a target), not a catalog metric,
  not a vol source's columns (each is its own metric node), not a pair or a
  fanned study. Off the price node's own column the label names the column read
  (`Price · High · BOLLINGER(20, 2)`); back on it, the segment goes. Guard:
  `inputAllowed`; hook: `useSetStudyInput`.
- **A price node offers its bar's other price columns** (chart). `sourcesOf`
  keeps a study under its RECORDED parent when that parent draws one of a bar's
  price columns on the study's own source and the study reads another — so the
  outliner no longer orphans a Bollinger of the high. Only through the recorded
  parent (`parentIds`): a study that has none gains it from
  `series.setStudyInput` only when exactly one seated node draws its column, so
  a guess is never recorded as a fact.
- `studyColumn` / `withStudyColumn` / `BAR_PRICE_COLUMNS` (core): the target
  column a study reads, the spec reading another one, and the columns a bar
  offers.

## 0.11.0 — 2026-10-12

A host can measure a bar axis on what the chart actually draws.

- **`onBarSeries`** (chart). `TimeSeriesChart` reports the series each `bar`
  config is drawn from — the roll-up (`avg` per window, `sum` for `volume`, over
  the resolved Auto window), keyed by config id. A host that measures an axis
  itself (to pin a fit, or to print its range) and reads the source column gets
  the wrong number for a bar: for `avg` the raw extent is merely loose, but for
  `sum` it is far too small — one-minute volumes against bars that are daily
  sums — and an axis pinned to it clips every bar. Fires when the roll-up
  changes (data, window, an Auto window that moved with a resize or zoom), not
  on hover or on a pan within one window, and not before the chart has measured
  its width. Each series spans the whole source, keyed by bucket start.
- **The bar roll-up is no longer rebuilt on every render** (chart) for a host
  that omits `ohlcSources` or passes it inline: the default was a fresh `[]`
  per render, and the set was keyed on the array's identity. It is now keyed on
  its contents.

## 0.10.0 — 2026-10-12

On pond-ts 0.73: a line is drawn at its bar's end by the layer, and an area
breaks at the session seams on its own.

- **pond-ts 0.73.** The family's peers move from `^0.72.0` to `^0.73.0`
  (`@pond-ts/process` exact `0.73.0`); the install commands in the docs follow.
  0.73 is breaking in places a host may touch directly — see pond's changelog:
  any non-finite number in a number column now reads as missing, `select()`
  throws on an unknown column, and `sort: true` is deprecated for
  `ordering: 'reorder'` (used here throughout).
- **No more key-shifted copies** (chart). A line, area or band draws its closes
  at the bar's end with charts' `xOffset` (one bar) on the source series itself,
  instead of a copy of the series with every key moved. The copy was the
  largest single cost of a one-minute grain change. `<BarChart>` has no
  `xOffset`, so a study's histogram still draws from a moved copy, now made by
  pond's `offsetTime` (key only, value columns shared).
- **An area breaks at the session seams** (chart) through
  `<AreaChart sessionBreaks>`, as the line and the band already did, so it is
  one layer instead of one per session. Same semantics as theirs, too: on a
  continuous axis (nothing collapsed) the fill now bridges the overnight, as its
  line always has — the per-session layers broke it even there.
- **An area no longer forces `baseline="floor"`** (chart). Since charts 0.73 a
  baseline no longer widens an auto-fitted axis, so every area shades toward
  zero within the axis it already has: a series wholly above zero rests on the
  floor as before, a signed one (a skew, a spread, an oscillator) shades to the
  zero line, and a series wholly **below** zero now hangs from the plot's top
  edge (it used to rise from the floor).
- `shiftKeys` (core) is now pond's `offsetTime`: same result, no rebuild.
  `sliceBySegments` is deprecated; nothing here calls it any more.

## 0.9.0 — 2026-10-11

A study can run on several outputs of its parent, and every line of a
multi-output study can be styled on its own.

- **A study run on several outputs — a FAN** (chart, terminal, core).
  `SeriesConfig.fan` names the outputs of its multi-output source a study runs
  on: an SMA of a band's `Upper` and `Lower` is one study drawing a band of
  smoothed edges. `derive` reads the first of them, so `column`, params and
  labels work as before; each other line is the same chain with the bottom pick
  swapped (`withFanOutput`, `fanPick` in core), so a retune moves every line.
  A fan over a band's two edges draws as a `band` (with a centre only when
  `Middle` is in it); anything else as `lines`. A study of a fanned study
  continues every line by default.
  - `series.addStudy` takes `outputs`; `series.setStudyOutputs` switches them in
    place (guard: `outputsAllowed`). Helpers: `studyOutputsOf`,
    `defaultStudyOutputs`, `studyOutputChoices`, `studyOutputsRead`; the React
    hooks are `useAddStudy(target, op, period, outputs)` and `useSetStudyOutputs`.
  - The prepare step folds one spec per line (`configSpecs`); `configOutputs`,
    `configBand` and `publishedColumns` answer what a config draws and what a
    study of it may read. `sourcesOf` finds a parent by any of its lines.
  - A fan of a multi-output study is refused, and a fanned study is not a pair
    leg.
- **Per-output ink** (chart). `SeriesConfig.outputStyles`, keyed by output
  name, overrides colour, width, texture and opacity of one line of a
  multi-output study (or a band's centre). `outputLook` is the one resolver for
  the chart and any key a host draws; the default is unchanged — one colour,
  `OUTPUT_DASHES` for the 2nd..Nth line.
- **A line's texture and opacity** (chart). `SeriesConfig.lineDash`
  (`solid | dashed | dotted`) overrides the category's texture, except on a
  comparison, where the texture names the symbol. `SeriesConfig.opacity`
  multiplies with the chart's dimming and with a fill's own translucency.
  `LineDash` gains `'dotted'` (settings too). `seriesCategoryStyle` is now exported.
- **A study's colour follows its parent's** (terminal). Recolouring a series
  recolours every study built on it that still wears its old colour; one given
  its own colour keeps it.

## 0.8.0 — 2026-10-08

A source coarser than the axis is folded at its own grain, on pond-ts 0.72.

- **pond-ts 0.72.** The family's peers move from `^0.70.0` to `^0.72.0`
  (`@pond-ts/process` exact `0.72.0`); the install commands in the docs follow.
  0.72's `join` works on columns, so the comparison join in `foldSources` costs
  about as much as the comparison side is wide: on a year of one-minute bars,
  1.9 s → 24 ms for 59 columns a side, by pond's measurement.
- **The chart mounts `<CrosshairCursor />`.** charts 0.71 removed
  `ChartContainer`'s `cursor` prop. Its defaults are the old crosshair's: y
  snaps to the nearest point and the time is pinned to the x axis as a pill. The
  centre dot now takes the snapped series' colour (a 0.71 change). **A host
  that draws its own `ChartContainer`** gets charts 0.71's breaking change with
  the new peers: a chart with no cursor component now shows none, so mount one
  (`<LineCursor />` for the old implicit line).
- **A column is found from the schema, not the first row.** `sourceFacts` took
  a series' column names from its first row, and before pond 0.72 a join left an
  unmatched column out of that row, so a comparison column whose first bar had
  no match read as not carried. It now reads every value column.
- **An `area` series rests on the plot's floor** (`baseline="floor"`), as
  before. charts 0.71 made an area fill to zero by default, which pulls 0 into
  an axis the library auto-fits (one with no `min`/`max` from the host). On an
  axis the host pins, the two draw the same.
- **`SourceInput.hold`** (chart). A daily curve on a one-minute chart is passed
  to the prepare step at its own grain, with `hold: { grid, grainMs }`.
  `foldSources` runs its studies and its comparison join on the daily rows,
  then holds the result across `grid`. Before, a host held the curve first, so
  a 20-bar average of it was a 20-_minute_ window over one flat day and read
  that day's raw value: 79 against the right 69.5 on a ramp. The comparison
  join also ran over about 400× the rows. On a year of one-minute bars, holding
  first and then joining and averaging took 1.7 s; joining and averaging first
  and then holding takes 80–100 ms.
  - A day that arrives twice counts once: the later row replaces the earlier
    one before the join and the studies read it.
  - The comparison joins on the daily keys, as it does on a daily chart: a day
    the source has no row for is a gap in the comparison too, and a comparison
    keyed at another time of day matches nothing.
  - Studies warm up on the daily rows, so pass enough history before the grid.
- **`holdAcrossGrid(series, grid, grainMs)`** (core) holds any time-keyed
  series across a finer grid and keeps every column: a joined comparison's, a
  study's, a string column. A row holds from its key for `grainMs`, or until
  the next row starts. A grid point never reads a bar that starts after it, a
  day with no row stays a gap, and a restated row wins. The result has one row
  per grid point (an empty grid gives an empty series), and its value columns
  are optional (`HeldSchema`), because the hold makes gaps. Number and string
  columns only; anything else throws, naming the column. So do a `grainMs`
  that is not positive and a grid that is not ascending.
- **`holdVolAcrossGrid` is deprecated.** It emits `VOL_SCHEMA` columns only, so
  it drops every other column of a folded series. Use `holdAcrossGrid`.
- **Each package has a README on npm**: what it is, the install command with
  the pond versions it needs, a short example, and links to the docs site.
  `homepage` now points at the package's docs page.
- **The docs site lists the pond-ts packages tidal-ts is built on**, with
  links to their docs, on the overview and in the sidebar.

## 0.7.0 — 2026-10-02

A histogram study opens as a histogram.

- **Awesome Oscillator, Chaikin Money Flow and Market Facilitation Index open
  as bars.** `outputMark(op, '')` is `'bar'` for them, and `series.addStudy`
  gives a single-output study whose one output is a bar `style: 'bar'`. The
  user can still restyle it. Elder Ray stays two lines: as two one-colour bar
  layers on one axis, the shorter of Bull and Bear would hide under the
  longer whenever they share a sign.
- **A histogram study keeps its own colour.** Like a MACD's histogram, those
  three are single-coloured in `bar` style until their colour mode is set,
  whatever the app's default for bars, because green and red are reserved for
  market data. A derived metric drawn as bars (realized vol) keeps the app's
  default. Split, any derived series' bars rise and fall with the series
  itself (each against the one before), never with the price candle
  underneath.
- **A bar config over a column the data lacks draws nothing** instead of
  throwing out of the chart, as a line already did: an Awesome Oscillator
  whose fast period is set above its slow one, or a volume study on a series
  with no volume.
- **A docs site** (`website/`, Docusaurus, modelled on pond-ts.org): an
  overview, getting started with a live example, a page per package, and the
  study catalog with a live chart per study. Published to GitHub Pages with
  Storybook under `/storybook` when a release tag is pushed. No package code
  changes beyond one reworded comment in core.

## 0.6.0 — 2026-10-02

An oscillator draws its guide levels.

- **`studyLevels(op)`** (core) names the levels a study is read against: RSI
  30/70, stochastic 20/80, Williams %R -80/-20, CCI -100/100, a zero line for
  MACD, TRIX, momentum and the other centred oscillators (37 ops in all). A
  study with no conventional levels returns `[]`.
- **The chart draws them.** Each drawn study's levels go on its own axis as a
  `<Baseline role="guide">`, once per axis and value, unlabelled and not
  selectable. A host styles them through `annotation.roles.guide` in the
  theme it passes. A level outside the data's range can fall off-screen,
  because a baseline does not take part in its axis's auto-fit: on a calm
  stretch RSI's 30 or 70 may sit beyond the auto-fitted axis. A level at or
  below zero is skipped on a log axis.

## 0.5.1 — 2026-10-02

- **Only a study of a metric opens on its own row.** A metric is a raw one, a
  derived catalog metric (realized vol) or an unsplit pair's spread. A study in
  its own units of a STUDY (an RSI of an SMA) or of a pair leg now stays on its
  target's row, on its own axis, as before 0.5.0. A chain is one pipeline the
  panel reads within a row, and a compare side is one too: split across rows,
  the panel showed a middle link as the chain's tail, and a leg's oscillator
  fell out of its pair (no pair ink, no pair eye, an unwanted mirror).
- **`row.remove` is removing each of the row's series.** It runs the same
  cascade as `series.remove`, wherever it lands, so a study of one of the row's
  studies goes too, on any row, and the selection and expansion clear if they
  pointed at one. A study of a raw metric outlives it, as with `series.remove`:
  an RSI of the price on its own row stays when the price's row goes.

## 0.5.0 — 2026-10-02

A study in its own units opens on a row of its own.

- **`series.addStudy` places a study by its unit.** A study that reads in its
  source's units (an SMA, a Bollinger band) still overlays its target. One that
  reads in its own (an RSI, a MACD, an ATR — every op whose `unit` is not
  `inherit`) now opens on a new row directly under its target's row, instead of
  drawing over the target on a second scale. Several of them stack in the
  order added. At `MAX_ROWS` it overlays as before, on its own axis. A study of
  such a study (an SMA of an RSI) shares its row and scale.
- **A cross-row move leaves an own-row study where it is.** Moving the price
  carries the studies on its row, not the RSI on the row below. Moving the RSI
  back onto the price's row removes the row it leaves.
- **Every edit that takes series off rows prunes the rows it empties** —
  `series.remove`, `group.remove` and `series.moveToRow` share one rule — and
  keeps exactly one row that absorbs slack. A row that was already empty stays.
  Fix: `group.remove` could leave the terminal with no rows at all, and a move
  that emptied the top row left no row to absorb slack.
- **Fix: duplicate row ids after a re-seed.** The row counter started at the
  number of seeded rows, so a stack restored from a preset holding `row-2`
  could mint `row-2` again. It now starts past every seeded row id.
- **Hiding a series hides the studies built on it on every row**, not only on
  its own.

## 0.4.1 — 2026-10-02

- **`useSetStudyOutput()`** — the React hook that sends `series.setStudyOutput`,
  beside `useSetStudyParam()`. Left out of 0.4.0, which shipped the event and
  `outputAllowed` without a way for a provider-based host to send it.

## 0.4.0 — 2026-10-02

The output picker: a study of a multi-output study can be told which output to read.

- **`series.setStudyOutput { id, output }`** switches the output a study reads
  (a MACD's `Line` to its `Hist`, a band's `Middle` to its `Lower`) in place.
  The study keeps its identity (ink, axis, selection), the label's output
  segment follows, and everything built on the study is carried, like a param
  retune. **`outputAllowed(scope, id, output)`** is the shared gate, so a host
  can render a refused choice disabled: it refuses an output the source does
  not declare, the one already read, a pair (its legs are its construction),
  and a switch whose unit would not fit the axis the study sits on.
- **`studyPick(spec)` / `withStudyOutput(spec, output)`** (core) read and
  rewrite which output a study reads. A study saved before 0.3.0, which nests
  its source bare, reports its first-declared output (`explicit: false`), and
  switching it writes a pick, so an old silent Donchian chain can be fixed
  from the picker.
- **Fix: a study reading high/low could not be retuned.** `open`/`high`/`low`
  had no unit (no catalog entry names them), so a re-spec of a Donchian, an
  ATR band or anything built on one computed its unit as unitless against a
  seated `$`, and the unit gate refused every period change. They now read in
  the `close`'s unit, on the add path and the re-spec path alike (an ATR was
  seated unitless and became `$` on its first retune).
- `readPart` steps through a pick of a study with no `period` param (a
  MACD), so a pair over an SMA of a MACD's Line keeps its leg rows.

## 0.3.0 — 2026-09-30

A study of a multi-output study now says which output it reads.

- **A study of a multi-output study reads ONE named output.** `DeriveInput`
  gains a third form, **`PickedDeriveOutput`** (`{ from, output }`, the
  engine's own `PickedOutput`), and `studyConfig` always writes one when its
  target has several outputs, instead of nesting the target bare. A bare
  nested multi-output spec reads its FIRST-declared output: `Middle` for
  `bollinger` by luck, but `Upper` for `donchian`, so an SMA of a Donchian
  channel silently smoothed its top edge. The default is the study's primary
  (new **`primaryOutput(op)`**: `Middle` for a band, else the unnamed line
  declared as `Value`, else the first declared), picked by the new
  **`studyInputOf(source)`**, and the label names it:
  `Price · DONCHIAN(20) · Middle · SMA(10)`.
- **A MACD (or any multi-output study) can carry a study again.**
  `canAddStudy` refused one because the bare nested spec read nothing useful;
  with a pick there is a column to read, so the refusal is gone.
- **The spec readers understand picks.** `inputNames` names a pick by its
  source's column (the parent config being walked), `substituteInput` re-points
  a pick at a retuned source and keeps its output, `specUnit` reads the picked
  output's own unit, and `usesCompare` / `hasPairOp` see through one.
  `readPart` steps through a pick (new `PartStudy.output`, printed by
  `partStudyLabel` as `BOLLINGER(20, 2) · Middle`), and `isValidSpec` refuses
  a pick of an output the op does not declare. New **`isPickedInput`** narrows
  an input.
- **A band as a pair leg reads its primary too.** `boundLeg` nested a band
  bare, so `Donchian − Price` was the top edge minus the price. It now picks
  the band's `Middle`, and an unjoined pair over a band groups the band.
- **An axis-sharing study joins its source's OWN axis.** An SMA of a study on
  its own scale (an RSI, a MACD) had no axis group, so it drew on the row's
  shared axis: a line near zero on the price's scale. It now takes its
  source's `axisGroup`.

Saved layouts are untouched: a study saved as a bare nested multi-output spec
keeps computing what it computed.

## 0.2.2 — 2026-09-29

One change, asked for by the first consumer: the user, not the library,
decides whether seating a metric twice makes sense.

- **One metric can be seated more than once.** A study, a compare leg and a
  split used to be refused when the column they would seat was already on the
  chart — in another row, or under another parent — because a derived config
  named its inputs by COLUMN, and two configs on one column made that name
  ambiguous. The consumer, not the library, decides whether two copies make
  sense: price in the top row and price in the bottom one, each with its own
  chain of studies under it, is a layout a user asks for. So the refusals are
  gone (`canAddStudy`, `canAddPair`'s joined-duplicate check, `planSplit`'s
  "taken in another row", and `propagateRespec`'s one-column-one-config check)
  and the ambiguity is resolved instead.

  `SeriesConfig` gains **`parentIds?`**, index-aligned with
  `inputNames(derive)`: at each input, the id of the config it was built from.
  A study records the config it was added from, but only at the inputs that
  read it (an ATR's high/low/close are nobody's); a spread records each leg
  that resolved to a seated config. Every walk of the graph — the removal
  cascade, the respec propagation, the eye, the row blocks, the chain tail, a
  split's leg adoption — resolves a config's sources through the new exported
  **`sourcesOf(configs, c)`** / **`readsFrom(configs, c, parent)`**:

  - a recorded parent that still publishes the input wins;
  - a recorded parent that computes something else now (a stale record) falls
    back to the column;
  - a recorded parent that is **gone** resolves to nothing — its orphan is not
    handed to whichever other copy shares the column;
  - with nothing recorded (a layout from before this release, or an input no
    config was recorded for), the first config publishing the column — a best
    guess where a column is seated twice, as it always was.

  `series.patch` cannot rewrite `parentIds`. Retuning one copy's study no
  longer touches the other copy's chain, removing one copy takes only its own,
  and a spread over one copy stays on it.

  **The same study twice on ONE parent is allowed too**, deliberately: a chain
  never branches, so that twin is the only way to run two different chains
  from one study.

  This also fixes a latent bug in 0.2.1: once any column was seated twice —
  which two plain `series.add`s of one metric already did — `propagateRespec`
  refused **every** study retune on the chart, silently.

## 0.2.1 — 2026-09-18

The day after 0.2.0. The first embedded consumer's review found a band a bar
ahead of the line beside it, and pond 0.70.0 shipped the same morning with the
`sessionBreaks` the band had been working around. Both are in.

- **The pond family floors at `^0.70.0`** (`@pond-ts/process` exact `0.70.0`), and
  `@pond-ts/react` is named as `@tidal-ts/chart`'s peer. It always was
  `@pond-ts/charts`'s peer; with nothing in this repo naming it, the bump left
  the previously auto-installed 0.69 beside `pond-ts` 0.70 — the family split
  the README warns about. Naming it keeps the family in lockstep.
  **`<BandChart sessionBreaks>`** shipped in 0.70.0 with the line's semantics,
  so a band breaks at the session seams natively and the chart's
  one-wash-per-segment workaround from 0.2.0 is gone; `sliceBySegments` stays
  for `<AreaChart>`, which still has no such prop. One visible change from
  that: on a **continuous** axis (`collapseWeekends` off) with intraday data,
  the old workaround still split the wash while its centre line bridged; now
  both bridge, as the line always did. Pond's `specId` now judges **arity**: a
  spec with the wrong number of inputs (or none) is a broken id in lenient mode
  and an `ArityError` in strict, where 0.62–0.69 named it valid and let it die
  at `compile` with no code. `isValidSpec` therefore says `false` for such a
  spec, so a persisted no-inputs study now surfaces as a broken chip that
  refuses param edits instead of a silent skip; `DeriveSkip.code` now documents
  the `'ArityError'` literal beside the other two.
- `@tidal-ts/chart`: **a band's wash and centre line, and a study's line
  outputs, now sit where a plain line does — at the bar's end.** A `line`
  config was drawn on the key-shifted series (a close belongs at its bar's
  end) while `band` and `lines` configs were drawn on the raw one, so a banded
  curve led the plain line beside it by a bar, visibly at every seam. Found by
  the first embedded consumer's review the day after 0.2.0. A study's
  histogram rides on the same series as its lines (a point-keyed bar is
  centred on its key; left behind, a MACD's zero-cross landed a bar left of
  the line-cross), and a `candle` config that has no OHLC to draw falls back
  to a line at the bar's end like any other. Per-segment slices are cut from
  the raw series, shifted after, and cached beside the raw ones.

## 0.2.0 — 2026-09-18

What the second consumer needed. An embedded pane adopting the chart found
three things it already did on raw pond that `TimeSeriesChart` could not
express; they are in the library now, for every consumer.

- `@tidal-ts/chart`: **a fill breaks at the session seams.** `<BandChart>` and
  `<AreaChart>` have no `sessionBreaks` (the prop is `<LineChart>`'s alone), so
  on a collapsing intraday axis a confidence envelope bridged the overnight gap
  its own centre line honoured. The chart now draws one wash per live segment,
  over that segment's slice — `sliceBySegments` in `@tidal-ts/core`, pond's own
  `bisect` + `slice`, nothing materialised — when the axis actually collapses,
  and one layer otherwise. A fill drawn at the bar's END is cut first and shifted
  after: shifted, a session's last close sits exactly on its segment's half-open
  end and would be dropped at every seam. The first embedded consumer had this
  as a per-pane workaround; it belongs in the chart.
- `@tidal-ts/chart`: **`axisOptions` grows three fields a pane needs and a
  terminal does not.** `label` titles the gutter (the curve's name atop its own
  column, with headroom so the top tick clears it); `ticks` pins that many
  ticks at equal fractions of a pinned `[min, max]`, so stacked own-axes put
  their tick rows at the same heights and the one grid reads as everyone's
  (`fractionTicks`); `width` budgets the gutter. One titled axis pads every axis
  on its side, since pond pads both ends and an unequal pad would slide the rows
  apart again; pinned ticks apply to linear scales only. All three absent ⇒
  exactly the 0.1.x rendering.
- `@tidal-ts/chart` has a **workshop**: Storybook on `:6009`, hosting the chart
  from a literal `ChartTheme` with no provider and no stylesheet. Not published
  (the packages ship `dist` only) — it is where a consumer can see what the
  chart needs from a host. It includes a **consumer pane** story: a closed
  eight-curve vocabulary capped at six, one coloured y-axis column per active
  curve, expiry and range controls, and two derived curves — the embedded-pane
  shape, as opposed to the open-ended terminal the chart came out of. The pane
  since grew a confidence envelope under two curves (`style: 'band'` sharing its
  curve's axis), a second row for the relatives with every axis centred on
  zero and a draggable split, and a chart well one step off the pane's ground.
- `@tidal-ts/core` exports **`sliceBySegments`** — a series cut into one
  sub-series per live segment, `[start, end)` on the key, via pond's `bisect`
  and `slice`. Cut before you shift: a key moved to its bar's end sits on the
  segment's half-open end and is dropped.
- `@tidal-ts/terminal`: version bump only (one version across the family).

## 0.1.2 — 2026-09-16

- `@tidal-ts/terminal` takes **`spreadColor`** (`TerminalInput` /
  `TerminalProviderProps`): what a new spread draws in. 0.1.1 gave a spread the
  first free palette key, which in a palette whose hues MEAN something lands on
  a reserved one — the first consumer's amber is its comparison colour. A
  spread is a different kind of line from its legs and only the host knows what
  its palette reserves, so the host names it; absent, the 0.1.1 behaviour
  stands.
- `@tidal-ts/core`, `@tidal-ts/chart`: version bump only.

## 0.1.1 — 2026-09-16

First release through npm trusted publishing (OIDC, no stored token).

- `@tidal-ts/terminal` exports its **axis policy** (`canAddUnit` and friends):
  the predicates a host's menus gate on, the same ones the machine's guards
  enforce. 0.1.0 left them internal, so the first host had to keep its own
  copy to grey out an incompatible metric before the guard refused it.
- `@tidal-ts/chart` exports `hasBarOutput` — whether a config's study draws a
  bar output (a MACD's histogram), which a host's style controls gate on.
- `@tidal-ts/core`: version bump only (one version across the family).

## 0.1.0 — 2026-09-16

First publish, cut out of the Tidal application (`tidal-app/tidal`). **Pre-1.0:
pin an exact version.** The API is expected to move as the second consumer's
needs land.

- `@tidal-ts/core` — the derive/study seam on `@pond-ts/process` (specs,
  content-addressed ids, the fold, the study catalog adoption), the vol schema
  and fixtures, bar windows and auto-window, the columnar wire adapter, session
  and calendar helpers, the display/data time-zone split.
- `@tidal-ts/chart` — `TimeSeriesChart` (multi-row, shared time axis, on
  `@pond-ts/charts`), the series vocabulary (`SeriesConfig`, axis identity and
  ranges), the chart-settings vocabulary, and the prepare step (`foldSources`,
  `sourceFacts`, `assembleRows`, `prepareChart`). Theme, colour resolution and
  settings arrive as props; the package reads no CSS token and carries no CSS.
- `@tidal-ts/terminal` — the terminal statechart (XState v5): rows, series,
  studies, pairs, axis membership and ranges, presets. Config only, never data.
  The host injects its colour palette and, if it wants one, an inspector.
