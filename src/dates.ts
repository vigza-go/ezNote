const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function localDate(d: Date) {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export const today = () => localDate(new Date())

export function shift(date: string, days: number) {
    const d = new Date(date + 'T12:00:00')
    d.setDate(d.getDate() + days)
    return localDate(d)
}

export function label(date: string) {
    const [, month, day] = date.split('-')
    return `${Number(month)}月${Number(day)}日`
}

export const weekday = (date: string) => new Date(date + 'T12:00:00').getDay()
export const weekdayLabel = (date: string) => weekdays[weekday(date)]
