import { http, HttpResponse } from 'msw'
import server from 'mocks/server'
import {
	findCopilotModel,
	getModelImageConstraints,
	getModels,
	supportsImages
} from '../models'

const copilot = {
	id: 'copilot/gpt-test',
	name: 'GPT Test',
	capabilities: {
		vision: true,
		supported_media_types: ['image/png'],
		max_prompt_images: 1,
		max_prompt_image_size: 1024
	}
}

describe('Copilot model metadata', () => {
	it('parses the model catalog and uses capability metadata', async () => {
		server.use(
			http.get('/v1/models', () =>
				HttpResponse.json({
					models: {
						openai: [],
						groq: [],
						ollama: [],
						litellm: [],
						copilot: [copilot]
					},
					copilot_status: { state: 'connected', message: null }
				})
			)
		)

		const models = await getModels()

		expect(findCopilotModel(models, copilot.id)).toEqual(copilot)
		expect(supportsImages(models, copilot.id)).toBe(true)
		expect(supportsImages(models, 'copilot/missing')).toBeUndefined()
	})

	it('returns an unavailable status after a non-success response', async () => {
		server.use(
			http.get('/v1/models', () =>
				HttpResponse.json({ error: 'offline' }, { status: 503 })
			)
		)

		const models = await getModels()

		expect(models.copilot).toEqual([])
		expect(models.copilotStatus.state).toBe('unavailable')
	})

	it('returns an unavailable status after a catalog network failure', async () => {
		server.use(http.get('/v1/models', () => HttpResponse.error()))

		const models = await getModels()

		expect(models.copilot).toEqual([])
		expect(models.copilotStatus.state).toBe('unavailable')
	})

	it('defaults Copilot fields for a pre-Copilot catalog response', async () => {
		server.use(
			http.get('/v1/models', () =>
				HttpResponse.json({
					models: {
						openai: [],
						groq: [],
						ollama: [],
						litellm: []
					}
				})
			)
		)

		const models = await getModels()

		expect(models.copilot).toEqual([])
		expect(models.copilotStatus).toEqual({
			state: 'disabled',
			message: null,
			authMode: null
		})
	})
})

it('returns advertised Copilot image constraints', () => {
	const models = {
		openai: [],
		groq: [],
		ollama: [],
		litellm: [],
		copilot: [
			{
				id: 'copilot/vision-five',
				name: 'Vision Five',
				capabilities: {
					vision: true,
					supported_media_types: ['image/jpeg', 'image/png', 'application/pdf'],
					max_prompt_images: 5,
					max_prompt_image_size: 3_145_728
				}
			}
		],
		copilotStatus: {
			state: 'connected' as const,
			message: null,
			authMode: 'device' as const
		}
	}

	expect(
		getModelImageConstraints(models, 'copilot/vision-five', false)
	).toEqual({
		supportsImages: true,
		maxPromptImages: 5,
		maxPromptImageSize: 3_145_728,
		supportedMediaTypes: ['image/jpeg', 'image/png'],
		modelName: 'Vision Five'
	})
})

it('fails closed when a Copilot image count is absent', () => {
	const model = {
		...copilot,
		capabilities: {
			...copilot.capabilities,
			max_prompt_images: null
		}
	}
	const models = {
		openai: [],
		groq: [],
		ollama: [],
		litellm: [],
		copilot: [model],
		copilotStatus: {
			state: 'connected' as const,
			message: null,
			authMode: 'device' as const
		}
	}

	expect(
		getModelImageConstraints(models, model.id, false).maxPromptImages
	).toBe(1)
})

it('keeps non-Copilot providers at one image', () => {
	const models = {
		openai: ['gpt-4o'],
		groq: [],
		ollama: [],
		litellm: [],
		copilot: [],
		copilotStatus: {
			state: 'disabled' as const,
			message: null,
			authMode: null
		}
	}

	expect(getModelImageConstraints(models, 'gpt-4o', true)).toEqual({
		supportsImages: true,
		maxPromptImages: 1,
		maxPromptImageSize: null,
		supportedMediaTypes: ['image/jpeg', 'image/png'],
		modelName: 'gpt-4o'
	})
})

it('returns coherent fallback constraints when models are unavailable', () => {
	expect(getModelImageConstraints(undefined, 'gpt-4o', true)).toEqual({
		supportsImages: true,
		maxPromptImages: 1,
		maxPromptImageSize: null,
		supportedMediaTypes: ['image/jpeg', 'image/png'],
		modelName: 'gpt-4o'
	})
})

it('fails closed when Copilot max_prompt_images is zero', () => {
	const model = {
		...copilot,
		capabilities: {
			...copilot.capabilities,
			max_prompt_images: 0
		}
	}
	const models = {
		openai: [],
		groq: [],
		ollama: [],
		litellm: [],
		copilot: [model],
		copilotStatus: {
			state: 'connected' as const,
			message: null,
			authMode: 'device' as const
		}
	}

	expect(
		getModelImageConstraints(models, model.id, false).maxPromptImages
	).toBe(1)
})
