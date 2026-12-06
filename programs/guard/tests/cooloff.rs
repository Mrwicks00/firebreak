//! Cool-off module (docs/09 B): after a verified trigger (loss budget breached, or the account
//! liquidatable) risk-increasing orders are refused with 6010 until it ends. The trigger is
//! permissionless but only fires on facts the program reads from Hawkeye.

pub mod common;

use common::client::*;
use common::with_compute_budget;
use guard::checks::{COOLOFF_LIQUIDATABLE, COOLOFF_LOSS_BUDGET, cooloff_trigger};
use guard::events::*;
use guard::state::*;
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError as IE;
use solana_pubkey::Pubkey;

const LOTS: u64 = 25;
const PX: u64 = 100_500;
const COOLOFF: u32 = 2 * 86_400;

struct Env {
    ctx: SdkLocalnetContext,
    trader: Pubkey,
    agent: Pubkey,
    anyone: Pubkey,
}

type Res = Result<litesvm::types::TransactionMetadata, FailedMeta>;

fn env(cooloff_secs: u32) -> Option<Env> {
    env_budget(cooloff_secs, 500_000)
}

fn env_budget(cooloff_secs: u32, budget: u64) -> Option<Env> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    let (btc, _) = market_info(&ctx, "BTC");
    let agent = ctx.add_signer("agent", 5_000_000_000);
    let anyone = ctx.add_signer("anyone", 5_000_000_000);
    let mut r = rules(&[(btc, 30)]);
    r.daily_loss_budget_quote = budget;
    r.cooloff_after_liq_secs = cooloff_secs;
    let mut e = Env { ctx, trader, agent, anyone };
    e.send(init_limits_ix(&owner, &trader, r)).expect("init");
    e.send(register_caller_ix(&owner, &trader, &agent, ROLE_AGENT, 0, 0)).expect("register");
    delegate_to_guard(&mut e.ctx, "taker0");
    Some(e)
}

impl Env {
    fn send(&mut self, ix: Instruction) -> Res {
        self.ctx.try_send_instructions_with_metadata(with_compute_budget(ix), "payer")
    }
    fn limits(&self) -> Limits {
        read_limits(&self.ctx, &self.trader)
    }
    fn buy(&mut self, lots: u64, px: u64) -> Res {
        let p = market_params(&self.ctx, Side::Bid, Some(px), lots);
        let ix = market_order_ix(&self.ctx, "taker0", "BTC", &self.agent.clone(), p);
        self.send(ix)
    }
    fn reduce(&mut self, lots: u64, px: u64) -> Res {
        let p = market_params(&self.ctx, Side::Ask, Some(px), lots);
        let ix = reduce_only_ix(&self.ctx, "taker0", "BTC", &self.agent.clone(), p);
        self.send(ix)
    }
    fn trigger(&mut self) -> Res {
        let ix = trigger_cooloff_ix(&self.ctx, "taker0", "BTC", &self.anyone.clone());
        self.send(ix)
    }
    /// Open a long and let the book fall so equity is below the window's budget.
    fn breach(&mut self) {
        self.buy(LOTS, PX).expect("opens the window and a long");
        let m = self.ctx.market("BTC");
        let qd = self.ctx.fixture_mint("fakeUsdc").decimals;
        let slot = self.ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
        self.ctx.svm.warp_to_slot(slot + 5);
        self.ctx.update_spline_price_ticks("BTC", m.price_usd_to_ticks(99_000.0, qd));
    }
}

fn code(r: &Res) -> Option<u32> {
    match ix_error(r) {
        Some(IE::Custom(c)) => Some(c),
        _ => None,
    }
}

