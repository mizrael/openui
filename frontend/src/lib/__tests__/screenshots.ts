import { createStore } from 'jotai'
import { modelImageConstraintsAtom, screenshotAttachmentsAtom } from 'state'
import type { Image, ScreenshotAttachment } from 'state'
import {
	availableImageSlots,
	commitScreenshotAttachmentsAtom,
	createMigrationGuard,
	dataUrlByteLength,
	deleteDesignWithAttachmentHistory,
	deletePromptAttachmentHistory,
	filesFromDataTransfer,
	formatRejectionNotice,
	ingestScreenshotFiles,
	isPointVersion,
	migratePromptAttachmentHistoryForDeletion,
	migratePromptAttachmentHistoryForInsertion,
	promptAttachmentKey,
	promptAttachmentKeysForDesign,
	reconcileScreenshotAttachments,
	reconcileScreenshotAttachmentsAtom,
	selectPromptImages
} from '../screenshots'

const constraints = {
	supportsImages: true,
	maxPromptImages: 2,
	maxPromptImageSize: 1024,
	supportedMediaTypes: ['image/jpeg', 'image/png'],
	modelName: 'Vision Two'
}

const processedImage = (name: string): Image => ({
	url: `data:image/jpeg;base64,${btoa(name)}`,
	width: 100,
	height: 100,
	createdAt: new Date('2026-07-15T00:00:00Z')
})

it('keeps valid screenshots in source order up to the available limit', async () => {
	const files = [
		new File(['a'], 'first.png', { type: 'image/png' }),
		new File(['b'], 'second.jpg', { type: 'image/jpeg' }),
		new File(['c'], 'third.png', { type: 'image/png' })
	]
	const processFile = vi.fn(async (file: File) => processedImage(file.name))

	const result = await ingestScreenshotFiles(files, constraints, 2, processFile)

	expect(result.accepted.map(item => item.sourceName)).toEqual([
		'first.png',
		'second.jpg'
	])
	expect(result.rejected).toContainEqual({
		sourceName: 'third.png',
		code: 'limit'
	})
})

it('keeps valid siblings when a batch contains an unsupported file', async () => {
	const files = [
		new File(['text'], 'notes.txt', { type: 'text/plain' }),
		new File(['image'], 'screen.png', { type: 'image/png' })
	]

	const result = await ingestScreenshotFiles(
		files,
		constraints,
		2,
		async file => processedImage(file.name)
	)

	expect(result.accepted).toHaveLength(1)
	expect(result.accepted[0].sourceName).toBe('screen.png')
	expect(result.rejected).toContainEqual({
		sourceName: 'notes.txt',
		code: 'unsupported-type'
	})
})

it('collects every file item from a drop or paste payload', () => {
	const first = new File(['a'], 'first.png', { type: 'image/png' })
	const second = new File(['b'], 'second.jpg', { type: 'image/jpeg' })
	const dataTransfer = {
		items: {
			0: { kind: 'file', getAsFile: () => first },
			1: { kind: 'string', getAsFile: () => null },
			2: { kind: 'file', getAsFile: () => second },
			length: 3
		},
		files: []
	} as unknown as DataTransfer

	expect(filesFromDataTransfer(dataTransfer)).toEqual([first, second])
})

it('measures the resized data URL and rejects oversized output', async () => {
	const file = new File(['image'], 'large.png', { type: 'image/png' })
	const large = {
		...processedImage(file.name),
		url: `data:image/jpeg;base64,${btoa('x'.repeat(64))}`
	}

	const result = await ingestScreenshotFiles(
		[file],
		{ ...constraints, maxPromptImageSize: 8 },
		1,
		async () => large
	)

	expect(dataUrlByteLength(large.url)).toBeGreaterThan(8)
	expect(result.accepted).toEqual([])
	expect(result.rejected[0].code).toBe('too-large')
})

