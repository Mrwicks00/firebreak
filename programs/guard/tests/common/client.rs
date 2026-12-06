//! Test-side client for the guard: instruction builders, state readers, clock control, event
//! decoding. Mirrors the on-chain account order documented in each `ix/*.rs` file.
#![allow(dead_code)]

use borsh::BorshSerialize;
use guard::events::Key;
use guard::ix;
use guard::rules::Rules;
use guard::state::{Caller, Limits, MAX_MARKETS, WEEKEND_BLOCK};
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::error::InstructionError;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

use super::{prime_market, setup_context};

pub const T0: i64 = 1_800_000_000;
pub const DAY: i64 = 86_400;

pub fn guard_id() -> Pubkey {
    Pubkey::new_from_array(guard::ID)
}
pub fn limits_pda(trader: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::LIMITS, trader.as_ref()], &guard_id()).0
}
pub fn guard_pda(trader: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::GUARD, trader.as_ref()], &guard_id()).0
}
pub fn caller_pda(trader: &Pubkey, caller: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::CALLER, trader.as_ref(), caller.as_ref()], &guard_id()).0
}

pub fn data<T: BorshSerialize>(tag: u8, p: &T) -> Vec<u8> {
    let mut d = vec![tag];
    p.serialize(&mut d).unwrap();
    d
}

fn ixn(accounts: Vec<AccountMeta>, data: Vec<u8>) -> Instruction {
    Instruction { program_id: guard_id(), accounts, data }
}

/// Rules with the given `(asset_id, max_base_lots)` markets and generous other caps.
pub fn rules(markets: &[(u64, u64)]) -> Rules {
    let mut allowed = [0; MAX_MARKETS];
    let mut caps = [0; MAX_MARKETS];
    for (i, (a, c)) in markets.iter().enumerate() {
        allowed[i] = *a;
        caps[i] = *c;
    }
    Rules {
        allowed_markets: allowed,
        max_base_lots_per_order: caps,
        max_notional_usd: u64::MAX / 4,
        max_position_notional_usd: u64::MAX / 4,
        price_band_bps: 500,
        max_leverage_x100: 10_000,
        daily_loss_budget_quote: u64::MAX / 4,
        loss_window_secs: DAY as u32,
        weekend_mode: WEEKEND_BLOCK,
        weekend_max_leverage_x100: 200,
        cooloff_after_liq_secs: 0,
        event_max_leverage_x100: 0,
        event_window_cap_secs: 0,
        loosen_delay_secs: DAY as u32,
    }
}

pub fn init_limits_ix(owner: &Pubkey, trader: &Pubkey, rules: Rules) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(*trader, false),
            AccountMeta::new(limits_pda(trader), false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data(ix::INIT_LIMITS, &ix::init_limits::Params { rules }),
    )
}
pub fn tighten_ix(owner: &Pubkey, trader: &Pubkey, rules: Rules) -> Instruction {
    ixn(
        vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(limits_pda(trader), false)],
        data(ix::TIGHTEN_LIMITS, &ix::tighten_limits::Params { rules }),
    )
}
pub fn queue_loosen_ix(owner: &Pubkey, trader: &Pubkey, kind: u8, value: &[u8]) -> Instruction {
    let mut v = [0u8; 64];
    v[..value.len()].copy_from_slice(value);
    ixn(
        vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(limits_pda(trader), false)],
        data(ix::QUEUE_LOOSEN, &ix::queue_loosen::Params { kind, value: v }),
    )
}
fn owner_only(tag: u8, owner: &Pubkey, trader: &Pubkey) -> Instruction {
    ixn(
        vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(limits_pda(trader), false)],
        vec![tag],
    )
}
pub fn cancel_pending_ix(owner: &Pubkey, trader: &Pubkey) -> Instruction {
    owner_only(ix::CANCEL_PENDING, owner, trader)
}
pub fn pause_ix(owner: &Pubkey, trader: &Pubkey) -> Instruction {
    owner_only(ix::PAUSE, owner, trader)
}
pub fn unpause_ix(owner: &Pubkey, trader: &Pubkey) -> Instruction {
    owner_only(ix::UNPAUSE, owner, trader)
}
pub fn apply_pending_ix(trader: &Pubkey) -> Instruction {
    ixn(vec![AccountMeta::new(limits_pda(trader), false)], vec![ix::APPLY_PENDING])
}
pub fn register_caller_ix(owner: &Pubkey, trader: &Pubkey, caller: &Pubkey, role: u8, max_notional: u64, expires_ts: i64) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(limits_pda(trader), false),
            AccountMeta::new(caller_pda(trader, caller), false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data(
            ix::REGISTER_CALLER,
            &ix::register_caller::Params { caller: caller.to_bytes(), role, max_notional_usd: max_notional, expires_ts },
        ),
    )
}
pub fn remove_caller_ix(owner: &Pubkey, trader: &Pubkey, caller: &Pubkey) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(limits_pda(trader), false),
            AccountMeta::new(caller_pda(trader, caller), false),
        ],
        data(ix::REMOVE_CALLER, &ix::remove_caller::Params { caller: caller.to_bytes() }),
    )
}
pub fn revoke_ix(owner: &Pubkey, trader: &Pubkey, callers: &[Pubkey]) -> Instruction {
    let mut m = vec![AccountMeta::new(*owner, true), AccountMeta::new(limits_pda(trader), false)];
    m.extend(callers.iter().map(|c| AccountMeta::new(caller_pda(trader, c), false)));
    ixn(m, vec![ix::REVOKE])
}

