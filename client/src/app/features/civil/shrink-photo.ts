/** Under the server's 700 KB limit, which keeps the upload under nginx's default 1 MB body size. */
const MAX_BYTES = 700 * 1024;
const ATTEMPTS: [edge: number, quality: number][] = [[1600, 0.82], [1280, 0.75], [1024, 0.7]];

/** Re-encodes a picture as a JPEG small enough to upload, and returns it in base64 without the data: prefix. */
export async function shrinkPhoto(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    for (const [edge, quality] of ATTEMPTS) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d')!;
      // JPEG has no transparency: transparent PNG areas would otherwise turn black.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= MAX_BYTES) return base64(blob);
    }
  } finally { bitmap.close(); }
  throw new Error('Photo trop lourde, même réduite.');
}

function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
