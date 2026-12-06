//! Pure-logic tests: rules, pending changes, check pipeline. No VM. Every check has a case that
//! passes and a case that refuses, at the boundary.

use guard::checks::*;
use guard::errors::GuardError;
use guard::pending::{self, *};
use guard::rules::*;
use guard::state::*;

fn rules() -> Rules {
    let mut allowed = [0; MAX_MARKETS];
    let mut caps = [0; MAX_MARKETS];
    allowed[0] = 0; // asset id 0 is a real market (BTC in the fixture)
    caps[0] = 30;
    allowed[1] = 7;
    caps[1] = 100;
    Rules {
        allowed_markets: allowed,
        max_base_lots_per_order: caps,
        max_notional_usd: 1_000_000_000_000,
        max_position_notional_usd: 5_000_000_000_000,
        price_band_bps: 500,
        max_leverage_x100: 500,
        daily_loss_budget_quote: 1_000,
        loss_window_secs: 86_400,
        weekend_mode: WEEKEND_BLOCK,
        weekend_max_leverage_x100: 200,
        cooloff_after_liq_secs: 0,
        event_max_leverage_x100: 0,
        event_window_cap_secs: 0,
        loosen_delay_secs: 86_400,
    }
}

fn limits() -> Limits {
    let mut l = Limits::new([1; 32], [2; 32], &rules());
    l.window_start_ts = 1_000;
    l.window_start_equity = 10_000;
    l
}

fn pre() -> PreTrade {
    PreTrade {
        now: 1_800_000_000,
        asset_id: 0,
        base_lots: 10,
        price_ticks: Some(100_000),
        tick_size: 1,
        mark_ticks: 100_000,
        mark_slot: 200,
        slot: 200,
        equity: 10_000,
        caller_max_notional: 0,
        session_closed: false,
        copy: None,
    }
}

// ---------- rules ----------

#[test]
fn valid_rules_pass_validation() {
    assert_eq!(rules().validate(), Ok(()));
}

#[test]
fn each_invalid_rule_is_refused() {
    let bad: Vec<(&str, Box<dyn Fn(&mut Rules)>)> = vec![
        ("dup", Box::new(|r| { r.allowed_markets[1] = 0; })),
        ("empty slot with id", Box::new(|r| { r.max_base_lots_per_order[1] = 0; })),
        ("notional", Box::new(|r| r.max_notional_usd = 0)),
        ("position", Box::new(|r| r.max_position_notional_usd = 0)),
        ("band 0", Box::new(|r| r.price_band_bps = 0)),
        ("band >100%", Box::new(|r| r.price_band_bps = 10_001)),
        ("lev", Box::new(|r| r.max_leverage_x100 = 0)),
        ("weekend lev", Box::new(|r| r.weekend_max_leverage_x100 = 0)),
        ("budget", Box::new(|r| r.daily_loss_budget_quote = 0)),
        ("window", Box::new(|r| r.loss_window_secs = MIN_LOSS_WINDOW_SECS - 1)),
        ("weekend mode", Box::new(|r| r.weekend_mode = 3)),
        ("delay", Box::new(|r| r.loosen_delay_secs = MIN_LOOSEN_DELAY_SECS - 1)),
    ];
    for (name, f) in bad {
        let mut r = rules();
        f(&mut r);
        assert!(r.validate().is_err(), "{name} should be refused");
    }
}

#[test]
fn asset_id_zero_is_a_valid_market() {
    assert_eq!(rules().market_cap(0), Some(30));
    assert_eq!(rules().market_cap(7), Some(100));
    assert_eq!(rules().market_cap(8), None);
}

#[test]
fn identical_rules_are_tight_enough() {
    assert!(rules().is_at_least_as_tight_as(&rules()));
}

