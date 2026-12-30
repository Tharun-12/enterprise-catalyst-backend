const express = require("express");
const cors = require("cors");
const bodyParser = require("body-parser");
const path = require("path");
const db = require("./db");
const { stream, notifyOnChange } = require("./realtime");

const categoryRoutes = require("./routes/categoriesRoutes");
const brandRoutes = require("./routes/brandRoutes");
const productRoutes = require("./routes/productRoutes");
const settingsRoutes = require("./routes/settingsRoutes");
const adminRoutes = require("./routes/adminRoutes");
const resetpasswordRoutes = require("./routes/resetpasswordRoutes");
const userRoutes = require("./routes/userRoutes");
const inquiryRoutes = require("./routes/inquiryRoutes");
const wishlistRoutes = require("./routes/wishlistRoutes");
const quotationRoutes = require("./routes/quotationRoutes");
const specificationsRoutes = require("./routes/specificationsRoutes");
const compareRoutes = require("./routes/compareRoutes");
const orderRoutes = require("./routes/orderRoutes");

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.json());
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

// Live updates: must stay above the API routes
app.get("/api/admin/events", stream);
app.use(notifyOnChange);

app.get("/api/health", (req, res) => {
  res.json({ status: "OK", message: "Server is running" });
});

app.use("/api/categories", categoryRoutes);
app.use("/api/brands", brandRoutes);
app.use("/api/specifications", specificationsRoutes);
app.use("/api/products", productRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/password", resetpasswordRoutes);
app.use("/api/users", userRoutes);
app.use("/api", inquiryRoutes);
app.use("/api", wishlistRoutes);
app.use("/api", quotationRoutes);
app.use("/api/compare", compareRoutes);
app.use('/api/orders', orderRoutes);

app.use((err, req, res, next) => {
  console.error("Error:", err);
  res.status(500).json({
    success: false,
    message: "Internal server error",
    error: err.message,
  });
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
});