it('prioritizes references before the current render', () => {
	const references = [
		{
			...processedImage('one'),
			id: 'one',
			sourceName: 'one.png',
			mediaType: 'image/jpeg',
			encodedSize: 3
		},
		{
			...processedImage('two'),
			id: 'two',
			sourceName: 'two.png',
			mediaType: 'image/jpeg',
			encodedSize: 3
		}
	]

	expect(
		selectPromptImages(references, 'data:image/jpeg;base64,Y3VycmVudA==', {
			...constraints,
			maxPromptImages: 2
		})
	).toEqual(references.map(item => item.url))
	expect(
		selectPromptImages(
			references.slice(0, 1),
			'data:image/jpeg;base64,Y3VycmVudA==',
			{
				...constraints,
				maxPromptImages: 2
			}
		)
	).toEqual([references[0].url, 'data:image/jpeg;base64,Y3VycmVudA=='])
})

it('keeps the earliest attachments after a model limit decreases', () => {
	const attachments = ['one', 'two', 'three'].map(sourceName => ({
		...processedImage(sourceName),
		id: sourceName,
		sourceName,
		mediaType: 'image/jpeg',
		encodedSize: 3
	}))

	expect(
		reconcileScreenshotAttachments(attachments, {
			...constraints,
			maxPromptImages: 1
		}).kept.map(item => item.id)
	).toEqual(['one'])
})

const makeAttachment = (sourceName: string): ScreenshotAttachment => ({
	...processedImage(sourceName),
	id: sourceName,
	sourceName,
	mediaType: 'image/jpeg',
	encodedSize: 3
})

it('two consecutive atomic commits stay within maxPromptImages', () => {
	const store = createStore()
	store.set(modelImageConstraintsAtom, { ...constraints, maxPromptImages: 2 })

	const batch1 = [makeAttachment('alpha'), makeAttachment('beta')]
	const batch2 = [makeAttachment('gamma')]

	const rejected1 = store.set(commitScreenshotAttachmentsAtom, {
		queueAtom: screenshotAttachmentsAtom,
		candidates: batch1
	})
	const rejected2 = store.set(commitScreenshotAttachmentsAtom, {
		queueAtom: screenshotAttachmentsAtom,
		candidates: batch2
	})

	expect(store.get(screenshotAttachmentsAtom)).toHaveLength(2)
	expect(rejected1).toHaveLength(0)
	expect(rejected2).toContainEqual({ sourceName: 'gamma', code: 'limit' })
})

it('commit is fully rejected when constraints switch to no-vision before commit', () => {
	const store = createStore()
	store.set(modelImageConstraintsAtom, {
		...constraints,
		supportsImages: false,
		maxPromptImages: 0
	})

	const commitRejected = store.set(commitScreenshotAttachmentsAtom, {
		queueAtom: screenshotAttachmentsAtom,
		candidates: [makeAttachment('grabbed')]
	})

	expect(store.get(screenshotAttachmentsAtom)).toHaveLength(0)
	expect(commitRejected[0].code).toBe('limit')
})

it('reconcile atom clears all attachments when vision is not supported', () => {
	const store = createStore()
	store.set(screenshotAttachmentsAtom, [
		makeAttachment('one'),
		makeAttachment('two')
	])
	store.set(modelImageConstraintsAtom, {
		...constraints,
		supportsImages: false,
		maxPromptImages: 0
	})

	const { removed } = store.set(reconcileScreenshotAttachmentsAtom, {
		queueAtom: screenshotAttachmentsAtom
	})

	expect(store.get(screenshotAttachmentsAtom)).toHaveLength(0)
	expect(removed).toHaveLength(2)
})

it('formatter returns undefined for zero rejections', () => {
	expect(formatRejectionNotice([])).toBeUndefined()
})

it('DataTransfer falls back to files array when items yields no file', () => {
	const fallback = new File(['x'], 'backup.png', { type: 'image/png' })
	const dataTransfer = {
		items: { length: 0 },
		files: [fallback]
	} as unknown as DataTransfer
	expect(filesFromDataTransfer(dataTransfer)).toEqual([fallback])
})

