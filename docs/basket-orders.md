# Basket Orders

Basket Orders prepares one conditional purchase of a complete existing HOODSET vault. The owner chooses a USDG budget, a maximum USDG price per full basket share and an expiry of 1–90 days. One successful execution buys every component, mints backed shares and transfers those shares and all new component leftovers to the owner.

## Release state

The contract, wallet review and recovery flow, whole-basket route checks and persistent executor integration are implemented. The deployment manifest is `web/data/basket-orders.json`. Until a matching engine is deployed through the wallet and the operator activates its manifest, the website enables planning, saving and live quote checks while keeping USDG deposits and HSET payments disabled. A healthy Ladder Orders heartbeat cannot activate Basket Orders.

There is no claimed funded mainnet Basket Orders receipt at this release. Local contract tests use a separate Anvil chain and test assets. Existing funded basket-router receipts demonstrate the router path, not deployment or execution of this new order engine. Independent audit pending.

## Existing vault and atomic settlement

`HoodsetBasketOrders.sol` uses the existing router at `0x256aa32b5d9c709e1588d21ff80a31b0f6446672`. The router runtime hash is pinned to `0x03fdafa385dbfe67235011d471822273e3a2c84fac5ab305058959db602df5a2`; the existing vault runtime hash remains `0xff6b4155860a506a2188d2bf92c001ab7362e8303cb304ed65243d64e5adc658`.

The engine holds the exact USDG budget while an order waits. It has no administrator, upgrade, sweep or arbitrary target function. Every component must belong to the canonical RH allowlist. Paused components block opening and execution. Current active backing, excluding reserves, defines mint quantities for an issued vault; an empty vault uses its initial quantities. Existing vault composition does not change.

The full budget is sent to the pinned router under an exact temporary allowance. Routes must cover the complete basket. The router buys components and mints shares back to the engine. The engine checks actual USDG and share deltas, forwards all new shares and component leftovers to the order owner, clears the allowance and records the actual fill. A failure in any swap, mint, price bound or owner transfer reverts the whole operation and credit charge. ETH gas can still be spent by the submitting caller.

Unrelated donations and other orders' budgets are isolated from the operation. Component leftovers are not assigned a speculative USDG value to reduce the apparent execution price.

## Price units and rounding

`budget` has 6 decimals, matching USDG. `maxPrice` has 18 decimals and means **USDG per one full basket share**, not USD per underlying equity share. The minimum share quantity rounds up:

```text
minimumShares = ceil(budgetUSDG6 × 10^30 / maxPrice18)
```

The transaction must receive at least that amount. Actual USDG spent divided by actual minted shares must also satisfy the limit. The complete USDG spend includes swap output deductions; ETH gas is separate. Reference ask prices guide the budget allocation, and complete fresh OpenOcean routes determine whether execution fits. A reference estimate or a historical chart does not trigger a fill by itself.

This engine uses a net executable-price condition rather than the single-token Ladder engine's additional Chainlink trigger. It does not invent a Chainlink mapping for assets such as AVGO. The executor still requires fresh RH reference prices for every component, checks onchain pause/multiplier/decimal metadata, applies the REST multiplier once, validates every swap and simulates the exact execution. Missing or stale data stops the whole preparation. Each swap quote expires within 30 seconds; the onchain execution deadline is bounded to at most 120 seconds.

## One order and one credit

The prepared tariff is 300,000 canonical HSET for 100 successful Basket Orders executions without credit expiry. The recipient is `0xfff16ba1b3e7766cd89171661d2963fd1eaff0a1`. Payment is through this engine's `buyCredits()`, after separate exact token permission and wallet confirmation. A direct transfer does not buy credits; self-payment by the recipient is rejected.

Basket Orders uses a **separate onchain credit ledger**. Existing Ladder Orders and API credits are not migrated, combined or charged twice. Up to three unexpired active automatic basket orders are allowed per wallet in this engine. A successful complete fill by the configured service executor consumes exactly one Basket Orders credit in the same transaction. Checks, failed fills, cancellation and USDG return consume none. A non-service caller can execute a valid bounded order using its own gas without spending service credits.

HSET is a service payment, separate from USDG trading capital and basket backing. There is no automatic burn, buyback, staking reward or revenue claim. The owner pays gas for approvals, creation and cancellation; the service pays its own automatic-fill gas.

## Cancel or expire

The owner may cancel an unfilled order at any time and return its full USDG budget in the same transaction. Expiry prevents future fills but does not transfer funds automatically; the owner uses Cancel and return. This return does not require fresh component prices, working swap routes or an online executor. Only the order owner may cancel, and a filled or cancelled order cannot be executed again.

This version is one-shot. It does not automatically sell the resulting basket, repeat a purchase or rebalance its components. Filled shares can be inspected or sold through the existing basket flow.

## Persistent service and wallet recovery

The existing Railway process runs both order engines with the same signer and one durable transaction journal. It never launches an independent signer process with the same nonce. A signed transaction is journaled before broadcast; a pending or unknown nonce blocks another send. Journal records include the engine address because two engines can both have order number 1. Existing CPU, memory, monthly network and daily gas ceilings remain in force. Basket quote attempts are bounded and spaced at least 75 seconds apart per order.

The service validates the engine runtime, build, executor, tariff and published manifest. Basket readiness is reported independently under `health.basket`. No new payment or deposit is enabled without a fresh matching running heartbeat. Stop/return remains independent of service readiness.

A bounded read-only route preflight also runs from the executor host, using the existing seven-component test vault and a quote-only 25 USDG budget. It never signs, funds or broadcasts. Its outcome is exposed under `health.basket.preflight` and cached for 15 minutes. The preflight must succeed before basket service payments become available; each actual order still obtains and simulates its own fresh complete routes.

The browser journals the wallet intent before opening a request. Explicit rejection permits a retry; an unknown outcome requires recovery with the exact matching hash. Recovery checks chain, wallet, calldata, target and runtime, then verifies the expected receipt event. Wallet switches and expired reviews stop sending. Refreshing a review only re-simulates; it never signs or submits.

## Activation

1. Run unit tests, contract integration tests and the production build. The downloadable `/chain/basket-orders-standard-input.json` contains all compiler dependencies.
2. Open Basket Orders operator setup, review the exact compiled deployment and confirm its ETH gas in the intended RH wallet. The constructor uses the existing executor and published service recipient. This step does not deposit USDG or pay HSET.
3. Verify the confirmed deployment runtime, constructor arguments and receipt. Register its engine, block and transaction hash in `web/data/basket-orders.json`; approve the basket service manifest and activate it only after the updated Railway executor is running.
4. Read the matching basket health and run an explicitly budgeted, wallet-confirmed test. Record a real fill and transfer receipt before claiming successful mainnet Basket Orders execution.

Official upstream interfaces: [Robinhood Stock Token APIs](https://docs.robinhood.com/chain/stock-token-apis/) and [OpenOcean Swap API V4](https://docs.openocean.finance/docs/swap-api/v4).
