export interface Note {
    id: string
    title: string
    content: string
    createdAt: string
    updatedAt: string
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