#[test]
fn each_field_tightens_and_loosens_correctly() {
    type Edit = Box<dyn Fn(&mut Rules)>;
    let cases: Vec<(&str, Edit, Edit)> = vec![
        ("market cap", Box::new(|r| r.max_base_lots_per_order[0] = 10), Box::new(|r| r.max_base_lots_per_order[0] = 31)),
        ("remove market", Box::new(|r| { r.max_base_lots_per_order[1] = 0; r.allowed_markets[1] = 0; }), Box::new(|r| { r.allowed_markets[2] = 9; r.max_base_lots_per_order[2] = 1; })),
        ("notional", Box::new(|r| r.max_notional_usd -= 1), Box::new(|r| r.max_notional_usd += 1)),
        ("position", Box::new(|r| r.max_position_notional_usd -= 1), Box::new(|r| r.max_position_notional_usd += 1)),
        ("band", Box::new(|r| r.price_band_bps -= 1), Box::new(|r| r.price_band_bps += 1)),
        ("leverage", Box::new(|r| r.max_leverage_x100 -= 1), Box::new(|r| r.max_leverage_x100 += 1)),
        ("budget", Box::new(|r| r.daily_loss_budget_quote -= 1), Box::new(|r| r.daily_loss_budget_quote += 1)),
        ("window longer is tighter", Box::new(|r| r.loss_window_secs += 1), Box::new(|r| r.loss_window_secs -= 1)),
        ("weekend mode", Box::new(|r| r.weekend_mode = WEEKEND_BLOCK), Box::new(|r| r.weekend_mode = WEEKEND_OFF)),
        ("weekend lev", Box::new(|r| r.weekend_max_leverage_x100 -= 1), Box::new(|r| r.weekend_max_leverage_x100 += 1)),
        ("cooloff longer is tighter", Box::new(|r| r.cooloff_after_liq_secs += 1), Box::new(|r| { r.cooloff_after_liq_secs = 0; })),
        ("delay longer is tighter", Box::new(|r| r.loosen_delay_secs += 1), Box::new(|r| r.loosen_delay_secs -= 1)),
    ];
    for (name, tighten, loosen) in cases {
        let mut base = rules();
        if name == "weekend mode" { base.weekend_mode = WEEKEND_REDUCED; }
        if name == "cooloff longer is tighter" { base.cooloff_after_liq_secs = 100; }
        let mut t = base.clone();
        tighten(&mut t);
        assert!(t.is_at_least_as_tight_as(&base), "{name}: tightening not recognised");
        let mut lo = base.clone();
        loosen(&mut lo);
        assert!(!lo.is_at_least_as_tight_as(&base), "{name}: loosening not detected");
    }
}

#[test]
fn weekend_strictness_order_is_off_reduced_block() {
    assert!(weekend_rank(WEEKEND_OFF) < weekend_rank(WEEKEND_REDUCED));
    assert!(weekend_rank(WEEKEND_REDUCED) < weekend_rank(WEEKEND_BLOCK));
}

#[test]
fn raising_one_market_cap_while_lowering_another_is_a_loosening() {
    let mut r = rules();
    r.max_base_lots_per_order[0] = 5;
    r.max_base_lots_per_order[1] = 101;
    assert!(!r.is_at_least_as_tight_as(&rules()));
}

#[test]
fn limits_rules_roundtrip_and_new_starts_with_unset_window() {
    let l = Limits::new([1; 32], [2; 32], &rules());
    assert_eq!(l.rules(), rules());
    assert_eq!(l.window_start_ts, 0);
    assert_eq!(l.paused, 0);
    assert_eq!(l.pending.kind, CHANGE_NONE);
}

// ---------- pending ----------

fn val(bytes: &[u8]) -> [u8; 64] {
    let mut v = [0u8; 64];
    v[..bytes.len()].copy_from_slice(bytes);
    v
}

