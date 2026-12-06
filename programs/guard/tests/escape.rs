//! Escape hatch (docs/08), LiteSVM against the real Phoenix binary. The fixture's trader accounts
//! are registered with the wallet as authority; `exit_env` re-points the authority bytes at the
//! owner's exit PDA, which is exactly the state `register_trader(trader = exit PDA)` produces.
//! The real registration is exercised on the Surfpool fork (docs/10).

pub mod common;

use borsh::BorshSerialize;
use common::client::*;
use common::with_compute_budget;
use guard::events::*;
use guard::ix;
use guard::state::*;
use phoenix_rise::ix::withdraw_funds::{WithdrawFundsParams, create_withdraw_funds_ix};
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::error::InstructionError as IE;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;

const BTC: u64 = 0;
const SPL: &str = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const WITHDRAW: u64 = 5_000_000;

fn exit_pda(owner: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[guard::seeds::EXIT, owner.as_ref()], &guard_id()).0
}

struct Env {
    ctx: SdkLocalnetContext,
    owner: Pubkey,
    trader: Pubkey,
    exit: Pubkey,
    home: Pubkey,
    vault: Pubkey,
    home_token: Pubkey,
}

/// A token account cloned from the actor's Phoenix collateral account (right mint), with a new owner.
fn token_account(ctx: &mut SdkLocalnetContext, owner: &Pubkey, amount: u64) -> Pubkey {
    let src: Pubkey = ctx.actor("taker0").phoenix_token_account.parse().unwrap();
    let mut acct = ctx.svm.get_account(&src).expect("collateral token account");
    acct.data[32..64].copy_from_slice(owner.as_ref());
    acct.data[64..72].copy_from_slice(&amount.to_le_bytes());
    let key = Pubkey::new_unique();
    ctx.svm.set_account(key, acct).unwrap();
    key
}

fn send(ctx: &mut SdkLocalnetContext, ix: Instruction) -> Result<litesvm::types::TransactionMetadata, FailedMeta> {
    ctx.try_send_instructions_with_metadata(with_compute_budget(ix), "payer")
}

fn enable_ix(owner: &Pubkey, trader: &Pubkey, home: &Pubkey, delay: u32) -> Instruction {
    let a = phoenix_rise::ix::phoenix_instruction_addresses();
    Instruction {
        program_id: guard_id(),
        accounts: vec![
            AccountMeta::new(*owner, true),
            AccountMeta::new(exit_pda(owner), false),
            AccountMeta::new(*trader, false),
            AccountMeta::new_readonly(guard_pda(trader), false),
            AccountMeta::new_readonly(a.program_id, false),
            AccountMeta::new_readonly(a.log_authority, false),
            AccountMeta::new_readonly(a.global_configuration, false),
            AccountMeta::new_readonly(Pubkey::default(), false),
        ],
        data: data(ix::ESCAPE_ENABLE, &ix::escape_enable::Params { home: home.to_bytes(), home_delay_secs: delay }),
    }
}

fn exit_env() -> Option<Env> {
    let (mut ctx, _) = setup()?;
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    let exit = exit_pda(&owner);
    // Registration with trader = exit PDA leaves the exit PDA as the trader's authority.
    let mut t = ctx.svm.get_account(&trader).expect("trader account");
    let mut hits = 0;
    for i in 0..t.data.len().saturating_sub(31) {
        if t.data[i..i + 32] == owner.to_bytes() {
            t.data[i..i + 32].copy_from_slice(exit.as_ref());
            hits += 1;
        }
    }
    assert!(hits > 0, "authority bytes not found in the trader account");
    ctx.svm.set_account(trader, t).unwrap();
    let home = Pubkey::new_unique();
    let vault = token_account(&mut ctx, &exit, 0);
    let home_token = token_account(&mut ctx, &home, 0);
    Some(Env { ctx, owner, trader, exit, home, vault, home_token })
}

impl Env {
    fn init_and_enable(&mut self) {
        let r = rules(&[(BTC, 30)]);
        let owner = self.owner;
        let trader = self.trader;
        send(&mut self.ctx, init_limits_ix(&owner, &trader, r)).expect("init_limits accepts the exit PDA as authority");
        let ix = enable_ix(&owner, &trader, &self.home.clone(), 24 * 3600);
        send(&mut self.ctx, ix).expect("escape_enable");
    }

