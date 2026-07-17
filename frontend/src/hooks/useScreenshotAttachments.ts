import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'
import type { PrimitiveAtom } from 'jotai'
import { atomFamily } from 'jotai/utils'
import { useEffect, useState } from 'react'
import { modelImageConstraintsAtom, screenshotAttachmentsAtom } from 'state'
import type { ScreenshotAttachment } from 'state'
import {
	availableImageSlots,
	commitScreenshotAttachmentsAtom,
	formatRejectionNotice,
	ingestScreenshotFiles,
	reconcileScreenshotAttachmentsAtom
} from 'lib/screenshots'

// One isolated in-memory queue per mounted shared route; never touches the
// global screenshotAttachmentsAtom used by local routes.
export const sharedScopeAttachmentsAtomFamily = atomFamily<
	string,
	PrimitiveAtom<ScreenshotAttachment[]>
>(() => atom<ScreenshotAttachment[]>([]))

export interface ScreenshotAttachmentController {
	attachments: ScreenshotAttachment[]
	notice: string | undefined
	addFiles: (files: readonly File[]) => Promise<void>
	removeAttachment: (id: string) => void
	removeSentAttachments: (ids: readonly string[]) => void
}

export function useScreenshotAttachments(
	scope = 'local'
): ScreenshotAttachmentController {
	const constraints = useAtomValue(modelImageConstraintsAtom)
	const queueAtom =
		scope === 'local'
			? screenshotAttachmentsAtom
			: sharedScopeAttachmentsAtomFamily(scope)
	const [attachments, setAttachments] = useAtom(queueAtom)
	const [notice, setNotice] = useState<string | undefined>(undefined)
	const commitAttachments = useSetAtom(commitScreenshotAttachmentsAtom)
	const reconcileAttachments = useSetAtom(reconcileScreenshotAttachmentsAtom)

	useEffect(() => {
		const { removed } = reconcileAttachments({ queueAtom })
		if (removed.length === 0) return
		if (!constraints.supportsImages) {
			setNotice(
				'Attachments were removed because the selected model does not support images.'
			)
		} else {
			setNotice(
				`${removed.length} attachment(s) were removed because the model limit decreased.`
			)
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [constraints])

	async function addFiles(files: readonly File[]): Promise<void> {
		const ingestSlots = availableImageSlots(constraints, attachments.length)
		const result = await ingestScreenshotFiles(files, constraints, ingestSlots)
		const commitRejected = commitAttachments({
			queueAtom,
			candidates: result.accepted
		})
		setNotice(
			formatRejectionNotice(
				[...result.rejected, ...commitRejected],
				constraints
			)
		)
	}

	function removeAttachment(id: string): void {
		setAttachments(prev => prev.filter(a => a.id !== id))
	}

	function removeSentAttachments(ids: readonly string[]): void {
		const sentSet = new Set(ids)
		setAttachments(prev => prev.filter(a => !sentSet.has(a.id)))
	}

	return {
		attachments,
		notice,
		addFiles,
		removeAttachment,
		removeSentAttachments
	}
}
