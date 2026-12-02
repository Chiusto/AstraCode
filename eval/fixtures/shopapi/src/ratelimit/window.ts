/**
 * 滑动窗口限流：按事件到达时间判定请求是否放行。
 *
 * 同一编号的重复事件只处理第一次；窗口为左开右闭区间，恰好早于当前
 * 时刻一个窗口长度的事件已经过期，不再占用名额。
 *
 * @module @astra/shopapi/ratelimit/window
 */

/** 一条待判定的事件：编号与到达时刻（毫秒）。 */
export interface RateEvent {
    id: string
    atMs: number
}

/** 判定结果：放行与拒绝的事件编号。 */
export interface RateResult {
    accepted: string[]
    rejected: string[]
}

/**
 * 对事件流做滑动窗口判定。
 *
 * 事件按到达时刻升序处理，同一时刻保持输入顺序；窗口长度非正时抛错。
 * 每个窗口内最多放行 `limit` 条事件，超出的进入拒绝列表。
 */
export function admitEvents(events: readonly RateEvent[], windowMs: number, limit: number): RateResult {
    if (windowMs <= 0) throw new RangeError('窗口长度必须为正数')

    const seen = new Set<string>()
    const unique: Array<RateEvent & { order: number }> = []
    events.forEach((event, order) => {
        if (seen.has(event.id)) return
        seen.add(event.id)
        unique.push({ ...event, order })
    })
    unique.sort((left, right) => left.atMs - right.atMs || left.order - right.order)

    const active: number[] = []
    const accepted: string[] = []
    const rejected: string[] = []
    for (const event of unique) {
        while (active.length > 0 && (active[0] ?? 0) < event.atMs - windowMs) active.shift()
        if (active.length < limit) {
            active.push(event.atMs)
            accepted.push(event.id)
        } else {
            rejected.push(event.id)
        }
    }
    return { accepted, rejected }
}
