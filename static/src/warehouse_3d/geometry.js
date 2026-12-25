/** Geometry shared by the 2D designer and the 3D scene. Everything is in metres. */

const EPSILON = 0.001;
export const MIN_AISLE = 1.2;

export function isRotated(rack) {
    return rack.rotation === "90" || rack.rotation === "270";
}

/** Footprint seen from above: {x, y, w, d}. */
export function rackRect(rack) {
    const length = rack.bays * rack.cell_width;
    return isRotated(rack)
        ? { x: rack.pos_x, y: rack.pos_y, w: rack.cell_depth, d: length }
        : { x: rack.pos_x, y: rack.pos_y, w: length, d: rack.cell_depth };
}

export function zoneRect(zone) {
    return { x: zone.pos_x, y: zone.pos_y, w: zone.width, d: zone.depth };
}

/** Centre and size of a cell, in scene axes (x right, y up, z towards the docks). */
export function cellBox(rack, level, bay) {
    const rect = rackRect(rack);
    const reversed = rack.rotation === "180" || rack.rotation === "270";
    const offset = ((reversed ? rack.bays - bay : bay - 1) + 0.5) * rack.cell_width;
    const y = (level - 0.5) * rack.cell_height;
    return isRotated(rack)
        ? {
              center: [rect.x + rect.w / 2, y, rect.y + offset],
              size: [rack.cell_depth, rack.cell_height, rack.cell_width],
          }
        : {
              center: [rect.x + offset, y, rect.y + rect.d / 2],
              size: [rack.cell_width, rack.cell_height, rack.cell_depth],
          };
}

export function overlaps(a, b) {
    return (
        a.x < b.x + b.w - EPSILON &&
        b.x < a.x + a.w - EPSILON &&
        a.y < b.y + b.d - EPSILON &&
        b.y < a.y + a.d - EPSILON
    );
}

export function contains(outer, inner) {
    return (
        inner.x >= outer.x - EPSILON &&
        inner.y >= outer.y - EPSILON &&
        inner.x + inner.w <= outer.x + outer.w + EPSILON &&
        inner.y + inner.d <= outer.y + outer.d + EPSILON
    );
}

/** Gap between two rectangles facing each other, or null if they do not. */
export function facingGap(a, b) {
    const gapX = Math.max(b.x - a.x - a.w, a.x - b.x - b.w);
    const gapY = Math.max(b.y - a.y - a.d, a.y - b.y - b.d);
    if (gapX < -EPSILON && gapY >= -EPSILON) {
        return Math.max(gapY, 0);
    }
    if (gapY < -EPSILON && gapX >= -EPSILON) {
        return Math.max(gapX, 0);
    }
    return null;
}

export function zoneLabel(zone) {
    return zone.code ? `${zone.code} · ${zone.name}` : zone.name;
}
