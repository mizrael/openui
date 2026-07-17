import { act, renderHook } from '@testing-library/react'
import { Provider, createStore } from 'jotai'
import type { PropsWithChildren } from 'react'
import React from 'react'
import { modelImageConstraintsAtom, screenshotAttachmentsAtom } from 'state'
import type { ScreenshotAttachment } from 'state'
import {
	sharedScopeAttachmentsAtomFamily,
	useScreenshotAttachments
} from '../useScreenshotAttachments'

const constraints = {
	supportsImages: true,
	maxPromptImages: 2,
	maxPromptImageSize: 1024,
	supportedMediaTypes: ['image/jpeg', 'image/png'],
	modelName: 'Vision Two'
}

const makeAttachment = (sourceName: string): ScreenshotAttachment => ({
	url: `data:image/jpeg;base64,${btoa(sourceName)}`,
	width: 100,
	height: 100,
	createdAt: new Date('2026-07-15T00:00:00Z'),
	id: sourceName,
	sourceName,
	mediaType: 'image/jpeg',
	encodedSize: 3
})

function makeWrapper(store: ReturnType<typeof createStore>) {
	return function Wrapper({ children }: PropsWithChildren) {
		return React.createElement(Provider, { store }, children)
	}
}

it('no-vision model change clears attachments and sets the required notice', async () => {
	const store = createStore()
	store.set(screenshotAttachmentsAtom, [
		makeAttachment('one'),
		makeAttachment('two')
	])
	store.set(modelImageConstraintsAtom, constraints)

	const { result } = renderHook(() => useScreenshotAttachments(), {
		wrapper: makeWrapper(store)
	})

	expect(result.current.attachments).toHaveLength(2)

	await act(async () => {
		store.set(modelImageConstraintsAtom, {
			...constraints,
			supportsImages: false,
			maxPromptImages: 0
		})
	})

	expect(result.current.attachments).toHaveLength(0)
	expect(result.current.notice).toContain('does not support images')
})

// Finding 1: scope isolation

it('a shared scope does not read the global queue populated by local routes', () => {
	const store = createStore()
	store.set(screenshotAttachmentsAtom, [makeAttachment('local-item')])
	store.set(modelImageConstraintsAtom, constraints)

	const { result } = renderHook(() => useScreenshotAttachments('shared:abc'), {
		wrapper: makeWrapper(store)
	})

	expect(result.current.attachments).toHaveLength(0)
})

it('a shared scope with design id "local" does not read the global queue', () => {
	// If Chat passes `shared:${id}` and the design id happens to be the
	// string "local", the scope becomes "shared:local" — not the 'local'
	// sentinel — so it must use an isolated atom, not the global queue.
	const store = createStore()
	store.set(screenshotAttachmentsAtom, [makeAttachment('global-item')])
	store.set(modelImageConstraintsAtom, constraints)

	const { result } = renderHook(
		() => useScreenshotAttachments('shared:local'),
		{
			wrapper: makeWrapper(store)
		}
	)

	expect(result.current.attachments).toHaveLength(0)
})

it('two different shared scopes maintain independent attachment queues', () => {
	// Seed scope aaa with one attachment; scope bbb must remain empty.
	const store = createStore()
	store.set(modelImageConstraintsAtom, constraints)
	store.set(sharedScopeAttachmentsAtomFamily('shared:aaa'), [
		makeAttachment('aaa-item')
	])

	const hookA = renderHook(() => useScreenshotAttachments('shared:aaa'), {
		wrapper: makeWrapper(store)
	})
	const hookB = renderHook(() => useScreenshotAttachments('shared:bbb'), {
		wrapper: makeWrapper(store)
	})

	expect(hookA.result.current.attachments).toHaveLength(1)
	expect(hookA.result.current.attachments[0].sourceName).toBe('aaa-item')
	expect(hookB.result.current.attachments).toHaveLength(0)
})

it('the default (local) scope continues to read the global screenshotAttachmentsAtom', () => {
	const store = createStore()
	store.set(screenshotAttachmentsAtom, [makeAttachment('mine')])
	store.set(modelImageConstraintsAtom, constraints)

	const { result } = renderHook(() => useScreenshotAttachments(), {
		wrapper: makeWrapper(store)
	})

	expect(result.current.attachments).toHaveLength(1)
	expect(result.current.attachments[0].sourceName).toBe('mine')
})
