export interface EpubLoader {
  entries?: Array<{ filename: string }>;
  loadText: (name: string) => Promise<string | null>;
  loadBlob: (name: string) => Promise<Blob | null>;
  getSize: (name: string) => number;
}

export class EPUB {
  constructor(loader: EpubLoader);
  init(): Promise<{
    toc?: Array<{ label?: string; href?: string; subitems?: unknown[] }>;
    sections?: Array<{ id: string }>;
    metadata?: Record<string, unknown>;
  }>;
}
