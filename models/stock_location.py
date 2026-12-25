from odoo import _, api, fields, models
from odoo.exceptions import ValidationError


class StockLocation(models.Model):
    _inherit = "stock.location"

    rack_3d_id = fields.Many2one(
        "warehouse.3d.rack", string="3D Rack", index="btree_not_null", ondelete="set null", copy=False)
    level_3d = fields.Integer("Rack Level", copy=False, help="Shelf number, counted from the floor.")
    bay_3d = fields.Integer("Rack Bay", copy=False, help="Position along the rack.")

    _sql_constraints = [
        ("rack_3d_position_uniq", "unique(rack_3d_id, level_3d, bay_3d)",
         "Another location already uses this level and bay of the rack."),
    ]

    @api.constrains("rack_3d_id", "location_id")
    def _check_rack_3d_warehouse(self):
        for location in self:
            if location.rack_3d_id and location.warehouse_id != location.rack_3d_id.warehouse_id:
                raise ValidationError(_("%s and its 3D rack must belong to the same warehouse.", location.name))
