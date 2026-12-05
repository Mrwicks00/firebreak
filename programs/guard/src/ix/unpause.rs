//! `unpause` (owner): unpausing is a loosening, so it is queued with the delay (applied by
//! `apply_pending`). Accounts: [owner (s), limits (w)]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::pending::UNPAUSE;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [owner, limits] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    super::queue_loosen::queue(limits, owner, UNPAUSE, [0; 64])
}
