import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import { createServer } from 'node:http'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { handleTemplateAnalysisRequest } from './template-analysis.mjs'

try { process.loadEnvFile?.('.env.local') } catch (error) {
  if (error?.code !== 'ENOENT') throw error
}

const distRoot = resolve(fileURLToPath(new URL('../dist', import.meta.url)))
const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

function serveStatic(request, response) {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
  const requestedPath = resolve(distRoot, `.${pathname}`)
  if (requestedPath !== distRoot && !requestedPath.startsWith(`${distRoot}${sep}`)) {
    response.statusCode = 403
    response.end('Forbidden')
    return
  }

  const filePath = existsSync(requestedPath) && statSync(requestedPath).isFile()
    ? requestedPath
    : resolve(distRoot, 'index.html')
  response.statusCode = 200
  response.setHeader('content-type', mimeTypes[extname(filePath)] || 'application/octet-stream')
  createReadStream(filePath).pipe(response)
}

if (!existsSync(resolve(distRoot, 'index.html'))) {
  throw new Error('dist/index.html 不存在，请先运行 npm run build')
}

const server = createServer(async (request, response) => {
  try {
    if (await handleTemplateAnalysisRequest(request, response)) return
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.statusCode = 405
      response.end('Method Not Allowed')
      return
    }
    serveStatic(request, response)
  } catch (error) {
    response.statusCode = 500
    response.end(error?.message || 'Internal Server Error')
  }
})

const port = Number(process.env.PORT) || 4173
server.listen(port, () => {
  console.log(`PSD Speed Expert is running at http://localhost:${port}`)
})
