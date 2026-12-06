//! Pyth cross-check (docs/09 D). Pure checks run against the real mainnet `Equity.US.NVDA/USD`
//! account bytes (fixture, read-only copy); the order path runs in LiteSVM with a planted
//! `PriceUpdateV2` owned by the Pyth receiver program.

pub mod common;

use common::client::*;
use common::with_compute_budget;
use guard::errors::GuardError;
use guard::events::*;
use guard::pyth::*;
use guard::state::*;
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::error::InstructionError as IE;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

const NVDA_FEED: &str = "b1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593";

fn feed(hex: &str) -> [u8; 32] {
    let mut out = [0u8; 32];
    for i in 0..32 {
        out[i] = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap();
    }
    out
}

fn rules(drift: u16, age: u32, conf: u16, feeds: &[(u64, [u8; 32])]) -> PythRules {
    let mut r = PythRules { max_drift_bps: drift, max_age_secs: age, max_conf_bps: conf, ..Default::default() };
    for (i, (a, f)) in feeds.iter().enumerate() {
        r.feeds[i] = PythFeed { asset_id: *a, feed_id: *f };
    }
    r
}

// ---------- pure: the real NVDA account ----------

fn real() -> PythPrice {
    parse_price_update_v2(include_bytes!("fixtures/pyth_nvda_us_push.bin")).expect("the mainnet NVDA account parses")
}

#[test]
fn the_real_mainnet_nvda_account_decodes() {
    let p = real();
    assert_eq!(p.feed_id, feed(NVDA_FEED));
    assert_eq!((p.price, p.conf, p.exponent, p.publish_time), (21_101_503, 11_050, -5, 1_787_759_686));
    assert_eq!(to_micro_usd(p.price, p.exponent), Some(211_015_030), "$211.01503 in micro-USD");
}

#[test]
fn drift_is_measured_in_bps_against_the_pyth_price() {
    let p = real();
    let r = rules(300, 86_400, 50, &[(1, p.feed_id)]);
    let now = p.publish_time + 60;
    let at = 211_015_030u128;
    assert_eq!(check(&r, &p.feed_id, &p, at, now), Ok(()));
    assert_eq!(check(&r, &p.feed_id, &p, at * 10_299 / 10_000, now), Ok(()), "2.99% above is inside 3%");
    assert_eq!(check(&r, &p.feed_id, &p, at * 10_301 / 10_000, now), Err(GuardError::PythDrift), "3.01% above");
    assert_eq!(check(&r, &p.feed_id, &p, at * 9_699 / 10_000, now), Err(GuardError::PythDrift), "3.01% below");
}

#[test]
fn an_unusable_price_is_6017_never_a_pass() {
    let p = real();
    let r = rules(300, 86_400, 50, &[(1, p.feed_id)]);
    let at = 211_015_030u128;
    let now = p.publish_time + 60;
    assert_eq!(check(&r, &[7; 32], &p, at, now), Err(GuardError::PythUnavailable), "wrong feed");
    assert_eq!(check(&r, &p.feed_id, &p, at, p.publish_time + 86_401), Err(GuardError::PythUnavailable), "older than max_age");
    assert_eq!(check(&r, &p.feed_id, &p, at, p.publish_time - 61), Err(GuardError::PythUnavailable), "published in the future");
    let wide = rules(300, 86_400, 4, &[(1, p.feed_id)]);
    assert_eq!(check(&wide, &p.feed_id, &p, at, now), Err(GuardError::PythUnavailable), "confidence 5 bps > 4");
    let neg = PythPrice { price: -1, ..p };
    assert_eq!(check(&r, &p.feed_id, &neg, at, now), Err(GuardError::PythUnavailable));
}

#[test]
fn partial_verification_and_wrong_accounts_do_not_parse() {
    let mut d = include_bytes!("fixtures/pyth_nvda_us_push.bin").to_vec();
    d[40] = 0; // Partial
    assert!(parse_price_update_v2(&d).is_none());
    d[40] = 1;
    d[0] ^= 1; // wrong discriminator
    assert!(parse_price_update_v2(&d).is_none());
    assert!(parse_price_update_v2(&d[..60]).is_none());
}

