# 3D Warehouse Map for Odoo 18

[Tiếng Việt](#tiếng-việt)

See your stock on an interactive 3D map of the warehouse, built on standard Odoo locations and quants.

![3D warehouse map](static/description/images/map_3d.png)

## Features

- **3D map**: racks, cells, zones and dock doors. Rotate, zoom, or switch to the top, front and side views.
- **Search**: find stock by product, SKU, barcode, lot or cell code, ignoring accents.
- **Expiration warnings**: cells are coloured by the closest expiration date. Click a lot to locate it.
- **Cell details**: click a cell to see its products, lots, quantities and reservations.
- **Layout setup**: draw zones, racks and doors on a 2D plan, with snapping, layout checks and a 3D preview.
- **Cell locations**: created when the layout is saved, for example `A01-2-3` for rack, level, bay.

![Layout setup](static/description/images/layout_setup.png)

## Installation

1. Copy the `stock_warehouse_3d` folder into your addons path.
2. Restart Odoo and update the apps list.
3. Install **3D Warehouse Map**. It depends on `stock` and `product_expiry`.

Three.js is bundled with the module: no internet connection or build step is needed.

## Usage

1. Enable **Storage Locations** in the Inventory settings.
2. Open **Inventory > Configuration > 3D Map > Layout Setup**. Draw the layout or start from the sample, then click **Save & Create Cells**.
3. Move your stock into the cells with internal transfers.
4. Open **Inventory > 3D Map**.

The expiration thresholds (7 and 30 days by default) are set on each warehouse. Inventory users can view the map; only inventory administrators can change the layout.

## Good to know

- Stock which is not in a cell, or in a location linked to a zone, is not drawn. The map shows how many stock lines are missing.
- A rack holding stock cannot be deleted, nor reduced if that would remove occupied cells. Empty cells are archived.
- Renaming a rack or changing the code format renames its generated cells.

## Tests

```
odoo-bin -d <database> -i stock_warehouse_3d --test-tags /stock_warehouse_3d --stop-after-init
```

## License

LGPL-3. Three.js is distributed under the MIT license, see `static/lib/three/LICENSE`.

---

## Tiếng Việt

Xem tồn kho trên sơ đồ 3D, dùng chính vị trí kho và tồn kho chuẩn của Odoo 18.

**Tính năng**

- Sơ đồ 3D gồm kệ, ô, khu và cửa kho; xoay, zoom, nhìn từ trên xuống, mặt trước, bên hông.
- Tìm hàng theo tên, SKU, mã vạch, số lô hoặc mã ô, gõ không dấu vẫn ra.
- Cảnh báo hạn sử dụng theo màu; bấm vào lô để định vị trên sơ đồ.
- Vẽ khu, kệ, cửa trên mặt bằng 2D, có kiểm tra bố trí và xem trước 3D.
- Tự tạo vị trí kho cho từng ô khi lưu, ví dụ `A01-2-3` (kệ, tầng, ô).

**Cài đặt và sử dụng**

1. Chép thư mục `stock_warehouse_3d` vào addons path, khởi động lại Odoo, cập nhật danh sách ứng dụng rồi cài **3D Warehouse Map**.
2. Bật **Vị trí lưu kho** trong Cài đặt của Tồn kho.
3. Vào **Tồn kho > Cấu hình > Sơ đồ 3D > Thiết lập sơ đồ**, vẽ sơ đồ hoặc dùng sơ đồ mẫu, rồi bấm **Lưu & tạo vị trí**.
4. Chuyển kho nội bộ để đưa hàng vào từng ô, sau đó mở **Tồn kho > Sơ đồ 3D**.
