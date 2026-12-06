//! Day-1 gates for isolated subaccounts (docs/14). Each test PRINTS what Phoenix's real binaries do and
//! asserts it, so the answers are recorded in docs/10 and docs/12 from evidence, not from reading code.
//! Run: `cargo test -p firebreak-guard --test probe_isolated -- --nocapture --test-threads=1`
pub mod common;

use common::client::*;
use common::{market_account_metas, with_compute_budget};
use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::register_trader::{RegisterTraderParams, create_register_trader_ix};
use phoenix_rise::ix::sync_parent_to_child::{SyncParentToChildParams, create_sync_parent_to_child_ix};
use phoenix_rise::ix::transfer_collateral::{TransferCollateralParams, create_transfer_collateral_ix};
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::{SdkLocalnetContext, parse_pubkeys};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

const ACTOR: &str = "taker0";
const PHOENIX: &str = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

fn child_of(ctx: &SdkLocalnetContext, idx: u8) -> Pubkey {
    let eternal: Pubkey = PHOENIX.parse().unwrap();
    Pubkey::find_program_address(&[b"trader", ctx.actor_pubkey(ACTOR).as_ref(), &[0], &[idx]], &eternal).0
}

fn register_ix(ctx: &SdkLocalnetContext, idx: u8, max_positions: u64) -> Instruction {
    let w = ctx.actor_pubkey(ACTOR);
    let p = RegisterTraderParams::builder()
        .payer(w)
        .trader(w)
        .trader_account(child_of(ctx, idx))
        .max_positions(max_positions)
        .trader_pda_index(0)
        .subaccount_index(idx)
        .build()
        .expect("register params");
    create_register_trader_ix(p).expect("register ix").into()
}

fn sync_ix(ctx: &SdkLocalnetContext, idx: u8) -> Instruction {
    let p = SyncParentToChildParams::builder()
        .trader_wallet(ctx.actor_pubkey(ACTOR))
        .parent_trader_account(ctx.actor_trader(ACTOR))
        .child_trader_account(child_of(ctx, idx))
        .global_trader_index(parse_pubkeys(&ctx.fixture.addresses.global_trader_index))
        .build()
        .expect("sync params");
    create_sync_parent_to_child_ix(p).expect("sync ix").into()
}

/// `signer` is the account that signs as "trader" on the Phoenix instruction.
fn transfer_ix(ctx: &SdkLocalnetContext, signer: &Pubkey, src: &Pubkey, dst: &Pubkey, amount: u64) -> Instruction {
    let a = &ctx.fixture.addresses;
    let p = TransferCollateralParams::builder()
        .trader(*signer)
        .src_trader_account(*src)
        .dst_trader_account(*dst)
        .perp_asset_map(a.perp_asset_map.parse().unwrap())
        .global_trader_index(parse_pubkeys(&a.global_trader_index))
        .active_trader_buffer(parse_pubkeys(&a.active_trader_buffer))
        .amount(amount)
        .build()
        .expect("transfer params");
    create_transfer_collateral_ix(p).expect("transfer ix").into()
}

fn delegate_ix(ctx: &SdkLocalnetContext, trader_account: &Pubkey, new_authority: &Pubkey) -> Instruction {
    use phoenix_rise::ix::delegate_trader::{DelegateTraderParams, create_delegate_trader_ix};
    let p = DelegateTraderParams::builder()
        .trader_wallet(ctx.actor_pubkey(ACTOR))
        .trader_account(*trader_account)
        .new_position_authority(*new_authority)
        .build()
        .expect("delegate params");
    create_delegate_trader_ix(p).expect("delegate ix").into()
}

