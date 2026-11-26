import { describe, expect, it } from 'vitest';
import { extOf, hlLangFor, isExtractedSource, isMarkdown, isMermaid } from './fileType';

describe('extOf', () => {
  it('returns empty for missing names', () => {
    expect(extOf(undefined)).toBe('');
    expect(extOf('')).toBe('');
  });

  it('lowercases and extracts the extension with dot', () => {
    expect(extOf('README.MD')).toBe('.md');
    expect(extOf('a/b/c.PY')).toBe('.py');
  });

  it('returns empty for extensionless names', () => {
    expect(extOf('dockerfile')).toBe('');
    expect(extOf('archive.tar.gz')).toBe('.gz');
  });
});

describe('isMarkdown', () => {
  it('is true when fileType is Markdown', () => {
    expect(isMarkdown('x.txt', 'Markdown')).toBe(true);
  });

  it('detects markdown extensions', () => {
    for (const ext of ['.md', '.markdown', '.mdx', '.rmd']) {
      expect(isMarkdown(`doc${ext}`)).toBe(true);
    }
  });

  it('detects extracted office/pdf sources as markdown', () => {
    for (const ext of ['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt']) {
      expect(isMarkdown(`doc${ext}`)).toBe(true);
    }
  });

  it('is false for code and plain files', () => {
    expect(isMarkdown('main.py')).toBe(false);
    expect(isMarkdown('notes.txt')).toBe(false);
    expect(isMarkdown()).toBe(false);
  });
});

describe('isExtractedSource', () => {
  it('is true for office/pdf and image sources', () => {
    for (const ext of ['.pdf', '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.tiff', '.tif']) {
      expect(isExtractedSource(`f${ext}`)).toBe(true);
    }
  });

  it('is false for plain text and markdown', () => {
    expect(isExtractedSource('a.md')).toBe(false);
    expect(isExtractedSource('a.py')).toBe(false);
    expect(isExtractedSource()).toBe(false);
  });
});

describe('isMermaid', () => {
  it('is true when fileType is Mermaid', () => {
    expect(isMermaid('x.txt', 'Mermaid')).toBe(true);
  });

  it('detects mermaid extensions', () => {
    expect(isMermaid('flow.mmd')).toBe(true);
    expect(isMermaid('flow.mermaid')).toBe(true);
  });

  it('is false otherwise', () => {
    expect(isMermaid('flow.py')).toBe(false);
  });
});

describe('hlLangFor', () => {
  it('maps special whole filenames', () => {
    expect(hlLangFor('Dockerfile')).toBe('dockerfile');
    expect(hlLangFor('Makefile')).toBe('makefile');
    expect(hlLangFor('Gemfile')).toBe('ruby');
    expect(hlLangFor('Rakefile')).toBe('ruby');
    expect(hlLangFor('src/Makefile')).toBe('makefile');
  });

  it('returns undefined for markdown', () => {
    expect(hlLangFor('a.md')).toBeUndefined();
    expect(hlLangFor('a.txt', 'Markdown')).toBeUndefined();
  });

  it('returns undefined for extracted sources', () => {
    expect(hlLangFor('report.pdf')).toBeUndefined();
    expect(hlLangFor('scan.png')).toBeUndefined();
  });

  it('maps known extensions to highlight.js aliases', () => {
    expect(hlLangFor('a.ts')).toBe('typescript');
    expect(hlLangFor('a.pyi')).toBe('python');
    expect(hlLangFor('a.hpp')).toBe('cpp');
    expect(hlLangFor('a.gql')).toBe('graphql');
    expect(hlLangFor('a.conf')).toBe('ini');
  });

  it('returns undefined for unknown or missing extensions', () => {
    expect(hlLangFor('a.unknownext')).toBeUndefined();
    expect(hlLangFor('dockerfile2')).toBeUndefined();
    expect(hlLangFor()).toBeUndefined();
  });
});
