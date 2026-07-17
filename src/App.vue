<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { PSD_PREPARE_SCRIPT, buildPsdFinalizeScript, buildPsdLayerScript } from './script.jsx'

const PHOTOPEA_ORIGIN = 'https://www.photopea.com'
const PHOTOPEA_SCRIPT_PROBE = 'app.echoToOE("PSD_EXPERT::SCRIPT_READY::ready");'
const IS_E2E_TEST = import.meta.env.DEV && new URLSearchParams(window.location.search).get('e2e') === '1'
const PHOTOPEA_URL = `${PHOTOPEA_ORIGIN}#${encodeURIComponent(JSON.stringify({
  environment: {
    theme: 2,
    lang: 'zh_CN',
    intro: false,
  },
}))}`

const photopeaFrame = ref(null)
const fileInput = ref(null)
const isDragging = ref(false)
const isEngineReady = ref(false)
const isProcessing = ref(false)
const selectedFile = ref(null)
const pendingBuffer = ref(null)
const commandState = ref('boot')
const phase = ref('idle')
const statusText = ref('等待载入 PSD 文件')
const warningText = ref('')
const auditText = ref('')
const errorText = ref('')
const resultSize = ref(0)
const elapsedSeconds = ref(0)
const outputDirectoryName = ref('')
const liveProgress = ref(0)

let outputDirectoryHandle = null
let startedAt = 0
let timerId = 0
let processingTimeoutId = 0
let scriptStartDelayId = 0
let scriptStartupTimeoutId = 0
let scriptStartAttempts = 0
let plannedLayerCount = 0
let nextLayerIndex = -1
let plannedTargetHeight = 0
let plannedHasBackground = false
let removedRootCount = 0
let processedTextCount = 0
let rasterizedLayerCount = 0
let mergedGroupCount = 0
let processHasStarted = false
let lastEngineActivity = 0

const phaseProgress = computed(() => phase.value === 'processing' && liveProgress.value
  ? liveProgress.value
  : ({
  idle: 0,
  reading: 10,
  waiting: 18,
  loading: 34,
  processing: 62,
  optimizing: 78,
  exporting: 92,
  success: 100,
  error: 100,
}[phase.value] ?? 0))

const formattedFileSize = computed(() => formatBytes(selectedFile.value?.size || 0))
const formattedResultSize = computed(() => formatBytes(resultSize.value))
const formattedElapsed = computed(() => {
  if (!elapsedSeconds.value) return '—'
  return elapsedSeconds.value < 60
    ? `${elapsedSeconds.value} 秒`
    : `${Math.floor(elapsedSeconds.value / 60)} 分 ${elapsedSeconds.value % 60} 秒`
})

const canSelectFile = computed(() => !isProcessing.value)
const supportsDirectoryAccess = typeof window !== 'undefined' && 'showDirectoryPicker' in window

function formatBytes(bytes) {
  if (!bytes) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / (1024 ** index)
  return `${value.toFixed(index === 0 ? 0 : value >= 10 ? 1 : 2)} ${units[index]}`
}

async function chooseOutputDirectory() {
  if (!canSelectFile.value || !window.showDirectoryPicker) return

  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' })
    const permission = await handle.requestPermission({ mode: 'readwrite' })
    if (permission !== 'granted') throw new Error('未获得文件夹写入权限')
    outputDirectoryHandle = handle
    outputDirectoryName.value = handle.name
    statusText.value = '已选择输出文件夹，现在可以选择任意位置的 PSD 文件'
    errorText.value = ''
  } catch (error) {
    if (error?.name !== 'AbortError') setError(error?.message || '无法访问所选文件夹')
  }
}

async function openFilePicker() {
  if (!canSelectFile.value) return

  if (outputDirectoryHandle && window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({
        startIn: outputDirectoryHandle,
        multiple: false,
        types: [{
          description: 'Photoshop PSD',
          accept: { 'image/vnd.adobe.photoshop': ['.psd'] },
        }],
      })
      if (!handle) return
      const file = await handle.getFile()
      prepareFile(file)
    } catch (error) {
      if (error?.name !== 'AbortError') setError(error?.message || '无法读取所选 PSD 文件')
    }
    return
  }

  fileInput.value?.click()
}

function onFileInput(event) {
  const [file] = event.target.files || []
  if (file) prepareFile(file)
  // 清空 input，允许用户连续选择同一个文件重试。
  event.target.value = ''
}

function onDrop(event) {
  isDragging.value = false
  if (!canSelectFile.value) return
  const [file] = event.dataTransfer?.files || []
  if (file) prepareFile(file)
}