#[test]
fn every_pending_kind_applies_its_value() {
    let r = rules();
    let mut set = Vec::new();
    set.extend(9u64.to_le_bytes());
    set.extend(40u64.to_le_bytes());
    let n = with_change(&r, SET_MARKET, &val(&set)).unwrap();
    assert_eq!(n.market_cap(9), Some(40));
    // existing market: raises the cap in place, no new slot
    let mut up = Vec::new();
    up.extend(7u64.to_le_bytes());
    up.extend(200u64.to_le_bytes());
    let n = with_change(&r, SET_MARKET, &val(&up)).unwrap();
    assert_eq!(n.market_cap(7), Some(200));
    assert_eq!(n.max_base_lots_per_order.iter().filter(|c| **c > 0).count(), 2);

    assert_eq!(with_change(&r, MAX_NOTIONAL, &val(&5u64.to_le_bytes())).unwrap().max_notional_usd, 5);
    assert_eq!(with_change(&r, MAX_POSITION_NOTIONAL, &val(&6u64.to_le_bytes())).unwrap().max_position_notional_usd, 6);
    assert_eq!(with_change(&r, PRICE_BAND, &val(&900u16.to_le_bytes())).unwrap().price_band_bps, 900);
    assert_eq!(with_change(&r, MAX_LEVERAGE, &val(&900u16.to_le_bytes())).unwrap().max_leverage_x100, 900);
    assert_eq!(with_change(&r, LOSS_BUDGET, &val(&77u64.to_le_bytes())).unwrap().daily_loss_budget_quote, 77);
    assert_eq!(with_change(&r, LOSS_WINDOW, &val(&120u32.to_le_bytes())).unwrap().loss_window_secs, 120);
    assert_eq!(with_change(&r, WEEKEND_MODE, &val(&[WEEKEND_OFF])).unwrap().weekend_mode, WEEKEND_OFF);
    assert_eq!(with_change(&r, WEEKEND_MAX_LEV, &val(&300u16.to_le_bytes())).unwrap().weekend_max_leverage_x100, 300);
    assert_eq!(with_change(&r, COOLOFF, &val(&5u32.to_le_bytes())).unwrap().cooloff_after_liq_secs, 5);
    assert_eq!(with_change(&r, LOOSEN_DELAY, &val(&MIN_LOOSEN_DELAY_SECS.to_le_bytes())).unwrap().loosen_delay_secs, MIN_LOOSEN_DELAY_SECS);
    assert_eq!(with_change(&r, UNPAUSE, &val(&[])).unwrap(), r);
}

#[test]
fn bad_pending_changes_are_refused() {
    let r = rules();
    assert!(with_change(&r, 99, &val(&[])).is_err(), "unknown kind");
    assert!(with_change(&r, MAX_NOTIONAL, &val(&0u64.to_le_bytes())).is_err(), "result must validate");
    let mut zero_cap = Vec::new();
    zero_cap.extend(9u64.to_le_bytes());
    zero_cap.extend(0u64.to_le_bytes());
    assert!(with_change(&r, SET_MARKET, &val(&zero_cap)).is_err(), "cap 0 is not a loosening");
    let mut full = r.clone();
    for i in 0..MAX_MARKETS {
        full.allowed_markets[i] = 100 + i as u64;
        full.max_base_lots_per_order[i] = 1;
    }
    let mut new_market = Vec::new();
    new_market.extend(999u64.to_le_bytes());
    new_market.extend(1u64.to_le_bytes());
    assert!(with_change(&full, SET_MARKET, &val(&new_market)).is_err(), "no free slot");
}

#[test]
fn loosens_detects_loosening_versus_tightening() {
    let r = rules();
    assert!(pending::loosens(&r, PRICE_BAND, &val(&900u16.to_le_bytes())).unwrap());
    assert!(!pending::loosens(&r, PRICE_BAND, &val(&100u16.to_le_bytes())).unwrap(), "tightening must use tighten_limits");
    assert!(pending::loosens(&r, UNPAUSE, &val(&[])).unwrap());
}

// ---------- checks, in spec order ----------

#[test]
fn clean_order_passes_all_pre_checks() {
    assert_eq!(pre_trade(&limits(), &pre()), Ok(()));
}

#[test]
fn paused_refuses_6003() {
    let mut l = limits();
    l.paused = 1;
    assert_eq!(pre_trade(&l, &pre()), Err(GuardError::Paused));
}

#[test]
fn market_not_allowlisted_refuses_6004() {
    let mut i = pre();
    i.asset_id = 8;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::MarketNotAllowed));
    let mut l = limits();
    l.max_base_lots_per_order = [0; MAX_MARKETS];
    assert_eq!(pre_trade(&l, &pre()), Err(GuardError::MarketNotAllowed), "no occupied slot allows nothing");
}

#[test]
fn size_cap_boundary_6001() {
    let mut i = pre();
    i.base_lots = 30;
    assert_eq!(pre_trade(&limits(), &i), Ok(()), "exactly at cap passes");
    i.base_lots = 31;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OverSizeCap));
}

#[test]
fn per_market_cap_is_per_market() {
    let mut i = pre();
    i.asset_id = 7;
    i.base_lots = 100;
    assert_eq!(pre_trade(&limits(), &i), Ok(()));
    i.asset_id = 0;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OverSizeCap));
}

