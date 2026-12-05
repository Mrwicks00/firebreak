//! Limits administration in LiteSVM: init, tighten, queue/apply/cancel loosening, callers,
//! pause/unpause, revoke. Each instruction has a passing case and refusing cases; time-dependent
//! behaviour uses a clock warp.

pub mod common;

use common::client::*;
use common::with_compute_budget;
use guard::events::*;
use guard::pending;
use guard::state::*;
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::Instruction;
use solana_instruction::error::InstructionError as IE;
use solana_pubkey::Pubkey;

const BTC: u64 = 0;
const SOL: u64 = 1;

struct Env {
    ctx: SdkLocalnetContext,
    owner: Pubkey,
    trader: Pubkey,
}

fn env() -> Option<Env> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    Some(Env { ctx, owner, trader })
}

impl Env {
    fn send(&mut self, ix: Instruction) -> Result<litesvm::types::TransactionMetadata, FailedMeta> {
        self.ctx.try_send_instructions_with_metadata(with_compute_budget(ix), "payer")
    }
    fn init(&mut self) {
        let ix = init_limits_ix(&self.owner, &self.trader, rules(&[(BTC, 30), (SOL, 100)]));
        self.send(ix).expect("init_limits");
    }
    fn limits(&self) -> Limits {
        read_limits(&self.ctx, &self.trader)
    }
    fn stranger(&mut self) -> Pubkey {
        let s = self.ctx.add_signer("stranger", 5_000_000_000);
        s
    }
}

// ---------- init_limits ----------

#[test]
fn init_creates_limits_owned_by_guard_and_emits_event() {
    let Some(mut e) = env() else { return };
    let ix = init_limits_ix(&e.owner, &e.trader, rules(&[(BTC, 30)]));
    let m = e.send(ix).expect("init");
    let l = e.limits();
    assert_eq!(l.owner, e.owner.to_bytes());
    assert_eq!(l.trader_account, e.trader.to_bytes());
    assert_eq!(l.rules(), rules(&[(BTC, 30)]));
    assert_eq!((l.paused, l.window_start_ts), (0, 0));
    let evs = events_with_tag(&m.logs, TAG_LIMITS_CHANGED);
    assert_eq!(evs.len(), 1);
    assert_eq!(decode::<LimitsChanged>(&evs[0]), LimitsChanged { trader: e.trader.to_bytes(), ts: T0 });
}

#[test]
fn init_refused_when_signer_is_not_the_trader_authority() {
    let Some(mut e) = env() else { return };
    let s = e.stranger();
    let r = e.send(init_limits_ix(&s, &e.trader, rules(&[(BTC, 30)])));
    assert_eq!(ix_error(&r), Some(IE::IncorrectAuthority), "squatting someone's limits must fail");
}

#[test]
fn init_refused_for_a_non_phoenix_account() {
    let Some(mut e) = env() else { return };
    // the owner's own wallet is not a Phoenix trader account
    let r = e.send(init_limits_ix(&e.owner.clone(), &e.owner.clone(), rules(&[(BTC, 30)])));
    assert_eq!(ix_error(&r), Some(IE::IllegalOwner));
}

#[test]
fn init_twice_refused() {
    let Some(mut e) = env() else { return };
    e.init();
    let r = e.send(init_limits_ix(&e.owner.clone(), &e.trader.clone(), rules(&[(BTC, 30)])));
    assert_eq!(ix_error(&r), Some(IE::AccountAlreadyInitialized));
}

#[test]
fn init_refused_with_invalid_rules() {
    let Some(mut e) = env() else { return };
    let mut bad = rules(&[(BTC, 30)]);
    bad.price_band_bps = 0;
    let r = e.send(init_limits_ix(&e.owner.clone(), &e.trader.clone(), bad));
    assert_eq!(ix_error(&r), Some(IE::InvalidArgument));
    assert!(e.ctx.svm.get_account(&limits_pda(&e.trader)).is_none() || e.ctx.svm.get_account(&limits_pda(&e.trader)).unwrap().lamports == 0);
}

