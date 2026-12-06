//! The check pipeline, in spec order, as pure functions (docs/03 "Checks, in order").
//! Pre-trade checks run before the Phoenix CPI; post-trade checks after it (a breach reverts
//! the whole transaction, order included).
//!
//! Spec check 1 (caller allowed) is done by `auth`; weekend (7) and cool-off (8) are added in
//! sections 4 and 9 at the marked spots.

use crate::errors::GuardError;
use crate::state::{Limits, WEEKEND_BLOCK, WEEKEND_REDUCED};

/// Marks older than this cannot be used to verify the price band. Kept below Phoenix's own
/// stale-mark limit (its margin views fail between 40 and 60 slots in the local fixture) so the
/// guard's refusal, with its event, comes first.
pub const MAX_MARK_AGE_SLOTS: u64 = 40;

/// Phoenix error `OracleMarkPriceUnavailable`: its own refusal to price margin on a stale mark.
pub const PHOENIX_MARK_UNAVAILABLE: u32 = 12_289;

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
    /// Unix time of the transaction (cool-off).
    pub now: i64,
    /// Account equity (Hawkeye effective collateral) after the window has been rolled.
    pub equity: i64,
    /// Caller's own notional cap; 0 = none beyond the owner's.
    pub caller_max_notional: u64,
    /// Phoenix reports the market's session as closed (after-hours commodity/RWA market).
    pub session_closed: bool,
    /// Copy-trading link for a copy-engine caller: (start_equity, max_loss_quote).
    pub copy: Option<(i64, u64)>,
}

/// Order notional in quote lots: base lots x price ticks x tick size. `None` on overflow.
pub fn notional_quote_lots(base_lots: u64, price_ticks: u64, tick_size: u64) -> Option<u64> {
    let n = (base_lots as u128)
        .checked_mul(price_ticks as u128)?
        .checked_mul(tick_size as u128)?;
    u64::try_from(n).ok()
}

/// Stage 1, needs no chain reads: paused (1b), market allowlist (2), size and notional (3).
pub fn pre_static(l: &Limits, i: &PreTrade) -> Result<(), GuardError> {
    // 1b. paused
    if l.paused != 0 {
        return Err(GuardError::Paused);
    }
    // 2. market allowlist
    let cap = l.rules().market_cap(i.asset_id).ok_or(GuardError::MarketNotAllowed)?;
    // 3. size, then notional (owner cap, caller sub-cap). Fails closed without a price.
    if i.base_lots > cap {
        return Err(GuardError::OverSizeCap);
    }
    let px = i.price_ticks.ok_or(GuardError::OutsidePriceBand)?;
    let notional = notional_quote_lots(i.base_lots, px, i.tick_size).ok_or(GuardError::OverNotional)?;
    if notional > l.max_notional_usd || (i.caller_max_notional > 0 && notional > i.caller_max_notional) {
        return Err(GuardError::OverNotional);
    }
    Ok(())
}

/// Stage 2, needs the mark: freshness (6013), then the price band (4). Run before any margin read:
/// Phoenix refuses margin views on a stale mark with its own error, which would hide ours.
pub fn pre_mark(l: &Limits, i: &PreTrade) -> Result<(), GuardError> {
    if i.mark_ticks == 0 || i.slot.saturating_sub(i.mark_slot) > MAX_MARK_AGE_SLOTS {
        return Err(GuardError::MarkPriceStale);
    }
    let px = i.price_ticks.ok_or(GuardError::OutsidePriceBand)? as u128;
    let mark = i.mark_ticks as u128;
    // Weekend mode 2 halves the band while the session is closed.
    let band = if i.session_closed && l.weekend_mode == WEEKEND_REDUCED { l.price_band_bps as u128 / 2 } else { l.price_band_bps as u128 };
    let allowed = mark * band / 10_000;
    if px > mark + allowed || px + allowed < mark {
        return Err(GuardError::OutsidePriceBand);
    }
    Ok(())
}

