export const PSD_PREPARE_SCRIPT = String.raw`
try {
    app.echoToOE("PSD_EXPERT::PROCESSING::Preparing document");
    if (!app.documents || app.documents.length === 0) throw new Error("No PSD document is open");
    var d = app.activeDocument;
    var w = parseFloat(String(d.width));
    var h = parseFloat(String(d.height));
    var th = Math.round(h * 750 / w);
    var n = d.layers.length;
    var bg = false;
    if (n > 0) {
        var b = d.layers[n - 1];
        if (b.typename === "ArtLayer") {
            try { bg = b.isBackgroundLayer === true; } catch (ignored1) {}
            var bn = String(b.name).toLowerCase();
            if (bn === "background" || bn === "back" || bn === "\u80cc\u666f") bg = true;
        }
    }
    app.echoToOE("PSD_EXPERT::OPTIMIZING::Resizing to 750 px at 72 PPI");
    d.resizeImage(750, th, 72, ResampleMethod.BICUBIC);
    app.echoToOE("PSD_EXPERT::PREPARED::" + n + "|" + th + "|" + (bg ? 1 : 0));
} catch (error) {
    app.echoToOE("PSD_EXPERT::ERROR::" + (error.message || String(error)));
}
`

export function buildPsdLayerBatchScript(startLayerIndex, batchSize, totalLayers) {
  const safeStartIndex = Math.max(0, Math.floor(Number(startLayerIndex) || 0))
  const safeBatchSize = Math.max(1, Math.floor(Number(batchSize) || 1))
  const safeTotal = Math.max(1, Math.floor(Number(totalLayers) || 1))
  const safeEndIndex = Math.max(-1, safeStartIndex - safeBatchSize)
  return String.raw`
var textCount = 0, rasterizedCount = 0, groupCount = 0, adjustmentMerged = 0, adjustmentRemoved = 0, removedRoot = 0;
var unlock = function (x) {
    try { x.allLocked = false; } catch (e1) {}
    try { x.pixelsLocked = false; } catch (e2) {}
    try { x.positionLocked = false; } catch (e3) {}
    try { x.transparentPixelsLocked = false; } catch (e4) {}
    try { if (x.isBackgroundLayer) x.isBackgroundLayer = false; } catch (e5) {}
};
var isEmptyArtLayer = function (x) {
    try {
        var b = x.bounds;
        var left = parseFloat(String(b[0]));
        var top = parseFloat(String(b[1]));
        var right = parseFloat(String(b[2]));
        var bottom = parseFloat(String(b[3]));
        return !isFinite(left) || !isFinite(top) || !isFinite(right) || !isFinite(bottom) || right <= left || bottom <= top;
    } catch (e6) {
        return true;
    }
};
var isAdjustmentKind = function (kind) {
    return kind === LayerKind.BRIGHTNESSCONTRAST ||
        kind === LayerKind.LEVELS ||
        kind === LayerKind.CURVES ||
        kind === LayerKind.EXPOSURE ||
        kind === LayerKind.VIBRANCE ||
        kind === LayerKind.HUESATURATION ||
        kind === LayerKind.COLORBALANCE ||
        kind === LayerKind.BLACKANDWHITE ||
        kind === LayerKind.PHOTOFILTER ||
        kind === LayerKind.CHANNELMIXER ||
        kind === LayerKind.COLORLOOKUP ||
        kind === LayerKind.INVERSION ||
        kind === LayerKind.POSTERIZE ||
        kind === LayerKind.THRESHOLD ||
        kind === LayerKind.GRADIENTMAP ||
        kind === LayerKind.SELECTIVECOLOR;
};
try {
    var doc = app.activeDocument;
    var layer, layerKind, layerName, layerIndex, completedLayers;
    var layerClassId = charIDToTypeID("Lyr ");
    var ordinalId = charIDToTypeID("Ordn");
    var targetId = charIDToTypeID("Trgt");
    var nullId = charIDToTypeID("null");
    var whatId = charIDToTypeID("What");
    var rasterizeItemId = stringIDToTypeID("rasterizeItem");
    var layerStyleId = stringIDToTypeID("layerStyle");
    var rasterizeLayerId = stringIDToTypeID("rasterizeLayer");
    app.echoToOE("PSD_EXPERT::PROCESSING::Processing layer batch");
    for (layerIndex = ${safeStartIndex}; layerIndex > ${safeEndIndex}; layerIndex--) {
        textCount = 0;
        rasterizedCount = 0;
        groupCount = 0;
        adjustmentMerged = 0;
        adjustmentRemoved = 0;
        removedRoot = 0;
        layer = doc.layers[layerIndex];
        if (!layer) throw new Error("Top-level layer " + layerIndex + " no longer exists");
        layerKind = null;
        if (layer.typename === "ArtLayer") {
            try { layerKind = layer.kind; } catch (ignoredKind) {}
        }
        layerName = String(layer.name);
        unlock(layer);
        if (layer.typename === "LayerSet") {
            doc.activeLayer = layer;
            if (layer.layers.length === 0) {
                layer.remove();
                removedRoot = 1;
            } else {
                layer.merge();
                layer = doc.activeLayer;
                if (layer && layer.typename === "ArtLayer" && isEmptyArtLayer(layer)) {
                    layer.remove();
                    removedRoot = 1;
                }
            }
            groupCount = 1;
        } else if (isAdjustmentKind(layerKind)) {
            if (!layer.visible) {
                layer.remove();
                removedRoot = 1;
                adjustmentRemoved = 1;
            } else if (layer.grouped === true) {
                var mergeTarget = doc.layers[layerIndex + 1];
                if (!mergeTarget || mergeTarget.typename !== "ArtLayer") {
                    throw new Error("Clipped adjustment layer has no safe raster target: " + layerName);
                }
                doc.activeLayer = layer;
                layer = layer.merge();
                if (!layer) layer = doc.activeLayer;
                var mergedLayerKind = null;
                if (layer && layer.typename === "ArtLayer") {
                    try { mergedLayerKind = layer.kind; } catch (ignoredMergedKind) {}
                }
                if (!layer || layer.typename !== "ArtLayer" || isAdjustmentKind(mergedLayerKind)) {
                    throw new Error("Adjustment layer did not merge into a raster layer: " + layerName);
                }
                unlock(layer);
                removedRoot = 1;
                adjustmentMerged = 1;
                if (isEmptyArtLayer(layer)) {
                    layer.remove();
                    removedRoot += 1;
                }
            } else {
                throw new Error("Visible ungrouped adjustment layer cannot be safely flattened: " + layerName);
            }
        } else if (layer.typename === "ArtLayer") {
            if (layerKind === LayerKind.TEXT) textCount = 1;
            doc.activeLayer = layer;
            layer.rasterize(RasterizeType.ENTIRELAYER);
            try {
                var styleDescriptor = new ActionDescriptor();
                var styleReference = new ActionReference();
                styleReference.putEnumerated(layerClassId, ordinalId, targetId);
                styleDescriptor.putReference(nullId, styleReference);
                styleDescriptor.putEnumerated(whatId, rasterizeItemId, layerStyleId);
                executeAction(rasterizeLayerId, styleDescriptor, DialogModes.NO);
            } catch (ignored3) {}
            rasterizedCount = 1;
            if (isEmptyArtLayer(layer)) {
                layer.remove();
                removedRoot = 1;
            }
        }
        completedLayers = ${safeTotal} - layerIndex;
        app.echoToOE("PSD_EXPERT::LAYER_DONE::" + completedLayers + "|${safeTotal}|" + layerName + "|" + textCount + "|" + rasterizedCount + "|" + groupCount + "|" + adjustmentMerged + "|" + adjustmentRemoved + "|" + removedRoot);
    }
    app.echoToOE("PSD_EXPERT::BATCH_DONE::${safeEndIndex}");
} catch (error) {
    app.echoToOE("PSD_EXPERT::ERROR::" + (error.message || String(error)));
}
`
}

