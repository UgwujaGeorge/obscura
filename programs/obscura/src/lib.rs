use anchor_lang::prelude::*;
use arcium_anchor::prelude::*;
use arcium_client::idl::arcium::types::CallbackAccount;
use arcium_macros::arcium_program;
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{self, Mint, Token, TokenAccount, Transfer},
};

declare_id!("Br1qwDFsEVTwXeyyiQ92GXqCdPp6PShfZcZBYZuYqyoE");

pub const MAX_LENDERS: usize = 8;
pub const EMERGENCY_TIMEOUT_SECS: i64 = 86_400;
pub const MIN_BIDDING_WINDOW_SECS: i64 = 60;
pub const MAX_BIDDING_WINDOW_SECS: i64 = 7 * 86_400;
pub const MIN_TERM_DAYS: u16 = 1;
pub const MAX_TERM_DAYS: u16 = 365;
pub const BPS_DENOMINATOR: u64 = 10_000;
pub const DAYS_PER_YEAR: u64 = 365;

pub const LOAN_REQUEST_SEED: &[u8] = b"loan_request";
pub const LENDER_OFFER_SEED: &[u8] = b"lender_offer";
pub const COLLATERAL_ESCROW_SEED: &[u8] = b"collateral_escrow";
pub const PRINCIPAL_ESCROW_SEED: &[u8] = b"principal_escrow";

pub const COMP_DEF_OFFSET_FIND_LOWEST_RATE: u32 =
    comp_def_offset("find_lowest_rate");

#[arcium_program]
pub mod obscura {
    use super::*;

    pub fn create_loan_request(
        ctx: Context<CreateLoanRequest>,
        loan_id: u64,
        collateral_amount: u64,
        principal_amount: u64,
        term_days: u16,
        bidding_end_ts: i64,
        sentinel_rate_bps: [u8; 32],
        sentinel_active: [u8; 32],
        sentinel_pubkey: [u8; 32],
        sentinel_nonce: u128,
    ) -> Result<()> {
        require!(collateral_amount > 0, ObscuraError::InvalidCollateral);
        require!(principal_amount > 0, ObscuraError::InvalidPrincipal);
        require!(
            (MIN_TERM_DAYS..=MAX_TERM_DAYS).contains(&term_days),
            ObscuraError::InvalidTermDays
        );

        let now = Clock::get()?.unix_timestamp;
        require!(
            bidding_end_ts > now + MIN_BIDDING_WINDOW_SECS,
            ObscuraError::BiddingWindowTooShort
        );
        require!(
            bidding_end_ts < now + MAX_BIDDING_WINDOW_SECS,
            ObscuraError::BiddingWindowTooLong
        );

        let loan_request = &mut ctx.accounts.loan_request;
        loan_request.borrower = ctx.accounts.borrower.key();
        loan_request.loan_id = loan_id;
        loan_request.usdc_mint = ctx.accounts.usdc_mint.key();
        loan_request.wsol_mint = ctx.accounts.wsol_mint.key();
        loan_request.collateral_amount = collateral_amount;
        loan_request.principal_amount = principal_amount;
        loan_request.term_days = term_days;
        loan_request.bidding_end_ts = bidding_end_ts;
        loan_request.offer_count = 0;
        loan_request.state = LoanRequestState::Active;
        loan_request.selection_completed = false;
        loan_request.winner_index = 0xFF;
        loan_request.has_valid_lender = false;
        loan_request.winning_rate_bps = 0;
        loan_request.activation_ts = 0;
        loan_request.due_ts = 0;
        loan_request.interest_amount = 0;
        loan_request.total_repayment = 0;
        loan_request.sentinel_rate_bps = sentinel_rate_bps;
        loan_request.sentinel_active = sentinel_active;
        loan_request.sentinel_pubkey = sentinel_pubkey;
        loan_request.sentinel_nonce = sentinel_nonce;
        loan_request.bump = ctx.bumps.loan_request;
        loan_request.collateral_escrow_bump = ctx.bumps.collateral_escrow;
        loan_request.principal_escrow_bump = ctx.bumps.principal_escrow;

        let cpi_accounts = Transfer {
            from: ctx.accounts.borrower_wsol_ata.to_account_info(),
            to: ctx.accounts.collateral_escrow_ata.to_account_info(),
            authority: ctx.accounts.borrower.to_account_info(),
        };
        token::transfer(
            CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts),
            collateral_amount,
        )?;

