export const DEFAULT_COMMISSION_PERCENTAGE = 10;
export const DEFAULT_MAX_COMMISSION_PERCENTAGE = 50;

export interface MarketplaceSplitResult {
  grossAmountPaise: number;
  commissionPercentage: number;
  commissionBps: number;
  platformCommissionPaise: number;
  ownerSharePaise: number;
  customerConvenienceFeePaise: number;
  grossAmountInr: number;
  platformCommissionInr: number;
  ownerShareInr: number;
}

/**
 * Converts INR decimal amount to exact integer paise.
 */
export function inrToPaise(amountInr: number): number {
  const num = Number(amountInr);
  if (!Number.isFinite(num) || num < 0) {
    throw new Error(`Invalid INR amount: ${amountInr}`);
  }
  return Math.round(num * 100);
}

/**
 * Converts integer paise to INR with 2-decimal precision for display or numeric DB columns.
 */
export function paiseToInr(paise: number): number {
  if (!Number.isFinite(paise)) return 0;
  return Math.round(paise) / 100;
}

/**
 * Computes exact integer-paise marketplace split.
 * Customer pays 100% of grossAmountPaise (convenience fee = ₹0).
 * Uses basis points (1% = 100 bps, 0.01% = 1 bps) and deterministic rounding so:
 *   grossAmountPaise === platformCommissionPaise + ownerSharePaise
 */
export function calculateMarketplaceSplitPaise(
  grossAmountPaise: number,
  commissionPercentage: number
): MarketplaceSplitResult {
  if (!Number.isInteger(grossAmountPaise) || grossAmountPaise < 0) {
    throw new Error(`grossAmountPaise must be a non-negative integer. Received: ${grossAmountPaise}`);
  }
  if (
    typeof commissionPercentage !== 'number' ||
    !Number.isFinite(commissionPercentage) ||
    commissionPercentage < 0 ||
    commissionPercentage > 100
  ) {
    throw new Error(
      `commissionPercentage must be a finite number between 0 and 100. Received: ${commissionPercentage}`
    );
  }

  const commissionBps = Math.round(commissionPercentage * 100);
  const platformCommissionPaise = Math.round((grossAmountPaise * commissionBps) / 10000);
  const ownerSharePaise = grossAmountPaise - platformCommissionPaise;

  if (platformCommissionPaise + ownerSharePaise !== grossAmountPaise) {
    throw new Error('Commission split invariant violation.');
  }

  return {
    grossAmountPaise,
    commissionPercentage: Math.round(commissionPercentage * 100) / 100,
    commissionBps,
    platformCommissionPaise,
    ownerSharePaise,
    customerConvenienceFeePaise: 0,
    grossAmountInr: paiseToInr(grossAmountPaise),
    platformCommissionInr: paiseToInr(platformCommissionPaise),
    ownerShareInr: paiseToInr(ownerSharePaise),
  };
}
