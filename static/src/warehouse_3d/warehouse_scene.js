import { cellBox, rackRect, zoneLabel, zoneRect } from "./geometry";

export const STATUS_COLORS = {
    normal: 0x4a6fb5,
    soon: 0xf0a92e,
    critical: 0xe8622a,
    expired: 0xb3122f,
    preview: 0x8fa5cc,
    empty: 0xc9d1de,
};
const FLOOR_STYLES = {
    storage: { fill: 0xe9edf4, opacity: 1, line: 0xb9c2d1 },
    cold: { fill: 0xbfdcf5, opacity: 1, line: 0x7fb2de },
    quarantine: { fill: 0xfbe3dc, opacity: 1, line: 0xd98a72 },
    floor: { fill: 0xffffff, opacity: 1, line: 0x9aa3b2 },
};
const BOX_FILL = 0.92; // boxes are slightly smaller than their cell
const COLD_WALL_HEIGHT = 1.2;
// The 12 edges of a unit cube, as pairs of corners
const CUBE_EDGES = [];
for (const [u, v] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    CUBE_EDGES.push([-1, u, v, 1, u, v], [u, -1, v, u, 1, v], [u, v, -1, u, v, 1]);
}

function pushBoxEdges(positions, center, size) {
    for (const edge of CUBE_EDGES) {
        for (let i = 0; i < 6; i++) {
            positions.push(center[i % 3] + (edge[i] * size[i % 3]) / 2);
        }
    }
}

/**
 * Three.js rendering of a layout. Knows nothing about Odoo: it receives plain data and
 * reports clicks and hovers through callbacks. It only draws when something changed.
 */
export class WarehouseScene {
    constructor(T, container, { onPick = () => {}, onHover = () => {} } = {}) {
        this.T = T;
        this.container = container;
        this.onPick = onPick;
        this.onHover = onHover;
        this.cells = [];
        this.places = new Map(); // location id -> {center, size}
        this.highlight = null;
        this.hoveredId = null;

        this.renderer = new T.WebGLRenderer({ antialias: true });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
        this.renderer.setClearColor(0xe3e7ee);
        this.labels = new T.CSS2DRenderer();
        this.labels.domElement.className = "o_wh3d_labels";
        container.append(this.renderer.domElement, this.labels.domElement);

        this.scene = new T.Scene();
        this.scene.add(new T.AmbientLight(0xffffff, 2));
        const sun = new T.DirectionalLight(0xffffff, 1.9);
        sun.position.set(-6, 14, 9);
        this.scene.add(sun);
        this.camera = new T.PerspectiveCamera(30, 1, 0.1, 2000);
        this.controls = new T.OrbitControls(this.camera, this.renderer.domElement);
        this.controls.maxPolarAngle = Math.PI / 2 - 0.02;
        this.controls.addEventListener("change", () => this.invalidate());
        this.controls.addEventListener("start", () => (this.tween = null));

        this.statics = [];
        this.dynamics = [];
        this.selection = null;
        this.raycaster = new T.Raycaster();
        this.listen();
        this.resizeObserver = new ResizeObserver(() => this.resize());
        this.resizeObserver.observe(container);
        this.resize();
    }

    destroy() {
        this.destroyed = true;
        cancelAnimationFrame(this.frame);
        this.resizeObserver.disconnect();
        this.clear(this.statics);
        this.clear(this.dynamics);
        this.select(null);
        this.controls.dispose();
        this.renderer.dispose();
        this.renderer.forceContextLoss();
        this.renderer.domElement.remove();
        this.labels.domElement.remove();
    }

    // ---------------------------------------------------------------- render loop

    invalidate() {
        if (!this.frame && !this.destroyed) {
            this.frame = requestAnimationFrame((time) => {
                this.frame = null;
                this.draw(time);
            });
        }
    }

    draw(time) {
        if (this.tween) {
            this.stepTween(time);
        }
        if (this.selection?.userData.pulseUntil) {
            const left = this.selection.userData.pulseUntil - time;
            this.selection.material.opacity = left > 0 ? 0.35 + 0.35 * Math.sin(left / 110) : 0.25;
            if (left > 0) {
                this.invalidate();
            } else {
                this.selection.userData.pulseUntil = 0;
            }
        }
        this.renderer.render(this.scene, this.camera);
        this.labels.render(this.scene, this.camera);
    }

    resize() {
        const { clientWidth: width, clientHeight: height } = this.container;
        if (!width || !height) {
            return;
        }
        this.renderer.setSize(width, height);
        this.labels.setSize(width, height);
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
        this.invalidate();
    }

