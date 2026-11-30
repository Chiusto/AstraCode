import assert from 'node:assert/strict'
import test from 'node:test'
import { toHttpError, validateCheckout, validateRefund, ValidationError } from '../../../src/middleware/validator.ts'

test('validateCheckout 归一化合法请求', () => {
    assert.deepEqual(validateCheckout({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 2 }] }), {
        userId: 'u1',
        items: [{ sku: 'SKU-MUG', quantity: 2 }],
        couponCode: null,
    })
})

test('validateCheckout 拒绝空 items', () => {
    assert.throws(
        () => validateCheckout({ userId: 'u1', items: [] }),
        (error: unknown) => error instanceof ValidationError && error.code === 'ERR_INVALID_ARGUMENT',
    )
})

test('validateCheckout 拒绝非正整数数量', () => {
    assert.throws(
        () => validateCheckout({ userId: 'u1', items: [{ sku: 'SKU-MUG', quantity: 0 }] }),
        /quantity 必须是正整数/,
    )
})

test('validateRefund 要求 orderId 与 items', () => {
    assert.deepEqual(validateRefund({ orderId: 'ord_1', items: [{ sku: 'SKU-MUG', quantity: 1 }] }), {
        orderId: 'ord_1',
        items: [{ sku: 'SKU-MUG', quantity: 1 }],
    })
})

test('toHttpError 将参数错误映射为 400', () => {
    assert.deepEqual(toHttpError(new ValidationError('ERR_INVALID_ARGUMENT', 'bad request')), {
        status: 400,
        code: 'ERR_INVALID_ARGUMENT',
        message: 'bad request',
    })
})

test('toHttpError 将未知异常映射为 500', () => {
    assert.equal(toHttpError(new Error('boom')).status, 500)
})
