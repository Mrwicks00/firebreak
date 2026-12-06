//! Events, logged with `sol_log_data` as `[tag, borsh(body)]` and decoded by the indexer.
//! One-byte tags keep logging cheap. Tags are append-only.

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::log::sol_log_data;

pub type Key = [u8; 32];

pub const TAG_ORDER_ALLOWED: u8 = 1;
pub const TAG_ORDER_REFUSED: u8 = 2;
pub const TAG_LIMITS_CHANGED: u8 = 3;
pub const TAG_LOOSEN_QUEUED: u8 = 4;
pub const TAG_FOLLOWED: u8 = 5;
pub const TAG_UNFOLLOWED: u8 = 6;
pub const TAG_PAUSED: u8 = 7;
pub const TAG_REVOKED: u8 = 8;
pub const TAG_EQUITY_SNAPSHOT: u8 = 9;
pub const TAG_OPERATOR_REGISTERED: u8 = 10;
pub const TAG_ESCAPE_ENABLED: u8 = 11;
pub const TAG_ESCAPE_EXIT: u8 = 12;
pub const TAG_ESCAPE_REFUSED: u8 = 13;
pub const TAG_HOME_CHANGE: u8 = 14;
pub const TAG_COOLOFF_STARTED: u8 = 15;
pub const TAG_EVENT_RISK_SET: u8 = 16;
pub const TAG_ISOLATED_OPENED: u8 = 17;
pub const TAG_TOP_UP_QUEUED: u8 = 18;
pub const TAG_TOP_UP_APPLIED: u8 = 19;

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct OrderAllowed {
    pub trader: Key,
    pub caller: Key,
    pub market: u64,
    pub side: u8,
    pub base_lots: u64,
    pub price: u64,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct OrderRefused {
    pub trader: Key,
    pub caller: Key,
    pub market: u64,
    /// A `GuardError` code.
    pub code: u32,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct LimitsChanged {
    pub trader: Key,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct LoosenQueued {
    pub trader: Key,
    pub kind: u8,
    pub ready_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Followed {
    pub follower_trader: Key,
    pub leader_trader: Key,
    pub size_ratio_bps: u16,
    pub max_loss_quote: u64,
    pub start_equity: i64,
    pub leader_operator: Key,
    pub fee_bps: u16,
    pub ts: i64,
}

/// A copy opened in its own isolated Phoenix subaccount (docs/14). `Followed` is emitted too, keyed by the parent.
#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct IsolatedOpened {
    pub parent_trader: Key,
    pub child_trader: Key,
    pub leader_trader: Key,
    pub child_subaccount_index: u8,
    pub funded_quote: u64,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct TopUpQueued {
    pub child_trader: Key,
    pub leader_trader: Key,
    pub amount: u64,
    pub ready_ts: i64,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct TopUpApplied {
    pub child_trader: Key,
    pub leader_trader: Key,
    pub amount: u64,
    pub funded_quote: u64,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Unfollowed {
    pub follower_trader: Key,
    pub leader_trader: Key,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Paused {
    pub trader: Key,
    pub paused: bool,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct Revoked {
    pub trader: Key,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct EquitySnapshot {
    pub trader: Key,
    pub equity: i64,
    pub window_start_ts: i64,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct OperatorRegistered {
    pub operator: Key,
    pub builder_code: Key,
    pub fee_bps: u16,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct EscapeEnabled {
    pub trader: Key,
    pub owner: Key,
    pub home: Key,
    pub home_delay_secs: u32,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct EscapeExit {
    pub trader: Key,
    pub signer: Key,
    pub amount: u64,
    pub home_token: Key,
    /// The keeper path also pauses the guard.
    pub by_keeper: bool,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct EscapeRefused {
    pub trader: Key,
    pub signer: Key,
    pub code: u32,
    pub ts: i64,
}

/// `kind`: 0 queued, 1 applied, 2 cancelled.
#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct HomeChange {
    pub trader: Key,
    pub kind: u8,
    pub home: Key,
    pub ready_ts: i64,
    pub ts: i64,
}

/// `reason`: 0 loss budget breached, 1 account liquidatable.
#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct CoolOffStarted {
    pub trader: Key,
    pub until_ts: i64,
    pub reason: u8,
    pub ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, BorshSerialize, BorshDeserialize)]
pub struct EventRiskSet {
    pub trader: Key,
    pub signer: Key,
    pub until_ts: i64,
    pub ts: i64,
}

/// Encode as `[tag] ++ borsh(body)` (pure; unit-testable off-chain).
pub fn encode<T: BorshSerialize>(tag: u8, body: &T) -> Vec<u8> {
    let mut out = vec![tag];
    body.serialize(&mut out).expect("borsh into Vec cannot fail");
    out
}

pub fn emit<T: BorshSerialize>(tag: u8, body: &T) {
    sol_log_data(&[&encode(tag, body)]);
}
