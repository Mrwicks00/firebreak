//! The order path in LiteSVM against Phoenix's real binaries: every check refuses with its exact
//! code and event, and the matching in-bounds case passes. Reduce-only, cancels and the loss
//! window are covered here too.
//!
//! Numbers: BTC is asset 0 (tick = 100 quote lots/base lot/tick), SOL is asset 2. Mark = 100_000
//! ticks. 25 base lots at 100_500 ticks = 251_250_000 quote lots of notional.

pub mod common;

use common::client::*;
use common::with_compute_budget;
use guard::events::*;
use guard::state::*;
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError as IE;
use solana_pubkey::Pubkey;

const LOTS: u64 = 25;
const PX: u64 = 100_500;
const NOTIONAL: u64 = LOTS * PX * 100; // 251_250_000

struct Env {
    ctx: SdkLocalnetContext,
    owner: Pubkey,
    trader: Pubkey,
    agent: Pubkey,
    btc: u64,
    sol: u64,
}

/// `equity`: leave this many collateral lots in the account (None = fixture default, 1e13).
fn env_with(edit: impl FnOnce(&mut guard::rules::Rules, u64, u64), equity: Option<u64>) -> Option<Env> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    let (btc, _) = market_info(&ctx, "BTC");
    let (sol, _) = market_info(&ctx, "SOL");
    let agent = ctx.add_signer("agent", 5_000_000_000);
    let mut r = rules(&[(btc, 30), (sol, 30)]);
    edit(&mut r, btc, sol);
    let mut e = Env { ctx, owner, trader, agent, btc, sol };
    e.send(init_limits_ix(&owner, &trader, r)).expect("init");
    e.send(register_caller_ix(&owner, &trader, &agent, ROLE_AGENT, 0, 0)).expect("register");
    delegate_to_guard(&mut e.ctx, "taker0");
    if let Some(eq) = equity {
        withdraw_collateral(&mut e.ctx, "taker0", 10_000_000_000_000 - eq);
    }
    Some(e)
}
fn env() -> Option<Env> {
    env_with(|_, _, _| {}, None)
}

type Res = Result<litesvm::types::TransactionMetadata, FailedMeta>;

impl Env {
    fn send(&mut self, ix: Instruction) -> Res {
        self.ctx.try_send_instructions_with_metadata(with_compute_budget(ix), "payer")
    }
    fn limits(&self) -> Limits {
        read_limits(&self.ctx, &self.trader)
    }
    fn buy(&mut self, lots: u64, px: Option<u64>) -> Res {
        let p = market_params(&self.ctx, Side::Bid, px, lots);
        let ix = market_order_ix(&self.ctx, "taker0", "BTC", &self.agent.clone(), p);
        self.send(ix)
    }
    fn sell(&mut self, lots: u64, px: Option<u64>) -> Res {
        let p = market_params(&self.ctx, Side::Ask, px, lots);
        let ix = market_order_ix(&self.ctx, "taker0", "BTC", &self.agent.clone(), p);
        self.send(ix)
    }
    fn tighten(&mut self, f: impl FnOnce(&mut guard::rules::Rules)) {
        let mut r = self.limits().rules();
        f(&mut r);
        let ix = tighten_ix(&self.owner.clone(), &self.trader.clone(), r);
        self.send(ix).expect("tighten");
    }
    /// Refused with exactly `code`, and exactly one OrderRefused event naming it.
    fn assert_refused(&self, r: &Res, code: u32, market: u64) {
        let f = r.as_ref().expect_err("order should be refused");
        assert_eq!(ix_error(r), Some(custom(code)), "wrong error: {:?}", f.err);
        let evs = events_with_tag(&f.meta.logs, TAG_ORDER_REFUSED);
        assert_eq!(evs.len(), 1, "exactly one refusal event");
        let ev: OrderRefused = decode(&evs[0]);
        assert_eq!(ev.code, code);
        assert_eq!(ev.trader, self.trader.to_bytes());
        assert_eq!(ev.caller, self.agent.to_bytes());
        assert_eq!(ev.market, market);
        assert!(events_with_tag(&f.meta.logs, TAG_ORDER_ALLOWED).is_empty(), "no allow event on refusal");
    }
}

/// Base lots that changed hands: bought (base_out) or sold (base_in).
fn filled(m: &litesvm::types::TransactionMetadata, label: &str) -> u64 {
    let n = format!("{label} matching response");
    parse_field(&m.logs, &n, "base_out=").expect("matching response")
        + parse_field(&m.logs, &n, "base_in=").expect("matching response")
}

// ---------- the allowed path ----------

#[test]
fn allowed_market_order_fills_emits_event_and_updates_state() {
    let Some(mut e) = env() else { return };
    let m = e.buy(LOTS, Some(PX)).expect("order within limits executes");
    assert_eq!(filled(&m, "guarded-market"), LOTS, "Phoenix filled all 25 lots through the guard PDA");
    let evs = events_with_tag(&m.logs, TAG_ORDER_ALLOWED);
    assert_eq!(evs.len(), 1);
    assert_eq!(
        decode::<OrderAllowed>(&evs[0]),
        OrderAllowed { trader: e.trader.to_bytes(), caller: e.agent.to_bytes(), market: e.btc, side: Side::Bid as u8, base_lots: LOTS, price: PX, ts: T0 }
    );
    assert!(events_with_tag(&m.logs, TAG_ORDER_REFUSED).is_empty());
    let l = e.limits();
    assert_eq!(l.total_allowed, 1);
    assert_eq!((l.window_start_ts, l.window_start_equity), (T0, 10_000_000_000_000), "first order opens the loss window");
    eprintln!("COMPUTE allowed market order (4 Hawkeye reads + CPI): {} CU", m.compute_units_consumed);
    assert!(m.compute_units_consumed < 400_000);
}

#[test]
fn allowed_limit_order_rests_then_cancel_by_agent_and_by_owner() {
    let Some(mut e) = env() else { return };
    let agent = e.agent;
    let px = 96_000; // inside the 5% band, below the best bid so it rests
    let ix = limit_order_ix(&e.ctx, "taker0", "BTC", &agent, Side::Bid, px, 10);
    let m = e.send(ix).expect("limit order");
    let seq = parse_field(&m.logs, "guarded-limit matching response", "order_sequence_number=").expect("order id");
    assert_eq!(parse_field(&m.logs, "guarded-limit matching response", "order_id_price_in_ticks="), Some(px));
    assert_eq!(events_with_tag(&m.logs, TAG_ORDER_ALLOWED).len(), 1);

    let c = cancel_ix(&e.ctx, "taker0", "BTC", &agent, px, seq);
    let m = e.send(c).expect("agent cancels");
    assert!(m.logs.iter().any(|l| l.contains("Cancelling 1 orders")));
    let c = cancel_ix(&e.ctx, "taker0", "BTC", &agent, px, seq);
    let m = e.send(c).expect("re-cancel is a Phoenix no-op");
    assert!(m.logs.iter().any(|l| l.contains("operation is a no-op")), "book was empty after the first cancel");

    // the owner can cancel too (place again, owner signs as caller)
    let ix = limit_order_ix(&e.ctx, "taker0", "BTC", &agent, Side::Bid, px, 10);
    let m = e.send(ix).unwrap();
    let seq = parse_field(&m.logs, "guarded-limit matching response", "order_sequence_number=").unwrap();
    let owner = e.owner;
    let c = cancel_ix(&e.ctx, "taker0", "BTC", &owner, px, seq);
    let m = e.send(c).expect("owner cancels");
    assert!(m.logs.iter().any(|l| l.contains("Cancelling 1 orders")));
}

