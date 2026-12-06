//! Spec conformance: the code must match docs/03-PROGRAM-SPEC.md. Pure host tests, no VM.

use borsh::to_vec;
use guard::errors::GuardError;
use guard::events::{self, *};
use guard::state::*;
use solana_pubkey::Pubkey;

const SPEC: &str = include_str!("../../../docs/03-PROGRAM-SPEC.md");

/// Parse the "## Errors" table of docs/03 into (code, name).
fn spec_errors() -> Vec<(u32, String)> {
    let section = SPEC.split("## Errors").nth(1).expect("errors section");
    let section = section.split("\n## ").next().unwrap();
    section
        .lines()
        .filter_map(|l| {
            let cells: Vec<&str> = l.split('|').map(str::trim).collect();
            let code = cells.get(1)?.parse::<u32>().ok()?;
            let name = cells.get(2)?.split_whitespace().next()?.to_string();
            Some((code, name))
        })
        .collect()
}

#[test]
fn error_codes_and_names_match_spec_table() {
    let spec = spec_errors();
    assert_eq!(spec.len(), GuardError::ALL.len(), "spec and enum list different counts");
    for (code, name) in spec {
        let e = GuardError::ALL
            .iter()
            .find(|e| e.code() == code)
            .unwrap_or_else(|| panic!("spec code {code} ({name}) missing in GuardError"));
        assert_eq!(e.name(), name, "name mismatch for {code}");
    }
}

#[test]
fn price_band_is_6006_and_paused_is_6003() {
    assert_eq!(GuardError::OutsidePriceBand.code(), 6006);
    assert_eq!(GuardError::Paused.code(), 6003);
    assert_eq!(GuardError::BadGuardPda.code(), 6012);
}

#[test]
fn error_code_ranges_follow_conventions() {
    for e in GuardError::ALL {
        let c = e.code();
        match c {
            6000..=6999 | 7000..=7999 | 8000..=8999 => {}
            _ => panic!("{} out of range", e.name()),
        }
    }
    let codes: Vec<u32> = GuardError::ALL.iter().map(|e| e.code()).collect();
    let mut dedup = codes.clone();
    dedup.sort();
    dedup.dedup();
    assert_eq!(codes.len(), dedup.len(), "duplicate error codes");
}

#[test]
fn guard_error_converts_to_program_custom_error() {
    let e: pinocchio::program_error::ProgramError = GuardError::OutsidePriceBand.into();
    assert_eq!(e, pinocchio::program_error::ProgramError::Custom(6006));
}

fn sample_limits() -> Limits {
    Limits {
        version: VERSION,
        owner: [1; 32],
        trader_account: [2; 32],
        allowed_markets: [0; MAX_MARKETS],
        max_base_lots_per_order: [0; MAX_MARKETS],
        max_notional_usd: 1,
        max_position_notional_usd: 2,
        price_band_bps: 500,
        max_leverage_x100: 300,
        daily_loss_budget_quote: 3,
        loss_window_secs: 86_400,
        window_start_ts: -4,
        window_start_equity: -5,
        weekend_mode: WEEKEND_BLOCK,
        weekend_max_leverage_x100: 100,
        cooloff_after_liq_secs: 0,
        event_max_leverage_x100: 300,
        event_window_cap_secs: 3_600,
        event_until_ts: 77,
        cooloff_until_ts: 0,
        pending: PendingChange::default(),
        loosen_delay_secs: 72 * 3600,
        paused: 0,
        total_allowed: 6,
        total_refused: 7,
        pyth_on: 1,
    }
}