struct Header {
    authority: Pubkey,
    position_authority: Pubkey,
    max_positions: u32,
    collateral: i64,
    ready: bool,
    sub_index: u8,
}
fn header(ctx: &SdkLocalnetContext, t: &Pubkey) -> Option<Header> {
    let acct = ctx.svm.get_account(t)?;
    if acct.data.is_empty() {
        return None;
    }
    let h = TraderHeader::try_from_account_bytes(&acct.data).ok()?;
    Some(Header {
        authority: Pubkey::new_from_array(*h.authority()),
        position_authority: Pubkey::new_from_array(*h.position_authority()),
        max_positions: h.max_positions(),
        collateral: h.state().quote_lot_collateral.as_inner(),
        ready: h.capability_flags().is_ready(),
        sub_index: h.trader_subaccount_index(),
    })
}

type Res = Result<litesvm::types::TransactionMetadata, FailedMeta>;

fn go(ctx: &mut SdkLocalnetContext, build: impl FnOnce(&SdkLocalnetContext) -> Vec<Instruction>) -> Res {
    let ixs = build(ctx);
    ctx.try_send_instructions_with_metadata(ixs, "payer")
}

fn show(label: &str, r: &Res) {
    match r {
        Ok(m) => println!("  {label}: OK ({} CU)", m.compute_units_consumed),
        Err(f) => {
            let last = f.meta.logs.iter().rev().find(|l| l.contains("failed") || l.contains("rror")).cloned().unwrap_or_default();
            println!("  {label}: REFUSED {:?} | {}", f.err, last);
        }
    }
}

/// Order accounts for a trade on `child` signed by the guard PDA of that child.
fn child_order_accounts(ctx: &SdkLocalnetContext, child: &Pubkey, symbol: &str, caller: &Pubkey) -> Vec<AccountMeta> {
    let a = ctx.actor(ACTOR);
    let market = ctx.market(symbol);
    let base = market_account_metas(ctx, &a, &market);
    let mut m: Vec<AccountMeta> = base[..9].to_vec();
    m[4] = AccountMeta::new_readonly(guard_pda(child), false);
    m[5] = AccountMeta::new(*child, false);
    m.push(AccountMeta::new_readonly(*caller, true));
    m.push(AccountMeta::new(limits_pda(child), false));
    m.push(AccountMeta::new_readonly(caller_pda(child, caller), false));
    m.extend_from_slice(&base[9..]);
    m
}

fn guarded_buy_on_child(ctx: &SdkLocalnetContext, child: &Pubkey, symbol: &str, caller: &Pubkey, lots: u64, px: u64) -> Instruction {
    let mut p = market_params(ctx, Side::Bid, None, lots);
    p.price_in_ticks = Some(px); // market orders must carry a price limit
    Instruction { program_id: guard_id(), accounts: child_order_accounts(ctx, child, symbol, caller), data: data(guard::ix::GUARDED_MARKET_ORDER, &p) }
}

/// Parent with the fixture's collateral; child `idx` registered (max_positions 1) + synced + funded by the owner.
fn open_child(ctx: &mut SdkLocalnetContext, idx: u8, funded: u64) -> Pubkey {
    let child = child_of(ctx, idx);
    let w = ctx.actor_pubkey(ACTOR);
    if ctx.svm.get_balance(&w).unwrap_or(0) < 5_000_000_000 {
        ctx.svm.airdrop(&w, 10_000_000_000).unwrap();
    }
    let r = go(ctx, |c| vec![register_ix(c, idx, 1)]);
    show("register child", &r);
    r.expect("register child");
    let r = go(ctx, |c| vec![sync_ix(c, idx)]);
    show("sync parent->child", &r);
    r.expect("sync");
    let parent = ctx.actor_trader(ACTOR);
    let r = go(ctx, |c| vec![transfer_ix(c, &w, &parent, &child, funded)]);
    show("owner transfer parent->child", &r);
    r.expect("owner transfer");
    child
}

/// Delegate the child to its own guard PDA, set limits for `markets`, register an agent caller.
fn guard_the_child(ctx: &mut SdkLocalnetContext, child: &Pubkey, markets: &[(u64, u64)]) -> Pubkey {
    let w = ctx.actor_pubkey(ACTOR);
    let agent = ctx.add_signer("agent", 5_000_000_000);
    go(ctx, |c| vec![delegate_ix(c, child, &guard_pda(child))]).expect("delegate child");
    go(ctx, |c| vec![init_limits_ix(&w, child, rules(markets))]).expect("init limits child");
    go(ctx, |c| vec![register_caller_ix(&w, child, &agent, guard::state::ROLE_AGENT, 0, 0)]).expect("register caller");
    agent
}

