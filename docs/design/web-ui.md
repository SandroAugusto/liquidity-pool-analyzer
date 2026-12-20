# Design: browser UI (v1)

Decisions and their reasons are in [ADR-0009](../adr/0009-browser-ui.md). This
document is the specification the implementation PRs are reviewed against.

## Scope

**In v1**

- Every open Orca Whirlpool position held by one pasted Solana address.
- Per position: the result against holding the deposited tokens, split into fees
  earned and the divergence residual (below).
- Pool fees against divergence (LVR) for the pools the snapshot workflow records
  (ADR-0007), precomputed at deploy.

**Not in v1**

- Closed positions. The reader finds positions by the NFT in the wallet; a closed
  position has no account left, and finding it means scanning the wallet's history.
- Expected time in range and anything built on it: the model is not reliable as a
  forecast (`docs/research/exit-time.md`).
- "Should I act?": no rule engine exists.
- USD values, other protocols, more than one address at a time, wallet connect,
  saving anything between visits.

## Page

One page, no routing, in system fonts: the page loads nothing from another host.

1. **What this is.** Two sentences: the question it answers, that it is read-only
   and runs in the browser, and that the address leaves the tab only in RPC
   requests: through the site's relay to Helius, or to the user's own endpoint.
2. **Form.**
   - Solana address. Validated as a base58 32-byte address with `@solana/kit`'s
     `isAddress` before any request.
   - RPC endpoint, optional. Empty, the read goes through the site's relay (below).
     A pasted endpoint must be `https:` and is called directly, skipping the relay.
   - "Read" button. Disabled while a read is running.
3. **Progress.** "Reading positions…", then "Reading history: n of N transactions"
   per position. A read can be cancelled; a cancelled read shows nothing.
4. **Results.** One card per position (below), or "No open Orca positions found for
   this address".
5. **Pool fees against divergence.** The precomputed report (below).
6. **Footer.** The trust note (ADR-0009, Consequences), how to run it locally, and a
   link to the repository.

The address and the endpoint are held in component state only. Nothing is written
to `localStorage`, `sessionStorage`, IndexedDB, cookies, the URL or the console.

## Position card

Every number shows its unit. Prices are quote per base; fractions are formatted as
percentages only here, at presentation.

- Pair (base / quote symbols or mints), pool fee.
- Range: lower and upper bound, current price, whether the price is in range, and the
  distance from the current price to each bound as a fraction of the current price.
- **Result against hold** (quote units and fraction of the hold value), with every
  term of it on the card so the reader can add it up: value of the position, plus
  fees owed, plus fees collected and not reinvested, minus the value of the hold
  baseline.
- Fees earned (owed plus every collection, reinvested ones included) and the
  divergence residual, as the split of that result.
- Provenance: the slot the state was read at, the time of the read, and how many
  history events were found.

## Result against hold

Implemented in `src/report/` as a pure function of a `PositionReading` and its
`PositionEvent`s, oldest first (ADR-0008). The UI calls it and formats the result.

Notation: `P` is the current pool price (quote per base). Token amounts are pairs
`(base, quote)` in token units; `value(x) = valueInQuote(x, P)` from `src/math`.

Walk the events in order, keeping per token `collected`, `available` (collected and
not yet put back) and `hold`, all starting at zero:

- `collect` with amounts `a`: `collected += a`, `available += a`.
- `increaseLiquidity` with amounts `a`, per token: `reinvested = min(a, available)`,
  `available −= reinvested`, `hold += a − reinvested`.
