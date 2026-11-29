import { api, auth } from "../api";

const CHUNK = 8 * 1024 * 1024;

async function post(offset, name, blob) {
  const r = await fetch(`/api/admin/import/backup/upload?offset=${offset}&name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { Authorization: "Bearer " + auth.token, "Content-Type": "application/octet-stream" },
    body: blob,
  });
  const d = await r.json().catch(() => ({}));
  if (r.ok) return d.size;
  const e = new Error(d.error || `Upload failed (${r.status})`);
  e.status = r.status;
  throw e;
}

// network errors are retried; a lost answer is detected by the size the panel already has
async function sendChunk(offset, name, blob) {
  for (let i = 0; ; i++) {
    try { return await post(offset, name, blob); }
    catch (e) {
      if (e.status === 409) {
        const s = await api("/admin/import/backup");
        if (s.size === offset + blob.size) return s.size;
        throw new Error("The upload was interrupted, send the file again");
      }
      if (e.status || i >= 4) throw e;
      await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
    }
  }
}

// a .sql file is compressed in the browser before it is sent (about 10 times smaller)
export async function uploadBackup(file, onProgress) {
  let read = 0;
  let stream = file.stream().pipeThrough(new TransformStream({
    transform(c, ctl) { read += c.byteLength; onProgress(Math.min(99, Math.floor((read / file.size) * 100))); ctl.enqueue(c); },
  }));
  if (!/\.gz$/i.test(file.name) && "CompressionStream" in window) stream = stream.pipeThrough(new CompressionStream("gzip"));
  const reader = stream.getReader();
  let parts = [], len = 0, offset = 0;
  const flush = async () => { offset = await sendChunk(offset, file.name, new Blob(parts)); parts = []; len = 0; };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    len += value.byteLength;
    if (len >= CHUNK) await flush();
  }
  if (len || offset === 0) await flush();
  onProgress(100);
}
