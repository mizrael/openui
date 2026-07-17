import { useAtomValue } from 'jotai'
import type { ReactNode } from 'react'
import { imageDB, type Image } from 'state'

/**
 * Narrow local-only boundary for a single legacy screenshot stored directly
 * in `imageDB` (predating the `promptAttachmentDB` history feature).
 *
 * Must only ever be mounted for genuine local (non-shared) designs, the
 * same way `LocalSentAttachments` gates `promptAttachmentDB`. Shared/public
 * routes reuse the same design id as the creator's local design, so simply
 * *constructing* this component for a shared view would read (and could
 * then render) the creator's local legacy screenshot. Callers on shared
 * routes must never create an element for this component at all - see
 * `VersionPreview.tsx`, which only builds this element inside an
 * `isShared ? undefined : (...)` branch.
 */
export default function LocalLegacyImage({
	imageKey,
	children
}: {
	imageKey: string
	children: (image: Image | undefined) => ReactNode
}) {
	const image = useAtomValue(imageDB.item(imageKey))
	return <>{children(image)}</>
}
