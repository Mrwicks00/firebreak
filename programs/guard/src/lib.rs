//! Firebreak guard: becomes a Phoenix trader's position authority and checks every order
//! against the owner's limits before CPI. Section 2 scaffold: seeds, errors, events, state,
//! entrypoint. Instructions arrive in section 3 (one per file under `ix/`).

pub mod errors;
pub mod events;
pub mod seeds;
pub mod state;

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, entrypoint, msg};

// Dev program id (keypair kept outside the repo). Replace before any public deployment.
pinocchio_pubkey::declare_id!("Hg892PCuS1yice7tzcaEt3S3sYw4AApNjDJnk849SZMk");

entrypoint!(process_instruction);

pub fn process_instruction(
    program_id: &Pubkey,
    _accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    if instruction_data.len() < 8 {
        msg!("guard: missing instruction discriminator");
        return Err(ProgramError::InvalidInstructionData);
    }
    msg!("guard: unknown instruction");
    Err(ProgramError::InvalidInstructionData)
}
