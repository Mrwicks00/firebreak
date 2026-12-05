//! `escape_home_queue` (owner): propose a new home wallet. It takes effect only after the delay
//! chosen at enable time (>= 24h) and via `escape_home_apply`. Accounts: [owner (s), exit (w)]

use borsh::BorshDeserialize;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::escape::{load_exit, require_exit_owner, save_exit};
use crate::events::{self, HomeChange, TAG_HOME_CHANGE};
use crate::util::*;

#[derive(borsh::BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub new_home: [u8; 32],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let [owner, exit_account] = accounts else { return Err(ProgramError::NotEnoughAccountKeys) };
    let mut exit = load_exit(exit_account)?;
    let (now, _) = clock()?;
    require_exit_owner(owner, &exit, now)?;
    exit.pending_home = p.new_home;
    exit.pending_ready_ts = now.saturating_add(exit.home_delay_secs as i64);
    save_exit(exit_account, &exit)?;
    events::emit(TAG_HOME_CHANGE, &HomeChange { trader: exit.trader_account, kind: 0, home: p.new_home, ready_ts: exit.pending_ready_ts, ts: now });
    Ok(())
}
