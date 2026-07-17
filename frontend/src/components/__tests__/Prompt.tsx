import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Provider, createStore } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { RouterProvider, createMemoryRouter } from 'react-router-dom'
import type { ScreenshotAttachmentController } from 'hooks/useScreenshotAttachments'
import {
	imageDB,
	modelImageConstraintsAtom,
	modelSupportsImagesAtom
} from 'state'
import type { Image, ScreenshotAttachment } from 'state'
import { CurrentUIProvider } from '../CurrentUiContext'
import Prompt from '../Prompt'
import { TooltipProvider } from '../ui/tooltip'

const createOrRefineMock = vi.fn()

vi.mock('api/openai', async importOriginal => {
	const actual = await importOriginal<typeof import('api/openai')>()
	return {
		...actual,
		createOrRefine: (...args: Parameters<typeof actual.createOrRefine>) =>
			createOrRefineMock(...args) as ReturnType<typeof actual.createOrRefine>
	}
})

// Defense-in-depth regression: `useLocalScreenshotState` already substitutes
// an in-memory-only atom on shared routes, so it never resolves to a real
// persisted screenshot when `isShared` is true - the "misbehaving/leaked
// hook" scenario below can't happen through the real hook today. This mock
// exists solely to pin Prompt's own independent `isShared` guard at the
// request-assembly boundary (`clearSession || isShared ? undefined : ...`),
// so the outbound-request boundary stays safe even if this hook were ever
// centralized/shared and accidentally resolved a real value under
// `isShared`. Every other test in this file uses the real hook
// implementation (forwarded via `setRealImpl` below) unless a test opts in
// with `setLeakedCurrentRenderOverride`.
const {
	useLocalScreenshotStateMock,
	setRealImpl,
	setLeakedCurrentRenderOverride,
	clearLeakedCurrentRenderOverride
} = vi.hoisted(() => {
	type Impl = (...args: unknown[]) => unknown
	let real: Impl | undefined
	let override: unknown[] | undefined
	return {
		useLocalScreenshotStateMock: vi.fn((...args: unknown[]) =>
			override ? override : real?.(...args)
		),
		setRealImpl: (impl: Impl) => {
			real = impl
		},
		setLeakedCurrentRenderOverride: (value: unknown[]) => {
			override = value
		},
		clearLeakedCurrentRenderOverride: () => {
			override = undefined
		}
	}
})
vi.mock('hooks/useLocalScreenshotState', async importOriginal => {
	const actual =
		await importOriginal<typeof import('hooks/useLocalScreenshotState')>()
	setRealImpl(actual.useLocalScreenshotState as (...args: unknown[]) => unknown)
	return {
		...actual,
		useLocalScreenshotState: useLocalScreenshotStateMock
	}
})

const constraints = {
	supportsImages: true,
	maxPromptImages: 2,
	maxPromptImageSize: 1024,
	supportedMediaTypes: ['image/jpeg', 'image/png'],
	modelName: 'Vision Two'
}

const makeAttachment = (id: string): ScreenshotAttachment => ({
	id,
	sourceName: `${id}.png`,
	url: `data:image/jpeg;base64,${btoa(id)}`,
	mediaType: 'image/jpeg',
	encodedSize: 3,
	width: 100,
	height: 100,
	createdAt: new Date('2026-07-15T00:00:00Z')
})

function makeController(
	overrides: Partial<ScreenshotAttachmentController> = {}
): ScreenshotAttachmentController {
	return {
		attachments: [makeAttachment('one'), makeAttachment('two')],
		notice: undefined,
		addFiles: vi.fn().mockResolvedValue(undefined),
		removeAttachment: vi.fn(),
		removeSentAttachments: vi.fn(),
		...overrides
	}
}

const syntheticImage = (id: string): Image => ({
	url: `data:image/png;base64,${btoa(id)}`,
	width: 10,
	height: 10,
	createdAt: new Date(0)
})

// See LocalSentAttachments.tsx's test for why we seed MiniDb's private
// cache atom directly instead of going through its real (IndexedDB-backed,
// and in jsdom, permanently-hanging) hydration path.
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