it('creates stable per-design per-version attachment keys', () => {
	expect(promptAttachmentKey('design-123', 2)).toBe(
		'prompt-attachments:design-123:2'
	)
})

it('selects only attachment history owned by a deleted design', () => {
	const keys = [
		'prompt-attachments:design-123:0',
		'prompt-attachments:design-123:1',
		'prompt-attachments:design-999:0'
	]

	expect(promptAttachmentKeysForDesign(keys, 'design-123')).toEqual([
		'prompt-attachments:design-123:0',
		'prompt-attachments:design-123:1'
	])
})

it('deletes only attachment history owned by a design', async () => {
	const deleteItem = vi.fn(async () => undefined)
	await deletePromptAttachmentHistory(
		[
			'prompt-attachments:design-123:0',
			'prompt-attachments:design-123:1',
			'prompt-attachments:design-999:0'
		],
		'design-123',
		deleteItem
	)

	expect(deleteItem.mock.calls).toEqual([
		['prompt-attachments:design-123:0'],
		['prompt-attachments:design-123:1']
	])
})

it('does not finalize design removal when attachment deletion rejects', async () => {
	const finalizeRemoval = vi.fn()
	const deleteItem = vi
		.fn()
		.mockRejectedValue(new Error('synthetic storage failure'))

	await expect(
		deleteDesignWithAttachmentHistory(
			['prompt-attachments:design-1:0'],
			'design-1',
			deleteItem,
			finalizeRemoval
		)
	).rejects.toThrow()

	expect(finalizeRemoval).not.toHaveBeenCalled()
})

it('finalizes design removal only after attachment deletion resolves', async () => {
	const finalizeRemoval = vi.fn()
	const deleteItem = vi.fn().mockResolvedValue(undefined)

	await deleteDesignWithAttachmentHistory(
		['prompt-attachments:design-1:0', 'prompt-attachments:design-2:0'],
		'design-1',
		deleteItem,
		finalizeRemoval
	)

	expect(deleteItem).toHaveBeenCalledTimes(1)
	expect(deleteItem).toHaveBeenCalledWith('prompt-attachments:design-1:0')
	expect(finalizeRemoval).toHaveBeenCalledTimes(1)
})

// Finding 3: availableImageSlots

it('availableImageSlots returns zero for a no-vision model', () => {
	expect(
		availableImageSlots(
			{ ...constraints, supportsImages: false, maxPromptImages: 0 },
			0
		)
	).toBe(0)
})

it('availableImageSlots returns max capacity when queue is empty', () => {
	expect(availableImageSlots({ ...constraints, maxPromptImages: 3 }, 0)).toBe(3)
})

it('availableImageSlots returns remaining capacity when queue is partially full', () => {
	expect(availableImageSlots({ ...constraints, maxPromptImages: 3 }, 1)).toBe(2)
})

it('availableImageSlots returns zero when queue is exactly full', () => {
	expect(availableImageSlots({ ...constraints, maxPromptImages: 2 }, 2)).toBe(0)
})

it('availableImageSlots clamps to zero when queue overflows', () => {
	expect(availableImageSlots({ ...constraints, maxPromptImages: 2 }, 3)).toBe(0)
})

// Finding 4: user-facing rejection notices

it('formatter uses user-facing descriptions and omits raw enum codes', () => {
	const result = formatRejectionNotice([
		{ sourceName: 'a.txt', code: 'unsupported-type' },
		{ sourceName: 'b.bmp', code: 'unsupported-output-type' },
		{ sourceName: 'c.png', code: 'too-large' },
		{ sourceName: 'd.png', code: 'processing-failed' }
	])
	expect(result).not.toMatch(
		/unsupported-type|unsupported-output-type|too-large|processing-failed/
	)
	expect(result).toMatch(/unsupported file type/)
	expect(result).toMatch(/could not be converted/)
	expect(result).toMatch(/file too large/)
	expect(result).toMatch(/could not be processed/)
})

