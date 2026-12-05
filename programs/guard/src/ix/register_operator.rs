//! `register_operator` (operator): publish an operator's Flight builder and fee. The registration
//! is immutable: a customer who allowlists this key as an operator caller knows the price, and the
//! operator cannot raise it later (register a new key to change terms). Fee <= `MAX_OPERATOR_FEE_BPS`.
//! Accounts: [operator (s,w), operator_pda (w), system_program]

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, msg, seeds};

use crate::events::{self, OperatorRegistered, TAG_OPERATOR_REGISTERED};
use crate::seeds::OPERATOR;
use crate::state::{self, Operator};
use crate::util::*;

/// Upper bound on the fee an operator can register (1%), regardless of Flight's own cap.
pub const MAX_OPERATOR_FEE_BPS: u16 = 100;

#[derive(Debug, Clone, BorshSerialize, BorshDeserialize)]
pub struct Params {
    /// The operator's registered Flight builder authority.
    pub builder_code: [u8; 32],
    pub fee_bps: u16,
    pub name: [u8; 32],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let [operator, operator_pda, system_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let p: Params = super::parse(data)?;
    require_signer(operator)?;
    require_writable(operator)?;
    require_system_program(system_program)?;
    if p.fee_bps > MAX_OPERATOR_FEE_BPS {
        msg!("guard: operator fee above the allowed maximum");
        return Err(ProgramError::InvalidArgument);
    }
    let bump = [verify_pda(operator_pda, &[OPERATOR, operator.key()])?];
    let s = seeds!(OPERATOR, operator.key(), &bump);
    create_pda(operator, operator_pda, Operator::LEN, &[Signer::from(&s)])?;
    let op = Operator { authority: *operator.key(), builder_code: p.builder_code, fee_bps: p.fee_bps, name: p.name };
    {
        let mut d = operator_pda.try_borrow_mut_data()?;
        state::store(&op, &mut d)?;
    }
    let (now, _) = clock()?;
    events::emit(
        TAG_OPERATOR_REGISTERED,
        &OperatorRegistered { operator: *operator.key(), builder_code: p.builder_code, fee_bps: p.fee_bps, ts: now },
    );
    Ok(())
}
