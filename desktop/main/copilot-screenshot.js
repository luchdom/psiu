import { screenAccessStatus } from "./capture-permissions.js";

const THUMBNAIL_SIZE = Object.freeze({ width: 1280, height: 800 });
const MAX_JPEG_BYTES = 384 * 1024;
const JPEG_DATA_URL = "data:image/jpeg;base64,";
const MAX_BASE64_CHARS = Math.ceil(MAX_JPEG_BYTES / 3) * 4;

export class CopilotScreenshotError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CopilotScreenshotError";
    this.code = code;
  }
}

export async function captureOverlayScreenshot({
  desktopCapturer, screen, window, platform, systemPreferences
}) {
  try {
    assertScreenAccess(platform, systemPreferences);
    const displayId = screen.getDisplayMatching(window.getBounds()).id;
    if (!Number.isSafeInteger(displayId) || displayId === -1 || displayId === -10) {
      throw unavailableScreenshot();
    }

    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: THUMBNAIL_SIZE
    });
    assertScreenAccess(platform, systemPreferences);
    if (screen.getDisplayMatching(window.getBounds()).id !== displayId) throw unavailableScreenshot();
    const matches = sources.filter(({ display_id }) => display_id === String(displayId));
    if (matches.length !== 1 || matches[0].thumbnail.isEmpty()) throw unavailableScreenshot();

    const thumbnail = matches[0].thumbnail;
    const { width, height } = thumbnail.getSize();
    if (width <= 0 || height <= 0) throw unavailableScreenshot();
    const scale = Math.min(THUMBNAIL_SIZE.width / width, THUMBNAIL_SIZE.height / height);
    const image = scale < 1 ? thumbnail.resize({
      width: Math.max(1, Math.floor(width * scale)),
      height: Math.max(1, Math.floor(height * scale))
    }) : thumbnail;
    let jpeg = image.toJPEG(80);
    if (jpeg.length > MAX_JPEG_BYTES) jpeg = image.toJPEG(60);
    if (!isBoundedJpeg(jpeg)) throw unavailableScreenshot();

    return Object.freeze({ dataUrl: JPEG_DATA_URL + jpeg.toString("base64"), displayId });
  } catch (error) {
    if (error instanceof CopilotScreenshotError) throw error;
    throw unavailableScreenshot();
  }
}

// Only inline JPEG bytes can reach the wire. Reject URLs, file paths, and
// oversized payloads without fetching anything or decoding a full image.
export function normalizeCopilotScreenshot(value) {
  if (value === undefined) return undefined;
  if (typeof value === "string"
    && value.startsWith(JPEG_DATA_URL)
    && value.length <= JPEG_DATA_URL.length + MAX_BASE64_CHARS) {
    const encoded = value.slice(JPEG_DATA_URL.length);
    const jpeg = Buffer.from(encoded, "base64");
    if (isBoundedJpeg(jpeg) && jpeg.toString("base64") === encoded) return value;
  }
  throw new CopilotScreenshotError("screenshot_invalid", "The screenshot is not a supported attachment.");
}

function assertScreenAccess(platform, systemPreferences) {
  if (platform === "darwin" && screenAccessStatus(platform, systemPreferences) !== "granted") {
    throw new CopilotScreenshotError(
      "screenshot_permission_denied",
      "Screen access changed. Review Meeting setup before your next meeting."
    );
  }
}

function isBoundedJpeg(jpeg) {
  if (!Buffer.isBuffer(jpeg) || jpeg.length < 13 || jpeg.length > MAX_JPEG_BYTES
    || jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) {
    return false;
  }
  // JPEG Start of Frame carries the encoded width and height.
  for (let offset = 2; offset + 4 <= jpeg.length;) {
    if (jpeg[offset] !== 0xff) return false;
    while (jpeg[offset + 1] === 0xff) offset += 1;
    if (offset + 4 > jpeg.length) return false;
    const marker = jpeg[offset + 1];
    if (marker === 0xda || marker === 0xd9) return false;
    const length = jpeg.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > jpeg.length) return false;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (length < 8) return false;
      const height = jpeg.readUInt16BE(offset + 5);
      const width = jpeg.readUInt16BE(offset + 7);
      return width > 0 && width <= THUMBNAIL_SIZE.width && height > 0 && height <= THUMBNAIL_SIZE.height;
    }
    offset += 2 + length;
  }
  return false;
}

function unavailableScreenshot() {
  return new CopilotScreenshotError(
    "screenshot_unavailable",
    "Could not capture the display showing psiu. Check screen access and try again."
  );
}
