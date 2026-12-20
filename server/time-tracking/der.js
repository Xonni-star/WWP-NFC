'use strict';

// =============================================================================
// Strenger DER-Leser und -Schreiber für die Android-Key-Attestation
// =============================================================================
//
// Aufgabe: DER-kodierte ASN.1-Strukturen (Distinguished Encoding Rules) sicher
// lesen und unbrauchbare Eingaben zuverlässig ablehnen. DER ist die kanonische
// Teilmenge von BER, die Android für Attestation-Zertifikate verwendet.
//
// Warum ein eigener, kleiner Leser?
// - Er wird nur für die attestierten Strukturen gebraucht (KeyDescription,
//   AuthorizationList, AttestationApplicationId, RootOfTrust).
// - Geprüfte ASN.1-Bibliotheken wurden erwogen (asn1.js, @peculiar/asn1-schema):
//     * asn1.js konnte die benötigten Strukturen dekodieren, aber nicht
//       erzeugen, sodass sich damit keine Testvektoren bauen ließen;
//     * @peculiar/asn1-schema ist eine reine ESM-Bibliothek ohne stabile
//       CommonJS-Schnittstelle für hoch nummerierte Kontext-Tags.
//   Beide wurden daher nicht als Abhängigkeit übernommen.
// - Der Leser ist strikt: Jede Abweichung von DER führt zu einem Fehler,
//   niemals zu einer stillschweigenden Interpretation.
//
// Vertrauensmodell: DER-Daten selbst sind NICHT vertrauenswürdig – sie kommen
// vom anfragenden Client. Der Leser garantiert nur, dass er eine Eingabe
// entweder exakt und vollständig versteht oder eine Exception wirft. Die
// fachliche Prüfung (Challenge, Paketname, Zertifikatskette) erfolgt in
// attestation.js.
//
// Tag-Kodierung nach X.690:
//   Byte 1: bits 7-6 = Klasse (UNIVERSAL, APPLICATION, CONTEXT, PRIVATE),
//           bit 5    = konstruiert (0x20),
//           bits 4-0 = Tag-Nummer oder 0x1f (31) für "hoch nummeriert".
//   High-Tag-Number-Form: folgende Bytes, je 7 Nutzbits, Fortsetzungsbit 0x80.
//   Beispiel aus echter Hardware: Android [704] = 0xBF 0x85 0x40
//   (704 = 5*128 + 64; 0x05 -> 0x85 als erstes Nutzbyte).

/** ASN.1-Tag-Klassen nach X.690 (Wert der oberen zwei Tag-Bits). */
const TAG_CLASS = Object.freeze({
  UNIVERSAL: 0,
  APPLICATION: 1,
  CONTEXT_SPECIFIC: 2,
  PRIVATE: 3
});

/** Universal-Tag-Nummern der verwendeten Datentypen. */
const UNIVERSAL_TAG = Object.freeze({
  BOOLEAN: 1,
  INTEGER: 2,
  BIT_STRING: 3,
  OCTET_STRING: 4,
  NULL: 5,
  OBJECT_IDENTIFIER: 6,
  ENUMERATED: 10,
  SEQUENCE: 16,
  SET: 17
});

/** Konstruktions-Bit im ersten Tag-Byte. */
const CONSTRUCTED = 0x20;

/**
 * Liest die vollständige Tag-Kodierung, inklusive mehrbyteiger Tag-Nummern.
 *
 * @param {Buffer} buffer DER-Puffer
 * @param {number} offset Position des ersten Tag-Bytes
 * @returns {{tagClass:number, constructed:boolean, tagNumber:number, next:number}}
 *   Klasse, Konstruktionseigenschaft, vollständige Tag-Nummer (auch > 30) und
 *   Position des Längenfelds.
 * @throws {Error} bei abgeschnittenen, überlangen oder nicht-kanonischen Tags.
 */