#[test]
fn phoenix_marks_convert_to_micro_usd() {
    // 100_000 ticks x tick 100 quote lots, 2 base-lot decimals: 100_000 x 100 x 10^2 = $10,000,000 per 1e6? check the algebra
    assert_eq!(phoenix_micro_usd(1, 100, 2), Some(10_000));
    assert_eq!(phoenix_micro_usd(1, 100, 0), Some(100));
    assert_eq!(phoenix_micro_usd(1_000, 100, -2), Some(1_000));
}

#[test]
fn rule_tightness_only_allows_stricter_changes_without_a_delay() {
    let f = feed(NVDA_FEED);
    let base = rules(300, 86_400, 50, &[(1, f)]);
    assert!(rules(200, 86_400, 50, &[(1, f)]).is_at_least_as_tight_as(&base));
    assert!(rules(300, 43_200, 40, &[(1, f), (2, [9; 32])]).is_at_least_as_tight_as(&base), "more feeds is stricter");
    assert!(!rules(301, 86_400, 50, &[(1, f)]).is_at_least_as_tight_as(&base));
    assert!(!rules(300, 86_401, 50, &[(1, f)]).is_at_least_as_tight_as(&base));
    assert!(!rules(300, 86_400, 51, &[(1, f)]).is_at_least_as_tight_as(&base));
    assert!(!rules(300, 86_400, 50, &[]).is_at_least_as_tight_as(&base), "dropping a feed loosens");
    assert!(!rules(300, 86_400, 50, &[(1, [8; 32])]).is_at_least_as_tight_as(&base), "swapping a feed loosens");
    assert!(!rules(0, 0, 0, &[]).is_at_least_as_tight_as(&base), "switching off loosens");
    assert!(base.is_at_least_as_tight_as(&PythRules::default()), "turning it on from off is stricter");
}

// ---------- order path in LiteSVM ----------

const RECEIVER: &str = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";

struct Env {
    ctx: SdkLocalnetContext,
    owner: Pubkey,
    trader: Pubkey,
    agent: Pubkey,
    btc: u64,
    feed: [u8; 32],
}

type Res = Result<litesvm::types::TransactionMetadata, FailedMeta>;

fn env(closed: bool) -> Option<Env> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    let (btc, _) = market_info(&ctx, "BTC");
    let agent = ctx.add_signer("agent", 5_000_000_000);
    let mut r = common::client::rules(&[(btc, 30)]);
    r.weekend_mode = WEEKEND_OFF;
    let mut e = Env { ctx, owner, trader, agent, btc, feed: feed(NVDA_FEED) };
    e.send(init_limits_ix(&owner, &trader, r)).expect("init");
    e.send(register_caller_ix(&owner, &trader, &agent, ROLE_AGENT, 0, 0)).expect("register");
    delegate_to_guard(&mut e.ctx, "taker0");
    if closed {
        set_session(&mut e.ctx, "BTC", true, true);
    }
    Some(e)
}