- `decreaseLiquidity`: refused in v1 (`UnsupportedHistoryError`, "liquidity was
  withdrawn"). How a partial withdrawal should change the hold baseline is a decision
  of its own.

Tokens put back up to what was collected and not yet reinvested are reinvested fees;
the excess is new capital, and only new capital enters the hold baseline (JOURNAL.md,
2026-12-06 night). The split is token by token, not by value.

Then, with `A` the position's amounts and `O` its fees owed:

```
hold value      = value(hold)
position value  = value(A)
result          = value(A) + value(O) + value(available) − value(hold)
result fraction = result / value(hold)
fees earned     = value(O) + value(collected)
residual        = result − fees earned
```

Collected fees are marked at the current price, as tokens still held; what the owner
did with them after collecting is not followed (ADR-0008). Without reinvestment the
residual equals `value(A) − value(hold)`, the divergence loss of the deposit; with
reinvestment it also carries the divergence of the reinvested tokens, which is why
the UI calls it the divergence residual and not the divergence loss.

**Refused, with a typed error, never approximated:**

- no `increaseLiquidity` event (no deposit to compare with);
- a `decreaseLiquidity` event;
- every error the readers already raise (`InvalidTransactionError`,
  `UnsupportedPositionError`, `AmbiguousQuoteError`, `InvalidAccountError`).

## Pool fees against divergence

A command, `pnpm fee-report` (`src/cli/fee-report.ts`), runs in the deploy workflow.
It lives in the library rather than in `web/`, because `web/` may import only the
package's public exports and the measurement uses `src/research/`:

1. the workflow checks out `data/fee-growth` read-only and passes every monthly file;
2. it measures the pools exactly as `pnpm fee-volatility` does (`measurePools`, shared
   by both commands), with the Coinbase hourly reference prices (ADR-0006);
3. `buildFeeReport` in `src/report/` summarises each pool and projects it onto the
   CLI's default widths;
4. the output goes to `web/public/fee-report.json` (ignored by git): the time it was
   computed, the first and last snapshot time, the pair, the widths, and per pool the
   address, fee rate, skipped-interval counts, the summary (or `null` when no interval
   was measurable) and the rates per width.

The page fetches the file from its own origin and checks every field with
`parseFeeReport`; a missing or malformed file shows "The fee report is not
available." and no figure.

The section shows one table of every measured pool (fee rate, short address,
fees ÷ LVR, median interval ratio, intervals and days), a line naming the pools with
no active liquidity, and per measured pool a collapsible table of fee return, LVR and
net per day in range at each width. The ratio is the same at every width, so the
per-width table shows the net instead of repeating it. A pool where the reader holds
a position is marked "Yours" and opens by default, with the position's log
half-width, `ln(upper / lower) / 2`, for reference; nothing is interpolated between
widths. The card of a position in a tracked pool links to that table; a position in
any other pool shows "This pool is not tracked for fees against divergence". Caveats
stated with the table: a driftless price, hours out of range ignored, and a few weeks
covering one volatility regime.

## RPC relay

The public Solana endpoints refuse browsers: on the first deploy,
`api.mainnet-beta.solana.com`, `api.mainnet.solana.com` and
`solana-rpc.publicnode.com` answered HTTP 403, Ankr asked for a key and dRPC answered
that Solana is not on its free plan. So the page reads through a relay on its own
origin, a Cloudflare Pages Function at `/rpc` (`web/functions/rpc.ts`):

- **Forwarding.** One JSON-RPC request per call goes to Helius with the site's key,
  read from the Pages secret `HELIUS_API_KEY`. The key never reaches the browser,
  the artifact or the repository; the deploy copies it from the GitHub secret of the
  same name. The upstream answer and its status pass through with
  `cache-control: no-store`. Nothing is stored or logged.
- **Methods.** Only the four the reader calls: `getTokenAccountsByOwner`,
  `getMultipleAccounts` (at most 100 accounts), `getSignaturesForAddress` (at most
  1000 a page) and `getTransaction`. Any other method, a batch, a body over 32 KB,
  larger parameters or an HTTP method other than POST is refused before Helius is
  called: the relay cannot send transactions or serve as a general RPC.
- **Sessions.** A read needs a session. On the first read through the relay the page
  loads Cloudflare Turnstile (managed mode: a checkbox only when Cloudflare is
  unsure) and sends its token as the method `lp_session`. The relay checks the token
  with Cloudflare's siteverify (one use, five minutes, hostname
  `lp.sandroaugusto.dev`) and answers `<expiry>.<HMAC-SHA256 of expiry and caller IP>`,
  valid for ten minutes. The HMAC key is derived from the Pages secret
  `TURNSTILE_SECRET_KEY`. Reads carry the session in the `s` query parameter, on the
  page's own origin; a missing, expired, forged or other-IP session gets HTTP 401,
  and the page starts a new session once and resends.
