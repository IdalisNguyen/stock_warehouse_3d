import { loadJS } from "@web/core/assets";
import { Component, onMounted, onWillStart, onWillUnmount, onWillUpdateProps, useRef, useState } from "@odoo/owl";
import { WarehouseScene } from "./warehouse_scene";

/** Owl wrapper around WarehouseScene; the parent drives the scene received through `onReady`. */
export class WarehouseCanvas extends Component {
    static template = "stock_warehouse_3d.WarehouseCanvas";
    static props = {
        data: Object,
        onReady: { type: Function, optional: true },
        onPick: { type: Function, optional: true },
        statusLabels: { type: Object, optional: true },
    };

    setup() {
        this.containerRef = useRef("container");
        this.tooltipRef = useRef("tooltip");
        this.state = useState({ failed: false });
        onWillStart(() => loadJS("/stock_warehouse_3d/static/lib/three/three.bundle.min.js"));
        onMounted(() => {
            try {
                this.scene = new WarehouseScene(window.ThreeBundle, this.containerRef.el, {
                    onPick: (place) => this.props.onPick?.(place),
                    onHover: (place, x, y) => this.showTooltip(place, x, y),
                });
            } catch (error) {
                // No WebGL: the rest of the screen stays usable
                console.warn("3D view unavailable", error);
                this.state.failed = true;
                return;
            }
            this.scene.setData(this.props.data);
            this.scene.setView("3d", false);
            this.props.onReady?.(this.scene);
        });
        onWillUpdateProps((nextProps) => {
            if (nextProps.data !== this.props.data) {
                this.scene?.setData(nextProps.data);
            }
        });
        onWillUnmount(() => this.scene?.destroy());
    }

    showTooltip(place, x, y) {
        const tooltip = this.tooltipRef.el;
        if (!tooltip) {
            return;
        }
        tooltip.classList.toggle("d-none", !place);
        if (place) {
            const label = this.props.statusLabels?.[place.status];
            tooltip.textContent = label ? `${place.name} · ${label}` : place.name;
            tooltip.style.transform = `translate(${x + 14}px, ${y + 14}px)`;
        }
    }
}
