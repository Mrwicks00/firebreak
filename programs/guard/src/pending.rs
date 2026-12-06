//! Queued loosenings. One pending change at a time; `value` holds the new value (LE).

use crate::rules::Rules;
use crate::state::MAX_MARKETS;

pub const SET_MARKET: u8 = 1; // value: asset_id u64 | max_base_lots u64
pub const MAX_NOTIONAL: u8 = 2; // u64
pub const MAX_POSITION_NOTIONAL: u8 = 3; // u64
pub const PRICE_BAND: u8 = 4; // u16
pub const MAX_LEVERAGE: u8 = 5; // u16
pub const LOSS_BUDGET: u8 = 6; // u64
pub const LOSS_WINDOW: u8 = 7; // u32
pub const WEEKEND_MODE: u8 = 8; // u8
pub const WEEKEND_MAX_LEV: u8 = 9; // u16
pub const COOLOFF: u8 = 10; // u32
pub const LOOSEN_DELAY: u8 = 11; // u32
pub const UNPAUSE: u8 = 12; // no value
pub const EVENT_MAX_LEV: u8 = 13; // u16
pub const EVENT_WINDOW: u8 = 14; // u32

fn u64_at(v: &[u8; 64], o: usize) -> u64 {
    u64::from_le_bytes(v[o..o + 8].try_into().unwrap())
}
fn u32_at(v: &[u8; 64]) -> u32 {
    u32::from_le_bytes(v[0..4].try_into().unwrap())
}
fn u16_at(v: &[u8; 64]) -> u16 {
    u16::from_le_bytes(v[0..2].try_into().unwrap())
}

/// `rules` with the queued change applied. `Err` for an unknown kind or invalid result.
/// UNPAUSE changes no rule, so it returns the rules unchanged.
pub fn with_change(rules: &Rules, kind: u8, v: &[u8; 64]) -> Result<Rules, &'static str> {
    let mut r = rules.clone();
    match kind {
        SET_MARKET => {
            let (asset, cap) = (u64_at(v, 0), u64_at(v, 8));
            if cap == 0 {
                return Err("market cap must be > 0 (use tighten_limits to remove a market)");
            }
            let slot = (0..MAX_MARKETS)
                .find(|&i| r.max_base_lots_per_order[i] > 0 && r.allowed_markets[i] == asset)
                .or_else(|| (0..MAX_MARKETS).find(|&i| r.max_base_lots_per_order[i] == 0))
                .ok_or("no free market slot")?;
            r.allowed_markets[slot] = asset;
            r.max_base_lots_per_order[slot] = cap;
        }
        MAX_NOTIONAL => r.max_notional_usd = u64_at(v, 0),
        MAX_POSITION_NOTIONAL => r.max_position_notional_usd = u64_at(v, 0),
        PRICE_BAND => r.price_band_bps = u16_at(v),
        MAX_LEVERAGE => r.max_leverage_x100 = u16_at(v),
        LOSS_BUDGET => r.daily_loss_budget_quote = u64_at(v, 0),
        LOSS_WINDOW => r.loss_window_secs = u32_at(v),
        WEEKEND_MODE => r.weekend_mode = v[0],
        WEEKEND_MAX_LEV => r.weekend_max_leverage_x100 = u16_at(v),
        COOLOFF => r.cooloff_after_liq_secs = u32_at(v),
        LOOSEN_DELAY => r.loosen_delay_secs = u32_at(v),
        EVENT_MAX_LEV => r.event_max_leverage_x100 = u16_at(v),
        EVENT_WINDOW => r.event_window_cap_secs = u32_at(v),
        UNPAUSE => {}
        _ => return Err("unknown change kind"),
    }
    r.validate()?;
    Ok(r)
}

/// Does the change loosen `rules`? (UNPAUSE is a loosening only while paused; checked by caller.)
pub fn loosens(rules: &Rules, kind: u8, v: &[u8; 64]) -> Result<bool, &'static str> {
    if kind == UNPAUSE {
        return Ok(true);
    }
    let next = with_change(rules, kind, v)?;
    Ok(!next.is_at_least_as_tight_as(rules))
}