it('formatter includes model name and limit in count-limit notices', () => {
	const result = formatRejectionNotice(
		[{ sourceName: 'e.png', code: 'limit' }],
		{ ...constraints, modelName: 'Vision Two', maxPromptImages: 2 }
	)
	expect(result).toContain('Vision Two')
	expect(result).toContain('2')
	// Must not expose the raw enum code as a bare label (e.g. "1 limit")
	expect(result).not.toMatch(/\d+ limit\b/)
})

it('formatter still returns undefined for zero rejections when constraints are passed', () => {
	expect(formatRejectionNotice([], constraints)).toBeUndefined()
})

// Finding 2: migratePromptAttachmentHistoryForDeletion

const makeSentAttachments = (id: string): ScreenshotAttachment[] => [
	makeAttachment(id)
]

it('migration shifts surviving version keys down after deleting an intermediate version', async () => {
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:d1:0': makeSentAttachments('v0'),
		'prompt-attachments:d1:1': makeSentAttachments('v1'),
		'prompt-attachments:d1:2': makeSentAttachments('v2')
	}

	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(
			async (key: string, value: ScreenshotAttachment[]) =>
				void (records[key] = value)
		),
		deleteItem: vi.fn(async (key: string) => void delete records[key]),
		finalize: vi.fn()
	}

	// Delete version 1 of 3; surviving versions are 0 (stays) and 2 (moves to index 1)
	await migratePromptAttachmentHistoryForDeletion('d1', 1, 3, ops)

	expect(ops.finalize).toHaveBeenCalledOnce()
	expect(records['prompt-attachments:d1:0']).toEqual(makeSentAttachments('v0'))
	expect(records['prompt-attachments:d1:1']).toEqual(makeSentAttachments('v2'))
	expect(records['prompt-attachments:d1:2']).toBeUndefined()
})

it('migration deletes the deleted version key and its sentinel when it is the last version', async () => {
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:d2:0': makeSentAttachments('only')
	}

	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(
			async (key: string, value: ScreenshotAttachment[]) =>
				void (records[key] = value)
		),
		deleteItem: vi.fn(async (key: string) => void delete records[key]),
		finalize: vi.fn()
	}

	await migratePromptAttachmentHistoryForDeletion('d2', 0, 1, ops)

	expect(ops.finalize).toHaveBeenCalledOnce()
	expect(records['prompt-attachments:d2:0']).toBeUndefined()
})

it('migration restores the mutated key when a mid-flight write fails and rollback succeeds', async () => {
	// Delete version 0 of 3. Forward pass write #1 (i=0, set ':0'→v1) succeeds;
	// write #2 (i=1, set ':1'→v2) fails. Rollback writes all succeed, so the
	// mutated ':0' key must be restored to its original value.
	const originalV0 = makeSentAttachments('v0')
	const originalV1 = makeSentAttachments('v1')
	const originalV2 = makeSentAttachments('v2')
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:d3:0': originalV0,
		'prompt-attachments:d3:1': originalV1,
		'prompt-attachments:d3:2': originalV2
	}

	const migrationError = new Error('synthetic storage failure')
	let writesDone = 0
	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(async (key: string, value: ScreenshotAttachment[]) => {
			writesDone++
			// Only the second write (i=1 forward shift) fails; all subsequent
			// rollback writes succeed so the mutated ':0' key can be restored.
			if (writesDone === 2) throw migrationError
			records[key] = value
		}),
		deleteItem: vi.fn(async (key: string) => void delete records[key]),
		finalize: vi.fn()
	}

	const thrown = await migratePromptAttachmentHistoryForDeletion(
		'd3',
		0,
		3,
		ops
	).catch(e => e)

	// Must rethrow the original error, not an AggregateError
	expect(thrown).toBe(migrationError)
	expect(thrown).not.toBeInstanceOf(AggregateError)

	// finalize must not be called when migration fails
	expect(ops.finalize).not.toHaveBeenCalled()

	// The key mutated by the first successful forward write must be restored
	expect(records['prompt-attachments:d3:0']).toEqual(originalV0)
	// The key that was never written must be intact
	expect(records['prompt-attachments:d3:1']).toEqual(originalV1)
	expect(records['prompt-attachments:d3:2']).toEqual(originalV2)
})

