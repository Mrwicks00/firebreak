//! The owner's rule set and the "is this tighter?" comparison. Pure logic, no accounts.
//!
//! Tightening (less risk) applies immediately; loosening (more risk) goes through the delay.

use borsh::{BorshDeserialize, BorshSerialize};

use crate::state::{Limits, MAX_MARKETS, WEEKEND_BLOCK, WEEKEND_OFF, WEEKEND_REDUCED};

pub const MIN_LOOSEN_DELAY_SECS: u32 = 3_600;
/// Follower accounts must keep at least this loosen delay while following (72h).
pub const DEFAULT_FOLLOWER_LOOSEN_DELAY_SECS: u32 = 259_200;
pub const DEFAULT_LOOSEN_DELAY_SECS: u32 = 86_400;
pub const MIN_LOSS_WINDOW_SECS: u32 = 60;
pub const MAX_BAND_BPS: u16 = 10_000;

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Rules {
    pub allowed_markets: [u64; MAX_MARKETS],
    /// Slot i is occupied iff this is > 0.
    pub max_base_lots_per_order: [u64; MAX_MARKETS],
    pub max_notional_usd: u64,
    pub max_position_notional_usd: u64,
    pub price_band_bps: u16,
    pub max_leverage_x100: u16,
    pub daily_loss_budget_quote: u64,
    pub loss_window_secs: u32,
    pub weekend_mode: u8,
    pub weekend_max_leverage_x100: u16,
    pub cooloff_after_liq_secs: u32,
    pub loosen_delay_secs: u32,
    /// Leverage cap while an event window is open (docs/09 A); 0 = module off.
    pub event_max_leverage_x100: u16,
    /// Longest window a single signal may open.
    pub event_window_cap_secs: u32,
}

pub const MIN_EVENT_WINDOW_SECS: u32 = 60;
pub const MAX_EVENT_WINDOW_SECS: u32 = 7 * 86_400;

impl Rules {
    /// Per-order lot cap for `asset_id`, or `None` when the market is not allowed.
    pub fn market_cap(&self, asset_id: u64) -> Option<u64> {
        (0..MAX_MARKETS)
            .find(|&i| self.max_base_lots_per_order[i] > 0 && self.allowed_markets[i] == asset_id)
            .map(|i| self.max_base_lots_per_order[i])
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        for i in 0..MAX_MARKETS {
            if self.max_base_lots_per_order[i] == 0 {
                if self.allowed_markets[i] != 0 {
                    return Err("empty market slot must have asset id 0");
                }
                continue;
            }
            for j in (i + 1)..MAX_MARKETS {
                if self.max_base_lots_per_order[j] > 0 && self.allowed_markets[j] == self.allowed_markets[i] {
                    return Err("duplicate market");
                }
            }
        }
        if self.max_notional_usd == 0 || self.max_position_notional_usd == 0 {
            return Err("notional caps must be > 0");
        }
        if self.price_band_bps == 0 || self.price_band_bps > MAX_BAND_BPS {
            return Err("price band must be 1..=10000 bps");
        }
        if self.max_leverage_x100 == 0 || self.weekend_max_leverage_x100 == 0 {
            return Err("leverage caps must be > 0");
        }
        if self.daily_loss_budget_quote == 0 {
            return Err("loss budget must be > 0");
        }
        if self.loss_window_secs < MIN_LOSS_WINDOW_SECS {
            return Err("loss window too short");
        }
        if !matches!(self.weekend_mode, WEEKEND_OFF | WEEKEND_BLOCK | WEEKEND_REDUCED) {
            return Err("bad weekend mode");
        }
        if self.loosen_delay_secs < MIN_LOOSEN_DELAY_SECS {
            return Err("loosen delay too short");
        }
        if self.event_max_leverage_x100 != 0 && !(MIN_EVENT_WINDOW_SECS..=MAX_EVENT_WINDOW_SECS).contains(&self.event_window_cap_secs) {
            return Err("event window cap must be 60s..=7d when event risk is on");
        }
        Ok(())
    }