#[test]
fn g1_g5_g6_child_authority_activation_and_cost() {
    let Some((mut ctx, _)) = setup() else { return };
    let w = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    let before = header(&ctx, &parent).unwrap();
    println!("\n== G1/G5/G6 ==");
    println!("  parent: authority={} position_authority={} max_positions={} collateral={} ready={}", before.authority, before.position_authority, before.max_positions, before.collateral, before.ready);

    if ctx.svm.get_balance(&w).unwrap_or(0) < 5_000_000_000 {
        ctx.svm.airdrop(&w, 10_000_000_000).unwrap();
    }
    let lamports_before = ctx.svm.get_balance(&w).unwrap();
    let child = open_child(&mut ctx, 1, 50_000_000);
    let lamports_after = ctx.svm.get_balance(&w).unwrap();
    let h = header(&ctx, &child).expect("child exists");
    let acct = ctx.svm.get_account(&child).unwrap();
    println!("  G6 child account: {} bytes, {} lamports (rent-exempt); wallet paid {} lamports in total incl. fees ", acct.data.len(), acct.lamports, lamports_before - lamports_after);
    println!("  child: authority={} position_authority={} max_positions={} collateral={} ready={} subaccount_index={}", h.authority, h.position_authority, h.max_positions, h.collateral, h.ready, h.sub_index);
    println!("  G5 child is_ready right after register+sync (no separate activation): {}", h.ready);
    assert_eq!(h.authority, w, "child authority is the wallet");
    println!("  G1a sync copied the parent's position authority? {}", h.position_authority == before.position_authority);

    let guard_child = guard_pda(&child);
    let r = go(&mut ctx, |c| vec![delegate_ix(c, &child, &guard_child)]);
    show("G1b delegate child -> guard PDA of the child", &r);
    r.expect("delegate child");
    assert_eq!(header(&ctx, &child).unwrap().position_authority, guard_child);
    assert_eq!(header(&ctx, &parent).unwrap().position_authority, before.position_authority, "delegating the child must not touch the parent");
    println!("  G1b child.position_authority == guard PDA of child; parent untouched");

    let agent = ctx.add_signer("agent", 5_000_000_000);
    let (btc, _) = market_info(&ctx, "BTC");
    go(&mut ctx, |c| vec![init_limits_ix(&w, &child, rules(&[(btc, 30)]))]).expect("init limits child");
    go(&mut ctx, |c| vec![register_caller_ix(&w, &child, &agent, guard::state::ROLE_AGENT, 0, 0)]).expect("register caller");
    let ix = guarded_buy_on_child(&ctx, &child, "BTC", &agent, 5, 105_000);
    let r = go(&mut ctx, |c| with_compute_budget(ix));
    show("G1c guarded market order on the child via guard CPI", &r);
    r.expect("the guard PDA trades the child");
    println!("  G1d child authority is still the wallet (withdraw signer): {}", header(&ctx, &child).unwrap().authority == w);
}