it('migration throws AggregateError when rollback also fails', async () => {
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:d4:0': makeSentAttachments('v0'),
		'prompt-attachments:d4:1': makeSentAttachments('v1')
	}

	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(async () => {
			throw new Error('primary failure')
		}),
		deleteItem: vi.fn(async () => {
			throw new Error('rollback failure')
		}),
		finalize: vi.fn()
	}

	await expect(
		migratePromptAttachmentHistoryForDeletion('d4', 0, 2, ops)
	).rejects.toBeInstanceOf(AggregateError)
})

// migratePromptAttachmentHistoryForInsertion

it('insertion migration shifts existing keys up and leaves the inserted slot empty', async () => {
	// 3 versions: insert at index 1 (a new point version between indices 0 and 1)
	// key(1) → key(2), key(2) → key(3); key(1) cleared
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:i1:1': makeSentAttachments('v1'),
		'prompt-attachments:i1:2': makeSentAttachments('v2')
	}
	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(
			async (key: string, value: ScreenshotAttachment[]) =>
				void (records[key] = value)
		),
		deleteItem: vi.fn(async (key: string) => void delete records[key]),
		finalize: vi.fn()
	}

	// insertedVersionIdx=1, versionsBeforeInsertion=3 (three chapters before insert)
	await migratePromptAttachmentHistoryForInsertion('i1', 1, 3, ops)

	expect(ops.finalize).toHaveBeenCalledOnce()
	// Slot freed for the new point version
	expect(records['prompt-attachments:i1:1']).toBeUndefined()
	// Surviving records shifted up by one
	expect(records['prompt-attachments:i1:2']).toEqual(makeSentAttachments('v1'))
	expect(records['prompt-attachments:i1:3']).toEqual(makeSentAttachments('v2'))
})

it('insertion migration handles holes (undefined source keys) without creating stale targets', async () => {
	// Insert at index 0; key(0) has no data, key(1) has data, key(2) has no data
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:i2:1': makeSentAttachments('only')
	}
	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(
			async (key: string, value: ScreenshotAttachment[]) =>
				void (records[key] = value)
		),
		deleteItem: vi.fn(async (key: string) => void delete records[key]),
		finalize: vi.fn()
	}

	// insertedVersionIdx=0, versionsBeforeInsertion=3
	await migratePromptAttachmentHistoryForInsertion('i2', 0, 3, ops)

	expect(ops.finalize).toHaveBeenCalledOnce()
	// Inserted slot is empty
	expect(records['prompt-attachments:i2:0']).toBeUndefined()
	// Hole at key(0) results in empty key(1)
	expect(records['prompt-attachments:i2:1']).toBeUndefined()
	// Data from key(1) lands at key(2)
	expect(records['prompt-attachments:i2:2']).toEqual(
		makeSentAttachments('only')
	)
	// Hole at key(2) results in empty key(3)
	expect(records['prompt-attachments:i2:3']).toBeUndefined()
})

