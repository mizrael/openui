import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ScreenshotAttachments from '../ScreenshotAttachments'

const attachments = ['one', 'two'].map((id, index) => ({
	id,
	sourceName: `${id}.png`,
	url: `data:image/jpeg;base64,${btoa(id)}`,
	mediaType: 'image/jpeg',
	encodedSize: 3,
	width: 100,
	height: 100,
	createdAt: new Date(index)
}))

it('renders ordered thumbnails with accessible removal', async () => {
	const remove = vi.fn()
	render(
		<ScreenshotAttachments
			attachments={attachments}
			onRemove={remove}
			notice='Vision Two accepts 2 screenshots.'
		/>
	)

	expect(
		screen.getAllByRole('img').map(image => image.getAttribute('alt'))
	).toEqual(['one.png', 'two.png'])
	await userEvent.click(screen.getByRole('button', { name: 'Remove one.png' }))
	expect(remove).toHaveBeenCalledWith('one')
	expect(screen.getByRole('status')).toHaveTextContent(
		'Vision Two accepts 2 screenshots.'
	)
})

it('renders sent history without remove controls', () => {
	render(<ScreenshotAttachments attachments={attachments} readOnly />)

	expect(screen.queryByRole('button')).not.toBeInTheDocument()
	expect(screen.getAllByRole('img')).toHaveLength(2)
})
