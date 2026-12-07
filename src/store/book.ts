// What the ebook reader shares with the left panel: the table of contents, where you are in it, and how to jump.
import { create } from "zustand";

export interface TocItem { label: string; href: string; subitems?: TocItem[] }

interface BookStore {
  toc: TocItem[];
  /** `href` of the contents entry for the place you are reading. */
  current: string | null;
  fraction: number;
  /** Set by the reader while a book is open. */
  go: ((href: string) => void) | null;
  /** How many sections (chapters) the open book has, and the 0-based one on screen. 0 while no book is ready. */
  sections: number;
  section: number;
  /** Plain text of one section (0-based), for Listen. Null while no book is ready. */
  text: ((index: number) => Promise<string>) | null;
  /** Bring a sentence of a section into view while it is read aloud. */
  reveal: ((index: number, sentence: string) => void) | null;
}

export const useBook = create<BookStore>(() => ({ toc: [], current: null, fraction: 0, go: null, sections: 0, section: 0, text: null, reveal: null }));
export const NO_BOOK = { toc: [], current: null, fraction: 0, go: null, sections: 0, section: 0, text: null, reveal: null };
