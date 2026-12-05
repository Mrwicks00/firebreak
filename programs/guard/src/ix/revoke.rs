//! `revoke` (owner): pause, clear any pending change, and close every caller account passed in.
//! The owner then re-delegates the Phoenix position authority to themselves directly on Phoenix
//! (only the trader wallet can; the guard never can).
//! Accounts: [owner (s,w), limits (w), caller_pda (w)...]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;

use crate::events::{self, Revoked, TAG_REVOKED};
use crate::seeds::CALLER;
use crate::state::{self, Caller, PendingChange};
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [owner, limits_account, callers @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    require_writable(owner)?;
    for c in callers {
        require_program_owned(c)?;
        let key = {
            let d = c.try_borrow_data()?;
            let caller: Caller = state::load(&d, Caller::LEN)?;
            caller.key
        };
        let (expected, _) = find_program_address(&[CALLER, &limits.trader_account, &key], &crate::ID);
        if &expected != c.key() {
            return Err(ProgramError::InvalidSeeds);
        }
        close_to(c, owner)?;
    }
    limits.paused = 1;
    limits.pending = PendingChange::default();
    save_limits(limits_account, &limits)?;
    let (now, _) = clock()?;
    events::emit(TAG_REVOKED, &Revoked { trader: limits.trader_account, ts: now });
    Ok(())
}
