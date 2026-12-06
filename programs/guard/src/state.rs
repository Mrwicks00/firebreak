//! Account state, as in docs/03 "State". All structs are fixed-size under borsh, so each
//! account's size is a constant (`LEN`), checked by a unit test against the real encoding.

use borsh::{BorshDeserialize, BorshSerialize};

use crate::events::Key;

pub const VERSION: u8 = 1;
pub const MAX_MARKETS: usize = 16;

/// `PendingChange.kind`
pub const CHANGE_NONE: u8 = 0;

/// Not a registrable role: marks the owner in `Authorized`.
pub const ROLE_OWNER: u8 = 255;
pub const WEEKEND_OFF: u8 = 0;
pub const WEEKEND_BLOCK: u8 = 1;
pub const WEEKEND_REDUCED: u8 = 2;

pub const ROLE_AGENT: u8 = 0;
pub const ROLE_OPERATOR: u8 = 1;
pub const ROLE_COPY_ENGINE: u8 = 2;
/// Escape keeper: may only cancel, reduce-only close, and `escape_withdraw` (never open risk).
pub const ROLE_KEEPER: u8 = 3;
/// Event signaler: may only start an event-risk window (tightens leverage for a bounded time).
pub const ROLE_EVENT: u8 = 4;
/// Floor for the home-wallet change delay, fixed at enable time.
pub const MIN_HOME_DELAY_SECS: u32 = 24 * 3600;

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct PendingChange {
    pub kind: u8,
    pub value: [u8; 64],
    pub ready_ts: i64,
}