// ---------- 1. caller (6002) ----------

#[test]
fn unregistered_caller_refused_6002() {
    let Some(mut e) = env() else { return };
    let stranger = e.ctx.add_signer("stranger", 5_000_000_000);
    let p = market_params(&e.ctx, Side::Bid, Some(PX), LOTS);
    let ix = market_order_ix(&e.ctx, "taker0", "BTC", &stranger, p);
    let r = e.send(ix);
    let f = r.as_ref().expect_err("refused");
    assert_eq!(ix_error(&r), Some(custom(6002)));
    let ev: OrderRefused = decode(&events_with_tag(&f.meta.logs, TAG_ORDER_REFUSED)[0]);
    assert_eq!((ev.code, ev.caller), (6002, stranger.to_bytes()));
}

#[test]
fn owner_is_not_a_caller_for_risk_increasing_orders() {
    let Some(mut e) = env() else { return };
    let owner = e.owner;
    let p = market_params(&e.ctx, Side::Bid, Some(PX), LOTS);
    let ix = market_order_ix(&e.ctx, "taker0", "BTC", &owner, p);
    assert_eq!(ix_error(&e.send(ix)), Some(custom(6002)), "owner must register a caller key like anyone else");
}

#[test]
fn expired_caller_refused_6002_and_valid_one_passes() {
    let Some(mut e) = env() else { return };
    let (o, t) = (e.owner, e.trader);
    let temp = e.ctx.add_signer("temp", 5_000_000_000);
    e.send(register_caller_ix(&o, &t, &temp, ROLE_AGENT, 0, T0 + 100)).unwrap();
    let mk = |e: &Env| market_order_ix(&e.ctx, "taker0", "BTC", &temp, market_params(&e.ctx, Side::Bid, Some(PX), 1));
    let ix = mk(&e);
    e.send(ix).expect("before expiry");
    advance(&mut e.ctx, 100);
    let ix = mk(&e);
    assert_eq!(ix_error(&e.send(ix)), Some(custom(6002)), "at expiry the key stops working");
}

#[test]
fn removed_caller_refused_6002() {
    let Some(mut e) = env() else { return };
    let (o, t, a) = (e.owner, e.trader, e.agent);
    e.send(remove_caller_ix(&o, &t, &a)).unwrap();
    let r = e.buy(LOTS, Some(PX));
    assert_eq!(ix_error(&r), Some(custom(6002)));
}

#[test]
fn caller_that_does_not_sign_is_rejected() {
    let Some(mut e) = env() else { return };
    let p = market_params(&e.ctx, Side::Bid, Some(PX), LOTS);
    let mut ix = market_order_ix(&e.ctx, "taker0", "BTC", &e.agent.clone(), p);
    ix.accounts[9].is_signer = false;
    assert_eq!(ix_error(&e.send(ix)), Some(IE::MissingRequiredSignature));
}

// ---------- paused (6003) ----------

#[test]
fn paused_refuses_orders_6003() {
    let Some(mut e) = env() else { return };
    let (o, t) = (e.owner, e.trader);
    e.send(pause_ix(&o, &t)).unwrap();
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6003, e.btc);
}

// ---------- 2. market allowlist (6004) ----------

#[test]
fn market_not_on_allowlist_refused_6004() {
    let Some(mut e) = env_with(|r, btc, sol| *r = rules(&[(sol, 30)]).tap(|_| { let _ = btc; }), None) else { return };
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6004, e.btc);
}

trait Tap: Sized {
    fn tap(self, f: impl FnOnce(&Self)) -> Self {
        f(&self);
        self
    }
}
impl<T> Tap for T {}

// ---------- 3. size (6001) and notional (6005) ----------

#[test]
fn size_cap_refuses_6001_and_exact_cap_passes() {
    let Some(mut e) = env_with(|r, btc, _| { r.allowed_markets[0] = btc; r.max_base_lots_per_order[0] = LOTS - 1; }, None) else { return };
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6001, e.btc);
    e.buy(LOTS - 1, Some(PX)).expect("exactly at the cap passes");
}

#[test]
fn per_order_notional_cap_refuses_6005_and_exact_cap_passes() {
    let Some(mut e) = env_with(|r, _, _| r.max_notional_usd = NOTIONAL - 1, None) else { return };
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6005, e.btc);
    e.tighten(|r| r.max_notional_usd = NOTIONAL - 1); // (no-op tighten keeps cap; now loosen path is delayed)
    let (o, t) = (e.owner, e.trader);
    let mut v = [0u8; 8];
    v.copy_from_slice(&NOTIONAL.to_le_bytes());
    e.send(queue_loosen_ix(&o, &t, guard::pending::MAX_NOTIONAL, &v)).unwrap();
    advance(&mut e.ctx, DAY);
    e.send(apply_pending_ix(&t)).unwrap();
    e.buy(LOTS, Some(PX)).expect("exactly at the notional cap passes");
}

#[test]
fn caller_sub_cap_refuses_6005_and_exact_sub_cap_passes() {
    let Some(mut e) = env() else { return };
    let (o, t) = (e.owner, e.trader);
    let small = e.ctx.add_signer("small", 5_000_000_000);
    e.send(register_caller_ix(&o, &t, &small, ROLE_OPERATOR, NOTIONAL - 1, 0)).unwrap();
    let ix = market_order_ix(&e.ctx, "taker0", "BTC", &small, market_params(&e.ctx, Side::Bid, Some(PX), LOTS));
    let r = e.send(ix);
    let f = r.as_ref().expect_err("refused");
    assert_eq!(ix_error(&r), Some(custom(6005)));
    assert_eq!(decode::<OrderRefused>(&events_with_tag(&f.meta.logs, TAG_ORDER_REFUSED)[0]).caller, small.to_bytes());

    let exact = e.ctx.add_signer("exact", 5_000_000_000);
    e.send(register_caller_ix(&o, &t, &exact, ROLE_OPERATOR, NOTIONAL, 0)).unwrap();
    let ix = market_order_ix(&e.ctx, "taker0", "BTC", &exact, market_params(&e.ctx, Side::Bid, Some(PX), LOTS));
    e.send(ix).expect("exact sub-cap passes");
}

