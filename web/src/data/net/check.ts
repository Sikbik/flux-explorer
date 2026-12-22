/**
 * Just enough validation to fail loudly when a server sends something other than the contract:
 * a check walks a value and throws at the first field that does not fit.
 */
import { SourceError } from "@/data/contract";

export type Check = (value: unknown, path: string) => void;

class Mismatch extends Error {}

function fail(path: string, expected: string, value: unknown): never {
  const got = value === null ? "null" : Array.isArray(value) ? "a list" : typeof value;
  throw new Mismatch(`${path || "the answer"} should be ${expected}, not ${got}`);
}

export const text: Check = (v, path) => {
  if (typeof v !== "string") fail(path, "a string", v);
};

export const flag: Check = (v, path) => {
  if (typeof v !== "boolean") fail(path, "true or false", v);
};

export const number: Check = (v, path) => {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "a number", v);
};

export const count: Check = (v, path) => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) fail(path, "a whole number", v);
};

export const amount: Check = (v, path) => {
  if (typeof v !== "string" || !/^-?\d+$/.test(v)) fail(path, "an amount in zatoshis as a string", v);
};

export const hash: Check = (v, path) => {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) fail(path, "64 hex digits", v);
};

export const oneOf =
  (...values: readonly string[]): Check =>
  (v, path) => {
    if (typeof v !== "string" || !values.includes(v)) fail(path, `one of ${values.join(", ")}`, v);
  };

export const nullable =
  (check: Check): Check =>
  (v, path) => {
    if (v !== null) check(v, path);
  };

/** The field may be missing. */
export const optional =
  (check: Check): Check =>
  (v, path) => {
    if (v !== undefined) check(v, path);
  };

export const list =
  (check: Check): Check =>
  (v, path) => {
    if (!Array.isArray(v)) fail(path, "a list", v);
    for (let i = 0; i < v.length; i++) check(v[i], `${path}[${i}]`);
  };

/** Every field of `T` needs a check, so a field added to the contract cannot be forgotten here. */
export function shape<T extends object>(fields: { [K in keyof Required<T>]: Check }): Check {
  const entries = Object.entries(fields) as [string, Check][];
  return (v, path) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail(path, "an object", v);
    for (const [key, check] of entries) check((v as Record<string, unknown>)[key], path ? `${path}.${key}` : key);
  };
}

/** Returns `value` as `T`, or throws a SourceError that names the first field that does not fit. */
export function expectShape<T>(check: Check, value: unknown, what: string): T {
  try {
    check(value, "");
  } catch (error) {
    if (!(error instanceof Mismatch)) throw error;
    throw new SourceError("invalid", `Unexpected ${what}: ${error.message}.`, { cause: error });
  }
  return value as T;
}
