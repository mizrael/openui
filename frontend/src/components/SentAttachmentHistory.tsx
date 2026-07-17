import type { ReactNode } from 'react'
import type { ScreenshotAttachment } from 'state'
import LocalSentAttachments from './LocalSentAttachments'

/**
 * Decides whether the display-only local history of screenshots actually
 * sent for a design/version may be rendered.
 *
 * Shared/public routes (`/ai/shared/:id`) reuse the *same* design ID as the
 * creator's local design. If the local `promptAttachmentDB` were ever
 * queried using that shared id, opening a public shared link in the
 * creator's own browser would leak the creator's local-only reference
 * screenshots into the shared page - a privacy violation, since that local
 * history must never be shared.
 *
 * When `isShared` is true, this renders only `fallback` and never mounts
 * `LocalSentAttachments` at all, so the local-only atom for the real design
 * id is never read for shared views. When `isShared` is false, it delegates
 * to `LocalSentAttachments`, preserving normal local-route behavior
 * (including the legacy single-image fallback) unchanged.
 *
 * This component itself calls no hooks, so branching on `isShared` here
 * cannot violate the rules of hooks - each branch either renders `fallback`
 * directly or mounts a child component that unconditionally calls its own
 * hook exactly once per render.
 */
export default function SentAttachmentHistory({
	isShared,
	designId,
	versionIdx,
	fallback,
	children
}: {
	isShared: boolean
	designId: string
	versionIdx: number
	fallback?: ReactNode
	children: (attachments: ScreenshotAttachment[]) => ReactNode
}) {
	if (isShared) {
		return <>{fallback}</>
	}

	return (
		<LocalSentAttachments
			designId={designId}
			versionIdx={versionIdx}
			fallback={fallback}
		>
			{children}
		</LocalSentAttachments>
	)
}
