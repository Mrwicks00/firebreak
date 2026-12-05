//! `queue_loosen` (owner): queue ONE loosening; it becomes applicable after `loosen_delay_secs`.
//! Accounts: [owner (s), limits (w)]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg};

use crate::events::{self, LoosenQueued, TAG_LOOSEN_QUEUED};
use crate::pending::{self, UNPAUSE};
use crate::state::{CHANGE_NONE, PendingChange};
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub kind: u8,
    pub value: [u8; 64],
}

/// Shared with `unpause`.
pub fn queue(limits_account: &AccountInfo, owner: &AccountInfo, kind: u8, value: [u8; 64]) -> ProgramResult {
    let mut limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    if limits.pending.kind != CHANGE_NONE {
        msg!("guard: a change is already pending; cancel it first");
        return Err(ProgramError::InvalidArgument);
    }
    if kind == UNPAUSE {
        if limits.paused == 0 {
            msg!("guard: not paused");
            return Err(ProgramError::InvalidArgument);
        }
    } else {
        let loosens = pending::loosens(&limits.rules(), kind, &value).map_err(|e| {
            msg!(e);
            ProgramError::InvalidArgument
        })?;
        if !loosens {
            msg!("guard: not a loosening; use tighten_limits");
            return Err(ProgramError::InvalidArgument);
        }
    }
    let (now, _) = clock()?;
    let ready_ts = now.checked_add(limits.loosen_delay_secs as i64).ok_or(ProgramError::ArithmeticOverflow)?;
    limits.pending = PendingChange { kind, value, ready_ts };
    save_limits(limits_account, &limits)?;
    events::emit(TAG_LOOSEN_QUEUED, &LoosenQueued { trader: limits.trader_account, kind, ready_ts });
    Ok(())
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [owner, limits] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    queue(limits, owner, p.kind, p.value)
}
