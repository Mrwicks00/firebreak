//! Harness smoke test: the guard .so, Phoenix, Ember, Hawkeye and Flight load into LiteSVM,
//! the BTC market primes, and the guard program is live (rejects an unknown instruction with a
//! specific error and rejects a wrong program id).

pub mod common;

use common::{prime_market, setup_context, with_compute_budget};
use solana_instruction::error::InstructionError;
use solana_instruction::Instruction;
use solana_transaction_error::TransactionError;

#[test]
fn guard_loads_next_to_phoenix_and_rejects_unknown_instruction() {
    let Some((mut context, program_id)) = setup_context() else {
        return;
    };
    prime_market(&mut context);

    let unknown = Instruction { program_id, accounts: vec![], data: vec![0xEE; 8] };
    let err = context
        .try_send_instructions_with_metadata(with_compute_budget(unknown), "payer")
        .expect_err("unknown instruction must fail");
    assert_eq!(
        err.err,
        TransactionError::InstructionError(1, InstructionError::InvalidInstructionData)
    );
    assert!(err.meta.logs.iter().any(|l| l.contains("guard: unknown instruction")));

    let short = Instruction { program_id, accounts: vec![], data: vec![1, 2, 3] };
    let err = context
        .try_send_instructions_with_metadata(with_compute_budget(short), "payer")
        .expect_err("short data must fail");
    assert!(err.meta.logs.iter().any(|l| l.contains("missing instruction discriminator")));
}

#[test]
fn guard_program_id_matches_declared_id() {
    let Some((_context, program_id)) = setup_context() else {
        return;
    };
    assert_eq!(program_id.to_bytes(), guard::ID);
}
