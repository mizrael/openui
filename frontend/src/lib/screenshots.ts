import { atom } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { nanoid } from 'nanoid'
import type { ModelImageConstraints } from 'api/models'
import { resizeImage } from 'lib/utils'
import { modelImageConstraintsAtom } from 'state'
import type { Image, ScreenshotAttachment } from 'state'

export type ScreenshotRejectionCode =
	| 'unsupported-type'
	| 'unsupported-output-type'
	| 'too-large'
	| 'processing-failed'
	| 'limit'

export interface ScreenshotRejection {
	sourceName: string
	code: ScreenshotRejectionCode
}

export interface ScreenshotIngestionResult {
	accepted: ScreenshotAttachment[]
	rejected: ScreenshotRejection[]
}

export type ScreenshotProcessor = (file: File) => Promise<Image>

const ACCEPTED_SOURCE_MEDIA_TYPES = new Set(['image/jpeg', 'image/png'])

export function dataUrlByteLength(dataURL: string): number {
	const comma = dataURL.indexOf(',')
	if (comma < 0) throw new Error('Screenshot data URL is malformed.')
	const payload = dataURL.slice(comma + 1)
	const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
	return Math.floor((payload.length * 3) / 4) - padding
}

function mediaTypeFromDataURL(dataURL: string): string {
	const match = /^data:([^;,]+);base64,/.exec(dataURL)
	if (!match) throw new Error('Screenshot data URL is malformed.')
	return match[1]
}

function readFileAsDataURL(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader()
		reader.addEventListener('load', () => resolve(String(reader.result)))
		reader.addEventListener('error', () =>
			reject(new Error(`Could not read ${file.name}.`))
		)
		reader.readAsDataURL(file)
	})
}

export async function processScreenshotFile(file: File): Promise<Image> {
	return resizeImage(await readFileAsDataURL(file), 1024)
}

export async function ingestScreenshotFiles(
	files: readonly File[],
	constraints: ModelImageConstraints,
	availableSlots: number,
	processFile: ScreenshotProcessor = processScreenshotFile
): Promise<ScreenshotIngestionResult> {
	const results = await Promise.all(
		files.map(async file => {
			if (!ACCEPTED_SOURCE_MEDIA_TYPES.has(file.type)) {
				return {
					rejection: {
						sourceName: file.name,
						code: 'unsupported-type' as const
					}
				}
			}
			try {
				const image = await processFile(file)
				const mediaType = mediaTypeFromDataURL(image.url)
				const encodedSize = dataUrlByteLength(image.url)
				if (!constraints.supportedMediaTypes.includes(mediaType)) {
					return {
						rejection: {
							sourceName: file.name,
							code: 'unsupported-output-type' as const
						}
					}
				}
				if (
					constraints.maxPromptImageSize !== null &&
					encodedSize > constraints.maxPromptImageSize
				) {
					return {
						rejection: {
							sourceName: file.name,
							code: 'too-large' as const
						}
					}
				}
				return {
					attachment: {
						...image,
						id: nanoid(),
						sourceName: file.name,
						mediaType,
						encodedSize
					}
				}
			} catch {
				return {
					rejection: {
						sourceName: file.name,
						code: 'processing-failed' as const
					}
				}
			}
		})
	)

	const valid = results.flatMap(result =>
		result.attachment ? [result.attachment] : []
	)
	const accepted = valid.slice(0, Math.max(0, availableSlots))
	const rejected: ScreenshotRejection[] = results.flatMap(result =>
		result.rejection ? [result.rejection] : []
	)
	rejected.push(
		...valid.slice(accepted.length).map(item => ({
			sourceName: item.sourceName,
			code: 'limit' as const
		}))
	)
	return { accepted, rejected }
}

const PROMPT_ATTACHMENT_PREFIX = 'prompt-attachments:'

/**
 * Stable key for the display-only local history of screenshots sent with a
 * specific design/version pair.
 */
export function promptAttachmentKey(
	designId: string,
	versionIdx: number
): string {
	return `${PROMPT_ATTACHMENT_PREFIX}${designId}:${versionIdx}`
}

/**
 * Filters a list of `promptAttachmentDB` keys down to only the ones owned by
 * a specific design, so design deletion never touches other designs' local
 * history.
 */