// ---------- state / clock / events ----------

pub fn read_limits(ctx: &SdkLocalnetContext, trader: &Pubkey) -> Limits {
    let acct = ctx.svm.get_account(&limits_pda(trader)).expect("limits account exists");
    assert_eq!(acct.owner, guard_id(), "limits must be owned by the guard");
    guard::state::load(&acct.data, Limits::LEN).unwrap()
}
pub fn read_caller(ctx: &SdkLocalnetContext, trader: &Pubkey, caller: &Pubkey) -> Option<Caller> {
    let acct = ctx.svm.get_account(&caller_pda(trader, caller))?;
    if acct.lamports == 0 || acct.data.is_empty() {
        return None;
    }
    Some(guard::state::load(&acct.data, Caller::LEN).unwrap())
}
pub fn set_unix_time(ctx: &mut SdkLocalnetContext, ts: i64) {
    let mut c = ctx.svm.get_sysvar::<solana_clock::Clock>();
    c.unix_timestamp = ts;
    ctx.svm.set_sysvar(&c);
}
pub fn unix_time(ctx: &SdkLocalnetContext) -> i64 {
    ctx.svm.get_sysvar::<solana_clock::Clock>().unix_timestamp
}
pub fn advance(ctx: &mut SdkLocalnetContext, secs: i64) {
    let t = unix_time(ctx);
    set_unix_time(ctx, t + secs);
}

/// Decoded `[tag, body...]` guard events from `Program data:` log lines.
pub fn events(logs: &[String]) -> Vec<Vec<u8>> {
    use base64::Engine;
    logs.iter()
        .filter_map(|l| l.strip_prefix("Program data: "))
        .filter_map(|b| base64::engine::general_purpose::STANDARD.decode(b.trim()).ok())
        .collect()
}
pub fn events_with_tag(logs: &[String], tag: u8) -> Vec<Vec<u8>> {
    events(logs).into_iter().filter(|e| e.first() == Some(&tag)).collect()
}
pub fn decode<T: borsh::BorshDeserialize>(ev: &[u8]) -> T {
    borsh::from_slice(&ev[1..]).expect("event body decodes")
}

/// The `InstructionError` of the failing instruction, if the transaction failed that way.
pub fn ix_error<T>(r: &Result<T, FailedMeta>) -> Option<InstructionError> {
    match r {
        Err(f) => match &f.err {
            TransactionError::InstructionError(_, e) => Some(e.clone()),
            _ => None,
        },
        Ok(_) => None,
    }
}
pub type FailedMeta = litesvm::types::FailedTransactionMetadata;

pub fn custom(code: u32) -> InstructionError {
    InstructionError::Custom(code)
}