fn prefunded_init(lamports: u64) {
    let Some(mut e) = env() else { return };
    // a griefer sends lamports to the (predictable) limits PDA before init
    let pda = limits_pda(&e.trader);
    e.ctx.svm.airdrop(&pda, lamports).unwrap();
    let ix = init_limits_ix(&e.owner.clone(), &e.trader.clone(), rules(&[(BTC, 30)]));
    e.send(ix).expect("init must still work");
    assert_eq!(e.limits().rules(), rules(&[(BTC, 30)]));
}

#[test]
fn init_survives_a_prefunded_limits_address_below_rent() {
    prefunded_init(890_880); // 0-byte rent minimum: less than the Limits account needs
}

#[test]
fn init_survives_a_prefunded_limits_address_above_rent() {
    prefunded_init(100_000_000); // more than enough: no top-up transfer needed
}

// ---------- tighten_limits ----------

#[test]
fn tighten_applies_immediately_and_clears_pending() {
    let Some(mut e) = env() else { return };
    e.init();
    let o = e.owner;
    let t = e.trader;
    e.send(queue_loosen_ix(&o, &t, pending::PRICE_BAND, &900u16.to_le_bytes())).unwrap();
    assert_ne!(e.limits().pending.kind, CHANGE_NONE);
    let mut tighter = e.limits().rules();
    tighter.price_band_bps = 100;
    tighter.max_base_lots_per_order[0] = 5;
    let m = e.send(tighten_ix(&o, &t, tighter.clone())).expect("tighten");
    assert_eq!(e.limits().rules(), tighter);
    assert_eq!(e.limits().pending.kind, CHANGE_NONE, "tightening drops a queued loosening");
    assert_eq!(events_with_tag(&m.logs, TAG_LIMITS_CHANGED).len(), 1);
}

#[test]
fn tighten_refuses_any_loosening_with_6011() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let mut r = e.limits().rules();
    r.price_band_bps += 1;
    let res = e.send(tighten_ix(&o, &t, r));
    assert_eq!(ix_error(&res), Some(custom(6011)));
    assert_eq!(e.limits().price_band_bps, 500, "state unchanged");
}

#[test]
fn tighten_refused_for_non_owner() {
    let Some(mut e) = env() else { return };
    e.init();
    let s = e.stranger();
    let t = e.trader;
    let res = e.send(tighten_ix(&s, &t, e.limits().rules()));
    assert_eq!(ix_error(&res), Some(IE::IncorrectAuthority));
}

#[test]
fn tighten_refused_with_invalid_rules() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let mut r = e.limits().rules();
    r.max_leverage_x100 = 0;
    assert_eq!(ix_error(&e.send(tighten_ix(&o, &t, r))), Some(IE::InvalidArgument));
}

// ---------- queue_loosen / apply_pending / cancel_pending ----------

#[test]
fn queue_loosen_sets_pending_with_delay_and_event() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let m = e.send(queue_loosen_ix(&o, &t, pending::PRICE_BAND, &900u16.to_le_bytes())).expect("queue");
    let p = e.limits().pending;
    assert_eq!(p.kind, pending::PRICE_BAND);
    assert_eq!(p.ready_ts, T0 + DAY);
    assert_eq!(e.limits().price_band_bps, 500, "not applied yet");
    let ev = events_with_tag(&m.logs, TAG_LOOSEN_QUEUED);
    assert_eq!(decode::<LoosenQueued>(&ev[0]), LoosenQueued { trader: t.to_bytes(), kind: pending::PRICE_BAND, ready_ts: T0 + DAY });
}

#[test]
fn queue_loosen_refusals() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    // a tightening is not a loosening
    let r = e.send(queue_loosen_ix(&o, &t, pending::PRICE_BAND, &100u16.to_le_bytes()));
    assert_eq!(ix_error(&r), Some(IE::InvalidArgument));
    // unknown kind
    assert_eq!(ix_error(&e.send(queue_loosen_ix(&o, &t, 99, &[]))), Some(IE::InvalidArgument));
    // non-owner
    let s = e.stranger();
    let r = e.send(queue_loosen_ix(&s, &t, pending::PRICE_BAND, &900u16.to_le_bytes()));
    assert_eq!(ix_error(&r), Some(IE::IncorrectAuthority));
    // unpause while not paused
    assert_eq!(ix_error(&e.send(unpause_ix(&o, &t))), Some(IE::InvalidArgument));
    // only one pending at a time
    e.send(queue_loosen_ix(&o, &t, pending::PRICE_BAND, &900u16.to_le_bytes())).unwrap();
    let r = e.send(queue_loosen_ix(&o, &t, pending::MAX_LEVERAGE, &20_000u16.to_le_bytes()));
    assert_eq!(ix_error(&r), Some(IE::InvalidArgument));
}

