const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const db = require("../db");

const uploadDir = path.join(__dirname, "..", "uploads", "logo");

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      fs.mkdirSync(uploadDir, { recursive: true });
      cb(null, uploadDir);
    },
    filename: (req, file, cb) =>
      cb(null, `logo-${Date.now()}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = /\.(jpe?g|png|gif|webp|svg)$/i.test(file.originalname) && file.mimetype.startsWith("image/");
    cb(ok ? null : new Error("Only image files are allowed"), ok);
  },
});

// Every route reads and writes this same row
const getRow = async () => {
  const [rows] = await db.query("SELECT * FROM company_settings ORDER BY id ASC LIMIT 1");
  return rows[0];
};

const removeFile = (url) => {
  if (url) fs.rm(path.join(__dirname, "..", url), { force: true }, () => {});
};

const handle = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    console.error("Settings error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

router.get("/", handle(async (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, data: (await getRow()) || {} });
}));

// Company + contact details. description and social columns are left untouched.
router.put("/company", handle(async (req, res) => {
  const columns = ["name", "short_name", "gstin", "working_hours", "address", "phone", "whatsapp", "email"];
  const values = columns.map((c) => String(req.body[c] ?? "").trim());
  if (!values[0]) return res.status(400).json({ success: false, message: "Company name is required" });

  const row = await getRow();
  if (row) {
    await db.query(
      `UPDATE company_settings SET ${columns.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
      [...values, row.id]
    );
  } else {
    await db.query(
      `INSERT INTO company_settings (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      values
    );
  }
  res.json({ success: true, message: "Company details updated" });
}));

router.put("/logo", upload.single("logo"), handle(async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: "No file uploaded" });
  const row = await getRow();
  if (!row) {
    removeFile(`/uploads/logo/${req.file.filename}`);
    return res.status(400).json({ success: false, message: "Save company details first" });
  }
  const logo_url = `/uploads/logo/${req.file.filename}`;
  await db.query("UPDATE company_settings SET logo_url = ? WHERE id = ?", [logo_url, row.id]);
  removeFile(row.logo_url);
  res.json({ success: true, data: { logo_url } });
}));

router.delete("/logo", handle(async (req, res) => {
  const row = await getRow();
  if (row) {
    await db.query("UPDATE company_settings SET logo_url = NULL WHERE id = ?", [row.id]);
    removeFile(row.logo_url);
  }
  res.json({ success: true, message: "Logo deleted" });
}));

module.exports = router;