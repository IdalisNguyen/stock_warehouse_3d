from odoo import _, api, fields, models
from odoo.exceptions import UserError, ValidationError


class Warehouse3dRack(models.Model):
    _name = "warehouse.3d.rack"
    _description = "3D Warehouse Rack"
    _order = "warehouse_id, name, id"
    _check_company_auto = True

    name = fields.Char("Rack Code", required=True)
    warehouse_id = fields.Many2one(
        "stock.warehouse", required=True, ondelete="cascade", index=True,
        default=lambda self: self.env["stock.warehouse"].search(
            [("company_id", "=", self.env.company.id)], limit=1))
    company_id = fields.Many2one(related="warehouse_id.company_id", store=True)
    location_id = fields.Many2one(
        "stock.location", string="Rack Location", check_company=True, ondelete="restrict", copy=False,
        domain="[('warehouse_id', '=', warehouse_id), ('usage', '=', 'internal')]",
        help="Parent location of the cells. Created under the warehouse stock location if left empty.")
    pos_x = fields.Float("X (m)", help="Left edge of the rack footprint, from the left edge of the warehouse.")
    pos_y = fields.Float("Y (m)", help="Back edge of the rack footprint, from the back edge of the warehouse.")
    rotation = fields.Selection(
        [("0", "0°"), ("90", "90°"), ("180", "180°"), ("270", "270°")], required=True, default="0",
        help="Direction in which the bays are numbered, seen from above.")
    bays = fields.Integer(required=True, default=5, help="Number of cells along the rack.")
    levels = fields.Integer(required=True, default=4, help="Number of shelves, counted from the floor.")
    cell_width = fields.Float("Cell Width (m)", required=True, default=1.2)
    cell_depth = fields.Float("Cell Depth (m)", required=True, default=1.0)
    cell_height = fields.Float("Cell Height (m)", required=True, default=1.0)
    cell_ids = fields.One2many("stock.location", "rack_3d_id", string="Cells")
    cell_count = fields.Integer(compute="_compute_cell_count")
    cells_in_sync = fields.Boolean(compute="_compute_cell_count")

    _sql_constraints = [
        ("name_warehouse_uniq", "unique(name, warehouse_id)", "The rack code must be unique per warehouse."),
        ("dimensions_range",
         "CHECK(bays BETWEEN 1 AND 200 AND levels BETWEEN 1 AND 50"
         " AND cell_width > 0 AND cell_depth > 0 AND cell_height > 0)",
         "A rack needs 1 to 200 bays, 1 to 50 levels and positive cell dimensions."),
    ]

    @api.depends("cell_ids.active", "bays", "levels")
    def _compute_cell_count(self):
        for rack in self:
            rack.cell_count = len(rack.cell_ids)
            rack.cells_in_sync = rack.cell_count == rack.bays * rack.levels and not rack._cells_outside(rack.cell_ids)

    @api.constrains("location_id", "warehouse_id")
    def _check_location_warehouse(self):
        for rack in self:
            if rack.location_id and rack.location_id.warehouse_id != rack.warehouse_id:
                raise ValidationError(_("The location of rack %s must belong to its warehouse.", rack.name))

    def write(self, vals):
        cells = self._get_auto_named_cells() if "name" in vals else None
        locations = self.filtered(lambda r: r.location_id.name == r.name).location_id if cells is not None else None
        res = super().write(vals)
        if cells is not None:
            self._rename_cells(cells)
            for rack in self:
                if rack.location_id in locations and rack.location_id.name != rack.name:
                    rack.location_id.name = rack.name
        return res

    def unlink(self):
        locations = self.location_id
        for rack in self:
            rack._release_cells(rack.with_context(active_test=False).cell_ids)
        res = super().unlink()
        # Archive the rack locations which are now useless
        for location in locations:
            if not location.child_ids and not location.quant_ids.filtered("quantity"):
                location.active = False
        return res

    def _get_cell_name(self, level, bay):
        self.ensure_one()
        code_format = self.warehouse_id.cell_code_format
        if code_format == "padded":
            return f"{self.name}-{level:02d}-{bay:02d}"
        if code_format == "bay_level":
            return f"{self.name}-{bay}-{level}"
        return f"{self.name}-{level}-{bay}"

    def _get_auto_named_cells(self):
        """Cells still carrying their generated name, i.e. not renamed by hand."""
        return self.with_context(active_test=False).cell_ids.filtered(
            lambda c: c.name == c.rack_3d_id._get_cell_name(c.level_3d, c.bay_3d))

    @api.model
    def _rename_cells(self, cells):
        for cell in cells:
            name = cell.rack_3d_id._get_cell_name(cell.level_3d, cell.bay_3d)
            if cell.name != name:
                cell.name = name

    def _release_cells(self, cells):
        """Detach and archive cells, refusing when they hold stock."""
        self.ensure_one()
        if not cells:
            return
        stocked = self.env["stock.quant"].search(
            [("location_id", "child_of", cells.ids), ("quantity", "!=", 0)]).location_id
        if stocked:
            raise UserError(_(
                "Rack %(rack)s cannot be reduced or deleted, these cells still hold stock: %(cells)s",
                rack=self.name, cells=", ".join(stocked[:10].mapped("name"))))
        cells.write({"rack_3d_id": False, "level_3d": 0, "bay_3d": 0})
        cells.filtered("active").write({"active": False})

    def _cells_outside(self, cells):
        self.ensure_one()
        return cells.filtered(lambda c: not (
            1 <= c.level_3d <= self.levels and 1 <= c.bay_3d <= self.bays))

    def action_sync_cells(self):
        """Make the cell locations match the size of the rack.

        Existing children of the rack location which carry the code of a cell are reused.
        Cells outside the new size are archived, unless they still hold stock.
        """
        Location = self.env["stock.location"]
        for rack in self:
            if not rack.location_id:
                parent = rack.warehouse_id.lot_stock_id
                rack.location_id = Location.with_context(active_test=False).search([
                    ("location_id", "=", parent.id), ("name", "=", rack.name), ("usage", "=", "internal"),
                ], limit=1) or Location.create({
                    "name": rack.name,
                    "location_id": parent.id,
                    "usage": "internal",
                    "company_id": rack.company_id.id,
                })
            if not rack.location_id.active:
                rack.location_id.active = True
            cells = Location.with_context(active_test=False).search([("rack_3d_id", "=", rack.id)])
            outside = rack._cells_outside(cells)
            rack._release_cells(outside)
            cells -= outside
            cells.filtered(lambda c: not c.active).write({"active": True})

            used = {(c.level_3d, c.bay_3d) for c in cells}
            by_name = {
                loc.name: loc for loc in Location.with_context(active_test=False).search([
                    ("location_id", "=", rack.location_id.id), ("rack_3d_id", "=", False)])
            }
            vals_list = []
            for level in range(1, rack.levels + 1):
                for bay in range(1, rack.bays + 1):
                    if (level, bay) in used:
                        continue
                    name = rack._get_cell_name(level, bay)
                    position = {"rack_3d_id": rack.id, "level_3d": level, "bay_3d": bay}
                    if name in by_name:
                        location = by_name[name]
                        location.write(position)
                        if not location.active:
                            location.active = True
                    else:
                        vals_list.append({
                            **position,
                            "name": name,
                            "location_id": rack.location_id.id,
                            "usage": "internal",
                            "company_id": rack.company_id.id,
                        })
            Location.create(vals_list)
        return True

    def action_view_cells(self):
        self.ensure_one()
        return {
            "type": "ir.actions.act_window",
            "name": _("Cells of %s", self.name),
            "res_model": "stock.location",
            "view_mode": "list,form",
            "domain": [("rack_3d_id", "=", self.id)],
        }
