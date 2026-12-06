//! `unfollow_isolated` (owner, docs/14): close an isolated copy link, rent back to the owner. A closed link makes
//! every copy-engine order refuse (7002). The wallet closes the box's position (reduce-only) and sweeps the box back
//! to the parent with Phoenix's own `transfer_collateral_child_to_parent` (wallet-only); the guard moves no money.
//! Accounts: [owner (s,w), child_limits, copy_link (w)].

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{msg, pubkey::find_program_address};

use crate::events::{self, TAG_UNFOLLOWED, Unfollowed};
use crate::seeds::COPY;
use crate::state::{self, CopyLink};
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
    require_signer(owner)?;
    require_writable(owner)?;
    let limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    require_program_owned(link_pda)?;
    let (link, ext) = {
        let d = link_pda.try_borrow_data()?;
        let link: CopyLink = state::load(&d, CopyLink::LEN)?;
        (link, CopyLink::read_ext(&d).ok_or(ProgramError::InvalidAccountData)?)
    };
    let (expected, _) = find_program_address(&[COPY, &link.follower_trader, &p.leader_trader], &crate::ID);
    if &expected != link_pda.key() || ext.isolated != 1 || ext.child_trader != limits.trader_account {
        msg!("guard: not this box's copy link");
        return Err(ProgramError::InvalidAccountData);
    }
    close_to(link_pda, owner)?;
    let (now, _) = clock()?;
    events::emit(TAG_UNFOLLOWED, &Unfollowed { follower_trader: link.follower_trader, leader_trader: p.leader_trader, ts: now });
    Ok(())
}
