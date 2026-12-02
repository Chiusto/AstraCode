/**
 * 时间区间覆盖统计：合并重叠区间后计算被覆盖的总时长。
 *
 * 区间一律按左闭右开处理，长度非正（含空区间与倒置区间）的区间会被丢弃。
 *
 * @module @astra/shopapi/reporting/coverage
 */

/** 一段左闭右开的时间区间。 */
export interface TimeInterval {
    startMs: number
    endMs: number
}

/** 合并重叠或首尾相接的区间，返回按起点升序排列的新数组。 */
export function mergeIntervals(intervals: readonly TimeInterval[]): TimeInterval[] {
    const valid = intervals
        .filter((interval) => interval.endMs > interval.startMs)
        .map((interval) => ({ startMs: interval.startMs, endMs: interval.endMs }))
        .sort((left, right) => left.startMs - right.startMs || left.endMs - right.endMs)

    const merged: TimeInterval[] = []
    for (const interval of valid) {
        const last = merged[merged.length - 1]
        if (last !== undefined && interval.startMs <= last.endMs) {
            last.endMs = Math.max(last.endMs, interval.endMs)
        } else {
            merged.push(interval)
        }
    }
    return merged
}

/** 被所有区间覆盖的总时长（毫秒），重叠部分只计算一次。 */
export function totalCoveredMs(intervals: readonly TimeInterval[]): number {
    let total = 0
    for (const interval of intervals) {
        if (interval.endMs > interval.startMs) total += interval.endMs - interval.startMs
    }
    return total
}
