//! The guarded order pipeline shared by market and limit orders (docs/03 "Checks, in order").
//!
//! authorize -> read mark + margin -> roll loss window -> pre-trade checks -> Phoenix CPI ->
//! post-trade checks (position cap, leverage) -> counters + `OrderAllowed`.
//! Any refusal logs `OrderRefused` and returns the specific error; the transaction reverts, so a
//! refused order never reaches the book and a post-trade breach un-does the order it just made.

use crate::venue::{MarketInfo, Venue};
use pinocchio::program_error::ProgramError;
use pinocchio::msg;

use crate::builder::{self, Builder};
use crate::auth::{Authorized, authorize};
use crate::checks::{self, PreTrade};
use crate::errors::GuardError;
use crate::events::{self, OrderAllowed, OrderRefused, TAG_ORDER_ALLOWED, TAG_ORDER_REFUSED};
use crate::phoenix::Ctx;
use crate::seeds::COPY;
use crate::state::{self, CopyLink, CopyLinkExt, Limits, ROLE_COPY_ENGINE, ROLE_OPERATOR};
use crate::util::*;

/// What the instruction wants to do, already reduced to the fields the checks need.
pub struct Order {
    pub side: u8,
    pub base_lots: u64,
    pub price_ticks: Option<u64>,
}

pub fn refuse(limits: &Limits, caller: &[u8; 32], market: u64, err: GuardError, ts: i64) -> ProgramError {
    events::emit(
        TAG_ORDER_REFUSED,
        &OrderRefused { trader: limits.trader_account, caller: *caller, market, code: err.code(), ts },
    );
    msg!(err.name());
    err.into()
}

