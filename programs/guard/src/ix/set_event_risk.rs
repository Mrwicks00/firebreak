//! `set_event_risk` (owner or a ROLE_EVENT signaler): open or extend an event-risk window (docs/09 A).
//! While the window is open the leverage cap is `min(normal, event_max_leverage_x100)`. The signal
//! can only tighten, can never be longer than the owner's `event_window_cap_secs` from now, and never
//! shortens a running window; it expires on its own. Refused with 6018 when the module is off (cap 0)
//! and 6002 for any other signer. Accounts: [signer (s), limits (w), caller_pda]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::msg;

use crate::auth::authorize;
use crate::errors::GuardError;
use crate::events::{self, EventRiskSet, TAG_EVENT_RISK_SET};
use crate::order::refuse;
use crate::state::{ROLE_EVENT, ROLE_OWNER};
use crate::util::*;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    /// Requested end of the window (unix seconds); clamped to `now + event_window_cap_secs`.
    pub until_ts: i64,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let [signer, limits_account, caller_pda] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut limits = load_limits(limits_account)?;
    let (now, _) = clock()?;
    let auth = match authorize(signer, caller_pda, &limits, now, true)? {
        Ok(a) if a.role == ROLE_OWNER || a.role == ROLE_EVENT => a,
        Ok(a) => return Err(refuse(&limits, &a.caller_key, 0, GuardError::CallerNotAllowed, now)),
        Err(e) => return Err(refuse(&limits, signer.key(), 0, e, now)),
    };
    if limits.event_max_leverage_x100 == 0 {
        return Err(refuse(&limits, &auth.caller_key, 0, GuardError::EventRiskOff, now));
    }
    if p.until_ts <= now {
        msg!("guard: event window must end in the future");
        return Err(ProgramError::InvalidInstructionData);
    }
    let cap_end = now.saturating_add(limits.event_window_cap_secs as i64);
    limits.event_until_ts = limits.event_until_ts.max(p.until_ts.min(cap_end));
    save_limits(limits_account, &limits)?;
    events::emit(
        TAG_EVENT_RISK_SET,
        &EventRiskSet { trader: limits.trader_account, signer: auth.caller_key, until_ts: limits.event_until_ts, ts: now },
    );
    Ok(())
}
