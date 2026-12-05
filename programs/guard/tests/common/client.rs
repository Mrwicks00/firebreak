//! Test-side client for the guard: instruction builders, state readers, clock control, event
//! decoding. Mirrors the on-chain account order documented in each `ix/*.rs` file.
#![allow(dead_code)]

use borsh::BorshSerialize;
use guard::events::Key;
use guard::ix;
use guard::rules::Rules;
use guard::state::{Caller, Limits, MAX_MARKETS, WEEKEND_BLOCK};
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::error::InstructionError;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

use super::{prime_market, setup_context};

pub const T0: i64 = 1_800_000_000;
pub const DAY: i64 = 86_400;

pub fn guard_id() -> Pubkey {
    Pubkey::new_from_array(guard::ID)
}
pub fn limits_pda(trader: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::LIMITS, trader.as_ref()], &guard_id()).0
}
pub fn guard_pda(trader: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::GUARD, trader.as_ref()], &guard_id()).0
}
pub fn caller_pda(trader: &Pubkey, caller: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::CALLER, trader.as_ref(), caller.as_ref()], &guard_id()).0
}

pub fn data<T: BorshSerialize>(tag: u8, p: &T) -> Vec<u8> {
    let mut d = vec![tag];
    p.serialize(&mut d).unwrap();
    d
}

fn ixn(accounts: Vec<AccountMeta>, data: Vec<u8>) -> Instruction {
    Instruction { program_id: guard_id(), accounts, data }
}

/// Rules with the given `(asset_id, max_base_lots)` markets and generous other caps.
pub fn rules(markets: &[(u64, u64)]) -> Rules {
    let mut allowed = [0; MAX_MARKETS];
    let mut caps = [0; MAX_MARKETS];
    for (i, (a, c)) in markets.iter().enumerate() {
        allowed[i] = *a;
        caps[i] = *c;
    }
    Rules {
        allowed_markets: allowed,
        max_base_lots_per_order: caps,
        max_notional_usd: u64::MAX / 4,
        max_position_notional_usd: u64::MAX / 4,
        price_band_bps: 500,
        max_leverage_x100: 10_000,
        daily_loss_budget_quote: u64::MAX / 4,
        loss_window_secs: DAY as u32,
        weekend_mode: WEEKEND_BLOCK,
        weekend_max_leverage_x100: 200,
        cooloff_after_liq_secs: 0,
        loosen_delay_secs: DAY as u32,
    }
}

pub fn init_limits_ix(owner: &Pubkey, trader: &Pubkey, rules: Rules) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(*trader, false),
            AccountMeta::new(limits_pda(trader), false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data(ix::INIT_LIMITS, &ix::init_limits::Params { rules }),
    )
}
pub fn tighten_ix(owner: &Pubkey, trader: &Pubkey, rules: Rules) -> Instruction {
    ixn(
        vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(limits_pda(trader), false)],
        data(ix::TIGHTEN_LIMITS, &ix::tighten_limits::Params { rules }),
    )
}
pub fn queue_loosen_ix(owner: &Pubkey, trader: &Pubkey, kind: u8, value: &[u8]) -> Instruction {
    let mut v = [0u8; 64];
    v[..value.len()].copy_from_slice(value);
    ixn(
        vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(limits_pda(trader), false)],
        data(ix::QUEUE_LOOSEN, &ix::queue_loosen::Params { kind, value: v }),
    )
}
fn owner_only(tag: u8, owner: &Pubkey, trader: &Pubkey) -> Instruction {
    ixn(
        vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(limits_pda(trader), false)],
        vec![tag],
    )
}
pub fn cancel_pending_ix(owner: &Pubkey, trader: &Pubkey) -> Instruction {
    owner_only(ix::CANCEL_PENDING, owner, trader)
}
pub fn pause_ix(owner: &Pubkey, trader: &Pubkey) -> Instruction {
    owner_only(ix::PAUSE, owner, trader)
}
pub fn unpause_ix(owner: &Pubkey, trader: &Pubkey) -> Instruction {
    owner_only(ix::UNPAUSE, owner, trader)
}
pub fn apply_pending_ix(trader: &Pubkey) -> Instruction {
    ixn(vec![AccountMeta::new(limits_pda(trader), false)], vec![ix::APPLY_PENDING])
}
pub fn register_caller_ix(owner: &Pubkey, trader: &Pubkey, caller: &Pubkey, role: u8, max_notional: u64, expires_ts: i64) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(limits_pda(trader), false),
            AccountMeta::new(caller_pda(trader, caller), false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data(
            ix::REGISTER_CALLER,
            &ix::register_caller::Params { caller: caller.to_bytes(), role, max_notional_usd: max_notional, expires_ts },
        ),
    )
}
pub fn remove_caller_ix(owner: &Pubkey, trader: &Pubkey, caller: &Pubkey) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(limits_pda(trader), false),
            AccountMeta::new(caller_pda(trader, caller), false),
        ],
        data(ix::REMOVE_CALLER, &ix::remove_caller::Params { caller: caller.to_bytes() }),
    )
}
pub fn revoke_ix(owner: &Pubkey, trader: &Pubkey, callers: &[Pubkey]) -> Instruction {
    let mut m = vec![AccountMeta::new(*owner, true), AccountMeta::new(limits_pda(trader), false)];
    m.extend(callers.iter().map(|c| AccountMeta::new(caller_pda(trader, c), false)));
    ixn(m, vec![ix::REVOKE])
}

