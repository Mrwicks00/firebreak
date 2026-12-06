//! Isolated subaccounts (docs/14) in LiteSVM against Phoenix's real binaries: `follow_isolated`, the
//! 6019 / 6020 / 7004 order-path checks (each with its refusal event, each with a passing twin), top-ups,
//! unfollow, and the rule that the guard has no path to Phoenix's `TransferCollateral`.
//!
//! The wallet does the Phoenix steps (register, sync, transfer, delegate); the guard only records the link.

pub mod common;

use common::client::*;
use common::isolated::*;
use common::with_compute_budget;
use guard::events::*;
use guard::state::{CopyLink, CopyLinkExt, ROLE_COPY_ENGINE};
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

const FUNDED: u64 = 50_000_000; // $50 in quote lots
const MAX_LOSS: u64 = 30_000_000;
const LOTS: u64 = 5;
const PX: u64 = 105_000;

struct Iso {
    ctx: SdkLocalnetContext,
    owner: Pubkey,
    parent: Pubkey,
    child: Pubkey,
    engine: Pubkey,
    leader: Pubkey,
    btc: u64,
}

fn rules_72h(btc: u64) -> guard::rules::Rules {
    let mut r = rules(&[(btc, 30)]);
    r.loosen_delay_secs = FOLLOWER_DELAY;
    r
}

/// Put a box on a guard: delegate to its own guard PDA, limits (72h delay), the copy engine registered.
fn guard_box(ctx: &mut SdkLocalnetContext, owner: &Pubkey, child: &Pubkey, engine: &Pubkey, btc: u64) {
    go(ctx, |c| vec![delegate_ix(c, child, &guard_pda(child))]).expect("delegate box");
    go(ctx, |_| vec![init_limits_ix(owner, child, rules_72h(btc))]).expect("limits for box");
    go(ctx, |_| vec![register_caller_ix(owner, child, engine, ROLE_COPY_ENGINE, 0, 0)]).expect("engine");
}

fn link_pda(parent: &Pubkey, leader: &Pubkey) -> Pubkey {
    copy_link_pda(parent, leader)
}

fn follow_isolated_ix(ctx: &SdkLocalnetContext, owner: &Pubkey, child: &Pubkey, parent: &Pubkey, leader: &Pubkey, ratio: u16, max_loss: u64) -> Instruction {
    let (g, a) = counts(ctx);
    let mut m = child_order_accounts(ctx, child, "BTC", owner);
    m[9] = AccountMeta::new(*owner, true);
    m.push(AccountMeta::new(link_pda(parent, leader), false));
    m.push(AccountMeta::new_readonly(Pubkey::default(), false));
    m.push(AccountMeta::new_readonly(*parent, false));
    Instruction {
        program_id: guard_id(),
        accounts: m,
        data: data(
            guard::ix::FOLLOW_ISOLATED,
            &guard::ix::follow_isolated::Params {
                global_trader_index_count: g,
                active_trader_buffer_count: a,
                leader_trader: leader.to_bytes(),
                size_ratio_bps: ratio,
                max_loss_quote: max_loss,
                leader_operator: [0; 32],
            },
        ),
    }
}

fn queue_top_up_ix(owner: &Pubkey, child: &Pubkey, parent: &Pubkey, leader: &Pubkey, amount: u64) -> Instruction {
    Instruction {
        program_id: guard_id(),
        accounts: vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new_readonly(limits_pda(child), false), AccountMeta::new(link_pda(parent, leader), false)],
        data: data(guard::ix::QUEUE_TOP_UP, &guard::ix::queue_top_up::Params { leader_trader: leader.to_bytes(), amount }),
    }
}

fn apply_top_up_ix(parent: &Pubkey, leader: &Pubkey) -> Instruction {
    Instruction {
        program_id: guard_id(),
        accounts: vec![AccountMeta::new(link_pda(parent, leader), false)],
        data: data(guard::ix::APPLY_TOP_UP, &guard::ix::apply_top_up::Params { leader_trader: leader.to_bytes() }),
    }
}

fn unfollow_isolated_ix(owner: &Pubkey, child: &Pubkey, parent: &Pubkey, leader: &Pubkey) -> Instruction {
    Instruction {
        program_id: guard_id(),
        accounts: vec![AccountMeta::new(*owner, true), AccountMeta::new_readonly(limits_pda(child), false), AccountMeta::new(link_pda(parent, leader), false)],
        data: data(guard::ix::UNFOLLOW_ISOLATED, &guard::ix::unfollow_isolated::Params { leader_trader: leader.to_bytes() }),
    }
}