#[test]
fn state_lens_equal_real_encoded_sizes() {
    assert_eq!(to_vec(&sample_limits()).unwrap().len(), Limits::LEN);
    let caller = Caller { key: [3; 32], role: ROLE_AGENT, max_notional_usd: 1, expires_ts: 2 };
    assert_eq!(to_vec(&caller).unwrap().len(), Caller::LEN);
    let link = CopyLink { follower_trader: [1; 32], leader_trader: [2; 32], size_ratio_bps: 1, max_loss_quote: 2, start_equity: 3, active: 1, leader_operator: [4; 32], fee_bps: 5 };
    assert_eq!(to_vec(&link).unwrap().len(), CopyLink::LEN);
    let op = Operator { authority: [1; 32], builder_code: [2; 32], fee_bps: 5, name: [0; 32] };
    assert_eq!(to_vec(&op).unwrap().len(), Operator::LEN);
    let exit = Exit { owner: [1; 32], trader_account: [2; 32], home: [3; 32], pending_home: [4; 32], pending_ready_ts: 5, home_delay_secs: 6, bump: 7 };
    assert_eq!(to_vec(&exit).unwrap().len(), Exit::LEN);
    assert_eq!(to_vec(&PythConfig::default()).unwrap().len(), PythConfig::LEN);
}

#[test]
fn state_roundtrips_through_account_buffers() {
    let limits = sample_limits();
    // Account buffers are usually larger than LEN (rent-exempt allocation); tail must be ignored.
    let mut buf = vec![0xAA; Limits::LEN + 16];
    store(&limits, &mut buf).unwrap();
    assert_eq!(load::<Limits>(&buf, Limits::LEN).unwrap(), limits);
}

#[test]
fn state_load_and_store_refuse_wrong_sizes() {
    let limits = sample_limits();
    let mut small = vec![0u8; Limits::LEN - 1];
    assert!(store(&limits, &mut small).is_err());
    assert!(load::<Limits>(&small, Limits::LEN).is_err());
}

#[test]
fn events_encode_with_tag_then_borsh_body_and_roundtrip() {
    let ev = OrderRefused { trader: [9; 32], caller: [8; 32], market: 0, code: 6006, ts: 1_700_000_000 };
    let bytes = events::encode(TAG_ORDER_REFUSED, &ev);
    assert_eq!(bytes[0], TAG_ORDER_REFUSED);
    assert_eq!(OrderRefused::try_from_slice_all(&bytes[1..]), ev);
}

trait Decode: borsh::BorshDeserialize + Sized {
    fn try_from_slice_all(b: &[u8]) -> Self {
        borsh::from_slice(b).expect("decode")
    }
}
impl<T: borsh::BorshDeserialize> Decode for T {}

#[test]
fn event_tags_are_unique_and_stable() {
    let tags = [
        TAG_ORDER_ALLOWED, TAG_ORDER_REFUSED, TAG_LIMITS_CHANGED, TAG_LOOSEN_QUEUED,
        TAG_FOLLOWED, TAG_UNFOLLOWED, TAG_PAUSED, TAG_REVOKED, TAG_EQUITY_SNAPSHOT, TAG_OPERATOR_REGISTERED,
    ];
    assert_eq!(tags, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "tags are append-only; do not renumber");
}

#[test]
fn seeds_match_spec_and_derive_distinct_pdas() {
    for (seed, word) in [
        (guard::seeds::GUARD, "guard"),
        (guard::seeds::LIMITS, "limits"),
        (guard::seeds::CALLER, "caller"),
        (guard::seeds::COPY, "copy"),
        (guard::seeds::OPERATOR, "operator"),
        (guard::seeds::CONFIG, "config"),
    ] {
        assert_eq!(seed, word.as_bytes());
        assert!(SPEC.contains(&format!("[\"{word}\"")) || SPEC.contains(&format!("`[\"{word}\"")), "{word} not in spec PDA table");
    }
    let program = Pubkey::new_from_array(guard::ID);
    let trader = Pubkey::new_unique();
    let g = Pubkey::find_program_address(&[guard::seeds::GUARD, trader.as_ref()], &program).0;
    let l = Pubkey::find_program_address(&[guard::seeds::LIMITS, trader.as_ref()], &program).0;
    assert_ne!(g, l, "guard authority and limits PDAs must differ");
}