impl Default for PendingChange {
    fn default() -> Self {
        Self { kind: CHANGE_NONE, value: [0; 64], ready_ts: 0 }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Limits {
    pub version: u8,
    pub owner: Key,
    pub trader_account: Key,
    /// Asset ids; 0 = empty slot. An empty list allows nothing.
    pub allowed_markets: [u64; MAX_MARKETS],
    pub max_base_lots_per_order: [u64; MAX_MARKETS],
    pub max_notional_usd: u64,
    pub max_position_notional_usd: u64,
    pub price_band_bps: u16,
    pub max_leverage_x100: u16,
    pub daily_loss_budget_quote: u64,
    pub loss_window_secs: u32,
    pub window_start_ts: i64,
    pub window_start_equity: i64,
    pub weekend_mode: u8,
    pub weekend_max_leverage_x100: u16,
    pub cooloff_after_liq_secs: u32,
    pub cooloff_until_ts: i64,
    pub pending: PendingChange,
    pub loosen_delay_secs: u32,
    pub paused: u8,
    pub total_allowed: u64,
    pub total_refused: u64,
    /// The Pyth cross-check is switched on (set and cleared only by `set_pyth` / `apply_pyth`).
    pub pyth_on: u8,
    /// Event-risk leverage cap while `event_until_ts` is in the future; 0 = module off (a rule).
    pub event_max_leverage_x100: u16,
    /// Longest window one event signal may open (a rule).
    pub event_window_cap_secs: u32,
    pub event_until_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Caller {
    pub key: Key,
    pub role: u8,
    pub max_notional_usd: u64,
    pub expires_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct CopyLink {
    pub follower_trader: Key,
    pub leader_trader: Key,
    pub size_ratio_bps: u16,
    pub max_loss_quote: u64,
    pub start_equity: i64,
    pub active: u8,
    /// Leader's operator registration key the follower agreed to pay; all zero = no leader fee.
    pub leader_operator: Key,
    /// The operator's fee (bps) at follow time; registrations are immutable, so it never moves.
    pub fee_bps: u16,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Operator {
    pub authority: Key,
    pub builder_code: Key,
    pub fee_bps: u16,
    pub name: [u8; 32],
}

/// `["exit", owner]`. Holds the one pre-registered destination for escape withdrawals.
#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Exit {
    pub owner: Key,
    pub trader_account: Key,
    /// Wallet that owns the token account every escape withdrawal is forwarded to.
    pub home: Key,
    pub pending_home: Key,
    /// 0 = nothing queued.
    pub pending_ready_ts: i64,
    pub home_delay_secs: u32,
    pub bump: u8,
}
impl Exit {
    pub const LEN: usize = 32 * 4 + 8 + 4 + 1;
}

pub const MAX_PYTH_FEEDS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, BorshSerialize, BorshDeserialize)]
pub struct PythFeed {
    pub asset_id: u64,
    /// All zero = empty slot.
    pub feed_id: [u8; 32],
}

/// The knobs of the Pyth cross-check. `max_drift_bps == 0` means the cross-check is off.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, BorshSerialize, BorshDeserialize)]
pub struct PythRules {
    pub max_drift_bps: u16,
    pub max_age_secs: u32,
    /// Largest accepted confidence interval, in bps of the Pyth price.
    pub max_conf_bps: u16,
    pub feeds: [PythFeed; MAX_PYTH_FEEDS],
}

/// `["pyth", trader_account]`: the rules in force plus at most one queued loosening.
#[derive(Debug, Clone, PartialEq, Eq, Default, BorshSerialize, BorshDeserialize)]
pub struct PythConfig {
    pub trader_account: Key,
    pub rules: PythRules,
    pub pending: PythRules,
    /// 0 = nothing queued.
    pub pending_ready_ts: i64,
}
impl PythRules {
    pub const LEN: usize = 2 + 4 + 2 + 40 * MAX_PYTH_FEEDS;
    pub fn feed_for(&self, asset_id: u64) -> Option<&[u8; 32]> {
        self.feeds.iter().find(|f| f.asset_id == asset_id && f.feed_id != [0; 32]).map(|f| &f.feed_id)
    }
    /// `self` is at least as strict as `old`: not looser on drift, age or confidence, keeps every old feed.
    pub fn is_at_least_as_tight_as(&self, old: &PythRules) -> bool {
        if old.max_drift_bps == 0 {
            return true; // the check was off: turning it on, or leaving it off, never loosens
        }
        self.max_drift_bps != 0
            && self.max_drift_bps <= old.max_drift_bps
            && self.max_age_secs <= old.max_age_secs
            && self.max_conf_bps <= old.max_conf_bps
            && old.feeds.iter().filter(|f| f.feed_id != [0; 32]).all(|f| self.feed_for(f.asset_id) == Some(&f.feed_id))
    }
}
impl PythConfig {
    pub const LEN: usize = 32 + PythRules::LEN * 2 + 8;
}

impl Limits {
    pub const LEN: usize = 1 + 32 + 32 + 8 * 16 * 2 + 8 + 8 + 2 + 2 + 8 + 4 + 8 + 8 + 1 + 2 + 4 + 8
        + (1 + 64 + 8) + 4 + 1 + 8 + 8 + 1 + 2 + 4 + 8;
}
impl Caller {
    pub const LEN: usize = 32 + 1 + 8 + 8;
}
impl CopyLink {
    pub const LEN: usize = 32 + 32 + 2 + 8 + 8 + 1 + 32 + 2;
    /// A link created by `follow_isolated` carries a `CopyLinkExt` after the base fields. Links made by `follow`
    /// are `LEN` bytes and have none, so every older link stays readable exactly as before.
    pub const ISOLATED_LEN: usize = Self::LEN + CopyLinkExt::LEN;

    pub fn read_ext(data: &[u8]) -> Option<CopyLinkExt> {
        if data.len() < Self::ISOLATED_LEN {
            return None;
        }
        load(&data[Self::LEN..Self::ISOLATED_LEN], CopyLinkExt::LEN).ok()
    }
}

/// Isolated-box fields appended to a `CopyLink` (docs/14). The link is keyed by the PARENT trader account
/// (`["copy", parent, leader]`); the copy engine trades `child_trader`, which has its own Limits and guard PDA.
#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct CopyLinkExt {
    pub child_trader: Key,
    pub child_subaccount_index: u8,
    pub isolated: u8,
    /// Equity of the box when the link was opened (plus applied top-ups): what the owner put in.
    pub funded_quote: u64,
    /// A top-up queued by the owner that is still inside the loosen delay (0 = none).
    pub pending_top_up: u64,
    pub top_up_ready_ts: i64,
}
impl CopyLinkExt {
    pub const LEN: usize = 32 + 1 + 1 + 8 + 8 + 8;
}
impl Operator {
    pub const LEN: usize = 32 + 32 + 2 + 32;
}

/// Decode an account's data (`LEN` bytes, exact) into a state struct.
pub fn load<T: BorshDeserialize>(data: &[u8], len: usize) -> Result<T, pinocchio::program_error::ProgramError> {
    if data.len() < len {
        return Err(pinocchio::program_error::ProgramError::InvalidAccountData);
    }
    T::try_from_slice(&data[..len]).map_err(|_| pinocchio::program_error::ProgramError::InvalidAccountData)
}

/// Encode a state struct into an account's data buffer.
pub fn store<T: BorshSerialize>(value: &T, data: &mut [u8]) -> Result<(), pinocchio::program_error::ProgramError> {
    let bytes = borsh::to_vec(value).map_err(|_| pinocchio::program_error::ProgramError::InvalidAccountData)?;
    if data.len() < bytes.len() {
        return Err(pinocchio::program_error::ProgramError::AccountDataTooSmall);
    }
    data[..bytes.len()].copy_from_slice(&bytes);
    Ok(())
}