        Ok(())
    }

    pub fn submit_rate_offer(
        ctx: Context<SubmitRateOffer>,
        encrypted_rate_bps: [u8; 32],
        encrypted_active: [u8; 32],
        encrypted_pubkey: [u8; 32],
        encrypted_nonce: u128,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &mut ctx.accounts.loan_request;

        require!(
            loan_request.state == LoanRequestState::Active,
            ObscuraError::LoanRequestNotActive
        );
        require!(now < loan_request.bidding_end_ts, ObscuraError::BiddingEnded);
        require!(
            loan_request.offer_count < MAX_LENDERS as u8,
            ObscuraError::MaxLendersReached
        );

        let lender_offer = &mut ctx.accounts.lender_offer;
        lender_offer.loan_request = loan_request.key();
        lender_offer.lender = ctx.accounts.lender.key();
        lender_offer.lender_index = loan_request.offer_count;
        lender_offer.principal_locked = loan_request.principal_amount;
        lender_offer.encrypted_rate_bps = encrypted_rate_bps;
        lender_offer.encrypted_active = encrypted_active;
        lender_offer.encrypted_pubkey = encrypted_pubkey;
        lender_offer.encrypted_nonce = encrypted_nonce;
        lender_offer.refunded = false;
        lender_offer.bump = ctx.bumps.lender_offer;

        let cpi_accounts = Transfer {
            from: ctx.accounts.lender_usdc_ata.to_account_info(),
            to: ctx.accounts.principal_escrow_ata.to_account_info(),
            authority: ctx.accounts.lender.to_account_info(),
        };
        token::transfer(
            CpiContext::new(ctx.accounts.token_program.to_account_info(), cpi_accounts),
            loan_request.principal_amount,
        )?;

        loan_request.offer_count += 1;

        Ok(())
    }

    pub fn init_find_lowest_rate_comp_def(
        ctx: Context<InitFindLowestRateCompDef>,
    ) -> Result<()> {
        init_comp_def(ctx.accounts, None, None)?;
        Ok(())
    }

    pub fn queue_find_lowest_rate<'info>(
        ctx: Context<'_, '_, 'info, 'info, QueueFindLowestRate<'info>>,
        computation_offset: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &ctx.accounts.loan_request;
        let loan_request_key = loan_request.key();
        let offer_count = loan_request.offer_count as usize;

        require!(
            now >= loan_request.bidding_end_ts,
            ObscuraError::BiddingStillOpen
        );
        require!(
            loan_request.state == LoanRequestState::Active
                || loan_request.state == LoanRequestState::BiddingClosed
                || loan_request.state == LoanRequestState::LenderSelectionPending,
            ObscuraError::InvalidLoanState
        );
        require!(offer_count > 0, ObscuraError::InvalidLoanState);
        require!(
            ctx.remaining_accounts.len() == offer_count,
            ObscuraError::InvalidLoanState
        );

        ctx.accounts.sign_pda_account.bump = ctx.bumps.sign_pda_account;

        let mut builder = ArgBuilder::new();
        let mut is_active = [0u8; MAX_LENDERS];

        for i in 0..MAX_LENDERS {
            if i < offer_count {
                let acc_info = &ctx.remaining_accounts[i];
                require_keys_eq!(
                    *acc_info.owner,
                    *ctx.program_id,
                    ObscuraError::LenderRecordMismatch
                );

                let record: Account<LenderOffer> = Account::try_from(acc_info)?;
                let (expected_pda, _) = Pubkey::find_program_address(
                    &[
                        LENDER_OFFER_SEED,
                        loan_request_key.as_ref(),
                        record.lender.as_ref(),
                    ],
                    ctx.program_id,
                );

                require_keys_eq!(
                    acc_info.key(),
                    expected_pda,
                    ObscuraError::LenderRecordMismatch
                );
                require_keys_eq!(
                    record.loan_request,
                    loan_request_key,
                    ObscuraError::LenderRecordMismatch
                );
                require!(
                    record.lender_index == i as u8,
                    ObscuraError::LenderRecordMismatch
                );

                builder = builder
                    .x25519_pubkey(record.encrypted_pubkey)
                    .plaintext_u128(record.encrypted_nonce)
                    .encrypted_u32(record.encrypted_rate_bps)
                    .encrypted_u8(record.encrypted_active);
                is_active[i] = 1;
            } else {
                builder = builder
                    .x25519_pubkey(loan_request.sentinel_pubkey)
                    .plaintext_u128(loan_request.sentinel_nonce)
                    .encrypted_u32(loan_request.sentinel_rate_bps)
                    .encrypted_u8(loan_request.sentinel_active);
            }
        }

        for active in is_active {
            builder = builder.plaintext_u8(active);
        }

        let args = builder.build();
        let callback_ix = FindLowestRateCallback::callback_ix(
            computation_offset,
            &ctx.accounts.mxe_account,
            &[CallbackAccount {
                pubkey: loan_request_key,
                is_writable: true,
            }],
        )?;

        queue_computation(
            ctx.accounts,
            computation_offset,
            args,
            vec![callback_ix],
            1,
            0,
        )?;

        ctx.accounts.loan_request.state = LoanRequestState::LenderSelectionPending;

        Ok(())
    }

    #[arcium_callback(encrypted_ix = "find_lowest_rate")]
    pub fn find_lowest_rate_callback(
        ctx: Context<FindLowestRateCallback>,
        output: SignedComputationOutputs<FindLowestRateOutput>,
    ) -> Result<()> {
        let (winner_index, winning_rate_bps, has_valid_lender) = match output.verify_output(
            &ctx.accounts.cluster_account,
            &ctx.accounts.computation_account,
        ) {
            Ok(FindLowestRateOutput {
                field_0:
                    FindLowestRateOutputStruct0 {
                        field_0,
                        field_1,
                        field_2,
                    },
            }) => (field_0, field_1, field_2),
            Err(e) => {
                msg!("find_lowest_rate verification failed: {}", e);
                return Err(ObscuraError::ComputationFailed.into());
            }
        };

        let loan_request = &mut ctx.accounts.loan_request;
        loan_request.winner_index = if has_valid_lender { winner_index } else { 0xFF };
        loan_request.winning_rate_bps = winning_rate_bps;
        loan_request.has_valid_lender = has_valid_lender;
        loan_request.selection_completed = true;

        if !has_valid_lender {
            loan_request.state = LoanRequestState::NoValidLender;
        }

        Ok(())
    }

    pub fn activate_loan(ctx: Context<ActivateLoan>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &mut ctx.accounts.loan_request;

        require!(
            loan_request.selection_completed && loan_request.has_valid_lender,
            ObscuraError::InvalidLoanState
        );
        require!(
            loan_request.state == LoanRequestState::LenderSelectionPending,
            ObscuraError::InvalidLoanState
        );
        require!(
            loan_request.winner_index < MAX_LENDERS as u8,
            ObscuraError::InvalidLoanState
        );

        let winner_offer = &mut ctx.accounts.winner_offer;
        require!(
            winner_offer.lender_index == loan_request.winner_index,
            ObscuraError::LenderRecordMismatch
        );
        require_keys_eq!(
            winner_offer.loan_request,
            loan_request.key(),
            ObscuraError::LenderRecordMismatch
        );
        require!(!winner_offer.refunded, ObscuraError::AlreadyRefunded);

        let interest = (loan_request.principal_amount as u128)
            .checked_mul(loan_request.winning_rate_bps as u128)
            .ok_or(ObscuraError::ArithmeticOverflow)?
            .checked_mul(loan_request.term_days as u128)
            .ok_or(ObscuraError::ArithmeticOverflow)?
            .checked_div(BPS_DENOMINATOR as u128)
            .ok_or(ObscuraError::ArithmeticOverflow)?
            .checked_div(DAYS_PER_YEAR as u128)
            .ok_or(ObscuraError::ArithmeticOverflow)? as u64;
        let total_repayment = loan_request
            .principal_amount
            .checked_add(interest)
            .ok_or(ObscuraError::ArithmeticOverflow)?;

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            PRINCIPAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.principal_escrow_bump],
        ];
        let cpi_accounts = Transfer {
            from: ctx.accounts.principal_escrow_ata.to_account_info(),
            to: ctx.accounts.borrower_usdc_ata.to_account_info(),
            authority: ctx.accounts.principal_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                &[signer_seeds],
            ),
            loan_request.principal_amount,
        )?;

        let duration_secs = i64::from(loan_request.term_days)
            .checked_mul(86_400)
            .ok_or(ObscuraError::ArithmeticOverflow)?;

        winner_offer.refunded = true;
        loan_request.activation_ts = now;
        loan_request.due_ts = now
            .checked_add(duration_secs)
            .ok_or(ObscuraError::ArithmeticOverflow)?;
        loan_request.interest_amount = interest;
        loan_request.total_repayment = total_repayment;
        loan_request.state = LoanRequestState::LoanActive;

        Ok(())
    }

    pub fn repay_loan(ctx: Context<RepayLoan>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &mut ctx.accounts.loan_request;

        require!(
            loan_request.state == LoanRequestState::LoanActive,
            ObscuraError::InvalidLoanState
        );
        require!(now <= loan_request.due_ts, ObscuraError::LoanPastDue);

        let repayment_accounts = Transfer {
            from: ctx.accounts.borrower_usdc_ata.to_account_info(),
            to: ctx.accounts.winner_lender_usdc_ata.to_account_info(),
            authority: ctx.accounts.borrower.to_account_info(),
        };
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                repayment_accounts,
            ),
            loan_request.total_repayment,
        )?;

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            COLLATERAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.collateral_escrow_bump],
        ];
        let collateral_accounts = Transfer {
            from: ctx.accounts.collateral_escrow_ata.to_account_info(),
            to: ctx.accounts.borrower_wsol_ata.to_account_info(),
            authority: ctx.accounts.collateral_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                collateral_accounts,
                &[signer_seeds],
            ),
            loan_request.collateral_amount,
        )?;

        loan_request.state = LoanRequestState::Repaid;

        Ok(())
    }

    pub fn claim_default_collateral(ctx: Context<ClaimDefaultCollateral>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &mut ctx.accounts.loan_request;

        require!(
            loan_request.state == LoanRequestState::LoanActive,
            ObscuraError::InvalidLoanState
        );
        require!(now > loan_request.due_ts, ObscuraError::LoanNotYetMatured);
        require!(
            ctx.accounts.winner_offer.lender_index == loan_request.winner_index,
            ObscuraError::LenderRecordMismatch
        );

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            COLLATERAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.collateral_escrow_bump],
        ];
        let collateral_accounts = Transfer {
            from: ctx.accounts.collateral_escrow_ata.to_account_info(),
            to: ctx.accounts.winner_lender_wsol_ata.to_account_info(),
            authority: ctx.accounts.collateral_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                collateral_accounts,
                &[signer_seeds],
            ),
            loan_request.collateral_amount,
        )?;

        loan_request.state = LoanRequestState::Defaulted;

        Ok(())
    }

    pub fn refund_losing_lender(ctx: Context<RefundLosingLender>) -> Result<()> {
        let loan_request = &ctx.accounts.loan_request;

        require!(
            matches!(
                loan_request.state,
                LoanRequestState::LoanActive
                    | LoanRequestState::Repaid
                    | LoanRequestState::Defaulted
                    | LoanRequestState::NoValidLender
                    | LoanRequestState::EmergencyClosed
            ),
            ObscuraError::InvalidLoanState
        );
        require_keys_eq!(
            ctx.accounts.loser_offer.loan_request,
            loan_request.key(),
            ObscuraError::LenderRecordMismatch
        );
        if loan_request.has_valid_lender {
            require!(
                ctx.accounts.loser_offer.lender_index != loan_request.winner_index,
                ObscuraError::WinnerCannotRefundAsLoser
            );
        }
        require!(!ctx.accounts.loser_offer.refunded, ObscuraError::AlreadyRefunded);

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            PRINCIPAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.principal_escrow_bump],
        ];
        let cpi_accounts = Transfer {
            from: ctx.accounts.principal_escrow_ata.to_account_info(),
            to: ctx.accounts.loser_lender_usdc_ata.to_account_info(),
            authority: ctx.accounts.principal_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                &[signer_seeds],
            ),
            ctx.accounts.loser_offer.principal_locked,
        )?;

        ctx.accounts.loser_offer.refunded = true;

        Ok(())
    }

    pub fn cancel_loan_request(ctx: Context<CancelLoanRequest>) -> Result<()> {
        let loan_request = &mut ctx.accounts.loan_request;

        require!(
            loan_request.state == LoanRequestState::Active,
            ObscuraError::InvalidLoanState
        );
        require!(
            loan_request.offer_count == 0,
            ObscuraError::CannotCancelAfterOffers
        );

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            COLLATERAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.collateral_escrow_bump],
        ];
        let cpi_accounts = Transfer {
            from: ctx.accounts.collateral_escrow_ata.to_account_info(),
            to: ctx.accounts.borrower_wsol_ata.to_account_info(),
            authority: ctx.accounts.collateral_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                &[signer_seeds],
            ),
            loan_request.collateral_amount,
        )?;

        loan_request.state = LoanRequestState::Cancelled;

        Ok(())
    }

    pub fn emergency_refund_lender(ctx: Context<EmergencyRefundLender>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &mut ctx.accounts.loan_request;
        let timeout_passed = now > loan_request
            .bidding_end_ts
            .saturating_add(EMERGENCY_TIMEOUT_SECS);

        let emergency_allowed =
            (loan_request.state == LoanRequestState::LenderSelectionPending && timeout_passed)
                || loan_request.state == LoanRequestState::NoValidLender
                || loan_request.state == LoanRequestState::EmergencyClosed
                || (timeout_passed
                    && !loan_request.selection_completed
                    && loan_request.state != LoanRequestState::Active);
        require!(
            emergency_allowed,
            ObscuraError::EmergencyConditionsNotMet
        );
        require_keys_eq!(
            ctx.accounts.lender_offer.loan_request,
            loan_request.key(),
            ObscuraError::LenderRecordMismatch
        );
        require!(!ctx.accounts.lender_offer.refunded, ObscuraError::AlreadyRefunded);

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            PRINCIPAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.principal_escrow_bump],
        ];
        let cpi_accounts = Transfer {
            from: ctx.accounts.principal_escrow_ata.to_account_info(),
            to: ctx.accounts.lender_usdc_ata.to_account_info(),
            authority: ctx.accounts.principal_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                &[signer_seeds],
            ),
            ctx.accounts.lender_offer.principal_locked,
        )?;

        ctx.accounts.lender_offer.refunded = true;
        if loan_request.state != LoanRequestState::EmergencyClosed {
            loan_request.state = LoanRequestState::EmergencyClosed;
        }

        Ok(())
    }

    pub fn emergency_reclaim_collateral(
        ctx: Context<EmergencyReclaimCollateral>,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let loan_request = &mut ctx.accounts.loan_request;
        let timeout_passed = now > loan_request
            .bidding_end_ts
            .saturating_add(EMERGENCY_TIMEOUT_SECS);

        let emergency_allowed =
            loan_request.state == LoanRequestState::NoValidLender
                || (loan_request.state == LoanRequestState::EmergencyClosed
                    && !loan_request.has_valid_lender)
                || (loan_request.state == LoanRequestState::LenderSelectionPending
                    && timeout_passed
                    && !loan_request.has_valid_lender);
        require!(
            emergency_allowed,
            ObscuraError::EmergencyConditionsNotMet
        );

        let loan_request_key = loan_request.key();
        let signer_seeds: &[&[u8]] = &[
            COLLATERAL_ESCROW_SEED,
            loan_request_key.as_ref(),
            &[loan_request.collateral_escrow_bump],
        ];
        let cpi_accounts = Transfer {
            from: ctx.accounts.collateral_escrow_ata.to_account_info(),
            to: ctx.accounts.borrower_wsol_ata.to_account_info(),
            authority: ctx.accounts.collateral_escrow.to_account_info(),
        };
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.to_account_info(),
                cpi_accounts,
                &[signer_seeds],
            ),
            loan_request.collateral_amount,
        )?;

        loan_request.state = LoanRequestState::EmergencyClosed;

        Ok(())
    }
}

