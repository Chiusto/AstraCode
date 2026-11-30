import assert from 'node:assert/strict'
import test from 'node:test'
import { buildWorkflowState, createSettlementState, grossFor, maskIdentity } from '../../../src/workflows/contracts.ts'
import { runRefundStages, shareTotal, restoreProrated, computeStageOneRefund } from '../../../src/workflows/refund-stages.ts'
import { catalogWeights, reconcileLedger } from '../../../src/workflows/paid-ledger.ts'
import { advanceFulfillment, legacyOrderWire, toFulfillmentWire } from '../../../src/workflows/fulfillment.ts'

function sample() {
    return createSettlementState({
        lines: [
            { sku: 'SKU-A', quantity: 2, unitPriceCents: 3000, lineTotalCents: 6000 },
            { sku: 'SKU-B', quantity: 1, unitPriceCents: 2000, lineTotalCents: 2000 },
        ],
        discountCents: 501,
    })
}

test('结算状态的分行实付之和等于小计减折扣', () => {
    const state = sample()
    assert.equal(state.subtotalCents, 8000)
    assert.equal(state.paidCents, 7499)
    assert.equal(state.paidByLine.reduce((sum, value) => sum + value, 0), state.paidCents)
    assert.equal(grossFor(state, 'SKU-A', 1), 3000)
})

test('跨服务构造的结算单保留商品目录与折扣信息', () => {
    const state = buildWorkflowState({ lines: [{ sku: 'SKU-MUG', quantity: 3 }], couponCode: 'MINUS500' })
    assert.equal(state.lines[0]?.sku, 'SKU-MUG')
    assert.equal(state.discountCents, 500)
    assert.equal(state.paidCents, state.subtotalCents - state.discountCents)
    assert.deepEqual(catalogWeights(['SKU-MUG', 'SKU-BOX']), [2500, 800])
})

test('三阶段流程与台账、履约入口均可运行且保持金额守恒', () => {
    const state = sample()
    const settled = runRefundStages(state, { sku: 'SKU-A', quantity: 1 })
    assert.equal(settled.orderId, state.orderId)
    assert.equal(typeof settled.paidCents, 'number')
    const stageOne = computeStageOneRefund(state, { sku: 'SKU-A', quantity: 1 })
    assert.equal(shareTotal(restoreProrated(state, stageOne)), stageOne.refundCents)
    const ledger = reconcileLedger(100, 80, [1, 1, 1])
    assert.equal(ledger.paidShares.length, 3)
    assert.equal(ledger.perLineGap.length, 3)
    const wire = toFulfillmentWire(advanceFulfillment(state, 'ship'))
    assert.equal(wire.order_id, state.orderId)
    assert.equal(legacyOrderWire(state)['id'], state.orderId)
    assert.equal(maskIdentity('u_88421'), 'u***1')
})
