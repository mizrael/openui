import { act, fireEvent, render, screen } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { createMigrationGuard } from 'lib/screenshots'
import {
	ItemWrapper,
	imageDB,
	promptAttachmentDB,
	type HistoryItem,
	type Image,
	type ScreenshotAttachment
} from 'state'
import { vi } from 'vitest'
import VersionPreview from '../VersionPreview'

// See LocalSentAttachments.tsx test for why we seed MiniDb's private cache
// atom directly instead of going through its real (IndexedDB-backed, and in
// jsdom, permanently-hanging) hydration path.
function seedCache<T>(
	store: ReturnType<typeof createStore>,
	db: { cache: PrimitiveAtom<Record<string, T> | undefined> },
	entries: Record<string, T>
) {
	store.set(db.cache, entries)
}

const syntheticImage = (id: string): Image => ({
	url: `data:image/png;base64,${btoa(id)}`,
	width: 10,
	height: 10,
	createdAt: new Date(0)
})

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

function makeItem(id: string): ItemWrapper {
	const historyItem: HistoryItem = {
		prompt: 'a synthetic prompt',
		name: 'Test',
		emoji: '❓',
		createdAt: new Date(0)
	}
	const item = new ItemWrapper(historyItem, () => {})
	item.id = id
	return item
}

it('a shared/public version preview never surfaces the creator local legacy screenshot or attachment history, even when records exist for that exact key', () => {
	const store = createStore()
	// Shared routes reuse the same design id as the creator's local design,
	// so this seeds exactly the keys a shared route would otherwise probe.
	seedCache(
		store,
		imageDB as unknown as {
			cache: PrimitiveAtom<Record<string, Image> | undefined>
		},
		{ 'image-shared-design-0': syntheticImage('creator-legacy') }
	)
	seedCache(
		store,
		promptAttachmentDB as unknown as {
			cache: PrimitiveAtom<Record<string, ScreenshotAttachment[]> | undefined>
		},
		{
			'prompt-attachments:shared-design:0': [syntheticAttachment('creator-ref')]
		}
	)

	render(
		<Provider store={store}>
			<VersionPreview
				item={makeItem('shared-design')}
				versionIdx={0}
				isShared
			/>
		</Provider>
	)

	expect(screen.queryByAltText('Screenshot')).not.toBeInTheDocument()
	expect(screen.queryByText(/creator-ref/)).not.toBeInTheDocument()
})

it('a normal local version preview preserves the legacy imageDB fallback when no attachment history exists', () => {
	const store = createStore()
	seedCache(
		store,
		imageDB as unknown as {
			cache: PrimitiveAtom<Record<string, Image> | undefined>
		},
		{ 'image-local-design-0': syntheticImage('legacy-local') }
	)
	seedCache(
		store,
		promptAttachmentDB as unknown as {
			cache: PrimitiveAtom<Record<string, ScreenshotAttachment[]> | undefined>
		},
		{}
	)

	render(
		<Provider store={store}>
			<VersionPreview
				item={makeItem('local-design')}
				versionIdx={0}
				isShared={false}
			/>
		</Provider>
	)

	expect(screen.getByAltText('Screenshot')).toHaveAttribute(
		'src',
		syntheticImage('legacy-local').url
	)
})

it('shared route deletion calls deleteChapter synchronously on click', () => {
	// Shared routes have no attachment history to migrate, so deleteChapter
	// is invoked directly in the click handler without any async gate.
	const store = createStore()
	const item = makeItem('shared-design')
	const spy = vi.spyOn(item, 'deleteChapter').mockReturnValue('')

	render(
		<Provider store={store}>
			<VersionPreview item={item} versionIdx={0} isShared />
		</Provider>
	)

	fireEvent.click(screen.getByRole('button'))
	expect(spy).toHaveBeenCalledWith(0)
})

