import { describe, expect, it } from 'vitest';
import { formatDriveLink, requestNativeGoogleToken } from '../src/view/gdrive';

describe('Google Drive link formatting', () => {
  it('formats standard filenames and escapes brackets/parentheses safely', () => {
    expect(formatDriveLink('Roadmap_Q3.pdf', 'https://drive.google.com/file/d/abc/view')).toBe(
      '[Roadmap_Q3.pdf](https://drive.google.com/file/d/abc/view)',
    );
    expect(formatDriveLink('Spec [v2].pdf', 'https://drive.google.com/file/d/a(1)/view')).toBe(
      '[Spec _v2_.pdf](https://drive.google.com/file/d/a%281%29/view)',
    );
  });

  it('uses native iOS Google Auth handler when present and returns null otherwise', async () => {
    expect(requestNativeGoogleToken('scope', false)).toBeNull();

    const prevWindow = (globalThis as { window?: unknown }).window;
    const fakeWindow: {
      webkit?: { messageHandlers?: { listikGoogleAuth?: { postMessage: (body: string) => void } } };
      __listikGoogleAuthResolve?: (resp: { requestId: string; token?: string; expiresIn?: number; error?: string }) => void;
    } = {
      webkit: {
        messageHandlers: {
          listikGoogleAuth: {
            postMessage(body: string) {
              const req = JSON.parse(body) as { requestId: string; scope: string; silent: boolean };
              expect(req.scope).toBe('https://www.googleapis.com/auth/drive.file');
              expect(req.silent).toBe(true);
              fakeWindow.__listikGoogleAuthResolve?.({
                requestId: req.requestId,
                token: 'ya29.test-token',
                expiresIn: 3600,
              });
            },
          },
        },
      },
    };
    (globalThis as { window?: unknown }).window = fakeWindow;
    try {
      const result = await requestNativeGoogleToken('https://www.googleapis.com/auth/drive.file', true);
      expect(result).toEqual({ token: 'ya29.test-token', expiresIn: 3600 });
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
});