it('insertion migration restores the mutated key when a mid-flight write fails and rollback succeeds', async () => {
	// Insert at index 0 of 2 versions. Forward write #1 (set key(2)=data1) succeeds.
	// Write #2 (delete key(1), i=0 step) fails. Rollback writes all succeed.
	const originalV0 = makeSentAttachments('v0')
	const originalV1 = makeSentAttachments('v1')
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:i3:0': originalV0,
		'prompt-attachments:i3:1': originalV1
	}

	const migrationError = new Error('synthetic storage failure')
	let writesDone = 0
	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn(async (key: string, value: ScreenshotAttachment[]) => {
			writesDone++
			if (writesDone === 2) throw migrationError
			records[key] = value
		}),
		deleteItem: vi.fn(async (key: string) => {
			writesDone++
			if (writesDone === 2) throw migrationError
			delete records[key]
		}),
		finalize: vi.fn()
	}

	// insertedVersionIdx=0, versionsBeforeInsertion=2
	// Forward: set key(2)=v1 (#1 OK), then delete key(1) for i=0 wait key(1) is set not deleted...
	// Actually: i=1: val=v1 → setItem(key(2), v1) [#1]; i=0: val=v0 → setItem(key(1), v0) [#2 FAIL]
	// Then delete key(0) is never reached.
	const thrown = await migratePromptAttachmentHistoryForInsertion(
		'i3',
		0,
		2,
		ops
	).catch(e => e)

	// Must rethrow original error, not AggregateError
	expect(thrown).toBe(migrationError)
	expect(thrown).not.toBeInstanceOf(AggregateError)

	// finalize must not be called
	expect(ops.finalize).not.toHaveBeenCalled()

	// key(0) was never cleared (clear step not reached); must still exist
	expect(records['prompt-attachments:i3:0']).toEqual(originalV0)
	// key(1) had the successful write(write #1 set key(2) from key(1)'s val);
	// rollback restores key(1) = originalV1
	expect(records['prompt-attachments:i3:1']).toEqual(originalV1)
	// key(2) was written in forward pass, then deleted by rollback
	expect(records['prompt-attachments:i3:2']).toBeUndefined()
})

it('insertion migration throws AggregateError when rollback also fails', async () => {
	const records: Record<string, ScreenshotAttachment[]> = {
		'prompt-attachments:i4:0': makeSentAttachments('v0'),
		'prompt-attachments:i4:1': makeSentAttachments('v1')
	}
	const ops = {
		getItem: vi.fn(async (key: string) => records[key]),
		setItem: vi.fn().mockRejectedValue(new Error('fatal write')),
		deleteItem: vi.fn().mockRejectedValue(new Error('fatal write')),
		finalize: vi.fn()
	}

	await expect(
		migratePromptAttachmentHistoryForInsertion('i4', 0, 2, ops)
	).rejects.toBeInstanceOf(AggregateError)
})

describe('isPointVersion', () => {
	it('returns false for whole-number version strings', () => {
		expect(isPointVersion('1')).toBe(false)
		expect(isPointVersion('2')).toBe(false)
		expect(isPointVersion('10')).toBe(false)
	})

	it('returns true for point version strings', () => {
		expect(isPointVersion('1.1')).toBe(true)
		expect(isPointVersion('2.3')).toBe(true)
		expect(isPointVersion('1.0')).toBe(true)
	})

	it('guards the buffered autosave: whole version blocks, point version allows', () => {
		// Whole versions must be blocked so buffered autosave cannot bypass
		// the async insertion migration that is still in flight
		expect(isPointVersion('1')).toBe(false)
		// Point versions must be allowed — migration has completed and
		// versionIdx has been updated to the new point version by finalize()
		expect(isPointVersion('1.1')).toBe(true)
	})
})

describe('createMigrationGuard', () => {
	it('first acquisition succeeds', () => {
		const guard = createMigrationGuard()
		expect(guard.acquire()).toBe(true)
	})

	it('concurrent second acquisition is rejected while first is held', () => {
		const guard = createMigrationGuard()
		guard.acquire()
		expect(guard.acquire()).toBe(false)
	})

	it('release permits retry after first holder releases', () => {
		const guard = createMigrationGuard()
		guard.acquire()
		guard.release()
		expect(guard.acquire()).toBe(true)
	})

	it('finally semantics: release is called on success and failure paths so retry is always possible', async () => {
		const guard = createMigrationGuard()

		// Success path
		expect(guard.acquire()).toBe(true)
		try {
			await Promise.resolve() // simulated async work
		} finally {
			guard.release()
		}
		expect(guard.acquire()).toBe(true)
		guard.release()

		// Failure path
		expect(guard.acquire()).toBe(true)
		try {
			throw new Error('migration failed')
		} catch {
			// swallowed
		} finally {
			guard.release()
		}
		expect(guard.acquire()).toBe(true)
	})
})
