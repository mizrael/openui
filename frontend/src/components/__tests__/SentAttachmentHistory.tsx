import { render, screen } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { promptAttachmentDB, type ScreenshotAttachment } from 'state'
import SentAttachmentHistory from '../SentAttachmentHistory'

// See LocalSentAttachments.tsx test for why we seed MiniDb's private cache
// atom directly instead of going through its real (IndexedDB-backed, and in
// jsdom, permanently-hanging) hydration path.
function seedPromptAttachmentCache(
	store: ReturnType<typeof createStore>,
	entries: Record<string, ScreenshotAttachment[]>
) {
	const cacheAtom = (
		promptAttachmentDB as unknown as {
			cache: PrimitiveAtom<Record<string, ScreenshotAttachment[]> | undefined>
		}
	).cache
	store.set(cacheAtom, entries)
}

const syntheticAttachment = (id: string): ScreenshotAttachment => ({
	id,
	sourceName: `${id}.png`,
	url: `data:image/png;base64,${btoa(id)}`,
	mediaType: 'image/png',
	encodedSize: 3,
	width: 10,
	height: 10,
	createdAt: new Date(0)
})

it('a shared/public design never surfaces the creator local attachment history, even when a record exists for that exact key', () => {
	const store = createStore()
	// Shared routes reuse the same design id as the creator's local design,
	// so this seeds exactly the key a shared route would otherwise probe.
	seedPromptAttachmentCache(store, {
		'prompt-attachments:shared-design:0': [
			syntheticAttachment('creator-local-ref')
		]
	})

	render(
		<Provider store={store}>
			<SentAttachmentHistory
				isShared
				designId='shared-design'
				versionIdx={0}
				fallback={<p>fallback shown</p>}
			>
				{attachments => (
					<p>sent: {attachments.map(a => a.sourceName).join(',')}</p>
				)}
			</SentAttachmentHistory>
		</Provider>
	)

	expect(screen.queryByText(/sent:/)).not.toBeInTheDocument()
	expect(screen.getByText('fallback shown')).toBeInTheDocument()
})

it('a normal local design/version does surface local attachment history', () => {
	const store = createStore()
	seedPromptAttachmentCache(store, {
		'prompt-attachments:local-design:0': [syntheticAttachment('local-ref')]
	})

	render(
		<Provider store={store}>
			<SentAttachmentHistory
				isShared={false}
				designId='local-design'
				versionIdx={0}
				fallback={<p>fallback shown</p>}
			>
				{attachments => (
					<p>sent: {attachments.map(a => a.sourceName).join(',')}</p>
				)}
			</SentAttachmentHistory>
		</Provider>
	)

	expect(screen.getByText('sent: local-ref.png')).toBeInTheDocument()
	expect(screen.queryByText('fallback shown')).not.toBeInTheDocument()
})

it('a normal local design/version without history falls back like before', () => {
	const store = createStore()
	seedPromptAttachmentCache(store, {})

	render(
		<Provider store={store}>
			<SentAttachmentHistory
				isShared={false}
				designId='local-design'
				versionIdx={0}
				fallback={<p>fallback shown</p>}
			>
				{attachments => <p>sent: {attachments.length}</p>}
			</SentAttachmentHistory>
		</Provider>
	)

	expect(screen.getByText('fallback shown')).toBeInTheDocument()
})
