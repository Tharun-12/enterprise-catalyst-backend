// backend/realtime.js
// Live admin updates using Server-Sent Events (no new npm packages).
const db = require("./db");

const clients = new Set();

// GET /api/admin/events  (the admin panel keeps this connection open)
function stream(req, res) {
    res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no", // stops nginx from holding events back
    });
    res.write("retry: 3000\n\n");
    clients.add(res);

    const heartbeat = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
        clearInterval(heartbeat);
        clients.delete(res);
    });
}

function broadcast(event) {
    const message = `data: ${JSON.stringify(event)}\n\n`;
    clients.forEach((res) => res.write(message));
}

async function buildEvent(method, url, body) {
    let type, title, userId = body.user_id;
    let match;

    if (method === "POST" && url === "/api/wishlist") {
        type = "wishlist";
        title = "New wishlist item";
    } else if (method === "DELETE" && url.startsWith("/api/wishlist/")) {
        // Refresh the table silently (no popup for removals)
        return { type: "wishlist", silent: true };
    } else if (method === "POST" && url === "/api/quotations/single") {
        type = "quotation";
        title = "New quotation request";
    } else if (method === "POST" && url === "/api/quotations/generate-from-wishlist") {
        type = "quotation";
        title = "New quotation from wishlist";
    } else if (method === "PUT" && url.startsWith("/api/quotations/")) {
        // Status or quantity changed
        return { type: "quotation", silent: true };
    } else {
        return null;
    }

    let customer = body.customer_name;
    let product = body.product_name;

    if (!customer && userId) {
        const [users] = await db.execute("SELECT name FROM users WHERE id = ?", [userId]);
        customer = users[0]?.name;
    }
    if (!product && body.product_id) {
        const [products] = await db.execute("SELECT product_name FROM products WHERE id = ?", [body.product_id]);
        product = products[0]?.product_name;
    }
    if (!product && Array.isArray(body.products)) {
        product = body.products.map((p) => p.product_name).join(", ");
    }

    return {
        type,
        title,
        message: `${customer || "A customer"}: ${product || "a product"}`,
        at: new Date().toISOString(),
    };
}

// Watches successful wishlist/quotation requests, so route files stay unchanged.
function notifyOnChange(req, res, next) {
    const method = req.method;
    const url = req.originalUrl.split("?")[0].replace(/\/+$/, "");

    if (method !== "GET") {
        res.on("finish", async () => {
            // Runs after the response is sent, so the DB commit is already done
            if (res.statusCode < 200 || res.statusCode >= 300) return;
            try {
                const event = await buildEvent(method, url, req.body || {});
                if (event) broadcast(event);
            } catch (err) {
                console.error("Realtime notify error:", err.message);
            }
        });
    }
    next();
}

module.exports = { stream, notifyOnChange };