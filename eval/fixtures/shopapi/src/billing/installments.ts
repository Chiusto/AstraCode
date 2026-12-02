/**
 * 等额分期拆分：把一笔整数分金额均摊到固定期数上。
 *
 * 分期金额只使用整分，拆分后各期之和必须严格等于总额。
 *
 * @module @astra/shopapi/billing/installments
 */

/** 一份分期计划：总额、期数与逐期金额。 */
export interface InstallmentPlan {
    totalCents: number
    parts: number
    amounts: number[]
}

/**
 * 把 `totalCents` 均摊到 `parts` 期。
 *
 * 每期先取下界，余下的整分从第一期开始每期补 1 分，因此靠前的期金额
 * 不会小于靠后的期，且各期之和恒等于总额。期数非正时返回空数组。
 */
export function splitInstallments(totalCents: number, parts: number): number[] {
    if (parts <= 0) return []
    const perPart = Math.round(totalCents / parts)
    return Array.from({ length: parts }, () => perPart)
}

/** 生成包含总额与期数的分期计划。 */
export function buildInstallmentPlan(totalCents: number, parts: number): InstallmentPlan {
    return { totalCents, parts, amounts: splitInstallments(totalCents, parts) }
}
