import { Editor, Extension } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import { Image } from '@tiptap/extension-image'
import { Placeholder } from '@tiptap/extension-placeholder'
import { Collaboration } from '@tiptap/extension-collaboration'
import { BubbleMenu } from '@tiptap/extension-bubble-menu'
import { TaskList, TaskItem } from '@tiptap/extension-list'
import { yCursorPlugin } from '@tiptap/y-tiptap'
import type { WebsocketProvider } from 'y-websocket'

interface EditorOptions {
    placeholder: string
    element: HTMLElement
    menu: HTMLElement
    provider: WebsocketProvider
    upload: (file: File) => void
    update: () => void
}

export function createEditor({ element, menu, provider, upload, update, placeholder }: EditorOptions) {
    function insertImage(files?: FileList) {
        const image = Array.from(files ?? []).find(file => file.type.startsWith('image/'))
        if (!image) return false
        upload(image)
        return true
    }

    return new Editor({
        element,
        extensions: [
            StarterKit.configure({ undoRedo: false }),
            TaskList,
            TaskItem.configure({ nested: true }),
            Image.configure({ inline: false, allowBase64: false }),
            Placeholder.configure({ placeholder }),
            Collaboration.configure({ document: provider.doc }),
            Extension.create({
                name: 'remoteCursors',
                addProseMirrorPlugins: () => [yCursorPlugin(provider.awareness)],
            }),
            BubbleMenu.configure({
                element: menu,
                options: {
                    scrollTarget: element,
                    strategy: 'fixed',
                    // 菜单跟随选区，但不能跨出正文挡住标题和手机底栏。
                    flip: { boundary: element, padding: 16 },
                    shift: { boundary: element, padding: 12, crossAxis: true },
                },
                shouldShow: ({ state }) => !state.selection.empty,
            }),
        ],
        editorProps: {
            attributes: { class: 'tiptap-editor' },
            handlePaste: (_, event) => insertImage(event.clipboardData?.files),
            handleDrop: (_, event) => insertImage(event.dataTransfer?.files),
        },
        onUpdate: update,
    })
}
