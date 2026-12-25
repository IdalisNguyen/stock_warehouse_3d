from collections import defaultdict

from odoo import _, api, fields, models
from odoo.exceptions import AccessError
from odoo.osv import expression
from odoo.tools import float_compare, remove_accents

STATUS_PRIORITY = {"normal": 0, "soon": 1, "critical": 2, "expired": 3}
ZONE_FIELDS = ("name", "code", "zone_type", "pos_x", "pos_y", "width", "depth", "location_id")
RACK_FIELDS = (
    "name", "pos_x", "pos_y", "rotation", "bays", "levels", "cell_width", "cell_depth", "cell_height")


class StockWarehouse(models.Model):
    _inherit = "stock.warehouse"

    expiry_critical_days = fields.Integer(
        "Very Close Expiration (days)", default=7,
        help="Lots expiring within this number of days are shown in orange on the 3D map.")
    expiry_soon_days = fields.Integer(
        "Close Expiration (days)", default=30,
        help="Lots expiring within this number of days are shown in yellow on the 3D map.")

    floor_width = fields.Float("Floor Width (m)", default=25.5)
    floor_depth = fields.Float("Floor Depth (m)", default=16.5)
    cell_code_format = fields.Selection([
        ("level_bay", "Rack-Level-Bay (A01-2-3)"),
        ("padded", "Rack-Level-Bay, two digits (A01-02-03)"),
        ("bay_level", "Rack-Bay-Level (A01-3-2)"),
    ], string="Cell Code Format", required=True, default="level_bay",
        help="Changing it renames the generated cells, except those renamed by hand.")

    _sql_constraints = [
        ("floor_size_positive", "CHECK(floor_width > 0 AND floor_depth > 0)", "The floor size must be positive."),
        ("expiry_days_order", "CHECK(expiry_critical_days >= 0 AND expiry_soon_days >= expiry_critical_days)",
         "The close expiration threshold must be at least the very close one, and both must be positive."),
    ]

    def write(self, vals):
        cells = None
        if "cell_code_format" in vals:
            Rack = self.env["warehouse.3d.rack"]
            cells = Rack.search([("warehouse_id", "in", self.ids)])._get_auto_named_cells()
        res = super().write(vals)
        if cells:
            Rack._rename_cells(cells)
        return res

    # ------------------------------------------------------------------
    # RPC API of the 3D map and of the layout designer
    # ------------------------------------------------------------------

    @api.model
    def get_3d_layout(self, warehouse_id=False):
        """Return the racks and zones of a warehouse, by default the first one having racks."""
        warehouses = self.search([("company_id", "in", self.env.companies.ids)])
        Rack = self.env["warehouse.3d.rack"]
        warehouse = warehouses.filtered(lambda w: w.id == warehouse_id)
        if not warehouse:
            mapped = Rack.search([("warehouse_id", "in", warehouses.ids)]).warehouse_id
            warehouse = (warehouses & mapped)[:1] or warehouses[:1]
        domain = [("warehouse_id", "=", warehouse.id)]
        return {
            "warehouses": [{"id": w.id, "name": w.name} for w in warehouses],
            "warehouse_id": warehouse.id,
            "can_edit": self.env.user.has_group("stock.group_stock_manager"),
            "multi_locations": self.env.user.has_group("stock.group_stock_multi_locations"),
            "floor": {"width": warehouse.floor_width, "depth": warehouse.floor_depth},
            "code_format": warehouse.cell_code_format,
            "racks": Rack.search(domain).read(RACK_FIELDS, load=False),
            "zones": self.env["warehouse.3d.zone"].search(domain).read(ZONE_FIELDS, load=False),
        }

    def save_3d_layout(self, layout):
        """Save the drawing and create the missing cell locations.

        Only the ids listed as deleted are removed, so that racks added meanwhile by
        somebody else are kept.
        """
        self.ensure_one()
        if not self.env.user.has_group("stock.group_stock_manager"):
            raise AccessError(_("Only inventory administrators can change the layout."))
        self.write({
            "floor_width": layout["floor"]["width"],
            "floor_depth": layout["floor"]["depth"],
            **({"cell_code_format": layout["code_format"]}
               if layout["code_format"] != self.cell_code_format else {}),
        })
        racks = self._save_3d_records(
            "warehouse.3d.rack", RACK_FIELDS, layout["racks"], layout["deleted_rack_ids"])
        self._save_3d_records(
            "warehouse.3d.zone", ZONE_FIELDS, layout["zones"], layout["deleted_zone_ids"])
        racks.action_sync_cells()
        return self.get_3d_layout(self.id)

    def _save_3d_records(self, model, field_names, items, deleted_ids):
        Model = self.env[model]
        existing = {rec.id: rec for rec in Model.search([("warehouse_id", "=", self.id)])}
        Model.browse([rec_id for rec_id in deleted_ids if rec_id in existing]).unlink()
        records, to_create = Model, []
        for item in items:
            vals = {name: item[name] for name in field_names if name in item}
            if not item.get("id"):
                to_create.append({**vals, "warehouse_id": self.id})
            elif item["id"] in existing and item["id"] not in deleted_ids:
                record = existing[item["id"]]
                current = record.read(field_names, load=False)[0]
                vals = {name: value for name, value in vals.items() if value != current[name]}
                if vals:
                    record.write(vals)
                records |= record
        return records | Model.create(to_create)

    @api.model
    def get_3d_map(self, warehouse_id=False):
        """Return the layout, the status of every cell and the expiration warnings."""
        result = self.get_3d_layout(warehouse_id)
        warehouse = self.browse(result["warehouse_id"])
        if not warehouse:
            return {**result, "cells": [], "alerts": [],
                    "suggestions": [], "unplaced": 0, "soon_days": 0, "critical_days": 0}

        racks = self.env["warehouse.3d.rack"].browse([rack["id"] for rack in result["racks"]])
        cells = self.env["stock.location"].search([("rack_3d_id", "in", racks.ids)])
        lines, unplaced = warehouse._get_3d_stock_lines()

        by_place = defaultdict(list)
        for line in lines:
            by_place[line["place_id"]].append(line)

        def summary(location_id):
            content = by_place.get(location_id)
            if not content:
                return {"status": "empty", "lines": 0}
            return {
                "status": max((line["status"] for line in content), key=STATUS_PRIORITY.get),
                "lines": len(content),
            }

        alerts = sorted(
            (line for line in lines if line["status"] != "normal"),
            key=lambda line: (line["days"], line["place_name"]))
        return {
            **result,
            "zones": [{**zone, **summary(zone["location_id"])} for zone in result["zones"]],
            "cells": [{
                "id": cell.id,
                "name": cell.name,
                "rack_id": cell.rack_3d_id.id,
                "level": cell.level_3d,
                "bay": cell.bay_3d,
                **summary(cell.id),
            } for cell in cells],
            "alerts": alerts,
            "suggestions": self._get_3d_suggestions(lines),
            "unplaced": unplaced,
            "soon_days": warehouse.expiry_soon_days,
            "critical_days": warehouse.expiry_critical_days,
        }

    def search_3d_map(self, term):
        """Find stock by product name, SKU, barcode, lot or location name."""
        self.ensure_one()
        term = (term or "").strip()
        if not term:
            return []
        needle = self._normalize_3d_term(term)
        all_lines = self._get_3d_stock_lines()[0]
        lines = [
            line for line in all_lines
            if line["barcode"] == term or any(
                needle in self._normalize_3d_term(line[key]) for key in ("product", "sku", "lot", "place_name"))
        ]
        lines.sort(key=lambda line: (line["product"], line["place_name"]))
        # Empty cells can be searched by code too
        cells = self.env["stock.location"].search([
            ("rack_3d_id.warehouse_id", "=", self.id), ("name", "ilike", term),
            ("id", "not in", list({line["place_id"] for line in all_lines})),
        ], limit=50)
        return lines[:200] + [{
            "key": f"empty-{cell.id}",
            "place_id": cell.id,
            "place_name": cell.name,
            "status": "empty",
        } for cell in cells]

    def get_3d_place(self, location_id):
        """Return the content of a cell or floor zone."""
        self.ensure_one()
        location = self.env["stock.location"].search([
            ("id", "=", location_id), ("warehouse_id", "=", self.id)])
        if not location:
            return False
        lines = self._get_3d_stock_lines([("location_id", "child_of", location.id)])[0]
        return {
            "id": location.id,
            "name": location.name,
            "complete_name": location.complete_name,
            "lines": [line for line in lines if line["place_id"] == location.id],
        }

    # ------------------------------------------------------------------
    # Helpers
    # ------------------------------------------------------------------

    @api.model
    def _normalize_3d_term(self, text):
        """Ignore case and accents, so that "pho mai" finds "Phô mai"."""
        return remove_accents(text.lower().replace("đ", "d"))

    @api.model
    def _get_3d_suggestions(self, lines):
        """Products stored in the most places, plus one cell code, as search examples."""
        places = defaultdict(set)
        for line in lines:
            places[line["product"]].add(line["place_id"])
        names = sorted(places, key=lambda name: (-len(places[name]), name))[:3]
        if lines:
            names.append(lines[0]["place_name"])
        return names

    def _get_3d_places(self):
        """Map every location of the warehouse to the cell or zone that displays it."""
        self.ensure_one()
        Location = self.env["stock.location"]
        zones = self.env["warehouse.3d.zone"].search([
            ("warehouse_id", "=", self.id), ("location_id", "!=", False)])
        place_ids = set(Location.search([("rack_3d_id.warehouse_id", "=", self.id)]).ids)
        place_ids.update(zones.location_id.ids)
        locations = Location.search([
            ("warehouse_id", "=", self.id), ("usage", "in", ("internal", "transit"))])
        return {
            location: next((
                Location.browse(int(parent))
                for parent in reversed(location.parent_path.strip("/").split("/"))
                if int(parent) in place_ids
            ), Location)
            for location in locations
        }

    def _get_3d_stock_lines(self, domain=None):
        """Return (stock lines grouped by place/product/lot, number of lines not on the map)."""
        self.ensure_one()
        places = self._get_3d_places()
        groups = self.env["stock.quant"]._read_group(
            expression.AND([[("location_id", "in", [loc.id for loc in places])], domain or []]),
            ["location_id", "product_id", "lot_id"],
            ["quantity:sum", "reserved_quantity:sum"],
        )
        today = fields.Date.context_today(self)
        merged, unplaced = {}, 0
        for location, product, lot, quantity, reserved in groups:
            place = places[location]
            if not place:
                if float_compare(quantity, 0, precision_rounding=product.uom_id.rounding) > 0:
                    unplaced += 1
                continue
            line = merged.get((place.id, product.id, lot.id))
            if line:
                line["quantity"] += quantity
                line["reserved"] += reserved
                continue
            days = False
            if lot.expiration_date:
                days = (fields.Datetime.context_timestamp(self, lot.expiration_date).date() - today).days
            merged[place.id, product.id, lot.id] = {
                "key": f"{place.id}-{product.id}-{lot.id}",
                "place_id": place.id,
                "place_name": place.name,
                "product_id": product.id,
                "product": product.with_context(display_default_code=False).display_name,
                "sku": product.default_code or "",
                "barcode": product.barcode or "",
                "lot": lot.name or "",
                "quantity": quantity,
                "reserved": reserved,
                "uom": product.uom_id.name,
                "rounding": product.uom_id.rounding,
                "days": days,
                "status": self._get_3d_status(days),
            }
        lines = [
            line for line in merged.values()
            if float_compare(line["quantity"], 0, precision_rounding=line["rounding"]) > 0
        ]
        return lines, unplaced

    def _get_3d_status(self, days):
        if days is False:
            return "normal"
        if days < 0:
            return "expired"
        if days <= self.expiry_critical_days:
            return "critical"
        if days <= self.expiry_soon_days:
            return "soon"
        return "normal"
