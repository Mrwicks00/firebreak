//! `apply_top_up` (anyone, docs/14): once the loosen delay has passed, the queued top-up becomes part of the box:
//! `funded_quote`, the link's max loss and its start equity all rise by the amount (so losses already taken still
//! count against the bigger limit). Before the delay: 6011. Accounts: [copy_link (w)].

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{msg, pubkey::find_program_address};

use crate::errors::GuardError;
use crate::events::{self, TAG_TOP_UP_APPLIED, TopUpApplied};
use crate::seeds::COPY;
use crate::state::{self, CopyLink};
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub leader_trader: [u8; 32],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [link_pda] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    require_program_owned(link_pda)?;
    let (mut link, mut ext) = {
        let d = link_pda.try_borrow_data()?;
        let link: CopyLink = state::load(&d, CopyLink::LEN)?;
        (link, CopyLink::read_ext(&d).ok_or(ProgramError::InvalidAccountData)?)
    };
    let (expected, _) = find_program_address(&[COPY, &link.follower_trader, &p.leader_trader], &crate::ID);
    if &expected != link_pda.key() || ext.isolated != 1 || ext.pending_top_up == 0 {
        msg!("guard: nothing queued on this link");
        return Err(ProgramError::InvalidAccountData);
    }
    let (now, _) = clock()?;
    if now < ext.top_up_ready_ts {
        msg!(GuardError::LoosenNotReady.name());
        return Err(GuardError::LoosenNotReady.into());
    }
    let amount = ext.pending_top_up;
    link.max_loss_quote = link.max_loss_quote.saturating_add(amount);
    link.start_equity = link.start_equity.saturating_add(amount as i64);
    ext.funded_quote = ext.funded_quote.saturating_add(amount);
    ext.pending_top_up = 0;
    ext.top_up_ready_ts = 0;
    {
        let mut d = link_pda.try_borrow_mut_data()?;
        state::store(&link, &mut d)?;
        state::store(&ext, &mut d[CopyLink::LEN..])?;
    }
    events::emit(
        TAG_TOP_UP_APPLIED,
        &TopUpApplied { child_trader: ext.child_trader, leader_trader: p.leader_trader, amount, funded_quote: ext.funded_quote, ts: now },
    );
    Ok(())
}
