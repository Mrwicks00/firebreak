//! `apply_pyth` (anyone): apply the queued Pyth loosening once its delay has passed (6011 before,
//! or when nothing is queued). Accounts: [limits (w), pyth_config (w)]

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::errors::GuardError;
use crate::events::{self, LimitsChanged, TAG_LIMITS_CHANGED};
use crate::seeds::PYTH;
use crate::state::{self, PythConfig, PythRules};
use crate::util::*;

pub fn process(accounts: &[AccountInfo], _data: &[u8]) -> ProgramResult {
    let [limits_account, pyth_account] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    verify_pda(pyth_account, &[PYTH, &limits.trader_account])?;
    require_program_owned(pyth_account)?;
    let mut cfg: PythConfig = {
        let d = pyth_account.try_borrow_data()?;
        state::load(&d, PythConfig::LEN)?
    };
    let (now, _) = clock()?;
    if cfg.pending_ready_ts == 0 || now < cfg.pending_ready_ts {
        return Err(GuardError::LoosenNotReady.into());
    }
    cfg.rules = cfg.pending;
    cfg.pending = PythRules::default();
    cfg.pending_ready_ts = 0;
    limits.pyth_on = (cfg.rules.max_drift_bps != 0) as u8;
    {
        let mut d = pyth_account.try_borrow_mut_data()?;
        state::store(&cfg, &mut d)?;
    }
    save_limits(limits_account, &limits)?;
    events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
    Ok(())
}
