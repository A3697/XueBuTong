/* OCS 5.6.8 font-decrypt bitmap algorithm, Copyright enncy, MIT.
 * Adapted from https://github.com/ocsjs/ocsjs/tree/5.6.8/packages/scripts/src/utils/font-decrypt
 * See LICENSES/OCS-MIT.txt. No external requests or page content run here.
 */
(() => {
'use strict';
  function unpackBits(packed, offset, count2, dims) {
    const bytesPerGlyph = dims / 8;
    const out = new Uint8Array(count2 * dims);
    for (let i = 0; i < count2; i++) {
      const pBase = offset + i * bytesPerGlyph;
      const oBase = i * dims;
      for (let b = 0; b < bytesPerGlyph; b++) {
        const byte = packed[pBase + b];
        for (let k = 0; k < 8; k++) {
          out[oBase + b * 8 + k] = byte >> 7 - k & 1;
        }
      }
    }
    return out;
  }
  function parseRefTable(buf) {
    const dv = new DataView(buf);
    const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
    if (magic !== "FRB2") {
      throw new Error("[font-decrypt] 无效的特征表格式: " + magic);
    }
    const count2 = dv.getUint32(4, true);
    const threshold = dv.getUint32(8, true);
    const gc = dv.getUint32(12, true);
    const gf = dv.getUint32(16, true);
    const cps = new Uint32Array(count2);
    let off = 20;
    for (let i = 0; i < count2; i++, off += 4) {
      cps[i] = dv.getUint32(off, true);
    }
    const packed = new Uint8Array(buf);
    const coarse = unpackBits(packed, off, count2, gc * gc);
    off += count2 * gc * gc / 8;
    const fine = unpackBits(packed, off, count2, gf * gf);
    return { count: count2, cps, coarse, fine, gc, gf, threshold };
  }

  const RENDER = 360;
  const SQ = 480;
  const BASELINE = 384;
  const SHORTLIST = 40;
  const INK_THRESHOLD = 40;
  let renderCanvas;
  function getRenderCanvas() {
    if (!renderCanvas) {
      const cv = document.createElement("canvas");
      cv.width = SQ;
      cv.height = SQ;
      renderCanvas = { cv, ctx: cv.getContext("2d", { willReadFrequently: true }) };
    }
    return renderCanvas;
  }
  function renderGlyph(fontFamily, ch, table) {
    const { ctx } = getRenderCanvas();
    ctx.clearRect(0, 0, SQ, SQ);
    ctx.fillStyle = "#fff";
    ctx.font = `${RENDER}px "${fontFamily}"`;
    ctx.textBaseline = "alphabetic";
    const advance = ctx.measureText(ch).width;
    ctx.fillText(ch, (SQ - advance) / 2, BASELINE);
    const px = ctx.getImageData(0, 0, SQ, SQ).data;
    let hasInk = false;
    for (let i = 3; i < px.length; i += 4) {
      if (px[i] > INK_THRESHOLD) {
        hasInk = true;
        break;
      }
    }
    if (!hasInk) {
      return null;
    }
    const W = SQ + 1;
    const ii = new Uint32Array(W * W);
    for (let y = 0; y < SQ; y++) {
      let rowSum = 0;
      const srcRow = y * SQ * 4;
      const dstRow = (y + 1) * W;
      const upRow = y * W;
      for (let x = 0; x < SQ; x++) {
        rowSum += px[srcRow + x * 4 + 3];
        ii[dstRow + x + 1] = ii[upRow + x + 1] + rowSum;
      }
    }
    const box = (n) => {
      const b = SQ / n;
      const area = b * b;
      const out = new Uint8Array(n * n);
      for (let gy = 0; gy < n; gy++) {
        for (let gx = 0; gx < n; gx++) {
          const y0 = gy * b;
          const x0 = gx * b;
          const sum = ii[(y0 + b) * W + x0 + b] - ii[y0 * W + x0 + b] - ii[(y0 + b) * W + x0] + ii[y0 * W + x0];
          out[gy * n + gx] = sum / area > table.threshold ? 1 : 0;
        }
      }
      return out;
    };
    return { coarse: box(table.gc), fine: box(table.gf) };
  }
  function bitDistance(tableArr, idx, dims, q) {
    let s = 0;
    const base = idx * dims;
    for (let i = 0; i < dims; i++) {
      if (tableArr[base + i] !== q[i]) {
        s++;
      }
    }
    return s;
  }
  function crackChar(table, feat) {
    const { count: count2, cps, coarse, fine, gc, gf } = table;
    const dists = new Float64Array(count2);
    for (let i = 0; i < count2; i++) {
      dists[i] = bitDistance(coarse, i, gc * gc, feat.coarse);
    }
    const sorted = Float64Array.from(dists);
    sorted.sort();
    const threshold = sorted[Math.min(SHORTLIST, count2) - 1];
    const idx = [];
    for (let i = 0; i < count2; i++) {
      if (dists[i] <= threshold) {
        idx.push(i);
      }
    }
    let bestI = -1;
    let best = Infinity;
    let second = Infinity;
    for (let k = 0; k < idx.length; k++) {
      const i = idx[k];
      const d = bitDistance(fine, i, gf * gf, feat.fine);
      if (d < best) {
        second = best;
        best = d;
        bestI = i;
      } else if (d < second) {
        second = d;
      }
    }
    return {
      ch: String.fromCodePoint(cps[bestI]),
      best,
      second,
      margin: second > 0 ? 1 - best / second : 1
    };
  }
  function fontCoverage(bytes) {
    const d = new DataView(bytes), size = d.byteLength;
    if (size < 12) throw Error('font_invalid');
    const signature = d.getUint32(0);
    if (signature !== 0x00010000 && signature !== 0x4f54544f) throw Error('font_format_unsupported');
    const n = d.getUint16(4);
    if (n > 200 || 12 + n * 16 > size) throw Error('font_directory_invalid');
    let cmap = -1, length = 0;
    for (let i = 0; i < n; i++) {
      const p = 12 + i * 16;
      if (d.getUint32(p) === 0x636d6170) { cmap = d.getUint32(p + 8); length = d.getUint32(p + 12); }
    }
    if (cmap < 0 || length < 4 || cmap + length > size) throw Error('font_cmap_missing');
    const tables = d.getUint16(cmap + 2), choices = [];
    if (4 + tables * 8 > length) throw Error('font_cmap_invalid');
    for (let i = 0; i < tables; i++) {
      const p = cmap + 4 + i * 8, platform = d.getUint16(p), encoding = d.getUint16(p + 2);
      if (platform !== 0 && !(platform === 3 && [1,10].includes(encoding))) continue;
      const offset = cmap + d.getUint32(p + 4);
      if (offset < cmap || offset + 4 > cmap + length) throw Error('font_cmap_invalid');
      const format = d.getUint16(offset), len = format === 12 ? d.getUint32(offset + 4) : d.getUint16(offset + 2);
      if (offset + len > cmap + length || len < 4) throw Error('font_cmap_invalid');
      if ([4,12].includes(format)) choices.push({offset, format, len});
    }
    if (!choices.length) throw Error('font_cmap_unsupported');
    choices.sort((a,b)=>b.format-a.format);
    return code => {
      for (const {offset:p,format,len} of choices) {
        if (format === 12) {
          if (len < 16) throw Error('font_cmap_invalid');
          const count = d.getUint32(p+12);
          if (16+count*12 > len) throw Error('font_cmap_invalid');
          for (let i=0;i<count;i++) { const g=p+16+i*12,start=d.getUint32(g),end=d.getUint32(g+4); if(code>=start&&code<=end)return d.getUint32(g+8)+code-start!==0; }
        } else if (code <= 65535) {
          if (len < 16) throw Error('font_cmap_invalid');
          const count=d.getUint16(p+6)/2;
          if(!Number.isInteger(count)||16+count*8>len)throw Error('font_cmap_invalid');
          for(let i=0;i<count;i++) {
            const end=d.getUint16(p+14+i*2),start=d.getUint16(p+16+count*2+i*2);
            if(code<start||code>end)continue;
            const delta=d.getInt16(p+16+count*4+i*2),ro=p+16+count*6+i*2,range=d.getUint16(ro);
            if(!range)return ((code+delta)&65535)!==0;
            const pos=ro+range+2*(code-start); if(pos+2>p+len)throw Error('font_cmap_invalid');
            const glyph=d.getUint16(pos);return glyph!==0&&((glyph+delta)&65535)!==0;
          }
        }
      }
      return false;
    };
  }
  globalThis.xbtDecodeFont = async ({fontBase64, chars, referenceBase64}) => {
    const bytes = value => Uint8Array.from(atob(value), c => c.charCodeAt(0)).buffer;
    const buffer = bytes(fontBase64), covered = fontCoverage(buffer), table = parseRefTable(bytes(referenceBase64));
    const family = 'xbt-local-question-font', face = new FontFace(family, buffer);
    await face.load(); document.fonts.add(face);
    try {
      const map = Object.create(null), details = [];
      for (const ch of [...new Set(chars)]) {
        if (!ch.trim() || !covered(ch.codePointAt(0))) { map[ch] = ch; continue; }
        const feat = renderGlyph(family, ch, table);
        if (!feat) throw Error('font_glyph_empty');
        const r = crackChar(table, feat);
        // Upstream warns below .3. Automatic API submission must stop instead
        // of treating a low-confidence substitution as a verified question.
        if (r.second === 0 || !Number.isFinite(r.margin) || r.margin < 0.3) throw Error('font_confidence_low');
        map[ch] = r.ch; details.push({from:ch,to:r.ch,margin:r.margin});
        if (details.length % 10 === 0) await new Promise(resolve => setTimeout(resolve,0));
      }
      return {verified:true,map,decodedCount:details.length};
    } finally { document.fonts.delete(face); }
  };
})();

