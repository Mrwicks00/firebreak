//! Pyth cross-check (docs/09 D): while Phoenix has a stock market's session closed, the Phoenix mark
//! may not drift from Pyth's `Equity.US.<TICKER>/USD` price by more than the owner's limit.
//!
//! Pyth on Solana is pull-based: the price account the caller passes must be a `PriceUpdateV2`
//! owned by the Pyth receiver program (which only writes updates it verified), carry the feed id
//! the owner configured for that market, be fully verified, fresh, and tight enough in confidence.
//! The sponsored push account for NVDA was last updated months ago (docs/13), so callers post a
//! fresh update in the same transaction. Every failure to read a usable price is 6017 (fail
//! closed); a usable price that disagrees with the mark is 6016.

use crate::errors::GuardError;
use crate::state::PythRules;

/// Pyth receiver program (owner of `PriceUpdateV2` accounts). An oracle program id, not a signer.
pub const PYTH_RECEIVER: [u8; 32] = pinocchio_pubkey::pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");
const PRICE_UPDATE_V2: [u8; 8] = [0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];
/// A publish time this far ahead of the clock is not trusted.
const MAX_FUTURE_SECS: i64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PythPrice {
    pub feed_id: [u8; 32],
    pub price: i64,
    pub conf: u64,
    pub exponent: i32,
    pub publish_time: i64,
}

/// Decode a fully verified `PriceUpdateV2`: discriminator, write authority, verification level
/// (Partial = 2 bytes, Full = 1), then the price message.
pub fn parse_price_update_v2(d: &[u8]) -> Option<PythPrice> {
    if d.len() < 8 + 32 + 1 || d[..8] != PRICE_UPDATE_V2 {
        return None;
    }
    if d[40] != 1 {
        return None; // Partial verification is not enough
    }
    let o = 41;
    if d.len() < o + 32 + 8 + 8 + 4 + 8 {
        return None;
    }
    let i64_at = |at: usize| i64::from_le_bytes(d[at..at + 8].try_into().unwrap());
    let mut feed_id = [0u8; 32];
    feed_id.copy_from_slice(&d[o..o + 32]);
    Some(PythPrice {
        feed_id,
        price: i64_at(o + 32),
        conf: u64::from_le_bytes(d[o + 40..o + 48].try_into().unwrap()),
        exponent: i32::from_le_bytes(d[o + 48..o + 52].try_into().unwrap()),
        publish_time: i64_at(o + 52),
    })
}

/// A price in micro-USD (1e-6 USD), or `None` on overflow / a non-positive price.
pub fn to_micro_usd(price: i64, exponent: i32) -> Option<u128> {
    if price <= 0 {
        return None;
    }
    let shift = exponent.checked_add(6)?;
    let p = price as u128;
    if shift >= 0 {
        p.checked_mul(10u128.checked_pow(shift as u32)?)
    } else {
        Some(p / 10u128.checked_pow((-shift) as u32)?)
    }
}

/// Phoenix mark in micro-USD: ticks x tick size (quote lots per base lot per tick) x 10^base_lots_decimals.
pub fn phoenix_micro_usd(mark_ticks: u64, tick_size: u64, base_lots_decimals: i8) -> Option<u128> {
    let p = (mark_ticks as u128).checked_mul(tick_size as u128)?;
    if base_lots_decimals >= 0 {
        p.checked_mul(10u128.checked_pow(base_lots_decimals as u32)?)
    } else {
        Some(p / 10u128.checked_pow((-base_lots_decimals) as u32)?)
    }
}

/// The cross-check itself. `feed` is the feed id the owner configured for this market.
pub fn check(rules: &PythRules, feed: &[u8; 32], pyth: &PythPrice, phoenix_micro_usd: u128, now: i64) -> Result<(), GuardError> {
    if &pyth.feed_id != feed {
        return Err(GuardError::PythUnavailable);
    }
    if pyth.publish_time > now.saturating_add(MAX_FUTURE_SECS) || now.saturating_sub(pyth.publish_time) > rules.max_age_secs as i64 {
        return Err(GuardError::PythUnavailable);
    }
    let reference = to_micro_usd(pyth.price, pyth.exponent).filter(|p| *p > 0).ok_or(GuardError::PythUnavailable)?;
    // confidence interval too wide relative to the price: the reference is not trustworthy
    let conf = to_micro_usd(i64::try_from(pyth.conf).map_err(|_| GuardError::PythUnavailable)?.max(1), pyth.exponent).unwrap_or(u128::MAX);
    // cross-multiplied so the limits are exact (no flooring in the caller's favour)
    if pyth.conf > 0 && conf.saturating_mul(10_000) > (rules.max_conf_bps as u128).saturating_mul(reference) {
        return Err(GuardError::PythUnavailable);
    }
    let diff = if phoenix_micro_usd > reference { phoenix_micro_usd - reference } else { reference - phoenix_micro_usd };
    if diff.saturating_mul(10_000) > (rules.max_drift_bps as u128).saturating_mul(reference) {
        return Err(GuardError::PythDrift);
    }
    Ok(())
}
