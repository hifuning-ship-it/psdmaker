import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parseLayerDoneDetail } from '../src/layer-progress.js'

const source = await readFile(new URL('../src/script.jsx', import.meta.url), 'utf8')
const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const { buildPsdFinalizeScript, buildPsdLayerBatchScript } = await import(moduleUrl)

const script = buildPsdLayerBatchScript(9, 8, 10)
assert.doesNotThrow(() => new Function(script))
assert.match(script, /for \(layerIndex = 9; layerIndex > 1; layerIndex--\)/)
assert.match(script, /PSD_EXPERT::LAYER_DONE::/)
assert.match(script, /PSD_EXPERT::BATCH_DONE::1/)
assert.match(script, /completedLayers = 10 - layerIndex/)
assert.match(script, /LayerKind\.CURVES/)
assert.match(script, /isAdjustmentKind\(layerKind\)/)
assert.match(script, /layerKind = layer\.kind/)
assert.doesNotMatch(script, /if \(layer\.kind === LayerKind\.TEXT\)/)
assert.match(script, /if \(!layer\.visible\)/)
assert.match(script, /else if \(layer\.grouped === true\)/)
assert.match(script, /layer = layer\.merge\(\)/)
assert.match(script, /Visible ungrouped adjustment layer/)
assert.match(script, /adjustmentMerged.*adjustmentRemoved.*removedRoot/)

const finalBatch = buildPsdLayerBatchScript(2, 8, 10)
assert.doesNotThrow(() => new Function(finalBatch))
assert.match(finalBatch, /for \(layerIndex = 2; layerIndex > -1; layerIndex--\)/)
assert.match(finalBatch, /PSD_EXPERT::BATCH_DONE::-1/)

const finalizeScript = buildPsdFinalizeScript({
  totalLayers: 10,
  targetHeight: 500,
  removedRoots: 2,
  adjustmentMerged: 1,
  adjustmentRemoved: 1,
})
assert.doesNotThrow(() => new Function(finalizeScript))
assert.match(finalizeScript, /adjustmentMerged=1/)
assert.match(finalizeScript, /adjustmentRemoved=1/)
assert.match(finalizeScript, /layers\[i\]\.kind != LayerKind\.NORMAL/)

assert.deepEqual(parseLayerDoneDetail('3|10|title|with|pipes|1|2|0|1|0|1'), {
  current: 3,
  total: 10,
  layerName: 'title|with|pipes',
  texts: 1,
  rasterized: 2,
  groups: 0,
  adjustmentMerged: 1,
  adjustmentRemoved: 0,
  removedRoots: 1,
})
assert.throws(() => parseLayerDoneDetail('3|10|broken'), /不完整/)
assert.throws(() => parseLayerDoneDetail('3|10|name|1|2|0|-1|0|1'), /无效/)

console.log('ExtendScript batch generation tests passed')