    fn withdraw_ix(&self, signer: &Pubkey, home_token: &Pubkey, amount: u64) -> Instruction {
        let addr = &self.ctx.fixture.addresses;
        let p = WithdrawFundsParams::builder()
            .trader(self.exit)
            .trader_account(self.trader)
            .perp_asset_map(addr.perp_asset_map.parse().unwrap())
            .global_vault(addr.global_vault.parse().unwrap())
            .trader_token_account(self.vault)
            .global_trader_index(addr.global_trader_index.iter().map(|s| s.parse().unwrap()).collect())
            .active_trader_buffer(addr.active_trader_buffer.iter().map(|s| s.parse().unwrap()).collect())
            .withdraw_queue(addr.withdraw_queue.parse().unwrap())
            .amount(amount)
            .build()
            .unwrap();
        let sdk = create_withdraw_funds_ix(p).unwrap();
        let (gti, atb) = counts(&self.ctx);
        let mut accounts = vec![
            AccountMeta::new_readonly(*signer, true),
            AccountMeta::new_readonly(self.exit, false),
            AccountMeta::new(limits_pda(&self.trader), false),
            AccountMeta::new_readonly(caller_pda(&self.trader, signer), false),
            AccountMeta::new(*home_token, false),
        ];
        for (i, m) in sdk.accounts.iter().enumerate() {
            if i == 3 {
                continue; // the exit PDA is already account 1; the program signs for it
            }
            accounts.push(if m.is_writable { AccountMeta::new(m.pubkey, false) } else { AccountMeta::new_readonly(m.pubkey, false) });
        }
        Instruction {
            program_id: guard_id(),
            accounts,
            data: data(ix::ESCAPE_WITHDRAW, &ix::escape_withdraw::Params { amount, global_trader_index_count: gti, active_trader_buffer_count: atb }),
        }
    }

    fn token_amount(&self, k: &Pubkey) -> u64 {
        u64::from_le_bytes(self.ctx.svm.get_account(k).unwrap().data[64..72].try_into().unwrap())
    }
    fn exit_state(&self) -> Exit {
        let d = self.ctx.svm.get_account(&self.exit).unwrap().data;
        borsh::from_slice(&d[..Exit::LEN]).unwrap()
    }
}

fn home_queue_ix(owner: &Pubkey, exit: &Pubkey, new_home: &Pubkey) -> Instruction {
    Instruction {
        program_id: guard_id(),
        accounts: vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(*exit, false)],
        data: data(ix::ESCAPE_HOME_QUEUE, &ix::escape_home_queue::Params { new_home: new_home.to_bytes() }),
    }
}
fn home_apply_ix(exit: &Pubkey) -> Instruction {
    Instruction { program_id: guard_id(), accounts: vec![AccountMeta::new(*exit, false)], data: vec![ix::ESCAPE_HOME_APPLY] }
}
fn home_cancel_ix(owner: &Pubkey, exit: &Pubkey) -> Instruction {
    Instruction {
        program_id: guard_id(),
        accounts: vec![AccountMeta::new_readonly(*owner, true), AccountMeta::new(*exit, false)],
        data: vec![ix::ESCAPE_HOME_CANCEL],
    }
}

fn code(r: &Result<litesvm::types::TransactionMetadata, FailedMeta>) -> Option<u32> {
    match ix_error(r) {
        Some(IE::Custom(c)) => Some(c),
        _ => None,
    }
}

// ---------- opt-in ----------

#[test]
fn enable_records_home_and_hands_position_authority_to_the_guard() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let x = e.exit_state();
    assert_eq!((x.owner, x.trader_account, x.home), (e.owner.to_bytes(), e.trader.to_bytes(), e.home.to_bytes()));
    assert_eq!((x.pending_ready_ts, x.home_delay_secs), (0, 24 * 3600));
}

#[test]
fn enable_emits_an_event() {
    let Some(mut e) = exit_env() else { return };
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, init_limits_ix(&o, &t, rules(&[(BTC, 30)]))).unwrap();
    let ix = enable_ix(&o, &t, &e.home.clone(), 48 * 3600);
    let m = send(&mut e.ctx, ix).unwrap();
    let evs = events_with_tag(&m.logs, TAG_ESCAPE_ENABLED);
    assert_eq!(evs.len(), 1);
    let ev: EscapeEnabled = decode(&evs[0]);
    assert_eq!((ev.owner, ev.home, ev.home_delay_secs), (o.to_bytes(), e.home.to_bytes(), 48 * 3600));
}