function readTag(buffer, offset) {
  if (offset >= buffer.length) throw new Error('unexpected end of DER data while reading tag');
  const first = buffer[offset];
  const tagClass = first >> 6;
  const constructed = (first & CONSTRUCTED) !== 0;
  let tagNumber = first & 0x1f;
  let cursor = offset + 1;
  if (tagNumber === 0x1f) {
    // High-Tag-Number-Form: höchstens 4 Fortsetzungsbytes gegen Überlauf und
    // Endlosschleifen. Die Nummer wird als Zahl exakt aufgebaut, niemals mit
    // 0x1f maskiert (Android nutzt z. B. [704] und [709]).
    tagNumber = 0;
    let bytes = 0;
    let byte;
    do {
      if (cursor >= buffer.length) throw new Error('truncated multi-byte tag');
      byte = buffer[cursor];
      cursor += 1;
      bytes += 1;
      if (bytes > 4) throw new Error('ASN.1 tag number is unreasonably long');
      if (bytes === 1 && byte === 0x80) throw new Error('non-canonical high-tag-number encoding');
      tagNumber = tagNumber * 128 + (byte & 0x7f);
    } while (byte & 0x80);
    if (tagNumber < 31) throw new Error('high-tag-number form used for a small tag');
  }
  return { tagClass, constructed, tagNumber, next: cursor };
}

/**
 * Liest eine DER-Länge (kurze oder lange Form).
 *
 * @param {Buffer} buffer DER-Puffer
 * @param {number} offset Position des ersten Längenbytes
 * @returns {{length:number, next:number}}
 * @throws {Error} bei unbestimmter Länge, überlangen Längenfeldern,
 *   nicht-minimaler Kodierung oder wenn die Länge den Puffer überschreitet.
 */
function readLength(buffer, offset) {
  if (offset >= buffer.length) throw new Error('unexpected end of DER data while reading length');
  const first = buffer[offset];
  if (first < 0x80) return { length: first, next: offset + 1 };
  const count = first & 0x7f;
  // Unbestimmte Länge (0x80) ist in DER verboten.
  if (count === 0) throw new Error('indefinite ASN.1 length is not allowed in DER');
  if (count > 4) throw new Error('ASN.1 length field is unreasonably long');
  if (offset + 1 + count > buffer.length) throw new Error('truncated ASN.1 length');
  let length = 0;
  for (let i = 0; i < count; i += 1) length = length * 256 + buffer[offset + 1 + i];
  // Lange Form für Werte < 128 wäre nicht kanonisch.
  if (length < 0x80) throw new Error('non-minimal ASN.1 length encoding');
  return { length, next: offset + 1 + count };
}

/**
 * Liest ein vollständiges DER-Element (Tag, Länge, Inhalt).
 *
 * @param {Buffer} buffer DER-Puffer
 * @param {number} offset Startposition
 * @param {object|null} [expected] Erwartung { tagClass, tagNumber, constructed }
 * @returns {{tagClass:number, constructed:boolean, tagNumber:number,
 *   value:Buffer, headerLength:number, next:number}}
 * @throws {Error} bei unerwartetem Tag, ungültiger Länge oder Pufferüberlauf.
 */
function readElement(buffer, offset, expected = null) {
  const tag = readTag(buffer, offset);
  if (expected) {
    if (expected.tagClass !== undefined && tag.tagClass !== expected.tagClass) {
      throw new Error(`unexpected ASN.1 class ${tag.tagClass} (expected ${expected.tagClass})`);
    }
    if (expected.tagNumber !== undefined && tag.tagNumber !== expected.tagNumber) {
      throw new Error(`unexpected ASN.1 tag ${tag.tagNumber} (expected ${expected.tagNumber})`);
    }
    if (expected.constructed !== undefined && tag.constructed !== expected.constructed) {
      throw new Error(`unexpected ASN.1 constructed flag for tag ${tag.tagNumber}`);
    }
  }
  const { length, next } = readLength(buffer, tag.next);
  if (buffer.length < next + length) throw new Error('ASN.1 element exceeds the buffer');
  return {
    ...tag,
    value: buffer.subarray(next, next + length),
    headerLength: next - offset,
    next: next + length
  };
}

