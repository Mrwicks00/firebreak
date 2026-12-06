//! Helpers shared by the isolated-subaccount probes and tests (docs/14): Phoenix child accounts, the wallet-signed
//! Phoenix instructions, and orders on a child through the guard.
#![allow(dead_code)]
use super::client::*;
use super::{market_account_metas, with_compute_budget};
use phoenix_rise::accounts::trader::TraderHeader;
use phoenix_rise::ix::register_trader::{RegisterTraderParams, create_register_trader_ix};
use phoenix_rise::ix::sync_parent_to_child::{SyncParentToChildParams, create_sync_parent_to_child_ix};
use phoenix_rise::ix::transfer_collateral::{TransferCollateralParams, create_transfer_collateral_ix};
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::{SdkLocalnetContext, parse_pubkeys};
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

pub const ACTOR: &str = "taker0";
pub const PHOENIX: &str = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

pub fn child_of(ctx: &SdkLocalnetContext, idx: u8) -> Pubkey {
    let eternal: Pubkey = PHOENIX.parse().unwrap();
    Pubkey::find_program_address(&[b"trader", ctx.actor_pubkey(ACTOR).as_ref(), &[0], &[idx]], &eternal).0
}

pub fn register_ix(ctx: &SdkLocalnetContext, idx: u8, max_positions: u64) -> Instruction {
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

pub fn sync_ix(ctx: &SdkLocalnetContext, idx: u8) -> Instruction {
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
pub fn transfer_ix(ctx: &SdkLocalnetContext, signer: &Pubkey, src: &Pubkey, dst: &Pubkey, amount: u64) -> Instruction {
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

pub fn delegate_ix(ctx: &SdkLocalnetContext, trader_account: &Pubkey, new_authority: &Pubkey) -> Instruction {
    use phoenix_rise::ix::delegate_trader::{DelegateTraderParams, create_delegate_trader_ix};
    let p = DelegateTraderParams::builder()
        .trader_wallet(ctx.actor_pubkey(ACTOR))
        .trader_account(*trader_account)
        .new_position_authority(*new_authority)
        .build()
        .expect("delegate params");
    create_delegate_trader_ix(p).expect("delegate ix").into()
}

pub struct Header {
    pub authority: Pubkey,
    pub position_authority: Pubkey,
    pub max_positions: u32,
    pub collateral: i64,
    pub ready: bool,
    pub sub_index: u8,
}
pub fn header(ctx: &SdkLocalnetContext, t: &Pubkey) -> Option<Header> {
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

pub type Res = Result<litesvm::types::TransactionMetadata, FailedMeta>;

pub fn go(ctx: &mut SdkLocalnetContext, build: impl FnOnce(&SdkLocalnetContext) -> Vec<Instruction>) -> Res {
    let ixs = build(ctx);
    ctx.try_send_instructions_with_metadata(ixs, "payer")
}

pub fn show(label: &str, r: &Res) {
    match r {
        Ok(m) => println!("  {label}: OK ({} CU)", m.compute_units_consumed),
        Err(f) => {
            let last = f.meta.logs.iter().rev().find(|l| l.contains("failed") || l.contains("rror")).cloned().unwrap_or_default();
            println!("  {label}: REFUSED {:?} | {}", f.err, last);
        }
    }
}

/// Order accounts for a trade on `child` signed by the guard PDA of that child.
pub fn child_order_accounts(ctx: &SdkLocalnetContext, child: &Pubkey, symbol: &str, caller: &Pubkey) -> Vec<AccountMeta> {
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

pub fn guarded_buy_on_child(ctx: &SdkLocalnetContext, child: &Pubkey, symbol: &str, caller: &Pubkey, lots: u64, px: u64) -> Instruction {
    let mut p = market_params(ctx, Side::Bid, None, lots);
    p.price_in_ticks = Some(px); // market orders must carry a price limit
    Instruction { program_id: guard_id(), accounts: child_order_accounts(ctx, child, symbol, caller), data: data(guard::ix::GUARDED_MARKET_ORDER, &p) }
}

/// Parent with the fixture's collateral; child `idx` registered (max_positions 1) + synced + funded by the owner.
pub fn open_child(ctx: &mut SdkLocalnetContext, idx: u8, funded: u64) -> Pubkey {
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
pub fn guard_the_child(ctx: &mut SdkLocalnetContext, child: &Pubkey, markets: &[(u64, u64)]) -> Pubkey {
    let w = ctx.actor_pubkey(ACTOR);
    let agent = ctx.add_signer("agent", 5_000_000_000);
    go(ctx, |c| vec![delegate_ix(c, child, &guard_pda(child))]).expect("delegate child");
    go(ctx, |c| vec![init_limits_ix(&w, child, rules(markets))]).expect("init limits child");
    go(ctx, |c| vec![register_caller_ix(&w, child, &agent, guard::state::ROLE_AGENT, 0, 0)]).expect("register caller");
    agent
}


pub fn sweep_ix(ctx: &SdkLocalnetContext, signer: &Pubkey, child: &Pubkey, parent: &Pubkey) -> Instruction {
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