#[test]
fn apply_pending_refused_before_ready_then_applied_by_anyone_after() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    e.send(queue_loosen_ix(&o, &t, pending::PRICE_BAND, &900u16.to_le_bytes())).unwrap();

    advance(&mut e.ctx, DAY - 1);
    let r = e.send(apply_pending_ix(&t));
    assert_eq!(ix_error(&r), Some(custom(6011)), "one second early");
    assert_eq!(e.limits().price_band_bps, 500);

    advance(&mut e.ctx, 1);
    let m = e.send(apply_pending_ix(&t)).expect("apply at ready_ts");
    assert_eq!(e.limits().price_band_bps, 900);
    assert_eq!(e.limits().pending.kind, CHANGE_NONE);
    assert_eq!(events_with_tag(&m.logs, TAG_LIMITS_CHANGED).len(), 1);

    let r = e.send(apply_pending_ix(&t));
    assert_eq!(ix_error(&r), Some(IE::InvalidArgument), "nothing pending any more");
}

#[test]
fn apply_pending_adds_a_market() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let mut v = Vec::new();
    v.extend(5u64.to_le_bytes());
    v.extend(12u64.to_le_bytes());
    e.send(queue_loosen_ix(&o, &t, pending::SET_MARKET, &v)).unwrap();
    advance(&mut e.ctx, DAY);
    e.send(apply_pending_ix(&t)).unwrap();
    assert_eq!(e.limits().rules().market_cap(5), Some(12));
    assert_eq!(e.limits().rules().market_cap(BTC), Some(30), "others untouched");
}

#[test]
fn cancel_pending_drops_it_owner_only() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    e.send(queue_loosen_ix(&o, &t, pending::PRICE_BAND, &900u16.to_le_bytes())).unwrap();
    let s = e.stranger();
    assert_eq!(ix_error(&e.send(cancel_pending_ix(&s, &t))), Some(IE::IncorrectAuthority));
    e.send(cancel_pending_ix(&o, &t)).unwrap();
    assert_eq!(e.limits().pending.kind, CHANGE_NONE);
    advance(&mut e.ctx, DAY);
    assert_eq!(ix_error(&e.send(apply_pending_ix(&t))), Some(IE::InvalidArgument));
    assert_eq!(e.limits().price_band_bps, 500);
}

// ---------- pause / unpause ----------

#[test]
fn pause_is_immediate_and_unpause_is_delayed() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let s = e.stranger();
    assert_eq!(ix_error(&e.send(pause_ix(&s, &t))), Some(IE::IncorrectAuthority));

    let m = e.send(pause_ix(&o, &t)).unwrap();
    assert_eq!(e.limits().paused, 1);
    let ev = events_with_tag(&m.logs, TAG_PAUSED);
    assert_eq!(decode::<Paused>(&ev[0]), Paused { trader: t.to_bytes(), paused: true, ts: T0 });

    e.send(unpause_ix(&o, &t)).unwrap();
    assert_eq!(e.limits().paused, 1, "still paused until the delay passes");
    assert_eq!(ix_error(&e.send(apply_pending_ix(&t))), Some(custom(6011)));
    advance(&mut e.ctx, DAY);
    let m = e.send(apply_pending_ix(&t)).unwrap();
    assert_eq!(e.limits().paused, 0);
    let ev = events_with_tag(&m.logs, TAG_PAUSED);
    assert_eq!(decode::<Paused>(&ev[0]).paused, false);
}

// ---------- callers ----------

