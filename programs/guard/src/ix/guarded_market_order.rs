//! `guarded_market_order` (allowed caller): checks, then Phoenix market order signed by the guard PDA.
//! A market order must carry a price limit (`price_in_ticks`), which is what the band is checked on.
//! Accounts: see `phoenix.rs` layout.

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix::cpi::phoenix::PlaceMarketOrderArgs;
use phoenix_rise::ix::types::{SelfTradeBehavior, Side};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use crate::order::{Order, run_guarded};
use crate::phoenix::{Ctx, FLAGS_NONE, log_matching_response};

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub side: Side,
    pub price_in_ticks: Option<u64>,
    pub num_base_lots: u64,
    pub num_quote_lots: Option<u64>,
    pub min_base_lots_to_fill: u64,
    pub min_quote_lots_to_fill: u64,
    pub self_trade_behavior: SelfTradeBehavior,
    pub match_limit: Option<u64>,
    pub client_order_id: u128,
    pub last_valid_slot: Option<u64>,
    pub cancel_existing: bool,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

impl Params {
    pub(crate) fn args(&self, flags: phoenix_rise::ix::types::OrderFlags) -> PlaceMarketOrderArgs {
        PlaceMarketOrderArgs {
            side: self.side,
            price_in_ticks: self.price_in_ticks,
            num_base_lots: self.num_base_lots,
            num_quote_lots: self.num_quote_lots,
            min_base_lots_to_fill: self.min_base_lots_to_fill,
            min_quote_lots_to_fill: self.min_quote_lots_to_fill,
            self_trade_behavior: self.self_trade_behavior,
            match_limit: self.match_limit,
            client_order_id: self.client_order_id,
            last_valid_slot: self.last_valid_slot,
            order_flags: flags,
            cancel_existing: self.cancel_existing,
        }
    }
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load_n(accounts, p.global_trader_index_count, p.active_trader_buffer_count, crate::builder::BUILDER_EXTRA_ACCOUNTS)?;
    let order = Order { side: p.side as u8, base_lots: p.num_base_lots, price_ticks: p.price_in_ticks };
    run_guarded(&ctx, &order, |c, b| {
        match b {
            Some(b) => c.place_market_via(b, p.args(FLAGS_NONE))?,
            None => c.place_market(p.args(FLAGS_NONE))?,
        }
        log_matching_response("guarded-market", c.phoenix_program);
        Ok(())
    })
}