function onDragOver(event) {
  event.preventDefault()
  if (canSelectFile.value) isDragging.value = true
}

function onDragLeave(event) {
  // 只有真正离开上传区域时才撤销高亮，避免子元素触发闪烁。
  if (!event.currentTarget.contains(event.relatedTarget)) isDragging.value = false
}

function prepareFile(file) {
  if (!/\.psd$/i.test(file.name)) {
    setError('请选择扩展名为 .psd 的文件。')
    return
  }

  resetRunState()
  selectedFile.value = file
  isProcessing.value = true
  phase.value = 'reading'
  statusText.value = '正在读取本地文件...'
  startedAt = Date.now()
  timerId = window.setInterval(() => {
    elapsedSeconds.value = Math.max(1, Math.floor((Date.now() - startedAt) / 1000))
  }, 1000)

  // 按需求使用 FileReader 读取为 ArrayBuffer，再交给 Photopea iframe。
  const reader = new FileReader()
  reader.onload = () => {
    if (!(reader.result instanceof ArrayBuffer)) {
      setError('浏览器未能读取该 PSD，请重新选择文件。')
      return
    }

    pendingBuffer.value = reader.result
    if (isEngineReady.value) {
      sendFileToPhotopea()
    } else {
      phase.value = 'waiting'
      statusText.value = '正在启动图像处理引擎...'
    }
  }
  reader.onerror = () => setError('读取文件失败，请检查文件是否可访问。')
  reader.readAsArrayBuffer(file)
}

function sendFileToPhotopea() {
  const targetWindow = photopeaFrame.value?.contentWindow
  const buffer = pendingBuffer.value
  if (!targetWindow || !(buffer instanceof ArrayBuffer)) return

  phase.value = 'loading'
  commandState.value = 'loading-file'
  statusText.value = '正在解析图层树...'
  pendingBuffer.value = null

  // 指定目标域名并转移二进制所有权，避免大 PSD 在内存中额外复制一份。
  targetWindow.postMessage(buffer, PHOTOPEA_ORIGIN, [buffer])
  armProcessingTimeout()
}

function sendScriptProbeToPhotopea() {
  const targetWindow = photopeaFrame.value?.contentWindow
  if (!targetWindow) {
    setError('处理引擎连接已中断，请刷新页面后重试。')
    return
  }

  commandState.value = 'probing-script'
  processHasStarted = false
  scriptStartAttempts += 1
  liveProgress.value = 32
  phase.value = 'processing'
  statusText.value = scriptStartAttempts > 1 ? '正在重新连接脚本运行环境...' : '正在连接脚本运行环境...'
  targetWindow.postMessage(PHOTOPEA_SCRIPT_PROBE, '*')
  armScriptStartupTimeout()
  armProcessingTimeout()
}

function queueScriptForPhotopea() {
  clearScriptStartDelay()
  commandState.value = 'waiting-script-start'
  statusText.value = '正在准备图层处理脚本...'
  scriptStartDelayId = window.setTimeout(() => {
    scriptStartDelayId = 0
    if (isProcessing.value && commandState.value === 'waiting-script-start') {
      sendScriptProbeToPhotopea()
    }
  }, 100)
}

function sendProcessingScriptToPhotopea() {
  const targetWindow = photopeaFrame.value?.contentWindow
  if (!targetWindow) {
    setError('处理引擎连接已中断，请刷新页面后重试。')
    return
  }

  commandState.value = 'processing-script'
  statusText.value = '正在完成图层校验并导出...'
  targetWindow.postMessage(buildPsdFinalizeScript({
    totalLayers: plannedLayerCount,
    targetHeight: plannedTargetHeight,
    hasBackground: plannedHasBackground,
    removedRoots: removedRootCount,
    textCount: processedTextCount,
    rasterizedCount: rasterizedLayerCount,
    groupCount: mergedGroupCount,
  }), '*')
}

function queueProcessingScriptForPhotopea() {
  clearScriptStartDelay()
  commandState.value = 'waiting-processing-script'
  statusText.value = '脚本运行环境已就绪，正在启动处理...'
  scriptStartDelayId = window.setTimeout(() => {
    scriptStartDelayId = 0
    if (isProcessing.value && commandState.value === 'waiting-processing-script') {
      sendPrepareScriptToPhotopea()
    }
  }, 100)
}