/**
 * Liest eine vorzeichenlose Ganzzahl aus einem INTEGER-/ENUMERATED-Inhalt.
 * Werte über Number.MAX_SAFE_INTEGER werden abgelehnt, um stillschweigende
 * Rundungsfehler zu vermeiden.
 *
 * @param {Buffer} value Inhalt des INTEGER/ENUMERATED
 * @returns {number}
 * @throws {Error} bei leerem Inhalt, negativer Kodierung oder Überlauf.
 */
function readUnsignedInteger(value) {
  if (!value.length) throw new Error('empty ASN.1 INTEGER');
  if (value[0] & 0x80) throw new Error('negative ASN.1 INTEGER not allowed here');
  let result = 0;
  for (const byte of value) {
    result = result * 256 + byte;
    if (!Number.isSafeInteger(result)) throw new Error('ASN.1 INTEGER exceeds the safe range');
  }
  return result;
}

/**
 * Sequentieller Leser über einen DER-Inhalt. Wird für SEQUENCE/SET-Inhalte
 * und für die Felder der KeyDescription verwendet.
 */
class DerReader {
  /** @param {Buffer} buffer DER-Puffer */
  constructor(buffer) {
    if (!Buffer.isBuffer(buffer)) throw new TypeError('DER input must be a Buffer');
    this.buffer = buffer;
    this.offset = 0;
  }

  /** @returns {number} noch nicht gelesene Bytes */
  get remaining() {
    return this.buffer.length - this.offset;
  }

  /** @returns {boolean} ob noch Daten vorhanden sind */
  hasMore() {
    return this.remaining > 0;
  }

  /**
   * Liest das nächste Element und rückt vor.
   * @param {object|null} [expected] Erwartung an Klasse/Tag/Konstruktion
   */
  readElement(expected = null) {
    const element = readElement(this.buffer, this.offset, expected);
    this.offset = element.next;
    return element;
  }

  /** Liest ein SEQUENCE-Element und gibt einen Leser über dessen Inhalt zurück. */
  readSequence() {
    return new DerReader(this.readElement({
      tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.SEQUENCE, constructed: true
    }).value);
  }

  /** Liest ein SET-Element und gibt einen Leser über dessen Inhalt zurück. */
  readSet() {
    return new DerReader(this.readElement({
      tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.SET, constructed: true
    }).value);
  }

  /** Liest ein INTEGER-Element als vorzeichenlose Zahl. */
  readInteger() {
    return readUnsignedInteger(this.readElement({
      tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.INTEGER
    }).value);
  }

  /** Liest ein ENUMERATED-Element als vorzeichenlose Zahl. */
  readEnumerated() {
    return readUnsignedInteger(this.readElement({
      tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.ENUMERATED
    }).value);
  }

  /** Liest ein BOOLEAN-Element (DER kanonisch: 0x00 = false, 0xFF = true). */
  readBoolean() {
    const value = this.readElement({
      tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.BOOLEAN
    }).value;
    if (value.length !== 1 || (value[0] !== 0x00 && value[0] !== 0xff)) {
      throw new Error('non-canonical ASN.1 BOOLEAN');
    }
    return value[0] === 0xff;
  }

  /** Liest ein OCTET STRING-Element. */
  readOctetString() {
    return this.readElement({
      tagClass: TAG_CLASS.UNIVERSAL, tagNumber: UNIVERSAL_TAG.OCTET_STRING
    }).value;
  }

  /**
   * Liest ein explizit getaggtes [n] EXPLICIT-Element: Der Inhalt des
   * Kontext-Tags ist genau ein weiteres DER-Element.
   * @param {number} tagNumber Nummer des Kontext-Tags
   */
  readExplicit(tagNumber) {
    const element = this.readElement({
      tagClass: TAG_CLASS.CONTEXT_SPECIFIC, tagNumber, constructed: true
    });
    return new DerReader(element.value);
  }

  /**
   * Liest ein implizit getaggtes [n] IMPLICIT-Element (primitiv) und gibt den
   * rohen Inhalt zurück – der eigentliche Datentyp steckt im Schema.
   * @param {number} tagNumber Nummer des Kontext-Tags
   */
  readImplicit(tagNumber) {
    return this.readElement({
      tagClass: TAG_CLASS.CONTEXT_SPECIFIC, tagNumber
    }).value;
  }
}

