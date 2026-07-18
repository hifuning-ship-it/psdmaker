const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1'
const DEFAULT_MODEL = 'qwen3-vl-flash'
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

function cleanText(value, maxLength) {
  return String(value || '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

function parseModelJson(content) {
  const text = String(content || '').trim()
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型没有返回 JSON 对象')
  return JSON.parse(text.slice(start, end + 1))
}

export function normalizeTemplateMetadata(value) {
  const confidence = Number(value?.confidence)
  return {
    designStyle: cleanText(value?.designStyle, 20),
    applicationScene: cleanText(value?.applicationScene, 24),
    headlineText: cleanText(value?.headlineText, 40),
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0,
  }
}

export async function analyzeTemplateImage(imageBuffer, options = {}) {
  const apiKey = options.apiKey || process.env.DASHSCOPE_API_KEY
  if (!apiKey) throw new Error('服务端未配置 DASHSCOPE_API_KEY')
  if (!imageBuffer?.byteLength || imageBuffer.byteLength > MAX_IMAGE_BYTES) {
    throw new Error('预览图为空或超过 12 MB 限制')
  }

  const baseUrl = String(options.baseUrl || process.env.DASHSCOPE_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '')
  const model = options.model || process.env.DASHSCOPE_MODEL || DEFAULT_MODEL
  const mimeType = options.mimeType === 'image/png' ? 'image/png' : 'image/jpeg'
  const originalName = cleanText(options.originalName, 120)
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs || 8_000)

  try {
    const response = await (options.fetchImpl || fetch)(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model,
        enable_thinking: false,
        temperature: 0.1,
        max_tokens: 220,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'text',
              text: `分析这张平面设计预览图。原 PSD 文件名：${originalName || '未知'}。只返回一个 JSON 对象，不要 Markdown：{"designStyle":"不超过10个汉字的视觉风格","applicationScene":"不超过12个汉字的应用场景","headlineText":"画面中最核心、字号最大的原文案","confidence":0到1的数字}。看不清的字段返回空字符串，禁止臆造文案。`,
            },
            {
              type: 'image_url',
              image_url: {
                url: `data:${mimeType};base64,${Buffer.from(imageBuffer).toString('base64')}`,
              },
            },
          ],
        }],
      }),
      signal: controller.signal,
    })

    const payload = await response.json().catch(() => null)
    if (!response.ok) {
      const message = payload?.error?.message || `阿里云模型请求失败（HTTP ${response.status}）`
      throw new Error(cleanText(message, 240))
    }

    return normalizeTemplateMetadata(parseModelJson(payload?.choices?.[0]?.message?.content))
  } finally {
    clearTimeout(timeoutId)
  }
}

async function readRequestBody(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > MAX_IMAGE_BYTES) throw new Error('预览图超过 12 MB 限制')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

export async function handleTemplateAnalysisRequest(request, response, config = {}) {
  const pathname = new URL(request.url, 'http://localhost').pathname
  if (pathname !== '/api/analyze-template') return false

  response.setHeader('content-type', 'application/json; charset=utf-8')
  if (request.method !== 'POST') {
    response.statusCode = 405
    response.setHeader('allow', 'POST')
    response.end(JSON.stringify({ error: 'Method Not Allowed' }))
    return true
  }

  try {
    const metadata = await analyzeTemplateImage(await readRequestBody(request), {
      ...config,
      mimeType: request.headers['content-type'],
      originalName: decodeURIComponent(String(request.headers['x-psd-file-name'] || '')),
    })
    response.statusCode = 200
    response.end(JSON.stringify(metadata))
  } catch (error) {
    response.statusCode = error?.name === 'AbortError' ? 504 : 502
    response.end(JSON.stringify({ error: error?.message || '模板识别失败' }))
  }
  return true
}