/// Context with the market primed and a realistic unix time (the VM starts at 0, which the
/// guard treats as "window unset").
pub fn setup() -> Option<(SdkLocalnetContext, Pubkey)> {
    let (mut ctx, id) = setup_context()?;
    prime_market(&mut ctx);
    set_unix_time(&mut ctx, T0);
    Some((ctx, id))
}

pub fn key(p: &Pubkey) -> Key {
    p.to_bytes()
}

// ---------- order path ----------

use guard::ix::{guarded_cancel, guarded_limit_order, guarded_market_order, snapshot_equity};
use phoenix_rise::ix::delegate_trader::{DelegateTraderParams, create_delegate_trader_ix};
use phoenix_rise::ix::types::{SelfTradeBehavior, Side};

/// Hand the trader's Phoenix position authority to the guard PDA (owner signs, on Phoenix).
pub fn delegate_to_guard(ctx: &mut SdkLocalnetContext, actor: &str) {
    let trader = ctx.actor_trader(actor);
    let params = DelegateTraderParams::builder()
        .trader_wallet(ctx.actor_pubkey(actor))
        .trader_account(trader)
        .new_position_authority(guard_pda(&trader))
        .build()
        .expect("delegate params");
    let ix = create_delegate_trader_ix(params).expect("delegate ix");
    ctx.send_instructions(vec![ix.into()], "payer", "delegate-to-guard");
}

/// Order-path accounts (layout in `src/phoenix.rs`): the example's market metas with the trader
/// signer swapped for the guard PDA, and caller / limits / caller PDA inserted before the tail.
pub fn order_accounts(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, caller: &Pubkey) -> Vec<AccountMeta> {
    let a = ctx.actor(actor);
    let market = ctx.market(symbol);
    let base = super::market_account_metas(ctx, &a, &market);
    let trader = ctx.actor_trader(actor);
    let mut m: Vec<AccountMeta> = base[..9].to_vec();
    m[4] = AccountMeta::new_readonly(guard_pda(&trader), false);
    m.push(AccountMeta::new_readonly(*caller, true));
    m.push(AccountMeta::new(limits_pda(&trader), false));
    m.push(AccountMeta::new_readonly(caller_pda(&trader, caller), false));
    m.extend_from_slice(&base[9..]);
    m
}

pub fn counts(ctx: &SdkLocalnetContext) -> (u8, u8) {
    (super::global_trader_index_count(ctx), super::active_trader_buffer_count(ctx))
}

pub fn market_params(ctx: &SdkLocalnetContext, side: Side, price_in_ticks: Option<u64>, lots: u64) -> guarded_market_order::Params {
    let (g, a) = counts(ctx);
    guarded_market_order::Params {
        side,
        price_in_ticks,
        num_base_lots: lots,
        num_quote_lots: None,
        min_base_lots_to_fill: 0,
        min_quote_lots_to_fill: 0,
        self_trade_behavior: SelfTradeBehavior::CancelProvide,
        match_limit: None,
        client_order_id: 1,
        last_valid_slot: None,
        cancel_existing: false,
        global_trader_index_count: g,
        active_trader_buffer_count: a,
    }
}

pub fn market_order_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, caller: &Pubkey, p: guarded_market_order::Params) -> Instruction {
    ixn(order_accounts(ctx, actor, symbol, caller), data(ix::GUARDED_MARKET_ORDER, &p))
}
pub fn reduce_only_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, caller: &Pubkey, p: guarded_market_order::Params) -> Instruction {
    ixn(order_accounts(ctx, actor, symbol, caller), data(ix::GUARDED_REDUCE_ONLY, &p))
}
pub fn limit_order_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, caller: &Pubkey, side: Side, price: u64, lots: u64) -> Instruction {
    let (g, a) = counts(ctx);
    let p = guarded_limit_order::Params {
        side,
        price_in_ticks: price,
        num_base_lots: lots,
        self_trade_behavior: SelfTradeBehavior::CancelProvide,
        match_limit: None,
        client_order_id: 2,
        last_valid_slot: None,
        cancel_existing: false,
        global_trader_index_count: g,
        active_trader_buffer_count: a,
    };
    ixn(order_accounts(ctx, actor, symbol, caller), data(ix::GUARDED_LIMIT_ORDER, &p))
}
pub fn cancel_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, caller: &Pubkey, price: u64, seq: u64) -> Instruction {
    let (g, a) = counts(ctx);
    let p = guarded_cancel::Params {
        node_pointer: 0,
        price_in_ticks: price,
        order_sequence_number: seq,
        global_trader_index_count: g,
        active_trader_buffer_count: a,
    };
    ixn(order_accounts(ctx, actor, symbol, caller), data(ix::GUARDED_CANCEL, &p))
}
pub fn snapshot_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, payer: &Pubkey) -> Instruction {
    let (g, a) = counts(ctx);
    ixn(
        order_accounts(ctx, actor, symbol, payer),
        data(ix::SNAPSHOT_EQUITY, &snapshot_equity::Params { global_trader_index_count: g, active_trader_buffer_count: a }),
    )
}

