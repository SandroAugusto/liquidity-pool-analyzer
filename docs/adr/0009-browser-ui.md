# ADR-0009: A browser UI for reading any wallet's positions

- **Status:** Proposed
- **Date:** 2026-12-19

## Context

Everything the project computes is reachable only from a terminal, and only "Am I
beating hold?" for open positions is answerable with validated pieces: the position
reader (ADR-0004), collected fees and liquidity changes from transaction history
(ADR-0008), and the divergence math in `src/math`. The expected time in range is not
reliable as a forecast (`docs/research/exit-time.md`), and no rule engine exists.

A UI that anyone can point at their own wallet changes three things:

1. **The reader of a number is no longer the author.** A wrong figure reaches
   someone who cannot audit it. Showing only what is validated, and refusing rather
   than approximating, matters more than in a CLI.
2. **The wallet address becomes user input.** The repository's privacy rule
   (AGENTS.md, "No private position data") now applies to a running application,
   not only to what is committed.
3. **The read-only guarantee must hold in a browser**, where the usual way in is a
   wallet adapter that can sign.

## Decision

**A static single-page application that runs entirely in the browser.** No backend,
no server-side rendering, no API of our own. The browser talks to a Solana RPC
endpoint directly; nothing about the wallet passes through a server we run.

**Same repository, `web/`, as a pnpm workspace package.** Vite, React and TypeScript.
`web/` depends on the root package (`workspace:*`) and imports only its public API,
through a new `exports` map that points at `dist/`. It never imports from `src/`
paths directly. The library gains no React and no DOM code.

**The address is pasted, never connected.** No wallet adapter, no "connect wallet":
adapters carry signing APIs, which lint bans everywhere. The ban is extended to
`web/` with the same rules and proven by `tests/lint-boundaries.test.ts`.

**The result against holding is computed in the library, not in the UI.** A new
pure module, `src/report/`, turns a `PositionReading` and its `PositionEvent`s
(ADR-0008) into a breakdown of the result against holding the deposited tokens. The
UI formats it and does no arithmetic of its own on amounts or prices. The
accounting rules are in `docs/design/web-ui.md`, "Result against hold"; they follow
the reinvested-fees rule recorded in `JOURNAL.md` (2026-12-06, night). A history the
rules do not cover (liquidity withdrawn before the end, a `reposition_liquidity_v2`)
is refused with a typed error, never approximated.

**Values in the pool's own price ratio, not in USD.** Every figure is in quote
units at the current pool price, as the README defines the question. No price
oracle is added.

**Pool fees against divergence, precomputed at build time.** The fee/LVR analysis
(`src/research/fee-volatility.ts`) needs the fee snapshots of the `data/fee-growth`
branch (ADR-0007) and the Coinbase reference prices (ADR-0006). The deploy workflow
computes it and ships it as a static JSON file. The browser fetches nothing from
GitHub or Coinbase. It covers only the pools the snapshot workflow records (the
public Orca WBTC/SOL pools); for any other pool the UI says the pool is not tracked.

**RPC through the site's relay, or the user's own endpoint.** The public Solana
endpoints refuse browsers (HTTP 403), so by default the page reads through a relay
on its own origin: a Cloudflare Pages Function that forwards the four read methods
the reader uses to Helius with the site's key, kept as a Pages secret, to callers
holding a session signed after a Cloudflare Turnstile check, under a per-IP rate
limit. A user may
paste their own endpoint instead, which skips the relay. The value lives in memory
for the session only: an endpoint URL can carry an API key, and nothing is written
to storage.

**No trace of the wallet outside the tab.** The address is never put in the URL
(path, query or fragment), never stored, never logged to the console; there is no
analytics or error reporting, and the one third-party script is Cloudflare
Turnstile, loaded only for a read through the relay. Error messages are fixed texts: none
echoes the address or the RPC endpoint, which can carry an API key. The page says
plainly where the address goes: through the relay, which stores and logs nothing, to
Helius, or to the user's own endpoint.

