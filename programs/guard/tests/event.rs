//! Event-risk mode (docs/09 A): while an owner-authorised signaler has opened a window, the leverage
//! cap drops to the owner's event cap. The signal can only tighten, is bounded by the owner's window
//! cap, expires by itself and never blocks reducing risk.

pub mod common;

use common::client::*;
use common::with_compute_budget;
use guard::checks::effective_max_leverage_x100;
use guard::errors::GuardError;
use guard::events::*;
use guard::rules::Rules;
use guard::state::*;
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError as IE;
use solana_pubkey::Pubkey;

const CAP: u32 = 3_600;

fn code<T>(r: &Result<T, FailedMeta>) -> Option<u32> {
    match ix_error(r) {
        Some(IE::Custom(c)) => Some(c),
        _ => None,
    }
}

// ---------- pure ----------

fn base() -> Limits {
    let mut r = rules(&[(1, 30)]);
    r.event_max_leverage_x100 = 200;
    r.event_window_cap_secs = CAP;
    Limits::new([0; 32], [0; 32], &r)
}

#[test]
fn the_event_cap_applies_only_inside_the_window_and_only_lowers() {
    let mut l = base();
    l.event_until_ts = 1_000;
    assert_eq!(effective_max_leverage_x100(&l, false, 999), 200);
    assert_eq!(effective_max_leverage_x100(&l, false, 1_000), 10_000, "window over at until_ts");
    l.event_max_leverage_x100 = 0;
    assert_eq!(effective_max_leverage_x100(&l, false, 5), 10_000, "module off ignores a stale window");
    // never loosens the weekend cap
    let mut l = base();
    l.event_max_leverage_x100 = 5_000;
    l.event_until_ts = 1_000;
    l.weekend_mode = WEEKEND_REDUCED;
    assert_eq!(effective_max_leverage_x100(&l, true, 5), 200, "weekend 2x stays");
}

#[test]
fn event_rules_follow_the_tighten_now_loosen_later_rule() {
    let on = |lev: u16, cap: u32| {
        let mut r: Rules = base().rules();
        r.event_max_leverage_x100 = lev;
        r.event_window_cap_secs = cap;
        r
    };
    let off = on(0, 0);
    assert!(on(200, 3_600).is_at_least_as_tight_as(&off), "turning it on is stricter");
    assert!(!off.is_at_least_as_tight_as(&on(200, 3_600)), "turning it off loosens");
    assert!(on(100, 3_600).is_at_least_as_tight_as(&on(200, 3_600)));
    assert!(!on(300, 3_600).is_at_least_as_tight_as(&on(200, 3_600)));
    assert!(on(200, 7_200).is_at_least_as_tight_as(&on(200, 3_600)), "longer window = stricter");
    assert!(!on(200, 600).is_at_least_as_tight_as(&on(200, 3_600)));
    assert!(on(200, 30).validate().is_err(), "window cap below 60s is invalid when on");
    assert!(off.validate().is_ok());
}

// ---------- LiteSVM ----------

struct Env {
    ctx: SdkLocalnetContext,
    owner: Pubkey,
    trader: Pubkey,
    agent: Pubkey,
    signaler: Pubkey,
}
type Res = Result<litesvm::types::TransactionMetadata, FailedMeta>;

fn env(event_lev: u16) -> Option<Env> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    let (btc, _) = market_info(&ctx, "BTC");
    let agent = ctx.add_signer("agent", 5_000_000_000);
    let signaler = ctx.add_signer("signaler", 5_000_000_000);
    let mut r = rules(&[(btc, 30)]);
    r.event_max_leverage_x100 = event_lev;
    r.event_window_cap_secs = if event_lev == 0 { 0 } else { CAP };
    let mut e = Env { ctx, owner, trader, agent, signaler };
    e.send(init_limits_ix(&owner, &trader, r)).expect("init");
    e.send(register_caller_ix(&owner, &trader, &agent, ROLE_AGENT, 0, 0)).expect("agent");
    e.send(register_caller_ix(&owner, &trader, &signaler, ROLE_EVENT, 0, 0)).expect("signaler");
    delegate_to_guard(&mut e.ctx, "taker0");
    // equity 30M lots: 25 BTC lots is about 8.4x (same set-up as the weekend leverage test)
    withdraw_collateral(&mut e.ctx, "taker0", 10_000_000_000_000 - 30_000_000);
    Some(e)
}

