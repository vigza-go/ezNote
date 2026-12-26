export interface Item {
    text: string
    checked: boolean
}

export type Section = { key: string; title: string } & (
    | { type: 'list'; items: Item[] }
    | { type: 'text'; text: string }
)

export interface Report {
    date: string
    sections: Section[]
    updatedAt: string | null
}

export function editable(sections: Section[]): Section[] {
    return sections.map(section => {
        if (section.type === 'text') return { ...section }
        const items = section.items.map(item => ({ ...item }))
        if (!items.length) items.push({ text: '', checked: false })
        return { ...section, items }
    })
}

// 编辑时保留空输入行，比较版本和发送请求时只计算实际内容。
export function serialize(sections: Section[]): Section[] {
    return sections.map(section => {
        const title = section.title.trim()
        if (section.type === 'text') return { ...section, title }
        const items = section.items.filter(item => item.text.trim())
            .map(item => ({ text: item.text.trim(), checked: item.checked }))
        return { ...section, title, items }
    })
}

export function itemCount(sections: Section[]) {
    return sections.reduce((sum, s) => sum + (s.type === 'text'
        ? Number(!!s.text.trim()) : s.items.filter(i => i.text.trim()).length), 0)
}

// 以打开时的版本为基准：只有两端都改了同一栏且结果不同时，才需要用户选。
export function mergeSections(base: Section[], local: Section[], remote: Section[], useLocal = true) {
    const byKey = (sections: Section[]) => new Map(sections.map(s => [s.key, s]))
    const original = byKey(base)
    const mine = byKey(serialize(local))
    const theirs = byKey(remote)
    const keys = new Set([...mine.keys(), ...theirs.keys()])
    const conflicts: string[] = []
    const sections: Section[] = []
    for (const key of keys) {
        const before = JSON.stringify(original.get(key))
        const a = JSON.stringify(mine.get(key))
        const b = JSON.stringify(theirs.get(key))
        const conflict = a !== before && b !== before && a !== b
        if (conflict) conflicts.push(key)
        const section = b === before || (a !== before && (!conflict || useLocal))
            ? mine.get(key) : theirs.get(key)
        if (section) sections.push(section)
    }
    return { sections, conflicts }
}

export function summary(section: Section) {
    if (section.type === 'text') return section.text || '（空）'
    return section.items.map(item => (item.checked ? '✓ ' : '· ') + item.text).join('\n') || '（空）'
}
