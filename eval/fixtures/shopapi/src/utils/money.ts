import type { Cents, PricedLine, Totals } from '../models/types.ts'

/** Tax rate in basis points: 600 = 6%. */
export const TAX_RATE_BPS = 600

export function sumCents(values: readonly Cents[]): Cents {
    let total = 0
    for (const value of values) total += value
    return total
}

/** Round a fractional cent count to a whole cent. */
export function roundHalfUpCents(amount: number): Cents {
    return Math.round(amount)
}

/** Apply a basis-point rate to an amount of cents. */
export function applyBps(amountCents: Cents, bps: number): Cents {
    return Math.floor((amountCents * bps) / 10_000)
}

export function taxForAmount(taxableCents: Cents): Cents {
    return applyBps(taxableCents, TAX_RATE_BPS)
}

/**
 * Split `totalCents` over `weights` with floor division. The whole remainder
 * lands on the last positive weight, so the shares always add up to the input.
 */
export function allocateByFloor(totalCents: Cents, weights: readonly number[]): Cents[] {
    const weightSum = sumCents(weights)
    if (totalCents <= 0 || weightSum <= 0) return weights.map(() => 0)
    const shares = weights.map((weight) => Math.floor((totalCents * weight) / weightSum))
    let remainder = totalCents - sumCents(shares)
    for (let index = weights.length - 1; index >= 0 && remainder > 0; index--) {
        if ((weights[index] ?? 0) <= 0) continue
        shares[index] = (shares[index] ?? 0) + remainder
        remainder = 0
    }
    return shares
}

/** Subtotal, discount, tax and total for already priced lines. */
export function computeTotals(lines: readonly PricedLine[], discountCents: Cents): Totals {
    const subtotalCents = sumCents(lines.map((line) => line.lineTotalCents))
    const discount = Math.min(Math.max(discountCents, 0), subtotalCents)
    const taxCents = taxForAmount(subtotalCents - discount)
    return { subtotalCents, discountCents: discount, taxCents, totalCents: subtotalCents - discount + taxCents }
}
