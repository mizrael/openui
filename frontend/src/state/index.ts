import type { SessionData } from 'api/openui'
import type { ModelImageConstraints } from 'api/models'
import { atom } from 'jotai'
import { MiniDb } from 'jotai-minidb'
import { atomWithStorage } from 'jotai/utils'
import type { Framework } from './atoms/history'

export * from './atoms/history'
export * from './atoms/prompts'
export * from './atoms/ui'

export interface Image {
	url: string
	width: number
	height: number
	createdAt: Date
}
export const imageDB = new MiniDb<Image>({ name: 'images' })
export const historySidebarStateAtom = atom<'closed' | 'history' | 'versions'>(
	'closed'
)

export interface ScreenshotAttachment extends Image {
	id: string
	sourceName: string
	mediaType: string
	encodedSize: number
}

export const screenshotAttachmentsAtom = atom<ScreenshotAttachment[]>([])

/**
 * Display-only local history of the reference screenshots actually sent for
 * a given design/version. This is never read back into a future model
 * request or shared remotely — it exists purely so a user can see, next to a
 * past prompt, which screenshots they attached when it was generated.
 */
export const promptAttachmentDB = new MiniDb<ScreenshotAttachment[]>({
	name: 'prompt-attachments'
})
export const facetsAtom = atomWithStorage<string[]>('facets', [])
export const commentsAtom = atom<string[]>([])
const theme = undefined
export const uiThemeAtom = atomWithStorage<string | undefined>('uiTheme', theme)
export const darkModeAtom = atomWithStorage<string>('darkMode', 'system')
export const beastModeAtom = atom(false)
export const draggingAtom = atom(false)
export const inspectorEnabledAtom = atom(false)
const framework = undefined
export const convertFrameworkAtom = atom<Framework | undefined>(framework)
export const selectedFrameworkAtom = atom<Framework>('html')
const session = undefined
export const sessionAtom = atom<SessionData | undefined>(session)
export const modelImageConstraintsAtom = atom<ModelImageConstraints>({
	supportsImages: false,
	maxPromptImages: 0,
	maxPromptImageSize: null,
	supportedMediaTypes: ['image/jpeg', 'image/png'],
	modelName: ''
})