fn read_isolated(ctx: &SdkLocalnetContext, parent: &Pubkey, leader: &Pubkey) -> Option<(CopyLink, CopyLinkExt)> {
    let acct = ctx.svm.get_account(&link_pda(parent, leader))?;
    if acct.data.is_empty() {
        return None;
    }
    Some((guard::state::load(&acct.data, CopyLink::LEN).unwrap(), CopyLink::read_ext(&acct.data)?))
}

/// A funded box, guarded, with an isolated link already followed.
fn iso() -> Option<Iso> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    let btc = market_info(&ctx, "BTC").0;
    let engine = ctx.add_signer("engine", 5_000_000_000);
    let child = open_child(&mut ctx, 1, FUNDED);
    guard_box(&mut ctx, &owner, &child, &engine, btc);
    let leader = Pubkey::new_unique();
    go(&mut ctx, |c| vec![follow_isolated_ix(c, &owner, &child, &parent, &leader, 10_000, MAX_LOSS)]).expect("follow_isolated");
    Some(Iso { ctx, owner, parent, child, engine, leader, btc })
}

impl Iso {
    /// Engine market order on `target` carrying `link`.
    fn engine_order(&mut self, target: &Pubkey, link: &Pubkey) -> Res {
        let engine = self.engine;
        let (target, link) = (*target, *link);
        go(&mut self.ctx, |c| {
            let mut ix = guarded_buy_on_child(c, &target, "BTC", &engine, LOTS, PX);
            ix.accounts.push(AccountMeta::new_readonly(link, false));
            with_compute_budget(ix)
        })
    }
    fn assert_refused(&self, r: &Res, code: u32, trader: &Pubkey) {
        let f = r.as_ref().expect_err("should refuse");
        assert_eq!(ix_error(r), Some(custom(code)), "wrong error: {:?}", f.err);
        let evs = events_with_tag(&f.meta.logs, TAG_ORDER_REFUSED);
        assert_eq!(evs.len(), 1, "exactly one refusal event");
        let ev: OrderRefused = decode(&evs[0]);
        assert_eq!((ev.code, ev.caller, ev.trader), (code, self.engine.to_bytes(), trader.to_bytes()));
    }
    fn link(&self) -> Pubkey {
        link_pda(&self.parent, &self.leader)
    }
}

#[test]
fn follow_isolated_keys_the_link_by_the_parent_and_records_the_box() {
    let Some(i) = iso() else { return };
    let (link, ext) = read_isolated(&i.ctx, &i.parent, &i.leader).expect("isolated link");
    assert_eq!(link.follower_trader, i.parent.to_bytes(), "keyed by the cross-margin parent");
    assert_eq!((link.max_loss_quote, link.active, link.size_ratio_bps), (MAX_LOSS, 1, 10_000));
    assert_eq!(ext.child_trader, i.child.to_bytes());
    assert_eq!((ext.child_subaccount_index, ext.isolated, ext.pending_top_up), (1, 1, 0));
    assert_eq!(ext.funded_quote, FUNDED, "what the owner put in the box");
    assert_eq!(link.start_equity, FUNDED as i64);
}

#[test]
fn follow_isolated_emits_followed_and_isolated_opened() {
    let Some(mut i) = iso() else { return };
    // a second leader on the same box shows both events
    let leader2 = Pubkey::new_unique();
    let (o, c, p) = (i.owner, i.child, i.parent);
    let m = go(&mut i.ctx, |x| vec![follow_isolated_ix(x, &o, &c, &p, &leader2, 5_000, 1_000_000)]).expect("second link");
    let f: Followed = decode(&events_with_tag(&m.logs, TAG_FOLLOWED)[0]);
    assert_eq!((f.follower_trader, f.leader_trader, f.max_loss_quote), (p.to_bytes(), leader2.to_bytes(), 1_000_000));
    let e: IsolatedOpened = decode(&events_with_tag(&m.logs, TAG_ISOLATED_OPENED)[0]);
    assert_eq!((e.parent_trader, e.child_trader, e.child_subaccount_index, e.funded_quote), (p.to_bytes(), c.to_bytes(), 1, FUNDED));
}

