import { convert, createOrRefine, systemPrompt, type Action } from 'api/openai'
import { formatGenerationError } from 'api/errors'
import ScreenshotAttachments from 'components/ScreenshotAttachments'
import { Tooltip, TooltipContent, TooltipTrigger } from 'components/ui/tooltip'
import { useThrottle, useVersion } from 'hooks'
import { useLocalScreenshotState } from 'hooks/useLocalScreenshotState'
import type { ScreenshotAttachmentController } from 'hooks/useScreenshotAttachments'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { EXAMPLES } from 'lib/constants'
import { newChapter, parseMarkdown } from 'lib/markdown'
import {
	filesFromDataTransfer,
	promptAttachmentKey,
	selectPromptImages,
	selectSentReferences
} from 'lib/screenshots'
import { cn } from 'lib/utils'
import { ArrowUpIcon, ImageIcon, RefreshCwIcon } from 'lucide-react'
import { nanoid } from 'nanoid'
import {
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState
} from 'react'
import { Form, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
	ItemWrapper,
	cleanUiState,
	commentsAtom,
	convertFrameworkAtom,
	draggingAtom,
	facetsAtom,
	historyAtomFamily,
	historyIdsAtom,
	historySidebarStateAtom,
	inspectorEnabledAtom,
	modelAtom,
	modelImageConstraintsAtom,
	modelSupportsImagesAtom,
	promptAttachmentDB,
	temperatureAtom,
	uiStateAtom,
	useSaveHistory
} from 'state'
import type { ScreenshotAttachment } from 'state'
import CurrentUIContext from './CurrentUiContext'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'

