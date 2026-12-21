import { inflateRawSync } from "node:zlib";

const findEndOfCentralDirectory = (bytes: Uint8Array): number => {
  for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65_557); index -= 1) {
    if (bytes[index] === 0x50 && bytes[index + 1] === 0x4b && bytes[index + 2] === 0x05 && bytes[index + 3] === 0x06)
      return index;
  }
  return -1;
};

const readUint16 = (bytes: Uint8Array, offset: number): number => bytes[offset]! | (bytes[offset + 1]! << 8);
const readUint32 = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0;

export function unzipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) throw new Error("zip end of central directory not found");
  const count = readUint16(bytes, eocd + 10);
  let offset = readUint32(bytes, eocd + 16);
  const entries = new Map<string, Uint8Array>();
  for (let index = 0; index < count; index += 1) {
    if (
      bytes[offset] !== 0x50 ||
      bytes[offset + 1] !== 0x4b ||
      bytes[offset + 2] !== 0x01 ||
      bytes[offset + 3] !== 0x02
    )
      throw new Error("invalid central directory entry");
    const method = readUint16(bytes, offset + 10);
    const compressedSize = readUint32(bytes, offset + 20);
    const nameLength = readUint16(bytes, offset + 28);
    const extraLength = readUint16(bytes, offset + 30);
    const commentLength = readUint16(bytes, offset + 32);
    const localOffset = readUint32(bytes, offset + 42);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const localNameLength = readUint16(bytes, localOffset + 26);
    const localExtraLength = readUint16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    entries.set(name, method === 0 ? compressed : new Uint8Array(inflateRawSync(compressed)));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function docxXml(bytes: Uint8Array): {
  documentXml: string;
  relationshipsXml: string;
  entries: Map<string, Uint8Array>;
} {
  const entries = unzipEntries(bytes);
  const decoder = new TextDecoder();
  return {
    documentXml: decoder.decode(entries.get("word/document.xml") ?? new Uint8Array()),
    relationshipsXml: decoder.decode(entries.get("word/_rels/document.xml.rels") ?? new Uint8Array()),
    entries,
  };
}