    /// True iff `self` is at least as restrictive as `old` in every field.
    pub fn is_at_least_as_tight_as(&self, old: &Rules) -> bool {
        // Every market allowed now must already have been allowed, with a cap no higher.
        for i in 0..MAX_MARKETS {
            if self.max_base_lots_per_order[i] == 0 {
                continue;
            }
            match old.market_cap(self.allowed_markets[i]) {
                Some(old_cap) if self.max_base_lots_per_order[i] <= old_cap => {}
                _ => return false,
            }
        }
        self.max_notional_usd <= old.max_notional_usd
            && self.max_position_notional_usd <= old.max_position_notional_usd
            && self.price_band_bps <= old.price_band_bps
            && self.max_leverage_x100 <= old.max_leverage_x100
            && self.daily_loss_budget_quote <= old.daily_loss_budget_quote
            // A longer window with the same budget is stricter.
            && self.loss_window_secs >= old.loss_window_secs
            && weekend_rank(self.weekend_mode) >= weekend_rank(old.weekend_mode)
            && self.weekend_max_leverage_x100 <= old.weekend_max_leverage_x100
            && self.cooloff_after_liq_secs >= old.cooloff_after_liq_secs
            && self.loosen_delay_secs >= old.loosen_delay_secs
            && event_tighter(self, old)
    }
}

/// Event-risk rules: off -> on is stricter; once on, a lower leverage cap and a longer window cap are stricter.
fn event_tighter(new: &Rules, old: &Rules) -> bool {
    old.event_max_leverage_x100 == 0
        || (new.event_max_leverage_x100 != 0
            && new.event_max_leverage_x100 <= old.event_max_leverage_x100
            && new.event_window_cap_secs >= old.event_window_cap_secs)
}

/// Strictness of a weekend mode: off < reduced caps (2) < block (1).
pub const fn weekend_rank(mode: u8) -> u8 {
    match mode {
        WEEKEND_OFF => 0,
        WEEKEND_REDUCED => 1,
        _ => 2,
    }
}

impl Limits {
    pub fn rules(&self) -> Rules {
        Rules {
            allowed_markets: self.allowed_markets,
            max_base_lots_per_order: self.max_base_lots_per_order,
            max_notional_usd: self.max_notional_usd,
            max_position_notional_usd: self.max_position_notional_usd,
            price_band_bps: self.price_band_bps,
            max_leverage_x100: self.max_leverage_x100,
            daily_loss_budget_quote: self.daily_loss_budget_quote,
            loss_window_secs: self.loss_window_secs,
            weekend_mode: self.weekend_mode,
            weekend_max_leverage_x100: self.weekend_max_leverage_x100,
            cooloff_after_liq_secs: self.cooloff_after_liq_secs,
            loosen_delay_secs: self.loosen_delay_secs,
            event_max_leverage_x100: self.event_max_leverage_x100,
            event_window_cap_secs: self.event_window_cap_secs,
        }
    }

    pub fn set_rules(&mut self, r: &Rules) {
        self.allowed_markets = r.allowed_markets;
        self.max_base_lots_per_order = r.max_base_lots_per_order;
        self.max_notional_usd = r.max_notional_usd;
        self.max_position_notional_usd = r.max_position_notional_usd;
        self.price_band_bps = r.price_band_bps;
        self.max_leverage_x100 = r.max_leverage_x100;
        self.daily_loss_budget_quote = r.daily_loss_budget_quote;
        self.loss_window_secs = r.loss_window_secs;
        self.weekend_mode = r.weekend_mode;
        self.weekend_max_leverage_x100 = r.weekend_max_leverage_x100;
        self.cooloff_after_liq_secs = r.cooloff_after_liq_secs;
        self.loosen_delay_secs = r.loosen_delay_secs;
        self.event_max_leverage_x100 = r.event_max_leverage_x100;
        self.event_window_cap_secs = r.event_window_cap_secs;
    }

    /// Fresh limits from validated rules. The loss window starts unset.
    pub fn new(owner: [u8; 32], trader_account: [u8; 32], rules: &Rules) -> Self {
        let mut l = Limits {
            version: crate::state::VERSION,
            owner,
            trader_account,
            allowed_markets: [0; MAX_MARKETS],
            max_base_lots_per_order: [0; MAX_MARKETS],
            max_notional_usd: 0,
            max_position_notional_usd: 0,
            price_band_bps: 0,
            max_leverage_x100: 0,
            daily_loss_budget_quote: 0,
            loss_window_secs: 0,
            window_start_ts: 0,
            window_start_equity: 0,
            weekend_mode: 0,
            weekend_max_leverage_x100: 0,
            cooloff_after_liq_secs: 0,
            cooloff_until_ts: 0,
            pending: Default::default(),
            loosen_delay_secs: 0,
            paused: 0,
            total_allowed: 0,
            total_refused: 0,
            pyth_on: 0,
            event_max_leverage_x100: 0,
            event_window_cap_secs: 0,
            event_until_ts: 0,
        };
        l.set_rules(rules);
        l
    }
}
