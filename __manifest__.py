# -*- coding: utf-8 -*-
{
    "name": "3D Warehouse Map",
    "version": "18.0.1.0.0",
    "summary": "Interactive 3D map of racks and cells: find products, inspect cells, spot expiring lots.",
    "description": """
Interactive 3D map of the warehouse, built on standard stock locations and quants.
- Racks, storage zones, floor areas and dock doors
- Search by product, SKU, lot or cell code
- Expiration warnings located on the map
- Drawing tool to lay out zones, racks and doors, which creates the cell locations
""",
    "category": "Inventory",
    "author": "support@bizapps.vn",
    "website": "https://bizapps.vn/ung-dung",
    "depends": ["stock", "product_expiry"],
    "data": [
        "security/ir.model.access.csv",
        "security/security.xml",
        "views/warehouse_3d_views.xml",
        "views/stock_views.xml",
        "views/menus.xml",
    ],
    "images": ["static/description/images/map_3d.png"],
    "assets": {
        "web.assets_backend": [
            "stock_warehouse_3d/static/src/**/*",
        ],
    },
    "installable": True,
    "application": False,
    "license": "LGPL-3",
}