pub fn trigger_cooloff_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, payer: &Pubkey) -> Instruction {
    use guard::ix::trigger_cooloff;
    let (g, a) = counts(ctx);
    ixn(
        order_accounts(ctx, actor, symbol, payer),
        data(ix::TRIGGER_COOLOFF, &trigger_cooloff::Params { global_trader_index_count: g, active_trader_buffer_count: a }),
    )
}

/// Asset id and tick size of a fixture market, read from its orderbook account.
pub fn market_info(ctx: &SdkLocalnetContext, symbol: &str) -> (u64, u64) {
    use phoenix_rise::accounts::orderbook::Orderbook;
    let m = ctx.market(symbol);
    let pk: Pubkey = m.orderbook.parse().unwrap();
    let acct = ctx.svm.get_account(&pk).unwrap();
    let ob = Orderbook::try_from_account_bytes(&acct.data).unwrap();
    (ob.header().asset_id() as u64, ob.header().tick_size_in_quote_lots_per_base_lot().as_inner())
}

pub fn parse_field(logs: &[String], needle: &str, key: &str) -> Option<u64> {
    let l = logs.iter().find(|l| l.contains(needle))?;
    let rest = &l[l.find(key)? + key.len()..];
    rest.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok()
}

/// Owner withdraws collateral straight from Phoenix (shrinks equity for leverage tests).
pub fn withdraw_collateral(ctx: &mut SdkLocalnetContext, actor: &str, amount: u64) {
    use phoenix_rise::ix::withdraw_funds::{WithdrawFundsParams, create_withdraw_funds_ix};
    let a = ctx.actor(actor);
    let addr = &ctx.fixture.addresses;
    let p = WithdrawFundsParams::builder()
        .trader(ctx.actor_pubkey(actor))
        .trader_account(ctx.actor_trader(actor))
        .perp_asset_map(addr.perp_asset_map.parse().unwrap())
        .global_vault(addr.global_vault.parse().unwrap())
        .trader_token_account(a.phoenix_token_account.parse().unwrap())
        .global_trader_index(addr.global_trader_index.iter().map(|s| s.parse().unwrap()).collect())
        .active_trader_buffer(addr.active_trader_buffer.iter().map(|s| s.parse().unwrap()).collect())
        .withdraw_queue(addr.withdraw_queue.parse().unwrap())
        .amount(amount)
        .build()
        .expect("withdraw params");
    let ix = create_withdraw_funds_ix(p).expect("withdraw ix");
    ctx.send_instructions(vec![ix.into()], "payer", "withdraw-collateral");
}

// ---------- Phoenix session state (weekend mode) ----------