#[test]
fn notional_owner_cap_boundary_6005() {
    let mut l = limits();
    let i = pre(); // 10 lots * 100_000 * 1 = 1_000_000
    l.max_notional_usd = 1_000_000;
    assert_eq!(pre_trade(&l, &i), Ok(()));
    l.max_notional_usd = 999_999;
    assert_eq!(pre_trade(&l, &i), Err(GuardError::OverNotional));
}

#[test]
fn notional_caller_subcap_6005_and_zero_means_none() {
    let mut i = pre();
    i.caller_max_notional = 1_000_000;
    assert_eq!(pre_trade(&limits(), &i), Ok(()));
    i.caller_max_notional = 999_999;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OverNotional));
    i.caller_max_notional = 0;
    assert_eq!(pre_trade(&limits(), &i), Ok(()));
}

#[test]
fn notional_overflow_fails_closed() {
    assert_eq!(notional_quote_lots(u64::MAX, u64::MAX, u64::MAX), None);
    let mut i = pre();
    i.tick_size = u64::MAX;
    i.price_ticks = Some(u64::MAX);
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OverNotional));
}

#[test]
fn price_band_both_sides_and_boundary_6006() {
    // mark 100_000, band 500 bps = 5_000
    let mut i = pre();
    i.price_ticks = Some(105_000);
    assert_eq!(pre_trade(&limits(), &i), Ok(()), "upper edge passes");
    i.price_ticks = Some(105_001);
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OutsidePriceBand));
    i.price_ticks = Some(95_000);
    assert_eq!(pre_trade(&limits(), &i), Ok(()), "lower edge passes");
    i.price_ticks = Some(94_999);
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OutsidePriceBand));
}

#[test]
fn missing_price_limit_refuses_6006() {
    let mut i = pre();
    i.price_ticks = None;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::OutsidePriceBand));
}

#[test]
fn stale_or_zero_mark_refuses_6013() {
    let mut i = pre();
    i.slot = 200 + MAX_MARK_AGE_SLOTS;
    assert_eq!(pre_trade(&limits(), &i), Ok(()), "exactly max age passes");
    i.slot = 200 + MAX_MARK_AGE_SLOTS + 1;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::MarkPriceStale));
    let mut i = pre();
    i.mark_ticks = 0;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::MarkPriceStale));
}

#[test]
fn loss_budget_boundary_6008() {
    let mut i = pre(); // start 10_000, budget 1_000
    i.equity = 9_000;
    assert_eq!(pre_trade(&limits(), &i), Ok(()), "exactly at budget passes");
    i.equity = 8_999;
    assert_eq!(pre_trade(&limits(), &i), Err(GuardError::LossBudgetHit));
    i.equity = 50_000;
    assert_eq!(pre_trade(&limits(), &i), Ok(()), "gains never refuse");
}

#[test]
fn check_order_follows_spec_order() {
    // Everything wrong at once: paused wins, then market, size, notional/price, band, loss.
    let mut l = limits();
    l.paused = 1;
    let mut i = pre();
    i.asset_id = 8;
    i.base_lots = 1_000;
    i.equity = 0;
    assert_eq!(pre_trade(&l, &i), Err(GuardError::Paused));
    l.paused = 0;
    assert_eq!(pre_trade(&l, &i), Err(GuardError::MarketNotAllowed));
    i.asset_id = 0;
    assert_eq!(pre_trade(&l, &i), Err(GuardError::OverSizeCap));
    i.base_lots = 10;
    i.price_ticks = Some(1);
    assert_eq!(pre_trade(&l, &i), Err(GuardError::OutsidePriceBand));
    i.price_ticks = Some(100_000);
    assert_eq!(pre_trade(&l, &i), Err(GuardError::LossBudgetHit));
}

#[test]
fn post_trade_position_cap_6005() {
    let mut l = limits();
    l.max_position_notional_usd = 1_000;
    assert_eq!(post_trade(&l, 1_000, 10_000, false, 0), Ok(()));
    assert_eq!(post_trade(&l, -1_000, 10_000, false, 0), Ok(()), "shorts count by absolute value");
    assert_eq!(post_trade(&l, 1_001, 10_000, false, 0), Err(GuardError::OverNotional));
    assert_eq!(post_trade(&l, -1_001, 10_000, false, 0), Err(GuardError::OverNotional));
}