/// Stage 3, needs equity: loss budget (6), then weekend (7), then cool-off (8).
pub fn pre_loss(l: &Limits, i: &PreTrade) -> Result<(), GuardError> {
    if (i.equity as i128) < (l.window_start_equity as i128) - (l.daily_loss_budget_quote as i128) {
        return Err(GuardError::LossBudgetHit);
    }
    // 6b. copy link max loss: equity may not fall more than max_loss below the follow snapshot.
    if let Some((start_equity, max_loss)) = i.copy {
        if (i.equity as i128) < (start_equity as i128) - (max_loss as i128) {
            return Err(GuardError::CopyMaxLossHit);
        }
    }
    // 7. weekend mode 1: no risk-increasing orders while Phoenix has the session closed.
    if i.session_closed && l.weekend_mode == WEEKEND_BLOCK {
        return Err(GuardError::WeekendRiskBlocked);
    }
    // 8. cool-off: after a trigger (`trigger_cooloff`) no risk-increasing order until it ends.
    if l.cooloff_until_ts != 0 && i.now < l.cooloff_until_ts {
        return Err(GuardError::CoolOffActive);
    }
    Ok(())
}

/// Leverage cap in force: the weekend cap replaces the normal one while mode 2 is active and
/// the session is closed (never loosens it).
pub fn effective_max_leverage_x100(l: &Limits, session_closed: bool, now: i64) -> u16 {
    let mut cap = l.max_leverage_x100;
    if session_closed && l.weekend_mode == WEEKEND_REDUCED {
        cap = cap.min(l.weekend_max_leverage_x100);
    }
    // an open event-risk window (docs/09 A) only ever lowers the cap
    if l.event_max_leverage_x100 != 0 && now < l.event_until_ts {
        cap = cap.min(l.event_max_leverage_x100);
    }
    cap
}

/// All pre-trade stages in spec order (the pipeline runs them separately, with reads between).
pub fn pre_trade(l: &Limits, i: &PreTrade) -> Result<(), GuardError> {
    pre_static(l, i)?;
    pre_mark(l, i)?;
    pre_loss(l, i)
}

/// Checks 3 (position notional cap) and 5 (leverage), on the position after the order.
pub fn post_trade(l: &Limits, position_value: i64, equity: i64, session_closed: bool, now: i64) -> Result<(), GuardError> {
    let pos = position_value.unsigned_abs();
    if pos > l.max_position_notional_usd {
        return Err(GuardError::OverNotional);
    }
    if pos == 0 {
        return Ok(());
    }
    // leverage_x100 = pos * 100 / equity must be <= max_leverage_x100
    if equity <= 0 || (pos as u128) * 100 > (equity as u128) * (effective_max_leverage_x100(l, session_closed, now) as u128) {
        return Err(GuardError::OverLeverage);
    }
    Ok(())
}

/// Why a cool-off started (event `CoolOffStarted.reason`).
pub const COOLOFF_LOSS_BUDGET: u8 = 0;
pub const COOLOFF_LIQUIDATABLE: u8 = 1;

/// Cool-off trigger, decided only from facts the program can verify on-chain right now: the
/// account is liquidatable, or equity is below the open loss window's budget. A liquidation that
/// already happened cannot be proven on-chain, so it is not a trigger (docs/09). Returns the new
/// `cooloff_until_ts` and the reason; `None` when the module is off or nothing warrants it.
pub fn cooloff_trigger(l: &Limits, equity: i64, liquidatable: bool, now: i64) -> Option<(i64, u8)> {
    if l.cooloff_after_liq_secs == 0 {
        return None;
    }
    let reason = if liquidatable {
        COOLOFF_LIQUIDATABLE
    } else if !window_expired(l, now) && (equity as i128) < (l.window_start_equity as i128) - (l.daily_loss_budget_quote as i128) {
        COOLOFF_LOSS_BUDGET
    } else {
        return None;
    };
    // Never shortens an active cool-off.
    Some((l.cooloff_until_ts.max(now.saturating_add(l.cooloff_after_liq_secs as i64)), reason))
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