#[test]
fn trigger_after_a_budget_breach_blocks_risk_until_the_cooloff_ends() {
    let Some(mut e) = env(COOLOFF) else { return };
    e.breach();
    assert_eq!(code(&e.buy(1, 99_500)), Some(6008), "inside the window the budget error comes first");
    let m = e.trigger().expect("a stranger may trigger a warranted cool-off");
    let until = T0 + COOLOFF as i64;
    assert_eq!(e.limits().cooloff_until_ts, until);
    let ev: CoolOffStarted = decode(&events_with_tag(&m.logs, TAG_COOLOFF_STARTED)[0]);
    assert_eq!((ev.until_ts, ev.reason), (until, COOLOFF_LOSS_BUDGET));

    advance(&mut e.ctx, DAY); // the loss window rolls, the budget error is gone, the cool-off is not
    assert_eq!(code(&e.buy(1, 99_500)), Some(6010), "re-entry blocked by the cool-off");
    advance(&mut e.ctx, 2 * DAY);
    e.buy(1, 99_500).expect("allowed again once the cool-off has ended");
}

#[test]
fn reducing_risk_is_never_blocked_by_the_cooloff() {
    let Some(mut e) = env(COOLOFF) else { return };
    e.breach();
    e.trigger().unwrap();
    advance(&mut e.ctx, DAY);
    assert_eq!(code(&e.buy(1, 99_500)), Some(6010));
    e.reduce(1, 98_900).expect("reduce-only still allowed during the cool-off");
}

#[test]
fn trigger_is_refused_6015_when_nothing_warrants_it() {
    // a roomy budget: filling the long at 100_500 against a 100_000 mark already costs some equity
    let Some(mut e) = env_budget(COOLOFF, 100_000_000_000) else { return };
    e.buy(LOTS, PX).expect("window open, loss far inside the budget");
    let r = e.trigger();
    assert_eq!(code(&r), Some(6015));
    assert_eq!(e.limits().cooloff_until_ts, 0);
    let logs = &r.as_ref().err().unwrap().meta.logs;
    let ev: OrderRefused = decode(&events_with_tag(logs, TAG_ORDER_REFUSED)[0]);
    assert_eq!(ev.code, 6015);
}

#[test]
fn trigger_is_refused_when_the_module_is_off() {
    let Some(mut e) = env(0) else { return };
    e.breach();
    assert_eq!(code(&e.trigger()), Some(6015), "cooloff_after_liq_secs = 0 means off");
    assert_eq!(e.limits().cooloff_until_ts, 0);
}

#[test]
fn a_stale_window_is_not_a_trigger() {
    let Some(mut e) = env(COOLOFF) else { return };
    e.breach();
    advance(&mut e.ctx, DAY); // the window that was breached has ended
    assert_eq!(code(&e.trigger()), Some(6015), "an old loss cannot be turned into a lockout later");
}

#[test]
fn a_second_trigger_never_shortens_the_cooloff() {
    let Some(mut e) = env(COOLOFF) else { return };
    e.breach();
    e.trigger().unwrap();
    let first = e.limits().cooloff_until_ts;
    advance(&mut e.ctx, 3_600);
    e.trigger().expect("still breached inside the window");
    assert!(e.limits().cooloff_until_ts >= first);
}

#[test]
fn trigger_decision_covers_liquidatable_and_never_shortens() {
    let mut l = Limits::new([0; 32], [0; 32], &rules(&[(0, 30)]));
    l.cooloff_after_liq_secs = 100;
    l.window_start_ts = 1_000;
    l.window_start_equity = 10_000;
    l.daily_loss_budget_quote = 500;
    l.loss_window_secs = 86_400;
    // healthy
    assert_eq!(cooloff_trigger(&l, 10_000, false, 2_000), None);
    // exactly at the budget is not a breach, one below is
    assert_eq!(cooloff_trigger(&l, 9_500, false, 2_000), None);
    assert_eq!(cooloff_trigger(&l, 9_499, false, 2_000), Some((2_100, COOLOFF_LOSS_BUDGET)));
    // liquidatable triggers even with no open window
    l.window_start_ts = 0;
    assert_eq!(cooloff_trigger(&l, 10_000, true, 2_000), Some((2_100, COOLOFF_LIQUIDATABLE)));
    // a running longer cool-off is kept
    l.cooloff_until_ts = 9_999;
    assert_eq!(cooloff_trigger(&l, 10_000, true, 2_000), Some((9_999, COOLOFF_LIQUIDATABLE)));
    // module off
    l.cooloff_after_liq_secs = 0;
    assert_eq!(cooloff_trigger(&l, 0, true, 2_000), None);
}
