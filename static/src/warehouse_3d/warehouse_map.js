import { _t } from "@web/core/l10n/translation";
import { registry } from "@web/core/registry";
import { KeepLast } from "@web/core/utils/concurrency";
import { useService } from "@web/core/utils/hooks";
import { useDebounced } from "@web/core/utils/timing";
import { formatFloat } from "@web/views/fields/formatters";
import { standardActionServiceProps } from "@web/webclient/actions/action_service";
import { Component, markRaw, onWillStart, onWillUnmount, useRef, useState } from "@odoo/owl";
import { WarehouseCanvas } from "./warehouse_canvas";

const REFRESH_DELAY = 60000;

export class WarehouseMap extends Component {
    static template = "stock_warehouse_3d.WarehouseMap";
    static components = { WarehouseCanvas };
    static props = { ...standardActionServiceProps };

    setup() {
        this.orm = useService("orm");
        this.action = useService("action");
        this.sideRef = useRef("side");
        this.views = [
            { id: "3d", label: _t("3D View") },
            { id: "top", label: _t("From Above") },
            { id: "front", label: _t("Front") },
            { id: "side", label: _t("Side") },
        ];
        this.statusLabels = {
            normal: _t("In stock"),
            soon: _t("Expiring soon"),
            critical: _t("Expiring very soon"),
            expired: _t("Expired"),
            empty: _t("Empty"),
        };
        this.state = useState({
            data: null,
            view: "3d",
            term: "",
            results: null,
            alertTab: "all",
            highlightAlerts: false,
            focused: false, // the map is dimmed around a searched place
            place: null,
        });
        this.searchKeepLast = new KeepLast();
        this.placeKeepLast = new KeepLast();
        this.loadKeepLast = new KeepLast();
        this.searchDebounced = useDebounced(() => this.search(), 300);

        onWillStart(() => this.load(this.props.action.params?.warehouse_id || false));
        const timer = setInterval(() => {
            if (!document.hidden && this.state.data?.warehouse_id) {
                this.refresh(true);
            }
        }, REFRESH_DELAY);
        onWillUnmount(() => clearInterval(timer));
    }

    // ---------------------------------------------------------------- data

    async load(warehouseId, silent = false) {
        const orm = silent ? this.orm.silent : this.orm;
        const data = await this.loadKeepLast.add(
            orm.call("stock.warehouse", "get_3d_map", [warehouseId])
        );
        this.state.data = markRaw(data);
    }

    async refresh(silent = false) {
        await this.load(this.state.data.warehouse_id, silent);
        if (this.state.place) {
            await this.openPlace(this.state.place.id);
        }
        this.applyHighlight();
    }

    async onWarehouseChange(ev) {
        this.resetFocus();
        Object.assign(this.state, { place: null, term: "", results: null });
        await this.load(parseInt(ev.target.value));
        // The canvas gets the new data on the next rendering
        requestAnimationFrame(() => this.setView("3d"));
    }

    get isEmpty() {
        return !this.state.data.racks.length && !this.state.data.zones.length;
    }

    get alertCounts() {
        const { alerts } = this.state.data;
        const expired = alerts.filter((line) => line.status === "expired").length;
        return { all: alerts.length, soon: alerts.length - expired, expired };
    }

    get alertTabs() {
        const counts = this.alertCounts;
        return [
            { id: "all", label: _t("All (%s)", counts.all) },
            { id: "soon", label: _t("Expiring (%s)", counts.soon) },
            { id: "expired", label: _t("Expired (%s)", counts.expired) },
        ];
    }

    get visibleAlerts() {
        const { alertTab, data } = this.state;
        return data.alerts.filter(
            (line) => alertTab === "all" || (line.status === "expired") === (alertTab === "expired")
        );
    }

    get thresholdText() {
        const { soon_days, critical_days } = this.state.data;
        return _t(
            "Thresholds: expiring soon ≤ %(soon)s days, very soon ≤ %(critical)s days. Click a lot to locate it on the map.",
            { soon: soon_days, critical: critical_days }
        );
    }

    get unplacedText() {
        return _t("%s stock lines are not in any cell of the map.", this.state.data.unplaced);
    }