/// Put `symbol`'s Phoenix session flags in the perp asset map: `commodity` = RWA/stock-style
/// market, `after_hours` = Phoenix has the session closed. The flag byte is located by
/// probing the entry's own bytes through Phoenix's decoder, so no layout offsets are hardcoded.
pub fn set_session(ctx: &mut SdkLocalnetContext, symbol: &str, commodity: bool, after_hours: bool) {
    use phoenix_rise::accounts::perp_asset_map::PerpAssetMap;
    let map_key = order_accounts(ctx, "taker0", symbol, &Pubkey::default())[6].pubkey;
    let mut acct = ctx.svm.get_account(&map_key).expect("asset map");
    let (asset, _) = market_info(ctx, symbol);
    let flags_of = |data: &[u8]| {
        // None when a probe byte corrupts the entry (the asset no longer decodes)
        let map = PerpAssetMap::try_from_account_bytes(data).ok()?;
        let e = map
            .iter()
            .filter_map(|e| e.ok())
            .find(|e| e.metadata.static_market_params().asset_id() as u64 == asset)?;
        Some((e.metadata.asset_flags().bits, e.metadata.as_bytes().to_vec()))
    };
    let (bits, layout) = flags_of(&acct.data).expect("asset in map");
    let start = acct.data.windows(layout.len()).position(|w| w == layout.as_slice()).expect("entry bytes");
    let mut off = None;
    for i in 0..layout.len() {
        let mut probe = acct.data.clone();
        probe[start + i] ^= 0b1000_0000;
        if flags_of(&probe).is_some_and(|(b2, _)| b2 != bits) {
            off = Some(start + i);
            break;
        }
    }
    let off = off.expect("asset_flags byte");
    let mut b = acct.data[off] & !0b101;
    if commodity {
        b |= 0b001;
    }
    if after_hours {
        b |= 0b100;
    }
    acct.data[off] = b;
    ctx.svm.set_account(map_key, acct).expect("write asset map");
}

// ---------- copy trading ----------

pub const FOLLOWER_DELAY: u32 = 259_200;

pub fn copy_link_pda(follower: &Pubkey, leader: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::COPY, follower.as_ref(), leader.as_ref()], &guard_id()).0
}

pub fn follow_ix(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, owner: &Pubkey, leader: &Pubkey, ratio: u16, max_loss: u64) -> Instruction {
    follow_ix_op(ctx, actor, symbol, owner, leader, ratio, max_loss, None)
}

/// `follow` agreeing to pay `leader_operator`'s registered fee on copied orders.
#[allow(clippy::too_many_arguments)]
pub fn follow_ix_op(ctx: &SdkLocalnetContext, actor: &str, symbol: &str, owner: &Pubkey, leader: &Pubkey, ratio: u16, max_loss: u64, leader_operator: Option<&Pubkey>) -> Instruction {
    let (g, a) = counts(ctx);
    let trader = ctx.actor_trader(actor);
    let mut m = order_accounts(ctx, actor, symbol, owner);
    m[9] = AccountMeta::new(*owner, true);
    m.push(AccountMeta::new(copy_link_pda(&trader, leader), false));
    m.push(AccountMeta::new_readonly(Pubkey::default(), false));
    if let Some(op) = leader_operator {
        m.push(AccountMeta::new_readonly(operator_pda(op), false));
    }
    ixn(
        m,
        data(
            ix::FOLLOW,
            &ix::follow::Params {
                global_trader_index_count: g,
                active_trader_buffer_count: a,
                leader_trader: leader.to_bytes(),
                size_ratio_bps: ratio,
                max_loss_quote: max_loss,
                leader_operator: leader_operator.map(|k| k.to_bytes()).unwrap_or([0; 32]),
            },
        ),
    )
}

pub fn unfollow_ix(owner: &Pubkey, trader: &Pubkey, leader: &Pubkey) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new_readonly(limits_pda(trader), false),
            AccountMeta::new(copy_link_pda(trader, leader), false),
        ],
        data(ix::UNFOLLOW, &ix::unfollow::Params { leader_trader: leader.to_bytes() }),
    )
}

pub fn read_link(ctx: &SdkLocalnetContext, follower: &Pubkey, leader: &Pubkey) -> Option<guard::state::CopyLink> {
    let acct = ctx.svm.get_account(&copy_link_pda(follower, leader))?;
    if acct.data.is_empty() {
        return None;
    }
    assert_eq!(acct.owner, guard_id());
    Some(guard::state::load(&acct.data, guard::state::CopyLink::LEN).unwrap())
}

// ---------- operator mode ----------

pub const OP_CAP_BPS: u64 = 100;

pub fn operator_pda(operator: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::OPERATOR, operator.as_ref()], &guard_id()).0
}

/// Quote-lot collateral recorded in a Phoenix trader account (fees move this).
pub fn collateral_of(ctx: &SdkLocalnetContext, trader: &Pubkey) -> i64 {
    use phoenix_rise::accounts::trader::TraderHeader;
    let acct = ctx.svm.get_account(trader).expect("trader account");
    TraderHeader::try_from_account_bytes(&acct.data).unwrap().state().quote_lot_collateral.as_inner()
}

