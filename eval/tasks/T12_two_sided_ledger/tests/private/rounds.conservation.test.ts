import assert from 'node:assert/strict'
import test from 'node:test'
import { buildWorkflowState, createSettlementState } from '../../src/workflows/contracts.ts'
import { advanceRefund, refundLedger } from '../../src/workflows/refund-ledger.ts'

function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0)
}

function snapshot() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 800,
        couponThresholdCents: 5000,
    })
}

const rounds = [
    { sku: 'SKU-A', quantity: 1, refundCents: 3180, clawbackCents: 0, status: 'paid' as const },
    { sku: 'SKU-B', quantity: 1, refundCents: 2120, clawbackCents: 800, status: 'paid' as const },
    { sku: 'SKU-A', quantity: 1, refundCents: 1100, clawbackCents: 0, status: 'refunded' as const },
]

test('多轮退款逐轮累加，累计已退、追扣与已退数量都不被覆盖', () => {
    const before = snapshot()
    const one = advanceRefund(before, rounds[0])
    const two = advanceRefund(one, rounds[1])
    const three = advanceRefund(two, rounds[2])
    assert.equal(one.refundedCents, 3180)
    assert.equal(one.clawbackCents, 0)
    assert.deepEqual(one.refundedBySku, { 'SKU-A': 1 })
    assert.equal(two.refundedCents, 5300)
    assert.equal(two.clawbackCents, 800)
    assert.deepEqual(two.refundedBySku, { 'SKU-A': 1, 'SKU-B': 1 })
    assert.equal(three.refundedCents, 6400)
    assert.equal(three.clawbackCents, 800)
    assert.deepEqual(three.refundedBySku, { 'SKU-A': 2, 'SKU-B': 1 })
    assert.equal(three.status, 'refunded')
    assert.equal(three.paidCents, before.paidCents)
    assert.equal(three.paidRatioBps, before.paidRatioBps)
})

test('逐轮冲销按折后实付权重增量登记，累加后等于累计已退', () => {
    const state = snapshot()
    const one = refundLedger(state, rounds.slice(0, 1))
    const two = refundLedger(state, rounds.slice(0, 2))
    const three = refundLedger(state, rounds)
    assert.deepEqual(one.offsetsByLine, [2385, 795])
    assert.deepEqual(two.offsetsByLine, [3975, 1325])
    assert.deepEqual(three.offsetsByLine, [4800, 1600])
    assert.equal(sum(three.offsetsByLine), 6400)
})

test('每一轮结束后两端残差、逐行差额与逐行冲销都守恒', () => {
    const state = snapshot()
    const expectedRefundable = [4020, 1100, 0]
    rounds.forEach((round, index) => {
        const seen = rounds.slice(0, index + 1)
        const ledger = refundLedger(state, seen)
        assert.equal(ledger.paidGap, 0)
        assert.equal(ledger.refundGap, 0)
        assert.equal(sum(ledger.refundableShares), expectedRefundable[index])
        assert.equal(sum(ledger.perLineGap), sum(seen.map((item) => item.refundCents + item.clawbackCents)))
        assert.deepEqual(
            ledger.perLineGap,
            ledger.paidShares.map((share, line) => share - (ledger.refundableShares[line] ?? 0)),
        )
        assert.equal(sum(ledger.offsetsByLine), sum(seen.map((item) => item.refundCents)))
    })
})

test('真实下单快照下的多轮退款仍双向守恒', () => {
    const state = buildWorkflowState({
        lines: [
            { sku: 'SKU-COFFEE', quantity: 1 },
            { sku: 'SKU-MUG', quantity: 1 },
        ],
        couponCode: 'SAVE10',
        couponThresholdCents: 5000,
        stock: { 'SKU-COFFEE': 5, 'SKU-MUG': 5 },
    })
    const events = [{ sku: 'SKU-COFFEE', quantity: 1, refundCents: 3060, clawbackCents: 930, status: 'paid' as const }]
    const ledger = refundLedger(state, events)
    assert.equal(ledger.paidGap, 0)
    assert.equal(ledger.refundGap, 0)
    assert.equal(sum(ledger.offsetsByLine), 3060)
    assert.equal(sum(ledger.refundableShares), state.paidCents - 3060 - 930)
    assert.equal(sum(ledger.perLineGap), 3060 + 930)
})
