// Serves the static site from public/. Workers static assets answer a Range request
// with the whole file (200), but Safari and iOS only play MP4s from 206 partial
// responses, so video requests with a Range header are cut to the asked bytes here.
import SIZES from "./sizes.json";

const VIDEO = /\.(mp4|m4v|webm|mov)$/i;

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start, end;
  if (m[1] === "") { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  return start <= end && start < size ? { start, end } : "unsatisfiable";
}

function slice(body, start, end) {
  let pos = 0;
  const ts = new TransformStream({
    transform(chunk, ctl) {
      const from = pos, to = pos + chunk.byteLength; pos = to;
      if (to <= start || from > end) { if (from > end) ctl.terminate(); return; }
      ctl.enqueue(chunk.subarray(Math.max(0, start - from), Math.min(chunk.byteLength, end + 1 - from)));
      if (to > end) ctl.terminate();
    },
  });
  body.pipeTo(ts.writable).catch(() => {});
  // A fixed-length stream makes the runtime send Content-Length instead of chunked encoding.
  const fixed = new FixedLengthStream(end - start + 1);
  ts.readable.pipeTo(fixed.writable).catch(() => {});
  return fixed.readable;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    if (!VIDEO.test(path) || !(path in SIZES)) return env.ASSETS.fetch(request);
    const size = SIZES[path];
    const headers = new Headers(request.headers); headers.delete("Range");
    const res = await env.ASSETS.fetch(new Request(url, { method: "GET", headers }));
    if (res.status !== 200 || !res.body) return res;
    const out = new Headers(res.headers);
    out.set("Accept-Ranges", "bytes"); out.delete("Content-Encoding");
    const header = request.headers.get("Range");
    const r = header ? parseRange(header, size) : null;
    if (r === "unsatisfiable") {
      res.body.cancel();
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    if (!r) {
      out.set("Content-Length", String(size));
      return new Response(request.method === "HEAD" ? null : res.body, { status: 200, headers: out });
    }
    out.set("Content-Range", `bytes ${r.start}-${r.end}/${size}`);
    out.set("Content-Length", String(r.end - r.start + 1));
    if (request.method === "HEAD") { res.body.cancel(); return new Response(null, { status: 206, headers: out }); }
    return new Response(slice(res.body, r.start, r.end), { status: 206, headers: out });
  },
};
