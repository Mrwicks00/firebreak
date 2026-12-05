# 08 — Escape hatch

## One line
When a venue shows on-chain warning signs of an exploit, an opt-in account's funds automatically move back to the owner's own home wallet before the attack lands. No custodian, no admin key.

## Why
- Drift (2026-04-01, ~$295M): pre-signed durable-nonce council approvals were staged days before (~2026-03-23); the admin could switch off oracle/withdraw checks instantly; zero-time-lock 2-of-5 multisig (chain-brain sig-0187/0203/0264, verified in code). Visible on-chain, nobody acted.
- Monitors exist (SolGuard, Helius Watchtower, SF Microscope) but they only alert protocol teams; depositors still have to wake up and click.

## Design: a Firebreak exit authority (decided with the user, section 8)
Why not Squads or Swig: Phoenix pays a withdrawal only into a token account owned by the *signing authority* (proved against the real binary, `tests/probe_withdraw.rs`, `AccountTokenOwnerMismatch`). So the destination cannot be pinned by Phoenix. A smart-account policy would have to pin it for an arbitrary instruction, which neither Squads nor Swig is known to do (we did **not** verify either), and a keeper with execute rights could run any approved instruction. So the pin lives in Firebreak's own program.

1. **Opt-in.** The owner registers a Phoenix trader whose *authority* is the owner's exit PDA `["exit", owner]` (Phoenix `register_trader` does not need the authority to sign), then calls `escape_enable`. Nobody else is touched; `escape_enable` refuses a trader whose authority is not the owner's exit PDA (`IncorrectAuthority`).
2. **`escape_enable`** records `home` (a wallet) and `home_delay_secs` (>= 24h, else 8004), and hands Phoenix position authority to the guard PDA (CPI `delegate_trader`, signed by the exit PDA, target hard-wired to `["guard", trader_account]`). After this the guard (with the owner's limits) is the only thing that can trade the account.
3. **`escape_deposit`** (owner): vault (the exit PDA's collateral token account) -> Phoenix deposit, signed by the exit PDA.
4. **`escape_withdraw`** (owner **or** a registered `ROLE_KEEPER` caller): Phoenix withdraw into the vault, then forward the whole vault balance to a token account owned by `exit.home` with the same mint, **in the same transaction**. A signer that is neither owner nor keeper gets 8001; any other destination gets 8002 (even from the owner). The keeper path also pauses the guard.
5. **Home change** is owner-only and delayed: `escape_home_queue` (owner) → wait `home_delay_secs` → `escape_home_apply` (anyone, it only applies what the owner queued; 8003 early) / `escape_home_cancel` (owner). Nothing else can change `home`.
6. **Keeper role (3)** can only: reduce-only close, cancel, `escape_withdraw`. A keeper trade is refused 6002.
7. **No admin key.** No instruction compares a signer to a constant. `tests/immutable.rs` fails if a public-key literal other than the program's own id and the SPL Token id appears in the source, and if any file other than the escape module and its three Phoenix-calling instructions signs with the exit seeds.
8. **Upgrade frozen or timelocked.** "We can't take your money" is only true if the program cannot be swapped under users. Production deploy must run `solana program set-upgrade-authority <id> --final` (or hand the authority to a Squads multisig with a non-zero `time_lock`, which the danger monitor then watches). `services/escape/verify-immutable.ts <program-id> [rpc]` reads ProgramData and exits 1 unless the program is frozen. **Not done yet:** the dev program id is a placeholder and the fork deploy is not frozen (the script reports `NOT FROZEN` there; it reports `FROZEN` when the authority is cleared).

### What lands at home
Phoenix collateral is the Phoenix USD token (`PhUsd11…`). The exit forwards that token to the home wallet's token account. Converting to USDC through Ember is a separate step the owner can do from the home wallet (the example's two-step flow). Folding the Ember hop into the exit is possible later; it was left out to keep the destination pin trivial to audit.

### Trade-offs to be honest about
- An exit-authority account can trade only through the guard. That also closes the "owner bypasses the guard by trading Phoenix directly" gap, for opted-in accounts.
- The owner cannot withdraw straight from Phoenix any more; withdrawals go through `escape_withdraw` (to home).
- Phoenix could in principle stop accepting a program-owned PDA as authority; it accepts it today (registration, activation, deposit, delegate, withdraw all run on the real binary in the demo).

## Danger monitor (`services/escape`)
Pure comparison of two snapshots (`signals.ts`), polled by `DangerMonitor` (`monitor.ts`), first read is the baseline, a failing source is reported as blind, never as safe:
- venue upgrade authority changed (freezing is *not* a signal) or program redeployed outside an announced window (`ProgramData`, read for real, `sources.ts`);
- Squads multisig threshold or time_lock reduced, members changed (parser written from the Squads v4 source, **not yet verified against a mainnet multisig**, see docs/13);
- durable nonce accounts appearing under admin keys (Drift pattern);
- admin instructions that disable oracle/withdraw guards or change risk params (deny-list of instruction names);
- venue pause/halt; insurance-fund outflow spike (`market` severity).
Sensitivity: `strict` = admin signals only; `normal` adds market signals. The admin-action feed, halt flag and insurance balance need venue-specific sources; the interface (`RpcVenueConfig.extra`) is there, only the ProgramData and Squads sources are real today.

## Keeper (`keeper.ts`)
On a signal: optional reduce-only close (a failed close never blocks the exit) → `escape_withdraw` for the withdrawable amount (re-read once if the first round fails). Transient failures retry with backoff; any refusal carrying a chain code (8001/8002, Phoenix errors) ends the attempt instead of hammering the venue. After a successful exit later signals are ignored until the owner re-arms; two concurrent signals exit once. The guard `pause` happens inside the same transaction as the withdraw (the keeper has no separate pause right: `pause` is owner-only).

## Limits (be honest in the pitch)
- Helps when warning signs appear before the drain (governance/admin attacks like Drift). Does not stop single-transaction exploits (like Velocity's self-liquidation loops).
- Withdrawal may be blocked if the venue halts first; the keeper races the attacker.
- With open positions Phoenix limits what can be withdrawn; the keeper closes first when the user allows it, otherwise only free collateral leaves.
- False positives cost the user a re-entry; the user picks sensitivity.

## Tests
- LiteSVM (`programs/guard/tests/escape.rs`, 18, real Phoenix binary): owner withdraw lands at home in one tx; stranger 8001 with event; keeper to attacker / owner to attacker / vault / wrong mint 8002; keeper exit lands and pauses; other roles 8001; keeper trade 6002; home change delay (early 8003, stranger 8001, applies after delay, old home refused after), cancel; enable floor 8004; not enable-able on a normal trader; no double enable.
- `programs/guard/tests/immutable.rs`: no admin key literal, exit seeds sign only where intended.
- Services (`services/test/escape.test.ts`, 22): every signal and non-signal, strict vs normal, announced window, monitor baseline/dedupe/blind, ProgramData and Squads parsing, keeper sequence, close failure, retries, coded refusal, concurrency, re-arm, instruction account order.
- Fork demo (`./scripts/fork-e2e.sh escape`): real Phoenix, real registration with the exit PDA as authority, four refusals, simulated venue admin change → monitor fires → keeper exits ~1s later, funds at home, guard paused.