**Security headers set by the host**, from a `_headers` file in the build output:
a Content Security Policy that limits scripts to the same origin (plus
`'wasm-unsafe-eval'`, which the Orca core's WebAssembly needs), network requests to
HTTPS and framing to none, plus `Referrer-Policy: no-referrer`,
`X-Content-Type-Options: nosniff` and a `Permissions-Policy` that turns off every
browser feature the page does not use.

**Hosting: Cloudflare Pages at `lp.sandroaugusto.dev`.** The `sandroaugusto.dev`
zone is already on Cloudflare, so the custom domain is added in the Pages project
and Cloudflare creates its DNS record. Cloudflare Pages serves the `_headers` file,
which GitHub Pages cannot. The site is deployed from GitHub Actions with
`wrangler pages deploy` (Direct Upload), not with Cloudflare's Git integration: the
build stays in the same workflow as `pnpm check`, it needs the `data/fee-growth`
branch, and no third-party app gets read access to the repository.

## Consequences

- "Am I beating hold?" gets the report the README says is missing, usable by anyone
  with a Solana address and nothing installed.
- The accounting that was done outside the repository moves into `src/report/`,
  with tests and coverage thresholds (`vitest.config.ts` and
  `tests/coverage-policy.test.ts` gain an entry for it).
- Users trust the publisher on every load: whoever controls the repository or its
  workflows can change the code that reads their address. The README states this
  and documents running the UI locally from a tagged release.
- The relay puts the site in the path of every default read: the address passes
  through a Function the publisher controls, and the site's Helius quota is shared
  by every reader. Free tiers rate-limit, and history needs one `getTransaction` per
  transaction that touched a position. The UI shows progress and fails explicitly;
  it never shows a figure computed from a partial history.
- New dependencies of `web/`: `react`, `react-dom` and `@solana/kit` (the same
  version as the library, for address validation and its error codes); for
  development `vite` (7, the version Vitest already uses), `@vitejs/plugin-react`
  (5, the last major that supports Vite 7), `vite-plugin-wasm`, `@types/react`,
  `@types/react-dom`, `@testing-library/react`, `@testing-library/dom` and
  `jsdom`. `vite-plugin-wasm` is needed because the browser build of
  `@orca-so/whirlpools-core` imports its WebAssembly as an ES module, which Vite
  does not load on its own. Each is pinned in `pnpm-lock.yaml`. CI keeps installing with
  `--ignore-scripts`; if the build needs an install script, that is an amendment to
  this ADR, not a silent change to `pnpm.onlyBuiltDependencies`.
- A new workflow and one new secret, `CLOUDFLARE_API_TOKEN`, scoped to Cloudflare
  Pages edit on this account only and available to the deploy job only. The build
  job is read-only, uses no secret and hands the built site to the deploy job as an
  artifact; the deploy job runs no code from the repository.

## Alternatives considered

- **A backend that reads on the user's behalf.** Hides the RPC from the user and
  allows caching, but every wallet address would pass through a server we run, and
  it adds hosting cost and an abuse surface. Rejected on privacy first.
- **Wallet connect.** Familiar to users, but it brings signing APIs into the bundle
  and asks for a permission the tool does not need. A pasted address gives the same
  reading.
- **A separate repository for the UI.** Cleaner dependency graph, but the lint
  boundaries, the privacy guard and the review rules would have to be duplicated and
  could drift. One repository keeps one set of rules.
- **GitHub Pages.** Free and in the same place as the code, but it cannot set
  response headers, so the CSP would be a `<meta>` tag, which cannot forbid framing.
- **Cloudflare's Git integration.** Simpler to set up, but it builds outside the
  workflow that runs `pnpm check`, would have to fetch the data branch itself, and
  needs a GitHub app with read access to the repository.
- **Fetching snapshots and Coinbase prices in the browser.** Keeps the figures live
  between deploys, but adds two hosts the page talks to and puts the analysis on
  every visitor's machine for data that changes slowly. Precomputing on deploy is
  simpler, and the page shows when the analysis was computed.
- **Next.js.** The site is static and has no routes worth server rendering; a
  framework with a server model adds weight and nothing the page uses.
- **USD values through an oracle.** Familiar, but it mixes market beta into the
  result the project exists to isolate, and adds a source that can disagree with the
  pool.