export function promptAttachmentKeysForDesign(
	keys: readonly string[],
	designId: string
): string[] {
	const prefix = `${PROMPT_ATTACHMENT_PREFIX}${designId}:`
	return keys.filter(key => key.startsWith(prefix))
}

/**
 * Deletes every local attachment-history record owned by a design. Used when
 * the design itself is deleted so no orphaned local history remains.
 */
export async function deletePromptAttachmentHistory(
	keys: readonly string[],
	designId: string,
	deleteItem: (key: string) => Promise<void>
): Promise<void> {
	await Promise.all(
		promptAttachmentKeysForDesign(keys, designId).map(key => deleteItem(key))
	)
}

/**
 * Deletes a design's local attachment history and only then finalizes the
 * rest of the design removal (history/localStorage removal, navigation,
 * etc). This makes design deletion transactional from the user's
 * perspective: if attachment-history deletion fails, `finalizeRemoval` is
 * never called, so the design stays visible/recoverable instead of
 * disappearing from local history while its screenshots remain orphaned in
 * IndexedDB.
 */
export async function deleteDesignWithAttachmentHistory(
	keys: readonly string[],
	designId: string,
	deleteItem: (key: string) => Promise<void>,
	finalizeRemoval: () => void
): Promise<void> {
	await deletePromptAttachmentHistory(keys, designId, deleteItem)
	finalizeRemoval()
}

export function filesFromDataTransfer(dataTransfer: DataTransfer): File[] {
	const itemFiles: File[] = []
	for (let index = 0; index < dataTransfer.items.length; index += 1) {
		const item = dataTransfer.items[index]
		if (item.kind === 'file') {
			const file = item.getAsFile()
			if (file) itemFiles.push(file)
		}
	}
	return itemFiles.length > 0 ? itemFiles : Array.from(dataTransfer.files)
}

export function reconcileScreenshotAttachments(
	attachments: readonly ScreenshotAttachment[],
	constraints: ModelImageConstraints
): { kept: ScreenshotAttachment[]; removed: ScreenshotAttachment[] } {
	const keepCount = constraints.supportsImages ? constraints.maxPromptImages : 0
	return {
		kept: attachments.slice(0, keepCount),
		removed: attachments.slice(keepCount)
	}
}

/**
 * Returns the number of image slots still available in the queue given the
 * current constraints. Returns 0 when images are not supported or the queue
 * is already full (or overflowing from a previous constraint change).
 */
export function availableImageSlots(
	constraints: ModelImageConstraints,
	queueLength: number
): number {
	if (!constraints.supportsImages) return 0
	return Math.max(0, constraints.maxPromptImages - queueLength)
}

/**
 * Returns true when a chapter version string is a point version (contains a
 * dot), e.g. "1.1". Returns false for whole-number versions, e.g. "1".
 *
 * Used by CodeEditor's buffered autosave to guard against calling editChapter
 * while an async insertion migration is still in flight: the autosave must
 * only proceed once finalize() has updated versionIdx to the new point version.
 */
export function isPointVersion(version: string): boolean {
	return version.includes('.')
}

export interface MigrationGuard {
	/** Acquires the lock. Returns true on first acquisition, false if already held. */
	acquire(): boolean
	/** Releases the lock so the next caller may acquire it. */
	release(): void
}

/**
 * Creates a simple non-reentrant guard for the async insertion migration in
 * CodeEditor. Acquire synchronously before the first await; release in a
 * `finally` block so both success and failure paths unlock, allowing retries.
 *
 * Prevents two concurrent migrations from corrupting promptAttachmentDB when
 * the user re-focuses the editor before the first migration finalizes.
 */
export function createMigrationGuard(): MigrationGuard {
	let inFlight = false
	return {
		acquire(): boolean {
			if (inFlight) return false
			inFlight = true
			return true
		},
		release(): void {
			inFlight = false
		}
	}
}

/**
 * The reference attachments that actually fit within the current constraints'
 * reference-first policy, i.e. the prefix of `references` that
 * `selectPromptImages` will include in the outgoing request. Kept as a single
 * source of truth so callers can derive exactly which reference IDs were
 * sent (for post-request removal) without re-implementing the slicing rule.
 */
