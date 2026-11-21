/**
 * @haemos/contracts — the shared contract between the API and the frontends.
 *
 * Everything here is consumed by `apps/api` (for runtime validation and
 * OpenAPI generation) and by both frontends (for types and form validation),
 * so there is exactly one definition of each shape (NFR-37, NFR-38).
 */

export * from './enums.js';
export * from './errors.js';
export * from './identifiers.js';
export * from './permissions.js';
export * from './roles.js';
export * from './pagination.js';
