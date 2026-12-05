# 08 — Escape hatch

## One line
When a venue shows on-chain warning signs of an exploit, your funds automatically move back to your own wallet before the attack lands — no custodian.

## Why
- Drift (2026-04-01, ~$295M): pre-signed durable-nonce council approvals were staged days before (~2026-03-23); the admin could switch off oracle/withdraw checks instantly; zero-time-lock 2-of-5 multisig (chain-brain sig-0187/0203/0264, verified in code). Visible on-chain, nobody acted.
- Monitors exist (SolGuard, Helius Watchtower, SF Microscope) but they only alert protocol teams; depositors still have to wake up and click.

## How it works
1. **Smart-account owner:** the user's Phoenix trader account is owned by a smart account (Squads v4 or Swig) instead of a plain wallet.
2. **Policy:** the smart account allows exactly one keeper action: Phoenix withdraw of collateral to the user's pre-registered home wallet (and Phoenix `DelegateTrader` back to the owner / pause the guard). Nothing else; destination fixed at setup; changing it is a delayed owner action.
3. **Danger monitor** watches each venue the user is in:
   - venue program upgrade authority changed or program upgraded outside a known window;
   - Squads multisig threshold or time_lock reduced, members changed;
   - durable nonce accounts created/advanced by venue admins (Drift pattern);
   - admin instructions that disable oracle/withdraw guards or change risk params;
   - venue pause / halt; insurance-fund outflow spike.
4. **Keeper** submits: guard `pause` (stop new risk) → reduce-only close (optional, user setting) → smart-account-executed Phoenix withdraw to home wallet.
5. User sees the signal, the transactions, and can re-enter manually.

## Limits (be honest in the pitch)
- Helps when warning signs appear before the drain (governance/admin attacks like Drift). Does not stop single-transaction exploits (like Velocity's self-liquidation loops).
- Withdrawal may be blocked if the venue halts first; keeper races the attacker.
- False positives cost the user a re-entry; user picks sensitivity (strict = admin signals only).

## Build notes
- Verify Phoenix accepts a smart-account vault PDA as trader authority (register/onboarding is an unsigned POST `{authority, code}` per `sdk/src/api/invite.rs:12-27`; the on-chain ix needs the authority to sign → via smart-account execution).
- Swig: role with a program+instruction allowlist; Squads v4: spending-limit / transaction policy. Pick the one whose policy can pin the withdraw destination.
- Demo on LiteSVM/local fork: simulate a venue authority change → keeper exits in the next slot.

## Tests
- Keeper tries withdraw to a non-home address → refused (8001).
- Keeper tries a trade → refused.
- Signal → pause + withdraw lands, funds at home wallet.
