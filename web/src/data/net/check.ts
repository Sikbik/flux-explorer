/**
 * Just enough validation to fail loudly when a server sends something other than the contract: a check
 * walks a value and throws at the first field that does not fit. It returns the value to use, which is the
 * one it was given unless the server writes something in another way than the contract (see `blankAsNull`).
 */
import { SourceError } from "@/data/contract";

export type Check = (value: unknown, path: string) => unknown;

class Mismatch extends Error {}

function fail(path: string, expected: string, value: unknown): never {
  const got = value === null ? "null" : Array.isArray(value) ? "a list" : typeof value;
  throw new Mismatch(`${path || "the answer"} should be ${expected}, not ${got}`);
}

export const text: Check = (v, path) => {
  if (typeof v !== "string") fail(path, "a string", v);
  return v;
};

export const flag: Check = (v, path) => {
  if (typeof v !== "boolean") fail(path, "true or false", v);
  return v;
};

export const number: Check = (v, path) => {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(path, "a number", v);
  return v;
};

export const count: Check = (v, path) => {
  if (!Number.isSafeInteger(v) || (v as number) < 0) fail(path, "a whole number", v);
  return v;
};

export const amount: Check = (v, path) => {
  if (typeof v !== "string" || !/^-?\d+$/.test(v)) fail(path, "an amount in zatoshis as a string", v);
  return v;
};

export const hash: Check = (v, path) => {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v)) fail(path, "64 hex digits", v);
  return v;
};

export const oneOf =
  (...values: readonly string[]): Check =>
  (v, path) => {
    if (typeof v !== "string" || !values.includes(v)) fail(path, `one of ${values.join(", ")}`, v);
    return v;
  };

export const nullable =
  (check: Check): Check =>
  (v, path) =>
    v === null ? null : check(v, path);

/** For a server that writes "" where the contract says null. */
export const blankAsNull =
  (check: Check): Check =>
  (v, path) =>
    v === "" ? null : check(v, path);

/** For a server that writes null where the contract says "". */
export const nullAsBlank =
  (check: Check): Check =>
  (v, path) =>
    v === null ? "" : check(v, path);

/** The field may be missing. */
export const optional =
  (check: Check): Check =>
  (v, path) =>
    v === undefined ? undefined : check(v, path);

export const list =
  (check: Check): Check =>
  (v, path) => {
    if (!Array.isArray(v)) fail(path, "a list", v);
    for (let i = 0; i < v.length; i++) {
      const item = check(v[i], `${path}[${i}]`);
      if (item !== v[i]) v[i] = item;
    }
    return v;
  };

/** Every field of `T` needs a check, so a field added to the contract cannot be forgotten here. */
export function shape<T extends object>(fields: { [K in keyof Required<T>]: Check }): Check {
  const entries = Object.entries(fields) as [string, Check][];
  return (v, path) => {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail(path, "an object", v);
    const object = v as Record<string, unknown>;
    for (const [key, check] of entries) {
      const field = check(object[key], path ? `${path}.${key}` : key);
      if (field !== object[key]) object[key] = field;
    }
    return v;
  };
}

/** Returns `value` as `T`, or throws a SourceError that names the first field that does not fit. */
export function expectShape<T>(check: Check, value: unknown, what: string): T {
  try {
    return check(value, "") as T;
  } catch (error) {
    if (!(error instanceof Mismatch)) throw error;
    throw new SourceError("invalid", `Unexpected ${what}: ${error.message}.`, { cause: error });
  }
}
