export function parseLayerDoneDetail(detail) {
  const parts = String(detail || '').split('|')
  if (parts.length < 9) throw new Error(`Photopea 返回了不完整的图层统计：${detail}`)

  const current = Number(parts.shift())
  const total = Number(parts.shift())
  const removedRoots = Number(parts.pop())
  const adjustmentRemoved = Number(parts.pop())
  const adjustmentMerged = Number(parts.pop())
  const groups = Number(parts.pop())
  const rasterized = Number(parts.pop())
  const texts = Number(parts.pop())
  const metrics = [texts, rasterized, groups, adjustmentMerged, adjustmentRemoved, removedRoots]

  if (!Number.isInteger(current) || !Number.isInteger(total) || total <= 0 ||
    metrics.some((value) => !Number.isInteger(value) || value < 0)) {
    throw new Error(`Photopea 返回了无效的图层进度：${detail}`)
  }

  return {
    current,
    total,
    layerName: parts.join('|'),
    texts,
    rasterized,
    groups,
    adjustmentMerged,
    adjustmentRemoved,
    removedRoots,
  }
}