pub fn register_operator_ix(operator: &Pubkey, builder_code: &Pubkey, fee_bps: u16) -> Instruction {
    let mut name = [0u8; 32];
    name[..8].copy_from_slice(b"operator");
    ixn(
        vec![
            AccountMeta::new(*operator, true),
            AccountMeta::new(operator_pda(operator), false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data(ix::REGISTER_OPERATOR, &ix::register_operator::Params { builder_code: builder_code.to_bytes(), fee_bps, name }),
    )
}

/// The 8 trailing accounts of an operator order that earns a builder fee.
pub fn builder_extras(ctx: &SdkLocalnetContext, operator: &Pubkey, builder: &phoenix_rise_litesvm_test::FixtureActor) -> Vec<AccountMeta> {
    use phoenix_rise::ix::flight::*;
    let bauth: Pubkey = builder.pubkey.parse().unwrap();
    let btrader: Pubkey = builder.trader_account.parse().unwrap();
    let root: Pubkey = ctx.metadata().unwrap().keys().current_authorities.root_authority.parse().unwrap();
    vec![
        AccountMeta::new_readonly(operator_pda(operator), false),
        AccountMeta::new_readonly(FLIGHT_PROGRAM_ID, false),
        AccountMeta::new_readonly(get_flight_global_state_address().unwrap(), false),
        AccountMeta::new_readonly(bauth, false),
        AccountMeta::new(btrader, false),
        AccountMeta::new_readonly(get_flight_builder_state_address(&bauth).unwrap(), false),
        AccountMeta::new_readonly(get_flight_collateral_transfer_authority_address().unwrap(), false),
        AccountMeta::new(get_flight_authorized_collateral_transfer_permission_address(&root).unwrap(), false),
    ]
}

/// Grant Flight's collateral-transfer authority Phoenix's collateral permission (bit 15), as the
/// SDK builder fixture does; the default fixture used here does not have it.
pub fn grant_flight_permission(ctx: &mut SdkLocalnetContext) {
    use phoenix_rise::ix::admin::{ExchangeAdminBuilder, PermissionConfig};
    let payer = ctx.signer_pubkey("payer");
    let admin = ExchangeAdminBuilder::new(payer);
    let fa = phoenix_rise::ix::flight::get_flight_collateral_transfer_authority_address().unwrap();
    let create = admin.create_permission(payer, fa).unwrap();
    ctx.send_instructions(vec![create.into()], "payer", "flight-permission-create");
    let set = admin
        .set_permission(fa, PermissionConfig { permission: 1u64 << 15, expires_at_timestamp: None, allowed_signer_actions: None })
        .unwrap();
    ctx.send_instructions(vec![set.into()], "payer", "flight-permission-set");
}

// ---------- Pyth cross-check (docs/09 D) ----------

pub fn pyth_pda(trader: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::PYTH, trader.as_ref()], &guard_id()).0
}
pub fn set_pyth_ix(owner: &Pubkey, trader: &Pubkey, rules: guard::state::PythRules) -> Instruction {
    ixn(
        vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new(limits_pda(trader), false),
            AccountMeta::new(pyth_pda(trader), false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data(ix::SET_PYTH, &ix::set_pyth::Params { rules }),
    )
}
pub fn apply_pyth_ix(trader: &Pubkey) -> Instruction {
    ixn(vec![AccountMeta::new(limits_pda(trader), false), AccountMeta::new(pyth_pda(trader), false)], vec![ix::APPLY_PYTH])
}

// ---------- event-risk mode (docs/09 A) ----------

pub fn set_event_risk_ix(signer: &Pubkey, trader: &Pubkey, until_ts: i64) -> Instruction {
    ixn(
        vec![
            AccountMeta::new_readonly(*signer, true),
            AccountMeta::new(limits_pda(trader), false),
            AccountMeta::new_readonly(caller_pda(trader, signer), false),
        ],
        data(ix::SET_EVENT_RISK, &ix::set_event_risk::Params { until_ts }),
    )
}
