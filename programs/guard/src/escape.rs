//! Shared helpers for the escape hatch (docs/08). The exit PDA `["exit", owner]` is the Phoenix
//! *authority* of an opt-in trader account. It signs only: delegate-to-guard, deposit, and a
//! withdraw whose proceeds are forwarded to the owner's pre-registered home in the same
//! transaction. Nothing else in this program signs with it.

use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::{msg, seeds};

use crate::errors::GuardError;
use crate::events::{self, EscapeRefused, TAG_ESCAPE_REFUSED};
use crate::seeds::EXIT;
use crate::state::{self, Exit};
use crate::util::*;

/// Legacy SPL Token program id (Phoenix collateral lives there).
pub const SPL_TOKEN: [u8; 32] = pinocchio_pubkey::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

pub fn load_exit(account: &AccountInfo) -> Result<Exit, ProgramError> {
    require_program_owned(account)?;
    let d = account.try_borrow_data()?;
    let exit: Exit = state::load(&d, Exit::LEN)?;
    drop(d);
    verify_pda(account, &[EXIT, &exit.owner])?;
    Ok(exit)
}

pub fn save_exit(account: &AccountInfo, exit: &Exit) -> pinocchio::ProgramResult {
    let mut d = account.try_borrow_mut_data()?;
    state::store(exit, &mut d)
}

/// Owner-only gate for the home-wallet instructions. A stranger gets 8001 and an event.
pub fn require_exit_owner(signer: &AccountInfo, exit: &Exit, now: i64) -> pinocchio::ProgramResult {
    require_signer(signer)?;
    if signer.key() != &exit.owner {
        return Err(refuse_escape(&exit.trader_account, signer.key(), GuardError::EscapeNotAuthorized, now));
    }
    Ok(())
}

pub fn refuse_escape(trader: &[u8; 32], signer: &[u8; 32], e: GuardError, ts: i64) -> ProgramError {
    events::emit(TAG_ESCAPE_REFUSED, &EscapeRefused { trader: *trader, signer: *signer, code: e.code(), ts });
    msg!(e.name());
    e.into()
}

/// SPL token account fields we rely on: (mint, owner, amount). Fails if not a token account.
pub fn token_fields(a: &AccountInfo) -> Result<([u8; 32], [u8; 32], u64), ProgramError> {
    if a.owner() != &SPL_TOKEN || a.data_len() < 165 {
        msg!("guard: not an SPL token account");
        return Err(ProgramError::InvalidAccountData);
    }
    let d = a.try_borrow_data()?;
    let mut mint = [0u8; 32];
    let mut owner = [0u8; 32];
    mint.copy_from_slice(&d[0..32]);
    owner.copy_from_slice(&d[32..64]);
    let amount = u64::from_le_bytes(d[64..72].try_into().unwrap());
    Ok((mint, owner, amount))
}

/// SPL transfer signed by the exit PDA.
pub fn transfer_from_exit(
    exit_account: &AccountInfo,
    exit: &Exit,
    token_program: &AccountInfo,
    from: &AccountInfo,
    to: &AccountInfo,
    amount: u64,
) -> pinocchio::ProgramResult {
    if token_program.key() != &SPL_TOKEN {
        return Err(ProgramError::IncorrectProgramId);
    }
    let mut data = [0u8; 9];
    data[0] = 3;
    data[1..9].copy_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: token_program.key(),
        accounts: &[AccountMeta::writable(from.key()), AccountMeta::writable(to.key()), AccountMeta::readonly_signer(exit_account.key())],
        data: &data,
    };
    let bump = [exit.bump];
    let s = seeds!(EXIT, &exit.owner, &bump);
    slice_invoke_signed(&ix, &[from, to, exit_account], &[Signer::from(&s)])
}
