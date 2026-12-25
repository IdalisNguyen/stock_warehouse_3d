import { _t } from "@web/core/l10n/translation";
import { ConfirmationDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { RecordSelector } from "@web/core/record_selectors/record_selector";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { clamp } from "@web/core/utils/numbers";
import { useSetupAction } from "@web/search/action_hook";
import { standardActionServiceProps } from "@web/webclient/actions/action_service";
import {
    Component, markRaw, onMounted, onWillStart, useEffect, useExternalListener, useRef, useState,
} from "@odoo/owl";
import {
    contains, facingGap, isRotated, MIN_AISLE, overlaps, rackRect, zoneLabel, zoneRect,
} from "./geometry";
import { WarehouseCanvas } from "./warehouse_canvas";

const SNAP = 0.25;
const PIXELS_PER_METRE = 50; // at 100 %
const PADDING = 1; // metres around the floor
const MAX_BAYS = 200;
const MAX_LEVELS = 50;

const snap = (value) => Math.round(value / SNAP) * SNAP;
const round = (value) => Math.round(value * 1000) / 1000;

export class LayoutDesigner extends Component {
    static template = "stock_warehouse_3d.LayoutDesigner";
    static components = { RecordSelector, WarehouseCanvas };
    static props = { ...standardActionServiceProps };

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.dialog = useService("dialog");
        this.notification = useService("notification");
        this.svgRef = useRef("svg");
        this.scrollRef = useRef("scroll");
        this.zoneTypes = [
            { id: "storage", label: _t("Storage") },
            { id: "cold", label: _t("Cold Storage") },
            { id: "quarantine", label: _t("Quarantine") },
            { id: "floor", label: _t("Floor Area") },
            { id: "lane", label: _t("Walkway") },
            { id: "door", label: _t("Dock Door") },
        ];
        this.codeFormats = [
            { id: "level_bay", label: _t("Rack-Level-Bay (A01-2-3)") },
            { id: "padded", label: _t("Rack-Level-Bay, two digits (A01-02-03)") },
            { id: "bay_level", label: _t("Rack-Bay-Level (A01-3-2)") },
        ];
        this.tools = [
            { id: "zone", label: _t("Add Zone"), icon: "fa-object-group" },
            { id: "rack", label: _t("Add Rack"), icon: "fa-th" },
            { id: "door", label: _t("Add Door"), icon: "fa-sign-out" },
        ];
        this.padding = PADDING;
        this.nextKey = 1;
        this.state = useState({
            warehouses: [],
            warehouseId: false,
            multiLocations: true,
            floor: { width: 1, depth: 1 },
            codeFormat: "level_bay",
            zones: [],
            racks: [],
            selected: null, // key of a zone or rack
            tool: null,
            draft: null, // rectangle being drawn
            mode: "2d",
            preview: null,
            zoom: 1,
            dirty: false,
            saving: false,
        });

        onWillStart(() => this.load(this.props.action.params?.warehouse_id || false));
        onMounted(() => this.fitZoom());
        // Fit again when coming back from the preview
        useEffect(
            (mode) => {
                if (mode === "2d") {
                    this.fitZoom();
                }
            },
            () => [this.state.mode]
        );
        useExternalListener(window, "keydown", (ev) => this.onKeydown(ev));
        useSetupAction({
            beforeLeave: () => this.confirmDiscard(),
            beforeUnload: (ev) => {
                if (this.state.dirty) {
                    ev.preventDefault();
                    ev.returnValue = "";
                }
            },
        });
    }

    // ---------------------------------------------------------------- data

    async load(warehouseId) {
        this.setLayout(await this.orm.call("stock.warehouse", "get_3d_layout", [warehouseId]));
    }

    setLayout(layout) {
        const withKey = (kind) => (item) => ({ ...item, key: `${kind}${this.nextKey++}` });
        Object.assign(this.state, {
            warehouses: layout.warehouses,
            warehouseId: layout.warehouse_id,
            canEdit: layout.can_edit,
            multiLocations: layout.multi_locations,
            floor: { ...layout.floor },
            codeFormat: layout.code_format || "level_bay",
            zones: layout.zones.map(withKey("zone")),
            racks: layout.racks.map(withKey("rack")),
            selected: null,
            tool: null,
            dirty: false,
        });
        this.deletedZoneIds = [];
        this.deletedRackIds = [];
    }

    confirmDiscard() {
        if (!this.state.dirty) {
            return true;
        }
        return new Promise((resolve) => {
            this.dialog.add(
                ConfirmationDialog,
                {
                    title: _t("Unsaved layout"),
                    body: _t("Your changes to the layout have not been saved. Discard them?"),
                    confirmLabel: _t("Discard changes"),
                    confirm: () => {
                        this.state.dirty = false;
                        resolve(true);
                    },
                    cancelLabel: _t("Keep editing"),
                    cancel: () => resolve(false),
                },
                { onClose: () => resolve(false) }
            );
        });
    }

    async onWarehouseChange(ev) {
        const select = ev.target;
        if (await this.confirmDiscard()) {
            await this.load(parseInt(select.value));
            this.state.mode = "2d";
            this.fitZoom();
        } else {
            select.value = this.state.warehouseId;
        }
    }

    async save() {
        const blocking = this.checks.filter((check) => check.level === "error");
        if (blocking.length) {
            this.notification.add(blocking[0].message, {
                type: "danger",
                title: _t("The layout cannot be saved"),
            });
            if (blocking[0].key) {
                this.select(blocking[0].key);
            }
            return;
        }
        const strip = ({ key, ...item }) => item;
        this.state.saving = true;
        try {
            const layout = await this.orm.call("stock.warehouse", "save_3d_layout", [
                [this.state.warehouseId],
                {
                    floor: { ...this.state.floor },
                    code_format: this.state.codeFormat,
                    zones: this.state.zones.map(strip),
                    racks: this.state.racks.map(strip),
                    deleted_zone_ids: this.deletedZoneIds,
                    deleted_rack_ids: this.deletedRackIds,
                },
            ]);
            this.setLayout(layout);
            this.notification.add(
                _t("Layout saved, %s cell locations are ready.", this.counts.cells),
                { type: "success" }
            );
        } finally {
            this.state.saving = false;
        }
    }

    openMap() {
        this.action.doAction({
            type: "ir.actions.client",
            tag: "warehouse_3d_map",
            name: _t("3D Warehouse Map"),
            params: { warehouse_id: this.state.warehouseId },
        });
    }

    // ---------------------------------------------------------------- derived values

    get counts() {
        const { zones, racks } = this.state;
        return {
            zones: zones.filter((zone) => !["lane", "door"].includes(zone.zone_type)).length,
            racks: racks.length,
            cells: racks.reduce((sum, rack) => sum + rack.bays * rack.levels, 0),
            doors: zones.filter((zone) => zone.zone_type === "door").length,
        };
    }

    get scale() {
        return this.state.zoom * PIXELS_PER_METRE;
    }

    get svgSize() {
        const { width, depth } = this.state.floor;
        return {
            width: (width + 2 * PADDING) * this.scale,
            height: (depth + 2 * PADDING) * this.scale,
            viewBox: `${-PADDING} ${-PADDING} ${width + 2 * PADDING} ${depth + 2 * PADDING}`,
        };
    }

    get selectedZone() {
        return this.state.zones.find((zone) => zone.key === this.state.selected);
    }

    get selectedRack() {
        return this.state.racks.find((rack) => rack.key === this.state.selected);
    }

    /** Zone containing the centre of a rack. */
    zoneOf(rack) {
        const rect = rackRect(rack);
        const centre = { x: rect.x + rect.w / 2, y: rect.y + rect.d / 2, w: 0, d: 0 };
        return this.state.zones.find(
            (zone) => !["lane", "door"].includes(zone.zone_type) && contains(zoneRect(zone), centre)
        );
    }

    /** Objects as displayed in the list: racks are listed under their zone. */
    get tree() {
        const byZone = new Map(this.state.zones.map((zone) => [zone.key, []]));
        const orphans = [];
        for (const rack of this.state.racks) {
            const zone = this.zoneOf(rack);
            (zone ? byZone.get(zone.key) : orphans).push(rack);
        }
        const rackRow = (rack) => ({
            key: rack.key,
            label: _t("Rack %s", rack.name),
            info: _t("%(levels)s levels × %(bays)s bays", { levels: rack.levels, bays: rack.bays }),
            type: "rack",
            nested: true,
        });
        const rows = this.state.zones.flatMap((zone) => [
            { key: zone.key, label: zoneLabel(zone), info: this.zoneInfo(zone), type: zone.zone_type },
            ...byZone.get(zone.key).map(rackRow),
        ]);
        return [...rows, ...orphans.map((rack) => ({ ...rackRow(rack), nested: false }))];
    }

    zoneInfo(zone) {
        const count = this.state.racks.filter((rack) => this.zoneOf(rack) === zone).length;
        const label = this.zoneTypes.find((type) => type.id === zone.zone_type).label;
        return count ? _t("%(type)s · %(count)s racks", { type: label, count }) : label;
    }

    zoneLabel(zone) {
        return zoneLabel(zone);
    }

    rackShape(rack) {
        const rect = rackRect(rack);
        const separators = [];
        for (let bay = 1; bay < rack.bays; bay++) {
            const offset = bay * rack.cell_width;
            separators.push(
                isRotated(rack)
                    ? { x1: rect.x, x2: rect.x + rect.w, y1: rect.y + offset, y2: rect.y + offset }
                    : { x1: rect.x + offset, x2: rect.x + offset, y1: rect.y, y2: rect.y + rect.d }
            );
        }
        return { ...rect, separators, cx: rect.x + rect.w / 2, cy: rect.y + rect.d / 2 };
    }

    get firstCellCode() {
        const rack = this.selectedRack || this.state.racks[0];
        const name = rack?.name || "A01";
        return {
            level_bay: `${name}-2-3`,
            padded: `${name}-02-03`,
            bay_level: `${name}-3-2`,
        }[this.state.codeFormat];
    }

    /** Problems of the layout; those of level "error" prevent saving. */
    get checks() {
        const { zones, racks, floor } = this.state;
        const checks = [];
        const add = (level, key, message) => checks.push({ id: checks.length, level, key, message });
        const ground = { x: 0, y: 0, w: floor.width, d: floor.depth };
        const names = new Set();
        const rects = new Map(racks.map((rack) => [rack, rackRect(rack)]));
        const areas = zones.filter((zone) => !["lane", "door"].includes(zone.zone_type));

        for (const zone of zones) {
            if (!zone.name.trim()) {
                add("error", zone.key, _t("A zone has no name."));
            }
            if (!contains(ground, zoneRect(zone))) {
                add("warning", zone.key, _t("%s is partly outside the floor.", zoneLabel(zone)));
            }
        }
        areas.forEach((zone, index) => {
            for (const other of areas.slice(index + 1)) {
                if (overlaps(zoneRect(zone), zoneRect(other))) {
                    add("warning", zone.key, _t("Zones %(a)s and %(b)s overlap.", {
                        a: zoneLabel(zone), b: zoneLabel(other),
                    }));
                }
            }
        });
        racks.forEach((rack, index) => {
            const name = rack.name.trim();
            if (!name) {
                add("error", rack.key, _t("A rack has no code."));
            } else if (names.has(name)) {
                add("error", rack.key, _t("Rack code %s is used twice.", name));
            }
            names.add(name);
            const rect = rects.get(rack);
            if (!contains(ground, rect)) {
                add("warning", rack.key, _t("Rack %s is partly outside the floor.", name));
            } else if (!areas.some((zone) => contains(zoneRect(zone), rect))) {
                add("warning", rack.key, _t("Rack %s is not entirely inside a zone.", name));
            }
            for (const other of racks.slice(index + 1)) {
                if (overlaps(rect, rects.get(other))) {
                    add("error", rack.key, _t("Racks %(a)s and %(b)s overlap.", { a: name, b: other.name }));
                    continue;
                }
                const gap = facingGap(rect, rects.get(other));
                // Racks touching each other are back to back or in line on purpose
                if (gap !== null && gap > 0.05 && gap < MIN_AISLE - 0.001) {
                    add("warning", rack.key, _t(
                        "The aisle between %(a)s and %(b)s is only %(gap)s m wide (minimum %(min)s m).",
                        { a: name, b: other.name, gap: gap.toFixed(2), min: MIN_AISLE }
                    ));
                }
            }
        });
        return checks.sort((a, b) => (a.level === b.level ? 0 : a.level === "error" ? -1 : 1));
    }

    // ---------------------------------------------------------------- editing

    touch() {
        this.state.dirty = true;
    }

    select(key) {
        this.state.selected = key;
    }

    setField(record, field, value) {
        record[field] = value;
        this.touch();
    }

    setNumber(record, field, ev, min, max = 1000) {
        const value = parseFloat(ev.target.value);
        if (Number.isFinite(value)) {
            const integer = ["bays", "levels"].includes(field);
            record[field] = clamp(integer ? Math.round(value) : round(value), min, max);
            this.touch();
        }
        ev.target.value = record[field];
    }

    get maxBays() {
        return MAX_BAYS;
    }

    get maxLevels() {
        return MAX_LEVELS;
    }

    nextRackName(zone) {
        const prefix = zone?.code || "K";
        const names = new Set(this.state.racks.map((rack) => rack.name));
        let index = 1;
        while (names.has(`${prefix}${String(index).padStart(2, "0")}`)) {
            index++;
        }
        return `${prefix}${String(index).padStart(2, "0")}`;
    }

    nextZoneCode() {
        const codes = new Set(this.state.zones.map((zone) => zone.code));
        return [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((letter) => !codes.has(letter)) || "";
    }

    /** Create the object drawn with the current tool. A simple click gives a default size. */
    addDrawn(tool, rect) {
        const clicked = rect.w < 2 * SNAP && rect.d < 2 * SNAP;
        const position = { pos_x: round(rect.x), pos_y: round(rect.y) };
        const key = `${tool}${this.nextKey++}`;
        if (tool === "rack") {
            // New racks look like the last one
            const model = this.state.racks[this.state.racks.length - 1] || {
                bays: 5, levels: 4, cell_width: 1.2, cell_depth: 1, cell_height: 1, rotation: "0",
            };
            const rack = {
                key,
                id: false,
                name: "",
                ...position,
                rotation: clicked ? model.rotation : rect.d > rect.w ? "90" : "0",
                bays: clicked
                    ? model.bays
                    : clamp(Math.round(Math.max(rect.w, rect.d) / model.cell_width), 1, MAX_BAYS),
                levels: model.levels,
                cell_width: model.cell_width,
                cell_depth: model.cell_depth,
                cell_height: model.cell_height,
            };
            rack.name = this.nextRackName(this.zoneOf(rack));
            this.state.racks.push(rack);
        } else {
            const door = tool === "door";
            const count = this.counts.doors + 1;
            const code = door ? "" : this.nextZoneCode();
            this.state.zones.push({
                key,
                id: false,
                name: door ? _t("Door %s", count) : _t("New zone"),
                code,
                zone_type: door ? "door" : "storage",
                ...position,
                width: clicked ? (door ? 3 : 7.5) : Math.max(round(rect.w), 2 * SNAP),
                depth: clicked ? (door ? 0.5 : 6) : Math.max(round(rect.d), 2 * SNAP),
                location_id: false,
            });
        }
        this.select(key);
        this.touch();
    }

    duplicateRack(rack) {
        const rect = rackRect(rack);
        const shift = MIN_AISLE + 0.3 + rack.cell_depth;
        const copy = {
            ...rack,
            key: `rack${this.nextKey++}`,
            id: false,
            pos_x: round(isRotated(rack) ? rect.x + shift : rect.x),
            pos_y: round(isRotated(rack) ? rect.y : rect.y + shift),
        };
        copy.name = this.nextRackName(this.zoneOf(copy) || this.zoneOf(rack));
        this.state.racks.push(copy);
        this.select(copy.key);
        this.touch();
    }

    removeSelected() {
        const { selectedRack: rack, selectedZone: zone } = this;
        if (rack) {
            if (rack.id) {
                this.deletedRackIds.push(rack.id);
            }
            this.state.racks.splice(this.state.racks.indexOf(rack), 1);
        } else if (zone) {
            if (zone.id) {
                this.deletedZoneIds.push(zone.id);
            }
            this.state.zones.splice(this.state.zones.indexOf(zone), 1);
        } else {
            return;
        }
        this.select(null);
        this.touch();
    }

    /** Start from a ready-made layout; nothing is stored until the user saves. */
    applyTemplate() {
        const zone = (code, name, zone_type, pos_x, pos_y, width, depth) => ({
            key: `zone${this.nextKey++}`, id: false, location_id: false,
            code, name, zone_type, pos_x, pos_y, width, depth,
        });
        this.state.floor = { width: 25.5, depth: 16.5 };
        this.state.zones = [
            zone("A", _t("Dry Goods"), "storage", 0.5, 1, 7.5, 9),
            zone("B", _t("Drinks & Canned Food"), "storage", 9, 1, 7.5, 9),
            zone("C", _t("Cold Storage"), "cold", 17.5, 1, 7.5, 6),
            zone("R", _t("Returns"), "quarantine", 17.5, 7.5, 7.5, 2.5),
            zone("", _t("Walkway"), "lane", 0.5, 10.5, 24.5, 1),
            zone("IN", _t("Receiving"), "floor", 0.5, 12, 7.5, 3.5),
            zone("PK", _t("Picking - Packing"), "floor", 9, 12, 7.5, 3.5),
            zone("OUT", _t("Shipping"), "floor", 17.5, 12, 7.5, 3.5),
            zone("", _t("Receiving Door"), "door", 2.25, 15.75, 4, 0.5),
            zone("", _t("Shipping Door"), "door", 19.25, 15.75, 4, 0.5),
        ];
        const racks = [];
        for (const [prefix, x, count] of [["A", 1.25, 3], ["B", 9.75, 3], ["C", 18.25, 2]]) {
            for (let index = 0; index < count; index++) {
                racks.push({
                    key: `rack${this.nextKey++}`, id: false, name: `${prefix}0${index + 1}`,
                    pos_x: x, pos_y: 2.25 + index * 2.75, rotation: "0", bays: 5, levels: 4,
                    cell_width: 1.2, cell_depth: 1, cell_height: 1,
                });
            }
        }
        this.state.racks = racks;
        this.touch();
        this.fitZoom();
    }

    // ---------------------------------------------------------------- zoom and modes

    fitZoom() {
        const el = this.scrollRef.el;
        if (!el) {
            return;
        }
        const { width, depth } = this.state.floor;
        const ratio = Math.min(
            (el.clientWidth - 4) / (width + 2 * PADDING),
            (el.clientHeight - 4) / (depth + 2 * PADDING)
        );
        this.state.zoom = clamp(ratio / PIXELS_PER_METRE, 0.1, 3);
    }

    changeZoom(factor) {
        this.state.zoom = clamp(this.state.zoom * factor, 0.1, 3);
    }

    setMode(mode) {
        if (mode === "3d") {
            const { floor, zones, racks } = this.state;
            const cells = [];
            for (const rack of racks) {
                for (let level = 1; level <= rack.levels; level++) {
                    for (let bay = 1; bay <= rack.bays; bay++) {
                        const id = `${rack.key}-${level}-${bay}`;
                        cells.push({ id, name: id, rack_id: rack.key, level, bay, status: "preview" });
                    }
                }
            }
            this.state.preview = markRaw({
                floor: { ...floor },
                zones: zones.map((zone) => ({ ...zone, location_id: false })),
                racks: racks.map((rack) => ({ ...rack, id: rack.key })),
                cells: cells.map((cell) => ({ ...cell, name: this.previewName(cell) })),
            });
        }
        this.state.tool = null;
        this.state.mode = mode;
    }

    previewName({ rack_id, level, bay }) {
        const { name } = this.state.racks.find((rack) => rack.key === rack_id);
        const pad = (number) => String(number).padStart(2, "0");
        return {
            level_bay: `${name}-${level}-${bay}`,
            padded: `${name}-${pad(level)}-${pad(bay)}`,
            bay_level: `${name}-${bay}-${level}`,
        }[this.state.codeFormat];
    }

    toggleTool(tool) {
        if (this.state.mode === "3d") {
            this.setMode("2d");
        }
        this.state.tool = this.state.tool === tool ? null : tool;
    }

    // ---------------------------------------------------------------- pointer and keyboard

    toMetres(ev) {
        const bounds = this.svgRef.el.getBoundingClientRect();
        return {
            x: (ev.clientX - bounds.left) / this.scale - PADDING,
            y: (ev.clientY - bounds.top) / this.scale - PADDING,
        };
    }

    onPointerDown(ev) {
        if (ev.button) {
            return;
        }
        document.activeElement?.blur?.(); // commit the field being edited
        const point = this.toMetres(ev);
        const { tool } = this.state;
        if (tool) {
            const start = { x: snap(point.x), y: snap(point.y) };
            this.drag = { type: "draw", start };
            this.state.draft = { ...start, w: 0, d: 0 };
        } else {
            const target = ev.target.closest("[data-key]");
            const key = target?.dataset.key || null;
            this.select(key);
            if (!key) {
                return;
            }
            const zone = this.selectedZone;
            const record = zone || this.selectedRack;
            if (zone && ev.target.closest("[data-resize]")) {
                this.drag = { type: "resize", record, point, width: zone.width, depth: zone.depth };
            } else {
                // The racks of a zone move with it
                const followers = zone ? this.state.racks.filter((rack) => this.zoneOf(rack) === zone) : [];
                this.drag = {
                    type: "move",
                    point,
                    items: [record, ...followers].map((item) => ({ item, x: item.pos_x, y: item.pos_y })),
                };
            }
        }
        this.svgRef.el.setPointerCapture(ev.pointerId);
        ev.preventDefault();
    }

    onPointerMove(ev) {
        if (!this.drag) {
            return;
        }
        const point = this.toMetres(ev);
        const drag = this.drag;
        if (drag.type === "draw") {
            const [x, y] = [snap(point.x), snap(point.y)];
            this.state.draft = {
                x: Math.min(x, drag.start.x),
                y: Math.min(y, drag.start.y),
                w: Math.abs(x - drag.start.x),
                d: Math.abs(y - drag.start.y),
            };
            return;
        }
        const [dx, dy] = [point.x - drag.point.x, point.y - drag.point.y];
        if (!drag.moved && Math.hypot(dx, dy) * this.scale < 4) {
            return; // a click, not a drag
        }
        drag.moved = true;
        if (drag.type === "resize") {
            const { record } = drag;
            record.width = Math.max(round(snap(record.pos_x + drag.width + dx) - record.pos_x), SNAP);
            record.depth = Math.max(round(snap(record.pos_y + drag.depth + dy) - record.pos_y), SNAP);
        } else {
            const [main] = drag.items;
            const moveX = snap(main.x + dx) - main.x;
            const moveY = snap(main.y + dy) - main.y;
            for (const { item, x, y } of drag.items) {
                item.pos_x = round(x + moveX);
                item.pos_y = round(y + moveY);
            }
        }
        this.touch();
    }

    onPointerUp() {
        if (this.drag?.type === "draw") {
            this.addDrawn(this.state.tool, this.state.draft);
            this.state.tool = null;
        }
        this.cancelDrag();
    }

    cancelDrag() {
        this.drag = null;
        this.state.draft = null;
    }

    onKeydown(ev) {
        const typing = ev.target.closest?.("input, select, textarea, [contenteditable], .modal");
        if (typing || this.state.mode !== "2d") {
            return;
        }
        const record = this.selectedZone || this.selectedRack;
        const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        if (ev.key === "Escape") {
            this.state.tool = null;
            this.cancelDrag();
        } else if (record && ["Delete", "Backspace"].includes(ev.key)) {
            this.removeSelected();
            ev.preventDefault();
        } else if (record && arrows[ev.key]) {
            const [dx, dy] = arrows[ev.key];
            const followers = this.selectedZone
                ? this.state.racks.filter((rack) => this.zoneOf(rack) === record)
                : [];
            for (const item of [record, ...followers]) {
                item.pos_x = round(item.pos_x + dx * SNAP);
                item.pos_y = round(item.pos_y + dy * SNAP);
            }
            this.touch();
            ev.preventDefault();
        }
    }
}

registry.category("actions").add("warehouse_3d_designer", LayoutDesigner);
