from odoo import _, api, fields, models
from odoo.exceptions import ValidationError


class Warehouse3dZone(models.Model):
    _name = "warehouse.3d.zone"
    _description = "3D Warehouse Zone"
    _order = "warehouse_id, sequence, id"
    _check_company_auto = True

    name = fields.Char(required=True, translate=True)
    code = fields.Char(help="Short code, used as prefix for the racks drawn in the zone.")
    sequence = fields.Integer(default=10)
    warehouse_id = fields.Many2one(
        "stock.warehouse", required=True, ondelete="cascade", index=True,
        default=lambda self: self.env["stock.warehouse"].search(
            [("company_id", "=", self.env.company.id)], limit=1))
    company_id = fields.Many2one(related="warehouse_id.company_id", store=True)
    zone_type = fields.Selection([
        ("storage", "Storage"),
        ("cold", "Cold Storage"),
        ("quarantine", "Quarantine"),
        ("floor", "Floor Area"),
        ("lane", "Walkway"),
        ("door", "Dock Door"),
    ], string="Type", required=True, default="storage")
    pos_x = fields.Float("X (m)", help="Distance from the left edge of the warehouse.")
    pos_y = fields.Float("Y (m)", help="Distance from the back edge of the warehouse.")
    width = fields.Float("Width (m)", required=True, default=5.0)
    depth = fields.Float("Depth (m)", required=True, default=5.0)
    location_id = fields.Many2one(
        "stock.location", string="Stock Location", check_company=True, ondelete="set null",
        domain="[('warehouse_id', '=', warehouse_id), ('usage', 'in', ('internal', 'transit'))]",
        help="If set, stock stored directly in this location is shown when clicking the zone.")

    _sql_constraints = [
        ("size_positive", "CHECK(width > 0 AND depth > 0)", "Width and depth must be positive."),
    ]

    @api.constrains("location_id", "warehouse_id")
    def _check_location_warehouse(self):
        for zone in self:
            if zone.location_id and zone.location_id.warehouse_id != zone.warehouse_id:
                raise ValidationError(_("The location of %s must belong to its warehouse.", zone.name))