#[test]
fn opt_in_a_normal_trader_cannot_be_enabled() {
    // Without handing the account's authority to the exit PDA, escape_enable refuses: nobody is
    // opted in by accident, and a regular wallet-authority account is untouched.
    let Some((mut ctx, _)) = setup() else { return };
    let owner = ctx.actor_pubkey("taker0");
    let trader = ctx.actor_trader("taker0");
    ctx.svm.airdrop(&owner, 10_000_000_000).unwrap();
    let r = send(&mut ctx, enable_ix(&owner, &trader, &Pubkey::new_unique(), 24 * 3600));
    assert_eq!(ix_error(&r), Some(IE::IncorrectAuthority));
}

#[test]
fn enable_refuses_a_home_change_delay_under_24h_with_8004() {
    let Some(mut e) = exit_env() else { return };
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, init_limits_ix(&o, &t, rules(&[(BTC, 30)]))).unwrap();
    let r = send(&mut e.ctx, enable_ix(&o, &t, &e.home.clone(), 3600));
    assert_eq!(code(&r), Some(8004));
}

#[test]
fn enable_cannot_be_run_twice() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let (o, t) = (e.owner, e.trader);
    let r = send(&mut e.ctx, enable_ix(&o, &t, &Pubkey::new_unique(), 24 * 3600));
    assert!(r.is_err(), "the home wallet cannot be swapped by re-enabling");
}

// ---------- withdraw: owner ----------

#[test]
fn owner_withdraw_lands_at_home_in_the_same_transaction() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let before = collateral_of(&e.ctx, &e.trader);
    let (o, ht) = (e.owner, e.home_token);
    let ix = e.withdraw_ix(&o, &ht, WITHDRAW);
    let m = send(&mut e.ctx, ix).expect("owner escape_withdraw");
    assert_eq!(e.token_amount(&e.home_token), WITHDRAW, "funds are at the home wallet");
    assert_eq!(e.token_amount(&e.vault), 0, "nothing is left in the vault");
    assert_eq!(before - collateral_of(&e.ctx, &e.trader), WITHDRAW as i64);
    let evs = events_with_tag(&m.logs, TAG_ESCAPE_EXIT);
    assert_eq!(evs.len(), 1);
    let ev: EscapeExit = decode(&evs[0]);
    assert_eq!((ev.amount, ev.by_keeper, ev.home_token), (WITHDRAW, false, e.home_token.to_bytes()));
    assert_eq!(read_limits(&e.ctx, &e.trader).paused, 0, "an owner exit does not pause by itself");
}

// ---------- withdraw: refusals ----------

#[test]
fn stranger_withdraw_is_refused_with_8001_and_an_event() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let s = e.ctx.add_signer("stranger", 5_000_000_000);
    let before = collateral_of(&e.ctx, &e.trader);
    let ix = e.withdraw_ix(&s, &e.home_token.clone(), WITHDRAW);
    let r = send(&mut e.ctx, ix);
    assert_eq!(code(&r), Some(8001));
    let logs = &r.as_ref().err().unwrap().meta.logs;
    let ev: EscapeRefused = decode(&events_with_tag(logs, TAG_ESCAPE_REFUSED)[0]);
    assert_eq!((ev.code, ev.signer), (8001, s.to_bytes()));
    assert_eq!(collateral_of(&e.ctx, &e.trader), before);
}

#[test]
fn withdraw_to_a_token_account_that_is_not_home_is_refused_with_8002() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let attacker = Pubkey::new_unique();
    let theirs = token_account(&mut e.ctx, &attacker, 0);
    let o = e.owner;
    let ix = e.withdraw_ix(&o, &theirs, WITHDRAW);
    let r = send(&mut e.ctx, ix);
    assert_eq!(code(&r), Some(8002), "even the owner cannot redirect an exit");
    assert_eq!(e.token_amount(&theirs), 0);
}

#[test]
fn withdraw_with_the_vault_as_destination_is_refused_with_8002() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let (o, v) = (e.owner, e.vault);
    let ix = e.withdraw_ix(&o, &v, WITHDRAW);
    assert_eq!(code(&send(&mut e.ctx, ix)), Some(8002));
}

