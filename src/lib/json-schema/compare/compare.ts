import type {
  JSONSchema7Type as SchemaValue,
  JSONSchema7TypeName as SchemaType,
  JSONSchema7Definition,
  JSONSchema7,
  JSONSchema7Object,
} from "json-schema";

import {
  createArrayComparator,
  createDeduplicator,
  isArrayEmpty,
} from "../../array.ts";
import { weakMemoize } from "../../memoize.ts";
import { isRecordEmpty } from "../../object.ts";
import { type Comparator, ascComparator } from "../../ord.ts";
import { isAllowAnySchema, isSchemaObject } from "../json-schema.ts";

const zero = () => 0;
const isUndefined = <T>(v: T | undefined): v is undefined => v === undefined;

type SchemaPrimitiveTypeExceptNullType = Extract<
  SchemaType,
  "string" | "number" | "boolean"
>;
type SchemaPrimitiveTypeExceptNull = string | number | boolean;

const isSchemaPrimitiveExceptNull = (
  value: Exclude<SchemaValue, null>
): value is SchemaPrimitiveTypeExceptNull => typeof value !== "object";

const PRIMITIVE_TYPE_ORDER: Record<
  SchemaPrimitiveTypeExceptNullType,
  0 | 1 | 2
> = {
  boolean: 0,
  number: 1,
  string: 2,
};

function compareSchemaPrimitive(
  a: SchemaPrimitiveTypeExceptNull,
  b: SchemaPrimitiveTypeExceptNull
) {
  const ta = typeof a as SchemaPrimitiveTypeExceptNullType;
  const tb = typeof b as SchemaPrimitiveTypeExceptNullType;
  return ta === tb
    ? ascComparator(a, b)
    : PRIMITIVE_TYPE_ORDER[ta] - PRIMITIVE_TYPE_ORDER[tb];
}

function createCmpMatcher<T, E extends T>(
  isEmpty: (v: T) => v is E,
  compare: Comparator<Exclude<T, E>>,
  compareEmpty: Comparator<E> = zero
) {
  return (a: T, b: T) => {
    if (a === b) {
      return 0;
    }
    if (isEmpty(a)) {
      if (isEmpty(b)) {
        return compareEmpty(a, b);
      }
      return -1;
    }
    if (isEmpty(b)) {
      return 1;
    }
    return compare(a as Exclude<T, E>, b as Exclude<T, E>);
  };
}

function createOptionalComparator<T>(compare: Comparator<T>) {
  return createCmpMatcher<T | undefined, undefined>(isUndefined, compare);
}

function createNarrowingOptionalComparator<T, E extends T>(
  isEmpty: (v: T) => v is E,
  compare: Comparator<Exclude<T, E | undefined>>
) {
  return createCmpMatcher<T | undefined, E | undefined>(
    (v: T | undefined): v is undefined | E => v === undefined || isEmpty(v),
    compare
  );
}

function createArrayOrItemComparator<T, T1>(
  compare: Comparator<T>,
  compareArray: Comparator<T1[]>
) {
  return createCmpMatcher<T | T1[], T1[]>(Array.isArray, compare, compareArray);
}

function createRecordsWithEmptyDefaultComparator<R extends Record<string, any>>(
  compare: Comparator<R>
) {
  return (a: R | undefined, b: R | undefined) => {
    if (a === b) {
      return 0;
    }
    if (a === undefined) {
      return b === undefined || isRecordEmpty(b) ? 0 : -1;
    }
    if (b === undefined) {
      return isRecordEmpty(a) ? 0 : 1;
    }
    // Both records are present, so the record comparator already orders
    // empty and non-empty records correctly.
    return compare(a, b);
  };
}

const compareOptionalSameTypeSchemaPrimitives =
  createOptionalComparator(ascComparator);

const compareNumbersWithZeroDefault = createNarrowingOptionalComparator(
  (v: number): v is 0 => v === 0,
  (a, b) => a - b
);

