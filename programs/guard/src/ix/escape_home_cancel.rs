//! `escape_home_cancel` (owner): drop a queued home change. Accounts: [owner (s), exit (w)]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::escape::{load_exit, require_exit_owner, save_exit};
use crate::events::{self, HomeChange, TAG_HOME_CHANGE};
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [owner, exit_account] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let mut exit = load_exit(exit_account)?;
    let (now, _) = clock()?;
    require_exit_owner(owner, &exit, now)?;
    exit.pending_home = [0; 32];
    exit.pending_ready_ts = 0;
    save_exit(exit_account, &exit)?;
    events::emit(TAG_HOME_CHANGE, &HomeChange { trader: exit.trader_account, kind: 2, home: exit.home, ready_ts: 0, ts: now });
    Ok(())
}
