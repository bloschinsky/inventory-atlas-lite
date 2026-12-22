import fs from 'node:fs';

/*
  One small JSON document on disk, written atomically with owner-only permissions, the same way the
  AI settings file is. A missing file reads as the defaults, and so does an unreadable one unless the
  store is `strict`: then reading fails, so what the file still holds is never written over.
*/
export class JsonFileStore {
  constructor({ file, defaults, strict = false }) {
    this.file = file;
    this.defaults = defaults;
    this.strict = strict;
  }

  read() {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) return { ...this.defaults(), ...saved };
      if (this.strict) throw new Error(`${this.file} does not hold a JSON object.`);
    } catch (error) {
      if (this.strict && error.code !== 'ENOENT') throw error;
      if (error.code !== 'ENOENT') console.warn(`Ignoring unreadable ${this.file}.`);
    }
    return this.defaults();
  }

  write(value) {
    const temporaryPath = `${this.file}.tmp`;
    fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(temporaryPath, this.file);
    try { fs.chmodSync(this.file, 0o600); } catch { /* Windows may not apply POSIX file modes. */ }
  }

  // Reads, lets `change` modify the document in place, and writes it back.
  update(change) {
    const value = this.read();
    change(value);
    this.write(value);
    return value;
  }
}
