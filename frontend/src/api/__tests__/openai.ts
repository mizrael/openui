import { buildGenerationRequest } from '../openai'

const base = {
	model: 'copilot/vision-five',
	systemPrompt: 'Synthetic system prompt',
	query: 'Use both references',
	temperature: 0.3,
	action: 'create' as const
}

const first = 'data:image/jpeg;base64,ZmFrZS1vbmU='
const second = 'data:image/jpeg;base64,ZmFrZS10d28='

it('builds text followed by every ordered image part', () => {
	const request = buildGenerationRequest({
		...base,
		images: [first, second]
	})
	const userMessage = request.messages[1]

	expect(userMessage.role).toBe('user')
	expect(userMessage.content).toEqual([
		expect.objectContaining({ type: 'text' }),
		{ type: 'image_url', image_url: { url: first } },
		{ type: 'image_url', image_url: { url: second } }
	])
})

it('keeps a single non-Copilot image request shape', () => {
	const request = buildGenerationRequest({
		...base,
		model: 'ollama/llava',
		images: [first]
	})
	const userMessage = request.messages[1]

	expect(userMessage.content).toEqual([
		expect.objectContaining({ type: 'text' }),
		{ type: 'image_url', image_url: { url: 'ZmFrZS1vbmU=' } }
	])
})

it('supports multiple refinement images without omitting HTML', () => {
	const request = buildGenerationRequest({
		...base,
		action: 'refine',
		html: '<main>Existing</main>',
		images: [first, second]
	})
	const userMessage = request.messages[1]
	const content = userMessage.content

	expect(content).toEqual([
		expect.objectContaining({
			type: 'text',
			text: expect.stringContaining('<main>Existing</main>')
		}),
		{ type: 'image_url', image_url: { url: first } },
		{ type: 'image_url', image_url: { url: second } }
	])
})

// Characterisation tests: these invariants were satisfied by the initial
// implementation; they are added here to pin the behaviour explicitly.

it('returns plain string content when images are absent', () => {
	const request = buildGenerationRequest({ ...base })
	const userMessage = request.messages[1]
	expect(typeof userMessage.content).toBe('string')
	expect(userMessage.content).toBe(base.query)
})

it('returns plain string content when images array is empty', () => {
	const request = buildGenerationRequest({ ...base, images: [] })
	const userMessage = request.messages[1]
	expect(typeof userMessage.content).toBe('string')
	expect(userMessage.content).toBe(base.query)
})

it('auto-selects gpt-4o-mini for an unprefixed GPT model with images', () => {
	const request = buildGenerationRequest({
		...base,
		model: 'gpt-4-turbo',
		images: [first]
	})
	expect(request.model).toBe('gpt-4o-mini')
})
