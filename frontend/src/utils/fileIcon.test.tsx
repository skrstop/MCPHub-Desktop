import { describe, expect, it } from 'vitest';
import {
  BookOpen,
  FileArchive,
  FileCode,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileTerminal,
  FileText,
  FileType,
  Presentation,
} from 'lucide-react';
import { fileIcon } from './fileIcon';

const typeOf = (node: React.ReactNode) =>
  (node as React.ReactElement<{ size?: number }>).type;

describe('fileIcon', () => {
  it('falls back to FileText for missing names', () => {
    expect(typeOf(fileIcon(undefined))).toBe(FileText);
    expect(typeOf(fileIcon(''))).toBe(FileText);
  });

  it('matches exact filenames (case-insensitive, path-stripped)', () => {
    expect(typeOf(fileIcon('Dockerfile'))).toBe(FileTerminal);
    expect(typeOf(fileIcon('src/Makefile'))).toBe(FileTerminal);
    expect(typeOf(fileIcon('CMAKELISTS.TXT'))).toBe(FileTerminal);
    expect(typeOf(fileIcon('LICENSE'))).toBe(BookOpen);
    expect(typeOf(fileIcon('readme'))).toBe(BookOpen);
  });

  it('matches exact names via the extensionless stem', () => {
    expect(typeOf(fileIcon('Dockerfile.dev'))).toBe(FileTerminal);
    expect(typeOf(fileIcon('readme.bak'))).toBe(BookOpen);
  });

  it('matches the explicit EXT_ICONS table', () => {
    expect(typeOf(fileIcon('a.md'))).toBe(BookOpen);
    expect(typeOf(fileIcon('a.pdf'))).toBe(BookOpen);
    expect(typeOf(fileIcon('a.json'))).toBe(FileJson);
  });

  it('uses FileText for extensionless non-exact names', () => {
    expect(typeOf(fileIcon('notes'))).toBe(FileText);
  });

  it('maps each category set to its icon', () => {
    expect(typeOf(fileIcon('a.markdown'))).toBe(BookOpen);
    expect(typeOf(fileIcon('a.png'))).toBe(FileImage);
    expect(typeOf(fileIcon('a.zip'))).toBe(FileArchive);
    expect(typeOf(fileIcon('a.sh'))).toBe(FileTerminal);
    expect(typeOf(fileIcon('a.docx'))).toBe(FileText);
    expect(typeOf(fileIcon('a.csv'))).toBe(FileSpreadsheet);
    expect(typeOf(fileIcon('a.pptx'))).toBe(Presentation);
    expect(typeOf(fileIcon('a.tex'))).toBe(BookOpen);
    expect(typeOf(fileIcon('a.yaml'))).toBe(FileJson);
  });

  it('maps code extensions to FileCode', () => {
    for (const ext of ['.html', '.py', '.ts', '.cpp', '.rs', '.go', '.java', '.cs', '.rb']) {
      expect(typeOf(fileIcon(`f${ext}`))).toBe(FileCode);
    }
  });

  it('falls back to FileType for unknown extensions', () => {
    expect(typeOf(fileIcon('a.weird'))).toBe(FileType);
  });

  it('passes the requested size through', () => {
    const node = fileIcon('a.py', 20) as React.ReactElement<{ size?: number }>;
    expect(node.props.size).toBe(20);
  });
});
