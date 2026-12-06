//! LiteSVM test harness for the guard.
//!
//! SOURCE: adapted from Ellipsis-Labs/rise-public@eee611d (MIT),
//! `programs/example-program/tests/common/mod.rs`. Generic helpers kept (context setup,
//! market priming, account-meta builders, log parsing); example-program instruction builders
//! removed. The guard program is loaded in place of `rise_example_program`.
//!
//! Phoenix/Ember/Hawkeye/Flight mainnet binaries come from `PHOENIX_MAINNET_BPF_PROGRAMS=1`
//! (cache dir: `PHOENIX_MAINNET_BPF_PROGRAM_CACHE_DIR`, RPC: `PHOENIX_MAINNET_RPC_URL`);
//! `scripts/ci.sh` sets all of it.
#![allow(dead_code)]

pub mod client;
pub mod isolated;

use std::io::{self, Write};
use std::path::PathBuf;

use phoenix_rise::ix::HAWKEYE_PROGRAM_ID;
use phoenix_rise::ix::constants::{
    PHOENIX_GLOBAL_CONFIGURATION, PHOENIX_LOG_AUTHORITY, PHOENIX_PROGRAM_ID,
};
use phoenix_rise_litesvm_test::{
    FixtureActor, FixtureMarket, PHOENIX_REPO_ROOT_ENV, SdkLocalnetContext, SdkLocalnetProgram,
    default_sdk_localnet_fixture, find_sdk_localnet_program_paths, mainnet_bpf_programs_enabled,
    parse_pubkey, parse_pubkeys, sdk_localnet_vm_required,
};
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

const GUARD_PROGRAM_ENV: &str = "GUARD_PROGRAM_SO";

pub const BTC_ASSET_ID: u64 = 0;
pub const BTC_BASE_LOTS: u64 = 25;
pub const LIMIT_BASE_LOTS: u64 = 10;

pub fn setup_context() -> Option<(SdkLocalnetContext, Pubkey)> {
    let Some(program_paths) = find_sdk_localnet_program_paths() else {
        if sdk_localnet_vm_required() {
            panic!("missing local Phoenix/Ember/Hawkeye SBF artifacts");
        }
        eprintln!(
            "skipping guard tests because local protocol SBF artifacts are missing"
        );
        return None;
    };
    if program_paths.hawkeye.is_none() && !mainnet_bpf_programs_enabled() {
        if sdk_localnet_vm_required() {
            panic!("missing local Hawkeye SBF artifact");
        }
        eprintln!("skipping guard tests because phoenix_hawkeye.so is missing");
        return None;
    }
    let Some(example_program_path) = find_guard_program_path() else {
        if sdk_localnet_vm_required() {
            panic!(
                "missing guard SBF artifact; run cargo-build-sbf for \
                 programs/guard or set {GUARD_PROGRAM_ENV}"
            );
        }
        eprintln!("skipping guard tests because its SBF artifact is missing");
        return None;
    };

    let fixture = default_sdk_localnet_fixture().expect("fixture should deserialize");
    let program_id = Pubkey::new_from_array(guard::ID);
    let mut context = SdkLocalnetContext::new_with_programs(
        fixture,
        program_paths,
        [SdkLocalnetProgram::new(program_id, example_program_path)],
    );
    context.execute_setup();
    context.svm.warp_to_slot(200);
    Some((context, program_id))
}

pub fn prime_market(context: &mut SdkLocalnetContext) {
    context.send_fixture_transaction("oracleSetPrices");
    context.send_fixture_transaction("splineUpdatePrices");
    context.send_fixture_transaction("orderbookPlaceLevels");
}

pub fn with_compute_budget(ix: Instruction) -> Vec<Instruction> {
    vec![
        ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
        ix,
    ]
}

pub fn send_and_print_logs(
    context: &mut SdkLocalnetContext,
    instructions: Vec<Instruction>,
    fee_payer_seed: &str,
    label: &str,
) -> Vec<String> {
    let tx = context.send_instructions_with_metadata(instructions, fee_payer_seed, label);
    print_tx_logs(label, &tx.logs);
    tx.logs
}

