//! Firebreak guard: becomes a Phoenix trader's position authority and checks every order
//! against the owner's limits before CPI. Section 2 scaffold: seeds, errors, events, state,
//! entrypoint. Instructions arrive in section 3 (one per file under `ix/`).

pub mod checks;
pub mod errors;
pub mod events;
pub mod ix;
pub mod util;
pub mod pending;
pub mod rules;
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
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    let Some((tag, data)) = instruction_data.split_first() else {
        msg!("guard: missing instruction tag");
        return Err(ProgramError::InvalidInstructionData);
    };
    match *tag {
        ix::INIT_LIMITS => ix::init_limits::process(accounts, data),
        ix::TIGHTEN_LIMITS => ix::tighten_limits::process(accounts, data),
        ix::QUEUE_LOOSEN => ix::queue_loosen::process(accounts, data),
        ix::CANCEL_PENDING => ix::cancel_pending::process(accounts, data),
        ix::APPLY_PENDING => ix::apply_pending::process(accounts, data),
        ix::REGISTER_CALLER => ix::register_caller::process(accounts, data),
        ix::REMOVE_CALLER => ix::remove_caller::process(accounts, data),
        ix::PAUSE => ix::pause::process(accounts, data),
        ix::UNPAUSE => ix::unpause::process(accounts, data),
        ix::REVOKE => ix::revoke::process(accounts, data),
        _ => {
            msg!("guard: unknown instruction");
            Err(ProgramError::InvalidInstructionData)
        }
    }
}
