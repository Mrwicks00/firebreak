//! The venue boundary (docs/09 C). Everything the guard's checks need to know about a perps venue
//! is expressed in these venue-neutral types, so the limits, cool-off, event-risk and Pyth logic never
//! see a Phoenix (or any other venue's) struct. A venue implements `Venue` for its account context;
//! Phoenix is the only implementation. Placing orders stays venue-specific: `order::run_guarded` takes
//! the CPI as a closure, and the escape module has its own per-venue withdraw.
//!
//! Units: prices in the venue's ticks, values and equity in quote lots (a venue whose native units
//! differ must convert before returning). Every method fails closed: an error is a refusal, never a
//! default.

use pinocchio::program_error::ProgramError;

/// Static facts about the market the order targets.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MarketInfo {
    pub asset_id: u64,
    /// Quote lots per tick per base lot (the unit `price_band` / notional maths use).
    pub tick_size: u64,
    /// Decimals of one base lot, for converting ticks to USD.
    pub base_lots_decimals: i8,
}

/// The venue's mark price and when it was last updated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Mark {
    pub ticks: u64,
    pub last_updated_slot: u64,
}

/// Account-level margin facts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Margin {
    /// Collateral after unrealised PnL, in quote lots.
    pub equity: i64,
    pub liquidatable: bool,
}

/// Reads the guard needs. Implemented by a venue's account context.
pub trait Venue {
    fn market(&self) -> Result<MarketInfo, ProgramError>;
    /// True when the venue itself says the market's session is closed (weekend / after hours).
    fn session_closed(&self, asset_id: u64) -> Result<bool, ProgramError>;
    fn mark(&self) -> Result<Mark, ProgramError>;
    fn margin(&self) -> Result<Margin, ProgramError>;
    /// Signed position value in quote lots for one asset (0 when flat).
    fn position_value(&self, asset_id: u64) -> Result<i64, ProgramError>;
}
