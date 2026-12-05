//! `tighten_limits` (owner): replace the rule set with one that is at least as tight in every
//! field. Applies immediately. Clears any pending loosening.
//! Accounts: [owner (s), limits (w)]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg};

use crate::errors::GuardError;
use crate::events::{self, LimitsChanged, TAG_LIMITS_CHANGED};
use crate::rules::Rules;
use crate::state::PendingChange;
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub rules: Rules,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [owner, limits_account] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let params: Params = super::parse(data)?;
    let mut limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    params.rules.validate().map_err(|e| {
        msg!(e);
        ProgramError::InvalidArgument
    })?;
    if !params.rules.is_at_least_as_tight_as(&limits.rules()) {
        msg!("guard: this loosens a rule; use queue_loosen");
        return Err(GuardError::LoosenNotReady.into());
    }
    limits.set_rules(&params.rules);
    limits.pending = PendingChange::default();
    save_limits(limits_account, &limits)?;
    let (now, _) = clock()?;
    events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
    Ok(())
}