#[derive(Accounts)]
#[instruction(loan_id: u64)]
pub struct CreateLoanRequest<'info> {
    #[account(mut)]
    pub borrower: Signer<'info>,

    pub usdc_mint: Account<'info, Mint>,

    #[account(
        address = anchor_spl::token::spl_token::native_mint::ID @ ObscuraError::WsolMintMismatch
    )]
    pub wsol_mint: Account<'info, Mint>,

    #[account(
        mut,
        token::mint = wsol_mint,
        token::authority = borrower,
    )]
    pub borrower_wsol_ata: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = borrower,
        space = 8 + LoanRequest::INIT_SPACE,
        seeds = [LOAN_REQUEST_SEED, borrower.key().as_ref(), &loan_id.to_le_bytes()],
        bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        init,
        payer = borrower,
        space = 0,
        seeds = [COLLATERAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the collateral escrow ATA.
    pub collateral_escrow: UncheckedAccount<'info>,

    #[account(
        init,
        payer = borrower,
        associated_token::mint = wsol_mint,
        associated_token::authority = collateral_escrow,
    )]
    pub collateral_escrow_ata: Account<'info, TokenAccount>,

    #[account(
        init,
        payer = borrower,
        space = 0,
        seeds = [PRINCIPAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the principal escrow ATA.
    pub principal_escrow: UncheckedAccount<'info>,

    #[account(
        init,
        payer = borrower,
        associated_token::mint = usdc_mint,
        associated_token::authority = principal_escrow,
    )]
    pub principal_escrow_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SubmitRateOffer<'info> {
    #[account(mut)]
    pub lender: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        init,
        payer = lender,
        space = 8 + LenderOffer::INIT_SPACE,
        seeds = [LENDER_OFFER_SEED, loan_request.key().as_ref(), lender.key().as_ref()],
        bump,
    )]
    pub lender_offer: Account<'info, LenderOffer>,

    #[account(address = loan_request.usdc_mint @ ObscuraError::UsdcMintMismatch)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = lender,
    )]
    pub lender_usdc_ata: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [PRINCIPAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.principal_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the principal escrow ATA.
    pub principal_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = principal_escrow,
    )]
    pub principal_escrow_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[init_computation_definition_accounts("find_lowest_rate", payer)]
