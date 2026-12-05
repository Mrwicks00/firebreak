//! `cancel_pending` (owner): drop the queued loosening. Accounts: [owner (s), limits (w)]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::events::{self, LimitsChanged, TAG_LIMITS_CHANGED};
use crate::state::PendingChange;
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [owner, limits_account] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    limits.pending = PendingChange::default();
    save_limits(limits_account, &limits)?;
    let (now, _) = clock()?;
    events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
    Ok(())
}
