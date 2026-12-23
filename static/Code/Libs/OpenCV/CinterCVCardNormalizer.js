/*
CinterCVCardNormalizer.js
-----------------------
Optional OpenCV.js-backed Stage 1 card image normalizer for Identifire.

Contract:
- This module performs image cleanup only. It never returns OCR text and never
  participates in recognition.
- Caller provides locator OCR boxes from Stage 1. Those boxes are used only to
  restrict the OpenCV search to a local region and score candidate contours.
- Output is a canonical, aspect-correct card image with the outer edge band
  always filled from the card border color so rounded corners / scanner gaps do
  not leak into SOURCE artwork or final OCR.
*/
(function (global) {
    'use strict';

    var MODULE_VERSION = 'opencv-ios-stage1-parity-v111_work_crop_geometry';

    function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
    function clean(v) { return String(v == null ? '' : v).trim(); }
    function nowMs() { return (global.performance && performance.now) ? performance.now() : Date.now(); }

    function loadImageFromBlob(blob, logStep) {
        return new Promise(function (resolve, reject) {
            try {
                var log = (typeof logStep === 'function') ? logStep : function () { };
                // createImageBitmap is usually fast, but in this pipeline we need
                // deterministic diagnostics.  Use HTMLImage by default unless the
                // caller explicitly opts into createImageBitmap.  This avoids a
                // silent browser/codec stall being mistaken for an OpenCV stall.
                if (global.createImageBitmap && blob && blob.__useCreateImageBitmapForStage1 === true) {
                    log('image-decode-createImageBitmap-enter', { blobSize: blob && blob.size });
                    global.createImageBitmap(blob).then(function (img) {
                        log('image-decode-createImageBitmap-exit', { width: img && img.width, height: img && img.height });
                        resolve(img);
                    }).catch(function (e) {
                        log('image-decode-createImageBitmap-failed', { error: String(e && e.message || e) });
                        log('image-decode-htmlimage-enter', { blobSize: blob && blob.size });
                        loadHTMLImage(blob).then(function (img) {
                            log('image-decode-htmlimage-exit', { width: img && (img.width || img.naturalWidth), height: img && (img.height || img.naturalHeight) });
                            resolve(img);
                        }, reject);
                    });
                    return;
                }
                log('image-decode-htmlimage-enter', { blobSize: blob && blob.size });
                loadHTMLImage(blob).then(function (img) {
                    log('image-decode-htmlimage-exit', { width: img && (img.width || img.naturalWidth), height: img && (img.height || img.naturalHeight) });
                    resolve(img);
                }, reject);
            } catch (e) { reject(e); }
        });
    }

    function loadHTMLImage(blob) {
        return new Promise(function (resolve, reject) {
            var url = '';
            try {
                url = URL.createObjectURL(blob);
                var img = new Image();
                img.onload = function () {
                    try { URL.revokeObjectURL(url); } catch (_) { }
                    resolve(img);
                };
                img.onerror = function () {
                    try { URL.revokeObjectURL(url); } catch (_) { }
                    reject(new Error('image load failed'));
                };
                img.src = url;
            } catch (e) {
                try { if (url) URL.revokeObjectURL(url); } catch (_) { }
                reject(e);
            }
        });
    }

    function imageToCanvas(image, maxSide) {
        var iw = image.width || image.naturalWidth || 1;
        var ih = image.height || image.naturalHeight || 1;
        var scale = 1;
        maxSide = Number(maxSide || 0);
        if (maxSide > 0 && Math.max(iw, ih) > maxSide) scale = maxSide / Math.max(iw, ih);
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(iw * scale));
        canvas.height = Math.max(1, Math.round(ih * scale));
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        return { canvas: canvas, scale: scale, sourceWidth: iw, sourceHeight: ih };
    }

    function canvasToBlob(canvas, mime, quality) {
        return new Promise(function (resolve, reject) {
            try {
                canvas.toBlob(function (blob) {
                    if (!blob) reject(new Error('canvas.toBlob returned null'));
                    else resolve(blob);
                }, mime || 'image/jpeg', quality == null ? 0.94 : quality);
            } catch (e) { reject(e); }
        });
    }

    function normalizeOCRBoxes(ocr, iw, ih) {
        var boxes = [];
        var arrays = [];
        if (ocr && Array.isArray(ocr.words)) arrays.push({ kind: 'word', items: ocr.words });
        if (ocr && Array.isArray(ocr.lines)) arrays.push({ kind: 'line', items: ocr.lines });
        if (ocr && Array.isArray(ocr.paragraphs)) arrays.push({ kind: 'paragraph', items: ocr.paragraphs });

        function confidenceFromItem(item) {
            var raw = item && (item.confidence != null ? item.confidence : (item.conf != null ? item.conf : (item.score != null ? item.score : null)));
            var c = Number(raw);
            if (!isFinite(c)) return 100;
            if (c <= 1.01) c *= 100;
            return clamp(c, 0, 100);
        }

        function addBox(item, kind) {
            if (!item || typeof item !== 'object') return;
            var text = clean(item.text || item.value || item.word || item.line || '');
            if (!/[A-Za-z0-9]/.test(text)) return;
            var b = item.bbox || item.boundingBox || item.bounds || item.rect || item;
            var x0 = Number(b.x0 != null ? b.x0 : (b.left != null ? b.left : b.x));
            var y0 = Number(b.y0 != null ? b.y0 : (b.top != null ? b.top : b.y));
            var x1 = Number(b.x1 != null ? b.x1 : (b.right != null ? b.right : (isFinite(x0) ? x0 + Number(b.width || b.w || 0) : NaN)));
            var y1 = Number(b.y1 != null ? b.y1 : (b.bottom != null ? b.bottom : (isFinite(y0) ? y0 + Number(b.height || b.h || 0) : NaN)));
            if (![x0, y0, x1, y1].every(isFinite)) return;

            // Some OCR libraries emit normalized boxes. Support both shapes.
            if (Math.max(Math.abs(x0), Math.abs(y0), Math.abs(x1), Math.abs(y1)) <= 1.5) {
                x0 *= iw; x1 *= iw; y0 *= ih; y1 *= ih;
            }
            var left = clamp(Math.min(x0, x1), 0, iw - 1);
            var right = clamp(Math.max(x0, x1), 0, iw);
            var top = clamp(Math.min(y0, y1), 0, ih - 1);
            var bottom = clamp(Math.max(y0, y1), 0, ih);
            if (right - left < 2 || bottom - top < 2) return;

            function childBoxToRect(child) {
                if (!child || typeof child !== 'object') return null;
                var cb = child.bbox || child.boundingBox || child.bounds || child.rect || child;
                var cx0 = Number(cb.x0 != null ? cb.x0 : (cb.left != null ? cb.left : cb.x));
                var cy0 = Number(cb.y0 != null ? cb.y0 : (cb.top != null ? cb.top : cb.y));
                var cx1 = Number(cb.x1 != null ? cb.x1 : (cb.right != null ? cb.right : (isFinite(cx0) ? cx0 + Number(cb.width || cb.w || 0) : NaN)));
                var cy1 = Number(cb.y1 != null ? cb.y1 : (cb.bottom != null ? cb.bottom : (isFinite(cy0) ? cy0 + Number(cb.height || cb.h || 0) : NaN)));
                if (![cx0, cy0, cx1, cy1].every(isFinite)) return null;
                if (Math.max(Math.abs(cx0), Math.abs(cy0), Math.abs(cx1), Math.abs(cy1)) <= 1.5) {
                    cx0 *= iw; cx1 *= iw; cy0 *= ih; cy1 *= ih;
                }
                var cl = clamp(Math.min(cx0, cx1), 0, iw - 1);
                var cr = clamp(Math.max(cx0, cx1), 0, iw);
                var ct = clamp(Math.min(cy0, cy1), 0, ih - 1);
                var cbm = clamp(Math.max(cy0, cy1), 0, ih);
                if (cr - cl < 0.5 || cbm - ct < 0.5) return null;
                return { left: cl, top: ct, right: cr, bottom: cbm };
            }

            function extractWordLetters() {
                if (kind !== 'word') return [];
                var raw = [];
                ['symbols', 'letters', 'characters', 'glyphs'].forEach(function (key) {
                    if (Array.isArray(item[key])) raw = raw.concat(item[key]);
                });
                if (Array.isArray(item.chars)) raw = raw.concat(item.chars);
                var out = [];
                raw.forEach(function (ch) {
                    var chText = clean(ch && (ch.text || ch.value || ch.symbol || ch.char || ch.character || ''));
                    if (!/^[A-Za-z0-9]$/.test(chText)) return;
                    var r = childBoxToRect(ch);
                    if (!r) return;
                    // Keep only letter boxes that are actually inside this word.
                    var pad = Math.max(1, Math.min(right - left, bottom - top) * 0.12);
                    if (r.right < left - pad || r.left > right + pad || r.bottom < top - pad || r.top > bottom + pad) return;
                    out.push({
                        left: clamp(r.left, left - pad, right + pad),
                        top: clamp(r.top, top - pad, bottom + pad),
                        right: clamp(r.right, left - pad, right + pad),
                        bottom: clamp(r.bottom, top - pad, bottom + pad),
                        text: chText,
                        confidence: confidenceFromItem(ch),
                        kind: 'letter'
                    });
                });
                return out;
            }

            boxes.push({ left: left, top: top, right: right, bottom: bottom, text: text, confidence: confidenceFromItem(item), kind: kind || 'unknown', letters: extractWordLetters() });
        }
        arrays.forEach(function (entry) { (entry.items || []).forEach(function (item) { addBox(item, entry.kind); }); });
        return boxes;
    }

    function unionBoxes(boxes, iw, ih) {
        if (!boxes || !boxes.length) return null;
        var l = iw, t = ih, r = 0, b = 0;
        for (var i = 0; i < boxes.length; i++) {
            l = Math.min(l, boxes[i].left); t = Math.min(t, boxes[i].top);
            r = Math.max(r, boxes[i].right); b = Math.max(b, boxes[i].bottom);
        }
        if (r <= l || b <= t) return null;
        return { x: l, y: t, width: r - l, height: b - t, right: r, bottom: b };
    }

    function growRect(rect, iw, ih, growX, growY, minPad) {
        if (!rect) return { x: 0, y: 0, width: iw, height: ih };
        var gx = Math.max(Number(minPad || 0), rect.width * Number(growX == null ? 1.45 : growX));
        var gy = Math.max(Number(minPad || 0), rect.height * Number(growY == null ? 1.55 : growY));
        var x = clamp(rect.x - gx, 0, iw - 1);
        var y = clamp(rect.y - gy, 0, ih - 1);
        var r = clamp(rect.x + rect.width + gx, x + 1, iw);
        var b = clamp(rect.y + rect.height + gy, y + 1, ih);
        return { x: x, y: y, width: r - x, height: b - y, right: r, bottom: b };
    }

    function growRectByPercent(rect, iw, ih, pct, minPad) {
        if (!rect) return null;
        pct = Number(pct == null ? 0.15 : pct);
        if (!isFinite(pct) || pct < 0) pct = 0.15;
        var padX = Math.max(Number(minPad || 0), rect.width * pct);
        var padY = Math.max(Number(minPad || 0), rect.height * pct);
        var x = clamp(rect.x - padX, 0, iw - 1);
        var y = clamp(rect.y - padY, 0, ih - 1);
        var r = clamp(rect.x + rect.width + padX, x + 1, iw);
        var b = clamp(rect.y + rect.height + padY, y + 1, ih);
        return { x: x, y: y, width: r - x, height: b - y, right: r, bottom: b, method: 'ocr-union-grown-configured-pct' };
    }

    function rectContainsPoint(rect, x, y) {
        return !!rect && x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
    }

    function rectOverlap(a, b) {
        if (!a || !b) return 0;
        var x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
        var x1 = Math.min(a.x + a.width, b.x + b.width), y1 = Math.min(a.y + a.height, b.y + b.height);
        var w = Math.max(0, x1 - x0), h = Math.max(0, y1 - y0);
        return w * h;
    }

    function rectContainsRect(outer, inner, pad) {
        if (!outer || !inner) return false;
        pad = Number(pad || 0);
        return inner.x >= outer.x - pad && inner.y >= outer.y - pad &&
            inner.x + inner.width <= outer.x + outer.width + pad &&
            inner.y + inner.height <= outer.y + outer.height + pad;
    }

    function rectCenter(rect) {
        return rect ? { x: rect.x + rect.width * 0.5, y: rect.y + rect.height * 0.5 } : { x: 0, y: 0 };
    }

    function smoothArray(values, radius) {
        radius = Math.max(0, Math.round(Number(radius || 0)));
        if (!radius) return values.slice();
        var out = new Array(values.length);
        for (var i = 0; i < values.length; i++) {
            var sum = 0, n = 0;
            for (var j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) { sum += values[j]; n++; }
            out[i] = n ? sum / n : values[i];
        }
        return out;
    }

    function percentile(values, pct) {
        if (!values || !values.length) return 0;
        var arr = values.slice().sort(function (a, b) { return a - b; });
        var idx = clamp(Math.round((arr.length - 1) * pct), 0, arr.length - 1);
        return arr[idx];
    }

    function confidenceRange(words) {
        var confs = (words || []).map(function (w) { return Number(w && w.confidence); }).filter(isFinite).sort(function (a, b) { return a - b; });
        if (!confs.length) return null;
        return { min: confs[0], p50: percentile(confs, 0.50), p58: percentile(confs, 0.58), p75: percentile(confs, 0.75), max: confs[confs.length - 1], count: confs.length };
    }

    function edgeProjectionBox(edgesMat, textUnion, searchRect, targetAspect) {
        if (!edgesMat || !textUnion || !searchRect) return null;
        var w = edgesMat.cols, h = edgesMat.rows;
        var sx0 = clamp(Math.floor(searchRect.x), 0, w - 1);
        var sy0 = clamp(Math.floor(searchRect.y), 0, h - 1);
        var sx1 = clamp(Math.ceil(searchRect.x + searchRect.width), sx0 + 1, w);
        var sy1 = clamp(Math.ceil(searchRect.y + searchRect.height), sy0 + 1, h);
        var data = edgesMat.data;
        if (!data || sx1 <= sx0 || sy1 <= sy0) return null;

        var cols = new Array(sx1 - sx0).fill(0);
        var rows = new Array(sy1 - sy0).fill(0);
        for (var yy = sy0; yy < sy1; yy++) {
            var rowBase = yy * w;
            for (var xx = sx0; xx < sx1; xx++) {
                if (data[rowBase + xx]) { cols[xx - sx0]++; rows[yy - sy0]++; }
            }
        }
        cols = smoothArray(cols, Math.max(2, Math.round((sx1 - sx0) * 0.006)));
        rows = smoothArray(rows, Math.max(2, Math.round((sy1 - sy0) * 0.006)));

        var minGapX = Math.max(4, Math.round(textUnion.width * 0.035));
        var minGapY = Math.max(4, Math.round(textUnion.height * 0.035));
        var leftMax = clamp(Math.floor(textUnion.x - sx0 - minGapX), 0, cols.length - 1);
        var rightMin = clamp(Math.ceil(textUnion.x + textUnion.width - sx0 + minGapX), 0, cols.length - 1);
        var topMax = clamp(Math.floor(textUnion.y - sy0 - minGapY), 0, rows.length - 1);
        var bottomMin = clamp(Math.ceil(textUnion.y + textUnion.height - sy0 + minGapY), 0, rows.length - 1);

        function findPeaks(arr, from, to, threshold, wantNearestTo, reverseDistance) {
            from = clamp(Math.round(from), 0, arr.length - 1);
            to = clamp(Math.round(to), 0, arr.length - 1);
            if (to < from) return [];
            var peaks = [];
            for (var i = from; i <= to; i++) {
                var v = Number(arr[i] || 0);
                if (v < threshold) continue;
                var prev = i > 0 ? Number(arr[i - 1] || 0) : -1;
                var next = i < arr.length - 1 ? Number(arr[i + 1] || 0) : -1;
                if (v < prev || v < next) continue;
                var d = Math.abs(i - wantNearestTo);
                // Scanner bed seams tend to be the strongest far-away line. Bias
                // toward the nearest plausible card edge outside the OCR text, not
                // the strongest edge in the whole local ROI.
                peaks.push({ idx: i, value: v, distance: d, closeness: 1 / Math.max(1, d) });
            }
            peaks.sort(function (a, b) {
                var scoreA = a.value * 0.35 + a.closeness * 1000;
                var scoreB = b.value * 0.35 + b.closeness * 1000;
                return scoreB - scoreA;
            });
            return peaks.slice(0, 10);
        }

        var colThreshold = Math.max(6, percentile(cols, 0.82) * 0.45);
        var rowThreshold = Math.max(6, percentile(rows, 0.82) * 0.45);
        var leftPeaks = findPeaks(cols, 0, leftMax, colThreshold, textUnion.x - sx0, false);
        var rightPeaks = findPeaks(cols, rightMin, cols.length - 1, colThreshold, textUnion.x + textUnion.width - sx0, false);
        var topPeaks = findPeaks(rows, 0, topMax, rowThreshold, textUnion.y - sy0, false);
        var bottomPeaks = findPeaks(rows, bottomMin, rows.length - 1, rowThreshold, textUnion.y + textUnion.height - sy0, false);
        if (!leftPeaks.length || !rightPeaks.length || !topPeaks.length || !bottomPeaks.length) return null;

        var best = null;
        var textRect = textUnion;
        var searchArea = Math.max(1, searchRect.width * searchRect.height);
        var maxWidthFromText = Math.max(textUnion.width * 1.95, textUnion.width + Math.min(searchRect.width * 0.42, Math.max(24, textUnion.width * 0.55)));
        var maxHeightFromText = Math.max(textUnion.height * 2.05, textUnion.height + Math.min(searchRect.height * 0.55, Math.max(32, textUnion.height * 0.72)));

        for (var li = 0; li < leftPeaks.length; li++) {
            for (var ri = 0; ri < rightPeaks.length; ri++) {
                var x0 = sx0 + leftPeaks[li].idx;
                var x1 = sx0 + rightPeaks[ri].idx;
                if (x1 <= x0) continue;
                var candW = x1 - x0;
                if (candW < textUnion.width * 1.04 || candW > maxWidthFromText) continue;

                for (var ti = 0; ti < topPeaks.length; ti++) {
                    for (var bi = 0; bi < bottomPeaks.length; bi++) {
                        var y0 = sy0 + topPeaks[ti].idx;
                        var y1 = sy0 + bottomPeaks[bi].idx;
                        if (y1 <= y0) continue;
                        var candH = y1 - y0;
                        if (candH < textUnion.height * 1.04 || candH > maxHeightFromText) continue;
                        var rect = { x: x0, y: y0, width: candW, height: candH };
                        if (!rectContainsRect(rect, textRect, Math.max(5, Math.min(rect.width, rect.height) * 0.02))) continue;
                        var aspect = rect.width / Math.max(1, rect.height);
                        var aspectError = Math.abs(aspect - targetAspect);
                        if (aspectError > 0.16) continue;

                        var lm = textUnion.x - x0;
                        var rm = x1 - (textUnion.x + textUnion.width);
                        var tm = textUnion.y - y0;
                        var bm = y1 - (textUnion.y + textUnion.height);
                        if (lm < minGapX || rm < minGapX || tm < minGapY || bm < minGapY) continue;
                        var xBalance = Math.abs(lm - rm) / Math.max(1, lm + rm);
                        var yBalance = Math.abs(tm - bm) / Math.max(1, tm + bm);
                        if (xBalance > 0.72 || yBalance > 0.82) continue;

                        var overlapScore = rectOverlap(rect, searchRect) / searchArea;
                        var edgeStrength = leftPeaks[li].value + rightPeaks[ri].value + topPeaks[ti].value + bottomPeaks[bi].value;
                        var closenessPenalty = (leftPeaks[li].distance + rightPeaks[ri].distance + topPeaks[ti].distance + bottomPeaks[bi].distance) * 0.18;
                        var score = edgeStrength * 0.55 + overlapScore * 120 - aspectError * 700 - xBalance * 150 - yBalance * 100 - closenessPenalty;
                        if (!best || score > best.score) {
                            best = {
                                score: score,
                                rect: rect,
                                area: rect.width * rect.height,
                                aspectError: aspectError,
                                method: 'opencv-edge-projection-nearest-text',
                                quad: orderQuad([
                                    { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }
                                ]),
                                projectionDebug: { lm: lm, rm: rm, tm: tm, bm: bm, xBalance: xBalance, yBalance: yBalance }
                            };
                        }
                    }
                }
            }
        }
        return best;
    }

    function orderQuad(points) {
        points = points.slice(0, 4).map(function (p) { return { x: Number(p.x), y: Number(p.y) }; });
        var sumSorted = points.slice().sort(function (a, b) { return (a.x + a.y) - (b.x + b.y); });
        var diffSorted = points.slice().sort(function (a, b) { return (a.x - a.y) - (b.x - b.y); });
        return {
            tl: sumSorted[0],
            br: sumSorted[sumSorted.length - 1],
            tr: diffSorted[diffSorted.length - 1],
            bl: diffSorted[0]
        };
    }

    function dist(a, b) {
        var dx = a.x - b.x, dy = a.y - b.y;
        return Math.sqrt(dx * dx + dy * dy);
    }

    function matPointData(quad, targetW, targetH) {
        return {
            src: [quad.tl.x, quad.tl.y, quad.tr.x, quad.tr.y, quad.br.x, quad.br.y, quad.bl.x, quad.bl.y],
            dst: [0, 0, targetW - 1, 0, targetW - 1, targetH - 1, 0, targetH - 1]
        };
    }

    function samplePixel(data, w, h, x, y) {
        x = clamp(Math.round(x), 0, w - 1); y = clamp(Math.round(y), 0, h - 1);
        var i = (y * w + x) * 4;
        return [data[i], data[i + 1], data[i + 2], data[i + 3]];
    }

    function colorDistance(a, b) {
        var dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
        return Math.sqrt(dr * dr + dg * dg + db * db);
    }

    function averageColors(colors) {
        if (!colors.length) return [5, 5, 5, 255];
        var r = 0, g = 0, b = 0, a = 0;
        colors.forEach(function (c) { r += c[0]; g += c[1]; b += c[2]; a += c[3] == null ? 255 : c[3]; });
        var n = colors.length;
        return [Math.round(r / n), Math.round(g / n), Math.round(b / n), Math.round(a / n)];
    }


    function median(values) {
        if (!values || !values.length) return 0;
        var arr = values.slice().sort(function (a, b) { return a - b; });
        var mid = Math.floor(arr.length / 2);
        return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
    }

    function normalizeLineResidualDegrees(angleDeg) {
        // Convert a line angle into a small residual from horizontal/vertical.
        // Examples: 2 -> 2, -2 -> -2, 88 -> -2, 92 -> 2.
        var a = Number(angleDeg || 0);
        while (a <= -90) a += 180;
        while (a > 90) a -= 180;
        if (a > 45) a -= 90;
        if (a < -45) a += 90;
        return a;
    }

    function weightedMedian(pairs) {
        if (!pairs || !pairs.length) return 0;
        var sorted = pairs.slice().sort(function (a, b) { return a.v - b.v; });
        var total = 0;
        for (var i = 0; i < sorted.length; i++) total += Math.max(0.0001, Number(sorted[i].w || 1));
        var half = total * 0.5;
        var acc = 0;
        for (var j = 0; j < sorted.length; j++) {
            acc += Math.max(0.0001, Number(sorted[j].w || 1));
            if (acc >= half) return sorted[j].v;
        }
        return sorted[sorted.length - 1].v;
    }

    function circularResidualConsensus(residuals, maxSpread) {
        if (!residuals || !residuals.length) return [];
        maxSpread = Number(maxSpread || 1.25);
        var best = [];
        for (var i = 0; i < residuals.length; i++) {
            var center = residuals[i].v;
            var group = [];
            for (var j = 0; j < residuals.length; j++) {
                if (Math.abs(residuals[j].v - center) <= maxSpread) group.push(residuals[j]);
            }
            var weight = group.reduce(function (sum, p) { return sum + Math.max(0.0001, Number(p.w || 1)); }, 0);
            var bestWeight = best.reduce(function (sum, p) { return sum + Math.max(0.0001, Number(p.w || 1)); }, 0);
            if (group.length > best.length || (group.length === best.length && weight > bestWeight)) best = group;
        }
        return best;
    }


    function estimateResidualRotationFromOCRBoxes(boxes, options) {
        options = options || {};
        var maxAbs = Number(options.maxOCRBoxRotationDegrees || options.maxResidualDegrees || 5.0);
        var minAbs = Number(options.minOCRBoxRotationDegrees || 0.10);
        var lineJoinFactor = Number(options.ocrLineJoinHeightFactor || 0.72);
        var minWordsPerLine = Math.max(3, Math.round(Number(options.minOCRWordsPerLine || 3)));
        var maxLinesToUse = Math.max(1, Math.round(Number(options.maxOCRSlopeLines || 5)));

        // Extremely verbose OCR baseline diagnostics are OFF by default.
        // Turn on in any one of these ways:
        //   normalize options: { debugOCRBaselineLogging: true }
        //   browser console:   localStorage.setItem('IdentifireDebugOCRBaseline', '1')
        //   browser console:   window.__IDENTIFIRE_DEBUG_OCR_BASELINES = true
        // Turn off with:
        //   localStorage.removeItem('IdentifireDebugOCRBaseline')
        //   window.__IDENTIFIRE_DEBUG_OCR_BASELINES = false
        function debugFlagEnabled() {
            try {
                if (options.debugOCRBaselineLogging === true || options.debugOCRSlopeLogging === true || options.debugOCRLineLogging === true) return true;
                if (global && global.__IDENTIFIRE_DEBUG_OCR_BASELINES === true) return true;
                if (global && global.localStorage) {
                    var v = String(global.localStorage.getItem('IdentifireDebugOCRBaseline') || global.localStorage.getItem('IdentifireDebugOCRSlope') || '').toLowerCase();
                    return v === '1' || v === 'true' || v === 'yes' || v === 'on';
                }
            } catch (_) { }
            return false;
        }
        var debugOCRBaseline = debugFlagEnabled();
        var debugStarted = false;
        function fmt(n, digits) {
            n = Number(n);
            if (!isFinite(n)) return 'NaN';
            return n.toFixed(digits == null ? 3 : digits);
        }
        function debugLog(label, payload) {
            if (!debugOCRBaseline) return;
            try {
                if (!debugStarted) {
                    debugStarted = true;
                    console.log('\n\n============================================================');
                    console.log('[Identifire.OpenCVStage1][OCRBaselineSlope] DEBUG ENABLED');
                    console.log('Toggle off: localStorage.removeItem("IdentifireDebugOCRBaseline"); window.__IDENTIFIRE_DEBUG_OCR_BASELINES = false;');
                    console.log('============================================================');
                }
                console.log('[Identifire.OpenCVStage1][OCRBaselineSlope] ' + label, payload || {});
            } catch (_) { }
        }
        function debugTextLine(text) {
            if (!debugOCRBaseline) return;
            try { console.log(text); } catch (_) { }
        }
        function finish(result) {
            debugLog('FINAL RESULT', result || {});
            if (debugOCRBaseline) debugTextLine('============================================================\n\n');
            return result;
        }

        function isWordBox(b) {
            var text = String(b && b.text || '').trim();
            if (!/[A-Za-z0-9]/.test(text)) return false;
            if (b.kind && b.kind !== 'word') return false;
            if (!b.kind && /\s/.test(text)) return false;
            return true;
        }

        function wordFromBox(b) {
            if (!b || !isFinite(b.left) || !isFinite(b.right) || !isFinite(b.top) || !isFinite(b.bottom)) return null;
            if (b.right <= b.left || b.bottom <= b.top) return null;
            if (!isWordBox(b)) return null;
            var conf = Number(b.confidence == null ? 0 : b.confidence);
            if (!isFinite(conf)) conf = 0;
            var text = String(b.text || '').trim();
            var chars = (text.match(/[A-Za-z0-9]/g) || []).length;
            return {
                left: Number(b.left), top: Number(b.top), right: Number(b.right), bottom: Number(b.bottom),
                cx: (Number(b.left) + Number(b.right)) * 0.5,
                cy: (Number(b.top) + Number(b.bottom)) * 0.5,
                width: Math.max(1, Number(b.right) - Number(b.left)),
                height: Math.max(1, Number(b.bottom) - Number(b.top)),
                text: text,
                chars: Math.max(1, chars),
                confidence: conf,
                letters: Array.isArray(b.letters) ? b.letters : []
            };
        }

        function usableActualLetters(w) {
            return Array.isArray(w && w.letters) ? w.letters.filter(function (l) {
                return l && /^[A-Za-z0-9]$/.test(String(l.text || '')) &&
                    isFinite(l.left) && isFinite(l.right) && isFinite(l.top) && isFinite(l.bottom) &&
                    l.right > l.left && l.bottom > l.top;
            }) : [];
        }

        function makeLetterPointFromActualLetter(l, fallbackConfidence) {
            var lh = Math.max(0.5, l.bottom - l.top);
            var baseY = l.bottom - Math.min(2.0, lh * 0.10);
            return {
                // Keep sub-pixel doubles. Do not round away the slope.
                x: (l.left + l.right) * 0.5,
                // Use the letter base when symbol/letter boxes exist.  A small
                // inset avoids descender/antialias noise while still following
                // the actual glyph baseline better than word centers.
                y: baseY,
                w: Math.max(0.25, Number(l.confidence == null ? fallbackConfidence : l.confidence) / 100),
                text: String(l.text || ''),
                source: 'actual-letter',
                left: Number(l.left),
                right: Number(l.right),
                top: Number(l.top),
                bottom: Number(l.bottom),
                confidence: Number(l.confidence == null ? fallbackConfidence : l.confidence)
            };
        }

        function makeSyntheticLetterPointsFromWord(w) {
            var out = [];
            var chars = (String(w.text || '').match(/[A-Za-z0-9]/g) || []);
            var n = Math.max(1, Math.min(48, chars.length || w.chars));
            var baseY = w.bottom - Math.min(2.5, w.height * 0.12);
            for (var i = 0; i < n; i++) {
                out.push({
                    x: w.left + ((i + 0.5) / n) * w.width,
                    y: baseY,
                    w: Math.max(0.25, w.confidence / 100),
                    text: chars[i] || '?',
                    source: 'synthetic-word-letter',
                    left: w.left + (i / n) * w.width,
                    right: w.left + ((i + 1) / n) * w.width,
                    top: w.top,
                    bottom: w.bottom,
                    confidence: w.confidence
                });
            }
            return out;
        }

        // Use the user's intended rule: do not drop lines just because Tesseract's
        // absolute confidence is low on this scan.  Build every OCR word line, keep
        // only lines with 3+ words, then use the five most confident lines.
        var allWords = (boxes || []).map(wordFromBox).filter(Boolean);
        debugLog('INPUT SUMMARY', {
            inputBoxes: (boxes || []).length,
            usableWords: allWords.length,
            minWordsPerLine: minWordsPerLine,
            maxLinesToUse: maxLinesToUse,
            lineJoinFactor: lineJoinFactor,
            minAbsDegrees: minAbs,
            maxAbsDegrees: maxAbs,
            confidenceRange: confidenceRange(allWords)
        });
        if (debugOCRBaseline && allWords.length) {
            debugTextLine('\n--- ALL OCR WORDS FOUND (' + allWords.length + ') ---');
            allWords.slice().sort(function (a, b) { return a.cy - b.cy || a.cx - b.cx; }).forEach(function (w, idx) {
                debugTextLine('word[' + idx + '] "' + w.text + '" conf=' + fmt(w.confidence, 2) +
                    ' box=(' + fmt(w.left, 2) + ',' + fmt(w.top, 2) + ')-(' + fmt(w.right, 2) + ',' + fmt(w.bottom, 2) + ')' +
                    ' center=(' + fmt(w.cx, 2) + ',' + fmt(w.cy, 2) + ')' +
                    ' chars=' + w.chars + ' actualLetters=' + usableActualLetters(w).length);
            });
            debugTextLine('--- END ALL OCR WORDS ---\n');
        }
        if (allWords.length < minWordsPerLine) {
            return finish({ degrees: 0, applied: false, reason: 'too-few-ocr-word-boxes', boxes: (boxes || []).length, words: allWords.length });
        }

        var heights = allWords.map(function (w) { return w.height; }).sort(function (a, b) { return a - b; });
        var medH = heights[Math.floor(heights.length * 0.5)] || 8;
        var lineThreshold = Math.max(4, medH * lineJoinFactor);
        allWords.sort(function (a, b) { return a.cy - b.cy || a.cx - b.cx; });

        var lines = [];
        allWords.forEach(function (w) {
            var best = null, bestDist = Infinity;
            for (var i = 0; i < lines.length; i++) {
                var d = Math.abs(w.cy - lines[i].cy);
                if (d < bestDist && d <= lineThreshold) { best = lines[i]; bestDist = d; }
            }
            if (!best) {
                best = { words: [], cy: w.cy, weight: 0, confidenceWeight: 0, confidenceSum: 0, letterCount: 0 };
                lines.push(best);
            }
            best.words.push(w);
            var letters = Math.max(1, w.chars);
            var ww = letters;
            best.cy = (best.cy * best.weight + w.cy * ww) / Math.max(0.0001, best.weight + ww);
            best.weight += ww;
            best.confidenceSum += w.confidence * letters;
            best.confidenceWeight += letters;
            best.letterCount += letters;
        });

        if (debugOCRBaseline) {
            debugTextLine('\n--- GROUPED OCR ROWS (' + lines.length + ') lineThreshold=' + fmt(lineThreshold, 3) + ' medHeight=' + fmt(medH, 3) + ' ---');
            lines.forEach(function (line, idx) {
                var ws = line.words.slice().sort(function (a, b) { return a.cx - b.cx; });
                var avgConfidence = line.confidenceWeight ? (line.confidenceSum / line.confidenceWeight) : 0;
                debugTextLine('row[' + idx + '] words=' + ws.length + ' cy=' + fmt(line.cy, 3) + ' avgConf=' + fmt(avgConfidence, 2) + ' text="' + ws.map(function (w) { return w.text; }).join(' ') + '"');
            });
            debugTextLine('--- END GROUPED OCR ROWS ---\n');
        }

        function fitLine(points) {
            var n = points.length;
            if (n < 3) return null;
            var sx = 0, sy = 0, sw = 0;
            points.forEach(function (p) { var w = Math.max(0.0001, Number(p.w || 1)); sx += p.x * w; sy += p.y * w; sw += w; });
            var mx = sx / sw, my = sy / sw;
            var sxx = 0, sxy = 0;
            points.forEach(function (p) {
                var w = Math.max(0.0001, Number(p.w || 1));
                var dx = p.x - mx;
                sxx += dx * dx * w;
                sxy += dx * (p.y - my) * w;
            });
            if (sxx < 0.0001) return null;
            var slope = sxy / sxx;
            var angle = Math.atan(slope) * 180 / Math.PI;
            var residual = normalizeLineResidualDegrees(angle);
            return { residual: residual, slope: slope, weight: sw, pointCount: n, meanX: mx, meanY: my, sxx: sxx, sxy: sxy };
        }

        var candidateLines = [];
        lines.forEach(function (line) {
            var ws = line.words.slice().sort(function (a, b) { return a.cx - b.cx; });
            if (ws.length < minWordsPerLine) return;
            var span = ws[ws.length - 1].right - ws[0].left;
            if (span < Math.max(24, medH * 5)) return;
            var avgConfidence = line.confidenceWeight ? (line.confidenceSum / line.confidenceWeight) : 0;
            candidateLines.push({ line: line, words: ws, span: span, avgConfidence: avgConfidence, letterCount: line.letterCount });
        });

        if (!candidateLines.length) {
            return finish({ degrees: 0, applied: false, reason: 'no-ocr-lines-with-3-words', boxes: (boxes || []).length, allWords: allWords.length, groupedLines: lines.length, minWordsPerLine: minWordsPerLine, confidenceRange: confidenceRange(allWords) });
        }

        candidateLines.sort(function (a, b) {
            return (b.avgConfidence - a.avgConfidence) || (b.words.length - a.words.length) || (b.span - a.span);
        });
        var selectedLines = candidateLines.slice(0, maxLinesToUse);
        debugLog('SELECTED TOP OCR ROWS', {
            candidateLines: candidateLines.length,
            selectedLines: selectedLines.map(function (l, idx) { return { rank: idx + 1, words: l.words.length, avgConfidence: l.avgConfidence, span: l.span, text: l.words.map(function (w) { return w.text; }).join(' ') }; })
        });

        var lineResults = [];
        selectedLines.forEach(function (entry, selectedIndex) {
            var ws = entry.words;
            var points = [];
            var usedActualLetters = false;
            var rowDebugWords = [];
            ws.forEach(function (w) {
                var wordPoints = [];
                var actualLetters = usableActualLetters(w);
                if (actualLetters.length) {
                    usedActualLetters = true;
                    actualLetters.forEach(function (l) {
                        wordPoints.push(makeLetterPointFromActualLetter(l, w.confidence));
                    });
                } else {
                    wordPoints = makeSyntheticLetterPointsFromWord(w);
                }
                Array.prototype.push.apply(points, wordPoints);
                if (debugOCRBaseline) {
                    rowDebugWords.push({ word: w, source: actualLetters.length ? 'actual-letter-boxes' : 'synthetic-from-word-box', points: wordPoints });
                }
            });
            var fit = fitLine(points);
            if (debugOCRBaseline) {
                debugTextLine('\n------------------------------------------------------------');
                debugTextLine('USED ROW rank=' + (selectedIndex + 1) + ' words=' + ws.length + ' avgConf=' + fmt(entry.avgConfidence, 2) + ' span=' + fmt(entry.span, 3));
                debugTextLine('TEXT: "' + ws.map(function (w) { return w.text; }).join(' ') + '"');
                debugTextLine('FIT: ' + (fit ? ('slope=' + fmt(fit.slope, 9) + ' residualDeg=' + fmt(fit.residual, 6) + ' points=' + fit.pointCount + ' mean=(' + fmt(fit.meanX, 3) + ',' + fmt(fit.meanY, 3) + ') sxx=' + fmt(fit.sxx, 6) + ' sxy=' + fmt(fit.sxy, 6)) : 'NO FIT'));
                rowDebugWords.forEach(function (dw, wi) {
                    var w = dw.word;
                    debugTextLine('  word[' + wi + '] "' + w.text + '" conf=' + fmt(w.confidence, 2) + ' source=' + dw.source +
                        ' box=(' + fmt(w.left, 2) + ',' + fmt(w.top, 2) + ')-(' + fmt(w.right, 2) + ',' + fmt(w.bottom, 2) + ')' +
                        ' wordBaseY=' + fmt(w.bottom - Math.min(2.5, w.height * 0.12), 3));
                    dw.points.forEach(function (pt, pi) {
                        debugTextLine('      letter[' + pi + '] "' + pt.text + '" x=' + fmt(pt.x, 3) + ' baselineY=' + fmt(pt.y, 3) +
                            ' conf=' + fmt(pt.confidence, 2) + ' src=' + pt.source +
                            ' box=(' + fmt(pt.left, 2) + ',' + fmt(pt.top, 2) + ')-(' + fmt(pt.right, 2) + ',' + fmt(pt.bottom, 2) + ')');
                    });
                });
                debugTextLine('------------------------------------------------------------\n');
            }
            if (!fit || !isFinite(fit.residual) || Math.abs(fit.residual) > maxAbs) {
                debugLog('ROW REJECTED', { rank: selectedIndex + 1, reason: !fit ? 'fitLine-returned-null' : (!isFinite(fit.residual) ? 'non-finite-residual' : 'residual-over-maxAbs'), fit: fit || null, maxAbs: maxAbs });
                return;
            }
            var lineWeight = Math.max(1, entry.span) * Math.max(1, points.length) * Math.max(0.1, entry.avgConfidence / 100);
            lineResults.push({
                v: fit.residual,
                w: lineWeight,
                words: ws.length,
                letters: points.length,
                span: entry.span,
                slope: fit.slope,
                avgConfidence: entry.avgConfidence,
                selectedRank: selectedIndex + 1,
                usedActualLetters: usedActualLetters,
                confidenceRange: confidenceRange(ws),
                text: debugOCRBaseline ? ws.map(function (w) { return w.text; }).join(' ') : undefined,
                meanX: debugOCRBaseline ? fit.meanX : undefined,
                meanY: debugOCRBaseline ? fit.meanY : undefined,
                sxx: debugOCRBaseline ? fit.sxx : undefined,
                sxy: debugOCRBaseline ? fit.sxy : undefined
            });
        });

        if (!lineResults.length) {
            return finish({ degrees: 0, applied: false, reason: 'top-5-ocr-lines-produced-no-valid-slopes', boxes: (boxes || []).length, allWords: allWords.length, groupedLines: lines.length, candidateLines: candidateLines.length, selectedLines: selectedLines.map(function (l) { return { words: l.words.length, avgConfidence: l.avgConfidence, span: l.span, text: debugOCRBaseline ? l.words.map(function (w) { return w.text; }).join(' ') : undefined }; }), maxAbs: maxAbs, confidenceRange: confidenceRange(allWords) });
        }

        var totalWeight = lineResults.reduce(function (sum, r) { return sum + Math.max(0.0001, Number(r.w || 1)); }, 0);
        var degrees = lineResults.reduce(function (sum, r) { return sum + r.v * Math.max(0.0001, Number(r.w || 1)); }, 0) / Math.max(0.0001, totalWeight);
        var avgAbsSpread = lineResults.reduce(function (sum, r) { return sum + Math.abs(r.v - degrees) * Math.max(0.0001, Number(r.w || 1)); }, 0) / Math.max(0.0001, totalWeight);
        debugLog('COMBINED OCR ROW SLOPES', { degrees: degrees, spread: avgAbsSpread, totalWeight: totalWeight, lineSlopes: lineResults });
        if (!isFinite(degrees) || Math.abs(degrees) < minAbs) {
            return finish({ degrees: isFinite(degrees) ? degrees : 0, applied: false, reason: 'top-5-ocr-letter-line-slope-below-threshold', allWords: allWords.length, lines: lineResults.length, spread: avgAbsSpread, selectedLines: selectedLines.map(function (l) { return { words: l.words.length, avgConfidence: l.avgConfidence, span: l.span, text: debugOCRBaseline ? l.words.map(function (w) { return w.text; }).join(' ') : undefined }; }), lineSlopes: lineResults, confidenceRange: confidenceRange(allWords) });
        }
        if (Math.abs(degrees) > maxAbs) {
            return finish({ degrees: degrees, applied: false, reason: 'top-5-ocr-letter-line-slope-too-large', allWords: allWords.length, lines: lineResults.length, spread: avgAbsSpread, maxAbs: maxAbs, selectedLines: selectedLines.map(function (l) { return { words: l.words.length, avgConfidence: l.avgConfidence, span: l.span, text: debugOCRBaseline ? l.words.map(function (w) { return w.text; }).join(' ') : undefined }; }), lineSlopes: lineResults, confidenceRange: confidenceRange(allWords) });
        }
        var maxSpread = Number(options.maxOCRLineSlopeSpread || 3.25);
        if (isFinite(maxSpread) && avgAbsSpread > maxSpread && lineResults.length > 1) {
            return finish({ degrees: degrees, applied: false, reason: 'top-5-ocr-letter-line-slope-spread-too-large', allWords: allWords.length, lines: lineResults.length, spread: avgAbsSpread, maxSpread: maxSpread, selectedLines: selectedLines.map(function (l) { return { words: l.words.length, avgConfidence: l.avgConfidence, span: l.span, text: debugOCRBaseline ? l.words.map(function (w) { return w.text; }).join(' ') : undefined }; }), lineSlopes: lineResults, confidenceRange: confidenceRange(allWords) });
        }
        return finish({
            degrees: degrees,
            applied: true,
            reason: 'top-5-ocr-letter-line-slope',
            allWords: allWords.length,
            candidateLines: candidateLines.length,
            selectedLines: selectedLines.map(function (l) { return { words: l.words.length, avgConfidence: l.avgConfidence, span: l.span, text: debugOCRBaseline ? l.words.map(function (w) { return w.text; }).join(' ') : undefined }; }),
            lines: lineResults.length,
            spread: avgAbsSpread,
            lineSlopes: lineResults,
            confidenceRange: confidenceRange(allWords)
        });
    }

    function estimateResidualRotationDegrees(canvas, cvRef, options) {
        options = options || {};
        var maxAbs = Number(options.maxResidualDegrees || 4.0);
        var minAbs = Number(options.minResidualDegrees || 0.25);
        var src = null, roi = null, gray = null, blur = null, edges = null, lines = null;
        try {
            src = cvRef.imread(canvas);
            var cw = canvas.width || 1;
            var ch = canvas.height || 1;

            // IMPORTANT: estimate the remaining scanner/card rotation from straight
            // lines INSIDE the card, not from the outer edge band.  The outer band can
            // include scanner-bed seams, fill pixels, shadows, or warped slivers.  The
            // title/type/rules/art-box lines inside the card are the safer signal.
            var insetX = Math.max(10, Math.round(cw * Number(options.interiorInsetX || 0.09)));
            var insetY = Math.max(12, Math.round(ch * Number(options.interiorInsetY || 0.08)));
            var rx = clamp(insetX, 0, Math.max(0, cw - 2));
            var ry = clamp(insetY, 0, Math.max(0, ch - 2));
            var rw = Math.max(2, cw - rx * 2);
            var rh = Math.max(2, ch - ry * 2);
            if (rw < 40 || rh < 40) return { degrees: 0, lines: 0, applied: false, reason: 'interior-too-small' };

            roi = src.roi(new cvRef.Rect(rx, ry, rw, rh));
            gray = new cvRef.Mat();
            blur = new cvRef.Mat();
            edges = new cvRef.Mat();
            cvRef.cvtColor(roi, gray, cvRef.COLOR_RGBA2GRAY, 0);
            cvRef.GaussianBlur(gray, blur, new cvRef.Size(3, 3), 0, 0, cvRef.BORDER_DEFAULT);
            cvRef.Canny(blur, edges, 35, 120, 3, false);
            lines = new cvRef.Mat();

            var minDim = Math.min(rw, rh);
            var minLineLength = Math.max(34, Math.round(minDim * Number(options.minInteriorLineLengthFraction || 0.105)));
            var maxLineGap = Math.max(8, Math.round(minDim * 0.025));
            cvRef.HoughLinesP(edges, lines, 1, Math.PI / 180, Math.max(22, Math.round(minDim * 0.045)), minLineLength, maxLineGap);

            var residuals = [];
            var horizontalCount = 0;
            var verticalCount = 0;
            for (var i = 0; i < lines.rows; i++) {
                var row = lines.intPtr(i, 0);
                var x1 = row[0], y1 = row[1], x2 = row[2], y2 = row[3];
                var dx = x2 - x1, dy = y2 - y1;
                var len = Math.sqrt(dx * dx + dy * dy);
                if (len < minLineLength) continue;
                var rawAngle = Math.atan2(dy, dx) * 180 / Math.PI;
                var residual = normalizeLineResidualDegrees(rawAngle);
                if (Math.abs(residual) > maxAbs) continue;

                // Prefer real interior structural lines.  Long near-horizontal title,
                // type, textbox, and art-box lines are the best signal.  Near-vertical
                // art/text-box sides are useful, but slightly lower weight.
                var absRaw = Math.abs(rawAngle);
                while (absRaw > 90) absRaw -= 180;
                absRaw = Math.abs(absRaw);
                var isHorizontal = absRaw <= 18 || absRaw >= 162;
                var isVertical = Math.abs(absRaw - 90) <= 18;
                if (!isHorizontal && !isVertical) continue;
                if (isHorizontal) horizontalCount++;
                if (isVertical) verticalCount++;
                var orientationWeight = isHorizontal ? 1.25 : 0.85;
                residuals.push({ v: residual, w: len * orientationWeight, len: len, horizontal: isHorizontal, vertical: isVertical });
            }

            if (residuals.length < 3) return { degrees: 0, lines: residuals.length, applied: false, reason: 'too-few-interior-lines', roi: { x: rx, y: ry, width: rw, height: rh } };

            // Use the strongest consensus cluster rather than all lines. This prevents
            // artwork diagonals or a few bad OCR/crop artifacts from rotating the card.
            var consensus = circularResidualConsensus(residuals, options.consensusDegrees || 1.15);
            if (consensus.length < 3) return { degrees: 0, lines: residuals.length, applied: false, reason: 'no-interior-consensus', roi: { x: rx, y: ry, width: rw, height: rh } };
            var totalWeight = consensus.reduce(function (sum, p) { return sum + Math.max(0.0001, Number(p.w || 1)); }, 0);
            var allWeight = residuals.reduce(function (sum, p) { return sum + Math.max(0.0001, Number(p.w || 1)); }, 0);
            var support = totalWeight / Math.max(0.0001, allWeight);
            var deg = weightedMedian(consensus);

            if (!isFinite(deg) || Math.abs(deg) < minAbs || Math.abs(deg) > maxAbs) {
                return { degrees: isFinite(deg) ? deg : 0, lines: residuals.length, consensusLines: consensus.length, support: support, applied: false, reason: 'below-threshold', roi: { x: rx, y: ry, width: rw, height: rh } };
            }
            if (support < Number(options.minConsensusSupport || 0.32)) {
                return { degrees: deg, lines: residuals.length, consensusLines: consensus.length, support: support, applied: false, reason: 'weak-interior-consensus', roi: { x: rx, y: ry, width: rw, height: rh } };
            }
            return {
                degrees: deg,
                lines: residuals.length,
                consensusLines: consensus.length,
                support: support,
                horizontalLines: horizontalCount,
                verticalLines: verticalCount,
                applied: true,
                reason: 'interior-hough-lines',
                roi: { x: rx, y: ry, width: rw, height: rh }
            };
        } catch (e) {
            return { degrees: 0, lines: 0, applied: false, reason: 'error', error: String(e && e.message || e) };
        } finally {
            try { if (src) src.delete(); } catch (_) { }
            try { if (roi) roi.delete(); } catch (_) { }
            try { if (gray) gray.delete(); } catch (_) { }
            try { if (blur) blur.delete(); } catch (_) { }
            try { if (edges) edges.delete(); } catch (_) { }
            try { if (lines) lines.delete(); } catch (_) { }
        }
    }


    function lineIntersection(a, b) {
        var x1 = a.x1, y1 = a.y1, x2 = a.x2, y2 = a.y2;
        var x3 = b.x1, y3 = b.y1, x4 = b.x2, y4 = b.y2;
        var den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
        if (Math.abs(den) < 0.0001) return null;
        var px = ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / den;
        var py = ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / den;
        if (!isFinite(px) || !isFinite(py)) return null;
        return { x: px, y: py };
    }

    function pointNearSegmentSpan(pt, seg, pad) {
        pad = Number(pad || 0);
        var minX = Math.min(seg.x1, seg.x2) - pad;
        var maxX = Math.max(seg.x1, seg.x2) + pad;
        var minY = Math.min(seg.y1, seg.y2) - pad;
        var maxY = Math.max(seg.y1, seg.y2) + pad;
        return pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY;
    }

    function normalizeAngleDifference90(a, b) {
        var d = Math.abs(Number(a || 0) - Number(b || 0));
        while (d > 180) d -= 180;
        d = Math.abs(d);
        if (d > 90) d = 180 - d;
        return Math.abs(90 - d);
    }

    function estimateResidualRotationFromRightAngleCorners(canvas, cvRef, options) {
        options = options || {};
        var maxAbs = Number(options.maxResidualDegrees || 4.0);
        var minAbs = Number(options.minResidualDegrees || 0.25);
        var src = null, roi = null, gray = null, blur = null, edges = null, lines = null;
        try {
            src = cvRef.imread(canvas);
            var cw = canvas.width || 1;
            var ch = canvas.height || 1;

            // Search most of the rectified card, but ignore the mandatory/fill-prone
            // outermost band.  We are looking for a confident 90-degree interior
            // corner: title box, art box, type/rules frame, etc.  It does not need
            // to be the whole card rectangle.
            var insetX = Math.max(8, Math.round(cw * Number(options.cornerInsetX || 0.045)));
            var insetY = Math.max(10, Math.round(ch * Number(options.cornerInsetY || 0.045)));
            var rx = clamp(insetX, 0, Math.max(0, cw - 2));
            var ry = clamp(insetY, 0, Math.max(0, ch - 2));
            var rw = Math.max(2, cw - rx * 2);
            var rh = Math.max(2, ch - ry * 2);
            if (rw < 80 || rh < 100) return { degrees: 0, applied: false, reason: 'corner-roi-too-small' };

            roi = src.roi(new cvRef.Rect(rx, ry, rw, rh));
            gray = new cvRef.Mat();
            blur = new cvRef.Mat();
            edges = new cvRef.Mat();
            cvRef.cvtColor(roi, gray, cvRef.COLOR_RGBA2GRAY, 0);
            cvRef.GaussianBlur(gray, blur, new cvRef.Size(3, 3), 0, 0, cvRef.BORDER_DEFAULT);
            cvRef.Canny(blur, edges, 32, 118, 3, false);
            lines = new cvRef.Mat();

            var minDim = Math.min(rw, rh);
            var minLineLength = Math.max(28, Math.round(minDim * Number(options.cornerMinLineLengthFraction || 0.075)));
            var maxLineGap = Math.max(6, Math.round(minDim * 0.023));
            cvRef.HoughLinesP(edges, lines, 1, Math.PI / 180, Math.max(18, Math.round(minDim * 0.036)), minLineLength, maxLineGap);

            var horizontals = [];
            var verticals = [];
            var rawSegments = 0;
            for (var i = 0; i < lines.rows; i++) {
                var row = lines.intPtr(i, 0);
                var x1 = row[0] + rx, y1 = row[1] + ry, x2 = row[2] + rx, y2 = row[3] + ry;
                var dx = x2 - x1, dy = y2 - y1;
                var len = Math.sqrt(dx * dx + dy * dy);
                if (len < minLineLength) continue;
                rawSegments++;
                var angle = Math.atan2(dy, dx) * 180 / Math.PI;
                var absA = Math.abs(angle);
                while (absA > 180) absA -= 180;
                absA = Math.abs(absA);
                if (absA > 90) absA = 180 - absA;
                var residual = normalizeLineResidualDegrees(angle);
                if (Math.abs(residual) > maxAbs) continue;
                var seg = { x1: x1, y1: y1, x2: x2, y2: y2, len: len, angle: angle, residual: residual };
                if (absA <= 18) horizontals.push(seg);
                else if (Math.abs(absA - 90) <= 18) verticals.push(seg);
            }

            if (!horizontals.length || !verticals.length) {
                return { degrees: 0, applied: false, reason: 'missing-corner-line-family', rawSegments: rawSegments, horizontalLines: horizontals.length, verticalLines: verticals.length };
            }

            horizontals.sort(function (a, b) { return b.len - a.len; });
            verticals.sort(function (a, b) { return b.len - a.len; });
            horizontals = horizontals.slice(0, 36);
            verticals = verticals.slice(0, 36);

            var candidates = [];
            var spanPad = Math.max(10, Math.round(minDim * 0.025));
            var margin = Math.max(4, Math.round(minDim * 0.01));
            for (var h = 0; h < horizontals.length; h++) {
                for (var v = 0; v < verticals.length; v++) {
                    var hl = horizontals[h];
                    var vl = verticals[v];
                    var orthErr = normalizeAngleDifference90(hl.angle, vl.angle);
                    if (orthErr > Number(options.maxCornerOrthogonalityError || 2.25)) continue;
                    var pt = lineIntersection(hl, vl);
                    if (!pt) continue;
                    if (pt.x < rx - margin || pt.x > rx + rw + margin || pt.y < ry - margin || pt.y > ry + rh + margin) continue;
                    if (!pointNearSegmentSpan(pt, hl, spanPad) || !pointNearSegmentSpan(pt, vl, spanPad)) continue;

                    // A strong corner should have useful support in both directions.
                    // This rejects random short interior strokes while still allowing
                    // a single good card/UI corner to drive the residual angle.
                    var minPairLen = Math.min(hl.len, vl.len);
                    if (minPairLen < Math.max(24, minDim * 0.055)) continue;
                    var pairResidual = weightedMedian([
                        { v: hl.residual, w: hl.len * 1.15 },
                        { v: vl.residual, w: vl.len }
                    ]);
                    if (Math.abs(pairResidual) > maxAbs) continue;
                    var lengthScore = Math.sqrt(hl.len * vl.len);
                    var orthScore = Math.max(0, 1 - orthErr / Math.max(0.001, Number(options.maxCornerOrthogonalityError || 2.25)));
                    var score = lengthScore * (0.65 + 0.35 * orthScore);
                    candidates.push({ v: pairResidual, w: score, score: score, orthErr: orthErr, intersection: pt, hLen: hl.len, vLen: vl.len });
                }
            }

            if (!candidates.length) {
                return { degrees: 0, applied: false, reason: 'no-confident-right-angle-corners', rawSegments: rawSegments, horizontalLines: horizontals.length, verticalLines: verticals.length };
            }

            candidates.sort(function (a, b) { return b.score - a.score; });
            var consensus = circularResidualConsensus(candidates, options.cornerConsensusDegrees || 0.95);
            var best = candidates[0];
            var totalWeight = candidates.reduce(function (sum, p) { return sum + Math.max(0.0001, Number(p.w || 1)); }, 0);
            var consensusWeight = consensus.reduce(function (sum, p) { return sum + Math.max(0.0001, Number(p.w || 1)); }, 0);
            var support = consensusWeight / Math.max(0.0001, totalWeight);
            var use = consensus.length ? consensus : [best];
            var deg = weightedMedian(use);

            // One excellent corner is acceptable, but only if it is truly strong.
            // Otherwise require a small consensus of corners with similar residuals.
            var singleStrongEnough = candidates.length === 1 && best.score >= Math.max(70, minDim * 0.22) && best.orthErr <= 1.15;
            var enoughConsensus = consensus.length >= 2 || support >= Number(options.minCornerConsensusSupport || 0.30);
            if (!singleStrongEnough && !enoughConsensus) {
                return { degrees: deg, applied: false, reason: 'weak-right-angle-corner-consensus', candidates: candidates.length, consensusCorners: consensus.length, support: support, bestOrthErr: best.orthErr };
            }

            if (!isFinite(deg) || Math.abs(deg) < minAbs || Math.abs(deg) > maxAbs) {
                return { degrees: isFinite(deg) ? deg : 0, applied: false, reason: 'corner-angle-below-threshold', candidates: candidates.length, consensusCorners: consensus.length, support: support, bestOrthErr: best.orthErr };
            }

            return {
                degrees: deg,
                applied: true,
                reason: 'right-angle-corner-lines',
                candidates: candidates.length,
                consensusCorners: consensus.length,
                support: support,
                bestOrthErr: best.orthErr,
                bestIntersection: best.intersection,
                horizontalLines: horizontals.length,
                verticalLines: verticals.length,
                rawSegments: rawSegments,
                roi: { x: rx, y: ry, width: rw, height: rh }
            };
        } catch (e) {
            return { degrees: 0, applied: false, reason: 'corner-error', error: String(e && e.message || e) };
        } finally {
            try { if (src) src.delete(); } catch (_) { }
            try { if (roi) roi.delete(); } catch (_) { }
            try { if (gray) gray.delete(); } catch (_) { }
            try { if (blur) blur.delete(); } catch (_) { }
            try { if (edges) edges.delete(); } catch (_) { }
            try { if (lines) lines.delete(); } catch (_) { }
        }
    }

    function rotateCanvasInPlaceWithOpenCV(canvas, cvRef, degrees) {
        degrees = Number(degrees || 0);
        if (!isFinite(degrees) || Math.abs(degrees) < 0.01) return false;
        var src = null, dst = null, M = null;
        try {
            src = cvRef.imread(canvas);
            dst = new cvRef.Mat();
            var center = new cvRef.Point(canvas.width / 2, canvas.height / 2);
            // Hough/OCR line angles are measured in canvas/image coordinates (Y down).
            // A positive residual means the content is visually clockwise. OpenCV's
            // positive rotation matrix corrects that visually counter-clockwise in
            // this coordinate system. Do not invert the sign here.
            M = cvRef.getRotationMatrix2D(center, degrees, 1.0);
            cvRef.warpAffine(src, dst, M, new cvRef.Size(canvas.width, canvas.height), cvRef.INTER_LINEAR, cvRef.BORDER_REPLICATE, new cvRef.Scalar());
            cvRef.imshow(canvas, dst);
            return true;
        } finally {
            try { if (src) src.delete(); } catch (_) { }
            try { if (dst) dst.delete(); } catch (_) { }
            try { if (M) M.delete(); } catch (_) { }
        }
    }


    function solveLinearSystem8(a, b) {
        // Gaussian elimination for the 8 unknown projective transform.  This stays
        // out of OpenCV because we also need the same transform for OCR boxes.
        var n = 8;
        var m = new Array(n);
        for (var i = 0; i < n; i++) {
            m[i] = a[i].slice();
            m[i].push(b[i]);
        }
        for (var col = 0; col < n; col++) {
            var pivot = col;
            var best = Math.abs(m[col][col]);
            for (var r = col + 1; r < n; r++) {
                var v = Math.abs(m[r][col]);
                if (v > best) { best = v; pivot = r; }
            }
            if (best < 1e-9) return null;
            if (pivot !== col) { var tmp = m[col]; m[col] = m[pivot]; m[pivot] = tmp; }
            var div = m[col][col];
            for (var c = col; c <= n; c++) m[col][c] /= div;
            for (var rr = 0; rr < n; rr++) {
                if (rr === col) continue;
                var f = m[rr][col];
                if (Math.abs(f) < 1e-12) continue;
                for (var cc = col; cc <= n; cc++) m[rr][cc] -= f * m[col][cc];
            }
        }
        var x = new Array(n);
        for (var k = 0; k < n; k++) x[k] = m[k][n];
        return x;
    }

    function perspectiveTransformFromQuadToRect(quad, targetW, targetH) {
        if (!quad || !quad.tl || !quad.tr || !quad.br || !quad.bl) return null;
        var src = [quad.tl, quad.tr, quad.br, quad.bl];
        var dst = [
            { x: 0, y: 0 },
            { x: targetW, y: 0 },
            { x: targetW, y: targetH },
            { x: 0, y: targetH }
        ];
        var A = [], B = [];
        for (var i = 0; i < 4; i++) {
            var x = Number(src[i].x), y = Number(src[i].y);
            var u = Number(dst[i].x), v = Number(dst[i].y);
            A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
            A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
        }
        var h = solveLinearSystem8(A, B);
        if (!h) return null;
        return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
    }

    function applyPerspectiveTransformPoint(H, x, y) {
        var den = H[6] * x + H[7] * y + H[8];
        if (!isFinite(den) || Math.abs(den) < 1e-9) return null;
        return {
            x: (H[0] * x + H[1] * y + H[2]) / den,
            y: (H[3] * x + H[4] * y + H[5]) / den
        };
    }

    function transformOCRBoxesByPerspective(boxes, quadStored, targetW, targetH) {
        var H = perspectiveTransformFromQuadToRect(quadStored, targetW, targetH);
        if (!H) return [];
        var out = [];
        function transformBox(b) {
            if (!b) return null;
            var corners = [
                applyPerspectiveTransformPoint(H, b.left, b.top),
                applyPerspectiveTransformPoint(H, b.right, b.top),
                applyPerspectiveTransformPoint(H, b.right, b.bottom),
                applyPerspectiveTransformPoint(H, b.left, b.bottom)
            ].filter(Boolean);
            if (corners.length !== 4) return null;
            var left = Math.min(corners[0].x, corners[1].x, corners[2].x, corners[3].x);
            var right = Math.max(corners[0].x, corners[1].x, corners[2].x, corners[3].x);
            var top = Math.min(corners[0].y, corners[1].y, corners[2].y, corners[3].y);
            var bottom = Math.max(corners[0].y, corners[1].y, corners[2].y, corners[3].y);
            left = clamp(left, 0, targetW); right = clamp(right, 0, targetW);
            top = clamp(top, 0, targetH); bottom = clamp(bottom, 0, targetH);
            if (right - left < 0.5 || bottom - top < 0.5) return null;
            return { left: left, right: right, top: top, bottom: bottom, text: b.text, confidence: b.confidence, kind: b.kind || 'unknown' };
        }
        (boxes || []).forEach(function (b) {
            var tb = transformBox(b);
            if (!tb || tb.right - tb.left < 2 || tb.bottom - tb.top < 2) return;
            tb.letters = Array.isArray(b.letters) ? b.letters.map(transformBox).filter(function (l) {
                return l && /^[A-Za-z0-9]$/.test(String(l.text || '')) && l.right - l.left >= 0.5 && l.bottom - l.top >= 0.5;
            }) : [];
            out.push(tb);
        });
        return out;
    }


    function postPerspectiveMatAndTrim(canvas, pixels) {
        // Mirrors the iOS Stage 1 cleanup shape: after perspective correction,
        // add a tiny black mat, flood/crop away exterior slivers, then resize
        // back to the canonical card aspect. This is image cleanup only.
        pixels = Math.max(1, Math.round(Number(pixels || 4)));
        var w = canvas.width, h = canvas.height;
        if (w < 40 || h < 40) return { applied: false, reason: 'too-small' };
        var matted = document.createElement('canvas');
        matted.width = w + pixels * 2;
        matted.height = h + pixels * 2;
        var mctx = matted.getContext('2d', { willReadFrequently: true });
        mctx.fillStyle = '#000000';
        mctx.fillRect(0, 0, matted.width, matted.height);
        mctx.drawImage(canvas, pixels, pixels);

        var img = mctx.getImageData(0, 0, matted.width, matted.height);
        var d = img.data;
        var mw = matted.width, mh = matted.height;
        var l = mw, t = mh, r = -1, b = -1;
        // Find non-black/non-transparent bounds after the mat. This removes only
        // exterior slivers; it does not guess card edges from the flatbed.
        for (var y = 0; y < mh; y++) {
            for (var x = 0; x < mw; x++) {
                var idx = (y * mw + x) * 4;
                var rr = d[idx], gg = d[idx + 1], bb = d[idx + 2], aa = d[idx + 3];
                if (aa > 8 && (rr > 8 || gg > 8 || bb > 8)) {
                    if (x < l) l = x; if (x > r) r = x;
                    if (y < t) t = y; if (y > b) b = y;
                }
            }
        }
        if (r <= l || b <= t) return { applied: false, reason: 'empty-bounds' };
        // Avoid accidental over-crop from black-bordered cards: crop only if the
        // trim is small and plausible. Black Magic borders are card content.
        var trimL = l, trimT = t, trimR = mw - 1 - r, trimB = mh - 1 - b;
        var maxTrim = Math.max(pixels + 3, Math.round(Math.min(w, h) * 0.035));
        if (trimL > maxTrim || trimT > maxTrim || trimR > maxTrim || trimB > maxTrim) {
            return { applied: false, reason: 'trim-too-large', trim: { left: trimL, top: trimT, right: trimR, bottom: trimB } };
        }
        var croppedW = Math.max(1, r - l + 1), croppedH = Math.max(1, b - t + 1);
        var outCtx = canvas.getContext('2d', { willReadFrequently: true });
        outCtx.save();
        outCtx.setTransform(1, 0, 0, 1, 0, 0);
        outCtx.clearRect(0, 0, w, h);
        outCtx.drawImage(matted, l, t, croppedW, croppedH, 0, 0, w, h);
        outCtx.restore();
        return { applied: true, trim: { left: trimL, top: trimT, right: trimR, bottom: trimB }, matPixels: pixels };
    }


    function trimConnectedEdgeBackground(canvas, options) {
        options = options || {};
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        var w = canvas.width, h = canvas.height;
        if (w < 80 || h < 80) return { applied: false, reason: 'too-small' };

        var img = ctx.getImageData(0, 0, w, h);
        var d = img.data;
        var edgeBand = Math.max(2, Math.round(Math.min(w, h) * 0.012));
        var inner = Math.max(edgeBand + 6, Math.round(Math.min(w, h) * 0.075));

        function avgAt(points) {
            var colors = [];
            for (var i = 0; i < points.length; i++) colors.push(samplePixel(d, w, h, points[i][0], points[i][1]));
            return averageColors(colors);
        }

        var edgeBg = avgAt([
            [1, 1], [w - 2, 1], [1, h - 2], [w - 2, h - 2],
            [Math.floor(w / 2), 1], [Math.floor(w / 2), h - 2], [1, Math.floor(h / 2)], [w - 2, Math.floor(h / 2)]
        ]);
        var innerBorder = avgAt([
            [inner, inner], [w - inner - 1, inner], [inner, h - inner - 1], [w - inner - 1, h - inner - 1],
            [Math.floor(w / 2), inner], [Math.floor(w / 2), h - inner - 1], [inner, Math.floor(h / 2)], [w - inner - 1, Math.floor(h / 2)]
        ]);

        // If the edge/corner color already looks like the card border, this is
        // usually a tight card crop.  However, after the OCR-seeded precanonical
        // fallback the output may still contain large flatbed/white margins.  In
        // that case the old fixed inner samples can still hit the background and
        // falsely conclude "edge-already-card-border".  allowLargeBackgroundMargins
        // lets the flood-trim continue and prove whether there is a plausible
        // card-shaped foreground deeper inside the image.
        var edgeToInnerDistance = colorDistance(edgeBg, innerBorder);
        var allowLargeBackgroundMargins = options.allowLargeBackgroundMargins === true || options.forceBackgroundFloodTrim === true;
        if (!allowLargeBackgroundMargins && edgeToInnerDistance < Number(options.minEdgeInnerDistance || 38)) {
            return { applied: false, reason: 'edge-already-card-border', edgeToInnerDistance: edgeToInnerDistance };
        }

        var tolerance = Number(options.tolerance || 54);
        var n = w * h;
        var seen = new Uint8Array(n);
        var queue = [];
        function tryPush(x, y) {
            x = Math.round(x); y = Math.round(y);
            if (x < 0 || y < 0 || x >= w || y >= h) return;
            var id = y * w + x;
            if (seen[id]) return;
            var p = samplePixel(d, w, h, x, y);
            if (colorDistance(p, edgeBg) > tolerance) return;
            seen[id] = 1;
            queue.push(id);
        }
        for (var x = 0; x < w; x++) {
            for (var by = 0; by < edgeBand; by++) { tryPush(x, by); tryPush(x, h - 1 - by); }
        }
        for (var y = 0; y < h; y++) {
            for (var bx = 0; bx < edgeBand; bx++) { tryPush(bx, y); tryPush(w - 1 - bx, y); }
        }
        var qi = 0;
        while (qi < queue.length) {
            var id = queue[qi++];
            var px = id % w, py = Math.floor(id / w);
            tryPush(px + 1, py); tryPush(px - 1, py); tryPush(px, py + 1); tryPush(px, py - 1);
        }

        var l = w, t = h, r = -1, b = -1;
        for (var yy = 0; yy < h; yy++) {
            var base = yy * w;
            for (var xx = 0; xx < w; xx++) {
                if (seen[base + xx]) continue;
                if (xx < l) l = xx; if (xx > r) r = xx;
                if (yy < t) t = yy; if (yy > b) b = yy;
            }
        }
        if (r <= l || b <= t) return { applied: false, reason: 'empty-foreground', edgeToInnerDistance: edgeToInnerDistance };

        // Leave a small safety mat around the detected card foreground.  This is
        // still before the mandatory 20 px fill, so final corners will be card-border-filled.
        var pad = Math.max(2, Math.round(Math.min(w, h) * Number(options.padFraction || 0.006)));
        l = clamp(l - pad, 0, w - 1); t = clamp(t - pad, 0, h - 1);
        r = clamp(r + pad, l + 1, w - 1); b = clamp(b + pad, t + 1, h - 1);
        var cw = r - l + 1, ch = b - t + 1;
        var aspect = cw / Math.max(1, ch);
        var targetAspect = Number(options.aspect || (2.5 / 3.5));
        var aspectError = Math.abs(aspect - targetAspect);
        var trim = { left: l, top: t, right: w - 1 - r, bottom: h - 1 - b };
        var maxSingleTrim = Math.round(Math.min(w, h) * Number(options.maxSingleTrimFraction || 0.44));
        var minForegroundArea = w * h * Number(options.minForegroundAreaFraction || 0.22);
        if (cw * ch < minForegroundArea) return { applied: false, reason: 'foreground-too-small', trim: trim, aspect: aspect, edgeToInnerDistance: edgeToInnerDistance };
        if (trim.left > maxSingleTrim || trim.right > maxSingleTrim || trim.top > maxSingleTrim || trim.bottom > maxSingleTrim) {
            return { applied: false, reason: 'trim-too-large', trim: trim, aspect: aspect, edgeToInnerDistance: edgeToInnerDistance };
        }
        if (aspectError > Number(options.maxAspectError || 0.24)) {
            return { applied: false, reason: 'foreground-aspect-rejected', trim: trim, aspect: aspect, aspectError: aspectError, edgeToInnerDistance: edgeToInnerDistance };
        }

        var tmp = document.createElement('canvas');
        tmp.width = w; tmp.height = h;
        var tctx = tmp.getContext('2d', { willReadFrequently: true });
        tctx.fillStyle = '#000000';
        tctx.fillRect(0, 0, w, h);
        tctx.drawImage(canvas, l, t, cw, ch, 0, 0, w, h);
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(tmp, 0, 0);
        return { applied: true, trim: trim, aspect: aspect, aspectError: aspectError, edgeToInnerDistance: edgeToInnerDistance, edgeFillColorDistance: edgeToInnerDistance };
    }

    function colorToCSS(c) {
        c = c || [5, 5, 5, 255];
        return 'rgba(' + clamp(Math.round(c[0] || 0), 0, 255) + ',' + clamp(Math.round(c[1] || 0), 0, 255) + ',' + clamp(Math.round(c[2] || 0), 0, 255) + ',' + ((c[3] == null ? 255 : clamp(Math.round(c[3]), 0, 255)) / 255) + ')';
    }

    function lumaRGB(c) {
        c = c || [0, 0, 0, 255];
        return 0.2126 * Number(c[0] || 0) + 0.7152 * Number(c[1] || 0) + 0.0722 * Number(c[2] || 0);
    }

    function medianColor(colors) {
        if (!colors || !colors.length) return [5, 5, 5, 255];
        function medAt(k) {
            var arr = colors.map(function (c) { return Number(c && c[k] || 0); }).sort(function (a, b) { return a - b; });
            var mid = Math.floor(arr.length / 2);
            return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) * 0.5;
        }
        return [Math.round(medAt(0)), Math.round(medAt(1)), Math.round(medAt(2)), Math.round(medAt(3) || 255)];
    }

    function estimateCardBorderColorFromEdges(data, w, h, bgColor, pixels) {
        // The final edge fill must use the card's own border color, not a fixed
        // Magic-black assumption and not the scanner-bed gray seam.  Search inward
        // from each side, gather multiple edge-transition candidates, then prefer
        // dark or saturated candidates over neutral gray/white scanner samples.
        var samples = [];
        var maxX = Math.max(pixels + 10, Math.round(w * 0.24));
        var maxY = Math.max(pixels + 10, Math.round(h * 0.24));
        var bgLum = lumaRGB(bgColor);
        var diffMin = 28;
        var stepY = Math.max(2, Math.round(h / 90));
        var stepX = Math.max(2, Math.round(w / 90));

        function chroma(c) {
            var mx = Math.max(c[0], c[1], c[2]);
            var mn = Math.min(c[0], c[1], c[2]);
            return mx - mn;
        }
        function isNeutralScannerGray(c) {
            var lum = lumaRGB(c);
            return chroma(c) < 18 && lum > 54 && lum < 226;
        }
        function isBorderCandidate(c) {
            if (!c || c[3] < 220) return false;
            var cd = colorDistance(c, bgColor);
            var lum = lumaRGB(c);
            return cd >= diffMin || Math.abs(lum - bgLum) >= 30 || lum < 90 || chroma(c) >= 26;
        }
        function addRunCandidate(c) {
            if (!isBorderCandidate(c)) return false;
            samples.push(c);
            return true;
        }

        function scanHorizontalRows() {
            var y0 = Math.round(h * 0.08), y1 = Math.round(h * 0.92);
            for (var y = y0; y <= y1; y += stepY) {
                var hits = 0;
                for (var x = 0; x < Math.min(w, maxX); x++) {
                    if (addRunCandidate(samplePixel(data, w, h, x, y)) && ++hits >= 2) break;
                }
                hits = 0;
                for (var xr = w - 1; xr >= Math.max(0, w - 1 - maxX); xr--) {
                    if (addRunCandidate(samplePixel(data, w, h, xr, y)) && ++hits >= 2) break;
                }
            }
        }

        function scanVerticalColumns() {
            var x0 = Math.round(w * 0.08), x1 = Math.round(w * 0.92);
            for (var x = x0; x <= x1; x += stepX) {
                var hits = 0;
                for (var y = 0; y < Math.min(h, maxY); y++) {
                    if (addRunCandidate(samplePixel(data, w, h, x, y)) && ++hits >= 2) break;
                }
                hits = 0;
                for (var yb = h - 1; yb >= Math.max(0, h - 1 - maxY); yb--) {
                    if (addRunCandidate(samplePixel(data, w, h, x, yb)) && ++hits >= 2) break;
                }
            }
        }

        scanHorizontalRows();
        scanVerticalColumns();

        var filtered = samples.filter(function (c) {
            return colorDistance(c, bgColor) >= 22 || Math.abs(lumaRGB(c) - bgLum) >= 24 || chroma(c) >= 18;
        });
        var preferred = filtered.filter(function (c) {
            var lum = lumaRGB(c);
            // Prefer real card-frame colors: black/dark, or visibly colored.  This
            // rejects the neutral gray scanner seam that was being chosen as border.
            return lum < 76 || chroma(c) >= 24;
        });
        var nonGray = filtered.filter(function (c) { return !isNeutralScannerGray(c); });
        var chosenSet = preferred.length >= 4 ? preferred : (nonGray.length >= 4 ? nonGray : (filtered.length ? filtered : samples));
        var chosen = medianColor(chosenSet);
        return {
            color: chosen,
            sampleCount: samples.length,
            filteredCount: filtered.length,
            preferredCount: preferred.length,
            nonGrayCount: nonGray.length,
            rejectedNeutralGrayCount: filtered.length - nonGray.length,
            bgColor: bgColor,
            css: colorToCSS(chosen)
        };
    }

    function fillConnectedEdgeBackgroundWithBorderColor(image, w, h, bgColor, borderColor, options) {
        options = options || {};
        var d = image.data;
        var n = w * h;
        var seen = new Uint8Array(n);
        var queue = [];
        var edgeBand = Math.max(1, Math.round(Math.min(w, h) * 0.006));
        var tolerance = Number(options.connectedGapTolerance || 58);
        var bgLum = lumaRGB(bgColor);
        var borderLum = lumaRGB(borderColor);

        function isBackgroundLike(x, y) {
            var idx = (y * w + x) * 4;
            var c = [d[idx], d[idx + 1], d[idx + 2], d[idx + 3]];
            if (c[3] < 245) return true;
            var cdBg = colorDistance(c, bgColor);
            var cdBorder = colorDistance(c, borderColor);
            var lum = lumaRGB(c);
            // Fill white/gray scanner gaps even when lighting drifts.  Do not fill
            // real card border pixels, which should be much closer to borderColor
            // than to the scanner-bed bg.
            if (cdBg <= tolerance && cdBorder > 18) return true;
            if (lum > Math.max(210, bgLum - 20) && cdBorder > 42 && Math.abs(lum - borderLum) > 35) return true;
            return false;
        }

        function push(x, y) {
            x = Math.round(x); y = Math.round(y);
            if (x < 0 || y < 0 || x >= w || y >= h) return;
            var id = y * w + x;
            if (seen[id]) return;
            if (!isBackgroundLike(x, y)) return;
            seen[id] = 1;
            queue.push(id);
        }

        for (var x = 0; x < w; x++) {
            for (var by = 0; by < edgeBand; by++) { push(x, by); push(x, h - 1 - by); }
        }
        for (var y = 0; y < h; y++) {
            for (var bx = 0; bx < edgeBand; bx++) { push(bx, y); push(w - 1 - bx, y); }
        }

        var qi = 0;
        while (qi < queue.length) {
            var id = queue[qi++];
            var px = id % w, py = Math.floor(id / w);
            push(px + 1, py); push(px - 1, py); push(px, py + 1); push(px, py - 1);
        }

        var fillCount = 0;
        for (var i = 0; i < n; i++) {
            if (!seen[i]) continue;
            var idx = i * 4;
            d[idx] = borderColor[0]; d[idx + 1] = borderColor[1]; d[idx + 2] = borderColor[2]; d[idx + 3] = 255;
            fillCount++;
        }
        return { filledPixels: fillCount, edgeBand: edgeBand, tolerance: tolerance };
    }

    function finalExpandForegroundToCanvas(canvas, options) {
        options = options || {};
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        var w = canvas.width, h = canvas.height;
        if (w < 80 || h < 80) return { applied: false, reason: 'too-small' };
        var image = ctx.getImageData(0, 0, w, h);
        var d = image.data;
        var edgeBand = Math.max(2, Math.round(Math.min(w, h) * 0.008));
        var edgeSamples = [];
        var stepX = Math.max(3, Math.round(w / 80));
        var stepY = Math.max(3, Math.round(h / 80));
        for (var x = 0; x < w; x += stepX) {
            edgeSamples.push(samplePixel(d, w, h, x, 1));
            edgeSamples.push(samplePixel(d, w, h, x, h - 2));
        }
        for (var y = 0; y < h; y += stepY) {
            edgeSamples.push(samplePixel(d, w, h, 1, y));
            edgeSamples.push(samplePixel(d, w, h, w - 2, y));
        }
        var bg = medianColor(edgeSamples);
        var bgLum = lumaRGB(bg);
        var n = w * h;
        var seen = new Uint8Array(n);
        var queue = [];
        var tolerance = Number(options.finalForegroundBgTolerance || 62);
        function chromaAt(c) { return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]); }
        function backgroundLikePixel(x, y) {
            var idx = (y * w + x) * 4;
            var c = [d[idx], d[idx + 1], d[idx + 2], d[idx + 3]];
            if (c[3] < 245) return true;
            var lum = lumaRGB(c);
            var cd = colorDistance(c, bg);
            // Scanner gutter can be white, pale gray, or neutral medium gray.  Treat
            // neutral edge-connected material as background, but leave dark/colored
            // card frame pixels as foreground.
            if (cd <= tolerance) return true;
            if (chromaAt(c) < 18 && lum > 72 && lum < 238 && Math.abs(lum - bgLum) < 92) return true;
            if (lum > 232 && chromaAt(c) < 22) return true;
            return false;
        }
        function push(x, y) {
            x = Math.round(x); y = Math.round(y);
            if (x < 0 || y < 0 || x >= w || y >= h) return;
            var id = y * w + x;
            if (seen[id]) return;
            if (!backgroundLikePixel(x, y)) return;
            seen[id] = 1;
            queue.push(id);
        }
        for (var xx = 0; xx < w; xx++) {
            for (var by = 0; by < edgeBand; by++) { push(xx, by); push(xx, h - 1 - by); }
        }
        for (var yy = 0; yy < h; yy++) {
            for (var bx = 0; bx < edgeBand; bx++) { push(bx, yy); push(w - 1 - bx, yy); }
        }
        var qi = 0;
        while (qi < queue.length) {
            var id = queue[qi++];
            var px = id % w, py = Math.floor(id / w);
            push(px + 1, py); push(px - 1, py); push(px, py + 1); push(px, py - 1);
        }
        var l = w, t = h, r = -1, b = -1, fgCount = 0;
        for (var y2 = 0; y2 < h; y2++) {
            var base = y2 * w;
            for (var x2 = 0; x2 < w; x2++) {
                if (seen[base + x2]) continue;
                var idx2 = (base + x2) * 4;
                if (d[idx2 + 3] < 32) continue;
                if (x2 < l) l = x2; if (x2 > r) r = x2;
                if (y2 < t) t = y2; if (y2 > b) b = y2;
                fgCount++;
            }
        }
        if (r <= l || b <= t) return { applied: false, reason: 'empty-foreground', backgroundColor: bg };
        var pad = Math.max(0, Math.round(Math.min(w, h) * Number(options.finalForegroundPadFraction == null ? 0.003 : options.finalForegroundPadFraction)));
        l = clamp(l - pad, 0, w - 1); t = clamp(t - pad, 0, h - 1);
        r = clamp(r + pad, l + 1, w - 1); b = clamp(b + pad, t + 1, h - 1);
        var cropW = r - l + 1, cropH = b - t + 1;
        var margins = { left: l, top: t, right: w - 1 - r, bottom: h - 1 - b };
        var maxMargin = Math.max(margins.left, margins.top, margins.right, margins.bottom);
        if (maxMargin < Math.max(3, Math.round(Math.min(w, h) * 0.008))) {
            return { applied: false, reason: 'already-fills-canvas', bounds: { x: l, y: t, width: cropW, height: cropH }, margins: margins, backgroundColor: bg };
        }
        if ((cropW * cropH) < w * h * Number(options.minFinalForegroundAreaFraction || 0.35)) {
            return { applied: false, reason: 'foreground-too-small', bounds: { x: l, y: t, width: cropW, height: cropH }, margins: margins, foregroundPixels: fgCount, backgroundColor: bg };
        }
        var tmp = document.createElement('canvas');
        tmp.width = cropW; tmp.height = cropH;
        tmp.getContext('2d', { willReadFrequently: true }).drawImage(canvas, l, t, cropW, cropH, 0, 0, cropW, cropH);
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, w, h);
        // Final canonical image is allowed to fill the current output canvas.  This
        // removes the inner floating-card box that otherwise survives into preview.
        ctx.drawImage(tmp, 0, 0, cropW, cropH, 0, 0, w, h);
        ctx.restore();
        return { applied: true, bounds: { x: l, y: t, width: cropW, height: cropH }, margins: margins, foregroundPixels: fgCount, backgroundColor: bg, outputWidth: w, outputHeight: h };
    }

    function alwaysFillOuterEdgeBand(canvas, pixels, options) {
        pixels = Math.max(1, Math.round(Number(pixels || 20)));
        var ctx = canvas.getContext('2d', { willReadFrequently: true });
        var w = canvas.width, h = canvas.height;
        if (w < 20 || h < 20) return false;
        pixels = Math.min(pixels, Math.floor(Math.min(w, h) * 0.08));
        var image = ctx.getImageData(0, 0, w, h);
        var d = image.data;
        var inset = Math.min(Math.max(pixels + 2, 6), Math.floor(Math.min(w, h) * 0.12));
        var cornerSamples = [
            samplePixel(d, w, h, 1, 1), samplePixel(d, w, h, w - 2, 1),
            samplePixel(d, w, h, 1, h - 2), samplePixel(d, w, h, w - 2, h - 2),
            samplePixel(d, w, h, Math.floor(w * 0.5), 1),
            samplePixel(d, w, h, Math.floor(w * 0.5), h - 2),
            samplePixel(d, w, h, 1, Math.floor(h * 0.5)),
            samplePixel(d, w, h, w - 2, Math.floor(h * 0.5))
        ];
        var cornerBg = averageColors(cornerSamples);
        var borderEstimate = estimateCardBorderColorFromEdges(d, w, h, cornerBg, pixels);
        var borderColor = borderEstimate.color;

        // First, fill any white/gray scanner-bed gaps connected to the outside of
        // the final crop.  This is what produces the side gaps in the current best
        // result.  Use the detected card border color, not hardcoded black.
        var connectedFill = fillConnectedEdgeBackgroundWithBorderColor(image, w, h, cornerBg, borderColor, { connectedGapTolerance: 58 });

        function replacementFor(x, y) {
            // Use the robust card-border estimate first.  If the estimate failed,
            // fall back to nearest safe inner sample.  This keeps each card type's
            // own border color instead of forcing Magic black.
            if (borderEstimate.sampleCount >= 8) return borderColor;
            var sx = clamp(x, inset, w - inset - 1);
            var sy = clamp(y, inset, h - inset - 1);
            if (x < pixels) sx = inset;
            else if (x >= w - pixels) sx = w - inset - 1;
            if (y < pixels) sy = inset;
            else if (y >= h - pixels) sy = h - inset - 1;
            return samplePixel(d, w, h, sx, sy);
        }

        var conditionalBandFillPixels = 0;
        for (var y = 0; y < h; y++) {
            for (var x = 0; x < w; x++) {
                var inBand = (x < pixels || y < pixels || x >= w - pixels || y >= h - pixels);
                if (!inBand) continue;
                var idx = (y * w + x) * 4;
                var p = [d[idx], d[idx + 1], d[idx + 2], d[idx + 3]];
                var repl = replacementFor(x, y);

                // First clean obvious background/corner leaks using the existing
                // conservative rules.  This keeps the scanner gaps from influencing
                // the final solid edge band below.
                var outermost = (x < 2 || y < 2 || x >= w - 2 || y >= h - 2);
                var looksLikeBg = colorDistance(p, cornerBg) < 46 || p[3] < 250;
                var cornerZone = (x < pixels && y < pixels) || (x >= w - pixels && y < pixels) || (x < pixels && y >= h - pixels) || (x >= w - pixels && y >= h - pixels);
                if (outermost || looksLikeBg || cornerZone) {
                    d[idx] = repl[0]; d[idx + 1] = repl[1]; d[idx + 2] = repl[2]; d[idx + 3] = 255;
                    conditionalBandFillPixels++;
                }
            }
        }

        // Final mandatory mat: after crop, rotation, connected-gap cleanup, and
        // conditional corner repair, paint a solid 20px/default caller edge band
        // with the detected card-border color.  This intentionally ignores image
        // content in the outer band so scanner-bed slivers and rounded-corner gaps
        // cannot survive into the final recognition/export image.  The caller can
        // change pixels via edgeFillPixels/outerBorderPixels; default is 20.
        var solidBorderPixels = pixels;
        var solidBandFillPixels = 0;
        for (var yy = 0; yy < h; yy++) {
            for (var xx = 0; xx < w; xx++) {
                if (!(xx < solidBorderPixels || yy < solidBorderPixels || xx >= w - solidBorderPixels || yy >= h - solidBorderPixels)) continue;
                var sidx = (yy * w + xx) * 4;
                d[sidx] = borderColor[0];
                d[sidx + 1] = borderColor[1];
                d[sidx + 2] = borderColor[2];
                d[sidx + 3] = 255;
                solidBandFillPixels++;
            }
        }

        ctx.putImageData(image, 0, 0);
        if (stage1LogEnabled(options)) { try { console.log('[Identifire.OpenCVStage1] edge-fill-border-color', { borderColor: borderColor, borderCSS: borderEstimate.css, borderSamples: borderEstimate.sampleCount, filteredBorderSamples: borderEstimate.filteredCount, backgroundColor: cornerBg, connectedGapFill: connectedFill, conditionalBandFillPixels: conditionalBandFillPixels, solidBorderPixels: solidBorderPixels, solidBandFillPixels: solidBandFillPixels }); } catch (_) { } }
        return { applied: true, borderColor: borderColor, borderCSS: borderEstimate.css, borderSamples: borderEstimate.sampleCount, connectedGapFill: connectedFill, conditionalBandFillPixels: conditionalBandFillPixels, solidBorderPixels: solidBorderPixels, solidBandFillPixels: solidBandFillPixels };
    }


    function stage1LogEnabled(options) {
        options = options || {};
        if (options.debugStage1Logging === true || options.stage1Logging === true) return true;
        try {
            if (global && global.__IDENTIFIRE_DEBUG_STAGE1 === true) return true;
            var ls = global && global.localStorage ? global.localStorage : null;
            var v = ls ? String(ls.getItem('IdentifireDebugStage1') || '').toLowerCase() : '';
            return v === '1' || v === 'true' || v === 'yes' || v === 'on';
        } catch (_) { return false; }
    }

    var Normalizer = {
        defaultOpenCVURL: 'Assets/Libs/opencv/opencv.js',
        _loadPromise: null,
        ensureOpenCV: function (options) {
            options = options || {};
            function readyModule(candidate) {
                return candidate && candidate.Mat && candidate.imread && candidate.imshow;
            }
            var loggingEnabled = stage1LogEnabled(options);
            function log(name, detail) {
                if (!loggingEnabled) return;
                try { console.log('[Identifire.OpenCVStage1]', name, detail || {}); } catch (_) { }
            }
            function sanitizeReadyModule(candidate, source) {
                if (!readyModule(candidate)) return candidate;
                try {
                    if (typeof candidate.then === 'function') {
                        if (!candidate.__cinterforgeOriginalThen) candidate.__cinterforgeOriginalThen = candidate.then;
                        try { Object.defineProperty(candidate, 'then', { value: undefined, configurable: true, writable: true }); }
                        catch (_) { try { candidate.then = undefined; } catch (_) { } }
                        log('opencv-ready-module-thenable-sanitized', { source: source || 'preloaded-global.cv', version: MODULE_VERSION });
                    }
                } catch (_) { }
                return candidate;
            }

            log('opencv-preloaded-check', {
                version: MODULE_VERSION,
                hasGlobalCV: !!global.cv,
                globalCVType: typeof global.cv,
                hasMat: !!(global.cv && global.cv.Mat),
                hasImread: !!(global.cv && global.cv.imread),
                hasImshow: !!(global.cv && global.cv.imshow),
                hasThen: !!(global.cv && typeof global.cv.then === 'function')
            });

            if (!readyModule(global.cv)) {
                return Promise.reject(new Error('OpenCV Stage 1 requires preloaded global.cv with Mat/imread/imshow. CinterCVCardNormalizer does not load OpenCV.js.'));
            }

            // Do not return the OpenCV module directly through a Promise. Some
            // OpenCV.js builds leave cv thenable even after Mat/imread are ready,
            // and Promise resolution will assimilate that object and stall here.
            var cvModule = sanitizeReadyModule(global.cv, 'preloaded-global.cv');
            return new Promise(function (resolve) {
                resolve({ __cinterforgeCVModule: cvModule });
            });
        },

        normalizeCardBlob: function (blob, ocr, options) {
            options = options || {};
            var self = this;
            var t0 = nowMs();
            var cvRef = null;
            var loggingEnabled = stage1LogEnabled(options);
            function step(name, extra) {
                if (!loggingEnabled) return;
                try { console.log('[Identifire.OpenCVStage1]', name, Object.assign({ elapsedMs: Math.round(nowMs() - t0) }, extra || {})); } catch (_) { }
            }
            function makeCanvas(w, h) {
                var c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(w));
                c.height = Math.max(1, Math.round(h));
                return c;
            }
            function snapshotCanvas(c) {
                if (!c || !c.width || !c.height) return c;
                var snap = makeCanvas(c.width, c.height);
                try {
                    var sx = snap.getContext('2d', { willReadFrequently: true });
                    if (sx) sx.drawImage(c, 0, 0);
                    return snap;
                } catch (_) {
                    return c;
                }
            }
            function canvasBlob(c, quality) {
                return canvasToBlob(c, blob.type || 'image/jpeg', quality == null ? (options.quality == null ? 0.94 : options.quality) : quality);
            }
            function emitProgress(stage, c, meta) {
                var cb = (typeof options.onProgress === 'function') ? options.onProgress :
                    ((typeof options.onStage1Preview === 'function') ? options.onStage1Preview : null);
                if (!c || !cb) return Promise.resolve();
                // Snapshot immediately. Canvas.toBlob is async; without this, a
                // later mutation of the same canvas can make every preview show the
                // last stage instead of the stage that was just created.
                var progressCanvas = snapshotCanvas(c);
                return canvasBlob(progressCanvas, 0.90).then(function (progressBlob) {
                    try { cb(stage, progressBlob, meta || {}); } catch (e) { console.warn('[Identifire.OpenCVStage1] progress callback failed', { stage: stage, error: e && e.message ? e.message : String(e) }); }
                }).catch(function (e) {
                    console.warn('[Identifire.OpenCVStage1] progress blob failed', { stage: stage, error: e && e.message ? e.message : String(e) });
                });
            }
            function normalizeBoxesForImage(ocrData, imageW, imageH, sourceW, sourceH) {
                sourceW = Number(sourceW || imageW);
                sourceH = Number(sourceH || imageH);
                if (!isFinite(sourceW) || sourceW <= 0) sourceW = imageW;
                if (!isFinite(sourceH) || sourceH <= 0) sourceH = imageH;
                var raw = normalizeOCRBoxes(ocrData || {}, sourceW, sourceH);

                // Critical coordinate-system rule:
                // If Identifire OCR'd a cropped work blob but asked us to reproject from
                // the full oriented scan, the OCR boxes are NOT in full-image coordinates.
                // They are in the crop/work-blob coordinate system.  Map them through the
                // supplied fullRect before doing unions, detection fallback, or baseline
                // slope.  The previous code scaled crop OCR directly to the full image,
                // which made the fallback crop much too large / shifted and looked like
                // the OCR bounds were being ignored.
                var reproject = options && options.reprojectSourceRect;
                var fullRect = reproject && reproject.fullRect;
                var hasFullCropMapping = !!(options && options.reprojectSourceBlob instanceof Blob &&
                    fullRect && [fullRect.sx, fullRect.sy, fullRect.sw, fullRect.sh].every(function (v) { return isFinite(Number(v)); }) &&
                    (Math.abs(Number(fullRect.sw) - imageW) > 1 || Math.abs(Number(fullRect.sh) - imageH) > 1 || Number(fullRect.sx || 0) !== 0 || Number(fullRect.sy || 0) !== 0));

                var sx = hasFullCropMapping ? (Number(fullRect.sw) / Math.max(1, sourceW)) : (imageW / Math.max(1, sourceW));
                var sy = hasFullCropMapping ? (Number(fullRect.sh) / Math.max(1, sourceH)) : (imageH / Math.max(1, sourceH));
                var ox = hasFullCropMapping ? Number(fullRect.sx || 0) : 0;
                var oy = hasFullCropMapping ? Number(fullRect.sy || 0) : 0;
                function mx(x) { return clamp(ox + x * sx, 0, imageW); }
                function my(y) { return clamp(oy + y * sy, 0, imageH); }

                var mapped = raw.map(function (b) {
                    return {
                        left: mx(b.left),
                        top: my(b.top),
                        right: mx(b.right),
                        bottom: my(b.bottom),
                        text: b.text,
                        confidence: b.confidence,
                        kind: b.kind,
                        letters: Array.isArray(b.letters) ? b.letters.map(function (l) {
                            return {
                                left: mx(l.left), top: my(l.top), right: mx(l.right), bottom: my(l.bottom),
                                text: l.text, confidence: l.confidence, kind: 'letter'
                            };
                        }) : []
                    };
                });
                if (hasFullCropMapping) {
                    step('ocr-box-coordinate-remap', {
                        reason: 'ocr boxes are in precanonical work-crop coordinates; reprojecting to full oriented image coordinates',
                        image: { width: imageW, height: imageH },
                        ocrSource: { width: sourceW, height: sourceH },
                        fullRect: { sx: Number(fullRect.sx || 0), sy: Number(fullRect.sy || 0), sw: Number(fullRect.sw || 0), sh: Number(fullRect.sh || 0) },
                        scale: { x: sx, y: sy },
                        boxes: mapped.length
                    });
                }
                return mapped;
            }
            function boxesToCropSpace(boxes, cropRect, scale) {
                scale = Number(scale || 1);
                return (boxes || []).map(function (b) {
                    return {
                        left: (b.left - cropRect.x) * scale,
                        top: (b.top - cropRect.y) * scale,
                        right: (b.right - cropRect.x) * scale,
                        bottom: (b.bottom - cropRect.y) * scale,
                        text: b.text,
                        confidence: b.confidence,
                        kind: b.kind,
                        letters: Array.isArray(b.letters) ? b.letters.map(function (l) {
                            return {
                                left: (l.left - cropRect.x) * scale, top: (l.top - cropRect.y) * scale,
                                right: (l.right - cropRect.x) * scale, bottom: (l.bottom - cropRect.y) * scale,
                                text: l.text, confidence: l.confidence, kind: 'letter'
                            };
                        }).filter(function (l) { return l.right > 0 && l.bottom > 0; }) : []
                    };
                }).filter(function (b) { return b.right > 0 && b.bottom > 0; });
            }
            function cropRectFromUnion(union, iw, ih) {
                // Keep the OCR-grown stored crop tight.  The old ~34% default was
                // letting the flatbed/scanner-bed edge into the stored region, and then
                // OpenCV correctly found the strongest rectangle-like thing: the bed.
                // Stage 1 OCR is only the seed; grow just enough to include the card
                // border without pulling in the scanner seam.
                var growPct = Number(options.quadSearchGrowPercent == null ? 0.18 : options.quadSearchGrowPercent);
                if (!isFinite(growPct) || growPct < 0) growPct = 0.18;
                growPct = clamp(growPct, 0.08, 0.28);
                var grown = growRectByPercent(union, iw, ih, growPct, Math.round(Math.min(iw, ih) * 0.012));
                var x0 = clamp(Math.floor(grown.x), 0, iw - 1);
                var y0 = clamp(Math.floor(grown.y), 0, ih - 1);
                var x1 = clamp(Math.ceil(grown.x + grown.width), x0 + 1, iw);
                var y1 = clamp(Math.ceil(grown.y + grown.height), y0 + 1, ih);
                return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, right: x1, bottom: y1, method: 'full-ocr-union-grown-source-space', growPercent: growPct };
            }
            function detectQuadOnCanvas(detectCanvas, textUnionDetect, cv) {
                var iw = detectCanvas.width, ih = detectCanvas.height;
                var targetAspect = Number(options.aspect || (2.5 / 3.5));
                var searchRect = { x: 0, y: 0, width: iw, height: ih, right: iw, bottom: ih, method: 'stored-crop-detection-canvas' };
                var src = null, gray = null, blur = null, edges = null, contours = null, hierarchy = null;
                var best = null;
                try {
                    step('cv-imread-enter', { width: iw, height: ih });
                    src = cv.imread(detectCanvas);
                    step('cv-imread-exit', { rows: src && src.rows, cols: src && src.cols });
                    gray = new cv.Mat(); blur = new cv.Mat(); edges = new cv.Mat();
                    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY, 0);
                    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
                    cv.Canny(blur, edges, 50, 150, 3, false);
                    contours = new cv.MatVector(); hierarchy = new cv.Mat();
                    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
                    step('cv-findContours-exit', { contourCount: contours.size() });
                    var searchArea = iw * ih;
                    var textCenter = textUnionDetect ? rectCenter(textUnionDetect) : { x: iw * 0.5, y: ih * 0.5 };
                    var textArea = textUnionDetect ? Math.max(1, textUnionDetect.width * textUnionDetect.height) : 1;
                    for (var i = 0; i < contours.size(); i++) {
                        var cnt = contours.get(i);
                        var peri = cv.arcLength(cnt, true);
                        var approx = new cv.Mat();
                        cv.approxPolyDP(cnt, approx, 0.025 * peri, true);
                        try {
                            if (approx.rows < 4 || approx.rows > 10) continue;
                            var area = Math.abs(cv.contourArea(approx));
                            if (area < searchArea * 0.16 || area > searchArea * 0.99) continue;
                            var br = cv.boundingRect(approx);
                            var contourRect = { x: br.x, y: br.y, width: br.width, height: br.height };
                            if (!rectContainsPoint(contourRect, textCenter.x, textCenter.y)) continue;
                            if (textUnionDetect) {
                                var textPad = Math.max(4, Math.round(Math.min(iw, ih) * 0.006));
                                // A valid card candidate must contain the OCR text union.
                                // Accepting mere overlap lets internal art/text boxes win,
                                // which creates the "half card"/wrong-orientation output.
                                if (!rectContainsRect(contourRect, textUnionDetect, textPad)) continue;
                                if (contourRect.width < textUnionDetect.width * 1.08 || contourRect.height < textUnionDetect.height * 1.08) continue;
                            }
                            var pts = [];
                            if (approx.rows === 4) {
                                for (var p = 0; p < 4; p++) pts.push({ x: approx.intPtr(p, 0)[0], y: approx.intPtr(p, 0)[1] });
                            } else {
                                var rr = cv.minAreaRect(approx);
                                var vertices = cv.RotatedRect.points(rr);
                                for (var v = 0; v < 4; v++) pts.push({ x: vertices[v].x, y: vertices[v].y });
                            }
                            var q = orderQuad(pts);
                            var topW = dist(q.tl, q.tr), botW = dist(q.bl, q.br);
                            var leftH = dist(q.tl, q.bl), rightH = dist(q.tr, q.br);
                            var avgW = (topW + botW) / 2, avgH = (leftH + rightH) / 2;
                            var aspect = avgW / Math.max(1, avgH);
                            var aspectError = Math.abs(aspect - targetAspect);
                            if (aspectError > 0.24) continue;
                            var score = area * 0.001 - aspectError * 1000 + rectOverlap(contourRect, textUnionDetect || contourRect) / Math.max(1, textArea) * 200;
                            if (!best || score > best.score) best = { score: score, quad: q, rect: contourRect, area: area, aspectError: aspectError, method: 'opencv-contour-stored-crop' };
                        } finally { approx.delete(); }
                    }
                    step('cv-contour-score-complete', { best: best ? { method: best.method, score: best.score, rect: best.rect, aspectError: best.aspectError } : null });
                    if (!best) {
                        step('cv-projection-enter');
                        var projected = edgeProjectionBox(edges, textUnionDetect, searchRect, targetAspect);
                        step('cv-projection-exit', { projected: projected ? { method: projected.method, score: projected.score, rect: projected.rect, aspectError: projected.aspectError } : null });
                        if (projected) {
                            projected.method = 'opencv-edge-projection-stored-crop';
                            best = projected;
                        }
                    }
                    return { best: best, searchRect: searchRect, textUnionDetect: textUnionDetect };
                } finally {
                    try { if (src) src.delete(); } catch (_) { }
                    try { if (gray) gray.delete(); } catch (_) { }
                    try { if (blur) blur.delete(); } catch (_) { }
                    try { if (edges) edges.delete(); } catch (_) { }
                    try { if (contours) contours.delete(); } catch (_) { }
                    try { if (hierarchy) hierarchy.delete(); } catch (_) { }
                }
            }
            function warpStoredCrop(storedCanvas, quadStored, cv, targetW, targetH) {
                var out = makeCanvas(targetW, targetH);
                var srcMat = null, dstMat = null, M = null, srcCv = null, dstCv = null;
                try {
                    srcCv = cv.imread(storedCanvas);
                    dstCv = new cv.Mat();
                    var mp = matPointData(quadStored, targetW, targetH);
                    srcMat = cv.matFromArray(4, 1, cv.CV_32FC2, mp.src);
                    dstMat = cv.matFromArray(4, 1, cv.CV_32FC2, mp.dst);
                    M = cv.getPerspectiveTransform(srcMat, dstMat);
                    cv.warpPerspective(srcCv, dstCv, M, new cv.Size(targetW, targetH), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
                    cv.imshow(out, dstCv);
                    return out;
                } finally {
                    try { if (srcMat) srcMat.delete(); } catch (_) { }
                    try { if (dstMat) dstMat.delete(); } catch (_) { }
                    try { if (M) M.delete(); } catch (_) { }
                    try { if (srcCv) srcCv.delete(); } catch (_) { }
                    try { if (dstCv) dstCv.delete(); } catch (_) { }
                }
            }
            if (loggingEnabled) { try { console.log('[Identifire.OpenCVStage1] normalize-start', { blobSize: blob && blob.size, ocrWords: ocr && Array.isArray(ocr.words) ? ocr.words.length : 0, ocrLines: ocr && Array.isArray(ocr.lines) ? ocr.lines.length : 0, requestedMaxSide: options.maxSide || 1024 }); } catch (_) { } }
            return Promise.resolve().then(function () {
                step('ensure-opencv-enter');
                return self.ensureOpenCV(options);
            }).then(function (cv) {
                cvRef = (cv && cv.__cinterforgeCVModule) ? cv.__cinterforgeCVModule : cv;
                step('opencv-ready-for-normalize', { wrapped: !!(cv && cv.__cinterforgeCVModule), hasMat: !!(cvRef && cvRef.Mat), hasImread: !!(cvRef && cvRef.imread) });
                var selectedSourceBlob = (options.reprojectSourceBlob instanceof Blob && options.reprojectSourceBlob.size) ? options.reprojectSourceBlob : blob;
                var lowImage = options.reprojectSourceRect && options.reprojectSourceRect.lowImage ? options.reprojectSourceRect.lowImage : null;
                var ocrSourceW = Number(options.ocrSourceWidth || (lowImage && lowImage.width) || 0);
                var ocrSourceH = Number(options.ocrSourceHeight || (lowImage && lowImage.height) || 0);
                step('stage1-source-selected', {
                    usingReprojectSourceBlob: selectedSourceBlob !== blob,
                    inputBlobSize: blob && blob.size,
                    selectedBlobSize: selectedSourceBlob && selectedSourceBlob.size,
                    ocrSourceWidth: ocrSourceW || null,
                    ocrSourceHeight: ocrSourceH || null
                });
                return loadImageFromBlob(selectedSourceBlob, step).then(function (image) {
                    image.__identifireOCRSourceWidth = ocrSourceW;
                    image.__identifireOCRSourceHeight = ocrSourceH;
                    image.__identifireUsingReprojectSourceBlob = selectedSourceBlob !== blob;
                    return image;
                });
            }).then(function (image) {
                var fullW = image && (image.width || image.naturalWidth) || 1;
                var fullH = image && (image.height || image.naturalHeight) || 1;
                var ocrSourceWidth = Number(image && image.__identifireOCRSourceWidth || options.ocrSourceWidth || fullW);
                var ocrSourceHeight = Number(image && image.__identifireOCRSourceHeight || options.ocrSourceHeight || fullH);
                if (!isFinite(ocrSourceWidth) || ocrSourceWidth <= 0) ocrSourceWidth = fullW;
                if (!isFinite(ocrSourceHeight) || ocrSourceHeight <= 0) ocrSourceHeight = fullH;
                step('image-loaded', { width: fullW, height: fullH, ocrSourceWidth: ocrSourceWidth, ocrSourceHeight: ocrSourceHeight, usingReprojectSourceBlob: !!(image && image.__identifireUsingReprojectSourceBlob) });
                var fullCanvas = makeCanvas(fullW, fullH);
                var fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
                fullCtx.drawImage(image, 0, 0, fullW, fullH);

                var fullBoxes = normalizeBoxesForImage(ocr || {}, fullW, fullH, ocrSourceWidth, ocrSourceHeight);
                var fullUnion = unionBoxes(fullBoxes, fullW, fullH);
                step('full-ocr-union', { boxes: fullBoxes.length, textUnion: fullUnion, boxScale: { sourceWidth: Number(ocrSourceWidth), sourceHeight: Number(ocrSourceHeight), imageWidth: fullW, imageHeight: fullH } });
                if (!fullUnion) throw new Error('OpenCV Stage 1 failed: no OCR locator boxes available');

                // Identifire now performs the orientation pass, OCR-seeded grow, and
                // precanonical work crop before calling this normalizer.  When that
                // caller-side crop is already present, do NOT crop again to the OCR
                // union here; that can cut away the card edge that projection/contour
                // detection needs.  In that mode the normalizer should use the whole
                // caller-supplied work crop for geometry, then use the OCR boxes only
                // for the final residual baseline rotation measurement after the
                // perspective projection.
                var useInputAsStoredCrop = options.useInputAsStoredUnionCrop === true || options.inputIsPrecanonicalWorkCrop === true || options.skipInternalOCRUnionCrop === true;
                var storedRect = useInputAsStoredCrop ?
                    { x: 0, y: 0, width: fullW, height: fullH, right: fullW, bottom: fullH, method: 'caller-precanonical-work-crop-full-image', growPercent: 0 } :
                    cropRectFromUnion(fullUnion, fullW, fullH);
                var storedCanvas = null;
                if (useInputAsStoredCrop) {
                    storedCanvas = fullCanvas;
                    step('stored-union-crop-skipped', { reason: 'caller supplied oriented/grown/precanonical work crop', rect: storedRect, width: storedCanvas.width, height: storedCanvas.height });
                } else {
                    storedCanvas = makeCanvas(storedRect.width, storedRect.height);
                    var storedCtx = storedCanvas.getContext('2d', { willReadFrequently: true });
                    storedCtx.fillStyle = options.fillStyle || '#050505';
                    storedCtx.fillRect(0, 0, storedCanvas.width, storedCanvas.height);
                    storedCtx.drawImage(fullCanvas, storedRect.x, storedRect.y, storedRect.width, storedRect.height, 0, 0, storedRect.width, storedRect.height);
                    step('stored-union-crop-created', { rect: storedRect, width: storedCanvas.width, height: storedCanvas.height });
                }
                return emitProgress(useInputAsStoredCrop ? 'precanonical-work-crop' : 'stored-union-crop', storedCanvas, { rect: storedRect, skippedInternalOCRUnionCrop: useInputAsStoredCrop }).then(function () {
                    var maxSide = Number(options.maxSide || 1024);
                    if (!isFinite(maxSide) || maxSide <= 0) maxSide = 1024;
                    maxSide = Math.max(256, Math.min(2048, Math.round(maxSide)));
                    var detectScale = Math.min(1, maxSide / Math.max(storedCanvas.width, storedCanvas.height));
                    var detectW = Math.max(1, Math.round(storedCanvas.width * detectScale));
                    var detectH = Math.max(1, Math.round(storedCanvas.height * detectScale));
                    var detectCanvas = makeCanvas(detectW, detectH);
                    var detectCtx = detectCanvas.getContext('2d', { willReadFrequently: true });
                    detectCtx.imageSmoothingEnabled = true;
                    detectCtx.imageSmoothingQuality = 'high';
                    detectCtx.drawImage(storedCanvas, 0, 0, storedCanvas.width, storedCanvas.height, 0, 0, detectW, detectH);
                    var storedBoxesDetect = boxesToCropSpace(fullBoxes, storedRect, detectScale);
                    var storedBoxesHigh = boxesToCropSpace(fullBoxes, storedRect, 1);
                    var textUnionDetect = unionBoxes(storedBoxesDetect, detectW, detectH);
                    step('canvas-prepared', { fromStoredUnionCrop: true, width: detectW, height: detectH, scale: detectScale, sourceWidth: storedCanvas.width, sourceHeight: storedCanvas.height, textUnion: textUnionDetect, highResOCRBoxes: storedBoxesHigh.length });
                    var detection = detectQuadOnCanvas(detectCanvas, textUnionDetect, cvRef);
                    if (!detection.best || !detection.best.quad) {
                        if (useInputAsStoredCrop) {
                            // Identifire already supplied a forward-oriented, grown,
                            // precanonical work crop.  If the contour/projection finder
                            // cannot find a stronger inner card quad, do not abort before
                            // the OCR baseline rotation pass.  Use the caller crop bounds
                            // as the projection quad, then let the projected OCR letters
                            // measure residual slope/rotation and let the existing edge
                            // fill/trim stages clean up the canonical result.
                            function ocrExpandedFallbackRect() {
                                var base = textUnionDetect || { x: detectW * 0.12, y: detectH * 0.08, width: detectW * 0.76, height: detectH * 0.84 };

                                // IMPORTANT: do NOT force card aspect while choosing this crop.
                                // The aspect-shaped fallback was pulling the rect outward until it
                                // included the black/gray scanner-bed seam above the card.  This crop
                                // is a measurement crop in the current image coordinate system; aspect
                                // correction happens later during canonical projection.
                                var padX = Math.max(
                                    detectW * Number(options.fallbackOCRRectPadXFraction == null ? 0.010 : options.fallbackOCRRectPadXFraction),
                                    base.width * Number(options.fallbackOCRRectPadXTextFraction == null ? 0.055 : options.fallbackOCRRectPadXTextFraction)
                                );
                                var padY = Math.max(
                                    detectH * Number(options.fallbackOCRRectPadYFraction == null ? 0.010 : options.fallbackOCRRectPadYFraction),
                                    base.height * Number(options.fallbackOCRRectPadYTextFraction == null ? 0.055 : options.fallbackOCRRectPadYTextFraction)
                                );

                                function luminanceAt(data, idx) {
                                    return data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
                                }
                                function darkEdgeRefinedRect() {
                                    var ctx = detectCanvas.getContext('2d', { willReadFrequently: true });
                                    if (!ctx || !textUnionDetect) return null;
                                    var img = null;
                                    try { img = ctx.getImageData(0, 0, detectW, detectH); } catch (_) { return null; }
                                    var data = img && img.data;
                                    if (!data) return null;

                                    var darkLum = Number(options.ocrBoundsDarkEdgeLuminance == null ? 82 : options.ocrBoundsDarkEdgeLuminance);
                                    var minDensity = Number(options.ocrBoundsDarkEdgeDensity == null ? 0.115 : options.ocrBoundsDarkEdgeDensity);
                                    var maxSearchX = Math.max(10, Math.round(Math.min(detectW * 0.22, Math.max(base.width * 0.55, 40))));
                                    var maxSearchY = Math.max(10, Math.round(Math.min(detectH * 0.20, Math.max(base.height * 0.38, 36))));
                                    var bx0 = clamp(Math.floor(base.x), 0, detectW - 1);
                                    var bx1 = clamp(Math.ceil(base.x + base.width), bx0 + 1, detectW);
                                    var by0 = clamp(Math.floor(base.y), 0, detectH - 1);
                                    var by1 = clamp(Math.ceil(base.y + base.height), by0 + 1, detectH);

                                    function colDensity(x, y0, y1) {
                                        x = clamp(Math.round(x), 0, detectW - 1);
                                        y0 = clamp(Math.round(y0), 0, detectH - 1);
                                        y1 = clamp(Math.round(y1), y0 + 1, detectH);
                                        var n = 0, d = 0;
                                        for (var y = y0; y < y1; y++) {
                                            var idx = (y * detectW + x) * 4;
                                            if (luminanceAt(data, idx) < darkLum) d++;
                                            n++;
                                        }
                                        return n ? d / n : 0;
                                    }
                                    function rowDensity(y, x0, x1) {
                                        y = clamp(Math.round(y), 0, detectH - 1);
                                        x0 = clamp(Math.round(x0), 0, detectW - 1);
                                        x1 = clamp(Math.round(x1), x0 + 1, detectW);
                                        var n = 0, d = 0;
                                        var row = y * detectW;
                                        for (var x = x0; x < x1; x++) {
                                            var idx = (row + x) * 4;
                                            if (luminanceAt(data, idx) < darkLum) d++;
                                            n++;
                                        }
                                        return n ? d / n : 0;
                                    }
                                    function nearestLeft() {
                                        var y0 = Math.max(0, by0 - Math.round(base.height * 0.06));
                                        var y1 = Math.min(detectH, by1 + Math.round(base.height * 0.06));
                                        var from = Math.max(0, bx0 - maxSearchX);
                                        for (var x = bx0 - 1; x >= from; x--) if (colDensity(x, y0, y1) >= minDensity) return x;
                                        return null;
                                    }
                                    function nearestRight() {
                                        var y0 = Math.max(0, by0 - Math.round(base.height * 0.06));
                                        var y1 = Math.min(detectH, by1 + Math.round(base.height * 0.06));
                                        var to = Math.min(detectW - 1, bx1 + maxSearchX);
                                        for (var x = bx1; x <= to; x++) if (colDensity(x, y0, y1) >= minDensity) return x;
                                        return null;
                                    }
                                    function nearestTop(x0, x1) {
                                        var from = Math.max(0, by0 - maxSearchY);
                                        // Use the candidate left/right card sides when found. This avoids a
                                        // scanner-bed horizontal seam that is dark but has no matching side support.
                                        for (var y = by0 - 1; y >= from; y--) if (rowDensity(y, x0, x1) >= minDensity) return y;
                                        return null;
                                    }
                                    function nearestBottom(x0, x1) {
                                        var to = Math.min(detectH - 1, by1 + maxSearchY);
                                        for (var y = by1; y <= to; y++) if (rowDensity(y, x0, x1) >= minDensity) return y;
                                        return null;
                                    }

                                    var l = nearestLeft();
                                    var r = nearestRight();
                                    var scanX0 = Number.isFinite(l) ? l : Math.max(0, bx0 - padX);
                                    var scanX1 = Number.isFinite(r) ? r : Math.min(detectW - 1, bx1 + padX);
                                    var t = nearestTop(scanX0, scanX1);
                                    var b = nearestBottom(scanX0, scanX1);
                                    if (l == null && r == null && t == null && b == null) return null;

                                    var x0 = Math.min(scanX0, Math.max(0, bx0 - padX));
                                    var x1 = Math.max(scanX1, Math.min(detectW - 1, bx1 + padX));
                                    var y0 = Math.min(Number.isFinite(t) ? t : Math.max(0, by0 - padY), Math.max(0, by0 - padY));
                                    var y1 = Math.max(Number.isFinite(b) ? b : Math.min(detectH - 1, by1 + padY), Math.min(detectH - 1, by1 + padY));

                                    // One final small border pad includes rounded black card edge without
                                    // pulling in the scanner seam.  This is intentionally not aspect-based.
                                    var edgePad = Math.max(2, Math.round(Math.min(detectW, detectH) * Number(options.ocrBoundsDarkEdgePadFraction == null ? 0.006 : options.ocrBoundsDarkEdgePadFraction)));
                                    x0 = clamp(Math.floor(x0 - edgePad), 0, detectW - 1);
                                    y0 = clamp(Math.floor(y0 - edgePad), 0, detectH - 1);
                                    x1 = clamp(Math.ceil(x1 + edgePad), x0 + 1, detectW);
                                    y1 = clamp(Math.ceil(y1 + edgePad), y0 + 1, detectH);
                                    return {
                                        x: x0, y: y0, width: x1 - x0, height: y1 - y0, right: x1, bottom: y1,
                                        method: 'ocr-bounds-dark-edge-no-aspect-fallback',
                                        sourceTextUnion: textUnionDetect,
                                        darkEdges: { left: l, right: r, top: t, bottom: b, luminance: darkLum, density: minDensity },
                                        aspectLocked: false
                                    };
                                }

                                var refined = darkEdgeRefinedRect();
                                if (refined && refined.width >= 12 && refined.height >= 12) return refined;

                                var x0 = clamp(Math.floor(base.x - padX), 0, detectW - 1);
                                var y0 = clamp(Math.floor(base.y - padY), 0, detectH - 1);
                                var x1 = clamp(Math.ceil(base.x + base.width + padX), x0 + 1, detectW);
                                var y1 = clamp(Math.ceil(base.y + base.height + padY), y0 + 1, detectH);
                                return {
                                    x: x0,
                                    y: y0,
                                    width: x1 - x0,
                                    height: y1 - y0,
                                    right: x1,
                                    bottom: y1,
                                    method: textUnionDetect ? 'ocr-bounds-no-aspect-fallback' : 'center-no-aspect-fallback-no-ocr-union',
                                    sourceTextUnion: textUnionDetect || null,
                                    aspectLocked: false
                                };
                            }
                            var fallbackRect = ocrExpandedFallbackRect();
                            detection.best = {
                                method: fallbackRect.method,
                                score: 0,
                                aspectError: null,
                                rect: fallbackRect,
                                quad: orderQuad([
                                    { x: fallbackRect.x, y: fallbackRect.y },
                                    { x: fallbackRect.right - 1, y: fallbackRect.y },
                                    { x: fallbackRect.right - 1, y: fallbackRect.bottom - 1 },
                                    { x: fallbackRect.x, y: fallbackRect.bottom - 1 }
                                ]),
                                fallback: true
                            };
                            step('cv-projection-fallback-to-ocr-bounds-no-aspect-rect', {
                                reason: 'no contour/projection found, but caller already supplied oriented/grown/precanonical work crop',
                                detectWidth: detectW,
                                detectHeight: detectH,
                                textUnion: textUnionDetect || null,
                                fallbackRect: fallbackRect
                            });
                        } else {
                            throw new Error('OpenCV Stage 1 failed: no card contour/projection found inside OCR-union crop');
                        }
                    }
                    var q = detection.best.quad;
                    var inv = 1 / Math.max(0.000001, detectScale);
                    var quadStored = orderQuad([
                        { x: q.tl.x * inv, y: q.tl.y * inv },
                        { x: q.tr.x * inv, y: q.tr.y * inv },
                        { x: q.br.x * inv, y: q.br.y * inv },
                        { x: q.bl.x * inv, y: q.bl.y * inv }
                    ]);
                    var nominalTargetAspect = Number(options.aspect || (2.5 / 3.5));
                    var targetAspect = nominalTargetAspect;
                    var aspectSource = 'nominal-card-aspect';
                    // When the quad is the OCR/dark-edge no-aspect fallback, do NOT
                    // immediately force it into Magic/card aspect.  That was applying
                    // different X/Y scale at the projection step and made the current
                    // good-but-fallback crop look horizontally squeezed.  In fallback
                    // mode this crop is a measured image-space rectangle; preserve its
                    // measured aspect now, then let later card-type/template logic decide
                    // whether it needs padding/canonicalization.  This also makes the
                    // side gaps easier to classify/fill because we are not stretching
                    // them differently in X and Y.
                    if (detection.best && detection.best.fallback === true && detection.best.rect && detection.best.rect.aspectLocked === false) {
                        var measuredAspect = Number(detection.best.rect.width) / Math.max(1, Number(detection.best.rect.height));
                        if (isFinite(measuredAspect) && measuredAspect > 0.25 && measuredAspect < 1.25) {
                            targetAspect = measuredAspect;
                            aspectSource = 'fallback-measured-ocr-dark-edge-rect';
                        }
                    }
                    var targetH = Math.max(420, Math.round(Number(options.outputHeight || options.maxHeight || 1400)));
                    var targetW = Math.max(260, Math.round(targetH * targetAspect));
                    step('stored-crop-reprojection-selected', { mode: 'stored-union-crop-project-stored-image', selected: { method: detection.best.method, rect: detection.best.rect, score: detection.best.score, aspectError: detection.best.aspectError }, detectScale: detectScale, storedRect: storedRect, quadDetect: q, quadStored: quadStored, nominalTargetAspect: nominalTargetAspect, targetAspect: targetAspect, aspectSource: aspectSource, targetWidth: targetW, targetHeight: targetH });
                    var out = warpStoredCrop(storedCanvas, quadStored, cvRef, targetW, targetH);
                    emitProgress('canonical-cropped', out, { selected: detection.best, storedRect: storedRect, stage: 'after-perspective-projection-before-ocr-rotation' });

                    // The OCR boxes are in the stored-crop coordinate system. After
                    // perspective warp they are NOT valid unless they are mapped through
                    // the same quad->rect transform used by cv.warpPerspective. The old
                    // rotation estimator was using storedBoxesHigh directly against the
                    // projected output canvas, which is why it effectively did nothing.
                    var projectedOCRBoxes = transformOCRBoxesByPerspective(storedBoxesHigh, quadStored, targetW, targetH);
                    step('projected-ocr-boxes', { inputBoxes: storedBoxesHigh.length, projectedBoxes: projectedOCRBoxes.length, targetWidth: targetW, targetHeight: targetH });
                    step('ocr-box-line-rotation-enter', { space: 'projected-output' });
                    var projectedOCRRotation = estimateResidualRotationFromOCRBoxes(projectedOCRBoxes, {
                        minOCRBoxRotationDegrees: options.minOCRBoxRotationDegrees || 0.10,
                        maxOCRBoxRotationDegrees: options.maxOCRBoxRotationDegrees || 5.0,
                        minOCRConsensusSupport: options.minOCRConsensusSupport || 0.18,
                        minOCRWordsPerLine: options.minOCRWordsPerLine || 3,
                        maxOCRSlopeLines: options.maxOCRSlopeLines || 5,
                        ocrLineJoinHeightFactor: options.ocrLineJoinHeightFactor || 0.72,
                        maxOCRLineSlopeSpread: options.maxOCRLineSlopeSpread || 3.25,
                        debugOCRBaselineLogging: options.debugOCRBaselineLogging === true,
                        debugOCRSlopeLogging: options.debugOCRSlopeLogging === true,
                        debugOCRLineLogging: options.debugOCRLineLogging === true
                    });
                    step('ocr-box-line-rotation-exit', { space: 'projected-output', result: projectedOCRRotation || null });
                    var preTrimOCRRotationApplied = false;
                    if (projectedOCRRotation && projectedOCRRotation.applied) {
                        step('apply-projected-ocr-rotation-enter', { degrees: projectedOCRRotation.degrees, reason: projectedOCRRotation.reason });
                        preTrimOCRRotationApplied = rotateCanvasInPlaceWithOpenCV(out, cvRef, projectedOCRRotation.degrees);
                        step('apply-projected-ocr-rotation-exit', { applied: preTrimOCRRotationApplied });
                    }
                    emitProgress('canonical-rotated', out, { selected: detection.best, storedRect: storedRect, projectedOCRRotation: projectedOCRRotation || null, preTrimOCRRotationApplied: preTrimOCRRotationApplied, stage: 'after-ocr-baseline-rotation' });

                    return emitProgress('projected-crop', out, { selected: detection.best, storedRect: storedRect, projectedOCRRotation: projectedOCRRotation || null, preTrimOCRRotationApplied: preTrimOCRRotationApplied }).then(function () {
                        step('post-mat-trim-enter');
                        var postMat = postPerspectiveMatAndTrim(out, options.postPerspectiveMatPixels || 4);
                        step('post-mat-trim-exit', { result: postMat || null });
                        return emitProgress('post-trim', out, { postPerspectiveMat: postMat || null }).then(function () {
                            step('connected-edge-trim-enter');
                            var connectedTrim = trimConnectedEdgeBackground(out, {
                                aspect: targetAspect,
                                tolerance: options.edgeBackgroundTolerance || 54,
                                minEdgeInnerDistance: options.minEdgeInnerDistance || 38,
                                // The caller-supplied OCR/grown precrop can legitimately leave
                                // large white scanner margins around the card. Do not let shallow
                                // fixed inner samples suppress the background flood trim.
                                allowLargeBackgroundMargins: useInputAsStoredCrop === true || !!(detection.best && detection.best.fallback),
                                forceBackgroundFloodTrim: useInputAsStoredCrop === true || !!(detection.best && detection.best.fallback),
                                minForegroundAreaFraction: options.minForegroundAreaFraction || 0.12,
                                maxAspectError: options.maxConnectedTrimAspectError || 0.34,
                                maxSingleTrimFraction: options.maxSingleTrimFraction || 0.62,
                                padFraction: options.connectedTrimPadFraction || 0.004
                            });
                            step('connected-edge-trim-exit', { result: connectedTrim || null });
                            step('right-angle-rotation-enter');
                            var cornerRotation = estimateResidualRotationFromRightAngleCorners(out, cvRef, { minResidualDegrees: options.minResidualDegrees || 0.22, maxResidualDegrees: options.maxResidualDegrees || 4.0 });
                            step('right-angle-rotation-exit', { result: cornerRotation || null });
                            var residualRotation = cornerRotation;
                            if (!residualRotation || !residualRotation.applied) {
                                step('interior-line-rotation-enter');
                                var lineRotation = estimateResidualRotationDegrees(out, cvRef, { minResidualDegrees: options.minResidualDegrees || 0.25, maxResidualDegrees: options.maxResidualDegrees || 4.0 });
                                step('interior-line-rotation-exit', { result: lineRotation || null });
                                residualRotation = lineRotation || residualRotation;
                                if (residualRotation && cornerRotation) residualRotation.cornerAttempt = cornerRotation;
                            }
                            // OCR-box rotation has already been estimated in the projected
                            // output coordinate system above. Do not reuse stored-crop OCR boxes
                            // here; that is a different coordinate space after perspective warp.
                            if (projectedOCRRotation && projectedOCRRotation.applied) {
                                if (residualRotation) projectedOCRRotation.postTrimAttempt = residualRotation;
                                residualRotation = Object.assign({}, projectedOCRRotation, { alreadyAppliedPreTrim: preTrimOCRRotationApplied });
                            }
                            var residualApplied = false;
                            if (residualRotation && residualRotation.applied) {
                                if (residualRotation.alreadyAppliedPreTrim === true) {
                                    residualApplied = true;
                                    step('apply-residual-rotation-skip', { reason: 'already-applied-pre-trim', degrees: residualRotation.degrees });
                                } else {
                                    step('apply-residual-rotation-enter', { degrees: residualRotation.degrees, reason: residualRotation.reason });
                                    residualApplied = rotateCanvasInPlaceWithOpenCV(out, cvRef, residualRotation.degrees);
                                    step('apply-residual-rotation-exit', { applied: residualApplied });
                                }
                            }
                            emitProgress('canonical-post-residual-rotation', out, { residualRotation: residualRotation || null, residualRotationApplied: residualApplied, stage: 'after-any-post-trim-residual-rotation-before-edge-fill' });
                            step('final-foreground-fill-canvas-enter');
                            var foregroundFill = finalExpandForegroundToCanvas(out, {
                                finalForegroundBgTolerance: options.finalForegroundBgTolerance || 62,
                                finalForegroundPadFraction: options.finalForegroundPadFraction == null ? 0.003 : options.finalForegroundPadFraction,
                                minFinalForegroundAreaFraction: options.minFinalForegroundAreaFraction || 0.35
                            });
                            step('final-foreground-fill-canvas-exit', { result: foregroundFill || null });
                            emitProgress('canonical-foreground-filled', out, { residualRotation: residualRotation || null, residualRotationApplied: residualApplied, foregroundFill: foregroundFill || null, stage: 'after-final-foreground-fill-before-edge-band' });
                            step('outer-edge-fill-enter');
                            var filled = alwaysFillOuterEdgeBand(out, options.edgeFillPixels || options.outerBorderPixels || 20, options);
                            step('outer-edge-fill-exit', { applied: filled });
                            emitProgress('canonical-filled', out, { residualRotation: residualRotation || null, residualRotationApplied: residualApplied, edgeFillApplied: filled, stage: 'after-edge-fill-before-final-blob' });
                            return emitProgress('final-filled', out, { residualRotation: residualRotation || null, residualRotationApplied: residualApplied, edgeFillApplied: filled }).then(function () {
                                return canvasBlob(out, options.quality == null ? 0.94 : options.quality).then(function (outBlob) {
                                    outBlob.__cinterforgeCrop = {
                                        algorithm: 'stored-union-crop-project-stored-image',
                                        usedOpenCV: true,
                                        usedContour: !!(detection.best && detection.best.quad && !detection.best.fallback && detection.best.method === 'opencv-contour-stored-crop'),
                                        usedOCRFallback: !!(detection.best && detection.best.fallback),
                                        contour: detection.best ? { score: detection.best.score, rect: detection.best.rect, area: detection.best.area, aspectError: detection.best.aspectError, method: detection.best.method || 'opencv-contour' } : null,
                                        fullTextUnion: fullUnion,
                                        storedCropRect: storedRect,
                                        detectionScale: detectScale,
                                        detectionWidth: detectW,
                                        detectionHeight: detectH,
                                        detectionTextUnion: textUnionDetect,
                                        quadStored: quadStored,
                                        outputWidth: targetW,
                                        outputHeight: targetH,
                                        residualRotation: residualRotation || null,
                                        residualRotationApplied: residualApplied,
                                        postPerspectiveMat: postMat || null,
                                        connectedEdgeTrim: connectedTrim || null,
                                        edgeFillApplied: filled,
                                        finalForegroundFill: foregroundFill || null,
                                        elapsedMs: Math.round(nowMs() - t0)
                                    };
                                    if (loggingEnabled) { try { console.log('[Identifire.OpenCVStage1] canonical card', outBlob.__cinterforgeCrop); } catch (_) { } }
                                    return outBlob;
                                });
                            });
                        });
                    });
                });
            });
        }

    };

    Normalizer.moduleVersion = MODULE_VERSION;
    Normalizer.requiredStage1 = true;
    if (stage1LogEnabled({})) { try { console.log('[Identifire.OpenCVStage1] normalizer-script-registered', { version: MODULE_VERSION }); } catch (_) { } }
    global.CinterForgeOpenCVCardNormalizer = Normalizer;
})(typeof window !== 'undefined' ? window : globalThis);