#[test]
fn g2_who_can_transfer_collateral() {
    let Some((mut ctx, _)) = setup() else { return };
    let w = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    println!("\n== G2 ==");
    let child = open_child(&mut ctx, 1, 10_000_000);
    go(&mut ctx, |c| vec![delegate_ix(c, &parent, &guard_pda(&parent))]).expect("delegate parent");
    go(&mut ctx, |c| vec![delegate_ix(c, &child, &guard_pda(&child))]).expect("delegate child");

    let other = ctx.add_signer("stranger", 1_000_000_000);
    let c0 = header(&ctx, &child).unwrap().collateral;
    let p0 = header(&ctx, &parent).unwrap().collateral;

    let r = go(&mut ctx, |c| vec![transfer_ix(c, &other, &parent, &child, 1_000_000)]);
    show("(a) a stranger signs parent->child", &r);
    assert!(r.is_err(), "a stranger must not move collateral");

    // The position authority of both accounts is now a guard PDA. A PDA signs only through a CPI from the guard program;
    // whether Phoenix would accept it is moot as long as the guard never builds that CPI (static test in guard_has_no_transfer_path).
    // What we can show on chain: the wallet that is NOT the position authority still moves collateral, i.e. the transfer is gated
    // by the trader wallet, not by the position authority.
    let r = go(&mut ctx, |c| vec![transfer_ix(c, &w, &parent, &child, 1_000_000)]);
    show("(b) owner wallet signs parent->child while the guard is position authority on both", &r);
    assert!(r.is_ok(), "the owner can top up a box");
    println!("  child +{} lots, parent -{} lots", header(&ctx, &child).unwrap().collateral - c0, p0 - header(&ctx, &parent).unwrap().collateral);

    // Child -> parent (the sweep direction), owner signs.
    let r = go(&mut ctx, |c| vec![transfer_ix(c, &w, &child, &parent, 1_000_000)]);
    show("(c) owner wallet signs child->parent (sweep direction)", &r);
    let r = go(&mut ctx, |c| vec![transfer_ix(c, &other, &child, &parent, 1_000_000)]);
    show("(d) a stranger signs child->parent", &r);
    assert!(r.is_err());
}

#[test]
fn g4_max_positions_enforced_by_phoenix() {
    let Some((mut ctx, _)) = setup() else { return };
    println!("\n== G4 ==");
    let child = open_child(&mut ctx, 1, 2_000_000_000);
    println!("  child max_positions after register_trader(max_positions=1): {}", header(&ctx, &child).unwrap().max_positions);
    let (btc, _) = market_info(&ctx, "BTC");
    let (sol, _) = market_info(&ctx, "SOL");
    let agent = guard_the_child(&mut ctx, &child, &[(btc, 30), (sol, 30)]);
    let r = go(&mut ctx, |c| with_compute_budget(guarded_buy_on_child(c, &child, "BTC", &agent, 5, 105_000)));
    show("first position (BTC)", &r);
    r.expect("first position");
    let sol_mark = 150_000u64; // SOL fixture mark: $150 = 150_000 ticks (tick 10, base lot 0.01)
    let r = go(&mut ctx, |c| with_compute_budget(guarded_buy_on_child(c, &child, "SOL", &agent, 5, sol_mark * 105 / 100)));
    show("second position (SOL) on a max_positions=1 child", &r);
    match &r {
        Ok(_) => println!("  G4 RESULT: Phoenix did NOT stop a second position (max_positions=1 is not enforced here)"),
        Err(_) => println!("  G4 RESULT: Phoenix refused the second position (max_positions=1 is enforced)"),
    }
}

fn cooloff_rules(btc: u64) -> guard::rules::Rules {
    let mut r = rules(&[(btc, 200)]);
    r.cooloff_after_liq_secs = 3600;
    r
}

fn trigger_on(ctx: &SdkLocalnetContext, trader: &Pubkey, caller: &Pubkey) -> Instruction {
    use guard::ix::trigger_cooloff;
    let (g, a) = counts(ctx);
    Instruction {
        program_id: guard_id(),
        accounts: child_order_accounts(ctx, trader, "BTC", caller),
        data: data(guard::ix::TRIGGER_COOLOFF, &trigger_cooloff::Params { global_trader_index_count: g, active_trader_buffer_count: a }),
    }
}