    daysLabel(line) {
        if (line.days === false) {
            return "";
        }
        if (line.days < 0) {
            return line.days === -1 ? _t("1 day overdue") : _t("%s days overdue", -line.days);
        }
        if (line.days === 0) {
            return _t("Expires today");
        }
        return line.days === 1 ? _t("1 day left") : _t("%s days left", line.days);
    }

    quantity(value) {
        return formatFloat(value, { trailingZeros: false });
    }

    lineDetails(line) {
        const parts = [line.place_name];
        if (line.lot) {
            parts.push(line.lot);
        }
        parts.push(`${this.quantity(line.quantity)} ${line.uom}`);
        return parts.join(" · ");
    }

    // ---------------------------------------------------------------- 3D

    onReady(scene) {
        this.scene = scene;
        this.applyHighlight();
    }

    setView(view) {
        this.state.view = view;
        this.scene?.setView(view);
    }

    /** Dim the map around the focused place, the search results or the warnings. */
    applyHighlight() {
        let ids = null;
        if (this.state.focused && this.state.place) {
            ids = [this.state.place.id];
        } else if (this.state.results?.length) {
            ids = this.state.results.map((line) => line.place_id);
        } else if (this.state.highlightAlerts) {
            ids = this.visibleAlerts.map((line) => line.place_id);
        }
        this.scene?.setHighlight(ids && new Set(ids));
    }

    get isDimmed() {
        return this.state.focused || Boolean(this.state.results?.length) || this.state.highlightAlerts;
    }

    resetFocus() {
        this.state.focused = false;
        this.state.highlightAlerts = false;
        this.state.results = null;
        this.state.term = "";
        this.searchKeepLast.add(Promise.resolve());
        this.scene?.select(null);
        this.applyHighlight();
    }

    toggleAlertHighlight() {
        this.state.highlightAlerts = !this.state.highlightAlerts;
        this.state.focused = false;
        this.applyHighlight();
    }

    setAlertTab(tab) {
        this.state.alertTab = tab;
        this.applyHighlight();
    }

    onPick(place) {
        this.state.focused = false;
        this.scene.select(place?.id);
        this.applyHighlight();
        if (place) {
            this.openPlace(place.id);
        } else {
            this.state.place = null;
        }
    }

    async locate(placeId) {
        this.scene?.locate(placeId);
        await this.openPlace(placeId);
        this.state.focused = true;
        this.applyHighlight();
    }

    async openPlace(placeId) {
        const place = await this.placeKeepLast.add(
            this.orm.silent.call("stock.warehouse", "get_3d_place", [[this.state.data.warehouse_id], placeId])
        );
        const changed = this.state.place?.id !== placeId;
        this.state.place = place || null;
        if (changed) {
            this.sideRef.el?.scrollTo({ top: 0, behavior: "smooth" });
        }
    }

    closePlace() {
        this.state.place = null;
        this.state.focused = false;
        this.scene?.select(null);
        this.applyHighlight();
    }

    // ---------------------------------------------------------------- search

    onSearchInput(ev) {
        this.state.term = ev.target.value;
        this.searchDebounced();
    }

    searchFor(term) {
        this.state.term = term;
        this.search();
    }

    async search() {
        const term = this.state.term.trim();
        this.state.focused = false;
        const results = await this.searchKeepLast.add(
            term
                ? this.orm.silent.call("stock.warehouse", "search_3d_map", [[this.state.data.warehouse_id], term])
                : Promise.resolve(null)
        );
        this.state.results = results;
        const places = new Set((results || []).map((line) => line.place_id));
        if (places.size === 1) {
            await this.locate([...places][0]);
        } else {
            this.scene?.select(null);
            this.applyHighlight();
        }
    }

    // ---------------------------------------------------------------- navigation

    openDesigner() {
        this.action.doAction({
            type: "ir.actions.client",
            tag: "warehouse_3d_designer",
            name: _t("Warehouse Layout Setup"),
            params: { warehouse_id: this.state.data.warehouse_id },
        });
    }

    openStock(place) {
        this.action.doAction({
            type: "ir.actions.act_window",
            name: place.name,
            res_model: "stock.quant",
            views: [[false, "list"], [false, "form"]],
            domain: [["location_id", "child_of", place.id]],
        });
    }
}

registry.category("actions").add("warehouse_3d_map", WarehouseMap);
