from datetime import timedelta

from odoo import fields
from odoo.exceptions import AccessError, UserError
from odoo.tests import TransactionCase, new_test_user, tagged


@tagged("post_install", "-at_install")
class TestWarehouse3d(TransactionCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.warehouse = cls.env["stock.warehouse"].create({"name": "3D", "code": "W3D"})
        cls.product = cls.env["product.product"].create({
            "name": "Fresh Milk 3D", "default_code": "MILK3D", "is_storable": True,
            "tracking": "lot", "use_expiration_date": True,
        })

    def _layout(self, **values):
        return {
            "floor": {"width": 20, "depth": 10}, "code_format": "level_bay",
            "zones": [], "racks": [], "deleted_zone_ids": [], "deleted_rack_ids": [], **values,
        }

    def _rack_vals(self, **values):
        return {
            "id": False, "name": "A01", "pos_x": 1, "pos_y": 1, "rotation": "0", "bays": 3, "levels": 2,
            "cell_width": 1.2, "cell_depth": 1, "cell_height": 1, **values,
        }

    def _save_rack(self, **values):
        self.warehouse.save_3d_layout(self._layout(racks=[self._rack_vals(**values)]))
        return self.env["warehouse.3d.rack"].search([("warehouse_id", "=", self.warehouse.id)])

    def _cell(self, name):
        return self.env["stock.location"].search([
            ("name", "=", name), ("warehouse_id", "=", self.warehouse.id)])

    def _stock(self, location, lot_name, days, quantity=5):
        lot = self.env["stock.lot"].create({
            "name": lot_name, "product_id": self.product.id,
            "expiration_date": fields.Datetime.now() + timedelta(days=days),
        })
        self.env["stock.quant"]._update_available_quantity(self.product, location, quantity, lot_id=lot)
        return lot

    def test_save_creates_cells_once(self):
        rack = self._save_rack()
        self.assertEqual(len(rack.cell_ids), 6)
        self.assertTrue(rack.cells_in_sync)
        self.assertEqual(rack.location_id.location_id, self.warehouse.lot_stock_id)
        cells = rack.cell_ids
        rack = self._save_rack(id=rack.id)
        self.assertEqual(rack.cell_ids, cells)

    def test_resize(self):
        rack = self._save_rack()
        cell = self._cell("A01-2-3")
        self._stock(cell, "R1", 100)
        with self.assertRaises(UserError):
            self._save_rack(id=rack.id, bays=2)
        self._save_rack(id=rack.id, bays=4, levels=2)
        self.assertEqual(len(rack.cell_ids), 8)
        self.env["stock.quant"]._update_available_quantity(
            self.product, cell, -5, lot_id=cell.quant_ids.lot_id)
        self._save_rack(id=rack.id, bays=2, levels=2)
        self.assertEqual(len(rack.cell_ids), 4)
        self.assertFalse(cell.active)
        # Growing again reuses the archived location
        self._save_rack(id=rack.id, bays=3, levels=2)
        self.assertTrue(cell.active)
        self.assertEqual(cell.rack_3d_id, rack)

    def test_rename(self):
        rack = self._save_rack()
        cell = self._cell("A01-2-3")
        custom = self._cell("A01-1-1")
        custom.name = "SPECIAL"
        self._save_rack(id=rack.id, name="D07")
        self.assertEqual(cell.name, "D07-2-3")
        self.assertEqual(rack.location_id.name, "D07")
        self.warehouse.cell_code_format = "padded"
        self.assertEqual(cell.name, "D07-02-03")
        self.assertEqual(custom.name, "SPECIAL")

    def test_delete_rack(self):
        rack = self._save_rack()
        cell = self._cell("A01-1-1")
        lot = self._stock(cell, "D1", 100)
        with self.assertRaises(UserError):
            self.warehouse.save_3d_layout(self._layout(deleted_rack_ids=rack.ids))
        self.env["stock.quant"]._update_available_quantity(self.product, cell, -5, lot_id=lot)
        # A rack missing from the payload is kept, only explicit deletions count
        self.warehouse.save_3d_layout(self._layout())
        self.assertTrue(rack.exists())
        location = rack.location_id
        self.warehouse.save_3d_layout(self._layout(deleted_rack_ids=rack.ids))
        self.assertFalse(rack.exists())
        self.assertFalse(cell.active)
        self.assertFalse(location.active)
        # Drawing the same rack again brings the locations back
        rack = self._save_rack()
        self.assertEqual(rack.location_id, location)
        self.assertEqual(rack.cell_ids.sorted("id")[0], cell)
        self.assertTrue(location.active)

    def test_map_statuses(self):
        self._save_rack()
        expected = {"A01-1-1": (-1, "expired"), "A01-1-2": (5, "critical"),
                    "A01-1-3": (20, "soon"), "A01-2-1": (90, "normal")}
        for index, (name, (days, _status)) in enumerate(expected.items()):
            self._stock(self._cell(name), f"LOT{index}", days)
        self._stock(self.warehouse.lot_stock_id, "OUTSIDE", 90)
        data = self.env["stock.warehouse"].get_3d_map(self.warehouse.id)
        statuses = {cell["name"]: cell["status"] for cell in data["cells"]}
        for name, (_days, status) in expected.items():
            self.assertEqual(statuses[name], status, name)
        self.assertEqual(statuses["A01-2-2"], "empty")
        self.assertEqual([line["status"] for line in data["alerts"]], ["expired", "critical", "soon"])
        self.assertEqual(data["unplaced"], 1)

    def test_sublocation_and_zone(self):
        self._save_rack()
        cell = self._cell("A01-1-1")
        box = self.env["stock.location"].create({"name": "Box", "location_id": cell.id})
        self._stock(box, "BOX", 90)
        floor = self.env["stock.location"].create({
            "name": "Floor", "location_id": self.warehouse.lot_stock_id.id})
        self._stock(floor, "FLOOR", 90)
        data = self.warehouse.save_3d_layout(self._layout(zones=[{
            "id": False, "name": "Receiving", "code": "IN", "zone_type": "floor", "pos_x": 0, "pos_y": 5,
            "width": 4, "depth": 3, "location_id": floor.id}]))
        self.assertEqual(len(data["zones"]), 1)
        data = self.env["stock.warehouse"].get_3d_map(self.warehouse.id)
        self.assertEqual(next(c for c in data["cells"] if c["id"] == cell.id)["status"], "normal")
        self.assertEqual(data["zones"][0]["status"], "normal")
        self.assertEqual(data["unplaced"], 0)
        self.assertEqual(self.warehouse.get_3d_place(cell.id)["lines"][0]["lot"], "BOX")

    def test_search(self):
        self._save_rack()
        cell = self._cell("A01-1-1")
        self._stock(cell, "FINDME", 90)
        for term in ("milk 3d", "mílk 3Đ", "MILK3D", "findme", "A01-1-1"):
            self.assertEqual([r["place_id"] for r in self.warehouse.search_3d_map(term)], [cell.id], term)
        self.assertEqual(self.warehouse.search_3d_map("A01-2-2")[0]["status"], "empty")
        # An occupied cell must not be reported as empty
        self.assertNotIn("empty", [
            r["status"] for r in self.warehouse.search_3d_map("A01") if r["place_id"] == cell.id])
        self.assertEqual(self.warehouse.search_3d_map("  "), [])

    def test_access(self):
        user = new_test_user(self.env, "wh3d_user", groups="stock.group_stock_user")
        self._save_rack()
        warehouse = self.warehouse.with_user(user)
        self.assertEqual(len(warehouse.get_3d_map(warehouse.id)["cells"]), 6)
        with self.assertRaises(AccessError):
            warehouse.save_3d_layout(self._layout())