    // ---------------------------------------------------------------- content

    add(list, object) {
        list.push(object);
        this.scene.add(object);
        return object;
    }

    clear(list) {
        for (const object of list.splice(0)) {
            this.scene.remove(object);
            object.element?.remove();
            object.geometry?.dispose();
            object.material?.map?.dispose();
            object.material?.dispose();
            object.dispose?.(); // instance buffers
        }
    }

    lines(list, positions, material) {
        const geometry = new this.T.BufferGeometry();
        geometry.setAttribute("position", new this.T.Float32BufferAttribute(positions, 3));
        const lines = new this.T.LineSegments(geometry, material);
        if (material.isLineDashedMaterial) {
            lines.computeLineDistances();
        }
        return this.add(list, lines);
    }

    /** Replace the whole content. `cells`: {id, rack_id, level, bay, status}. */
    setData({ floor, zones, racks, cells }) {
        this.floor = floor;
        this.zones = zones;
        this.racks = racks;
        this.places.clear();
        const byId = new Map(racks.map((rack) => [rack.id, rack]));
        this.cells = [];
        for (const cell of cells) {
            const rack = byId.get(cell.rack_id);
            if (rack) {
                const box = cellBox(rack, cell.level, cell.bay);
                this.places.set(cell.id, box);
                this.cells.push({ ...cell, ...box });
            }
        }
        for (const zone of zones) {
            if (zone.location_id) {
                const rect = zoneRect(zone);
                this.places.set(zone.location_id, {
                    center: [rect.x + rect.w / 2, 0.1, rect.y + rect.d / 2],
                    size: [rect.w, 0.2, rect.d],
                });
            }
        }
        this.clear(this.statics);
        this.buildFloor();
        this.buildRacks();
        this.buildCells();
    }

    buildFloor() {
        const T = this.T;
        const plane = (rect, y, options) => {
            const mesh = new T.Mesh(
                new T.PlaneGeometry(rect.w, rect.d),
                new T.MeshBasicMaterial({ transparent: true, ...options })
            );
            mesh.rotation.x = -Math.PI / 2;
            mesh.position.set(rect.x + rect.w / 2, y, rect.y + rect.d / 2);
            mesh.renderOrder = -2; // floor first, then its texts, then the ghost cells
            return this.add(this.statics, mesh);
        };
        const outline = (rect, y, material) => {
            const [x1, x2, z1, z2] = [rect.x, rect.x + rect.w, rect.y, rect.y + rect.d];
            const corners = [[x1, z1], [x2, z1], [x2, z2], [x1, z2]];
            const positions = corners.flatMap(([x, z], i) => {
                const [nextX, nextZ] = corners[(i + 1) % 4];
                return [x, y, z, nextX, y, nextZ];
            });
            this.lines(this.statics, positions, material);
        };
        const { width, depth } = this.floor;
        const ground = { x: 0, y: 0, w: width, d: depth };
        plane(ground, 0, { color: 0xf6f7fa });
        outline(ground, 0.01, new T.LineBasicMaterial({ color: 0x8b94a5 }));

        this.zoneMeshes = [];
        for (const zone of this.zones) {
            const rect = zoneRect(zone);
            if (zone.zone_type === "lane") {
                const along = rect.w >= rect.d;
                const middle = along ? rect.y + rect.d / 2 : rect.x + rect.w / 2;
                const positions = [];
                // Three parallel lines make the marking thick enough to be seen
                for (const shift of [-0.03, 0, 0.03]) {
                    positions.push(
                        ...(along
                            ? [rect.x, 0.03, middle + shift, rect.x + rect.w, 0.03, middle + shift]
                            : [middle + shift, 0.03, rect.y, middle + shift, 0.03, rect.y + rect.d])
                    );
                }
                for (let i = 0; i < positions.length; i += 6) {
                    this.lines(
                        this.statics,
                        positions.slice(i, i + 6),
                        new T.LineDashedMaterial({ color: 0xd9a21b, dashSize: 0.35, gapSize: 0.2 })
                    );
                }
                continue;
            }
            if (zone.zone_type === "door") {
                const door = new T.Mesh(
                    new T.BoxGeometry(rect.w, 0.12, rect.d),
                    new T.MeshBasicMaterial({ color: 0x1b2333 })
                );
                door.position.set(rect.x + rect.w / 2, 0.06, rect.y + rect.d / 2);
                this.add(this.statics, door);
                this.floorText(zone, rect, "#ffffff", 0.13, true);
                continue;
            }
            const style = FLOOR_STYLES[zone.zone_type] || FLOOR_STYLES.storage;
            const mesh = plane(rect, 0.015, { color: style.fill, opacity: style.opacity });
            mesh.userData.zone = zone;
            this.zoneMeshes.push(mesh);
            const dashed = ["floor", "quarantine"].includes(zone.zone_type);
            outline(
                rect,
                0.02,
                dashed
                    ? new T.LineDashedMaterial({ color: style.line, dashSize: 0.2, gapSize: 0.12 })
                    : new T.LineBasicMaterial({ color: style.line })
            );
            this.floorText(zone, rect, "#4a5365", 0.025, false);
            if (zone.zone_type === "cold") {
                const wall = new T.Mesh(
                    new T.BoxGeometry(rect.w, COLD_WALL_HEIGHT, rect.d),
                    new T.MeshBasicMaterial({
                        color: 0x8fc3f0, transparent: true, opacity: 0.18, depthWrite: false,
                    })
                );
                wall.position.set(rect.x + rect.w / 2, COLD_WALL_HEIGHT / 2, rect.y + rect.d / 2);
                this.add(this.statics, wall);
            }
        }
    }