/// Load limits and bind them to the trader account in the transaction.
pub fn load_bound_limits(ctx: &Ctx) -> Result<Limits, ProgramError> {
    let limits = load_limits(ctx.limits)?;
    if &limits.trader_account != ctx.trader_account.key() {
        msg!("guard: limits belong to a different trader account");
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(limits)
}

/// Authorize the signer, emitting a refusal event if it is not an allowed caller.
pub fn authorize_or_refuse(
    ctx: &Ctx,
    limits: &Limits,
    market: u64,
    now: i64,
    allow_owner: bool,
) -> Result<Authorized, ProgramError> {
    match authorize(ctx.caller, ctx.caller_pda, limits, now, allow_owner)? {
        Ok(a) => Ok(a),
        Err(e) => Err(refuse(limits, ctx.caller.key(), market, e, now)),
    }
}

/// The follower's copy link passed as the one trailing account: program-owned, a real `["copy", follower, leader]` PDA,
/// and active. Anything else is 7002.
///
/// Cross-margin links are keyed by the account being traded. An isolated link (docs/14) is keyed by the wallet's PARENT
/// account while the copy engine trades the box (child): presenting it for the parent is 6019, for another child of the
/// same wallet 6020.
fn load_active_link(ctx: &Ctx) -> Result<(CopyLink, Option<CopyLinkExt>), GuardError> {
    let Some(acct) = ctx.extra.first() else { return Err(GuardError::CopyLinkInactive) };
    if acct.owner() != &crate::ID || acct.data_len() < CopyLink::LEN {
        return Err(GuardError::CopyLinkInactive);
    }
    let (link, ext): (CopyLink, Option<CopyLinkExt>) = {
        let d = acct.try_borrow_data().map_err(|_| GuardError::CopyLinkInactive)?;
        (state::load(&d, CopyLink::LEN).map_err(|_| GuardError::CopyLinkInactive)?, CopyLink::read_ext(&d))
    };
    if link.active == 0 {
        return Err(GuardError::CopyLinkInactive);
    }
    let isolated = ext.as_ref().is_some_and(|e| e.isolated == 1);
    let (keyed_by_traded, _) = pinocchio::pubkey::find_program_address(&[COPY, ctx.trader_account.key(), &link.leader_trader], &crate::ID);
    if &keyed_by_traded == acct.key() && &link.follower_trader == ctx.trader_account.key() {
        // The link is this account's own. Fine for a cross-margin link; an isolated link may only be used on its box.
        return if isolated { Err(GuardError::NotIsolatedChild) } else { Ok((link, None)) };
    }
    if isolated {
        // Is the traded account a child of the wallet the link is keyed by?
        let facts = crate::isolated::read_trader(ctx.trader_account).map_err(|_| GuardError::CopyLinkInactive)?;
        let parent = crate::isolated::phoenix_parent(&facts.authority, facts.pda_index);
        let (keyed_by_parent, _) = pinocchio::pubkey::find_program_address(&[COPY, &parent, &link.leader_trader], &crate::ID);
        if &keyed_by_parent == acct.key() && link.follower_trader == parent {
            let e = ext.expect("isolated implies ext");
            if &e.child_trader != ctx.trader_account.key() {
                return Err(GuardError::ChildMismatch);
            }
            return Ok((link, Some(e)));
        }
    }
    Err(GuardError::CopyLinkInactive)
}

/// Pyth cross-check (docs/09 D), run only while the session is closed and the owner switched it on.
/// A market with no feed configured is exempt (the owner chose which markets to cross-check).
fn pyth_stage(ctx: &Ctx, asset_id: u64, tick_size: u64, mark_ticks: u64, now: i64) -> Result<(), GuardError> {
    let Some((cfg_acc, price_acc)) = ctx.pyth else { return Err(GuardError::PythUnavailable) };
    if cfg_acc.owner() != &crate::ID || cfg_acc.data_len() < state::PythConfig::LEN {
        return Err(GuardError::PythUnavailable);
    }
    let cfg: state::PythConfig = {
        let d = cfg_acc.try_borrow_data().map_err(|_| GuardError::PythUnavailable)?;
        state::load(&d, state::PythConfig::LEN).map_err(|_| GuardError::PythUnavailable)?
    };
    if &cfg.trader_account != ctx.trader_account.key() {
        return Err(GuardError::PythUnavailable);
    }
    let Some(feed) = cfg.rules.feed_for(asset_id) else { return Ok(()) };
    if cfg.rules.max_drift_bps == 0 {
        return Ok(());
    }
    if price_acc.owner() != &crate::pyth::PYTH_RECEIVER {
        return Err(GuardError::PythUnavailable);
    }
    let price = {
        let d = price_acc.try_borrow_data().map_err(|_| GuardError::PythUnavailable)?;
        crate::pyth::parse_price_update_v2(&d).ok_or(GuardError::PythUnavailable)?
    };
    let bld = ctx.market().map_err(|_| GuardError::PythUnavailable)?.base_lots_decimals;
    let phoenix = crate::pyth::phoenix_micro_usd(mark_ticks, tick_size, bld).ok_or(GuardError::PythUnavailable)?;
    crate::pyth::check(&cfg.rules, feed, &price, phoenix, now)
}

/// Run a full risk-increasing order. `place` performs the Phoenix CPI.
pub fn run_guarded(
    ctx: &Ctx,
    order: &Order,
    place: impl FnOnce(&Ctx, Option<&Builder>) -> Result<(), ProgramError>,
) -> Result<(), ProgramError> {
    let mut limits = load_bound_limits(ctx)?;
    let (now, slot) = clock()?;
    let MarketInfo { asset_id, tick_size, .. } = ctx.market()?;
    let auth = authorize_or_refuse(ctx, &limits, asset_id, now, false)?;
    let caller = auth.caller_key;
    // keepers may only reduce risk / cancel; event signalers may only signal (neither may add risk)
    if auth.role == state::ROLE_KEEPER || auth.role == state::ROLE_EVENT {
        return Err(refuse(&limits, &caller, asset_id, GuardError::CallerNotAllowed, now));
    }
    let refuse_with = |l: &Limits, e: GuardError| refuse(l, &caller, asset_id, e, now);

    // A copy-engine caller must present an active copy link of this account (7002 otherwise):
    // the link is how its max-loss limit (7001) is enforced, so it cannot be omitted.
    let link = if auth.role == ROLE_COPY_ENGINE {
        match load_active_link(ctx) {
            Ok((link, ext)) => {
                // A box topped up by its owner may not be traded until the top-up has waited out the loosen delay.
                if ext.as_ref().is_some_and(|e| e.pending_top_up > 0 && now < e.top_up_ready_ts) {
                    return Err(refuse_with(&limits, GuardError::TopUpNotReady));
                }
                Some(link)
            }
            Err(e) => return Err(refuse_with(&limits, e)),
        }
    } else {
        None
    };
    let copy = link.as_ref().map(|l| (l.start_equity, l.max_loss_quote));

    // Flight builder fee passthrough. An operator caller may attach its builder accounts. A copy
    // link that names a leader operator *requires* them (7003): the follower agreed to that fee
    // at follow time, and the copy engine cannot skip paying the leader.
    let builder = match (&link, auth.role) {
        (Some(l), _) if l.leader_operator != [0u8; 32] => {
            let b = builder::load(&ctx.extra[1..], &l.leader_operator)?;
            match b {
                Some(b) if b.fee_bps == l.fee_bps => Some(b),
                Some(_) => return Err(ProgramError::InvalidAccountData),
                None => return Err(refuse_with(&limits, GuardError::CopyBuilderMissing)),
            }
        }
        (None, ROLE_OPERATOR) => builder::load(ctx.extra, &caller)?,
        _ => None,
    };

    // Stage 1: nothing read from the chain yet.
    let mut pre = PreTrade {
        asset_id,
        base_lots: order.base_lots,
        price_ticks: order.price_ticks,
        tick_size,
        mark_ticks: 0,
        mark_slot: 0,
        slot,
        now,
        equity: 0,
        caller_max_notional: auth.caller_max_notional,
        session_closed: ctx.session_closed(asset_id)?,
        copy,
    };
    if let Err(e) = checks::pre_static(&limits, &pre) {
        return Err(refuse_with(&limits, e));
    }

    // Stage 2: mark freshness and band, before any margin read (Phoenix rejects margin views on
    // a stale mark with its own error, which would hide ours).
    let mark = ctx.mark()?;
    pre.mark_ticks = mark.ticks;
    pre.mark_slot = mark.last_updated_slot;
    if let Err(e) = checks::pre_mark(&limits, &pre) {
        return Err(refuse_with(&limits, e));
    }

    if pre.session_closed && limits.pyth_on != 0 {
        if let Err(e) = pyth_stage(ctx, asset_id, tick_size, pre.mark_ticks, now) {
            return Err(refuse_with(&limits, e));
        }
    }

    // Stage 3: equity. The loss window opens at the first guarded order and rolls only when it
    // has run its course.
    let before = ctx.margin().map_err(|e| {
        if e == ProgramError::Custom(checks::PHOENIX_MARK_UNAVAILABLE) {
            refuse_with(&limits, GuardError::MarkPriceStale)
        } else {
            e
        }
    })?;
    pre.equity = before.equity;
    if checks::window_expired(&limits, now) {
        checks::roll_window(&mut limits, now, pre.equity);
    }
    if let Err(e) = checks::pre_loss(&limits, &pre) {
        return Err(refuse_with(&limits, e));
    }

    place(ctx, builder.as_ref())?;

    let after = ctx.margin()?;
    let position_value = ctx.position_value(asset_id)?;
    if let Err(e) = checks::post_trade(&limits, position_value, after.equity, pre.session_closed, now) {
        return Err(refuse_with(&limits, e));
    }

    limits.total_allowed = limits.total_allowed.saturating_add(1);
    save_limits(ctx.limits, &limits)?;
    events::emit(
        TAG_ORDER_ALLOWED,
        &OrderAllowed {
            trader: limits.trader_account,
            caller,
            market: asset_id,
            side: order.side,
            base_lots: order.base_lots,
            price: order.price_ticks.unwrap_or(0),
            ts: now,
        },
    );
    Ok(())
}