#[test]
fn g3_a_bankrupt_child_does_not_show_up_in_the_parents_margin() {
    // Not setup(): its clock (1.8e9) makes Phoenix's oracle update loop over the funding periods since the market was
    // created and run out of compute. A small clock keeps the oracle update cheap.
    let Some((mut ctx, _)) = common::setup_context() else { return };
    common::prime_market(&mut ctx);
    set_unix_time(&mut ctx, 1_000);
    let w = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    println!("\n== G3 (price move only: the SDK has no perp liquidation instruction, see docs/10) ==");
    let child = open_child(&mut ctx, 1, 50_000_000); // a $50 box
    let (btc, _) = market_info(&ctx, "BTC");
    let agent = ctx.add_signer("agent", 5_000_000_000);
    go(&mut ctx, |c| vec![delegate_ix(c, &child, &guard_pda(&child))]).expect("delegate child");
    go(&mut ctx, |_| vec![init_limits_ix(&w, &child, cooloff_rules(btc))]).expect("limits child");
    go(&mut ctx, |_| vec![register_caller_ix(&w, &child, &agent, guard::state::ROLE_AGENT, 0, 0)]).expect("caller child");
    go(&mut ctx, |_| vec![init_limits_ix(&w, &parent, cooloff_rules(btc))]).expect("limits parent");
    let parent_before = collateral_of(&ctx, &parent);
    let child_before = collateral_of(&ctx, &child);

    // 80 lots of BTC = 0.008 BTC = ~$800 notional on a $50 box (16x).
    let r = go(&mut ctx, |c| with_compute_budget(guarded_buy_on_child(c, &child, "BTC", &agent, 80, 105_000)));
    show("open a 16x long inside the $50 box", &r);
    r.expect("open leveraged long");

    let r = go(&mut ctx, |c| vec![trigger_on(c, &child, &w)]);
    show("before the move: Phoenix says the box is liquidatable?", &r);
    let slot = ctx.svm.get_sysvar::<solana_clock::Clock>().slot;
    ctx.svm.warp_to_slot(slot + 5);
    ctx.move_market_price_usd("BTC", 92_000.0);
    let r_child = go(&mut ctx, |c| vec![trigger_on(c, &child, &w)]);
    show("after BTC -8%: the box is liquidatable (trigger_cooloff succeeds only if Phoenix reports it)", &r_child);
    let r_parent = go(&mut ctx, |c| vec![trigger_on(c, &parent, &w)]);
    show("after BTC -8%: the PARENT is liquidatable? (6015 = no)", &r_parent);
    let child_after = collateral_of(&ctx, &child);
    let parent_after = collateral_of(&ctx, &parent);
    println!("  parent collateral {parent_before} -> {parent_after}; child collateral {child_before} -> {child_after} (unrealized loss is not in this number)");
    assert!(r_child.is_ok(), "the underwater box must be reported liquidatable by Phoenix");
    assert_eq!(ix_error(&r_parent), Some(custom(6015)), "the parent must NOT be liquidatable because of the box");
    assert_eq!(parent_before, parent_after, "parent collateral untouched by the box going underwater");
    println!("  G3 RESULT (margin layer): the box is liquidatable, the parent's margin is unaffected, parent collateral unchanged.");
    println!("  NOT PROVEN: what happens during the actual liquidation / bad-debt handling (no public perp liquidation instruction; Eternal source is closed).");
}

#[test]
fn g2b_a_keypair_position_authority_can_it_move_collateral() {
    let Some((mut ctx, _)) = setup() else { return };
    let parent = ctx.actor_trader(ACTOR);
    println!("\n== G2b: can a position authority (here a plain keypair, same runtime rule as a PDA) call TransferCollateral? ==");
    let child = open_child(&mut ctx, 1, 10_000_000);
    let k = ctx.add_signer("position-authority", 1_000_000_000);
    go(&mut ctx, |c| vec![delegate_ix(c, &parent, &k)]).expect("delegate parent to keypair");
    go(&mut ctx, |c| vec![delegate_ix(c, &child, &k)]).expect("delegate child to keypair");
    let r = go(&mut ctx, |c| vec![transfer_ix(c, &k, &parent, &child, 1_000_000)]);
    show("position authority signs parent->child", &r);
    let r2 = go(&mut ctx, |c| vec![transfer_ix(c, &k, &child, &parent, 1_000_000)]);
    show("position authority signs child->parent", &r2);
    println!("  G2b RESULT: parent->child by position authority is {}; child->parent is {}", if r.is_ok() { "ALLOWED by Phoenix" } else { "refused by Phoenix" }, if r2.is_ok() { "ALLOWED by Phoenix" } else { "refused by Phoenix" });
}


