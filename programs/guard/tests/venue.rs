//! Venue boundary (docs/09 C): the risk logic reads the venue only through `venue::Venue`.

use guard::venue::*;
use pinocchio::program_error::ProgramError;

/// A second, non-Phoenix venue: proves the trait is implementable from neutral facts alone and gives
/// the pure checks everything they need.
struct FakeVenue {
    session_closed: bool,
    margin: Result<Margin, ProgramError>,
}
impl Venue for FakeVenue {
    fn market(&self) -> Result<MarketInfo, ProgramError> {
        Ok(MarketInfo { asset_id: 7, tick_size: 100, base_lots_decimals: 2 })
    }
    fn session_closed(&self, asset_id: u64) -> Result<bool, ProgramError> {
        if asset_id != 7 { return Err(ProgramError::InvalidAccountData) }
        Ok(self.session_closed)
    }
    fn mark(&self) -> Result<Mark, ProgramError> {
        Ok(Mark { ticks: 100_000, last_updated_slot: 5 })
    }
    fn margin(&self) -> Result<Margin, ProgramError> {
        self.margin.clone()
    }
    fn position_value(&self, _asset_id: u64) -> Result<i64, ProgramError> {
        Ok(-250_000)
    }
}

#[test]
fn a_non_phoenix_venue_can_feed_the_checks() {
    use guard::checks::{cooloff_trigger, post_trade};
    use guard::rules::Rules;
    use guard::state::Limits;
    let v = FakeVenue { session_closed: true, margin: Ok(Margin { equity: 1_000_000, liquidatable: false }) };
    let r: Rules = guard::rules::Rules {
        allowed_markets: { let mut a = [0; guard::state::MAX_MARKETS]; a[0] = 7; a },
        max_base_lots_per_order: { let mut a = [0; guard::state::MAX_MARKETS]; a[0] = 10; a },
        max_notional_usd: 1 << 40, max_position_notional_usd: 1 << 40, price_band_bps: 100, max_leverage_x100: 500,
        daily_loss_budget_quote: 500_000, loss_window_secs: 86_400, weekend_mode: 0, weekend_max_leverage_x100: 200,
        cooloff_after_liq_secs: 3_600, loosen_delay_secs: 86_400, event_max_leverage_x100: 0, event_window_cap_secs: 0,
    };
    let l = Limits::new([0; 32], [0; 32], &r);
    let m = v.market().unwrap();
    assert_eq!(m.asset_id, 7);
    let margin = v.margin().unwrap();
    // |-250_000| on 1_000_000 equity is 0.25x: inside the 5x cap
    assert_eq!(post_trade(&l, v.position_value(m.asset_id).unwrap(), margin.equity, v.session_closed(7).unwrap(), 0), Ok(()));
    assert_eq!(cooloff_trigger(&l, margin.equity, margin.liquidatable, 10), None, "healthy: nothing to trigger");
    let liq = FakeVenue { session_closed: false, margin: Ok(Margin { equity: 10, liquidatable: true }) };
    let mg = liq.margin().unwrap();
    assert!(cooloff_trigger(&l, mg.equity, mg.liquidatable, 10).is_some(), "liquidatable fires the same trigger on any venue");
}

#[test]
fn a_venue_that_cannot_answer_fails_closed() {
    let v = FakeVenue { session_closed: false, margin: Err(ProgramError::InvalidAccountData) };
    assert!(v.margin().is_err());
    assert!(v.session_closed(8).is_err(), "unknown asset is an error, never 'open'");
}

/// The checks, the pipeline and the instructions that hold risk logic must not name Phoenix or
/// Hawkeye types: all of that lives in the adapter files below.
#[test]
fn risk_logic_does_not_import_phoenix_types() {
    const ADAPTER_FILES: &[&str] = &[
        "phoenix.rs", "builder.rs", "escape.rs", "isolated.rs",
        "ix/init_limits.rs", "ix/guarded_limit_order.rs", "ix/guarded_market_order.rs",
        "ix/escape_enable.rs", "ix/escape_deposit.rs", "ix/escape_withdraw.rs",
    ];
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut offenders = vec![];
    let mut stack = vec![src.clone()];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() { stack.push(p); continue }
            if p.extension().map_or(true, |x| x != "rs") { continue }
            let rel = p.strip_prefix(&src).unwrap().to_str().unwrap().replace('\\', "/");
            if ADAPTER_FILES.contains(&rel.as_str()) { continue }
            let text = std::fs::read_to_string(&p).unwrap();
            for (n, line) in text.lines().enumerate() {
                let t = line.trim_start();
                if t.starts_with("//") { continue }
                if t.contains("phoenix_rise") || t.contains("HawkeyeInstruction") || t.contains("ViewMarginReturn") || t.contains("ViewBboReturn") {
                    offenders.push(format!("{rel}:{}: {t}", n + 1));
                }
            }
        }
    }
    assert!(offenders.is_empty(), "Phoenix types leaked past the venue boundary:\n{}", offenders.join("\n"));
}
