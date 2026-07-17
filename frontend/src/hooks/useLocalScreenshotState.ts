import { atom, useAtom } from 'jotai'
import { useMemo } from 'react'
import { imageDB, type Image } from 'state'

type ImageOrUpdater = Image | ((previous: Image | undefined) => Image)

/**
 * Narrow local-only boundary for `HTMLAnnotator`'s per-design/version
 * rendered-screenshot state (`imageDB`'s `screenshot-{id}-{versionIdx}`
 * key) - used both to capture a screenshot of the iframe's current render
 * and to power a debug "view captured screenshot" (shift-click) preview.
 *
 * Shared/public routes reuse the same design id as the creator's local
 * design, so unconditionally reading/writing this key from a shared route
 * would probe (and could even overwrite) the creator's real local
 * screenshot state - and the debug preview would render it. When
 * `isShared` is true this hook instead reads/writes a fresh in-memory-only
 * atom that is never backed by `imageDB`/IndexedDB, so a shared route can
 * capture/preview *its own currently-rendered iframe content* (already
 * visible on screen) without ever touching the creator's local store.
 *
 * This intentionally is *not* a sentinel key within `imageDB` (which could
 * collide with a real design id) - it is a wholly separate, non-persisted
 * atom instance. Its write shape mirrors `imageDB.item(...)` exactly
 * (accepts a value or updater, resolves a `Promise<void>`) so call sites
 * that `.then()`/`.catch()` the setter work unchanged regardless of which
 * underlying atom is selected.
 */
export function useLocalScreenshotState(
	id: string,
	versionIdx: number,
	isShared: boolean
) {
	// isShared is fixed for the lifetime of a given route/mount; recreating
	// this atom only if it flips is deliberate and correct.
	const sharedOnlyAtom = useMemo(() => {
		const base = atom<Image | undefined>(undefined)
		return atom(
			get => get(base),
			(get, set, valueOrSetter: ImageOrUpdater) => {
				const next =
					typeof valueOrSetter === 'function'
						? valueOrSetter(get(base))
						: valueOrSetter
				set(base, next)
				return Promise.resolve()
			}
		)
	}, [])
	return useAtom(
		isShared ? sharedOnlyAtom : imageDB.item(`screenshot-${id}-${versionIdx}`)
	)
}
