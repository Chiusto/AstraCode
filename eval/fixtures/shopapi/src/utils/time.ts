/** Offset of the business timezone (+08:00), in minutes. */
export const BUSINESS_OFFSET_MINUTES = 480

/** Whether `now` falls inside the window described by two ISO timestamps. */
export function isWithinWindow(now: Date, startsAt: string, endsAt: string): boolean {
    const start = Date.parse(startsAt)
    const end = Date.parse(endsAt)
    if (Number.isNaN(start) || Number.isNaN(end)) return false
    const at = now.getTime()
    return at >= start && at < end
}

/** Calendar day of the business timezone, formatted as `YYYY-MM-DD`. */
export function businessDateKey(date: Date): string {
    return date.toISOString().slice(0, 10)
}

/** First instant of the current business day. */
export function startOfBusinessDay(date: Date): Date {
    return new Date(`${businessDateKey(date)}T00:00:00.000Z`)
}

export function addMinutes(date: Date, minutes: number): Date {
    return new Date(date.getTime() + minutes * 60_000)
}