#[test]
fn register_caller_creates_and_remove_closes_returning_rent() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let agent = Pubkey::new_unique();
    e.send(register_caller_ix(&o, &t, &agent, ROLE_AGENT, 777, T0 + 1_000)).expect("register");
    assert_eq!(
        read_caller(&e.ctx, &t, &agent),
        Some(Caller { key: agent.to_bytes(), role: ROLE_AGENT, max_notional_usd: 777, expires_ts: T0 + 1_000 })
    );
    let before = e.ctx.svm.get_balance(&o).unwrap();
    e.send(remove_caller_ix(&o, &t, &agent)).expect("remove");
    assert_eq!(read_caller(&e.ctx, &t, &agent), None, "account closed");
    assert!(e.ctx.svm.get_balance(&o).unwrap() > before, "rent returned to the owner");
}

#[test]
fn register_caller_refusals() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let agent = Pubkey::new_unique();
    let s = e.stranger();
    assert_eq!(ix_error(&e.send(register_caller_ix(&s, &t, &agent, 0, 0, 0))), Some(IE::IncorrectAuthority));
    assert_eq!(ix_error(&e.send(register_caller_ix(&o, &t, &agent, 9, 0, 0))), Some(IE::InvalidArgument), "bad role");
    assert_eq!(ix_error(&e.send(register_caller_ix(&o, &t, &agent, 0, 0, T0))), Some(IE::InvalidArgument), "already expired");
    e.send(register_caller_ix(&o, &t, &agent, 0, 0, 0)).unwrap();
    assert_eq!(ix_error(&e.send(register_caller_ix(&o, &t, &agent, 0, 0, 0))), Some(IE::AccountAlreadyInitialized), "duplicate");
}

#[test]
fn remove_caller_refused_for_non_owner_and_unknown_caller() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let agent = Pubkey::new_unique();
    e.send(register_caller_ix(&o, &t, &agent, 0, 0, 0)).unwrap();
    let s = e.stranger();
    assert_eq!(ix_error(&e.send(remove_caller_ix(&s, &t, &agent))), Some(IE::IncorrectAuthority));
    assert!(read_caller(&e.ctx, &t, &agent).is_some(), "still there");
    let ghost = Pubkey::new_unique();
    assert!(e.send(remove_caller_ix(&o, &t, &ghost)).is_err());
}

// ---------- revoke ----------

#[test]
fn revoke_pauses_closes_callers_and_clears_pending() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let (a1, a2) = (Pubkey::new_unique(), Pubkey::new_unique());
    e.send(register_caller_ix(&o, &t, &a1, ROLE_AGENT, 0, 0)).unwrap();
    e.send(register_caller_ix(&o, &t, &a2, ROLE_OPERATOR, 0, 0)).unwrap();
    e.send(pause_ix(&o, &t)).unwrap();
    e.send(unpause_ix(&o, &t)).unwrap();
    assert_ne!(e.limits().pending.kind, CHANGE_NONE);

    let m = e.send(revoke_ix(&o, &t, &[a1, a2])).expect("revoke");
    assert_eq!(read_caller(&e.ctx, &t, &a1), None);
    assert_eq!(read_caller(&e.ctx, &t, &a2), None);
    let l = e.limits();
    assert_eq!(l.paused, 1);
    assert_eq!(l.pending.kind, CHANGE_NONE, "a queued unpause cannot undo a revoke");
    assert_eq!(events_with_tag(&m.logs, TAG_REVOKED).len(), 1);
}

#[test]
fn revoke_refusals() {
    let Some(mut e) = env() else { return };
    e.init();
    let (o, t) = (e.owner, e.trader);
    let a1 = Pubkey::new_unique();
    e.send(register_caller_ix(&o, &t, &a1, 0, 0, 0)).unwrap();
    let s = e.stranger();
    assert_eq!(ix_error(&e.send(revoke_ix(&s, &t, &[a1]))), Some(IE::IncorrectAuthority));
    // a caller account that belongs to a different trader account must not be closable here
    let other_trader = Pubkey::new_unique();
    let mut ix = revoke_ix(&o, &t, &[a1]);
    ix.accounts[2].pubkey = caller_pda(&other_trader, &a1);
    assert!(e.send(ix).is_err());
    assert!(read_caller(&e.ctx, &t, &a1).is_some());
}
