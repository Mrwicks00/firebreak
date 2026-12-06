//! PDA seed constants. The only place seeds are spelled (docs/03 "PDAs").

/// `["guard", trader_account]`: Phoenix position authority for a trader account; signs CPIs.
pub const GUARD: &[u8] = b"guard";
/// `["limits", trader_account]`: the owner's rules and live counters.
pub const LIMITS: &[u8] = b"limits";
/// `["caller", trader_account, caller_pubkey]`: allowlisted key with sub-caps.
pub const CALLER: &[u8] = b"caller";
/// `["copy", trader_account, leader_trader_account]`: follow relationship.
pub const COPY: &[u8] = b"copy";
/// `["operator", operator_pubkey]`: operator profile.
pub const OPERATOR: &[u8] = b"operator";
/// `["exit", owner]`: the escape-hatch exit authority. Phoenix authority of an opt-in trader account.
pub const EXIT: &[u8] = b"exit";
/// `["pyth", trader_account]`: optional Pyth cross-check config (feeds, drift and age limits).
pub const PYTH: &[u8] = b"pyth";
/// `["config"]`: constants only; no admin.
pub const CONFIG: &[u8] = b"config";

use pinocchio::pubkey::{Pubkey, find_program_address};

pub fn guard_pda(trader_account: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[GUARD, trader_account], &crate::ID)
}
pub fn limits_pda(trader_account: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[LIMITS, trader_account], &crate::ID)
}
pub fn caller_pda(trader_account: &Pubkey, caller: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[CALLER, trader_account, caller], &crate::ID)
}
pub fn copy_pda(trader_account: &Pubkey, leader_trader_account: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[COPY, trader_account, leader_trader_account], &crate::ID)
}
pub fn operator_pda(operator: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[OPERATOR, operator], &crate::ID)
}
pub fn config_pda() -> (Pubkey, u8) {
    find_program_address(&[CONFIG], &crate::ID)
}
pub fn exit_pda(owner: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[EXIT, owner], &crate::ID)
}
pub fn pyth_pda(trader_account: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[PYTH, trader_account], &crate::ID)
}