function sendPrepareScriptToPhotopea() {
  const targetWindow = photopeaFrame.value?.contentWindow
  if (!targetWindow) {
    setError('处理引擎连接已中断，请刷新页面后重试。')
    return
  }

  commandState.value = 'preparing-document'
  scriptStartAttempts += 1
  statusText.value = '正在读取文档结构并调整画布...'
  targetWindow.postMessage(PSD_PREPARE_SCRIPT, '*')
  armScriptStartupTimeout()
}

function sendNextLayerToPhotopea() {
  if (nextLayerIndex < 0) {
    sendProcessingScriptToPhotopea()
    return
  }

  const targetWindow = photopeaFrame.value?.contentWindow
  if (!targetWindow) {
    setError('处理引擎连接已中断，请刷新页面后重试。')
    return
  }

  commandState.value = 'processing-layer'
  const completedLayers = plannedLayerCount - nextLayerIndex
  statusText.value = `正在处理顶层图层 ${completedLayers}/${plannedLayerCount}...`
  targetWindow.postMessage(buildPsdLayerScript(nextLayerIndex, completedLayers, plannedLayerCount), '*')
}

function handlePhotopeaMessage(event) {
  // 同时验证窗口引用和来源，忽略页面中其他脚本发来的消息。
  if (event.source !== photopeaFrame.value?.contentWindow || event.origin !== PHOTOPEA_ORIGIN) return

  if (event.data instanceof ArrayBuffer) {
    handleExportedPsd(event.data)
    return
  }

  if (typeof event.data !== 'string') return
  lastEngineActivity = Date.now()

  if (event.data === 'done') {
    if (IS_E2E_TEST) auditText.value = `${auditText.value}${auditText.value ? ' | ' : ''}DONE:${commandState.value}`
    if (commandState.value === 'boot') {
      isEngineReady.value = true
      if (pendingBuffer.value) sendFileToPhotopea()
    } else if (commandState.value === 'loading-file') {
      queueScriptForPhotopea()
    } else if (commandState.value === 'probe-acknowledged') {
      queueProcessingScriptForPhotopea()
    } else if (commandState.value === 'prepare-acknowledged') {
      sendNextLayerToPhotopea()
    } else if (commandState.value === 'layer-acknowledged') {
      nextLayerIndex -= 1
      sendNextLayerToPhotopea()
    } else if (commandState.value === 'processing-script') {
      // 裸 done 可能是启动或上一条命令的延迟消息。
      // 只有已经收到 PROCESSING 业务标记后才把它视为当前脚本的结束信号，
      // 且再留出短暂时间等待紧邻其前后的 ArrayBuffer 到达。
      if (processHasStarted && phase.value !== 'success' && phase.value !== 'error') {
        window.setTimeout(() => {
          if (isProcessing.value && commandState.value === 'processing-script') {
            setError('脚本已结束，但未收到导出的 PSD 文件。')
          }
        }, 1500)
      }
    }
    return
  }

  if (!event.data.startsWith('PSD_EXPERT::')) return
  const [, stage, ...detailParts] = event.data.split('::')
  const detail = detailParts.join('::')
  if (IS_E2E_TEST) auditText.value = `${auditText.value}${auditText.value ? ' | ' : ''}${stage}:${detail}`

  if (stage === 'SCRIPT_READY') {
    if (commandState.value !== 'probing-script') return
    clearScriptStartupTimeout()
    scriptStartAttempts = 0
    commandState.value = 'probe-acknowledged'
    statusText.value = '脚本运行环境已确认，正在等待命令完成...'
  } else if (stage === 'PREPARED') {
    if (commandState.value !== 'preparing-document') return
    const [layerCountText, targetHeightText, backgroundText] = detail.split('|')
    const layerCount = Number(layerCountText)
    const targetHeight = Number(targetHeightText)
    if (!Number.isInteger(layerCount) || layerCount < 0 || !Number.isFinite(targetHeight) || targetHeight <= 0) {
      setError(`Photopea 返回了无效的顶层图层数：${detail}`)
      return
    }
    clearScriptStartupTimeout()
    scriptStartAttempts = 0
    plannedLayerCount = layerCount
    plannedTargetHeight = Math.round(targetHeight)
    plannedHasBackground = backgroundText === '1'
    nextLayerIndex = layerCount - 1
    commandState.value = 'prepare-acknowledged'
    statusText.value = `文档准备完成，共 ${layerCount} 个顶层图层`
  } else if (stage === 'LAYER_DONE') {
    if (commandState.value !== 'processing-layer') return
    const layerParts = detail.split('|')
    const currentText = layerParts.shift()
    const totalText = layerParts.shift()
    const removedText = layerParts.pop()
    const groupsText = layerParts.pop()
    const rasterizedText = layerParts.pop()
    const textText = layerParts.pop()
    const current = Number(currentText)
    const total = Number(totalText)
    if (!Number.isFinite(current) || !Number.isFinite(total) || total <= 0) {
      setError(`Photopea 返回了无效的图层进度：${detail}`)
      return
    }
    processedTextCount += Number(textText) || 0
    rasterizedLayerCount += Number(rasterizedText) || 0
    mergedGroupCount += Number(groupsText) || 0
    removedRootCount += Number(removedText) || 0
    liveProgress.value = Math.min(82, 35 + Math.round((current / total) * 47))
    statusText.value = `正在处理顶层图层 ${current}/${total}：${layerParts.join('|')}`
    commandState.value = 'layer-acknowledged'
  } else if (stage === 'FILE_ERROR') {
    setError(detail || 'Photopea 无法打开该 PSD 文件。')
  } else if (stage === 'PROCESSING') {
    processHasStarted = true
    clearScriptStartupTimeout()
    phase.value = 'processing'
    statusText.value = detail || '正在处理图层...'
  } else if (stage === 'PROGRESS') {
    const [currentText, totalText, ...nameParts] = detail.split('|')
    const current = Number(currentText)
    const total = Number(totalText)
    if (Number.isFinite(current) && Number.isFinite(total) && total > 0) {
      liveProgress.value = Math.min(82, 35 + Math.round((current / total) * 47))
      statusText.value = `正在处理图层 ${current}/${total}：${nameParts.join('|')}`
    }
  } else if (stage === 'OPTIMIZING') {
    phase.value = 'optimizing'
    liveProgress.value = 86
    statusText.value = detail || '正在进行无损计算...'
  } else if (stage === 'EXPORTING') {
    phase.value = 'exporting'
    statusText.value = detail || '正在封装无损 PSD...'
  } else if (stage === 'WARN') {
    warningText.value = detail
  } else if (stage === 'AUDIT') {
    auditText.value = detail
  } else if (stage === 'ERROR') {
    setError(detail || 'Photopea 脚本执行失败。')
  }
}

