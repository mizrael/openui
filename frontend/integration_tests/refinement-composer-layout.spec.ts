import { expect, test, type Page } from '@playwright/test'
import { HOST } from './util'

const APP_HOST = process.env.OPENUI_TEST_HOST ?? HOST

test.use({ viewport: { width: 1280, height: 720 } })

const modelCatalog = {
	models: {
		openai: [],
		groq: [],
		ollama: [],
		litellm: [],
		copilot: [
			{
				id: 'copilot/gpt-5.6-sol',
				name: 'GPT-5.6 Sol',
				capabilities: {
					vision: true,
					supported_media_types: ['image/jpeg', 'image/png'],
					max_prompt_images: 2,
					max_prompt_image_size: 1_000_000
				}
			}
		]
	},
	copilot_status: {
		state: 'connected',
		message: null,
		auth_mode: 'device'
	}
}

const syntheticPng =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

async function dropSyntheticScreenshot(page: Page, sourceName: string) {
	await page.getByRole('textbox').evaluate(
		(textarea, { sourceName, syntheticPng }) => {
			const bytes = Uint8Array.from(atob(syntheticPng), char =>
				char.charCodeAt(0)
			)
			const transfer = new DataTransfer()
			transfer.items.add(new File([bytes], sourceName, { type: 'image/png' }))
			for (const type of ['dragenter', 'dragover', 'drop']) {
				textarea.dispatchEvent(
					new DragEvent(type, {
						bubbles: true,
						cancelable: true,
						dataTransfer: transfer
					})
				)
			}
		},
		{ sourceName, syntheticPng }
	)
}

test('keeps the refinement textbox accessible after attaching a screenshot', async ({
	page
}) => {
	await page.addInitScript(() => {
		localStorage.setItem('model', JSON.stringify('copilot/gpt-5.6-sol'))
	})
	await page.route('**/v1/models', route =>
		route.fulfill({ status: 200, json: modelCatalog })
	)
	await page.route('**/v1/session', route =>
		route.fulfill({
			status: 200,
			json: { username: 'synthetic-user', max_tokens: 1000, token_count: 0 }
		})
	)
	await page.route('**/v1/chat/completions', route =>
		route.fulfill({
			status: 200,
			contentType: 'text/event-stream',
			body: [
				'data: {"id":"synthetic","object":"chat.completion.chunk","created":0,"model":"copilot/gpt-5.6-sol","choices":[{"index":0,"delta":{"content":"---\\nname: Synthetic UI\\nemoji: test\\n---\\n<div>synthetic</div>"},"finish_reason":null}]}',
				'',
				'data: {"id":"synthetic","object":"chat.completion.chunk","created":0,"model":"copilot/gpt-5.6-sol","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
				'',
				'data: [DONE]',
				''
			].join('\n')
		})
	)

	await page.goto(`${APP_HOST}/ai/new`)
	await dropSyntheticScreenshot(page, 'synthetic-first.png')
	await page.getByRole('button', { name: 'Send prompt', exact: true }).click()
	await expect(
		page.getByPlaceholder('Ask for changes to the current UI')
	).toBeVisible()

	await dropSyntheticScreenshot(page, 'synthetic-second.png')
	await expect(page.getByAltText('synthetic-second.png')).toBeVisible()
	await expect(
		page.getByPlaceholder('Ask for changes to the current UI')
	).toBeInViewport({ ratio: 1 })
})
