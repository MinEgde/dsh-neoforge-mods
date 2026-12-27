import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

export class ZipFormatError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

/**
 * Read the central directory of a ZIP/JAR buffer. This deliberately supports
 * only the classic 32-bit format: Minecraft mods are far below 4 GiB.
 *
 * @param {Buffer} buffer
 * @returns {Map<string, {name:string, method:number, flags:number, compressedSize:number, uncompressedSize:number, localOffset:number}>}
 */
export function readZipDirectory(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (buffer.length < 22) throw new ZipFormatError('文件太小，不是有效的 JAR/ZIP。');

  const lower = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= lower; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipFormatError('找不到 ZIP 中央目录（文件可能不是 JAR，或尚未复制完整）。');

  const disk = buffer.readUInt16LE(eocd + 4);
  const centralDisk = buffer.readUInt16LE(eocd + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocd + 8);
  const entries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (entriesOnDisk === 0xffff || entries === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
    throw new ZipFormatError('不支持 ZIP64 格式的 JAR。');
  }
  if (disk !== 0 || centralDisk !== 0 || entriesOnDisk !== entries) {
    throw new ZipFormatError('不支持分卷 ZIP。');
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new ZipFormatError('ZIP 中央目录越界，文件可能已损坏。');
  }

  const result = new Map();
  let pos = centralOffset;
  for (let index = 0; index < entries; index += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== CENTRAL_SIGNATURE) {
      throw new ZipFormatError('ZIP 中央目录条目损坏。');
    }
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);

    const nameStart = pos + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) throw new ZipFormatError('ZIP 文件名越界。');
    const name = buffer.subarray(nameStart, nameEnd).toString('utf8').replaceAll('\\', '/');
    result.set(name, { name, method, flags, compressedSize, uncompressedSize, localOffset });
    pos = nameEnd + extraLength + commentLength;
  }
  return result;
}

/**
 * Read one entry from a JAR buffer. Only stored and deflated entries are
 * accepted; metadata files should never be huge.
 *
 * @param {Buffer} buffer
 * @param {{name:string, method:number, flags:number, compressedSize:number, uncompressedSize:number, localOffset:number}} entry
 * @param {number} [maxBytes]
 * @returns {Buffer}
 */
export function readZipEntry(buffer, entry, maxBytes = 4 * 1024 * 1024) {
  if ((entry.flags & 0x1) !== 0) throw new ZipFormatError(`ZIP 条目 ${entry.name} 已加密。`);
  if (entry.uncompressedSize > maxBytes) {
    throw new ZipFormatError(`ZIP 条目 ${entry.name} 太大（${entry.uncompressedSize} 字节，限制 ${maxBytes}）。`);
  }
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    throw new ZipFormatError(`ZIP 本地文件头损坏：${entry.name}`);
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) throw new ZipFormatError(`ZIP 数据越界：${entry.name}`);
  const compressed = buffer.subarray(dataStart, dataEnd);

  let output;
  if (entry.method === 0) {
    output = Buffer.from(compressed);
  } else if (entry.method === 8) {
    try {
      output = inflateRawSync(compressed, { maxOutputLength: maxBytes });
    } catch (error) {
      throw new ZipFormatError(`无法解压 ${entry.name}: ${error.message}`);
    }
  } else {
    throw new ZipFormatError(`不支持的 ZIP 压缩方式 ${entry.method}：${entry.name}`);
  }
  if (output.length !== entry.uncompressedSize) {
    throw new ZipFormatError(`ZIP 条目长度不符：${entry.name}`);
  }
  return output;
}