- **Rate limit.** A Cloudflare rate limiting rule (the one the Free plan includes)
  blocks an IP for 10 seconds after 50 requests in 10 seconds to `/rpc`. The page
  paces its own requests at 4 a second and retries a 429 after 1, 2 and 4 seconds,
  so one reader stays under both this rule and Helius's 10 requests a second.
- **Cost.** The Helius free plan (1M credits a month, 10 requests a second, about one
  credit per call), the Workers free plan (100,000 requests a day, shared with Pages
  Functions) and Turnstile are free. Past a quota the relay answers an error until it
  resets; nothing is billed while neither account has a payment method.
- **What remains.** An attacker with many IPs who solves Turnstile at scale can still
  spend the monthly Helius quota; the relay then fails until the month resets, and a
  reader can paste their own endpoint meanwhile.

## Errors

| Cause                                                                                      | Message                                                                                                                                        |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Invalid address                                                                            | "Not a Solana address."                                                                                                                        |
| HTTP 403 from the RPC                                                                      | "The endpoint refused requests from this page. Public endpoints refuse browsers; use your own, or check its allowed domains.", with `HTTP 403` |
| The Turnstile check could not be completed (`ChallengeError`)                              | "The anti-bot check could not be completed. Reload the page and try again."                                                                    |
| Any other HTTP error from the RPC                                                          | "The endpoint refused or did not answer. Try again, or use your own endpoint.", with the status code (`HTTP 429`)                              |
| No answer the browser could read (down, or blocked by CORS): fetch's own `TypeError` texts | The same message, with "no answer the browser could read"; any other `TypeError` is an unexpected error                                        |
| `UnsupportedPositionError`                                                                 | "This position type is not supported yet."                                                                                                     |
| `UnsupportedHistoryError`                                                                  | The error's reason, e.g. "Liquidity was withdrawn; not supported yet."                                                                         |
| `InvalidTransactionError`                                                                  | "The history could not be read completely, so no result is shown."                                                                             |
| Any other error                                                                            | "Unexpected error." and the error's name                                                                                                       |

| `AmbiguousQuoteError` | "A position is in a pair with no known quote token; not supported yet." |
| `EventMismatchError`, `InconsistentReadError` | "The position changed while it was being read. Read again." |

An error while reading one position's history, or computing its result, fails
that card only; the others still show. Finding the positions is one read for the
whole address (`readPositions`), so an error there (an endpoint failure, a pool
with a Token-2022 mint, an unknown quote token) fails the whole read and shows in
place of the results.

## Security and privacy

- Lint: the signing and transaction-construction bans, the dynamic-import ban and the
  adapters-via-index rule cover `web/`; `tests/lint-boundaries.test.ts` proves each
  for a file under `web/src/`. `web/` never calls `recordingPort` or `replayPort`.
- Headers, from `web/public/_headers` (copied to the build output):

  ```
  /*
    Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src https:; img-src 'self' data:; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
    Referrer-Policy: no-referrer
    X-Content-Type-Options: nosniff
    Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), clipboard-read=()
  ```

  `'wasm-unsafe-eval'` lets the page compile the Orca core's WebAssembly; without it
  Chrome refuses `WebAssembly.instantiateStreaming` and the page stays blank. It
  allows WebAssembly only, not `eval` of JavaScript. React's inline `style` values
  are set through the CSSOM, which `style-src 'self'` does not block.

