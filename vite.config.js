import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { basename } from 'node:path'
import { createReadStream, promises as fs } from 'node:fs'
import { handleTemplateAnalysisRequest } from './server/template-analysis.mjs'

function templateAnalysisPlugin(config) {
  return {
    name: 'template-analysis-api',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        if (!await handleTemplateAnalysisRequest(request, response, config)) next()
      })
    },
  }
}

function psdE2eTestPlugin() {
  return {
    name: 'psd-e2e-test',
    apply: 'serve',
    configureServer(server) {
      const inputPath = process.env.PSD_TEST_INPUT
      const outputPath = process.env.PSD_TEST_OUTPUT
      const previewOutputPath = process.env.PSD_TEST_PREVIEW_OUTPUT
      if (!inputPath || !outputPath) return

      server.middlewares.use(async (request, response, next) => {
        if (request.url === '/__psd_test/input' && request.method === 'GET') {
          try {
            const stat = await fs.stat(inputPath)
            response.statusCode = 200
            response.setHeader('content-type', 'image/vnd.adobe.photoshop')
            response.setHeader('content-length', String(stat.size))
            response.setHeader('x-psd-file-name', encodeURIComponent(basename(inputPath)))
            createReadStream(inputPath).pipe(response)
          } catch (error) {
            response.statusCode = 500
            response.end(error.message)
          }
          return
        }

        if (request.url === '/__psd_test/output' && request.method === 'POST') {
          try {
            const chunks = []
            for await (const chunk of request) chunks.push(chunk)
            await fs.writeFile(outputPath, Buffer.concat(chunks))
            response.statusCode = 204
            response.end()
          } catch (error) {
            response.statusCode = 500
            response.end(error.message)
          }
          return
        }

        if (request.url === '/__psd_test/preview' && request.method === 'POST') {
          try {
            const chunks = []
            for await (const chunk of request) chunks.push(chunk)
            if (previewOutputPath) await fs.writeFile(previewOutputPath, Buffer.concat(chunks))
            response.statusCode = 204
            response.end()
          } catch (error) {
            response.statusCode = 500
            response.end(error.message)
          }
          return
        }

        next()
      })
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [
      vue(),
      tailwindcss(),
      templateAnalysisPlugin({
        apiKey: env.DASHSCOPE_API_KEY,
        baseUrl: env.DASHSCOPE_BASE_URL,
        model: env.DASHSCOPE_MODEL,
      }),
      psdE2eTestPlugin(),
    ],
  }
})