#[test]
fn post_trade_leverage_boundary_6007() {
    let l = limits(); // 5x
    assert_eq!(post_trade(&l, 50_000, 10_000, false, 0), Ok(()), "exactly 5x passes");
    assert_eq!(post_trade(&l, 50_001, 10_000, false, 0), Err(GuardError::OverLeverage));
    assert_eq!(post_trade(&l, -50_001, 10_000, false, 0), Err(GuardError::OverLeverage));
    assert_eq!(post_trade(&l, 1, 0, false, 0), Err(GuardError::OverLeverage), "no equity, any position refuses");
    assert_eq!(post_trade(&l, 1, -5, false, 0), Err(GuardError::OverLeverage));
    assert_eq!(post_trade(&l, 0, 0, false, 0), Ok(()), "flat account passes");
}

#[test]
fn loss_window_rolls_only_when_expired_or_unset() {
    let mut l = limits(); // start 1_000, window 86_400
    assert!(!window_expired(&l, 1_000 + 86_399));
    assert!(window_expired(&l, 1_000 + 86_400));
    l.window_start_ts = 0;
    assert!(window_expired(&l, 5), "unset window counts as expired");
    roll_window(&mut l, 5_000, 42);
    assert_eq!((l.window_start_ts, l.window_start_equity), (5_000, 42));
}

// ---------- weekend (section 4) ----------

#[test]
fn weekend_block_refuses_only_when_closed_and_after_loss() {
    let mut l = Limits::new([1; 32], [2; 32], &rules());
    l.weekend_mode = WEEKEND_BLOCK;
    let mut i = pre();
    assert_eq!(pre_loss(&l, &i), Ok(()));
    i.session_closed = true;
    assert_eq!(pre_loss(&l, &i), Err(GuardError::WeekendRiskBlocked));
    l.weekend_mode = WEEKEND_OFF;
    assert_eq!(pre_loss(&l, &i), Ok(()));
    l.weekend_mode = WEEKEND_BLOCK;
    l.window_start_equity = 100_000;
    l.daily_loss_budget_quote = 1;
    assert_eq!(pre_loss(&l, &i), Err(GuardError::LossBudgetHit), "loss check precedes weekend");
}

#[test]
fn weekend_reduced_halves_band_and_caps_leverage_only_when_closed() {
    let mut l = Limits::new([1; 32], [2; 32], &rules());
    l.weekend_mode = WEEKEND_REDUCED;
    l.price_band_bps = 500;
    l.max_leverage_x100 = 1_000;
    l.weekend_max_leverage_x100 = 200;
    let mut i = pre();
    i.price_ticks = Some(104_000);
    assert_eq!(pre_mark(&l, &i), Ok(()));
    i.session_closed = true;
    assert_eq!(pre_mark(&l, &i), Err(GuardError::OutsidePriceBand));
    i.price_ticks = Some(102_500);
    assert_eq!(pre_mark(&l, &i), Ok(()));
    assert_eq!(post_trade(&l, 30_000, 10_000, false, 0), Ok(()), "3x ok when open");
    assert_eq!(post_trade(&l, 30_000, 10_000, true, 0), Err(GuardError::OverLeverage), "3x over the 2x weekend cap");
    assert_eq!(post_trade(&l, 20_000, 10_000, true, 0), Ok(()));
    l.weekend_max_leverage_x100 = 5_000;
    assert_eq!(effective_max_leverage_x100(&l, true, 0), 1_000, "weekend cap never loosens");
}

// ---------- copy max loss (section 5) ----------

#[test]
fn copy_max_loss_boundary_and_order_after_budget() {
    let l = Limits::new([1; 32], [2; 32], &rules());
    let mut i = pre();
    i.equity = 9_000;
    i.copy = Some((10_000, 1_000));
    assert_eq!(pre_loss(&l, &i), Ok(()), "exactly max_loss below start passes");
    i.equity = 8_999;
    assert_eq!(pre_loss(&l, &i), Err(GuardError::CopyMaxLossHit));
    i.copy = None;
    assert_eq!(pre_loss(&l, &i), Ok(()), "no link, no copy limit");
    let mut l2 = l.clone();
    l2.window_start_equity = 100_000;
    l2.daily_loss_budget_quote = 1;
    i.copy = Some((10_000, 1_000));
    assert_eq!(pre_loss(&l2, &i), Err(GuardError::LossBudgetHit), "6008 precedes 7001");
}
