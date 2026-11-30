import type { CartLine, HttpError, ValidationCode } from '../models/types.ts'

export class ValidationError extends Error {
    readonly code: ValidationCode

    constructor(code: ValidationCode, message: string) {
        super(message)
        this.name = 'ValidationError'
        this.code = code
    }
}

export interface CheckoutInput {
    userId: string
    items: CartLine[]
    couponCode: string | null
}

export interface RefundInput {
    orderId: string
    items: CartLine[]
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new ValidationError('ERR_INVALID_ARGUMENT', `${label} 必须是对象`)
    }
    return value as Record<string, unknown>
}

function parseLines(value: unknown): CartLine[] {
    if (!Array.isArray(value) || value.length === 0) {
        throw new ValidationError('ERR_INVALID_ARGUMENT', 'items 必须是非空数组')
    }
    return value.map((raw, index) => {
        const line = asRecord(raw, `items[${index}]`)
        if (typeof line.sku !== 'string' || line.sku.length === 0) {
            throw new ValidationError('ERR_INVALID_ARGUMENT', `items[${index}].sku 不合法`)
        }
        if (typeof line.quantity !== 'number' || !Number.isInteger(line.quantity) || line.quantity <= 0) {
            throw new ValidationError('ERR_INVALID_ARGUMENT', `items[${index}].quantity 必须是正整数`)
        }
        return { sku: line.sku, quantity: line.quantity }
    })
}

export function validateCheckout(body: unknown): CheckoutInput {
    const record = asRecord(body, 'body')
    if (typeof record.userId !== 'string' || record.userId.length === 0) {
        throw new ValidationError('ERR_INVALID_ARGUMENT', 'userId 不能为空')
    }
    const couponCode = record.couponCode
    if (couponCode !== undefined && couponCode !== null && typeof couponCode !== 'string') {
        throw new ValidationError('ERR_INVALID_ARGUMENT', 'couponCode 必须是字符串')
    }
    return { userId: record.userId, items: parseLines(record.items), couponCode: couponCode ?? null }
}

export function validateRefund(body: unknown): RefundInput {
    const record = asRecord(body, 'body')
    if (typeof record.orderId !== 'string' || record.orderId.length === 0) {
        throw new ValidationError('ERR_INVALID_ARGUMENT', 'orderId 不能为空')
    }
    return { orderId: record.orderId, items: parseLines(record.items) }
}

export function toHttpError(error: unknown): HttpError {
    if (error instanceof ValidationError) {
        return { status: 400, code: error.code, message: error.message }
    }
    return { status: 500, code: 'ERR_INTERNAL', message: '服务内部错误' }
}
