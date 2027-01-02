const express = require('express');
const router = express.Router();
const db = require('../db'); // must be a mysql2/promise pool

// { quotation_item_id: quantity already ordered }, ignoring cancelled orders
const orderedQuantities = async (conn, quotationId) => {
  const [rows] = await conn.query(
    `SELECT oi.quotation_item_id AS itemId, SUM(oi.quantity) AS qty
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
      WHERE o.quotation_id = ? AND COALESCE(o.status, '') <> 'Cancelled'
      GROUP BY oi.quotation_item_id`,
    [quotationId]
  );
  return Object.fromEntries(rows.map(r => [r.itemId, Number(r.qty)]));
};

router.get('/', async (req, res) => {
  try {
    const [orders] = await db.query('SELECT * FROM orders ORDER BY id DESC');
    const [items] = await db.query('SELECT * FROM order_items');
    res.json({
      success: true,
      orders: orders.map(o => ({ ...o, items: items.filter(i => i.order_id === o.id) })),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Could not load orders' });
  }
});

router.get('/quotation/:quotationId/ordered', async (req, res) => {
  try {
    res.json({ success: true, ordered: await orderedQuantities(db, req.params.quotationId) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Could not load ordered quantities' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const [[order]] = await db.query('SELECT * FROM orders WHERE id = ?', [req.params.id]);
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    const [items] = await db.query('SELECT * FROM order_items WHERE order_id = ?', [order.id]);
    res.json({ success: true, order, items });
  } catch (err) {
    console.error(err);
    res.status(500).json({ success: false, message: 'Could not load the order' });
  }
});

router.post('/', async (req, res) => {
  const { quotationId, items, remarks } = req.body;
  const valid = Array.isArray(items) && items.length > 0 &&
    new Set(items.map(i => i.quotationItemId)).size === items.length &&
    items.every(i => Number.isInteger(i.quantity) && i.quantity > 0 &&
      Number.isFinite(i.price) && i.price > 0);
  if (!valid) {
    return res.status(400).json({ success: false, message: 'Check the selected products, quantities and prices' });
  }

  let conn;
  const fail = async (code, message) => {
    await conn.rollback();
    res.status(code).json({ success: false, message });
  };

  try {
    conn = await db.getConnection();
    await conn.beginTransaction();

    // The row lock stops two people ordering the same item at once
    const [[q]] = await conn.query('SELECT * FROM quotations WHERE id = ? FOR UPDATE', [quotationId]);
    if (!q) return await fail(404, 'Quotation not found');
    if (q.status === 'Rejected') return await fail(409, 'This quotation is rejected');

    const [rows] = await conn.query('SELECT * FROM quotation_items WHERE quotation_id = ?', [q.id]);
    const ordered = await orderedQuantities(conn, q.id);

    const lines = [];
    for (const i of items) {
      const row = rows.find(r => r.id === i.quotationItemId);
      if (!row) return await fail(400, 'A selected product is not in this quotation');

      const remaining = row.quantity - (ordered[row.id] || 0);
      if (remaining <= 0) {
        return await fail(409, `${row.product_name} is already fully ordered`);
      }
      if (i.quantity > remaining) {
        return await fail(409, `Only ${remaining} left to order for ${row.product_name}`);
      }

      const price = Math.round(i.price * 100) / 100;
      lines.push({ row, quantity: i.quantity, price, subtotal: Math.round(price * i.quantity * 100) / 100 });
    }
    const total = Math.round(lines.reduce((s, l) => s + l.subtotal, 0) * 100) / 100;

    const [order] = await conn.query('INSERT INTO orders SET ?', {
      quotation_id: q.id,
      quotation_no: q.quotation_no,
      customer_name: q.customer_name,
      customer_email: q.customer_email,
      customer_mobile: q.customer_mobile,
      total_items: lines.length,
      total_amount: total,
      total_discount: 0, // typed price is the final price
      grand_total: total,
      remarks: remarks || q.remarks,
    });
    const orderNo = `ORD-${String(order.insertId).padStart(5, '0')}`;
    await conn.query('UPDATE orders SET order_no = ? WHERE id = ?', [orderNo, order.insertId]);

    const text = v => (v && typeof v === 'object' ? JSON.stringify(v) : v);
    for (const { row, quantity, price, subtotal } of lines) {
      await conn.query('INSERT INTO order_items SET ?', {
        order_id: order.insertId,
        quotation_item_id: row.id,
        product_id: row.product_id,
        product_name: row.product_name,
        product_code: row.product_code,
        brand: row.brand,
        quoted_quantity: row.quantity,
        quantity,
        quoted_price: row.price,
        price,
        min_price: row.min_price,
        max_price: row.max_price,
        discount: row.discount,
        discount_amount: row.discount_amount,
        final_price: price,
        subtotal,
        variant_image: text(row.variant_image),
        variant_details: text(row.variant_details),
      });
      ordered[row.id] = (ordered[row.id] || 0) + quantity;
    }

    // Close the quotation only when every product is fully ordered
    if (rows.every(r => (ordered[r.id] || 0) >= r.quantity)) {
      await conn.query("UPDATE quotations SET status = 'Order' WHERE id = ?", [q.id]);
    }

    await conn.commit();
    res.status(201).json({ success: true, orderNo });
  } catch (err) {
    if (conn) await conn.rollback();
    console.error(err);
    res.status(500).json({ success: false, message: 'Could not place the order' });
  } finally {
    if (conn) conn.release();
  }
});

module.exports = router;