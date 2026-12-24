import { readFileSync, writeFileSync } from 'node:fs'
import { addNote, type Note } from '../core/memory'

/** The notes of every pilot, in one JSON file. Synchronous, so that writes cannot overlap. */
export class Notebook {
  constructor(private readonly file: string) {}

  list(): Note[] {
    try {
      return JSON.parse(readFileSync(this.file, 'utf8')) as Note[]
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw new Error('Cannot read the notebook.', { cause: error })
    }
  }

  /** Returns the number of old notes erased to make room. */
  add(author: string, text: string): number {
    const note = { author, writtenAt: new Date().toISOString(), text }
    const { notes, erased } = addNote(this.list(), note)
    this.save(notes)
    return erased
  }

  clear(): void {
    this.save([])
  }

  private save(notes: Note[]): void {
    writeFileSync(this.file, JSON.stringify(notes, null, 2))
  }
}