impl Env {
    fn send(&mut self, ix: Instruction) -> Res {
        self.ctx.try_send_instructions_with_metadata(with_compute_budget(ix), "payer")
    }
    fn enable(&mut self, drift: u16) {
        let (o, t, btc, f) = (self.owner, self.trader, self.btc, self.feed);
        self.send(set_pyth_ix(&o, &t, rules(drift, 3 * 86_400, 100, &[(btc, f)]))).expect("set_pyth");
    }
    /// A `PriceUpdateV2` at a fresh address, owned by `owner_program`, priced `pct` bps off the BTC mark.
    fn plant_price(&mut self, owner_program: &str, feed_id: [u8; 32], off_bps: i64, publish_time: i64) -> Pubkey {
        // mark = 100_000 ticks; tick size and base-lot decimals from the real orderbook account
        let (_, tick) = market_info(&self.ctx, "BTC");
        let ob: Pubkey = self.ctx.market("BTC").orderbook.parse().unwrap();
        let acct = self.ctx.svm.get_account(&ob).unwrap();
        let bld = phoenix_rise::accounts::orderbook::Orderbook::try_from_account_bytes(&acct.data).unwrap().header().base_lots_decimals();
        let micro = phoenix_micro_usd(100_000, tick, bld).unwrap() as i128;
        let micro = micro + micro * off_bps as i128 / 10_000;
        let price = (micro / 10) as i64; // exponent -5 => micro = price x 10
        let mut d = vec![0u8; 134];
        d[..8].copy_from_slice(&[0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd]);
        d[40] = 1;
        d[41..73].copy_from_slice(&feed_id);
        d[73..81].copy_from_slice(&price.to_le_bytes());
        d[81..89].copy_from_slice(&1u64.to_le_bytes()); // conf: tiny
        d[89..93].copy_from_slice(&(-5i32).to_le_bytes());
        d[93..101].copy_from_slice(&publish_time.to_le_bytes());
        let mut a = self.ctx.svm.get_account(&self.owner).unwrap();
        a.data = d;
        a.owner = owner_program.parse().unwrap();
        a.lamports = 10_000_000;
        let key = Pubkey::new_unique();
        self.ctx.svm.set_account(key, a).unwrap();
        key
    }
    fn buy(&mut self, pyth_price: Option<Pubkey>) -> Res {
        let p = market_params(&self.ctx, Side::Bid, Some(100_500), 25);
        let mut ix = market_order_ix(&self.ctx, "taker0", "BTC", &self.agent.clone(), p);
        if let Some(price) = pyth_price {
            ix.accounts.push(AccountMeta::new_readonly(pyth_pda(&self.trader), false));
            ix.accounts.push(AccountMeta::new_readonly(price, false));
        }
        self.send(ix)
    }
    fn refused_with(&self, r: &Res, code: u32) {
        assert_eq!(ix_error(r), Some(IE::Custom(code)), "{:?}", r.as_ref().err().map(|e| e.err.clone()));
        let logs = &r.as_ref().err().unwrap().meta.logs;
        let ev: OrderRefused = decode(&events_with_tag(logs, TAG_ORDER_REFUSED)[0]);
        assert_eq!(ev.code, code);
    }
}

#[test]
fn closed_session_and_a_matching_pyth_price_is_allowed() {
    let Some(mut e) = env(true) else { return };
    e.enable(300);
    let px = e.plant_price(RECEIVER, e.feed, 100, T0 - 30); // Pyth 1% from the mark
    e.buy(Some(px)).expect("within the drift limit");
}

#[test]
fn closed_session_and_a_drifted_pyth_price_is_refused_6016() {
    let Some(mut e) = env(true) else { return };
    e.enable(300);
    let px = e.plant_price(RECEIVER, e.feed, 1_000, T0 - 30); // Pyth 10% above the mark
    let r = e.buy(Some(px));
    e.refused_with(&r, 6016);
}

#[test]
fn closed_session_without_pyth_accounts_is_refused_6017() {
    let Some(mut e) = env(true) else { return };
    e.enable(300);
    let r = e.buy(None);
    e.refused_with(&r, 6017);
}

#[test]
fn stale_wrong_feed_and_foreign_owned_prices_are_6017() {
    let Some(mut e) = env(true) else { return };
    e.enable(300);
    let stale = e.plant_price(RECEIVER, e.feed, 0, T0 - 4 * 86_400);
    let r = e.buy(Some(stale));
    e.refused_with(&r, 6017);
    let other = e.plant_price(RECEIVER, [5; 32], 0, T0 - 30);
    let r = e.buy(Some(other));
    e.refused_with(&r, 6017);
    let fake = e.plant_price("11111111111111111111111111111111", e.feed, 0, T0 - 30);
    let r = e.buy(Some(fake));
    e.refused_with(&r, 6017);
    let fresh = e.plant_price(RECEIVER, e.feed, 0, T0 - 30);
    e.buy(Some(fresh)).expect("a good price passes after the refusals");
}

