//! `set_pyth` (owner): configure the Pyth cross-check (docs/09 D). Creating it or making it stricter
//! (lower drift / age / confidence limits, more feeds) applies immediately; anything that loosens it
//! (higher limits, dropping a feed, switching it off with `max_drift_bps = 0`) is queued for the
//! limits' loosen delay and applied by `apply_pyth`.
//! Accounts: [owner (s,w), limits (w), pyth_config (w), system_program]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{msg, seeds};

use crate::events::{self, LimitsChanged, LoosenQueued, TAG_LIMITS_CHANGED, TAG_LOOSEN_QUEUED};
use crate::seeds::PYTH;
use crate::state::{self, PythConfig, PythRules};
use crate::util::*;

/// `LoosenQueued.kind` for a queued Pyth change (the limits' own kinds are 1..=10).
pub const KIND_PYTH: u8 = 100;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub rules: PythRules,
}

fn validate(r: &PythRules) -> Result<(), ProgramError> {
    let bad = |m: &'static str| {
        msg!(m);
        ProgramError::InvalidInstructionData
    };
    if r.max_drift_bps == 0 {
        return Ok(()); // off
    }
    if r.max_drift_bps > 10_000 || r.max_age_secs == 0 || r.max_conf_bps == 0 || r.max_conf_bps > 10_000 {
        return Err(bad("guard: pyth limits out of range"));
    }
    let live: Vec<_> = r.feeds.iter().filter(|f| f.feed_id != [0; 32]).collect();
    if live.is_empty() {
        return Err(bad("guard: pyth needs at least one feed"));
    }
    for (i, f) in live.iter().enumerate() {
        if live[..i].iter().any(|g| g.asset_id == f.asset_id) {
            return Err(bad("guard: two feeds for one market"));
        }
    }
    Ok(())
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let [owner, limits_account, pyth_account, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    require_owner(owner, &limits)?;
    require_system_program(system_program)?;
    validate(&p.rules)?;
    let bump = [verify_pda(pyth_account, &[PYTH, &limits.trader_account])?];
    let (now, _) = clock()?;

    if pyth_account.owner() == &crate::ID && pyth_account.data_len() >= PythConfig::LEN {
        let mut cfg: PythConfig = {
            let d = pyth_account.try_borrow_data()?;
            state::load(&d, PythConfig::LEN)?
        };
        if p.rules.is_at_least_as_tight_as(&cfg.rules) {
            cfg.rules = p.rules;
            cfg.pending = PythRules::default();
            cfg.pending_ready_ts = 0;
            limits.pyth_on = (cfg.rules.max_drift_bps != 0) as u8;
            events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
        } else {
            cfg.pending = p.rules;
            cfg.pending_ready_ts = now.saturating_add(limits.loosen_delay_secs as i64);
            events::emit(TAG_LOOSEN_QUEUED, &LoosenQueued { trader: limits.trader_account, kind: KIND_PYTH, ready_ts: cfg.pending_ready_ts });
        }
        let mut d = pyth_account.try_borrow_mut_data()?;
        state::store(&cfg, &mut d)?;
    } else {
        let s = seeds!(PYTH, &limits.trader_account, &bump);
        create_pda(owner, pyth_account, PythConfig::LEN, &[Signer::from(&s)])?;
        let cfg = PythConfig { trader_account: limits.trader_account, rules: p.rules, ..Default::default() };
        let mut d = pyth_account.try_borrow_mut_data()?;
        state::store(&cfg, &mut d)?;
        limits.pyth_on = (p.rules.max_drift_bps != 0) as u8;
        events::emit(TAG_LIMITS_CHANGED, &LimitsChanged { trader: limits.trader_account, ts: now });
    }
    save_limits(limits_account, &limits)
}
