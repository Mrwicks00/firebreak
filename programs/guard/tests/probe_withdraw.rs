//! Proves what Phoenix itself enforces on withdraw (docs/13 Q6, docs/08): the destination token
//! account must be owned by the signing trader authority, so funds can only land in the authority's own account.
mod common;
use common::client::*;
use phoenix_rise::ix::withdraw_funds::{WithdrawFundsParams, create_withdraw_funds_ix};

#[test]
fn phoenix_withdraw_only_lands_in_the_authoritys_own_token_account() {
    let Some((mut ctx, _)) = setup() else { return };
    let a = ctx.actor("taker0");
    let other = ctx.actor("taker1");
    let addr = ctx.fixture.addresses.clone();
    let build = |dest: &str, signer| {
        let p = WithdrawFundsParams::builder()
            .trader(signer)
            .trader_account(ctx.actor_trader("taker0"))
            .perp_asset_map(addr.perp_asset_map.parse().unwrap())
            .global_vault(addr.global_vault.parse().unwrap())
            .trader_token_account(dest.parse().unwrap())
            .global_trader_index(addr.global_trader_index.iter().map(|s| s.parse().unwrap()).collect())
            .active_trader_buffer(addr.active_trader_buffer.iter().map(|s| s.parse().unwrap()).collect())
            .withdraw_queue(addr.withdraw_queue.parse().unwrap())
            .amount(1_000_000)
            .build()
            .unwrap();
        create_withdraw_funds_ix(p).unwrap()
    };
    let r = ctx.try_send_instructions_with_metadata(vec![build(&other.phoenix_token_account, ctx.actor_pubkey("taker0")).into()], "payer");
    let err = r.expect_err("withdraw to another owner's token account must fail");
    assert_eq!(format!("{:?}", err.err), "InstructionError(0, Custom(269))");
    assert!(err.meta.logs.iter().any(|l| l.contains("AccountTokenOwnerMismatch")));
    let _ = a;
}
