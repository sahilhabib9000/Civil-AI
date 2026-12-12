/**
 * Builds a parameterized exclusion for configured internal/admin email accounts.
 * The column expression must be a static SQL identifier supplied by application code.
 */
export function buildInternalAccountExclusion(emailColumn, emails) {
  if (typeof emailColumn !== "string" || !/^[a-zA-Z][a-zA-Z0-9_.]*$/.test(emailColumn)) {
    throw new TypeError("A safe static email column is required.");
  }
  const normalized = [...new Set(
    (Array.isArray(emails) ? emails : [])
      .filter(value => typeof value === "string")
      .map(value => value.trim().toLowerCase())
      .filter(Boolean)
  )];
  if (!normalized.length) return { sql: "1 = 1", bindings: [] };
  return {
    sql: `lower(${emailColumn}) NOT IN (${normalized.map(() => "?").join(", ")})`,
    bindings: normalized
  };
}
