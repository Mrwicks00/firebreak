//! Golden fixtures shared with the TypeScript services (`services/test/fixtures/golden.json`).
//! The Rust program is the source of truth: this test regenerates the JSON in memory and compares
//! it with the committed file (run with `UPDATE_GOLDEN=1` to rewrite it). The TS tests decode the
//! same bytes, so the two sides cannot drift apart silently.

use borsh::to_vec;
use guard::events::{self, *};
use guard::ix::{follow, guarded_limit_order, guarded_market_order, register_operator};
use phoenix_rise::ix::types::{SelfTradeBehavior, Side};
use solana_pubkey::Pubkey;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
fn k(n: u8) -> Key {
    [n; 32]
}

fn render() -> String {
    let id = Pubkey::new_from_array(guard::ID);
    let pda = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &id).0.to_string();
    let (trader, caller, leader, operator) = (Pubkey::new_from_array(k(1)), Pubkey::new_from_array(k(2)), Pubkey::new_from_array(k(3)), Pubkey::new_from_array(k(4)));
    let ev = [
        ("order_allowed", events::encode(TAG_ORDER_ALLOWED, &OrderAllowed { trader: k(1), caller: k(2), market: 2, side: 1, base_lots: 25, price: 100_500, ts: 1_800_000_123 })),
        ("order_refused", events::encode(TAG_ORDER_REFUSED, &OrderRefused { trader: k(1), caller: k(2), market: 0, code: 6006, ts: 1_800_000_124 })),
        ("limits_changed", events::encode(TAG_LIMITS_CHANGED, &LimitsChanged { trader: k(1), ts: 5 })),
        ("loosen_queued", events::encode(TAG_LOOSEN_QUEUED, &LoosenQueued { trader: k(1), kind: 5, ready_ts: 99 })),
        ("followed", events::encode(TAG_FOLLOWED, &Followed { follower_trader: k(1), leader_trader: k(3), size_ratio_bps: 10_000, max_loss_quote: 1_000_000, start_equity: 10_000_000_000_000, leader_operator: k(4), fee_bps: 10, ts: 7 })),
        ("unfollowed", events::encode(TAG_UNFOLLOWED, &Unfollowed { follower_trader: k(1), leader_trader: k(3), ts: 8 })),
        ("paused", events::encode(TAG_PAUSED, &Paused { trader: k(1), paused: true, ts: 9 })),
        ("revoked", events::encode(TAG_REVOKED, &Revoked { trader: k(1), ts: 10 })),
        ("equity_snapshot", events::encode(TAG_EQUITY_SNAPSHOT, &EquitySnapshot { trader: k(1), equity: -42, window_start_ts: 11, ts: 12 })),
        ("operator_registered", events::encode(TAG_OPERATOR_REGISTERED, &OperatorRegistered { operator: k(4), builder_code: k(5), fee_bps: 10, ts: 13 })),
        ("escape_enabled", events::encode(TAG_ESCAPE_ENABLED, &EscapeEnabled { trader: k(1), owner: k(2), home: k(6), home_delay_secs: 86_400, ts: 14 })),
        ("escape_exit", events::encode(TAG_ESCAPE_EXIT, &EscapeExit { trader: k(1), signer: k(2), amount: 5_000_000, home_token: k(7), by_keeper: true, ts: 15 })),
        ("escape_refused", events::encode(TAG_ESCAPE_REFUSED, &EscapeRefused { trader: k(1), signer: k(2), code: 8002, ts: 16 })),
        ("home_change", events::encode(TAG_HOME_CHANGE, &HomeChange { trader: k(1), kind: 0, home: k(6), ready_ts: 17, ts: 18 })),
        ("event_risk_set", events::encode(TAG_EVENT_RISK_SET, &EventRiskSet { trader: k(1), signer: k(2), until_ts: 21, ts: 22 })),
        ("cooloff_started", events::encode(TAG_COOLOFF_STARTED, &CoolOffStarted { trader: k(1), until_ts: 19, reason: 1, ts: 20 })),
    ];
    let market = guarded_market_order::Params {
        side: Side::Ask,
        price_in_ticks: Some(99_500),
        num_base_lots: 25,
        num_quote_lots: None,
        min_base_lots_to_fill: 0,
        min_quote_lots_to_fill: 0,
        self_trade_behavior: SelfTradeBehavior::CancelProvide,
        match_limit: Some(7),
        client_order_id: 0x0102030405060708090a0b0c0d0e0f10,
        last_valid_slot: None,
        cancel_existing: true,
        global_trader_index_count: 1,
        active_trader_buffer_count: 2,
    };
    let limit = guarded_limit_order::Params {
        side: Side::Bid,
        price_in_ticks: 100_000,
        num_base_lots: 10,
        self_trade_behavior: SelfTradeBehavior::Abort,
        match_limit: None,
        client_order_id: 2,
        last_valid_slot: Some(123),
        cancel_existing: false,
        global_trader_index_count: 1,
        active_trader_buffer_count: 2,
    };
    let fol = follow::Params { global_trader_index_count: 1, active_trader_buffer_count: 2, leader_trader: k(3), size_ratio_bps: 2_500, max_loss_quote: 777, leader_operator: k(4) };
    let reg = register_operator::Params { builder_code: k(5), fee_bps: 10, name: [b'x'; 32] };
    let mut allowed = [0u64; guard::state::MAX_MARKETS];
    let mut caps = [0u64; guard::state::MAX_MARKETS];
    allowed[0] = 39; caps[0] = 50;
    allowed[1] = 1; caps[1] = 7;
    let rules = guard::rules::Rules {
        allowed_markets: allowed, max_base_lots_per_order: caps, max_notional_usd: 1_000_000, max_position_notional_usd: 5_000_000,
        price_band_bps: 500, max_leverage_x100: 1_000, daily_loss_budget_quote: 123_456, loss_window_secs: 86_400,
        weekend_mode: 2, weekend_max_leverage_x100: 200, cooloff_after_liq_secs: 3_600, loosen_delay_secs: 86_400, event_max_leverage_x100: 300, event_window_cap_secs: 7_200,
    };
    let init = guard::ix::init_limits::Params { rules };
    let regc = guard::ix::register_caller::Params { caller: k(6), role: 1, max_notional_usd: 999, expires_ts: -5 };
    let ixs = [
        ("init_limits", market_tag(guard::ix::INIT_LIMITS, &to_vec(&init).unwrap())),
        ("register_caller", market_tag(guard::ix::REGISTER_CALLER, &to_vec(&regc).unwrap())),
        ("guarded_market_order", market_tag(guard::ix::GUARDED_MARKET_ORDER, &to_vec(&market).unwrap())),
        ("guarded_limit_order", market_tag(guard::ix::GUARDED_LIMIT_ORDER, &to_vec(&limit).unwrap())),
        ("follow", market_tag(guard::ix::FOLLOW, &to_vec(&fol).unwrap())),
        ("register_operator", market_tag(guard::ix::REGISTER_OPERATOR, &to_vec(&reg).unwrap())),
        ("escape_enable", market_tag(guard::ix::ESCAPE_ENABLE, &to_vec(&guard::ix::escape_enable::Params { home: k(6), home_delay_secs: 86_400 }).unwrap())),
        ("escape_deposit", market_tag(guard::ix::ESCAPE_DEPOSIT, &to_vec(&guard::ix::escape_deposit::Params { amount: 7, global_trader_index_count: 2, active_trader_buffer_count: 3 }).unwrap())),
        ("escape_withdraw", market_tag(guard::ix::ESCAPE_WITHDRAW, &to_vec(&guard::ix::escape_withdraw::Params { amount: 5_000_000, global_trader_index_count: 2, active_trader_buffer_count: 3 }).unwrap())),
        ("set_pyth", market_tag(guard::ix::SET_PYTH, &to_vec(&guard::ix::set_pyth::Params { rules: { let mut r = guard::state::PythRules { max_drift_bps: 300, max_age_secs: 259_200, max_conf_bps: 100, ..Default::default() }; r.feeds[0] = guard::state::PythFeed { asset_id: 39, feed_id: k(8) }; r.feeds[1] = guard::state::PythFeed { asset_id: 1, feed_id: k(9) }; r } }).unwrap())),
        ("set_event_risk", market_tag(guard::ix::SET_EVENT_RISK, &to_vec(&guard::ix::set_event_risk::Params { until_ts: 1_700_000_000 }).unwrap())),
        ("trigger_cooloff", market_tag(guard::ix::TRIGGER_COOLOFF, &to_vec(&guard::ix::trigger_cooloff::Params { global_trader_index_count: 2, active_trader_buffer_count: 3 }).unwrap())),
        ("escape_home_queue", market_tag(guard::ix::ESCAPE_HOME_QUEUE, &to_vec(&guard::ix::escape_home_queue::Params { new_home: k(6) }).unwrap())),
    ];
    let phoenix: Pubkey = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih".parse().unwrap();
    let phoenix_trader = Pubkey::find_program_address(&[b"trader", trader.as_ref(), &[0u8, 0u8]], &phoenix).0.to_string();
    let phoenix_trader_sub = Pubkey::find_program_address(&[b"trader", trader.as_ref(), &[1u8, 3u8]], &phoenix).0.to_string();
    let pdas = [
        ("phoenix_trader_0_0", phoenix_trader),
        ("phoenix_trader_1_3", phoenix_trader_sub),
        ("guard", pda(&[guard::seeds::GUARD, trader.as_ref()])),
        ("limits", pda(&[guard::seeds::LIMITS, trader.as_ref()])),
        ("caller", pda(&[guard::seeds::CALLER, trader.as_ref(), caller.as_ref()])),
        ("copy", pda(&[guard::seeds::COPY, trader.as_ref(), leader.as_ref()])),
        ("operator", pda(&[guard::seeds::OPERATOR, operator.as_ref()])),
        ("exit", pda(&[guard::seeds::EXIT, caller.as_ref()])),
    ];
    // Cool-off trigger parity cases: real `Limits` bytes + the Rust decision, replayed by services/cooloff.
    let cooloff_cases: Vec<String> = {
        use guard::checks::cooloff_trigger;
        let base = |edit: &dyn Fn(&mut guard::state::Limits)| {
            let mut r = guard::rules::Rules {
                allowed_markets: [0; guard::state::MAX_MARKETS], max_base_lots_per_order: [0; guard::state::MAX_MARKETS],
                max_notional_usd: 1_000_000, max_position_notional_usd: 5_000_000, price_band_bps: 500, max_leverage_x100: 1_000,
                daily_loss_budget_quote: 1_000, loss_window_secs: 86_400, weekend_mode: 0, weekend_max_leverage_x100: 200,
                cooloff_after_liq_secs: 3_600, loosen_delay_secs: 86_400, event_max_leverage_x100: 0, event_window_cap_secs: 0,
            };
            r.allowed_markets[0] = 1;
            r.max_base_lots_per_order[0] = 10;
            let mut l = guard::state::Limits::new(k(1), k(2), &r);
            l.window_start_ts = 1_000;
            l.window_start_equity = 100_000;
            edit(&mut l);
            l
        };
        // (name, limits edit, equity, liquidatable, now)
        let cases: Vec<(&str, guard::state::Limits, i64, bool, i64)> = vec![
            ("module off", base(&|l| l.cooloff_after_liq_secs = 0), 0, true, 2_000),
            ("healthy inside window", base(&|_| {}), 100_000, false, 2_000),
            ("exactly at the budget is not a breach", base(&|_| {}), 99_000, false, 2_000),
            ("one below the budget", base(&|_| {}), 98_999, false, 2_000),
            ("breach but window expired", base(&|_| {}), 50_000, false, 1_000 + 86_400),
            ("breach with window unset", base(&|l| l.window_start_ts = 0), 50_000, false, 2_000),
            ("liquidatable", base(&|_| {}), 100_000, true, 2_000),
            ("liquidatable even with expired window", base(&|_| {}), 100_000, true, 1_000 + 90_000),
            ("running cool-off is never shortened", base(&|l| l.cooloff_until_ts = 99_999), 98_000, false, 2_000),
            ("running shorter cool-off is extended", base(&|l| l.cooloff_until_ts = 2_100), 98_000, false, 2_000),
        ];
        cases
            .into_iter()
            .map(|(name, l, eq, liq, now)| {
                let out = match cooloff_trigger(&l, eq, liq, now) {
                    Some((until, reason)) => format!("[{until}, {reason}]"),
                    None => "null".to_string(),
                };
                format!("    {{ \"name\": \"{name}\", \"limits\": \"{}\", \"equity\": {eq}, \"liquidatable\": {liq}, \"now\": {now}, \"expect\": {out} }}", hex(&to_vec(&l).unwrap()))
            })
            .collect()
    };
    let j = |items: Vec<(&str, String)>| items.iter().map(|(n, v)| format!("    \"{n}\": \"{v}\"")).collect::<Vec<_>>().join(",\n");
    format!(
        "{{\n  \"program_id\": \"{id}\",\n  \"keys\": {{ \"trader\": \"{trader}\", \"caller\": \"{caller}\", \"leader\": \"{leader}\", \"operator\": \"{operator}\" }},\n  \"events\": {{\n{}\n  }},\n  \"ix\": {{\n{}\n  }},\n  \"pdas\": {{\n{}\n  }},\n  \"cooloff\": [\n{}\n  ]\n}}\n",
        j(ev.iter().map(|(n, b)| (*n, hex(b))).collect()),
        j(ixs.iter().map(|(n, b)| (*n, hex(b))).collect()),
        j(pdas.iter().map(|(n, p)| (*n, p.clone())).collect()),
        cooloff_cases.join(",\n"),
    )
}

fn market_tag(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut v = vec![tag];
    v.extend_from_slice(body);
    v
}

#[test]
fn golden_fixtures_match_the_committed_file() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../services/test/fixtures/golden.json");
    let fresh = render();
    if std::env::var("UPDATE_GOLDEN").is_ok() {
        std::fs::write(path, &fresh).unwrap();
        return;
    }
    let committed = std::fs::read_to_string(path).expect("golden.json missing: run with UPDATE_GOLDEN=1");
    assert_eq!(committed, fresh, "services/test/fixtures/golden.json is out of date (UPDATE_GOLDEN=1)");
}