    /** Text painted on the floor along the front edge of storage zones, or the back of others. */
    floorText(zone, rect, color, y, centered) {
        const T = this.T;
        const fontSize = 64;
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        const font = `600 ${fontSize}px "Be Vietnam Pro", "Segoe UI", Roboto, sans-serif`;
        const text = zoneLabel(zone).toUpperCase();
        context.font = font;
        canvas.width = Math.ceil(context.measureText(text).width) + 16;
        canvas.height = Math.ceil(fontSize * 1.4);
        context.font = font;
        context.fillStyle = color;
        context.textBaseline = "middle";
        context.fillText(text, 8, canvas.height / 2);
        const texture = new T.CanvasTexture(canvas);
        texture.colorSpace = T.SRGBColorSpace;
        texture.anisotropy = 8;

        const ratio = canvas.width / canvas.height;
        const height = Math.min(0.62, rect.d * 0.9, (rect.w * 0.92) / ratio);
        const mesh = new T.Mesh(
            new T.PlaneGeometry(height * ratio, height),
            new T.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false })
        );
        mesh.rotation.x = -Math.PI / 2;
        mesh.renderOrder = -1;
        const storage = ["storage", "cold"].includes(zone.zone_type);
        mesh.position.set(
            centered ? rect.x + rect.w / 2 : rect.x + 0.2 + (height * ratio) / 2,
            y,
            centered
                ? rect.y + rect.d / 2
                : storage
                ? rect.y + rect.d - 0.1 - height / 2
                : rect.y + 0.15 + height / 2
        );
        this.add(this.statics, mesh);
    }

    buildRacks() {
        const T = this.T;
        const positions = [];
        for (const rack of this.racks) {
            const rect = rackRect(rack);
            const height = rack.levels * rack.cell_height;
            pushBoxEdges(
                positions,
                [rect.x + rect.w / 2, height / 2, rect.y + rect.d / 2],
                [rect.w, height, rect.d]
            );
            const element = document.createElement("div");
            element.className = "o_wh3d_rack_label";
            element.textContent = rack.name;
            const label = new T.CSS2DObject(element);
            label.position.set(rect.x, height + 0.35, rect.y + rect.d);
            this.add(this.statics, label);
        }
        this.lines(this.statics, positions, new T.LineBasicMaterial({ color: 0x3c4658 }));
    }

    buildCells() {
        const T = this.T;
        this.clear(this.dynamics);
        const isGhost = (cell) =>
            cell.status === "empty" || (this.highlight && !this.highlight.has(cell.id));
        const solid = this.cells.filter((cell) => !isGhost(cell));
        const ghosts = this.cells.filter(isGhost);
        this.pickables = [];

        const instanced = (cells, material) => {
            if (!cells.length) {
                material.dispose();
                return;
            }
            const mesh = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), material, cells.length);
            const matrix = new T.Matrix4();
            const color = new T.Color();
            cells.forEach((cell, index) => {
                matrix.makeScale(...cell.size.map((side) => side * BOX_FILL));
                matrix.setPosition(...cell.center);
                mesh.setMatrixAt(index, matrix);
                mesh.setColorAt(index, color.setHex(STATUS_COLORS[cell.status]));
            });
            mesh.userData.cells = cells;
            this.pickables.push(this.add(this.dynamics, mesh));
        };
        instanced(solid, new T.MeshLambertMaterial());
        instanced(
            ghosts,
            new T.MeshBasicMaterial({ transparent: true, opacity: 0.14, depthWrite: false })
        );

        const edges = (cells, material) => {
            const positions = [];
            for (const cell of cells) {
                pushBoxEdges(positions, cell.center, cell.size.map((side) => side * BOX_FILL));
            }
            this.lines(this.dynamics, positions, material);
        };
        edges(solid, new T.LineBasicMaterial({ color: 0x1e2c4a, transparent: true, opacity: 0.45 }));
        edges(
            ghosts,
            new T.LineDashedMaterial({
                color: 0x7d8798, dashSize: 0.1, gapSize: 0.08, transparent: true, opacity: 0.35,
            })
        );
        this.invalidate();
    }

    /** Dim every cell which is not in the set; null shows everything normally. */
    setHighlight(ids) {
        this.highlight = ids;
        this.buildCells();
    }

    select(locationId, pulse = false) {
        if (this.selection) {
            this.scene.remove(this.selection);
            this.selection.geometry.dispose();
            this.selection.material.dispose();
            this.selection = null;
        }
        const place = this.places.get(locationId);
        if (place) {
            const T = this.T;
            this.selection = new T.Mesh(
                new T.BoxGeometry(...place.size.map((side) => side + 0.06)),
                new T.MeshBasicMaterial({
                    color: 0x22d3ee, transparent: true, opacity: 0.3, depthWrite: false, depthTest: false,
                })
            );
            this.selection.renderOrder = 5;
            this.selection.position.set(...place.center);
            this.selection.userData.pulseUntil = pulse ? performance.now() + 2600 : 0;
            this.scene.add(this.selection);
        }
        this.invalidate();
    }

    // ---------------------------------------------------------------- camera

    /** Move the camera; angles in degrees, any missing value is kept. */
    moveTo({ target, theta, phi, distance, animate = true }) {
        const T = this.T;
        const from = new T.Spherical().setFromVector3(
            this.camera.position.clone().sub(this.controls.target)
        );
        const to = new T.Spherical(
            distance ?? from.radius,
            phi === undefined ? from.phi : T.MathUtils.degToRad(phi),
            theta === undefined ? from.theta : T.MathUtils.degToRad(theta)
        );
        to.phi = T.MathUtils.clamp(to.phi, 0.001, this.controls.maxPolarAngle);
        // Take the shortest way round
        to.theta = from.theta + T.MathUtils.euclideanModulo(to.theta - from.theta + Math.PI, 2 * Math.PI) - Math.PI;
        this.tween = {
            start: performance.now(),
            duration: animate ? 550 : 0,
            from,
            to,
            fromTarget: this.controls.target.clone(),
            toTarget: target || this.controls.target.clone(),
        };
        if (animate) {
            this.invalidate();
        } else {
            this.stepTween(performance.now());
            this.invalidate();
        }
    }

    stepTween(time) {
        const { start, duration, from, to, fromTarget, toTarget } = this.tween;
        const progress = duration ? Math.min(Math.max((time - start) / duration, 0), 1) : 1;
        const eased = 1 - Math.pow(1 - progress, 3);
        const lerp = this.T.MathUtils.lerp;
        this.controls.target.lerpVectors(fromTarget, toTarget, eased);
        this.camera.position
            .setFromSpherical(
                new this.T.Spherical(
                    lerp(from.radius, to.radius, eased),
                    lerp(from.phi, to.phi, eased),
                    lerp(from.theta, to.theta, eased)
                )
            )
            .add(this.controls.target);
        if (progress === 1) {
            this.tween = null;
        }
        this.controls.update();
        this.invalidate();
    }

    /** Show the whole warehouse from a preset angle. */
    setView(view, animate = true) {
        const T = this.T;
        const [theta, phi] = { "3d": [-32, 58], top: [0, 0], front: [0, 82], side: [90, 82] }[view];
        const height = Math.max(1, ...this.racks.map((rack) => rack.levels * rack.cell_height + 0.6));
        const { width, depth } = this.floor;
        const target = new T.Vector3(width / 2, height / 3, depth / 2);
        const corners = [];
        for (const x of [0, width]) {
            for (const y of [0, height]) {
                for (const z of [0, depth]) {
                    corners.push(new T.Vector3(x, y, z));
                }
            }
        }
        // Closest distance from which every corner is visible, the content being centred
        const camera = this.camera.clone();
        const direction = new T.Vector3().setFromSphericalCoords(
            1, Math.max(T.MathUtils.degToRad(phi), 0.001), T.MathUtils.degToRad(theta)
        );
        const project = (distance) => {
            camera.position.copy(target).addScaledVector(direction, distance);
            camera.lookAt(target);
            camera.updateMatrixWorld();
            return corners.map((corner) => {
                const point = corner.clone().applyMatrix4(camera.matrixWorldInverse);
                return point.z > -camera.near ? null : point.applyMatrix4(camera.projectionMatrix);
            });
        };
        const fits = (distance) =>
            project(distance).every(
                (point) => point && Math.abs(point.x) < 0.95 && Math.abs(point.y) < 0.9
            );
        let far;
        for (let pass = 0; pass < 4; pass++) {
            let near = 1;
            far = 1500;
            for (let i = 0; i < 30; i++) {
                const middle = (near + far) / 2;
                [near, far] = fits(middle) ? [near, middle] : [middle, far];
            }
            if (pass < 3) {
                const points = project(far);
                const middleOf = (axis) => {
                    const values = points.map((point) => point[axis]);
                    return (Math.min(...values) + Math.max(...values)) / 2;
                };
                const halfHeight = far * Math.tan(T.MathUtils.degToRad(camera.fov / 2));
                const right = new T.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
                const up = new T.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
                target
                    .addScaledVector(right, middleOf("x") * halfHeight * camera.aspect)
                    .addScaledVector(up, middleOf("y") * halfHeight);
            }
        }
        this.moveTo({ target, theta, phi, distance: far, animate });
    }

    rotate(thetaDegrees, phiDegrees) {
        const { radToDeg } = this.T.MathUtils;
        this.moveTo({
            theta: radToDeg(this.controls.getAzimuthalAngle()) + thetaDegrees,
            phi: radToDeg(this.controls.getPolarAngle()) + phiDegrees,
        });
    }

    zoom(factor) {
        this.moveTo({ distance: this.T.MathUtils.clamp(this.controls.getDistance() * factor, 2, 1500) });
    }

    /** Fly to a location and make it blink. */
    locate(locationId) {
        const place = this.places.get(locationId);
        this.select(locationId, true);
        if (place) {
            const target = new this.T.Vector3(...place.center);
            this.moveTo({ target, distance: Math.min(this.controls.getDistance(), 24) });
        }
    }

    // ---------------------------------------------------------------- pointer

    pick(ev) {
        const bounds = this.renderer.domElement.getBoundingClientRect();
        const pointer = new this.T.Vector2(
            ((ev.clientX - bounds.left) / bounds.width) * 2 - 1,
            1 - ((ev.clientY - bounds.top) / bounds.height) * 2
        );
        this.raycaster.setFromCamera(pointer, this.camera);
        const hits = this.raycaster.intersectObjects(this.pickables || [], false).map(
            (hit) => hit.object.userData.cells[hit.instanceId]
        );
        if (hits.length) {
            // While highlighting, dimmed cells must not hide the highlighted ones
            const cell = (this.highlight && hits.find((hit) => this.highlight.has(hit.id))) || hits[0];
            return { id: cell.id, name: cell.name, status: cell.status };
        }
        const [floorHit] = this.raycaster.intersectObjects(this.zoneMeshes || [], false);
        const zone = floorHit?.object.userData.zone;
        return zone?.location_id
            ? { id: zone.location_id, name: zoneLabel(zone), status: zone.status }
            : null;
    }

    listen() {
        const canvas = this.renderer.domElement;
        let down = null;
        canvas.addEventListener("pointerdown", (ev) => {
            down = [ev.clientX, ev.clientY];
            this.hover(null, ev);
        });
        canvas.addEventListener("pointerup", (ev) => {
            if (down && Math.hypot(ev.clientX - down[0], ev.clientY - down[1]) < 5) {
                this.onPick(this.pick(ev));
            }
            down = null;
        });
        canvas.addEventListener("pointermove", (ev) => {
            if (!ev.buttons) {
                this.hover(this.pick(ev), ev);
            }
        });
        canvas.addEventListener("pointerleave", (ev) => this.hover(null, ev));
    }

    hover(place, ev) {
        const id = place?.id ?? null;
        if (id !== null || this.hoveredId !== null) {
            this.hoveredId = id;
            this.renderer.domElement.style.cursor = place ? "pointer" : "";
            const bounds = this.container.getBoundingClientRect();
            this.onHover(place, ev.clientX - bounds.left, ev.clientY - bounds.top);
        }
    }
}
