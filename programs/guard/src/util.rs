//! Account helpers: clock, signer/owner checks, PDA verification, create/close, limits load/save.

use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::{Pubkey, find_program_address};
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;
use pinocchio::sysvars::rent::Rent;
use pinocchio::{ProgramResult, msg};

use crate::seeds;
use crate::state::{self, Limits};

pub const SYSTEM_PROGRAM: Pubkey = [0u8; 32];

/// `(unix_timestamp, slot)`
pub fn clock() -> Result<(i64, u64), ProgramError> {
    let c = Clock::get()?;
    Ok((c.unix_timestamp, c.slot))
}

pub fn require_signer(a: &AccountInfo) -> ProgramResult {
    if !a.is_signer() {
        msg!("guard: missing required signature");
        return Err(ProgramError::MissingRequiredSignature);
    }
    Ok(())
}

pub fn require_writable(a: &AccountInfo) -> ProgramResult {
    if !a.is_writable() {
        msg!("guard: account must be writable");
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(())
}

pub fn require_system_program(a: &AccountInfo) -> ProgramResult {
    if a.key() != &SYSTEM_PROGRAM {
        return Err(ProgramError::IncorrectProgramId);
    }
    Ok(())
}

/// Check `account` is the PDA of `seeds` under this program; returns the bump.
pub fn verify_pda(account: &AccountInfo, seeds: &[&[u8]]) -> Result<u8, ProgramError> {
    let (expected, bump) = find_program_address(seeds, &crate::ID);
    if &expected != account.key() {
        msg!("guard: wrong PDA");
        return Err(ProgramError::InvalidSeeds);
    }
    Ok(bump)
}

pub fn require_program_owned(a: &AccountInfo) -> ProgramResult {
    if a.owner() != &crate::ID {
        msg!("guard: account not owned by the guard program");
        return Err(ProgramError::IllegalOwner);
    }
    Ok(())
}

/// Decode and fully validate the Limits account: program-owned, PDA of its own trader account.
pub fn load_limits(limits_account: &AccountInfo) -> Result<Limits, ProgramError> {
    require_program_owned(limits_account)?;
    let data = limits_account.try_borrow_data()?;
    let limits: Limits = state::load(&data, Limits::LEN)?;
    drop(data);
    verify_pda(limits_account, &[seeds::LIMITS, &limits.trader_account])?;
    Ok(limits)
}

pub fn save_limits(limits_account: &AccountInfo, limits: &Limits) -> ProgramResult {
    require_writable(limits_account)?;
    let mut data = limits_account.try_borrow_mut_data()?;
    state::store(limits, &mut data)
}

/// The signer must be the account's owner.
pub fn require_owner(signer: &AccountInfo, limits: &Limits) -> ProgramResult {
    require_signer(signer)?;
    if signer.key() != &limits.owner {
        msg!("guard: signer is not the owner");
        return Err(ProgramError::IncorrectAuthority);
    }
    Ok(())
}

/// Create a program-owned PDA account of `space` bytes, funded by `payer`. Works even if someone
/// pre-funded the address with lamports (a classic init-blocking grief).
pub fn create_pda(
    payer: &AccountInfo,
    new: &AccountInfo,
    space: usize,
    signer: &[Signer],
) -> ProgramResult {
    require_writable(new)?;
    let rent = Rent::get()?.minimum_balance(space);
    if new.lamports() == 0 {
        let mut data = [0u8; 52];
        data[4..12].copy_from_slice(&rent.to_le_bytes());
        data[12..20].copy_from_slice(&(space as u64).to_le_bytes());
        data[20..52].copy_from_slice(&crate::ID);
        let ix = Instruction {
            program_id: &SYSTEM_PROGRAM,
            accounts: &[AccountMeta::writable_signer(payer.key()), AccountMeta::writable_signer(new.key())],
            data: &data,
        };
        return slice_invoke_signed(&ix, &[payer, new], signer);
    }
    if new.owner() != &SYSTEM_PROGRAM || new.data_len() != 0 {
        msg!("guard: account already initialized");
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let have = new.lamports();
    if have < rent {
        let mut data = [0u8; 12];
        data[0..4].copy_from_slice(&2u32.to_le_bytes());
        data[4..12].copy_from_slice(&(rent - have).to_le_bytes());
        let ix = Instruction {
            program_id: &SYSTEM_PROGRAM,
            accounts: &[AccountMeta::writable_signer(payer.key()), AccountMeta::writable(new.key())],
            data: &data,
        };
        slice_invoke_signed(&ix, &[payer, new], &[])?;
    }
    let mut alloc = [0u8; 12];
    alloc[0..4].copy_from_slice(&8u32.to_le_bytes());
    alloc[4..12].copy_from_slice(&(space as u64).to_le_bytes());
    let ix = Instruction {
        program_id: &SYSTEM_PROGRAM,
        accounts: &[AccountMeta::writable_signer(new.key())],
        data: &alloc,
    };
    slice_invoke_signed(&ix, &[new], signer)?;
    let mut assign = [0u8; 36];
    assign[0..4].copy_from_slice(&1u32.to_le_bytes());
    assign[4..36].copy_from_slice(&crate::ID);
    let ix = Instruction {
        program_id: &SYSTEM_PROGRAM,
        accounts: &[AccountMeta::writable_signer(new.key())],
        data: &assign,
    };
    slice_invoke_signed(&ix, &[new], signer)
}

/// Move all lamports to `dest` and close the account.
pub fn close_to(account: &AccountInfo, dest: &AccountInfo) -> ProgramResult {
    require_writable(account)?;
    require_writable(dest)?;
    let lamports = account.lamports();
    *dest.try_borrow_mut_lamports()? = dest
        .lamports()
        .checked_add(lamports)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    *account.try_borrow_mut_lamports()? = 0;
    account.close()
}
