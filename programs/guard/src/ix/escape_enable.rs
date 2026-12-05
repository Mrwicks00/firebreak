//! `escape_enable` (owner): opt in. Binds the owner's exit PDA to a Phoenix trader account that
//! the exit PDA already controls (registered with `trader = exit PDA`), records the owner's home
//! wallet, and hands position authority to the guard PDA. After this, only the guard (limits) can
//! trade the account and only `escape_withdraw` can pull funds out, and only to `home`.
//! Accounts: [owner (s,w), exit (w), trader_account (w), guard_pda, phoenix_program,
//!            log_authority, global_config, system_program]

use borsh::BorshDeserialize;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::{msg, seeds};
use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::{self, PHOENIX_PROGRAM_ID};

use crate::errors::GuardError;
use crate::escape::{refuse_escape, save_exit};
use crate::events::{self, EscapeEnabled, TAG_ESCAPE_ENABLED};
use crate::seeds::{EXIT, GUARD};
use crate::state::{Exit, MIN_HOME_DELAY_SECS};
use crate::util::*;

#[derive(borsh::BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub home: [u8; 32],
    pub home_delay_secs: u32,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let [owner, exit_account, trader_account, guard_pda, phoenix_program, log_authority, global_config, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require_signer(owner)?;
    require_writable(trader_account)?;
    require_system_program(system_program)?;
    let (now, _) = clock()?;
    if p.home_delay_secs < MIN_HOME_DELAY_SECS {
        return Err(refuse_escape(trader_account.key(), owner.key(), GuardError::EscapeDelayTooShort, now));
    }
    if phoenix_program.key() != &PHOENIX_PROGRAM_ID.to_bytes() || trader_account.owner() != &PHOENIX_PROGRAM_ID.to_bytes() {
        return Err(ProgramError::IncorrectProgramId);
    }
    let exit_bump = verify_pda(exit_account, &[EXIT, owner.key()])?;
    verify_pda(guard_pda, &[GUARD, trader_account.key()])?;
    {
        let d = trader_account.try_borrow_data()?;
        let header = TraderHeader::try_from_account_bytes(&d).map_err(|_| ProgramError::InvalidAccountData)?;
        if header.authority() != exit_account.key() {
            msg!("guard: trader account is not controlled by the owner's exit PDA");
            return Err(ProgramError::IncorrectAuthority);
        }
    }
    let bs = [exit_bump];
    let s = seeds!(EXIT, owner.key(), &bs);
    create_pda(owner, exit_account, Exit::LEN, &[Signer::from(&s)])?;
    let exit = Exit {
        owner: *owner.key(),
        trader_account: *trader_account.key(),
        home: p.home,
        pending_home: [0; 32],
        pending_ready_ts: 0,
        home_delay_secs: p.home_delay_secs,
        bump: exit_bump,
    };
    save_exit(exit_account, &exit)?;

    // delegate_trader: signed by the exit PDA, new position authority is hard-wired to the guard PDA.
    let ix = Instruction {
        program_id: phoenix_program.key(),
        accounts: &[
            AccountMeta::readonly(phoenix_program.key()),
            AccountMeta::readonly(log_authority.key()),
            AccountMeta::readonly(global_config.key()),
            AccountMeta::readonly_signer(exit_account.key()),
            AccountMeta::writable(trader_account.key()),
            AccountMeta::readonly(guard_pda.key()),
        ],
        data: &ix::PhoenixInstruction::DelegateTrader.discriminant(),
    };
    slice_invoke_signed(&ix, &[phoenix_program, log_authority, global_config, exit_account, trader_account, guard_pda], &[Signer::from(&s)])?;
    events::emit(
        TAG_ESCAPE_ENABLED,
        &EscapeEnabled { trader: *trader_account.key(), owner: *owner.key(), home: p.home, home_delay_secs: p.home_delay_secs, ts: now },
    );
    Ok(())
}
