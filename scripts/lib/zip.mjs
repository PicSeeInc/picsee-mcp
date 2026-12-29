import { writeFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";

/**
 * Writes a zip holding one file. Timestamps are fixed, so identical content
 * always yields an identical zip and the deploy can compare hashes to tell
 * whether that build is already live. Needs Node 22.2+ (zlib.crc32).
 */
export function writeZip(path, name, data) {
  const fileName = Buffer.from(name);
  const body = deflateRawSync(data, { level: 9 });

  // Shared by both headers: version, flags, method, time (1980-01-01), CRC, sizes, name length
  const common = Buffer.alloc(26);
  common.writeUInt16LE(20, 0);
  common.writeUInt16LE(8, 4);
  common.writeUInt16LE(0x21, 8);
  common.writeUInt32LE(crc32(data), 10);
  common.writeUInt32LE(body.length, 14);
  common.writeUInt32LE(data.length, 18);
  common.writeUInt16LE(fileName.length, 22);

  const local = Buffer.concat([Buffer.from("PK\x03\x04"), common, fileName, body]);

  const attributes = Buffer.alloc(14);
  attributes.writeUInt32LE((0o100644 << 16) >>> 0, 6); // readable by Lambda
  const central = Buffer.concat([
    Buffer.from("PK\x01\x02"),
    Buffer.from([20, 3]), // made by Unix, so the mode applies
    common,
    attributes,
    fileName,
  ]);

  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length, 16);

  writeFileSync(path, Buffer.concat([local, central, end]));
}
