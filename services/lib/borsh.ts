// The small slice of borsh the guard uses (little-endian ints, Option, fixed byte arrays).
export class Reader {
  private o = 0;
  private v: DataView;
  private b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  get offset() {
    return this.o;
  }
  private need(n: number) {
    if (this.o + n > this.b.length) throw new Error("borsh: unexpected end of data");
  }
  u8() {
    this.need(1);
    return this.b[this.o++];
  }
  bool() {
    return this.u8() !== 0;
  }
  u16() {
    this.need(2);
    const x = this.v.getUint16(this.o, true);
    this.o += 2;
    return x;
  }
  u32() {
    this.need(4);
    const x = this.v.getUint32(this.o, true);
    this.o += 4;
    return x;
  }
  u64(): bigint {
    this.need(8);
    const x = this.v.getBigUint64(this.o, true);
    this.o += 8;
    return x;
  }
  i64(): bigint {
    this.need(8);
    const x = this.v.getBigInt64(this.o, true);
    this.o += 8;
    return x;
  }
  u128(): bigint {
    return this.u64() | (this.u64() << 64n);
  }
  bytes(n: number): Uint8Array {
    this.need(n);
    const x = this.b.slice(this.o, this.o + n);
    this.o += n;
    return x;
  }
  optionU64(): bigint | null {
    return this.bool() ? this.u64() : null;
  }
  done() {
    if (this.o !== this.b.length) throw new Error(`borsh: ${this.b.length - this.o} trailing bytes`);
  }
}

export class Writer {
  private parts: number[] = [];
  u8(x: number) {
    this.parts.push(x & 0xff);
    return this;
  }
  bool(x: boolean) {
    return this.u8(x ? 1 : 0);
  }
  private le(x: bigint, n: number) {
    for (let i = 0; i < n; i++) this.parts.push(Number((x >> BigInt(8 * i)) & 0xffn));
    return this;
  }
  u16(x: number) {
    return this.le(BigInt(x), 2);
  }
  u32(x: number) {
    return this.le(BigInt(x), 4);
  }
  u64(x: bigint | number) {
    return this.le(BigInt(x), 8);
  }
  i64(x: bigint | number) {
    return this.le(BigInt.asUintN(64, BigInt(x)), 8);
  }
  u128(x: bigint | number) {
    return this.le(BigInt(x), 16);
  }
  bytes(b: Uint8Array) {
    this.parts.push(...b);
    return this;
  }
  optionU64(x: bigint | number | null | undefined) {
    if (x === null || x === undefined) return this.u8(0);
    return this.u8(1).u64(x);
  }
  finish(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}
