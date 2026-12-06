# 14 — Isolated subaccounts: make "never lose more than you set" literally true

## Why
Today the max loss (6008 loss budget, 7001 copy max loss) is checked only when a new order comes in. Between orders, a price gap or a liquidation can take the account past the limit, and because the parent account is cross-margin, a bad copied position can eat **all** of the follower's collateral.

Fix: every copy runs in its **own isolated Phoenix subaccount, funded with exactly the max loss**. The worst case is that the box goes to zero. The rest of the account isn't touched by that position.

Headline stays: "Copy the best Phoenix traders. Never lose more than you set." With isolation it's a hard bound, not a stop.

## Phoenix facts (verified in rise-public@eee611d unless marked)
- Trader PDA seeds: `["trader", authority, pda_index, subaccount_index]` under Eternal. Index 0 = the cross-margin parent; index > 0 = an isolated child (`programs/trader-onboarder/src/register_subaccount_idempotent.rs`: `CROSS_MARGIN_SUBACCOUNT_INDEX = 0`, index 0 rejected for subaccounts).
- The reference onboarder registers isolated children with `max_positions = 1` (`ISOLATED_MAX_POSITIONS`). Whether Phoenix enforces one position is **unverified** (G4).
- Open flow (`programs/example-program/src/register_subaccount_sync_transfer_and_market_order.rs`): `RegisterTrader{subaccount_index}`, then `SyncParentToChild` (trader wallet signs), then `TransferCollateral{amount}` parent to child, then trade on the child.
- `TransferCollateral` (`rust/ix/src/transfer_collateral.rs`): `trader` must sign, with an optional `permission_account` "authorizing `trader` as a secondary position authority". So a position authority **might** be able to move collateral (G2).
- Close flow: `close_subaccount_position_and_sweep.rs` closes the position and sweeps the child back to the parent. The test is `programs/example-program/tests/subaccounts.rs::subaccount_flow_executes_and_sweeps`.

## Day-1 gates (test on LiteSVM, then the Surfpool fork, before building anything else)
| # | Question | Pass condition | If it fails |
|---|---|---|---|
| G1 | Can a child have its own `position_authority` set to the guard PDA `["guard", child]`? Does sync copy the parent's authority? | guard PDA trades the child via CPI; owner wallet can't be bypassed for withdraw | guard authority on the parent signs for the child, if Phoenix allows that; else stop and report |
| G2 | Can a position authority (guard PDA or a permission holder) call `TransferCollateral` parent→child? | Must be impossible for the guard **in our code**. Record what Phoenix allows. | If Phoenix allows it, the guard program simply never builds that CPI; add a test asserting the guard has no path to it |
| G3 | When an isolated child is liquidated or goes bankrupt, does any loss reach the parent (ADL, socialized loss, insurance)? | parent collateral unchanged after the child is liquidated at max leverage on a forced price move | Write the real bound in the docs and app copy ("worst case: box + X"); don't claim more |
| G4 | Is `max_positions = 1` enforced by Phoenix or just by convention? | Know the answer | Decides the design below |
| G5 | Does a child need its own activation or invite, or does sync carry it? | child can trade after sync on the fork | Document the onboarding step |
| G6 | Rent per child, and how many children per authority (u8 index → ≤255) | numbers in docs/10 | — |

Record every result in `docs/10-TESTING.md` and `docs/12-PHOENIX-REFERENCE.md` with file:line.

## Design
**One follow = one isolated child.** If G4 says one position per child, v1 is one follow = one child = **one market** (the follower picks the leader's market, e.g. "copy their SOL trades"). If children can hold several markets, one child per follow.

### `follow_isolated` (owner signs, one transaction)
1. Register the child at the next free `subaccount_index` (≥1).
2. `SyncParentToChild`.
3. `TransferCollateral(parent → child, amount = max_loss_quote)`, signed by the **owner wallet**.
4. Set the child's position authority to `["guard", child]` (per G1).
5. Create `Limits` for the child (copy the parent's limits; markets = the followed market only).
6. Create `CopyLink` on the child with `isolated = 1`, `child_subaccount_index`, `funded_quote = max_loss_quote`.

### State changes
- `CopyLink`: add `child_trader: Pubkey`, `child_subaccount_index: u8`, `isolated: u8`, `funded_quote: u64`. Bump the version and keep old links readable.

### Rules (non-negotiable)
- **The guard never moves collateral into a child.** Only the owner's signature tops up a box. Topping up raises the max loss, so it is a loosening and goes through the follower's loosen delay (≥72h) before the copy engine may trade the bigger box. Show it in the app as pending.
- Copy-engine orders for an isolated link are accepted **only** on that link's child trader account. Anything else refuses.
- `unfollow` / Stop: reduce-only close on the child, then sweep child→parent (owner signs; or the guard if Phoenix allows the position authority to sweep to the parent, since that only moves the owner's money between the owner's own accounts).
- Escape hatch (docs/08): before the exit withdraws, it must sweep every open child back to the parent, or exit each child. Add children to the keeper's checklist and the test.
- Leader fees (Flight) come out of the child's equity, so they count inside the box.

### Errors (next free codes; check 03 before using)
| code | name |
|---|---|
| 6019 | NotIsolatedChild (isolated link but order targets a non-child account) |
| 6020 | ChildMismatch (child account ≠ the link's `child_trader` PDA) |
| 7004 | TopUpNotReady (copy engine traded a box whose top-up is still in its loosen delay) |

Every refusal emits `OrderRefused` with the code, as for all other errors. Instruction tags start at the next free tag (28+, check 03).

## Operator / agent mode
Optional but cheap once copy works: let an owner give an agent its own isolated box the same way (`allow_operator_isolated`). This gives the same hard bound for agent trading.

## App (docs/06)
- The follow flow's max-loss slider becomes "Put $X in this copy's own box." Line under it: "Worst case you lose $X. The rest of your account can't be touched." Use the G3 wording if G3 shows a different bound.
- My account: one card per box showing the funded amount, the current equity, the % of the box left, and Top up (pending countdown) / Stop.

## Tests (add to docs/10)
1. Open an isolated follow; the copy engine trades the child; the parent balance is unchanged except the funded amount.
2. Force a price move until the child is liquidated: the parent's collateral is unchanged (G3).
3. Copy engine targets the parent with an isolated link → 6019. Wrong child → 6020.
4. The guard program has no instruction that transfers parent→child (static test plus a negative test).
5. Top up → copy engine trades the bigger size before the delay → 7004; after the delay → passes.
6. Stop → position closed, child swept, parent restored minus PnL.
7. Escape hatch with two open boxes → all funds reach the home wallet.
8. Fees from Flight come out of the child only.

## Order of work
G1–G6 → state and `follow_isolated` → order-path checks (6019/6020/7004) → stop/sweep → escape-hatch children → app → demo: liquidate a box live on the fork and show the main account untouched.

Demo line: "This copy just got liquidated. You lost the $50 you put in its box, and not a cent more."