function downloadPsd(buffer, copyName) {
  const blob = new Blob([buffer], { type: 'image/vnd.adobe.photoshop' })
  const objectUrl = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = objectUrl
  link.download = copyName
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000)
}

async function savePsdCopy(buffer, copyName) {
  if (IS_E2E_TEST) {
    const response = await fetch('/__psd_test/output', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: buffer,
    })
    if (!response.ok) throw new Error(await response.text() || '测试输出写入失败')
    return true
  }

  if (!outputDirectoryHandle) return false

  let permission = await outputDirectoryHandle.queryPermission({ mode: 'readwrite' })
  if (permission !== 'granted') {
    permission = await outputDirectoryHandle.requestPermission({ mode: 'readwrite' })
  }
  if (permission !== 'granted') throw new Error('输出文件夹写入权限已失效')

  const outputHandle = await outputDirectoryHandle.getFileHandle(copyName, { create: true })
  const writable = await outputHandle.createWritable()
  try {
    await writable.write(buffer)
    await writable.close()
  } catch (error) {
    try { await writable.abort() } catch (abortError) {}
    throw error
  }
  return true
}

async function handleExportedPsd(buffer) {
  if (!isProcessing.value || commandState.value !== 'processing-script') return

  commandState.value = 'saving-file'
  resultSize.value = buffer.byteLength
  const originalName = selectedFile.value?.name || 'document.psd'
  const copyName = originalName.replace(/\.psd$/i, '') + '_已处理.psd'

  try {
    phase.value = 'exporting'
    statusText.value = '正在将副本写入输出文件夹...'
    const savedToOriginalDirectory = await savePsdCopy(buffer, copyName)
    if (savedToOriginalDirectory) {
      statusText.value = `处理完成，已保存为 ${copyName}`
    } else {
      downloadPsd(buffer, copyName)
      warningText.value = '当前浏览器未授权输出文件夹，副本已改为下载。'
      statusText.value = '处理完成，文件已开始下载'
    }
  } catch (error) {
    downloadPsd(buffer, copyName)
    warningText.value = `写入输出文件夹失败，已改为下载：${error?.message || error}`
    statusText.value = '处理完成，文件已开始下载'
  }

  phase.value = 'success'
  isProcessing.value = false
  commandState.value = 'idle'
  stopTimer()
  clearProcessingTimeout()

  // Photopea 在脚本内关闭临时文档会终止当前命令；导出完成后重载 iframe，
  // 一次性释放逐层处理产生的临时文档，并为下一份文件恢复干净引擎。
  window.setTimeout(() => {
    const frame = photopeaFrame.value
    if (!frame || isProcessing.value) return
    isEngineReady.value = false
    commandState.value = 'boot'
    frame.src = PHOTOPEA_URL
  }, 0)
}