// Prompt renders react-router-dom's <Form>, whose useSubmit() requires a
// data router context, so we use createMemoryRouter/RouterProvider rather
// than the plain <MemoryRouter> the outer app doesn't need for other tests.
//
// `persistSentAttachments` is always injected (defaulting to a resolved
// no-op mock) so tests never depend on the real MiniDb/IndexedDB round-trip,
// which is not faked deeply enough in the jsdom test environment to resolve.
const renderPrompt = (
	controller: ScreenshotAttachmentController,
	isEditing = true,
	persistSentAttachments: (
		key: string,
		attachments: ScreenshotAttachment[]
	) => Promise<void> = vi.fn().mockResolvedValue(undefined),
	{
		isShared = false,
		seedStore
	}: {
		isShared?: boolean
		// Invoked immediately after the store is created (before render), so
		// tests can seed MiniDb's private cache atom directly - see
		// LocalSentAttachments.tsx's test for why we bypass the real
		// (IndexedDB-backed, permanently-hanging-in-jsdom) hydration path.
		seedStore?: (store: ReturnType<typeof createStore>) => void
	} = {}
) => {
	const store = createStore()
	store.set(modelSupportsImagesAtom, true)
	store.set(modelImageConstraintsAtom, constraints)
	seedStore?.(store)
	const router = createMemoryRouter(
		[
			{
				path: '/ai/:id',
				element: (
					<TooltipProvider>
						<CurrentUIProvider>
							<Prompt
								isEditing={isEditing}
								imageUploadRef={{ current: null }}
								screenshotController={controller}
								persistSentAttachments={persistSentAttachments}
								isShared={isShared}
							/>
						</CurrentUIProvider>
					</TooltipProvider>
				)
			}
		],
		{ initialEntries: ['/ai/existing-design'] }
	)
	return render(
		<Provider store={store}>
			<RouterProvider router={router} />
		</Provider>
	)
}