export function selectSentReferences(
	references: readonly ScreenshotAttachment[],
	constraints: ModelImageConstraints
): ScreenshotAttachment[] {
	if (!constraints.supportsImages) return []
	return references.slice(0, constraints.maxPromptImages)
}

export function selectPromptImages(
	references: readonly ScreenshotAttachment[],
	currentRender: string | undefined,
	constraints: ModelImageConstraints
): string[] {
	const images = selectSentReferences(references, constraints).map(
		reference => reference.url
	)
	if (currentRender && images.length < constraints.maxPromptImages) {
		images.push(currentRender)
	}
	return images
}

const CODE_DESCRIPTIONS: Partial<Record<ScreenshotRejectionCode, string>> = {
	'unsupported-type': 'unsupported file type',
	'unsupported-output-type':
		'image could not be converted to a supported format',
	'too-large': 'file too large',
	'processing-failed': 'could not be processed'
}

export function formatRejectionNotice(
	rejections: readonly ScreenshotRejection[],
	constraints?: ModelImageConstraints
): string | undefined {
	if (rejections.length === 0) return undefined
	const counts: Partial<Record<ScreenshotRejectionCode, number>> = {}
	for (const r of rejections) {
		counts[r.code] = (counts[r.code] ?? 0) + 1
	}
	const parts = (
		Object.entries(counts) as [ScreenshotRejectionCode, number][]
	).map(([code, count]) => {
		if (code === 'limit') {
			if (constraints) {
				return `${count} exceeded the ${constraints.modelName} limit of ${constraints.maxPromptImages} image(s)`
			}
			return `${count} exceeded the image limit`
		}
		const desc = CODE_DESCRIPTIONS[code] ?? code
		return `${count} ${desc}`
	})
	return `${rejections.length} file(s) were not added: ${parts.join(', ')}.`
}

/**
 * Atomically appends validated candidates to the queue, capping against the
 * latest queue length and constraints at commit time. Returns the rejections
 * that arose at commit (overflow or no-vision), without exposing file data.
 */
export const commitScreenshotAttachmentsAtom = atom(
	null,
	(
		get,
		set,
		{
			queueAtom,
			candidates
		}: {
			queueAtom: PrimitiveAtom<ScreenshotAttachment[]>
			candidates: ScreenshotAttachment[]
		}
	): ScreenshotRejection[] => {
		const constraints = get(modelImageConstraintsAtom)
		const current = get(queueAtom)
		if (!constraints.supportsImages) {
			return candidates.map(c => ({
				sourceName: c.sourceName,
				code: 'limit' as const
			}))
		}
		const available = Math.max(0, constraints.maxPromptImages - current.length)
		const toAdd = candidates.slice(0, available)
		const overflow = candidates.slice(available)
		if (toAdd.length > 0) {
			set(queueAtom, [...current, ...toAdd])
		}
		return overflow.map(c => ({
			sourceName: c.sourceName,
			code: 'limit' as const
		}))
	}
)

/**
 * Atomically reads the latest queue and constraints, trims to the allowed
 * count, and returns the removed items so the caller can produce a notice.
 */
export const reconcileScreenshotAttachmentsAtom = atom(
	null,
	(
		get,
		set,
		{ queueAtom }: { queueAtom: PrimitiveAtom<ScreenshotAttachment[]> }
	): { removed: ScreenshotAttachment[] } => {
		const constraints = get(modelImageConstraintsAtom)
		const current = get(queueAtom)
		const { kept, removed } = reconcileScreenshotAttachments(
			current,
			constraints
		)
		if (removed.length > 0) {
			set(queueAtom, kept)
		}
		return { removed }
	}
)

export interface AttachmentHistoryMigrationOps {
	getItem: (key: string) => Promise<ScreenshotAttachment[] | undefined>
	setItem: (key: string, value: ScreenshotAttachment[]) => Promise<void>
	deleteItem: (key: string) => Promise<void>
	finalize: () => void
}

/**
 * Migrates `promptAttachmentDB` records when version `deletedVersionIdx` is
 * removed from a design. Every key whose version index is greater than
 * `deletedVersionIdx` is shifted down by one; the old final key is deleted.
 * `ops.finalize` (which should call `deleteChapter` + `saveHistory`) is
 * called only after all storage writes succeed. On partial failure the
 * original records are restored; if rollback itself fails both errors are
 * surfaced as an `AggregateError`.
 */
