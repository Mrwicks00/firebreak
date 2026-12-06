//! Isolated subaccounts (docs/14): read-only helpers for Phoenix child trader accounts.
//!
//! Phoenix facts these rely on (all observed in `tests/probe_isolated.rs`, docs/10):
//! - a child is `["trader", authority, pda_index, subaccount_index >= 1]`, index 0 is the cross-margin parent;
//! - `sync_parent_to_child` copies the parent's position authority, so a box is re-delegated to its own guard PDA;
//! - `max_positions = 1` is enforced by Phoenix (a second market is refused with `TraderAccountMapFull`).
//!
//! The guard NEVER moves collateral between Phoenix accounts. Phoenix would accept a transfer signed by the
//! parent's position authority (which is the guard PDA), so this crate must not contain a `TransferCollateral`
//! CPI at all; `tests/isolated_static.rs` pins that.

use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::PHOENIX_PROGRAM_ID;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};

pub struct TraderFacts {
    pub authority: [u8; 32],
    pub position_authority: [u8; 32],
    pub pda_index: u8,
    pub subaccount_index: u8,
    pub max_positions: u32,
}

/// Header facts of a Phoenix trader account (must be owned by Phoenix).
pub fn read_trader(acct: &AccountInfo) -> Result<TraderFacts, ProgramError> {
    if acct.owner() != &PHOENIX_PROGRAM_ID.to_bytes() {
        return Err(ProgramError::IllegalOwner);
    }
    let d = acct.try_borrow_data()?;
    let h = TraderHeader::try_from_account_bytes(&d).map_err(|_| ProgramError::InvalidAccountData)?;
    Ok(TraderFacts {
        authority: *h.authority(),
        position_authority: *h.position_authority(),
        pda_index: h.trader_pda_index(),
        subaccount_index: h.trader_subaccount_index(),
        max_positions: h.max_positions(),
    })
}

/// The cross-margin parent (`subaccount_index` 0) of a wallet's trader account at `pda_index`.
pub fn phoenix_parent(authority: &[u8; 32], pda_index: u8) -> Pubkey {
    find_program_address(&[b"trader", authority, &[pda_index], &[0u8]], &PHOENIX_PROGRAM_ID.to_bytes()).0
}
