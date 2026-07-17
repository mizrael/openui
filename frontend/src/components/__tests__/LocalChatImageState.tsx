import { render, screen, waitFor } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { imageDB, type Image } from 'state'
import LocalChatImageState from '../LocalChatImageState'

// See LocalSentAttachments.tsx test for why we seed MiniDb's private cache
// atom directly instead of going through its real (IndexedDB-backed, and in
// jsdom, permanently-hanging) hydration path.
function seedImageCache(
	store: ReturnType<typeof createStore>,
	entries: Record<string, Image>
) {
	const cacheAtom = (
		imageDB as unknown as {
			cache: PrimitiveAtom<Record<string, Image> | undefined>
		}
	).cache
	store.set(cacheAtom, entries)
}

const syntheticImage = (id: string): Image => ({
	url: `data:image/png;base64,${btoa(id)}`,
	width: 10,
	height: 10,
	createdAt: new Date(0)
})

it('reads the exact design/version legacy image and prior-version screenshot keys', () => {
	const store = createStore()
	// Both keys are seeded truthy so the "move new image into place" effect's
	// `!image` guard is false and it never attempts a MiniDb write (which
	// would hang forever against jsdom's fake indexedDB in this test env).
	seedImageCache(store, {
		'image-local-design-2': syntheticImage('current'),
		'screenshot-local-design-1': syntheticImage('prior')
	})

	render(
		<Provider store={store}>
			<LocalChatImageState id='local-design' versionIdx={2}>
				{({ image, lastRender }) => (
					<p>
						image: {image?.url ?? 'none'}, lastRender:{' '}
						{lastRender?.url ?? 'none'}
					</p>
				)}
			</LocalChatImageState>
		</Provider>
	)

	expect(
		screen.getByText(
			`image: ${syntheticImage('current').url}, lastRender: ${syntheticImage('prior').url}`
		)
	).toBeInTheDocument()
})

it('renders undefined image/lastRender when no legacy screenshots exist for that design/version', () => {
	const store = createStore()
	seedImageCache(store, {})

	render(
		<Provider store={store}>
			<LocalChatImageState id='local-design' versionIdx={0}>
				{({ image, lastRender }) => (
					<p>
						image: {image?.url ?? 'none'}, lastRender:{' '}
						{lastRender?.url ?? 'none'}
					</p>
				)}
			</LocalChatImageState>
		</Provider>
	)

	expect(screen.getByText('image: none, lastRender: none')).toBeInTheDocument()
})

// Regression test for the "image-new-0" contract: this state (and the
// setAtom used to delete it once consumed) must be acquired *inside* this
// boundary component, never read/acquired by a parent like Chat.tsx - see
// module doc comment. We prove the contract end-to-end: seeding the
// well-known `image-new-0` key causes it to be moved into this
// design/version's `image-{id}-{versionIdx}` slot and the source key to be
// cleared, exactly as before, but now without any `newImage`/`deleteImage`
// props crossing the boundary.
it('moves a pending image-new-0 screenshot into this design/version slot and clears the source key, entirely from internally-acquired state', async () => {
	const store = createStore()
	seedImageCache(store, {
		'image-new-0': syntheticImage('pending-new')
	})

	render(
		<Provider store={store}>
			<LocalChatImageState id='local-design' versionIdx={0}>
				{({ image }) => <p>image: {image?.url ?? 'none'}</p>}
			</LocalChatImageState>
		</Provider>
	)

	await waitFor(() => {
		expect(
			screen.getByText(`image: ${syntheticImage('pending-new').url}`)
		).toBeInTheDocument()
	})

	const cacheAtom = (
		imageDB as unknown as {
			cache: PrimitiveAtom<Record<string, Image> | undefined>
		}
	).cache
	const cache = store.get(cacheAtom) ?? {}
	expect(cache['image-new-0']).toBeUndefined()
	expect(cache['image-local-design-0']?.url).toBe(
		syntheticImage('pending-new').url
	)
})

it('does not attempt to move image-new-0 when id is "new" (no design created yet)', () => {
	const store = createStore()
	// Use a non-zero versionIdx so this design/version's own image slot
	// (`image-new-3`) is a distinct key from the pending `image-new-0`
	// screenshot - otherwise they'd collide and this test would only be
	// exercising the (unrelated, pre-existing) same-key display behavior
	// rather than the "no design yet" move-guard this test targets.
	seedImageCache(store, {
		'image-new-0': syntheticImage('pending-new')
	})

	render(
		<Provider store={store}>
			<LocalChatImageState id='new' versionIdx={3}>
				{({ image }) => <p>image: {image?.url ?? 'none'}</p>}
			</LocalChatImageState>
		</Provider>
	)

	expect(screen.getByText('image: none')).toBeInTheDocument()
	const cacheAtom = (
		imageDB as unknown as {
			cache: PrimitiveAtom<Record<string, Image> | undefined>
		}
	).cache
	const cache = store.get(cacheAtom) ?? {}
	// The pending image is left untouched at its original key - it must
	// never be moved into a "new" design's slot before a real design id
	// exists.
	expect(cache['image-new-0']?.url).toBe(syntheticImage('pending-new').url)
	expect(cache['image-new-3']).toBeUndefined()
})
