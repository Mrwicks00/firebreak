//! `init_limits` (owner): create the Limits PDA with initial rules.
//! Accounts: [owner (s,w), trader_account, limits (w), system_program]

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::PHOENIX_PROGRAM_ID;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg, seeds};
use pinocchio::instruction::Signer;

use crate::events::{self, LimitsChanged, TAG_LIMITS_CHANGED};
use crate::rules::Rules;
use crate::seeds::LIMITS;
use crate::state::Limits;
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub rules: Rules,
}

struct Accounts<'a> {
    owner: &'a AccountInfo,
    trader_account: &'a AccountInfo,
    limits: &'a AccountInfo,
    system_program: &'a AccountInfo,
}

impl<'a> Accounts<'a> {
    fn load(a: &'a [AccountInfo]) -> Result<Self, ProgramError> {
        let [owner, trader_account, limits, system_program] = a else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        require_signer(owner)?;
        require_writable(owner)?;
        require_system_program(system_program)?;
        Ok(Self { owner, trader_account, limits, system_program })
    }
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let a = Accounts::load(accounts)?;
    let params: Params = super::parse(data)?;
    let _ = a.system_program;
    params.rules.validate().map_err(|e| {
        msg!(e);
        ProgramError::InvalidArgument
    })?;

    // Only the trader account's own authority may create its limits (stops squatting).
    if a.trader_account.owner() != &PHOENIX_PROGRAM_ID.to_bytes() {
        msg!("guard: trader account is not owned by Phoenix");
        return Err(ProgramError::IllegalOwner);
    }
    {
        let d = a.trader_account.try_borrow_data()?;
        let header = TraderHeader::try_from_account_bytes(&d).map_err(|_| {
            msg!("guard: not a Phoenix trader account");
            ProgramError::InvalidAccountData
        })?;
        // The signer is the authority, or the authority is the signer's own exit PDA (opt-in escape hatch).
        let own_exit = crate::seeds::exit_pda(a.owner.key()).0;
        if header.authority() != a.owner.key() && header.authority() != &own_exit {
            msg!("guard: signer is not the trader authority");
            return Err(ProgramError::IncorrectAuthority);
        }
    }

    let bump = [verify_pda(a.limits, &[LIMITS, a.trader_account.key()])?];
    let s = seeds!(LIMITS, a.trader_account.key(), &bump);
    create_pda(a.owner, a.limits, Limits::LEN, &[Signer::from(&s)])?;

    let limits = Limits::new(*a.owner.key(), *a.trader_account.key(), &params.rules);
    save_limits(a.limits, &limits)?;
    let (now, _) = clock()?;
    events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
    Ok(())
}