export function buildPsdFinalizeScript(summary) {
  const totalLayers = Math.max(0, Math.floor(Number(summary.totalLayers) || 0))
  const targetHeight = Math.max(1, Math.floor(Number(summary.targetHeight) || 1))
  const hasBackground = summary.hasBackground ? 1 : 0
  const removedRoots = Math.max(0, Math.floor(Number(summary.removedRoots) || 0))
  const textCount = Math.max(0, Math.floor(Number(summary.textCount) || 0))
  const rasterizedCount = Math.max(0, Math.floor(Number(summary.rasterizedCount) || 0))
  const groupCount = Math.max(0, Math.floor(Number(summary.groupCount) || 0))
  const adjustmentMerged = Math.max(0, Math.floor(Number(summary.adjustmentMerged) || 0))
  const adjustmentRemoved = Math.max(0, Math.floor(Number(summary.adjustmentRemoved) || 0))
  return String.raw`
try {
    app.echoToOE("PSD_EXPERT::PROCESSING::Finalizing layer structure");
    var d = app.activeDocument;
    var layers = [], i, x, backs = 0;
    for (i = 0; i < d.layers.length; i++) layers.push(d.layers[i]);
    for (i = 0; i < layers.length; i++) {
        x = layers[i];
        try { x.allLocked = false; } catch (ignored1) {}
        x.name = i === layers.length - 1 ? "back" : "sucai";
    }
    if (Math.round(d.width.value) != 750) throw new Error("Invalid output width");
    if (Math.round(d.height.value) != ${targetHeight}) throw new Error("Invalid output height");
    if (Math.round(d.resolution) != 72) throw new Error("Invalid output resolution");
    if (layers.length != ${totalLayers - removedRoots}) throw new Error("Unexpected top-level layer count");
    for (i = 0; i < layers.length; i++) {
        if (layers[i].typename != "ArtLayer") throw new Error("An unmerged layer group remains");
        if (layers[i].kind != LayerKind.NORMAL) throw new Error("A non-raster top-level layer remains: " + layers[i].name);
        if (layers[i].name === "back") backs += 1;
        else if (layers[i].name != "sucai") throw new Error("A layer has an invalid name");
    }
    if (layers.length > 0 && backs != 1) throw new Error("Invalid background layer count");
    if (layers.length === 0 && backs != 0) throw new Error("Invalid background layer count");
    app.echoToOE("PSD_EXPERT::AUDIT::top=" + d.layers.length + ",removed=${removedRoots},adjustmentMerged=${adjustmentMerged},adjustmentRemoved=${adjustmentRemoved},text=${textCount},rasterized=${rasterizedCount},groups=${groupCount},size=750x${targetHeight}@72PPI");
    app.echoToOE("PSD_EXPERT::EXPORTING_PREVIEW::Generating JPG preview");
    d.saveToOE("jpg");
    app.echoToOE("PSD_EXPERT::EXPORTING_PSD::Generating optimized PSD copy");
    d.saveToOE("psd");
} catch (error) {
    app.echoToOE("PSD_EXPERT::ERROR::" + (error.message || String(error)));
}
`
}
