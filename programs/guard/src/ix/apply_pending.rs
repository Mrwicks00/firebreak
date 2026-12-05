//! `apply_pending` (anyone): apply the queued loosening once `ready_ts` has passed.
//! Accounts: [limits (w)]

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg};

use crate::errors::GuardError;
use crate::events::{self, LimitsChanged, Paused, TAG_LIMITS_CHANGED, TAG_PAUSED};
use crate::pending::{self, UNPAUSE};
use crate::state::{CHANGE_NONE, PendingChange};
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [limits_account] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    let p = limits.pending.clone();
    if p.kind == CHANGE_NONE {
        msg!("guard: nothing pending");
        return Err(ProgramError::InvalidArgument);
    }
    let (now, _) = clock()?;
    if now < p.ready_ts {
        msg!("guard: loosening not ready yet");
        return Err(GuardError::LoosenNotReady.into());
    }
    if p.kind == UNPAUSE {
        limits.paused = 0;
        events::emit(TAG_PAUSED, &Paused { trader: limits.trader_account, paused: false, ts: now });
    } else {
        let next = pending::with_change(&limits.rules(), p.kind, &p.value).map_err(|e| {
            msg!(e);
            ProgramError::InvalidArgument
        })?;
        limits.set_rules(&next);
    }
    limits.pending = PendingChange::default();
    save_limits(limits_account, &limits)?;
    events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
    Ok(())
}