#[derive(Accounts)]
pub struct InitFindLowestRateCompDef<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(mut, address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,

    #[account(mut)]
    /// CHECK: Created by Arcium init_comp_def. Validated by the Arcium program.
    pub comp_def_account: UncheckedAccount<'info>,

    #[account(mut, address = derive_mxe_lut_pda!(mxe_account.lut_offset_slot))]
    /// CHECK: PDA derived from the MXE account LUT slot and constrained by address.
    pub address_lookup_table: UncheckedAccount<'info>,

    #[account(address = LUT_PROGRAM_ID)]
    /// CHECK: Address is constrained to the canonical LUT program id.
    pub lut_program: UncheckedAccount<'info>,

    pub arcium_program: Program<'info, Arcium>,
    pub system_program: Program<'info, System>,
}

#[queue_computation_accounts("find_lowest_rate", payer)]
#[derive(Accounts)]
#[instruction(computation_offset: u64)]
pub struct QueueFindLowestRate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        init_if_needed,
        space = 9,
        payer = payer,
        seeds = [&SIGN_PDA_SEED],
        bump,
        address = derive_sign_pda!(),
    )]
    pub sign_pda_account: Account<'info, ArciumSignerAccount>,

    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,

    /// CHECK: PDA derived and validated by Arcium.
    #[account(mut, address = derive_mempool_pda!(mxe_account, ObscuraError::InvalidLoanState))]
    pub mempool_account: UncheckedAccount<'info>,

    /// CHECK: PDA derived and validated by Arcium.
    #[account(mut, address = derive_execpool_pda!(mxe_account, ObscuraError::InvalidLoanState))]
    pub executing_pool: UncheckedAccount<'info>,

    /// CHECK: PDA derived and validated by Arcium.
    #[account(mut, address = derive_comp_pda!(computation_offset, mxe_account, ObscuraError::InvalidLoanState))]
    pub computation_account: UncheckedAccount<'info>,

    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_FIND_LOWEST_RATE))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,

    #[account(mut, address = derive_cluster_pda!(mxe_account, ObscuraError::InvalidLoanState))]
    pub cluster_account: Box<Account<'info, Cluster>>,

    #[account(mut, address = ARCIUM_FEE_POOL_ACCOUNT_ADDRESS)]
    pub pool_account: Account<'info, FeePool>,

    #[account(mut, address = ARCIUM_CLOCK_ACCOUNT_ADDRESS)]
    pub clock_account: Account<'info, ClockAccount>,

    pub system_program: Program<'info, System>,
    pub arcium_program: Program<'info, Arcium>,
}