#[test]
fn withdraw_to_home_wallet_with_another_mint_is_refused_with_8002() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let wrong = token_account(&mut e.ctx, &e.home.clone(), 0);
    let mut a = e.ctx.svm.get_account(&wrong).unwrap();
    a.data[0..32].copy_from_slice(Pubkey::new_unique().as_ref());
    e.ctx.svm.set_account(wrong, a).unwrap();
    let o = e.owner;
    let ix = e.withdraw_ix(&o, &wrong, WITHDRAW);
    assert_eq!(code(&send(&mut e.ctx, ix)), Some(8002));
}

#[test]
fn withdraw_requires_the_exit_to_belong_to_the_trader_in_the_transaction() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    // another actor's trader account in place of the enabled one
    let other = e.ctx.actor_trader("taker1");
    let (o, ht) = (e.owner, e.home_token);
    let mut ix = e.withdraw_ix(&o, &ht, WITHDRAW);
    for m in ix.accounts.iter_mut() {
        if m.pubkey == e.trader && m.pubkey != limits_pda(&e.trader) {
            m.pubkey = other;
        }
    }
    assert!(send(&mut e.ctx, ix).is_err());
}

// ---------- keeper ----------

#[test]
fn keeper_withdraw_lands_at_home_and_pauses_the_guard() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let keeper = e.ctx.add_signer("keeper", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, register_caller_ix(&o, &t, &keeper, ROLE_KEEPER, 0, 0)).expect("register keeper");
    let ht = e.home_token;
    let ix = e.withdraw_ix(&keeper, &ht, WITHDRAW);
    let m = send(&mut e.ctx, ix).expect("keeper escape_withdraw");
    assert_eq!(e.token_amount(&e.home_token), WITHDRAW);
    assert_eq!(read_limits(&e.ctx, &e.trader).paused, 1, "keeper exit pauses the guard");
    let ev: EscapeExit = decode(&events_with_tag(&m.logs, TAG_ESCAPE_EXIT)[0]);
    assert!(ev.by_keeper);
    assert_eq!(events_with_tag(&m.logs, TAG_PAUSED).len(), 1);
}

#[test]
fn keeper_cannot_redirect_the_withdrawal() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let keeper = e.ctx.add_signer("keeper", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, register_caller_ix(&o, &t, &keeper, ROLE_KEEPER, 0, 0)).unwrap();
    let theirs = token_account(&mut e.ctx, &keeper, 0);
    let ix = e.withdraw_ix(&keeper, &theirs, WITHDRAW);
    assert_eq!(code(&send(&mut e.ctx, ix)), Some(8002));
    assert_eq!(e.token_amount(&theirs), 0);
}

#[test]
fn other_caller_roles_cannot_use_escape_withdraw() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let agent = e.ctx.add_signer("agent", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, register_caller_ix(&o, &t, &agent, ROLE_AGENT, 0, 0)).unwrap();
    let ht = e.home_token;
    let ix = e.withdraw_ix(&agent, &ht, WITHDRAW);
    assert_eq!(code(&send(&mut e.ctx, ix)), Some(8001), "an agent key cannot pull funds out");
}

#[test]
fn keeper_cannot_open_risk() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let keeper = e.ctx.add_signer("keeper", 5_000_000_000);
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, register_caller_ix(&o, &t, &keeper, ROLE_KEEPER, 0, 0)).unwrap();
    let p = market_params(&e.ctx, phoenix_rise::ix::types::Side::Bid, None, 1);
    let ix = market_order_ix(&e.ctx, "taker0", "BTC", &keeper, p);
    let r = send(&mut e.ctx, ix);
    assert_eq!(code(&r), Some(6002), "a keeper can only reduce risk and exit");
}

// ---------- home wallet change ----------

