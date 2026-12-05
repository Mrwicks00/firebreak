//! `escape_withdraw` (owner, or a registered keeper): withdraw collateral from Phoenix and forward
//! it to the owner's pre-registered home in the same transaction. Phoenix pays only into a token
//! account owned by the signing authority (the exit PDA), so the vault is a transient hop: every
//! unit that lands there is moved on to `home`'s token account before the instruction ends.
//!
//! Refusals: signer is neither owner nor keeper -> 8001; destination token account is not owned by
//! `exit.home` or has another mint than the vault -> 8002. The keeper path also pauses the guard.
//!
//! Accounts: [signer (s), exit, limits (w), caller_pda, home_token (w), phoenix_program,
//! log_authority, global_config, trader_account (w), perp_asset_map (w), global_vault (w), vault (w),
//! token_program, global_trader_index.., active_trader_buffer.., withdraw_queue (w)]

use borsh::BorshDeserialize;
use phoenix_rise::ix;
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::seeds;

use crate::auth::authorize;
use crate::errors::GuardError;
use crate::escape::{load_exit, refuse_escape, token_fields, transfer_from_exit};
use crate::events::{self, EscapeExit, Paused, TAG_ESCAPE_EXIT, TAG_PAUSED};
use crate::seeds::EXIT;
use crate::state::{ROLE_KEEPER, ROLE_OWNER};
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
    if accounts.len() != 14 + gti_n + atb_n {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let [signer, exit_account, limits_account, caller_pda, home_token, phoenix_program, log_authority, global_config, trader_account, perp_asset_map, global_vault, vault, token_program] = &accounts[..13] else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let exit = load_exit(exit_account)?;
    let mut limits = load_limits(limits_account)?;
    if limits.trader_account != exit.trader_account || trader_account.key() != &exit.trader_account {
        return Err(ProgramError::InvalidAccountData);
    }
    let (now, _) = clock()?;

    // Who may pull the lever: the owner, or a keeper the owner registered. Nobody else.
    let by_keeper = match authorize(signer, caller_pda, &limits, now, true)? {
        Ok(a) if a.role == ROLE_OWNER => false,
        Ok(a) if a.role == ROLE_KEEPER => true,
        _ => return Err(refuse_escape(&exit.trader_account, signer.key(), GuardError::EscapeNotAuthorized, now)),
    };

    // The only destination: a token account of the same mint as the vault, owned by `home`.
    let (vault_mint, vault_owner, _) = token_fields(vault)?;
    let (home_mint, home_owner, _) = token_fields(home_token)?;
    if vault_owner != *exit_account.key() || home_owner != exit.home || home_mint != vault_mint || home_token.key() == vault.key() {
        return Err(refuse_escape(&exit.trader_account, signer.key(), GuardError::WrongDestination, now));
    }

    let gti = &accounts[13..13 + gti_n];
    let atb = &accounts[13 + gti_n..13 + gti_n + atb_n];
    let queue = &accounts[13 + gti_n + atb_n];
    let w = ix::cpi::phoenix::PhoenixWithdraw {
        phoenix_program,
        log_authority,
        global_config,
        trader: exit_account,
        trader_account,
        perp_asset_map,
        global_vault,
        trader_token_account: vault,
        token_program,
        global_trader_index: gti,
        active_trader_buffer: atb,
        withdraw_queue: queue,
    };
    let bump = [exit.bump];
    let s = seeds!(EXIT, &exit.owner, &bump);
    let mut scratch = ix::cpi::CpiScratch::<24, { ix::cpi::phoenix::PhoenixWithdraw::DATA_LEN }>::new(phoenix_program);
    w.invoke_signed(ix::cpi::phoenix::PhoenixWithdrawArgs { amount: p.amount }, &[Signer::from(&s)], &mut scratch)?;

    // Forward everything that arrived (and anything left from a previous partial run).
    let (_, _, landed) = token_fields(vault)?;
    if landed > 0 {
        transfer_from_exit(exit_account, &exit, token_program, vault, home_token, landed)?;
    }

    if by_keeper {
        limits.paused = 1;
        save_limits(limits_account, &limits)?;
        events::emit(TAG_PAUSED, &Paused { trader: limits.trader_account, paused: true, ts: now });
    }
    events::emit(
        TAG_ESCAPE_EXIT,
        &EscapeExit { trader: exit.trader_account, signer: *signer.key(), amount: landed, home_token: *home_token.key(), by_keeper, ts: now },
    );
    Ok(())
}
