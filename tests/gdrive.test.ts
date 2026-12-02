import { describe, expect, it } from 'vitest';
import { formatDriveLink } from '../src/view/gdrive';

describe('Google Drive link formatting', () => {
  it('formats standard filenames and escapes brackets/parentheses safely', () => {
    expect(formatDriveLink('Roadmap_Q3.pdf', 'https://drive.google.com/file/d/abc/view')).toBe(
      '[Roadmap_Q3.pdf](https://drive.google.com/file/d/abc/view)',
    );
    expect(formatDriveLink('Spec [v2].pdf', 'https://drive.google.com/file/d/a(1)/view')).toBe(
      '[Spec _v2_.pdf](https://drive.google.com/file/d/a%281%29/view)',
    );
  });
});