#[test]
fn an_open_session_never_needs_pyth() {
    let Some(mut e) = env(false) else { return };
    e.enable(300);
    e.buy(None).expect("session open: no cross-check");
}

#[test]
fn without_the_module_a_closed_session_order_is_unchanged() {
    let Some(mut e) = env(true) else { return };
    e.buy(None).expect("pyth not enabled: nothing is required");
}

#[test]
fn reducing_risk_never_needs_pyth() {
    let Some(mut e) = env(false) else { return };
    e.enable(300);
    e.buy(None).expect("open a position while the session is open");
    set_session(&mut e.ctx, "BTC", true, true);
    let p = market_params(&e.ctx, Side::Ask, Some(99_500), 1);
    let ix = reduce_only_ix(&e.ctx, "taker0", "BTC", &e.agent.clone(), p);
    e.send(ix).expect("reduce-only is allowed with no Pyth accounts");
}

#[test]
fn the_owner_tightens_at_once_but_loosens_only_after_the_delay() {
    let Some(mut e) = env(true) else { return };
    let (o, t, btc, f) = (e.owner, e.trader, e.btc, e.feed);
    e.enable(300);
    let cfg = |e: &Env| -> PythConfig {
        let d = e.ctx.svm.get_account(&pyth_pda(&t)).unwrap().data;
        borsh::from_slice(&d[..PythConfig::LEN]).unwrap()
    };
    e.send(set_pyth_ix(&o, &t, rules(200, 3 * 86_400, 100, &[(btc, f)]))).expect("tighter applies now");
    assert_eq!(cfg(&e).rules.max_drift_bps, 200);

    let m = e.send(set_pyth_ix(&o, &t, rules(500, 3 * 86_400, 100, &[(btc, f)]))).expect("looser is queued");
    assert_eq!(cfg(&e).rules.max_drift_bps, 200, "still 200 during the delay");
    let q: LoosenQueued = decode(&events_with_tag(&m.logs, TAG_LOOSEN_QUEUED)[0]);
    assert_eq!(q.kind, guard::ix::set_pyth::KIND_PYTH);
    assert_eq!(ix_error(&e.send(apply_pyth_ix(&t))), Some(IE::Custom(6011)), "too early");
    advance(&mut e.ctx, 24 * 3600 + 1);
    e.send(apply_pyth_ix(&t)).expect("anyone applies after the delay");
    assert_eq!(cfg(&e).rules.max_drift_bps, 500);

    // switching it off is a loosening too, and the order path keeps checking until it is applied
    e.send(set_pyth_ix(&o, &t, PythRules::default())).expect("queue off");
    assert_eq!(read_limits(&e.ctx, &t).pyth_on, 1);
    advance(&mut e.ctx, 24 * 3600 + 1);
    e.send(apply_pyth_ix(&t)).unwrap();
    assert_eq!(read_limits(&e.ctx, &t).pyth_on, 0);
}

#[test]
fn only_the_owner_configures_pyth_and_bad_rules_are_refused() {
    let Some(mut e) = env(true) else { return };
    let s = e.ctx.add_signer("stranger", 5_000_000_000);
    let (t, btc, f) = (e.trader, e.btc, e.feed);
    let r = e.send(set_pyth_ix(&s, &t, rules(300, 86_400, 100, &[(btc, f)])));
    assert_eq!(ix_error(&r), Some(IE::IncorrectAuthority));
    let o = e.owner;
    for bad in [rules(300, 0, 100, &[(btc, f)]), rules(300, 86_400, 100, &[]), rules(20_000, 86_400, 100, &[(btc, f)]), rules(300, 86_400, 100, &[(btc, f), (btc, [3; 32])])] {
        assert_eq!(ix_error(&e.send(set_pyth_ix(&o, &t, bad))), Some(IE::InvalidInstructionData));
    }
}
