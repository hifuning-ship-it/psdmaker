import assert from 'node:assert/strict'
import { analyzeTemplateImage, normalizeTemplateMetadata } from '../server/template-analysis.mjs'

const metadata = normalizeTemplateMetadata({
  designStyle: '  极简   科技风  ',
  applicationScene: '产品发布会海报',
  headlineText: '新品发布',
  confidence: 1.5,
})
assert.deepEqual(metadata, {
  designStyle: '极简 科技风',
  applicationScene: '产品发布会海报',
  headlineText: '新品发布',
  confidence: 1,
})

let capturedRequest
const result = await analyzeTemplateImage(Buffer.from('jpeg-data'), {
  apiKey: 'test-key',
  originalName: 'sample.psd',
  fetchImpl: async (url, request) => {
    capturedRequest = { url, request, body: JSON.parse(request.body) }
    return new Response(JSON.stringify({
      choices: [{ message: { content: '```json\n{"designStyle":"国潮","applicationScene":"节日海报","headlineText":"万事如意","confidence":0.92}\n```' } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  },
})

assert.equal(capturedRequest.url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
assert.equal(capturedRequest.request.headers.authorization, 'Bearer test-key')
assert.equal(capturedRequest.body.model, 'qwen3-vl-flash')
assert.equal(capturedRequest.body.enable_thinking, false)
assert.match(capturedRequest.body.messages[0].content[1].image_url.url, /^data:image\/jpeg;base64,/)
assert.deepEqual(result, {
  designStyle: '国潮',
  applicationScene: '节日海报',
  headlineText: '万事如意',
  confidence: 0.92,
})

console.log('Template analysis tests passed')
