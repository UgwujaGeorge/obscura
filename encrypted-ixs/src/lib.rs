use arcis::*;

#[encrypted]
mod circuits {
    use arcis::*;

    /// Maximum reasonable rate in basis points (100% APR).
    /// Encrypted offers are clamped to this value to defend against malicious
    /// clients that encrypt rate = u32::MAX to manipulate the comparison.
    const MAX_RATE_BPS: u32 = 10_000;

    /// One lender's offer: rate in basis points, active flag (u8: 1 or 0).
    /// We use u8 for `active` instead of bool because some ArgBuilder versions
    /// expose only `encrypted_u8`/`plaintext_u8`. See Section 13.
    #[derive(Copy, Clone)]
    pub struct RateOffer {
        pub rate_bps: u32,
        pub active: u8,
    }

    /// Sealed-rate reverse auction: find the LOWEST valid rate offer.
    ///
    /// For each slot i in 0..8:
    ///   - Compute effective_rate[i] = min(offers[i].rate_bps, MAX_RATE_BPS).
    ///     This caps absurd rates so a malicious client can't disrupt the comparison.
    ///   - A slot is valid if is_active[i] AND offers[i].active == 1.
    ///
    /// Find the LOWEST effective_rate across valid slots.
    /// Tie-breaking: lowest index wins.
    ///
    /// Returns (winner_index: u8, winning_rate_bps: u32, has_valid_lender: bool).
    /// In this first-price reverse auction, winning_rate_bps is the WINNER's own
    /// rate (NOT the second-lowest).
    #[instruction]
    pub fn find_lowest_rate(
        offers: [Enc<Shared, RateOffer>; 8],
        is_active: [u8; 8],
    ) -> (u8, u32, bool) {
        let mut best_index: u8 = 0;
        let mut best_rate: u32 = MAX_RATE_BPS;
        let mut found: bool = false;

        for i in 0..8 {
            let entry = offers[i].to_arcis();

            let rate = entry.rate_bps;
            let rate_le_cap = rate <= MAX_RATE_BPS;
            let effective_rate: u32 = if rate_le_cap { rate } else { MAX_RATE_BPS };

            let enc_active_is_one = entry.active == 1;
            let public_active_is_one = is_active[i] == 1;
            let valid: bool = public_active_is_one && enc_active_is_one;

            let beats_current: bool = effective_rate < best_rate;
            let new_winner: bool = valid && (beats_current || !found);

            best_index = if new_winner { i as u8 } else { best_index };
            best_rate = if new_winner { effective_rate } else { best_rate };
            found = new_winner || found;
        }

        (best_index.reveal(), best_rate.reveal(), found.reveal())
    }
}
