//! `guarded_cancel` (allowed caller or owner): cancel a resting order. Reducing risk is never
//! blocked: no pause, size, band, loss or weekend checks. Accounts: see `phoenix.rs` layout.

use crate::venue::Venue;
use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::order::{authorize_or_refuse, load_bound_limits};
use crate::phoenix::Ctx;
use crate::util::clock;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub node_pointer: u32,
    pub price_in_ticks: u64,
    pub order_sequence_number: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load(accounts, p.global_trader_index_count, p.active_trader_buffer_count)?;
    let limits = load_bound_limits(&ctx)?;
    let (now, _) = clock()?;
    let asset_id = ctx.market()?.asset_id;
    authorize_or_refuse(&ctx, &limits, asset_id, now, true)?;
    ctx.cancel(p.node_pointer, p.price_in_ticks, p.order_sequence_number)
}
