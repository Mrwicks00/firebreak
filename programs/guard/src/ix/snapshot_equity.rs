//! `snapshot_equity` (anyone): open or roll the loss window from Hawkeye equity. It only acts
//! when the window is unset or has expired, so nobody can reset it early to forgive a loss.
//! Accounts: see `phoenix.rs` layout (caller slots unused).

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg};

use crate::checks;
use crate::events::{self, EquitySnapshot, TAG_EQUITY_SNAPSHOT};
use crate::order::load_bound_limits;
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
    if !checks::window_expired(&limits, now) {
        msg!("guard: loss window still running");
        return Err(ProgramError::InvalidArgument);
    }
    let equity = ctx.view_margin()?.effective_collateral_quote_lots;
    checks::roll_window(&mut limits, now, equity);
    save_limits(ctx.limits, &limits)?;
    events::emit(
        TAG_EQUITY_SNAPSHOT,
        &EquitySnapshot { trader: limits.trader_account, equity, window_start_ts: now, ts: now },
    );
    Ok(())
}