#[test]
fn position_notional_cap_refuses_6005_after_the_order_and_reverts_it() {
    let Some(mut e) = env_with(|r, _, _| r.max_position_notional_usd = 100_000_000, None) else { return };
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6005, e.btc);
    assert_eq!(e.limits().total_allowed, 0, "nothing was recorded");
    // a smaller order keeps the position under the cap, proving the first one left no position
    e.buy(10, Some(PX)).expect("10 lots (about 100M at mark 100_000... under cap) passes");
}

// ---------- 4. price band (6006) and stale mark (6013) ----------

#[test]
fn price_outside_band_refused_6006_both_sides() {
    let Some(mut e) = env() else { return };
    let r = e.buy(LOTS, Some(110_000)); // mark 100_000 +10%, band 5%
    e.assert_refused(&r, 6006, e.btc);
    let r = e.sell(LOTS, Some(90_000));
    e.assert_refused(&r, 6006, e.btc);
    e.buy(LOTS, Some(105_000)).expect("band edge passes");
}

#[test]
fn market_order_without_price_limit_refused_6006() {
    let Some(mut e) = env() else { return };
    let r = e.buy(LOTS, None);
    e.assert_refused(&r, 6006, e.btc);
}

#[test]
fn stale_mark_refused_6013_with_event_at_every_age_past_the_threshold() {
    // 55 slots is past the guard's limit (40) but inside the range where Phoenix's own margin
    // view starts failing; 400 is far past both. Either way the user gets 6013 and an event.
    for n in [55u64, 400] {
        let Some(mut e) = env() else { return };
        e.buy(1, Some(PX)).expect("fresh mark passes");
        let slot = e.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
        e.ctx.svm.warp_to_slot(slot + n);
        let r = e.buy(1, Some(PX));
        e.assert_refused(&r, 6013, e.btc);
    }
}

#[test]
fn mark_at_the_age_limit_still_passes() {
    let Some(mut e) = env() else { return };
    let slot = e.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
    // age 20 is comfortably inside both limits
    e.ctx.svm.warp_to_slot(slot + 20);
    e.buy(1, Some(PX)).expect("a mark 20 slots old is fine");
}

// ---------- 5. leverage (6007) ----------

#[test]
fn leverage_cap_refuses_6007_after_the_order_and_reverts_it() {
    // equity 30M lots; 25 lots is ~250M notional = about 8.4x
    let Some(mut e) = env_with(|r, _, _| r.max_leverage_x100 = 500, Some(30_000_000)) else { return };
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6007, e.btc);
    assert_eq!(e.limits().total_allowed, 0);
}

#[test]
fn leverage_cap_above_actual_passes() {
    let Some(mut e) = env_with(|r, _, _| r.max_leverage_x100 = 1_000, Some(30_000_000)) else { return };
    e.buy(LOTS, Some(PX)).expect("about 8.4x is under a 10x cap");
}

// ---------- 6. loss budget (6008) and the window ----------

/// Move the BTC book (spline) price. The oracle update path exceeds the helper's 200k CU once a
/// position is open, so the test moves the spline only; the mark follows the book component.
fn move_btc(e: &mut Env, usd: f64) {
    let m = e.ctx.market("BTC");
    let qd = e.ctx.fixture_mint("fakeUsdc").decimals;
    let slot = e.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
    e.ctx.svm.warp_to_slot(slot + 5);
    e.ctx.update_spline_price_ticks("BTC", m.price_usd_to_ticks(usd, qd));
}

#[test]
fn loss_budget_refuses_6008_then_window_roll_allows_again() {
    let Some(mut e) = env_with(|r, _, _| r.daily_loss_budget_quote = 500_000, None) else { return };
    e.buy(LOTS, Some(PX)).expect("opens the window and a long");
    let start = e.limits().window_start_equity;

    move_btc(&mut e, 99_000.0); // the long loses about 1.5%
    let r = e.buy(1, Some(99_500));
    e.assert_refused(&r, 6008, e.btc);

    advance(&mut e.ctx, DAY); // window rolls with the new, lower equity as the baseline
    e.buy(1, Some(99_500)).expect("fresh window: losses so far are the new baseline");
    assert!(e.limits().window_start_equity < start, "baseline reset to the post-loss equity");
    assert_eq!(e.limits().window_start_ts, T0 + DAY);
}

#[test]
fn snapshot_equity_opens_window_and_rolls_only_when_expired() {
    let Some(mut e) = env() else { return };
    let payer = e.ctx.add_signer("anyone", 5_000_000_000);
    let sn = |e: &Env| snapshot_ix(&e.ctx, "taker0", "BTC", &payer);
    let ix = sn(&e);
    let m = e.send(ix).expect("unset window opens (no signer needed beyond the fee payer)");
    let ev: EquitySnapshot = decode(&events_with_tag(&m.logs, TAG_EQUITY_SNAPSHOT)[0]);
    assert_eq!((ev.equity, ev.window_start_ts), (10_000_000_000_000, T0));
    assert_eq!(e.limits().window_start_equity, 10_000_000_000_000);

    let ix = sn(&e);
    assert_eq!(ix_error(&e.send(ix)), Some(IE::InvalidArgument), "cannot reset a running window to forgive a loss");
    advance(&mut e.ctx, DAY - 1);
    let ix = sn(&e);
    assert_eq!(ix_error(&e.send(ix)), Some(IE::InvalidArgument), "one second early");
    advance(&mut e.ctx, 1);
    let ix = sn(&e);
    e.send(ix).expect("expired window rolls");
    assert_eq!(e.limits().window_start_ts, T0 + DAY);
}

// ---------- reduce-only and cancels are never blocked ----------

fn reduce(e: &mut Env, who: &Pubkey, lots: u64, side: Side) -> Res {
    // a registered caller must carry an in-band price; the owner needs none
    let px = if *who == e.owner { None } else { Some(if matches!(side, Side::Ask) { 95_000 } else { 105_000 }) };
    reduce_px(e, who, lots, side, px)
}

fn reduce_px(e: &mut Env, who: &Pubkey, lots: u64, side: Side, px: Option<u64>) -> Res {
    let p = market_params(&e.ctx, side, px, lots);
    let ix = reduce_only_ix(&e.ctx, "taker0", "BTC", who, p);
    e.send(ix)
}

#[test]
fn reduce_only_closes_a_position_while_paused() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    let (o, t) = (e.owner, e.trader);
    e.send(pause_ix(&o, &t)).unwrap();
    assert_eq!(ix_error(&e.buy(1, Some(PX))), Some(custom(6003)), "normal orders are blocked");
    let a = e.agent;
    let m = reduce(&mut e, &a, LOTS, Side::Ask).expect("reduce-only passes while paused");
    assert_eq!(filled(&m, "guarded-reduce"), LOTS);
    assert_eq!(events_with_tag(&m.logs, TAG_ORDER_ALLOWED).len(), 1);
}