it('double-click while first local migration is in-flight launches only one migration', async () => {
	// In jsdom, store.get(promptAttachmentDB.suspendBeforeInit) hangs forever
	// (IndexedDB never fires). The in-flight guard must block the second click
	// synchronously before it even reaches suspendBeforeInit.
	// Observable: suspendBeforeInit is accessed exactly once across two clicks.
	const store = createStore()
	const originalGet = store.get.bind(store)
	let dbInitCount = 0
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	store.get = ((atom: any) => {
		if (atom === promptAttachmentDB.suspendBeforeInit) dbInitCount++
		return originalGet(atom)
	}) as typeof store.get

	const item = makeItem('dbl-click-guard-test')
	vi.spyOn(item, 'deleteChapter').mockReturnValue('')

	render(
		<Provider store={store}>
			<VersionPreview item={item} versionIdx={0} isShared={false} />
		</Provider>
	)

	const button = screen.getByRole('button')
	fireEvent.click(button) // first: acquires guard, suspends at suspendBeforeInit
	fireEvent.click(button) // second: must be blocked by guard before suspendBeforeInit

	await act(async () => {
		for (let i = 0; i < 5; i++) await Promise.resolve()
	})

	// Guard allows only one migration to begin; second click is rejected.
	expect(dbInitCount).toBe(1)
	// Neither finalizes (first hangs at suspendBeforeInit).
	expect(item.deleteChapter).not.toHaveBeenCalled()
})

it('local route deletion defers deleteChapter until db is initialized', async () => {
	// Seeding the cache bypasses jotai-minidb's own internal suspendBeforeInit
	// checks on set/delete atoms. Without the explicit guard in VersionPreview,
	// the migration completes and finalize/deleteChapter is called after a few
	// microtask flushes. With the guard, store.get(suspendBeforeInit) hangs
	// forever (IndexedDB never fires in jsdom), so deleteChapter is not called.
	const store = createStore()
	seedCache(
		store,
		promptAttachmentDB as unknown as {
			cache: PrimitiveAtom<Record<string, ScreenshotAttachment[]> | undefined>
		},
		{}
	)
	const item = makeItem('local-design')
	const spy = vi.spyOn(item, 'deleteChapter').mockReturnValue('')

	render(
		<Provider store={store}>
			<VersionPreview item={item} versionIdx={0} isShared={false} />
		</Provider>
	)

	fireEvent.click(screen.getByRole('button'))

	// Flush enough microtask levels so that a migration without the
	// suspendBeforeInit guard would have called finalize/deleteChapter.
	await act(async () => {
		for (let i = 0; i < 5; i++) await Promise.resolve()
	})

	expect(spy).not.toHaveBeenCalled()
})

it('two VersionPreview instances sharing a design guard allow only one deletion migration to start', async () => {
	// Simulates Versions parent hoisting one guard for all instances of the same design.
	// Without cross-instance sharing, clicking two trash buttons concurrently would
	// launch two migrations on the same DB keys.
	const store = createStore()
	const originalGet = store.get.bind(store)
	let dbInitCount = 0
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	store.get = ((atom: any) => {
		if (atom === promptAttachmentDB.suspendBeforeInit) dbInitCount++
		return originalGet(atom)
	}) as typeof store.get

	const sharedGuard = createMigrationGuard()
	const item = makeItem('cross-version-guard-test')
	vi.spyOn(item, 'deleteChapter').mockReturnValue('')

	render(
		<Provider store={store}>
			<VersionPreview
				item={item}
				versionIdx={0}
				isShared={false}
				deletionGuard={sharedGuard}
			/>
			<VersionPreview
				item={item}
				versionIdx={1}
				isShared={false}
				deletionGuard={sharedGuard}
			/>
		</Provider>
	)

	const buttons = screen.getAllByRole('button')
	fireEvent.click(buttons[0]) // first instance: acquires shared guard, suspends
	fireEvent.click(buttons[1]) // second instance: guard held, must be blocked

	await act(async () => {
		for (let i = 0; i < 5; i++) await Promise.resolve()
	})

	// Only the first instance's migration reaches suspendBeforeInit
	expect(dbInitCount).toBe(1)
	expect(item.deleteChapter).not.toHaveBeenCalled()
})
