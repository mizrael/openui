import { render, screen } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { imageDB, type Image } from 'state'
import LocalLegacyImage from '../LocalLegacyImage'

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

it('renders the locally-stored legacy screenshot for the exact key', () => {
	const store = createStore()
	seedImageCache(store, {
		'image-local-design-0': syntheticImage('legacy-local')
	})

	render(
		<Provider store={store}>
			<LocalLegacyImage imageKey='image-local-design-0'>
				{image => <p>image: {image?.url ?? 'none'}</p>}
			</LocalLegacyImage>
		</Provider>
	)

	expect(
		screen.getByText(`image: ${syntheticImage('legacy-local').url}`)
	).toBeInTheDocument()
})

it('renders undefined when no legacy screenshot exists for that key', () => {
	const store = createStore()
	seedImageCache(store, {})

	render(
		<Provider store={store}>
			<LocalLegacyImage imageKey='image-local-design-0'>
				{image => <p>image: {image?.url ?? 'none'}</p>}
			</LocalLegacyImage>
		</Provider>
	)

	expect(screen.getByText('image: none')).toBeInTheDocument()
})
