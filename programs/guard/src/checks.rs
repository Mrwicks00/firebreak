//! The check pipeline, in spec order, as pure functions (docs/03 "Checks, in order").
//! Pre-trade checks run before the Phoenix CPI; post-trade checks after it (a breach reverts
//! the whole transaction, order included).
//!
//! Spec check 1 (caller allowed) is done by `auth`; weekend (7) and cool-off (8) are added in
//! sections 4 and 9 at the marked spots.

use crate::errors::GuardError;
use crate::state::Limits;

/// Marks older than this cannot be used to verify the price band (about 60 s of slots).
pub const MAX_MARK_AGE_SLOTS: u64 = 150;

pub struct PreTrade {
    pub asset_id: u64,
    pub base_lots: u64,
    /// Worst acceptable price in ticks (market orders must carry one).
    pub price_ticks: Option<u64>,
    /// Quote lots per base lot per tick (orderbook header).
    pub tick_size: u64,
    pub mark_ticks: u64,
    pub mark_slot: u64,
    pub slot: u64,
    /// Account equity (Hawkeye effective collateral) after the window has been rolled.
    pub equity: i64,
    /// Caller's own notional cap; 0 = none beyond the owner's.
    pub caller_max_notional: u64,
}

/// Order notional in quote lots: base lots x price ticks x tick size. `None` on overflow.
pub fn notional_quote_lots(base_lots: u64, price_ticks: u64, tick_size: u64) -> Option<u64> {
    let n = (base_lots as u128)
        .checked_mul(price_ticks as u128)?
        .checked_mul(tick_size as u128)?;
    u64::try_from(n).ok()
}

/// Checks 2, 3, 4, 6. Check 1 (caller) is done earlier; refusal order follows the spec.
pub fn pre_trade(l: &Limits, i: &PreTrade) -> Result<(), GuardError> {
    // 1b. paused
    if l.paused != 0 {
        return Err(GuardError::Paused);
    }
    // 2. market allowlist
    let cap = l.rules().market_cap(i.asset_id).ok_or(GuardError::MarketNotAllowed)?;
    // 3. size, then notional (owner cap, caller sub-cap)
    if i.base_lots > cap {
        return Err(GuardError::OverSizeCap);
    }
    // 4. price band (needs a price; fails closed)
    let px = i.price_ticks.ok_or(GuardError::OutsidePriceBand)?;
    let notional = notional_quote_lots(i.base_lots, px, i.tick_size).ok_or(GuardError::OverNotional)?;
    if notional > l.max_notional_usd || (i.caller_max_notional > 0 && notional > i.caller_max_notional) {
        return Err(GuardError::OverNotional);
    }
    if i.mark_ticks == 0 || i.slot.saturating_sub(i.mark_slot) > MAX_MARK_AGE_SLOTS {
        return Err(GuardError::MarkPriceStale);
    }
    let mark = i.mark_ticks as u128;
    let allowed = mark * l.price_band_bps as u128 / 10_000;
    let px = px as u128;
    if px > mark + allowed || px + allowed < mark {
        return Err(GuardError::OutsidePriceBand);
    }
    // 6. loss budget: current equity must not be below window start minus the budget.
    if (i.equity as i128) < (l.window_start_equity as i128) - (l.daily_loss_budget_quote as i128) {
        return Err(GuardError::LossBudgetHit);
    }
    // 7. weekend (section 4) and 8. cool-off (section 9) are inserted here.
    Ok(())
}

/// Checks 3 (position notional cap) and 5 (leverage), on the position after the order.
pub fn post_trade(l: &Limits, position_value: i64, equity: i64) -> Result<(), GuardError> {
    let pos = position_value.unsigned_abs();
    if pos > l.max_position_notional_usd {
        return Err(GuardError::OverNotional);
    }
    if pos == 0 {
        return Ok(());
    }
    // leverage_x100 = pos * 100 / equity must be <= max_leverage_x100
    if equity <= 0 || (pos as u128) * 100 > (equity as u128) * (l.max_leverage_x100 as u128) {
        return Err(GuardError::OverLeverage);
    }
    Ok(())
}

/// True when the loss window is unset or has run its course.
pub fn window_expired(l: &Limits, now: i64) -> bool {
    l.window_start_ts == 0 || now >= l.window_start_ts.saturating_add(l.loss_window_secs as i64)
}

/// Open a fresh window at `now` with the current equity.
pub fn roll_window(l: &mut Limits, now: i64, equity: i64) {
    l.window_start_ts = now;
    l.window_start_equity = equity;
}
