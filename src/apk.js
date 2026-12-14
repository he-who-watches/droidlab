// Reads the ZIP directory and binary AndroidManifest.xml. It never executes APK content.
export async function inspect(file) {
  const view = async (a, b) => new DataView(await file.slice(a, b).arrayBuffer());
  const text = new TextDecoder();
  const tail = await view(Math.max(0, file.size - 65557), file.size);
  let e = tail.byteLength - 22;
  while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw Error('Not a valid APK (no ZIP directory).');
  const start = tail.getUint32(e + 16, true);
  const dir = await view(start, start + tail.getUint32(e + 12, true));
  const entries = new Map();
  for (let p = 0; p + 46 <= dir.byteLength;) {
    const n = dir.getUint16(p + 28, true);
    const name = text.decode(new Uint8Array(dir.buffer, p + 46, n));
    entries.set(name, { method: dir.getUint16(p + 10, true), size: dir.getUint32(p + 20, true), at: dir.getUint32(p + 42, true) });
    p += 46 + n + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  const m = entries.get('AndroidManifest.xml');
  if (!m || m.size > 4e6) throw Error('Missing or oversized AndroidManifest.xml.');
  const h = await view(m.at, m.at + 30);
  const from = m.at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  let blob = file.slice(from, from + m.size);
  if (m.method === 8) blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  const info = manifest(new DataView(await blob.arrayBuffer()));
  if (!info.package) throw Error('Could not read the package name.');
  const abis = [...new Set([...entries.keys()].map(k => k.match(/^lib\/([^/]+)\//)?.[1]).filter(Boolean))];
  const dex = entries.has('classes.dex');
  const status = !dex ? 'Unsupported: no classes.dex (may be a split APK)'
    : abis.length && !abis.includes('arm64-v8a') ? 'Unsupported: no arm64-v8a libraries'
    : 'Parsed, not yet run';
  return { ...info, abis, status };
}
function manifest(d) {
  const u32 = p => d.getUint32(p, true), u16 = p => d.getUint16(p, true);
  const strings = [], out = {};
  for (let p = 8; p + 8 <= d.byteLength;) {
    const type = u16(p), size = u32(p + 4);
    if (size < 8) break;
    if (type === 1) {
      const utf8 = u32(p + 16) & 256, base = p + u32(p + 20);
      for (let i = 0; i < u32(p + 8); i++) {
        let s = base + u32(p + 28 + i * 4), len;
        if (utf8) {
          s += d.getUint8(s) & 128 ? 2 : 1;
          len = d.getUint8(s++);
          if (len & 128) len = ((len & 127) << 8) | d.getUint8(s++);
        } else {
          len = u16(s); s += 2;
          if (len & 32768) { len = ((len & 32767) << 16) | u16(s); s += 2; }
          len *= 2;
        }
        strings.push(new TextDecoder(utf8 ? 'utf-8' : 'utf-16le').decode(new Uint8Array(d.buffer, s, len)));
      }
    } else if (type === 0x102) {
      const tag = strings[u32(p + 20)];
      for (let i = 0, a = p + 16 + u16(p + 24); i < u16(p + 28); i++, a += u16(p + 26)) {
        const key = strings[u32(a + 4)], raw = u32(a + 8);
        const val = raw !== 0xffffffff ? strings[raw] : d.getUint8(a + 15) === 1 ? undefined : u32(a + 16);
        if (tag === 'manifest' && ['package', 'versionName', 'versionCode'].includes(key)) out[key] = val;
        if (tag === 'uses-sdk' && key === 'minSdkVersion') out.minSdk = val;
        if (tag === 'application' && key === 'label') out.label = val;
      }
    }
    p += size;
  }
  return out;
}
