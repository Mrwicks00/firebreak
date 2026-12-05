//! Check 1: is the signer an allowed, unexpired caller (or, where permitted, the owner)?

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;

use crate::errors::GuardError;
use crate::seeds::CALLER;
use crate::state::{self, Caller, Limits};
use crate::util::require_signer;

pub struct Authorized {
    pub caller_key: [u8; 32],
    /// 0 = no sub-cap.
    pub caller_max_notional: u64,
    /// The signer is the account owner (not a registered caller).
    pub is_owner: bool,
    /// `ROLE_*` of the registered caller; `ROLE_OWNER` for the owner.
    pub role: u8,
}

/// `Err(GuardError::CallerNotAllowed)` is reported as a refusal event by the caller; a missing
/// signature is a malformed transaction and returns a plain program error.
pub fn authorize(
    signer: &AccountInfo,
    caller_pda: &AccountInfo,
    limits: &Limits,
    now: i64,
    allow_owner: bool,
) -> Result<Result<Authorized, GuardError>, ProgramError> {
    require_signer(signer)?;
    let key = *signer.key();
    if allow_owner && key == limits.owner {
        return Ok(Ok(Authorized { caller_key: key, caller_max_notional: 0, is_owner: true, role: state::ROLE_OWNER }));
    }
    let (expected, _) = find_program_address(&[CALLER, &limits.trader_account, &key], &crate::ID);
    if &expected != caller_pda.key() || caller_pda.owner() != &crate::ID || caller_pda.data_len() < Caller::LEN {
        return Ok(Err(GuardError::CallerNotAllowed));
    }
    let caller: Caller = {
        let d = caller_pda.try_borrow_data()?;
        state::load(&d, Caller::LEN)?
    };
    if caller.key != key || (caller.expires_ts != 0 && now >= caller.expires_ts) {
        return Ok(Err(GuardError::CallerNotAllowed));
    }
    Ok(Ok(Authorized { caller_key: key, caller_max_notional: caller.max_notional_usd, is_owner: false, role: caller.role }))
}