function armProcessingTimeout() {
  clearProcessingTimeout()
  lastEngineActivity = Date.now()
  processingTimeoutId = window.setInterval(() => {
    if (!isProcessing.value) return
    const silentFor = Date.now() - lastEngineActivity
    const hardTimeout = processHasStarted ? 2 * 60 * 1000 : 5 * 60 * 1000
    if (silentFor > 30 * 1000 && silentFor <= hardTimeout) {
      warningText.value = processHasStarted
        ? '当前图层处理时间较长，程序仍在运行；连续 2 分钟无响应将自动恢复。'
        : '图像引擎正在执行同步图层运算，期间可能暂不回传进度；最长等待 5 分钟。'
    } else if (silentFor > hardTimeout) {
      const frame = photopeaFrame.value
      if (frame) frame.src = PHOTOPEA_URL
      setError('图像引擎超过安全时限仍未返回结果，已自动重启。请重新处理该文件。')
    }
  }, 5000)
}

function clearProcessingTimeout() {
  if (processingTimeoutId) window.clearInterval(processingTimeoutId)
  processingTimeoutId = 0
}

function armScriptStartupTimeout() {
  clearScriptStartupTimeout()
  scriptStartupTimeoutId = window.setTimeout(() => {
    scriptStartupTimeoutId = 0
    if (!isProcessing.value || processHasStarted) return
    const stalledState = commandState.value
    if (stalledState !== 'probing-script' && stalledState !== 'preparing-document') return

    if (scriptStartAttempts < 2) {
      warningText.value = '图层处理脚本首次启动未确认，正在自动重试。'
      if (stalledState === 'probing-script') sendScriptProbeToPhotopea()
      else sendPrepareScriptToPhotopea()
      return
    }

    const frame = photopeaFrame.value
    if (frame) frame.src = PHOTOPEA_URL
    setError('Photopea 连续两次未确认脚本启动，处理引擎已重启。请重新处理该文件。')
  }, 8000)
}

function clearScriptStartupTimeout() {
  if (scriptStartupTimeoutId) window.clearTimeout(scriptStartupTimeoutId)
  scriptStartupTimeoutId = 0
}

function clearScriptStartDelay() {
  if (scriptStartDelayId) window.clearTimeout(scriptStartDelayId)
  scriptStartDelayId = 0
}

function stopTimer() {
  if (timerId) window.clearInterval(timerId)
  timerId = 0
  if (startedAt) elapsedSeconds.value = Math.max(1, Math.floor((Date.now() - startedAt) / 1000))
}

function resetRunState() {
  stopTimer()
  clearProcessingTimeout()
  errorText.value = ''
  warningText.value = ''
  auditText.value = ''
  resultSize.value = 0
  elapsedSeconds.value = 0
  liveProgress.value = 0
  pendingBuffer.value = null
  commandState.value = isEngineReady.value ? 'idle' : 'boot'
  scriptStartAttempts = 0
  plannedLayerCount = 0
  nextLayerIndex = -1
  plannedTargetHeight = 0
  plannedHasBackground = false
  removedRootCount = 0
  processedTextCount = 0
  rasterizedLayerCount = 0
  mergedGroupCount = 0
  processHasStarted = false
  clearScriptStartDelay()
  clearScriptStartupTimeout()
}

function setError(message) {
  phase.value = 'error'
  statusText.value = '处理未完成'
  errorText.value = message
  isProcessing.value = false
  pendingBuffer.value = null
  commandState.value = isEngineReady.value ? 'idle' : 'boot'
  scriptStartAttempts = 0
  plannedLayerCount = 0
  nextLayerIndex = -1
  plannedTargetHeight = 0
  plannedHasBackground = false
  removedRootCount = 0
  processedTextCount = 0
  rasterizedLayerCount = 0
  mergedGroupCount = 0
  processHasStarted = false
  clearScriptStartDelay()
  clearScriptStartupTimeout()
  stopTimer()
  clearProcessingTimeout()
}

async function startE2eTest() {
  try {
    const response = await fetch('/__psd_test/input')
    if (!response.ok) throw new Error(await response.text() || '测试 PSD 读取失败')
    const fileName = decodeURIComponent(response.headers.get('x-psd-file-name') || 'test.psd')
    const blob = await response.blob()
    prepareFile(new File([blob], fileName, { type: 'image/vnd.adobe.photoshop' }))
  } catch (error) {
    setError(error?.message || '端到端测试启动失败')
  }
}

