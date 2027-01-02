import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpfsStorage } from '../src/opfs.js';

class MemoryFileHandle {
  private bytes = new Uint8Array();
  private currentName: string;

  constructor(
    name: string,
    private readonly parent: MemoryDirectoryHandle,
    private readonly moveRequiresDirectoryArg: boolean,
  ) {
    this.currentName = name;
  }

  async createWritable() {
    let next = this.bytes;
    return {
      write: async (value: Uint8Array) => {
        next = new Uint8Array(value);
      },
      close: async () => {
        this.bytes = next;
      },
      abort: async () => {
        next = this.bytes;
      },
    };
  }

  async getFile() {
    const current = this.bytes;
    return {
      arrayBuffer: async () => current.buffer.slice(current.byteOffset, current.byteOffset + current.byteLength),
      name: this.currentName,
    };
  }

  async move(destinationOrName: unknown, maybeName?: unknown) {
    if (this.moveRequiresDirectoryArg) {
      if (!(destinationOrName instanceof MemoryDirectoryHandle) || typeof maybeName !== 'string') {
        throw new TypeError("Failed to execute 'move' on 'FileSystemHandle': Not enough arguments");
      }
      if (destinationOrName !== this.parent) {
        throw new Error('cross-directory move is not supported in test handle');
      }
      this.parent.renameFile(this.currentName, maybeName, this);
      this.currentName = maybeName;
      return;
    }

    if (typeof destinationOrName !== 'string') {
      throw new TypeError("Failed to execute 'move' on 'FileSystemHandle': Not enough arguments");
    }
    this.parent.renameFile(this.currentName, destinationOrName, this);
    this.currentName = destinationOrName;
  }
}

class MemoryDirectoryHandle {
  private readonly directories = new Map<string, MemoryDirectoryHandle>();
  private readonly files = new Map<string, MemoryFileHandle>();

  constructor(private readonly moveRequiresDirectoryArg = false) {}

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const found = this.directories.get(name);
    if (found) {
      return found;
    }
    if (options?.create) {
      const created = new MemoryDirectoryHandle(this.moveRequiresDirectoryArg);
      this.directories.set(name, created);
      return created;
    }
    throw new Error('directory not found');
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    const found = this.files.get(name);
    if (found) {
      return found;
    }
    if (options?.create) {
      const created = new MemoryFileHandle(name, this, this.moveRequiresDirectoryArg);
      this.files.set(name, created);
      return created;
    }
    throw new Error('file not found');
  }

  renameFile(from: string, to: string, handle: MemoryFileHandle) {
    this.files.delete(from);
    this.files.set(to, handle);
  }

  async removeEntry(name: string) {
    if (this.files.has(name)) {
      this.files.delete(name);
      return;
    }
    if (this.directories.has(name)) {
      this.directories.delete(name);
      return;
    }
    throw new Error('entry not found');
  }
}

class TestOpfsStorage extends OpfsStorage {
  constructor(private readonly root: MemoryDirectoryHandle) {
    super();
  }

  override async getRoot(): Promise<FileSystemDirectoryHandle> {
    return this.root as unknown as FileSystemDirectoryHandle;
  }
}

const fileName = 'existing.submission';
const nonce = '00000000-0000-4000-8000-000000000000';
const tmpName = `${fileName}.tmp.${nonce}`;
const oldBytes = new Uint8Array([1, 2, 3, 4]);
const newBytes = new Uint8Array([9, 8, 7]);

async function seedExistingFile() {
  const root = new MemoryDirectoryHandle();
  const storage = new TestOpfsStorage(root);
  await storage.writeFile(fileName, oldBytes);
  const target = await root.getFileHandle(fileName);
  const removeEntry = vi.spyOn(root, 'removeEntry');

  return { root, storage, target, removeEntry };
}

type ExistingFile = Awaited<ReturnType<typeof seedExistingFile>>;

async function expectTempRemoved({ storage, removeEntry }: ExistingFile) {
  expect(removeEntry.mock.calls).toEqual([[tmpName]]);
  expect(await storage.fileExists(tmpName)).toBe(false);
}

