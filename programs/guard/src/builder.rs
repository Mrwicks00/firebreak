//! Operator builder fees: wrap a guarded Phoenix order in Flight's `proxy_instruction`, so the
//! operator's registered Flight builder earns its fee. The guard never takes a fee and holds no
//! funds. The fee charged is the operator's own registered `fee_bps` (immutable once registered,
//! so a customer who allowlists the operator key knows the price), passed as Flight's fee
//! override; Flight enforces its global cap.
//!
//! Extra accounts after the Phoenix tail on an operator-caller order (8, or none for no fee):
//! `[operator_pda, flight_program, flight_global_state, builder_authority, builder_trader_account (w),
//!   flight_builder_state, collateral_transfer_authority, collateral_permission (w)]`.

use phoenix_rise::ix;
use phoenix_rise::ix::limit_order::{LimitOrderParams, create_place_limit_order_ix};
use phoenix_rise::ix::market_order::{MarketOrderParams, create_place_market_order_ix};
use phoenix_rise::ix::types::Instruction as RiseIx;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::{msg, seeds};
use solana_pubkey::Pubkey as SolKey;

use crate::phoenix::Ctx;
use crate::seeds::{GUARD, OPERATOR};
use crate::state::{self, Operator};

pub const BUILDER_EXTRA_ACCOUNTS: usize = 8;
/// Most trailing accounts an order may carry: copy link + builder accounts + Pyth pair.
/// Trailing Pyth accounts `[pyth_config, pyth_price]` (docs/09 D), stripped before the rest is parsed.
pub const PYTH_EXTRA_ACCOUNTS: usize = 2;
pub const MAX_ORDER_EXTRA: usize = 1 + BUILDER_EXTRA_ACCOUNTS + PYTH_EXTRA_ACCOUNTS;

pub struct Builder<'a> {
    pub flight_program: &'a AccountInfo,
    pub global_state: &'a AccountInfo,
    pub builder_authority: &'a AccountInfo,
    pub builder_trader_account: &'a AccountInfo,
    pub builder_state: &'a AccountInfo,
    pub ct_authority: &'a AccountInfo,
    pub permission: &'a AccountInfo,
    pub fee_bps: u16,
}

fn sk(k: &[u8; 32]) -> SolKey {
    SolKey::new_from_array(*k)
}

fn bad(m: &'static str) -> ProgramError {
    msg!(m);
    ProgramError::InvalidAccountData
}

/// Validate the operator's extra accounts. `None` when the operator sent none (no builder fee).
pub fn load<'a>(extra: &'a [AccountInfo], operator_key: &[u8; 32]) -> Result<Option<Builder<'a>>, ProgramError> {
    if extra.is_empty() {
        return Ok(None);
    }
    let [op, flight, gstate, bauth, btrader, bstate, ct, perm] = extra else {
        msg!("guard: operator builder accounts: expected 8");
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let (expected, _) = find_program_address(&[OPERATOR, operator_key], &crate::ID);
    if &expected != op.key() || op.owner() != &crate::ID || op.data_len() < Operator::LEN {
        return Err(bad("guard: not this operator's registration"));
    }
    let o: Operator = {
        let d = op.try_borrow_data()?;
        state::load(&d, Operator::LEN)?
    };
    if &o.authority != operator_key || &o.builder_code != bauth.key() {
        return Err(bad("guard: builder authority does not match the operator's registration"));
    }
    if flight.key() != &ix::flight::FLIGHT_PROGRAM_ID.to_bytes() {
        return Err(bad("guard: Flight program id mismatch"));
    }
    let want = |r: Result<SolKey, ix::PhoenixIxError>| r.map(|k| k.to_bytes()).map_err(|_| ProgramError::InvalidSeeds);
    if gstate.key() != &want(ix::flight::get_flight_global_state_address())?
        || bstate.key() != &want(ix::flight::get_flight_builder_state_address(&sk(bauth.key())))?
        || ct.key() != &want(ix::flight::get_flight_collateral_transfer_authority_address())?
    {
        return Err(bad("guard: Flight account address mismatch"));
    }
    // The permission account is Phoenix-owned (Flight itself checks its contents).
    if perm.owner() != &ix::PHOENIX_PROGRAM_ID.to_bytes() {
        return Err(bad("guard: Flight collateral permission not owned by Phoenix"));
    }
    Ok(Some(Builder {
        flight_program: flight,
        global_state: gstate,
        builder_authority: bauth,
        builder_trader_account: btrader,
        builder_state: bstate,
        ct_authority: ct,
        permission: perm,
        fee_bps: o.fee_bps,
    }))
}

