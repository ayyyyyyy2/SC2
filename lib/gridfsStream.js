// Streams a byte range of a GridFS file to an HTTP response in small batches.
//
// GridFSBucket.openDownloadStream reads chunks through a cursor with the default batch
// size, so the first batch is ~16 MB. With a remote database (Atlas) that batch takes
// seconds to arrive, and nothing reaches the player meanwhile: audio started late and
// stalled a few seconds in, every time the browser issued a new range request.
// Fetching a few chunks per round trip keeps bytes flowing from the first moment.

const CHUNKS_PER_BATCH = 4; // 4 × 255 KB ≈ 1 MB per round trip

/**
 * @param {import("mongodb").Collection} chunks  e.g. db.collection("audio.chunks")
 * @param {{ _id: any, chunkSize: number, length: number }} file  the files document
 * @param {number} start  first byte (inclusive)
 * @param {number} end  last byte (exclusive)
 * @param {import("http").ServerResponse} res  headers already written
 */
export async function pipeGridFsRange(chunks, file, start, end, res) {
  const size = file.chunkSize;
  end = Math.min(end, file.length);
  if (!(end > start)) {
    res.end();
    return;
  }
  const first = Math.floor(start / size);
  const last = Math.floor((end - 1) / size);
  const cursor = chunks
    .find({ files_id: file._id, n: { $gte: first, $lte: last } })
    .sort({ n: 1 })
    .batchSize(CHUNKS_PER_BATCH);
  let closed = false;
  const onClose = () => {
    closed = true;
    void cursor.close().catch(() => {});
  };
  res.once("close", onClose);
  try {
    let expected = first;
    for await (const doc of cursor) {
      if (closed) return;
      if (doc.n !== expected) throw new Error(`GridFS chunk ${expected} missing`);
      expected += 1;
      const buf = Buffer.from(doc.data.buffer ?? doc.data);
      const chunkStart = doc.n * size;
      const from = Math.max(0, start - chunkStart);
      const to = Math.min(buf.length, end - chunkStart);
      if (to <= from) continue;
      if (!res.write(buf.subarray(from, to))) {
        await new Promise((resolve) => {
          const done = () => {
            res.off("drain", done);
            res.off("close", done);
            resolve();
          };
          res.on("drain", done);
          res.on("close", done);
        });
      }
    }
    if (!closed) res.end();
  } catch (e) {
    if (!closed) res.destroy(e);
  } finally {
    res.off("close", onClose);
    await cursor.close().catch(() => {});
  }
}
