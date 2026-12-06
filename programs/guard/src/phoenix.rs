//! Phoenix / Hawkeye plumbing: the shared account layout, mark/margin reads, and the signed CPIs.
//!
//! Account layout for every order-path instruction (tail = global_trader_index.., active_trader_buffer..):
//!  0 phoenix  1 hawkeye  2 log_authority  3 global_config  4 guard PDA  5 trader_account
//!  6 perp_asset_map  7 orderbook  8 spline_collection  9 caller (signer)  10 limits (w)  11 caller PDA  12.. tail

use phoenix_rise::accounts::orderbook::Orderbook;
use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;
use phoenix_rise::ix;
use phoenix_rise::ix::types::{CancelId, FifoOrderId, OrderFlags};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::{get_return_data, slice_invoke};
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::find_program_address;
use pinocchio::{msg, seeds};

use crate::errors::GuardError;
use crate::seeds::GUARD;

pub const FIXED: usize = 12;
/// Scratch sizing for the typed Phoenix CPI helpers.
pub const MAX_CPI_ACCOUNTS: usize = 16;

pub struct Ctx<'a> {
    pub phoenix_program: &'a AccountInfo,
    pub hawkeye_program: &'a AccountInfo,
    pub log_authority: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub guard: &'a AccountInfo,
    pub trader_account: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub orderbook: &'a AccountInfo,
    pub spline_collection: &'a AccountInfo,
    pub caller: &'a AccountInfo,
    pub limits: &'a AccountInfo,
    pub caller_pda: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
    pub extra: &'a [AccountInfo],
    /// `[pyth_config, pyth_price]` when the order ends with the trader's Pyth config PDA (stripped from `extra`).
    pub pyth: Option<(&'a AccountInfo, &'a AccountInfo)>,
    pub guard_bump: u8,
}

impl<'a> Ctx<'a> {
    pub fn load(accounts: &'a [AccountInfo], gti: u8, atb: u8) -> Result<Self, ProgramError> {
        Self::load_n(accounts, gti, atb, 0)
    }

    /// Like `load`, but allows up to `max_extra` trailing accounts after the Phoenix tail
    /// (exposed as `extra`): the copy link on order paths, link + system program on `follow`.
    pub fn load_n(accounts: &'a [AccountInfo], gti: u8, atb: u8, max_extra: usize) -> Result<Self, ProgramError> {
        let (gti, atb) = (gti as usize, atb as usize);
        let end = FIXED + gti + atb;
        if accounts.len() < end || accounts.len() > end + max_extra {
            msg!("guard: wrong account count");
            return Err(ProgramError::NotEnoughAccountKeys);
        }
        if accounts[0].key() != &ix::PHOENIX_PROGRAM_ID.to_bytes() {
            msg!("guard: Phoenix program id mismatch");
            return Err(ProgramError::IncorrectProgramId);
        }
        if accounts[1].key() != &ix::HAWKEYE_PROGRAM_ID.to_bytes() {
            msg!("guard: Hawkeye program id mismatch");
            return Err(ProgramError::IncorrectProgramId);
        }
        let (expected, guard_bump) = find_program_address(&[GUARD, accounts[5].key()], &crate::ID);
        if &expected != accounts[4].key() {
            msg!("guard: account is not this trader's guard PDA");
            return Err(GuardError::BadGuardPda.into());
        }
        // The orderbook decides which market the order hits; it must be Phoenix's own account.
        if accounts[7].owner() != &ix::PHOENIX_PROGRAM_ID.to_bytes() {
            msg!("guard: orderbook not owned by Phoenix");
            return Err(ProgramError::IllegalOwner);
        }
        // The session flag is read from the asset map, so it must be Phoenix's own account too.
        if accounts[6].owner() != &ix::PHOENIX_PROGRAM_ID.to_bytes() {
            msg!("guard: perp asset map not owned by Phoenix");
            return Err(ProgramError::IllegalOwner);
        }
        let mut extra = &accounts[end..];
        let mut pyth = None;
        if extra.len() >= crate::builder::PYTH_EXTRA_ACCOUNTS {
            let at = extra.len() - crate::builder::PYTH_EXTRA_ACCOUNTS;
            let (expected, _) = find_program_address(&[crate::seeds::PYTH, accounts[5].key()], &crate::ID);
            if &expected == extra[at].key() {
                pyth = Some((&extra[at], &extra[at + 1]));
                extra = &extra[..at];
            }
        }
        Ok(Self {
            phoenix_program: &accounts[0],
            hawkeye_program: &accounts[1],
            log_authority: &accounts[2],
            global_config: &accounts[3],
            guard: &accounts[4],
            trader_account: &accounts[5],
            perp_asset_map: &accounts[6],
            orderbook: &accounts[7],
            spline_collection: &accounts[8],
            caller: &accounts[9],
            limits: &accounts[10],
            caller_pda: &accounts[11],
            global_trader_index: &accounts[FIXED..FIXED + gti],
            active_trader_buffer: &accounts[FIXED + gti..end],
            extra,
            pyth,
            guard_bump,
        })
    }

