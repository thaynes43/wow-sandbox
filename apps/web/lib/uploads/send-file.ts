// Sending a file from a section's upload page to its endpoint (routes.ts). For
// the browser.

/** The game's text shrinks about eight times, which keeps large scans under the 100 MB a request may have. */
export async function pack(file: File): Promise<Blob> {
  if (typeof CompressionStream === "undefined") return file;
  return new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
}

/** XMLHttpRequest, because fetch does not report upload progress. */
export function send(url: string, body: Blob, onProgress: (percent: number) => void): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", url);
    request.setRequestHeader("content-type", "application/octet-stream");
    request.responseType = "json";
    request.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    request.onload = () => (request.response ? resolve(request.response) : reject(new Error("no answer")));
    request.onerror = () => reject(new Error("network"));
    request.send(body);
  });
}
