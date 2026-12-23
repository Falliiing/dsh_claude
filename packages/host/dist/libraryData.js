export const MAX_LIBRARY_ROWS = 10000;
const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const validId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value);
function validField(key, value) {
    if (key === 'deleted')
        return typeof value === 'boolean';
    if (key === 'group')
        return typeof value === 'string' && value.length <= 1024 && !value.includes('\0');
    return (key === 'project' || key === 'parent') && validId(value);
}
function emptyRows() { return Object.create(null); }
// Each placement has at most one parent. Visit every edge once, even for
// imports where the deepest child is listed first. Never break a durable edge.
function checkHierarchy(rows, durable) {
    const finished = new Set();
    for (const start of Object.keys(rows)) {
        if (finished.has(start))
            continue;
        const path = new Map();
        let cursor = start;
        while (cursor && !finished.has(cursor)) {
            const cycle = path.get(cursor);
            if (cycle !== undefined) {
                if (!durable)
                    throw Error('Cyclic session nesting');
                const broken = Array.from(path.keys()).slice(cycle).find(id => !durable[id]?.parent);
                if (!broken)
                    throw Error('Cyclic session nesting');
                const next = { ...rows[broken] };
                delete next.parent;
                if (Object.keys(next).length)
                    rows[broken] = next;
                else
                    delete rows[broken];
                break;
            }
            path.set(cursor, path.size);
            cursor = rows[cursor]?.parent;
        }
        for (const id of path.keys())
            finished.add(id);
    }
}
/** Strict route and durable-boundary validation. */
export function parseLibrary(input) {
    if (!object(input) || Object.keys(input).length > MAX_LIBRARY_ROWS)
        throw Error('Invalid session organization');
    const rows = emptyRows();
    for (const [id, value] of Object.entries(input)) {
        if (!validId(id) || !object(value) || !Object.entries(value).every(([key, field]) => validField(key, field))) {
            throw Error('Invalid session organization entry');
        }
        rows[id] = { ...value };
    }
    checkHierarchy(rows);
    return rows;
}
/** Preserve the pre-existing tolerant browser-storage behavior for legacy rows. */
export function readLegacyLibrary(input) {
    if (!object(input))
        return emptyRows();
    const rows = emptyRows();
    for (const [id, value] of Object.entries(input).slice(0, MAX_LIBRARY_ROWS)) {
        if (!validId(id) || !object(value))
            continue;
        const placement = {};
        for (const [key, field] of Object.entries(value)) {
            if (validField(key, field))
                Object.assign(placement, { [key]: field });
        }
        if (Object.keys(placement).length)
            rows[id] = placement;
    }
    // Old browser data is not authoritative enough to reject DSH startup. Drop
    // only nesting links that would make the imported hierarchy cyclic.
    checkHierarchy(rows, emptyRows());
    return rows;
}
export function parseChange(input) {
    if (!object(input) || !validId(input.id) ||
        Object.keys(input).some(key => !['id', 'patch', 'opId'].includes(key)) ||
        !Object.prototype.hasOwnProperty.call(input, 'patch') ||
        (Object.prototype.hasOwnProperty.call(input, 'opId') &&
            (typeof input.opId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(input.opId)))) {
        throw Error('Invalid session organization change');
    }
    const opId = typeof input.opId === 'string' ? input.opId : undefined;
    if (input.patch === null)
        return { id: input.id, patch: null, ...(opId ? { opId } : {}) };
    if (!object(input.patch) || !Object.entries(input.patch).every(([key, value]) => value === null ? ['project', 'group', 'parent', 'deleted'].includes(key) : validField(key, value))) {
        throw Error('Invalid session organization change');
    }
    return { id: input.id, patch: input.patch, ...(opId ? { opId } : {}) };
}
export function parseChanges(input) {
    if (!Array.isArray(input) || input.length > MAX_LIBRARY_ROWS)
        throw Error('Invalid session organization changes');
    return input.map(parseChange);
}
export function applyChanges(base, changes) {
    const rows = Object.assign(emptyRows(), base);
    for (const { id, patch } of changes) {
        if (patch === null) {
            delete rows[id];
            for (const [child, row] of Object.entries(rows)) {
                if (row.parent !== id)
                    continue;
                const next = { ...row };
                delete next.parent;
                if (Object.keys(next).length)
                    rows[child] = next;
                else
                    delete rows[child];
            }
            continue;
        }
        const next = { ...rows[id] };
        for (const [key, value] of Object.entries(patch)) {
            if (value === null)
                delete next[key];
            else
                Object.assign(next, { [key]: value });
        }
        if (Object.keys(next).length)
            rows[id] = next;
        else
            delete rows[id];
    }
    return parseLibrary(rows);
}
/** Merge legacy browser fields only where the durable DSH record has none. */
export function mergeLegacyRows(current, legacy) {
    const rows = Object.assign(emptyRows(), legacy);
    for (const [id, placement] of Object.entries(current)) {
        rows[id] = { ...legacy[id], ...placement };
    }
    // Current DSH parent links win. Remove only legacy links needed to avoid a
    // cycle with durable records written before migration completed.
    checkHierarchy(rows, current);
    return parseLibrary(rows);
}
//# sourceMappingURL=libraryData.js.map