onMounted(() => {
  window.addEventListener('message', handlePhotopeaMessage)
  if (IS_E2E_TEST) startE2eTest()
})

onBeforeUnmount(() => {
  window.removeEventListener('message', handlePhotopeaMessage)
  stopTimer()
  clearProcessingTimeout()
  clearScriptStartDelay()
  clearScriptStartupTimeout()
})
</script>

<template>
  <main class="relative min-h-screen overflow-hidden bg-[#07100e] px-4 py-5 text-[#eefcf7] sm:px-6 lg:px-8 lg:py-7">
    <div class="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      <div class="absolute -left-28 top-20 h-80 w-80 rounded-full bg-[#2be79c]/10 blur-[110px]" />
      <div class="absolute -right-28 top-0 h-96 w-96 rounded-full bg-[#a4ff4f]/8 blur-[120px]" />
      <div class="absolute inset-0 opacity-[0.035] [background-image:linear-gradient(rgba(255,255,255,.7)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,.7)_1px,transparent_1px)] [background-size:44px_44px]" />
    </div>

    <div class="relative mx-auto max-w-[1440px]">
      <header class="animate-rise mb-5 flex items-center justify-between rounded-[24px] border border-white/8 bg-white/[0.035] px-4 py-3 backdrop-blur-xl sm:px-5">
        <div class="flex min-w-0 items-center gap-3">
          <div class="grid h-10 w-10 shrink-0 place-items-center rounded-[13px] bg-[#70f5bd] font-black text-[#07100e] shadow-[0_0_30px_rgba(112,245,189,.22)]">P</div>
          <div class="min-w-0">
            <p class="truncate text-sm font-semibold tracking-wide text-white">PSD 极速处理专家</p>
            <p class="hidden text-[11px] tracking-[0.18em] text-[#8ba49b] uppercase sm:block">Browser automation suite</p>
          </div>
        </div>
        <div class="flex items-center gap-2 rounded-full border border-white/8 bg-black/15 px-3 py-2 text-xs text-[#a9bbb5]">
          <span class="h-2 w-2 rounded-full" :class="isEngineReady ? 'bg-[#70f5bd] shadow-[0_0_10px_#70f5bd]' : 'animate-pulse bg-amber-300'" />
          {{ isEngineReady ? '处理引擎已就绪' : '正在连接引擎' }}
        </div>
      </header>

      <section class="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <article class="animate-rise delay-1 relative overflow-hidden rounded-[30px] border border-white/8 bg-[#0c1815]/90 p-6 shadow-[0_28px_80px_rgba(0,0,0,.24)] lg:col-span-8 lg:min-h-[490px] lg:p-9">
          <div class="relative z-10 flex h-full flex-col">
            <div class="mb-7 max-w-2xl">
              <div class="mb-4 inline-flex items-center gap-2 rounded-full border border-[#70f5bd]/18 bg-[#70f5bd]/7 px-3 py-1.5 text-[11px] font-semibold tracking-[0.16em] text-[#70f5bd] uppercase">
                <span>✦</span> Local-first PSD workflow
              </div>
              <h1 class="whitespace-nowrap text-[clamp(1.65rem,3.5vw,3.5rem)] leading-none font-semibold tracking-[-0.055em] text-white">
                复杂图层，<span class="text-[#70f5bd]">一键规整。</span>
              </h1>
              <p class="mt-5 max-w-xl text-sm leading-7 text-[#9cb1aa] sm:text-base">
                自动解锁背景、栅格化文字、合并嵌套图层组并规范命名。全程在浏览器内完成，保留 PSD 原始画布质量。
              </p>
            </div>

            <div v-if="supportsDirectoryAccess" class="mb-4 flex flex-wrap items-center gap-3">
              <button
                type="button"
                class="rounded-xl border border-[#70f5bd]/25 bg-[#70f5bd]/8 px-4 py-2 text-sm font-semibold text-[#70f5bd] transition hover:bg-[#70f5bd]/14 disabled:cursor-wait disabled:opacity-50"
                :disabled="!canSelectFile"
                @click.stop="chooseOutputDirectory"
              >
                {{ outputDirectoryName ? '更换输出文件夹' : '选择输出文件夹' }}
              </button>
              <span class="text-xs text-[#789087]">
                {{ outputDirectoryName ? `副本将写入：${outputDirectoryName}` : '授权后可将处理副本保存到指定目录' }}
              </span>
            </div>

            <div
              class="group relative mt-auto min-h-[188px] cursor-pointer overflow-hidden rounded-[24px] border border-dashed p-5 transition duration-300 sm:p-6"
              :class="[
                isDragging ? 'border-[#70f5bd] bg-[#70f5bd]/10' : 'border-white/16 bg-black/12 hover:border-[#70f5bd]/55 hover:bg-[#70f5bd]/[0.045]',
                !canSelectFile ? 'cursor-wait' : '',
              ]"
              role="button"
              :tabindex="canSelectFile ? 0 : -1"
              :aria-disabled="!canSelectFile"
              aria-label="选择或拖入 PSD 文件"
              @click="openFilePicker"
              @keydown.enter.prevent="openFilePicker"
              @keydown.space.prevent="openFilePicker"
              @dragover="onDragOver"
              @dragleave="onDragLeave"
              @drop.prevent="onDrop"
            >
              <input ref="fileInput" class="sr-only" type="file" accept=".psd,image/vnd.adobe.photoshop" @change="onFileInput">

              <div v-if="!isProcessing && phase !== 'success'" class="flex h-full min-h-[140px] flex-col items-center justify-center text-center">
                <div class="mb-4 grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.055] text-2xl transition duration-300 group-hover:-translate-y-1 group-hover:border-[#70f5bd]/35">↥</div>
                <p class="font-semibold text-white">拖入 PSD 文件，或点击选择</p>
                <p class="mt-2 text-xs text-[#789087]">仅支持 .PSD · 文件不会上传到我们的服务器</p>
              </div>

              <div v-else-if="isProcessing" class="flex min-h-[140px] flex-col justify-center">
                <div class="mb-5 flex items-start justify-between gap-4">
                  <div class="min-w-0">
                    <p class="mb-1 text-xs font-medium tracking-[0.12em] text-[#70f5bd] uppercase">Processing</p>
                    <p class="truncate text-lg font-semibold text-white">{{ selectedFile?.name }}</p>
                  </div>
                  <div class="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-[#70f5bd]/25 bg-[#70f5bd]/8">
                    <span class="h-5 w-5 animate-spin rounded-full border-2 border-[#70f5bd]/25 border-t-[#70f5bd]" />
                  </div>
                </div>
                <p class="mb-3 text-sm text-[#b7c8c2]">{{ statusText }}</p>
                <div class="h-2 overflow-hidden rounded-full bg-white/7">
                  <div class="relative h-full rounded-full bg-[#70f5bd] transition-[width] duration-700" :style="{ width: `${phaseProgress}%` }">
                    <span class="absolute inset-y-0 left-0 w-1/3 animate-[sweep_1.5s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-white/50 to-transparent" />
                  </div>
                </div>
                <div class="mt-3 flex justify-between text-[11px] text-[#6f877e]">
                  <span>{{ phaseProgress }}%</span><span>{{ formattedElapsed }}</span>
                </div>
              </div>

              <div v-else class="flex min-h-[140px] flex-col items-center justify-center text-center">
                <div class="mb-4 grid h-14 w-14 place-items-center rounded-full bg-[#70f5bd] text-xl font-black text-[#07100e] shadow-[0_0_34px_rgba(112,245,189,.25)]">✓</div>
                <p class="text-lg font-semibold text-white">文件已处理完成</p>
                <p class="mt-2 text-sm text-[#8da39a]">{{ statusText }} · 点击此处可处理下一个文件</p>
              </div>
            </div>

            <p v-if="errorText" class="mt-3 rounded-xl border border-red-400/20 bg-red-400/8 px-4 py-3 text-sm text-red-200">{{ errorText }}</p>
            <p v-else-if="warningText" class="mt-3 rounded-xl border border-amber-300/15 bg-amber-300/7 px-4 py-3 text-sm text-amber-100">提示：{{ warningText }}</p>
            <p v-if="auditText" class="mt-3 text-xs text-[#789087]">处理统计：{{ auditText }}</p>
          </div>
          <div class="pointer-events-none absolute -right-24 -top-28 h-72 w-72 rounded-full border border-[#70f5bd]/10" />
          <div class="pointer-events-none absolute -right-10 -top-16 h-44 w-44 rounded-full border border-[#70f5bd]/10" />
        </article>

        <article class="animate-rise delay-2 flex min-h-[320px] flex-col rounded-[30px] border border-white/8 bg-[#d9ff72] p-6 text-[#0a1713] lg:col-span-4 lg:min-h-[490px] lg:p-8">
          <div class="flex items-center justify-between">
            <p class="text-xs font-bold tracking-[0.16em] uppercase">Automation map</p>
            <span class="grid h-9 w-9 place-items-center rounded-full border border-black/15 text-lg">↘</span>
          </div>
          <h2 class="mt-7 text-3xl leading-tight font-semibold tracking-[-0.045em]">四步完成<br>图层标准化</h2>
          <ol class="mt-8 space-y-2">
            <li v-for="(item, index) in ['背景层解锁并命名 back', '文字图层即时栅格化', '顶层图层组整体合并', '其余图层统一命名 sucai']" :key="item" class="flex items-center gap-3 rounded-2xl border border-black/10 bg-white/25 p-3.5">
              <span class="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#0a1713] text-[11px] font-bold text-[#d9ff72]">0{{ index + 1 }}</span>
              <span class="text-sm font-semibold">{{ item }}</span>
            </li>
          </ol>
          <p class="mt-auto pt-5 text-xs leading-5 text-black/55">处理任务按顶层图层由下至上分片执行；图层组按当前可见效果一次性合并，避免嵌套重复渲染。</p>
        </article>

        <article class="animate-rise delay-2 rounded-[26px] border border-white/8 bg-[#101e1a] p-6 lg:col-span-4">
          <div class="mb-8 flex items-center justify-between">
            <span class="grid h-10 w-10 place-items-center rounded-2xl bg-[#70f5bd]/10 text-lg text-[#70f5bd]">⌁</span>
            <span class="rounded-full border border-white/8 px-3 py-1 text-[10px] tracking-[0.14em] text-[#7e958c] uppercase">Private</span>
          </div>
          <h3 class="text-xl font-semibold tracking-tight text-white">本地优先，数据不落库</h3>
          <p class="mt-3 text-sm leading-6 text-[#82978f]">PSD 直接从当前浏览器发送至嵌入式 Photopea 引擎，处理结果随即返回并下载。</p>
        </article>

        <article class="animate-rise delay-3 rounded-[26px] border border-white/8 bg-[#f1f4ec] p-6 text-[#0a1713] lg:col-span-4">
          <p class="text-xs font-bold tracking-[0.14em] text-black/45 uppercase">Current job</p>
          <div class="mt-7 grid grid-cols-3 gap-3">
            <div>
              <p class="text-2xl font-semibold tracking-tight">{{ formattedFileSize }}</p>
              <p class="mt-1 text-[11px] text-black/45">原始文件</p>
            </div>
            <div>
              <p class="text-2xl font-semibold tracking-tight">{{ formattedResultSize }}</p>
              <p class="mt-1 text-[11px] text-black/45">导出文件</p>
            </div>
            <div>
              <p class="text-2xl font-semibold tracking-tight">{{ formattedElapsed }}</p>
              <p class="mt-1 text-[11px] text-black/45">处理耗时</p>
            </div>
          </div>
          <div class="mt-8 h-px bg-black/10" />
          <p class="mt-4 truncate text-xs font-medium text-black/55">{{ selectedFile?.name || '尚未选择文件' }}</p>
        </article>

        <article class="animate-rise delay-3 flex flex-col justify-between rounded-[26px] border border-[#70f5bd]/12 bg-gradient-to-br from-[#17362c] to-[#0d1b17] p-6 lg:col-span-4">
          <div class="flex items-center gap-2 text-xs font-semibold tracking-[0.14em] text-[#70f5bd] uppercase"><span>●</span> Quality lock</div>
          <div class="mt-9">
            <p class="text-4xl font-semibold tracking-[-0.05em] text-white">100%</p>
            <p class="mt-2 text-sm text-[#8da49b]">保持原始画布尺寸与像素质量</p>
          </div>
        </article>
      </section>

      <footer class="mt-5 flex flex-col gap-2 px-2 text-[11px] text-[#536961] sm:flex-row sm:items-center sm:justify-between">
        <p>PSD SPEED EXPERT · CLIENT-SIDE AUTOMATION</p>
        <p>处理期间请勿关闭当前页面</p>
      </footer>
    </div>

    <!-- 保持 Photopea 在视口内拥有真实渲染尺寸，避免 Chromium 暂停离屏 iframe 的脚本调度。 -->
    <iframe
      ref="photopeaFrame"
      :src="PHOTOPEA_URL"
      title="Photopea PSD 处理引擎"
      class="pointer-events-none fixed inset-0 -z-10 h-screen w-screen border-0 opacity-[0.01]"
      aria-hidden="true"
    />
  </main>
</template>
