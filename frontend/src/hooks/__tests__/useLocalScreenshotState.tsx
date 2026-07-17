import { renderHook } from '@testing-library/react'
import { act } from 'react'
import { createStore, Provider } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { imageDB, type Image } from 'state'
import { useLocalScreenshotState } from '../useLocalScreenshotState'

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

it('reads the real per-design/version imageDB screenshot key when not shared', () => {
	const store = createStore()
	seedImageCache(store, {
		'screenshot-local-design-0': syntheticImage('creator-render')
	})

	const { result } = renderHook(
		() => useLocalScreenshotState('local-design', 0, false),
		{
			wrapper: ({ children }) => <Provider store={store}>{children}</Provider>
		}
	)

	expect(result.current[0]?.url).toBe(syntheticImage('creator-render').url)
})

it('never reads the real per-design/version imageDB screenshot key on shared routes, even when a creator-local record exists for that exact key', () => {
	const store = createStore()
	// Shared routes reuse the same design id/version as the creator's local
	// design, so this seeds exactly the key a shared route would otherwise
	// probe (e.g. via the HTMLAnnotator debug shift-click preview).
	seedImageCache(store, {
		'screenshot-shared-design-0': syntheticImage('creator-render')
	})

	const { result } = renderHook(
		() => useLocalScreenshotState('shared-design', 0, true),
		{
			wrapper: ({ children }) => <Provider store={store}>{children}</Provider>
		}
	)

	expect(result.current[0]).toBeUndefined()
})

it('on shared routes, a locally-captured screenshot (e.g. from the currently-rendered iframe) is held only in-memory and never written into the real imageDB key', async () => {
	const store = createStore()

	const { result } = renderHook(
		() => useLocalScreenshotState('shared-design', 0, true),
		{
			wrapper: ({ children }) => <Provider store={store}>{children}</Provider>
		}
	)

	await act(async () => {
		await result.current[1](syntheticImage('just-rendered'))
	})

	expect(result.current[0]?.url).toBe(syntheticImage('just-rendered').url)

	const cacheAtom = (
		imageDB as unknown as {
			cache: PrimitiveAtom<Record<string, Image> | undefined>
		}
	).cache
	const cache = store.get(cacheAtom) ?? {}
	expect(cache['screenshot-shared-design-0']).toBeUndefined()
})
