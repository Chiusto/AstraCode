import type { Inventory, Reservation } from '../models/types.ts'

export class OutOfStockError extends Error {
    readonly sku: string

    constructor(sku: string, requested: number, available: number) {
        super(`库存不足：${sku} 需要 ${requested}，当前可用 ${available}`)
        this.name = 'OutOfStockError'
        this.sku = sku
    }
}

function cloneReservation(reservation: Reservation): Reservation {
    return { ...reservation, lines: reservation.lines.map((line) => ({ ...line })) }
}

/** In-memory stock with reservations that later commit or release. */
export function createInventory(stock: Record<string, number>): Inventory {
    const levels = new Map<string, number>(Object.entries(stock))
    const reservations = new Map<string, Reservation>()
    let sequence = 0

    const available = (sku: string): number => levels.get(sku) ?? 0

    const lookup = (reservationId: string): Reservation => {
        const reservation = reservations.get(reservationId)
        if (reservation === undefined) throw new Error(`未知的库存预占：${reservationId}`)
        return reservation
    }

    return {
        available,

        reserve(orderId, lines) {
            for (const line of lines) {
                const left = available(line.sku)
                if (left < line.quantity) throw new OutOfStockError(line.sku, line.quantity, left)
            }
            for (const line of lines) levels.set(line.sku, available(line.sku) - line.quantity)
            sequence += 1
            const reservation: Reservation = {
                id: `res_${sequence}`,
                orderId,
                lines: lines.map((line) => ({ ...line })),
                status: 'held',
            }
            reservations.set(reservation.id, reservation)
            return cloneReservation(reservation)
        },

        commit(reservationId) {
            const reservation = lookup(reservationId)
            reservation.status = 'committed'
            return cloneReservation(reservation)
        },

        release(reservationId) {
            const reservation = lookup(reservationId)
            for (const line of reservation.lines) levels.set(line.sku, available(line.sku) + line.quantity)
            reservation.status = 'released'
            return cloneReservation(reservation)
        },

        restore(lines) {
            for (const line of lines) levels.set(line.sku, available(line.sku) + line.quantity)
        },

        snapshot() {
            return Object.fromEntries([...levels.entries()].sort(([left], [right]) => left.localeCompare(right)))
        },
    }
}
