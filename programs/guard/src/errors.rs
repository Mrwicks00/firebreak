//! Error codes, exactly as in docs/03 "Errors". 6000+ guard, 7000+ copy, 8000+ escape hatch.
//! Changing a number here is a spec change: update docs/03 and the tests together.

use pinocchio::program_error::ProgramError;

#[repr(u32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuardError {
    OverSizeCap = 6001,
    CallerNotAllowed = 6002,
    Paused = 6003,
    MarketNotAllowed = 6004,
    OverNotional = 6005,
    OutsidePriceBand = 6006,
    OverLeverage = 6007,
    LossBudgetHit = 6008,
    WeekendRiskBlocked = 6009,
    CoolOffActive = 6010,
    LoosenNotReady = 6011,
    BadGuardPda = 6012,
    MarkPriceStale = 6013,
    LoosenDelayTooShort = 6014,
    CoolOffNotWarranted = 6015,
    PythDrift = 6016,
    PythUnavailable = 6017,
    EventRiskOff = 6018,
    NotIsolatedChild = 6019,
    ChildMismatch = 6020,
    CopyMaxLossHit = 7001,
    CopyLinkInactive = 7002,
    CopyBuilderMissing = 7003,
    TopUpNotReady = 7004,
    EscapeNotAuthorized = 8001,
    WrongDestination = 8002,
    HomeChangeNotReady = 8003,
    EscapeDelayTooShort = 8004,
}

impl GuardError {
    pub const ALL: [GuardError; 28] = [
        Self::OverSizeCap,
        Self::CallerNotAllowed,
        Self::Paused,
        Self::MarketNotAllowed,
        Self::OverNotional,
        Self::OutsidePriceBand,
        Self::OverLeverage,
        Self::LossBudgetHit,
        Self::WeekendRiskBlocked,
        Self::CoolOffActive,
        Self::LoosenNotReady,
        Self::BadGuardPda,
        Self::MarkPriceStale,
        Self::LoosenDelayTooShort,
        Self::CoolOffNotWarranted,
        Self::PythDrift,
        Self::PythUnavailable,
        Self::EventRiskOff,
        Self::NotIsolatedChild,
        Self::ChildMismatch,
        Self::CopyMaxLossHit,
        Self::CopyLinkInactive,
        Self::CopyBuilderMissing,
        Self::TopUpNotReady,
        Self::EscapeNotAuthorized,
        Self::WrongDestination,
        Self::HomeChangeNotReady,
        Self::EscapeDelayTooShort,
    ];

    pub const fn code(self) -> u32 {
        self as u32
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::OverSizeCap => "OverSizeCap",
            Self::CallerNotAllowed => "CallerNotAllowed",
            Self::Paused => "Paused",
            Self::MarketNotAllowed => "MarketNotAllowed",
            Self::OverNotional => "OverNotional",
            Self::OutsidePriceBand => "OutsidePriceBand",
            Self::OverLeverage => "OverLeverage",
            Self::LossBudgetHit => "LossBudgetHit",
            Self::WeekendRiskBlocked => "WeekendRiskBlocked",
            Self::CoolOffActive => "CoolOffActive",
            Self::LoosenNotReady => "LoosenNotReady",
            Self::BadGuardPda => "BadGuardPda",
            Self::MarkPriceStale => "MarkPriceStale",
            Self::LoosenDelayTooShort => "LoosenDelayTooShort",
            Self::CoolOffNotWarranted => "CoolOffNotWarranted",
            Self::PythDrift => "PythDrift",
            Self::PythUnavailable => "PythUnavailable",
            Self::EventRiskOff => "EventRiskOff",
            Self::NotIsolatedChild => "NotIsolatedChild",
            Self::ChildMismatch => "ChildMismatch",
            Self::CopyMaxLossHit => "CopyMaxLossHit",
            Self::CopyLinkInactive => "CopyLinkInactive",
            Self::CopyBuilderMissing => "CopyBuilderMissing",
            Self::TopUpNotReady => "TopUpNotReady",
            Self::EscapeNotAuthorized => "EscapeNotAuthorized",
            Self::WrongDestination => "WrongDestination",
            Self::HomeChangeNotReady => "HomeChangeNotReady",
            Self::EscapeDelayTooShort => "EscapeDelayTooShort",
        }
    }
}

impl From<GuardError> for ProgramError {
    fn from(e: GuardError) -> Self {
        ProgramError::Custom(e.code())
    }
}