function lockedMoveError() {
  return new DOMException(
    "Failed to execute 'move': The file cannot be moved to a destination which is locked.",
    'InvalidModificationError',
  );
}

describe('OpfsStorage atomic write', () => {
  beforeEach(() => {
    vi.spyOn(crypto, 'randomUUID').mockReturnValue(nonce);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('writes tmp then replaces target', async () => {
    const root = new MemoryDirectoryHandle();
    const storage = new TestOpfsStorage(root);
    await storage.writeFile('evidences/t1/1.jpg', oldBytes);
    const directory = await root.getDirectoryHandle('evidences').then((dir) => dir.getDirectoryHandle('t1'));
    const removeEntry = vi.spyOn(directory, 'removeEntry');

    await storage.writeFileAtomic('evidences/t1/1.jpg', new Uint8Array([1, 2, 3]), {
      validate: async (bytes) => {
        expect(Array.from(bytes)).toEqual([1, 2, 3]);
      },
    });

    expect(await storage.fileExists('evidences/t1/1.jpg')).toBe(true);
    const bytes = await storage.readFile('evidences/t1/1.jpg');
    expect(Array.from(bytes)).toEqual([1, 2, 3]);
    expect(removeEntry).not.toHaveBeenCalled();
    expect(await storage.fileExists(`evidences/t1/1.jpg.tmp.${nonce}`)).toBe(false);
  });

  it('supports move() implementations that require destination directory + name arguments', async () => {
    const root = new MemoryDirectoryHandle(true);
    const storage = new TestOpfsStorage(root);

    await storage.writeFile('song_master/song_master.sqlite', oldBytes);
    await storage.writeFileAtomic('song_master/song_master.sqlite', new Uint8Array([9, 8, 7]));

    expect(await storage.fileExists('song_master/song_master.sqlite')).toBe(true);
    const bytes = await storage.readFile('song_master/song_master.sqlite');
    expect(Array.from(bytes)).toEqual([9, 8, 7]);
  });

  it.each(['write', 'close'] as const)('aborts and removes the temporary file when %s fails', async (stage) => {
    const fixture = await seedExistingFile();
    const error = new Error(`temporary ${stage} failed`);
    const writable = {
      write: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockResolvedValue(undefined),
    };
    writable[stage].mockRejectedValueOnce(error);
    vi.spyOn(MemoryFileHandle.prototype, 'createWritable').mockResolvedValueOnce(writable);

    await expect(fixture.storage.writeFileAtomic(fileName, newBytes)).rejects.toBe(error);

    expect(writable.abort).toHaveBeenCalledExactlyOnceWith();
    expect(writable.abort).toHaveBeenCalledBefore(fixture.removeEntry);
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);
    await expectTempRemoved(fixture);
  });

  it('keeps the write error when abort and temporary file removal both fail', async () => {
    const fixture = await seedExistingFile();
    const error = new Error('write failed');
    const abort = vi.fn().mockRejectedValue(new Error('abort failed'));
    vi.spyOn(MemoryFileHandle.prototype, 'createWritable').mockResolvedValueOnce({
      write: vi.fn().mockRejectedValue(error),
      close: vi.fn(),
      abort,
    });
    fixture.removeEntry.mockRejectedValueOnce(new Error('removal failed'));

    await expect(fixture.storage.writeFileAtomic(fileName, newBytes)).rejects.toBe(error);

    expect(abort).toHaveBeenCalledExactlyOnceWith();
    expect(fixture.removeEntry.mock.calls).toEqual([[tmpName]]);
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);
  });

  it('removes the temporary file when validation rejects the replacement', async () => {
    const fixture = await seedExistingFile();
    const error = new Error('validation failed');
    const validate = vi.fn().mockRejectedValue(error);
    const move = vi.spyOn(MemoryFileHandle.prototype, 'move');

    await expect(fixture.storage.writeFileAtomic(fileName, newBytes, { validate })).rejects.toBe(error);

    expect(validate).toHaveBeenCalledExactlyOnceWith(newBytes);
    expect(move).not.toHaveBeenCalled();
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);
    await expectTempRemoved(fixture);
  });

  it('keeps the target intact when move fails with a non-lock error', async () => {
    const fixture = await seedExistingFile();
    const error = new DOMException("Failed to execute 'move': invalid destination.", 'InvalidModificationError');
    const move = vi.spyOn(MemoryFileHandle.prototype, 'move').mockRejectedValue(error);

    await expect(fixture.storage.writeFileAtomic(fileName, newBytes)).rejects.toBe(error);

    expect(move).toHaveBeenCalledExactlyOnceWith(fileName);
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);
    await expectTempRemoved(fixture);
  });

  it('retries a locked destination while keeping the old file until replacement', async () => {
    vi.useFakeTimers();
    const fixture = await seedExistingFile();
    const move = vi.spyOn(MemoryFileHandle.prototype, 'move').mockRejectedValueOnce(lockedMoveError());

    const write = fixture.storage.writeFileAtomic(fileName, newBytes);
    await vi.advanceTimersByTimeAsync(79);

    expect(move).toHaveBeenCalledExactlyOnceWith(fileName);
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);

    await vi.advanceTimersByTimeAsync(1);
    await write;

    expect(move).toHaveBeenCalledTimes(2);
    expect(await fixture.storage.readFile(fileName)).toEqual(newBytes);
    expect(fixture.removeEntry).not.toHaveBeenCalled();
    expect(await fixture.storage.fileExists(tmpName)).toBe(false);
  });

  it('preserves the target and removes the temporary file when all lock retries fail', async () => {
    vi.useFakeTimers();
    const fixture = await seedExistingFile();
    const error = lockedMoveError();
    const move = vi.spyOn(MemoryFileHandle.prototype, 'move').mockRejectedValue(error);

    const rejection = expect(fixture.storage.writeFileAtomic(fileName, newBytes)).rejects.toBe(error);
    await vi.runAllTimersAsync();
    await rejection;

    expect(move).toHaveBeenCalledTimes(6);
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);
    await expectTempRemoved(fixture);
  });

  it('overwrites through the copy fallback when move is absent', async () => {
    const fixture = await seedExistingFile();
    const tmpHandle = await fixture.root.getFileHandle(tmpName, { create: true });
    Object.defineProperty(tmpHandle, 'move', { value: undefined });

    await fixture.storage.writeFileAtomic(fileName, newBytes);

    expect(await fixture.storage.readFile(fileName)).toEqual(newBytes);
    await expectTempRemoved(fixture);
  });

  it('overwrites through the copy fallback when neither move signature is accepted', async () => {
    const fixture = await seedExistingFile();
    const move = vi.spyOn(MemoryFileHandle.prototype, 'move').mockRejectedValue(new TypeError('Not enough arguments'));

    await fixture.storage.writeFileAtomic(fileName, newBytes);

    expect(move.mock.calls).toEqual([[fileName], [fixture.root, fileName]]);
    expect(await fixture.storage.readFile(fileName)).toEqual(newBytes);
    await expectTempRemoved(fixture);
  });

  it.each(['write', 'close'] as const)('aborts the copy and keeps the target when its %s fails', async (stage) => {
    const fixture = await seedExistingFile();
    const error = new Error(`target ${stage} failed`);
    const writable = await fixture.target.createWritable();
    const abort = vi.spyOn(writable, 'abort');
    vi.spyOn(writable, stage).mockRejectedValueOnce(error);
    vi.spyOn(fixture.target, 'createWritable').mockResolvedValueOnce(writable);
    vi.spyOn(MemoryFileHandle.prototype, 'move').mockRejectedValue(new DOMException('', 'NotSupportedError'));

    await expect(fixture.storage.writeFileAtomic(fileName, newBytes)).rejects.toBe(error);

    expect(abort).toHaveBeenCalledExactlyOnceWith();
    expect(abort).toHaveBeenCalledBefore(fixture.removeEntry);
    expect(await fixture.storage.readFile(fileName)).toEqual(oldBytes);
    await expectTempRemoved(fixture);
  });
});
