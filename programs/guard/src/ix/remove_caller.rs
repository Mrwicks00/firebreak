//! `remove_caller` (owner): close a caller account; rent returns to the owner.
//! Accounts: [owner (s,w), limits, caller_pda (w)]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::seeds::CALLER;
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub caller: [u8; 32],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [owner, limits_account, caller_pda] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    let limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    verify_pda(caller_pda, &[CALLER, &limits.trader_account, &p.caller])?;
    require_program_owned(caller_pda)?;
    close_to(caller_pda, owner)
}