export interface ComparatorOptions {
  deduplicationCache?: WeakMap<any[], any[]>;
  sortedKeysCache?: WeakMap<Record<string, any>, string[]>;
}

export function createComparator({
  deduplicationCache = new WeakMap(),
  sortedKeysCache = new WeakMap(),
}: ComparatorOptions = {}) {
  const getSortedKeys = weakMemoize(sortedKeysCache, (obj) =>
    Object.keys(obj).sort()
  );

  function createRecordsComparator<R extends Record<string, any>>(
    compare: <K extends keyof R>(a: R[K], b: R[K]) => number
  ) {
    return (a: R, b: R) => {
      const aKeys = getSortedKeys(a);
      const bKeys = getSortedKeys(b);
      const l = Math.min(aKeys.length, bKeys.length);
      for (let i = 0; i < l; i++) {
        const cmp = ascComparator(aKeys[i]!, bKeys[i]!);
        if (cmp !== 0) {
          return cmp;
        }
      }
      if (aKeys.length !== bKeys.length) {
        return aKeys.length - bKeys.length;
      }
      for (let i = 0; i < l; i++) {
        const key = aKeys[i]!;
        // Sorted keys come from `Object.keys`, so reads are always own keys.
        // The cache assumes record keys do not change after the first
        // comparison.
        const cmp = compare(a[key], b[key]);
        if (cmp !== 0) {
          return cmp;
        }
      }
      return 0;
    };
  }

  function createArrayComparatorWithDeduplication<T>(compare: Comparator<T>) {
    const cmp = createArrayComparator(compare);
    const deduplicate = weakMemoize(
      deduplicationCache as WeakMap<T[], T[]>,
      // NOTE: Always sort output
      createDeduplicator(compare, { threshold: 0 })
    );
    return (a: T[], b: T[]) => cmp(deduplicate(a), deduplicate(b));
  }

  const compareArrayOfSameTypePrimitivesWithDeduplication =
    createArrayComparatorWithDeduplication(ascComparator);

  function compareSchemaObjectsSortedKeys(
    a: JSONSchema7,
    b: JSONSchema7,
    aKeys: (keyof JSONSchema7)[],
    bKeys: (keyof JSONSchema7)[]
  ): number {
    const al = aKeys.length;
    const bl = bKeys.length;
    let ai = 0;
    let bi = 0;
    while (ai < al && bi < bl) {
      const ak = aKeys[ai]!;
      const bk = bKeys[bi]!;
      let key: keyof JSONSchema7;
      let av: JSONSchema7[keyof JSONSchema7] | undefined;
      let bv: JSONSchema7[keyof JSONSchema7] | undefined;
      if (ak === bk) {
        key = ak;
        ai++;
        bi++;
        av = a[key];
        bv = b[key];
      } else if (ak < bk) {
        key = ak;
        ai++;
        av = a[key];
        bv = undefined;
      } else {
        key = bk;
        bi++;
        av = undefined;
        bv = b[key];
      }
      if (av === bv) {
        continue;
      }
      // `COMPARATORS` has a null prototype, so inherited keys cannot leak in.
      const cmp = COMPARATORS[key] ?? compareOptionalSchemaValues;
      const d = cmp(av as undefined, bv as undefined);
      if (d !== 0) {
        return d;
      }
    }
    while (ai < al) {
      const key = aKeys[ai++]!;
      const av = a[key];
      if (av === undefined) {
        continue;
      }
      // `COMPARATORS` has a null prototype, so inherited keys cannot leak in.
      const cmp = COMPARATORS[key] ?? compareOptionalSchemaValues;
      const d = cmp(av as unknown as undefined, undefined);
      if (d !== 0) {
        return d;
      }
    }
    while (bi < bl) {
      const key = bKeys[bi++]!;
      const bv = b[key];
      if (bv === undefined) {
        continue;
      }
      // `COMPARATORS` has a null prototype, so inherited keys cannot leak in.
      const cmp = COMPARATORS[key] ?? compareOptionalSchemaValues;
      const d = cmp(undefined, bv as unknown as undefined);
      if (d !== 0) {
        return d;
      }
    }
    return 0;
  }

  function compareSchemaDefinitions(
    a: JSONSchema7Definition,
    b: JSONSchema7Definition
  ) {
    if (a === b) {
      return 0;
    }
    if (isSchemaObject(a)) {
      if (isSchemaObject(b)) {
        const aKeys = Object.keys(a) as (keyof JSONSchema7)[];
        const bKeys = Object.keys(b) as (keyof JSONSchema7)[];
        const al = aKeys.length;
        const bl = bKeys.length;
        // The common case has both schemas in the same key order. Compare
        // values while checking the keys so this path walks each key once.
        if (al === bl) {
          let i = 0;
          let valueDiff = 0;
          for (; i < al; i++) {
            const key = aKeys[i]!;
            if (key !== bKeys[i]) {
              break;
            }
            if (valueDiff !== 0) {
              continue;
            }
            const av = a[key];
            const bv = b[key];
            if (av === bv) {
              continue;
            }
            // `COMPARATORS` has a null prototype, so inherited keys cannot
            // leak in.
            const cmp = COMPARATORS[key] ?? compareOptionalSchemaValues;
            valueDiff = cmp(av as undefined, bv as undefined);
          }
          if (i === al) {
            return valueDiff;
          }
        }
        aKeys.sort();
        bKeys.sort();
        return compareSchemaObjectsSortedKeys(a, b, aKeys, bKeys);
      }
      return b === true && isRecordEmpty(a) ? 0 : 1;
    }
    if (isSchemaObject(b)) {
      return a === true && isRecordEmpty(b) ? 0 : -1;
    }
    return ascComparator(a, b);
  }

  const compareOptionalSchemaValues =
    createOptionalComparator(compareSchemaValues);

  const compareNonNullSchemaValue = createCmpMatcher(
    isSchemaPrimitiveExceptNull,
    createArrayOrItemComparator(
      createRecordsComparator<JSONSchema7Object>(compareOptionalSchemaValues),
      createArrayComparator(compareSchemaValues)
    ),
    compareSchemaPrimitive
  );

  function compareSchemaValues(a: SchemaValue, b: SchemaValue): number {
    if (a === b) {
      return 0;
    }
    if (a === null) {
      return -1;
    }
    if (b === null) {
      return 1;
    }
    return compareNonNullSchemaValue(a, b);
  }

  const compareOptionalSchemaDefinitions = createOptionalComparator(
    compareSchemaDefinitions
  );

  const compareRecordOfOptionalSchemasWithEmptyRecordDefault =
    createRecordsWithEmptyDefaultComparator(
      createRecordsComparator<Record<string, JSONSchema7Definition>>(
        compareOptionalSchemaDefinitions
      )
    );

  const compareOptionalArrayOfSchemasWithDeduplication =
    createOptionalComparator(
      createArrayComparatorWithDeduplication(compareSchemaDefinitions)
    );

  const compareSchemaDefinitionsWithEmptyDefinitionDefault =
    createNarrowingOptionalComparator(
      isAllowAnySchema,
      compareSchemaDefinitions
    );

  // A null prototype makes plain keyed reads safe: schema keys such as
  // `constructor` must not resolve to inherited members.
  const COMPARATORS: {
    [K in keyof JSONSchema7]-?: Comparator<JSONSchema7[K]>;
  } = Object.assign(Object.create(null), {
    $id: compareOptionalSameTypeSchemaPrimitives,
    $comment: compareOptionalSameTypeSchemaPrimitives,
    $defs: compareRecordOfOptionalSchemasWithEmptyRecordDefault,
    $ref: compareOptionalSameTypeSchemaPrimitives,
    $schema: compareOptionalSameTypeSchemaPrimitives,
    const: compareOptionalSchemaValues,
    contains: compareOptionalSchemaDefinitions,
    contentEncoding: compareOptionalSameTypeSchemaPrimitives,
    contentMediaType: compareOptionalSameTypeSchemaPrimitives,
    default: compareOptionalSchemaValues,
    definitions: compareRecordOfOptionalSchemasWithEmptyRecordDefault,
    description: compareOptionalSameTypeSchemaPrimitives,
    else: compareOptionalSchemaDefinitions,
    examples: compareOptionalSchemaValues,
    exclusiveMaximum: compareOptionalSameTypeSchemaPrimitives,
    exclusiveMinimum: compareOptionalSameTypeSchemaPrimitives,
    format: compareOptionalSameTypeSchemaPrimitives,
    if: compareOptionalSchemaDefinitions,
    maximum: compareOptionalSameTypeSchemaPrimitives,
    maxItems: compareOptionalSameTypeSchemaPrimitives,
    maxLength: compareOptionalSameTypeSchemaPrimitives,
    maxProperties: compareOptionalSameTypeSchemaPrimitives,
    minimum: compareOptionalSameTypeSchemaPrimitives,
    multipleOf: compareOptionalSameTypeSchemaPrimitives,
    not: compareOptionalSchemaDefinitions,
    pattern: compareOptionalSameTypeSchemaPrimitives,
    propertyNames: compareOptionalSchemaDefinitions,
    readOnly: compareOptionalSameTypeSchemaPrimitives,
    then: compareOptionalSchemaDefinitions,
    title: compareOptionalSameTypeSchemaPrimitives,
    writeOnly: compareOptionalSameTypeSchemaPrimitives,
    uniqueItems: createNarrowingOptionalComparator(
      (v): v is false => v === false,
      zero
    ),
    minLength: compareNumbersWithZeroDefault,
    minItems: compareNumbersWithZeroDefault,
    minProperties: compareNumbersWithZeroDefault,
    required: createNarrowingOptionalComparator(
      isArrayEmpty,
      compareArrayOfSameTypePrimitivesWithDeduplication
    ),
    enum: createNarrowingOptionalComparator(
      isArrayEmpty,
      createArrayComparatorWithDeduplication(compareSchemaValues)
    ),
    type: createOptionalComparator((a, b) => {
      const isAArr = Array.isArray(a);
      const isBArr = Array.isArray(b);
      if (!isAArr && !isBArr) {
        return ascComparator(a, b);
      }
      return compareArrayOfSameTypePrimitivesWithDeduplication(
        isAArr ? a : [a],
        isBArr ? b : [b]
      );
    }),
    items: createNarrowingOptionalComparator(
      (v): v is true | JSONSchema7 => !Array.isArray(v) && isAllowAnySchema(v),
      createArrayOrItemComparator(
        compareSchemaDefinitions,
        createArrayComparator(compareSchemaDefinitions)
      )
    ),
    anyOf: compareOptionalArrayOfSchemasWithDeduplication,
    allOf: compareOptionalArrayOfSchemasWithDeduplication,
    oneOf: compareOptionalArrayOfSchemasWithDeduplication,
    properties: compareRecordOfOptionalSchemasWithEmptyRecordDefault,
    patternProperties: compareRecordOfOptionalSchemasWithEmptyRecordDefault,
    additionalProperties: compareSchemaDefinitionsWithEmptyDefinitionDefault,
    additionalItems: compareSchemaDefinitionsWithEmptyDefinitionDefault,
    dependencies: createRecordsWithEmptyDefaultComparator(
      createRecordsComparator(
        createOptionalComparator(
          createArrayOrItemComparator(
            compareSchemaDefinitions,
            compareArrayOfSameTypePrimitivesWithDeduplication
          )
        )
      )
    ),
  } satisfies {
    [K in keyof JSONSchema7]-?: Comparator<JSONSchema7[K]>;
  });

  return {
    compareSchemaValues,
    compareSchemaDefinitions,
  };
}
