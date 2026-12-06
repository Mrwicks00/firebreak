//! One instruction per file. Wire format: 1-byte tag, then borsh params.

pub mod apply_top_up;
pub mod follow_isolated;
pub mod queue_top_up;
pub mod apply_pending;
pub mod apply_pyth;
pub mod cancel_pending;
pub mod escape_deposit;
pub mod escape_enable;
pub mod escape_home_apply;
pub mod escape_home_cancel;
pub mod escape_home_queue;
pub mod escape_withdraw;
pub mod follow;
pub mod guarded_cancel;
pub mod guarded_limit_order;
pub mod guarded_market_order;
pub mod guarded_reduce_only;
pub mod init_limits;
pub mod pause;
pub mod queue_loosen;
pub mod register_caller;
pub mod register_operator;
pub mod remove_caller;
pub mod revoke;
pub mod set_event_risk;
pub mod set_pyth;
pub mod snapshot_equity;
pub mod tighten_limits;
pub mod trigger_cooloff;
pub mod unfollow;
pub mod unfollow_isolated;
pub mod unpause;

pub const INIT_LIMITS: u8 = 0;
pub const TIGHTEN_LIMITS: u8 = 1;
pub const QUEUE_LOOSEN: u8 = 2;
pub const CANCEL_PENDING: u8 = 3;
pub const APPLY_PENDING: u8 = 4;
pub const REGISTER_CALLER: u8 = 5;
pub const REMOVE_CALLER: u8 = 6;
pub const GUARDED_MARKET_ORDER: u8 = 7;
pub const GUARDED_LIMIT_ORDER: u8 = 8;
pub const GUARDED_CANCEL: u8 = 9;
pub const GUARDED_REDUCE_ONLY: u8 = 10;
pub const PAUSE: u8 = 11;
pub const UNPAUSE: u8 = 12;
pub const REVOKE: u8 = 13;
pub const SNAPSHOT_EQUITY: u8 = 14;
pub const FOLLOW: u8 = 15;
pub const UNFOLLOW: u8 = 16;
pub const REGISTER_OPERATOR: u8 = 17;
pub const ESCAPE_ENABLE: u8 = 18;
pub const ESCAPE_DEPOSIT: u8 = 19;
pub const ESCAPE_WITHDRAW: u8 = 20;
pub const ESCAPE_HOME_QUEUE: u8 = 21;
pub const ESCAPE_HOME_APPLY: u8 = 22;
pub const ESCAPE_HOME_CANCEL: u8 = 23;
pub const TRIGGER_COOLOFF: u8 = 24;
pub const SET_PYTH: u8 = 25;
pub const APPLY_PYTH: u8 = 26;
pub const SET_EVENT_RISK: u8 = 27;
// Isolated subaccounts (docs/14); tags 28+ were free (docs/03 stops at 27).
pub const FOLLOW_ISOLATED: u8 = 28;
pub const QUEUE_TOP_UP: u8 = 29;
pub const APPLY_TOP_UP: u8 = 30;
pub const UNFOLLOW_ISOLATED: u8 = 31;

use borsh::BorshDeserialize;
use pinocchio::msg;
use pinocchio::program_error::ProgramError;

pub(crate) fn parse<T: BorshDeserialize>(data: &[u8]) -> Result<T, ProgramError> {
    T::try_from_slice(data).map_err(|_| {
        msg!("guard: invalid instruction params");
        ProgramError::InvalidInstructionData
    })
}
