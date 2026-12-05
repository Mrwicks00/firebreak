//! `pause` (owner): kill switch, immediate. Cancels and reduce-only stay allowed.
//! Accounts: [owner (s), limits (w)]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::events::{self, Paused, TAG_PAUSED};
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [owner, limits_account] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    limits.paused = 1;
    save_limits(limits_account, &limits)?;
    let (now, _) = clock()?;
    events::emit(TAG_PAUSED, &Paused { trader: limits.trader_account, paused: true, ts: now });
    Ok(())
}