#[test]
fn follow_isolated_refuses_bad_boxes_and_bad_terms() {
    let Some(mut i) = iso() else { return };
    let (o, c, p) = (i.owner, i.child, i.parent);
    let l = Pubkey::new_unique();
    // more max loss than the box holds
    let r = go(&mut i.ctx, |x| vec![follow_isolated_ix(x, &o, &c, &p, &l, 10_000, FUNDED + 1)]);
    assert!(r.is_err(), "max loss above what the box holds");
    // zero ratio, zero loss
    for (ratio, loss) in [(0u16, 1_000u64), (10_000, 0), (50_001, 1_000)] {
        let r = go(&mut i.ctx, |x| vec![follow_isolated_ix(x, &o, &c, &p, &l, ratio, loss)]);
        assert!(r.is_err(), "bad terms {ratio} {loss}");
    }
    // a stranger cannot follow
    let s = i.ctx.add_signer("stranger", 5_000_000_000);
    let r = go(&mut i.ctx, |x| vec![follow_isolated_ix(x, &s, &c, &p, &l, 10_000, 1_000)]);
    assert!(r.is_err(), "only the owner follows");
    // the wrong parent
    let r = go(&mut i.ctx, |x| vec![follow_isolated_ix(x, &o, &c, &Pubkey::new_unique(), &l, 10_000, 1_000)]);
    assert!(r.is_err(), "parent must be the wallet's cross-margin account");
    assert!(read_isolated(&i.ctx, &p, &l).is_none(), "no link was created by any refused follow");
    // pass: valid terms at the boundary
    go(&mut i.ctx, |x| vec![follow_isolated_ix(x, &o, &c, &p, &l, 50_000, FUNDED)]).expect("boundary terms pass");
}

#[test]
fn follow_isolated_needs_the_box_on_its_own_guard_and_a_72h_delay() {
    let Some((mut ctx, _)) = setup() else { return };
    let owner = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    let btc = market_info(&ctx, "BTC").0;
    let l = Pubkey::new_unique();
    // 1. limits exist but the box was never delegated: Phoenix shows another position authority
    let child = open_child(&mut ctx, 1, FUNDED);
    go(&mut ctx, |_| vec![init_limits_ix(&owner, &child, rules_72h(btc))]).expect("limits");
    let r = go(&mut ctx, |c| vec![follow_isolated_ix(c, &owner, &child, &parent, &l, 10_000, MAX_LOSS)]);
    assert_eq!(ix_error(&r), Some(custom(6012)), "not delegated to its own guard PDA: {:?}", r.as_ref().err().map(|f| &f.err));
    go(&mut ctx, |c| vec![delegate_ix(c, &child, &guard_pda(&child))]).expect("delegate");
    go(&mut ctx, |c| vec![follow_isolated_ix(c, &owner, &child, &parent, &l, 10_000, MAX_LOSS)]).expect("delegated box passes");
    // 2. a box whose own delay is under 72h
    let child2 = open_child(&mut ctx, 2, FUNDED);
    go(&mut ctx, |c| vec![delegate_ix(c, &child2, &guard_pda(&child2))]).expect("delegate 2");
    go(&mut ctx, |_| vec![init_limits_ix(&owner, &child2, rules(&[(btc, 30)]))]).expect("limits 2 (24h)");
    let l2 = Pubkey::new_unique();
    let r = go(&mut ctx, |c| vec![follow_isolated_ix(c, &owner, &child2, &parent, &l2, 10_000, MAX_LOSS)]);
    assert_eq!(ix_error(&r), Some(custom(6014)), "loosen delay too short");
}

#[test]
fn engine_order_on_the_box_passes_and_emits_an_event() {
    let Some(mut i) = iso() else { return };
    let (child, link) = (i.child, i.link());
    let m = i.engine_order(&child, &link).expect("engine order on its own box");
    let ev: OrderAllowed = decode(&events_with_tag(&m.logs, TAG_ORDER_ALLOWED)[0]);
    assert_eq!((ev.trader, ev.caller), (child.to_bytes(), i.engine.to_bytes()));
}

#[test]
fn engine_order_with_an_isolated_link_on_the_parent_is_refused_6019() {
    let Some(mut i) = iso() else { return };
    // The parent is guarded too (a cross-margin account with its own engine): the isolated link may not trade it.
    let (o, p, engine, btc) = (i.owner, i.parent, i.engine, i.btc);
    go(&mut i.ctx, |c| vec![delegate_ix(c, &p, &guard_pda(&p))]).expect("delegate parent");
    go(&mut i.ctx, |_| vec![init_limits_ix(&o, &p, rules_72h(btc))]).expect("parent limits");
    go(&mut i.ctx, |_| vec![register_caller_ix(&o, &p, &engine, ROLE_COPY_ENGINE, 0, 0)]).expect("engine on parent");
    let link = i.link();
    let r = go(&mut i.ctx, |c| {
        let mut ix = guarded_buy_on_child(c, &p, "BTC", &engine, LOTS, PX);
        ix.accounts.push(AccountMeta::new_readonly(link, false));
        with_compute_budget(ix)
    });
    i.assert_refused(&r, 6019, &p);
}