fn print_tx_logs(label: &str, logs: &[String]) {
    let mut stderr = io::stderr().lock();
    let _ = writeln!(stderr, "\n=== {} transaction logs ===", label);
    if logs.is_empty() {
        let _ = writeln!(stderr, "<no logs>");
    } else {
        for log in logs {
            let _ = writeln!(stderr, "{log}");
        }
    }
    let _ = writeln!(stderr, "=== end {} transaction logs ===\n", label);
}

pub fn quote_lots_for_price(
    market: &FixtureMarket,
    price_usd: f64,
    quote_decimals: u8,
    base_lots: u64,
) -> u64 {
    let price_ticks = market.price_usd_to_ticks(price_usd, quote_decimals) + 1;
    price_ticks * market.tick_size_in_quote_lots_per_base_lot * base_lots
}

pub fn matching_order_id(logs: &[String], label: &str) -> (u64, u64) {
    let needle = format!("{label} matching response");
    let log = logs
        .iter()
        .find(|log| log.contains(&needle) && log.contains("order_id_price_in_ticks="))
        .unwrap_or_else(|| panic!("missing matching response order id for {label}"));
    (
        parse_log_field(log, "order_id_price_in_ticks"),
        parse_log_field(log, "order_sequence_number"),
    )
}

pub fn assert_logs_contain(logs: &[String], needle: &str) {
    assert!(
        logs.iter().any(|log| log.contains(needle)),
        "expected logs to contain {needle:?}"
    );
}

pub fn market_account_metas(
    context: &SdkLocalnetContext,
    actor: &FixtureActor,
    market: &FixtureMarket,
) -> Vec<AccountMeta> {
    let mut accounts = vec![
        AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
        AccountMeta::new_readonly(HAWKEYE_PROGRAM_ID, false),
        AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
        AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
        AccountMeta::new_readonly(parse_pubkey(&actor.pubkey).unwrap(), true),
        AccountMeta::new(parse_pubkey(&actor.trader_account).unwrap(), false),
        AccountMeta::new(
            parse_pubkey(&context.fixture.addresses.perp_asset_map).unwrap(),
            false,
        ),
        AccountMeta::new(parse_pubkey(&market.orderbook).unwrap(), false),
        AccountMeta::new(parse_pubkey(&market.spline).unwrap(), false),
    ];
    accounts.extend(dynamic_account_metas(context));
    accounts
}

pub fn dynamic_account_metas(context: &SdkLocalnetContext) -> Vec<AccountMeta> {
    parse_pubkeys(&context.fixture.addresses.global_trader_index)
        .into_iter()
        .chain(parse_pubkeys(
            &context.fixture.addresses.active_trader_buffer,
        ))
        .map(|pubkey| AccountMeta::new(pubkey, false))
        .collect()
}

pub fn global_trader_index_count(context: &SdkLocalnetContext) -> u8 {
    context
        .fixture
        .addresses
        .global_trader_index
        .len()
        .try_into()
        .expect("fixture global trader index count should fit in u8")
}

pub fn active_trader_buffer_count(context: &SdkLocalnetContext) -> u8 {
    context
        .fixture
        .addresses
        .active_trader_buffer
        .len()
        .try_into()
        .expect("fixture active trader buffer count should fit in u8")
}

fn parse_log_field(log: &str, field: &str) -> u64 {
    let needle = format!("{field}=");
    let value = log
        .split_whitespace()
        .find_map(|part| part.strip_prefix(&needle))
        .unwrap_or_else(|| panic!("missing log field {field}: {log}"));
    value.parse().unwrap_or_else(|_| {
        panic!("invalid log field {field}: {value}");
    })
}

fn find_guard_program_path() -> Option<PathBuf> {
    if let Ok(path) = std::env::var(GUARD_PROGRAM_ENV) {
        let path = PathBuf::from(path);
        if path.exists() {
            return Some(path);
        }
    }

    for root in default_roots() {
        for path in [
            root.join("target/deploy/guard.so"),
        ] {
            if path.exists() {
                return Some(path);
            }
        }
    }
    None
}

fn default_roots() -> Vec<PathBuf> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut roots = vec![
        manifest_dir.join("../.."),
        std::env::current_dir().unwrap_or_else(|_| manifest_dir.clone()),
    ];
    if let Ok(root) = std::env::var(PHOENIX_REPO_ROOT_ENV) {
        roots.push(PathBuf::from(root));
    }
    roots.sort();
    roots.dedup();
    roots
}

