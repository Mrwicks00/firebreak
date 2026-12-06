//! `trigger_cooloff` (anyone): start the cool-off (docs/09 B) when the program can verify, from
//! Hawkeye, that the account is liquidatable or its equity is below the open loss window's budget.
//! Nothing else starts it (no claimed liquidations), and it never shortens a running cool-off, so a
//! stranger can neither grief nor release. Refused with 6015 when the module is off or unwarranted.
//! Accounts: same layout as `snapshot_equity` (see `phoenix.rs`; caller slots unused).

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::checks;
use crate::errors::GuardError;
use crate::events::{self, CoolOffStarted, TAG_COOLOFF_STARTED};
use crate::order::{load_bound_limits, refuse};
use crate::phoenix::Ctx;
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load(accounts, p.global_trader_index_count, p.active_trader_buffer_count)?;
    let mut limits = load_bound_limits(&ctx)?;
    let (now, _) = clock()?;
    let margin = ctx.view_margin()?;
    let Some((until, reason)) = checks::cooloff_trigger(&limits, margin.effective_collateral_quote_lots, margin.is_liquidatable != 0, now) else {
        return Err(refuse(&limits, ctx.caller.key(), 0, GuardError::CoolOffNotWarranted, now));
    };
    limits.cooloff_until_ts = until;
    save_limits(ctx.limits, &limits)?;
    events::emit(TAG_COOLOFF_STARTED, &CoolOffStarted { trader: limits.trader_account, until_ts: until, reason, ts: now });
    Ok(())
}