#[callback_accounts("find_lowest_rate")]
#[derive(Accounts)]
pub struct FindLowestRateCallback<'info> {
    pub arcium_program: Program<'info, Arcium>,

    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_FIND_LOWEST_RATE))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,

    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,

    /// CHECK: Validated by the Arcium program before callback dispatch.
    pub computation_account: UncheckedAccount<'info>,

    #[account(address = derive_cluster_pda!(mxe_account, ObscuraError::InvalidLoanState))]
    pub cluster_account: Box<Account<'info, Cluster>>,

    /// CHECK: Sysvar address constraint.
    #[account(address = ::anchor_lang::solana_program::sysvar::instructions::ID)]
    pub instructions_sysvar: AccountInfo<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,
}

#[derive(Accounts)]
pub struct ActivateLoan<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        mut,
        seeds = [LENDER_OFFER_SEED, loan_request.key().as_ref(), winner.key().as_ref()],
        bump = winner_offer.bump,
        constraint = winner_offer.loan_request == loan_request.key() @ ObscuraError::LenderRecordMismatch,
    )]
    pub winner_offer: Account<'info, LenderOffer>,

    #[account(address = winner_offer.lender @ ObscuraError::LenderRecordMismatch)]
    pub winner: SystemAccount<'info>,

    #[account(mut, address = loan_request.borrower @ ObscuraError::NotBorrower)]
    pub borrower: SystemAccount<'info>,

    #[account(address = loan_request.usdc_mint @ ObscuraError::UsdcMintMismatch)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [PRINCIPAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.principal_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the principal escrow ATA.
    pub principal_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = principal_escrow,
    )]
    pub principal_escrow_ata: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = usdc_mint,
        associated_token::authority = borrower,
    )]
    pub borrower_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RepayLoan<'info> {
    #[account(mut, address = loan_request.borrower @ ObscuraError::NotBorrower)]
    pub borrower: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Box<Account<'info, LoanRequest>>,

    #[account(
        seeds = [LENDER_OFFER_SEED, loan_request.key().as_ref(), winner_lender.key().as_ref()],
        bump = winner_offer.bump,
        constraint = winner_offer.lender_index == loan_request.winner_index @ ObscuraError::LenderRecordMismatch,
        constraint = winner_offer.loan_request == loan_request.key() @ ObscuraError::LenderRecordMismatch,
    )]
    pub winner_offer: Box<Account<'info, LenderOffer>>,

    #[account(address = winner_offer.lender @ ObscuraError::LenderRecordMismatch)]
    pub winner_lender: SystemAccount<'info>,

    #[account(address = loan_request.usdc_mint @ ObscuraError::UsdcMintMismatch)]
    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(address = loan_request.wsol_mint @ ObscuraError::WsolMintMismatch)]
    pub wsol_mint: Box<Account<'info, Mint>>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = borrower,
    )]
    pub borrower_usdc_ata: Box<Account<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = borrower,
        associated_token::mint = usdc_mint,
        associated_token::authority = winner_lender,
    )]
    pub winner_lender_usdc_ata: Box<Account<'info, TokenAccount>>,

    #[account(
        init_if_needed,
        payer = borrower,
        associated_token::mint = wsol_mint,
        associated_token::authority = borrower,
    )]
    pub borrower_wsol_ata: Box<Account<'info, TokenAccount>>,

    #[account(
        mut,
        seeds = [COLLATERAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.collateral_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the collateral escrow ATA.
    pub collateral_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = wsol_mint,
        token::authority = collateral_escrow,
    )]
    pub collateral_escrow_ata: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimDefaultCollateral<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        seeds = [LENDER_OFFER_SEED, loan_request.key().as_ref(), winner_lender.key().as_ref()],
        bump = winner_offer.bump,
        constraint = winner_offer.loan_request == loan_request.key() @ ObscuraError::LenderRecordMismatch,
    )]
    pub winner_offer: Account<'info, LenderOffer>,

    #[account(address = winner_offer.lender @ ObscuraError::NotWinnerForClaim)]
    pub winner_lender: SystemAccount<'info>,

    #[account(address = loan_request.wsol_mint @ ObscuraError::WsolMintMismatch)]
    pub wsol_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [COLLATERAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.collateral_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the collateral escrow ATA.
    pub collateral_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = wsol_mint,
        token::authority = collateral_escrow,
    )]
    pub collateral_escrow_ata: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = wsol_mint,
        associated_token::authority = winner_lender,
    )]
    pub winner_lender_wsol_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RefundLosingLender<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        mut,
        seeds = [LENDER_OFFER_SEED, loan_request.key().as_ref(), loser_lender.key().as_ref()],
        bump = loser_offer.bump,
        constraint = loser_offer.loan_request == loan_request.key() @ ObscuraError::LenderRecordMismatch,
    )]
    pub loser_offer: Account<'info, LenderOffer>,

    #[account(address = loser_offer.lender @ ObscuraError::LenderRecordMismatch)]
    pub loser_lender: SystemAccount<'info>,

    #[account(address = loan_request.usdc_mint @ ObscuraError::UsdcMintMismatch)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [PRINCIPAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.principal_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the principal escrow ATA.
    pub principal_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = principal_escrow,
    )]
    pub principal_escrow_ata: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = usdc_mint,
        associated_token::authority = loser_lender,
    )]
    pub loser_lender_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CancelLoanRequest<'info> {
    #[account(mut, address = loan_request.borrower @ ObscuraError::NotBorrower)]
    pub borrower: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(address = loan_request.wsol_mint @ ObscuraError::WsolMintMismatch)]
    pub wsol_mint: Account<'info, Mint>,

    #[account(
        init_if_needed,
        payer = borrower,
        associated_token::mint = wsol_mint,
        associated_token::authority = borrower,
    )]
    pub borrower_wsol_ata: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [COLLATERAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.collateral_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the collateral escrow ATA.
    pub collateral_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = wsol_mint,
        token::authority = collateral_escrow,
    )]
    pub collateral_escrow_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct EmergencyRefundLender<'info> {
    #[account(mut)]
    pub caller: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(
        mut,
        seeds = [LENDER_OFFER_SEED, loan_request.key().as_ref(), lender.key().as_ref()],
        bump = lender_offer.bump,
        constraint = lender_offer.loan_request == loan_request.key() @ ObscuraError::LenderRecordMismatch,
    )]
    pub lender_offer: Account<'info, LenderOffer>,

    #[account(address = lender_offer.lender @ ObscuraError::LenderRecordMismatch)]
    pub lender: SystemAccount<'info>,

    #[account(address = loan_request.usdc_mint @ ObscuraError::UsdcMintMismatch)]
    pub usdc_mint: Account<'info, Mint>,

    #[account(
        mut,
        seeds = [PRINCIPAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.principal_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the principal escrow ATA.
    pub principal_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = usdc_mint,
        token::authority = principal_escrow,
    )]
    pub principal_escrow_ata: Account<'info, TokenAccount>,

    #[account(
        init_if_needed,
        payer = caller,
        associated_token::mint = usdc_mint,
        associated_token::authority = lender,
    )]
    pub lender_usdc_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct EmergencyReclaimCollateral<'info> {
    #[account(mut, address = loan_request.borrower @ ObscuraError::NotBorrower)]
    pub borrower: Signer<'info>,

    #[account(
        mut,
        seeds = [LOAN_REQUEST_SEED, loan_request.borrower.as_ref(), &loan_request.loan_id.to_le_bytes()],
        bump = loan_request.bump,
    )]
    pub loan_request: Account<'info, LoanRequest>,

    #[account(address = loan_request.wsol_mint @ ObscuraError::WsolMintMismatch)]
    pub wsol_mint: Account<'info, Mint>,

    #[account(
        init_if_needed,
        payer = borrower,
        associated_token::mint = wsol_mint,
        associated_token::authority = borrower,
    )]
    pub borrower_wsol_ata: Account<'info, TokenAccount>,

    #[account(
        mut,
        seeds = [COLLATERAL_ESCROW_SEED, loan_request.key().as_ref()],
        bump = loan_request.collateral_escrow_bump,
    )]
    /// CHECK: No-data PDA used only as the authority for the collateral escrow ATA.
    pub collateral_escrow: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = wsol_mint,
        token::authority = collateral_escrow,
    )]
    pub collateral_escrow_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(
    AnchorSerialize,
    AnchorDeserialize,
    Clone,
    Copy,
    PartialEq,
    Eq,
    Debug,
    InitSpace
)]
pub enum LoanRequestState {
    Active,
    BiddingClosed,
    LenderSelectionPending,
    LoanActive,
    Repaid,
    Defaulted,
    NoValidLender,
    Cancelled,
    EmergencyClosed,
}

