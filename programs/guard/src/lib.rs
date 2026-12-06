//! Firebreak guard: becomes a Phoenix trader's position authority and checks every order
//! against the owner's limits before CPI. Section 2 scaffold: seeds, errors, events, state,
//! entrypoint. Instructions arrive in section 3 (one per file under `ix/`).

pub mod auth;
pub mod builder;
pub mod checks;
pub mod errors;
pub mod escape;
pub mod events;
pub mod isolated;
pub mod ix;
pub mod util;
pub mod order;
pub mod pending;
pub mod pyth;
pub mod venue;
pub mod phoenix;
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
        ix::GUARDED_MARKET_ORDER => ix::guarded_market_order::process(accounts, data),
        ix::GUARDED_LIMIT_ORDER => ix::guarded_limit_order::process(accounts, data),
        ix::GUARDED_CANCEL => ix::guarded_cancel::process(accounts, data),
        ix::GUARDED_REDUCE_ONLY => ix::guarded_reduce_only::process(accounts, data),
        ix::SNAPSHOT_EQUITY => ix::snapshot_equity::process(accounts, data),
        ix::FOLLOW => ix::follow::process(accounts, data),
        ix::UNFOLLOW => ix::unfollow::process(accounts, data),
        ix::REGISTER_OPERATOR => ix::register_operator::process(accounts, data),
        ix::PAUSE => ix::pause::process(accounts, data),
        ix::UNPAUSE => ix::unpause::process(accounts, data),
        ix::REVOKE => ix::revoke::process(accounts, data),
        ix::SET_EVENT_RISK => ix::set_event_risk::process(accounts, data),
        ix::SET_PYTH => ix::set_pyth::process(accounts, data),
        ix::APPLY_PYTH => ix::apply_pyth::process(accounts, data),
        ix::TRIGGER_COOLOFF => ix::trigger_cooloff::process(accounts, data),
        ix::FOLLOW_ISOLATED => ix::follow_isolated::process(accounts, data),
        ix::QUEUE_TOP_UP => ix::queue_top_up::process(accounts, data),
        ix::APPLY_TOP_UP => ix::apply_top_up::process(accounts, data),
        ix::UNFOLLOW_ISOLATED => ix::unfollow_isolated::process(accounts, data),
        ix::ESCAPE_ENABLE => ix::escape_enable::process(accounts, data),
        ix::ESCAPE_DEPOSIT => ix::escape_deposit::process(accounts, data),
        ix::ESCAPE_WITHDRAW => ix::escape_withdraw::process(accounts, data),
        ix::ESCAPE_HOME_QUEUE => ix::escape_home_queue::process(accounts, data),
        ix::ESCAPE_HOME_APPLY => ix::escape_home_apply::process(accounts, data),
        ix::ESCAPE_HOME_CANCEL => ix::escape_home_cancel::process(accounts, data),
        _ => {
            msg!("guard: unknown instruction");
            Err(ProgramError::InvalidInstructionData)
        }
    }
}