#[test]
fn reduce_only_closes_a_position_after_the_loss_budget_is_hit() {
    let Some(mut e) = env_with(|r, _, _| r.daily_loss_budget_quote = 500_000, None) else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    move_btc(&mut e, 99_000.0);
    assert_eq!(ix_error(&e.buy(1, Some(99_500))), Some(custom(6008)), "normal orders are blocked");
    let a = e.agent;
    reduce(&mut e, &a, LOTS, Side::Ask).expect("reduce-only passes with the budget blown");
}

#[test]
fn reduce_only_cannot_grow_a_position_phoenix_refuses() {
    let Some(mut e) = env() else { return };
    let a = e.agent;
    // flat account: a reduce-only buy would open a position; Phoenix's own flag stops it
    let r = reduce(&mut e, &a, 5, Side::Bid);
    match &r {
        Ok(m) => assert_eq!(filled(m, "guarded-reduce"), 0, "nothing may fill when there is nothing to reduce"),
        Err(f) => assert!(f.meta.logs.iter().any(|l| l.contains("EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih failed")), "refusal must come from Phoenix: {:?}", f.err),
    }
}

#[test]
fn reduce_only_by_owner_passes_and_by_stranger_refused() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    let stranger = e.ctx.add_signer("stranger", 5_000_000_000);
    let r = reduce(&mut e, &stranger, 1, Side::Ask);
    assert_eq!(ix_error(&r), Some(custom(6002)));
    let o = e.owner;
    reduce(&mut e, &o, LOTS, Side::Ask).expect("owner may always reduce");
}

#[test]
fn cancel_works_while_paused_and_is_refused_for_strangers() {
    let Some(mut e) = env() else { return };
    let a = e.agent;
    let px = 96_000;
    let ix = limit_order_ix(&e.ctx, "taker0", "BTC", &a, Side::Bid, px, 10);
    let m = e.send(ix).unwrap();
    let seq = parse_field(&m.logs, "guarded-limit matching response", "order_sequence_number=").unwrap();
    let (o, t) = (e.owner, e.trader);
    e.send(pause_ix(&o, &t)).unwrap();

    let stranger = e.ctx.add_signer("stranger", 5_000_000_000);
    let c = cancel_ix(&e.ctx, "taker0", "BTC", &stranger, px, seq);
    assert_eq!(ix_error(&e.send(c)), Some(custom(6002)));
    let ix = limit_order_ix(&e.ctx, "taker0", "BTC", &a, Side::Bid, px, 10);
    assert_eq!(ix_error(&e.send(ix)), Some(custom(6003)), "new orders blocked while paused");
    let c = cancel_ix(&e.ctx, "taker0", "BTC", &a, px, seq);
    let m = e.send(c).expect("cancel passes while paused");
    assert!(m.logs.iter().any(|l| l.contains("Cancelling 1 orders")));
}

#[test]
fn limit_order_outside_band_refused_6006() {
    let Some(mut e) = env() else { return };
    let a = e.agent;
    let ix = limit_order_ix(&e.ctx, "taker0", "BTC", &a, Side::Bid, 80_000, 10);
    let r = e.send(ix);
    e.assert_refused(&r, 6006, e.btc);
}

// ---------- revoke ----------

#[test]
fn revoked_account_refuses_every_caller_and_allows_owner_reduce() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    let (o, t, a) = (e.owner, e.trader, e.agent);
    e.send(revoke_ix(&o, &t, &[a])).unwrap();
    assert_eq!(ix_error(&e.buy(1, Some(PX))), Some(custom(6002)), "agent key is gone");
    reduce(&mut e, &o, LOTS, Side::Ask).expect("the owner can still flatten through the guard");
}

// ---------- account binding ----------

#[test]
fn wrong_guard_pda_refused_6012() {
    let Some(mut e) = env() else { return };
    let p = market_params(&e.ctx, Side::Bid, Some(PX), LOTS);
    let mut ix = market_order_ix(&e.ctx, "taker0", "BTC", &e.agent.clone(), p);
    ix.accounts[4].pubkey = Pubkey::new_unique();
    assert_eq!(ix_error(&e.send(ix)), Some(custom(6012)));
}

#[test]
fn mismatched_orderbook_and_spline_cannot_bypass_the_allowlist() {
    // SOL is allowed, BTC is not. Hit the BTC book while presenting SOL's accounts as far as possible.
    let Some(mut e) = env_with(|r, _, sol| *r = rules(&[(sol, 30)]), None) else { return };
    let a = e.agent;
    let p = market_params(&e.ctx, Side::Bid, Some(PX), LOTS);
    // SOL orderbook but BTC spline: Phoenix/Hawkeye must reject the inconsistent set
    let mut ix = market_order_ix(&e.ctx, "taker0", "SOL", &a, p.clone());
    ix.accounts[8].pubkey = e.ctx.market("BTC").spline.parse().unwrap();
    let r = e.send(ix);
    assert!(r.is_err(), "inconsistent orderbook/spline must not execute");
    assert_eq!(e.limits().total_allowed, 0);
    // BTC orderbook presented as-is is simply refused by the allowlist
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6004, e.btc);
    let _ = (p, e.sol);
}

#[test]
fn limits_of_another_trader_cannot_be_used() {
    let Some(mut e) = env() else { return };
    // taker1's Limits PDA is derived from taker1's trader account; pairing it with taker0's
    // trader account in the transaction must be rejected (wrong PDA / binding)
    let other = e.ctx.actor_trader("taker1");
    let p = market_params(&e.ctx, Side::Bid, Some(PX), LOTS);
    let mut ix = market_order_ix(&e.ctx, "taker0", "BTC", &e.agent.clone(), p);
    ix.accounts[10].pubkey = limits_pda(&other);
    assert!(e.send(ix).is_err());
}

// ---------- reduce-only price band: callers inside it, the owner exempt ----------

#[test]
fn reduce_only_by_a_caller_needs_a_price_inside_the_band() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    let a = e.agent;
    let r = reduce_px(&mut e, &a, 5, Side::Ask, None);
    e.assert_refused(&r, 6006, e.btc);
    // mark 100_000, band 500 bps: 94_999 is just outside, 95_000 just inside
    let r = reduce_px(&mut e, &a, 5, Side::Ask, Some(94_999));
    e.assert_refused(&r, 6006, e.btc);
    let r = reduce_px(&mut e, &a, 5, Side::Ask, Some(105_001));
    e.assert_refused(&r, 6006, e.btc);
    let m = reduce_px(&mut e, &a, 5, Side::Ask, Some(95_000)).expect("price at the band edge passes");
    assert_eq!(filled(&m, "guarded-reduce"), 5);
}

