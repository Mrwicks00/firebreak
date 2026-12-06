//! `guarded_reduce_only` (allowed caller or owner): close or reduce a position. The guard forces
//! Phoenix's own `ReduceOnly` flag, so Phoenix itself guarantees the order cannot grow the
//! position; because of that it skips size/band/leverage/loss/weekend checks and works while
//! paused. A registered caller must still send a price inside the price band (no price refuses
//! with `OutsidePriceBand`, a stale mark with `MarkPriceStale`), so a compromised caller key
//! cannot flatten at any price; the owner is exempt, for emergency exits. Accounts: see
//! `phoenix.rs` layout.

use crate::venue::Venue;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;

use super::guarded_market_order::Params;
use crate::events::{self, OrderAllowed, TAG_ORDER_ALLOWED};
use crate::checks::{self, PreTrade};
use crate::order::{authorize_or_refuse, load_bound_limits, refuse};
use crate::phoenix::{Ctx, FLAGS_REDUCE_ONLY, log_matching_response};
use crate::util::{clock, save_limits};

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load(accounts, p.global_trader_index_count, p.active_trader_buffer_count)?;
    let mut limits = load_bound_limits(&ctx)?;
    let (now, _) = clock()?;
    let asset_id = ctx.market()?.asset_id;
    let auth = authorize_or_refuse(&ctx, &limits, asset_id, now, true)?;
    if !auth.is_owner {
        let tick_size = ctx.market()?.tick_size;
        let (_, slot) = clock()?;
        let mark = ctx.mark()?;
        let pre = PreTrade {
            asset_id,
            base_lots: p.num_base_lots,
            price_ticks: p.price_in_ticks,
            tick_size,
            mark_ticks: mark.ticks,
            mark_slot: mark.last_updated_slot,
            slot,
            now,
            equity: 0,
            caller_max_notional: 0,
            session_closed: ctx.session_closed(asset_id)?,
            copy: None,
        };
        if let Err(e) = checks::pre_mark(&limits, &pre) {
            return Err(refuse(&limits, &auth.caller_key, asset_id, e, now));
        }
    }
    ctx.place_market(p.args(FLAGS_REDUCE_ONLY))?;
    log_matching_response("guarded-reduce", ctx.phoenix_program);
    limits.total_allowed = limits.total_allowed.saturating_add(1);
    save_limits(ctx.limits, &limits)?;
    events::emit(
        TAG_ORDER_ALLOWED,
        &OrderAllowed {
            trader: limits.trader_account,
            caller: auth.caller_key,
            market: asset_id,
            side: p.side as u8,
            base_lots: p.num_base_lots,
            price: p.price_in_ticks.unwrap_or(0),
            ts: now,
        },
    );
    Ok(())
}