fn sweep_ix(ctx: &SdkLocalnetContext, signer: &Pubkey, child: &Pubkey, parent: &Pubkey) -> Instruction {
    use phoenix_rise::ix::transfer_collateral::{TransferCollateralChildToParentParams, create_transfer_collateral_child_to_parent_ix};
    let a = &ctx.fixture.addresses;
    let p = TransferCollateralChildToParentParams::builder()
        .trader(*signer)
        .child_trader_account(*child)
        .parent_trader_account(*parent)
        .perp_asset_map(a.perp_asset_map.parse().unwrap())
        .global_trader_index(parse_pubkeys(&a.global_trader_index))
        .active_trader_buffer(parse_pubkeys(&a.active_trader_buffer))
        .build()
        .expect("sweep params");
    create_transfer_collateral_child_to_parent_ix(p).expect("sweep ix").into()
}

#[test]
fn g2c_sweep_child_to_parent_who_and_when() {
    let Some((mut ctx, _)) = setup() else { return };
    let w = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    println!("\n== G2c: TransferCollateralChildToParent (the sweep) ==");
    let child = open_child(&mut ctx, 1, 50_000_000);
    let stranger = ctx.add_signer("stranger", 1_000_000_000);
    let k = ctx.add_signer("position-authority", 1_000_000_000);
    let btc = market_info(&ctx, "BTC").0;
    let agent = guard_the_child(&mut ctx, &child, &[(btc, 30)]);
    let r = go(&mut ctx, |c| vec![sweep_ix(c, &stranger, &child, &parent)]);
    show("(a) a stranger sweeps", &r);
    assert!(r.is_err());
    // While the guard PDA is the child's position authority, with an OPEN position:
    let r = go(&mut ctx, |c| with_compute_budget(guarded_buy_on_child(c, &child, "BTC", &agent, 5, 105_000)));
    r.expect("open a position in the box");
    let r = go(&mut ctx, |c| vec![sweep_ix(c, &w, &child, &parent)]);
    show("(b) owner sweeps while the box holds an OPEN position", &r);
    // Close the position (reduce-only through the guard), then sweep.
    let mut p = market_params(&ctx, Side::Ask, Some(95_000), 5);
    p.client_order_id = 7;
    let ix = Instruction { program_id: guard_id(), accounts: child_order_accounts(&ctx, &child, "BTC", &agent), data: data(guard::ix::GUARDED_REDUCE_ONLY, &p) };
    let r = go(&mut ctx, |_| with_compute_budget(ix));
    show("close the position through the guard (reduce-only)", &r);
    let before = (collateral_of(&ctx, &parent), collateral_of(&ctx, &child));
    let r = go(&mut ctx, |c| vec![sweep_ix(c, &w, &child, &parent)]);
    show("(c) owner sweeps after the position is closed", &r);
    let after = (collateral_of(&ctx, &parent), collateral_of(&ctx, &child));
    println!("  parent {} -> {}; child {} -> {}", before.0, after.0, before.1, after.1);
    // Position authority (a keypair here; same rule as a PDA) on a fresh box.
    let child2 = open_child(&mut ctx, 2, 10_000_000);
    go(&mut ctx, |c| vec![delegate_ix(c, &child2, &k)]).expect("delegate child2");
    let r = go(&mut ctx, |c| vec![sweep_ix(c, &k, &child2, &parent)]);
    show("(d) the position authority sweeps child->parent", &r);
    println!("  G2c RESULT: position authority sweep is {}", if r.is_ok() { "ALLOWED by Phoenix (only moves the owner's money into the owner's own parent)" } else { "refused by Phoenix" });
}