impl Env {
    fn send(&mut self, ix: Instruction) -> Res {
        self.ctx.try_send_instructions_with_metadata(with_compute_budget(ix), "payer")
    }
    fn limits(&self) -> Limits {
        read_limits(&self.ctx, &self.trader)
    }
    fn signal(&mut self, who: Pubkey, until: i64) -> Res {
        let ix = set_event_risk_ix(&who, &self.trader, until);
        self.send(ix)
    }
    fn buy(&mut self, lots: u64) -> Res {
        let p = market_params(&self.ctx, Side::Bid, Some(100_500), lots);
        let ix = market_order_ix(&self.ctx, "taker0", "BTC", &self.agent.clone(), p);
        self.send(ix)
    }
}

#[test]
fn an_open_window_caps_leverage_and_it_ends_by_itself() {
    // 5x event cap against ~8.4x of new risk
    let Some(mut e) = env(500) else { return };
    let m = e.signal(e.signaler, T0 + 600).expect("the signaler opens a window");
    let ev: EventRiskSet = decode(&events_with_tag(&m.logs, TAG_EVENT_RISK_SET)[0]);
    assert_eq!((ev.until_ts, ev.signer), (T0 + 600, e.signaler.to_bytes()));
    assert_eq!(code(&e.buy(25)), Some(GuardError::OverLeverage as u32), "capped inside the window");
    advance(&mut e.ctx, 601);
    e.buy(25).expect("window expired: the normal cap applies again");
}

#[test]
fn the_window_is_clamped_to_the_owner_cap_and_never_shortened() {
    let Some(mut e) = env(200) else { return };
    e.signal(e.signaler, T0 + 10 * CAP as i64).expect("asks for too long");
    assert_eq!(e.limits().event_until_ts, T0 + CAP as i64, "clamped to now + cap");
    e.signal(e.signaler, T0 + 60).expect("a shorter ask is accepted but changes nothing");
    assert_eq!(e.limits().event_until_ts, T0 + CAP as i64, "a running window is never shortened");
    assert_eq!(code(&e.signal(e.signaler, T0 - 5)), None, "a past end is invalid data, not a custom code");
    assert_eq!(ix_error(&e.signal(e.signaler, T0 - 5)), Some(IE::InvalidInstructionData));
}

#[test]
fn only_the_owner_and_event_signalers_may_signal() {
    let Some(mut e) = env(200) else { return };
    let (owner, agent) = (e.owner, e.agent);
    assert_eq!(code(&e.signal(agent, T0 + 60)), Some(6002), "a trading agent is not a signaler");
    let stranger = e.ctx.add_signer("stranger", 5_000_000_000);
    assert_eq!(code(&e.signal(stranger, T0 + 60)), Some(6002));
    e.signal(owner, T0 + 60).expect("the owner may signal too");
}

#[test]
fn a_signaler_cannot_trade_and_cannot_signal_when_the_module_is_off() {
    let Some(mut e) = env(0) else { return };
    assert_eq!(code(&e.signal(e.signaler, T0 + 60)), Some(GuardError::EventRiskOff as u32));
    let p = market_params(&e.ctx, Side::Bid, Some(100_500), 1);
    let ix = market_order_ix(&e.ctx, "taker0", "BTC", &e.signaler.clone(), p);
    assert_eq!(code(&e.send(ix)), Some(6002), "the signaler role carries no trading rights");
}

#[test]
fn reducing_risk_is_never_blocked_by_an_event_window() {
    let Some(mut e) = env(500) else { return };
    e.buy(25).expect("open before the event");
    e.signal(e.signaler, T0 + 600).unwrap();
    let p = market_params(&e.ctx, Side::Ask, Some(99_500), 25);
    let ix = reduce_only_ix(&e.ctx, "taker0", "BTC", &e.agent.clone(), p);
    e.send(ix).expect("reduce-only passes under the event cap");
}