// -----------------------------------------------------------------------------
// Schreiber – ausschließlich für Tests und nachvollziehbare Testvektoren.
// -----------------------------------------------------------------------------

/** Kodiert eine DER-Länge (kurze oder lange Form, minimal). */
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

/** Kodiert ein DER-Element aus Tag-Byte(s) und Inhalt. */
function encodeElement(tagBytes, value) {
  const header = Buffer.isBuffer(tagBytes)
    ? tagBytes
    : Array.isArray(tagBytes) ? Buffer.from(tagBytes) : Buffer.from([tagBytes]);
  return Buffer.concat([header, encodeLength(value.length), value]);
}

/** Kodiert eine Tag-Nummer (ein- oder mehrbyteig) für Tests. */
function encodeHighTag(tagClass, constructed, tagNumber) {
  const first = (tagClass << 6) | (constructed ? CONSTRUCTED : 0);
  if (tagNumber < 31) return Buffer.from([first | tagNumber]);
  const bytes = [];
  let value = tagNumber;
  while (value > 0) {
    bytes.unshift(value & 0x7f);
    value = Math.floor(value / 128);
  }
  return Buffer.from([first | 0x1f, ...bytes.map((b, i) => (i < bytes.length - 1 ? b | 0x80 : b))]);
}

/** Kodiert eine vorzeichenlose Zahl als DER-INTEGER. */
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
  return encodeElement(UNIVERSAL_TAG.INTEGER, Buffer.from(bytes));
}

/** Kodiert eine Zahl als DER-ENUMERATED (gleicher Inhalt wie INTEGER). */
function encodeEnumerated(value) {
  const integerElement = encodeInteger(value);
  const content = readElement(integerElement, 0).value;
  return encodeElement(UNIVERSAL_TAG.ENUMERATED, content);
}

/** Kodiert einen DER-BOOLEAN (kanonisch 0xFF/0x00). */
function encodeBoolean(value) {
  return encodeElement(UNIVERSAL_TAG.BOOLEAN, Buffer.from([value ? 0xff : 0x00]));
}

/** Kodiert einen DER-OCTET STRING. */
function encodeOctetString(buffer) {
  return encodeElement(UNIVERSAL_TAG.OCTET_STRING, Buffer.from(buffer));
}

/** Kodiert eine DER-SEQUENCE aus bereits kodierten Elementen. */
function encodeSequence(...elements) {
  return encodeElement(UNIVERSAL_TAG.SEQUENCE | CONSTRUCTED, Buffer.concat(elements));
}

/** Kodiert ein DER-SET (Elemente werden nach DER aufsteigend sortiert). */
function encodeSet(...elements) {
  return encodeElement(UNIVERSAL_TAG.SET | CONSTRUCTED, Buffer.concat(elements.slice().sort(Buffer.compare)));
}

/** Kodiert ein explizit getaggtes [n] EXPLICIT-Element. */
function encodeExplicit(tagNumber, ...elements) {
  return encodeElement(encodeHighTag(TAG_CLASS.CONTEXT_SPECIFIC, true, tagNumber), Buffer.concat(elements));
}

/** Kodiert ein implizit getaggtes [n] IMPLICIT-Element um rohen Inhalt. */
function encodeImplicit(tagNumber, content, constructed = false) {
  return encodeElement(encodeHighTag(TAG_CLASS.CONTEXT_SPECIFIC, constructed, tagNumber), content);
}

module.exports = {
  TAG_CLASS,
  UNIVERSAL_TAG,
  readTag,
  readLength,
  readElement,
  readUnsignedInteger,
  DerReader,
  encodeLength,
  encodeElement,
  encodeHighTag,
  encodeInteger,
  encodeEnumerated,
  encodeBoolean,
  encodeOctetString,
  encodeSequence,
  encodeSet,
  encodeExplicit,
  encodeImplicit
};
