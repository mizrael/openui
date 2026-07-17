import { render, screen } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { promptAttachmentDB, type ScreenshotAttachment } from 'state'
import LocalSentAttachments from '../LocalSentAttachments'

// jsdom's fake indexedDB (see setupTests.ts) never fires onsuccess/onerror,
// so any real MiniDb hydration path would hang a test indefinitely. To seed
// promptAttachmentDB deterministically without touching real IndexedDB, we
// write straight to its private in-memory `cache` atom (TypeScript-private
// only, not enforced at runtime) on an isolated jotai test store. This is
// the same store-scoped-atom-value technique already used for plain jotai
// atoms elsewhere in this test suite (see lib/__tests__/screenshots.ts),
// applied to MiniDb's internal cache instead of awaiting its async
// IndexedDB-backed hydration.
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

it('renders the locally-stored sent attachments for the exact design/version key', () => {
	const store = createStore()
	seedPromptAttachmentCache(store, {
		'prompt-attachments:design-1:0': [syntheticAttachment('local-ref')]
	})

	render(
		<Provider store={store}>
			<LocalSentAttachments
				designId='design-1'
				versionIdx={0}
				fallback={<p>fallback shown</p>}
			>
				{attachments => (
					<p>sent: {attachments.map(a => a.sourceName).join(',')}</p>
				)}
			</LocalSentAttachments>
		</Provider>
	)

	expect(screen.getByText('sent: local-ref.png')).toBeInTheDocument()
	expect(screen.queryByText('fallback shown')).not.toBeInTheDocument()
})

it('renders fallback when no local history exists for that design/version', () => {
	const store = createStore()
	seedPromptAttachmentCache(store, {})

	render(
		<Provider store={store}>
			<LocalSentAttachments
				designId='design-1'
				versionIdx={0}
				fallback={<p>fallback shown</p>}
			>
				{attachments => <p>sent: {attachments.length}</p>}
			</LocalSentAttachments>
		</Provider>
	)

	expect(screen.getByText('fallback shown')).toBeInTheDocument()
})

it('does not surface a different design/version key', () => {
	const store = createStore()
	seedPromptAttachmentCache(store, {
		'prompt-attachments:design-1:1': [syntheticAttachment('other-version')]
	})

	render(
		<Provider store={store}>
			<LocalSentAttachments
				designId='design-1'
				versionIdx={0}
				fallback={<p>fallback shown</p>}
			>
				{attachments => <p>sent: {attachments.length}</p>}
			</LocalSentAttachments>
		</Provider>
	)

	expect(screen.getByText('fallback shown')).toBeInTheDocument()
})
