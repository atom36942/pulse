// download.js: the CSV download of the Export dialog; loaded before js/app.js
// AtomDownload.csv({ url, token, filename, large, onProgress, signal }) fetches a streamed CSV (Atom's func_*_export) and saves it:
// - large (more than 100,000 rows) on browsers with a Save dialog (Chrome, Edge): the Save dialog opens first, then the file goes straight to disk as it arrives, no copy in memory
// - otherwise the file is read in chunks and saved when complete (a big download sits on disk, not in RAM, in today's browsers)
// - onProgress(bytes) runs as data arrives (the size of the file so far); AtomDownload.size(bytes) says it as "820 KB" or "12.3 MB"
// - a refused request throws an Error with the server's message and .status; returns false when the user closes the Save dialog
(() => {
  async function saveTarget(filename) {
    try {
      return await window.showSaveFilePicker({ suggestedName: filename, types: [{ description: "CSV file", accept: { "text/csv": [".csv"] } }] });
    } catch (error) {
      if (error.name === "AbortError") return false;
      return null; // no dialog allowed here: fall back to the normal save
    }
  }
  async function csv({ url, token, filename, large = false, onProgress = () => {}, signal }) {
    const target = large && window.showSaveFilePicker ? await saveTarget(filename) : null;
    if (target === false) return false;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
    if (!response.ok) {
      let data = {};
      try {
        data = await response.json();
      } catch {}
      throw Object.assign(new Error(typeof data.message === "string" ? data.message : `Export failed (${response.status}).`), { status: response.status });
    }
    const reader = response.body.getReader();
    let bytes = 0;
    if (target) {
      const file = await target.createWritable();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          await file.write(value);
          onProgress((bytes += value.length));
        }
        await file.close();
      } catch (error) {
        await file.abort().catch(() => {});
        throw error;
      }
      return true;
    }
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      onProgress((bytes += value.length));
    }
    const href = URL.createObjectURL(new Blob(chunks, { type: "text/csv" })),
      link = document.createElement("a");
    link.href = href;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60000);
    return true;
  }
  function size(bytes) {
    return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  window.AtomDownload = { csv, size };
})();