export async function migratePromptAttachmentHistoryForDeletion(
	designId: string,
	deletedVersionIdx: number,
	versionsBeforeDeletion: number,
	ops: AttachmentHistoryMigrationOps
): Promise<void> {
	// Snapshot every key that will be touched for rollback
	const backup = new Map<string, ScreenshotAttachment[] | undefined>()
	for (let i = deletedVersionIdx; i < versionsBeforeDeletion; i++) {
		const key = promptAttachmentKey(designId, i)
		backup.set(key, await ops.getItem(key))
	}

	try {
		// Shift surviving keys: each surviving index i+1 moves to i
		for (let i = deletedVersionIdx; i < versionsBeforeDeletion - 1; i++) {
			const nextVal = await ops.getItem(promptAttachmentKey(designId, i + 1))
			if (nextVal !== undefined) {
				await ops.setItem(promptAttachmentKey(designId, i), nextVal)
			} else {
				await ops.deleteItem(promptAttachmentKey(designId, i))
			}
		}
		// Remove the now-vacated final key
		await ops.deleteItem(
			promptAttachmentKey(designId, versionsBeforeDeletion - 1)
		)
	} catch (migrationErr) {
		const rollbackErrors: unknown[] = []
		for (const [key, value] of backup) {
			try {
				if (value !== undefined) {
					await ops.setItem(key, value)
				} else {
					await ops.deleteItem(key)
				}
			} catch (rollbackErr) {
				rollbackErrors.push(rollbackErr)
			}
		}
		if (rollbackErrors.length > 0) {
			throw new AggregateError(
				[migrationErr, ...rollbackErrors],
				'Attachment history migration and rollback both failed'
			)
		}
		throw migrationErr
	}

	ops.finalize()
}

/**
 * Migrates `promptAttachmentDB` records when a new point version is inserted
 * at `insertedVersionIdx`. Every existing record from `insertedVersionIdx`
 * to `versionsBeforeInsertion - 1` is shifted up by one (processed tail-to-
 * head to avoid overwriting); the inserted slot is left empty.
 * `ops.finalize` (which should call `editChapter` + `saveHistory`) is called
 * only after all storage writes succeed. On partial failure the original
 * records are restored; if rollback itself fails both errors are surfaced as
 * an `AggregateError`.
 */
export async function migratePromptAttachmentHistoryForInsertion(
	designId: string,
	insertedVersionIdx: number,
	versionsBeforeInsertion: number,
	ops: AttachmentHistoryMigrationOps
): Promise<void> {
	// Snapshot every key that will be touched for rollback:
	// indices insertedVersionIdx through versionsBeforeInsertion (the new tail key).
	const backup = new Map<string, ScreenshotAttachment[] | undefined>()
	for (let i = insertedVersionIdx; i <= versionsBeforeInsertion; i++) {
		const key = promptAttachmentKey(designId, i)
		backup.set(key, await ops.getItem(key))
	}

	try {
		// Shift records from tail to head to avoid overwriting unread source values:
		// key(i) → key(i+1) for i from versionsBeforeInsertion-1 downto insertedVersionIdx
		for (let i = versionsBeforeInsertion - 1; i >= insertedVersionIdx; i--) {
			const val = await ops.getItem(promptAttachmentKey(designId, i))
			if (val !== undefined) {
				await ops.setItem(promptAttachmentKey(designId, i + 1), val)
			} else {
				await ops.deleteItem(promptAttachmentKey(designId, i + 1))
			}
		}
		// Clear the inserted slot — the new point version starts with no history.
		await ops.deleteItem(promptAttachmentKey(designId, insertedVersionIdx))
	} catch (migrationErr) {
		const rollbackErrors: unknown[] = []
		for (const [key, value] of backup) {
			try {
				if (value !== undefined) {
					await ops.setItem(key, value)
				} else {
					await ops.deleteItem(key)
				}
			} catch (rollbackErr) {
				rollbackErrors.push(rollbackErr)
			}
		}
		if (rollbackErrors.length > 0) {
			throw new AggregateError(
				[migrationErr, ...rollbackErrors],
				'Attachment history insertion migration and rollback both failed'
			)
		}
		throw migrationErr
	}

	ops.finalize()
}
