import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { imageDB, type Image } from 'state'

/**
 * Narrow local-only boundary that owns *all* of Chat's legacy per-design
 * screenshot state (`imageDB`) - including the "pending new screenshot"
 * (`image-new-0`) key and the delete setter used to clear it - plus the
 * one-time "move the in-progress new screenshot into the just-created
 * design's slot" effect.
 *
 * Must only ever be mounted for genuine local (non-shared) designs - see
 * `LocalLegacyImage`/`LocalSentAttachments` for the equivalent boundaries
 * for other local-only stores. Shared/public routes reuse the same design
 * id as the creator's local design, so mounting this for a shared view
 * would read (and could even write) the creator's local legacy screenshot
 * state. `Chat.tsx` only mounts this when `!isShared`, and deliberately
 * acquires *none* of these atoms itself (no `imageDB` import at all) so a
 * shared route can never probe the creator's local screenshot store even
 * via an unused hook acquisition.
 */
export default function LocalChatImageState({
	id,
	versionIdx,
	children
}: {
	id: string
	versionIdx: number
	children: (state: { image?: Image; lastRender?: Image }) => ReactNode
}) {
	const [image, setImage] = useAtom(imageDB.item(`image-${id}-${versionIdx}`))
	const lastRender = useAtomValue(
		imageDB.item(`screenshot-${id}-${versionIdx - 1}`)
	)
	const newImage = useAtomValue(imageDB.item('image-new-0'))
	const deleteImage = useSetAtom(imageDB.delete)

	useEffect(() => {
		// Move our new image to the current image on create
		if (id !== 'new' && newImage && !image) {
			setImage(newImage).catch((error: unknown) => {
				console.error('Error setting image', error)
			})
			deleteImage(`image-new-0`).catch((error: unknown) => {
				console.error('Error deleting image', error)
			})
		}
	}, [id, newImage, image, setImage, deleteImage])

	return <>{children({ image, lastRender })}</>
}
