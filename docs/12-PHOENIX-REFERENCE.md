# 12 — Phoenix reference (verified)

Source: `github.com/Ellipsis-Labs/rise-public` at `eee611d` (2026-12-04) unless noted; crate `phoenix-rise` 0.1.x/0.17.

## Program IDs
| program | id |
|---|---|
| Phoenix Eternal (perps) | `EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih` |
| Ember (USDC ↔ Phoenix token) | `EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy` |
| Hawkeye (margin views) | `RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj` |
| Flight (builder codes) | `F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W` |
| Flicker (TWAP) | `FLickryJ5sBSyBRj7sSzMnsP93jvPxEqNKjvG49q9CEU` |
| USDC | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| World prediCt (optional module) | `prediCtPZCttYMvm2W3PtxmMxLmT1dtN7riU6Cxh6tM` |

## Verified code facts
- Trader account has a separate `position_authority` (`types/src/accounts/trader.rs:22`, crate 0.1.2).
- Delegate permission accounts: permission bits, expiry timestamp, actions remaining — no size/market/price/loss (`rust/accounts/src/permission.rs:24-35`); capability flags on/off (`rust/accounts/src/trader/capabilities.rs:13-23`).
- Withdraw needs the trader wallet signer (`rust/ix/src/withdraw_funds.rs:248-249`); transfer collateral: wallet **or the source account's position authority** (`rust/ix/src/transfer_collateral.rs:243`, corrected 2026-12-06, see below).
- Market order signer may be trader authority, primary position authority, or a delegated wallet authorized by a permission account (`rust/ix/src/market_order.rs` docs ~L96-99).
- PDA position authority via CPI proven for escrow claims (`programs/example-program/tests/escrow_claim.rs:45`) and, by our gate test, for market orders.
- Invite activation is an HTTP POST `{authority, code}` with no signature (`sdk/src/api/invite.rs:12-27`) → PDA/smart-account authority can likely be activated (verify on mainnet).
- Trader PDA seeds: `["trader", authority, pda_index, subaccount_index]` under Eternal (`programs/trader-onboarder/src/create_trader_idempotent.rs:~243`).
- Onboarding via the trader-onboarder program requires the trader authority to sign and an onboarding permission (`create_trader_idempotent.rs:175, 223`).
- Builder fees: Flight variant in `programs/close-position-and-withdraw` (`close_position_and_withdraw_with_builders`).
- CPI helpers: `phoenix_rise::ix::cpi::phoenix::{PlaceMarketOrder, PlaceLimitOrder, ...}` each with `invoke_signed(args, signers, scratch)`.

## Isolated subaccounts (verified by running, 2026-12-06; details in docs/10)
- Child trader = `["trader", authority, 0, subaccount_index>=1]`; index 0 is the parent (`programs/trader-onboarder/src/register_subaccount_idempotent.rs:26,32`). `sync_parent_to_child` copies the parent's position authority into the child; the wallet then re-delegates the child (`delegate_trader`).
- `max_positions = 1` is enforced by Phoenix itself: a second market is refused with 16406 `TraderAccountMapFull` (`rust/ix/src/diagnostics/catalog.rs:208`).
- `TransferCollateral` is accepted when signed by the wallet OR the position authority of the source account; strangers get `IncorrectAuthority`. `TransferCollateralChildToParent` (sweep all, `rust/ix/src/transfer_collateral.rs:464`) is wallet-only. Corrects the older line above that says transfer collateral needs the trader wallet: it also accepts the source's position authority.
- A child is tradeable right after register + sync (no extra activation). One child = 280 bytes = 2,072,640 lamports rent.
- Liquidation/ADL/bad-debt behaviour of an isolated child is **not verified** (no public liquidation instruction).

## Testing setup
- `phoenix-rise-litesvm-test`: `SdkLocalnetContext`, fixtures `test-fixtures/default-localnet.json`, actors `taker0`, `taker1`, market `BTC`; `prime_market` sends `oracleSetPrices`, `splineUpdatePrices`, `orderbookPlaceLevels`.
- Env: `PHOENIX_MAINNET_BPF_PROGRAMS=1`, `PHOENIX_MAINNET_RPC_URL=<rpc>`; cache under `target/deploy/.cache` (24h).
- Build: Solana CLI 4.4.x `cargo-build-sbf` (3.0.x platform-tools fail on edition 2024).

## Market facts (claimed, check live)
- 40–55 stock/ETF perps, up to 20x on AAPL/NVDA/TSLA; closed-period price bound 5–20%; impact pricing when the 24/5 index window is closed.
- Total OI ~$6.8M (DefiLlama snapshot, Dec 2026); NVDA ~$1.3M.
- Onboarding invite/referral-gated.
- Solflare embeds Phoenix perps (65+ markets, 25x).
