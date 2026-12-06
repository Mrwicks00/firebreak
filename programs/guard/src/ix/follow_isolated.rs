//! `follow_isolated` (owner, docs/14): open a copy that runs in its OWN Phoenix subaccount (a "box").
//!
//! The wallet does the Phoenix part in the same transaction, before this instruction, signed by the wallet
//! (the guard never does it and has no path to `TransferCollateral`): `register_trader(max_positions = 1,
//! subaccount_index >= 1)`, `sync_parent_to_child`, `transfer_collateral(parent -> child)`, `delegate_trader(child ->
//! guard PDA of the child)`, then the guard's `init_limits` for the child (markets = the followed market only).
//!
//! This instruction only records the link and checks the box is what it claims to be. Accounts: the `phoenix.rs`
//! layout with the CHILD as `trader_account` and the owner in the caller slot (signer, writable), then
//! `[copy_link (w), system_program, parent_trader, operator_pda?]` after the Phoenix tail. The link is keyed by the
//! PARENT (`["copy", parent, leader]`), so followers, the indexer and the app see one follow per wallet and leader;
//! the copy engine trades the child (6019 / 6020 if it targets anything else).
//!
//! Equity read from Phoenix for the child is the amount the owner put in (`funded_quote`); `max_loss_quote` may not
//! exceed it.

use crate::venue::Venue;
use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, account_info::AccountInfo, msg, seeds};

use crate::errors::GuardError;
use crate::events::{self, Followed, IsolatedOpened, TAG_FOLLOWED, TAG_ISOLATED_OPENED};
use crate::isolated::{phoenix_parent, read_trader};
use crate::order::load_bound_limits;
use crate::phoenix::Ctx;
use crate::rules::DEFAULT_FOLLOWER_LOOSEN_DELAY_SECS;
use crate::seeds::{COPY, OPERATOR};
use crate::state::{self, CopyLink, CopyLinkExt, Operator};
use crate::util::*;

use super::follow::MAX_SIZE_RATIO_BPS;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
    pub leader_trader: [u8; 32],
    pub size_ratio_bps: u16,
    pub max_loss_quote: u64,
    pub leader_operator: [u8; 32],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let p: Params = super::parse(data)?;
    let ctx = Ctx::load_n(accounts, p.global_trader_index_count, p.active_trader_buffer_count, 4)?;
    let (link_pda, system_program, parent, operator_pda) = match ctx.extra {
        [l, s, par] => (l, s, par, None),
        [l, s, par, o] => (l, s, par, Some(o)),
        _ => return Err(ProgramError::NotEnoughAccountKeys),
    };
    let fee_bps = match (p.leader_operator != [0u8; 32], operator_pda) {
        (false, None) => 0,
        (true, Some(op)) => {
            verify_pda(op, &[OPERATOR, &p.leader_operator])?;
            require_program_owned(op)?;
            let o: Operator = {
                let d = op.try_borrow_data()?;
                state::load(&d, Operator::LEN)?
            };
            if o.authority != p.leader_operator {
                return Err(ProgramError::InvalidAccountData);
            }
            o.fee_bps
        }
        _ => {
            msg!("guard: leader operator and its account must be given together");
            return Err(ProgramError::InvalidArgument);
        }
    };
    require_writable(ctx.caller)?;
    require_system_program(system_program)?;
    let limits = load_bound_limits(&ctx)?;
    require_owner(ctx.caller, &limits)?;

    // The box must be a real Phoenix child of this owner, delegated to ITS OWN guard PDA, holding at most one position.
    let child = *ctx.trader_account.key();
    let facts = read_trader(ctx.trader_account)?;
    if facts.authority != limits.owner || facts.subaccount_index == 0 {
        msg!("guard: not an isolated child of the owner");
        return Err(ProgramError::InvalidAccountData);
    }
    if &facts.position_authority != ctx.guard.key() {
        msg!("guard: the box is not delegated to its own guard PDA");
        return Err(GuardError::BadGuardPda.into());
    }
    if facts.max_positions != 1 {
        msg!("guard: the box must be registered with max_positions = 1");
        return Err(ProgramError::InvalidAccountData);
    }
    let parent_key = *parent.key();
    if parent_key != phoenix_parent(&facts.authority, facts.pda_index) {
        msg!("guard: parent is not this wallet's cross-margin account");
        return Err(ProgramError::InvalidSeeds);
    }
    if p.leader_trader == parent_key || p.leader_trader == child {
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
    let equity = ctx.margin()?.equity;
    if equity <= 0 || p.max_loss_quote > equity as u64 {
        msg!("guard: the box holds less than the max loss");
        return Err(ProgramError::InvalidArgument);
    }

    let bump = [verify_pda(link_pda, &[COPY, &parent_key, &p.leader_trader])?];
    let s = seeds!(COPY, &parent_key, &p.leader_trader, &bump);
    create_pda(ctx.caller, link_pda, CopyLink::ISOLATED_LEN, &[Signer::from(&s)])?;
    let link = CopyLink {
        follower_trader: parent_key,
        leader_trader: p.leader_trader,
        size_ratio_bps: p.size_ratio_bps,
        max_loss_quote: p.max_loss_quote,
        start_equity: equity,
        active: 1,
        leader_operator: p.leader_operator,
        fee_bps,
    };
    let ext = CopyLinkExt { child_trader: child, child_subaccount_index: facts.subaccount_index, isolated: 1, funded_quote: equity as u64, pending_top_up: 0, top_up_ready_ts: 0 };
    {
        let mut d = link_pda.try_borrow_mut_data()?;
        state::store(&link, &mut d)?;
        state::store(&ext, &mut d[CopyLink::LEN..])?;
    }
    let (now, _) = clock()?;
    events::emit(
        TAG_FOLLOWED,
        &Followed {
            follower_trader: parent_key,
            leader_trader: p.leader_trader,
            size_ratio_bps: p.size_ratio_bps,
            max_loss_quote: p.max_loss_quote,
            start_equity: equity,
            leader_operator: p.leader_operator,
            fee_bps,
            ts: now,
        },
    );
    events::emit(
        TAG_ISOLATED_OPENED,
        &IsolatedOpened { parent_trader: parent_key, child_trader: child, leader_trader: p.leader_trader, child_subaccount_index: facts.subaccount_index, funded_quote: equity as u64, ts: now },
    );
    Ok(())
}