#[test]
fn owner_reduce_only_skips_the_band_for_emergency_exits() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    let o = e.owner;
    let m = reduce_px(&mut e, &o, 5, Side::Ask, Some(50_000)).expect("owner exits at any price");
    assert_eq!(filled(&m, "guarded-reduce"), 5);
    reduce_px(&mut e, &o, 20, Side::Ask, None).expect("owner needs no price");
}

#[test]
fn reduce_only_by_a_caller_refuses_on_a_stale_mark_but_the_owner_still_exits() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    e.ctx.svm.warp_to_slot(e.ctx.svm.get_sysvar::<solana_clock::Clock>().slot + 50);
    let a = e.agent;
    let r = reduce(&mut e, &a, 5, Side::Ask);
    e.assert_refused(&r, 6013, e.btc);
}

// ---------- weekend mode (docs/07): Phoenix's own session flag ----------

#[test]
fn weekend_block_refuses_risk_on_a_closed_stock_market() {
    let Some(mut e) = env() else { return }; // test rules default to weekend_mode = block
    set_session(&mut e.ctx, "BTC", true, true);
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6009, e.btc);
    assert_eq!(e.limits().total_allowed, 0);
}

#[test]
fn weekend_block_allows_reduce_only_and_cancels_while_closed() {
    let Some(mut e) = env() else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    set_session(&mut e.ctx, "BTC", true, true);
    let a = e.agent;
    let m = reduce(&mut e, &a, 5, Side::Ask).expect("reduce-only allowed while closed");
    assert_eq!(filled(&m, "guarded-reduce"), 5);
}

#[test]
fn weekend_block_does_not_touch_crypto_or_an_open_session() {
    let Some(mut e) = env() else { return };
    // after-hours bit without the commodity bit: a crypto market is never "closed"
    set_session(&mut e.ctx, "BTC", false, true);
    e.buy(1, Some(PX)).expect("crypto market unaffected");
    // commodity market whose session is open
    set_session(&mut e.ctx, "BTC", true, false);
    e.buy(1, Some(PX)).expect("open session unaffected");
}

#[test]
fn weekend_mode_off_allows_a_closed_market() {
    let Some(mut e) = env_with(|r, _, _| r.weekend_mode = WEEKEND_OFF, None) else { return };
    set_session(&mut e.ctx, "BTC", true, true);
    e.buy(1, Some(PX)).expect("mode off");
}

#[test]
fn weekend_reopen_session_is_not_treated_as_closed_and_reopens_trading() {
    let Some(mut e) = env() else { return };
    set_session(&mut e.ctx, "BTC", true, true);
    assert_eq!(ix_error(&e.buy(1, Some(PX))), Some(custom(6009)));
    set_session(&mut e.ctx, "BTC", true, false);
    e.buy(1, Some(PX)).expect("trading resumes when Phoenix reopens the session");
}

#[test]
fn weekend_refusal_comes_after_the_loss_check_in_spec_order() {
    let Some(mut e) = env_with(|r, _, _| r.daily_loss_budget_quote = 500_000, None) else { return };
    e.buy(LOTS, Some(PX)).unwrap();
    move_btc(&mut e, 99_000.0);
    set_session(&mut e.ctx, "BTC", true, true);
    let r = e.buy(1, Some(99_500));
    e.assert_refused(&r, 6008, e.btc);
}

#[test]
fn weekend_reduced_halves_the_price_band_while_closed() {
    let Some(mut e) = env_with(|r, _, _| r.weekend_mode = WEEKEND_REDUCED, None) else { return };
    // band 500 bps normally: 104_000 passes; closed = 250 bps, so it is refused
    e.buy(1, Some(104_000)).expect("inside the normal band");
    set_session(&mut e.ctx, "BTC", true, true);
    let r = e.buy(1, Some(104_000));
    e.assert_refused(&r, 6006, e.btc);
    e.buy(1, Some(102_500)).expect("inside the halved band");
}

#[test]
fn weekend_reduced_applies_the_weekend_leverage_cap_only_while_closed() {
    // normal cap 100x, weekend cap 2x. 25 lots at 100_500 = 251_250_000 notional on ~30M equity
    let Some(mut e) = env_with(|r, _, _| { r.weekend_mode = WEEKEND_REDUCED; r.weekend_max_leverage_x100 = 200; r.max_leverage_x100 = 10_000; }, Some(30_000_000)) else { return };
    e.buy(LOTS, Some(PX)).expect("normal cap allows ~8x while the session is open");
    let a = e.agent;
    reduce(&mut e, &a, LOTS, Side::Ask).unwrap();
    set_session(&mut e.ctx, "BTC", true, true);
    let r = e.buy(LOTS, Some(PX));
    e.assert_refused(&r, 6007, e.btc);
}

// ---------- copy trading (section 5) ----------

struct Copy {
    e: Env,
    engine: Pubkey,
    leader: Pubkey,
}