- Error messages are the fixed texts in "Errors". The "any other error" row shows the
  error's `name`, never its `message`, which can contain the endpoint URL.
- One third-party script: Cloudflare Turnstile, from `challenges.cloudflare.com`,
  loaded only when a read goes through the relay (the CSP allows that host in
  `script-src` and `frame-src`). No other script, font or image from another host;
  no analytics, no error reporting.
- The privacy guard (`scripts/check-no-fixtures.mjs`) and the "No private position
  data" rule apply to `web/` unchanged: tests use the synthetic chain only.

## Testing

- `src/report/`: worked examples whose expectations are computed by hand in the test
  file; property tests with `fast-check` (collecting and then reinvesting everything
  leaves the hold baseline unchanged; with no events after the deposit and the price
  unmoved, the result equals the fees owed); one test per refusal. Coverage threshold
  for `src/report/**` at the level of `src/positions/**`.
- `web/`: component tests with Vitest, jsdom and Testing Library. The page takes
  its reader as a prop, so tests drive it with synthetic readings and results
  computed by `src/report/`, without a chain: a successful read, a failed position,
  no positions, a failed read, progress and cancelling, each error row above, and a
  check that the address appears in neither the URL, any storage nor the console
  after a read. The reading itself is tested with injected readers. The adapters
  keep their own tests on the synthetic chain; importing it from `web/` would load
  the library's sources next to its build.
- The deploy workflow builds and serves nothing until `pnpm check` passes.

## Hosting

- Cloudflare Pages project `lp`, Direct Upload. Custom domain `lp.sandroaugusto.dev`,
  added under the project's Custom domains; Cloudflare creates the DNS record.
- Workflow `.github/workflows/web.yml`: on push to `main`, on a daily schedule (the
  fee report goes stale) and on manual dispatch; only `main` deploys.
  - Build job (read-only, no secret): install with `--frozen-lockfile
--ignore-scripts`, `pnpm check`, build the library, generate the fee report,
    build `web/`, upload the output as an artifact.
  - Deploy job: downloads the artifact and runs a pinned `wrangler pages deploy`
    with `CLOUDFLARE_API_TOKEN` (Cloudflare Pages edit, this account only) and
    `CLOUDFLARE_ACCOUNT_ID`. It checks out and runs nothing from the repository.
- Actions pinned by commit SHA.
- Cost on the Free plan: requests to static assets are free and unlimited; the
  site uses no Pages Functions, which would count against the Workers request
  quota. Deploys are one a day plus pushes to `main`, far below the 500 builds a
  month the Free plan allows. A visit runs nothing in GitHub Actions and uses no
  secret: the visitor's browser reads the static files and calls the RPC endpoint
  itself.
- After every deploy, the workflow checks the response headers of
  `https://lp.sandroaugusto.dev/` against `_headers` and that `fee-report.json` is
  served (the Cloudflare documentation does not say explicitly that Direct Upload
  applies the file).

## Running locally

`pnpm install`, `pnpm build`, then `pnpm --filter web dev`. The README documents
running a commit one has read, for anyone who prefers not to trust the hosted copy;
there are no tagged releases yet.

## Implementation plan

One single-purpose PR each, in order:

1. **This specification** (ADR-0009 and this document). Docs only.
2. **`src/report/`**: the accounting above, `UnsupportedHistoryError`, the `exports`
   map and the public exports the UI needs, coverage entry, tests.
3. **`web/` reading flow**: workspace, Vite and React setup, lint coverage, the page
   up to the position cards and errors, component tests.
4. **Fee report**: `pnpm fee-report`, `buildFeeReport` and `parseFeeReport`, their tests, and the report section of the page.
5. **Deploy**: the workflow, the README section (trust note, local run), the
   Cloudflare project and domain, and the header check above.

Each PR states which acceptance items above it closes.