impl<'a> Ctx<'a> {
    /// Wrap `inner` (a Phoenix instruction whose trader signer is the guard PDA) in Flight's
    /// proxy with the operator's fee, and invoke it signed by the guard PDA.
    fn invoke_via_flight(&self, b: &Builder<'a>, inner: &RiseIx) -> Result<(), ProgramError> {
        // Flight data: discriminant, Some(fee), inner data.
        let mut data = Vec::with_capacity(8 + 9 + inner.data.len());
        data.extend_from_slice(&ix::FlightInstruction::ProxyInstructionWithFeeOverride.discriminant());
        data.push(1);
        data.extend_from_slice(&(b.fee_bps as u64).to_le_bytes());
        data.extend_from_slice(&inner.data);

        // Every account the instruction names must be one we were handed; look them up by key.
        let mut pool: Vec<&'a AccountInfo> = vec![
            self.phoenix_program,
            self.log_authority,
            self.global_config,
            self.guard,
            self.trader_account,
            self.perp_asset_map,
            self.orderbook,
            self.spline_collection,
            b.global_state,
            b.builder_authority,
            b.builder_trader_account,
            b.builder_state,
            b.ct_authority,
            b.permission,
        ];
        pool.extend(self.global_trader_index.iter());
        pool.extend(self.active_trader_buffer.iter());
        let find = |k: &[u8; 32]| pool.iter().copied().find(|a| a.key() == k).ok_or(ProgramError::NotEnoughAccountKeys);

        let mut infos: Vec<&'a AccountInfo> = Vec::new();
        let mut flags: Vec<(bool, bool)> = Vec::new(); // (writable, signer)
        let mut push = |a: &'a AccountInfo, w: bool, s: bool| {
            infos.push(a);
            flags.push((w, s));
        };
        push(b.global_state, false, false);
        push(self.phoenix_program, false, false);
        push(b.builder_authority, false, false);
        push(b.builder_trader_account, true, false);
        push(b.builder_state, false, false);
        push(self.guard, false, false);
        for m in &inner.accounts {
            push(find(&m.pubkey.to_bytes())?, m.is_writable, m.is_signer);
        }
        push(b.ct_authority, false, false);
        push(b.permission, true, false);

        let metas: Vec<AccountMeta> = infos
            .iter()
            .zip(&flags)
            .map(|(a, (w, s))| AccountMeta::new(a.key(), *w, *s))
            .collect();
        let instruction = Instruction { program_id: b.flight_program.key(), accounts: &metas, data: &data };
        let bump = [self.guard_bump];
        let s = seeds!(GUARD, self.trader_account.key(), &bump);
        slice_invoke_signed(&instruction, &infos, &[Signer::from(&s)])
    }

    pub fn place_market_via(&self, b: &Builder<'a>, a: ix::cpi::phoenix::PlaceMarketOrderArgs) -> Result<(), ProgramError> {
        let mut p = MarketOrderParams::builder()
            .trader(sk(self.guard.key()))
            .trader_account(sk(self.trader_account.key()))
            .perp_asset_map(sk(self.perp_asset_map.key()))
            .orderbook(sk(self.orderbook.key()))
            .spline_collection(sk(self.spline_collection.key()))
            .global_trader_index(self.global_trader_index.iter().map(|x| sk(x.key())).collect::<Vec<_>>())
            .active_trader_buffer(self.active_trader_buffer.iter().map(|x| sk(x.key())).collect::<Vec<_>>())
            .side(a.side)
            .num_base_lots(a.num_base_lots)
            .min_base_lots_to_fill(a.min_base_lots_to_fill)
            .min_quote_lots_to_fill(a.min_quote_lots_to_fill)
            .self_trade_behavior(a.self_trade_behavior)
            .client_order_id(a.client_order_id)
            .order_flags(a.order_flags)
            .cancel_existing(a.cancel_existing);
        if let Some(v) = a.price_in_ticks {
            p = p.price_in_ticks(v);
        }
        if let Some(v) = a.num_quote_lots {
            p = p.num_quote_lots(v);
        }
        if let Some(v) = a.match_limit {
            p = p.match_limit(v);
        }
        if let Some(v) = a.last_valid_slot {
            p = p.last_valid_slot(v);
        }
        let inner = create_place_market_order_ix(p.build().map_err(|_| ProgramError::InvalidInstructionData)?)
            .map_err(|_| ProgramError::InvalidInstructionData)?;
        self.invoke_via_flight(b, &inner)
    }

    pub fn place_limit_via(&self, b: &Builder<'a>, a: ix::cpi::phoenix::PlaceLimitOrderArgs) -> Result<(), ProgramError> {
        let mut p = LimitOrderParams::builder()
            .trader(sk(self.guard.key()))
            .trader_account(sk(self.trader_account.key()))
            .perp_asset_map(sk(self.perp_asset_map.key()))
            .orderbook(sk(self.orderbook.key()))
            .spline_collection(sk(self.spline_collection.key()))
            .global_trader_index(self.global_trader_index.iter().map(|x| sk(x.key())).collect::<Vec<_>>())
            .active_trader_buffer(self.active_trader_buffer.iter().map(|x| sk(x.key())).collect::<Vec<_>>())
            .side(a.side)
            .price_in_ticks(a.price_in_ticks)
            .num_base_lots(a.num_base_lots)
            .self_trade_behavior(a.self_trade_behavior)
            .client_order_id(a.client_order_id)
            .order_flags(a.order_flags)
            .cancel_existing(a.cancel_existing);
        if let Some(v) = a.match_limit {
            p = p.match_limit(v);
        }
        if let Some(v) = a.last_valid_slot {
            p = p.last_valid_slot(v);
        }
        let inner = create_place_limit_order_ix(p.build().map_err(|_| ProgramError::InvalidInstructionData)?)
            .map_err(|_| ProgramError::InvalidInstructionData)?;
        self.invoke_via_flight(b, &inner)
    }
}
