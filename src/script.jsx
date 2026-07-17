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

export function buildPsdLayerScript(layerIndex, completedLayers, totalLayers) {
  const safeIndex = Math.max(0, Math.floor(Number(layerIndex) || 0))
  const safeCompleted = Math.max(1, Math.floor(Number(completedLayers) || 1))
  const safeTotal = Math.max(1, Math.floor(Number(totalLayers) || 1))
  return String.raw`
var textCount = 0, rasterizedCount = 0, groupCount = 0, removedRoot = 0;
var unlock = function (x) {
    try { x.allLocked = false; } catch (e1) {}
    try { x.pixelsLocked = false; } catch (e2) {}
    try { x.positionLocked = false; } catch (e3) {}
    try { x.transparentPixelsLocked = false; } catch (e4) {}
    try { if (x.isBackgroundLayer) x.isBackgroundLayer = false; } catch (e5) {}
};
try {
    app.echoToOE("PSD_EXPERT::PROCESSING::Processing top-level layer ${safeIndex + 1}");
    var doc = app.activeDocument;
    var layer = doc.layers[${safeIndex}];
    if (!layer) throw new Error("Top-level layer ${safeIndex} no longer exists");
    var layerName = String(layer.name);
    unlock(layer);
    if (layer.typename === "LayerSet") {
        doc.activeLayer = layer;
        if (layer.layers.length === 0) {
            layer.remove();
            removedRoot = 1;
        } else layer.merge();
        groupCount += 1;
    } else if (layer.typename === "ArtLayer") {
        try { if (layer.kind === LayerKind.TEXT) textCount += 1; } catch (ignored2) {}
        doc.activeLayer = layer;
        layer.rasterize(RasterizeType.ENTIRELAYER);
        try {
            var styleDescriptor = new ActionDescriptor();
            var styleReference = new ActionReference();
            styleReference.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
            styleDescriptor.putReference(charIDToTypeID("null"), styleReference);
            styleDescriptor.putEnumerated(charIDToTypeID("What"), stringIDToTypeID("rasterizeItem"), stringIDToTypeID("layerStyle"));
            executeAction(stringIDToTypeID("rasterizeLayer"), styleDescriptor, DialogModes.NO);
        } catch (ignored3) {}
        rasterizedCount += 1;
    }
    app.echoToOE("PSD_EXPERT::LAYER_DONE::${safeCompleted}|${safeTotal}|" + layerName + "|" + textCount + "|" + rasterizedCount + "|" + groupCount + "|" + removedRoot);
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
  return String.raw`
try {
    app.echoToOE("PSD_EXPERT::PROCESSING::Finalizing layer structure");
    var d = app.activeDocument;
    var layers = [], i, x, backs = 0;
    for (i = 0; i < d.layers.length; i++) layers.push(d.layers[i]);
    for (i = 0; i < layers.length; i++) {
        x = layers[i];
        try { x.allLocked = false; } catch (ignored1) {}
        x.name = ${hasBackground} && i === layers.length - 1 ? "back" : "sucai";
    }
    if (Math.round(d.width.value) != 750) throw new Error("Invalid output width");
    if (Math.round(d.height.value) != ${targetHeight}) throw new Error("Invalid output height");
    if (Math.round(d.resolution) != 72) throw new Error("Invalid output resolution");
    if (layers.length != ${totalLayers - removedRoots}) throw new Error("Unexpected top-level layer count");
    for (i = 0; i < layers.length; i++) {
        if (layers[i].typename != "ArtLayer") throw new Error("An unmerged layer group remains");
        if (layers[i].name === "back") backs += 1;
        else if (layers[i].name != "sucai") throw new Error("A layer has an invalid name");
    }
    if (${hasBackground} && backs != 1) throw new Error("Invalid background layer count");
    if (!${hasBackground} && backs != 0) throw new Error("Invalid background layer count");
    app.echoToOE("PSD_EXPERT::AUDIT::top=" + d.layers.length + ",text=${textCount},rasterized=${rasterizedCount},groups=${groupCount},size=750x${targetHeight}@72PPI");
    app.echoToOE("PSD_EXPERT::EXPORTING::Generating optimized PSD copy");
    d.saveToOE("psd");
} catch (error) {
    app.echoToOE("PSD_EXPERT::ERROR::" + (error.message || String(error)));
}
`
}