// ---------- state / clock / events ----------

pub fn read_limits(ctx: &SdkLocalnetContext, trader: &Pubkey) -> Limits {
    let acct = ctx.svm.get_account(&limits_pda(trader)).expect("limits account exists");
    assert_eq!(acct.owner, guard_id(), "limits must be owned by the guard");
    guard::state::load(&acct.data, Limits::LEN).unwrap()
}
pub fn read_caller(ctx: &SdkLocalnetContext, trader: &Pubkey, caller: &Pubkey) -> Option<Caller> {
    let acct = ctx.svm.get_account(&caller_pda(trader, caller))?;
    if acct.lamports == 0 || acct.data.is_empty() {
        return None;
    }
    Some(guard::state::load(&acct.data, Caller::LEN).unwrap())
}
pub fn set_unix_time(ctx: &mut SdkLocalnetContext, ts: i64) {
    let mut c = ctx.svm.get_sysvar::<solana_clock::Clock>();
    c.unix_timestamp = ts;
    ctx.svm.set_sysvar(&c);
}
pub fn unix_time(ctx: &SdkLocalnetContext) -> i64 {
    ctx.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
}
pub fn advance(ctx: &mut SdkLocalnetContext, secs: i64) {
    let t = unix_time(ctx);
    set_unix_time(ctx, t + secs);
}

/// Decoded `[tag, body...]` guard events from `Program data:` log lines.
pub fn events(logs: &[String]) -> Vec<Vec<u8>> {
    use base64::Engine;
    logs.iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .filter_map(|b| base64::engine::general_purpose::STANDARD.decode(b.trim()).ok())
        .collect()
}
pub fn events_with_tag(logs: &[String], tag: u8) -> Vec<Vec<u8>> {
    events(logs).into_iter().filter(|e| e.first() == Some(&tag)).collect()
}
pub fn decode<T: borsh::BorshDeserialize>(ev: &[u8]) -> T {
    borsh::from_slice(&ev[1..]).expect("event body decodes")
}

/// The `InstructionError` of the failing instruction, if the transaction failed that way.
pub fn ix_error<T>(r: &Result<T, FailedMeta>) -> Option<InstructionError> {
    match r {
        Err(f) => match &f.err {
            TransactionError::InstructionError(_, e) => Some(e.clone()),
            _ => None,
        },
        Ok(_) => None,
    }
}
pub type FailedMeta = litesvm::types::FailedTransactionMetadata;

pub fn custom(code: u32) -> InstructionError {
    InstructionError::Custom(code)
}

/// Context with the market primed and a realistic unix time (the VM starts at 0, which the
/// guard treats as "window unset").
pub fn setup() -> Option<(SdkLocalnetContext, Pubkey)> {
    let (mut ctx, id) = setup_context()?;
    prime_market(&mut ctx);
    set_unix_time(&mut ctx, T0);
    Some((ctx, id))
}

pub fn key(p: &Pubkey) -> Key {
    p.to_bytes()
}