#[test]
fn home_change_needs_the_delay_and_only_the_owner_can_queue_it() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let new_home = Pubkey::new_unique();
    let (o, x) = (e.owner, e.exit);
    // a stranger cannot queue
    let s = e.ctx.add_signer("stranger", 5_000_000_000);
    assert_eq!(code(&send(&mut e.ctx, home_queue_ix(&s, &x, &new_home))), Some(8001));
    // the owner queues; applying early is refused
    let m = send(&mut e.ctx, home_queue_ix(&o, &x, &new_home)).expect("queue");
    let q: HomeChange = decode(&events_with_tag(&m.logs, TAG_HOME_CHANGE)[0]);
    assert_eq!((q.kind, q.home, q.ready_ts), (0, new_home.to_bytes(), T0 + 24 * 3600));
    assert_eq!(code(&send(&mut e.ctx, home_apply_ix(&x))), Some(8003));
    assert_eq!(e.exit_state().home, e.home.to_bytes(), "home is unchanged during the delay");
    // still the old home inside the window: a withdrawal to the new wallet is refused
    let new_token = token_account(&mut e.ctx, &new_home, 0);
    let ix = e.withdraw_ix(&o, &new_token, WITHDRAW);
    assert_eq!(code(&send(&mut e.ctx, ix)), Some(8002));
    // after the delay anyone can apply it
    advance(&mut e.ctx, 24 * 3600);
    send(&mut e.ctx, home_apply_ix(&x)).expect("apply after delay");
    assert_eq!(e.exit_state().home, new_home.to_bytes());
    let ix = e.withdraw_ix(&o, &new_token, WITHDRAW);
    send(&mut e.ctx, ix).expect("withdraw to the new home");
    assert_eq!(e.token_amount(&new_token), WITHDRAW);
    let ix = e.withdraw_ix(&o, &e.home_token.clone(), WITHDRAW);
    assert_eq!(code(&send(&mut e.ctx, ix)), Some(8002), "the old home no longer receives");
}

#[test]
fn home_change_can_be_cancelled_and_apply_without_a_queue_is_refused() {
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    let (o, x) = (e.owner, e.exit);
    assert_eq!(code(&send(&mut e.ctx, home_apply_ix(&x))), Some(8003), "nothing queued");
    send(&mut e.ctx, home_queue_ix(&o, &x, &Pubkey::new_unique())).unwrap();
    let s = e.ctx.add_signer("stranger", 5_000_000_000);
    assert_eq!(code(&send(&mut e.ctx, home_cancel_ix(&s, &x))), Some(8001));
    send(&mut e.ctx, home_cancel_ix(&o, &x)).expect("owner cancels");
    advance(&mut e.ctx, 3 * 24 * 3600);
    assert_eq!(code(&send(&mut e.ctx, home_apply_ix(&x))), Some(8003), "a cancelled change never applies");
    assert_eq!(e.exit_state().home, e.home.to_bytes());
}

// ---------- the exit PDA signs nothing else ----------

#[test]
fn no_instruction_can_make_the_exit_pda_sign_for_a_foreign_program() {
    // The only CPIs this program issues with the exit seeds target Phoenix (delegate / deposit /
    // withdraw) and the SPL token program (forward to home); each account list is built inside the
    // program. A caller passing a different "phoenix_program" is refused on enable:
    let Some(mut e) = exit_env() else { return };
    let (o, t) = (e.owner, e.trader);
    send(&mut e.ctx, init_limits_ix(&o, &t, rules(&[(BTC, 30)]))).unwrap();
    let mut ix = enable_ix(&o, &t, &e.home.clone(), 24 * 3600);
    ix.accounts[4].pubkey = Pubkey::new_unique();
    let r = send(&mut e.ctx, ix);
    assert!(r.is_err());
    let _ = SPL;
}

// ---------- the owner cannot bypass the guard on an exit-authority account ----------

#[test]
fn owner_cannot_trade_phoenix_directly_once_the_account_is_an_exit_authority_account() {
    use phoenix_rise::ix::types::Side;
    let Some(mut e) = exit_env() else { return };
    e.init_and_enable();
    // control: an ordinary account's owner can trade Phoenix directly, so the refusal below means something
    let control = e.ctx.actor("taker1");
    let ix = e.ctx.market_order(&control, "BTC", Side::Bid, 0.001, 101_000.0).expect("build control order");
    e.ctx.try_send_instructions_with_metadata(vec![ix.into()], "payer").expect("control: direct owner order works on a normal account");
    // the exit-authority account: the owner's own signature is not accepted by Phoenix any more
    let actor = e.ctx.actor("taker0");
    let ix = e.ctx.market_order(&actor, "BTC", Side::Bid, 0.001, 101_000.0).expect("build order");
    let r = e.ctx.try_send_instructions_with_metadata(vec![ix.into()], "payer");
    assert!(r.is_err(), "Phoenix must refuse a direct order signed by the owner: the authority is the exit PDA");
    assert_eq!(e.token_amount(&e.vault), 0);
}