#[test]
fn engine_order_on_another_box_with_this_link_is_refused_6020() {
    let Some(mut i) = iso() else { return };
    let (o, engine, btc) = (i.owner, i.engine, i.btc);
    let other = open_child(&mut i.ctx, 2, FUNDED);
    guard_box(&mut i.ctx, &o, &other, &engine, btc);
    let link = i.link();
    // pass control: the link on its own box still works
    let c = i.child;
    i.engine_order(&c, &link).expect("own box passes");
    let r = i.engine_order(&other, &link);
    i.assert_refused(&r, 6020, &other);
    // and a link of a stranger's wallet is not a link at all (7002)
    let r = i.engine_order(&other, &Pubkey::new_unique());
    i.assert_refused(&r, 7002, &other);
}

#[test]
fn a_cross_margin_link_still_works_exactly_as_before() {
    // The v1 `follow` link is `LEN` bytes with no extension: read_ext says None and the old path is untouched.
    let (mut ctx, _) = match setup() {
        Some(x) => x,
        None => return,
    };
    let owner = ctx.actor_pubkey(ACTOR);
    let parent = ctx.actor_trader(ACTOR);
    let btc = market_info(&ctx, "BTC").0;
    let engine = ctx.add_signer("engine", 5_000_000_000);
    go(&mut ctx, |c| vec![delegate_ix(c, &parent, &guard_pda(&parent))]).expect("delegate");
    go(&mut ctx, |_| vec![init_limits_ix(&owner, &parent, rules_72h(btc))]).expect("limits");
    go(&mut ctx, |_| vec![register_caller_ix(&owner, &parent, &engine, ROLE_COPY_ENGINE, 0, 0)]).expect("engine");
    let leader = Pubkey::new_unique();
    go(&mut ctx, |c| vec![follow_ix(c, ACTOR, "BTC", &owner, &leader, 10_000, 1_000_000_000)]).expect("follow");
    let acct = ctx.svm.get_account(&copy_link_pda(&parent, &leader)).unwrap();
    assert_eq!(acct.data.len(), CopyLink::LEN);
    assert!(CopyLink::read_ext(&acct.data).is_none());
    let link = copy_link_pda(&parent, &leader);
    go(&mut ctx, |c| {
        let mut ix = guarded_buy_on_child(c, &parent, "BTC", &engine, LOTS, PX);
        ix.accounts.push(AccountMeta::new_readonly(link, false));
        with_compute_budget(ix)
    })
    .expect("engine order on a cross-margin link");
}

#[test]
fn a_top_up_waits_out_the_delay_then_applies() {
    let Some(mut i) = iso() else { return };
    let (o, c, p, l, link) = (i.owner, i.child, i.parent, i.leader, i.link());
    // the wallet moves the money itself (Phoenix call, wallet-signed); the guard only records it
    go(&mut i.ctx, |x| vec![transfer_ix(x, &o, &p, &c, 10_000_000), queue_top_up_ix(&o, &c, &p, &l, 10_000_000)]).expect("move + queue");
    let (_, ext) = read_isolated(&i.ctx, &p, &l).unwrap();
    assert_eq!(ext.pending_top_up, 10_000_000);
    // 7004: the copy engine may not trade a box that is waiting on a top-up
    let r = i.engine_order(&c, &link);
    i.assert_refused(&r, 7004, &c);
    // apply before the delay: refused
    let r = go(&mut i.ctx, |_| vec![apply_top_up_ix(&p, &l)]);
    assert_eq!(ix_error(&r), Some(custom(6011)), "applied too early");
    // a stranger cannot queue
    let s = i.ctx.add_signer("stranger", 5_000_000_000);
    assert!(go(&mut i.ctx, |_| vec![queue_top_up_ix(&s, &c, &p, &l, 1)]).is_err());
    // after the owner's loosen delay: engine passes again, and applying raises the limit
    advance(&mut i.ctx, FOLLOWER_DELAY as i64 + 1);
    i.engine_order(&c, &link).expect("order after the delay");
    let m = go(&mut i.ctx, |_| vec![apply_top_up_ix(&p, &l)]).expect("apply after the delay");
    let ev: TopUpApplied = decode(&events_with_tag(&m.logs, TAG_TOP_UP_APPLIED)[0]);
    assert_eq!((ev.amount, ev.funded_quote), (10_000_000, FUNDED + 10_000_000));
    let (link_state, ext) = read_isolated(&i.ctx, &p, &l).unwrap();
    assert_eq!((ext.pending_top_up, ext.funded_quote), (0, FUNDED + 10_000_000));
    assert_eq!(link_state.max_loss_quote, MAX_LOSS + 10_000_000);
    // nothing left to apply
    assert!(go(&mut i.ctx, |_| vec![apply_top_up_ix(&p, &l)]).is_err());
}