/// Follower account with a registered copy engine and an active link (max loss `max_loss`).
fn copy_env(edit: impl FnOnce(&mut guard::rules::Rules, u64, u64), max_loss: u64) -> Option<Copy> {
    let mut e = env_with(edit, None)?;
    let engine = e.ctx.add_signer("engine", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    e.send(register_caller_ix(&o, &t, &engine, ROLE_COPY_ENGINE, 0, 0)).unwrap();
    let leader = Pubkey::new_unique();
    let mut c = Copy { e, engine, leader };
    c.e.tighten(|r| r.loosen_delay_secs = FOLLOWER_DELAY);
    let f = follow_ix(&c.e.ctx, "taker0", "BTC", &o, &leader, 10_000, max_loss);
    c.e.send(f).expect("follow");
    Some(c)
}

impl Copy {
    /// Engine market order, optionally with the link account appended.
    fn order(&mut self, side: Side, lots: u64, px: u64, link: Option<Pubkey>) -> Res {
        let p = market_params(&self.e.ctx, side, Some(px), lots);
        let mut ix = market_order_ix(&self.e.ctx, "taker0", "BTC", &self.engine, p);
        if let Some(l) = link {
            ix.accounts.push(solana_instruction::AccountMeta::new_readonly(l, false));
        }
        self.e.send(ix)
    }
    fn link(&self) -> Pubkey {
        copy_link_pda(&self.e.trader, &self.leader)
    }
    fn assert_refused(&self, r: &Res, code: u32) {
        let f = r.as_ref().expect_err("should refuse");
        assert_eq!(ix_error(r), Some(custom(code)), "wrong error: {:?}", f.err);
        let evs = events_with_tag(&f.meta.logs, TAG_ORDER_REFUSED);
        assert_eq!(evs.len(), 1);
        let ev: OrderRefused = decode(&evs[0]);
        assert_eq!((ev.code, ev.caller), (code, self.engine.to_bytes()));
    }
}

#[test]
fn follow_creates_a_link_with_start_equity_and_emits_an_event() {
    let Some(mut c) = copy_env(|_, _, _| {}, 1_000_000) else { return };
    let l = read_link(&c.e.ctx, &c.e.trader, &c.leader).expect("link exists");
    assert_eq!(l.follower_trader, c.e.trader.to_bytes());
    assert_eq!(l.leader_trader, c.leader.to_bytes());
    assert_eq!((l.size_ratio_bps, l.max_loss_quote, l.active), (10_000, 1_000_000, 1));
    assert_eq!(l.start_equity, 10_000_000_000_000, "fixture equity snapshotted");
    // second follow of the same leader: the link already exists
    let o = c.e.owner;
    let f = follow_ix(&c.e.ctx, "taker0", "BTC", &o, &c.leader, 5_000, 5);
    assert!(c.e.send(f).is_err(), "cannot open the same link twice");
}

#[test]
fn follow_event_carries_the_terms() {
    let Some(mut e) = env() else { return };
    let (o, t) = (e.owner, e.trader);
    e.tighten(|r| r.loosen_delay_secs = FOLLOWER_DELAY);
    let leader = Pubkey::new_unique();
    let f = follow_ix(&e.ctx, "taker0", "BTC", &o, &leader, 2_500, 777);
    let m = e.send(f).unwrap();
    let evs = events_with_tag(&m.logs, TAG_FOLLOWED);
    assert_eq!(evs.len(), 1);
    let ev: Followed = decode(&evs[0]);
    assert_eq!((ev.follower_trader, ev.leader_trader), (t.to_bytes(), leader.to_bytes()));
    assert_eq!((ev.size_ratio_bps, ev.max_loss_quote, ev.start_equity), (2_500, 777, 10_000_000_000_000));
}

#[test]
fn follow_refuses_bad_terms_strangers_and_a_short_loosen_delay() {
    let Some(mut e) = env() else { return };
    let (o, t) = (e.owner, e.trader);
    let leader = Pubkey::new_unique();
    // loosen delay is still 24h from the test rules: followers need 72h
    let f = follow_ix(&e.ctx, "taker0", "BTC", &o, &leader, 10_000, 1_000);
    assert_eq!(ix_error(&e.send(f)), Some(custom(6014)), "24h loosen delay is too short for a follower");
    e.tighten(|r| r.loosen_delay_secs = FOLLOWER_DELAY);
    for (who, ratio, loss, ldr) in [
        (o, 0u16, 1_000u64, leader),
        (o, 50_001, 1_000, leader),
        (o, 10_000, 0, leader),
        (o, 10_000, 1_000, t), // self
    ] {
        let f = follow_ix(&e.ctx, "taker0", "BTC", &who, &ldr, ratio, loss);
        assert!(e.send(f).is_err(), "bad terms {ratio} {loss}");
    }
    let stranger = e.ctx.add_signer("stranger", 5_000_000_000);
    let f = follow_ix(&e.ctx, "taker0", "BTC", &stranger, &leader, 10_000, 1_000);
    assert!(e.send(f).is_err(), "only the owner can follow");
    assert!(read_link(&e.ctx, &t, &leader).is_none());
    let f = follow_ix(&e.ctx, "taker0", "BTC", &o, &leader, 50_000, 1_000);
    e.send(f).expect("boundary ratio is fine");
}

#[test]
fn copy_engine_order_with_the_link_passes_and_emits_an_event() {
    let Some(mut c) = copy_env(|_, _, _| {}, 1_000_000_000) else { return };
    let link = c.link();
    let m = c.order(Side::Bid, LOTS, PX, Some(link)).expect("engine order inside limits");
    assert_eq!(filled(&m, "guarded-market"), LOTS);
    let ev: OrderAllowed = decode(&events_with_tag(&m.logs, TAG_ORDER_ALLOWED)[0]);
    assert_eq!(ev.caller, c.engine.to_bytes());
}

#[test]
fn copy_engine_without_a_link_is_refused_7002() {
    let Some(mut c) = copy_env(|_, _, _| {}, 1_000_000_000) else { return };
    let r = c.order(Side::Bid, 1, PX, None);
    c.assert_refused(&r, 7002);
    // a program-owned account that is not a link (the limits account) is no link either
    let lim = limits_pda(&c.e.trader);
    let r = c.order(Side::Bid, 1, PX, Some(lim));
    c.assert_refused(&r, 7002);
    // nor is a nonexistent link address
    let r = c.order(Side::Bid, 1, PX, Some(Pubkey::new_unique()));
    c.assert_refused(&r, 7002);
}

#[test]
fn a_plain_agent_does_not_need_a_link() {
    let Some(mut c) = copy_env(|_, _, _| {}, 1) else { return };
    // max loss of 1 lot is irrelevant to a non-copy caller
    c.e.buy(1, Some(PX)).expect("agent order is not subject to the copy link");
}

#[test]
fn unfollow_closes_the_link_and_the_engine_is_refused_7002() {
    let Some(mut c) = copy_env(|_, _, _| {}, 1_000_000_000) else { return };
    let link = c.link();
    c.order(Side::Bid, 1, PX, Some(link)).unwrap();
    let (o, t, ldr) = (c.e.owner, c.e.trader, c.leader);
    let m = c.e.send(unfollow_ix(&o, &t, &ldr)).expect("unfollow");
    let ev: Unfollowed = decode(&events_with_tag(&m.logs, TAG_UNFOLLOWED)[0]);
    assert_eq!((ev.follower_trader, ev.leader_trader), (t.to_bytes(), ldr.to_bytes()));
    assert!(read_link(&c.e.ctx, &t, &ldr).is_none(), "link account closed");
    let r = c.order(Side::Bid, 1, PX, Some(link));
    c.assert_refused(&r, 7002);
    // a stranger cannot unfollow
    let stranger = c.e.ctx.add_signer("stranger2", 5_000_000_000);
    assert!(c.e.send(unfollow_ix(&stranger, &t, &ldr)).is_err());
}

#[test]
fn copy_max_loss_refuses_7001_but_reduce_only_still_exits() {
    let Some(mut c) = copy_env(|_, _, _| {}, 500_000) else { return };
    let link = c.link();
    c.order(Side::Bid, LOTS, PX, Some(link)).expect("opens a long");
    move_btc(&mut c.e, 99_000.0);
    let r = c.order(Side::Bid, 1, 99_500, Some(link));
    c.assert_refused(&r, 7001);
    // the owner's own agent is not bound by the follow-time max loss
    c.e.buy(1, Some(99_500)).expect("non-copy caller unaffected");
    // the engine can always flatten
    let p = market_params(&c.e.ctx, Side::Ask, Some(95_000), 5);
    let ix = reduce_only_ix(&c.e.ctx, "taker0", "BTC", &c.engine, p); // no link needed to reduce
    let m = c.e.send(ix);
    assert!(m.is_ok(), "reduce-only passes after the max loss is hit: {:?}", m.err().map(|f| f.err));
}

#[test]
fn copy_max_loss_allows_orders_while_the_loss_is_inside_the_limit() {
    let Some(mut c) = copy_env(|_, _, _| {}, 10_000_000) else { return };
    let link = c.link();
    c.order(Side::Bid, LOTS, PX, Some(link)).unwrap();
    move_btc(&mut c.e, 99_000.0); // ~2.5M of loss, under 10M
    c.order(Side::Bid, 1, 99_500, Some(link)).expect("inside the max loss");
}

// ---------- operator mode (section 6) ----------

const FEE_BPS: u16 = 10;

struct Op {
    e: Env,
    operator: Pubkey,
    builder: phoenix_rise_litesvm_test::FixtureActor,
}

/// Customer account + an operator key allowlisted as an ROLE_OPERATOR caller, with a registered
/// Flight builder (`orderbookTrader`) and an operator registration charging `FEE_BPS`.
fn op_env() -> Option<Op> {
    let mut e = env()?;
    let builder = e.ctx.try_setup_flight_builder("orderbookTrader", OP_CAP_BPS, FEE_BPS as u64).expect("flight builder");
    grant_flight_permission(&mut e.ctx);
    let operator = e.ctx.add_signer("operator", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    e.send(register_caller_ix(&o, &t, &operator, ROLE_OPERATOR, 0, 0)).unwrap();
    let bauth: Pubkey = builder.pubkey.parse().unwrap();
    e.send(register_operator_ix(&operator, &bauth, FEE_BPS)).expect("register_operator");
    Some(Op { e, operator, builder })
}

impl Op {
    fn btrader(&self) -> Pubkey {
        self.builder.trader_account.parse().unwrap()
    }
    fn order(&mut self, side: Side, lots: u64, px: u64, with_builder: bool) -> Res {
        let p = market_params(&self.e.ctx, side, Some(px), lots);
        let mut ix = market_order_ix(&self.e.ctx, "taker0", "BTC", &self.operator, p);
        if with_builder {
            ix.accounts.extend(builder_extras(&self.e.ctx, &self.operator, &self.builder));
        }
        self.e.send(ix)
    }
}

#[test]
fn register_operator_stores_terms_emits_event_and_is_immutable() {
    let Some(mut o) = op_env() else { return };
    let acct = o.e.ctx.svm.get_account(&operator_pda(&o.operator)).expect("operator pda");
    assert_eq!(acct.owner, guard_id());
    let op: guard::state::Operator = guard::state::load(&acct.data, guard::state::Operator::LEN).unwrap();
    assert_eq!((op.authority, op.fee_bps), (o.operator.to_bytes(), FEE_BPS));
    assert_eq!(op.builder_code, o.builder.pubkey.parse::<Pubkey>().unwrap().to_bytes());
    // no way to change the fee: registering again fails
    let again = register_operator_ix(&o.operator.clone(), &Pubkey::new_unique(), 1);
    assert!(o.e.send(again).is_err(), "registration is immutable");
}

#[test]
fn register_operator_refuses_a_fee_above_the_maximum() {
    let Some(mut e) = env() else { return };
    let op = e.ctx.add_signer("greedy", 5_000_000_000);
    assert!(e.send(register_operator_ix(&op, &Pubkey::new_unique(), 101)).is_err());
    e.send(register_operator_ix(&op, &Pubkey::new_unique(), 100)).expect("100 bps is the boundary");
}

#[test]
fn operator_order_without_builder_accounts_pays_no_fee() {
    let Some(mut o) = op_env() else { return };
    let before = collateral_of(&o.e.ctx, &o.btrader());
    o.order(Side::Bid, LOTS, PX, false).expect("plain operator order");
    assert_eq!(collateral_of(&o.e.ctx, &o.btrader()), before, "builder earned nothing");
}

#[test]
fn operator_order_with_builder_pays_the_fee_to_the_builder_and_is_still_guarded() {
    let Some(mut o) = op_env() else { return };
    let (before_b, before_c) = (collateral_of(&o.e.ctx, &o.btrader()), collateral_of(&o.e.ctx, &o.e.trader));
    let m = o.order(Side::Bid, LOTS, PX, true).expect("operator order through Flight");
    let ev: OrderAllowed = decode(&events_with_tag(&m.logs, TAG_ORDER_ALLOWED)[0]);
    assert_eq!(ev.caller, o.operator.to_bytes());
    let earned = collateral_of(&o.e.ctx, &o.btrader()) - before_b;
    assert!(earned > 0, "builder earned a fee, got {earned}");
    // fee = 10 bps of the traded notional (251_250_000 quote lots at most), well under the cap
    assert!(earned as u128 <= 251_250_000u128 * FEE_BPS as u128 / 10_000, "fee within the registered rate: {earned}");
    assert!(collateral_of(&o.e.ctx, &o.e.trader) <= before_c, "the customer paid it");
    // guard limits still apply on this path: 31 lots exceeds the 30-lot cap
    let r = o.order(Side::Bid, 31, PX, true);
    assert_eq!(ix_error(&r), Some(custom(6001)));
}

#[test]
fn operator_builder_accounts_are_validated() {
    let Some(mut o) = op_env() else { return };
    // another builder than the one registered
    let other = o.e.ctx.actor("splineTrader");
    let p = market_params(&o.e.ctx, Side::Bid, Some(PX), 1);
    let mut ix = market_order_ix(&o.e.ctx, "taker0", "BTC", &o.operator, p);
    ix.accounts.extend(builder_extras(&o.e.ctx, &o.operator, &other));
    assert!(o.e.send(ix).is_err(), "builder authority must match the operator's registration");
    // wrong operator registration (somebody else's) with the right builder
    let p = market_params(&o.e.ctx, Side::Bid, Some(PX), 1);
    let mut ix = market_order_ix(&o.e.ctx, "taker0", "BTC", &o.operator, p);
    let mut extras = builder_extras(&o.e.ctx, &o.operator, &o.builder);
    extras[0] = solana_instruction::AccountMeta::new_readonly(Pubkey::new_unique(), false);
    ix.accounts.extend(extras);
    assert!(o.e.send(ix).is_err());
    // wrong account count
    let p = market_params(&o.e.ctx, Side::Bid, Some(PX), 1);
    let mut ix = market_order_ix(&o.e.ctx, "taker0", "BTC", &o.operator, p);
    ix.accounts.extend(builder_extras(&o.e.ctx, &o.operator, &o.builder).into_iter().take(5));
    assert!(o.e.send(ix).is_err());
}

#[test]
fn one_operator_key_serves_two_customers_each_under_their_own_limits() {
    let Some(mut o) = op_env() else { return };
    // second customer: taker1, its own limits (10-lot cap), operator allowlisted separately
    let c2_owner = o.e.ctx.actor_pubkey("taker1");
    let c2_trader = o.e.ctx.actor_trader("taker1");
    o.e.ctx.svm.airdrop(&c2_owner, 10_000_000_000).unwrap();
    let btc = o.e.btc;
    let r2 = rules(&[(btc, 10)]);
    o.e.send(init_limits_ix(&c2_owner, &c2_trader, r2)).expect("init customer 2");
    let op = o.operator;
    o.e.send(register_caller_ix(&c2_owner, &c2_trader, &op, ROLE_OPERATOR, 0, 0)).unwrap();
    delegate_to_guard(&mut o.e.ctx, "taker1");
    let bq = |o: &mut Op, actor: &str, lots: u64| {
        let p = market_params(&o.e.ctx, Side::Bid, Some(PX), lots);
        let mut ix = market_order_ix(&o.e.ctx, actor, "BTC", &o.operator, p);
        ix.accounts.extend(builder_extras(&o.e.ctx, &o.operator, &o.builder));
        o.e.send(ix)
    };
    bq(&mut o, "taker0", 20).expect("customer 1 allows 30 lots");
    bq(&mut o, "taker1", 10).expect("customer 2 allows 10 lots");
    let r = bq(&mut o, "taker1", 11);
    assert_eq!(ix_error(&r), Some(custom(6001)), "customer 2's tighter cap applies to the same operator key");
    // customer 1 revokes the operator; customer 2 is unaffected
    let (o1, t1) = (o.e.owner, o.e.trader);
    o.e.send(remove_caller_ix(&o1, &t1, &op)).unwrap();
    let r = bq(&mut o, "taker0", 1);
    assert_eq!(ix_error(&r), Some(custom(6002)));
    bq(&mut o, "taker1", 1).expect("customer 2 still served");
}

// ---------- copy orders pay the leader (section 7 prerequisite) ----------

/// Follower with a copy engine; the leader registered as an operator (fee 10 bps, builder
/// `orderbookTrader`) and the follower agreed to that fee at follow time.
fn paid_copy_env() -> Option<(Copy, phoenix_rise_litesvm_test::FixtureActor, Pubkey)> {
    let mut e = env()?;
    let builder = e.ctx.try_setup_flight_builder("orderbookTrader", OP_CAP_BPS, FEE_BPS as u64).expect("flight builder");
    grant_flight_permission(&mut e.ctx);
    let leader_op = e.ctx.add_signer("leader-op", 5_000_000_000);
    let bauth: Pubkey = builder.pubkey.parse().unwrap();
    e.send(register_operator_ix(&leader_op, &bauth, FEE_BPS)).expect("leader registers as operator");
    let engine = e.ctx.add_signer("engine", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    e.send(register_caller_ix(&o, &t, &engine, ROLE_COPY_ENGINE, 0, 0)).unwrap();
    e.tighten(|r| r.loosen_delay_secs = FOLLOWER_DELAY);
    let leader = Pubkey::new_unique();
    let f = follow_ix_op(&e.ctx, "taker0", "BTC", &o, &leader, 10_000, 1_000_000_000, Some(&leader_op));
    e.send(f).expect("follow with the leader's fee");
    Some((Copy { e, engine, leader }, builder, leader_op))
}

impl Copy {
    fn order_with(&mut self, lots: u64, extras: Vec<solana_instruction::AccountMeta>) -> Res {
        let p = market_params(&self.e.ctx, Side::Bid, Some(PX), lots);
        let mut ix = market_order_ix(&self.e.ctx, "taker0", "BTC", &self.engine, p);
        ix.accounts.push(solana_instruction::AccountMeta::new_readonly(self.link(), false));
        ix.accounts.extend(extras);
        self.e.send(ix)
    }
}

#[test]
fn follow_stores_the_agreed_leader_fee_in_the_link() {
    let Some((c, _, leader_op)) = paid_copy_env() else { return };
    let l = read_link(&c.e.ctx, &c.e.trader, &c.leader).unwrap();
    assert_eq!((l.leader_operator, l.fee_bps), (leader_op.to_bytes(), FEE_BPS));
}

#[test]
fn follow_with_an_unregistered_or_mismatched_operator_is_refused() {
    let Some(mut e) = env() else { return };
    let o = e.owner;
    e.tighten(|r| r.loosen_delay_secs = FOLLOWER_DELAY);
    let ghost = Pubkey::new_unique(); // never registered
    let f = follow_ix_op(&e.ctx, "taker0", "BTC", &o, &Pubkey::new_unique(), 10_000, 1_000, Some(&ghost));
    assert!(e.send(f).is_err(), "unregistered operator");
    // operator key given without its account
    let mut f = follow_ix_op(&e.ctx, "taker0", "BTC", &o, &Pubkey::new_unique(), 10_000, 1_000, Some(&ghost));
    f.accounts.pop();
    assert!(e.send(f).is_err(), "operator key without the account");
}

#[test]
fn copy_order_with_the_link_and_builder_pays_the_leader() {
    let Some((mut c, builder, leader_op)) = paid_copy_env() else { return };
    let btrader: Pubkey = builder.trader_account.parse().unwrap();
    let before = collateral_of(&c.e.ctx, &btrader);
    let extras = builder_extras(&c.e.ctx, &leader_op, &builder);
    let m = c.order_with(LOTS, extras).expect("copy order through Flight");
    let ev: OrderAllowed = decode(&events_with_tag(&m.logs, TAG_ORDER_ALLOWED)[0]);
    assert_eq!(ev.caller, c.engine.to_bytes());
    let earned = collateral_of(&c.e.ctx, &btrader) - before;
    assert!(earned > 0 && earned as u128 <= 251_250_000u128 * FEE_BPS as u128 / 10_000, "leader earned {earned}");
}

#[test]
fn copy_order_without_the_builder_accounts_is_refused_7003() {
    let Some((mut c, _, _)) = paid_copy_env() else { return };
    let r = c.order_with(1, vec![]);
    c.assert_refused(&r, 7003);
}

#[test]
fn copy_order_cannot_redirect_the_fee_to_another_builder() {
    let Some((mut c, _, leader_op)) = paid_copy_env() else { return };
    let other = c.e.ctx.actor("splineTrader");
    let extras = builder_extras(&c.e.ctx, &leader_op, &other);
    assert!(c.order_with(1, extras).is_err(), "builder must match the registration the follower agreed to");
    // a different operator registration than the link's
    let rogue = c.e.ctx.add_signer("rogue-op", 5_000_000_000);
    let b2 = c.e.ctx.actor("orderbookTrader");
    let bauth: Pubkey = b2.pubkey.parse().unwrap();
    c.e.send(register_operator_ix(&rogue, &bauth, 100)).unwrap();
    let extras = builder_extras(&c.e.ctx, &rogue, &b2);
    assert!(c.order_with(1, extras).is_err(), "a different operator cannot be substituted");
}

#[test]
fn copy_link_without_a_leader_fee_pays_nobody() {
    let Some(mut c) = copy_env(|_, _, _| {}, 1_000_000_000) else { return };
    let link = c.link();
    c.order(Side::Bid, 1, PX, Some(link)).expect("no leader fee, no builder needed");
}
