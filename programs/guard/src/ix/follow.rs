//! `follow` (follower owner): open a copy link to a leader's trader account and snapshot the
//! follower's equity as the max-loss baseline. Accounts: the `phoenix.rs` layout with the owner
//! in the caller slot (signer, writable), then `[copy_link (w), system_program]` after the
//! Phoenix tail. The follower's own `loosen_delay_secs` must already be at least
//! `DEFAULT_FOLLOWER_LOOSEN_DELAY_SECS` (72h): raising it is a tightening, so the owner can
//! do that first. A copy-engine caller then needs this link on every order (7001/7002).

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, account_info::AccountInfo, msg, seeds};

use crate::errors::GuardError;
use crate::events::{self, Followed, TAG_FOLLOWED};
use crate::order::load_bound_limits;
use crate::phoenix::Ctx;
use crate::rules::DEFAULT_FOLLOWER_LOOSEN_DELAY_SECS;
use crate::seeds::COPY;
use crate::state::{self, CopyLink};
use crate::util::*;

/// Copy size ratio bounds, in bps of the leader-relative size (1.00x = 10_000).
pub const MAX_SIZE_RATIO_BPS: u16 = 50_000;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
    pub leader_trader: [u8; 32],
    pub size_ratio_bps: u16,
    pub max_loss_quote: u64,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load_n(accounts, p.global_trader_index_count, p.active_trader_buffer_count, 2)?;
    let [link_pda, system_program] = ctx.extra else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    require_writable(ctx.caller)?;
    require_system_program(system_program)?;
    let limits = load_bound_limits(&ctx)?;
    require_owner(ctx.caller, &limits)?;
    let follower = *ctx.trader_account.key();
    if p.leader_trader == follower {
        msg!("guard: cannot follow yourself");
        return Err(ProgramError::InvalidArgument);
    }
    if p.size_ratio_bps == 0 || p.size_ratio_bps > MAX_SIZE_RATIO_BPS || p.max_loss_quote == 0 {
        msg!("guard: bad copy ratio or max loss");
        return Err(ProgramError::InvalidArgument);
    }
    if limits.loosen_delay_secs < DEFAULT_FOLLOWER_LOOSEN_DELAY_SECS {
        msg!(GuardError::LoosenDelayTooShort.name());
        return Err(GuardError::LoosenDelayTooShort.into());
    }
    let bump = [verify_pda(link_pda, &[COPY, &follower, &p.leader_trader])?];
    let equity = ctx.view_margin()?.effective_collateral_quote_lots;
    let s = seeds!(COPY, &follower, &p.leader_trader, &bump);
    create_pda(ctx.caller, link_pda, CopyLink::LEN, &[Signer::from(&s)])?;
    let link = CopyLink {
        follower_trader: follower,
        leader_trader: p.leader_trader,
        size_ratio_bps: p.size_ratio_bps,
        max_loss_quote: p.max_loss_quote,
        start_equity: equity,
        active: 1,
    };
    {
        let mut d = link_pda.try_borrow_mut_data()?;
        state::store(&link, &mut d)?;
    }
    let (now, _) = clock()?;
    events::emit(
        TAG_FOLLOWED,
        &Followed {
            follower_trader: follower,
            leader_trader: p.leader_trader,
            size_ratio_bps: p.size_ratio_bps,
            max_loss_quote: p.max_loss_quote,
            start_equity: equity,
            ts: now,
        },
    );
    Ok(())
}