    /// `(asset_id, tick_size_in_quote_lots_per_base_lot)` from the orderbook header.
    fn phoenix_market(&self) -> Result<(u64, u64), ProgramError> {
        let data = self.orderbook.try_borrow_data()?;
        let ob = Orderbook::try_from_account_bytes(&data).map_err(|_| ProgramError::InvalidAccountData)?;
        let h = ob.header();
        Ok((h.asset_id() as u64, h.tick_size_in_quote_lots_per_base_lot().as_inner()))
    }

    /// `base_lots_decimals` of the market (price conversion to USD).
    fn phoenix_base_lots_decimals(&self) -> Result<i8, ProgramError> {
        let data = self.orderbook.try_borrow_data()?;
        let ob = Orderbook::try_from_account_bytes(&data).map_err(|_| ProgramError::InvalidAccountData)?;
        Ok(ob.header().base_lots_decimals())
    }

    /// True when Phoenix itself has the asset in an after-hours session: a commodity/RWA market
    /// whose `is_commodities_after_hours` flag is set in the perp asset map. Crypto markets are
    /// never closed. Fails closed (error) if the asset is not in the map.
    fn phoenix_session_closed(&self, asset_id: u64) -> Result<bool, ProgramError> {
        let data = self.perp_asset_map.try_borrow_data()?;
        let map = PerpAssetMap::try_from_account_bytes(&data).map_err(|_| ProgramError::InvalidAccountData)?;
        for entry in map.iter() {
            let entry = entry.map_err(|_| ProgramError::InvalidAccountData)?;
            if entry.metadata.static_market_params().asset_id() as u64 == asset_id {
                let f = entry.metadata.asset_flags();
                return Ok(f.is_commodity && f.is_commodities_after_hours);
            }
        }
        msg!("guard: asset not in Phoenix asset map");
        Err(ProgramError::InvalidAccountData)
    }