#[account]
#[derive(InitSpace)]
pub struct LoanRequest {
    /// Wallet that created this loan request (the borrower).
    pub borrower: Pubkey,
    /// User-provided unique ID per borrower. Combined with borrower forms the seed.
    pub loan_id: u64,
    /// The USDC mint (mock USDC on devnet, real USDC on mainnet).
    pub usdc_mint: Pubkey,
    /// The wSOL mint. Always So11111111111111111111111111111111111111112 in practice.
    pub wsol_mint: Pubkey,
    /// Borrower's locked collateral amount in raw wSOL units (9 decimals).
    pub collateral_amount: u64,
    /// The principal the borrower wants in raw USDC units (6 decimals).
    pub principal_amount: u64,
    /// Loan duration in days.
    pub term_days: u16,
    /// Lenders can no longer submit offers after this timestamp.
    pub bidding_end_ts: i64,
    /// Number of lender offers submitted so far.
    pub offer_count: u8,
    /// Current state.
    pub state: LoanRequestState,
    /// Whether find_lowest_rate has succeeded.
    pub selection_completed: bool,
    /// Winning lender index (0..=7) if has_valid_lender; else 0xFF.
    pub winner_index: u8,
    /// Whether find_lowest_rate returned a valid lender.
    pub has_valid_lender: bool,
    /// The winning rate in basis points (0..=10_000). 0 until callback.
    pub winning_rate_bps: u32,
    /// Loan activation timestamp (when activate_loan was called). 0 if not active.
    pub activation_ts: i64,
    /// Loan due timestamp (activation_ts + term_days * 86400). 0 if not active.
    pub due_ts: i64,
    /// Interest amount computed at activation, in raw USDC units.
    pub interest_amount: u64,
    /// Total repayment owed (principal + interest), in raw USDC units.
    pub total_repayment: u64,
    /// Inactive sentinel ciphertext for RateOffer.rate_bps used to pad MPC inputs.
    pub sentinel_rate_bps: [u8; 32],
    /// Inactive sentinel ciphertext for RateOffer.active used to pad MPC inputs.
    pub sentinel_active: [u8; 32],
    /// X25519 public key used to encrypt the sentinel offer.
    pub sentinel_pubkey: [u8; 32],
    /// Nonce used to encrypt the sentinel offer.
    pub sentinel_nonce: u128,
    /// PDA bump.
    pub bump: u8,
    /// Bump for the wSOL collateral escrow PDA's ATA-owning seed.
    pub collateral_escrow_bump: u8,
    /// Bump for the USDC principal escrow PDA's ATA-owning seed.
    pub principal_escrow_bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct LenderOffer {
    /// The loan request this offer is for.
    pub loan_request: Pubkey,
    /// The lender's wallet pubkey.
    pub lender: Pubkey,
    /// 0..=7 — the lender's slot in the fixed-size array.
    pub lender_index: u8,
    /// USDC amount the lender locked (always equals the loan request's principal_amount).
    pub principal_locked: u64,
    /// Encrypted ciphertext for RateOffer.rate_bps (u32).
    pub encrypted_rate_bps: [u8; 32],
    /// Encrypted ciphertext for RateOffer.active (u8 — 1 for real, 0 for sentinel).
    pub encrypted_active: [u8; 32],
    /// Lender's x25519 public key used for this offer encryption.
    pub encrypted_pubkey: [u8; 32],
    /// Nonce used for the Rescue cipher.
    pub encrypted_nonce: u128,
    /// True after this lender's locked USDC has been refunded
    /// (whether by activation-as-winner-disbursement or refund_losing_lender).
    pub refunded: bool,
    pub bump: u8,
}

#[error_code]
pub enum ObscuraError {
    #[msg("Loan request is not in active state")]
    LoanRequestNotActive,
    #[msg("Bidding window has not started")]
    BiddingNotStarted,
    #[msg("Bidding window has ended")]
    BiddingEnded,
    #[msg("Bidding window is still open")]
    BiddingStillOpen,
    #[msg("Bidding window must be at least MIN_BIDDING_WINDOW_SECS in the future")]
    BiddingWindowTooShort,
    #[msg("Bidding window must be at most MAX_BIDDING_WINDOW_SECS in the future")]
    BiddingWindowTooLong,
    #[msg("Maximum lender count reached")]
    MaxLendersReached,
    #[msg("Invalid principal amount")]
    InvalidPrincipal,
    #[msg("Invalid collateral amount")]
    InvalidCollateral,
    #[msg("Invalid term days (must be in [MIN_TERM_DAYS, MAX_TERM_DAYS])")]
    InvalidTermDays,
    #[msg("Selection has not been completed")]
    SelectionNotCompleted,
    #[msg("Selection has already been completed")]
    SelectionAlreadyCompleted,
    #[msg("Cannot cancel: offers have already been submitted")]
    CannotCancelAfterOffers,
    #[msg("Emergency conditions are not met")]
    EmergencyConditionsNotMet,
    #[msg("Computation failed")]
    ComputationFailed,
    #[msg("Invalid loan state for this operation")]
    InvalidLoanState,
    #[msg("Lender record mismatch")]
    LenderRecordMismatch,
    #[msg("Caller is not the winning lender")]
    NotWinningLender,
    #[msg("Caller is the winning lender; use refund flow appropriate to winner state")]
    WinnerCannotRefundAsLoser,
    #[msg("Lender has already been refunded")]
    AlreadyRefunded,
    #[msg("USDC mint does not match expected mint")]
    UsdcMintMismatch,
    #[msg("wSOL mint does not match expected mint")]
    WsolMintMismatch,
    #[msg("Loan has not yet matured (not past due_ts)")]
    LoanNotYetMatured,
    #[msg("Loan is past due_ts — repayment window has closed")]
    LoanPastDue,
    #[msg("Arithmetic overflow in interest computation")]
    ArithmeticOverflow,
    #[msg("Caller is not the borrower")]
    NotBorrower,
    #[msg("Caller is not the winning lender")]
    NotWinnerForClaim,
}

#[error_code]
pub enum ErrorCode {
    #[msg("Cluster not set on MXE account")]
    ClusterNotSet,
}
