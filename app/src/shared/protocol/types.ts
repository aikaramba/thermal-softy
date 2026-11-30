/** One byte position a parameter is written to: `(value >> shift) & 0xff` -> bytes[index]. */
export interface ParamByte {
  readonly index: number
  readonly shift: number
}

/** A parameter of a command, named after the variable the original app used. */
export interface ParamDef {
  readonly name: string
  readonly bytes: readonly ParamByte[]
}

/** A command definition extracted from the original app (see reverse/tools/gen_commands.py). */
export interface CommandDef {
  /** Name of the byte template in the original source. */
  readonly template: string
  /** Template bytes, before parameters and checksum are applied. */
  readonly bytes: readonly number[] | null
  readonly params: readonly ParamDef[]
  /** Assignments the generator could not classify (kept for manual porting). */
  readonly raw: readonly { readonly index: number; readonly expr: string }[]
  /** The original builder had control flow for this command; review before trusting. */
  readonly complex: boolean
}

/** A reply frame from the camera: `55 AA <len> <payload...> <xor> F0`. */
export interface Reply {
  /** The whole frame, including header and trailer. */
  readonly raw: Uint8Array
  /** `true` for the 6-byte acknowledgement `55 AA 01 00 01 F0`. */
  readonly isAck: boolean
  /** Page/sub of a query reply (bytes 3 and 4), if present. */
  readonly page?: number
  readonly sub?: number
}