describe('<Prompt />', () => {
	afterEach(() => {
		clearLeakedCurrentRenderOverride()
	})

	it('shows the multi-file attachment control during refinement', () => {
		renderPrompt(makeController(), true)

		expect(
			screen.getByRole('button', { name: 'Attach screenshots' })
		).toBeInTheDocument()
		expect(screen.getByLabelText('Choose screenshots')).toHaveAttribute(
			'multiple'
		)
	})

	it('passes every selected file to the shared controller', async () => {
		const controller = makeController()
		renderPrompt(controller, true)

		const first = new File(['a'], 'first.png', { type: 'image/png' })
		const second = new File(['b'], 'second.jpg', { type: 'image/jpeg' })
		await userEvent.upload(screen.getByLabelText('Choose screenshots'), [
			first,
			second
		])
		expect(controller.addFiles).toHaveBeenCalledWith([first, second])
	})

	it('removes only sent attachment ids after a successful refinement', async () => {
		const controller = makeController()
		createOrRefineMock.mockResolvedValue(
			'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
		)
		renderPrompt(controller, true)

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() =>
			expect(controller.removeSentAttachments).toHaveBeenCalledWith([
				'one',
				'two'
			])
		)
	})

	it('retains attachments after a failed refinement', async () => {
		const controller = makeController()
		createOrRefineMock.mockRejectedValue(new Error('Synthetic request failure'))
		renderPrompt(controller, true)

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() => expect(createOrRefineMock).toHaveBeenCalled())
		expect(controller.removeSentAttachments).not.toHaveBeenCalled()
	})

	it('removes only the ids that fit within capacity, not every snapshotted reference', async () => {
		const controller = makeController({
			attachments: [
				makeAttachment('one'),
				makeAttachment('two'),
				makeAttachment('three')
			]
		})
		createOrRefineMock.mockResolvedValue(
			'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
		)
		renderPrompt(controller, true)

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() => expect(createOrRefineMock).toHaveBeenCalled())

		const [[request]] = createOrRefineMock.mock.calls
		expect(request.images).toEqual([
			controller.attachments[0].url,
			controller.attachments[1].url
		])
		await waitFor(() =>
			expect(controller.removeSentAttachments).toHaveBeenCalledWith([
				'one',
				'two'
			])
		)
	})

	it('a local (non-shared) route automatically attaches the persisted current-render screenshot for refinement, as before', async () => {
		// No queued reference attachments, so the only candidate image is
		// the persisted local current-render screenshot for this exact
		// design/version - isolates the automatic-current-render behavior
		// from the separate explicit-reference-attachment path.
		const controller = makeController({ attachments: [] })
		createOrRefineMock.mockResolvedValue(
			'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
		)
		renderPrompt(controller, true, vi.fn().mockResolvedValue(undefined), {
			isShared: false,
			seedStore: store =>
				seedImageCache(store, {
					'screenshot-existing-design-0': syntheticImage('local-render')
				})
		})

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() => expect(createOrRefineMock).toHaveBeenCalled())

		const [[request]] = createOrRefineMock.mock.calls
		expect(request.images).toEqual([syntheticImage('local-render').url])
	})

	it('a shared route never attaches the persisted local current-render screenshot to createOrRefine, even when a record exists for that exact design/version key', async () => {
		// Shared routes reuse the same design id as the creator's local
		// design, so this seeds exactly the key a shared route would
		// otherwise probe and send outbound.
		const controller = makeController({ attachments: [] })
		createOrRefineMock.mockResolvedValue(
			'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
		)
		renderPrompt(controller, true, vi.fn().mockResolvedValue(undefined), {
			isShared: true,
			seedStore: store =>
				seedImageCache(store, {
					'screenshot-existing-design-0': syntheticImage('creator-local-render')
				})
		})

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() => expect(createOrRefineMock).toHaveBeenCalled())

		const [[request]] = createOrRefineMock.mock.calls
		// No queued reference and the local current-render screenshot must
		// be excluded on a shared route, so no images at all are sent
		// (matches the pre-existing "images: images.length > 0 ? images :
		// undefined" empty-case behavior - not a change from this fix).
		expect(request.images).toBeUndefined()
	})

	it('excludes even a hook-resolved current-render value from createOrRefine on a shared route (request-assembly guard, independent of the hook itself)', async () => {
		// Simulates the hook ever being centralized/shared and accidentally
		// resolving a real value under `isShared` (which the real hook does
		// not do today - see the "defense-in-depth" mock comment above).
		// Prompt's own `clearSession || isShared` guard at the
		// request-assembly boundary must still exclude it.
		setLeakedCurrentRenderOverride([
			syntheticImage('leaked-via-hypothetically-misbehaving-hook'),
			vi.fn().mockResolvedValue(undefined)
		])
		const controller = makeController({ attachments: [] })
		createOrRefineMock.mockResolvedValue(
			'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
		)
		renderPrompt(controller, true, vi.fn().mockResolvedValue(undefined), {
			isShared: true
		})

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() => expect(createOrRefineMock).toHaveBeenCalled())

		const [[request]] = createOrRefineMock.mock.calls
		expect(request.images).toBeUndefined()
	})

	it('a shared route still sends explicitly attached reference screenshots to createOrRefine', async () => {
		const controller = makeController({
			attachments: [makeAttachment('explicit-ref')]
		})
		createOrRefineMock.mockResolvedValue(
			'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
		)
		renderPrompt(controller, true, vi.fn().mockResolvedValue(undefined), {
			isShared: true,
			seedStore: store =>
				seedImageCache(store, {
					'screenshot-existing-design-0': syntheticImage('creator-local-render')
				})
		})

		await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
		await waitFor(() => expect(createOrRefineMock).toHaveBeenCalled())

		const [[request]] = createOrRefineMock.mock.calls
		// Only the explicit reference is sent - never the seeded local
		// current-render screenshot.
		expect(request.images).toEqual([controller.attachments[0].url])
	})

	it('collects every file pasted into the composer, in order, via the shared controller', () => {
		const controller = makeController()
		renderPrompt(controller, true)

		const first = new File(['a'], 'first.png', { type: 'image/png' })
		const second = new File(['b'], 'second.jpg', { type: 'image/jpeg' })
		const clipboardData = {
			items: {
				0: { kind: 'file', getAsFile: () => first },
				1: { kind: 'file', getAsFile: () => second },
				length: 2
			},
			files: []
		} as unknown as DataTransfer

		fireEvent.paste(
			screen.getByPlaceholderText('Ask for changes to the current UI'),
			{ clipboardData }
		)

		expect(controller.addFiles).toHaveBeenCalledWith([first, second])
	})

	it('does not queue files pasted outside the composer', () => {
		const controller = makeController()
		renderPrompt(controller, true)

		const outsider = new File(['a'], 'outsider.png', { type: 'image/png' })
		const clipboardData = {
			items: {
				0: { kind: 'file', getAsFile: () => outsider },
				length: 1
			},
			files: []
		} as unknown as DataTransfer

		// Simulate a paste anywhere else in the app (e.g. an unrelated editor
		// or inspector control). With no global listener, this must have no
		// effect on the shared attachment queue.
		fireEvent.paste(document.body, { clipboardData })

		expect(controller.addFiles).not.toHaveBeenCalled()
	})

	describe('local screenshot history persistence', () => {
		let controller: ScreenshotAttachmentController
		let persistSentAttachments: ReturnType<
			typeof vi.fn<[string, ScreenshotAttachment[]], Promise<void>>
		>

		beforeEach(() => {
			controller = makeController({ removeSentAttachments: vi.fn() })
			persistSentAttachments = vi.fn().mockResolvedValue(undefined)
			createOrRefineMock.mockResolvedValue(
				'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
			)
		})

		const submitSuccessfulRefinement = async () => {
			renderPrompt(controller, true, persistSentAttachments)
			await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
			await waitFor(() =>
				expect(controller.removeSentAttachments).toHaveBeenCalled()
			)
		}

		it('persists sent references before removing them from the queue', async () => {
			const calls: string[] = []
			persistSentAttachments.mockImplementation(async () => {
				calls.push('persist')
			})
			controller.removeSentAttachments = vi.fn(() => {
				calls.push('remove')
			})

			await submitSuccessfulRefinement()

			expect(calls).toEqual(['persist', 'remove'])
			expect(persistSentAttachments).toHaveBeenCalledWith(
				'prompt-attachments:existing-design:1',
				controller.attachments
			)
		})

		it('keeps a successful generation when local history storage fails', async () => {
			persistSentAttachments.mockRejectedValue(
				new Error('Synthetic local storage failure')
			)

			await submitSuccessfulRefinement()

			expect(controller.removeSentAttachments).toHaveBeenCalled()
			await waitFor(() =>
				expect(
					screen.getByText(
						/generated, but its screenshot history could not be saved/i
					)
				).toBeInTheDocument()
			)
		})
	})

	describe('shared route screenshot references', () => {
		let controller: ScreenshotAttachmentController
		let persistSentAttachments: ReturnType<
			typeof vi.fn<[string, ScreenshotAttachment[]], Promise<void>>
		>

		beforeEach(() => {
			controller = makeController({ removeSentAttachments: vi.fn() })
			persistSentAttachments = vi.fn().mockResolvedValue(undefined)
			createOrRefineMock.mockResolvedValue(
				'---\nname: Updated\nemoji: test\n---\n<div>Updated</div>'
			)
		})

		it('shared success removes sent references but does not write to promptAttachmentDB', async () => {
			renderPrompt(controller, true, persistSentAttachments, { isShared: true })
			await userEvent.click(screen.getByRole('button', { name: 'Send prompt' }))
			await waitFor(() =>
				expect(controller.removeSentAttachments).toHaveBeenCalled()
			)
			// References must be removed from the one-shot queue
			expect(controller.removeSentAttachments).toHaveBeenCalledWith(
				controller.attachments.map(a => a.id)
			)
			// But the persistence callback must NOT be called on shared routes
			expect(persistSentAttachments).not.toHaveBeenCalled()
		})
	})
})
