import { useAtomValue } from 'jotai'
import { promptAttachmentKey } from 'lib/screenshots'
import type { ReactNode } from 'react'
import { promptAttachmentDB, type ScreenshotAttachment } from 'state'

/**
 * Narrow local-only boundary: reads the display-only history of screenshots
 * actually sent for a specific design/version straight from the local
 * `promptAttachmentDB`, and renders `children` with them when present,
 * otherwise `fallback`.
 *
 * This must only ever be mounted for genuine local designs. Shared/public
 * routes reuse the *same* design ID as the creator's local design, so
 * probing this local-only key for a shared design would surface the
 * creator's local reference screenshots inside the shared page. Callers are
 * responsible for not mounting this component at all for shared/public
 * views - render `fallback` directly instead. See `SentAttachmentHistory`,
 * which encapsulates that gating.
 */
export default function LocalSentAttachments({
	designId,
	versionIdx,
	fallback,
	children
}: {
	designId: string
	versionIdx: number
	fallback?: ReactNode
	children: (attachments: ScreenshotAttachment[]) => ReactNode
}) {
	const sentAttachments = useAtomValue(
		promptAttachmentDB.item(promptAttachmentKey(designId, versionIdx))
	)

	if (sentAttachments && sentAttachments.length > 0) {
		return <>{children(sentAttachments)}</>
	}

	return <>{fallback}</>
}
