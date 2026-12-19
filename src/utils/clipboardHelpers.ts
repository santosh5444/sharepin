/**
 * Clipboard & Text Snippet Utilities
 * Converts pasted images, files, or text snippets into standard File objects.
 */

function formatTimestampSuffix(): string {
  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function getExtensionFromMime(mimeType: string): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
    'text/plain': 'txt',
    'text/html': 'html',
    'application/json': 'json',
  };
  return map[mimeType] || mimeType.split('/')[1]?.split(';')[0] || 'bin';
}

export function createTextSnippetFile(text: string, customName?: string): File {
  const trimmed = text;
  const stamp = formatTimestampSuffix();
  let ext = 'txt';
  if (trimmed.trim().startsWith('{') || trimmed.trim().startsWith('[')) {
    try {
      JSON.parse(trimmed);
      ext = 'json';
    } catch {}
  }
  const filename = customName || `clipboard_${stamp}.${ext}`;
  return new File([trimmed], filename, {
    type: ext === 'json' ? 'application/json' : 'text/plain',
    lastModified: Date.now(),
  });
}

export function extractFilesFromClipboardData(data: DataTransfer | null): {
  files: File[];
  text: string | null;
} {
  if (!data) return { files: [], text: null };

  const files: File[] = [];
  const stamp = formatTimestampSuffix();

  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i]!;
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) {
          // Ensure pasted screenshots get a clean unique name instead of generic "image.png"
          if (!file.name || file.name === 'image.png') {
            const ext = getExtensionFromMime(file.type || 'image/png');
            const renamed = new File([file], `pasted_image_${stamp}_${i + 1}.${ext}`, {
              type: file.type || 'image/png',
              lastModified: Date.now(),
            });
            files.push(renamed);
          } else {
            files.push(file);
          }
        }
      }
    }
  } else if (data.files && data.files.length > 0) {
    files.push(...Array.from(data.files));
  }

  const text = files.length === 0 ? data.getData('text/plain') || null : null;
  return { files, text };
}

export async function readClipboardAsFiles(): Promise<File[]> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    return [];
  }

  const collected: File[] = [];
  const stamp = formatTimestampSuffix();

  if (typeof navigator.clipboard.read === 'function') {
    try {
      const items = await navigator.clipboard.read();
      let idx = 0;
      for (const item of items) {
        idx++;
        const imageType = item.types.find((t) => t.startsWith('image/'));
        if (imageType) {
          const blob = await item.getType(imageType);
          const ext = getExtensionFromMime(imageType);
          collected.push(
            new File([blob], `pasted_image_${stamp}_${idx}.${ext}`, {
              type: imageType,
              lastModified: Date.now(),
            })
          );
          continue;
        }

        if (item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain');
          const text = await blob.text();
          if (text.trim()) {
            collected.push(createTextSnippetFile(text));
          }
        }
      }
      if (collected.length > 0) return collected;
    } catch {
      // Fallback to readText below if permission/API rejects
    }
  }

  if (typeof navigator.clipboard.readText === 'function') {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        collected.push(createTextSnippetFile(text));
      }
    } catch {}
  }

  return collected;
}
