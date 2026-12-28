import { open } from "node:fs/promises";
import * as path from "node:path";

const IMAGES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif"]);
const BINARY = new Set([
  ".psd", ".psb", ".tga", ".tif", ".tiff", ".exr", ".hdr", ".dds", ".fbx", ".blend", ".blend1", ".glb", ".max", ".ma", ".mb",
  ".wav", ".mp3", ".ogg", ".aif", ".aiff", ".flac", ".mp4", ".mov", ".webm", ".avi", ".ttf", ".otf", ".dll", ".so", ".dylib",
  ".exe", ".a", ".aar", ".jar", ".zip", ".7z", ".rar", ".unitypackage", ".bundle", ".pdf", ".spp", ".sbsar",
]);

export type FileType = "text" | "image" | "binary";

export async function fileType(file: string): Promise<FileType> {
  const extension = path.extname(file).toLowerCase();
  if (IMAGES.has(extension)) return "image";
  if (BINARY.has(extension)) return "binary";
  try {
    const handle = await open(file);
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(8192), 0, 8192, 0);
      const utf16 = bytesRead >= 2 && (buffer.readUInt16LE(0) === 0xfeff || buffer.readUInt16LE(0) === 0xfffe);
      return !utf16 && buffer.subarray(0, bytesRead).includes(0) ? "binary" : "text";
    } finally {
      await handle.close();
    }
  } catch {
    return "text"; // Deleted files can't be checked, only guessed from the extension
  }
}
