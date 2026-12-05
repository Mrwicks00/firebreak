//! `escape_home_apply` (anyone): apply the queued home wallet once its delay has passed
//! (8003 before). Anyone may call it because it can only apply what the owner queued.
//! Accounts: [exit (w)]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::errors::GuardError;
use crate::escape::{load_exit, refuse_escape, save_exit};
use crate::events::{self, HomeChange, TAG_HOME_CHANGE};
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [exit_account] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let mut exit = load_exit(exit_account)?;
    let (now, _) = clock()?;
    if exit.pending_ready_ts == 0 || now < exit.pending_ready_ts {
        return Err(refuse_escape(&exit.trader_account, &exit.owner, GuardError::HomeChangeNotReady, now));
    }
    exit.home = exit.pending_home;
    exit.pending_home = [0; 32];
    exit.pending_ready_ts = 0;
    save_exit(exit_account, &exit)?;
    events::emit(TAG_HOME_CHANGE, &HomeChange { trader: exit.trader_account, kind: 1, home: exit.home, ready_ts: 0, ts: now });
    Ok(())
}
