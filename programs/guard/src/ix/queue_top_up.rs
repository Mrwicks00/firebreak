//! `queue_top_up` (owner, docs/14): record that the owner added `amount` to an isolated box. Adding money raises the
//! most the copy can lose, so it is a LOOSENING: the copy engine may not trade the box until the follower's loosen
//! delay has passed (7004), then anyone applies it (`apply_top_up`). The wallet moves the money itself with Phoenix's
//! `transfer_collateral` in the same transaction; the guard never moves collateral. Several top-ups add up and
//! restart the wait. Accounts: [owner (s), child_limits, copy_link (w)].

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{msg, pubkey::find_program_address};

use crate::events::{self, TAG_TOP_UP_QUEUED, TopUpQueued};
use crate::seeds::COPY;
use crate::state::{self, CopyLink};
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub leader_trader: [u8; 32],
    pub amount: u64,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [owner, limits_account, link_pda] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    require_signer(owner)?;
    let limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    if p.amount == 0 {
        msg!("guard: top-up must be above zero");
        return Err(ProgramError::InvalidArgument);
    }
    require_program_owned(link_pda)?;
    let (link, mut ext) = {
        let d = link_pda.try_borrow_data()?;
        let link: CopyLink = state::load(&d, CopyLink::LEN)?;
        (link, CopyLink::read_ext(&d).ok_or(ProgramError::InvalidAccountData)?)
    };
    let (expected, _) = find_program_address(&[COPY, &link.follower_trader, &p.leader_trader], &crate::ID);
    if &expected != link_pda.key() || ext.isolated != 1 || ext.child_trader != limits.trader_account || link.active == 0 {
        msg!("guard: not this box's copy link");
        return Err(ProgramError::InvalidAccountData);
    }
    let (now, _) = clock()?;
    ext.pending_top_up = ext.pending_top_up.checked_add(p.amount).ok_or(ProgramError::ArithmeticOverflow)?;
    ext.top_up_ready_ts = now + limits.loosen_delay_secs as i64;
    {
        let mut d = link_pda.try_borrow_mut_data()?;
        state::store(&ext, &mut d[CopyLink::LEN..])?;
    }
    events::emit(
        TAG_TOP_UP_QUEUED,
        &TopUpQueued { child_trader: ext.child_trader, leader_trader: p.leader_trader, amount: ext.pending_top_up, ready_ts: ext.top_up_ready_ts, ts: now },
    );
    Ok(())
}