#[test]
fn unfollow_isolated_closes_the_link_and_the_engine_is_refused_7002() {
    let Some(mut i) = iso() else { return };
    let (o, c, p, l, link) = (i.owner, i.child, i.parent, i.leader, i.link());
    let s = i.ctx.add_signer("stranger", 5_000_000_000);
    assert!(go(&mut i.ctx, |_| vec![unfollow_isolated_ix(&s, &c, &p, &l)]).is_err(), "a stranger cannot unfollow");
    let m = go(&mut i.ctx, |_| vec![unfollow_isolated_ix(&o, &c, &p, &l)]).expect("owner unfollows");
    let ev: Unfollowed = decode(&events_with_tag(&m.logs, TAG_UNFOLLOWED)[0]);
    assert_eq!((ev.follower_trader, ev.leader_trader), (p.to_bytes(), l.to_bytes()));
    assert!(read_isolated(&i.ctx, &p, &l).is_none());
    let r = i.engine_order(&c, &link);
    i.assert_refused(&r, 7002, &c);
}

#[test]
fn the_wallet_closes_a_box_then_sweeps_it_and_the_parent_gets_the_money_back() {
    let Some(mut i) = iso() else { return };
    let (o, c, p, link, engine) = (i.owner, i.child, i.parent, i.link(), i.engine);
    i.engine_order(&c, &link).expect("open a position in the box");
    // sweeping with a position open must not hurt: Phoenix keeps the margin, the parent cannot lose
    let parent_open = collateral_of(&i.ctx, &p);
    let child_open = collateral_of(&i.ctx, &c);
    let r = go(&mut i.ctx, |x| vec![sweep_ix(x, &o, &c, &p)]);
    show("sweep while the position is open", &r);
    let (parent_mid, child_mid) = (collateral_of(&i.ctx, &p), collateral_of(&i.ctx, &c));
    assert!(parent_mid >= parent_open, "the parent never loses to a sweep");
    assert_eq!(parent_mid - parent_open, child_open - child_mid, "what left the box arrived in the parent, nothing else");
    // close through the guard (reduce-only), then sweep the rest
    let mut params = market_params(&i.ctx, phoenix_rise::ix::types::Side::Ask, Some(95_000), LOTS);
    params.client_order_id = 7;
    let ix = Instruction { program_id: guard_id(), accounts: child_order_accounts(&i.ctx, &c, "BTC", &engine), data: data(guard::ix::GUARDED_REDUCE_ONLY, &params) };
    // the copy engine may reduce too (reduce-only is always allowed and needs no link)
    go(&mut i.ctx, |_| with_compute_budget(ix)).expect("close the position");
    go(&mut i.ctx, |x| vec![sweep_ix(x, &o, &c, &p)]).expect("sweep after close");
    let (parent_end, child_end) = (collateral_of(&i.ctx, &p), collateral_of(&i.ctx, &c));
    assert_eq!(child_end, 0, "box emptied");
    assert!(parent_end > parent_mid, "the box's money came back to the parent ({parent_mid} -> {parent_end})");
}

/// docs/14 rule: the guard never moves collateral between Phoenix accounts. Phoenix would accept a transfer
/// signed by the parent's position authority (the guard PDA), so the program must contain no such CPI at all.
#[test]
fn the_guard_has_no_path_to_transfer_collateral() {
    let src = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut stack = vec![src];
    let mut checked = 0;
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if path.extension().is_none_or(|e| e != "rs") {
                continue;
            }
            checked += 1;
            for (n, line) in std::fs::read_to_string(&path).unwrap().lines().enumerate() {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                let l = line.to_lowercase();
                assert!(
                    !(l.contains("transfer_collateral") || l.contains("transfercollateral") || l.contains("child_to_parent") || l.contains("sync_parent_to_child") || l.contains("register_trader")),
                    "{}:{} builds a Phoenix collateral/account instruction: {line}",
                    path.display(),
                    n + 1
                );
            }
        }
    }
    assert!(checked > 10, "walked the program source ({checked} files)");
}
