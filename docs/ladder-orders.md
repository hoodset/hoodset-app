# Ladder orders

HOODSET's standalone implementation of a dip-buy ladder with an exit based on the **actual acquisition average**. It is inspired by the Spring Orders concept. It is not an integration with or an endorsement by Ticker Spring.

## Release status

The editor, saved plans, escrow and service-credit contracts, wallet deployment/payment/recovery flows and persistent Railway executor are implemented. **The engine is deployed on RH mainnet at `0xaed958dba441dcd9d2a52291c14e41db7ebebd26`, block 125052763 ([deployment receipt](https://robinhoodchain.blockscout.com/tx/0x1b26d8995d2fc2d408cae8e4b6ec049b31682a2e40bb423c7cd9e8de6b55e9e8)).** Its runtime hash, exact constructor inputs, executor and tariff were independently verified. The operator gas reserve is funded with 0.0001 ETH. The persistent executor is configured for automatic execution, and the website enables service payments and deposits only while a fresh heartbeat confirms the matching engine, executor and funded running state. **The first controlled mainnet fill is not yet verified.** No mainnet fills or HSET payments for orders have been verified at this release. Fixed gas-reserve and HSET package reviews last ten minutes and are rechecked before sending; executable swap quotes keep their short expiry.

The owner approved this initial tariff: **300,000 canonical HSET buys 100 successful automatic executions, without expiry; up to 3 active automatic strategies per wallet.** One full remaining buy level or one full-position sale uses one credit. Price checks and reverted transactions use none. The service pays automatic fill gas; the user pays gas for permissions, credit purchases, opening, stopping and withdrawals. Prices may be changed only by a new engine deployment, not an admin change to this contract.

Payment recipient: `0xfff16ba1b3e7766cd89171661d2963fd1eaff0a1`. HSET payments go directly to that recipient through `buyCredits()`. A direct transfer does not credit the payer. Credits are recorded onchain, belong to the paying wallet and are separate from existing HOODSET API credits. They are not staking, collateral, a burn, buyback or a revenue share. The contract does not provide an automatic refund or promise uninterrupted service. The recipient must use a separate paying wallet for testing; a self-transfer cannot create credits.

The isolated executor service is at `https://executor-production-db8050f4.up.railway.app/health`. Its gas wallet is `0x8ada9c803688d28de9ff50e49282c289ef7e8f6d`. The key is generated inside that service and stored encrypted on its persistent volume; it is never returned by the health endpoint. The executor has no authority to withdraw user USDG or Stock Tokens. Initial deployment and gas reserve funding are separate wallet-reviewed transactions. The prepared operator reserve is 0.0001 ETH; it is a service-wallet transfer, not user strategy collateral and is not recoverable through the engine.

## User flow

1. Choose one of the 17 canonical supported RH Stock Tokens. Configure 1–8 strictly descending buy levels, each with a USDG budget of at least 1. Maximum total is 1,000,000 USDG.
2. Set a full-position take-profit of 1–100% over actual USDG cost, 1–100 maximum completed cycles and a 1–90 day expiry. There is no leverage, borrowing or short position.
3. Preview hypothetical fills at the entered limits. The example is arithmetic; it is not a backtest, real order, quote, forecast or promised return. Save a plan locally without connecting a wallet.
4. After activation, connect an eligible wallet on RH mainnet. Review exact HSET permission and the credit purchase first, then exact USDG permission and the separate strategy deposit transaction. A permission alone creates no strategy. USDG is escrowed in the separate order contract, not a basket vault; no basket shares are minted.
5. An independent executor pays its own ETH gas and submits available routes. Anyone can execute a valid route, but nobody except the strategy owner can stop or withdraw. Closing this browser is not the execution mechanism. An offline executor means there may be no fills.
6. Stop at any time and recover cash and Stock Tokens separately. No fresh feed, working route or executor is required for recovery. A frozen token can block its own transfer but cannot block the other asset's withdrawal.

## Exact accounting

For automatic fills the executor must buy the entire remaining level; it cannot split a level into tiny paid fills. Public/manual execution calls may buy a partial level without using service credits. A buy must spend exactly the requested part of one remaining level budget and receive at least `ceil(spentUSDG6 * 1e30 / limitPrice18)` token base units. Partial **buys** are supported. Net tokens actually received and USDG actually spent update the cost basis. Deductions inside swap output therefore affect the average automatically.

The full position can sell only for at least `ceil(actualCostUSDG6 * (10,000 + profitBps) / 10,000)` **net USDG**. A partial sale cannot be substituted. This version has a single full-position exit, not 2–4 take-profit parts. Gas is separate and can exceed the gain. USDG amounts are token units, not guaranteed US dollar purchasing power.

After a complete sale, repeating reserves the **original** budget at the original levels. Surplus remains separately withdrawable; it is not compounded automatically. The cycle limit bounds repetitions. In an active cycle, unspent buy budgets stay reserved. Expiry prevents all subsequent fills and releases reservations. A buy level currently above market may execute on a subsequent route if the actual effective price still meets its bound.

There is no 95% fill-complete approximation or hidden dust write-off. Partial buy remainders remain allocated until spent, stopped or expired. A sale requires the exact recorded token holding. Tiny residual positions may be uneconomic to execute and can be withdrawn in kind.

## Price and route protection

`HoodsetLadderOrders.sol` pins the canonical RH allowlist, OpenOcean exchange and executor addresses. The immutable executor address can consume a credit only in the same transaction as a successful fill for a strategy whose owner explicitly opted into automatic execution. A public/manual caller uses its own gas without consuming HSET credits. The engine enforces three active automatic slots per wallet and reuses expired or stopped slots. It accepts only the expected swap selector, exact assets and amount, engine receiver, flags, empty permit and no native value in inner calls. It sets only the exact per-swap allowance, clears it afterwards, and verifies actual input/output balance changes. Other strategies' balances and direct donations are not claimable.

Each supported execution market needs a separately verified Chainlink token-price proxy in the constructor. These mappings cannot be changed later. The feed's decimals are read; the token feed already includes the RH multiplier and it is **not applied twice**. Invalid/nonpositive/incomplete/future/stale rounds (older than the constructor-pinned market age limit, at most 86,400 seconds) and `oraclePaused()` block opening and execution. Stale periods and weekends can prevent fills even if a pool price appears attractive. The onchain feed condition is necessary but insufficient: the **net swap route must also satisfy the exact user price bound in USDG**. USDG/USD depegs can make those two tests disagree and block execution.

Robinhood Chain is not currently listed among Chainlink's published sequencer uptime feeds. This implementation does not invent a sequencer feed. The executor additionally rejects an old or future chain head. Feed freshness uses the configured heartbeat, whereas an execution route lasts at most 120 seconds; these are different clocks. This does not provide a complete sequencer-recovery grace-period guarantee. An independent review of network/oracle risks is required before activation. There is no independent audit claim.

Each fill carries the strategy revision and a short deadline. A fill or owner change increments the revision; stale concurrent quotes revert. Quotes are obtained again rather than reused after expiry. Insufficient liquidity, provider rejection, missing price impact or a route outside the net bound produces no fill. Reaching a chart price does not guarantee execution.

## Activation checklist for the operator

The engine deployment and exact bytecode/constructor verification are complete. Source verification, funded activation and a first mainnet fill remain operator requirements:

1. Review the contract and tests independently. Verify canonical token deployments and corresponding token-price proxies using [Robinhood docs](https://docs.robinhood.com/chain/oracles-and-price-feeds/) and [Chainlink's Robinhood catalog](https://docs.chain.link/data-feeds/tokenized-equity-feeds/robinhood). Record the full addresses and source/date; do not guess or substitute raw-underlying feeds. The release includes the 12 matches from the official catalog in `web/data/ladder-feeds.json` (Shared SVR proxies, 8 decimals, 86,400-second heartbeat). `node scripts/check-ladder-feeds.mjs` checks metadata and the current round onchain without signing. AVGO, JPM, NFLX, V and XOM have no catalog match in this snapshot; they remain planning-only. A catalog heartbeat is not evidence of a recent round.
2. Compile with `node scripts/compile-ladder-orders.mjs`. The published standard JSON includes dependencies. A deployment accepts arrays of canonical token addresses, verified price feeds fixed maximum ages (not exceeding the published heartbeat), executor and service recipient, and spends ETH gas only. Deployment does not create an order or transfer USDG/HSET. The owner must separately review and sign it. The website’s Operator setup reconstructs the exact deployment and shows the full executor and recipient addresses.
3. Verify the deployed runtime against `/chain/ladder-orders.json`, the constructor feed mappings and `BUILD_ID`. Verify source on the explorer. Record deployment block and engine in `web/data/ladder-orders.json`; do not mark the executor active yet.
4. Run `node scripts/ladder-executor.mjs --ids=1` for a **dry run** once a user-created test strategy exists. The executor reads the public configuration and validates runtime/feeds/limits before simulating a fill. No signatures or sends occur in dry run. Price tests must use actual mainnet feed timestamps, including closed-market states.
5. Explicitly authorize a small funded test: exact approval, opening deposit, actual buy, exit and owner withdrawal. Wallet confirmations belong to the user. Check receipts, actual balances and net proceeds; local mock-exchange tests are not evidence of mainnet liquidity or profitability.
6. Set up a separate gas-only executor wallet via the operator's own secret manager. For explicitly authorized execution use `LADDER_EXECUTOR_KEY` and `--execute`. Never put its key in browser code, the repository or chat. The key cannot withdraw user escrow. Use a persistent host such as Railway only after its service/secret/cost setup has been agreed. The dedicated Railway resource was explicitly approved by the owner; its sending flag and published configuration both gate automatic execution. Its configuration uses one replica, no automatic restart after an intentional shutdown, 0.1 vCPU and 0.125 GB RAM. Metered network traffic stops the process at 500 MB per calendar month. These resource caps target compute usage below the approved $5/month budget; they are not a new workspace-wide billing hard limit and do not modify other projects. Operator gas is a separate financial budget.
7. Activate `executorActive` only after the engine, routes, monitoring and operator are verified. Confirm the already approved HSET tariff and recipient against the deployed contract; enable payments only while a fresh executor heartbeat confirms the exact engine and gas wallet are operational.

## Commands

```sh
npm test
npm run test:contracts
npm run build
node scripts/check-ladder-feeds.mjs           # metadata and current rounds only
node scripts/ladder-executor.mjs --ids=1,2   # dry-run; needs a configured engine
# --watch polls every 15 seconds. --execute is an explicit financial execution flag.
```

The standalone dry-run CLI stops on an unknown send outcome and refuses pending nonces. The persistent service signs and durably saves the exact raw transaction and hash before broadcast, then reconciles that same hash after a restart. It does not create a second order to resolve a timeout. Its limits are 0.00002 ETH per fill and 0.0001 ETH per UTC day. This is a source-level ceiling, not a funded budget authorization. Operators must check the recorded transaction hash before restarting after an unknown outcome.
