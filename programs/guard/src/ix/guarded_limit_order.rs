//! `guarded_limit_order` (allowed caller): checks, then Phoenix limit order signed by the guard PDA.
//! Accounts: see `phoenix.rs` layout.

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix::cpi::phoenix::PlaceLimitOrderArgs;
use phoenix_rise::ix::types::{SelfTradeBehavior, Side};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::order::{Order, run_guarded};
use crate::phoenix::{Ctx, FLAGS_NONE, log_matching_response};

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub side: Side,
    pub price_in_ticks: u64,
    pub num_base_lots: u64,
    pub self_trade_behavior: SelfTradeBehavior,
    pub match_limit: Option<u64>,
    pub client_order_id: u128,
    pub last_valid_slot: Option<u64>,
    pub cancel_existing: bool,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load_n(accounts, p.global_trader_index_count, p.active_trader_buffer_count, crate::builder::BUILDER_EXTRA_ACCOUNTS)?;
    let order = Order { side: p.side as u8, base_lots: p.num_base_lots, price_ticks: Some(p.price_in_ticks) };
    run_guarded(&ctx, &order, |c, b| {
        let args = PlaceLimitOrderArgs {
            side: p.side,
            price_in_ticks: p.price_in_ticks,
            num_base_lots: p.num_base_lots,
            self_trade_behavior: p.self_trade_behavior,
            match_limit: p.match_limit,
            client_order_id: p.client_order_id,
            last_valid_slot: p.last_valid_slot,
            order_flags: FLAGS_NONE,
            cancel_existing: p.cancel_existing,
        };
        match b {
            Some(b) => c.place_limit_via(b, args)?,
            None => c.place_limit(args)?,
        }
        log_matching_response("guarded-limit", c.phoenix_program);
        Ok(())
    })
}