    fn trader_view_infos(&self) -> Vec<&'a AccountInfo> {
        let mut v: Vec<&AccountInfo> = Vec::with_capacity(4 + self.global_trader_index.len() + self.active_trader_buffer.len());
        v.push(self.phoenix_program);
        v.push(self.global_config);
        v.extend(self.global_trader_index.iter());
        v.extend(self.active_trader_buffer.iter());
        v.push(self.perp_asset_map);
        v.push(self.trader_account);
        v
    }

    /// Mark/index price and their last-updated slots (Hawkeye `ViewBbo` return data).
    fn hawkeye_bbo(&self) -> Result<ix::hawkeye::ViewBboReturn, ProgramError> {
        let mut infos: Vec<&AccountInfo> = Vec::with_capacity(8 + self.global_trader_index.len() + self.active_trader_buffer.len());
        infos.push(self.phoenix_program);
        infos.push(self.global_config);
        infos.extend(self.global_trader_index.iter());
        infos.extend(self.active_trader_buffer.iter());
        infos.push(self.perp_asset_map);
        infos.push(self.orderbook);
        infos.push(self.spline_collection);
        let data = ix::HawkeyeInstruction::ViewBbo.discriminant();
        self.hawkeye::<ix::hawkeye::ViewBboReturn>(&infos, &data, "view_bbo")
    }

    fn hawkeye_margin(&self) -> Result<ix::hawkeye::ViewMarginReturn, ProgramError> {
        let infos = self.trader_view_infos();
        let data = ix::HawkeyeInstruction::ViewMargin.discriminant();
        self.hawkeye::<ix::hawkeye::ViewMarginReturn>(&infos, &data, "view_margin")
    }

    /// The trader's position in one asset (value in quote lots, signed).
    fn hawkeye_asset(&self, asset_id: u32) -> Result<ix::hawkeye::ViewAssetReturn, ProgramError> {
        let infos = self.trader_view_infos();
        let mut data = [0u8; 16];
        data[..8].copy_from_slice(&ix::HawkeyeInstruction::ViewMarginForAsset.discriminant());
        data[8..12].copy_from_slice(&asset_id.to_le_bytes());
        self.hawkeye::<ix::hawkeye::ViewAssetReturn>(&infos, &data, "view_margin_for_asset")
    }

    fn hawkeye<T: bytemuck::Pod>(&self, infos: &[&AccountInfo], data: &[u8], kind: &'static str) -> Result<T, ProgramError> {
        let metas: Vec<AccountMeta> = infos.iter().map(|a| AccountMeta::readonly(a.key())).collect();
        let instruction = Instruction { program_id: self.hawkeye_program.key(), accounts: &metas, data };
        slice_invoke(&instruction, infos)?;
        let rd = get_return_data().ok_or(ProgramError::InvalidAccountData)?;
        if rd.program_id() != &ix::HAWKEYE_PROGRAM_ID.to_bytes() {
            return Err(ProgramError::InvalidAccountData);
        }
        ix::hawkeye::decode_hawkeye_return::<T>(rd.as_slice(), kind).map_err(|_| ProgramError::InvalidAccountData)
    }

    // ---------- Phoenix CPIs, signed by the guard PDA ----------

    pub fn place_market(&self, a: ix::cpi::phoenix::PlaceMarketOrderArgs) -> Result<(), ProgramError> {
        let place = ix::cpi::phoenix::PlaceMarketOrder {
            phoenix_program: self.phoenix_program,
            log_authority: self.log_authority,
            global_config: self.global_config,
            trader: self.guard,
            trader_account: self.trader_account,
            perp_asset_map: self.perp_asset_map,
            global_trader_index: self.global_trader_index,
            active_trader_buffer: self.active_trader_buffer,
            orderbook: self.orderbook,
            spline_collection: self.spline_collection,
        };
        let bump = [self.guard_bump];
        let s = seeds!(GUARD, self.trader_account.key(), &bump);
        let mut scratch = ix::cpi::CpiScratch::<{ MAX_CPI_ACCOUNTS }, { ix::cpi::phoenix::PlaceMarketOrder::MAX_DATA_LEN }>::new(self.phoenix_program);
        place.invoke_signed(a, &[Signer::from(&s)], &mut scratch)
    }

    pub fn place_limit(&self, a: ix::cpi::phoenix::PlaceLimitOrderArgs) -> Result<(), ProgramError> {
        let place = ix::cpi::phoenix::PlaceLimitOrder {
            phoenix_program: self.phoenix_program,
            log_authority: self.log_authority,
            global_config: self.global_config,
            trader: self.guard,
            trader_account: self.trader_account,
            perp_asset_map: self.perp_asset_map,
            global_trader_index: self.global_trader_index,
            active_trader_buffer: self.active_trader_buffer,
            orderbook: self.orderbook,
            spline_collection: self.spline_collection,
        };
        let bump = [self.guard_bump];
        let s = seeds!(GUARD, self.trader_account.key(), &bump);
        let mut scratch = ix::cpi::CpiScratch::<{ MAX_CPI_ACCOUNTS }, { ix::cpi::phoenix::PlaceLimitOrder::MAX_DATA_LEN }>::new(self.phoenix_program);
        place.invoke_signed(a, &[Signer::from(&s)], &mut scratch)
    }

    pub fn cancel(&self, node_pointer: u32, price_in_ticks: u64, order_sequence_number: u64) -> Result<(), ProgramError> {
        let cancel = ix::cpi::phoenix::CancelOrdersById {
            phoenix_program: self.phoenix_program,
            log_authority: self.log_authority,
            global_config: self.global_config,
            trader: self.guard,
            trader_account: self.trader_account,
            perp_asset_map: self.perp_asset_map,
            global_trader_index: self.global_trader_index,
            active_trader_buffer: self.active_trader_buffer,
            orderbook: self.orderbook,
            spline_collection: self.spline_collection,
        };
        let id = CancelId { node_pointer, order_id: FifoOrderId { price_in_ticks, order_sequence_number } };
        let bump = [self.guard_bump];
        let s = seeds!(GUARD, self.trader_account.key(), &bump);
        let mut scratch = ix::cpi::CpiScratch::<{ MAX_CPI_ACCOUNTS }, { ix::cpi::phoenix::CancelOrdersById::MAX_DATA_LEN }>::new(self.phoenix_program);
        cancel.invoke_signed(ix::cpi::phoenix::CancelOrdersByIdArgs { order_ids: &[id] }, &[Signer::from(&s)], &mut scratch)
    }
}

