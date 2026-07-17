import { cn } from 'lib/utils'
import { XIcon } from 'lucide-react'
import type { ScreenshotAttachment } from 'state'

interface ScreenshotAttachmentsProps {
	attachments: readonly ScreenshotAttachment[]
	notice?: string
	onRemove?: (id: string) => void
	readOnly?: boolean
}

/**
 * Reusable queued/read-only thumbnail list for screenshot attachments. Used
 * both for the live editable attachment queue in the composer and (in the
 * future) for rendering already-sent attachments in history.
 */
export default function ScreenshotAttachments({
	attachments,
	notice,
	onRemove,
	readOnly = false
}: ScreenshotAttachmentsProps) {
	if (attachments.length === 0 && !notice) {
		return undefined
	}

	return (
		<div className='w-full px-2'>
			{attachments.length > 0 ? (
				<ol className='flex gap-2 overflow-x-auto py-2'>
					{attachments.map(attachment => (
						<li key={attachment.id} className='relative flex-none'>
							<img
								src={attachment.url}
								alt={attachment.sourceName}
								className='h-16 w-16 rounded-md border border-input object-contain'
							/>
							{readOnly ? undefined : (
								<button
									type='button'
									aria-label={`Remove ${attachment.sourceName}`}
									onClick={() => onRemove?.(attachment.id)}
									className={cn(
										'absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-muted text-zinc-600 shadow',
										'dark:bg-zinc-800 dark:text-zinc-400'
									)}
								>
									<XIcon className='h-3 w-3' />
								</button>
							)}
						</li>
					))}
				</ol>
			) : undefined}
			{notice ? (
				<p role='status' className='px-1 pb-1 text-xs text-muted-foreground'>
					{notice}
				</p>
			) : undefined}
		</div>
	)
}