export default function Prompt({
	isEditing,
	imageUploadRef,
	screenshotController,
	persistSentAttachments,
	isShared = false
}: {
	isEditing: boolean
	imageUploadRef: React.RefObject<HTMLInputElement>
	screenshotController: ScreenshotAttachmentController
	// Narrow injectable dependency so tests can make persistence
	// deterministic without touching the real local MiniDb/IndexedDB.
	persistSentAttachments?: (
		key: string,
		attachments: ScreenshotAttachment[]
	) => Promise<void>
	// Shared/public routes reuse the same design id as the creator's local
	// design. When true, the persisted local current-render screenshot
	// (`imageDB`'s `screenshot-{id}-{versionIdx}` key) must never be read
	// or automatically attached to an outbound `createOrRefine` request -
	// see `useLocalScreenshotState` below.
	isShared?: boolean
}) {
	const currentUI = useContext(CurrentUIContext)
	const params = useParams()
	const [searchParams, setSearchParams] = useSearchParams()

	const navigation = useNavigate()
	const id = params.id ?? 'new'
	const [item, setItem] = useAtom(historyAtomFamily({ id }))
	const wrappedItem = useMemo(
		() => new ItemWrapper(item, setItem),
		[item, setItem]
	)
	const [versionIdx, updateVersion] = useVersion(wrappedItem)
	const html = wrappedItem.pureHTML(versionIdx)

	const queryRef = useRef<HTMLTextAreaElement>(null)
	const nextExampleRef = useRef<NodeJS.Timeout>()
	const {
		attachments,
		notice,
		addFiles,
		removeAttachment,
		removeSentAttachments
	} = screenshotController
	const [inspectorEnabled, setInspectorEnabled] = useAtom(inspectorEnabledAtom)
	const [convertFramework, setConvertFramework] = useAtom(convertFrameworkAtom)
	const [sidebarState, setSidebarState] = useAtom(historySidebarStateAtom)
	const modelSupportsImages = useAtomValue(modelSupportsImagesAtom)
	const modelImageConstraints = useAtomValue(modelImageConstraintsAtom)
	const [comments, setComments] = useAtom(commentsAtom)
	const [currentRender] = useLocalScreenshotState(id, versionIdx, isShared)
	const uiState = useAtomValue(uiStateAtom)
	const dragging = useAtomValue(draggingAtom)
	const { rendering, annotatedHTML } = uiState
	const facets = useAtomValue(facetsAtom)
	const [historyWarning, setHistoryWarning] = useState<string | undefined>()

	const model = useAtomValue(modelAtom)
	const temperature = useAtomValue(temperatureAtom)
	const saveHistory = useSaveHistory()
	const [example, setExample] = useState<string>(EXAMPLES[0])
	const [bufferedExample, setBufferedExample] = useState<string>('')
	const setHistoryIds = useSetAtom(historyIdsAtom)
	const [liveMarkdown, setLiveMarkdown] = useState(item.markdown ?? '')
	const throttledMD = useThrottle(liveMarkdown)
	const newComponent = useCallback(
		(prompt: string, clear = true) => {
			// New state management
			const newId = nanoid()
			historyAtomFamily({ id: newId, prompt, createdAt: new Date() })
			setHistoryIds(prev => [newId, ...prev])
			navigation(`/ai/${newId}?gen=1&clear=${clear}`)
		},
		[navigation, setHistoryIds]
	)
	const [isFocused, setIsFocused] = useState(false)
	const [animate, setAnimate] = useState(false)
	const [textareaHeight, setTextareaHeight] = useState<number | undefined>()

	const action: Action = isEditing ? 'refine' : 'create'
	// Save our streamed markdown
	const saveMarkdown = useCallback(
		(final: string) => {
			// The empty markdown check is rather important, without it we get into an
			// Infinite re-render
			if (final.trim() !== '') {
				setItem(it => ({
					...it,
					markdown: (it.markdown ?? '') + final
				}))
				saveHistory()
			}
		},
		[saveHistory, setItem]
	)
	// The production setter for the local, display-only sent-attachment
	// history. Tests inject `persistSentAttachments` instead so persistence
	// is deterministic and never touches the real MiniDb/IndexedDB. Memoized
	// so its identity stays stable across renders (it's a dependency of the
	// `streamResponse` and annotation-submit callbacks below).
	const setPromptAttachments = useSetAtom(promptAttachmentDB.set)
	const saveSentAttachments = useCallback(
		(key: string, sentAttachments: ScreenshotAttachment[]) =>
			persistSentAttachments
				? persistSentAttachments(key, sentAttachments)
				: setPromptAttachments(key, sentAttachments),
		[persistSentAttachments, setPromptAttachments]
	)
	const streamResponse = useCallback(
		(
			query: string,
			existingHTML?: string,
			clearSession = false,
			referenceAttachments: readonly ScreenshotAttachment[] = []
		) => {
			// Reset our search params to ensure we're at a new version
			setSearchParams(new URLSearchParams(), {
				preventScrollReset: true,
				replace: true
			})
			updateVersion(-1)
			setHistoryWarning(undefined)
			currentUI.emit('ui-state', {
				...cleanUiState,
				rendering: true,
				prompt: query
			})
			currentUI.emit('iframe-reset', {})
			// Only the reference attachments that actually fit within the
			// current constraints' reference-first policy are sent (and thus
			// eligible for removal on success) — this can be a strict subset
			// of the snapshotted `referenceAttachments` if capacity/support
			// changed since they were queued.
			const sentReferences = modelSupportsImages
				? selectSentReferences(referenceAttachments, modelImageConstraints)
				: []
			// Defense-in-depth: even though useLocalScreenshotState already
			// substitutes an in-memory-only atom on shared routes, guard the
			// request-assembly boundary explicitly so the auto-attached
			// current render can never be sent from a shared route, even if
			// that hook is ever centralized/shared across components.
			const images = modelSupportsImages
				? selectPromptImages(
						referenceAttachments,
						clearSession || isShared ? undefined : currentRender?.url,
						modelImageConstraints
					)
				: []
			// Captured before the request starts so a mid-flight version
			// change elsewhere can't shift which version this send's local
			// history record is filed under.
			const targetVersionIdx =
				action === 'create' ? 0 : wrappedItem.latestVersion + 1
			createOrRefine(
				{
					query,
					model,
					action,
					systemPrompt,
					html: clearSession ? undefined : existingHTML,
					images: images.length > 0 ? images : undefined,
					temperature
				},
				md => {
					setLiveMarkdown(prevMD => (prevMD || '') + md)
				}
			)
				.then(async final => {
					let historyFailureMessage: string | undefined
					if (sentReferences.length > 0) {
						if (!isShared) {
							try {
								await saveSentAttachments(
									promptAttachmentKey(id, targetVersionIdx),
									[...sentReferences]
								)
							} catch {
								// A local-history write failure must never undo or retry
								// an already-successful generation, and must never leak
								// raw exception details or attachment data to the UI.
								historyFailureMessage =
									'The design was generated, but its screenshot history could not be saved.'
							}
						}
						removeSentAttachments(
							sentReferences.map(attachment => attachment.id)
						)
					}
					setLiveMarkdown(final)
					setHistoryWarning(historyFailureMessage)
					// A history-save warning is surfaced only via the dedicated
					// historyWarning banner above, never via uiState.error, which
					// drives the generation error overlay and must stay clear on
					// an otherwise-successful generation.
					currentUI.emit('ui-state', {
						rendering: false,
						error: undefined
					})
					// TODO: make sure unsplash runs here
					saveMarkdown(final)
					if (queryRef.current) {
						queryRef.current.value = ''
					}
					// SetLLMHidden(true)
				})
				.catch((error: unknown) => {
					setLiveMarkdown('')
					console.error(error)
					let message = formatGenerationError(error)
					// Ollama vision error
					if (
						message.includes('Object of type bytes is not JSON serializable')
					) {
						message =
							'OpenUI currently only supports llava or moondream vision models from Ollama'
					}
					currentUI.emit('ui-state', {
						rendering: false,
						error: message
					})
				})
		},
		[
			setSearchParams,
			updateVersion,
			currentUI,
			modelSupportsImages,
			currentRender,
			modelImageConstraints,
			model,
			action,
			temperature,
			saveMarkdown,
			removeSentAttachments,
			saveSentAttachments,
			wrappedItem,
			id,
			isShared
		]
	)

	const randomExample = useCallback((existingExample: string) => {
		let ex = EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)]
		while (ex === existingExample) {
			ex = EXAMPLES[Math.floor(Math.random() * EXAMPLES.length)]
		}
		setExample(ex)
		setBufferedExample(ex.slice(0, 1))
	}, [])

	// This effect is called when rendering a new component.
	// CAUTION: mucking with the deps here is a recipe for disaster,
	// We don't want this getting called twice in fast succession
	useEffect(() => {
		// TODO: not sure if we want this searchParam trash
		const clear = searchParams.get('clear') === 'true'
		const gen = searchParams.get('gen') === '1'
		if (id !== 'new' && gen && !rendering) {
			streamResponse(item.prompt, undefined, clear, [...attachments])
		} else if (id === 'new') {
			// Reset our examples
			randomExample(example)
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [item.prompt, id])

	useEffect(() => {
		if (searchParams.get('regen') === '1') {
			setLiveMarkdown('')
			let { prompt } = item
			const useMore = facets.length !== 1 || !facets.some(f => f.endsWith('er'))
			prompt = `Let's make this ${useMore && 'more'} ${facets.length > 0 ? facets.sort().join(' and ') : 'interesting'}.`
			// TODO: ripe for prompt engineering!
			setItem(it => ({
				...it,
				markdown: it.markdown + newChapter(prompt)
			}))
			saveHistory()
			// Automated regeneration never sends attachment references.
			streamResponse(prompt, wrappedItem.pureHTML(versionIdx), false, [])
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [searchParams.get('regen')])

	useEffect(() => {
		setIsFocused(dragging)
	}, [dragging])

	// Throttled updates of HTML when liveMarkdown changes
	useEffect(() => {
		try {
			if (!liveMarkdown || params.id === 'new') {
				return
			}
			// TODO: maybe pass down html and skip parsing?
			// We pop the last line to avoid re-rendering long lines
			let md = liveMarkdown
			if (rendering) {
				md = liveMarkdown.split('\n').slice(0, -1).join('\n')
			}
			// TODO: could memoize this
			const result = parseMarkdown(md, undefined, rendering)
			if (result.html) {
				// TODO: this is getting called three times on render, refactor
				setItem(it => ({ ...it, ...result }))
				currentUI.emit('ui-state', {
					pureHTML: result.html,
					rendering,
					error: undefined
				})
			} else if (!rendering) {
				currentUI.emit('ui-state', {
					rendering: false,
					error: `No HTML in LLM response, received: \n${liveMarkdown}`
				})
			}
		} catch (error) {
			setItem(it => ({ ...it, name: 'Error' }))
			currentUI.emit('ui-state', {
				rendering: false,
				error: 'Error parsing response, see console.'
			})
			console.error(error)
		}
		// We only key off throttledMD while referencing markdown
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [throttledMD])

	const onSubmit = useCallback(
		(e: React.FormEvent | React.KeyboardEvent) => {
			if (sidebarState === 'history') {
				setSidebarState('closed')
			}
			setLiveMarkdown('')
			e.preventDefault()

			let query = queryRef.current?.value.trim() ?? ''
			const hasAttachments = attachments.length > 0
			if (!hasAttachments && query === '') {
				query = example
			}
			if (!hasAttachments && query === '') {
				return
			}

			if (action === 'create') {
				// Keep the attachments queued; they travel with the new component
				newComponent(query, !hasAttachments)
				return
			}
			// Copy the current queue so a mid-flight addition/removal doesn't
			// change what this specific request sends or later removes.
			const referenceAttachments = [...attachments]
			setItem(it => ({
				...it,
				markdown: it.markdown + newChapter(query),
				prompts: [...(it.prompts ?? [it.prompt]), query]
			}))
			saveHistory()
			streamResponse(query, html, false, referenceAttachments)
		},
		[
			action,
			example,
			html,
			newComponent,
			attachments,
			setItem,
			saveHistory,
			streamResponse,
			setSidebarState,
			sidebarState
		]
	)

	// Convert HTML to a framework
	useEffect(() => {
		if (!convertFramework) {
			return
		}
		const toFramework = convertFramework
		setConvertFramework(undefined)
		currentUI.emit('ui-state', { rendering: true, error: undefined })
		const curComponents = item.components ?? {}
		convert(
			{
				model,
				framework: toFramework,
				html: html ?? '',
				temperature
			},
			md => {
				setItem(it => {
					if (curComponents[toFramework] === undefined) {
						curComponents[toFramework] = ''
					}
					curComponents[toFramework] += md
					return { ...it, components: { ...curComponents } }
				})
			}
		)
			.then(() => {
				saveHistory()
				currentUI.emit('ui-state', { rendering: false })
			})
			.catch((error: unknown) => {
				console.error(error)
				currentUI.emit('ui-state', {
					rendering: false,
					error: (error as Error).message
				})
			})
	}, [
		convertFramework,
		setItem,
		saveHistory,
		setConvertFramework,
		item.components,
		html,
		model,
		temperature,
		currentUI
	])

	// Auto submit for annotations
	useEffect(() => {
		// TODO: get rid of unsplash here
		if (annotatedHTML !== '') {
			setItem(it => ({
				...it,
				markdown:
					it.markdown + newChapter(comments.at(-1) ?? 'Edit from comment')
			}))
			setComments([])
			// Automated annotation submissions never send attachment references.
			streamResponse('', annotatedHTML, false, [])
		}
	}, [annotatedHTML, comments, setComments, setItem, streamResponse])

	// Random example on mount
	useEffect(() => {
		randomExample('')
		if (document.activeElement === queryRef.current) {
			setIsFocused(true)
		}
	}, [randomExample])

	// New random example in 10 seconds
	useEffect(() => {
		if (isEditing) {
			clearTimeout(nextExampleRef.current)
		} else if (queryRef.current?.value === '') {
			nextExampleRef.current = setTimeout(() => {
				setTextareaHeight(undefined)
				randomExample(example)
			}, 10_000)
			setAnimate(true)
			setTimeout(() => setAnimate(false), 1000)
		}
		return () => clearTimeout(nextExampleRef.current)
	}, [randomExample, example, isEditing])

	useEffect(() => {
		if (isEditing) {
			setTextareaHeight(undefined)
			return
		}
		if (bufferedExample.length < example.length) {
			const minTime = 5
			const maxTime = 80
			const randomTime =
				Math.floor(Math.random() ** 2 * (maxTime - minTime + 1)) + minTime
			setTimeout(
				() => setBufferedExample(prev => example.slice(0, prev.length + 1)),
				randomTime
			)
			const { scrollHeight, clientHeight } = queryRef.current ?? {
				scrollHeight: 0,
				clientHeight: 0
			}
			if (scrollHeight > clientHeight) {
				setTextareaHeight(scrollHeight)
			} else if (scrollHeight !== clientHeight) {
				setTextareaHeight(undefined)
			}
		}
	}, [example, bufferedExample, isEditing])

	return (
		<>
			<ScreenshotAttachments
				attachments={attachments}
				notice={notice}
				onRemove={removeAttachment}
			/>
			{historyWarning ? (
				<p
					role='status'
					className='mx-auto w-full max-w-full px-2 text-center text-xs text-muted-foreground md:w-full lg:w-10/12'
				>
					{historyWarning}
				</p>
			) : undefined}
			<div
				id='llm-input'
				className={cn(
					`z-0 mx-auto my-4 flex w-full max-w-full justify-center rounded-full bg-muted px-4 py-3 align-middle transition-all md:w-full lg:w-10/12`,
					isFocused ? 'border-2 border-primary bg-white dark:bg-muted' : ''
				)}
			>
				<Form
					onSubmit={onSubmit}
					className={cn(
						'flex min-h-16 w-full items-center justify-center',
						isEditing ? 'min-h-8' : ''
					)}
				>
					<input
						ref={imageUploadRef}
						id='file-input'
						type='file'
						className='hidden'
						accept='image/png,image/jpeg'
						multiple
						aria-label='Choose screenshots'
						onChange={event => {
							const files = Array.from(event.target.files ?? [])
							void addFiles(files)
							event.target.value = ''
						}}
					/>
					{!isEditing && (
						<Button
							className='mx-4 h-6 w-6 flex-none rounded-full border-none bg-transparent'
							variant='outline'
							size='icon'
							type='button'
							onClick={() => {
								clearTimeout(nextExampleRef.current)
								randomExample(example)
							}}
						>
							<RefreshCwIcon
								strokeWidth='1'
								className={`${animate ? 'animate-rotate-180' : ''} h-5 w-5`}
							/>
						</Button>
					)}
					<Textarea
						name='query'
						rows={Math.floor(textareaHeight ? textareaHeight / 33 : 1)}
						className={
							/* TODO: make this width calculation dynamic */
							cn(
								'my-auto max-h-[130px] flex-1 resize-none items-center justify-center overflow-y-hidden rounded-none align-middle text-lg placeholder:text-lg',
								'border-none bg-muted outline-none ring-0 transition-all focus-visible:bg-white focus-visible:ring-0 focus-visible:ring-offset-0 dark:focus-visible:bg-muted'
							)
						}
						style={{
							height: textareaHeight ? `${textareaHeight}px` : undefined
						}}
						onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => {
							const { scrollHeight, clientHeight, value } = e.target
							if (scrollHeight > clientHeight) {
								setTextareaHeight(scrollHeight)
							} else if (scrollHeight !== clientHeight) {
								setTextareaHeight(undefined)
							}
							if (value === '') {
								randomExample(example)
							} else {
								clearTimeout(nextExampleRef.current)
								if (value.length === 1) {
									setTextareaHeight(undefined)
								}
							}
						}}
						onFocus={() => {
							setIsFocused(true)
						}}
						onBlur={() => {
							setIsFocused(false)
						}}
						placeholder={
							isEditing
								? 'Ask for changes to the current UI'
								: attachments.length > 0
									? 'Describe the screenshot you uploaded (Optional)'
									: bufferedExample
						}
						ref={queryRef}
						onKeyDown={(e: React.KeyboardEvent) => {
							if (e.key === 'Enter') {
								onSubmit(e)
								e.preventDefault()
							}
						}}
						onPaste={(e: React.ClipboardEvent<HTMLTextAreaElement>) => {
							// Attachment ingestion is scoped to this composer so that
							// pasting anywhere else in the app cannot silently queue
							// screenshots. Gated on model support so no-vision models
							// never attempt to enqueue pasted images.
							if (!modelSupportsImages || !e.clipboardData) return
							const files = filesFromDataTransfer(e.clipboardData)
							if (files.length > 0) {
								void addFiles(files)
							}
						}}
					/>
					<div className='flex items-center'>
						{modelSupportsImages ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										aria-label='Attach screenshots'
										className='mr-2 h-8 w-8 flex-none rounded-full border-none bg-transparent'
										variant='outline'
										size='icon'
										type='button'
										onClick={() => imageUploadRef.current?.click()}
									>
										<ImageIcon strokeWidth={1} className='h-5 w-5' />
									</Button>
								</TooltipTrigger>
								<TooltipContent>
									Upload screenshots of a web page you want to replicate
								</TooltipContent>
							</Tooltip>
						) : undefined}
						{isEditing ? (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										onClick={() => {
											// TODO: likely sync the state
											setInspectorEnabled(!inspectorEnabled)
										}}
										size='icon'
										variant='ghost'
										type='button'
										className={cn(
											'h-8 w-8 flex-none bg-transparent',
											inspectorEnabled
												? 'border-1 rounded-full border-primary text-white'
												: ''
										)}
									>
										<svg
											className='h-5 w-5'
											width='24'
											height='24'
											viewBox='0 0 24 24'
											strokeWidth={1}
											fill='none'
											xmlns='http://www.w3.org/2000/svg'
										>
											<path
												fillRule='evenodd'
												clipRule='evenodd'
												d='M2.89661 3.15265C2.83907 2.99331 2.99331 2.83907 3.15265 2.89661L21.5721 9.5481C22.0611 9.72467 22.1094 10.3972 21.6507 10.6418L14.7396 14.3278C14.5645 14.4212 14.4212 14.5645 14.3278 14.7396L10.6418 21.6507C10.3972 22.1094 9.72467 22.0611 9.5481 21.5722L2.89661 3.15265ZM5.24811 5.24811L10.2712 19.1582L13.2191 13.6309C13.3125 13.4558 13.4558 13.3125 13.6309 13.2191L19.1582 10.2712L5.24811 5.24811Z'
												fill='currentColor'
											/>
										</svg>
									</Button>
								</TooltipTrigger>
								<TooltipContent>Select elements in the HTML</TooltipContent>
							</Tooltip>
						) : undefined}
						{rendering ? (
							<div className='rendering h-8 w-8 flex-none animate-spin rounded-full bg-gradient-to-r from-purple-500 via-pink-500 to-red-500' />
						) : (
							<Button
								aria-label='Send prompt'
								className={cn(
									'mr-4 h-8 w-8 flex-none rounded-full border-none bg-muted hover:bg-primary hover:text-white',
									isFocused
										? 'border-1 border-primary bg-primary/20 text-primary'
										: ''
								)}
								variant='outline'
								size='icon'
								type='submit'
							>
								<ArrowUpIcon strokeWidth={2} className='h-5 w-5' />
							</Button>
						)}
					</div>
				</Form>
			</div>
		</>
	)
}
