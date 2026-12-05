//! `escape_deposit` (owner): move collateral from the exit PDA's vault token account into Phoenix.
//! The owner funds the vault with a plain SPL transfer in the same transaction. Phoenix deposit is
//! signed by the exit PDA. Accounts: [owner (s), exit, phoenix_program, log_authority, global_config,
//! vault (w), trader_account (w), global_vault (w), token_program, global_trader_index.., active_trader_buffer..]

use borsh::BorshDeserialize;
use phoenix_rise::ix;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::seeds;

use crate::errors::GuardError;
use crate::escape::{load_exit, refuse_escape};
use crate::seeds::EXIT;
use crate::util::*;

#[derive(borsh::BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub amount: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let (gti_n, atb_n) = (p.global_trader_index_count as usize, p.active_trader_buffer_count as usize);
    if accounts.len() != 9 + gti_n + atb_n {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let [owner, exit_account, phoenix_program, log_authority, global_config, vault, trader_account, global_vault, token_program] = &accounts[..9] else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let exit = load_exit(exit_account)?;
    let (now, _) = clock()?;
    require_signer(owner)?;
    if owner.key() != &exit.owner {
        return Err(refuse_escape(&exit.trader_account, owner.key(), GuardError::EscapeNotAuthorized, now));
    }
    if trader_account.key() != &exit.trader_account {
        return Err(ProgramError::InvalidAccountData);
    }
    let gti = &accounts[9..9 + gti_n];
    let atb = &accounts[9 + gti_n..];
    let dep = ix::cpi::phoenix::PhoenixDeposit {
        phoenix_program,
        log_authority,
        global_config,
        trader: exit_account,
        trader_token_account: vault,
        trader_account,
        global_vault,
        token_program,
        global_trader_index: gti,
        active_trader_buffer: atb,
        permission_account: None,
    };
    let bump = [exit.bump];
    let s = seeds!(EXIT, &exit.owner, &bump);
    let mut scratch = ix::cpi::CpiScratch::<16, { ix::cpi::phoenix::PhoenixDeposit::DATA_LEN }>::new(phoenix_program);
    dep.invoke_signed(ix::cpi::phoenix::PhoenixDepositArgs { amount: p.amount }, &[Signer::from(&s)], &mut scratch)
}
