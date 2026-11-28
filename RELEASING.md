# Releasing

All packages ship on **one version**, together, like the pond-ts family.

## Every release

1. Bump the `version` in every `packages/*/package.json` to the same value.
2. Add the entry to `CHANGELOG.md`.
3. `pnpm verify`, then merge to `main` via PR.

That's all: **the merge releases it.** On every push to `main` the Release
workflow reads the version; when npm does not have it yet, it runs verify,
publishes each package that the registry does not already have — in
dependency order (core, chart, terminal), with provenance, through **npm
trusted publishing** — and then tags the commit `vX.Y.Z` as the record. A
push that bumps nothing finds the version on npm and stops. No token is stored anywhere.
(pnpm packs — it rewrites `workspace:*` — and the npm CLI publishes: it is the
reference client for trusted publishing, and pnpm 11's own OIDC exchange was
refused by the registry on the first attempt.)

Why on merge (Peter, 2026-11-28): a tag pushed by hand was a step only a
person at a terminal could take — agent sessions cannot push tags — so every
release waited on one. The tag is still made, by the workflow, after the
publish succeeds, so a failed run leaves no tag and simply runs again on the
next push or by hand (`workflow_dispatch` on main).

Pushing a `v*` tag yourself still works: the workflow checks that it names
every package's version and sits on `main`, then publishes as above.

## A NEW package's first version is published by hand

Trusted publishing is a link between an npm package and a GitHub workflow, made
on npmjs.com under the package's settings. It cannot be made before the package
exists — so the first version of every new package is pushed from a logged-in
machine, once. (pond-ts went through this for each package it added; it is the
step that is easy to forget until CI fails with a 404.)

From a checkout of `main` at the release commit:

```bash
npm login                                   # once per machine; 2FA prompt
pnpm install && pnpm verify
pnpm -r publish --access public --no-git-checks
```

`pnpm -r publish` walks the workspace in dependency order and rewrites every
`workspace:*` to the concrete version. Then, on npmjs.com, for **each** new
package: _Settings → Publishing access → Trusted publisher → GitHub Actions_,
with organisation `tidal-app`, repository `tidal-ts`, workflow `release.yml`,
no environment — **and under Allowed actions, enable `npm publish`.** Since
2026-09-03 a new trusted publisher allows only the staged flow (`npm stage
publish`) by default; direct publishing is an opt-in, and without it the
workflow fails with `403 … OIDC permission denied for this action` against an
entry that otherwise matches to the letter. (This cost v0.1.1 three runs: the
client and a placeholder `NODE_AUTH_TOKEN` were suspected first.) Optionally set
publishing access to "require trusted publishing" so a leaked token could never
publish.

Then merge the version bump as usual. The workflow sees each version is
already on the registry and skips it, then tags the commit — the tag is the
record, and the run proves the link works before the next release depends on
it.

## Checking a release

```bash
npm view @tidal-ts/core version
npm view @tidal-ts/chart dependencies     # must name @tidal-ts/core at the exact version
```
