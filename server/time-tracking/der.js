'use strict';

// Minimal DER reader/writer for the Android attestation structures.
//
// It is deliberately small and strict: every read validates the tag, the DER
// length encoding and the bounds of the buffer, and throws on anything
// unexpected. The attestation verifier converts those errors into a failed
// attestation, so malformed input can never be accepted silently.
//
// The field layout of the KeyDescription follows the official Android schema
// (https://source.android.com/docs/security/features/keystore/attestation):
//   KeyDescription ::= SEQUENCE {
//     attestationVersion       INTEGER,
//     attestationSecurityLevel SecurityLevel,
//     keyMintVersion           INTEGER,
//     keyMintSecurityLevel     SecurityLevel,
//     attestationChallenge     OCTET STRING,
//     uniqueId                 OCTET STRING,
//     softwareEnforced         AuthorizationList,
//     hardwareEnforced         AuthorizationList
//   }

const TAG = Object.freeze({
  INTEGER: 0x02,
  OCTET_STRING: 0x04,
  SEQUENCE: 0x30,
  SET: 0x31
});

class DerReader {
  constructor(buffer) {
    if (!Buffer.isBuffer(buffer)) throw new TypeError('DER input must be a Buffer');
    this.buffer = buffer;
    this.offset = 0;
  }

  get remaining() {
    return this.buffer.length - this.offset;
  }

  readElement(expectedTag = null) {
    if (this.remaining < 2) throw new Error('unexpected end of DER data');
    const tag = this.buffer[this.offset];
    if (expectedTag !== null && tag !== expectedTag) {
      throw new Error(`unexpected ASN.1 tag 0x${tag.toString(16)} (expected 0x${expectedTag.toString(16)})`);
    }
    let cursor = this.offset + 1;
    const first = this.buffer[cursor];
    cursor += 1;
    let length;
    if (first < 0x80) {
      length = first;
    } else {
      const count = first & 0x7f;
      // DER forbids indefinite length and long forms for short lengths.
      if (count === 0) throw new Error('indefinite ASN.1 length is not allowed in DER');
      if (count > 4) throw new Error('ASN.1 length field is unreasonably long');
      if (this.buffer.length < cursor + count) throw new Error('truncated ASN.1 length');
      length = 0;
      for (let i = 0; i < count; i += 1) length = length * 256 + this.buffer[cursor + i];
      cursor += count;
      if (length < 0x80) throw new Error('non-minimal ASN.1 length encoding');
    }
    if (this.buffer.length < cursor + length) throw new Error('ASN.1 element exceeds the buffer');
    const value = this.buffer.subarray(cursor, cursor + length);
    this.offset = cursor + length;
    return { tag, value };
  }

  readSequence() {
    return new DerReader(this.readElement(TAG.SEQUENCE).value);
  }

  readSet() {
    return new DerReader(this.readElement(TAG.SET).value);
  }

  readInteger() {
    return readUnsignedInteger(this.readElement(TAG.INTEGER).value);
  }

  readOctetString() {
    return this.readElement(TAG.OCTET_STRING).value;
  }

  hasMore() {
    return this.remaining > 0;
  }
}

function readUnsignedInteger(value) {
  if (!value.length) throw new Error('empty ASN.1 INTEGER');
  let result = 0n;
  for (const byte of value) result = (result << 8n) | BigInt(byte);
  return Number(result);
}

function encodeLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let rest = length;
  while (rest > 0) {
    bytes.unshift(rest & 0xff);
    rest = Math.floor(rest / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function encodeElement(tag, value) {
  return Buffer.concat([Buffer.from([tag]), encodeLength(value.length), value]);
}

function encodeInteger(value) {
  let number = BigInt(value);
  if (number < 0n) throw new Error('negative INTEGER not supported');
  const bytes = [];
  if (number === 0n) bytes.push(0);
  while (number > 0n) {
    bytes.unshift(Number(number & 0xffn));
    number >>= 8n;
  }
  if (bytes[0] & 0x80) bytes.unshift(0);
  return encodeElement(TAG.INTEGER, Buffer.from(bytes));
}

function encodeOctetString(buffer) {
  return encodeElement(TAG.OCTET_STRING, Buffer.from(buffer));
}

function encodeSequence(...elements) {
  return encodeElement(TAG.SEQUENCE, Buffer.concat(elements));
}

function encodeSet(...elements) {
  return encodeElement(TAG.SET, Buffer.concat(elements));
}

module.exports = {
  TAG,
  DerReader,
  encodeInteger,
  encodeOctetString,
  encodeSequence,
  encodeSet,
  readUnsignedInteger
};