/// Logs Phoenix's matching response (order id, fills) so clients and tests can read it.
pub fn log_matching_response(label: &str, phoenix_program: &AccountInfo) {
    use phoenix_rise::ix::return_data::decode_matching_engine_cpi_response;
    let Some(rd) = get_return_data() else { return };
    if rd.program_id() != phoenix_program.key() {
        return;
    }
    if let Ok(r) = decode_matching_engine_cpi_response(rd.as_slice()) {
        match r.order_id() {
            Some(id) => msg!(&format!(
                "guard: {label} matching response order_id_price_in_ticks={} order_sequence_number={} quote_in={} base_in={} quote_out={} base_out={} base_posted={}",
                id.price_in_ticks, id.order_sequence_number, r.num_quote_lots_in, r.num_base_lots_in, r.num_quote_lots_out, r.num_base_lots_out, r.num_base_lots_posted
            )),
            None => msg!(&format!(
                "guard: {label} matching response order_id=none quote_in={} base_in={} quote_out={} base_out={} base_posted={}",
                r.num_quote_lots_in, r.num_base_lots_in, r.num_quote_lots_out, r.num_base_lots_out, r.num_base_lots_posted
            )),
        }
    }
}

pub const FLAGS_NONE: OrderFlags = OrderFlags::None;
pub const FLAGS_REDUCE_ONLY: OrderFlags = OrderFlags::ReduceOnly;

impl crate::venue::Venue for Ctx<'_> {
    fn market(&self) -> Result<crate::venue::MarketInfo, ProgramError> {
        let (asset_id, tick_size) = self.phoenix_market()?;
        Ok(crate::venue::MarketInfo { asset_id, tick_size, base_lots_decimals: self.phoenix_base_lots_decimals()? })
    }
    fn session_closed(&self, asset_id: u64) -> Result<bool, ProgramError> {
        self.phoenix_session_closed(asset_id)
    }
    fn mark(&self) -> Result<crate::venue::Mark, ProgramError> {
        let b = self.hawkeye_bbo()?;
        Ok(crate::venue::Mark { ticks: b.mark_price_ticks, last_updated_slot: b.mark_price_last_updated_slot })
    }
    fn margin(&self) -> Result<crate::venue::Margin, ProgramError> {
        let m = self.hawkeye_margin()?;
        Ok(crate::venue::Margin { equity: m.effective_collateral_quote_lots, liquidatable: m.is_liquidatable != 0 })
    }
    fn position_value(&self, asset_id: u64) -> Result<i64, ProgramError> {
        Ok(self.hawkeye_asset(asset_id as u32)?.position_value_quote_lots)
    }
}
