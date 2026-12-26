export interface Note {
    id: string
    title: string
    content: string
    createdAt: string
    updatedAt: string
}

export type NoteSummary = Pick<Note, 'id' | 'title' | 'updatedAt'> & {
    excerpt: string
    match?: string
}

export interface NotePage {
    items: NoteSummary[]
    next: string | null
}

// 留空标题时，列表用首行和下一段各 60 字。长首行不能挤掉第二段。
export function noteExcerpt(content: string) {
    const text = content.trim()
    const line = text.indexOf('\n')
    if (line > 60) return text.slice(0, 60) + '\n' + text.slice(line + 1).trimStart().slice(0, 60)
    return text.slice(0, 121)
}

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

export interface DiaryEntry {
    date: string
    mood: string
    weather: string
    content: string
    hasImage: boolean
}

export type DiarySummary = Omit<DiaryEntry, 'content'> & { preview: string }
