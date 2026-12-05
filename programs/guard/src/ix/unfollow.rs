//! `unfollow` (follower owner): close the copy link; rent returns to the owner. A closed link
//! makes every copy-engine order for it refuse with 7002. Reduce-only and cancels are
//! unaffected. Accounts: [owner (s,w), limits, copy_link (w)]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::events::{self, TAG_UNFOLLOWED, Unfollowed};
use crate::seeds::COPY;
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub leader_trader: [u8; 32],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [owner, limits_account, link_pda] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    let limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    verify_pda(link_pda, &[COPY, &limits.trader_account, &p.leader_trader])?;
    require_program_owned(link_pda)?;
    close_to(link_pda, owner)?;
    let (now, _) = clock()?;
    events::emit(
        TAG_UNFOLLOWED,
        &Unfollowed { follower_trader: limits.trader_account, leader_trader: p.leader_trader, ts: now },
    );
    Ok(())
}
