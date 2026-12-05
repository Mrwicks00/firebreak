//! `register_caller` (owner): allow a key (agent / operator / copy engine) with a sub-cap and
//! expiry. To change a caller, remove and register again.
//! Accounts: [owner (s,w), limits, caller_pda (w), system_program]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg, seeds};

use crate::seeds::CALLER;
use crate::state::{self, Caller};
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub caller: [u8; 32],
    pub role: u8,
    /// 0 = no sub-cap beyond the owner's limits.
    pub max_notional_usd: u64,
    /// 0 = never expires.
    pub expires_ts: i64,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [owner, limits_account, caller_pda, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    require_writable(owner)?;
    require_system_program(system_program)?;
    let limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    if p.role > crate::state::ROLE_COPY_ENGINE {
        msg!("guard: unknown caller role");
        return Err(ProgramError::InvalidArgument);
    }
    if p.expires_ts != 0 {
        let (now, _) = clock()?;
        if p.expires_ts <= now {
            msg!("guard: caller already expired");
            return Err(ProgramError::InvalidArgument);
        }
    }
    let bump = [verify_pda(caller_pda, &[CALLER, &limits.trader_account, &p.caller])?];
    let s = seeds!(CALLER, &limits.trader_account, &p.caller, &bump);
    create_pda(owner, caller_pda, Caller::LEN, &[Signer::from(&s)])?;
    let caller = Caller { key: p.caller, role: p.role, max_notional_usd: p.max_notional_usd, expires_ts: p.expires_ts };
    let mut d = caller_pda.try_borrow_mut_data()?;
    state::store(&caller, &mut d)
}
